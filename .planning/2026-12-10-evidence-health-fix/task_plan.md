# 修复计划：evidence resolver 与 stats/doctor 健康聚合

## 授权范围

- 用户已明确要求推进修复，可修改 cairn 源码和测试。
- 不修改 DarKSward 真实图、config、实验、final、结论、设备实验或 runner。
- 不自动 commit/push。
- 不为清零而忽略真实缺失；不自动添加本机 memory 路径映射。

## 范围

1. 把 evidence 指针解析为 URI（如 `://`）、commit、显式 namespace、项目路径与 locator。
2. 行号必须剥离；未映射 namespace 保持 warning；不把 `memory/` 隐式解释为 `memory:`。
3. Git 跟踪以文件所在仓库/worktree 为根，跨独立仓库和 worktree 分别验证。
4. stats 与 doctor 调用同一健康聚合函数；文本一致显示所有健康问题。
5. 增加隔离 fixture 与单元测试，覆盖 root、namespace、行号、跨仓跟踪、真实缺失、commit、stats/doctor 一致性。
6. 运行 typecheck 与完整测试；再用固定 root 实测真图，记录修复后计数。

## 阶段

| 阶段 | 状态 |
|---|---|
| 基线测试 | complete |
| resolver 实现 | complete |
| 共享健康聚合 | complete |
| 测试与文档 | complete |
| 真图只读验收 | complete |
| P0 config + namespace 诊断 | complete |
| P1 doctor fix hints | complete |
| P2 MCP / agent 集成 | complete |
| 文档、测试、提交 | complete |

## 2026-12-12 追加范围

### P0 证据 namespace 配置与诊断

- 新增 `cairn config get/set`，支持 `evidenceRoots.<ns>`、`conditions.<axis>`、`name`；`~` 展开；原子写；保留未知字段与 version 1。
- 显式配置 `evidenceRoots.memory` 后，`memory/...` 按该根解析；未配置时不隐式改写，只给 `unmapped-namespace` 诊断与建议命令。
- `doctor --json` 每条 issue 增加 `id/code/evidence/reason/field/repo/suggestedCommand`；stats/doctor 计数继续一致。

### P1 修复提示

- `doctor --fix-hints` 文本输出建议命令；JSON 始终带 `suggestedCommand` / `suggestedCommands`。
- `evidence-not-tracked` → `git -C <repo> add -f <path>`。
- `open-no-method` → `cairn edit <id> --method ...`。
- `orphan-hypothesis` → `cairn log ... --hyp <id>`。
- 只打印，不执行。

### P2 Agent 集成

- 新增 `cairn mcp`：stdio JSON-RPC，零依赖，暴露 `check/log/verdict/frontier/why/brief`。
- 稳定输入输出 schema；文档与冒烟测试。

### 验收

- 26.0 副本设置 memory 映射后 memory 类错误清零；未设置时 `memory:...` 报 `unmapped-namespace` 并带建议命令。
- 真图只读前后计数写入 progress；不改 26.0 图。
- `bun test`、`bun run typecheck` 全绿；单命令不显著退化。
- 提交 `<type>: <描述>`，不 push。
