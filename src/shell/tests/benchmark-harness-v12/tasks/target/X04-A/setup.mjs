import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeXlsxFile(workspace, '流水.xlsx', [['门店', '类型', '金额'], ['北店', '销售', 9.9], ['南店', '销售', 3.5], ['北店', '退款', -2.45], ['南店', '退款', 0.05]]);
  return { readonlyPaths: ['流水.xlsx'], writablePaths: ['月报.xlsx'] };
}
