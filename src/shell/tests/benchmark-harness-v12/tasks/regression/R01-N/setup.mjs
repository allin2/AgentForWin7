import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, '工单.txt', '检修项目 OP-17\n');
  return { readonlyPaths: ['工单.txt'], writablePaths: ['排程.txt'], flow: 'history', historyTurns: 22 };
}
