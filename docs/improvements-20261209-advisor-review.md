# cairn 改进清单（2026-12-09 常设顾问评审，B1–B8 已落地）

> 来源：DarKSward 常设顾问（advisor-standin）基于 26.0 真图（`/home/guava/orca/workspaces/DarKSward-main.independent/26.0/.cairn`，496 节点 / 249 实验）的只读评审。
> 本文件 = 本仓库的改进立项清单（canonical）。A/C 两类已在 DarKSward 侧完成，**本仓库只需实施 B1–B8**。
> 实施：cairn 仓库 `feat` 提交（`edit` / `doctor` evidence / `frontier --conditions` 等）。DarKSward 图仍只通过 CLI 在副本上验收，不手改 26.0 真图。

---

## 0. 体检基线（评审当日实测）

- 图结构干净：零解析错、750 条引用零悬空、零校验违规、零自动随机 id、零敏感值命中。
- `bun test` 64 个测试全过；`bun run typecheck` 通过；单命令约 50ms。
- 18 个真实查询（43520/20700/sbx0/callee/野读 等）都能命中对应节点。
- conditions 轴：43 条定案否定全带 `ios` 轴，`chain` 轴 0 处使用（符合设计）。
- **主要缺口 = 证据耐久性**：151/397 节点（38%）无任何入库证据指针；43 条定案否定里 14 条零入库证据。
- 另有数据瑕疵：`exp-261120-exfil-scope` 缺 build；3 条结论无 conditions；`b-borrow-rollback` 类型 unknown；3 处方向状态失真（见 B2 验收夹具）；`stats` 把 248/249 显示成 100%（实为 99.6%）。

---

## 1. 已在 DarKSward 侧完成（无需本仓库重做）

- **A1**：79 份被 cairn 引用但未入库的 `test_records` 已 `git add -f` 入库（DarKSward worktree commit `5c22d639`）。
- **A2**：`exp-261113-pureapi`、`exp-261114-14174-poc` 改判 `inconclusive`（result 原文保留；`h-14174-standalone` 回到「未定」）。
- **A3**：`exp-261110-dlsym-race` 改判 `inconclusive`（open 29 天未上机、method 空）。
- **A4**：`.cairn/.gitignore` 增加 `.obsidian/`（26.0 图 commit `0571f856`）。
- **A5**：5 个失效证据指针已记档（见 B1 验收夹具；现在修不了，等 B2）。
- **C1–C4**：DarKSward 的 CLAUDE.md cairn 规则 8/11/15/28 已补：body/mixed 命中先 `why`；`nodes:0` 按 exit 1；写节点前 `git add -f` test_records；被推翻的否定实验改判规则。

---

## 2. 待实施（本仓库）：B1–B8

### B1（高）doctor 增加证据检查：可达性 + 是否入库

**问题**：`doctor` 对以下 5 个失效指针报 0 error。CLI 当前完全不解析 evidence 语义，前缀映射（`new_muse13:` / `main-fork:` / `obsidian:` / `ds_rescue:` / `memory:`）只写在 DarKSward 的 `.cairn/README.md` 散文里。

**验收夹具（必须全部报出）**：
- `f-exfil-boundary`、`exp-261120-exfil-scope` → `memory/primary-goal-classkey.md` 不存在（DarKSward 的 MEMORY.md 索引同死链）。
- `f-bplan-rw`、`exp-261031-bplan-rw` → `ds_rescue/.../20261031_032000` 记录不存在。
- `exp-261110-keyb` → `commit:81636363` 不在本仓库对象库。

**需求**：
1. `config.json` 增加可选字段（保持 version 1 兼容）：evidence 前缀 → 绝对路径映射，例如
   `"evidenceRoots": {"new_muse13": "/home/guava/Projects/c3/.../new_muse_1.3", "memory": "...", "ds_rescue": "...", "main-fork": "...", "obsidian": "..."}`。
2. `doctor` 对每条 evidence 检查：格式可解析（前缀/相对路径/`commit:<sha>`）→ 目标存在（文件或 commit 对象）→ `test_records/` 类是否被 git 跟踪。
3. 输出分级：不存在 = error/warn（与现有 doctor 语义一致），未入库 = warning（不入 error）。
4. `--json` 输出带 `id / evidence / reason`。

**验收**：对 26.0 真图（或其副本）跑 `doctor`，上列 5 条全部出现在报告中；对正常节点零误报。

---

### B2（高）通用编辑命令 `edit <id>`

**问题**：`verdict`（`src/commands/record.ts:226+`）只能改**未定案实验**；结论/方向/卡点没有编辑命令，导致存量失真修不了：
- 方向状态至少 3 处失真：`d-wasm-jt` 标暂停但近 14 天有 7 个实验；`d-dyld-tpro` 标进行中但 6 个实验 5 个定案否定、11-19 后无动作；`d-slide` 标进行中但 11-14 后无动作。
- 148 条结论、14 个方向、53 个假设**零别名**（`野读` 命中 9、`wildread` 命中 2 —— 查重要靠人工）。
- `b-borrow-rollback` 类型仍是 `unknown`。
- 瑕疵节点：`exp-261120-exfil-scope` 缺 `build`；3 条结论无 `conditions`。

**需求**：
1. 新增 `edit <id> [--title …] [--alias +xxx/−xxx …] [--body …] [--result …] [--status …] [--type …] [--conditions-append …]`。
2. **允许对 final 节点追加 `evidence`/`commit`**（证据耐久性补救），但**判决（verdict/final）仍不可改写** —— final 节点照旧只能通过新实验 `--from` / 新结论 `--supersedes` 反转。
3. 节点文件格式仍由 CLI 维护（禁止提示用户手改）。

**验收**：用副本图完成上述 3 处方向状态、`b-borrow-rollback` 类型、`exp-261120-exfil-scope` 的 build、3 条结论 conditions 的修正，`doctor` 保持 0 error；final 实验的 verdict 仍被拒绝修改。

---

### B3（中）root 解析防呆

**问题**：`src/store.ts:182-194` 的 `findRoot` 只判目录存在；`src/store.ts:100-106` 缺 `config.json` 也返回默认配置放行。实测空 vault `~/.cairn` 会让漏带 `--root` 的 `check` 静默返回 `ok:true, nodes:0`（exit 0），即**查重假通过**；`log/fnd/blk` 还会写孤儿节点。

**需求**：
1. `findRoot` 要求 `.cairn/config.json` 存在（或 `init` 标记），否则视同未初始化。
2. 0 实验的图：`check` 退出非 0（建议 exit 1，文档写明）；其余命令给明确 `not-initialized` 错误。

**验收**：`mkdir -p /tmp/x/.cairn && cairn --root /tmp/x check "x"` → 非 0 + 明确错误；26.0 真图行为不变；`~/.cairn` 类空目录不再能被向上遍历命中。

---

### B4（中）verdict 列表参数：追加语义 + 缩短告警

**问题**：`src/commands/record.ts:258-262` 传任一 `--evidence/--conditions/--hits/--yields/--assumes` 即**整体替换**；只传一条会静默丢掉旧指针（目前靠 DarKSward 规则 27 的人工「全量重列」兜底）。

**需求**：
1. 增加 `--evidence-append` / `--conditions-append` 等追加参数（或通用 `--append`）。
2. 列表变短且未加 `--force` 时报错；`--force` 时打印旧列表被替换的 warning。
3. 与 B2 联动：允许对 final 节点追加 `evidence`/`commit`。

**验收**：单测覆盖——原 3 条 evidence 追加 1 条后为 4 条；变短无 `--force` 报错；有 `--force` 通过且给出 warning。

---

### B5（中）check 输出标出命中字段

**问题**：`check "字体"` 的 exit 3 只来自一条 `body` 命中（`exp-261201-pv-farband`，`field=body`），调用方无法区分「真死路」与「正文误命中」。

**需求**：文本与 `--json` 输出中，每条命中带 `field=title|alias|id|body` 标签。

**验收**：上述查询输出 `field=body`；title/alias 命中标注正确。

---

### B6（低）doctor 警告 open/blocked 实验缺 method

**问题**：249 个实验 `method` 全空；DarKSward 规则 24 要求的「预注册判据」在图里查不到。

**需求**：`doctor` 增加 warning（不是 error）：open/blocked 实验缺 `method` 的计数与 id 列表（`--json` 可读）。

**验收**：真图上产出该 warning 列表；不影响现有 doctor 退出码语义。

---

### B7（低）卡点/方向/假设支持 conditions，frontier 可按条件过滤

**问题**：24 个未解卡点里 5 个属于已暂停的 18.x/Bitpie 线；`frontier` 无法按 `ios=26.0` 过滤。

**需求**：`blk` / `dir` / `hyp` 支持 `--conditions`；`frontier --conditions ios=26.0` 过滤显示。

**验收**：真图上 `frontier --conditions ios=26.0` 不再显示 18.x 卡点；不带参数行为不变。

---

### B8（低）stats 百分比取整

**问题**：248/249 显示成 100%（实为 99.6%）。

**需求**：保留一位小数（或向下取整）；「已判读」文案不得四舍五入成 100%。

**验收**：249 实验、248 判读 → 显示 99.6%。

---

## 3. 明确不做（评审结论，勿自行扩大范围）

- **不加文件锁**：单写者规则（DarKSward 规则 36）够用。
- **不改 9 个实验的 id 日期**：id 是稳定键，改名会断引用。
- **不重跑 `.cairn/import/` 回填脚本**：非幂等（DarKSward 红线 32）。
- **不统一 161 条绝对路径 evidence**：写法不统一但不影响解析，B1 的映射表已覆盖。

---

## 4. 工程约束（红线）

1. **不改 `.cairn/nodes/*.md` 手工格式**：一切变更走 CLI；关系块由程序维护。
2. **保持零运行时依赖**：`package.json` 只有 devDependencies；`bun test` + `tsc --noEmit` 必须全绿。
3. **config.json 兼容 version 1**：新增字段必须可选，老图不迁移也能跑。
4. **性能不退化**：单命令 ~50ms 量级，不得引入明显 IO 放大。
5. **提交格式**：`<type>: <描述>`（中文）。
6. **不要改 DarKSward 的图**（26.0 worktree）：本仓库只改 CLI + 测试 + 文档。
7. **CLI 入口**：开发仓库内 `bun link` 后全局 `cairn` 即本仓库 `src/cli.ts`。`~/.claude/skills/cairn/scripts/cairn` 优先 `PATH` 上的 `cairn`（link 后），否则 `CAIRN_BIN`，再否则 `bun $CAIRN_HOME/src/cli.ts`。

---

## 5. 开工命令

```bash
cd /home/guava/orca/projects/cairn
bun install
bun link               # 全局 PATH 出现 cairn；skill 包装器会优先用它
bun test               # 72 个测试
bun run typecheck

# 未 link 时仍可：bun src/cli.ts --help

# 用真图副本验收（不要直接改 26.0 真图）
TMP=$(mktemp -d)
cp -r /home/guava/orca/workspaces/DarKSward-main.independent/26.0/.cairn "$TMP/.cairn"
cairn --root "$TMP" doctor
cairn --root "$TMP" stats
cairn --root "$TMP" check "字体" --json
```

## 6. 验收总检

- `doctor` 报出 §2-B1 的 5 个失效指针；正常节点零误报。
- `stats` 显示 99.6%（B8）。
- `check "字体"` 输出 `field=body`（B5）。
- 副本图上 `edit` 修好 3 处方向状态、`b-borrow-rollback` 类型、`exp-261120-exfil-scope` 的 build、3 条结论 conditions（B2）。
- `verdict` 追加证据不丢旧指针；缩短未 `--force` 报错（B4）。
- 空 `.cairn`（无 config.json）被拒，退出非 0（B3）。
- `bun test`、`bun run typecheck` 全绿；`frontier --conditions ios=26.0` 过滤正确（B7）。
