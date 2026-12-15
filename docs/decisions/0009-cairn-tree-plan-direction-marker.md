# 0009 cairn-tree：`plan: true` 开发计划方向标记

- 日期：2026-12-15
- 状态：已采纳

## 背景

`cairn-tree` 的默认目录只产出「当前开发进度」，方向范围是全部 `active` 方向。一个项目常有多个 active 方向（DarKSward 有 8 个），Obsidian 侧栏里就是 8 个项目文件夹，而用户要的是**只有一个**：专门记录开发计划与开发进度的那一份。仅凭 status 无法区分「正在推进的研究方向」和「开发计划」，需要一个显式标识；用户明确同意让 cairn 侧用某个标识配合。

## 决定

- 标识是方向节点 frontmatter 里的 `plan: true`。带标记的 direction 称为「开发计划方向」。
- 默认目录（裸跑、`init`、`add` / `plan` / `unplan` 的默认导出）的方向范围二选一：图里有带标记的方向 → 只导出它们（不论 status，标记优先）；没有 → 回退为全部 `active` 方向（0008 的原行为）。两种范围下节点过滤规则不变，都只含未收尾节点；显式 `--out` 仍是全量，不看标记。
- 标记只是节点里的一个自定义字段。cairn 本来就把未识别的 frontmatter 字段保留在 `extra` 里并在序列化时原样输出，所以**不改 cairn 的模型、解析器、数据格式和任何现有命令**；cairn 侧的「配合」就是这个既有的未知字段保留机制。
- `cairn-tree` 负责读写这个字段，且只做外科式修改：`setPlanMarker()` 在 frontmatter 里增删 `plan: true` 这一行，其余字节（顺序、注释、CRLF、BOM、正文）原样保留，走原子写；不重新序列化节点。`plan` 字段已存在但不是布尔值时，标记和取消都拒绝（`plan-marker-conflict`），不覆盖用户数据。
- 新增命令：`cairn-tree plan <方向引用>` / `unplan <方向引用>`（改标记后立即刷新默认目录），以及 `cairn-tree add "…" --plan`（经 `cairn dir` 建方向后打标记）。三者是 `add` 之外仅有的写 `.cairn/` 路径，且只碰这一行。投影命令仍然只读。
- 标记不强制唯一：标记多个方向时都会导出，stderr 提示只保留一个。`unplan` 用于取消。
- 已标记开发计划时，`add`（不带 `--plan`）仍会建方向，但它不进默认视图；输出给出 `cairn-tree plan <id>` 提示，`--json` 里 `projectFolder` 为 `null`、`planMarked` 为 `false`。未标记时沿用「新方向强制出现在本次树里」。
- 计划条目就是挂在开发计划方向下的假设/实验，用普通 cairn 命令记录（`cairn hyp … --dir`、`cairn log … --dir … --hyp …`）。单亲树取节点 `direction` 列表里第一个存在的方向，所以要把开发计划方向写在第一位。

## 后果

- 打了标记后，Obsidian 侧栏只剩开发计划方向这一个文件夹（条目多少取决于挂在它下面的未收尾节点）；其余研究方向留在 cairn 里，需要时用显式 `--out` 看全量。
- 没有标记的项目行为不变，仍导出全部 active 方向；终端会提示用 `cairn-tree plan` 指定。
- `TreeSummary` 多出 `selection`（`plan` / `active` / `direction` / `full`）与 `planDirections`。
- 标记依赖 cairn 的未知字段保留行为；若将来 cairn 把 `plan` 收为正式字段，需要保证语义不变（布尔、表示开发计划方向）。

## 改判条件

若需要在开发计划视图里保留已完成条目（现在只留未收尾节点），或需要多个独立的计划视图，另行调整进度视图的节点过滤与标记语义，而不是放宽投影命令的只读边界。
