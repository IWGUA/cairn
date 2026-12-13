# 0006 GUI 兼容：正文关系块 + Mermaid Markdown 导出

- 日期：2026-12-09
- 状态：已采纳
- 注：多根 / 只读并集部分已被 `docs/decisions/0007-project-local-cairn.md` 取代（见「后果」第二条）。

## 背景

存储是一节点一 Markdown，frontmatter 里的引用是裸 id。对 Markdown GUI 来说有两个缺口：

1. **边不可见**：Obsidian / Gitea / GitHub / VS Code 不会把 YAML 数组里的裸 id 当成链接，打开节点只是一堆孤立笔记；
2. **Mermaid 不可直接看**：`cairn render` 只向 stdout 打裸 Mermaid，贴进 Markdown 不会渲染。

数据目录又是点开头的 `.cairn/`，把它直接当 vault 或导出视图需要明确说明。

## 决定

- **正文关系块**：序列化节点时在正文末尾追加
  ```markdown
  <!-- cairn:relations -->
  - 属于方向: [dir-cache](dir-cache.md)
  <!-- /cairn:relations -->
  ```
  - 用**相对 Markdown 链接**，不用 `[[wikilink]]`：前者 Obsidian / Gitea / GitHub / VS Code 都认，后者 Gitea 只会原样显示；
  - 链接文字只用 id，邻居改标题不会让旧文件过时；
  - `href` 由存储层按源文件与目标文件的相对路径生成，默认 `<id>.md`；
  - **解析时 `stripRelations` 剥离**，不进入 `body`：搜索、`inconclusive` 原因校验、`why` 输出都不会被邻居 id 污染；
  - 手写节点没有关系块也能读；保存时自动补上。手工改关系块会被下一次保存覆盖。
- **`render --out <file.md>`**：写带 ` ```mermaid ` 围栏、标题与图例的 Markdown；`--out -` 输出同一份 Markdown 到 stdout。默认 stdout 仍是裸 Mermaid，保持管道兼容。
- **Mermaid 节点 id 统一加 `n_` 前缀**，避免 `end` / `graph` / `class` / `style` 等自定义 id 触发关键字冲突。
- **不新增 GUI、不做 Canvas / Bases / Gephi 导出**。先把 Obsidian 与 Gitea/GitHub 两个目标做实。

## 后果

- 节点文件正文会多出可点击的关系块；Obsidian 关系图谱、Gitea/GitHub 页面都能显示边。
- 相对链接依赖节点文件位置；多根只读并集可能生成 `../` 链接，Obsidian 只索引 vault 内文件，跨根节点在图谱里可能缺失。
- 自动 id（`exp-261209-01-a1b2`）会作为文件名出现在 Obsidian 图谱里；需要可读名字时用 `--id`。
- 关系块是保留区：用户在这些注释行内写的内容会在保存时被重建。

## 验证

- Mermaid 11（Chromium 内 UMD 构建）`mermaid.parse()`：
  - 49 节点全图：PARSE_OK；
  - 22 节点方向子图：PARSE_OK；
  - 自定义 id 为 `end` / `graph` / `class` / `style` 的图：PARSE_OK。
- 生成节点里的关系链接逐条解析：4/4 目标文件存在。
- **Obsidian 内未实测**：本轮没有启动 Obsidian GUI，也没有写入用户知识库；点目录索引行为按官方行为预期，不作为已验证结论。

## 改判条件

- 若在 Obsidian 实测发现相对 Markdown 链接不进入关系图谱：增加 `--wikilinks` 导出模式或 sidecar 关系文件，默认保持相对链接；
- 若 `.cairn/` 不能作为 vault 打开：增加 `cairn export --vault <dir>` 生成非隐藏镜像目录，而不是移动真相源；
- 若正文关系块被认为污染（例如用户想保持正文纯净）：改为 sidecar 文件 + `render` 视图，解析层不变；
- Obsidian / Gitea 两个目标都验证后，再评估 Canvas / Gephi，不在那之前扩面。
