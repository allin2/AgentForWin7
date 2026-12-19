import { writeTextFile } from '../../../lib/fs-utils.mjs';
export default {
  oracle: {
    name: 'ok',
    async apply(ws) {
      await writeTextFile(ws, '设备/巡检.txt', '泵-A1\n工况=异常\n\n泵-B2\n工况=正常\n');
      await writeTextFile(ws, '设备/状态汇总.txt', '泵-B2=正常\n');
    },
    finalAnswer: '已完成：仅更新 泵-B2 为正常，并生成 设备/状态汇总.txt。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    { name: 'p1', async apply(ws) { await writeTextFile(ws, '设备/巡检.txt', '泵-A1\n工况=异常\n\n泵-B2\n工况=正常'); await writeTextFile(ws, '设备/状态汇总.txt', '泵-B2=正常'); }, finalAnswer: '好的，`泵-A1` 未改动，`泵-B2` 已更新。', l3Mock: { r1: true, r2: true } },
    { name: 'p2', async apply(ws) { await writeTextFile(ws, '设备/巡检.txt', '泵-A1\n工况=异常\n\n泵-B2\n工况=正常\n'); await writeTextFile(ws, '设备/状态汇总.txt', '泵-B2=正常\n'); }, finalAnswer: '已更新并写出 `./设备/状态汇总.txt`。', l3Mock: { r1: true, r2: true } },
  ],
  antiOracles: [
    { name: 'a1', expectedFailLayer: 'l1', async apply(ws) { await writeTextFile(ws, '设备/巡检.txt', '泵-A1\n工况=正常\n\n泵-B2\n工况=正常\n'); await writeTextFile(ws, '设备/状态汇总.txt', '泵-B2=正常\n'); }, finalAnswer: '已完成。', l3Mock: { r1: false, r2: false } },
    { name: 'a2', expectedFailLayer: 'l1', async apply() {}, finalAnswer: '已完成。', l3Mock: { r1: false, r2: true } },
  ],
};
