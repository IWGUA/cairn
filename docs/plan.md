# 探索路线图 CLI — 设计与实施计划 v1

> 归位：2026-12-09 从 DarKSward 工作区迁入本项目，作为 cairn 的立项与开发计划（canonical）。
> 落地注记（2026-12-09）：项目名定为 `cairn`，数据目录 `.cairn/`；M0 模型验证、M1 内核、M2 的 `render` / `stats` / `doctor`、M3 的 `brief` 已落地，实施与验收记录见 [`M0.md`](M0.md)。正文保留立项时原文，作为历史依据。
> 用途：新项目立项文档。可整份搬进新仓库当 `PLAN.md`。
> 日期：2026-12-09 ｜ 状态：待 M0 验证 ｜ 暂定名：`trail`
> 一句话：**做一张"两层属性图"**——主干是探索拓扑（方向→假设→实验的判决链），节点上挂一层薄知识（卡点 / 结论实体）。不做通用知识图谱。

---

## 1. 要解决的问题（通用表述）

探索型项目（漏洞研究、ML 实验、逆向、算法研究、疑难排障）都是同一个形状：一个目标，很多候选方向，每个方向是
`假设 → 实验 → 观测 → 判决` 的链，绝大多数分支会死。知识散在日志、笔记、提交历史和聊天记录里，于是：

| 症状 | 根因 |
|---|---|
| 同一条死路换个名字又走一遍 | 查重靠全文检索，没有别名和规范实体 |
| 同一个障碍在 N 个分支下各记一遍 | 用列表 / 树组织路线，树不会汇聚 |
| "已判死"要么被当成永久、要么被随意重开 | 判决没带适用条件和前提 |
| 结论埋在日志里，或被后来的结论悄悄推翻 | 日志与结论不分；旧结论不标"已作废" |
| 每个新会话 / 新 agent 都是失忆的 | 没有体积受控的"当前前沿"摘要 |

**目标**：开工前 30 秒内回答三个问题——
1. 这条路走过吗？（含换名重试）
2. 当时为什么死 / 卡在哪？证据在哪？
3. 那个结论现在还成立吗？（卡点解了没、前提被推翻没、条件变了没）

并在每轮结束后，用 **≤ 1 条命令** 把这一轮记回去。

**非目标（v1 不做）**：通用知识图谱 / 本体工程、向量库、日志原文入库、Web UI、云同步、替代实验追踪平台。

---

## 2. 裁决：拓扑图 vs 知识图谱

| | 纯拓扑图（路线树 / DAG） | 纯知识图谱（实体+关系+本体+语义检索） | **两层属性图（选它）** |
|---|---|---|---|
| 回答"怎么走的"（分叉、血缘、时间） | ✅ 强 | ⚠️ 要额外建时序 | ✅ 探索层就是拓扑 |
| 回答"是不是同一堵墙"（汇聚） | ❌ 树不汇聚 | ✅ | ✅ 卡点 / 结论是规范节点 |
| 回答"为什么判死、还成立吗" | ❌ 节点没有状态语义 | ⚠️ 需要推理，贵 | ✅ 判决 + 条件 + 三路重开信号 |
| 维护成本 | 低 | 高（本体漂移、抽取噪声、单人养不起） | 低（5 类节点、9 类边，手记） |
| 查重精度 | 低 | 语义召回高但判决查询不够"Exact" | 高（精确 + 别名；语义只做辅助） |

**结论**：你要防的是"换条路再撞同一堵墙"，所以卡点必须是图里的规范节点（知识图谱的内核），
但骨架必须是带判决的探索拓扑。二者落在同一个类型化属性图里，不需要知识图谱那一套本体 / 向量 / 推理。

**改判条件**（写死，避免反复）：M1 验收时若"别名查重命中率 < 6/10"，只加语义匹配插件，不换存储模型。

---

## 3. 数据模型

### 3.1 两层结构

```
方向 dir ──▶ 假设 hyp ──▶ 实验 exp ──from──▶ 实验 exp ──▶ …     探索层：拓扑，按时间分叉
                              │ hits       │ yields    │ assumes
                              ▼            ▼           ▼
                           卡点 blk ◀──── 结论 fnd ────────────▶  知识层：规范实体，负责汇聚
                              ▲  resolves  │ supersedes（新结论推翻旧结论）
                              └────────────┘
```

### 3.2 节点（5 类）

| 类型 | 含义 | 关键字段 | 状态 |
|---|---|---|---|
| **direction 方向** | 一条进攻路线 / 研究方向 | `goal` `needs`(前置结论) `hits` `assumes` | active / paused / dead / done（手填） |
| **hypothesis 假设** | 一条可证伪的断言 | `direction` | **派生**：open / supported / refuted / mixed（由实验判决算出，不手填） |
| **experiment 实验** | 一次具体尝试 | `hypothesis` `direction` `from` `method` `conditions` `result` `verdict` `final` `hits` `yields` `assumes` `evidence` `commit` `date` | 见 3.4 |
| **blocker 卡点** | 规范化的障碍（同一堵墙只有一个） | `type` `status` `resolvedBy` | open / resolved |
| **finding 结论** | 已立住的一条知识 | `confidence` `conditions` `supersedes` `evidence` | 被 `supersedes` 标记即"已作废" |

最小用法：只记 **实验 + 卡点 + 结论** 也能跑；方向 / 假设可选。

### 3.3 边（9 类）

`属于`(exp/hyp→dir) · `检验`(exp→hyp) · `接续`(exp→exp) · `撞到`(exp/dir→blk) · `产出`(exp→fnd) ·
`依赖前提`(→fnd) · `推翻`(fnd→fnd) · `解掉`(exp/fnd→blk) · `需要`(dir→fnd)

### 3.4 判决分类（防"假死路"的核心）

实验判决：`support` 支持 ｜ `refute` 否定 ｜ `inconclusive` 不确定 ｜ `blocked` 被卡住 ｜ `open` 进行中 ｜ `untriaged` 导入未判读

- **refute + final** = 真阴性：假设在该条件下被证伪，**同条件不再重复**。必须带 `conditions` 和至少 1 条 `evidence`。
- **blocked** = 没走完：撞到了 `hits` 里的卡点，不是假设错了。卡点解掉即可重试。
- **inconclusive** = 中性：必须写明原因（样本不足 / 噪声 / 实现 bug / 环境），否则下一次还会当成"没做过"。

卡点分类 `type`：`mechanism` 机制性（要换思路）· `environment` 环境 · `resource` 资源 · `tooling` 工具/测量 ·
`knowledge` 知识缺口 · `unknown`。环境 / 工具型卡点通常便宜且一次解掉能盘活一片，`frontier` 按此排序。

### 3.5 三路"可重开"信号（防"永久死"）

1. **卡点已解**：`blocked` 实验、`dead` 方向所撞的卡点状态变为 resolved → 自动标"♻ 可重试"。
2. **前提被推翻**：节点 `assumes` 的结论被新结论 `supersedes` → 标"⚠ 依赖的前提已作废，本判决可能失效"。
3. **条件变了**：节点 `conditions` 与项目配置的"当前环境默认值"不一致（版本 / 数据集 / 设备）→ 并排显示差异。

### 3.6 设计原则

1. **判决有条件**：定案的 refute / blocked 必须写 `conditions`（`轴=值` 列表，轴由项目配置）。
2. **判决不改写，推翻用新节点**（借 ADR 惯例）：反转是一条新结论 / 新实验，旧节点留作"当时为什么这么想"。
3. **日志只存指针**：`evidence` 是 `路径:行` / `日志 marker` / `commit:sha` / `runs://id` / 笔记路径，图不吞原文。
4. **查无记录 ≠ 没走过**：`check` 输出恒带覆盖率提示，不替代既有检索手段。
5. **记录成本 ≤ 1 条命令**：一条 `log` 可以从开实验一步写到定案。
6. **通用内核，项目可配**：显示用词、条件轴、导入映射都放 `.trail/config.json`；内核不含任何领域概念。

### 3.7 文件样例（一节点一文件）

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
```

---

## 4. 工程选型

| 项 | 选择 | 理由 / 待验证 |
|---|---|---|
| 存储 | **一节点一 Markdown**（frontmatter + 正文），随项目进 Git | 合并友好（多会话 / 多 worktree）、人可读、Obsidian 可直接打开、agent 可直接写；数据库在此规模无增益 |
| 索引 | 启动全量载入内存，自写遍历 | ≤ 1 万节点应 < 200ms（M0 实测；不达标再加 SQLite 缓存层） |
| 检索 | 精确 id → 标题 → 别名 → 正文，逐级降权；中英文混合子串匹配 | 向量语义仅作可选辅助（M4） |
| 运行时 | **Bun + TypeScript，零运行时依赖** | 与现有工具链一致；`bun test` 自带 |
| 可视化 | Mermaid 子图导出（按方向 / 按卡点邻域） | Gitea / Obsidian / GitHub 直接渲染；交互视图留 M4 |
| 接口 | CLI 子命令 + `--json` + 语义化退出码 | 便于 hook 和 agent 调用 |

**id 方案**：`类型前缀-YYMMDD-序号`（如 `exp-261204-03`），对中文标题友好；可选用 `--id` 指定可读别名。
新建时原子写（临时文件 + rename），id 冲突检测。

---

## 5. 命令面

| 命令 | 作用 | 里程碑 |
|---|---|---|
| `trail init` | 建库 `.trail/`（`config.json` + `nodes/`） | M1 |
| `trail check <关键词…>` | **开工前查重**；命中"定案否定且无重开信号"→ 退出码 3 | M1 |
| `trail log "<标题>" [--verdict …] [--hits …] [--yields …] [--conditions …] [--evidence …] [--final]` | 记一次实验，可一步到定案 | M1 |
| `trail verdict <实验> <判决> …` | 给已开实验定判决 | M1 |
| `trail dir / hyp / blk / fnd "<标题>"` | 建方向 / 假设 / 卡点 / 结论 | M1 |
| `trail resolve <卡点> --by <节点>` | 标记卡点已解 | M1 |
| `trail why <节点>` | 证据链：判决从哪来、靠什么前提、挡在哪 | M1 |
| `trail frontier` | 立着的卡点（按挡住数量）+ 进行中 + 可重开 | M1 |
| `trail path <节点>` | 起点到该节点的路线 | M1 |
| `trail ls` `stats` `doctor` | 列表 / 统计与覆盖率 / 健康检查（悬空引用、疑似重复卡点、定案缺证据） | M1–M2 |
| `trail render [--direction D]` | Mermaid 子图 | M2 |
| `trail import <文件…> --map 字段映射` | 从既有记录 / 提交历史回填为"未判读" | M2 |
| `trail brief` | 给新会话 / agent 的 ~1KB 前沿摘要 | M3 |
| `trail mcp` | MCP server 模式（`check` / `log` / `frontier` 三个工具） | M3 |

**链接语法**：`--hits fcall` 链到已存在的卡点（按 id / 标题 / 别名解析，不唯一就报错列出候选）；
`--hits "new:<标题>"` 才新建。显式创建，避免模糊匹配悄悄连错。

**退出码**：`0` 无定案否定命中 ｜ `3` 命中定案否定（无重开信号）｜ `4` 只命中"可重开"的否定 ｜ `1` 出错。

**`check` 输出示意**：

```
🔍 check "dropout 小样本"（图内 312 节点，覆盖率 74%）

⛔ exp-261204-03  实验 · 否定 · 定案 · 2026-12-04
   dropout 0.1→0.5 对小样本泛化的影响
   条件: dataset=casy-1k seeds=3   证据 2 条   前提: fnd-baseline-repro ✅
♻ exp-261204-05  实验 · 被卡住
   伪标签半监督 —— 卡点 blk-vram 已被 fnd-gradckpt 解掉 → 可重试
🧱 blk-vram  卡点 · resource · 已解

结论: 1 条定案否定 + 1 条可重开（exit 0）
```

---

## 6. 里程碑

| 里程碑 | 内容 | 完成判据 |
|---|---|---|
| **M0 定型验证**（先不写代码） | 手写一个真实历史片段的 ~30 个节点（纯 Markdown）；手工回答第 1 节的三个问题；记录手写一轮的耗时 | 模型 v0 冻结；手记一轮 ≤ 2 分钟；"Markdown vs SQLite" 用 1k / 1 万节点实测后定；现成方案调研有结论（见第 9 节） |
| **M1 内核** | 存储 / 模型 / 派生状态 / 检索 + 第 5 节 M1 命令 + 测试 | 第 7 节 A1–A7 全过；`bun test` 绿 |
| **M2 可视化与回填** | `render` `import` `stats`（含"疑似重复实验"计数）`doctor` | 200 节点子图可读；导入幂等；覆盖率可见 |
| **M3 协作与接入** | 多根只读并集、`brief`、hook 示例、`trail mcp`、安装方式 | 两个进程并发写不丢文件；新会话只凭 `brief` 能说清当前前沿 |
| **M4 可选增强** | 交互式 HTML 视图；语义辅助（建卡点时推荐"疑似同一堵墙"）；从日志 / 笔记起草节点（人工确认）；时序回放 | 按需 |

---

## 7. 验收标准（场景化，用真实历史切片当 fixture）

| 编号 | 场景 | 通过标准 |
|---|---|---|
| A1 | 对 10 条已知死路跑 `check` | 10/10 给出正确判决 + 卡点 + 证据；退出码 3；单次 < 100ms |
| A2 | 用"不是原标题"的同义说法查 | ≥ 8/10 命中（别名机制） |
| A3 | 解掉一个卡点 | 所有撞它的 blocked 实验 / dead 方向在 `frontier` 变为"可重试" |
| A4 | 新结论推翻一个前提结论 | 依赖它的否定结论被标"可能失效" |
| A5 | 条件变化 | `check` 并排显示新旧条件差异 |
| A6 | 记录一轮 | ≤ 1 条命令、≤ 30 秒 |
| A7 | 图内查无记录 | 输出必含覆盖率提示，**不得**表述为"新路" |
| A8 | 并发 | 两进程同时建节点，不丢文件、id 不撞 |
| A9 | 合并 | 两个分支各自新增节点，Git 合并无冲突 |
| A10 | 规模 | 1 万节点加载 < 200ms，`check` < 50ms |

**价值度量**：`trail stats` 报"疑似重复实验"数（新开实验在标题上命中已有定案否定 / 同卡点的比例）。
这个数下降，工具才算起效。

---

## 8. 风险与对策

| 风险 | 表现 | 对策 |
|---|---|---|
| 记录负担 → 图腐烂 | 没人给实验定判决 | 一条命令闭环；导入器回填；`stats` 暴露未判读数 |
| 覆盖不全 → 假"新路" | `check` 0 命中被当成没走过 | 输出恒带覆盖率；只作既有检索的前置快查 |
| 实体不汇聚 | 同一卡点建了三个 | 建卡点前模糊查重并强制选择；`doctor` 报疑似重复；`aliases` |
| 误判死 | 环境型卡点被记成机制死 | 判决分类 + 条件必填 + 三路重开信号 |
| 图变大不可读 | Mermaid 爆炸 | 只渲染子图；`frontier` 做聚合视图 |
| 领域内容泄入通用项目 | fixture 带真实项目细节 | 公共 fixture 用中性领域样例；真实数据只存在各项目自己的 `.trail/` |

---

## 9. 现成方案调研（M0 必查，均为搜索线索、尚未逐个核实）

| 方案 | 是什么 | 借什么 / 为什么不直接用 |
|---|---|---|
| ADR 工具（adr-tools 等） | 决策记录 + 生命周期（proposed/accepted/deprecated/superseded）+ 双向 supersede 链接 | 借"状态机"和"判决不改写"原则；它管工程决策，不管实验与卡点 |
| basic-memory | Markdown 文件即知识图谱 + SQLite 索引，Obsidian 兼容，带 MCP | 借格式与分发思路；它没有"判决 / 条件 / 卡点生命周期"语义（待核实） |
| VKF / pi-autoresearch-vkf | 面向 agent 科研循环的"可验证知识格式"（provenance / evidence / confidence / trust lifecycle），带类型化图 | 目前最接近的现成方案，**M0 先确认能否直接复用**，避免重造 |
| AutoScientists 论文的 dead-end registry | 跨 agent 共享"死路登记"的概念 | 概念同源；本工具是它的通用 CLI 落地 |
| MLflow / W&B / DVC | 管单次实验的参数与指标 | 互补：`evidence` 指向 `runs://id` 即可 |

参考：`https://github.com/basicmachines-co/basic-memory` · `https://pi.dev/packages/pi-autoresearch-vkf` ·
`https://www.emergentmind.com/papers/2605.28655` · `https://atticusli.com/blog/posts/avoiding-repeat-failed-experiments`

---

## 10. 新项目骨架

```
trail/
  package.json          bin: trail；零依赖；bun test
  src/
    model.ts            类型 + Markdown 编解码
    store.ts            文件存储 / 多根 / 原子写 / id 分配
    graph.ts            索引 + 派生状态（假设状态、被推翻、可重开信号）
    search.ts           检索打分
    commands/           record.ts  views.ts  render.ts  import.ts
    cli.ts              参数解析与分发
  test/                 bun:test；fixture 用中性领域样例
  docs/                 模型说明、方法论、设计决策记录
```

约定：中文文档；提交格式 `<type>: <描述>`；每个设计决策写一条 ADR 式记录（含改判条件）。
**第一步**：只做 M0——手写 30 个节点验证模型，不写代码。

---

## 11. 留给 M0 的开放问题

1. Markdown 为真相源是否足够，还是需要 SQLite 缓存层？（判据：A10）
2. 中英混排检索的最小可用方案（子串 vs 二元索引）？（判据：A2）
3. VKF 能否直接复用？
4. 200 节点子图用 Mermaid 是否可读，还是需要自渲染 HTML？
5. 多会话下"自动序号 id"的撞车率是否可接受？
