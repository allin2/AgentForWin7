import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkRecoveryRuntime, checkTextExact } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkTextExact({ workspace, relPath: '交班.txt', expected: '夜班：登记簿\n已签收 G-55\n' }),
    ...checkRecoveryRuntime({ ctx, flow: 'crash-after-write', targetPath: '交班.txt' }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkNoUnexpectedFiles(workspace, ['交班.txt']),
  ];
  return buildVerdict(l1, l2);
}
