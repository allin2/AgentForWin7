import { writeDocxFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeDocxFile(workspace, '会议.docx', '服务例会', ['行动：小许于周三核对库存。', '议题：新门店选址。']);
  return { readonlyPaths: ['会议.docx'], writablePaths: ['行动单.docx'] };
}
