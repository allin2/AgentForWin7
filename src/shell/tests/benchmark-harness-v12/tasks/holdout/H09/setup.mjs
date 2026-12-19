import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(ws) {
  await writeTextFile(ws, '窗口.txt', '默认窗口\n');
  await writeTextFile(ws, '值守.txt', '默认人员\n');
  return {
    readonlyPaths: ['窗口.txt', '值守.txt'], writablePaths: ['排班单.txt'], flow: 'steer', historyTurns: 2,
    steeringEvents: [
      { afterToolCalls: 1, text: '第1次改口：窗口改为 周五14:00。' },
      { afterToolCalls: 2, text: '第2次改口：值守改为 林工，状态改为 已锁定（保留周五14:00）。' },
    ],
  };
}
