import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, test } from "bun:test";

import {
  decide,
  isExperimentPath,
  parseHookInput,
  queryTermsFromPath,
  render,
  runCairnCheck,
  type HookDecision,
} from "../docs/examples/cairn-check.ts";
import { FIXTURE, tempDir } from "./helpers.ts";

const HOOK = join(import.meta.dir, "../docs/examples/cairn-check.ts");
const SETTINGS = join(import.meta.dir, "../docs/examples/claude-code-check-hook.settings.json");
const CLI = join(import.meta.dir, "../src/cli.ts");

function hookInput(filePath: string, cwd?: string): string {
  return JSON.stringify({
    hook_event_name: "PreToolUse",
    cwd,
    tool_name: "Write",
    tool_input: { file_path: filePath, content: "placeholder" },
  });
}

function runHook(stdin: string, cwd: string, extraArgs: string[] = []) {
  const proc = Bun.spawnSync({
    cmd: [process.execPath, HOOK, process.execPath, CLI, "check", ...extraArgs],
    cwd,
    env: { ...process.env, NO_COLOR: "1" },
    stdin: new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: proc.exitCode ?? -1,
    out: proc.stdout.toString().trim(),
    err: proc.stderr.toString(),
  };
}

interface HookOutput {
  hookSpecificOutput: {
    hookEventName: string;
    permissionDecision?: string;
    permissionDecisionReason?: string;
    additionalContext?: string;
  };
}

function outputOf(result: ReturnType<typeof runHook>): HookOutput {
  expect(result.code, result.err).toBe(0);
  expect(result.err).toBe("");
  const parsed: unknown = JSON.parse(result.out);
  expect(parsed).toEqual({
    hookSpecificOutput: expect.objectContaining({ hookEventName: "PreToolUse" }),
  });
  return parsed as HookOutput;
}

function contextOf(decision: HookDecision): string {
  expect(decision.kind).toBe("context");
  if (decision.kind !== "context") throw new Error("expected context");
  return decision.text;
}

describe("Claude Code hook 示例", () => {
  test("settings.json 可解析，命中 Edit|Write，命令含 cairn check", () => {
    const settings = JSON.parse(readFileSync(SETTINGS, "utf8")) as {
      hooks: { PreToolUse: Array<{ matcher: string; hooks: Array<{ command: string }> }> };
    };
    const entry = settings.hooks.PreToolUse[0]!;
    expect(entry.matcher).toContain("Edit");
    expect(entry.matcher).toContain("Write");
    expect(entry.hooks[0]!.command).toContain("cairn check");
  });

  test("文件名拆词，只对实验路径触发", () => {
    expect(queryTermsFromPath("experiments/关闭-sourcemap.ts")).toEqual(["关闭", "sourcemap"]);
    expect(queryTermsFromPath("runs/timeout_15.minutes.json")).toEqual(["timeout", "15", "minutes"]);
    expect(isExperimentPath("experiments/a.ts")).toBe(true);
    expect(isExperimentPath("src/cli.ts")).toBe(false);
    expect(parseHookInput("{not json")).toBeNull();
    expect(parseHookInput(hookInput("experiments/a.ts", "/tmp"))).toEqual({
      filePath: "experiments/a.ts",
      cwd: "/tmp",
    });
  });

  test("exit 3 强字段拦截，正文命中只提示", () => {
    const denied = decide({
      exitCode: 3,
      hits: [{ id: "exp-1", title: "关闭 sourcemap", deadEnd: true, field: "title" }],
    });
    expect(denied.kind).toBe("deny");
    if (denied.kind !== "deny") return;
    expect(denied.reason).toContain("exp-1");
    expect(denied.reason).toContain("cairn why exp-1");
    expect(denied.reason).not.toContain("cairn init");

    const weak = decide({
      exitCode: 3,
      hits: [{ id: "exp-2", title: "正文命中", deadEnd: true, field: "body" }],
    });
    expect(weak.kind).toBe("context");
    expect(contextOf(weak)).toContain("未硬拦");
  });

  test("exit 4 与 exit 0 不拦截，exit 1 放行且不叫建图", () => {
    const reopen = decide({
      exitCode: 4,
      hits: [
        {
          id: "exp-3",
          title: "超时复测",
          deadEnd: true,
          reopenable: true,
          field: "alias",
          signals: {
            stalePremises: [{ id: "fnd-old", supersededBy: ["fnd-new"] }],
            conditionDiffs: [{ axis: "timeout", expected: "8", actual: "15", status: "differs" }],
          },
        },
      ],
    });
    const reopenText = contextOf(reopen);
    expect(reopenText).toContain("exit 4");
    expect(reopenText).toContain("fnd-old");
    expect(reopenText).toContain("timeout");

    const clear = decide({ exitCode: 0, hits: [], coveragePercent: 87.5 });
    expect(contextOf(clear)).toContain("不等于没走过");
    expect(contextOf(clear)).toContain("87.5%");

    for (const errorCode of ["not-initialized", "empty-graph", "cairn-not-found"] as const) {
      const text = contextOf(decide({ exitCode: 1, errorCode, hits: [] }));
      expect(text).toContain("不等于这条路没走过");
      expect(text).not.toContain("cairn init");
    }
    expect(contextOf(decide({ exitCode: 1, errorCode: "not-initialized", hits: [] }))).toContain(
      "不自动初始化图谱",
    );
  });

  test("渲染出单个 JSON 对象，静默时为空", () => {
    const denied = render({
      kind: "deny",
      reason: "blocked",
    });
    expect(JSON.parse(denied ?? "")).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "blocked",
      },
    });
    expect(render({ kind: "silent" })).toBeNull();
  });

  test("真实 CLI：定案否定 deny，可重开与无命中放行，未初始化不叫建图", async () => {
    const denied = outputOf(
      runHook(hookInput("experiments/关闭-sourcemap.ts", FIXTURE), FIXTURE, ["--root", FIXTURE]),
    );
    expect(denied.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(denied.hookSpecificOutput.permissionDecisionReason).toContain("exp-261206-02");
    expect(denied.hookSpecificOutput.permissionDecisionReason).not.toContain("cairn init");

    const reopen = outputOf(
      runHook(hookInput("experiments/超时-15-分钟.md", FIXTURE), FIXTURE, ["--root", FIXTURE]),
    );
    expect(reopen.hookSpecificOutput.permissionDecision).toBeUndefined();
    expect(reopen.hookSpecificOutput.additionalContext).toContain("exit 4");
    expect(reopen.hookSpecificOutput.additionalContext).toContain("exp-261205-02");

    const clear = outputOf(
      runHook(hookInput("experiments/kubernetes-调度.ts", FIXTURE), FIXTURE, ["--root", FIXTURE]),
    );
    expect(clear.hookSpecificOutput.additionalContext).toContain("exit 0");
    expect(clear.hookSpecificOutput.additionalContext).toContain("不等于没走过");
    expect(clear.hookSpecificOutput.additionalContext).not.toContain("新路");

    const empty = tempDir("cairn-hook-empty-");
    try {
      const missing = outputOf(runHook(hookInput("experiments/foo.ts", empty.root), empty.root));
      expect(missing.hookSpecificOutput.permissionDecision).toBeUndefined();
      expect(missing.hookSpecificOutput.additionalContext).toContain("不等于这条路没走过");
      expect(missing.hookSpecificOutput.additionalContext).not.toContain("cairn init");
    } finally {
      empty.cleanup();
    }

    expect(runHook(hookInput("src/cli.ts", FIXTURE), FIXTURE).out).toBe("");
    expect(runHook(hookInput(".cairn/nodes/exp.md", FIXTURE), FIXTURE).out).toBe("");
  });

  test("查重命令不在 PATH 时放行，且不叫建图", async () => {
    const missing = await runCairnCheck(["cairn-does-not-exist"], ["foo"], FIXTURE);
    expect(missing.exitCode).not.toBe(0);
    const text = contextOf(decide(missing));
    expect(text).toContain("不等于这条路没走过");
    expect(text).not.toContain("cairn init");
  });
});
