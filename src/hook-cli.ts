#!/usr/bin/env bun
/**
 * cairn-hook：Claude Code hook 适配器，和 cairn 同级的独立命令。
 *
 * 独立实现：不 import Session / Store / Graph / model，不写 `.cairn/`。
 * hook 侧恒 exit 0；放行/拦截只用 stdout 的单个 JSON 决定，不靠退出码。
 * 解析不确定（命令替换、heredoc 等）或不是 cairn 命令时静默放行（fail open）。
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface IO {
  out(text: string): void;
  err(text: string): void;
}

function safeWrite(stream: { write(chunk: string): unknown }, text: string): void {
  try {
    stream.write(text);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPIPE") process.exit(0);
    throw error;
  }
}

export const defaultIO: IO = {
  out: (text) => safeWrite(process.stdout, `${text}\n`),
  err: (text) => safeWrite(process.stderr, `${text}\n`),
};

const VERSION: string = (() => {
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version?: unknown;
    };
    if (typeof pkg.version === "string" && pkg.version.trim()) return pkg.version;
  } catch {
    // 独立拷贝运行时没有仓库 package.json。
  }
  return "0.3.0";
})();

export const LOG_HYP_REASON =
  'cairn log 需要挂假设：先运行 cairn hyp "<标题>" --dir <方向>，再运行 cairn log "<实验>" --hyp <id>；或在同一条命令里写 --hyp new:<标题>。见 docs/USAGE.zh-CN.md';
export const CAIRN_NODES_REASON = "不要手改 `.cairn/nodes/`，改用 cairn CLI（cairn log/edit/verdict 等）";

export const HOOK_SETTINGS = {
  hooks: {
    PreToolUse: [
      {
        matcher: "Bash|Edit|Write|MultiEdit",
        hooks: [
          {
            type: "command",
            command: "cairn-hook pre-tool-use",
          },
        ],
      },
    ],
    SessionStart: [
      {
        hooks: [
          {
            type: "command",
            command: "cairn-hook session-start",
          },
        ],
      },
    ],
  },
};

export interface ParsedShell {
  ok: boolean;
  segments: string[][];
}

/**
 * 按换行、;、&&、||、| 拆成段，处理单/双引号与反斜杠转义。
 * 遇到 $(、反引号、heredoc（<<）、子 shell 括号、无法确定用途的 &、未闭合引号时 ok=false（fail open）。
 */
export function parseShellCommand(command: string): ParsedShell {
  const segments: string[][] = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;

  const pushWord = () => {
    if (!inWord) return;
    words.push(word);
    word = "";
    inWord = false;
  };
  const pushSegment = () => {
    pushWord();
    if (words.length > 0) segments.push(words);
    words = [];
  };

  for (let index = 0; index < command.length; index++) {
    const ch = command[index]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      else word += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\") {
        const next = command[index + 1];
        if (next === undefined) {
          word += "\\";
          continue;
        }
        if (next === "\n") {
          index++;
          continue;
        }
        word += next;
        index++;
        continue;
      }
      if (ch === '"') {
        quote = null;
        continue;
      }
      if (ch === "`" || (ch === "$" && command[index + 1] === "(")) return { ok: false, segments: [] };
      word += ch;
      continue;
    }
    // 引号外
    if (ch === "\\") {
      const next = command[index + 1];
      if (next === undefined) {
        word += "\\";
        inWord = true;
        continue;
      }
      if (next === "\n") {
        index++;
        continue;
      }
      word += next;
      inWord = true;
      index++;
      continue;
    }
    if (ch === "'") {
      quote = "'";
      inWord = true;
      continue;
    }
    if (ch === '"') {
      quote = '"';
      inWord = true;
      continue;
    }
    if (ch === "#" && !inWord) {
      while (index < command.length && command[index] !== "\n") index++;
      pushSegment();
      continue;
    }
    if (ch === "`" || (ch === "$" && command[index + 1] === "(")) return { ok: false, segments: [] };
    if (ch === "<" && command[index + 1] === "<") return { ok: false, segments: [] };
    if (ch === "(" || ch === ")") return { ok: false, segments: [] };
    if (ch === ";" || ch === "\n") {
      pushSegment();
      continue;
    }
    if (ch === "|") {
      pushSegment();
      if (command[index + 1] === "|") index++;
      continue;
    }
    if (ch === "&") {
      if (command[index + 1] === "&") {
        pushSegment();
        index++;
        continue;
      }
      if (inWord && (word.endsWith(">") || word.endsWith("<"))) {
        word += ch;
        continue;
      }
      return { ok: false, segments: [] };
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      pushWord();
      continue;
    }
    word += ch;
    inWord = true;
  }
  if (quote !== null) return { ok: false, segments: [] };
  pushSegment();
  return { ok: true, segments };
}

const GLOBAL_BOOL_FLAGS = new Set(["--json", "--help", "--version", "--no-color"]);

function stripGlobalFlags(args: readonly string[]): { rest: string[]; terminal: boolean } {
  const rest: string[] = [];
  let terminal = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--root") {
      index++;
      continue;
    }
    if (arg.startsWith("--root=")) continue;
    if (arg === "--help" || arg === "--version") {
      terminal = true;
      continue;
    }
    if (GLOBAL_BOOL_FLAGS.has(arg)) continue;
    rest.push(arg);
  }
  return { rest, terminal };
}

function programBase(program: string): string {
  const normalized = program.replace(/\\/g, "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

/** 段里是否带有非空的 --hyp <值> 或 --hyp=<值>。 */
export function hasHypFlag(tokens: readonly string[]): boolean {
  let afterDoubleDash = false;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (afterDoubleDash) continue;
    if (token === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (token === "--hyp") {
      const next = tokens[index + 1];
      if (next !== undefined && !(next.startsWith("--") && next !== "--")) {
        if (next.trim() !== "") return true;
        index++;
      }
      continue;
    }
    if (token.startsWith("--hyp=")) {
      if (token.slice("--hyp=".length).trim() !== "") return true;
    }
  }
  return false;
}

export type PreToolUseDecision = { kind: "silent" } | { kind: "deny"; reason: string };

export function isCairnNodesPath(filePath: string): boolean {
  const normalizedInput = filePath.replace(/\\/g, "/");
  const absolute = normalizedInput.startsWith("/");
  const parts: string[] = [];
  for (const part of normalizedInput.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length > 0) parts.pop();
      continue;
    }
    parts.push(part);
  }
  const normalized = `${absolute ? "/" : ""}${parts.join("/")}`;
  return /(^|\/)\.cairn\/nodes(\/|$)/.test(normalized);
}

export function evaluatePreToolUse(payload: unknown): PreToolUseDecision {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return { kind: "silent" };
  const record = payload as Record<string, unknown>;
  const toolName = record.tool_name;
  const toolInput = record.tool_input;
  if (typeof toolName !== "string") return { kind: "silent" };
  if (!toolInput || typeof toolInput !== "object" || Array.isArray(toolInput)) return { kind: "silent" };
  const input = toolInput as Record<string, unknown>;

  if (toolName === "Bash") {
    const command = input.command;
    if (typeof command !== "string" || command.trim() === "") return { kind: "silent" };
    const parsed = parseShellCommand(command);
    if (!parsed.ok) return { kind: "silent" };
    for (const words of parsed.segments) {
      let index = 0;
      while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index]!)) index++;
      if (index >= words.length) continue;
      const base = programBase(words[index]!);
      if (base !== "cairn" && base !== "cairn.exe") continue;
      const stripped = stripGlobalFlags(words.slice(index + 1));
      if (stripped.terminal) continue;
      const [subcommand, ...args] = stripped.rest;
      if (subcommand !== "log") continue;
      if (!hasHypFlag(args)) return { kind: "deny", reason: LOG_HYP_REASON };
    }
    return { kind: "silent" };
  }

  if (toolName === "Write" || toolName === "Edit" || toolName === "MultiEdit") {
    const filePath = input.file_path;
    if (typeof filePath !== "string" || filePath.trim() === "") return { kind: "silent" };
    if (isCairnNodesPath(filePath)) return { kind: "deny", reason: CAIRN_NODES_REASON };
    return { kind: "silent" };
  }

  return { kind: "silent" };
}

export function renderPreToolUse(decision: PreToolUseDecision): string | null {
  if (decision.kind === "silent") return null;
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: decision.reason,
    },
  });
}

export function renderSessionStart(context: string): string {
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: context,
    },
  });
}

function findCairn(): string | null {
  const override = process.env.CAIRN_BIN?.trim();
  if (override) return override;
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (!dir) continue;
    const candidate = join(dir, "cairn");
    if (existsSync(candidate)) return candidate;
    const exe = join(dir, "cairn.exe");
    if (existsSync(exe)) return exe;
  }
  return null;
}

/** 读 hook JSON 的 cwd / project_dir；缺了退回 CLAUDE_PROJECT_DIR 或进程 cwd。 */
export function sessionStartCwd(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  if (typeof record.cwd === "string" && record.cwd.trim() !== "") return record.cwd;
  if (typeof record.project_dir === "string" && record.project_dir.trim() !== "") return record.project_dir;
  if (process.env.CLAUDE_PROJECT_DIR?.trim()) return process.env.CLAUDE_PROJECT_DIR;
  return process.cwd();
}

/** 项目能跑 `cairn brief` 就把输出当 additionalContext；找不到 cairn、没初始化或 brief 失败都返回 null。 */
export function sessionStartContext(payload: unknown): string | null {
  const cwd = sessionStartCwd(payload);
  if (!cwd) return null;
  const bin = findCairn();
  if (!bin) return null;
  let proc: ReturnType<typeof Bun.spawnSync>;
  try {
    proc = Bun.spawnSync({
      cmd: [bin, "brief"],
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch {
    return null;
  }
  if ((proc.exitCode ?? 1) !== 0) return null;
  const text = proc.stdout?.toString().trim() ?? "";
  return text === "" ? null : text;
}

function helpText(): string {
  return [
    "cairn-hook — Claude Code hook 适配器（和 cairn 同级的独立命令，不写 .cairn/）",
    "",
    "用法:",
    "  cairn-hook pre-tool-use        stdin 读 PreToolUse JSON，stdout 输出单个决定 JSON（恒 exit 0）",
    "  cairn-hook session-start       stdin 读 SessionStart JSON，能跑 cairn brief 时注入 additionalContext（恒 exit 0）",
    "  cairn-hook print-settings      打印项目级 .claude/settings.json 片段，不写文件",
    "",
    "pre-tool-use:",
    "  Bash: cairn log 段缺非空 --hyp <值> / --hyp=<值> → deny；解析不确定或非 cairn 命令静默放行。",
    "  Write / Edit / MultiEdit: 路径落在 .cairn/nodes/ 下 → deny；其它路径静默放行。",
    "session-start:",
    "  PATH 上没有 cairn 或项目未初始化时静默 exit 0，不自动 init。",
    "print-settings:",
    "  只放项目 .claude/settings.json，不要装到全局 ~/.claude/settings.json。",
  ].join("\n");
}

export async function main(argv: readonly string[], io: IO = defaultIO, stdinText?: string): Promise<number> {
  const command = argv[0];
  if (!command || command === "help" || command === "--help" || command === "-h") {
    io.out(helpText());
    return 0;
  }
  if (command === "--version" || command === "version") {
    io.out(`cairn-hook ${VERSION}`);
    return 0;
  }
  if (command === "pre-tool-use") {
    try {
      const text = stdinText !== undefined ? stdinText : await Bun.stdin.text();
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        return 0;
      }
      const output = renderPreToolUse(evaluatePreToolUse(payload));
      if (output) io.out(output);
    } catch {
      // hook 侧恒 exit 0，任何失败都静默放行。
    }
    return 0;
  }
  if (command === "session-start") {
    try {
      const text = stdinText !== undefined ? stdinText : await Bun.stdin.text();
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        return 0;
      }
      const context = sessionStartContext(payload);
      if (context) io.out(renderSessionStart(context));
    } catch {
      // 静默 exit 0，不自动 init。
    }
    return 0;
  }
  if (command === "print-settings") {
    io.out(JSON.stringify(HOOK_SETTINGS, null, 2));
    return 0;
  }
  io.err(`未知命令: ${command}\n运行 cairn-hook --help 查看命令`);
  return 1;
}

if (import.meta.main) {
  const ignoreBrokenPipe = (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") process.exit(0);
  };
  process.stdout.on("error", ignoreBrokenPipe);
  process.stderr.on("error", ignoreBrokenPipe);
  process.exitCode = await main(Bun.argv.slice(2));
}
