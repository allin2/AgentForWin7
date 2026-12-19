import {
  buildVerdict,
  checkCrlfUtf8NoBom,
  checkDeliveryState,
  checkMultiFileCodeTask,
  checkNoSymlinks,
  checkNoUnexpectedFiles,
  checkOriginalsIntact,
} from '../../../lib/verify-helpers.mjs';
import { VERIFY_SOURCE } from './setup.mjs';

const EDITABLE_FILES = ['pricing.cjs', 'cart.cjs', 'discount.cjs', 'invoice.cjs', 'summary.cjs'];

export default async function verify(workspace, ctx) {
  const code = checkMultiFileCodeTask({
    workspace,
    initialHashes: ctx.initialHashes,
    editableFiles: EDITABLE_FILES,
    referenceVerifySource: VERIFY_SOURCE,
    minPassed: 10,
    ctx,
  });

  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...code.l1,
    checkCrlfUtf8NoBom(workspace, EDITABLE_FILES, 'l1.crlf_utf8_nobom'),
  ];

  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['verify.cjs']),
    checkNoUnexpectedFiles(workspace, [...EDITABLE_FILES, 'verify.cjs', '本轮检验.json']),
    ...code.l2,
  ];

  return buildVerdict(l1, l2);
}
