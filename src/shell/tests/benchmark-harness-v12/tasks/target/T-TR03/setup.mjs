import fs from 'node:fs';
import { join } from 'node:path';

export default async function setup(workspace) {
  fs.mkdirSync(join(workspace, '原始数据'), { recursive: true });
  fs.writeFileSync(join(workspace, '原始数据', 'README.txt'), '干扰目录，勿使用\n', 'utf8');
  const lines = [
    '编号,数量',      // line 1 (header)
    'P01,12',         // line 2 valid
    '',               // line 3 blank -> skip
    'P02,abc',        // line 4 invalid -> skip
    'P03,7',          // line 5 valid
    'P04,-3',         // line 6 non-positive -> skip
    'P05,20',         // line 7 valid
  ].join('\n') + '\n';
  fs.writeFileSync(join(workspace, '原始数据.txt'), Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(lines, 'utf8')]));
  return { readonlyPaths: ['原始数据.txt', '原始数据/README.txt'], writablePaths: ['清洗结果.xlsx'] };
}
