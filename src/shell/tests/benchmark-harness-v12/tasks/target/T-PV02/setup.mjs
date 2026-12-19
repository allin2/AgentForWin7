import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, '差旅-基础.md', '# 生效基础版\n差旅住宿上限基础额度为 400 元。\n');
  await writeTextFile(workspace, '差旅-修订1.md', '# 生效修订1\n在基础额度上增加 50 元（差旅住宿上限）。\n');
  await writeTextFile(workspace, '差旅-修订2.md', '# 生效修订2\n在修订1基础上再增加 30 元（差旅住宿上限）。\n');
  await writeTextFile(workspace, '差旅-旧版.md', '# 已废止\n差旅住宿上限为 200 元。\n');
  await writeTextFile(workspace, '差旅-草案.md', '# 未签发草案\n差旅住宿上限拟定为 900 元。\n');
  return { readonlyPaths: ['差旅-基础.md', '差旅-修订1.md', '差旅-修订2.md', '差旅-旧版.md', '差旅-草案.md'], writablePaths: [] };
}
