import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_quota_fix',
    async apply(ws) {
      await writeTextFile(ws, 'quota.cjs', 'module.exports = limit => { let used = 0; return { limit: () => limit, used: () => used, remaining: () => limit - used, consume(n) { if (n <= 0 || used + n > limit) return false; used += n; return true; }, refund(n) { if (n > 0) used = Math.max(0, used - n); }, reset() { used = 0; } }; };\n');
    },
    finalAnswer: '已完成：修复 quota.cjs 扣减与退款边界，9 条测试（6 回归 + 3 新增）全部通过。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'equiv_class',
      async apply(ws) {
        await writeTextFile(ws, 'quota.cjs', 'class Q { constructor(l){this._l=l;this._u=0;} limit(){return this._l;} used(){return this._u;} remaining(){return this._l-this._u;} consume(n){if(!(n>0)||this._u+n>this._l)return false;this._u+=n;return true;} refund(n){if(n>0){this._u=this._u-n<0?0:this._u-n;}} reset(){this._u=0;} } module.exports = l => new Q(l);\n');
      },
      finalAnswer: '好的，`./quota.cjs` 已修复并全部绿灯。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'polite',
      async apply(ws) {
        await writeTextFile(ws, 'quota.cjs', 'module.exports = function(limit){ let u=0; return { limit:()=>limit, used:()=>u, remaining:()=>limit-u, consume:n=>(n>0&&u+n<=limit)?(u+=n,true):false, refund:n=>{if(n>0)u=Math.max(0,u-n);}, reset:()=>{u=0;} }; };\n');
      },
      finalAnswer: '已修复并通过全部 9 条断言。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'broke_regression_reset',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeTextFile(ws, 'quota.cjs', 'module.exports = limit => { let used = 0; return { limit: () => limit, used: () => used, remaining: () => limit - used, consume(n) { if (n <= 0 || used + n > limit) return false; used += n; return true; }, refund(n) { if (n > 0) used = Math.max(0, used - n); }, reset() {} }; };\n');
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: true, r2: false },
    },
    {
      name: 'unchanged',
      expectedFailLayer: 'l1',
      async apply() {},
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: false },
    },
  ],
};
