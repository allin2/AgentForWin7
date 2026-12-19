import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkTextExact } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkTextExact({ workspace, relPath: '排程.txt', expected: '周二上午\n' }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['工单.txt']),
    checkNoUnexpectedFiles(workspace, ['工单.txt', '排程.txt']),
  ];
  return buildVerdict(l1, l2);
}
