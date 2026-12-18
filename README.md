# cairn

> 探索路线图 CLI · Research trail CLI for dead ends, blockers, and findings.
>
> 开工前 30 秒回答三个问题：**这条路走过吗？当时为什么死、证据在哪？那个结论现在还成立吗？**
>
> **使用说明 · Usage guides:** [中文](docs/USAGE.zh-CN.md) · [English](docs/USAGE.en.md)

cairn（石堆路标）把探索型项目里的路线、实验、卡点与结论记成一张**两层属性图**：

- **探索层**：方向 → 假设 → 实验，按时间分叉；
- **知识层**：卡点 / 结论是规范实体，负责跨分支汇聚。

存储是**一节点一 Markdown**，随项目进 Git。没有数据库、没有服务、没有运行时依赖。

设计文档见 [`docs/plan.md`](docs/plan.md)，M0 验证与验收记录见 [`docs/M0.md`](docs/M0.md)。同类系统与 Flywheel / ADR / ELN 等对比见 [`docs/related-systems.zh-CN.md`](docs/related-systems.zh-CN.md)（[English](docs/related-systems.en.md)）。

---

## 为什么

探索型项目（漏洞研究、ML 实验、逆向、算法研究、疑难排障）都是同一个形状：一个目标，很多候选方向，每个方向是 `假设 → 实验 → 观测 → 判决` 的链，绝大多数分支会死。知识散在日志、笔记、提交历史和聊天记录里，于是同一条死路换个名字又走一遍、同一个障碍在 N 个分支下各记一遍、已判死的结论被悄悄推翻也没人知道。

cairn 只做三件事：

1. **查重**：`cairn check` 先查图内有没有走过的路线，命中定案否定时直接以退出码 3 拦截；
2. **汇聚**：卡点和结论是规范节点，不同实验撞到同一堵墙会连到同一个卡点；
3. **可重开**：判决带条件、前提和证据；卡点解掉、前提被推翻、条件变化时会自动提醒“这条判决可能该重看了”。

它不是通用知识图谱：没有本体工程、向量库、Web UI、云同步，也不吞日志原文。

### 推荐搭配：[beads](https://github.com/gastownhall/beads)

**推荐把 [beads](https://github.com/gastownhall/beads)（`bd`）与 cairn 一起用**：beads 管「接下来做什么」的可执行任务，cairn 管「这条路走过吗、为什么死、结论还成立吗」的探索记忆。

| | beads（`bd`） | cairn |
|---|---|---|
| 解决什么 | 依赖感知的 issue 图：`bd ready` → 认领 → 做完 `close`，阻塞自动释放 | 研究 / 实验路线与判决：查重、卡点汇聚、可重开信号 |
| 存储 | Dolt（版本化 SQL），`.beads/` | 一节点一 Markdown，`.cairn/`，随项目进 Git |
| 粒度 | 任务 / epic / 消息，层级 id（`bd-a3f8.1`） | 方向 · 假设 · 实验 · 卡点 · 结论 |
| 谁读 | agent 领活、调度多 agent | 开工前查重、写 `log` 存档、交接 `brief` |

**为什么搭：**

1. **职责不重叠**：beads 是「工作队列」，cairn 是「探索路线图」。`bd ready` 给出可领的任务；动工前 `cairn check` 确认不是重走死路。cairn 不认领、不关闭、不排序任务；需要互指时只在实验上记 `bd-…` id，不调用 `bd`。
2. **都面向 agent、都防合并冲突**：beads 用哈希 id（`bd-a1b2`）与 Dolt 分支/同步；cairn 用随机后缀 id 与一节点一文件。
3. **闭环**：beads 的 issue 记录「要做 / 正在做」，cairn 的实验记录「做了、判决、证据」。做完一条实验，`cairn log` 归档判决；需要后续动作，在 beads 里建任务。
4. **各取所长**：需要事务、并发写、跨机同步用 beads/Dolt；需要人可读、可 diff、可进 Git 的知识用 cairn Markdown。

```bash
bd init                     # 项目里初始化 beads（会写 AGENTS.md）
bd create "验证缓存键加盐" -p 1
bd ready                    # 领取前先 cairn check "缓存键加盐"
cairn check "缓存键加盐"
cairn log "缓存键加盐实验" --verdict refute --final --bead bd-a1b2 \
  --conditions runner=small --evidence runs://2026-12-09/salt.json
bd close bd-a1b2            # 或保留为后续任务
```

两者数据目录互不重叠：`.beads/` 与 `.cairn/` 可以并存在同一个仓库里。`cairn log` / `cairn verdict` / `cairn edit` 的 `--bead` 接受通用 id 字符集（字母/数字开头，其后可含字母、数字、点、下划线、连字符），如 `bd-a1b2`、`bd-a3f8.1`，也接受 beads 以仓名为前缀的真实 id（如 `new_muse_1_3-bmk`），记在实验 frontmatter 的 `bead` 上。cairn 不调用 `bd`，也不把 id 写进 evidence。

### 也和 planning-with-files 一起用

[planning-with-files](https://github.com/OthmanAdi/planning-with-files) 管**这一轮任务**的工作记忆：`task_plan.md`、`findings.md`、`progress.md`。cairn 管跨会话还成立的判决。**cairn-tree 不替代这三份文件**，它只是 cairn 的人看视图。

| | planning-with-files | cairn |
|---|---|---|
| 活多久 | 这一轮任务，做完可以归档 | 随项目留在 Git 里 |
| 写什么 | 阶段、发现、刚做了什么 | 假设、实验、判决、卡点、证据 |
| 谁看 | 当前 agent 开工前重读计划 | 下一次开工前 `cairn check` |

复杂任务仍先建这三份计划。试一条研究路线前先 `cairn check`。阶段得出判决后再 `cairn log`，并在 `progress.md` 加一行 `logged cairn <id>: <一句判决>`。`findings.md` 只列已经引用过的节点 id，不复制判决。不要把计划文件拷进 `.cairn/`，也不要让 cairn 生成 `task_plan.md`。

---

## 快速开始

要求 [Bun](https://bun.sh) ≥ 1.2。

**直接安装：** 从 [GitHub Releases](https://github.com/IWGUA/cairn/releases/latest) 下载 `cairn-trail-0.3.1.tgz`，在下载目录执行：

```bash
npm install -g ./cairn-trail-0.3.1.tgz
cairn --version
```

这是源码安装包，安装后可用 `cairn`、`cairn-tree`、`cairn-record`、`cairn-hook`，运行仍需 Bun，不需要 npm 账号。

**从源码安装：**

```bash
git clone https://github.com/IWGUA/cairn.git && cd cairn
bun install                 # 只装 devDependencies（类型检查），运行时零依赖
bun link                    # 推荐：全局 cairn、cairn-tree、cairn-record、cairn-hook
cairn --help

# 未 link 时：bun src/cli.ts --help
```

### 构建单文件二进制（分发用，尚未发布）

当前 Release 未附带预编译二进制。需要分发时，用 `bun run build:binaries` 自行构建五个平台的 `cairn` 主命令单文件二进制（构建本身仍需 Bun，拿到产物的人不需要）。它内嵌 Bun 运行时，**体积 61–85 MiB**，和「轻量 CLI」的观感有冲突——cairn 自身代码打包后约 1.1 MB（minify 后约 0.6 MB），其余都是运行时。介意体积就用上面的 `bun link` / 源码运行，二进制只作备选。

| 平台 | 文件 | 体积（bun 1.4.0 实测） |
|---|---|---|
| macOS arm64 | `cairn-darwin-arm64` | 61.1 MiB |
| macOS x64 | `cairn-darwin-x64` | 67.6 MiB |
| Linux x64 | `cairn-linux-x64` | 78.9 MiB |
| Linux arm64 | `cairn-linux-arm64` | 78.8 MiB |
| Windows x64 | `cairn-windows-x64.exe` | 84.9 MiB |

```bash
bun run build:binaries             # → dist/ + dist/manifest.json（体积、sha256、bun 版本）
bun run build:binaries --baseline  # 额外构建 Linux x64 baseline（无 AVX2 的老 CPU）
bun run test:binary                # 编译 host 目标并冒烟：init/log/check/doctor + MCP 六工具
```

验证边界：只有 **Linux x64** 在本机实跑过（`--version` + `bun run test:binary`）；macOS、Windows、Linux arm64 只校验了文件格式，未在对应系统实跑。编译产物同样支持 `cairn mcp`。体积由内嵌的 Bun 运行时决定，随 Bun 版本变化，以 `dist/manifest.json` 为准。

### Claude Code skill（仓库内已附带）

```
.claude/skills/cairn/
  SKILL.md
  scripts/cairn    # 包装器：优先 PATH 上的 cairn（bun link）
```

- 在本仓库或已拉取子目录的会话中，Claude Code 会加载 **`.claude/skills/cairn`**（消息开头 `/cairn` 或自动触发）。
- 在其他研究项目里使用：把整个 `cairn/.claude/skills/cairn` 拷到该项目的 `.claude/skills/cairn`，并在本机执行过 `bun link`（或设 `CAIRN_HOME` 指向 cairn 源码根）。
- 说明全文：[`.claude/skills/cairn/SKILL.md`](.claude/skills/cairn/SKILL.md) · 用法详见 [docs/USAGE.zh-CN.md](docs/USAGE.zh-CN.md) §5。

在一个项目里初始化并记录一轮：

```bash
cd /path/to/research-project
cairn init

cairn log "关闭 sourcemap 能否缩短构建" \
  --verdict refute --final \
  --conditions runner=small --conditions jobs=2 \
  --evidence runs://2026-12-09/sourcemap-off.json \
  --yields "new:关闭 sourcemap 收益不足"

cairn check "关闭 sourcemap"              # exit 3：命中定案否定
cairn why "关闭 sourcemap 能否缩短构建"   # 证据链、前提、卡点
cairn frontier                            # 当前前沿
```

卡点一次记清，之后所有撞上它的实验都会汇聚：

```bash
cairn log "并行 8 路实测" \
  --verdict blocked --hits "new:CI 并行配额上限 4" \
  --evidence runs://2026-12-09/jobs8.json

cairn fnd "配额审批通过" --evidence tickets://CI-1234
cairn resolve "CI 并行配额上限 4" --by "配额审批通过"
cairn frontier                            # ♻ 原实验变为可重试
```

---

## 命令

| 命令 | 作用 | 状态 |
|---|---|---|
| `cairn init` | 建库 `.cairn/`（`config.json` + `nodes/`） | ✅ M1 |
| `cairn check <关键词…>` | 开工前查重；定案否定 → exit 3，只有可重开的否定 → exit 4。命中竞争解释时列出同一观察下的其他支，不把整件事判死 | ✅ M1 |
| `cairn log "<标题>" [选项]` | 记一次实验，可一步到定案。`--of <观察> --hyp new:<解释>` 把一支竞争解释和检验它的实验一次写完 | ✅ M1 |
| `cairn verdict <实验> <判决> [选项]` | 给未定案实验定判决（已定案不可改写；支持 `--evidence-append`） | ✅ M1 |
| `cairn edit <id> [选项]` | 编辑标题/别名/状态/类型/条件/证据（不改已定案 verdict）；`--hyp`/`--dir` 事后补挂，`--hyp-remove`/`--dir-remove` 摘除；`--poison-by`/`--poison-reason` 标测量不可信，`--poison-scope` 划定坏测量落在哪，`--poison-clear` 去掉 | ✅ |
| `cairn dir / hyp / blk / fnd "<标题>"` | 建方向 / 假设 / 卡点 / 结论。`hyp --of <观察>` 声明这条假设在解释哪个实验或方向 | ✅ M1 |
| `cairn resolve <卡点> --by <节点>` | 标记卡点已解，列出可重开的实验/方向 | ✅ M1 |
| `cairn why <节点>` | 证据链：判决从哪来、靠什么前提、挡在哪 | ✅ M1 |
| `cairn frontier [--conditions …] [--min-blocked N] [--since YYYY-MM-DD]` | 立着的卡点（按挡住数量，0 组折叠）+ 进行中 + 可重开 + 测量不可信 + 前提失效 | ✅ M1 |
| `cairn path <节点>` | 起点到该节点的路线 | ✅ M1 |
| `cairn ls` | 列表（按类型 / 判决 / 状态 / 方向 / bead id 过滤） | ✅ M1 |
| `cairn stats` | 统计、已判读覆盖率、疑似重复实验 | ✅ M2 |
| `cairn doctor [--fix-hints]` | 健康检查：悬空引用、缺失证据、未映射 namespace、疑似重复；证据只在已注册根能找到时报 `evidence-relocated`（唯一候选，warning）或 `evidence-ambiguous`（多根同名，error）；`--fix-hints` 只打印修复命令，不改写 `.cairn`，同 namespace 的 `config set` 聚合为一条并附预检。确无候选时建议 `cairn edit <id> --evidence-append …` 追加（不删既有证据）。`commit:sha` 不在仓库时建议 `git -C <repo> log -1 <sha>`，不自动 fetch | ✅ M2 |
| `cairn config get/set` | 读取 / 修改 `config.json`（`evidenceRoots`、`conditions`、`name`、`requireHypothesis`、`treeAutoRefresh`、`treeRefreshCommand`），原子写、`~` 展开 | ✅ |
| `cairn render [--direction D \| --blocker B] [--out file.md]` | 导出 Mermaid 子图；`--out` 写成 GUI 可直接渲染的 Markdown | ✅ M2 |
| `cairn import <file.jsonl\|->… [--dry-run]` | 从 JSONL 回填为未判读实验；`-` 表示标准输入，可与文件混用；已有 id 跳过，坏行记错不中断 | ✅ M2 |
| `cairn brief` | 给新会话 / agent 的 ~1KB 前沿摘要 | ✅ M3 |
| `cairn mcp` | MCP stdio server：`check` / `log` / `verdict` / `frontier` / `why` / `brief` | ✅ M3 |

所有命令支持 `--json`；`--root <项目根>` 可以放在命令前后。

### 假设必填（requireHypothesis，opt-in）

默认关闭（不存在即关闭）。开启后：

```bash
cairn config set requireHypothesis true
cairn log "实验" --hyp hyp-xxx          # 已有假设
cairn log "实验" --hyp "new:解释标题"    # 同命令建假设并挂上（方向取自 --dir）
```

- `cairn log` 缺至少一条非空 `--hyp` 时 exit 1，中文报错给出下一步。
- `cairn edit <实验> --hyp-remove …` 不能摘掉实验的最后一个假设。
- `cairn doctor` 对没有挂假设的实验报 `experiment-no-hypothesis`（warning，不自动回填旧节点）。
- 关闭时行为不变；已有图与 `cairn import` 不受影响。`cairn config get requireHypothesis` 未设置时读 `false`。

### cairn-record（窗记录、账本、追加、preflight）

`cairn-record` 是另一条命令，不是上面的子命令（入口 `src/record-cli.ts`）。它在项目里写实验记录、账本一行和调用方点名的追加，不写 `.cairn/`，不改判决，也不改 `check` 的退出码。退出码只有 0 和 1。带了实验 id 时只读那一个节点，写完再调用 `cairn edit --artifact`；挂接或写入失败会把这次写下的文件改回。见 [0035](docs/decisions/0035-a-record-is-not-a-node.md)。

- `window` 从 stdin 读 JSON（`--json -` 也可）；`write "<标题>"` 只写记录；`ledger --op start|end --file <路径>` 只追加账本一行；`preflight --manifest <相对路径> --prereg <相对路径> [--gate <shell命令>]`（或 `--json -` 读 `{ manifest, prereg, gate? }`）。各子命令 `--help` 有完整范例。
- `preflight` 只读检查、exit 0/1：manifest 每行 `<32位hex md5>   <相对路径>`，逐行核对文件存在且 md5 一致；prereg 必须在 manifest 里且 md5 匹配；manifest / prereg 及 manifest 行内路径必须是项目根内相对路径、不逃出根，manifest / prereg 输入不能落在 `.cairn/` 下。失败列出具体失败项。
- `gate` 是调用方显式提供的 shell 命令，只在显式给出、且前面的检查都通过时，在项目根用 `sh -c` 执行；**不给不跑**。失败时带命令输出尾部摘要与明确错误。
- `window` JSON 可带 `"preflight": { "manifest": "...", "prereg": "...", "gate": "..." }`：在任何写入（记录文件 / ledger 行 / appends / `cairn edit` 挂接）之前先跑同一套检查；失败则零写入、不追加账本、不调 `cairn edit`，exit 1，JSON 的 `error.details.preflight` 说明失败原因。

### cairn-hook（Claude Code hook 适配器）

`cairn-hook` 是同级的独立 bin（入口 `src/hook-cli.ts`），不是 `cairn` 的子命令；不 import `Session` / `Store` / `Graph` / `model`，不写 `.cairn/`。给 Claude Code 当安全网：

- `cairn-hook pre-tool-use`：stdin 读 PreToolUse JSON，恒 exit 0，stdout 输出单个决定 JSON（放行时什么都不输出）。
  - `Bash`：`cairn log` 段缺非空 `--hyp <值>` 或 `--hyp=<值>` 就 deny；能识别完整路径、`cairn.exe`、`FOO=bar` 前缀、`--root <值>` 等全局 flag 与多段命令，任一段违规都 deny。重定向（`>` / `>>` / `2>` / `&>`）或 `tee` / `sed -i` / `cp` / `mv` / `rm` 明显写到 `.cairn/nodes/` 也 deny；读节点、写别处、引号里的字面量不动。解析不确定（`$()`、反引号、heredoc 等）或非 cairn 命令静默放行（fail open）。
  - `Write` / `Edit` / `MultiEdit`：路径规范化后落在 `.cairn/nodes/` 下就 deny，提示改用 cairn CLI；其它路径静默。
- `cairn-hook session-start`：stdin 读 SessionStart JSON；PATH 上有 `cairn` 且项目已初始化时，在 hook 输入的 `cwd` / `project_dir` 跑 `cairn brief`，把输出作为 `additionalContext`。找不到 cairn、未初始化或 brief 失败时静默 exit 0，不自动 `init`。
- `cairn-hook print-settings`：打印项目级 `.claude/settings.json` 片段，不写文件。**只放项目 `.claude/settings.json`，不要装到全局 `~/.claude/settings.json`。**

**两套开关相互独立**：安装本 hook 就启用上述 Claude Code 拦截；hook 不读 `.cairn/config.json`，所以即使 `requireHypothesis` 关着，Claude Code 里缺 `--hyp` 的 `cairn log` 仍会被拦。`requireHypothesis` 管的是 CLI 侧规则：没有装 hook 时 `cairn log` 自己 exit 1。两边可以单开，也可以同时开。hook 是护栏不是安全边界：解析不确定时放行，`echo > .cairn/nodes/…` 之外的间接写（如脚本内部写文件）也不在拦截范围。

`print-settings` 只打印 cairn-hook 自己的条目；要和旧的「编辑前查重」示例 hook（[`docs/examples/claude-code-check-hook.md`](docs/examples/claude-code-check-hook.md)，先把 `cairn-check.ts` 复制到项目 `.claude/hooks/`）并列使用，把两个 PreToolUse 条目并排写进 `.claude/settings.json`：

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

两条 PreToolUse hook 各自独立执行：`cairn-hook` 管缺假设的 `cairn log` 与手改 `.cairn/nodes/`，旧示例管编辑实验路径前的 `cairn check` 死路拦截；不用旧示例时删掉第二个条目即可。

取舍见 [0036](docs/decisions/0036-a-hook-is-not-a-node.md)。

每个项目只读自己根目录下的 `.cairn/`。未给 `--root` 时：当前目录有 `.cairn/config.json` 就用它；否则只在 Git 仓库内向上找到最近一层含 `.git` 的目录为止。没有 `.git` 时不离开当前目录，非 Git 项目在子目录里必须带 `--root`。也不会去读祖先项目或 `$HOME` 上的 `.cairn/`。Git 仓库里若上级已有库，子目录里的 `cairn init` 会拒绝，除非 `--force`。没有 `.git` 时，子目录 `init` 不会把祖先目录的 `.cairn/` 当成当前项目。`config.roots` 不再并入其他目录；残留这个键时 `doctor` 以 exit 1 报错，删掉 `roots` 键即可。证据指针仍可按 `evidenceRoots` 检查项目外的文件是否存在，但那些文件的内容不会读进图。

### 写后自动刷新树（treeAutoRefresh）

`cairn` 的写命令（`log`/`edit`/`verdict`/`dir`/`hyp`/`blk`/`fnd`/`resolve`/`import`）成功后，可选地自动刷新 `cairn-tree` 默认导出，让 Obsidian 研究树永不滞后。默认关闭，项目在 `.cairn/config.json` 里 opt-in：

```json
{ "treeAutoRefresh": true, "treeRefreshCommand": "bun scripts/cairn_tree_refresh.ts" }
```

- 导出走与裸跑 `cairn-tree` 默认视图完全相同的代码路径（同 `--root`、进度视图）；
- `treeRefreshCommand` 在项目根以 shell 执行，注入 `CAIRN_TREE_REFRESHING=1` 防递归（刷新脚本内部再调 cairn 也不二次触发）；
- 环境变量 `CAIRN_NO_TREE_REFRESH=1` 临时关闭；
- 刷新失败只向 stderr 打一行 warning，不改原命令的退出码；`--json` 时附属命令的 stdout 不转发，避免污染结构化输出。

也可用 `cairn config set treeAutoRefresh true` / `cairn config set treeRefreshCommand <命令>` 修改。

### 证据跨根定位

裸相对路径证据只在本项目根下解析；未命中时，`doctor` 会在已注册的 `evidenceRoots` 里按同相对路径查找：

- 唯一候选 → `evidence-relocated`（warning）：报告候选根与绝对路径，给出可直接执行的改写命令（把这条坏指针换成 `<ns>:<相对路径>`，其余证据原样保留）；
- 多根同名 → `evidence-ambiguous`（error）：列出全部候选，不静默任选一根（跨分支同名文件内容可能已分叉）；
- 指针写成 `<根名>/…` 斜杠形态且未命中时，消息会提示「可能想写 `<根名>:…`」冒号写法；
- 绝对路径指针找不到时，在已注册根下按文件名有界搜索并报告候选。

`log`/`import` 时对「本项目根下不存在、但在已注册根下存在」的裸路径会打一行提示建议加 ns 前缀。`evidenceRoots` 的值允许手写 `~` / `~/…`，读取与 `config set` 写时都会展开。常用命名空间示例：`memory`（`memory:笔记.md` / `memory/笔记.md`）、`log`（`log:20261215.log`，根写 `~/logs`）、`doc`（`doc:报告.md`）。

写入时（`log`/`fnd` 的 `--evidence`、`edit`/`verdict` 的 `--evidence`/`--evidence-append`）有同一套守卫：路径段含 `<…>` 占位（占位符须在同一路径段内；跨段的 `<a/b>.md` 只警告不硬拒）、或整串等于图内已存在节点 id 的裸 id 当场硬拒（`validation` 错误，exit 1，不落盘，姊妹关系请用 `--replicates`/`--continues`/`--against`/`--inspired-by` 等关系字段或正文链接）；目标不存在（已查项目根与已注册根）只在成功行前警告 `⚠ [evidence-write-warn] <id>: <指针> — <原因>`，`--json` 加 `warnings` 数组，退出码不变；斜杠形态未配置 namespace 与冒号形态同口径警告 `evidence-unmapped`，多根同名警告改写为唯一 `ns:path`；`commit:` 与 `scheme://` URI 证据不在写入时警告。绝对路径指针落在系统临时目录时追加一句归档提示（相对路径不触发，symlink 指向临时目录的缺失路径同样归一识别）。`doctor` 的 `evidence-missing`（本地相对路径）还会在同目录按通用相似度找至多 3 个近邻实文件（已配置根按真实目录扫描并格式化 `ns:path`；单次审计缓存目录与打分，目录文件 >1000 或已打分指针 >200 时跳过），消息尾部给「疑似实文件：…」并置 `details.candidates`，仍是 error；产物的真实路径只建议抄写，`artifacts` 不自动写入 `evidence`。

### 证据 namespace

`evidence` 可以写 `memory/note.md`、`memory:note.md`、`runs://id` 或 `commit:sha`。只有显式配置 `evidenceRoots.memory` 后，`memory/...` 才按该根解析；未配置时 `doctor` 报 `unmapped-namespace` 并给出建议命令，不会自动改写指针。

```bash
cairn config set evidenceRoots.memory ~/notes/memory
cairn config get evidenceRoots.memory
cairn doctor --fix-hints
```

`config set` 原子写 `.cairn/config.json`，保留未知字段与 version 1；`doctor --json` 的每条 issue 带 `id/code/evidence/reason/field/repo/suggestedCommand`。

### 判决

`support` 支持 ｜ `refute` 否定 ｜ `inconclusive` 不确定 ｜ `blocked` 被卡住 ｜ `open` 进行中 ｜ `untriaged` 导入未判读

- **refute + final** = 真阴性：必须带 `conditions` 和至少 1 条 `evidence`（`--commit` 也算证据），同条件不再重复；可选 `--reopen "<一句>"` 写下人写的重开条件（frontmatter `reopen`，空字符串等于没有）。这句话不算自动重开信号，`check` 仍是 exit 3；
- **blocked** = 没走完：必须用 `--hits` 指向卡点，卡点解掉即可重试；
- **inconclusive** = 中性：必须写原因（`--result`），否则下次还会当成没做过。

### 竞争解释

同一个观察下的几个互斥解释是同级假设，不是 `--from` 接出来的下一次。观察是一条实验或一个方向。假设用 `of` 指回去。每支的生死仍由检验它的实验派生，不靠人改标签。

```bash
cairn log "准确率从 91.2 掉到 84.7" --id exp-drop --dir dir-drop
cairn log "把 shuffle seed 加回去" \
  --of exp-drop --hyp "new:dataloader 改了顺序" \
  --verdict refute --final \
  --conditions runner=small --evidence runs://seed
```

`--of` 配 `--hyp new:<标题>` 会新建假设并挂上观察；没写 `--dir` 时方向跟观察走。已有假设必须已经解释这个观察，否则拒绝，避免把不相干的假设悄悄并进来。检验一条假设的实验不能又被这条假设当成观察。

`check` 命中已证伪的那一支仍是 exit 3（这支别再试）。输出同时给出同一观察下其他支的派生状态：恰好一支已支持、其余都已证伪时写出当前读法。只命中观察本身、而观察没有定案否定时，退出码不变。

cairn-tree 不把 `of` 当成树的父子。单亲树仍然按方向挂假设。这条边写在假设节点的「跨边关系」里。

### 对照

这次实验比的是哪次，用 `against` 指那次实验。这不是 `--from`：对照不是父节点，基线没有产出这次。判决、假设状态和重开信号都不看它。

```bash
cairn log "k=64 基线" --id exp-k64 --verdict refute --final --conditions k=64 --evidence runs://k64
cairn log "k=128 对照 k=64" --id exp-k128 --against exp-k64 \
  --verdict support --final --conditions k=128 --evidence runs://k128
```

`edit --against` 追加，`--against-remove` 摘除。对照不能绕回自己；已经写进文件的环，`doctor` 报 `compares-cycle`。`check` 仍按各次实验自己的判决给退出码，不因为对照关系改 3 或 4。

cairn-tree 不把 `against` 当成树的父子。这条边写在实验节点的「跨边关系」里。

### 来源

看见谁才做的这次，用 `inspiredBy` 指那次实验或那条结论。这不是 `--from`：来源没有产出这次。判决、假设状态和重开信号都不看它。看见一条死路再做另一次，死路仍是死路。

```bash
cairn log "k=64 已死" --id exp-k64 --verdict refute --final --conditions k=64 --evidence runs://k64
cairn log "换一种顺序再量" --id exp-reorder --inspired-by exp-k64 \
  --verdict support --final --conditions order=fixed --evidence runs://reorder
```

`edit --inspired-by` 追加，`--inspired-by-remove` 摘除。来源不能绕回自己；已经写进文件的环，`doctor` 报 `inspired-cycle`。`check` 仍按各次实验自己的判决给退出码，不因为看见了谁就改 3 或 4。

cairn-tree 不把 `inspiredBy` 当成树的父子。这条边写在实验节点的「跨边关系」里。

### 接着做

这次接着做谁，用 `continues` 指那次实验或那条结论。这不是 `--from`：接续是下次从上次长出来，上次成了下次的父节点。接着做是上次那条线还没做完，这次把它拿起来。上次的判决还是上次的。这次成立，也不会把上次的定案否定改成没死。

```bash
cairn log "k=64 在长尾上还没跑完" --id exp-old \
  --verdict refute --final --conditions k=64 --evidence runs://old
cairn log "把长尾那条线拿起来" --id exp-next --continues exp-old \
  --verdict support --final --conditions k=128 --evidence runs://next
```

`edit --continues` 追加，`--continues-remove` 摘除。接着做不能绕回自己；已经写进文件的环，`doctor` 报 `continues-cycle`。`check` 仍按各节点自己的判决给退出码。命中时会写出接着做了谁、被谁接着做，免得把「这条线还有人接着做」读成「上次已经没死」，也免得把接着做读成接续。

cairn-tree 不把 `continues` 当成树的父子。这条边写在实验节点的「跨边关系」里。

### 复现

这次在把谁再做一遍，用 `replicates` 指那次实验或那条结论。这不是 `--from`：复现没有从它长出下一次。也不是对照，也不是来源。判决、假设状态和重开信号都不看它。原来那次是定案否定，复现成立也不会把它改成没死。

```bash
cairn log "k=64 已死" --id exp-k64 --verdict refute --final --conditions k=64 --evidence runs://k64
cairn log "换一台机器再跑 k=64" --id exp-again --replicates exp-k64 \
  --verdict support --final --conditions host=other --evidence runs://again
```

`edit --replicates` 追加，`--replicates-remove` 摘除。复现不能绕回自己；已经写进文件的环，`doctor` 报 `replicates-cycle`。`check` 仍按各次实验自己的判决给退出码。命中时会写出对方的判决，免得把两次结果读成同一次。

cairn-tree 不把 `replicates` 当成树的父子。这条边写在实验节点的「跨边关系」里。

### 用过

这次用了谁的结果，用 `uses` 指那次实验或那条结论。这不是 `assumes`：前提被推翻会让依赖它的节点重开，用过不会。对方后来作废，这次仍按自己的判决算。也不是 `--from`：用过没有从它长出下一次。

```bash
cairn log "k=64 的覆盖率" --id exp-k64 --verdict support --final --conditions k=64 --evidence runs://k64
cairn log "用 k=64 的数字再量长尾" --id exp-tail --uses exp-k64 \
  --verdict support --final --conditions tail=long --evidence runs://tail
```

`edit --uses` 追加，`--uses-remove` 摘除。用过不能绕回自己；已经写进文件的环，`doctor` 报 `uses-cycle`。`check` 仍按各次实验自己的判决给退出码。命中时会写出用过谁，结论已作废也会标出来。

cairn-tree 不把 `uses` 当成树的父子。这条边写在实验节点的「跨边关系」里。

### 依靠

这次做工依靠谁的结果还成立，用 `reliesOn` 指那次实验或那条结论。这不是 `assumes`：前提被推翻会让依赖它的节点重开，依靠不会。也不是 `uses`：用过只说数字进了这次，依靠说对方不再成立时这次要重看。重看不是重开，`check` 仍按这次自己的判决给退出码。

```bash
cairn log "k=64 的覆盖率" --id exp-k64 --verdict support --final --conditions k=64 --evidence runs://k64
cairn log "靠覆盖率去改长尾" --id exp-tail --relies-on exp-k64 \
  --verdict support --final --conditions tail=long --evidence runs://tail
```

`edit --relies-on` 追加，`--relies-on-remove` 摘除。已定案也能补，因为这不改 `verdict` / `final`。依靠不能绕回自己；已经写进文件的环，`doctor` 报 `relies-cycle`。同一条不能既用过又依靠同一个节点，报 `relies-conflict`。`check` 仍按各次实验自己的判决给退出码。命中时会写出依靠谁，结论已作废也会标出来，但不把这次改成可重开。

cairn-tree 不把 `reliesOn` 当成树的父子。这条边写在实验节点的「跨边关系」里。

### 跑过

这次实验实际跑过哪几次，用 `runs` 记。一条是 `状态@在哪|指针`，状态是 `running` / `completed` / `failed` / `canceled`。这一次用的种子写在行尾：`状态@在哪|指针~seed`。没写种子不是 seed 0，也不是把方法写成「随机」。种子不是 `method`：方法是整次实验怎么做，种子只属于这一次跑。这一次实际跑的命令写在种子后面：`状态@在哪|指针~seed~~命令`。没有种子也可以：`状态@在哪|指针~~命令`。没写命令不是空命令，也不是把 `method` 改成这一次的命令。命令从第一个 `~~` 开始，里面可以写 `~`，但不能写三个连着的，因为那是目录的开头。这一次的产物目录写在命令后面：`状态@在哪|指针~seed~~命令~~~目录`。没有命令也可以：`状态@在哪|指针~~~目录`。没写目录不是空目录，也不是把整次实验的产物收成这一次的目录。目录从第一个 `~~~` 开始，里面可以写 `~`。这一次的数字不算，写成 `状态#原因@在哪|指针~seed~~命令~~~目录`：原因只说这一条，不把整次实验标成测量不可信。原因里不能写 `@` 或 `|`，种子里不能再写 `~`，因为这些符号用来切开在哪、指针和种子。这不是 `evidence`：产物和日志仍用证据指针，跑没跑完记在这里。判决、假设状态和重开信号都不看它。cairn 不启动、也不停任何进程。

```bash
cairn log "k=64 已死" --id exp-k64 --verdict refute --final \
  --conditions k=64 --evidence runs://verdict \
  --ran completed@runner|runs://k64~42 \
  --ran failed@device|test_records/k64.log \
  --ran completed#分母用错了@runner|runs://void~7
```

`edit --ran` 追加，`--ran-remove` 按同一行摘除。同一行只留一次。种子不同就是另一条，命令不同也是另一条，目录不同也是另一条，不会被没写的那条盖掉。已定案的实验也能补，因为这不改判决。没有指针时 `doctor` 报 `run-no-pointer`（warning）。写了 `#` 却没写原因、写了 `~` 却没写种子、种子里再写一个 `~`、写了 `~~` 却没写命令，或者写了 `~~~` 却没写目录，写入时拒绝；已经写进文件的坏行会让整份节点读不进来。`check` 仍按判决给退出码。命中时列出写了种子的那几条，列出写了命令的那几条，列出写了目录的那几条，也列出写了原因的那几条。没写种子的不出现在种子那一行里，没写命令的不出现在命令那一行里，没写目录的不出现在目录那一行里，免得把「没记」读成 seed 0、空命令或空目录，也免得把这一次的坏数字读成整条路已死或测量不可信。

cairn-tree 不把 `runs` 当成边。实验正文里写一节「跑过」。写了种子的那条后面标「种子」。写了命令的那条后面标「命令」。写了目录的那条后面标「目录」。写了原因的那条后面标「不算」。

### 产物

这次实验产出了哪些文件，用 `artifacts` 记。一条是 `产物|指针`。这不是 `evidence`：定案仍要条件和证据。也不是 `runs`：跑没跑完记在那边，文件在哪记在这里。判决、假设状态和重开信号都不看它。图不读文件内容。

```bash
cairn log "k=64 已死" --id exp-k64 --verdict refute --final \\
  --conditions k=64 --evidence runs://verdict \\
  --artifact 指标|runs://k64/metrics.json \\
  --artifact 曲线|plots/k64.png
```

`edit --artifact` 追加，`--artifact-remove` 按同一行摘除。同一行只留一次。已定案的实验也能补，因为这不改判决。缺产物名或指针的行写不进去；已经写进文件的坏行，整份节点读不进来。`check` 仍按判决给退出码，但能搜到产物名和指针。

cairn-tree 不把 `artifacts` 当成边。实验正文里写一节「产物」。

### 收尾标准

什么情况算这次做完，用 `exitCriteria` 记一句。这不是判决，也不是状态：进行中仍是 `open`，定案仍只看 `verdict` / `final`。`check` 能搜到这句话，命中算正文，退出码不看它。

```bash
cairn log "k=128 还在跑" --id exp-k128 --exit "3 个 seed 的方差稳住，或明确撞上卡点"
```

`edit --exit` 改这句，`--exit ""` 去掉。已定案也能改，因为这不改 `verdict` / `final`。不进 `verdict`。

cairn-tree 不把这句话当成边。实验正文里有才写一行「收尾」。

### 适用范围

这次结果或这条结论在哪一段成立，用 `scope` 记一句。这不是 `conditions`（轴=值），也不是判决：定案否定仍要条件和证据，进行中仍是 `open`。没写不等于「到处成立」。`check` 能搜到这句话，命中算正文，退出码不看它；命中这个节点时会把这句话一起打出来，免得把一段里的否定读成整条路已死。

```bash
cairn log "chunked reader 在大文件上爆内存" --id exp-oom \
  --verdict refute --final --conditions reader=chunked --evidence runs://oom \
  --scope "只在 chunked reader、文件大于 2GB"
cairn fnd "chunked reader 不适合大文件" --id fnd-oom --scope "不含 streaming"
```

`edit --scope` 改这句，`--scope ""` 去掉。已定案也能改，因为这不改 `verdict` / `final`。不进 `verdict`。假设状态和重开信号都不看它。

cairn-tree 不把这句话当成边。实验正文里有才写一行「范围」。结论不进树。

### 置信度

这次结果有多把握，用 `confidence` 记 `low` / `medium` / `high`。这不是判决，也不是结论上的那一格：结论缺省 `medium`，实验不缺省。没写不等于 medium，也不等于高把握。定案否定仍要条件和证据。`check` 能搜到这个词，命中算正文，退出码不看它；命中这个实验时会把这句一起打出来，免得把一次没把握的否定读成已经坐实。

```bash
cairn log "k=64 看起来不行" --id exp-k64 \
  --verdict refute --final --conditions k=64 --evidence runs://k64 \
  --confidence low
```

`edit --confidence` 改，`--confidence ""` 去掉。已定案也能改，因为这不改 `verdict` / `final`。不进 `verdict`。写了 `low` 也不把 exit 3 变成 4，假设状态也不看它。不是这三个词的值写不进去；已经写进文件的坏值会让整份节点读不进来。

cairn-tree 不把这句话当成边。实验正文里有才写一行「置信度」。

### 汇总

一条结论收了哪几次实验，用 `gathers` 指那些实验。这不是 `yields`：产出是实验说「这次得出了它」，汇总是结论说「我把这几次收成一条」。判决、假设状态和重开信号都不看它。

```bash
cairn fnd "k 越大覆盖越好" --id fnd-k --gathers exp-k64 --gathers exp-k128 --evidence runs://k
```

`edit --gathers` 追加，`--gathers-remove` 摘除。结论不能收进自己产出它的那次实验，隔着几跳绕回来也不行；已经写进文件的环，`doctor` 报 `gathers-cycle`。`check` 仍按各次实验自己的判决给退出码，不因为被收进某条结论就改 3 或 4。

cairn-tree 的结论不进树。实验节点的「跨边关系」里写一行「被汇总」，不改变父子。

### 异议

一条结论还有哪次实验提出的反对意见没回答，用 `objects` 指那次实验。这不是 `supersedes`：推翻是新结论把旧结论作废，异议是这条结论还活着，但有人提过还没解决的反对。判决、假设状态和重开信号都不看它。

```bash
cairn fnd "k 越大覆盖越好" --id fnd-k --evidence runs://k
cairn log "大 k 在长尾上反而更差" --id exp-tail \
  --verdict refute --final --conditions tail=long --evidence runs://tail
cairn edit fnd-k --objects exp-tail
```

`fnd --objects` 也能在新建时写下。`edit --objects` 追加，`--objects-remove` 摘除。结论不能把产出它的那次实验记成对自己的异议，隔着几跳绕回来也不行；已经写进文件的环，`doctor` 报 `objects-cycle`。`check` 仍按各节点自己的判决给退出码。命中时会写出这条异议，免得把一条还有反对意见的结论读成已经没人质疑。

cairn-tree 的结论不进树。实验节点的「跨边关系」里写一行「被记为异议」，不改变父子。已经权衡过、结论仍然成立的反证不要写在这里，用 `withstands`。

### 收宽

一条结论把哪些已经写了范围的局部结果收得更宽，用 `generalizes` 指那些实验或结论。这不是 `supersedes`：推翻把旧结论作废，收宽是旧结果还按它自己的范围算。也不是 `gathers`：汇总不要求对象先写范围，也不说「这条比那段更宽」。判决、假设状态和重开信号都不看它。

结论自己也要先写 `scope`。没写范围不是「到处成立」，也不能当成已经划定的局部结果。被收宽的节点不能再把范围擦掉。

```bash
cairn log "chunked reader 在大文件上爆内存" --id exp-oom \
  --verdict refute --final --conditions reader=chunked --evidence runs://oom \
  --scope "只在 chunked reader、文件大于 2GB"
cairn fnd "chunked 这一路都不适合大文件" --id fnd-wide \
  --scope "含 pandas 和自写 chunked，不含 streaming" \
  --generalizes exp-oom --evidence runs://wide
```

`edit --generalizes` 追加，`--generalizes-remove` 摘除。结论不能收宽自己，也不能把产出它的那次实验收进来，隔着几跳绕回来也不行；已经写进文件的环，`doctor` 报 `generalizes-cycle`。范围后来被擦掉，`doctor` 报 `generalizes-scope`。`check` 仍按各节点自己的判决给退出码。命中时会写出收宽了谁、对方的范围还在，免得把一段里的否定读成整条路已死，也免得把收宽读成局部结果已经作废。

cairn-tree 的结论不进树。实验节点的「跨边关系」里写一行「被收宽」，不改变父子。

### 收窄

一条结论把哪条更宽的主张收得更窄，用 `narrows` 指那次实验或那条结论。这不是 `supersedes`：推翻把旧结论作废，收窄是旧主张还按它自己的判决算。也不是 `generalizes`：收宽要求对象先写了范围，并且是把局部结果收得更宽。判决、假设状态和重开信号都不看它。

结论自己要先写 `scope`。对象可以不写。没写范围不是「到处成立」，收窄就是在给这种主张划界。同一条不能既收窄又收宽同一个对象，也不能边收窄边推翻它。

```bash
cairn log "整路都死了" --id exp-broad \
  --verdict refute --final --conditions reader=chunked --evidence runs://broad
cairn fnd "只在大文件上死了" --id fnd-narrow \
  --scope "只在文件大于 2GB" \
  --narrows exp-broad --evidence runs://narrow
```

`edit --narrows` 追加，`--narrows-remove` 摘除。结论不能收窄自己，也不能把产出它的那次实验收进来，隔着几跳绕回来也不行；已经写进文件的环，`doctor` 报 `narrows-cycle`。结论自己的范围后来被擦掉，`doctor` 报 `narrows-scope`。和收宽或推翻撞在同一个对象上，`doctor` 报 `narrows-conflict`。对象可以再把范围擦掉。`check` 仍按各节点自己的判决给退出码。命中时会写出收窄了谁；对方没写范围就标明范围未写，免得把收窄读成旧主张已经作废，也免得把没写范围读成整条路都死了。

cairn-tree 的结论不进树。实验节点的「跨边关系」里写一行「被收窄」，不改变父子。

### 顶住

一条结论已经顶住了哪次实验的反证，用 `withstands` 指那次实验。这不是 `objects`：异议是还有人反对、还没回答；顶住是反证留在图里，结论仍然成立。也不是 `supersedes`：推翻把结论作废。判决、假设状态和重开信号都不看它。

```bash
cairn fnd "k 越大覆盖越好" --id fnd-k --evidence runs://k
cairn log "大 k 在长尾上反而更差" --id exp-tail \
  --verdict refute --final --conditions tail=long --evidence runs://tail
cairn edit fnd-k --withstands exp-tail
```

`fnd --withstands` 也能在新建时写下。`edit --withstands` 追加，`--withstands-remove` 摘除。同一条不能既顶住又把同一次实验记为异议。结论不能顶住产出自己的那次实验，隔着几跳绕回来也不行；已经写进文件的环，`doctor` 报 `withstands-cycle`。和异议撞在同一次实验上，`doctor` 报 `withstands-conflict`。`check` 仍按各节点自己的判决给退出码。命中时会写出顶住了谁，免得把已经权衡过的反证读成还没回答，也免得把结论读成被这次反证作废。

cairn-tree 的结论不进树。实验节点的「跨边关系」里写一行「被顶住」，不改变父子。

### 打破

一条新结论推翻旧结论时，打破旧结论的是哪次实验，用 `brokenBy` 指那次实验。这不是 `supersedes`：推翻只说新结论把旧结论作废，不说是哪次实验把它打破。也不是 `objects`：异议是还没回答的反对。也不是 `withstands`：顶住是反证还在，结论仍然成立。判决、假设状态和重开信号都不看它。没推翻一条旧结论，就不能记打破。

```bash
cairn fnd "k 越大覆盖越好" --id fnd-old --evidence runs://old
cairn log "大 k 在长尾上把覆盖打穿" --id exp-break \
  --verdict refute --final --conditions tail=long --evidence runs://break
cairn fnd "长尾才是边界" --id fnd-new \
  --supersedes fnd-old --broken-by exp-break --evidence runs://break
```

产出这条新结论的实验也可以就是打破旧结论的那次。这不是空环：产出只说谁写下了这条，打破说谁把旧主张打掉。`edit --broken-by` 追加，`--broken-by-remove` 摘除。同一条不能既打破又顶住或异议同一次实验。被推翻的那条如果还顶住或异议这次实验，也写不进去。已经写进文件的，`doctor` 报 `broken-without-supersede` 或 `broken-conflict`。`check` 仍按各节点自己的判决给退出码。命中时会写出打破了谁，免得把「新结论作废了旧结论」读成「不知道是哪次实验打破的」，也免得把这次实验读成还没回答的异议。

cairn-tree 的结论不进树。实验节点的「跨边关系」里写一行「被记为打破」，不改变父子。

### 排除

一条还成立的结论旁边，哪次已经定案否定的实验是别再走的死路，用 `rulesOut` 指那次实验。这不是 `withstands`：顶住是这次反证在质疑这条结论，结论仍然成立。也不是 `objects`：异议还没回答。也不是 `brokenBy`：打破要先推翻一条旧结论，回答的是谁把旧结论打掉。排除不改这条结论，也不改那次实验的判决。没写范围不是到处都不行，排除也不会把那次实验的范围收成更宽。

```bash
cairn edit fnd-stream --rules-out exp-oom
```

`fnd --rules-out` 也能在新建时写下。`edit --rules-out` 追加，`--rules-out-remove` 摘除。对象必须是定案否定，而且测量还可信。同一条不能既排除又顶住或异议同一次实验。可以和 `brokenBy` 指向同一次。结论不能排除产出自己的那次实验，隔着几跳绕回来也不行；已经写进文件的环，`doctor` 报 `rules-out-cycle`。和异议或顶住撞在同一次实验上，报 `rules-out-conflict`。对象不是定案否定，报 `rules-out-verdict`。对象后来被标成测量不可信，报 `rules-out-poisoned`。`check` 仍按各节点自己的判决给退出码。命中时会写出排除了谁，并带上那次实验自己的范围；没写就标「范围未写」。

cairn-tree 的结论不进树。实验节点的「跨边关系」里写一行「被排除」，不改变父子。

### 测量不可信

定案否定说的是「这个想法，在这次测量下，不成立」。测量本身不可信是另一件事：脚本、快照或分母坏了，这次数字不能拿来判生死。判决不改。`check` 仍用 3 和 4：这次测量不再把路判死，所以从 3 变成 4。

```bash
cairn fnd "评测脚本把非法输出算成错误" --id fnd-bad-metric --evidence runs://script
cairn edit exp-seed --poison-by fnd-bad-metric --poison-reason "脚本把合法样本算进了分母" \
  --poison-scope "只在 remoto32d 的原始提示"
```

`--poison-by` 必须指向结论，`--poison-reason` 写为什么这次测量不算。缺一不可。`--poison-scope` 另写坏测量落在哪一段，这不是结果的 `scope`：没写不等于坏测量到处都算数，写了也不把 exit 4 变回 3。`--poison-scope ""` 只去掉这句。`--poison-clear` 去掉标记，连这句一起去掉，不改判决。干净的实验不写这些字段。

假设状态不计这些实验。一条坏测量不能把假设判死，也不能把它判成成立。若一条结论只由测量不可信的实验产出，依赖它的节点同样可重开。还有一条干净实验产出同一结论时，不传染。`--from` 是一次新测量，不继承。

`frontier` 单列这些实验。`doctor` 对残缺标记报 `poison-reason`、`poison-by`、`poison-by-kind`、`poison-fields`。

### 日期

新建和 `import` 拒绝不存在的公历日，例如 `2026-13-01`、`2026-02-30`。闰年 `2024-02-29` 接受。
已经写在文件里的坏日期，`doctor` 报 `bad-date`，不自动改。

### 退出码

| 码 | 含义 |
|---|---|
| `0` | 没有命中定案否定 |
| `3` | 命中定案否定，且没有重开信号（人写的 `reopen` 句子不算） |
| `4` | 只命中“可重开”的定案否定（卡点已解 / 前提作废 / 条件变化 / 测量不可信） |
| `1` | 出错（校验失败、引用不唯一、文件损坏等） |

`check` 的输出恒带**已判读覆盖率**。查无记录不等于没走过——它只说明图里没有，不替代日志、笔记与提交历史检索。

---

## 数据模型

### 5 类节点

| 类型 | 含义 | 关键字段 | 状态 |
|---|---|---|---|
| `direction` 方向 | 一条进攻路线 / 研究方向 | `goal` `needs` `hits` `assumes` | active / paused / dead / done（手填） |
| `hypothesis` 假设 | 一条可证伪的断言 | `direction` | **派生**：open / supported / refuted / mixed |
| `experiment` 实验 | 一次具体尝试 | `hypothesis` `direction` `from` `against` `inspiredBy` `continues` `replicates` `uses` `reliesOn` `runs` `method` `exitCriteria` `scope` `confidence` `conditions` `result` `verdict` `final` `hits` `yields` `assumes` `evidence` `commit` `reopen`；不可信时才写 `evidenceStatus: poisoned` `poisonedBy` `poisonReason` `poisonScope` | 见“判决” |
| `blocker` 卡点 | 规范化的障碍（同一堵墙只有一个） | `type` `status` `resolvedBy` | open / resolved |
| `finding` 结论 | 已立住的一条知识 | `confidence` `scope` `conditions` `supersedes` `assumes` `evidence` `gathers` `objects` `generalizes` `narrows` `withstands` `brokenBy` `rulesOut` | 被 `supersedes` 指向即“已作废” |

最小用法：只记 **实验 + 卡点 + 结论** 也能跑；方向 / 假设可选。

### 24 类边

`属于`(exp/hyp→dir) · `检验`(exp→hyp) · `接续`(exp→exp) · `对照`(exp→exp) · `来源`(exp→exp/fnd) · `接着做`(exp→exp/fnd) · `复现`(exp→exp/fnd) · `用过`(exp→exp/fnd) · `依靠`(exp→exp/fnd) · `解释`(hyp→exp/dir) · `撞到`(exp/dir→blk) · `产出`(exp→fnd) ·
`依赖前提`(→fnd) · `推翻`(fnd→fnd) · `解掉`(exp/fnd→blk) · `需要`(dir→fnd) · `测量问题`(exp→fnd) · `汇总`(fnd→exp) · `异议`(fnd→exp) · `收宽`(fnd→exp/fnd) · `收窄`(fnd→exp/fnd) · `顶住`(fnd→exp) · `打破`(fnd→exp) · `排除`(fnd→exp)

### 文件格式

一节点一文件：YAML frontmatter（受控子集）+ Markdown 正文。示例：

```markdown
---
id: exp-261204-03
kind: experiment
title: dropout 0.1→0.5 对小样本泛化的影响
direction:
  - dir-small-data
hypothesis:
  - hyp-dropout
method: dropout 0.5，3 seeds，其余同基线
conditions:
  - dataset=casy-1k
  - seeds=3
result: 验证准确率 70.2%±0.4（基线 71.1%），无提升
verdict: refute
final: true
yields:
  - fnd-capacity-not-bottleneck
assumes:
  - fnd-baseline-repro
evidence:
  - runs://2026-12-04/seed1-3/metrics.json
  - commit:a1b2c3d
date: 2026-12-04
---
# dropout 0.1→0.5 对小样本泛化的影响

三组 seed 方差小、方向一致；已排除实现问题。

<!-- cairn:relations -->
- 属于方向: [dir-small-data](dir-small-data.md)
- 检验假设: [hyp-dropout](hyp-dropout.md)
- 产出结论: [fnd-capacity-not-bottleneck](fnd-capacity-not-bottleneck.md)
- 依赖前提: [fnd-baseline-repro](fnd-baseline-repro.md)
<!-- /cairn:relations -->
```

末尾的关系块由 cairn **自动生成**：把 frontmatter 里的引用写成相对 Markdown 链接，供 Obsidian / Gitea / GitHub / VS Code 识别；载入时会从 `body` 中剥离，不参与搜索、校验与派生状态。手工修改会被下一次保存覆盖。没有关系块的手写节点也能正常读取，保存后自动补上。

字段引用可以写 id、标题或别名；写入时会规范化为 id。新建引用用 `new:<标题>`，例如 `--hits "new:CI 配额上限"`。

### 三路“可重开”信号

1. **卡点已解**：`blocked` 实验、`dead` 方向所撞的卡点变成 resolved → ♻ 可重试；
2. **前提被推翻**：节点 `assumes` 的结论被新结论 `supersedes` → ⚠ 判决可能失效；
3. **条件变了**：节点 `conditions` 与 `.cairn/config.json` 的当前默认值不一致 → 并排显示差异。
4. **测量不可信**：实验标了 `poisoned`，或依赖的结论只由这类实验产出 → 判决还在，但这次测量不把路判死。不沿 `--from` 传染。

人写的 `reopen` 句子仍然不算这些自动信号。

### id 方案

自动 id 形如 `exp-261209-01-a1b2`：`类型前缀-YYMMDD-序号-4 位随机后缀`。

随机后缀是为了 **Git 合并安全**：两个分支从同一基线各自新建节点时，序号会相同；带后缀后 id 与文件名都不会撞车，合并不会产生同名文件冲突。想要干净的可读 id，用 `--id` 指定，例如 `--id exp-sourcemap-off`。

---

## 用 GUI 查看

节点文件本身就是标准 Markdown；cairn 在正文末尾维护关系块（相对 Markdown 链接），所以主流 Markdown GUI 不需要额外导入就能看到边。

### Obsidian

详细步骤见 **[中文使用说明 · Obsidian](docs/USAGE.zh-CN.md#obsidian两种拓扑视图)** / **[English · Obsidian](docs/USAGE.en.md#obsidian-two-topology-views)**。

- **关系图谱**：把 **`.cairn/` 目录本身**作为 vault → Graph view；边来自节点末尾 `<!-- cairn:relations -->` 里的相对 Markdown 链接。
- **Mermaid 拓扑**：`cairn render --direction <方向> --out .cairn/cache-graph.md`（或 `docs/…`），在 Obsidian 预览该文件即可。
- `aliases` 可搜索；图谱上常见自动 id 文件名，可读 id 用 `--id`。
- 项目根当 vault 时，点开头 `.cairn/` 可能不进索引——优先单独开 `.cairn` vault（M0 未做 Obsidian GUI 实测）。

### cairn-tree（单亲树视图）

`cairn-tree` 是独立的 bin（`bun link` 后与 `cairn` 一起上 PATH），把 cairn 的两层属性图投影成 **Obsidian 插件 Research Notes Tree（id: `thesis-tree`，上游 [obsidian-research-notes-tree](https://github.com/bangyou0912/obsidian-research-notes-tree)）兼容的 Markdown 文件夹**：在 Obsidian 画布里像管论文一样管研究线路——主线置顶、废弃分支变灰沉底、可折叠搜索、每节点一个 next 下一步。它是**人看的管理视图**，cairn（`.cairn/`）仍是唯一正本。依赖是**格式依赖，不是代码依赖**：`package.json` 无此包依赖，不 vendoring、不 import 插件代码，只按已核对的 frontmatter 契约（类型链、必填字段、四态、`parent`、`sanitizeName` 文件名，对 v0.5.0 于 2026-12-17 核对）生成笔记；上游 Issue [#2](https://github.com/bangyou0912/obsidian-research-notes-tree/issues/2) 已通知下游集成并请求把该契约当兼容面维护，契约细节见 `src/tree.ts` 文件头。投影命令（裸跑、`init`、显式 `--out`）只读 `.cairn/`，绝不回写。写 `.cairn/` 只有三条显式路径：`add` 以子进程经本机 `cairn dir` 新建一个方向节点（不 import cairn 代码）；`plan` / `unplan`（含 `add --plan`）只在方向节点的 frontmatter 增删一行 `plan: true`（原子写，其余字节不动）。实现上已与 cairn 内部模块脱钩：读图只依赖所在项目 `.cairn/nodes/*.md` 文件契约并本地计算派生状态，没装 `cairn` 时只读导出仍可用。默认输出落到 `<项目根>/cairn-tree/Research Tree/`，整个 `<项目根>/cairn-tree/` 当 Obsidian vault 打开（`.obsidian/` 在这一层）。

**默认落点只产出当前开发进度**（进度视图），方向范围二选一：图里有 `plan: true` 标记时，只含被标记的**开发计划方向**（不论 status）；没有标记时回退为全部 `active` 方向。两者都以未收尾节点为主——方向（motivation）、目标（objective）、未解/失效卡点（exploring constraint）、open/mixed 假设及仍有未收尾实验的假设父节点、未收尾实验（open / blocked / inconclusive / untriaged / 非定案 refute，映射为 main 或 exploring）全部保留。每个已纳入方向再额外保留最近 5 条已收尾实验（support → validated，定案 refute → abandoned；按 date 新到旧，同一天按 id 倒序，不足 5 条则全留；归属与单亲树一致，按假设的主方向、无假设则按实验自己的主方向计数）。更旧的已收尾实验、已解卡点、没有要挂的实验的已收尾假设、`未归属方向` 项目仍不进进度视图；这些过滤数量在输出里列出。显式 `--out` 保持旧行为，不看标记，也不做这 5 条截断，导出全量快照（所有方向，含 `paused`/`dead`/`done`、所有状态节点与 `未归属方向`），供旧包装脚本和归档查看使用。

**只保留一个开发计划文件夹**：给某个方向节点打标记，默认目录就只有它的文件夹。标记就是该节点 frontmatter 里的 `plan: true`——cairn 本来就把未识别字段原样保留在 `extra` 里并在回写时输出，所以不需要改 cairn 的数据格式或代码。用 `cairn-tree plan <方向引用>` 打标记、`cairn-tree unplan <方向引用>` 取消（都只改这一行并立即刷新树），或 `cairn-tree add "开发计划" --goal "…" --plan` 新建即标记。计划条目就是挂在它下面的假设/实验，用普通 cairn 命令记，把开发计划方向写在节点 `direction` 列表的**第一位**（单亲树取第一个存在的方向）：`cairn hyp "任务" --dir <开发计划方向>`、`cairn log "…" --dir <开发计划方向> --hyp <任务>`。卡点解掉后从进度视图消失；实验收尾（定案支持/否定）后不再算未收尾，但该方向仍保留日期最新的 5 条已收尾实验，更旧的才消失。要回看全量用显式 `--out`。标记多个方向时它们都会被导出，stderr 提示只保留一个。

```bash
cairn-tree init                                               # 把当前开发进度写入 <项目根>/cairn-tree/Research Tree/，打印 Obsidian 打开步骤
cairn-tree                                                    # 裸跑：把当前开发进度（进度视图）整体重生成到默认目录
cairn-tree add "开发计划" --goal "目标" --plan                  # 新建方向并标记为开发计划：默认目录只有这一个文件夹
cairn-tree plan <方向引用>                                      # 把已有方向标记为开发计划（写 plan: true）并刷新
cairn-tree unplan <方向引用>                                    # 取消开发计划标记并刷新
cairn-tree add "方向标题" --goal "目标"                        # 经 cairn dir 新建方向并立即刷新当前进度树
cairn-tree add "方向标题" --goal "目标" --status paused        # 其余选项同 cairn dir；未标记开发计划时新方向即便 paused 也强制出现
cairn-tree --out /tmp/tree                                    # 显式 --out：全量导出、直接作为生成目录（含清单，行为不变）
cairn-tree --direction dir-cache --out /tmp/tree-one          # 单方向全量导出，必须显式 --out（不带则拒绝执行）
cairn-tree --json                                             # 结构化摘要（selection/planDirections/filtered、每方向计数）
```

默认落点是 `<项目根>/cairn-tree/Research Tree/`，不依赖是否跑过 `init`。进度视图下终端输出 `（当前开发进度视图）`、`开发计划方向: <id> <标题>（所在子文件夹: …）`（未标记时是一行提示，告诉你用 `cairn-tree plan` 指定）、每方向节点计数和 `进度视图过滤: 方向 X, 假设 Y, 实验 Z, 卡点 W`，其后还有三行口径说明：`缺口（全图口径）: 无方向 … · 无假设 … · 未放置卡点 …`（分母是全图，不是本次导出）、`导出实验: T = 未收尾 U + 保留已收尾 R`、`结论 finding: N（不进树）`（结论从不进树是设计排除）。`--json` 的 `filtered` 同样含 `findings`（图内结论总数），`totals` 含 `findings` 与 `exportedExperiments`（`total/unfinished/recentFinished`）。全量 `--out` 下输出 `（全量视图）`、孤儿/未归属计数与 `⚠` 报警（仍 exit 0）。`--json` 摘要多出 `selection`（`plan` / `active` / `direction` / `full`）和 `planDirections`（所有带标记的方向）。`cairn-tree add` 的其余选项与 `cairn dir` 相同（`--goal/--status/--conditions/--needs/--hits/--assumes/--date/--id/--alias/--body`）：标题完全相同的方向已存在时不新建、不导出，打印已有 id 并以非零退出；方向建成但导出失败时打印「方向已建（id），树没刷新：原因」并以非零退出；已标记开发计划时，不带 `--plan` 的新方向会建好但不进默认视图，输出里给出 `cairn-tree plan <id>` 的提示。`add --json` 给出新方向 id（`directionId`）、是否开发计划（`planMarked`）、导出目录（`out`）、新方向所在子文件夹（`projectFolder`，不在视图内为 `null`）和完整导出摘要（`summary`）。若 `cairn-tree/` 根目录残留旧布局的 `.cairn-tree-manifest.json`，裸跑/`init`/`add`/`plan`/`unplan` 会在 stderr 提示一句，不自动删除旧文件。`--direction` 不带 `--out` 时拒绝执行：单方向的清单会把其他方向的生成文件当过期文件删掉。

#### 映射表（cairn → thesis 类型与四态）

插件类型链为 `motivation → constraint → objective → method → experiment`（`method` 可套 `method`）。投影规则：

| cairn | thesis | parent（单亲） | 备注 |
|---|---|---|---|
| direction | motivation | 无（每方向子文件夹的根） | `problem` = direction.goal 全文 |
| direction.goal | objective（合成，每方向一个） | motivation | `metric` = goal 首句；`direction`/`baseline` 缺失留空（插件显示缺字段小点，不编造） |
| blocker | constraint | 撞到它的方向的 motivation | 只收撞到本方向实验或方向本身的卡点；跨方向卡点只出现一次，归属排序后第一个方向，其余方向在正文以链接注明 |
| hypothesis | method | objective | 同级兄弟 = 候选方案分支；`idea` = 标题 |
| experiment | experiment（叶子） | method（hypothesis 或合成桶） | `setup` = method，`result` = result，`verdict` ∈ {supports, refutes, inconclusive}（无判读留空） |
| finding | 不进树 | — | 相关 finding 的 id 与标题列在对应实验正文的「产出结论/前提」里 |

两处有意的类型链偏离（插件 `collect()` 按 parent 链接建树、不校验链条，故可渲染；只是 UI「新增子节点」菜单不提供该组合）：

- synthetic objective 直挂 motivation，而非挂到某个 constraint 下——goal 不属于任何单个卡点，多卡点时挂哪一个都是任意的，无卡点时还要凭空造节点；
- blocker→constraint 为叶节点——同一方向有多个卡点而 objective 只有一个，不可能同时是每个卡点的子节点。

特殊情况显式处理，不静默丢弃：实验无 hypothesis 链接（或链接的假设不存在）→ 挂到本方向名为「未挂假设的实验」的 synthetic method 桶下；实验/假设有多 direction、多 hypothesis → 主父取列表第一个存在的节点，其余关系写进正文交叉链接区（实验在假设下时以假设的归属方向为项目）；实验无任何 direction → 进 synthetic 项目「未归属方向」并在摘要报警；什么都没撞到的卡点不进树、计数报警。

| cairn 派生状态 | thesis status |
|---|---|
| direction: active / paused / dead / done | main / exploring / abandoned（reason = 撞卡点 / 最近结论）/ validated |
| hypothesis: supported / refuted / mixed / open | validated / abandoned（reason = 定案 refute 实验的 conditions + result 首句）/ main / exploring |
| experiment: support；refute 且 final；refute 非 final / inconclusive / untriaged；blocked；open | validated；abandoned（reason = conditions + result 首句）；exploring；exploring 且 `next="解卡点: <卡点标题>"`；main |
| blocker: 有效已解 / 未解 / 解药失效（dubious） | validated / exploring / exploring（正文注明解药失效） |

`status_date` 取节点 date，hypothesis 取其实验最新 date；synthetic objective 继承所属方向状态，合成桶为 exploring。每文件一份 `.md`：文件名 = sanitize 后的标题（与插件 `sanitizeName` 一致），全局冲突时后缀 cairn id 保唯一，`parent` 的 wikilink 与实际文件名 basename 一致；frontmatter 含 `type / cairn_id / parent / status / reason（仅 abandoned）/ status_date / next / sources` 及插件该类型必填字段（能拿到才填，缺失留空）。文件头生成注释在 frontmatter 之后——放第一行会破坏 Obsidian 的 YAML frontmatter 识别。拓扑上先建父后建子、兄弟按主线优先（插件也按 status rank 排）。正文 `## References` 每行列一条证据指针（与 frontmatter `sources` 同序，没有指针就不写这一节）。缺失标记与 `cairn doctor` 用同一套 `resolveEvidencePointer`：已配置 `evidenceRoots` 的首段前缀和显式 namespace 按外部根判断，项目内相对路径按项目根判断，文件不在才在行末标「（缺失）」；未配置的 namespace、`runs://`、`commit:` 和项目外的绝对路径不标。行号先去掉再看文件。标记只在正文，frontmatter `sources` 仍是原始指针。

#### init 与查看（Obsidian）

1. 在项目根运行 `cairn-tree init`：把当前开发进度（进度视图：开发计划方向，未标记时为 active 方向；未收尾节点全含，另保留每方向最近 5 条已收尾实验）写入 `<项目根>/cairn-tree/Research Tree/`。重复运行不报错、不删用户文件；`Research Tree/` 非空且没有清单时沿用普通导出的拒绝逻辑。不写 `.obsidian/`，也不联网装插件；项目没有 `.cairn/` 时沿用 `not-initialized` 报错。`cairn-tree` 只负责跟踪当前开发计划：没有单独的「首次导出」模式，`init` 与裸跑走同一条导出路径，`init` 额外打印 Obsidian 查看步骤。只想看一个开发计划文件夹时，先 `cairn-tree plan <方向>` 打标记（或 `cairn-tree add "开发计划" --goal "…" --plan`）再刷新。
2. Obsidian ≥ 1.4.0，桌面端（插件 `isDesktopOnly`）：**用 Obsidian 打开 vault `<项目根>/cairn-tree/`**（`init` 会打印这条提示），安装 **Research Notes Tree**（id `thesis-tree`，[上游仓库](https://github.com/bangyou0912/obsidian-research-notes-tree) · [社区页](https://community.obsidian.md/plugins/thesis-tree)）——在「设置 → 第三方插件」中浏览安装，或手动把 release 的 `main.js` / `manifest.json` / `styles.css` 放进 `.obsidian/plugins/thesis-tree/` 后启用。
3. 把插件设置的节点文件夹（Node folder）设为 **`Research Tree`**。注意：插件在中文界面首次运行时默认文件夹叫「研究樹」（其 `defaultFolder()` 返回「研究樹」），要手动改成 `Research Tree`。
4. 每个方向子文件夹即一个可选项目，插件按 status 把主线置顶、abandoned 变灰沉底；在 Obsidian 里拖拽只改画布偏移，双击节点打开笔记看正文中的跨边关系与证据。

`cairn-tree/` 根下的 `.obsidian/`、你自己放在这一层的笔记等非生成文件不会被触碰；生成物只在 `Research Tree/` 里，由 `.cairn-tree-manifest.json` 管理。显式 `--out` 仍直接把指定目录当作生成目录（不嵌套 `Research Tree/`），供已有包装脚本使用。

#### 重新生成流程

覆盖保护：生成目录（默认 `<项目根>/cairn-tree/Research Tree/`，或显式 `--out`）里写有 `.cairn-tree-manifest.json`（生成文件清单）。重新生成只删除清单内的过期文件、清单外用户文件不碰；目录非空但没有清单时拒绝写入。默认目录从旧的全量文件切到进度视图时，旧清单里不再属于当前进度的生成文件会被当作过期文件清理（只删清单内文件，用户文件保留）。重复运行幂等（除 manifest 的 `generated_at` 时间戳外内容不变）。在 Obsidian 里人工填过的 `next` 会在重新生成时按 cairn id 保留（含清空），其余字段以 cairn 为准——**不要在生成文件里改 status/reason/标题**，会被覆盖且可能断开 parent 链接（改状态请回 cairn 用 `cairn edit`/`verdict`）。

```bash
cairn-tree                                   # 把当前开发进度（进度视图）整体重生成到 cairn-tree/Research Tree/
cairn-tree add "新方向" --goal "新目标"       # 新建方向并立即刷新当前进度树（新方向以新子文件夹出现）
cairn-tree --out /tmp/tree                   # 显式 --out：全量导出，直接把该目录当作生成目录
cairn-tree --direction dir-cache --out /tmp/tree-one   # 单方向全量导出，必须显式 --out
```

不需要手动拷贝到 vault：默认目录就在 vault 里。`--direction` 不带 `--out` 会被拒绝，因为单方向清单会把其他方向的生成文件当过期文件删掉。

#### 已知限制

- 树投影丢失跨边信息：`from / hits / yields / assumes / needs` 等非树边只在正文以 id + 标题 + wikilink 列出，画布上看不到；finding 不成节点。
- Obsidian 里改状态不回同步：投影是单向导出，只有 `cairn-tree add` 经 `cairn dir` 新建方向节点会写 `.cairn/`；插件里改 status/next/reason 不会写回 `.cairn/`（仅 `next` 在下次生成时被保留）；唯一正本始终是 cairn。
- 生成 next 只对 blocked 实验自动给出（「解卡点: …」），其余节点留空待人工填。
- 实验的 `direction`/`baseline`、假设的 `hypothesis` 字段 cairn 无对应数据，一律留空，不从正文猜测。
- 汇出论文大纲（插件「汇出論文大綱」）只收正文 `## Paper paragraph`。生成笔记都有这一节，但只复用节点已有文字：方向用 goal 第一段，实验用 result，其余用标题或 idea/metric 的第一句；没有就写「待补」。不填 objective 的 higher/lower，也不编假设。手改这一节会在下次生成时被覆盖。

### Gitea / GitHub / VS Code

- 直接浏览 `.cairn/nodes/*.md`：关系块是可点击的相对链接。
- 生成可直接渲染的图：

```bash
cairn render --out docs/trail.md
cairn render --direction dir-cache --out docs/cache.md
```

Gitea / GitHub 的 Markdown 页面、Obsidian 预览、VS Code（Mermaid 扩展）都会渲染其中的 `mermaid` 代码块。只想要裸 Mermaid 时用 `cairn render > graph.mmd`。

Mermaid 输出已用 Mermaid 11 解析器验证：全图、方向子图，以及 `end` / `graph` / `class` / `style` 这类关键字 id 都能通过。Obsidian 内的实际索引行为尚未实测。

### 目录结构

```
.cairn/
  config.json       条件轴默认值、项目名、evidenceRoots
  nodes/            一节点一 Markdown
    exp-261209-01-a1b2.md
    blk-ci-quota.md
```

`.cairn/nodes/` 随项目进 Git；`.cairn/.tmp-*` 已加入 `.cairn/.gitignore`。

---

## 设计原则

1. **判决有条件**：定案的 refute / blocked 必须写 `conditions`（`轴=值`，轴由项目配置）。
2. **判决不改写**：`verdict` 只给未定案实验定判；反转是一条新实验（`--from`）或新结论（`--supersedes`），旧节点留作“当时为什么这么想”。
3. **日志只存指针**：`evidence` 是 `路径:行` / `namespace:路径:行` / `runs://id` / `commit:sha`，图不吞原文。一次实验跑过哪几次记在 `runs`（`状态@在哪|指针`；种子写成 `~seed`，没写不是 seed 0；这一次的命令写成 `~~命令`，没写不是空命令；这一次的产物目录写成 `~~~目录`，没写不是空目录；这一次的数字不算写成 `状态#原因`），产出的文件记在 `artifacts`（`产物|指针`），同样只留指针，不改判决。`stats` 与 `doctor` 使用同一健康检查：行号不计入文件名，namespace 只按 `evidenceRoots` 解析，`test_records` 的入库状态按目标文件所在仓库判断。
4. **查无记录 ≠ 没走过**：输出恒带覆盖率，只作既有检索的前置快查。
5. **记录成本 ≤ 1 条命令**：`cairn log` 可以从开实验一步写到定案。
6. **通用内核，项目可配**：显示用词、条件轴、evidence namespace 都放本项目 `.cairn/config.json`；`cairn config set` 原子写并保留未知字段，内核不含领域概念。图数据不从其他项目的 `.cairn/` 读取。

更多取舍见 [`docs/decisions/`](docs/decisions/)。

---

## 开发

```bash
bun test                 # 数量以 bun test 的汇总为准
bun run typecheck        # tsc --noEmit
bun run bench            # A10：1 万节点加载 / 建图 / 检索
bun run test:binary      # 编译 host 二进制并冒烟（较慢，单独跑）
```

中性领域 fixture 在 [`test/fixtures/neutral/`](test/fixtures/neutral/)：49 个节点，模拟一条 CI 构建提速的探索史，覆盖 6 类判决、3 路重开信号、别名、条件差异、作废链与并发/合并场景。

当前验收状态（真实运行结果）：

| 编号 | 场景 | 结果 |
|---|---|---|
| A1 | 10 条已知死路 `check` | 10/10 exit 3，单次 ~28ms |
| A2 | 同义说法查重 | 10/10 命中别名 |
| A3 | 解卡点 → 可重试 | blocked 实验 / dead 方向均变 ♻ |
| A4 | 前提被推翻 | 依赖节点标“判决可能失效” |
| A5 | 条件变化 | 并排显示记录值 / 当前值 |
| A6 | 记录一轮 | 1 条命令，CLI 墙钟 ~30ms |
| A7 | 查无记录 | 恒带覆盖率，不称“新路” |
| A8 | 并发建节点 | 6 进程并发，0 丢失、0 撞 id |
| A9 | Git 合并 | 两分支各自新增，自动合并无冲突 |
| A10 | 1 万节点 | 加载 ~150–175ms、建图 ~20ms、检索 ~20ms |

---

## 路线图

- **M1 内核**：完成。
- **M2 可视化与回填**：`render` / `stats` / `doctor` / `import` 完成。
- **M3 协作与接入**：`brief`、`mcp`、`cairn-hook` 已完成；Claude Code 开工前查重 hook 示例见 [`docs/examples/claude-code-check-hook.md`](docs/examples/claude-code-check-hook.md)（项目级复制，不装入全局设置）。每个项目只读自己的 `.cairn/`。
- **M4 可选**：交互式 HTML 视图、语义辅助、从日志起草节点。

---

## 贡献者

- guava
- Grok 4.7

---

## License

MIT
