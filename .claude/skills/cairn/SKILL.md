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
- 新会话接手、要看前沿、或要把路线图导出给人看时，用 `brief` / `frontier` / `render`。给人看单亲树时用 `cairn-tree`。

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
3. **退出码 4 = 可重开**：转述卡点已解 / 前提作废 / 条件变化 / 测量不可信。
   人写的 `--reopen "<一句>"` 只写进定案否定的 `reopen` 字段，frontier / why 能看见；没有这些信号时不把 exit 3 变成 4。
4. **退出码 0 ≠ 新路**：转述已判读覆盖率（一位小数）；**0 条实验**时 `check` 为 **exit 1**。
5. **看 `field=`**：`field=body` 宜先 `why` 再判断是否真死路。
6. **判决不改写**：`final` 不可再 `verdict`；反转用新实验 `--from` 或结论 `--supersedes`；
   可 `edit --evidence-append` / `verdict --evidence-append` 补证据。
7. **列表追加**：`--evidence-append` 等；整体变短需 `--force`。
8. **一条 `log`** 记一轮；**勿手改** `.cairn/nodes/*.md`；勿写用户 Obsidian 库。
9. **beads 只记 id**：`log` / `verdict` / `edit` 的 `--bead bd-a1b2`（可含点，如 `bd-a3f8.1`）写在实验 frontmatter 的 `bead`。`ls --bead bd-a1b2` 只列该字段相等的实验。`check` 命中带 bead 的实验时会显示 `beads:`；`brief` 对进行中的实验也会显示。不要调用 `bd`，不要读 `.beads/`，不要把 id 写进 evidence，不要做 ready / claim / close。

## 2. 标准工作流

```bash
cairn check "关键词" --json
cairn log "<标题>" --verdict refute --final --conditions runner=small --evidence runs://...
# 同一观察下的互斥解释：不是 --from。命中已证伪的那一支仍是 exit 3，输出会列出其他支；不要把整件事当成已死。
cairn log "<实验>" --of <观察> --hyp "new:<解释>" --verdict refute --final --conditions runner=small --evidence runs://...
# 测量不可信：不改判决。check 从 exit 3 变 4。--from 的新实验不继承。
cairn edit <实验> --poison-by <结论> --poison-reason "<为什么这次测量不算>"
# 测量范围不是结果的适用范围。--poison-scope 只划定坏测量落在哪一段，不缩小「测量不可信」，也不改 check 的退出码。没写不等于坏测量到处都算数。
cairn edit <实验> --poison-scope "<坏测量落在哪一段>"
# 对照不是接续。--against 只记比的是哪次，不改 check 的退出码。
cairn log "<这次>" --against <对照实验> --verdict support --final --conditions k=128 --evidence runs://...
# 来源不是接续。--inspired-by 只记看见谁才做的，不改 check 的退出码。看见一条死路再做另一次，死路仍是 exit 3。
cairn log "<这次>" --inspired-by <实验或结论> --verdict support --final --conditions order=fixed --evidence runs://...
# 接着做不是接续。--continues 只记这次把哪条还没做完的线拿起来。上次的判决还是上次的，也不改 check 的退出码。
cairn log "<这次>" --continues <实验或结论> --verdict support --final --conditions k=128 --evidence runs://...
# 复现不是接续，也不是对照。--replicates 只记这次在把谁再做一遍，不改原来那次的判决，也不改 check 的退出码。
cairn log "<这次>" --replicates <实验或结论> --verdict support --final --conditions host=other --evidence runs://...
# 用过不是前提。--uses 只记这次用了谁的结果，对方作废也不重开，也不改 check 的退出码。
cairn log "<这次>" --uses <实验或结论> --verdict support --final --conditions tail=long --evidence runs://...
# 依靠不是前提，也不是用过。--relies-on 只记这次做工依靠谁还成立。对方作废也不重开，也不改 check 的退出码。
cairn log "<这次>" --relies-on <实验或结论> --verdict support --final --conditions tail=long --evidence runs://...
# 汇总不是产出。--gathers 只记这条结论收了哪几次，不改 check 的退出码。
cairn fnd "<结论>" --gathers <实验> --gathers <另一次> --evidence runs://...
# 异议不是推翻。--objects 只记哪次实验对这条提过还没回答的反对，不把结论作废，也不改 check 的退出码。
cairn edit <结论> --objects <实验>
# 收宽不是推翻，也不是汇总。--generalizes 只记这条把哪段已经写了范围的结果收得更宽。结论自己也要先写范围。不改 check 的退出码。
cairn fnd "<更宽的结论>" --scope "<这条自己的范围>" --generalizes <实验或结论>
# 收窄不是推翻，也不是收宽。--narrows 只记这条把哪条更宽的主张收得更窄。结论自己要先写范围。对象没写范围不是到处成立，也不因此作废。不改 check 的退出码。
cairn fnd "<更窄的结论>" --scope "<这条自己的范围>" --narrows <实验或结论>
# 顶住不是异议，也不是推翻。--withstands 只记这条已经权衡过、结论仍然成立的反证。不把结论作废，也不改 check 的退出码。
cairn edit <结论> --withstands <实验>
# 打破不是推翻本身，也不是异议或顶住。--broken-by 只记新结论推翻旧结论时，是哪次实验把旧结论打破。不改 check 的退出码。
cairn fnd "<新结论>" --supersedes <旧结论> --broken-by <实验>
# 排除不是顶住，也不是异议或打破。--rules-out 只记这条还成立的结论旁边，哪次定案否定别再走。不改 check 的退出码。
cairn edit <结论> --rules-out <实验>
# 跑过不是证据。--ran 只记这次实际跑了没有，不改判决，也不启动进程。
# 这一次的种子写在行尾 ~seed。没写不是 seed 0，也不是 method。不改 check 的退出码。
# 这一次的命令写在种子后面 ~~命令。没写不是空命令，也不是 method。不改 check 的退出码。
# 这一次的产物目录写在命令后面 ~~~目录。命令不能写三个连着的 ~，那是目录的开头。没写不是空目录，也不是产物。不改 check 的退出码。
# 这一次的数字不算：状态#原因。只说这一条，不把整次实验标成测量不可信，也不改 check 的退出码。
cairn log "<标题>" --ran "completed#分母用错了@runner|runs://id~42~~python eval.py~~~/tmp/run" --verdict refute --final --conditions k=64 --evidence runs://verdict
# 产物不是证据，也不是跑的记录。--artifact 只记这次产出的文件在哪，不改判决。
cairn log "<标题>" --artifact 指标|runs://id --verdict refute --final --conditions k=64 --evidence runs://verdict
# 收尾标准不是判决。--exit 只记什么情况算这次做完，不改 check 的退出码。
cairn log "<标题>" --exit "3 个 seed 方差稳住"
# 适用范围不是条件，也不是判决。--scope 只划定在哪一段成立，不改 check 的退出码。没写不等于到处成立。
cairn log "<标题>" --scope "只在 chunked reader、文件大于 2GB"
cairn fnd "<结论>" --scope "不含 streaming"
# 把握不是判决。实验的 --confidence 只记 low、medium 或 high，不改 check 的退出码。没写不等于 medium。
cairn log "<标题>" --confidence low --verdict refute --final --conditions k=64 --evidence runs://k64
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

窗记录不走上面的 `log`。`cairn-record` 是另一条命令：`window` 从标准输入读 JSON，一次写记录、账本一行和 `appends`。范例在 `cairn-record window --help`。不改判决，退出码只有 0 和 1。九个章节每次都留着，空的也写标题。`判决段` 不是 verdict。账本加在「日期」表最后一行数据后面，中间空行不会把表切断。没给 `time` 和 `file`、同一天同一标题已有记录时拒绝。JSON 里的 `experiment` 会在落盘前先确认 PATH 上有 cairn、该节点是实验；对不上就不写文件。通过后才调 `cairn edit --artifact`，那是产物指针，不是证据。挂接或写入失败会把这次写下的文件改回去。没写实验 id 就不碰图。

`cairn-record preflight --manifest <相对路径> --prereg <相对路径> [--gate <shell命令>]`（或 `--json -`）只读核对 manifest / prereg 与可选 gate，失败列出具体项并 exit 1。`window` JSON 的 `preflight` 在任何写入（记录、账本、appends、`cairn edit`）之前先跑同一套检查，失败零写入；`error.details.preflight` 说明原因。`gate` 只在显式给出时执行，不给不跑。

想强制每次 `log` 都挂假设时 `cairn config set requireHypothesis true`（默认关；`config get` 未设置读 `false`）。开启后 `log` 缺非空 `--hyp` 会失败并给出 `cairn hyp ...` 的下一步；单独的 `--hyp new:<标题>` 同命令建假设并挂上（方向取自 `--dir`）；`edit --hyp-remove` 不能摘掉最后一个假设；`doctor` 报 `experiment-no-hypothesis` warning，不自动回填旧节点。关闭时行为不变，`import` 不受影响。

`cairn-hook` 是与 cairn 同级的独立命令，不是 `cairn` 子命令，也不写 `.cairn/`。`cairn-hook print-settings` 输出项目级 `.claude/settings.json` 片段（只放项目，不装全局）：`pre-tool-use` 拦缺非空 `--hyp` 的 `cairn log`，拦手改 `.cairn/nodes/` 的 Write/Edit/MultiEdit，也拦 Bash 里明显写 `.cairn/nodes/` 的重定向 / `tee` / `sed -i` / `cp` / `mv` / `rm`（读节点、写别处、引号里的字面量不动）；`session-start` 在本项目能跑 cairn 时把 `cairn brief` 注入上下文。hook 恒 exit 0，解析不确定或非 cairn 命令静默放行。装 hook 本身就是这层约束的开关，hook 不读 `.cairn/config.json`，与 CLI 侧的 `requireHypothesis` 相互独立；可与旧 `cairn-check.ts` 查重示例并列挂 PreToolUse，合并配置见 `docs/USAGE.zh-CN.md` §5。

## 3. 数据模型与退出码

见仓库 [README.md](../../../README.md)、[docs/USAGE.zh-CN.md](../../../docs/USAGE.zh-CN.md)。

## 3.5 cairn-tree（人看的单亲树视图）

把图投影成 Obsidian 插件 Research Notes Tree（`thesis-tree`）兼容的单亲树，默认落点 `<项目根>/cairn-tree/Research Tree/`（整个 `<项目根>/cairn-tree/` 当 vault 打开）：

```bash
cairn-tree init                                   # 把当前开发进度写入默认目录；打印 Obsidian 打开步骤
cairn-tree                                        # 把当前开发进度（进度视图）整体重生成到默认目录（只读 .cairn）
cairn-tree add "<方向标题>" --goal "<目标>"        # 经 cairn dir 新建方向并立即刷新树（其余选项同 cairn dir）
cairn-tree add "开发计划" --goal "<目标>" --plan    # 新建并标记为开发计划：默认目录只有这一个文件夹
cairn-tree plan <方向引用>                         # 把已有方向标记为开发计划（节点 frontmatter 写 plan: true）并刷新
cairn-tree unplan <方向引用>                       # 取消开发计划标记并刷新
cairn-tree --out <目录>                            # 显式 --out：全量导出（所有方向/状态 + 未归属方向），直接作为生成目录
cairn-tree --direction <方向> --out <目录>         # 单方向全量导出，必须显式 --out
```

- 默认落点是进度视图：方向范围 = 带 `plan: true` 标记的开发计划方向（不论 status）；没有标记时回退为全部 `active` 方向。两种范围都只含未收尾节点（映射为 main/exploring；不含已验证/已废弃节点、已解卡点、未归属方向项目），过滤计数见输出 `filtered`。显式 `--out` 才是全量。
- 只想看一个开发计划文件夹：给方向打 `plan: true`（`cairn-tree plan <方向>`）。计划条目用普通 cairn 命令记，`--dir` 把开发计划方向放第一位。
- 投影只读 `.cairn/`；写 `.cairn/` 只有 `add`（经本机 `cairn dir` 子进程建节点）和 `plan`/`unplan`（只增删方向节点 frontmatter 的 `plan: true` 一行）。实现已与 cairn 内部模块脱钩：读图只依赖所在项目 `.cairn/nodes/*.md` 契约并本地算派生状态，不 import `Session`/`Store`/`Graph`/`model`。cairn 仍是唯一正本。
- `add` 遇到标题完全相同的方向已存在 → 不新建、不导出，报已有 id，非零退出；方向建成但导出失败 → 打印「方向已建（id），树没刷新：原因」，非零退出。
- `cairn-tree/` 根下 `.obsidian/` 等非生成文件不碰；插件中文界面首次默认节点文件夹叫「研究樹」，需手动改成 `Research Tree`。
- 生成文件带 `<!-- GENERATED ... -->`，除人工 `next` 外重新生成会被覆盖；改状态/记录实验仍用 cairn 命令，别在 Obsidian 里改。
- 假设的 `of`（要解释的观察）不是树的父子。单亲树仍按方向挂假设，`of` 只出现在假设节点的「跨边关系」里。
- 实验的 `against`（对照的是哪次实验）也不是树的父子。它只出现在实验节点的「跨边关系」里。
- 实验的 `inspiredBy`（看见谁才做的）也不是树的父子。它只出现在实验节点的「跨边关系」里。
- 实验的 `continues`（这次接着做谁）也不是树的父子。它只出现在实验节点的「跨边关系」里。上次的判决还是上次的。
- 实验的 `replicates`（这次在把谁再做一遍）也不是树的父子。它只出现在实验节点的「跨边关系」里。
- 实验的 `uses`（这次用了谁的结果）也不是树的父子。它只出现在实验节点的「跨边关系」里。对方作废也不重开。
- 实验的 `reliesOn`（这次做工依靠谁还成立）也不是树的父子。它只出现在实验节点的「跨边关系」里。对方作废也不重开，和用过不是同一条边。
- 结论的 `gathers`（收了哪几次实验）也不是树的父子。结论不进树；实验节点的「跨边关系」里写一行「被汇总」。
- 结论的 `objects`（哪次实验提过还没回答的反对）也不是树的父子。结论不进树；实验节点的「跨边关系」里写一行「被记为异议」。它不把结论作废。
- 结论的 `generalizes`（把哪段已经写了范围的结果收得更宽）也不是树的父子。结论不进树；实验节点的「跨边关系」里写一行「被收宽」。对象不作废，范围没写也不能收。
- 结论的 `narrows`（把哪条更宽的主张收得更窄）也不是树的父子。结论不进树；实验节点的「跨边关系」里写一行「被收窄」。对象不作废。对象没写范围也能收，因为没写不是到处成立。
- 结论的 `withstands`（已经顶住的反证来自哪次实验）也不是树的父子。结论不进树；实验节点的「跨边关系」里写一行「被顶住」。它不把结论作废，也不是还没回答的异议。
- 结论的 `brokenBy`（推翻旧结论时，打破它的是哪次实验）也不是树的父子。结论不进树；实验节点的「跨边关系」里写一行「被记为打破」。它不另作废旧结论，作废仍只看 `supersedes`。
- 结论的 `rulesOut`（哪次定案否定是别再走的死路）也不是树的父子。结论不进树；实验节点的「跨边关系」里写一行「被排除」。它不把结论作废，也不把那次实验的范围收成更宽。没写范围不是到处都不行。
- 实验的 `runs`（跑过哪几次）不是边。实验正文里写一节「跑过」，一行一条 `状态@在哪 指针`。写了种子的那条后面标「种子」，没写不是 seed 0。写了命令的那条后面标「命令」，没写不是空命令，也不是 method。写了产物目录的那条后面标「目录」，没写不是空目录，也不是产物。写了「数字不算」的那条后面标「不算」。这不是测量不可信，也不改 check 的退出码。
- 实验的 `artifacts`（产出了哪些文件）也不是边。实验正文里写一节「产物」，一行一条 `产物 指针`。
- 实验的 `exitCriteria`（什么情况算做完）不是边，也不是判决。实验正文里有才写一行「收尾」。
- 实验的 `scope`（结果在哪一段成立）不是边，也不是判决。实验正文里有才写一行「范围」。结论的 `scope` 不进树。没写不等于到处成立。
- 实验的 `confidence`（这次结果的把握：low / medium / high）不是边，也不是判决。实验正文里有才写一行「置信度」。没写不等于 medium，写了也不改 check 的退出码。结论的置信度不进树。
- 实验的 `poisonScope`（坏测量落在哪一段）不是边，也不是结果的 `scope`。测量不可信那一行下面，有才写一行「测量范围」。没写不等于坏测量到处都算数，写了也不改 check 的退出码。

## 4. 不要做什么

不用 `grep` 代替 `check`；不把 `blocked` 说成假设证伪；不擅自 `init`；不复制 `.cairn/` 进个人知识库。
