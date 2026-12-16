# 0035 实验记录不是节点

- 日期：2026-12-16
- 状态：已采纳

## 背景

逐窗原文和路线判决不是同一层。一份窗记录里有配置、计数、阶段表、日志摘录、人读的一句、已核未核。旁边还有账本的一行，以及调用方自己的进度、底账。这些要留在项目里，下一会话才对得上那一窗。

cairn 的节点只回答这条路走过没有、为什么死、结论还成不成立。`docs/plan.md` 里「日志原文不入库」仍然成立。把九个章节并进 `cairn log` 的正文，或者再给 cairn 加一条子命令，都会把记录工具塞进判决图。

cairn-tree 已经是另一条命令，因为它做的不是判决。记录也一样。

已有的窗记录 frontmatter 大体是 branch / commit / strategy / result，正文标题却不固定。commit 和 result 里常有冒号，不能因为冒号拒写。

不回填已经写好的旧文件。旧文件仍是当时的原文。

## 决定

- 新命令是 `cairn-record`，和 `cairn`、`cairn-tree` 一样注册在自己的 bin 上。入口是 `src/record-cli.ts`。`cairn record` 仍是未知命令。
- 它不 import Session / Store / Graph / model。不写 `.cairn/`。路径落进 `.cairn/` 就拒绝。不要求先 `cairn init`。带了实验 id 时，落盘前只读那一个节点文件，确认 `kind` 是实验。
- `window` 从标准输入读一份 JSON，一次写下记录、账本一行、以及 JSON 里的 `appends`。`write` 只写记录。`ledger` 只追加账本一行。退出码只有 0 和 1，不用 `check` 的 3 和 4。
- 记录默认 `test_records/<YYYYMMDD>_<time>_<标题>.md`。`time` 是 4 位或 6 位数字，缺省是本地 `HHMMSS`。同一天同一标题已经有记录、又没给 `time` 和 `file` 时拒绝，避免缺省时间每分钟另开一份、账本多一行。`--force` 才另开。标题留下中文，去掉 `\ / : * ? " < > |` 和换行，压空白，最长 80。`--file` 必须在项目里、以 `.md` 结尾。
- frontmatter 固定六行：`title`、`date`、`branch`、`commit`、`strategy`、`result`。都是单行。冒号允许，用 JSON 字符串写进 YAML 双引号。换行拒绝。`date` 必须是合法公历日，缺省今天。
- 正文每次都有这九个二级标题，空的也留着：窗配置、关键数字、阶段表、日志分析、进展、判决段、阻塞点 / 未决问题、产物行、已核 / 未核。章节里再写 Markdown 标题就拒绝。阶段表就是这一节里的 Markdown 表，不是单独的结构。文末一行是 `记录文件: <相对路径>`。
- 账本路径和 v18、progress、findings 都不写死。调用方把账本放在 `ledger.file`，把要追加的文件放在 `appends`。账本加在「日期」那张表的最后一行数据后面。表中间的空行不断开它；非表格正文或下一个标题才停。不改旧行。空单元格写「未记录」，不猜。单元格里的竖线写成 `\|`。`start` 没写状态时用「进行中」。`end` 必须自己写状态。同一行已经在表里就不再加。追加的正文若已经整段在文件里，就不再贴一次。
- 已有记录内容不同时拒绝，除非 `--force`。内容相同则不改。`--dry-run` 只打印路径和正文，不落盘，也不调 cairn。
- JSON 里带了 `experiment` 时，落盘前先确认 PATH 上有 cairn、该节点是实验。对不上就不写记录、账本和追加。通过之后才写文件，再子进程调用本机 `cairn edit <id> --artifact "<名字>|<相对路径>"`。这不是 `--evidence`，不改判决，不改 `check` 的退出码。没传实验 id 就不碰图。`edit` 失败或写入中断：把这次写下的文件改回去，退出码 1，JSON 的 `details.rolledBack` 列出改回了哪些。
- `preflight`（`cairn-record preflight` 和 `window` JSON 的 `preflight`）在任何写入前只读核对 manifest / prereg。`gate` 是调用方显式提供的 shell 命令，只在显式给出时执行；不给不跑。失败零写入、退出码 1，JSON 的 `details.preflight` 说明失败项。

## 后果

- cairn 的节点类型、边、退出码都不变。
- 没有这份命令之前写下的记录保持原样。
- `bun link` 之后 PATH 上多一个 `cairn-record`。单文件二进制构建仍只打 `cairn`。

## 改判条件

若一份记录必须在文件本身丢了之后仍能复述判决：把证据指针指到还在的日志，不要把九个章节并进节点正文，也不要把 `cairn-record` 并回 `cairn` 的子命令。
