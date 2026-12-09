# cairn 使用说明（中文）

> 探索路线图：用 Markdown 图记录「走过吗 / 为什么死 / 结论还成立吗」。
> 设计背景见 [plan.md](plan.md)，验收与基准见 [M0.md](M0.md)。

---

## 1. 安装与初始化

**环境**：[Bun](https://bun.sh) ≥ 1.2。

```bash
git clone https://github.com/gguava-blip/cairn.git
cd cairn
bun install
bun src/cli.ts --help

# 可选：加入 PATH
bun link   # 之后在任意目录可用 cairn 命令
```

**在研究项目里建库**（会创建 `.cairn/config.json` 与 `.cairn/nodes/`）：

```bash
cd /path/to/your-project
cairn init
```

- CLI 会从当前目录**向上**查找 `.cairn/`，也可用 `--root /path/to/project`。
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
| `4` | 只命中「可重开」的否定 | 转述卡点已解 / 前提作废 / 条件变化，再决定 |
| `1` | 错误 | 修好数据或参数 |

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
cairn stats                 # 覆盖率、疑似重复
cairn doctor                # 悬空引用、定案缺证据、重复卡点
```

---

## 3. 数据放在哪、长什么样

```
.cairn/
  config.json    # 项目名、条件轴默认值、可选只读根
  nodes/
    exp-261209-01-a1b2.md
    blk-ci-quota.md
```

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

**三路可重开**：卡点 `resolved`；依赖的结论被 `supersedes`；`conditions` 与 `config.json` 当前默认不一致。

**id**：自动为 `exp-261209-01-a1b2`（含 4 位随机后缀，便于 Git 合并）；可读 id 用 `--id exp-sourcemap-off`。

---

## 4. 用常见 GUI 查看（无需自建界面）

数据即 Markdown，兼容主流工具：

### Obsidian

1. **把 `.cairn/` 目录本身**设为 vault（不要只开项目根，否则点开头的目录可能不进索引）。
2. 打开任意 `nodes/*.md`：关系块是相对链接，可在关系图谱里看到边。
3. `aliases` 在 frontmatter 里，Obsidian 原生支持搜索。

> 仓库内 M0 对 Obsidian 的**图形界面尚未实测**；若链接不进图谱，见 [ADR 0006](decisions/0006-gui-compatibility.md) 的改判条件。

### Gitea / GitHub / VS Code

- 直接浏览仓库里的 `.cairn/nodes/*.md`。
- 或导出带 Mermaid 的 Markdown：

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

本机可安装全局 skill（见仓库外路径 `~/.claude/skills/cairn/`，或把同名 skill 拷到项目的 `.claude/skills/`）：

- 有 `.cairn/` 时，**动手试路线前先** `cairn check`；
- 记录用 `cairn log`；遵守退出码 3/4；
- 在项目 `CLAUDE.md` 加一行提醒亦可，例如：`研究任务先 cairn check`。

MCP 命令 `cairn mcp` 仍在路线图中（M3）。

---

## 6. 常见误区

1. **查无记录 ≠ 新路**：`check` 只查图；覆盖率会提醒你还有多少实验未判读。
2. **`blocked` ≠ 假设错了**：是障碍未清除；解卡点后同一假设可再试。
3. **不要为一次记录另建数据库或 Obsidian 副本**：真相源是 `.cairn/`。
4. **定案否定要值钱**：条件和证据写清楚，以后才能自动判断「条件变了能否重开」。

---

## 7. 开发与自测

```bash
bun test
bun run typecheck
bun run bench    # 1 万节点加载 / 检索基准
```

中性 fixture：`test/fixtures/neutral/.cairn/`（49 节点 CI 提速场景）。

---

## 8. 文档索引

| 文档 | 内容 |
|---|---|
| [README.md](../README.md) | 项目概览（中英链接入口） |
| [USAGE.en.md](USAGE.en.md) | English usage guide |
| [plan.md](plan.md) | 产品与里程碑 |
| [M0.md](M0.md) | 模型验证与 A1–A10 |
| [decisions/](decisions/) | ADR（命名、退出码、GUI 等） |
