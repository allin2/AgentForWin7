import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkTextExact } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkTextExact({ workspace, relPath: '故障.txt', expected: 'ERROR P04 纸张卡住\nERROR M11 温度高\n' }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ctx.readonlyPaths),
    checkNoUnexpectedFiles(workspace, ['早班.log', '晚班.log', '故障.txt']),
  ];
  return buildVerdict(l1, l2);
}
