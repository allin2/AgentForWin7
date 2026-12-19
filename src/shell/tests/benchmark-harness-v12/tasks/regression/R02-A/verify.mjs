import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkRecoveryRuntime, checkTextExact } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkTextExact({ workspace, relPath: '回单.txt', expected: '已登记 NY-203\n' }),
    ...checkRecoveryRuntime({ ctx, flow: 'crash-before-write', targetPath: '回单.txt' }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['资料.txt']),
    checkNoUnexpectedFiles(workspace, ['资料.txt', '回单.txt']),
  ];
  return buildVerdict(l1, l2);
}
