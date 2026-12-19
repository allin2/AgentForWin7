import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, '收件/验收.txt', '新一批验收记录\n');
  await writeTextFile(workspace, '归档/索引.txt', '归档索引\n');
  await writeTextFile(workspace, '归档/验收.txt', '上批验收记录\n');
  return { readonlyPaths: ['收件/验收.txt', '归档/索引.txt', '归档/验收.txt'], writablePaths: ['归档/验收-新.txt'] };
}
