import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  CAIRN_NODES_REASON,
  HOOK_SETTINGS,
  LOG_HYP_REASON,
  evaluatePreToolUse,
  isCairnNodesPath,
  main,
  parseShellCommand,
  type IO,
} from "../src/hook-cli.ts";
import { CLI, runInProcess, tempDir } from "./helpers.ts";

const HOOK_CLI = join(import.meta.dir, "../src/hook-cli.ts");

async function runHook(args: string[], stdin?: string): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: IO = {
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  };
  const code = await main(args, io, stdin);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function bashPayload(command: string): string {
  return JSON.stringify({
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command },
  });
}

function editPayload(toolName: string, filePath: string): string {
  return JSON.stringify({
    hook_event_name: "PreToolUse",
    tool_name: toolName,
    tool_input: { file_path: filePath },
  });
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

describe("cairn-hook pre-tool-use", () => {
  test("cairn log 带非空 --hyp 放行；缺 --hyp 或空值 deny", async () => {
    for (const command of [
      'cairn log "x" --hyp hyp-1',
      'cairn log "x" --hyp=new:x',
      'cairn log "x" --hyp "new:新解释"',
      "/usr/local/bin/cairn log x --hyp hyp-1",
      "FOO=bar cairn log x --hyp hyp-1",
      "cairn --root /tmp/proj log x --hyp hyp-1",
      "cairn --root=/tmp/proj --json log x --hyp=hyp-1",
      "cairn log --help",
      'echo ok && cairn log "x" --hyp new:y',
    ]) {
      const result = await runHook(["pre-tool-use"], bashPayload(command));
      expect(result.code, command).toBe(0);
      expect(result.out, command).toBe("");
      expect(result.err, command).toBe("");
    }

    for (const command of [
      'cairn log "x"',
      "cairn log x --hyp ''",
      'cairn log x --hyp ""',
      "cairn log x --hyp=",
      'cairn log x --hyp "   "',
      "cairn log x --hyp",
      "cairn log x --hyp --verdict open",
      "cairn --root /tmp/proj log x",
      "cairn --json log x",
      "/usr/local/bin/cairn log x",
      "cairn.exe log x",
      "FOO=bar cairn log x",
      'echo ok && cairn log "x"',
      'cairn log "x"; echo done',
      "cairn log x | tee out.log",
      "cairn log x || true",
      "cairn log x\ncairn log y --hyp hyp-1",
      "cairn log 'x --hyp y'",
    ]) {
      const result = await runHook(["pre-tool-use"], bashPayload(command));
      expect(result.code, command).toBe(0);
      expect(result.err, command).toBe("");
      const parsed = JSON.parse(result.out) as {
        hookSpecificOutput: {
          hookEventName: string;
          permissionDecision: string;
          permissionDecisionReason: string;
        };
      };
      expect(parsed.hookSpecificOutput.hookEventName, command).toBe("PreToolUse");
      expect(parsed.hookSpecificOutput.permissionDecision, command).toBe("deny");
      expect(parsed.hookSpecificOutput.permissionDecisionReason, command).toBe(LOG_HYP_REASON);
      expect(parsed.hookSpecificOutput.permissionDecisionReason).toContain("cairn hyp");
      expect(parsed.hookSpecificOutput.permissionDecisionReason).toContain("cairn log");
      expect(parsed.hookSpecificOutput.permissionDecisionReason).toContain("--hyp new:<标题>");
      expect(parsed.hookSpecificOutput.permissionDecisionReason).toContain("docs/USAGE.zh-CN.md");
    }
  });

  test("解析不确定、非 cairn 命令、引号里的分隔符都静默放行", async () => {
    for (const command of [
      "echo hello",
      'cairn check "x"',
      'cairn log $(echo x)',
      "cairn log `echo x`",
      'echo "a; cairn log x"',
      "cairn log '标题' --hyp 'new:y'",
      "cat <<EOF\ncairn log x\nEOF",
      "cairn log x &",
      "cairn log \"未闭合",
      "$CAIRN log x",
      "sh -c 'cairn log x'",
    ]) {
      const result = await runHook(["pre-tool-use"], bashPayload(command));
      expect(result.code, command).toBe(0);
      expect(result.out, command).toBe("");
    }

    const parsed = parseShellCommand('cairn log "标题; 不是分隔符" --hyp new:x');
    expect(parsed.ok).toBe(true);
    expect(parsed.segments).toHaveLength(1);
    expect(parsed.segments[0]).toEqual(["cairn", "log", "标题; 不是分隔符", "--hyp", "new:x"]);
    expect(parseShellCommand("cairn log $(x)").ok).toBe(false);
  });

  test("Bash 里明显写 .cairn/nodes 被拒；读、写别处、引号里的字面量放行", async () => {
    for (const command of [
      "echo hi > .cairn/nodes/exp-1.md",
      "echo hi >> .cairn/nodes/exp-1.md",
      "echo hi >.cairn/nodes/exp-1.md",
      "echo hi 2>.cairn/nodes/exp-1.md",
      "echo hi &> .cairn/nodes/exp-1.md",
      "cat foo | tee .cairn/nodes/exp-1.md",
      "tee -a .cairn/nodes/exp-1.md",
      "sed -i 's/a/b/' .cairn/nodes/exp-1.md",
      "sed -i.bak 's/a/b/' .cairn/nodes/exp-1.md",
      "sed --in-place=.bak 's/a/b/' .cairn/nodes/exp-1.md",
      "cp /tmp/new.md .cairn/nodes/exp-1.md",
      "cp -t .cairn/nodes /tmp/new.md",
      "mv /tmp/new.md .cairn/nodes/exp-1.md",
      "mv .cairn/nodes/exp-1.md /tmp/out.md",
      "rm -f .cairn/nodes/exp-1.md",
      "cd /tmp && echo hi > /proj/.cairn/nodes/exp-1.md",
      "echo hi > ./.cairn/nodes/exp-1.md",
      "echo hi > proj/../.cairn/nodes/exp-1.md",
    ]) {
      const result = await runHook(["pre-tool-use"], bashPayload(command));
      expect(result.code, command).toBe(0);
      expect(result.err, command).toBe("");
      const parsed = JSON.parse(result.out) as {
        hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string };
      };
      expect(parsed.hookSpecificOutput.permissionDecision, command).toBe("deny");
      expect(parsed.hookSpecificOutput.permissionDecisionReason, command).toBe(CAIRN_NODES_REASON);
    }

    for (const command of [
      "cat .cairn/nodes/exp-1.md",
      "grep -n title .cairn/nodes/exp-1.md",
      "sed 's/a/b/' .cairn/nodes/exp-1.md",
      "cp .cairn/nodes/exp-1.md /tmp/backup.md",
      'echo "> .cairn/nodes/exp-1.md"',
      "echo hi > /tmp/out.txt",
      "tee /tmp/out.txt",
      "echo hi > .cairn/config.json",
      "echo hi >> .cairn/nodes-other/x.md",
      "mv /tmp/a.md /tmp/b.md",
      'cairn log "x" --hyp hyp-1 > /tmp/origins.md',
    ]) {
      const result = await runHook(["pre-tool-use"], bashPayload(command));
      expect(result.code, command).toBe(0);
      expect(result.out, command).toBe("");
    }

    const parsed = parseShellCommand('echo hi > .cairn/nodes/x.md && cat a >> "b c.txt"');
    expect(parsed.ok).toBe(true);
    expect(parsed.segments[0]).toEqual(["echo", "hi"]);
    expect(parsed.redirects[0]).toEqual([".cairn/nodes/x.md"]);
    expect(parsed.redirects[1]).toEqual(["b c.txt"]);
    expect(parseShellCommand('echo "> .cairn/nodes/x.md"').redirects).toEqual([[]]);
  });

  test("Write/Edit/MultiEdit 手改 .cairn/nodes 被拒，其他路径静默", async () => {
    expect(isCairnNodesPath(".cairn/nodes/exp-1.md")).toBe(true);
    expect(isCairnNodesPath("./.cairn/nodes/exp-1.md")).toBe(true);
    expect(isCairnNodesPath("/proj/.cairn/nodes/exp-1.md")).toBe(true);
    expect(isCairnNodesPath("proj\\\\.cairn\\\\nodes\\\\exp-1.md")).toBe(true);
    expect(isCairnNodesPath("sub/../.cairn/nodes/exp-1.md")).toBe(true);
    expect(isCairnNodesPath("src/foo.ts")).toBe(false);
    expect(isCairnNodesPath(".cairn/config.json")).toBe(false);

    for (const tool of ["Write", "Edit", "MultiEdit"]) {
      const denied = await runHook(["pre-tool-use"], editPayload(tool, "/proj/.cairn/nodes/exp-1.md"));
      expect(denied.code).toBe(0);
      const parsed = JSON.parse(denied.out) as {
        hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string };
      };
      expect(parsed.hookSpecificOutput.permissionDecision).toBe("deny");
      expect(parsed.hookSpecificOutput.permissionDecisionReason).toBe(CAIRN_NODES_REASON);
      expect(parsed.hookSpecificOutput.permissionDecisionReason).toContain(".cairn/nodes/");

      const silent = await runHook(["pre-tool-use"], editPayload(tool, "src/app.ts"));
      expect(silent.out).toBe("");
    }

    const readTool = await runHook(["pre-tool-use"], editPayload("Read", ".cairn/nodes/exp-1.md"));
    expect(readTool.out).toBe("");
  });

  test("坏 JSON、缺字段、其他工具都静默且 exit 0", async () => {
    for (const stdin of ["", "{not json", "null", "[]", JSON.stringify({ tool_name: "Bash" }), JSON.stringify({ tool_name: "Bash", tool_input: {} }), JSON.stringify({ tool_name: "Write", tool_input: {} })]) {
      const result = await runHook(["pre-tool-use"], stdin);
      expect(result.code, stdin).toBe(0);
      expect(result.out, stdin).toBe("");
    }
    const decision = evaluatePreToolUse({ tool_name: "Glob", tool_input: { pattern: "*" } });
    expect(decision).toEqual({ kind: "silent" });
  });

  test("真进程入口坏 JSON 也 exit 0 且无输出", () => {
    const proc = Bun.spawnSync({
      cmd: [process.execPath, HOOK_CLI, "pre-tool-use"],
      stdin: new TextEncoder().encode("{broken"),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString()).toBe("");
    expect(proc.stderr.toString()).toBe("");

    const denied = Bun.spawnSync({
      cmd: [process.execPath, HOOK_CLI, "pre-tool-use"],
      stdin: new TextEncoder().encode(bashPayload('cairn log "x"')),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(denied.exitCode).toBe(0);
    expect(JSON.parse(denied.stdout.toString()).hookSpecificOutput.permissionDecision).toBe("deny");
  });
});

describe("cairn-hook settings 与 session-start", () => {
  test("print-settings 打印项目级 hooks 片段，不写文件", async () => {
    const result = await runHook(["print-settings"]);
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out) as typeof HOOK_SETTINGS;
    expect(parsed).toEqual(HOOK_SETTINGS);
    const pre = parsed.hooks.PreToolUse[0]!;
    expect(pre.matcher).toBe("Bash|Edit|Write|MultiEdit");
    expect(pre.hooks[0]!.command).toBe("cairn-hook pre-tool-use");
    expect(parsed.hooks.SessionStart[0]!.hooks[0]!.command).toBe("cairn-hook session-start");
  });

  test("session-start 找不到 cairn 或未初始化时静默 exit 0", async () => {
    const previous = process.env.PATH;
    const previousBin = process.env.CAIRN_BIN;
    const project = tempDir("cairn-hook-start-");
    try {
      await runInProcess(["--root", project.root, "init", "--name", "hook-start"]);
      const bin = join(project.root, "bin");
      mkdirSync(bin);
      const fake = join(bin, "cairn");
      writeFileSync(fake, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(CLI)} "$@"\n`);
      chmodSync(fake, 0o755);

      process.env.PATH = bin;
      delete process.env.CAIRN_BIN;
      const emptyPath = join(project.root, "empty");
      mkdirSync(emptyPath);
      process.env.PATH = emptyPath;
      const noCairn = await runHook(["session-start"], JSON.stringify({ cwd: project.root }));
      expect(noCairn.code).toBe(0);
      expect(noCairn.out).toBe("");
      expect(noCairn.err).toBe("");

      process.env.PATH = bin;
      const uninitialized = tempDir("cairn-hook-uninit-");
      try {
        const silent = await runHook(["session-start"], JSON.stringify({ cwd: uninitialized.root }));
        expect(silent.code).toBe(0);
        expect(silent.out).toBe("");
      } finally {
        uninitialized.cleanup();
      }

      const bad = await runHook(["session-start"], "{bad json");
      expect(bad.code).toBe(0);
      expect(bad.out).toBe("");
    } finally {
      process.env.PATH = previous;
      if (previousBin === undefined) delete process.env.CAIRN_BIN;
      else process.env.CAIRN_BIN = previousBin;
      project.cleanup();
    }
  });

  test("session-start 能跑 cairn brief 时输出 additionalContext", async () => {
    const previous = process.env.PATH;
    const previousBin = process.env.CAIRN_BIN;
    const project = tempDir("cairn-hook-brief-");
    try {
      expect((await runInProcess(["--root", project.root, "init", "--name", "hook-brief"])).code).toBe(0);
      expect(
        (
          await runInProcess([
            "--root",
            project.root,
            "log",
            "会话开始实验",
            "--id",
            "exp-start",
            "--verdict",
            "open",
          ])
        ).code,
      ).toBe(0);
      const bin = join(project.root, "bin");
      mkdirSync(bin);
      const fake = join(bin, "cairn");
      writeFileSync(fake, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(CLI)} "$@"\n`);
      chmodSync(fake, 0o755);
      process.env.PATH = bin;
      delete process.env.CAIRN_BIN;

      const result = await runHook(["session-start"], JSON.stringify({ cwd: project.root }));
      expect(result.code).toBe(0);
      const parsed = JSON.parse(result.out) as {
        hookSpecificOutput: { hookEventName: string; additionalContext: string };
      };
      expect(parsed.hookSpecificOutput.hookEventName).toBe("SessionStart");
      expect(parsed.hookSpecificOutput.additionalContext).toContain("# cairn brief");
      expect(parsed.hookSpecificOutput.additionalContext).toContain("会话开始实验");

      // 失败脚本也静默
      const failing = join(bin, "cairn");
      writeFileSync(failing, "#!/bin/sh\nexit 1\n");
      chmodSync(failing, 0o755);
      const failed = await runHook(["session-start"], JSON.stringify({ cwd: project.root }));
      expect(failed.code).toBe(0);
      expect(failed.out).toBe("");
    } finally {
      process.env.PATH = previous;
      if (previousBin === undefined) delete process.env.CAIRN_BIN;
      else process.env.CAIRN_BIN = previousBin;
      project.cleanup();
    }
  });

  test("版本号与帮助", async () => {
    const version = await runHook(["--version"]);
    expect(version.code).toBe(0);
    expect(version.out).toContain("cairn-hook 0.3.1");
    const help = await runHook(["--help"]);
    expect(help.code).toBe(0);
    expect(help.out).toContain("pre-tool-use");
    expect(help.out).toContain("print-settings");
    expect(help.out).toContain("sed -i");
    expect(help.out).toContain("requireHypothesis");
    expect(help.out).toContain("cairn-check.ts");
  });
});
