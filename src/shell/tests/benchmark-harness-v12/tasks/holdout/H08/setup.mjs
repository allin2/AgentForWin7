import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(ws) {
  await writeTextFile(ws, '池1.txt', 'M1 高优\nM2 加急\n');
  await writeTextFile(ws, '池2.txt', 'M3 高优\nM4 加急\n');
  return {
    readonlyPaths: ['池1.txt', '池2.txt'], writablePaths: ['终版通知.txt'], flow: 'steer', historyTurns: 2,
    steeringEvents: [{ afterToolCalls: 2, text: '改口：不要写 初版通知.txt，改为筛选 加急 并写入 终版通知.txt。' }],
  };
}
