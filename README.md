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

设计文档见 [`docs/plan.md`](docs/plan.md)，M0 验证与验收记录见 [`docs/M0.md`](docs/M0.md)。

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

1. **职责不重叠**：beads 是「工作队列」，cairn 是「探索路线图」。`bd ready` 给出可领的任务；动工前 `cairn check` 确认不是重走死路。
2. **都面向 agent、都防合并冲突**：beads 用哈希 id（`bd-a1b2`）与 Dolt 分支/同步；cairn 用随机后缀 id 与一节点一文件。
3. **闭环**：beads 的 issue 记录「要做 / 正在做」，cairn 的实验记录「做了、判决、证据」。做完一条实验，`cairn log` 归档判决；需要后续动作，在 beads 里建任务。
4. **各取所长**：需要事务、并发写、跨机同步用 beads/Dolt；需要人可读、可 diff、可进 Git 的知识用 cairn Markdown。

```bash
bd init                     # 项目里初始化 beads（会写 AGENTS.md）
bd create "验证缓存键加盐" -p 1
bd ready                    # 领取前先 cairn check "缓存键加盐"
cairn check "缓存键加盐"
cairn log "缓存键加盐实验" --verdict refute --final \
  --conditions runner=small --evidence runs://2026-12-09/salt.json
bd close <bead-id>          # 或保留为后续任务
```

两者数据目录互不重叠：`.beads/` 与 `.cairn/` 可以并存在同一个仓库里。

---

## 快速开始

要求 [Bun](https://bun.sh) ≥ 1.2。

```bash
git clone https://github.com/IWGUA/cairn.git && cd cairn
bun install                 # 只装 devDependencies（类型检查），运行时零依赖
bun link                    # 推荐：全局 cairn 命令（Claude skill 会优先用 PATH 上的 cairn）
cairn --help

# 未 link 时：bun src/cli.ts --help
```

### 构建单文件二进制（分发用，尚未发布）

目前没有发布 Release。需要分发时，用 `bun run build:binaries` 自行构建五个平台的单文件二进制（构建本身仍需 Bun，拿到产物的人不需要）。它内嵌 Bun 运行时，**体积 61–85 MiB**，和「轻量 CLI」的观感有冲突——cairn 自身代码打包后约 1.1 MB（minify 后约 0.6 MB），其余都是运行时。介意体积就用上面的 `bun link` / 源码运行，二进制只作备选。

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
| `cairn check <关键词…>` | 开工前查重；定案否定 → exit 3，只有可重开的否定 → exit 4 | ✅ M1 |
| `cairn log "<标题>" [选项]` | 记一次实验，可一步到定案 | ✅ M1 |
| `cairn verdict <实验> <判决> [选项]` | 给未定案实验定判决（已定案不可改写；支持 `--evidence-append`） | ✅ M1 |
| `cairn edit <id> [选项]` | 编辑标题/别名/状态/类型/条件/证据（不改已定案 verdict） | ✅ |
| `cairn dir / hyp / blk / fnd "<标题>"` | 建方向 / 假设 / 卡点 / 结论 | ✅ M1 |
| `cairn resolve <卡点> --by <节点>` | 标记卡点已解，列出可重开的实验/方向 | ✅ M1 |
| `cairn why <节点>` | 证据链：判决从哪来、靠什么前提、挡在哪 | ✅ M1 |
| `cairn frontier` | 立着的卡点（按挡住数量）+ 进行中 + 可重开 + 前提失效 | ✅ M1 |
| `cairn path <节点>` | 起点到该节点的路线 | ✅ M1 |
| `cairn ls` | 列表（按类型 / 判决 / 状态 / 方向过滤） | ✅ M1 |
| `cairn stats` | 统计、已判读覆盖率、疑似重复实验 | ✅ M2 |
| `cairn doctor [--fix-hints]` | 健康检查：悬空引用、缺失证据、未映射 namespace、疑似重复；`--fix-hints` 只打印修复命令 | ✅ M2 |
| `cairn config get/set` | 读取 / 修改 `config.json`（`evidenceRoots`、`conditions`、`name`），原子写、`~` 展开 | ✅ |
| `cairn render [--direction D \| --blocker B] [--out file.md]` | 导出 Mermaid 子图；`--out` 写成 GUI 可直接渲染的 Markdown | ✅ M2 |
| `cairn import …` | 从旧日志 / 提交历史回填为“未判读” | ⏳ M2 |
| `cairn brief` | 给新会话 / agent 的 ~1KB 前沿摘要 | ✅ M3 |
| `cairn mcp` | MCP stdio server：`check` / `log` / `verdict` / `frontier` / `why` / `brief` | ✅ M3 |

所有命令支持 `--json`；`--root <项目根>` 可以放在命令前后。

每个项目只读自己根目录下的 `.cairn/`。未给 `--root` 时：当前目录有 `.cairn/config.json` 就用它；否则只在 Git 仓库内向上找到最近一层含 `.git` 的目录为止。没有 `.git` 时不离开当前目录，非 Git 项目在子目录里必须带 `--root`。也不会去读祖先项目或 `$HOME` 上的 `.cairn/`。Git 仓库里若上级已有库，子目录里的 `cairn init` 会拒绝，除非 `--force`。没有 `.git` 时，子目录 `init` 不会把祖先目录的 `.cairn/` 当成当前项目。`config.roots` 不再并入其他目录；残留这个键时 `doctor` 以 exit 1 报错，删掉 `roots` 键即可。证据指针仍可按 `evidenceRoots` 检查项目外的文件是否存在，但那些文件的内容不会读进图。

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

- **refute + final** = 真阴性：必须带 `conditions` 和至少 1 条 `evidence`（`--commit` 也算证据），同条件不再重复；
- **blocked** = 没走完：必须用 `--hits` 指向卡点，卡点解掉即可重试；
- **inconclusive** = 中性：必须写原因（`--result`），否则下次还会当成没做过。

### 退出码

| 码 | 含义 |
|---|---|
| `0` | 没有命中定案否定 |
| `3` | 命中定案否定，且没有重开信号 |
| `4` | 只命中“可重开”的定案否定（卡点已解 / 前提作废 / 条件变化） |
| `1` | 出错（校验失败、引用不唯一、文件损坏等） |

`check` 的输出恒带**已判读覆盖率**。查无记录不等于没走过——它只说明图里没有，不替代日志、笔记与提交历史检索。

---

## 数据模型

### 5 类节点

| 类型 | 含义 | 关键字段 | 状态 |
|---|---|---|---|
| `direction` 方向 | 一条进攻路线 / 研究方向 | `goal` `needs` `hits` `assumes` | active / paused / dead / done（手填） |
| `hypothesis` 假设 | 一条可证伪的断言 | `direction` | **派生**：open / supported / refuted / mixed |
| `experiment` 实验 | 一次具体尝试 | `hypothesis` `direction` `from` `method` `conditions` `result` `verdict` `final` `hits` `yields` `assumes` `evidence` `commit` | 见“判决” |
| `blocker` 卡点 | 规范化的障碍（同一堵墙只有一个） | `type` `status` `resolvedBy` | open / resolved |
| `finding` 结论 | 已立住的一条知识 | `confidence` `conditions` `supersedes` `assumes` `evidence` | 被 `supersedes` 指向即“已作废” |

最小用法：只记 **实验 + 卡点 + 结论** 也能跑；方向 / 假设可选。

### 9 类边

`属于`(exp/hyp→dir) · `检验`(exp→hyp) · `接续`(exp→exp) · `撞到`(exp/dir→blk) · `产出`(exp→fnd) ·
`依赖前提`(→fnd) · `推翻`(fnd→fnd) · `解掉`(exp/fnd→blk) · `需要`(dir→fnd)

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
3. **日志只存指针**：`evidence` 是 `路径:行` / `namespace:路径:行` / `runs://id` / `commit:sha`，图不吞原文。`stats` 与 `doctor` 使用同一健康检查：行号不计入文件名，namespace 只按 `evidenceRoots` 解析，`test_records` 的入库状态按目标文件所在仓库判断。
4. **查无记录 ≠ 没走过**：输出恒带覆盖率，只作既有检索的前置快查。
5. **记录成本 ≤ 1 条命令**：`cairn log` 可以从开实验一步写到定案。
6. **通用内核，项目可配**：显示用词、条件轴、evidence namespace 都放本项目 `.cairn/config.json`；`cairn config set` 原子写并保留未知字段，内核不含领域概念。图数据不从其他项目的 `.cairn/` 读取。

更多取舍见 [`docs/decisions/`](docs/decisions/)。

---

## 开发

```bash
bun test                 # 82 个测试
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
- **M2 可视化与回填**：`render` / `stats` / `doctor` 完成；`import` 待做。
- **M3 协作与接入**：`brief`、`mcp` 已完成；hook 示例待做。每个项目只读自己的 `.cairn/`。
- **M4 可选**：交互式 HTML 视图、语义辅助、从日志起草节点。

---

## License

MIT
