# cairn stats/doctor evidence 只读预调查

调查日期：2026-12-10。本次没有修改 cairn 源码、DarKSward 图数据、实验、结论或任何工作区内容；也没有 commit 或 push。

## 1. 执行环境与 root

- 命令：`"$HOME/.claude/skills/cairn/scripts/cairn" --root "$ROOT" stats|doctor`
- root：`/home/guava/orca/workspaces/DarKSward-main.independent/26.0`
- 版本：`cairn 0.2.0`、Bun `1.4.0`、Node `v25.7.0`、Git `2.56.1`
- 采集时间：`2026-12-10T18:49:51+08:00`
- HEAD：`11de19d41618604b112b244ebe757aa41e7039af`，分支 `guava/26.0`
- git dir：`/home/guava/Projects/c3/DarKSward-main.independent/.git/worktrees/1628736-22ddb99d-451f-44c6-bcfa-24be84784b59`
- git common dir：`/home/guava/Projects/c3/DarKSward-main.independent/.git`
- 唯一 evidence root：`new_muse13 → /home/guava/orca/workspaces/DarKSward-main.independent/new_muse_1.3`
- 退出码：`stats 0`、`doctor 1`
- 原始明细：`/home/guava/orca/projects/cairn/.planning/2026-12-10-stats-doctor-evidence-readonly/raw/`
- 机器报告：[`2026-12-10-stats-doctor-evidence-report.json`](2026-12-10-stats-doctor-evidence-report.json)

本次实测为 **537 节点、169 errors、347 warnings**。早先观察到的 536 节点、346 warnings 未能复现，不回写旧数字。

## 2. 两套健康口径

`stats` 与 `doctor` 使用相同的 `--root` 解析和 Store，但不使用相同问题集合：

| 命令 | 统计来源 | 本次结果 |
|---|---|---|
| `stats` | 载入问题 + 结构不变式 | 0 error、1 warning |
| `doctor` | 上述内容 + evidence 可达性 + open/blocked 缺 method | 169 errors、347 warnings |

`stats` 那条 warning 是 `orphan-hypothesis: h-e2-read-budget`。`doctor` 额外的 169 errors 全部是 `evidence-missing`；额外 warnings 为 336 条 `evidence-not-tracked`、9 条 `evidence-unmapped`、1 条聚合的 `open-no-method`（18 个实验）。

因此，0/1 与 169/347 不是同一检查的两种编码，而是 `stats` 完全没有调用 evidence resolver。

## 3. 全量分类

514 条 evidence 问题分为：

| 阶段 | 记录 | 节点 | error | warning |
|---|---:|---:|---:|---:|
| 规则可消除的解析误报 | 338 | 159 | 4 | 334 |
| 仍开放 | 176 | 133 | 165 | 11 |

### 3.1 规则可消除

| 子类 | 归属 | 记录 | 节点 | 判定 |
|---|---|---:|---:|---|
| 跨 worktree 的 Git 根错误 | tool-root/resolver | 264 | 97 | `out_of_root_supported`：文件在 `new_muse_1.3` 且已入库，但当前用 26.0 根检查 |
| 跨独立仓库的 Git 根错误 | tool-root/resolver | 70 | 59 | `valid_external_resolved`：绝对路径在 `/home/guava/ds_rescue` 且已入库 |
| 行号后缀被当成文件名 | tool-root/resolver | 4 | 4 | 3 条映射到已入库的 `new_muse_1.3`，1 条在 26.0 根内且已入库 |

四条行号误报的文件和行范围都真实有效：

- `exp-261210-c1c2` → `parse-surface-census-20261210.md:17`
- `f-imgio-stranchor-falseneg` → 同一文件 `:16`
- `f-cve43445-aat-rootcause` → `f0-1-coretext-bindiff-20261210.md:7`
- `f-cve-window` → `doc/ios26_research/index.md:6-17`

这不是文件不存在，也不是未入库。

### 3.2 仍开放

| 子类 | 归属 | 记录 | 节点 | 修复归属 |
|---|---|---:|---:|---|
| `memory/...` 未映射，旧 memory 目录有同名但不在 Git 仓 | data-stale-reference | 86 | 70 | 补耐久指针；不能只加本机路径 |
| `ds_rescue:` 未映射，但独立仓有精确入库文件 | tool-root/resolver | 68 | 50 | 源码支持命名空间，再把指针改成耐久形式 |
| `CLAUDE.md:48-50`、`AGENTS.md:70-76`、`findings.md:<行>` 被误读成命名空间 | tool-root/resolver | 9 | 9 | 源码先剥离行号，再按 root 相对路径解析 |
| 已归档计划绝对路径不存在，且无 commit 锚点 | data-stale-reference | 5 | 5 | 用正常 CLI 追加耐久证据 |
| `main-fork` 候选文件存在，但被 `test_records/` 忽略规则排除 | not-tracked | 2 | 2 | 入库或改指向已入库副本 |
| `new_muse13:test_records` 两个 2026-12-09 文件存在但确实未入库 | not-tracked | 2 | 1 | 入库；这不是跨仓误报 |
| `ds_rescue` 精确路径不存在，只有其他 worktree 同名副本 | data-stale-reference | 2 | 2 | 补指向具体入库副本的耐久指针 |
| `memory/primary-goal-classkey.md` 候选也不存在 | data-missing-evidence | 1 | 1 | 重新定位证据 |
| 绝对旧 memory 路径的同一文件也不存在 | data-missing-evidence | 1 | 1 | 重新定位证据 |

另有两条非 evidence warning 保持开放：`open-no-method` 属于健康聚合告警，`orphan-hypothesis` 是真实图结构状态。

## 4. 数量结论

不能把 169 条 error 整体解释成历史误报：

- **72/169 errors** 是工具解析缺陷：4 条行号误报，68 条是未映射但精确外部文件已入库。
- **93/169 errors** 是陈旧或不可移植引用：本机可能有候选，但没有合格的耐久、可移植证据。
- **4/169 errors** 是文件存在却未入库，或候选被忽略规则排除。
- **2/169 errors** 是目前连候选文件都找不到的真实缺失。
- warnings 中 **334/336 条 not-tracked 是 Git 根误报**；剩余 2 条是真实未入库。

`memory/` 不能自动改写成 `memory:`。当前解析器把前者当成项目内相对路径，把后者当成未映射命名空间；fixture 已复现这一分歧。即使补上本机旧 memory 目录映射，这些文件仍不在 Git 仓内，不满足可移植证据条件。

## 5. 隔离 fixture 现状

临时位置：`/tmp/cairn-evidence-readonly-QLY4ie`；清单与结果已复制到 raw 目录。当前解析器表现：

| 样例 | 结果 |
|---|---|
| `memory:sample.md` | `evidence-unmapped` warning |
| `memory/sample.md` | `evidence-missing` error |
| 已入库的 `new_muse13:test_records/sample.md` | 被项目 Git 根误报 `evidence-not-tracked` |
| 同一文件加 `:2` | `evidence-missing` error |
| 旧 worktree 绝对路径 | 误报 `evidence-not-tracked` |
| 存在的归档计划绝对路径 | 无问题 |
| 缺失的归档计划路径 | `evidence-missing` error |
| 仓内 `commit:<sha>` | 无问题 |
| 仓外 `commit:<sha>` | `evidence-commit-missing` warning |
| `CLAUDE.md:1` | 被误读为未映射命名空间 |

## 6. 最小修复范围

必须改源码，但本次不实施：

- `src/evidence.ts`：把 scheme、namespace、路径、行号 locator 分开；按目标文件所在仓库判断 Git 跟踪；不再把外部绝对路径截成项目相对路径。
- `src/commands/views.ts`：让 `stats` 与 `doctor` 使用同一 canonical health adapter，并分别输出 `current_blocking_errors` 与 `historical_non_blocking_issues`。
- `src/store.ts`：保留显式 namespace 映射，不把本机偶然路径隐式升级为有效证据。
- `test/improvements.test.ts`：补 root、映射、行号、跨仓入库、真实缺失和 stats/doctor 一致性测试。

可在源码修复后通过正常 cairn CLI 处理的数据项：

- 为归档计划、旧 memory 笔记和只有 worktree 副本的记录追加 `commit:<sha>` 或已入库文件指针。
- 入库两个确实未跟踪的 `new_muse13:test_records` 文件，或改指向已入库等价证据。
- 两个完全找不到候选的记录需要重新定位，不能放入历史桶。

健康报告不得把真实缺失混入历史桶，也不得通过删除引用或忽略全部错误显示全绿。

## 7. 后续测试要求

独立修复应覆盖：显式 root、namespace 映射、行号单行与范围、跨 worktree、跨独立仓、未入库、真实缺失、仓内外 commit，以及 stats 与 doctor 的同一健康适配器一致性。具体质量门由 cairn 项目自行确定。

## 8. 后续源码修复状态（2026-12-10）

源码修复已实施，真实图数据未修改：

- `src/evidence.ts` 已剥离合法行号，并按目标文件所在 Git 仓库判断 `test_records` 入库状态。
- `src/commands/views.ts` 的 `stats` 与 `doctor` 已共用 `collectHealth()`。
- 真图验收从 169 errors / 347 warnings 变为 **165 errors / 4 warnings**，两边计数一致，退出码均为 1。
- 消除的是 4 条行号误报和 334 条跨仓 Git 根误报；165 条真实缺失、未映射或陈旧引用仍保留。
- 9 条 `CLAUDE.md`、`findings.md`、`AGENTS.md` 行号引用已正确解析到 26.0 根内现存文件。
- 未添加隐式本机 `memory/` 映射，也未修改 `.cairn/config.json` 或任何节点。
