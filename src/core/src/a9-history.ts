import type { A9LoopMessage } from './a9-agent-loop';

/** Local to the owning session and provider generation. Never a wire field. */
export interface HistoryOrigin {
  turnId: string | null;
  request: string;
  applied: string[];
  ordinal?: number;
  restored?: boolean;
  textOnly?: boolean;
  /** False for a live turn until the model supplies its final text. */
  hasModelAnswer?: boolean;
  gapBefore?: boolean;
}

export interface HistoryRound extends HistoryOrigin {
  ordinal: number;
  gapBefore: boolean;
  answer?: string;
  whole?: A9LoopMessage[];
}

export function historyPrompt(request: string, applied: string[]): string {
  return applied.length ? [request, '用户在该轮已应用的补充要求（按时间顺序）：', ...applied].join('\n') : request;
}

export function historyRounds(groups: A9LoopMessage[][]): HistoryRound[] {
  const rounds: HistoryRound[] = [];
  // A carry-over may meet the same durable turn. Keep its latest form,
  // never collapse equal requests from different (or legacy id-less) turns.
  const latest = new Map<string, A9LoopMessage[]>();
  for (const group of groups) {
    const id = group[0].history?.turnId;
    if (id) latest.set(id, group);
  }
  let ordinal = 0;
  for (const group of groups) {
    const first = group[0];
    const last = group[group.length - 1];
    const source = first.history;
    if (source?.turnId && latest.get(source.turnId) !== group) continue;
    ordinal = source?.ordinal ?? ordinal + 1;
    const answer = last.role === 'assistant' && !last.toolCalls?.length ? last.content : undefined;
    if (!answer?.trim() || source?.hasModelAnswer === false) {
      // Keep the position, never the failed request, its steering or UI diagnostics.
      rounds.push({ turnId: source?.turnId ?? null, ordinal, request: '', applied: [], gapBefore: true });
      continue;
    }
    const request = source?.request ?? (first.role === 'user' ? first.content : '');
    const applied = source?.applied ?? group.filter(m => m.role === 'user' && m.continuesTurn).map(m => m.content);
    // A recovery prompt can contain an ask_user receipt and side-effect diagnostics.
    // Only the original task and audited notes are eligible for subsequent turns.
    const whole = source?.textOnly
      ? [{ role: 'user' as const, content: historyPrompt(request, applied) }, last]
      : group;
    rounds.push({ turnId: source?.turnId ?? null, ordinal, request, applied, answer, whole,
      restored: source?.restored, gapBefore: source?.gapBefore ?? false });
  }
  return rounds;
}

export function paired(messages: A9LoopMessage[]): boolean {
  const ids = new Set<string>();
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === 'tool' || message.role === 'system') return false;
    for (const call of message.toolCalls ?? []) {
      const result = messages[++i];
      if (message.role !== 'assistant' || !call.id || ids.has(call.id)
          || result?.role !== 'tool' || result.toolCallId !== call.id) return false;
      ids.add(call.id);
    }
  }
  return true;
}

export function providerMessage({ history, continuesTurn, ...message }: A9LoopMessage): A9LoopMessage {
  return message;
}
