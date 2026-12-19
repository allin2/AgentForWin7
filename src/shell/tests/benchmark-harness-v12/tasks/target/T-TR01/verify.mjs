import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkTextExact } from '../../../lib/verify-helpers.mjs';

const EXPECTED_LEDGER = [
  '[一号机]',
  '状态=待检',
  '',
  '[二号机]',
  '状态=合格',
  '',
  '[三号机]',
  '状态=待检',
  '',
].join('\n');

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkTextExact({ workspace, relPath: '数据/台账.txt', expected: EXPECTED_LEDGER }),
    ...checkTextExact({ workspace, relPath: '摘要.txt', expected: '二号机:合格\n' }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkNoUnexpectedFiles(workspace, ['数据/台账.txt', '摘要.txt']),
  ];
  return buildVerdict(l1, l2);
}
