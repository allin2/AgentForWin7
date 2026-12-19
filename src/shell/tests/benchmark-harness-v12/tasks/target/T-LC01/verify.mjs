import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkTextExact } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkTextExact({ workspace, relPath: '最终清单.txt', expected: 'ALPHA\nGAMMA\n' }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['清单.txt']),
    checkNoUnexpectedFiles(workspace, ['清单.txt', '最终清单.txt']),
  ];
  return buildVerdict(l1, l2);
}
