# 同类系统与生态定位

> 调研日期：2026-12-16  
> 目的：说明市面上与 cairn **理念相近**的产品与范式，以及 cairn **刻意不做什么**。  
> 配套：[beads 分工](../README.md#推荐搭配beads) · 竞争解释与 Flywheel 对照见 [decisions/0010-competing-explanations.md](decisions/0010-competing-explanations.md)

---

## 1. cairn 在地图上的位置

cairn 不是工单系统、不是通用知识图谱、不是 ELN，也不是托管型「自主研究平台」。它只做三件事（见 [README](../README.md)）：**查重**（`cairn check`）、**汇聚**（卡点/结论）、**可重开**（判决带条件与证据）。

用一句话和常见角色对照：

| 角色 | 典型产品 | 和 cairn 的关系 |
|------|----------|------------------|
| 工单 / 任务队列 | [beads](https://github.com/gastownhall/beads)（`bd`） | **推荐搭配**：beads 管「接下来做什么」，cairn 管「走过吗、为什么死」 |
| 本轮工作记忆 | [planning-with-files](https://github.com/OthmanAdi/planning-with-files) | **搭配**：`task_plan.md` 等管这一轮；cairn 管跨会话判决 |
| 探索判决图（本仓库） | **cairn** | 一节点一 Markdown、强类型节点、`verdict`、证据 `doctor` |
| 托管研究 DAG + 协作 | [Flywheel](https://docs.flywheel.paradigma.inc/)（Paradigma） | **理念最近的重型产品**；见 §4 |
| 架构判例 | ADR / MADR / Log4brains | 只覆盖「技术决策」，不覆盖真机实验 |
| 实验室台账 | ELN（SciNote、LabArchives 等） | 样品/合规/方法记录；少「路线判决 + CLI 查重」 |
| 自由笔记 | Obsidian、Roam、Logseq | 链接与叙述；无 `verdict` / `cairn check` 工作流 |
| 单亲树视图（下游） | [Research Notes Tree](https://github.com/bangyou0912/obsidian-research-notes-tree)（`thesis-tree`） | **cairn-tree 的投影目标**：cairn 是正本，插件只人看；见 §3.8 |

**结论（2026-12 调研）**：未见与 cairn **同构**的成熟 SaaS（强类型探索图 + Git Markdown + 轻量 CLI + 查重退出码 + 卡点汇聚）。最接近的是 **Flywheel**（图 + 科学方法 + agent）与 **MemoryGraph**（死路一等公民 + git 味知识图）。

---

## 2. 对照维度

读下文时可用这张表判断「像不像 cairn」：

| 维度 | cairn | 多数「像」的产品 |
|------|--------|------------------|
| 真相存储 | `.cairn/nodes/*.md`，随 Git | DB、托管服务、或灵活 Markdown 无类型 |
| 实验判决 | `verdict` + `final` + `reopen` | tags、summary、或纯 prose |
| 开工前查重 | `cairn check`（exit 3/4） | 搜索、图遍历、或无专门门 |
| 证据 | 命名空间指针 + `doctor` | artifacts 文件、附件、或仅正文 |
| 竞争解释 | `hypothesis` + `of`（[0010](decisions/0010-competing-explanations.md)） | branch / 并行节点 |
| 任务队列 | **不做**（用 beads） | 部分产品在节点里写 next step |
| 运行时 | Bun CLI，无服务 | 常含 Web UI、云、MCP 全家桶 |

---

## 3. 按类别列举

### 3.1 MemoryGraph（开源，理念撞车）

- 仓库：[alteavane/memory-graph](https://github.com/alteavane/memory-graph)
- 定位：自称 **「Git for knowledge」**，强调 **研究死路、转向、信心变化**。
- 节点类型示例：`Observation`、`Hypothesis`、`DeadEnd`、`Conclusion`、`OpenQuestion`；支持子图 fork/merge。
- **像 cairn**：死路数据化、假设—实验叙事、图结构。
- **不像**：无 cairn 的 `experiment`/`blocker`/`finding` 规范层、无 `cairn check` 退出码语义、无与 beads 的分工约定；偏通用科研/agent 记忆。
- 介绍：[DEV — MemoryGraph](https://dev.to/altea_vane_4beb36efb3e028/memorygraph-git-for-knowledge-built-to-capture-research-dead-ends-bln)

### 3.2 Experiment Knowledge Graph（行业概念）

- 背景：增长 / 产品实验里，把实验、假设、分群、指标、结果连成图，规划新实验时查 **同类失败**。
- **像 cairn**：实体 + 关系 + **避免已知 dead ends**。
- **不像**：商业 A/B 语境为主，非安全研究；多在数据平台内，非 repo 内 `.cairn/`。
- 参考：[The Experiment Knowledge Graph](https://leanexperiments.substack.com/p/the-experiment-knowledge-graph-how)

### 3.3 架构决策记录 ADR

- 生态：[adr.github.io](https://adr.github.io/) · 模板 [MADR](https://github.com/adr/madr) · CLI [Log4brains](https://github.com/thomvaill/log4brains)（接替 [adr-tools](https://github.com/adr/adr-tools)）
- **像 cairn**：Git 内判例、防重复争论、上下文 + 后果。
- **不像**：对象是 **架构选型**，不是 **假设→实验→真机判决**；无 `blocker` 汇聚、无 `evidenceRoots`。
- 入门：[Architecture Decision Record（Martin Fowler）](https://martinfowler.com/bliki/ArchitectureDecisionRecord.html)

### 3.4 电子实验本 ELN

- 示例：[SciNote](https://www.scinote.net/)、[LabArchives](https://www.labarchives.com/)；概述见 [Harvard ELN 说明](https://datamanagement.hms.harvard.edu/collect-analyze/electronic-lab-notebooks)。
- **像 cairn**：实验记录、可追溯、可检索。
- **不像**：GxP/样品/LIMS 链路；一般不提供 **探索路线分叉 + 判死查重 CLI**。

### 3.5 笔记与双向链接

- Obsidian、Roam、Logseq 等。
- **像 cairn**：跨会话知识、链接。
- **不像**：无强制 **判决类型** 与 **`doctor` 证据根**；「走过吗」依赖人工纪律而非 `cairn check`。

### 3.6 Agent 机构记忆（图 + 实验环）

- 常见叙事：Hypothesis → Run → Metric → Decision 写入图；多 agent 并行前查询图（见 Karpathy autoresearch 类讨论、LangChain [OpenWiki Brains](https://www.langchain.com/blog/introducing-openwiki-brains-general-purpose-wiki-memory-for-agents) 等）。
- **像 cairn + beads + worktree** 的组合故事。
- **不像**：多为框架/闭源产品或论文，少 **小而专、项目内 Markdown 图** 的交付形态。

### 3.7 负面结果发表（科学出版）

- 讨论：[Nature — 分享负面结果](https://www.nature.com/articles/d41586-024-01389-7)、[Journal of Trial and Error](https://journal.trialanderror.org/pub/sciencefails) 等。
- **像 cairn**：承认失败价值。
- **不像**：论文/期刊级共享，不是 **仓库内 `cairn log --verdict dead`**。

### 3.8 单亲树视图：探索分叉型 vs 分解进度型（2026-12-17 调研）

市面“项目进度 + 分叉 + 单亲树”分两类，**分水岭不在画树，在失败分支的命运**：

- **探索分叉型**：分叉 = 备选路线，死枝保留并要求写原因（如 thesis-tree 的 abandoned 必填 reason）。
  - [Research Notes Tree](https://github.com/bangyou0912/obsidian-research-notes-tree)（id `thesis-tree`，Obsidian ≥1.4 桌面端）：五型 `motivation → constraint → objective → method → experiment`、四态、每节点一个 `parent` 与 `next`；真相源是笔记 frontmatter。**这是 `cairn-tree` 的投影目标（下游，非竞品）**：格式依赖而非代码依赖（无包依赖、不 vendoring/不 import，只生成兼容 Markdown），两处有意偏离插件类型链（synthetic objective 直挂 motivation、blocker→constraint 为叶，插件 `collect()` 只按 `parent` 建树可渲染）。2026-12-17 已向的上游开 Issue [#2](https://github.com/bangyou0912/obsidian-research-notes-tree/issues/2) 通知下游集成、请求把 frontmatter 契约（类型/必填字段/四态/文件名清洗）当兼容面维护；契约与核对版本（v0.5.0）见 `src/tree.ts` 文件头与 README「cairn-tree」节。
  - [DarkPyonix/researchtree](https://github.com/DarkPyonix/researchtree)：分支即实验、PR 状态即判决，真相源换 GitHub 分支/PR；与 cairn-tree 同类（探索语义、死枝保留），区别只在真相源。
- **分解进度型**：分叉 = 任务拆解，进度/工时向上滚算（WBS 编号 1.1/1.2 + 甘特/看板同源视图），做不完就删/标失败，无“为什么死”的位置。如 Branchify、TreeProjectPlan、LoopGantt、Teamhood、开源 WorkBase/Plesfeda；Obsidian 内有 Task Tree、Task Project Tree（文件夹即项目、实时百分比）、Kanban Action Planner、Product Backlog。PerspecTask 反向卖**多父**，正说明单亲树在通用项目管理里是被改的局限。cairn 不进这一类：任务认领/优先级仍归 beads，进度视图不靠百分比汇总，而靠节点状态与判决派生。

### 3.9 研究软件知识图

- 示例：[SemRepo（ScaADS.AI）](https://scads.ai/semrepo-knowledge-graph-for-research-software)
- **像 cairn**：图 + 研究资产。
- **不像**：元数据与发现导向，非个人战役 **判决链**。

---

## 4. Flywheel（Paradigma）— 最近似的产品级方案

### 4.1 是什么

[Flywheel](https://docs.flywheel.paradigma.inc/) 是 **自主研究（auto-research）基础设施**：研究组织成 **有向图**（文档强调 DAG / lineage），节点可表示假设、主张、任务、结果；证据用 **Artifacts** 与 **Executions** 挂载；协作含本地 repo（stage/commit/push）、托管、fork、开放问题、**MCP**。

场域示例：[Building a Field-scale Flywheel graph for mathematics](https://paradigma.inc/blog/field-scale-research/)（OpenAI 数学语料 → 数千节点图，agent branch 跟进，含负面结果）。

### 4.2 「Encoding the Scientific Method」在教什么

文档：[Encoding the Scientific Method](https://docs.flywheel.paradigma.inc/how-to-use-flywheel/encoding-the-scientific-method)

核心做法：

1. 主张节点回答四问：**是什么？支持证据？反对证据？下一步？**
2. 正文用 Markdown 模板（Hypothesis、Evidence for/against、Current read、Next step）。
3. 实证挂 **artifact**，不单埋 prose；运行记 **execution**。
4. 状态用 **tags**（如 `open`、`supported`、`rejected`、`needs-replication`、`blocked`）与 **summary**（当前信念）。
5. **竞争假设用 branch** 并列，可 supported / rejected / merge。

反模式（文档原意）：无 artifact 的主张、状态只留在过时正文、无 distinct 问题的重复分支。

### 4.3 与 cairn 对照

| 维度 | Flywheel | cairn |
|------|----------|--------|
| Schema | 灵活 Markdown + tags | 强类型节点 + `verdict` 枚举 |
| 存储 | 本地 repo + 可选云服务 | `.cairn/` 纯 Markdown |
| 协作 | clone、push、open problem、权限 | Git + 项目本地图 |
| 证据 | Artifact 对象 | `evidence:` 指针 + `evidenceRoots` + `doctor` |
| 竞争解释 | `repo:node:branch` | `hypothesis` + `of`（见 [0010](decisions/0010-competing-explanations.md)） |
| 任务调度 | 节点内 next step；无一等工单 | **beads** `bd ready` |
| Agent | 一等公民（MCP、hooks、campaigns） | CLI + skill + MCP（工具向） |

**设计取舍（已记录）**：cairn **不照搬** Flywheel 的无类型节点、就地改摘要与托管 SQLite 模型；竞争解释用 `of` 边表达，判决仍由实验派生。见 [0010-competing-explanations.md](decisions/0010-competing-explanations.md)。

### 4.4 何时参考 Flywheel、何时坚持用 cairn

| 更适合 Flywheel 的思路 | 更适合 cairn 的场景 |
|-------------------------|----------------------|
| 多 agent 异步、云上开放问题 | 单仓库战役、设备窗、离线/真机证据根 |
| 大语料图 + artifact 二进制 | `test_records` + 命名空间行号指针 |
| 托管评审与 fork 贡献 | worktree 正本 `.cairn/`、cairn-tree 人读视图 |

可 **借鉴** 而不 **迁移**：Evidence for/against 结构、summary 与正文分离、execution 与判决节点显式关联（cairn 已有 `execution` 节点类型与设计讨论，见 [0015-execution-is-not-evidence.md](decisions/0015-execution-is-not-evidence.md)）。

---

## 5. beads（工单）— 生态内定位

beads 与 cairn 的关系已在 [README § 推荐搭配](../README.md#推荐搭配beads) 说明，此处不重复实现细节。

| | beads | cairn |
|--|-------|--------|
| 隐喻 | 工单 / 可领任务 | 判例 + 勘探图 |
| 关键命令 | `bd ready`、`bd close` | `cairn check`、`cairn log` |
| 互指 | — | 实验 frontmatter `bead:`（cairn 不调用 `bd`） |

市面 issue 跟踪器（Jira、Linear、GitHub Issues）解决 **交付与排期**；beads 额外强调 **依赖与 agent 租约**。它们都 **不替代** cairn 的「这条路判死了吗」。

实践上：**提高 beads 利用率** 靠固定 SOP（领单 → 预注册 → 判读 → `cairn log --bead` → `bd close`），而不是给 beads 堆新功能。DarKSward 工作流示例见消费方文档（若已编写：`beads-sop` 类 HTML，在下游 research 仓，非 cairn 核心）。

---

## 6. 总表：重合度速查

| 产品/类别 | 像 cairn 的什么 | 缺什么 |
|-----------|-----------------|--------|
| **Flywheel** | 图、科学方法、artifact、branch、agent | 强类型 verdict、轻量纯 MD、beads 分工 |
| **MemoryGraph** | DeadEnd、假设、git 味 | 卡点汇聚、check 退出码、领域证据 doctor |
| **实验知识图** | 实验关系、避坑 | 非代码仓 CLI、非安全研究 |
| **ADR** | Git 判例 | 实验链、假设前沿 |
| **ELN** | 实验 provenance | 路线判决图 |
| **Obsidian 等** | 知识沉淀 | 类型化判决工作流 |
| **Research Notes Tree** | 单亲树画布、死枝留档（cairn-tree 投影目标） | 不是正本；无判决派生/查重语义 |
| **beads** | 执行队列 | 不是判决库 |

---

## 7. 维护说明

- 本文是 **景观调研**，不承诺逐产品跟进版本；重大生态变化可开 PR 更新 §3–§4。
- 新增与外部产品的 **架构决定** 应写入 `docs/decisions/`，本文只保留摘要与链接。
- 英文简版：[related-systems.en.md](related-systems.en.md)

---

## 参考文献

- Flywheel Docs: <https://docs.flywheel.paradigma.inc/>
- Encoding the Scientific Method: <https://docs.flywheel.paradigma.inc/how-to-use-flywheel/encoding-the-scientific-method>
- Graph Model: <https://docs.flywheel.paradigma.inc/concepts/graph-model>
- Paradigma — Field-scale Flywheel: <https://paradigma.inc/blog/field-scale-research/>
- MemoryGraph: <https://github.com/alteavane/memory-graph>
- ADR tooling: <https://adr.github.io/adr-tooling/>
- beads: <https://github.com/gastownhall/beads>
- Research Notes Tree: <https://github.com/bangyou0912/obsidian-research-notes-tree> · 下游集成通知 Issue [#2](https://github.com/bangyou0912/obsidian-research-notes-tree/issues/2)
