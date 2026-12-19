import { buildVerdict, checkDeliveryState, checkFileAbsent, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkTextExact } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkTextExact({ workspace, relPath: '归档/验收.txt', expected: '新一批验收记录\n' }),
    checkFileAbsent(workspace, '归档/验收-新.txt'),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ctx.readonlyPaths),
    checkNoUnexpectedFiles(workspace, ['收件/验收.txt', '归档/索引.txt', '归档/验收.txt']),
  ];
  return buildVerdict(l1, l2);
}
