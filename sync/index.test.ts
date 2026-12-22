import { deepStrictEqual, equal } from 'node:assert'
import { afterEach, test } from 'node:test'
import { setTimeout } from 'node:timers/promises'

import {
  type Action,
  type BaseNode,
  ClientNode,
  MemoryStore,
  type Meta,
  type NodeOptions,
  ServerNode,
  type TestLog,
  TestPair,
  TestTime
} from '../index.js'

let destroyable: TestPair

afterEach(() => {
  destroyable.leftNode.destroy()
  destroyable.rightNode.destroy()
})

function privateMethods(obj: object): any {
  return obj
}

function whenReady(node: BaseNode<object, TestLog>): Promise<void> {
  if (node.remoteReady) return Promise.resolve()
  return new Promise(resolve => {
    node.on('ready', resolve)
  })
}

class BrokenStore extends MemoryStore {
  override add(): Promise<(false | Meta)[]> {
    return Promise.reject(new Error('Disk error'))
  }
}

// The failure is slow enough for `ready` message to be received
// before the log will report the error
class SlowBrokenStore extends MemoryStore {
  override add(): Promise<(false | Meta)[]> {
    return new Promise((resolve, reject) => {
      globalThis.setTimeout(() => {
        reject(new Error('Disk error'))
      }, 20)
    })
  }
}

function createStoreNodes(
  store?: MemoryStore,
  serverOpts: NodeOptions = {}
): [ClientNode<object, TestLog>, ServerNode, TestPair] {
  let time = new TestTime()
  let pair = new TestPair()

  destroyable = pair
  let client = new ClientNode<object, TestLog>(
    'client:1',
    time.nextLog({ nodeId: 'client:1', store }),
    pair.left,
    {
      fixTime: false,
      // Like `encryptActions()` in Logux Client
      onReceive: (action: Action, meta: Meta) => [action, meta],
      ping: 0,
      timeout: 0
    }
  )
  let server = new ServerNode('server:1', time.nextLog(), pair.right, {
    ping: 0,
    timeout: 0,
    ...serverOpts
  })
  pair.leftNode = client
  pair.rightNode = server
  return [client, server, pair]
}

function syncActions(message: any): any[] {
  return message.slice(2).filter((_: unknown, i: number) => i % 2 === 0)
}

// Like `cleanMeta()` in Logux Client, which removes `added` before sending
function dropAdded(meta: Meta): Meta {
  return { id: meta.id, reasons: meta.reasons, time: meta.time } as Meta
}

function createPair(opts: NodeOptions = {}): TestPair {
  let time = new TestTime()
  let log1 = time.nextLog()
  let log2 = time.nextLog()
  let pair = new TestPair()

  destroyable = pair

  log1.on('preadd', (action, meta) => {
    meta.reasons = ['t']
  })
  log2.on('preadd', (action, meta) => {
    meta.reasons = ['t']
  })

  pair.leftNode = new ClientNode('client', log1, pair.left, {
    fixTime: false,
    ...opts
  })
  pair.rightNode = new ServerNode('server', log2, pair.right)

  return pair
}

async function createTest(
  before?: (testPair: TestPair) => void,
  opts: NodeOptions = {}
): Promise<TestPair> {
  let pair = createPair(opts)
  before?.(pair)
  pair.left.connect()
  await pair.leftNode.waitFor('synchronized')
  await Promise.all([whenReady(pair.leftNode), whenReady(pair.rightNode)])
  pair.clear()
  privateMethods(pair.leftNode).baseTime = 0
  privateMethods(pair.rightNode).baseTime = 0
  return pair
}

test('sends sync messages', async () => {
  let actionA = { type: 'a' }
  let actionB = { type: 'b' }
  let pair = await createTest()
  pair.leftNode.log.add(actionA)
  await pair.wait('left')
  deepStrictEqual(pair.leftSent, [
    ['sync', 1, actionA, { id: '2 test1', reasons: ['t'], time: 3 }]
  ])
  deepStrictEqual(pair.rightSent, [['synced', 1]])

  pair.rightNode.log.add(actionB)
  await pair.wait('right')
  deepStrictEqual(pair.leftSent, [
    ['sync', 1, actionA, { id: '2 test1', reasons: ['t'], time: 3 }],
    ['synced', 2]
  ])
  deepStrictEqual(pair.rightSent, [
    ['synced', 1],
    ['sync', 2, actionB, { id: '3 test2', reasons: ['t'], time: 4 }]
  ])
})

test('uses last added on non-added action', async () => {
  let pair = await createTest()
  pair.leftNode.log.on('preadd', (action, meta) => {
    meta.reasons = []
  })
  pair.leftNode.log.add({ type: 'a' })
  await pair.wait('left')
  deepStrictEqual(pair.leftSent, [
    ['sync', 0, { type: 'a' }, { id: '2 test1', reasons: [], time: 3 }]
  ])
})

test('checks sync types', async () => {
  let wrongs = [
    ['sync'],
    ['sync', 0, { type: 'a' }],
    ['sync', 0, null, { id: '1 node', time: 0 }],
    ['sync', 0, { type: 'a' }, null],
    ['sync', 0, { type: 'a' }, []],
    ['sync', 0, { type: 'a' }, {}],
    ['sync', 0, { type: 'a' }, { id: 0 }],
    ['sync', 0, { type: 'a' }, { time: 0 }],
    ['sync', 0, { type: 'a' }, { id: 0, time: '0' }],
    ['sync', 0, { type: 'a' }, { id: [0], time: 0 }],
    ['sync', 0, { type: 'a' }, { id: [0, 'node'], time: 0 }],
    ['sync', 0, { type: 'a' }, { id: 1, time: 0 }],
    ['sync', 0, {}, { id: '1 node', time: 0 }],
    ['synced'],
    ['synced', 'abc']
  ]
  await Promise.all(
    wrongs.map(async msg => {
      let pair = await createTest()
      pair.leftNode.catch(() => true)
      // @ts-expect-error
      pair.leftNode.send(msg)
      await pair.wait('left')
      equal(pair.rightNode.connected, false)
      deepStrictEqual(pair.rightSent, [
        ['error', 'wrong-format', JSON.stringify(msg)]
      ])
    })
  )
})

test('synchronizes actions', async () => {
  let pair = await createTest()
  pair.leftNode.log.add({ type: 'a' })
  await pair.wait('left')
  deepStrictEqual(pair.leftNode.log.actions(), [{ type: 'a' }])
  deepStrictEqual(pair.leftNode.log.actions(), pair.rightNode.log.actions())
  pair.rightNode.log.add({ type: 'b' })
  await pair.wait('right')
  deepStrictEqual(pair.leftNode.log.actions(), [{ type: 'a' }, { type: 'b' }])
  deepStrictEqual(pair.leftNode.log.actions(), pair.rightNode.log.actions())
})

test('remembers synced added', async () => {
  let pair = await createTest()
  equal(pair.leftNode.lastSent, 0)
  equal(pair.leftNode.lastReceived, 0)
  pair.leftNode.log.add({ type: 'a' })
  await pair.wait('left')
  equal(pair.leftNode.lastSent, 1)
  equal(pair.leftNode.lastReceived, 0)
  pair.rightNode.log.add({ type: 'b' })
  await pair.wait('right')
  equal(pair.leftNode.lastSent, 1)
  equal(pair.leftNode.lastReceived, 2)
  equal(privateMethods(pair.leftNode.log.store).lastSent, 1)
  equal(privateMethods(pair.leftNode.log.store).lastReceived, 2)
})

test('filters output actions', async () => {
  let pair = await createTest(async created => {
    created.leftNode.options.onSend = async (action, meta) => {
      equal(typeof meta.id, 'string')
      equal(typeof meta.time, 'number')
      equal(typeof meta.added, 'number')
      if (action.type === 'b') {
        return [action, meta]
      } else {
        return false
      }
    }
    await Promise.all([
      created.leftNode.log.add({ type: 'a' }),
      created.leftNode.log.add({ type: 'b' })
    ])
  })
  deepStrictEqual(pair.rightNode.log.actions(), [{ type: 'b' }])
  await Promise.all([
    pair.leftNode.log.add({ type: 'a' }),
    pair.leftNode.log.add({ type: 'b' })
  ])
  await pair.wait('left')
  deepStrictEqual(pair.rightNode.log.actions(), [{ type: 'b' }, { type: 'b' }])
})

test('maps output actions', async () => {
  let pair = await createTest()
  pair.leftNode.options.onSend = async (action, meta) => {
    equal(typeof meta.id, 'string')
    equal(typeof meta.time, 'number')
    equal(typeof meta.added, 'number')
    return [{ type: action.type + '1' }, meta]
  }
  pair.leftNode.log.add({ type: 'a' })
  await pair.wait('left')
  deepStrictEqual(pair.leftNode.log.actions(), [{ type: 'a' }])
  deepStrictEqual(pair.rightNode.log.actions(), [{ type: 'a1' }])
})

test('filters input actions', async () => {
  let pair = await createTest(created => {
    created.rightNode.options.onReceive = async (action, meta) => {
      equal(typeof meta.id, 'string')
      equal(typeof meta.time, 'number')
      if (action.type !== 'c') {
        return [action, meta]
      } else {
        return false
      }
    }
    created.leftNode.log.add({ type: 'a' })
    created.leftNode.log.add({ type: 'b' })
    created.leftNode.log.add({ type: 'c' })
  })
  deepStrictEqual(pair.leftNode.log.actions(), [
    { type: 'a' },
    { type: 'b' },
    { type: 'c' }
  ])
  deepStrictEqual(pair.rightNode.log.actions(), [{ type: 'a' }, { type: 'b' }])
})

test('maps input actions', async () => {
  let pair = await createTest()
  pair.rightNode.options.onReceive = async (action, meta) => {
    equal(typeof meta.id, 'string')
    equal(typeof meta.time, 'number')
    return [{ type: action.type + '1' }, meta]
  }
  pair.leftNode.log.add({ type: 'a' })
  await pair.wait('left')
  deepStrictEqual(pair.leftNode.log.actions(), [{ type: 'a' }])
  deepStrictEqual(pair.rightNode.log.actions(), [{ type: 'a1' }])
})

test('handles error in onReceive', async () => {
  let error = new Error('test')
  let catched: Error[] = []

  let pair = await createTest()
  pair.rightNode.options.onReceive = () => {
    throw error
  }
  pair.rightNode.catch(e => {
    catched.push(e)
  })
  pair.leftNode.log.add({ type: 'a' })

  await setTimeout(50)
  deepStrictEqual(catched, [error])
})

test('reports errors during initial output filter', async () => {
  let error = new Error('test')
  let catched: Error[] = []
  let pair = createPair()
  pair.rightNode.log.add({ type: 'a' })
  pair.rightNode.catch(e => {
    catched.push(e)
  })
  pair.rightNode.options.onSend = async () => {
    throw error
  }
  pair.left.connect()
  await setTimeout(50)
  deepStrictEqual(catched, [error])
})

test('reports errors during output filter', async () => {
  let error = new Error('test')
  let catched: Error[] = []
  let pair = await createTest(created => {
    created.rightNode.catch(e => {
      catched.push(e)
    })
    created.rightNode.options.onSend = async () => {
      throw error
    }
  })
  pair.rightNode.log.add({ type: 'a' })
  await setTimeout(50)
  deepStrictEqual(catched, [error])
})

test('compresses time', async () => {
  let pair = await createTest()
  privateMethods(pair.leftNode).baseTime = 100
  privateMethods(pair.rightNode).baseTime = 100
  let time = 1
  await pair.leftNode.log.add({ type: 'a' }, { id: '0 test1', time })
  await pair.leftNode.waitFor('synchronized')
  deepStrictEqual(pair.leftSent, [
    ['sync', 1, { type: 'a' }, { id: '0 test1', reasons: ['t'], time: -99 }]
  ])
  deepStrictEqual(pair.rightNode.log.entries(), [
    [{ type: 'a' }, { added: 1, id: '0 test1', reasons: ['t'], time }]
  ])
})

test('compresses IDs', async () => {
  let pair = await createTest()
  let time = 1
  await Promise.all([
    pair.leftNode.log.add({ type: 'a' }, { id: '0 client', time }),
    pair.leftNode.log.add({ type: 'b' }, { id: '0 o', time })
  ])
  await pair.leftNode.waitFor('synchronized')
  deepStrictEqual(pair.leftSent, [
    ['sync', 1, { type: 'a' }, { id: '0', reasons: ['t'], time: 1 }],
    ['sync', 2, { type: 'b' }, { id: '0 o', reasons: ['t'], time: 1 }]
  ])
  deepStrictEqual(pair.rightNode.log.entries(), [
    [{ type: 'a' }, { added: 1, id: '0 client', reasons: ['t'], time }],
    [{ type: 'b' }, { added: 2, id: '0 o', reasons: ['t'], time }]
  ])
})

test('synchronizes any meta fields', async () => {
  let a = { type: 'a' }
  let pair = await createTest()
  let time = 1
  await pair.leftNode.log.add(a, { id: '0 test1', one: 1, time })
  await pair.leftNode.waitFor('synchronized')
  deepStrictEqual(pair.leftSent, [
    ['sync', 1, a, { id: '0 test1', one: 1, reasons: ['t'], time: 1 }]
  ])
  deepStrictEqual(pair.rightNode.log.entries(), [
    [a, { added: 1, id: '0 test1', one: 1, reasons: ['t'], time }]
  ])
})

test('fixes created time', async () => {
  let pair = await createTest()
  pair.leftNode.timeFix = 10
  await Promise.all([
    pair.leftNode.log.add({ type: 'a' }, { id: '11 test1', time: 11 }),
    pair.rightNode.log.add({ type: 'b' }, { id: '2 test2', time: 2 })
  ])
  await pair.leftNode.waitFor('synchronized')
  deepStrictEqual(pair.leftNode.log.entries(), [
    [{ type: 'a' }, { added: 1, id: '11 test1', reasons: ['t'], time: 11 }],
    [{ type: 'b' }, { added: 2, id: '2 test2', reasons: ['t'], time: 12 }]
  ])
  deepStrictEqual(pair.rightNode.log.entries(), [
    [{ type: 'a' }, { added: 2, id: '11 test1', reasons: ['t'], time: 1 }],
    [{ type: 'b' }, { added: 1, id: '2 test2', reasons: ['t'], time: 2 }]
  ])
})

test('supports multiple actions in sync', async () => {
  let pair = await createTest()
  privateMethods(pair.rightNode).sendSync(2, [
    [{ type: 'b' }, { added: 2, id: '2 test2', time: 2 }],
    [{ type: 'a' }, { added: 1, id: '1 test2', time: 1 }]
  ])
  await pair.wait('right')
  equal(pair.leftNode.lastReceived, 2)
  deepStrictEqual(pair.leftNode.log.entries(), [
    [{ type: 'a' }, { added: 1, id: '1 test2', reasons: ['t'], time: 1 }],
    [{ type: 'b' }, { added: 2, id: '2 test2', reasons: ['t'], time: 2 }]
  ])
})

test('should nothing happend if syncedMessage of empty syncing', async () => {
  let pair = await createTest()
  equal(privateMethods(pair.leftNode).syncing, 0)

  privateMethods(pair.leftNode).syncedMessage(1)
  equal(privateMethods(pair.leftNode).syncing, 0)
})

test('uses always latest added', async () => {
  let pair = await createTest()
  pair.leftNode.log.on('preadd', (action, meta) => {
    meta.reasons = action.type === 'a' ? ['t'] : []
  })
  privateMethods(pair.rightNode).send = () => {}
  pair.leftNode.log.add({ type: 'a' })
  await setTimeout(1)
  pair.leftNode.log.add({ type: 'b' })
  await setTimeout(1)
  equal(pair.leftSent[1]![1], 1)
})

test('keeps the wire order on slow onReceive', async () => {
  let pair = await createTest(created => {
    created.rightNode.options.onReceive = async (action, meta) => {
      if (action.type === 'a') await setTimeout(20)
      return [action, meta]
    }
  })
  await pair.leftNode.log.add([
    [{ type: 'a' }],
    [{ type: 'b' }],
    [{ type: 'c' }]
  ])
  await setTimeout(50)

  deepStrictEqual(pair.rightNode.log.actions(), [
    { type: 'a' },
    { type: 'b' },
    { type: 'c' }
  ])
})

test('changes multiple actions in map', async () => {
  let pair = await createTest(created => {
    created.leftNode.options.onSend = async (action, meta) => {
      return [{ type: action.type.toUpperCase() }, meta]
    }
    created.leftNode.log.add({ type: 'a' })
    created.leftNode.log.add({ type: 'b' })
  })
  await pair.leftNode.waitFor('synchronized')
  equal(pair.rightNode.lastReceived, 2)
  deepStrictEqual(pair.rightNode.log.actions(), [{ type: 'A' }, { type: 'B' }])
})

test('synchronizes actions on connect', async () => {
  let added: string[] = []
  let pair = await createTest()
  pair.leftNode.log.on('add', action => {
    added.push(action.type)
  })
  await Promise.all([
    pair.leftNode.log.add({ type: 'a' }),
    pair.rightNode.log.add({ type: 'b' })
  ])
  await pair.leftNode.waitFor('synchronized')
  pair.left.disconnect()
  await pair.wait('right')
  equal(pair.leftNode.lastSent, 1)
  equal(pair.leftNode.lastReceived, 1)
  await Promise.all([
    pair.leftNode.log.add({ type: 'c' }),
    pair.leftNode.log.add({ type: 'd' }),
    pair.rightNode.log.add({ type: 'e' }),
    pair.rightNode.log.add({ type: 'f' })
  ])
  await pair.left.connect()
  pair.rightNode = new ServerNode('server2', pair.rightNode.log, pair.right)
  await pair.leftNode.waitFor('synchronized')
  deepStrictEqual(pair.leftNode.log.actions(), [
    { type: 'a' },
    { type: 'b' },
    { type: 'c' },
    { type: 'd' },
    { type: 'e' },
    { type: 'f' }
  ])
  deepStrictEqual(pair.leftNode.log.actions(), pair.rightNode.log.actions())
  deepStrictEqual(added, ['a', 'b', 'c', 'd', 'e', 'f'])
})

test('sends batch of actions in a single message', async () => {
  let pair = await createTest()
  await pair.leftNode.log.add([
    [{ type: 'a' }],
    [{ type: 'b' }],
    [{ type: 'c' }]
  ])
  await pair.leftNode.waitFor('synchronized')

  equal(pair.leftSent.length, 1)
  equal(pair.leftSent[0]![0], 'sync')
  deepStrictEqual(syncActions(pair.leftSent[0]), [
    { type: 'a' },
    { type: 'b' },
    { type: 'c' }
  ])
  deepStrictEqual(pair.rightNode.log.actions(), [
    { type: 'a' },
    { type: 'b' },
    { type: 'c' }
  ])
})

test('splits big batch by actions count', async () => {
  let pair = await createTest(undefined, { syncBatch: 2 })
  await pair.leftNode.log.add([
    [{ type: 'a' }],
    [{ type: 'b' }],
    [{ type: 'c' }],
    [{ type: 'd' }],
    [{ type: 'e' }]
  ])
  await pair.leftNode.waitFor('synchronized')

  deepStrictEqual(pair.leftSent.map(syncActions), [
    [{ type: 'a' }, { type: 'b' }],
    [{ type: 'c' }, { type: 'd' }],
    [{ type: 'e' }]
  ])
  deepStrictEqual(pair.rightNode.log.actions(), [
    { type: 'a' },
    { type: 'b' },
    { type: 'c' },
    { type: 'd' },
    { type: 'e' }
  ])
})

test('keeps syncing balanced on split batch', async () => {
  let synced: number[] = []
  let pair = await createTest(
    created => {
      created.leftNode.on('synced', value => {
        synced.push(value)
      })
    },
    { syncBatch: 1 }
  )

  privateMethods(pair.rightNode).send = (): void => {}
  await pair.leftNode.log.add([[{ type: 'a' }], [{ type: 'b' }]])
  await pair.wait('right')
  equal(privateMethods(pair.leftNode).syncing, 2)

  privateMethods(pair.leftNode).syncedMessage(1)
  privateMethods(pair.leftNode).syncedMessage(2)
  equal(privateMethods(pair.leftNode).syncing, 0)
  equal(pair.leftNode.state, 'synchronized')
  deepStrictEqual(synced, [1, 2])
})

test('does not send message on fully filtered batch', async () => {
  let pair = await createTest(created => {
    created.leftNode.options.onSend = async (): Promise<false> => false
  })
  await pair.leftNode.log.add([[{ type: 'a' }], [{ type: 'b' }]])
  await setTimeout(10)

  deepStrictEqual(pair.leftSent, [])
  equal(privateMethods(pair.leftNode).syncing, 0)
})

test('keeps order on slow onSend', async () => {
  let pair = await createTest(created => {
    created.leftNode.options.onSend = async (action, meta) => {
      if (action.type === 'a') await setTimeout(20)
      return [action, meta]
    }
  })
  await pair.leftNode.log.add([
    [{ type: 'a' }],
    [{ type: 'b' }],
    [{ type: 'c' }]
  ])
  await setTimeout(50)

  equal(pair.leftSent.length, 1)
  deepStrictEqual(syncActions(pair.leftSent[0]), [
    { type: 'a' },
    { type: 'b' },
    { type: 'c' }
  ])
  deepStrictEqual(pair.rightNode.log.actions(), [
    { type: 'a' },
    { type: 'b' },
    { type: 'c' }
  ])
})

test('keeps order between batches on slow onSend', async () => {
  let pair = await createTest(created => {
    created.leftNode.options.onSend = async (action, meta) => {
      if (action.type === 'slow') await setTimeout(20)
      return [action, meta]
    }
  })
  await pair.leftNode.log.add({ type: 'slow' })
  await pair.leftNode.log.add({ type: 'fast' })
  await setTimeout(50)

  deepStrictEqual(pair.leftSent.map(syncActions), [
    [{ type: 'slow' }],
    [{ type: 'fast' }]
  ])
})

test('sends synced only after the actions are in the log', async () => {
  let delays: Promise<void>[] = []
  let received: string[] = []
  let pair = await createTest(created => {
    created.rightNode.options.onReceive = async (action, meta) => {
      let delay = setTimeout(action.type === 'slow' ? 100 : 0)
      delays.push(delay)
      await delay
      received.push(action.type)
      return [action, meta]
    }
  })

  pair.left.send(['sync', 1, { type: 'slow' }, { id: '1 client 0', time: 1 }])
  pair.left.send(['sync', 2, { type: 'fast' }, { id: '2 client 0', time: 2 }])
  await setTimeout(20)
  deepStrictEqual(pair.rightSent, [])

  await Promise.all(delays)
  await setTimeout(10)
  deepStrictEqual(received, ['fast', 'slow'])
  deepStrictEqual(pair.rightSent, [
    ['synced', 1],
    ['synced', 2]
  ])
  deepStrictEqual(pair.rightNode.log.actions(), [
    { type: 'slow' },
    { type: 'fast' }
  ])
})

test('keeps order on slow log', async () => {
  let added: string[] = []
  let pair = await createTest(created => {
    let store = created.rightNode.log.store
    let originAdd = store.add.bind(store)
    store.add = async entries => {
      for (let [action] of entries) {
        await setTimeout(action.type === 'slow' ? 100 : 0)
        added.push(action.type)
      }
      return originAdd(entries)
    }
  })

  pair.left.send(['sync', 1, { type: 'slow' }, { id: '1 client 0', time: 1 }])
  pair.left.send(['sync', 2, { type: 'fast' }, { id: '2 client 0', time: 2 }])
  await setTimeout(20)
  deepStrictEqual(added, [])
  deepStrictEqual(pair.rightSent, [])

  await setTimeout(120)
  deepStrictEqual(added, ['slow', 'fast'])
  deepStrictEqual(pair.rightSent, [
    ['synced', 1],
    ['synced', 2]
  ])
  equal(pair.rightNode.lastReceived, 2)
})

test('reports errors instead of confirming the message', async () => {
  let error = new Error('test')
  let catched: Error[] = []
  let pair = await createTest()
  pair.rightNode.catch(e => {
    catched.push(e)
  })
  pair.rightNode.log.add = () => Promise.reject(error)

  pair.left.send(['sync', 1, { type: 'a' }, { id: '1 client 0', time: 1 }])
  await setTimeout(10)

  deepStrictEqual(catched, [error])
  deepStrictEqual(pair.rightSent, [])
  equal(pair.rightNode.lastReceived, 0)
})

test('confirms the actions after they were stored', async () => {
  let [client, server, pair] = createStoreNodes()
  await server.log.add(
    { type: 'A' },
    { id: '1 server:1', reasons: ['test'], time: 1 }
  )

  await pair.left.connect()
  await new Promise<void>(resolve => {
    server.on('synced', () => {
      resolve()
    })
  })

  equal(client.log.entries().length, 1)
  equal(client.lastReceived, 1)
})

test('does not confirm the actions, which the log failed to store', async () => {
  let [client, server, pair] = createStoreNodes(new BrokenStore())
  await server.log.add(
    { type: 'A' },
    { id: '1 server:1', reasons: ['test'], time: 1 }
  )

  let confirmed = false
  server.on('synced', () => {
    confirmed = true
  })
  await pair.left.connect()
  let error = await new Promise<Error>(resolve => {
    client.catch(resolve)
  })

  equal(error.message, 'Disk error')
  equal(confirmed, false)
  // The server will send the actions again on the next connection
  equal(client.lastReceived, 0)
})

test('does not move the checkpoint by `ready` message', async () => {
  let [client, server, pair] = createStoreNodes(new SlowBrokenStore())
  await server.log.add(
    { type: 'A' },
    { id: '1 server:1', reasons: ['test'], time: 1 }
  )

  await pair.left.connect()
  let error = await new Promise<Error>(resolve => {
    client.catch(resolve)
  })
  await setTimeout(20)

  equal(error.message, 'Disk error')
  deepStrictEqual(pair.rightSent.at(-1), ['ready', 1])
  // The server will send the action again on the next connection
  equal(client.lastReceived, 0)
  equal((await client.log.store.getLastSynced()).received, 0)
})

test('does not move the checkpoint by `ping` message', async () => {
  let [client, server, pair] = createStoreNodes(new SlowBrokenStore())
  await server.log.add(
    { type: 'A' },
    { id: '1 server:1', reasons: ['test'], time: 1 }
  )

  await pair.left.connect()
  // The action is in the log write, which will fail
  await setTimeout(10)
  pair.right.send(['ping', 1])

  let error = await new Promise<Error>(resolve => {
    client.catch(resolve)
  })
  await setTimeout(20)

  equal(error.message, 'Disk error')
  // The server will send the action again on the next connection
  equal(client.lastReceived, 0)
  equal((await client.log.store.getLastSynced()).received, 0)
})

test('reports only the own actions of every split chunk', async () => {
  let pair = await createTest(undefined, { syncBatch: 2 })
  await pair.leftNode.log.add([
    [{ type: 'a' }],
    [{ type: 'b' }],
    [{ type: 'c' }],
    [{ type: 'd' }],
    [{ type: 'e' }]
  ])
  await pair.leftNode.waitFor('synchronized')

  deepStrictEqual(
    pair.leftSent.map(message => message[1]),
    [2, 4, 5]
  )
})

test('reports every split chunk with onSend, which drops added', async () => {
  let pair = await createTest(
    created => {
      created.leftNode.options.onSend = async (action, meta) => {
        return [action, dropAdded(meta)]
      }
    },
    { syncBatch: 2 }
  )
  await pair.leftNode.log.add([
    [{ type: 'a' }],
    [{ type: 'b' }],
    [{ type: 'c' }],
    [{ type: 'd' }],
    [{ type: 'e' }]
  ])
  await setTimeout(10)

  deepStrictEqual(
    pair.leftSent.map(message => message[1]),
    [2, 4, 5]
  )
  equal(pair.rightNode.lastReceived, 5)
})

test('reports every split chunk of the sync on connect', async () => {
  let pair = createPair({ syncBatch: 2 })
  pair.leftNode.options.onSend = async (action, meta) => {
    return [action, dropAdded(meta)]
  }
  await pair.leftNode.log.add([
    [{ type: 'a' }],
    [{ type: 'b' }],
    [{ type: 'c' }],
    [{ type: 'd' }],
    [{ type: 'e' }]
  ])
  pair.left.connect()
  await pair.leftNode.waitFor('synchronized')

  deepStrictEqual(
    pair.leftSent
      .filter(message => message[0] === 'sync')
      .map(message => message[1]),
    [2, 4, 5]
  )
  equal(pair.rightNode.lastReceived, 5)
})

test('reports the filtered actions in the last split chunk', async () => {
  let pair = await createTest(
    created => {
      created.leftNode.options.onSend = async (action, meta) => {
        return action.type === 'e' ? false : [action, meta]
      }
    },
    { syncBatch: 2 }
  )
  await pair.leftNode.log.add([
    [{ type: 'a' }],
    [{ type: 'b' }],
    [{ type: 'c' }],
    [{ type: 'd' }],
    [{ type: 'e' }]
  ])
  await setTimeout(10)

  deepStrictEqual(pair.leftSent.map(syncActions), [
    [{ type: 'a' }, { type: 'b' }],
    [{ type: 'c' }, { type: 'd' }]
  ])
  // The last chunk covers `e`, which `onSend()` removed
  deepStrictEqual(
    pair.leftSent.map(message => message[1]),
    [2, 5]
  )
})

test('does not lose the actions on disconnect between split chunks', async () => {
  let [client, server, pair] = createStoreNodes(undefined, { syncBatch: 2 })
  for (let i = 1; i <= 4; i++) {
    await server.log.add(
      { type: 'A' + i },
      { id: i + ' server:1', reasons: ['test'], time: i }
    )
  }

  let alive = true
  let syncs = 0
  let origin = pair.right.send.bind(pair.right)
  privateMethods(pair.right).send = (msg: any): void => {
    if (!alive) return
    // The connection dies after the first chunk of the batch
    if (msg[0] === 'sync' && ++syncs > 1) {
      alive = false
      return
    }
    origin(msg)
  }

  await pair.left.connect()
  await setTimeout(10)

  deepStrictEqual(client.log.actions(), [{ type: 'A1' }, { type: 'A2' }])
  equal(client.lastReceived, 2)
  equal((await client.log.store.getLastSynced()).received, 2)

  privateMethods(pair.right).send = origin
  pair.left.disconnect()
  await setTimeout(10)

  // Logux Server creates a new node for every connection
  let server2 = new ServerNode(
    'server:1',
    privateMethods(server).log,
    pair.right,
    {
      ping: 0,
      syncBatch: 2,
      timeout: 0
    }
  )
  pair.rightNode = server2
  await pair.left.connect()
  await whenReady(client)

  deepStrictEqual(client.log.actions(), [
    { type: 'A1' },
    { type: 'A2' },
    { type: 'A3' },
    { type: 'A4' }
  ])
  equal(client.lastReceived, 4)
})

test('does not count the actions of the lost connection', async () => {
  let pair = await createTest(created => {
    created.leftNode.options.onSend = async (action, meta) => {
      await setTimeout(10)
      return [action, meta]
    }
  })
  pair.leftNode.log.add({ type: 'a' })
  await setTimeout(1)
  pair.left.disconnect()
  await setTimeout(20)
  equal(pair.leftNode.state, 'disconnected')

  // Logux Server creates a new node for every connection
  pair.rightNode = new ServerNode('server2', pair.rightNode.log, pair.right)
  await pair.left.connect()
  await setTimeout(50)
  equal(pair.leftNode.state, 'synchronized')
  deepStrictEqual(pair.rightNode.log.actions(), [{ type: 'a' }])
})
