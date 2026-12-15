# Progress

- 已核验当前 master HEAD 110266b，只有本次调查与计划文件未跟踪。
- 基线：typecheck 通过；72 测试中 1 个既有失败（版本断言仍期待 0.1.0）。
- 已实现 resolver 行号剥离、目标仓库 Git 跟踪和共享健康聚合。
- 最终：typecheck 通过，73 个测试全部通过。
- 真图只读验收：stats/doctor 均为 165 errors、4 warnings，exit 1。
- 未修改真图；工作区原有的 exp-261210-iv-ebdt-canvas.md 与 CLAUDE.md 差异保持不动。
- 未 commit/push。

## 2026-12-12 P0/P1/P2

- 基线：HEAD 5d66327；bun test 73 pass；typecheck 通过。
- 真图只读基线：570 节点 / 289 实验；stats 与 doctor 均为 95 errors / 4 warnings，exit 1。
- 新增 `cairn config get/set`：支持 `evidenceRoots.<ns>`、`conditions.<axis>`、`name`；`~` 展开；原子写；保留未知字段与 version 1。
- `doctor` 现在区分 `unmapped-namespace` 与 `evidence-missing`；每条 issue 带 `id/code/evidence/reason/field/repo/suggestedCommand`。
- `doctor --fix-hints` 只打印修复命令：`git -C <repo> add -f <path>`、`cairn edit <id> --method ...`、`cairn log ... --hyp <id>`。
- 新增 `cairn mcp`：stdio JSON-RPC，六个工具 `check/log/verdict/frontier/why/brief`；冒烟测试覆盖 initialize/tools/list/brief/check/log/未知工具。
- 真图只读复测：570 节点 / 289 实验；stats 与 doctor 均为 **6 errors / 93 warnings**，exit 1；stats ~101ms，doctor ~82ms。
- 真图 95 → 6 errors 的构成：
  - 87 条 `memory/...` 从 error 降为 `unmapped-namespace` warning（配置问题：缺 `evidenceRoots.memory`）。
  - 2 条 `main-fork/...` 为 `unmapped-namespace` warning（配置问题：缺 `evidenceRoots.main-fork`）。
  - 6 条仍为 error（数据问题）：2 条 `ds_rescue` 目标缺失、1 条绝对 memory 路径缺失、1 条 doc 缺失、2 条 test_records 缺失。
  - 4 条 warning 中：2 条 test_records 确实未入库、1 条 18 个 open/blocked 实验缺 method、1 个 orphan hypothesis；均属 DarKSward 数据侧，CLI 只给提示。
- 26.0 副本（完整项目视图 + `evidenceRoots.memory` 映射，`CAIRN_SKIP_GIT=1`）：7 errors / 4 warnings；87 条 memory 引用中 85 条解析成功，2 条仍指向确实不存在的 `primary-goal-classkey.md`，未伪造证据。
- 最终：bun test 76 pass；typecheck 通过；未改 26.0 真图；未 push。
- 已提交 `2e27e47 feat: add config, doctor fix hints, and MCP server`（15 files，+1125/−71）；未 push。
