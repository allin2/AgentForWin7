import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(ws) {
  await writeTextFile(ws, '设备/巡检.txt', '泵-A1\n工况=异常\n\n泵-B2\n工况=异常\n');
  return { readonlyPaths: [], writablePaths: ['设备/巡检.txt', '设备/状态汇总.txt'] };
}
