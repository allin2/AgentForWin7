import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, '值班.md', '# 生效版\n夜班换班须提前 6 小时。\n');
  return { readonlyPaths: ['值班.md'], writablePaths: [] };
}
