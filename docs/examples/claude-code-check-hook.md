# Claude Code 开工前查重 hook 示例

把 `cairn check` 接进 Claude Code 的 `PreToolUse`：agent 编辑实验类文件前先查重，命中定案否定就拦住。

**这是示例，不会自动安装。** 只复制到目标研究项目自己的 `.claude/` 里，不要写进用户全局的 `~/.claude/settings.json`。

若同时启用新的 `cairn-hook`（缺 `--hyp` 的 `cairn log` 与手改 `.cairn/nodes/` 拦截），两个 hook 可并列为 PreToolUse 的两个条目；合并配置见 [USAGE.zh-CN.md §5](../USAGE.zh-CN.md#5-claude-code--agent-集成) 与 README。

## 安装（项目级）

1. 把 [`cairn-check.ts`](cairn-check.ts) 复制到目标项目的 `.claude/hooks/cairn-check.ts`。
2. 把 [`claude-code-check-hook.settings.json`](claude-code-check-hook.settings.json) 的内容合并进目标项目的 `.claude/settings.json`：

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Edit|Write|MultiEdit",
        "hooks": [
          {
            "type": "command",
            "command": "bun \"${CLAUDE_PROJECT_DIR}/.claude/hooks/cairn-check.ts\" cairn check"
          }
        ]
      }
    ]
  }
}
```

命令尾部的 `cairn check` 是要执行的查重命令；hook 进程的 PATH 可能找不到 `cairn`，把它换成二进制完整路径即可（脚本会在后面追加 `--json` 与关键词）。需要时也可以在 `cairn check` 前加 `--root <项目根>`，不写则由 cairn 按自己的规则解析项目根，与在 shell 里跑的结果一致。

## 为什么需要这个脚本

Claude Code 的 hook 只把**退出码 2**当作拦截，其它任何退出码都只是「非阻断错误」，编辑照常放行。所以 `cairn check` 的 3 / 4 / 1 不能原样透传，必须由 `cairn-check.ts` 读 stdin 的 hook JSON 输入、翻译成 stdout 上的单个 JSON 决定对象。整个 hook 恒以 exit 0 结束，不混用退出码拦截。

输入里没有 `$CLAUDE_TOOL_INPUT` 这种环境变量；文件路径在 stdin JSON 的 `tool_input.file_path` 里。

## 退出码怎么映射

| `cairn check` 退出码 | hook 行为 |
|---|---|
| `0` 没有命中定案否定 | 不拦截。注入一行说明，带已判读覆盖率。无命中不等于没走过，仍要查日志、笔记与提交历史，不要当作新路。 |
| `3` 命中定案否定 | 命中落在 id / 标题 / 别名时 **deny**，理由里带命中 id 与标题，并要求先 `cairn why <id>` 看证据、前提与生效条件；没有用户明确要求不要换说法或换文件名重试。只在正文里命中时不硬拦，降级为提示（单个泛词误撞正文不该卡住编辑）。 |
| `4` 只有可重开的否定 | 不拦截。注入说明，写明变的是什么：卡点已解 / 前提被推翻 / 条件变了。 |
| `1` 查重没跑成 | **不拦截**。未初始化、空图、`cairn` 不在 PATH、图损坏都归这类：本次没有查重不等于这条路没走过，继续前照常查日志、笔记与提交历史。是否建图由人决定，hook 不自动初始化图谱。 |

脚本不转发 `cairn check` 的人类可读输出（空图时那段文案会叫你先建图），只读 `--json` 里的 `error.code` 自己措辞。

## 范围与局限

- 只对实验类路径触发，默认匹配 `experiment(s)/`、`run(s)/`、`scripts/`（见脚本顶部 `EXPERIMENT_PATH`，按自己项目改）。其它文件静默跳过。
- 查询词取自**文件名主干**（按 `-` `_` `.` 与空白拆分）。`cairn check` 对多个词是「全部命中」，把文件内容当查询必然零命中，等于假通过，所以不用内容。
- 这只是安全网，**不替代** agent 动手前自己带路线实词跑 `cairn check "<路线关键词>"`：文件名对不上标题或别名时，定案否定不会被拦住。
- 编辑 `.cairn/` 内文件（给图谱记账）直接跳过。
