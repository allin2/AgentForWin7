import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const windows = process.platform === 'win32';

// Each invocation owns a process group. Never signal the caller's group.
function signalTree(pid, signal) {
  if (!pid) return false;
  if (windows) {
    if (signal === 0) return false;
    const result = spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
      shell: false, stdio: 'ignore', timeout: 5000,
    });
    return result.status === 0;
  }
  try { return process.kill(-pid, signal); }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

export async function runProcess(file, args, {
  cwd, env = process.env, maxBuffer = 16 * 1024 * 1024, label, echo = false,
  progress = message => console.error(message), onLine = () => {}, heartbeat = 15000,
} = {}) {
  const start = Date.now();
  let last = start;
  let longest = 0;
  function update(message) {
    const now = Date.now();
    longest = Math.max(longest, now - last);
    last = now;
    progress('[verify] ' + label + ' ' + message + ' ' + (now - start) + 'ms');
  }
  update('start');
  const child = spawn(file, args, {
    cwd, env: { ...env, CI: '1' }, shell: false, stdio: ['ignore', 'pipe', 'pipe'], detached: !windows,
  });
  let error, cancelled, escalation, orphanTimer;
  const output = { stdout: '', stderr: '' };
  const tree = { terminated: false, closed: false };
  const terminate = reason => {
    error ??= reason;
    if (escalation || !child.pid) return;
    try { tree.terminated = signalTree(child.pid, 'SIGTERM'); }
    catch { tree.error = 'TREE_SIGNAL_FAILED'; }
    escalation = setTimeout(() => {
      try { signalTree(child.pid, 'SIGKILL'); }
      catch { tree.error = 'TREE_KILL_FAILED'; }
    }, 2500);
  };
  const cancel = signal => { cancelled ??= signal; terminate('CANCELLED'); };
  const timer = setInterval(() => {
    if (Date.now() - last >= heartbeat) update('running');
  }, Math.min(heartbeat, 500));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, cancel);
  try {
    const closed = new Promise(resolve => {
      child.once('error', () => terminate('SUBPROCESS_START_FAILED'));
      child.once('exit', () => {
        // An inherited pipe can keep close pending after the leader has exited.
        orphanTimer = setTimeout(() => terminate('DESCENDANT_SURVIVED'), 500);
      });
      child.once('close', (status, signal) => resolve({ status, signal }));
    });
    for (const name of ['stdout', 'stderr']) {
      const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
      let bytes = 0, tail = '';
      const consume = chunk => {
        if (error) return;
        bytes += chunk?.length ?? 0;
        if (bytes > maxBuffer) return terminate('OUTPUT_LIMIT');
        try {
          const text = decoder.decode(chunk, { stream: Boolean(chunk) });
          output[name] += text;
          if (echo && text) process[name].write(text);
          const lines = (tail + text).split('\n');
          tail = chunk ? lines.pop() : '';
          for (const line of lines) {
            if (!line && !chunk) continue;
            onLine(name, line.replace(/\r$/, ''), update);
          }
        } catch { terminate('OUTPUT_INVALID'); }
      };
      child[name].on('data', consume);
      child[name].once('error', () => terminate('PIPE_FAILED'));
      child[name].once('end', () => consume());
    }
    const result = await closed;
    clearTimeout(orphanTimer);
    if (signalTree(child.pid, 0)) {
      terminate('DESCENDANT_SURVIVED');
      // Darwin can transiently return EPERM while a killed child is reaped.
      for (let i = 0; i < 60; i++) {
        await delay(50);
        try { if (!signalTree(child.pid, 0)) break; }
        catch (e) { if (e.code !== 'EPERM') throw e; }
      }
    }
    tree.closed = !tree.error && !signalTree(child.pid, 0);
    if (!tree.closed) error ??= 'TREE_UNVERIFIED';
    update(error || result.signal || result.status !== 0 ? 'failed' : 'done');
    return { ...result, ...output, tree, error, cancelled, longest_silence_ms: longest };
  } finally {
    clearInterval(timer);
    clearTimeout(orphanTimer);
    clearTimeout(escalation);
    for (const signal of ['SIGINT', 'SIGTERM']) process.off(signal, cancel);
  }
}
