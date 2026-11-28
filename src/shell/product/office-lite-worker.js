'use strict';
const { parentPort, workerData } = require('worker_threads');
(async () => {
  try {
    if (workerData.action === 'index_check' || workerData.action === 'index_search') {
      const { processIndexRequest } = require('./a9-document-index');
      parentPort.postMessage({ ok: true, result: processIndexRequest(workerData) });
      return;
    }
    if (['extract', 'diff', 'parse_index'].includes(workerData.action)) {
      const { processDocumentRequest } = require('./a9-document-parser');
      parentPort.postMessage({ ok: true, result: processDocumentRequest(workerData) });
      return;
    }
    const { processOffice } = require('./office-lite-engine');
    if (workerData.buffer) workerData.buffer = Buffer.from(workerData.buffer);
    parentPort.postMessage({ ok: true, result: await processOffice(workerData) });
  } catch (error) {
    const code = /^A9_(?:OFFICE|DOCUMENT)_[A-Z_]+$/.test(String(error.code || '')) ? error.code : 'A9_OFFICE_INVALID_DOCUMENT';
    parentPort.postMessage({ ok: false, error: { code, message: code } });
  } finally { parentPort.close(); }
})();
