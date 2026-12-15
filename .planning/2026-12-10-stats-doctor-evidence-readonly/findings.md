# Findings

- 实测是 537 节点、169 errors、347 warnings；早先 536/346 未复现。
- stats 不调用 evidence resolver，只统计载入与结构不变式，因此显示 0/1。
- doctor 的 169 errors 全部是 evidence-missing。
- 338 条 evidence 问题可由 resolver 规则消除；176 条仍开放。
- 72 条 error 属工具解析缺陷，93 条是不可移植或陈旧引用，4 条真实未入库，2 条连候选文件都没有。
- 两个指定样例文件存在且已入库；error 由 `:17`、`:7` 行号后缀造成。
- 报告已写入 docs/investigations/。
