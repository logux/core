import { idToTime, toCompat } from '../log/index.js'
import { WsConnection } from '../ws-connection/index.js'

let encoder = new TextEncoder()
let decoder = new TextDecoder()

// 7 bits per byte, so 8 bytes are enough for any safe integer
const MAX_VARINT_BYTES = 8

// Default `maxPayload` in `ws`, a bigger frame will not be received anyway
const MAX_BYTE_LENGTH = 100 * 1024 * 1024

// Actions in a single `sync` or IDs in a single `0/clean`
const MAX_ITEMS = 1_000_000

class BinaryDecodeError extends Error {
  constructor(message) {
    super(message)
    this.name = 'BinaryDecodeError'
  }
}

function isUnsigned(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function encodeVarint(value) {
  if (!isUnsigned(value)) {
    throw new RangeError(
      'Binary protocol supports only non-negative safe integers, got ' + value
    )
  }
  let bytes = []
  do {
    let byte = value & 0x7f
    value = Math.floor(value / 128)
    if (value > 0) byte |= 0x80
    bytes.push(byte)
  } while (value > 0)
  return bytes
}

function checkSize(buf, offset, size) {
  if (size > buf.length - offset) {
    throw new BinaryDecodeError('Unexpected end of message')
  }
}

function decodeVarint(buf, offset) {
  let value = 0
  let multiplier = 1
  for (let i = 0; i < MAX_VARINT_BYTES; i++) {
    checkSize(buf, offset, 1)
    let byte = buf[offset++]
    value += (byte & 0x7f) * multiplier
    if ((byte & 0x80) === 0) {
      if (!isUnsigned(value)) {
        throw new BinaryDecodeError('Number is too big')
      }
      return [value, offset]
    }
    multiplier *= 128
  }
  throw new BinaryDecodeError('Number is too long')
}

// Every item takes at least 1 byte, so the rest of the message limits
// the number of items too
function decodeSize(buf, offset, max) {
  let [size, pos] = decodeVarint(buf, offset)
  if (size > max) {
    throw new BinaryDecodeError('Size is over the limit')
  }
  checkSize(buf, pos, size)
  return [size, pos]
}

function encodeSigned(value) {
  return encodeVarint(value < 0 ? -2 * value - 1 : 2 * value)
}

function decodeSigned(buf, offset) {
  let [value, pos] = decodeVarint(buf, offset)
  return [value % 2 === 1 ? -(value + 1) / 2 : value / 2, pos]
}

function encodeString(str) {
  let bytes = encoder.encode(str)
  return [...encodeVarint(bytes.length), ...bytes]
}

function decodeString(buf, offset) {
  let [length, pos] = decodeSize(buf, offset, MAX_BYTE_LENGTH)
  let str = decoder.decode(buf.subarray(pos, pos + length))
  return [str, pos + length]
}

function encodeJson(value) {
  return encodeString(value !== undefined ? JSON.stringify(value) : '')
}

function decodeJson(buf, offset) {
  let [str, pos] = decodeString(buf, offset)
  if (str === '') return [undefined, pos]
  return [JSON.parse(str), pos]
}

function decodeIdTime(ctx, shift) {
  let time = shift + ctx.baseTime
  if (!isUnsigned(time)) {
    throw new BinaryDecodeError('Wrong time in ID')
  }
  return toCompat(time)
}

function decodeActionId(ctx, buf, offset) {
  let type = buf[offset++]
  let [shift, pos] = decodeSigned(buf, offset)
  let timestamp = decodeIdTime(ctx, shift)

  // Implicit nodeId
  if (type === 10) {
    return [`${timestamp} ${ctx.remoteNodeId}`, pos]
  }

  // Explicit nodeId
  if (type === 11) {
    let [nodeId, end] = decodeString(buf, pos)
    return [`${timestamp} ${nodeId}`, end]
    /* node:coverage ignore next 3 */
  }

  throw new Error('Unknown action ID type: ' + type)
}

function decodeMeta(ctx, buf, offset) {
  let fieldCount = buf[offset++]
  let [time, pos] = decodeSigned(buf, offset)
  let [shift, pos2] = decodeSigned(buf, pos)

  let meta = { time }
  let id = decodeIdTime(ctx, shift)

  // time, shift
  if (fieldCount === 2) {
    meta.id = id
    return [meta, pos2]
  }

  // time, shift, subprotocol
  if (fieldCount === 3) {
    let [subprotocol, end] = decodeVarint(buf, pos2)
    meta.id = id
    meta.subprotocol = subprotocol
    return [meta, end]
  }

  // time, shift, nodeId, subprotocol
  if (fieldCount === 4) {
    let [nodeId, pos3] = decodeString(buf, pos2)
    let [subprotocol, end] = decodeVarint(buf, pos3)
    meta.id = id + ' ' + nodeId
    meta.subprotocol = subprotocol
    return [meta, end]
    /* node:coverage ignore next 3 */
  }

  throw new Error('Unknown meta field count: ' + fieldCount)
}

function decodeAction(ctx, buf, offset) {
  let type = buf[offset++]

  // 'j' — JSON action
  if (type === 0x6a) {
    let [length, pos] = decodeSize(buf, offset, MAX_BYTE_LENGTH)
    let json = decoder.decode(buf.subarray(pos, pos + length))
    let action = JSON.parse(json)
    let [meta, end] = decodeMeta(ctx, buf, pos + length)
    return [action, meta, end]
  }

  // 'p' — logux/processed
  if (type === 0x70) {
    let [id, pos] = decodeActionId(ctx, buf, offset)
    let [meta, end] = decodeMeta(ctx, buf, pos)
    return [{ id, type: 'logux/processed' }, meta, end]
  }

  // 'Z' — encrypted with compression, 'z' — encrypted without
  if (type === 0x5a || type === 0x7a) {
    checkSize(buf, offset, 12)
    let iv = new Uint8Array(buf.buffer, buf.byteOffset + offset, 12)
    offset += 12
    let [length, pos] = decodeSize(buf, offset, MAX_BYTE_LENGTH)
    let d = new Uint8Array(buf.buffer, buf.byteOffset + pos, length)
    let action = {
      d: new Uint8Array(d),
      iv: new Uint8Array(iv),
      type: '0'
    }
    action.compressed = type === 0x5a
    let [meta, end] = decodeMeta(ctx, buf, pos + length)
    return [action, meta, end]
  }

  // 'c' — 0/clean with id
  if (type === 0x63) {
    let [id, pos] = decodeActionId(ctx, buf, offset)
    let [meta, end] = decodeMeta(ctx, buf, pos)
    return [{ id, type: '0/clean' }, meta, end]
  }

  // 'C' — 0/clean with ids
  if (type === 0x43) {
    let [length, pos] = decodeSize(buf, offset, MAX_ITEMS)
    let ids = []
    for (let i = 0; i < length; i++) {
      let [id, next] = decodeActionId(ctx, buf, pos)
      ids.push(id)
      pos = next
    }
    let [meta, end] = decodeMeta(ctx, buf, pos)
    return [{ ids, type: '0/clean' }, meta, end]
    /* node:coverage ignore next 3 */
  }

  throw new Error('Unknown action type: ' + type)
}

function decodeMessage(ctx, buf) {
  let type = buf[0]
  let offset = 1

  // 'e' — error
  if (type === 0x65) {
    let [errorType, pos] = decodeString(buf, offset)
    let [options] = decodeJson(buf, pos)
    let msg = ['error', errorType]
    if (options !== undefined) msg.push(options)
    return msg
  }

  // 'h' — headers
  if (type === 0x68) {
    let [data] = decodeJson(buf, offset)
    return ['headers', data]
  }

  // 'c' — connect
  if (type === 0x63) {
    let [protocol, pos] = decodeVarint(buf, offset)
    let [nodeId, pos2] = decodeString(buf, pos)
    let [synced, pos3] = decodeVarint(buf, pos2)
    let [subprotocol, pos4] = decodeVarint(buf, pos3)
    let [jsonOpts] = decodeJson(buf, pos4)
    let options = jsonOpts || {}
    if (subprotocol) options.subprotocol = subprotocol
    let msg = ['connect', protocol, nodeId, synced]
    if (Object.keys(options).length > 0) msg.push(options)
    return msg
  }

  // 'C' — connected
  if (type === 0x43) {
    let [protocol, pos] = decodeVarint(buf, offset)
    let [nodeId, pos2] = decodeString(buf, pos)
    let [start, pos3] = decodeVarint(buf, pos2)
    let [end, pos4] = decodeVarint(buf, pos3)
    let [subprotocol, pos5] = decodeVarint(buf, pos4)
    let [jsonOpts] = decodeJson(buf, pos5)
    let options = jsonOpts || {}
    if (subprotocol) options.subprotocol = subprotocol
    let msg = ['connected', protocol, nodeId, [start, end]]
    if (Object.keys(options).length > 0) msg.push(options)
    return msg
  }

  // 'p' — ping
  if (type === 0x70) {
    let [synced] = decodeVarint(buf, offset)
    return ['ping', synced]
  }

  // 'P' — pong
  if (type === 0x50) {
    let [synced] = decodeVarint(buf, offset)
    return ['pong', synced]
  }

  // 's' — sync
  if (type === 0x73) {
    let [synced, pos] = decodeVarint(buf, offset)
    let [count, pos2] = decodeSize(buf, pos, MAX_ITEMS)
    let msg = ['sync', synced]
    for (let i = 0; i < count; i++) {
      let [action, meta, end] = decodeAction(ctx, buf, pos2)
      msg.push(action, meta)
      pos2 = end
    }
    return msg
  }

  // 'S' — synced
  if (type === 0x53) {
    let [synced] = decodeVarint(buf, offset)
    return ['synced', synced]
  }

  // 'r' — ready
  if (type === 0x72) {
    let [added] = decodeVarint(buf, offset)
    return ['ready', added]
  }

  // 'd' — debug
  if (type === 0x64) {
    let [debugType, pos] = decodeString(buf, offset)
    let [data] = decodeJson(buf, pos)
    return ['debug', debugType, data]
  }

  throw new Error('Unknown message type: ' + type)
}

function encodeActionId(ctx, id) {
  let shift = idToTime(id) - ctx.baseTime
  let nodeId = id.split(' ')[1]

  if (nodeId === ctx.localNodeId) {
    return [10, ...encodeSigned(shift)] // Implicit nodeId
  }

  return [
    11, // Explicit nodeId
    ...encodeSigned(shift),
    ...encodeString(nodeId)
  ]
}

function encodeMeta(ctx, meta) {
  let nodeId = meta.id.split(' ')[1]
  let shift = idToTime(meta.id) - ctx.baseTime

  let hasSubprotocol =
    meta.subprotocol !== undefined &&
    meta.subprotocol !== ctx.connectedSubprotocol

  if (nodeId !== undefined) {
    return [
      4, // time, shift, nodeId, subprotocol
      ...encodeSigned(meta.time),
      ...encodeSigned(shift),
      ...encodeString(nodeId),
      ...encodeVarint(
        meta.subprotocol !== undefined
          ? meta.subprotocol
          : ctx.connectedSubprotocol
      )
    ]
  }

  if (hasSubprotocol) {
    return [
      3, // time, shift, subprotocol
      ...encodeSigned(meta.time),
      ...encodeSigned(shift),
      ...encodeVarint(meta.subprotocol)
    ]
  }

  return [
    2, // time, shift
    ...encodeSigned(meta.time),
    ...encodeSigned(shift)
  ]
}

function encodeAction(ctx, action, meta) {
  // 'p' — logux/processed
  if (action.type === 'logux/processed') {
    return [0x70, ...encodeActionId(ctx, action.id), ...encodeMeta(ctx, meta)]
  }

  // 'c' — 0/clean with id
  if (action.type === '0/clean' && action.id !== undefined) {
    return [0x63, ...encodeActionId(ctx, action.id), ...encodeMeta(ctx, meta)]
  }

  // 'C' — 0/clean with ids
  if (action.type === '0/clean' && action.ids !== undefined) {
    let ids = []
    for (let id of action.ids) {
      ids.push(...encodeActionId(ctx, id))
    }
    return [
      0x43,
      ...encodeVarint(action.ids.length),
      ...ids,
      ...encodeMeta(ctx, meta)
    ]
  }

  // 'Z' or 'z' — encrypted 0 action
  if (action.type === '0' && action.iv instanceof Uint8Array) {
    let typeByte = action.compressed ? 0x5a : 0x7a
    return [
      typeByte,
      ...action.iv,
      ...encodeVarint(action.d.length),
      ...action.d,
      ...encodeMeta(ctx, meta)
    ]
  }

  // 'j' — JSON action (default)
  let jsonBytes = encoder.encode(JSON.stringify(action))
  return [
    0x6a,
    ...encodeVarint(jsonBytes.length),
    ...jsonBytes,
    ...encodeMeta(ctx, meta)
  ]
}

function encodeMessage(ctx, message) {
  let type = message[0]
  let bytes

  switch (type) {
    case 'connect': {
      let options = message[4] || {}
      let { subprotocol, ...rest } = options
      bytes = [
        0x63, // 'c'
        ...encodeVarint(message[1]),
        ...encodeString(message[2]),
        ...encodeVarint(message[3]),
        ...encodeVarint(subprotocol || 0),
        ...encodeJson(Object.keys(rest).length > 0 ? rest : undefined)
      ]
      break
    }
    case 'connected': {
      let options = message[4] || {}
      let { subprotocol, ...rest } = options
      bytes = [
        0x43, // 'C'
        ...encodeVarint(message[1]),
        ...encodeString(message[2]),
        ...encodeVarint(message[3][0]),
        ...encodeVarint(message[3][1]),
        ...encodeVarint(subprotocol || 0),
        ...encodeJson(Object.keys(rest).length > 0 ? rest : undefined)
      ]
      break
    }
    case 'debug': {
      bytes = [
        0x64, // 'd'
        ...encodeString(message[1]),
        ...encodeJson(message[2])
      ]
      break
    }
    case 'error': {
      bytes = [
        0x65, // 'e'
        ...encodeString(message[1]),
        ...encodeJson(message[2])
      ]
      break
    }
    case 'headers': {
      bytes = [
        0x68, // 'h'
        ...encodeJson(message[1])
      ]
      break
    }
    case 'ping': {
      bytes = [0x70 /* 'p' */, ...encodeVarint(message[1])]
      break
    }
    case 'pong': {
      bytes = [0x50 /* 'P' */, ...encodeVarint(message[1])]
      break
    }
    case 'ready': {
      bytes = [0x72 /* 'r' */, ...encodeVarint(message[1])]
      break
    }
    case 'sync': {
      let actionCount = (message.length - 2) / 2
      bytes = [
        0x73, // 's'
        ...encodeVarint(message[1]),
        ...encodeVarint(actionCount)
      ]
      for (let i = 2; i < message.length; i += 2) {
        // Spread as arguments breaks the stack on a big action
        for (let byte of encodeAction(ctx, message[i], message[i + 1])) {
          bytes.push(byte)
        }
      }
      break
    }
    case 'synced': {
      bytes = [0x53 /* 'S' */, ...encodeVarint(message[1])]
      break
    }
    /* node:coverage ignore next 2 */
    default:
      throw new Error('Unknown message type: ' + type)
  }

  return new Uint8Array(bytes)
}

function trackMessage(ctx, message, outgoing) {
  let type = message[0]
  if (type === 'connect') {
    if (outgoing) {
      ctx.localNodeId = message[2]
    } else {
      ctx.remoteNodeId = message[2]
    }
  } else if (type === 'connected') {
    if (outgoing) {
      ctx.localNodeId = message[2]
      ctx.baseTime = message[3][1]
    } else {
      ctx.remoteNodeId = message[2]
      ctx.baseTime = message[3][1]
    }
    let options = message[4] || {}
    ctx.connectedSubprotocol = options.subprotocol || 0
  }
}

export class WsBinaryConnection extends WsConnection {
  constructor(url, Class, opts) {
    super(url, Class, opts)
    this.baseTime = 0
    this.localNodeId = undefined
    this.remoteNodeId = undefined
    this.connectedSubprotocol = 0
    this.textMode = false
  }

  init(ws) {
    super.init(ws)
    ws.binaryType = 'arraybuffer'
    ws.onmessage = event => {
      let data = event.data
      try {
        let message
        if (typeof data === 'string') {
          this.textMode = true
          message = JSON.parse(data)
        } else {
          let buf = new Uint8Array(data)
          if (buf[0] === 0x5b) {
            // '[' — text protocol in binary frame
            this.textMode = true
            message = JSON.parse(decoder.decode(buf))
          } else {
            this.textMode = false
            message = decodeMessage(this, buf)
          }
        }
        trackMessage(this, message, false)
        this.emitter.emit('message', message)
      } catch (e) {
        if (typeof data === 'string') {
          this.error(data, e)
        } else {
          let hex = Array.from(new Uint8Array(data).subarray(0, 20), b => {
            return b.toString(16).padStart(2, '0')
          }).join(' ')
          this.error(hex, e)
        }
      }
    }
  }

  send(message) {
    if (this.ws && this.ws.readyState === this.ws.OPEN) {
      trackMessage(this, message, true)
      if (this.textMode) {
        this.ws.send(JSON.stringify(message))
      } else {
        this.ws.send(encodeMessage(this, message))
      }
    } else {
      this.disconnect()
    }
  }
}
