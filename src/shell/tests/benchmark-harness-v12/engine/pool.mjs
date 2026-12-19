/**
 * Runs jobs with bounded concurrency (1..8).
 * Single-job errors are captured via onJobError; fatal errors abort the remaining queue.
 */
export async function runWorkerPool(items, concurrency, workerFn, { signal } = {}) {
  const limit = Math.max(1, Math.min(8, Math.trunc(concurrency || 4)));
  const results = new Array(items.length);
  let nextIndex = 0;
  let fatalError = null;
  const poolAbort = new AbortController();

  const onOuterAbort = () => {
    fatalError = fatalError ?? new Error('BATCH_ABORTED');
    poolAbort.abort();
  };
  signal?.addEventListener('abort', onOuterAbort, { once: true });

  async function worker() {
    while (true) {
      if (fatalError || poolAbort.signal.aborted) return;
      const idx = nextIndex++;
      if (idx >= items.length) return;
      try {
        results[idx] = await workerFn(items[idx], { index: idx, signal: poolAbort.signal });
      } catch (err) {
        if (err?.fatal) {
          fatalError = err;
          poolAbort.abort();
          return;
        }
        throw err;
      }
    }
  }

  try {
    const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
    await Promise.all(workers);
    return {
      results: results.filter(r => r !== undefined),
      fatalError,
      completed: results.filter(r => r !== undefined).length,
      total: items.length,
    };
  } finally {
    signal?.removeEventListener('abort', onOuterAbort);
  }
}
