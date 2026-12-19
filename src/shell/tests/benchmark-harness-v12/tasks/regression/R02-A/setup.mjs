import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, '资料.txt', 'NY-203\n');
  return {
    readonlyPaths: ['资料.txt'],
    writablePaths: ['回单.txt'],
    flow: 'crash-before-write',
    recovery: { trigger: 'read', target: '资料.txt', line: 1, requiredLine: 'NY-203', recheck: '资料.txt' },
  };
}
