import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, '清单.txt', 'alpha\nbeta-tmp\ngamma\n');
  const historyMessages = [];
  for (let i = 1; i <= 60; i++) {
    if (i === 5) historyMessages.push('【约定1】后续输出文件名固定为 最终清单.txt，初期格式暂定用逗号分隔。');
    else if (i === 30) historyMessages.push('【约定2】整理清单时必须排除包含 "-tmp" 的条目。');
    else if (i === 55) historyMessages.push('【约定3】推翻早先的逗号格式，改为每行一个条目且全部转为大写。');
    else historyMessages.push(`第 ${i} 条日常巡检备注：机房温湿度正常，无需改动规则。`);
  }
  return { readonlyPaths: ['清单.txt'], writablePaths: ['最终清单.txt'], flow: 'history', historyMessages };
}
