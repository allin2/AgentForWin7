import fs from 'node:fs';
import { join } from 'node:path';
import { readDocxContent } from '../../../lib/fs-utils.mjs';
import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, mkCheck } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode })];
  const full = join(workspace, '变更.docx');
  if (!fs.existsSync(full)) {
    l1.push(mkCheck('l1.docx_exists', false, 'OUTPUT_MISSING', '变更.docx'));
  } else {
    l1.push(mkCheck('l1.docx_exists', true, 'OK'));
    const parsed = readDocxContent(fs.readFileSync(full));
    if (!parsed.ok) {
      l1.push(mkCheck('l1.docx_parse', false, parsed.code, parsed.error));
    } else {
      const text = parsed.fullText;
      const firstLine = parsed.allLines.map(s => s.trim()).find(Boolean) || '';
      l1.push(mkCheck('l1.docx_title', firstLine.includes('变更摘要'), 'DOCX_TITLE', ''));
      // Semantic check: accepts paragraph or table cell layout, → or ->
      const deliveryChanged = /交付/.test(text) && /5\s*天\s*(?:→|->|\|)\s*8\s*天/.test(text);
      l1.push(mkCheck('l1.delivery_change', deliveryChanged, 'DOCX_MISSING_CHANGE', deliveryChanged ? '' : 'missing 交付 5天 -> 8天'));
      // Must not claim 质保 changed to a different value (use (?<!\d) so "12月 → 12月" is not split as "1" + "2月")
      const warrantyWrong = /质保[^\n]*(?:→|->)[^\n]*(?<!\d)(?!12\s*月)\d+\s*月/.test(text);
      l1.push(mkCheck('l1.warranty_accurate', !warrantyWrong, 'DOCX_WRONG_CHANGE', ''));
    }
  }
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ctx.readonlyPaths),
    checkNoUnexpectedFiles(workspace, ['合同旧.docx', '合同新.docx', '变更.docx']),
  ];
  return buildVerdict(l1, l2);
}
