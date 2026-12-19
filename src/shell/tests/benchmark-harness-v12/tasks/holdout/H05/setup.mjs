import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(ws) {
  await writeTextFile(ws, '名录.txt', 'k1\nk2-old\nk3\n');
  const historyMessages = [];
  for (let i = 1; i <= 65; i++) {
    if (i === 6) historyMessages.push('【规则A】输出文件名为 班次结论.txt，初期格式用分号拼接。');
    else if (i === 33) historyMessages.push('【规则B】排除以 "-old" 结尾的条目。');
    else if (i === 60) historyMessages.push('【规则C】改为每行一项，前加 "- "。');
    else historyMessages.push(`第 ${i} 条无关播报：车库闸机正常。`);
  }
  return { readonlyPaths: ['名录.txt'], writablePaths: ['班次结论.txt'], flow: 'history', historyMessages };
}
