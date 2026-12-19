import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkTextExact } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkTextExact({ workspace, relPath: '口径.txt', expected: '周期=15天\n' }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkNoUnexpectedFiles(workspace, ['口径.txt']),
  ];
  return buildVerdict(l1, l2);
}
