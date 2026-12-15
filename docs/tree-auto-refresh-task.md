# 任务：cairn 写操作后自动刷新 cairn-tree 导出（treeAutoRefresh）

> 来源：DarKSward 项目（fork 工作树）使用反馈，2026-12-15。本文件由 DarKSward 会话代写落盘，cairn 项目会话读后实现。

## 背景与现状

- cairn-tree 只有一次性导出（`src/tree-cli.ts`，无子命令=默认开发进度视图），无 watch、无写后钩子；`cairn` 写命令（log/edit/verdict/…）成功后不会刷新树。
- 消费者 DarKSward 靠自写脚本 `scripts/cairn_tree_refresh.ts`：先跑裸 `cairn-tree` 导出，再按导出结果现算重写 `Research Tree/_开发进度索引.md` 的数字。靠人手工跑脚本，漏跑则 Obsidian 研究树滞后（实测：主线程新写节点后树未更新即源于此）。
- 仓库：TypeScript + Bun，全局 `cairn`/`cairn-tree` 靠 `bun link`。先读 README、`src/cli.ts`、`src/tree-cli.ts`、`src/commands/`、`src/store.ts` 及 config 解析处（`evidenceRoots` 所在）。

## 目标

任何 cairn 写操作后，在项目 opt-in 开启的前提下自动刷新 cairn-tree 导出（及消费者配置的附属命令），使研究树永不滞后、无需手工脚本。

## 设计（定版，照此实现）

1. **`.cairn/config.json` 新增可选字段**：
   - `"treeAutoRefresh": true` —— 默认 `false` 保持兼容，项目 opt-in 开启。
   - `"treeRefreshCommand": "bun scripts/cairn_tree_refresh.ts"` —— 可选；导出后在项目根执行的 shell 命令，供消费者重写索引类附属文件。
2. **钩子点**：所有会写 `.cairn/nodes` 的命令成功后触发——`log` / `edit` / `verdict` / `dir` / `hyp` / `blk` / `fnd` / `resolve`。集中实现一处（如 cli 命令分发外层或 store 保存后），不要逐命令复制代码。
3. **触发条件**（全满足才跑）：config `treeAutoRefresh` 为 true、当前进程无 `CAIRN_NO_TREE_REFRESH=1`、无 `CAIRN_TREE_REFRESHING=1`。
   - 导出走与裸 `cairn-tree` 默认导出完全相同的代码路径（同 `--root`、默认开发进度视图）。
   - 跑 `treeRefreshCommand` 时注入 `CAIRN_TREE_REFRESHING=1` 防递归（刷新脚本内部再调 cairn-tree 导出属只读，不再触发钩子）。
4. **失败不阻断**：导出或命令失败只向 stderr 打一行 warning，原命令退出码不变。
5. **可选第二阶段**（简单才做，本任务可不做）：`cairn-tree watch` 子命令，`fs.watch` `.cairn/nodes`、800ms 防抖后跑同样的导出+命令。不要以守护进程为默认方案——同步钩子确定性优先。

## 测试（`bun test` 全绿 + 新增断言）

- 临时项目 config 开 `treeAutoRefresh`，CLI 跑一条 `cairn log` 后，断言 `cairn-tree/Research Tree` 出现对应节点文件（中间不手工跑 cairn-tree）。
- 未开启配置 → 不生成树；`CAIRN_NO_TREE_REFRESH=1` → 不生成树。
- 配置 `treeRefreshCommand` → 命令被执行（以 marker 文件断言）且不无限递归。
- 令导出故意失败 → `log` 仍成功、退出码 0、stderr 有 warning。

## 验收

- 在临时项目开启 `treeAutoRefresh` 跑一条 log，树自动更新；`bun link` 后全局 `cairn` 生效。
- 在 DarKSward fork 工作树 `/home/guava/orca/workspaces/DarKSward-main.independent/new_muse_1.3-fork` 做冒烟：其 `.cairn/config.json` 临时开启 `treeAutoRefresh` + `treeRefreshCommand: "bun scripts/cairn_tree_refresh.ts"`，跑一条 `cairn log` 测试节点验证树与索引同步更新，随后把该测试节点处理方式与主线会话确认（cairn 无 delete，不要擅自改 DarKSward 的图数据；冒烟也可只在临时项目做）。
- 同步更新 README 的 config 说明与用法，版本号按仓库惯例。

## 约束

- 最小 diff；不改导出格式与 manifest/`next` 保留语义；`tree-cli` 自身 `add`/`init` 已导出处不要重复触发。
- 不做无关重构；消费者脚本 `cairn_tree_refresh.ts` 的索引现算逻辑不搬进 cairn（靠 `treeRefreshCommand` 钩子衔接即可）。
