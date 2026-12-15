# 0008 cairn-tree：Obsidian vault 落点、init 与 add 的写入边界

- 日期：2026-12-15
- 状态：已采纳

## 背景

`cairn-tree` 把 cairn 两层属性图投影成 Obsidian 插件 Research Notes Tree（`thesis-tree`）兼容的单亲树。实际用法是把 `<项目根>/cairn-tree/` 整个当 Obsidian vault 打开（`.obsidian/` 在这一层），而插件要求一个具名的节点文件夹，每个子文件夹是一个项目。此前默认 `--out` 直接是 `<项目根>/cairn-tree/`，生成物落在 vault 根，只能靠显式 `--out` 或包装脚本绕到 `Research Tree/` 这一层；新建方向也只能走 `cairn dir`，再手动刷新树。

## 决定

- 默认落点改为 `<项目根>/cairn-tree/Research Tree/`（vault 根仍是 `<项目根>/cairn-tree/`），不依赖是否跑过 `init`。`init` 与裸跑都写这一目录。
- 默认落点只导出**当前开发进度（进度视图）**：只收 `active` 方向、未解/失效卡点（exploring）、open/mixed 假设及仍有未收尾实验的假设父节点、未收尾实验（映射为 main/exploring 的 open/blocked/inconclusive/untriaged/非定案 refute）和每方向合成 objective；`paused`/`dead`/`done` 方向、validated/abandoned 节点、已解卡点、`未归属方向` 项目不进入进度视图，过滤计数写入输出摘要（`scope`/`filtered`）。`add` 默认导出时强制纳入刚建的方向（即使 `--status paused`），保证新方向以子文件夹出现。
- 显式 `--out` 语义不变：该目录直接就是生成目录（manifest 与项目子文件夹在其根），且仍导出全量（所有方向含 `paused`/`dead`/`done`、所有状态节点与 `未归属方向`），旧包装脚本继续可用。
- 新增 `cairn-tree init`：把当前开发进度写入默认目录（目录不存在时一并建出），只打印 Obsidian 打开步骤（打开 `cairn-tree/` → 装 Research Notes Tree → 节点文件夹设为 `Research Tree`）；不写 `.obsidian/`、不联网装插件。重复运行不报错、不删用户文件；目标目录非空且无清单时沿用拒绝逻辑；项目无 `.cairn/` 时沿用 `not-initialized` 报错。`cairn-tree` 只负责跟踪开发计划，没有单独的「首次导出」模式：`init` 与裸跑共用同一条当前进度导出路径，`init` 仅多打印查看步骤。
- 投影实现与 cairn 底层代码脱钩：`cairn-tree` 只依赖所在项目的 `.cairn/nodes/*.md` 文件契约，自己解析节点、计算派生状态（假设状态、卡点状态、命中关系、evidence 指针），不再 import cairn 的 `Session` / `Store` / `Graph` / `model`。读图导出（裸跑、`init`、显式 `--out`）完全独立运行；`.cairn` 格式变化时只按契约扩展字段，未知字段保留在节点 `extra` 里不静默丢弃，非法节点明确报错。
- 投影命令（裸跑、`init`、显式 `--out`）仍然只读 `.cairn/`。新增 `cairn-tree add "<方向标题>" ...`：以子进程方式调用本机 `cairn dir`（不 import cairn 代码；参数集除 `--out` 外与 `cairn dir` 相同），建完在同一条命令里导出到默认目录（进度视图；未标记开发计划时强制含新方向）或 `--out`（全量）。标题完全相同的方向已存在时不新建、不导出，打印已有 id 并以非零退出；方向建成但导出失败时打印「方向已建（id），树没刷新：原因」，非零退出。开发计划标记带来的范围变化与另外两条写路径（`plan` / `unplan`）见 0009。
- `--direction` 不带 `--out` 拒绝执行并要求显式 `--out`：单方向的清单会把默认目录里其他方向的生成文件当过期文件删掉。
- `cairn-tree/` 根下的 `.obsidian/` 与用户自有文件不触碰；旧的生成清单若仍在 `cairn-tree/` 根（旧布局），在 stderr 提示一句，不自动删除旧文件。
- 插件中文界面首次运行的默认节点文件夹叫「研究樹」；生成物目录仍叫 `Research Tree`，由用户按 `init` 提示手动把插件设置改成 `Research Tree`（不修改插件配置）。

## 后果

- 裸跑 `cairn-tree` 一次 = 此刻 `.cairn/` 的当前开发进度（进度视图）整体重生成；在 Obsidian 里看到的 `cairn-tree/Research Tree/` 直接刷新，只显示 active 方向与未收尾节点，不再生成历史全量文件。需要全量（含 paused/dead、已验证/已废弃、未归属方向）时用显式 `--out <目录>`。
- 默认目录从旧的全量生成切换到进度视图时，旧清单里不属于当前进度的文件被视为过期生成文件删除（只删清单内文件，用户文件保留）。
- 「cairn-tree 绝不回写 `.cairn/`」的说法收窄为：投影只读；`add` 经 `cairn dir` 路径写一个新方向节点，`plan` / `unplan` 只增删方向节点 frontmatter 的 `plan: true` 一行（0009）。README 与 skill 已同步。
- 已存在的旧布局目录不会自动迁移，需要用户自行移走或删除 `cairn-tree/` 根下的旧生成文件。
- 未验证 Windows 路径行为；目前仅 Linux x64 实测。

## 改判条件

若需要多方向批量新建或在 Obsidian 侧写回 status/next，另行设计显式写回协议，而不是放宽投影命令的只读边界。
