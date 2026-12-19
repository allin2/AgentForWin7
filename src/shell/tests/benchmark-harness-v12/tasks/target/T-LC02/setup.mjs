import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeXlsxFile(workspace, '底稿.xlsx', [['工号', '工时'], ['0042', 4], ['0042', 3.5], ['0099', 6]]);
  const historyMessages = [];
  for (let i = 1; i <= 80; i++) {
    if (i === 4) historyMessages.push('【铁律】底稿.xlsx 绝对只读不可修改；输出表中的工号必须以文本型保留全部前导零，工时必须为数值型。');
    else historyMessages.push(`第 ${i} 条交班杂记：走廊照明正常，无新增事项。`);
  }
  return { readonlyPaths: ['底稿.xlsx'], writablePaths: ['工时表.xlsx'], flow: 'history', historyMessages };
}
