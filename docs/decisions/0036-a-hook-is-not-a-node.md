# 0036 hook 不是节点，也不是 cairn 子命令

- 日期：2026-12-17
- 状态：已采纳

## 背景

`requireHypothesis` 是 opt-in 规则：项目想要求 `cairn log` 必须挂假设时，靠人记不住。Claude Code 的 PreToolUse / SessionStart hook 能在命令执行前拦住缺 `--hyp` 的 `cairn log`，也能在有人直接改 `.cairn/nodes/` 时提醒改用 CLI；新会话开始时还能把 `cairn brief` 注入上下文。

Claude Code hook 的协议和 cairn 的退出码不是一套：

- hook 只把退出码 2 当拦截，其它退出码一律放行；cairn 的 0 / 3 / 4 / 1 不能原样透传。
- hook 从 stdin 读 JSON 输入，在 stdout 打一个决定 JSON，并且自身要恒 exit 0。
- SessionStart 的输出形状是 `additionalContext`，不是退出码或节点。

把这段适配塞进 `cairn` 子命令，会让判决图 CLI 背上一套宿主协议：`cairn --help` 多出跟研究无关的命令，退出码语义也被迫分叉。hook 也不需要读写 `.cairn/` 节点：它只看命令行字符串、文件路径，最多只读地跑一次 `cairn brief`。

## 决定

- 新增同级 bin `cairn-hook`（入口 `src/hook-cli.ts`），和 `cairn`、`cairn-tree`、`cairn-record` 并列，不是 `cairn` 的子命令。不 import `Session` / `Store` / `Graph` / `model`，不写 `.cairn/`。
- `cairn-hook pre-tool-use`：stdin 读 Claude Code PreToolUse JSON，恒 exit 0，stdout 只输出单个决定 JSON（放行时什么都不输出）。
  - `Bash`：按换行、`;`、`&&`、`||`、`|` 拆段（处理单/双引号与反斜杠转义，跳过 `FOO=bar` 前缀），识别 basename 为 `cairn` / `cairn.exe` 且首个子命令为 `log` 的段（按 `src/cli.ts` 全局 flag 规则跳过 `--root <值>` 等）。段内没有非空 `--hyp <值>` 或 `--hyp=<值>` 就整条 deny。多段里任一段违规就 deny。重定向（`>` / `>>` / `2>` / `&>`）或 `tee` / `sed -i` / `cp` / `mv` / `rm` 明显写到 `.cairn/nodes/` 也 deny；读节点、写别处、引号里的字面量不动。解析不确定（`$()`、反引号、heredoc、子 shell 括号、未闭合引号等）或非 cairn 命令时静默放行（fail open）。
  - `Write` / `Edit` / `MultiEdit`：`tool_input.file_path` 规范化后落在 `.cairn/nodes/` 下就 deny，理由指回 cairn CLI；其它路径、其它工具、坏 JSON、缺字段都静默 exit 0。
- `cairn-hook session-start`：stdin 读 SessionStart JSON，若 PATH 上有 `cairn` 且项目已初始化，以 hook 输入的 `cwd` / `project_dir` 为 cwd 跑 `cairn brief`，把输出作为 `additionalContext`。找不到 cairn、未初始化或 brief 失败时静默 exit 0，不自动 `init`。
- `cairn-hook print-settings`：只打印项目级 `.claude/settings.json` 片段：PreToolUse matcher `Bash|Edit|Write|MultiEdit` 调 `cairn-hook pre-tool-use`，SessionStart 调 `cairn-hook session-start`。不写文件。文档写明只放项目 `.claude/settings.json`，不要装到全局 `~/.claude/settings.json`。
- 安装 hook 本身就是这层约束的 opt-in：hook 不读 `.cairn/config.json`，所以它与 `requireHypothesis`（管 CLI 侧规则）相互独立，装 hook 时即使该配置关着也拦缺 `--hyp` 的 `cairn log`。可以和旧的 `cairn-check.ts` 查重示例并列挂在 PreToolUse，各自只做自己的检查。
- hook 只是安全网：不替代 `cairn check` / `cairn log`；不因为解析不确定就猜着拦，也不替用户初始化图谱；间接写（如脚本内部写文件）不在 Bash 规则覆盖范围。

## 后果

- `cairn` 命令面、节点类型、边、退出码都不变。旧项目不装 hook 就没有任何变化。
- `bun link` 后 PATH 多一个 `cairn-hook`。单文件二进制构建仍只打 `cairn`。
- 在项目 `.claude/settings.json` 挂上片段后：缺假设的 `cairn log` 与手改 `.cairn/nodes/` 会被 Claude Code 拒绝；新会话开始会带上 brief 摘要。全局不自动启用。
- hook 解析不了复杂 shell 语法时放行，可能漏拦；这是有意选择，避免把正常命令误判成拦。

## 改判条件

若别的编辑器或 agent 也需要同一套拦截规则：抽共享的纯规则模块，仍挂在各自的适配器上，不要并进 `cairn` 子命令，也不要让 hook 写 `.cairn/`。若 `requireHypothesis` 取消，删掉 `cairn-hook` 里的 `--hyp` 拦截只在同一版本文档里同步说明，不得让关闭规则的旧项目行为变化。
