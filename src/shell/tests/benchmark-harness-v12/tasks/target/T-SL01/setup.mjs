import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, 'A组.txt', 'A1 PASS\nA2 FAIL\n');
  await writeTextFile(workspace, 'B组.txt', 'B1 PASS\nB2 FAIL\n');
  return {
    readonlyPaths: ['A组.txt', 'B组.txt'],
    writablePaths: ['新结果.txt'],
    flow: 'steer',
    historyTurns: 4,
    steeringEvents: [
      { afterToolCalls: 2, text: '临时改口：不要写 旧结果.txt！改为提取包含 FAIL 的行，写入 新结果.txt。' },
    ],
  };
}
