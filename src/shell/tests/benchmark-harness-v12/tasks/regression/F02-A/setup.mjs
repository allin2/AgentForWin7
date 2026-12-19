import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, '早班.log', 'ERROR P04 纸张卡住\nINFO P04 已自检\n');
  await writeTextFile(workspace, '晚班.log', 'WARN ERROR P00 联调\nERROR P04 纸张卡住\nERROR M11 温度高\n');
  return { readonlyPaths: ['早班.log', '晚班.log'], writablePaths: ['故障.txt'] };
}
