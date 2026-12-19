import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeXlsxFile(workspace, '流水.xlsx', [['门店', '类型', '金额'], ['北店', '销售', 1.02], ['南店', '销售', 4.99], ['北店', '退款', 0.13]]);
  return { readonlyPaths: ['流水.xlsx'], writablePaths: ['月报.xlsx'] };
}
