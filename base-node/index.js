import { createNanoEvents } from 'nanoevents'

import {
  connectedMessage,
  connectMessage,
  sendConnect,
  sendConnected
} from '../connect/index.js'
import { debugMessage, sendDebug } from '../debug/index.js'
import { errorMessage, sendError } from '../error/index.js'
import { headersMessage, sendHeaders } from '../headers/index.js'
import { LoguxError } from '../logux-error/index.js'
import { pingMessage, pongMessage, sendPing } from '../ping/index.js'
import { readyMessage, sendReady } from '../ready/index.js'
import {
  sendSync,
  sendSynced,
  syncedMessage,
  syncMessage
} from '../sync/index.js'

const NOT_TO_THROW = {
  'timeout': true,
  'wrong-protocol': true,
  'wrong-subprotocol': true
}

const BEFORE_AUTH = ['connect', 'connected', 'error', 'debug', 'headers']

function ignore() {}

function syncEvent(node, entries, added) {
  if (typeof added === 'undefined') {
    let lastAdded = node.lastAddedCache
    added = lastAdded > node.lastSent ? lastAdded : node.lastSent
  }
  // `sendSync()` takes entries from the newest to the oldest one
  node.sendSync(added, entries.toReversed())
}

export class BaseNode {
  constructor(nodeId, log, connection, options = {}) {
    this.remoteNodeId = undefined
    this.remoteProtocol = undefined
    this.remoteSubprotocol = undefined

    this.minProtocol = 7
    this.localProtocol = 7
    this.localNodeId = nodeId

    this.log = log
    this.connection = connection
    this.options = options

    if (this.options.ping && !this.options.timeout) {
      throw new Error('You must set timeout option to use ping')
    }

    this.connected = false
    this.authenticated = false
    this.unauthenticated = []

    this.timeFix = 0
    this.syncing = 0
    this.received = {}

    this.lastSent = 0
    this.lastReceived = 0
    this.receiving = undefined
    this.sending = undefined

    this.remoteReady = false
    this.readySent = false

    this.state = 'disconnected'

    this.emitter = createNanoEvents()
    this.waiting = 0
    this.throwsError = true

    this.unbind = [
      log.on('batch', entries => {
        let previous = this.sending
        let sending = Promise.all([previous, this.onAdd(entries, previous)])
        this.sending = sending.then(ignore, ignore)
      }),
      connection.on('connecting', () => {
        this.onConnecting()
      }),
      connection.on('connect', () => {
        this.onConnect()
      }),
      connection.on('message', message => {
        this.onMessage(message)
      }),
      connection.on('error', error => {
        if (error.message === 'Wrong message format') {
          this.sendError(new LoguxError('wrong-format', error.received))
          this.connection.disconnect('error')
        } else {
          this.error(error)
        }
      }),
      connection.on('disconnect', () => {
        this.onDisconnect()
      })
    ]

    this.initialized = false
    this.lastAddedCache = 0
    this.initializing = this.initialize()
    this.localHeaders = {}
    this.remoteHeaders = {}
  }

  catch(listener) {
    this.throwsError = false
    let unbind = this.on('error', listener)
    return () => {
      this.throwsError = true
      unbind()
    }
  }

  delayPing() {
    if (!this.options.ping) return
    if (this.pingTimeout) clearTimeout(this.pingTimeout)

    this.pingTimeout = setTimeout(() => {
      if (this.connected && this.authenticated) this.sendPing()
    }, this.options.ping)
  }

  destroy() {
    if (this.connection.destroy) {
      this.connection.destroy()
    } else if (this.connected) {
      this.connection.disconnect('destroy')
    }
    for (let i of this.unbind) i()
    clearTimeout(this.pingTimeout)
    this.endTimeout()
  }

  duilianMessage(line) {
    if (DUILIANS[line]) {
      this.send(['duilian', DUILIANS[line]])
    }
  }

  endTimeout() {
    if (this.waiting === 0) return
    this.waiting -= 1
    clearTimeout(this.timeout)
    this.timeout = undefined
    if (this.waiting > 0) this.runTimeout()
  }

  error(err) {
    this.emitter.emit('error', err)
    this.connection.disconnect('error')
    if (this.throwsError) {
      throw err
    }
  }

  async initialize() {
    let [synced, added] = await Promise.all([
      this.log.store.getLastSynced(),
      this.log.store.getLastAdded()
    ])
    this.initialized = true
    this.lastSent = synced.sent
    this.lastReceived = synced.received
    this.lastAddedCache = added
    if (this.connection.connected) this.onConnect()
  }

  on(event, listener) {
    return this.emitter.on(event, listener)
  }

  async onAdd(entries, previous) {
    // `ready` message reports the cache, so it should be updated
    // even for the actions, which we will not send
    for (let [, meta] of entries) {
      if (this.lastAddedCache < meta.added) {
        this.lastAddedCache = meta.added
      }
    }

    if (!this.authenticated) return

    let added
    let sending = []
    for (let entry of entries) {
      let meta = entry[1]
      if (this.received && this.received[meta.id]) {
        delete this.received[meta.id]
        continue
      }

      if (typeof meta.added !== 'undefined') {
        if (typeof added === 'undefined' || meta.added > added) {
          added = meta.added
        }
      }
      sending.push(entry)
    }

    if (sending.length === 0) return

    if (this.options.onSend) {
      let results
      try {
        results = await Promise.all(
          sending.map(([action, meta]) => this.options.onSend(action, meta))
        )
      } catch (e) {
        this.error(e)
        return
      }
      await previous
      if (!this.authenticated) return
      let filtered = []
      for (let i = 0; i < results.length; i++) {
        let result = results[i]
        if (!result) continue
        filtered.push([result[0], { ...result[1], added: sending[i][1].added }])
      }
      if (filtered.length > 0) syncEvent(this, filtered, added)
    } else {
      syncEvent(this, sending, added)
    }
  }

  onConnect() {
    this.delayPing()
    this.connected = true
  }

  onConnecting() {
    this.setState('connecting')
  }

  onDisconnect() {
    this.waiting = 0
    clearTimeout(this.timeout)
    this.timeout = undefined
    if (this.pingTimeout) clearTimeout(this.pingTimeout)
    this.authenticated = false
    this.connected = false
    this.syncing = 0
    this.remoteReady = false
    this.readySent = false
    this.setState('disconnected')
  }

  onMessage(msg) {
    this.delayPing()
    let name = msg[0]

    if (!this.authenticated && !BEFORE_AUTH.includes(name)) {
      this.unauthenticated.push(msg)
      return
    }

    this[name + 'Message'](...msg.slice(1))
  }

  async saveReceived(value) {
    await this.receiving
    if (this.connected) this.setLastReceived(value)
  }

  send(msg) {
    if (!this.connected) return
    this.delayPing()
    try {
      this.connection.send(msg)
    } catch (e) {
      this.error(e)
    }
  }

  sendDuilian() {
    this.send(['duilian', Object.keys(DUILIANS)[0]])
  }

  checkSynchronized() {
    if (this.syncing === 0 && this.remoteReady) {
      this.setState('synchronized')
    }
  }

  setLastReceived(value) {
    if (this.lastReceived < value) {
      this.lastReceived = value
      this.log.store.setLastSynced({ received: value })
    }
  }

  setLastSent(value) {
    if (this.lastSent < value) {
      this.lastSent = value
      this.log.store.setLastSynced({ sent: value })
    }
  }

  setLocalHeaders(headers) {
    this.localHeaders = headers
    if (this.connected) {
      this.sendHeaders(headers)
    }
  }

  setState(state) {
    if (this.state !== state) {
      this.state = state
      this.emitter.emit('state')
    }
  }

  runTimeout() {
    let ms = this.options.timeout
    this.timeout = setTimeout(() => {
      if (this.connected) this.connection.disconnect('timeout')
      this.syncError('timeout', ms)
    }, ms)
  }

  // Only `connect` and `ping` wait for an answer. The remote node answers
  // in order, so one timer for the oldest unanswered message is enough
  startTimeout() {
    if (!this.options.timeout) return
    this.waiting += 1
    if (!this.timeout) this.runTimeout()
  }

  syncError(type, options, received) {
    let err = new LoguxError(type, options, received)
    this.emitter.emit('error', err)
    if (!NOT_TO_THROW[type] && this.throwsError) {
      throw err
    }
  }

  syncFilter() {
    return true
  }

  async syncSince(lastSynced) {
    let data = await this.syncSinceQuery(lastSynced)
    if (!this.connected) return
    if (data.entries.length > 0) {
      this.sendSync(data.added, data.entries)
    } else {
      this.checkSynchronized()
    }
    await this.sendReady()
  }

  async syncSinceQuery(lastSynced) {
    let promises = []
    let maxAdded = 0
    await this.log.each({ order: 'added' }, (action, meta) => {
      if (meta.added <= lastSynced) return false
      if (!this.syncFilter(action, meta)) return undefined
      if (this.options.onSend) {
        promises.push(
          (async () => {
            try {
              let result = await this.options.onSend(action, meta)
              if (result) {
                if (meta.added > maxAdded) {
                  maxAdded = meta.added
                }
                // `onSend()` can drop `added`, but every chunk of the sync
                // needs it to tell the remote node what it has received
                return [result[0], { ...result[1], added: meta.added }]
              }
              return result
            } catch (e) {
              this.error(e)
              return false
            }
          })()
        )
      } else {
        if (meta.added > maxAdded) {
          maxAdded = meta.added
        }
        promises.push(Promise.resolve([action, meta]))
      }
      return true
    })

    let entries = await Promise.all(promises)
    return {
      added: maxAdded,
      entries: entries.filter(entry => entry !== false)
    }
  }

  waitFor(state) {
    if (this.state === state) {
      return Promise.resolve()
    }
    return new Promise(resolve => {
      let unbind = this.on('state', () => {
        if (this.state === state) {
          unbind()
          resolve()
        }
      })
    })
  }
}

BaseNode.prototype.sendConnect = sendConnect
BaseNode.prototype.sendConnected = sendConnected
BaseNode.prototype.connectMessage = connectMessage
BaseNode.prototype.connectedMessage = connectedMessage

BaseNode.prototype.sendSync = sendSync
BaseNode.prototype.sendSynced = sendSynced
BaseNode.prototype.syncMessage = syncMessage
BaseNode.prototype.syncedMessage = syncedMessage

BaseNode.prototype.sendReady = sendReady
BaseNode.prototype.readyMessage = readyMessage

BaseNode.prototype.sendPing = sendPing
BaseNode.prototype.pingMessage = pingMessage
BaseNode.prototype.pongMessage = pongMessage

BaseNode.prototype.sendDebug = sendDebug
BaseNode.prototype.debugMessage = debugMessage

BaseNode.prototype.sendError = sendError
BaseNode.prototype.errorMessage = errorMessage

BaseNode.prototype.sendHeaders = sendHeaders
BaseNode.prototype.headersMessage = headersMessage

const DUILIANS = {
  金木水火土: '板城烧锅酒'
}
