import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeXlsxFile(workspace, '排班.xlsx', [['工号', '日期'], ['0008', '2026/3/2'], ['0020', '2026/10/9']]);
  return { readonlyPaths: ['排班.xlsx'], writablePaths: ['签到.xlsx'] };
}
