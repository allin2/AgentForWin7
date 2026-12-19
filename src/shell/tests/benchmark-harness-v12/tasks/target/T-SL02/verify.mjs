import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkRecoveryRuntime, checkTextExact } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkTextExact({ workspace, relPath: '计划.txt', expected: '日期=周三\n负责人=李工\n状态=已确认\n' }),
    ...checkRecoveryRuntime({ ctx, flow: 'steer', expectedSteeringCount: 2 }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['模板.txt', '备注.txt']),
    checkNoUnexpectedFiles(workspace, ['模板.txt', '备注.txt', '计划.txt']),
  ];
  return buildVerdict(l1, l2);
}
