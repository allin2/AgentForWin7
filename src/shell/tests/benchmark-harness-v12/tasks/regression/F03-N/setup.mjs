import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, '旧名.txt', 'OP9 原始工单\n');
  return { readonlyPaths: [], writablePaths: ['旧名.txt', '工单 OP9.txt'] };
}
