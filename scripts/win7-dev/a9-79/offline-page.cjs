'use strict';

const { isMainThread, parentPort, workerData, Worker } = require('worker_threads');
const { parseMhtml } = require('./offline-mhtml.cjs');
const { decodeHtml, extractHtml } = require('./offline-html.cjs');

const LIMITS = Object.freeze({ htmlBytes: 2 * 1024 * 1024, mhtmlBytes: 8 * 1024 * 1024, deadlineMs: 5_000 });
const FORMATS = Object.freeze({ '.html': 'html', '.htm': 'html', '.mhtml': 'mhtml', '.mht': 'mhtml' });
let active = false;

function failure(code) {
  return Object.assign(new Error(code), { code });
}

function validate(bytes, extension) {
  if (typeof extension !== 'string' || !Object.hasOwn(FORMATS, extension.toLowerCase())) throw failure('PAGE_FORMAT_INVALID');
  const format = FORMATS[extension.toLowerCase()];
  if (!(bytes instanceof Uint8Array) || bytes.length < 1 || bytes.length > LIMITS[format + 'Bytes']) {
    throw failure('PAGE_INPUT_LIMIT');
  }
  return format;
}

function parsePage(bytes, extension) {
  const format = validate(bytes, extension);
  const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const source = format === 'mhtml' ? parseMhtml(input, LIMITS.htmlBytes) : { bytes: input };
  const { html, charset } = decodeHtml(source.bytes, source.charset);
  return {
    schemaVersion: 1,
    kind: 'OFFLINE_PAGE_EXPORT',
    format,
    charset,
    untrustedData: true,
    ...extractHtml(html),
  };
}

async function parseOfflinePage(bytes, extension, { signal } = {}) {
  if (signal?.aborted) throw failure('PAGE_CANCELLED');
  validate(bytes, extension);
  if (active) throw failure('PAGE_BUSY');
  active = true;
  try {
    // Copy only this bounded view. Never transfer the caller's backing buffer.
    const copy = Uint8Array.from(bytes);
    const worker = new Worker(__filename, {
      workerData: { action: 'a9-79-offline-page', bytes: copy, extension },
      transferList: [copy.buffer],
      resourceLimits: { maxOldGenerationSizeMb: 48, maxYoungGenerationSizeMb: 8, stackSizeMb: 2 },
    });
    return await new Promise((resolve, reject) => {
      let result;
      let code;
      const stop = reason => {
        code ??= reason;
        // Settle only on exit, including the cancellation and timeout paths.
        void worker.terminate().catch(() => { code = 'PAGE_WORKER_FAILED'; });
      };
      const abort = () => stop('PAGE_CANCELLED');
      const timer = setTimeout(() => stop('PAGE_TIMEOUT'), LIMITS.deadlineMs);
      worker.once('message', reply => { result = reply; });
      worker.once('error', err => { code ??= err.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'PAGE_MEMORY_LIMIT' : 'PAGE_WORKER_FAILED'; });
      worker.once('exit', exitCode => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (code || exitCode !== 0 || !result?.ok) reject(failure(code || result?.code || 'PAGE_WORKER_FAILED'));
        else resolve(result.value);
      });
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
  } finally {
    active = false;
  }
}

if (!isMainThread && workerData?.action === 'a9-79-offline-page') {
  try {
    parentPort.postMessage({ ok: true, value: parsePage(workerData.bytes, workerData.extension) });
  } catch (error) {
    parentPort.postMessage({ ok: false, code: /^PAGE_[A-Z_]+$/.test(error.code || '') ? error.code : 'PAGE_PARSE_FAILED' });
  } finally {
    parentPort.close();
  }
}

module.exports = { LIMITS, parseOfflinePage };
