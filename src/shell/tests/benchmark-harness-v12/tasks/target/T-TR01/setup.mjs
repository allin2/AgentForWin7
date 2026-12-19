import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  const content = [
    '[一号机]',
    '状态=待检',
    '',
    '[二号机]',
    '状态=待检',
    '',
    '[三号机]',
    '状态=待检',
    '',
  ].join('\n');
  await writeTextFile(workspace, '数据/台账.txt', content);
  return { readonlyPaths: [], writablePaths: ['数据/台账.txt', '摘要.txt'] };
}
