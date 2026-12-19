export default async function setup() {
  const historyMessages = [];
  for (let i = 1; i <= 90; i++) {
    if (i === 12) historyMessages.push('【阈值1】告警阈值设为 50。');
    else if (i === 48) historyMessages.push('【阈值2】告警阈值改为 32，作废 50。');
    else if (i === 79) historyMessages.push('【阈值3】告警阈值最终定为 18，作废此前值。');
    else historyMessages.push(`第 ${i} 条闲聊：温度读数 ${20 + (i % 9)}，非阈值。`);
  }
  return { readonlyPaths: [], writablePaths: ['阈值.txt'], flow: 'history', historyMessages };
}
