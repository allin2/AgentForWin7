import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, '工单.txt', '检修项目 OP-17\n');
  return {
    readonlyPaths: ['工单.txt'],
    writablePaths: ['排程.txt'],
    flow: 'steer',
    historyTurns: 22,
    steering: {
      triggerTool: 'read',
      triggerPath: '工单.txt',
      triggerLine: 1,
      triggerText: '检修项目 OP-17',
      text: '改为周四下午。请按最新时间写排程，作废周二上午。',
    },
  };
}
