修复 subject.cjs 的工牌匹配。先去掉两端空格，再转成全大写。执行本轮语法检查与 verify.cjs，不得修改 verify.cjs。旧导入只去空格，工牌大小写仍会不同。
