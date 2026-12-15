# 0015 跑过不是证据，也不是判决

- 日期：2026-12-16
- 状态：已采纳

## 背景

一次实验常要跑好几次。跑在哪、跑完没有、日志在哪，散在 runner 的输出和 `test_records` 里。下一会话只看见实验的判决，不知道这次到底跑过没有。

Flywheel 把 execution 做成挂在节点上的存档，和产物分开：`executions:launch` 只记一条 `running`，`executions:terminate` 把它收成 `completed` / `failed` / `canceled`。它明确不启动进程、不申请算力。产物另走 artifact。

不照搬它的算力租约、metadata 对象和 SQLite。cairn 的 YAML 子集不支持嵌套，日志原文也不能进图。判决仍是门，卡点仍只记一次，节点仍是 Git 里的 Markdown。

## 决定

- 实验增加 `runs`。一条是 `状态@在哪|指针`：状态是 `running` / `completed` / `failed` / `canceled`，在哪和指针都可以省。空则不写入文件。
- `log --ran` 写下记录。`edit --ran` 追加，`--ran-remove` 按同一行摘除。同一行只留一次。已定案的实验也能补，因为这不改 `verdict` / `final`。
- 这不是 `evidence`。定案否定要的条件和证据一条都不能少。`check` 的退出码不看它，假设状态和重开也不看它。
- cairn 不启动、也不停任何进程。状态是人记下来的，不是活的进程状态。
- 指针只是指针，图不读它的内容。没有指针时 `doctor` 报 `run-no-pointer`（warning）。一行读不回来，整份节点解析失败，不把坏行悄悄丢掉。
- cairn-tree 仍是单亲投影。`runs` 不是边，写在实验正文的「跑过」里。

## 后果

- 没有 `runs` 的旧图行为不变。
- 边仍是 14 类。跑的记录不是节点之间的关系。
- `running` 不会让 `frontier` 把实验算成正在跑。进行中仍只看判决 `open`。

## 改判条件

若记录里需要把一次跑挂到卡点或结论上，而不是实验：再放宽所在节点，并写明它仍不改判决、仍不启动进程。不得把跑的状态写成另一种 verdict，也不得让没有指针的记录去充当定案否定的 evidence。
