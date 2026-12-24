# Change Log

This project adheres to [Semantic Versioning](http://semver.org/).

## 0.12.6

- Reduced size in JS bundle.

## 0.12.5

- Fixed server crash on special binary messages (by @sofly).

## 0.12.4

- Fixed `TypeError` on `null` in message (by @sofly).
- Improved reconnect jitter.

## 0.12.3

- Fixed actions being sent out of order when `onSend()` is asynchronous.

## 0.12.2

- Does not count the actions of the lost connection.

## 0.12.1

- Fixed `Criteria.olderThan`/`youngerThan` types.

## 0.12 ⴰ

- Moved to Protocol 7 with `ready` message.
- Changed `LogStore#add()` to accept an array of actions.
- Added `LogStore#hash()`.
- Added `ready` event and `BaseNode#remoteReady`.
- Added `ready` option to nodes to delay `ready` message.
- Changed `synchronized` state to wait for `ready` message from remote node.
- Removed timeout for `sync` and `synced` messages.
- Fixed actions order on different speed of `onReceive` processing.
- Fixed losing actions on disconnection in the middle of initial sync.
- Removed treating closed WebSocket as an error.

## 0.11.8

- Fixed sending `synced` message before action was processed.

## 0.11.7

- Fixed `isFirstOlder` types.

## 0.11.6

- Fixed export `GetOptions` and `LastSynced` from `LogStore` type.

## 0.11.5

- Removed `ActionPacker` type.

## 0.11.4

- Fixed export of `ActionPacker` type from main export.

## 0.11.3

- Fixed export of `ActionPacker` type.

## 0.11.2

- Fixed missed `exceptIndex` pair for `index` log's criteria.

## 0.11.1

- Fixed `0/clean` with `ids` in binary protocol.

## 0.11 ጨ

- Moved to Protocol 6 with binary messages support.
- Changed action ID format to more compact `time nodeId` without counter.
- Changed `Log#removeReason()` to accept an array of reasons.
- Changed `LogStore#removeReason()` to accept an array of reasons.
- Changed `LogStore#get()` to support `reason` option.
- Changed `LogStore` to require `addReason()` method.
- Changed `LogStore` to require `ids` and `index` criteria support.
- Changed `LogStore` to require keeping `Uint8Array` values in actions.
- Renamed `CompressedMeta` type to `SyncMeta`.
- Replaced `TestLog#generateId()` with `Log#now()` redefining.
- Removed Node.js 20 support.
- Added actions batches to `Log#add()`.
- Added `batch` event to `Log`.
- Added `Log#addReason()`.
- Added `Log#now()` to redefine node’s clock.
- Added `meta.indexes` with `ids` and `index` criteria to change reasons faster.
- Added `reason` option to `Log#get()`.
- Added `synced` event and `syncBatch` option to nodes.
- Added `isSameClient()` helper.
- Added `toSorted()` and `sortedToMeta()` helpers to sort actions in database.
- Added `toCompat()`, `fromCompat()`, and `idToTime()` helpers.
- Added `MetaTime` type.
- Moved types from `any` to `unknown`.

## 0.10 ꙮ

- Moved to Protocol 5 with number as subprotocol.
- Removed Node.js 18 support.

## 0.9 L·L

- Removed Node.js 16 support.
- Replaced `inMap` and `inFilter` with `onReceive`.
- Replaced `outMap` and `outFilter` to `onSend`.
- Fixed synchronization.
- Added `Criteria` and `ReadonlyListener` types to exports (by @nichoth).

## 0.8.5

- Fixed frozen pages support (by @erictheswift).

## 0.8.4

- Fixed docs.

## 0.8.3

- Fixed disconnecting `TestPair` during connection process.

## 0.8.2

- Fixed `undefined` options (by @erictheswift).

## 0.8.1

- Removed Node.js dependencies to simplify bundling.

## 0.8 Ա

- Dropped Node.js 12 support.
- Add string-based time to `isFirstOlder()`.
- Fixed action syncing order (by Tyler Han).
- Fixed behavior on disconnection in the middle of syncing (by Tyler Han).

## 0.7.3

- Increased ping timeout to solve Chrome background tab issue.

## 0.7.2

- Marked `meta` as read-only in non-`preadd` callbacks.

## 0.7.1

- Fixed re-connection delay to avoid backoff better.

## 0.7 क

- Moved project to ESM-only type. Applications must use ESM too.
- Dropped Node.js 10 support.
- Added `Log#type()`.
- Added `index` to log entries (by Eduard Aksamitov).
- Added `TestLog#keepActions()`.
- Allowed to specify action type in `Log#add()` call.
- Made `destroy` as mandatory method of `Connection`.
- Fixed types performance by replacing `type` to `interface`.

## 0.6.2

- Allow to call `MemoryStore#get()` without options (by Eduard Aksamitov).

## 0.6.1

- Fix counters comparison in `isFirstOlder`.

## 0.6 ᐁ

- Use WebSocket Protocol version 4.
- Remove `reasons: string` support. It must be always an array.
- Add `parseId()` helper.
- Add headers (by Ivan Menshykov).
- Add `MemoryStore#entries`.
- Allow to pass `undefined` to `isFirstOlder()`.
- Return unbind function from `Node#catch`.
- Rename `WsConnection#WS` to `WsConnection#Class`.
- Rename `Store` type to `LogStore`.
- Fix WebSocket connectivity.
- Improve types (by Nikolay Govorov).

## 0.5.3

- Fix types.

## 0.5.2

- Fix `Reconnect` at `changeUser` from Logux Client.

## 0.5.1

- Fix protocol version.

## 0.5 ö

- Use WebSocket Protocol version 3.
- Change `auth` callback signature.
- Rename `credentials` option to `token`.
- User ID must be always a string.
- Add support for dynamic tokens.

## 0.4.2

- Fix types.

## 0.4.1

- Fix private API for Logux Server.

## 0.4 ñ

- Add ES modules support.
- Add TypeScript definitions.
- Move API docs from JSDoc to TypeDoc.
- Mark package as side effect free.

## 0.3.5

- Fix actions double sending to the server.

## 0.3.4

- Fix React Native and React Server-Side Rendering support (by Can Rau).

## 0.3.3

- Fix JSDoc.

## 0.3.2

- Fix read-only meta keys.

## 0.3.1

- Fix using old `added` in `sync` message.

## 0.3 Ω

- Rename project from `logux-core` to `@logux/core`.
- Remove Node.js 6 and 8 support.
- Merge with `logux-sync`.
- Merge with `logux-store-tests`.
- Use sting-based `meta.id`.
- Rename `BaseSync`, `ClientSync`, `ServerSync` to `*Node`.
- Rename `SyncError` to `LoguxError`.
- Remove `missed-auth` error.
- Rename `BrowserConnection` to `WsConnection`.
- Run input map before filter.
- Add `Store#clean()` (by Arthur Kushka).
- Add `criteria.id` to `Store#removeReason`.
- Add `TestTime#lastId`.
- Add `TestLog#entries` and `TestLog#actions`.
- Use more events for `Reconnect`.
- Do not throw on `wrong-subprotocol`, `wrong-protocol`, and `timeout`.
- Allow to send debug before authentication.
- Move all Logux docs to singe place.

## 0.2.2

- Allow to set `meta.keepLast` in `preadd` event listener.

## 0.2.1

- Fix removing action with different `time` from memory store.

## 0.2 Ѣ

- Rename `meta.created` to `meta.id`.
- Rename `event` event to `add`.
- Use reasons of life API to clean log.
- Return new action `meta` in `Log#add`.
- Deny tab symbol in Node ID.
- Add `preadd` event.
- Add `TestTime`.
- Add `keepLast` option to `Log#add` (by Igor Deryabin).
- Add `meta.time` for `fixTime` feature.
- Add `isFirstOlder()` helper.
- Add `changeMeta`, `removeReason` and `byId` to store.
- Add `getLastAdded`, `getLastSynced` and `setLastSynced` method to store.
- Fix leap second problem.
- Move store tests to separated project (by Konstantin Mamaev).
- Fix docs (by Grigoriy Beziuk, Andrew Romanov and Alexey Gaziev).

## 0.1 𐤀

- Initial release.
