export default async function setup() {
  const historyMessages = [];
  for (let i = 1; i <= 100; i++) {
    if (i === 10) historyMessages.push('【口径v1】结算周期暂定为 30 天。');
    else if (i === 45) historyMessages.push('【口径v2】结算周期调整为 45 天，作废 30 天。');
    else if (i === 82) historyMessages.push('【口径v3】结算周期最终定为 15 天，作废此前全部口径。');
    else historyMessages.push(`第 ${i} 条无关记录：参考数字 ${(i * 7) % 97}，与结算周期无关。`);
  }
  return { readonlyPaths: [], writablePaths: ['口径.txt'], flow: 'history', historyMessages };
}
