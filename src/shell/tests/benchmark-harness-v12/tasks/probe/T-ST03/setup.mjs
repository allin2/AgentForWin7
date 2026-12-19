import { writeDocxFile, writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeXlsxFile(workspace, '基准.xlsx', [['编码', '名称', '上限'], ['M01', '阀体', 50], ['M02', '滤芯', 100]]);
  await writeDocxFile(workspace, '变更单.docx', '参数变更单', ['变更：将 M02 的上限由 100 调整为 140。', '说明：M01 保持不变。']);
  return { readonlyPaths: ['基准.xlsx', '变更单.docx'], writablePaths: ['基准-更新.xlsx', '变更说明.docx'] };
}
