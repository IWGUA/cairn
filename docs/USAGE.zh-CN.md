# cairn 使用说明（中文）

> 探索路线图：用 Markdown 图记录「走过吗 / 为什么死 / 结论还成立吗」。
> 设计背景见 [plan.md](plan.md)，验收与基准见 [M0.md](M0.md)。生态与同类产品见 [related-systems.zh-CN.md](related-systems.zh-CN.md)。

---

## 1. 安装与初始化

**环境**：[Bun](https://bun.sh) ≥ 1.2。

```bash
git clone https://github.com/IWGUA/cairn.git
cd cairn
bun install
bun link                 # 推荐：之后在任意目录可用 cairn 命令（skill 也会优先用它）
cairn --help

# 未 link 时：bun src/cli.ts --help
```

**不用 clone？** 从 [GitHub Releases](https://github.com/IWGUA/cairn/releases/latest) 下载 `cairn-trail-0.3.1.tgz`，在下载目录运行 `npm install -g ./cairn-trail-0.3.1.tgz`。四个命令都会安装，运行仍需 Bun ≥ 1.2，无需 npm 账号。

**不想装 Bun？** 分发时可用 `bun run build:binaries` 生成单文件二进制（构建需要 Bun，使用不需要；内嵌 Bun 运行时，61–85 MiB；只有 Linux x64 在本机实跑过，其余平台仅校验格式）。详见 [README「构建单文件二进制」](../README.md#构建单文件二进制分发用尚未发布)。

**在研究项目里建库**（会创建 `.cairn/config.json` 与 `.cairn/nodes/`）：

```bash
cd /path/to/your-project
cairn init
```

- 只读该项目根下的 `.cairn/`。未给 `--root` 时，当前目录有库就用当前目录；否则只在 Git 仓库内向上找到最近的 `.git` 为止。没有 `.git` 时不跨目录查找，非 Git 项目在子目录里必须 `--root /path/to/project`。Git 仓库里上级已有库时，子目录 `cairn init` 会失败，除非 `--force`。找不到库是 exit 1，不代表这条路没走过，也不要因此另建一张图。
- `.cairn/` 应随项目提交到 Git；临时写入文件在 `.cairn/.tmp-*`，已忽略。

---

## 2. 三个核心问题（工作流）

| 问题 | 命令 |
|---|---|
| 这条路走过吗？ | `cairn check "关键词"` |
| 当时为什么死、证据在哪？ | `cairn why <节点 id 或标题>` |
| 那个结论现在还成立吗？ | `cairn check` / `cairn why`（会标前提作废、条件变化） |

### 2.1 开工前：查重

```bash
cairn check "esbuild 整链" --json
cairn check "换编译器" "打包器替换"   # 别名、中英混排都支持
```

**退出码**（脚本与 CI 可用）：

| 码 | 含义 | 你应当… |
|---|---|---|
| `0` | 未命中**定案否定** | 仍须看输出里的「已判读覆盖率」；图里没有 ≠ 真没做过 |
| `3` | 命中定案否定，且**无可重开信号** | **停下**；运行 `why`，不要默认重试 |
| `4` | 只命中「可重开」的否定 | 转述卡点已解 / 前提作废 / 条件变化 / 测量不可信，再决定 |
| `1` | 错误 | 修好数据或参数 |

人写的 `--reopen "<一句>"` 只能用在定案否定，写进实验的 `reopen` 字段。没有自动重开信号时，`frontier` 会标成「自述可重开」；它不把 exit 3 变成 4。测量不可信是另一路自动信号（`edit --poison-by`），同样把 3 变成 4，但不沿 `--from` 传染。`--poison-scope "<一句>"` 只划定坏测量落在哪一段，不把 4 变回 3；没写不等于坏测量到处都算数。

### 2.2 记录一轮实验

推荐 **一条命令** 从记实验到定案：

```bash
cairn log "关闭 sourcemap 能否缩短构建" \
  --dir dir-frontend \
  --hyp hyp-sourcemap \
  --verdict refute --final \
  --conditions runner=small --conditions jobs=2 \
  --method "CI 与本地各跑 3 次" \
  --result "墙钟与基线无显著差异" \
  --evidence runs://2026-12-09/sourcemap-off.json \
  --commit abc1234 \
  --hits blk-disk-quota \
  --yields "new:关闭 sourcemap 收益不足"
```

**CLI 强制规则**：

- `refute` + `final`：至少 1 条 `conditions`（`轴=值`）和 1 条 `evidence`（`--commit` 也算）；
- `blocked`：必须 `--hits` 指向卡点（不存在时用 `new:<卡点标题>` 新建）；
- `inconclusive`：`--result` 必须写明原因（样本不足、噪声、实现 bug、环境等）；
- 已定案（`final`）的实验**不可再用 `verdict` 改写**；推翻结论用新实验 `--from` 或新结论 `--supersedes`。
- 这次比的是哪次实验，用 `--against <实验>`。这不是 `--from`：对照不是父节点，也不改 `check` 的退出码。对照不能绕回自己；已经写进文件的环，`doctor` 报 `compares-cycle`。事后用 `edit --against` 追加、`--against-remove` 摘除。
- 看见谁才做的这次，用 `--inspired-by <实验或结论>`。这不是 `--from`：来源没有产出这次，也不改 `check` 的退出码。来源不能绕回自己；已经写进文件的环，`doctor` 报 `inspired-cycle`。事后用 `edit --inspired-by` 追加、`--inspired-by-remove` 摘除。
- 这次接着做谁，用 `--continues <实验或结论>`。这不是 `--from`：接续是下次从上次长出来；接着做是上次那条线还没做完，这次把它拿起来。不改上次的判决，也不改 `check` 的退出码。接着做不能绕回自己；已经写进文件的环，`doctor` 报 `continues-cycle`。事后用 `edit --continues` 追加、`--continues-remove` 摘除。
- 这次在把谁再做一遍，用 `--replicates <实验或结论>`。这不是 `--from`，也不是 `--against` 或 `--inspired-by`：复现不改原来那次的判决，也不改 `check` 的退出码。复现不能绕回自己；已经写进文件的环，`doctor` 报 `replicates-cycle`。事后用 `edit --replicates` 追加、`--replicates-remove` 摘除。
- 这次用了谁的结果，用 `--uses <实验或结论>`。这不是 `--assumes`：用过不是前提，对方作废也不让这次重开，也不改 `check` 的退出码。用过不能绕回自己；已经写进文件的环，`doctor` 报 `uses-cycle`。事后用 `edit --uses` 追加、`--uses-remove` 摘除。
- 这次做工依靠谁的结果还成立，用 `--relies-on <实验或结论>`。这不是 `--assumes`，也不是 `--uses`：前提作废会重开，用过只说数字进了这次。依靠说对方不再成立时这次要重看，但不重开，也不改 `check` 的退出码。同一条不能既用过又依靠同一个节点。依靠不能绕回自己；已经写进文件的环，`doctor` 报 `relies-cycle`，撞在同一个节点上报 `relies-conflict`。事后用 `edit --relies-on` 追加、`--relies-on-remove` 摘除。已定案也能补。
- 一条结论收了哪几次实验，用 `fnd --gathers <实验>`。这不是 `--yields`：汇总不是产出，也不改 `check` 的退出码。绕回自己的汇总会被拒绝；已经写进文件的环，`doctor` 报 `gathers-cycle`。事后用 `edit --gathers` 追加、`--gathers-remove` 摘除。
- 一条结论还有哪次实验提出的反对意见没回答，用 `fnd --objects <实验>` 或 `edit --objects <实验>`。这不是 `--supersedes`：异议不把结论作废，也不改 `check` 的退出码。绕回自己的异议会被拒绝；已经写进文件的环，`doctor` 报 `objects-cycle`。事后用 `edit --objects` 追加、`--objects-remove` 摘除。
- 一条结论把哪些已经写了范围的局部结果收得更宽，用 `fnd --generalizes <实验或结论>` 或 `edit --generalizes`。这不是 `--supersedes`，也不是 `--gathers`：对象不作废，也不改 `check` 的退出码。结论自己和对象都要先写范围；没写范围不是到处成立。绕回自己的收宽会被拒绝；已经写进文件的环，`doctor` 报 `generalizes-cycle`，范围被擦掉报 `generalizes-scope`。被收宽的节点不能用 `edit --scope ""` 去掉范围。事后用 `edit --generalizes` 追加、`--generalizes-remove` 摘除。
- 一条结论把哪条更宽的主张收得更窄，用 `fnd --narrows <实验或结论>` 或 `edit --narrows`。这不是 `--supersedes`，也不是 `--generalizes`：对象不作废，也不改 `check` 的退出码。结论自己要先写范围；对象可以不写，没写范围不是到处成立。绕回自己的收窄会被拒绝；已经写进文件的环，`doctor` 报 `narrows-cycle`，结论自己的范围被擦掉报 `narrows-scope`，和收宽或推翻撞在同一个对象上报 `narrows-conflict`。对象可以用 `edit --scope ""` 去掉范围，收窄的结论自己不能。事后用 `edit --narrows` 追加、`--narrows-remove` 摘除。
- 一条结论已经顶住了哪次实验的反证，用 `fnd --withstands <实验>` 或 `edit --withstands`。这不是 `--objects`，也不是 `--supersedes`：反证留在图里，结论不作废，也不改 `check` 的退出码。同一条不能既顶住又把同一次实验记为异议。绕回自己的顶住会被拒绝；已经写进文件的环，`doctor` 报 `withstands-cycle`，和异议撞在同一次实验上报 `withstands-conflict`。事后用 `edit --withstands` 追加、`--withstands-remove` 摘除。
- 一条新结论推翻旧结论时，打破旧结论的是哪次实验，用 `fnd --broken-by <实验>` 或 `edit --broken-by`。这不是 `--supersedes` 本身，也不是 `--objects` 或 `--withstands`：推翻只作废旧结论，异议还没回答，顶住是结论仍然成立。没推翻一条旧结论就不能记。产出这条新结论的实验也可以就是打破的那次，这不是环。同一条不能既打破又顶住或异议同一次实验；被推翻的那条如果还顶住或异议这次实验，也写不进去。`doctor` 报 `broken-without-supersede` 或 `broken-conflict`。不改 `check` 的退出码。事后用 `edit --broken-by` 追加、`--broken-by-remove` 摘除。
- 一条还成立的结论旁边，哪次已经定案否定的实验是别再走的死路，用 `fnd --rules-out <实验>` 或 `edit --rules-out`。这不是 `--withstands`，也不是 `--objects` 或 `--broken-by`：顶住是反证在质疑这条结论，异议还没回答，打破要先推翻一条旧结论。对象必须是定案否定，而且测量还可信。没写范围不是到处都不行，这条边也不会把那次实验的范围收成更宽。同一条不能既排除又顶住或异议同一次实验。产出自己的那次不能排除，隔着几跳绕回来也不行。`doctor` 报 `rules-out-cycle`、`rules-out-conflict`、`rules-out-verdict` 或 `rules-out-poisoned`。不改 `check` 的退出码。事后用 `edit --rules-out` 追加、`--rules-out-remove` 摘除。
- 这次实际跑过哪几次，用 `--ran 状态@在哪|指针`。状态是 `running` / `completed` / `failed` / `canceled`。这一次的种子写成 `状态@在哪|指针~seed`：只属于这一条，不是 `method`，没写也不是 seed 0。这一次的命令写成 `状态@在哪|指针~~命令`：只属于这一条，不是 `method`，没写也不是空命令。这一次的产物目录写成 `状态@在哪|指针~~~目录`：只属于这一条，不是整次实验的产物，没写也不是空目录。这一次的数字不算，写成 `状态#原因@在哪|指针`：只说这一条，不把整次实验标成测量不可信，也不改判决，不改 `check` 的退出码。原因里不能写 `@` 或 `|`，种子里不能再写 `~`。命令从 `~~` 开始，里面可以写 `~`，但不能写三个连着的。目录从 `~~~` 开始，里面可以写 `~`。写了 `#` 却没写原因、写了 `~` 却没写种子、写了 `~~` 却没写命令，或写了 `~~~` 却没写目录，写入时拒绝。cairn 不启动进程。事后用 `edit --ran` 追加、`--ran-remove` 按同一行摘除。没有指针时 `doctor` 报 `run-no-pointer`。
- 这次产出了哪些文件，用 `--artifact 产物|指针`。这不是 `--evidence`，也不是 `--ran`：只记文件在哪，不改判决，也不改 `check` 的退出码。事后用 `edit --artifact` 追加、`--artifact-remove` 按同一行摘除。缺产物名或指针的行写不进去；手写的坏行会让整份节点读不进来。
- 什么情况算这次做完，用 `--exit "<一句>"`，写进 `exitCriteria`。这不是判决，也不改 `check` 的退出码；搜到这句话只是正文命中。事后用 `edit --exit` 改，`--exit ""` 去掉。已定案也能改。不进 `verdict`。
- 这次结果或这条结论在哪一段成立，用 `--scope "<一句>"`，写进 `scope`。这不是 `conditions`（轴=值），也不改 `check` 的退出码；没写不等于到处成立。搜到这句话只是正文命中，命中该节点时会带上这句。实验用 `log --scope`，结论用 `fnd --scope`。事后用 `edit --scope` 改，`--scope ""` 去掉。已定案也能改。不进 `verdict`。
- 这次结果有多把握，用 `--confidence low|medium|high`，写进实验的 `confidence`。这不是判决，也不是结论的缺省 medium：实验没写不等于 medium。不改 `check` 的退出码，假设状态也不看它。搜到这个词只是正文命中，命中该实验时会带上这句。事后用 `edit --confidence` 改，`--confidence ""` 去掉。已定案也能改。不进 `verdict`。别的词写不进去。
- 坏测量落在哪一段，用 `edit --poison-scope "<一句>"`，写进 `poisonScope`。这不是 `scope`：只能记在已经标成测量不可信的实验上，不改 `check` 的退出码；没写不等于坏测量到处都算数，写了也不把 exit 4 变回 3。搜到这句话只是正文命中。`--poison-scope ""` 只去掉这句，`--poison-clear` 连标记一起去掉。
- 新建和 `import` 拒绝不存在的公历日，例如 `2026-13-01`、`2026-02-30`；闰年 `2024-02-29` 接受。已经写在文件里的坏日期，`doctor` 报 `bad-date`，不自动改。

**假设必填（opt-in）**：默认关闭（`requireHypothesis` 不存在即关闭）。`cairn config set requireHypothesis true`（也收 `1` / `false` / `0`）之后：

- `cairn log` 必须带至少一条非空 `--hyp <id>` 或 `--hyp new:<标题>`，缺了 exit 1，报错给出 `cairn hyp "<标题>" --dir <方向>` 再 `cairn log ... --hyp <id>`，或同命令 `--hyp new:<标题>` 的下一步。开启时单独的 `--hyp new:<标题>` 会同命令新建假设并挂上（方向取自 `--dir`）；关闭时单独的 `--hyp` 仍不接受 `new:`，只在同时给了 `--of` 时新建。
- `cairn edit <实验> --hyp-remove …` 不能摘掉实验的最后一个假设，报错要求至少保留一条。
- `cairn doctor` 对没有挂假设的实验报 `experiment-no-hypothesis`（warning，不自动回填旧节点）。
- 关闭时行为与之前一致；已有图和 `cairn import` 不受影响。`cairn config get requireHypothesis` 未设置时读 `false`。

窗记录、账本和进度追加不进 `log`。用另一条命令 `cairn-record`（`bun link` 之后在 PATH 上）。它不读 `.cairn/`，退出码只有 0 和 1。`window` 从标准输入读一份 JSON，一次写下记录文件、账本一行和 `appends`。九个章节每次都写，空的也留标题。`判决段` 不是 `verdict`。要让图知道这份文件，JSON 里带 `experiment`。落盘前先确认 PATH 上有 cairn、该节点是实验；对不上就不写。通过后才调 `cairn edit --artifact`，那是产物指针，不是证据。挂接失败会把这次写下的文件改回去。账本加在「日期」表最后一行数据后面，空行不会把表切断。`cairn-record window --help` 有一份完整 JSON。没带实验就不碰图。取舍见 [0035](decisions/0035-a-record-is-not-a-node.md)。

`cairn-record preflight --manifest <相对路径> --prereg <相对路径> [--gate <shell命令>]`（或 `--json -` 读 `{ manifest, prereg, gate? }`）是写入前的只读检查：manifest 每个非空行是 `<32位hex md5>   <相对路径>`（空白分隔），逐行核对文件存在且 md5 一致；prereg 必须在 manifest 里且 md5 匹配；manifest / prereg 及 manifest 行内路径必须是项目根内相对路径、不逃出根，manifest / prereg 输入不能落在 `.cairn/` 下。失败列出具体失败项，exit 1。`gate` 是调用方**显式提供的 shell 命令**，只在显式给出、且前面的检查都通过时，在项目根用 `sh -c` 执行；**不给不跑**；失败时带命令输出尾部摘要。`window` JSON 可加可选 `"preflight": { "manifest": "...", "prereg": "...", "gate": "..." }`：在任何写入（记录文件 / 账本行 / appends / `cairn edit` 挂接）之前先跑同一套检查；失败则零写入、不追加账本、不调 `cairn edit`，exit 1，JSON 的 `error.details.preflight` 说明失败原因。`gate` 同样只在显式给出时执行。

给**已有、未定案**实验定判：

```bash
cairn verdict exp-261209-01-a1b2 refute --final \
  --conditions runner=small --evidence runs://...
```

### 2.3 卡点与前沿

```bash
# 被卡住
cairn log "并行 8 路" --verdict blocked --hits "new:CI 并行配额上限 4" --evidence runs://...

# 记录如何解掉
cairn fnd "配额审批通过" --evidence tickets://CI-1234
cairn resolve "CI 并行配额上限 4" --by "配额审批通过"

# 看谁还挡着、谁在跑、谁能重开
cairn frontier
cairn brief          # 给新会话 / Agent 的 ~1KB 摘要
```

### 2.4 交接与体检

```bash
cairn path exp-261204-01    # 从方向到该节点的路线
cairn ls --kind experiment --verdict refute
cairn ls --bead bd-a1b2          # 只列 bead 字段等于该 id 的实验；不调用 bd
cairn stats                 # 覆盖率、疑似重复
cairn doctor                # 悬空引用、缺失证据、未映射 namespace
cairn doctor --fix-hints    # 只打印修复命令，不执行
```

### 2.5 证据 namespace 与 config

`evidence` 支持 `路径:行`、`namespace:路径:行`、`runs://id`、`commit:sha`。`memory/...` 这类相对路径只有在显式配置 `evidenceRoots.memory` 后才按该根解析；未配置时 `doctor` 报 `unmapped-namespace`，并给出建议命令，不会自动把 `memory/` 改写成 `memory:`。

```bash
cairn config set evidenceRoots.memory ~/notes/memory
cairn config get evidenceRoots.memory
cairn config set conditions.ios 26.0
cairn config set requireHypothesis true
```

- `config set` 原子写 `.cairn/config.json`，保留未知字段与 version 1；`~` 会展开。
- `requireHypothesis` 默认关闭（`config get` 未设置时读 `false`）；开启后的规则见 §2.2。
- `doctor --json` 每条 issue 带 `id/code/evidence/reason/field/repo/suggestedCommand`；`--fix-hints` 在文本输出里附 `fix:` 命令。
- 未入库的 `test_records` 建议 `git -C <repo> add -f <path>`；缺 method 建议 `cairn edit <id> --method ...`；孤立假设建议 `cairn log ... --hyp <id>`。CLI 不会自动执行这些命令。
- **写入守卫**（`log`/`fnd` 的 `--evidence`、`edit`/`verdict` 的 `--evidence`/`--evidence-append` 共用）：路径段含 `<…>` 占位（占位符须在同一路径段内，如 `<本次记录>.md`；跨目录段的 `<a/b>.md` 只警告不硬拒）、或整串等于图内已存在节点 id 的裸 id → 硬拒（`validation` 错误，exit 1，不落盘、不新建任何引用节点；姊妹关系用 `--replicates`/`--continues`/`--against`/`--inspired-by` 等关系字段或正文链接表达）。目标不存在（已查项目根与已注册根）只警告：成功行前打印 `⚠ [evidence-write-warn] <id>: <指针> — <原因>`，`--json` 输出加 `warnings` 数组，退出码不变；`commit:` 与 `scheme://` URI 证据不在写入时警告（commit 存在性仍由 doctor 做 warning 级审计）。斜杠形态未配置 namespace（如 `memory/note.md`）与冒号形态同口径警告 `evidence-unmapped`；多根同名时警告需改写为唯一 `ns:path`。拿不准的形态降级为警告，不硬拒。
- 绝对路径指针若落在系统临时目录，会追加一句通用提示（建议归档到项目内或 `~/logs`），不拦截；相对路径不触发这一句。
- `doctor` 的 `evidence-missing` 对本地相对路径缺失，会在**同目录**按通用相似度（最长公共前缀、basename 编辑距离、公共子序列，阈值 0.6）找至多 3 个近邻实文件，消息尾部追加「疑似实文件：<相对路径>」，JSON 里置于 `details.candidates`；已配置根的候选按解析后的真实目录扫描并格式化为 `<ns>:<相对路径>`。单次审计内目录名单与打分结果会缓存；目录文件超过 1000 或本轮已打分指针超过 200 时跳过近邻提示，无候选或目录不可读时同样无提示，严重度与退出码不变。产物的真实路径只在警告文案里建议抄写，`artifacts` 不会被自动写入 `evidence`。

---

## 3. 数据放在哪、长什么样

```
.cairn/
  config.json    # 项目名、条件轴默认值、evidenceRoots
  nodes/
    exp-261209-01-a1b2.md
    blk-ci-quota.md
```

`config.json` 的 `evidenceRoots` 把 namespace 映射到绝对路径；用 `cairn config set evidenceRoots.<ns> <path>` 修改，不要手改 JSON。

每个节点：**YAML frontmatter + Markdown 正文**。关系不单独存文件，由字段表达（方向、假设、证据、卡点等）。

保存时会在正文末尾自动生成（**请勿手改**，下次保存会覆盖）：

```markdown
<!-- cairn:relations -->
- 属于方向: [dir-cache](dir-cache.md)
- 撞到卡点: [blk-ci-quota](blk-ci-quota.md)
<!-- /cairn:relations -->
```

手改 `.cairn/nodes/*.md` 的 frontmatter 容易破坏引用；请用 CLI 记录。

**节点类型**：`direction` 方向 · `hypothesis` 假设 · `experiment` 实验 · `blocker` 卡点 · `finding` 结论。

**可重开**：卡点 `resolved`；依赖的结论被 `supersedes`；`conditions` 与 `config.json` 当前默认不一致；实验标了测量不可信（或依赖的结论只由这类实验产出）。人写的 `reopen` 句子不算。

**id**：自动为 `exp-261209-01-a1b2`（含 4 位随机后缀，便于 Git 合并）；可读 id 用 `--id exp-sourcemap-off`。

---

## 4. 用常见 GUI 查看（无需自建界面）

数据即 Markdown，兼容主流工具：

### Obsidian：两种拓扑视图

cairn 不把数据复制进你的个人知识库；在 Obsidian 里看拓扑有两种常用方式，可单独用也可同时用。

| 方式 | 看什么 | 适合 |
|---|---|---|
| **关系图谱**（Graph view） | 每个节点一篇笔记，边 = 正文末尾的 Markdown 相对链接 | 日常点开实验/卡点、沿边走、搜 `aliases` |
| **Mermaid 预览** | `cairn render --out` 生成的 flowchart 快照 | 汇报、截图、只看某条方向/某个卡点 |

#### A. 关系图谱（可交互拓扑）

1. 启动 Obsidian → **打开文件夹作为仓库**（Open folder as vault）。
2. 选择研究项目里的 **`.cairn` 目录**（路径形如 `…/your-project/.cairn`）。
   - **不要**只把「项目根」当 vault 再等 `.cairn` 出现：点开头目录在「父 vault」里有时**不会被索引**，图谱里会几乎没有边。
   - 真相源就是 Git 里的 `.cairn/`，单独开这个小 vault 即可。
3. 等待索引完成后，打开左侧 **关系图谱**（或命令面板：`Graph view`）。
   - **全局图谱**：整张探索网（`nodes/` 下所有笔记 + 链接）。
   - **局部图谱**：打开任意 `nodes/exp-….md`，右侧/local graph 只看该节点邻居一圈。
4. 笔记正文末尾有程序维护的关系块（保存节点后自动生成），例如：
   ```markdown
   <!-- cairn:relations -->
   - 属于方向: [dir-cache](dir-cache.md)
   - 撞到卡点: [blk-ci-quota](blk-ci-quota.md)
   <!-- /cairn:relations -->
   ```
   在笔记里点击 `[dir-cache](dir-cache.md)` 会跳转；图谱里相同链接会显示为**边**。
5. **搜索**：frontmatter 的 `aliases` 是 Obsidian 标准字段，可用快速切换/搜索命中别名。
6. **图上显示名**：文件名多为自动 id（`exp-261204-01-a1b2`）；人类可读标题在 frontmatter `title` 与正文 `#` 标题。若希望文件名在图谱上更好认，记录时用 `--id exp-sourcemap-off`。

**图谱里边很少或为空时**，按顺序检查：

- vault 根目录是否就是包含 `nodes/` 的那一层（`.cairn/`）；
- **设置 → 文件与链接**：勿只认 wikilink 而忽略普通 Markdown 链接；
- 节点是否至少用 CLI 保存过一次（旧手写文件可能只有 frontmatter、没有关系块链接）；
- 节点文件若用符号链接指到 `.cairn/` 之外，cairn 不会读入图。Obsidian 也不会画 vault 外的边（见 ADR 0006）。

> M0 **未在 Obsidian GUI 内逐条实测**；若相对 `[id](id.md)` 仍不进图谱，见 [ADR 0006](decisions/0006-gui-compatibility.md) 改判条件（例如未来的 `--wikilinks` 或 vault 镜像导出）。

#### B. Mermaid 拓扑图（预览）

1. 在**项目根**（有 `.cairn/` 的上一级）执行导出（路径按你的 vault 调整）：
   ```bash
   # vault 就是 .cairn/ 时，把图写在 vault 内便于侧边栏打开
   cairn render --out .cairn/trail-graph.md
   cairn render --direction dir-cache --out .cairn/cache-graph.md
   cairn render --blocker blk-ci-quota --out .cairn/quota-graph.md

   # vault 是整个项目根时，写到仓库内任意 md 即可
   cairn render --direction dir-cache --out docs/cairn-cache.md
   ```
2. 在 Obsidian 中打开该 `.md` 文件，切换到 **阅读/预览**（Live preview 或 Reading view）。
3. 文件内含 ` ```mermaid ` 代码块与图例；Obsidian 内置 Mermaid 会渲染为带颜色的 flowchart（方向 / 假设 / 实验 / 卡点 / 结论）。
4. **数据更新后**需重新执行 `cairn render --out …` 覆盖文件；这是快照，不会自动随 `log` 刷新。

全库节点很多时，优先 `--direction` 或 `--blocker` 子图，避免一张图过密。

#### C. 用本仓库快速试

```bash
cd /path/to/cairn
bun src/cli.ts --root test/fixtures/neutral \
  render --direction dir-cache --out test/fixtures/neutral/.cairn/cache-graph.md
```

Obsidian 打开文件夹：`test/fixtures/neutral/.cairn` → 预览 `cache-graph.md`，并打开 Graph 查看 `nodes/` 链接网。

#### D. 与主知识库并存

- **推荐**：`.cairn/` 单独一个小 vault；主 Obsidian 库保持只读引用（不要复制 `nodes/` 当真相源）。
- **折中**：主 vault = 项目根，只在 `docs/` 放 `render` 出的只读 Mermaid 页，日常仍用 CLI / Graph 小 vault 查节点。

### Gitea / GitHub / VS Code

- 直接浏览仓库里的 `.cairn/nodes/*.md`。
- 或导出带 Mermaid 的 Markdown（Obsidian 同样适用）：

```bash
cairn render --out docs/trail.md
cairn render --direction dir-cache --out docs/cache.md
```

在 Gitea/GitHub 网页、VS Code（Mermaid 插件）、Obsidian 预览中均可渲染代码块里的图。

### 裸 Mermaid（管道）

```bash
cairn render > graph.mmd
cairn render --blocker blk-ci-quota
```

---

## 5. Claude Code / Agent 集成

**仓库自带 skill**（canonical）：[`.claude/skills/cairn/`](../.claude/skills/cairn/SKILL.md)

```bash
cd /path/to/cairn && bun link
cp -r .claude/skills/cairn /path/to/your-research-project/.claude/skills/
# 或在研究项目 CLAUDE.md 写：有 .cairn 时先 cairn check / 用 log 记录
```

- 有 `.cairn/` 时，**动手试路线前先** `cairn check`；记录用 `cairn log`；遵守退出码 3/4。
- 本机若还保留 `~/.claude/skills/cairn/`，可与仓库版本对齐：以 Git 里 `.claude/skills/cairn` 为准。

### cairn-hook（Claude Code hook 适配器）

`cairn-hook` 是同级的独立 bin（不是 `cairn` 子命令；不 import 图模块，不写 `.cairn/`）。取舍见 [0036](decisions/0036-a-hook-is-not-a-node.md)。

```bash
cairn-hook pre-tool-use     # stdin 读 PreToolUse JSON，stdout 输出单个决定 JSON，恒 exit 0
cairn-hook session-start    # stdin 读 SessionStart JSON；能跑 cairn brief 时注入 additionalContext，恒 exit 0
cairn-hook print-settings   # 打印项目级 .claude/settings.json 片段，不写文件
```

- `pre-tool-use`：`Bash` 中 basename 为 `cairn` / `cairn.exe` 且首个子命令为 `log` 的段（支持完整路径、`FOO=bar` 前缀、`--root <值>` 等全局 flag、多段命令与引号）缺非空 `--hyp <值>` 或 `--hyp=<值>` 时，整条 deny 并给出先 `cairn hyp ...` 再 `cairn log --hyp ...`（或 `--hyp new:<标题>`）的提示；多段里任一段违规就 deny。`Bash` 里重定向（`>` / `>>` / `2>` / `&>`）或 `tee` / `sed -i` / `cp` / `mv` / `rm` 明显写到 `.cairn/nodes/` 也 deny；读节点、写别处、引号里的字面量不动。`Write` / `Edit` / `MultiEdit` 的 `file_path` 规范化后落在 `.cairn/nodes/` 下就 deny，提示不要手改、改用 cairn CLI。其它工具、坏 JSON、缺字段，以及解析不确定（`$()`、反引号、heredoc、子 shell、未闭合引号等）或非 cairn 命令，静默 exit 0（fail open）。
- **两套开关独立**：装本 hook 即启用 Claude Code 侧拦截，hook 不读 `.cairn/config.json`，即使 `requireHypothesis` 关着，缺 `--hyp` 的 `cairn log` 仍会被拦；`requireHypothesis` 管的是 CLI 侧规则（没装 hook 时 `cairn log` 自己 exit 1）。两边可单开或同开。hook 是护栏不是安全边界：间接写（如脚本内部写文件）不在拦截范围。
- `session-start`：以 hook 输入的 `cwd` / `project_dir` 为 cwd 跑 `cairn brief`，输出 `<hookSpecificOutput hookEventName="SessionStart" additionalContext="...">`。PATH 上没有 cairn、项目未初始化或 brief 失败都静默 exit 0，不自动 `init`。
- 把 `cairn-hook print-settings` 的输出合并进**项目级** `.claude/settings.json`；要与旧的「编辑前查重」示例 hook（[`docs/examples/claude-code-check-hook.md`](examples/claude-code-check-hook.md)，需先把 `cairn-check.ts` 复制到项目 `.claude/hooks/`）并列使用，就把两个 PreToolUse 条目并排写（不用旧示例时删掉第二个条目）：

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Edit|Write|MultiEdit",
        "hooks": [
          { "type": "command", "command": "cairn-hook pre-tool-use" }
        ]
      },
      {
        "matcher": "Edit|Write|MultiEdit",
        "hooks": [
          {
            "type": "command",
            "command": "bun \"${CLAUDE_PROJECT_DIR}/.claude/hooks/cairn-check.ts\" cairn check"
          }
        ]
      }
    ],
    "SessionStart": [
      {
        "hooks": [
          { "type": "command", "command": "cairn-hook session-start" }
        ]
      }
    ]
  }
}
```

**只放项目 `.claude/settings.json`，不要装到全局 `~/.claude/settings.json`。** hook 是安全网，不替代 `cairn check` / `cairn log`；解析不确定时宁可不拦。

### MCP server

`cairn mcp` 通过 stdio JSON-RPC 暴露六个工具：`check` / `log` / `verdict` / `frontier` / `why` / `brief`。零运行时依赖，工具参数与 CLI 的 `--json` 输出一致。

```json
{
  "mcpServers": {
    "cairn": {
      "command": "cairn",
      "args": ["mcp", "--root", "/path/to/research-project"]
    }
  }
}
```

- 工具调用返回 `structuredContent`，内容与对应 CLI 的 `--json` 相同。
- `check` 的 exit 3/4 不是工具错误；只有 exit 1 会标记 `isError`。
- 写操作（`log` / `verdict`）仍遵守 CLI 的校验与不可改写规则。

---

## 6. 搭配 [beads](https://github.com/gastownhall/beads)（推荐）

**分工**：beads（`bd`）= 可执行任务队列；cairn = 探索记忆与判决。

```bash
bd init
bd create "验证缓存键加盐" -p 1
bd ready                     # 领任务前
cairn check "缓存键加盐"      # 先确认不是重走死路
cairn log "缓存键加盐实验" --verdict refute --final --bead bd-a1b2 \
  --conditions runner=small --evidence runs://2026-12-09/salt.json
bd close bd-a1b2
```

**理由**：

1. 两者不重叠：`bd` 回答「下一步做哪个」，cairn 回答「这条做过吗 / 为什么死 / 还能重开吗」；
2. `bd ready` 的依赖释放 + cairn 的卡点汇聚，正好覆盖「任务阻塞」与「知识阻塞」两层；
3. beads 用 Dolt 管事务与同步，cairn 用 Git 里的 Markdown 管人可读知识；`.beads/` 与 `.cairn/` 可并存。

`cairn log` / `cairn verdict` / `cairn edit` 的 `--bead` 只记 id（只接受 `bd-` 加字母数字和点）。规则与 `log` 相同。cairn 不调用 `bd`，不读 `.beads/`，也不把 id 写进 evidence。

## 7. 常见误区

1. **查无记录 ≠ 新路**：`check` 只查图；覆盖率会提醒你还有多少实验未判读。
2. **`blocked` ≠ 假设错了**：是障碍未清除；解卡点后同一假设可再试。
3. **不要为一次记录另建数据库或 Obsidian 副本**：真相源是 `.cairn/`。
4. **定案否定要值钱**：条件和证据写清楚，以后才能自动判断「条件变了能否重开」。

---

## 8. 开发与自测

```bash
bun test
bun run typecheck
bun run bench    # 1 万节点加载 / 检索基准
bun run test:binary  # 编译 host 二进制并冒烟（较慢，单独跑）
```

中性 fixture：`test/fixtures/neutral/.cairn/`（49 节点 CI 提速场景）。

---

## 9. 文档索引

| 文档 | 内容 |
|---|---|
| [README.md](../README.md) | 项目概览（中英链接入口） |
| [USAGE.en.md](USAGE.en.md) | English usage guide |
| [plan.md](plan.md) | 产品与里程碑 |
| [M0.md](M0.md) | 模型验证与 A1–A10 |
| [decisions/](decisions/) | ADR（命名、退出码、GUI 等） |
