/**
 * Zero-dependency property-based & invariant tests for SseParser and ToolCallAccumulator.
 * Consumes freshly compiled `../../dist` to verify shipped Node 16 / Node 20 artifacts.
 */
import * as http from 'http';
import {
  SeededRng,
  forAll,
  shrinkChunkSizes,
  shrinkSequence,
} from './pbt-harness';
import type { SseParseOutcome, SseStreamEvent } from '../../src/provider/sse-parser';

const {
  SseParser,
  ToolCallAccumulator,
  LeadingThinkBlockFilter,
  OpenAICompatibleProvider,
  FinishReason,
  ErrorCode,
  MAX_PENDING_LINE_BYTES,
  MAX_MALFORMED_SAMPLES,
  MAX_TOOL_CALL_SLOTS,
} = require('../../dist');

const TEXT_ALPHABET = [
  'a', 'b', 'Z', '0', ' ', ':', ',', '{', '}', '[', ']', '"', '\\',
  '中', '文', '测', '试', '😀', '🚀', '🧪', '\t',
];

function buildRandomSseStream(rng: SeededRng): string {
  const lineCount = rng.int(1, 24);
  const lines: string[] = [];
  for (let i = 0; i < lineCount; i += 1) {
    const kind = rng.int(0, 9);
    const eol = rng.pick(['\n', '\r\n', '\n\n', '\r\n\r\n']);
    if (kind === 0) {
      lines.push('' + eol);
    } else if (kind === 1) {
      lines.push(':' + rng.string(TEXT_ALPHABET, 0, 12) + eol);
    } else if (kind === 2) {
      lines.push(`${rng.pick(['event', 'id', 'retry'])}: ${rng.int(0, 999)}` + eol);
    } else if (kind === 3 || kind === 4) {
      const content = rng.string(TEXT_ALPHABET, 0, 16);
      const prefix = rng.bool() ? 'data: ' : 'data:';
      const finish = rng.bool(0.15) ? rng.pick(['stop', 'length', 'tool_calls']) : null;
      lines.push(prefix + JSON.stringify({ choices: [{ delta: { content }, finish_reason: finish }] }) + eol);
    } else if (kind === 5) {
      const idx = rng.pick([0, 1, 2, -1, 0.5, 70]);
      const name = rng.string(TEXT_ALPHABET, 0, 8);
      const args = rng.string(TEXT_ALPHABET, 0, 14);
      lines.push('data: ' + JSON.stringify({
        choices: [{ delta: { tool_calls: [{ index: idx, id: `id_${i}`, function: { name, arguments: args } }] } }],
      }) + eol);
    } else if (kind === 6) {
      lines.push('data: ' + JSON.stringify({
        usage: { prompt_tokens: rng.int(0, 500), completion_tokens: rng.int(0, 500), total_tokens: rng.int(0, 1000) },
      }) + eol);
    } else if (kind === 7) {
      // Malformed JSON or primitive JSON
      lines.push('data: ' + rng.pick(['{broken', '[unclosed', 'null', '123', '"str"', 'true', '{"a":']) + eol);
    } else if (kind === 8) {
      // Lone CR embedded inside data line or unusual valid JSON shapes
      lines.push('data: ' + rng.pick(['{}', '[]', '{"choices":[null]}', '{"choices":["x"]}', '{"choices":[{"delta":null}]}', '{"usage":123}']) + eol);
    } else {
      lines.push(rng.pick(['data: [DONE]', 'data:[DONE]']) + eol);
    }
  }
  let stream = lines.join('');
  if (rng.bool(0.4)) {
    // Trailing line without newline
    stream += 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'tail中文😀' } }] });
  }
  return stream;
}

function parseBuffered(buf: Buffer, sizes: readonly number[]): {
  outcomes: SseParseOutcome[];
  sawDone: boolean;
  malformedCount: number;
  malformedSamples: string[];
} {
  const parser = new SseParser();
  const outcomes: SseParseOutcome[] = [];
  let offset = 0;
  for (const size of sizes) {
    outcomes.push(...parser.feed(buf.subarray(offset, offset + size)));
    offset += size;
  }
  if (offset < buf.length) outcomes.push(...parser.feed(buf.subarray(offset)));
  outcomes.push(...parser.finish());
  return {
    outcomes,
    sawDone: parser.sawDoneMarker,
    malformedCount: parser.malformedEventCount,
    malformedSamples: parser.malformedEvents.slice(),
  };
}

function parseStrings(str: string, sizes: readonly number[]): {
  outcomes: SseParseOutcome[];
  sawDone: boolean;
  malformedCount: number;
  malformedSamples: string[];
} {
  const parser = new SseParser();
  const outcomes: SseParseOutcome[] = [];
  let offset = 0;
  for (const size of sizes) {
    outcomes.push(...parser.feed(str.slice(offset, offset + size)));
    offset += size;
  }
  if (offset < str.length) outcomes.push(...parser.feed(str.slice(offset)));
  outcomes.push(...parser.finish());
  return {
    outcomes,
    sawDone: parser.sawDoneMarker,
    malformedCount: parser.malformedEventCount,
    malformedSamples: parser.malformedEvents.slice(),
  };
}

type ToolDelta = NonNullable<SseStreamEvent['toolCallDeltas']>[number];

interface SpecSlot {
  id: string;
  realId?: string;
  name: string;
  arguments: string;
  nameBytes: number;
  argsBytes: number;
  truncated?: boolean;
}

function runToolCallReferenceModel(
  deltas: readonly ToolDelta[],
  maxArgsBytes: number,
  maxNameBytes: number,
  maxSlots: number,
): {
  slots: Array<{ id: string; name: string; arguments: string; truncated?: boolean }>;
  slotsOverflowed: boolean;
  overflowDroppedBytes: number;
  /** ADR-0418：最后一个增量与已绑定 id 冲突；slots 为冲突前状态。 */
  idConflict?: true;
} {
  const slots = new Map<number, SpecSlot>();
  const slotById = new Map<string, number>();
  let slotsOverflowed = false;
  let overflowDroppedBytes = 0;
  let idConflict = false;
  for (const delta of deltas) {
    if (!Number.isInteger(delta.index) || delta.index < 0 || delta.index >= maxSlots) {
      slotsOverflowed = true;
      overflowDroppedBytes += Buffer.byteLength(delta.functionName || '', 'utf8')
        + Buffer.byteLength(delta.argumentsDelta || '', 'utf8')
        + Buffer.byteLength(delta.id || '', 'utf8');
      continue;
    }
    const normalizedIdx = delta.index === 0 ? 0 : delta.index; // avoid -0
    const existing: SpecSlot = slots.get(normalizedIdx) ?? {
      id: `call_${normalizedIdx}`,
      name: '',
      arguments: '',
      nameBytes: 0,
      argsBytes: 0,
    };
    if (delta.id) {
      const bound = slotById.get(delta.id);
      if ((existing.realId !== undefined && existing.realId !== delta.id) || (bound !== undefined && bound !== normalizedIdx)) {
        idConflict = true;
        break;
      }
      existing.realId = delta.id;
      existing.id = delta.id;
      slotById.set(delta.id, normalizedIdx);
    }
    if (delta.functionName) {
      const incoming = Buffer.byteLength(delta.functionName, 'utf8');
      if (existing.truncated || existing.nameBytes + incoming > maxNameBytes) {
        existing.truncated = true;
      } else {
        existing.name += delta.functionName;
        existing.nameBytes += incoming;
      }
    }
    if (delta.argumentsDelta) {
      const incoming = Buffer.byteLength(delta.argumentsDelta, 'utf8');
      if (existing.truncated) {
        // sticky
      } else if (existing.argsBytes + incoming > maxArgsBytes) {
        existing.truncated = true;
      } else {
        existing.arguments += delta.argumentsDelta;
        existing.argsBytes += incoming;
      }
    }
    slots.set(normalizedIdx, existing);
  }
  return {
    slots: Array.from(slots.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => ({
        id: v.id,
        name: v.name,
        arguments: v.arguments,
        ...(v.truncated ? { truncated: true as const } : {}),
      })),
    slotsOverflowed,
    overflowDroppedBytes,
    ...(idConflict ? { idConflict: true as const } : {}),
  };
}

describe('SSE & ToolCallAccumulator property-based invariants (dist)', () => {
  it('SSE-I1: arbitrary UTF-8 byte chunk partitions match single-buffer parse identically', () => {
    forAll<{ stream: string; sizes: number[] }>({
      name: 'SSE-I1 byte chunk split invariance',
      seed: 0x55e10001,
      iterations: 150,
      generate: (rng) => {
        const stream = buildRandomSseStream(rng);
        const buf = Buffer.from(stream, 'utf8');
        // Include aggressive 1-byte cuts splitting multi-byte UTF-8 and \r\n.
        const maxParts = rng.bool(0.3) ? buf.length : Math.min(buf.length, 32);
        return { stream, sizes: rng.partition(buf.length, maxParts, true) };
      },
      shrink: ({ stream, sizes }) => shrinkChunkSizes(sizes).map((next) => ({ stream, sizes: next })),
      predicate: ({ stream, sizes }) => {
        const buf = Buffer.from(stream, 'utf8');
        const whole = parseBuffered(buf, [buf.length]);
        const split = parseBuffered(buf, sizes);
        expect(split).toEqual(whole);
        expect(split.malformedSamples.length).toBe(Math.min(split.malformedCount, MAX_MALFORMED_SAMPLES));
        for (const sample of split.malformedSamples) {
          expect(sample.length).toBeLessThanOrEqual(200);
        }
      },
    });
  });

  it('SSE-I2: arbitrary UTF-16 string splits (including mid-surrogate-pair cuts) match single-string parse', () => {
    forAll<{ stream: string; sizes: number[] }>({
      name: 'SSE-I2 UTF-16 string and surrogate-pair split invariance',
      seed: 0x55e10002,
      iterations: 150,
      generate: (rng) => {
        const stream = buildRandomSseStream(rng);
        const maxParts = rng.bool(0.35) ? stream.length : Math.min(stream.length, 32);
        return { stream, sizes: rng.partition(stream.length, maxParts, true) };
      },
      shrink: ({ stream, sizes }) => shrinkChunkSizes(sizes).map((next) => ({ stream, sizes: next })),
      predicate: ({ stream, sizes }) => {
        const whole = parseStrings(stream, [stream.length]);
        const split = parseStrings(stream, sizes);
        expect(split).toEqual(whole);
      },
    });
  });

  it('SSE-I3: pending line byte cap G-5 enforces exact 2 MiB boundary across surrogate & multi-byte splits', () => {
    forAll<{ emojiCount: number; overBy: number; splitMidSurrogate: boolean }>({
      name: 'SSE-I3 exact pending line byte limit',
      seed: 0x55e10003,
      iterations: 40,
      generate: (rng) => ({
        emojiCount: rng.int(1, 8),
        overBy: rng.pick([0, 1, 2, 4]),
        splitMidSurrogate: rng.bool(),
      }),
      predicate: ({ emojiCount, overBy, splitMidSurrogate }) => {
        const emojiTail = '😀'.repeat(emojiCount); // 4 UTF-8 bytes each, 2 UTF-16 units each
        const tailBytes = Buffer.byteLength(emojiTail, 'utf8');
        const fillerLen = MAX_PENDING_LINE_BYTES - 1 - tailBytes + overBy;
        const line = ':' + 'x'.repeat(fillerLen) + emojiTail;
        expect(Buffer.byteLength(line, 'utf8')).toBe(MAX_PENDING_LINE_BYTES + overBy);

        // String path (optionally splitting right between high and low surrogate)
        const strParser = new SseParser();
        const cut = splitMidSurrogate ? line.length - 1 : Math.floor(line.length / 2);
        if (overBy === 0) {
          expect(strParser.feed(line.slice(0, cut))).toEqual([]);
          expect(strParser.feed(line.slice(cut) + '\n')).toEqual([{ kind: 'ignore' }]);
          expect(strParser.finish()).toEqual([]);
        } else {
          expect(() => {
            strParser.feed(line.slice(0, cut));
            strParser.feed(line.slice(cut) + '\n');
          }).toThrow(/pending line exceeds/i);
        }

        // Byte buffer path (splitting mid-4-byte UTF-8 sequence)
        const buf = Buffer.from(line + '\n', 'utf8');
        const bufCut = buf.length - 3; // mid-UTF-8 emoji
        const bufParser = new SseParser();
        if (overBy === 0) {
          expect(bufParser.feed(buf.subarray(0, bufCut))).toEqual([]);
          expect(bufParser.feed(buf.subarray(bufCut))).toEqual([{ kind: 'ignore' }]);
        } else {
          let caught: any;
          try {
            bufParser.feed(buf.subarray(0, bufCut));
            bufParser.feed(buf.subarray(bufCut));
          } catch (err) {
            caught = err;
          }
          expect(caught).toBeDefined();
          expect(caught.code).toBe(ErrorCode.INVALID_FRAME);
        }
      },
    });
  });

  it('SSE-I4: malformed event samples are capped at 20 while malformedEventCount tracks exact total', () => {
    forAll<{ badCount: number; validCount: number }>({
      name: 'SSE-I4 malformed event sample bound',
      seed: 0x55e10004,
      iterations: 60,
      generate: (rng) => ({
        badCount: rng.int(0, 60),
        validCount: rng.int(0, 20),
      }),
      predicate: ({ badCount, validCount }) => {
        const parser = new SseParser();
        for (let i = 0; i < badCount; i += 1) {
          const payload = i % 3 === 0 ? `{bad_${i}_${'z'.repeat(250)}` : i % 3 === 1 ? 'null' : '42';
          parser.feed(`data: ${payload}\n\n`);
        }
        for (let i = 0; i < validCount; i += 1) {
          parser.feed(`data: ${JSON.stringify({ choices: [{ delta: { content: `ok_${i}` } }] })}\n\n`);
        }
        parser.finish();
        expect(parser.malformedEventCount).toBe(badCount);
        expect(parser.malformedEvents.length).toBe(Math.min(badCount, MAX_MALFORMED_SAMPLES));
        for (const sample of parser.malformedEvents) {
          expect(sample.length).toBeLessThanOrEqual(200);
        }
      },
    });
  });

  it('SSE-I5: ToolCallAccumulator strictly enforces integer slot domain, maxSlots cap, byte caps, and sticky truncation', () => {
    const MAX_ARGS = 32;
    const MAX_NAME = 16;
    const MAX_SLOTS = 4;

    forAll<ToolDelta[]>({
      name: 'SSE-I5 ToolCallAccumulator G-4 bounds and integer index domain',
      seed: 0x55e10005,
      iterations: 200,
      generate: (rng) => {
        const len = rng.int(1, 25);
        const deltas: ToolDelta[] = [];
        for (let i = 0; i < len; i += 1) {
          const index = rng.pick([
            0, 1, 2, 3, 4, -1, -0,
            0.1, 0.25, 0.5, 1.5, 3.99,
            NaN, Infinity, -Infinity,
            Number.MAX_SAFE_INTEGER + 1,
          ]);
          deltas.push({
            index,
            ...(rng.bool(0.5) ? { id: `c_${rng.int(0, 9)}` } : {}),
            ...(rng.bool(0.7) ? { functionName: rng.string(['f', 'n', '中', '😀'], 1, 10) } : {}),
            ...(rng.bool(0.8) ? { argumentsDelta: rng.string(['a', 'b', '文', '🚀'], 1, 18) } : {}),
          });
        }
        return deltas;
      },
      shrink: (seq) => shrinkSequence(seq),
      predicate: (deltas) => {
        const acc = new ToolCallAccumulator(MAX_ARGS, MAX_NAME, MAX_SLOTS);
        const seenSlots = new Set<number>();
        const prevTruncated = new Map<number, { name: string; args: string }>();

        for (let i = 0; i < deltas.length; i += 1) {
          const delta = deltas[i];
          const stepSpec = runToolCallReferenceModel(deltas.slice(0, i + 1), MAX_ARGS, MAX_NAME, MAX_SLOTS);
          if (stepSpec.idConflict) {
            // ADR-0418：同槽换 id 或 id 跨槽改绑显式失败，抛出前不修改任何状态。
            expect(() => acc.apply(delta)).toThrow(/A9_GW_TOOL_CALL_ID_CONFLICT/);
            expect(acc.toArray()).toEqual(stepSpec.slots);
            expect(acc.slotsOverflowed).toBe(stepSpec.slotsOverflowed);
            expect(acc.overflowDroppedBytes).toBe(stepSpec.overflowDroppedBytes);
            break;
          }
          acc.apply(delta);
          if (Number.isInteger(delta.index) && delta.index >= 0 && delta.index < MAX_SLOTS) {
            seenSlots.add(delta.index === 0 ? 0 : delta.index);
          }
          const orderedIndices = Array.from(seenSlots).sort((a, b) => a - b);
          const current = acc.toArray();
          // Hard G-4 slot invariant after every single delta
          expect(current.length).toBeLessThanOrEqual(MAX_SLOTS);
          expect(current.length).toBe(orderedIndices.length);
          for (let pos = 0; pos < current.length; pos += 1) {
            const slot = current[pos];
            const slotIdx = orderedIndices[pos];
            expect(Buffer.byteLength(slot.name, 'utf8')).toBeLessThanOrEqual(MAX_NAME);
            expect(Buffer.byteLength(slot.arguments, 'utf8')).toBeLessThanOrEqual(MAX_ARGS);
            const prev = prevTruncated.get(slotIdx);
            if (prev) {
              expect(slot.truncated).toBe(true);
              expect(slot.name).toBe(prev.name);
              expect(slot.arguments).toBe(prev.args);
            } else if (slot.truncated) {
              prevTruncated.set(slotIdx, { name: slot.name, args: slot.arguments });
            }
          }
          expect(current).toEqual(stepSpec.slots);
          expect(acc.slotsOverflowed).toBe(stepSpec.slotsOverflowed);
          expect(acc.overflowDroppedBytes).toBe(stepSpec.overflowDroppedBytes);
        }
      },
    });
  });

  it('SSE-I8: LeadingThinkBlockFilter output and protocol errors are invariant under arbitrary UTF-16 splits', () => {
    const PIECES = ['<think>', '</think>', '<thi', 'nk>', '</th', 'ink>', '<', '/', '>', ' ', '\n', '\t', '\u3000', '\u00A0', '\uFEFF',
      'a', '中', '😀', 'think'];
    const runFilter = (text: string, sizes: readonly number[]): { visible: string; error?: string; hidden: boolean } => {
      const filter = new LeadingThinkBlockFilter();
      let visible = '';
      let offset = 0;
      try {
        for (const size of [...sizes, text.length]) {
          visible += filter.push(text.slice(offset, offset + size));
          offset = Math.min(text.length, offset + size);
        }
        visible += filter.finish();
        return { visible, hidden: filter.sawHiddenBlock };
      } catch (err: any) {
        return { visible: '', error: err.message, hidden: filter.sawHiddenBlock };
      }
    };
    forAll<{ text: string; sizes: number[] }>({
      name: 'SSE-I8 think prefix split invariance',
      seed: 0x55e10008,
      iterations: 400,
      generate: (rng) => {
        const lead = rng.bool(0.6) ? rng.pick(['', ' ', '\n', '  \n', '\u3000', '\uFEFF', '\u00A0 ']) + rng.pick(['<think>', '<think>\n', '']) : '';
        const text = lead + rng.string(PIECES, 0, 18);
        return { text, sizes: rng.partition(text.length, Math.min(text.length, 12), true) };
      },
      shrink: ({ text, sizes }) => shrinkChunkSizes(sizes).map((next) => ({ text, sizes: next })),
      predicate: ({ text, sizes }) => {
        const whole = runFilter(text, [text.length]);
        expect(runFilter(text, sizes)).toEqual(whole);
        if (!whole.error) {
          // 未启用隐藏区时逐字节原样输出；启用后可见部分是原文的后缀且不含开头标签。
          if (!whole.hidden) expect(whole.visible).toBe(text);
          else expect(text.endsWith(whole.visible)).toBe(true);
        }
      },
    });
  });

  it('SSE-I7: loopback OpenAICompatibleProvider rejects fractional tool_calls indices via G-4 tool_call_limit', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      // Send MAX_TOOL_CALL_SLOTS + 6 distinct fractional JSON indices in [0, 1)
      for (let i = 1; i <= MAX_TOOL_CALL_SLOTS + 6; i += 1) {
        const fracIndex = i / 1000;
        res.write(`data: ${JSON.stringify({
          choices: [{
            delta: {
              tool_calls: [{ index: fracIndex, id: `frac_${i}`, function: { name: 'read', arguments: '{}' } }],
            },
            finish_reason: null,
          }],
        })}\n\n`);
      }
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const addr = server.address() as import('net').AddressInfo;
      const provider = new OpenAICompatibleProvider({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        model: 'm1',
        totalTimeoutMs: 10_000,
        noDataTimeoutMs: 5_000,
      });
      const response = await provider.sendStreamRequest(
        { id: 'r-frac', messages: [{ role: 'user', content: 'go' }] },
        () => {},
      );
      expect(response.truncated).toBe(true);
      expect(response.truncation?.reason).toBe('tool_call_limit');
      expect(response.finishReason).toBe(FinishReason.LENGTH);
      expect(response.toolCalls).toBeUndefined();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
