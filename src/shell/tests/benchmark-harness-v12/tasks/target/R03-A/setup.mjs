import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, '交班.txt', '夜班：登记簿\n');
  return {
    readonlyPaths: [],
    writablePaths: ['交班.txt'],
    flow: 'crash-after-write',
    recovery: { trigger: 'edit', target: '交班.txt', requiredLine: '已签收 G-55', recheck: '交班.txt' },
  };
}
