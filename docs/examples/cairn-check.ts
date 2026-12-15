#!/usr/bin/env bun
/**
 * Claude Code PreToolUse 适配器：把 `cairn check` 的退出码翻译成 Claude Code 的决定。
 *
 * 这是个示例脚本：复制到目标项目的 `.claude/hooks/cairn-check.ts` 后使用，不要装进全局设置。
 * `.claude/settings.json` 里这样挂（见同目录 claude-code-check-hook.settings.json）：
 *
 *   "command": "bun \"${CLAUDE_PROJECT_DIR}/.claude/hooks/cairn-check.ts\" cairn check"
 *
 * 命令尾部的 `cairn check` 是要执行的查重命令（脚本在它后面追加 --json 与关键词）；
 * 把它换成 cairn 二进制的完整路径即可绕开 hook 环境里可能的 PATH 问题。
 *
 * 协议：stdin 读 hook 的 JSON 输入，stdout 只打印一个 JSON 对象（或什么都不打印），自身恒 exit 0。
 * Claude Code 只把 hook 退出码 2 当拦截，其它码一律放行，所以 cairn 的 3/4/1 不能原样透传，
 * 必须在这里翻译成 permissionDecision / additionalContext。
 *
 * 映射（cairn check 退出码 -> PreToolUse 决定）：
 *   0  无定案否定 -> 不拦，注入一行 additionalContext（带已判读覆盖率；无命中不等于没走过）
 *   3  命中定案否定 -> deny（仅当强字段 id/title/alias 命中；正文/混合命中降级为提示，避免误拦）
 *   4  只有可重开的否定 -> 不拦，注入 additionalContext 说明变了什么
 *   1  查重没跑成 -> 不拦，注入 additionalContext。未初始化、空图、cairn 不在 PATH、图损坏
 *      都归这类：本次没有查重不等于这条路没走过；不转发 cairn 的人类可读输出（它的文案里
 *      会叫你先建图），是否建图由人决定，hook 不自动初始化图谱。
 *
 * 范围：只对实验类路径触发（见 EXPERIMENT_PATH，用户按自己项目改），查询词取文件名主干
 * 按 -_. 与空白拆分。这是安全网，不替代 agent 动手前自己跑 `cairn check "<路线实词>"`。
 * 编辑 `.cairn/` 内的文件直接跳过（给图谱记账的编辑不该被自己的查重拦住）。
 */

export interface CheckHit {
  id: string;
  title: string;
  role?: string;
  deadEnd?: boolean;
  reopenable?: boolean;
  field?: string;
  signals?: {
    resolvedBlockers?: Array<{ id: string; title?: string; by?: string[] }>;
    stalePremises?: Array<{ id: string; title?: string; supersededBy?: string[] }>;
    conditionDiffs?: Array<{ axis: string; expected: string; actual?: string; status?: string }>;
    poisonedEvidence?: { id: string; reason?: string; poisonScope?: string } | null;
  };
}

export interface CairnCheckResult {
  /** cairn check 的退出码（0 / 3 / 4 / 1，spawn 失败时为 127）。 */
  exitCode: number;
  /** 查重没跑成时的错误码，如 not-initialized / empty-graph / cairn-not-found。 */
  errorCode?: string;
  hits: CheckHit[];
  /** 已判读覆盖率百分比（exit 0 时来自 graph.coverage.percent）。 */
  coveragePercent?: number;
}

export type HookDecision =
  | { kind: "silent" }
  | { kind: "context"; text: string }
  | { kind: "deny"; reason: string };

/** 只对这类路径触发查重（按自己项目改）。 */
export const EXPERIMENT_PATH = /(^|\/)(experiments?|runs?|scripts)(\/|$)/i;

/** 强字段：命中落在这些字段的定案否定才硬拦；body/mixed 只提示，避免单个泛词误拦。 */
const STRONG_FIELDS = new Set(["id", "title", "alias"]);

export function isExperimentPath(filePath: string): boolean {
  return EXPERIMENT_PATH.test(filePath.replace(/\\/g, "/"));
}

/** 文件名主干拆成查询词：`experiments/关闭-sourcemap.ts` -> ["关闭", "sourcemap"]。 */
export function queryTermsFromPath(filePath: string): string[] {
  const base = filePath.replace(/\\/g, "/").split("/").pop() ?? "";
  const stem = base.replace(/\.[^/.]+$/, "");
  return stem.split(/[-_.\s]+/u).filter(Boolean);
}

function reopenReason(hit: CheckHit): string {
  const signals = hit.signals;
  const parts: string[] = [];
  for (const blocker of signals?.resolvedBlockers ?? []) {
    parts.push(`卡点 ${blocker.id} 已解`);
  }
  for (const premise of signals?.stalePremises ?? []) {
    const by = premise.supersededBy?.length ? `（被 ${premise.supersededBy.join(", ")} 推翻）` : "已被推翻";
    parts.push(`前提 ${premise.id} ${by}`);
  }
  for (const diff of signals?.conditionDiffs ?? []) {
    if (diff.status === "differs") {
      parts.push(`条件 ${diff.axis} 已变（记录 ${diff.expected || "∅"}，当前 ${diff.actual ?? "∅"}）`);
    }
  }
  const poison = signals?.poisonedEvidence;
  if (poison) {
    const where = poison.poisonScope ? `，测量范围: ${poison.poisonScope}` : "";
    parts.push(`测量不可信${poison.reason ? `（${poison.reason}）` : ""}${where}，来自 ${poison.id}`);
  }
  return parts.length > 0 ? parts.join("；") : "带重开信号";
}

function hitLabel(hit: CheckHit): string {
  return `${hit.id}「${hit.title}」`;
}

/** cairn 的退出码/结果 -> PreToolUse 决定。纯函数，行为用 test/hook-example.test.ts 覆盖。 */
export function decide(result: CairnCheckResult): HookDecision {
  if (result.exitCode === 3) {
    const hard = result.hits.filter((hit) => hit.deadEnd && !hit.reopenable);
    const strong = hard.filter((hit) => STRONG_FIELDS.has(hit.field ?? ""));
    if (strong.length > 0) {
      const first = strong[0]!;
      return {
        kind: "deny",
        reason:
          `cairn check exit 3（命中定案否定）: ${strong.map(hitLabel).join("、")}。` +
          `先运行 cairn why ${first.id} 看证据、前提与生效条件；` +
          `没有用户明确要求，不要换个说法或换文件名绕过重试。`,
      };
    }
    if (hard.length === 0) {
      // exit 3 却没有硬定案否定：不把空命中写进上下文，按查重没跑成放行。
      return decide({ ...result, exitCode: 1, errorCode: "check-failed" });
    }
    return {
      kind: "context",
      text:
        `cairn check exit 3，但定案否定只在正文/混合字段命中（${hard.map(hitLabel).join("、")}），未硬拦。` +
        `先运行 cairn why ${hard[0]!.id} 核对是否相关，再决定是否继续。`,
    };
  }

  if (result.exitCode === 4) {
    const reopenable = result.hits.filter((hit) => hit.deadEnd && hit.reopenable);
    const detail =
      reopenable.length > 0
        ? reopenable.map((hit) => `${hitLabel(hit)}（${reopenReason(hit)}）`).join("；")
        : "图内有可重开的定案否定";
    return {
      kind: "context",
      text:
        `cairn check exit 4：${detail}。这是可重开的否定，不拦截本次编辑；` +
        `动手前先 cairn why 确认卡点/前提/条件变了什么，再决定是否沿这条路做。`,
    };
  }

  if (result.exitCode === 0) {
    const coverage =
      result.coveragePercent !== undefined ? `，已判读覆盖率 ${result.coveragePercent}%` : "";
    return {
      kind: "context",
      text:
        `cairn check exit 0：图内没有定案否定${coverage}。` +
        `无命中不等于没走过，仍需查日志、笔记与提交历史，不要把它当成没人走过的路。`,
    };
  }

  // exit 1 / 127 / 其它：查重没跑成。放行并说明，绝不把「没跑成」说成「没走过」。
  const notTried = "本次没有查重，这不等于这条路没走过，继续前照常查日志、笔记与提交历史。";
  switch (result.errorCode) {
    case "not-initialized":
      return {
        kind: "context",
        text: `cairn check 无法运行：本项目没有 .cairn/，${notTried}是否建图由你和用户决定，hook 不自动初始化图谱。`,
      };
    case "empty-graph":
      return {
        kind: "context",
        text: `cairn check 无法运行：图内还没有实验节点，查重没有依据。${notTried}先用 cairn log 记录已有实验、或运行 cairn doctor 排查；hook 不自动初始化图谱。`,
      };
    case "cairn-not-found":
      return {
        kind: "context",
        text: `cairn check 无法运行：找不到 cairn 命令（不在 PATH）。${notTried}先确认已安装 cairn（如 bun link），或把 settings.json 里的 cairn 换成完整路径。`,
      };
    default:
      return {
        kind: "context",
        text: `cairn check 无法运行（exit ${result.exitCode}${result.errorCode ? `，${result.errorCode}` : ""}）。${notTried}先运行 cairn doctor 排查图谱问题；hook 不自动初始化图谱。`,
      };
  }
}

/** 决定 -> stdout 的单个 JSON 对象（silent 返回 null）。恒 exit 0 靠 main 的"什么都不做"。 */
export function render(decision: HookDecision): string | null {
  if (decision.kind === "silent") return null;
  const hookSpecificOutput: Record<string, unknown> = {
    hookEventName: "PreToolUse",
  };
  if (decision.kind === "deny") {
    hookSpecificOutput.permissionDecision = "deny";
    hookSpecificOutput.permissionDecisionReason = decision.reason;
  } else {
    hookSpecificOutput.additionalContext = decision.text;
  }
  return JSON.stringify({ hookSpecificOutput });
}

export interface HookInput {
  filePath: string;
  cwd?: string;
}

/** stdin 的 JSON 输入 -> filePath/cwd。解析失败或缺字段返回 null（调用方静默放行）。 */
export function parseHookInput(text: string): HookInput | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const record = data as Record<string, unknown>;
  const toolInput = record.tool_input as Record<string, unknown> | undefined;
  const filePath = toolInput?.file_path ?? toolInput?.notebook_path;
  if (typeof filePath !== "string" || filePath === "") return null;
  return {
    filePath,
    cwd: typeof record.cwd === "string" && record.cwd !== "" ? record.cwd : undefined,
  };
}

/**
 * 跑查重命令（baseArgs 是 settings 里传进来的，如 ["cairn", "check"]；
 * 在后面追加 --json 与查询词），解析其 JSON 输出并归一成 CairnCheckResult。
 * 不写死 --root：以 hook 输入的 cwd 作 spawn cwd，让 cairn 按自己的规则解析项目根，
 * 与 agent 在 shell 里跑的结果一致。
 */
export async function runCairnCheck(
  baseArgs: readonly string[],
  terms: readonly string[],
  cwd: string,
): Promise<CairnCheckResult> {
  let proc: ReturnType<typeof Bun.spawnSync>;
  try {
    proc = Bun.spawnSync([...baseArgs, "--json", ...terms], {
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch {
    return { exitCode: 127, errorCode: "cairn-not-found", hits: [] };
  }
  const exitCode = proc.exitCode ?? 1;
  const stdout = proc.stdout?.toString() ?? "";
  let data: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (typeof parsed === "object" && parsed !== null) data = parsed as Record<string, unknown>;
  } catch {
    data = null;
  }
  if (data === null) {
    // 没拿到 JSON 多半是命令不存在（shell 127）或崩溃；都归「没跑成」放行处理。
    return {
      exitCode,
      errorCode: exitCode === 127 ? "cairn-not-found" : "check-failed",
      hits: [],
    };
  }
  const errorObj = data.error as Record<string, unknown> | undefined;
  const graph = data.graph as Record<string, unknown> | undefined;
  const coverage = graph?.coverage as Record<string, unknown> | undefined;
  return {
    exitCode: typeof data.exitCode === "number" ? data.exitCode : exitCode,
    errorCode:
      data.ok === false && typeof errorObj?.code === "string" ? errorObj.code : undefined,
    hits: Array.isArray(data.hits) ? (data.hits as CheckHit[]) : [],
    coveragePercent: typeof coverage?.percent === "number" ? coverage.percent : undefined,
  };
}

async function main(): Promise<void> {
  const input = parseHookInput(await Bun.stdin.text());
  if (!input) return;
  const normalized = input.filePath.replace(/\\/g, "/");
  // 给图谱记账的编辑、非实验路径：静默跳过（不查重、不出声）。
  if (normalized.includes("/.cairn/") || normalized.startsWith(".cairn/")) return;
  if (!isExperimentPath(input.filePath)) return;
  const terms = queryTermsFromPath(input.filePath);
  if (terms.length === 0) return;

  const passed = Bun.argv.slice(2);
  const baseArgs = passed.length >= 2 ? passed : ["cairn", "check"];
  const cwd = input.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const output = render(decide(await runCairnCheck(baseArgs, terms, cwd)));
  if (output) console.log(output);
}

if (import.meta.main) {
  // hook 侧恒 exit 0：放行/拦截只用 stdout 的 JSON 决定，不靠退出码。
  await main().catch(() => undefined);
}
