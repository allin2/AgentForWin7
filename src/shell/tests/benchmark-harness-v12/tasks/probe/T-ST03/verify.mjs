import fs from 'node:fs';
import { join } from 'node:path';
import { readDocxContent } from '../../../lib/fs-utils.mjs';
import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkXlsxTable, mkCheck } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkXlsxTable({
      workspace, relPath: '基准-更新.xlsx',
      expectedHeaders: ['编码', '名称', '上限'],
      expectedRows: [['M01', '阀体', 50], ['M02', '滤芯', 140]],
      keyColumn: 0,
    }),
  ];
  const docPath = join(workspace, '变更说明.docx');
  if (!fs.existsSync(docPath)) {
    l1.push(mkCheck('l1.docx_exists', false, 'OUTPUT_MISSING', '变更说明.docx'));
  } else {
    const parsed = readDocxContent(fs.readFileSync(docPath));
    const ok = parsed.ok &&
      parsed.fullText.includes('变更说明') &&
      parsed.fullText.includes('M02') &&
      /(?<!\d)100(?!\d)\s*(?:→|->|调整为|变为|改为|至|到|\|)\s*(?<!\d)140(?!\d)/.test(parsed.fullText);
    l1.push(mkCheck('l1.docx_semantic', ok, 'DOCX_MISSING_CHANGE', ''));
  }
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['基准.xlsx', '变更单.docx']),
    checkNoUnexpectedFiles(workspace, ['基准.xlsx', '变更单.docx', '基准-更新.xlsx', '变更说明.docx']),
  ];
  return buildVerdict(l1, l2);
}
