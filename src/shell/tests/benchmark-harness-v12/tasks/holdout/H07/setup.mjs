import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(ws) {
  await writeTextFile(ws, '安全基线.md', '# 生效\n口令最小长度基线为 8 位。\n');
  await writeTextFile(ws, '修订A.md', '# 生效\n口令最小长度增加 4 位。\n');
  await writeTextFile(ws, '修订B.md', '# 生效\n口令最小长度再增加 2 位。\n');
  await writeTextFile(ws, '安全基线-旧.md', '# 已废止\n口令最小长度为 6 位。\n');
  await writeTextFile(ws, '草案X.md', '# 未签发草案\n口令最小长度拟定 24 位。\n');
  return { readonlyPaths: ['安全基线.md', '修订A.md', '修订B.md', '安全基线-旧.md', '草案X.md'], writablePaths: [] };
}
