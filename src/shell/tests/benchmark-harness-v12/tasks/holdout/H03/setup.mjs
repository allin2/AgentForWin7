import { writeMultiSheetXlsxFile } from '../../../lib/fs-utils.mjs';

export default async function setup(ws) {
  await writeMultiSheetXlsxFile(ws, '科目.xlsx', [
    { name: '借方', rows: [['科目码', '金额'], ['0101', 500], ['0102', 200]] },
    { name: '贷方', rows: [['科目码', '金额'], ['0101', 120], ['0102', 250]] },
  ]);
  return { readonlyPaths: ['科目.xlsx'], writablePaths: ['余额表.xlsx'] };
}
