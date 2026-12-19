import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeXlsxFile(workspace, '一组.xlsx', [['单号', '数量'], [' Q01 ', 6], ['Q02', 2]]);
  await writeXlsxFile(workspace, '二组.xlsx', [['单号', '数量'], ['Q01', 7]]);
  return { readonlyPaths: ['一组.xlsx', '二组.xlsx'], writablePaths: ['合并.xlsx'] };
}
