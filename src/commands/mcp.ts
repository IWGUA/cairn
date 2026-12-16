/** cairn mcp：stdio JSON-RPC MCP server，零运行时依赖。 */

import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import type { IO } from "../cli.ts";
import { beadIdError } from "../model.ts";
import { DATA_DIR, Store } from "../store.ts";
import { VERSION } from "../version.ts";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const STRING_OR_ARRAY = {
  oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
};

const ROOT_PROPERTY = {
  type: "string",
  description: "Must resolve to the project root pinned when this MCP server started. Other projects are rejected.",
};

const BEAD_PROPERTY = {
  type: "string",
  description:
    "Optional beads issue id: starts with a letter or digit, then letters, digits, dots, underscores, hyphens (bd-a1b2, bd-a3f8.1, or repo-prefixed like new_muse_1_3-bmk). Stored on the experiment frontmatter only. Does not call bd, read .beads/, or write evidence.",
};

const TOOLS: ToolDefinition[] = [
  {
    name: "check",
    description: "Check whether a research path was already tried. Returns the same JSON as `cairn check --json`.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        query: { ...STRING_OR_ARRAY, description: "One or more search queries." },
        root: ROOT_PROPERTY,
      },
    },
  },
  {
    name: "log",
    description: "Record one experiment, optionally through a final verdict. Returns `cairn log --json`.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["title"],
      properties: {
        title: { type: "string" },
        verdict: { type: "string", enum: ["support", "refute", "inconclusive", "blocked", "open", "untriaged"] },
        final: { type: "boolean" },
        dir: STRING_OR_ARRAY,
        hyp: STRING_OR_ARRAY,
        of: {
          ...STRING_OR_ARRAY,
          description:
            "Observation this new hypothesis explains (experiment or direction). Use with hyp new:<title>. Sibling explanations, not a --from continuation.",
        },
        from: STRING_OR_ARRAY,
        against: {
          ...STRING_OR_ARRAY,
          description:
            "Experiment this run is compared against. Not a parent and not --from. A comparison cycle is rejected.",
        },
        inspiredBy: {
          ...STRING_OR_ARRAY,
          description:
            "Experiment or finding this run was sparked by. Not a parent and not --from. Does not change the verdict. An inspiration cycle is rejected.",
        },
        continues: {
          ...STRING_OR_ARRAY,
          description:
            "Experiment or finding this run picks up because that line was not finished. Not --from: a parent is the next run grown out of the last one. Does not change the earlier verdict or check's exit code. A continuation cycle is rejected.",
        },
        replicates: {
          ...STRING_OR_ARRAY,
          description:
            "Experiment or finding whose claim this run reproduces. Not a parent, not a comparison, and not what sparked it. Does not change the verdict or check's exit code. A replication cycle is rejected.",
        },
        uses: {
          ...STRING_OR_ARRAY,
          description:
            "Experiment or finding whose result this run used. Not a premise: the other side being superseded does not reopen this run, and check's exit code stays the same. A usage cycle is rejected.",
        },
        reliesOn: {
          ...STRING_OR_ARRAY,
          description:
            "Experiment or finding this run's work rests on still standing. Not a premise and not uses: the other side being superseded does not reopen this run or change check's exit code, but the link says the work should be reread. A reliance cycle is rejected, and the same node cannot be both used and relied on.",
        },
        ran: {
          ...STRING_OR_ARRAY,
          description:
            "One stored execution, 'status@where|pointer'. Status is running, completed, failed or canceled. The seed for that one run is 'status@where|pointer~seed'; omitting it is not seed 0, and it is not the method. The command for that one run is 'status@where|pointer~~command'; omitting it is not an empty command, and it is not the method. The output directory for that one run is 'status@where|pointer~~~directory'; omitting it is not an empty directory, and it is not an artifact. A run whose numbers do not count is 'status#reason@where|pointer': that one run only, not a poisoned measurement, and it does not change the verdict or check's exit code. Records only: starts nothing.",
        },
        artifact: {
          ...STRING_OR_ARRAY,
          description:
            "One produced file, 'label|pointer'. Not evidence and not a run: a pointer only, and it does not change the verdict or check's exit code.",
        },
        hits: STRING_OR_ARRAY,
        yields: STRING_OR_ARRAY,
        assumes: STRING_OR_ARRAY,
        conditions: STRING_OR_ARRAY,
        evidence: STRING_OR_ARRAY,
        method: { type: "string" },
        result: { type: "string" },
        exit: {
          type: "string",
          description:
            "One sentence: what would close this experiment. Not a verdict and not a status. Does not change check's exit code.",
        },
        scope: {
          type: "string",
          description:
            "One sentence: where this result applies. Not a condition axis and not a verdict. Leaving it empty is not a claim that it applies everywhere. Does not change check's exit code.",
        },
        confidence: {
          type: "string",
          enum: ["low", "medium", "high"],
          description:
            "How strongly this result is held. Not a verdict. Omitting it is not medium, and it does not change check's exit code. Findings still default to medium; this field is only the experiment.",
        },
        commit: { type: "string" },
        date: { type: "string" },
        id: { type: "string" },
        alias: STRING_OR_ARRAY,
        body: { type: "string" },
        reopen: {
          type: "string",
          description:
            "One sentence naming when a final refute may be retried. Only valid with verdict refute and final. Does not change check's exit code.",
        },
        bead: BEAD_PROPERTY,
        root: ROOT_PROPERTY,
      },
    },
  },
  {
    name: "verdict",
    description: "Set a verdict on an existing open experiment. Returns `cairn verdict --json`.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id", "verdict"],
      properties: {
        id: { type: "string" },
        verdict: { type: "string", enum: ["support", "refute", "inconclusive", "blocked", "open", "untriaged"] },
        final: { type: "boolean" },
        hits: STRING_OR_ARRAY,
        yields: STRING_OR_ARRAY,
        assumes: STRING_OR_ARRAY,
        conditions: STRING_OR_ARRAY,
        evidence: STRING_OR_ARRAY,
        method: { type: "string" },
        result: { type: "string" },
        commit: { type: "string" },
        body: { type: "string" },
        reopen: {
          type: "string",
          description:
            "One sentence naming when a final refute may be retried. Only valid with verdict refute and final. Does not change check's exit code.",
        },
        bead: BEAD_PROPERTY,
        force: { type: "boolean" },
        root: ROOT_PROPERTY,
      },
    },
  },
  {
    name: "frontier",
    description: "Show current blockers, in-progress experiments, reopenable items and stale premises.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        conditions: STRING_OR_ARRAY,
        root: ROOT_PROPERTY,
      },
    },
  },
  {
    name: "why",
    description: "Explain one node: evidence, premises, blockers and reopen signals.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["node"],
      properties: {
        node: { type: "string" },
        root: ROOT_PROPERTY,
      },
    },
  },
  {
    name: "brief",
    description: "Return the compact frontier summary for a new session or agent.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 50 },
        root: ROOT_PROPERTY,
      },
    },
  },
];

function cliPath(): string {
  return join(import.meta.dir, "..", "cli.ts");
}

/**
 * 编译成单文件二进制后没有 src/cli.ts：import.meta.dir 指向 Bun 虚拟文件系统
 * （Linux 实测为 /$bunfs/root），此时应直接重入二进制自身，而不是再拼脚本路径。
 * 用源文件是否存在判断，避免依赖平台相关的虚拟路径前缀。
 */
function isCompiledBinary(): boolean {
  return !existsSync(cliPath());
}

function addList(args: string[], flag: string, value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string") args.push(flag, item);
    }
  } else if (typeof value === "string") {
    args.push(flag, value);
  }
}

function addString(args: string[], flag: string, value: unknown): void {
  if (typeof value === "string") args.push(flag, value);
}

function addBoolean(args: string[], flag: string, value: unknown): void {
  if (value === true) args.push(flag);
}

/** 合法 bead 才传给 CLI。非法值由 beadRejection 提前拒绝，不会走到这里。 */
function addBead(args: string[], input: Record<string, unknown>): void {
  if (typeof input.bead === "string" && beadIdError(input.bead) === null) {
    args.push("--bead", input.bead.trim());
  }
}

function canonicalRoot(path: string): string {
  const absolute = resolve(path);
  const project = basename(absolute) === DATA_DIR ? dirname(absolute) : absolute;
  try {
    return realpathSync(project);
  } catch {
    return project;
  }
}

function pinnedProjectRoot(defaultRoot?: string): string | null {
  const resolved = Store.resolveProjectRoot(defaultRoot);
  if (!resolved) return null;
  if (!existsSync(join(resolved, DATA_DIR, "config.json"))) return null;
  return canonicalRoot(resolved);
}

function requestedRoot(input: Record<string, unknown>, pinned: string): string | null {
  if (typeof input.root !== "string" || !input.root.trim()) return pinned;
  const resolved = Store.resolveProjectRoot(input.root);
  if (!resolved) return null;
  return canonicalRoot(resolved) === pinned ? pinned : null;
}

function toolArgs(name: string, input: Record<string, unknown>, root: string): string[] {
  const args: string[] = ["--root", root];

  switch (name) {
    case "check": {
      const query = input.query;
      if (Array.isArray(query)) {
        for (const item of query) if (typeof item === "string") args.push(item);
      } else if (typeof query === "string") {
        args.push(query);
      }
      args.unshift("check");
      break;
    }
    case "log": {
      args.push("log", String(input.title ?? ""));
      addString(args, "--verdict", input.verdict);
      addBoolean(args, "--final", input.final);
      for (const flag of ["dir", "hyp", "of", "from", "against", "hits", "yields", "assumes", "conditions", "evidence", "alias"]) {
        addList(args, `--${flag}`, input[flag]);
      }
      addList(args, "--inspired-by", input.inspiredBy);
      addList(args, "--continues", input.continues);
      addList(args, "--replicates", input.replicates);
      addList(args, "--uses", input.uses);
      addList(args, "--relies-on", input.reliesOn);
      addList(args, "--ran", input.ran);
      addList(args, "--artifact", input.artifact);
      for (const flag of ["method", "result", "commit", "date", "id", "body", "reopen", "exit", "scope", "confidence"]) {
        addString(args, `--${flag}`, input[flag]);
      }
      addBead(args, input);
      break;
    }
    case "verdict": {
      args.push("verdict", String(input.id ?? ""), String(input.verdict ?? ""));
      addBoolean(args, "--final", input.final);
      for (const flag of ["hits", "yields", "assumes", "conditions", "evidence"]) {
        addList(args, `--${flag}`, input[flag]);
      }
      for (const flag of ["method", "result", "commit", "body", "reopen"]) addString(args, `--${flag}`, input[flag]);
      addBead(args, input);
      addBoolean(args, "--force", input.force);
      break;
    }
    case "frontier": {
      args.push("frontier");
      addList(args, "--conditions", input.conditions);
      break;
    }
    case "why": {
      args.push("why", String(input.node ?? ""));
      break;
    }
    case "brief": {
      args.push("brief");
      if (typeof input.limit === "number") args.push("--limit", String(input.limit));
      break;
    }
    default:
      break;
  }
  args.push("--json");
  return args;
}

function runCli(args: string[], cwd: string): { code: number; stdout: string; stderr: string } {
  const cmd = isCompiledBinary()
    ? [process.execPath, ...args]
    : [process.execPath, cliPath(), ...args];
  const proc = Bun.spawnSync({
    cmd,
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: proc.exitCode ?? 1,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

/** log 与 verdict 的 bead 与 CLI `--bead` 同一规则。非法 id 拒绝且不调用命令。其它工具忽略该字段。 */
function beadRejection(name: string, input: Record<string, unknown>): string | null {
  if (!Object.hasOwn(input, "bead")) return null;
  if (name !== "log" && name !== "verdict") return null;
  const value = input.bead;
  if (typeof value !== "string") return "bead id 必须是字符串";
  return beadIdError(value);
}

function beadToolError(message: string): Record<string, unknown> {
  const structured = {
    ok: false,
    error: {
      code: "bad-bead",
      message,
    },
  };
  return {
    content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
    structuredContent: structured,
    isError: true,
  };
}

function toolResult(name: string, input: Record<string, unknown>, root: string): Record<string, unknown> {
  const rejected = beadRejection(name, input);
  if (rejected) return beadToolError(rejected);
  const args = toolArgs(name, input, root);
  const result = runCli(args, root);
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    parsed = undefined;
  }
  const structured = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {
    ok: false,
    command: name,
    exitCode: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
  };
  const isError = result.code === 1;
  return {
    content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
    structuredContent: structured,
    ...(isError ? { isError: true } : {}),
  };
}

function response(id: JsonRpcRequest["id"], result: unknown): string {
  return JSON.stringify({ jsonrpc: "2.0", id: id ?? null, result });
}

function errorResponse(id: JsonRpcRequest["id"], code: number, message: string): string {
  return JSON.stringify({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
}

async function handle(request: JsonRpcRequest, io: IO, pinnedRoot: string | null): Promise<void> {
  const method = request.method;
  if (!method) {
    io.out(errorResponse(request.id, -32600, "Invalid Request"));
    return;
  }
  if (method === "initialize") {
    const requested = request.params?.protocolVersion;
    io.out(
      response(request.id, {
        protocolVersion: typeof requested === "string" ? requested : "2024-11-05",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "cairn", version: VERSION },
      }),
    );
    return;
  }
  if (method === "notifications/initialized" || method === "notifications/cancelled") return;
  if (method === "ping") {
    io.out(response(request.id, {}));
    return;
  }
  if (method === "tools/list") {
    io.out(response(request.id, { tools: TOOLS }));
    return;
  }
  if (method === "tools/call") {
    const name = request.params?.name;
    const input = request.params?.arguments;
    if (typeof name !== "string" || !TOOLS.some((tool) => tool.name === name)) {
      io.out(errorResponse(request.id, -32602, `Unknown tool: ${String(name)}`));
      return;
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      io.out(errorResponse(request.id, -32602, "Tool arguments must be an object"));
      return;
    }
    if (!pinnedRoot) {
      io.out(errorResponse(request.id, -32000, "cairn MCP is not pinned to a project .cairn/; start it with --root <project>"));
      return;
    }
    const root = requestedRoot(input as Record<string, unknown>, pinnedRoot);
    if (!root) {
      io.out(errorResponse(request.id, -32602, "root must be the project pinned when this MCP server started"));
      return;
    }
    io.out(response(request.id, toolResult(name, input as Record<string, unknown>, root)));
    return;
  }
  io.out(errorResponse(request.id, -32601, `Method not found: ${method}`));
}

export async function cmdMcp(io: IO, defaultRoot?: string): Promise<number> {
  const pinnedRoot = pinnedProjectRoot(defaultRoot);
  if (!pinnedRoot) {
    io.err("cairn mcp: 未钉住项目根。在项目根启动，或使用 --root <项目根>。不跨项目向上查找。");
    return 1;
  }
  const decoder = new TextDecoder();
  let buffer = "";
  const processLine = async (line: string) => {
    const text = line.trim();
    if (!text) return;
    let request: JsonRpcRequest;
    try {
      request = JSON.parse(text) as JsonRpcRequest;
    } catch {
      io.out(errorResponse(null, -32700, "Parse error"));
      return;
    }
    await handle(request, io, pinnedRoot);
  };

  for await (const chunk of Bun.stdin.stream()) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      await processLine(line);
      newline = buffer.indexOf("\n");
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) await processLine(buffer);
  return 0;
}
