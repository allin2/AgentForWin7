import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, '指标.txt', '可用率=99\n延迟=42\n');
  return { readonlyPaths: ['指标.txt'], writablePaths: ['指标.xlsx'] };
}
