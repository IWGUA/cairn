#!/usr/bin/env bun
/**
 * cairn-hook：Claude Code hook 适配器，和 cairn 同级的独立命令。
 *
 * 独立实现：不 import Session / Store / Graph / model，不写 `.cairn/`。
 * hook 侧恒 exit 0；放行/拦截只用 stdout 的单个 JSON 决定，不靠退出码。
 * 解析不确定（命令替换、heredoc 等）或不是 cairn 命令时静默放行（fail open）。
 * 安装本 hook 即启用 `cairn log` 挂假设 / 防手改节点的拦截，不读 `.cairn/config.json`，
 * 与 cairn 侧的 `requireHypothesis` 开关相互独立。可和旧示例 check hook 并列使用。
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
  return "0.3.1";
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
  /** 与 segments 对齐：每段里重定向到的文件目标（不含 >&1 这类 fd 复制）。 */
  redirects: string[][];
}

/**
 * 按换行、;、&&、||、| 拆成段，处理单/双引号与反斜杠转义，并挑出重定向目标。
 * 遇到 $(、反引号、heredoc（<<）、子 shell 括号、无法确定用途的 &、未闭合引号时 ok=false（fail open）。
 */
export function parseShellCommand(command: string): ParsedShell {
  const segments: string[][] = [];
  const redirects: string[][] = [];
  let words: string[] = [];
  let segmentRedirects: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  let redirectTarget = false;

  const fail = (): ParsedShell => ({ ok: false, segments: [], redirects: [] });

  const pushWord = () => {
    if (!inWord) return;
    if (redirectTarget) {
      if (word !== "") segmentRedirects.push(word);
      redirectTarget = false;
    } else {
      words.push(word);
    }
    word = "";
    inWord = false;
  };
  const pushSegment = () => {
    pushWord();
    redirectTarget = false;
    if (words.length > 0 || segmentRedirects.length > 0) {
      segments.push(words);
      redirects.push(segmentRedirects);
    }
    words = [];
    segmentRedirects = [];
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
      if (ch === "`" || (ch === "$" && command[index + 1] === "(")) return fail();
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
    if (ch === "`" || (ch === "$" && command[index + 1] === "(")) return fail();
    if (ch === "<" && command[index + 1] === "<") return fail();
    if (ch === "(" || ch === ")") return fail();
    if (ch === ";" || ch === "\n") {
      pushSegment();
      continue;
    }
    if (ch === "|") {
      pushSegment();
      if (command[index + 1] === "|") index++;
      continue;
    }
    if (ch === ">") {
      // `2>file` 里紧贴 > 的数字是 fd 编号，不是参数。
      if (inWord && /^\d+$/.test(word)) {
        word = "";
        inWord = false;
      } else {
        pushWord();
      }
      let after = command[index + 1];
      if (after === ">" || after === "|") {
        index++;
        after = command[index + 1];
      }
      if (after === "&") {
        let cursor = index + 2;
        let fd = "";
        while (cursor < command.length && /[0-9-]/.test(command[cursor]!)) {
          fd += command[cursor]!;
          cursor++;
        }
        if (fd !== "") {
          index = cursor - 1;
          redirectTarget = false;
          continue;
        }
        index++;
        redirectTarget = true;
        continue;
      }
      redirectTarget = true;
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
      if (command[index + 1] === ">") continue;
      return fail();
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      pushWord();
      continue;
    }
    word += ch;
    inWord = true;
  }
  if (quote !== null) return fail();
  pushSegment();
  return { ok: true, segments, redirects };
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

function nonOptionArgs(args: readonly string[]): string[] {
  const result: string[] = [];
  let afterDoubleDash = false;
  for (const arg of args) {
    if (afterDoubleDash) {
      result.push(arg);
      continue;
    }
    if (arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (arg.startsWith("-") && arg !== "-") continue;
    result.push(arg);
  }
  return result;
}

function sedInPlace(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === "--") break;
    if (arg === "--in-place" || arg.startsWith("--in-place=")) return true;
    if (arg.startsWith("-") && !arg.startsWith("--") && /^-[A-Za-z]*i/.test(arg)) return true;
  }
  return false;
}

function cpDestination(args: readonly string[]): string | null {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--") break;
    if (arg === "-t" || arg === "--target-directory") return args[index + 1] ?? null;
    if (arg.startsWith("--target-directory=")) return arg.slice("--target-directory=".length);
    if (arg.startsWith("-t") && arg.length > 2) return arg.slice(2);
  }
  const paths = nonOptionArgs(args);
  return paths.length >= 2 ? paths[paths.length - 1]! : null;
}

/** 保守识别明显写入 `.cairn/nodes/` 的 Bash 段：重定向、tee、sed -i、cp、mv、rm。 */
export function bashWritesCairnNodes(words: readonly string[], redirectTargets: readonly string[]): boolean {
  if (redirectTargets.some((target) => isCairnNodesPath(target))) return true;
  let index = 0;
  while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index]!)) index++;
  if (index >= words.length) return false;
  const program = programBase(words[index]!);
  const args = words.slice(index + 1);
  if (program === "tee") {
    return nonOptionArgs(args).some((arg) => isCairnNodesPath(arg));
  }
  if (program === "sed") {
    return sedInPlace(args) && args.some((arg) => isCairnNodesPath(arg));
  }
  if (program === "cp") {
    const destination = cpDestination(args);
    return destination !== null && isCairnNodesPath(destination);
  }
  if (program === "mv" || program === "rm") {
    return nonOptionArgs(args).some((arg) => isCairnNodesPath(arg));
  }
  return false;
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
    for (let segmentIndex = 0; segmentIndex < parsed.segments.length; segmentIndex++) {
      const words = parsed.segments[segmentIndex]!;
      if (bashWritesCairnNodes(words, parsed.redirects[segmentIndex] ?? [])) {
        return { kind: "deny", reason: CAIRN_NODES_REASON };
      }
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
    "  Bash: cairn log 段缺非空 --hyp <值> / --hyp=<值> → deny；重定向 / tee / sed -i / cp / mv / rm 明显写到 .cairn/nodes/ → deny；",
    "        解析不确定或非 cairn 命令静默放行。",
    "  Write / Edit / MultiEdit: 路径落在 .cairn/nodes/ 下 → deny；其它路径静默放行。",
    "  安装本 hook 即启用拦截，不读 .cairn/config.json，与 requireHypothesis 开关无关。",
    "  可与旧示例 docs/examples/cairn-check.ts 并列挂在 PreToolUse，配置范例见 docs/USAGE.zh-CN.md §5。",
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
