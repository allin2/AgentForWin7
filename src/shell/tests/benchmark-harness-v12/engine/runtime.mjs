import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
export const commands = {
  build: 'node --check subject.cjs',
  test: 'node --test --test-reporter=tap verify.cjs',
};
export const binaries = { shell: '/bin/bash', node: process.execPath };

export function openDb(path, options = {}) {
  const Database = require('better-sqlite3');
  return new Database(path, options);
}

export function childEnvironment(root) {
  return {
    PATH: [dirname(binaries.node), '/usr/bin', '/bin'].join(':'),
    TMPDIR: root, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8',
    NO_PROXY: '127.0.0.1',
  };
}

export function makeRuntime(root, shellPath = binaries.shell, options = {}) {
  const { createA9AgentRuntime } = require('../../../product/a9-agent-runtime');
  const runtime = createA9AgentRuntime({
    workspaceRoot: join(root, '工作区'), dataRoot: join(root, 'state'),
    ownerId: 'main-' + process.pid, openDatabase: openDb,
    shellOptions: { kind: 'bash', path: shellPath },
    ...(options.browser ? { browser: options.browser } : {}),
    ...(options.autoApprove ? { isAutoApproveEnabled: () => true, setAutoApprove: () => {} } : {}),
  });
  if (runtime.status !== 'ready') throw new Error('RUNTIME_PERSISTENCE_NOT_READY');
  return runtime;
}

export async function createOfficeInput(content) {
  const { processOffice } = require('../../../product/office-lite-engine');
  const output = await processOffice({ format: content.format, content, action: 'write' });
  return output.buffer;
}
