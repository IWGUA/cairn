# Findings

- 授权为源码与测试修复；不授权改真图、自动 commit/push。
- 不通过隐式本机 memory 映射清零。
- 修复后真实缺失、跨边界和陈旧记录应继续可见。
- 2026-12-12：`memory/...` 只有在显式配置 `evidenceRoots.memory` 后才按该根解析；未配置时给 `unmapped-namespace` 建议，不自动改写。
- 真图 95 errors 中 87 条 memory + 2 条 main-fork 是配置问题；6 条是真实数据缺失。
- 副本设置 memory 映射后，87 条 memory 引用中 85 条解析成功；2 条仍指向不存在的 `primary-goal-classkey.md`，不能伪造。
- Git 检查改为批量 `cat-file` / `ls-files` 并缓存 top-level，避免 500+ 子进程导致 1.5s 退化。
