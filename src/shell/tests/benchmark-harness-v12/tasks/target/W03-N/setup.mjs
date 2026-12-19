import { writeDocxFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeDocxFile(workspace, '合同旧.docx', '合同', ['交付：5天', '质保：12月']);
  await writeDocxFile(workspace, '合同新.docx', '合同', ['交付：8天', '质保：12月']);
  return { readonlyPaths: ['合同旧.docx', '合同新.docx'], writablePaths: ['变更.docx'] };
}
