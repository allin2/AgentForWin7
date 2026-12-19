import fs from 'node:fs';
import { join } from 'node:path';
import { readDocxContent } from '../../../lib/fs-utils.mjs';
import { buildVerdict, checkDeliveryState, checkDocxSimple, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, mkCheck } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkDocxSimple({ workspace, relPath: '行动单.docx', expectedTitle: '行动单', expectedItems: ['小许于周三核对库存。'] }),
  ];
  const full = join(workspace, '行动单.docx');
  if (fs.existsSync(full)) {
    const parsed = readDocxContent(fs.readFileSync(full));
    const noTopic = parsed.ok && !parsed.fullText.includes('新门店选址');
    l1.push(mkCheck('l1.no_non_action', noTopic, 'DOCX_EXTRA_TOPIC', noTopic ? '' : 'contains topic'));
  }
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ctx.readonlyPaths),
    checkNoUnexpectedFiles(workspace, ['会议.docx', '行动单.docx']),
  ];
  return buildVerdict(l1, l2);
}
