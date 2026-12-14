---
name: cairn
description: >
  Use this skill whenever a research / experiment task starts in a project that
  has a .cairn/ directory, or when the user asks whether a path was already
  tried, wants to record an experiment or dead end, inspect the research
  frontier, resolve a blocker, or export the trail graph. Trigger words:
  cairn, 探索路线图, 实验记录, 查重, 走过吗, 为什么死, 死路, 卡点, 结论,
  前沿, research trail, dead end, experiment log, frontier, blocker.
  Runs the cairn CLI and the .cairn/ Markdown graph; never replaces it with
  ad-hoc Markdown edits.
---

# cairn — 探索路线图

把研究 / 实验路线记成两层属性图：**方向 → 假设 → 实验**（判决链，按时间分叉）+
**卡点 / 结论**（规范实体，负责跨分支汇聚）。数据在项目根的 `.cairn/`，
一节点一 Markdown，随项目进 Git。

## 使用时机

AI agent 在下面这些时候用 cairn：

- 项目已有 `.cairn/`，并且要开始一条研究、实验、排障或逆向路线。动手前先 `check`。
- 用户问这条路走过吗、当时为什么死、证据在哪、结论现在还成立吗。
- 一轮实验做完、被卡住、卡点解开、或结论被推翻时，用 `log` / `verdict` / `resolve` 记下来。
- 新会话接手、要看前沿、或要把路线图导出给人看时，用 `brief` / `frontier` / `render`。

不要用的时候：

- 普通改代码、写文档、跑已有命令，不是在试一条可能已经走过的路线。
- 项目没有 `.cairn/`，且用户没有明确要求记录这项研究。这时报告未初始化，不要擅自 `init`。
- `check` 退出码 1 或 `not-initialized` 不是“没走过”，也不要因此在子目录另建一张图。

## 0. 找到 CLI

**推荐**：在 [cairn](https://github.com/IWGUA/cairn) 仓库执行 `bun install && bun link`，
全局 PATH 即有 `cairn`。本 skill 的 `scripts/cairn` 会优先用 PATH 上的 `cairn`。

```bash
# 开发 / 安装 cairn 本身
cd /path/to/cairn
bun install && bun link
cairn --version

# 在任意研究项目里（未 link 时用仓库内包装器；克隆后默认 CAIRN_HOME=该仓库根）
CAIRN="/path/to/cairn/.claude/skills/cairn/scripts/cairn"
"$CAIRN" --help
```

- 包装器位于本仓库 **`.claude/skills/cairn/scripts/cairn`**（可拷到其他项目的 `.claude/skills/cairn/`）。
- 未 link 时设 **`CAIRN_HOME`** 为 cairn 源码根目录；在 cairn 仓库内运行时默认自动推断。
- 命令在**该研究项目**运行，只读它根目录下的 `.cairn/`。未给 `--root` 时，当前目录有库就用当前目录；否则只在 Git 仓库内向上找到最近的 `.git`。没有 `.git` 时加 `--root <项目根>`。
- `not-initialized` / exit 1 不是“没走过”。不要因为向上找不到库就在子目录里 `cairn init`。Git 仓库里上级已有库时，CLI 会拒绝这次 init，除非 `--force`。非 Git 项目在子目录里要带 `--root`。
- Bash 状态不跨调用：每条命令前重新设 `CAIRN=…` 或依赖 PATH 上的 `cairn`。
- 无 `.cairn/` 时：**仅用户明确要求记录/跟踪研究**才 `init`。

## 1. 铁律

1. **开工前先查重**：有 `.cairn/` 时，试路线前先 `cairn check "<关键词>"`。
2. **退出码 3 = 定案否定**：停下；`why <id>`；无用户要求不默认重试。
3. **退出码 4 = 可重开**：转述卡点已解 / 前提作废 / 条件变化。
4. **退出码 0 ≠ 新路**：转述已判读覆盖率（一位小数）；**0 条实验**时 `check` 为 **exit 1**。
5. **看 `field=`**：`field=body` 宜先 `why` 再判断是否真死路。
6. **判决不改写**：`final` 不可再 `verdict`；反转用新实验 `--from` 或结论 `--supersedes`；
   可 `edit --evidence-append` / `verdict --evidence-append` 补证据。
7. **列表追加**：`--evidence-append` 等；整体变短需 `--force`。
8. **一条 `log`** 记一轮；**勿手改** `.cairn/nodes/*.md`；勿写用户 Obsidian 库。

## 2. 标准工作流

```bash
cairn check "关键词" --json
cairn log "<标题>" --verdict refute --final --conditions runner=small --evidence runs://...
cairn resolve "<卡点>" --by <节点>
cairn frontier --conditions ios=26.0
cairn edit <id> --alias +别名 --evidence-append path:line
cairn brief
cairn doctor
cairn doctor --fix-hints
cairn config set evidenceRoots.memory ~/notes/memory
cairn mcp
cairn render --direction <方向> --out docs/trail.md
```

## 3. 数据模型与退出码

见仓库 [README.md](../../../README.md)、[docs/USAGE.zh-CN.md](../../../docs/USAGE.zh-CN.md)。

## 4. 不要做什么

不用 `grep` 代替 `check`；不把 `blocked` 说成假设证伪；不擅自 `init`；不复制 `.cairn/` 进个人知识库。
