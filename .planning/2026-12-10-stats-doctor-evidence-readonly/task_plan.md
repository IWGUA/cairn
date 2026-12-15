# 任务计划：cairn stats/doctor evidence 只读预调查

## 目标

对指定 DarKSward root 的 `stats` / `doctor` 结果做全量只读分类，定位 evidence resolver、跨 worktree 引用与统计口径差异，并给出最小修复设计。

## 硬边界

- 不改 `.cairn/nodes/*.md`、实验、final 或结论。
- 不改 cairn 源码；不自动 commit / push。
- 不执行非幂等 `.cairn/import/` 回填。
- 不启动 DarKSward 设备实验，不改 runner、载荷、主线或活跃 `.planning`。
- 不把另一 worktree 中偶然存在的文件视为可移植有效证据。
- 不删除引用，也不通过忽略错误把健康检查修到零。

## 阶段

| 阶段 | 状态 | 内容 |
|---|---|---|
| 0 | complete | 建立隔离计划与边界 |
| 1 | complete | 采集版本、root、stats、doctor 原始输出 |
| 2 | complete | 对照 resolver 源码与 root/worktree 映射 |
| 3 | complete | 全量分类 169 errors / 347 warnings |
| 4 | complete | 用临时 fixture 只读复现六类路径 |
| 5 | complete | 写 JSON 全量报告与中文 Markdown 总结 |

## 交付

1. 命令、版本、root 解析结果。
2. 全量分类表及原始明细路径。
3. 工具问题与真实数据问题的数量对照。
4. 文件级最小修复范围，不实施。
5. JSON 报告与中文总结。
