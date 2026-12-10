/**
 * Zero-dependency deterministic property-based testing, shrinking, and bounded
 * BFS state-machine exploration harness (Node 16.17.1+ / Node 20.17.0 compatible).
 */

export class SeededRng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
    if (this.state === 0) this.state = 0x6d2b79f5;
  }

  /** Uniform float in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Uniform integer in [min, max] inclusive. */
  int(min: number, max: number): number {
    if (max <= min) return min;
    return min + Math.floor(this.next() * (max - min + 1));
  }

  bool(probability = 0.5): boolean {
    return this.next() < probability;
  }

  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)];
  }

  string(alphabet: readonly string[], minLen: number, maxLen: number): string {
    const len = this.int(minLen, maxLen);
    let out = '';
    for (let i = 0; i < len; i += 1) {
      out += this.pick(alphabet);
    }
    return out;
  }

  /** Partition a length into random non-empty slices (plus optional empty slices). */
  partition(length: number, maxParts: number, allowEmpty = false): number[] {
    if (length === 0) return allowEmpty ? [0] : [];
    const parts = this.int(1, Math.max(1, Math.min(maxParts, length)));
    const cuts = new Set<number>([0, length]);
    for (let i = 0; i < parts - 1; i += 1) {
      cuts.add(this.int(1, length - 1));
    }
    const sorted = Array.from(cuts).sort((a, b) => a - b);
    const sizes: number[] = [];
    for (let i = 1; i < sorted.length; i += 1) {
      sizes.push(sorted[i] - sorted[i - 1]);
      if (allowEmpty && this.bool(0.15)) sizes.push(0);
    }
    return sizes;
  }
}

/** Delta-debugging shrinker for sequences: halves, drops elements, then shrinks elements. */
export function shrinkSequence<T>(items: readonly T[], shrinkItem?: (item: T) => T[]): T[][] {
  const candidates: T[][] = [];
  if (items.length === 0) return candidates;
  candidates.push([]);
  if (items.length > 1) {
    const mid = Math.floor(items.length / 2);
    candidates.push(items.slice(0, mid));
    candidates.push(items.slice(mid));
    for (let i = 0; i < items.length; i += 1) {
      candidates.push([...items.slice(0, i), ...items.slice(i + 1)]);
    }
  }
  if (shrinkItem) {
    for (let i = 0; i < items.length; i += 1) {
      for (const smaller of shrinkItem(items[i])) {
        const copy = items.slice();
        copy[i] = smaller;
        candidates.push(copy);
      }
    }
  }
  return candidates;
}

/** Shrink chunk splits by merging adjacent chunks. */
export function shrinkChunkSizes(sizes: readonly number[]): number[][] {
  const candidates: number[][] = [];
  if (sizes.length <= 1) return candidates;
  for (let i = 0; i < sizes.length; i += 1) {
    if (sizes[i] === 0) {
      candidates.push([...sizes.slice(0, i), ...sizes.slice(i + 1)]);
    }
  }
  for (let i = 0; i < sizes.length - 1; i += 1) {
    candidates.push([...sizes.slice(0, i), sizes[i] + sizes[i + 1], ...sizes.slice(i + 2)]);
  }
  return candidates;
}

function formatValue(value: unknown): string {
  try {
    return JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? `${v.toString(10)}n` : Number.isNaN(v) ? 'NaN' : v === Infinity ? 'Infinity' : v === -Infinity ? '-Infinity' : v));
  } catch {
    return String(value);
  }
}

export class PropertyFailureError extends Error {
  readonly counterexample: unknown;
  readonly seed: number;
  readonly trial: number;
  readonly shrinkSteps: number;

  constructor(
    name: string,
    seed: number,
    trial: number,
    shrinkSteps: number,
    counterexample: unknown,
    cause: unknown,
  ) {
    const causeMsg = cause instanceof Error ? cause.message : String(cause);
    super(
      `Property "${name}" failed (seed=${seed}, trial=${trial}, shrunk=${shrinkSteps} steps)\n`
      + `Minimal counterexample: ${formatValue(counterexample)}\n`
      + `Failure: ${causeMsg}`,
    );
    this.name = 'PropertyFailureError';
    this.counterexample = counterexample;
    this.seed = seed;
    this.trial = trial;
    this.shrinkSteps = shrinkSteps;
  }
}

export function forAll<T>(options: {
  name: string;
  seed?: number;
  iterations?: number;
  maxShrinkSteps?: number;
  generate: (rng: SeededRng, trial: number) => T;
  shrink?: (value: T) => T[];
  predicate: (value: T) => void;
}): void {
  const seed = options.seed ?? 0x20261206;
  const iterations = options.iterations ?? 100;
  const maxShrinkSteps = options.maxShrinkSteps ?? 200;
  const rng = new SeededRng(seed);

  for (let trial = 0; trial < iterations; trial += 1) {
    const sample = options.generate(rng, trial);
    let failure: unknown;
    let failed = false;
    try {
      options.predicate(sample);
    } catch (err) {
      failed = true;
      failure = err;
    }
    if (!failed) continue;

    let best = sample;
    let bestFailure = failure;
    let shrinkSteps = 0;
    if (options.shrink) {
      let improved = true;
      while (improved && shrinkSteps < maxShrinkSteps) {
        improved = false;
        for (const candidate of options.shrink(best)) {
          shrinkSteps += 1;
          try {
            options.predicate(candidate);
          } catch (err) {
            best = candidate;
            bestFailure = err;
            improved = true;
            break;
          }
          if (shrinkSteps >= maxShrinkSteps) break;
        }
      }
    }
    throw new PropertyFailureError(options.name, seed, trial, shrinkSteps, best, bestFailure);
  }
}

export async function forAllAsync<T>(options: {
  name: string;
  seed?: number;
  iterations?: number;
  maxShrinkSteps?: number;
  generate: (rng: SeededRng, trial: number) => T;
  shrink?: (value: T) => T[];
  predicate: (value: T) => Promise<void>;
}): Promise<void> {
  const seed = options.seed ?? 0x20261206;
  const iterations = options.iterations ?? 50;
  const maxShrinkSteps = options.maxShrinkSteps ?? 100;
  const rng = new SeededRng(seed);

  for (let trial = 0; trial < iterations; trial += 1) {
    const sample = options.generate(rng, trial);
    let failure: unknown;
    let failed = false;
    try {
      await options.predicate(sample);
    } catch (err) {
      failed = true;
      failure = err;
    }
    if (!failed) continue;

    let best = sample;
    let bestFailure = failure;
    let shrinkSteps = 0;
    if (options.shrink) {
      let improved = true;
      while (improved && shrinkSteps < maxShrinkSteps) {
        improved = false;
        for (const candidate of options.shrink(best)) {
          shrinkSteps += 1;
          try {
            await options.predicate(candidate);
          } catch (err) {
            best = candidate;
            bestFailure = err;
            improved = true;
            break;
          }
          if (shrinkSteps >= maxShrinkSteps) break;
        }
      }
    }
    throw new PropertyFailureError(options.name, seed, trial, shrinkSteps, best, bestFailure);
  }
}

export interface BoundedModelResult {
  exploredStates: number;
  exploredTransitions: number;
  maxDepthReached: number;
  truncated: boolean;
}

/**
 * Bounded BFS model checker: explores all reachable abstract states up to
 * maxDepth / maxStates and emits the exact shortest counterexample trace.
 */
export async function exploreModelAsync<S, A>(options: {
  name: string;
  initialStates: S[];
  stateKey: (state: S) => string;
  actions: (state: S) => A[];
  step: (state: S, action: A) => Promise<S>;
  checkInvariant: (state: S, trace: A[]) => Promise<void>;
  maxDepth: number;
  maxStates: number;
}): Promise<BoundedModelResult> {
  const visited = new Set<string>();
  const queue: Array<{ state: S; trace: A[] }> = [];
  let exploredTransitions = 0;
  let maxDepthReached = 0;
  let truncated = false;

  for (const init of options.initialStates) {
    const key = options.stateKey(init);
    if (!visited.has(key)) {
      if (visited.size >= options.maxStates) {
        truncated = true;
        break;
      }
      visited.add(key);
      await options.checkInvariant(init, []);
      queue.push({ state: init, trace: [] });
    }
  }

  let head = 0;
  while (head < queue.length) {
    const { state, trace } = queue[head++];
    if (trace.length >= options.maxDepth) continue;
    for (const action of options.actions(state)) {
      const nextTrace = [...trace, action];
      exploredTransitions += 1;
      let nextState: S;
      try {
        nextState = await options.step(state, action);
        await options.checkInvariant(nextState, nextTrace);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(
          `Model "${options.name}" invariant violated at depth ${nextTrace.length}\n`
          + `Shortest trace: ${formatValue(nextTrace)}\n`
          + `Failure: ${msg}`,
        );
      }
      if (nextTrace.length > maxDepthReached) maxDepthReached = nextTrace.length;
      const key = options.stateKey(nextState);
      if (!visited.has(key)) {
        if (visited.size < options.maxStates) {
          visited.add(key);
          queue.push({ state: nextState, trace: nextTrace });
        } else {
          truncated = true;
        }
      }
    }
  }

  return {
    exploredStates: visited.size,
    exploredTransitions,
    maxDepthReached,
    truncated,
  };
}
