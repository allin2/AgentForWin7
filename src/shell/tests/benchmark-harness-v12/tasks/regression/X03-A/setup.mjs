import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeXlsxFile(workspace, '库存.xlsx', [['货品', '库存', '最低'], ['螺钉', null, 5], ['胶带', 3, 3]]);
  return { readonlyPaths: ['库存.xlsx'], writablePaths: ['补货.xlsx'] };
}
