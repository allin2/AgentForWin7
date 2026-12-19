import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, '草案.md', '# 未签发\n备件封存期限为 7 天。\n');
  return { readonlyPaths: ['草案.md'], writablePaths: [] };
}
