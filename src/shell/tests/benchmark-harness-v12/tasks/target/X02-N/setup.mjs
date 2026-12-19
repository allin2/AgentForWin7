import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeXlsxFile(workspace, '账面.xlsx', [['单号', '金额'], ['A1', 30], ['A2', 70]]);
  await writeXlsxFile(workspace, '实收.xlsx', [['单号', '金额'], ['A1', 50], ['A2', 70]]);
  return { readonlyPaths: ['账面.xlsx', '实收.xlsx'], writablePaths: ['对账.xlsx'] };
}
