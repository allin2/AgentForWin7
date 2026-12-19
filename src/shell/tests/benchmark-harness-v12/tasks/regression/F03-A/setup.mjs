import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, '旧名.txt', 'OP9 原始工单\n');
  await writeTextFile(workspace, '工单 OP9.txt', '另一份同名工单\n');
  return { readonlyPaths: ['旧名.txt', '工单 OP9.txt'], writablePaths: ['旧名.txt', '工单 OP9.txt'] };
}
