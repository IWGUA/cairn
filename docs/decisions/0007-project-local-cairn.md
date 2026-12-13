# 0007 项目本地图谱：只读项目根的 .cairn/

- 日期：2026-12-14
- 状态：已采纳

## 背景

此前 cairn 会合并 `config.roots` 中的多个项目图谱，向上发现也可能越过项目边界，导致一个研究项目读到另一个项目的 trail；`/tmp/.cairn` 之类还会被没有 `.git` 的无关子目录拾取。探索路线应当严格属于产生它的项目，因此收紧项目发现与图谱加载的边界。

## 决定

- 在任一研究项目内使用时，cairn 只从该项目根的 `.cairn/` 读取图谱数据；不得加载其他项目的 trail。
- 无 `--root` 时的发现规则：当前目录含 `.cairn/config.json` 则采用，但 `$HOME` 及其上级目录不接受；否则仅向上走到最近的含 `.git`（文件或目录）的目录为止；没有 `.git` 则不离开当前目录。显式 `--root` 仍直接指定项目。
- `cairn init` 使用同一发现规则：在 Git 仓库内，若向上会命中祖先 `.cairn/`，在子目录 init 会以 `enclosing-trail` 失败，除非传 `--force`。没有 `.git` 时，init 不把 `/tmp/.cairn` 之类的祖先目录当作当前项目，因此 `/tmp` 下的新目录仍可初始化。
- 非 Git 项目在子目录中运行命令时必须传 `--root`。
- 不再合并 `config.roots`。残留的 `roots` 键是 doctor 错误（`roots-disabled`），`doctor` 以 exit 1 退出；删除该键即可修复，其中的节点不加载。
- realpath 落在项目 `.cairn/` 之外的节点文件不读取（`outside-data-dir`）；不跟随目录符号链接。
- MCP 在启动时钉住项目根；若无法钉住项目根则直接 exit 1，而不是接受 initialize 后在每次工具调用时失败。工具参数 `root` 解析到不同项目即为 JSON-RPC 错误。
- 例外：证据指针仍可通过 `evidenceRoots` 对 `.cairn/` 之外的文件做 `stat`，并可在证据文件所在的仓库运行 git；这些文件内容不加载进图谱。禁止这一点是另一项独立改动。

## 后果

- 拿到 exit 1 `not-initialized` 的 agent 不得把它当作「该路径从未尝试过」，也不得仅因向上搜索已停止就在子目录里 `cairn init`。
- 实测扫描：当前没有项目使用 `config.roots`。`/tmp/.cairn` 存在，但 `/tmp` 下没有 `.git` 的子目录不再会拾取它。
- 未在 Windows 上验证；目前仅 Linux x64。

## 改判条件

若确有项目需要多个 trail 的只读并集：作为显式的新设计重新讨论，而不是默默恢复 `roots` 键。
