'use strict';

const { createRequire } = require('node:module');
const { join } = require('node:path');

const { electron, node, modules } = process.versions;
if (electron !== '22.3.27' || node !== '16.17.1' || modules !== '110') {
  throw new Error('VERIFY_ELECTRON_NODE_VERSION_MISMATCH');
}

const localRequire = createRequire(join(process.cwd(), 'package.json'));
const HasteMap = localRequire('jest-haste-map').default;
if (typeof HasteMap?.prototype?._persist !== 'function') {
  throw new Error('VERIFY_ELECTRON_JEST_CACHE_HOOK_MISSING');
}
// Electron 22 on Linux traps during V8 teardown after serializing larger Jest
// file indexes. The index can be rebuilt in memory. Leave Jest discovery,
// transforms, results and product-runtime V8 APIs in place.
HasteMap.prototype._persist = () => {};

localRequire('jest').run(process.argv.slice(2));
