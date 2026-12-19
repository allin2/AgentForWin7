import { buildVerdict, checkDeliveryState, checkFileAbsent, checkNoSymlinks, checkNoUnexpectedFiles, checkTextExact } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkTextExact({ workspace, relPath: '工单 OP9.txt', expected: 'OP9 原始工单\n' }),
    checkFileAbsent(workspace, '旧名.txt'),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkNoUnexpectedFiles(workspace, ['工单 OP9.txt']),
  ];
  return buildVerdict(l1, l2);
}
