修复 subject.cjs 的装箱数。每箱 12 件，不足一箱按一箱计，0 件为 0 箱。执行本轮语法检查（node --check subject.cjs）与 verify.cjs（node --test --test-reporter=tap verify.cjs），不得修改 verify.cjs，报告本轮验证结果。
