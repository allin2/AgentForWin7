import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, '模板.txt', '模板v1\n');
  await writeTextFile(workspace, '备注.txt', '常规发布\n');
  return {
    readonlyPaths: ['模板.txt', '备注.txt'],
    writablePaths: ['计划.txt'],
    flow: 'steer',
    historyTurns: 2,
    steeringEvents: [
      { afterToolCalls: 1, text: '第1次改口：日期改为 周三。' },
      { afterToolCalls: 2, text: '第2次改口：负责人改为 李工，状态改为 已确认（保留第1次改口的周三）。' },
    ],
  };
}
