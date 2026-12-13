#!/usr/bin/env bun
/**
 * 编译产物冒烟测试：编译 host 目标，在临时项目里跑
 * init → log → check（期望 exit 3）→ doctor，再通过 stdio 调 MCP 六个工具各一次。
 *
 * 用法: bun run test:binary [--keep]
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const KEEP = Bun.argv.includes("--keep");

function hostTarget(): string {
  const platform = process.platform === "win32" ? "windows" : process.platform;
  return `bun-${platform}-${process.arch}`;
}

const workDir = mkdtempSync(join(tmpdir(), "cairn-binary-smoke-"));
const project = join(workDir, "project");
const bin = join(workDir, process.platform === "win32" ? "cairn.exe" : "cairn");
mkdirSync(project, { recursive: true });

function run(args: string[], cwd: string) {
  const proc = Bun.spawnSync({
    cmd: [bin, ...args],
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

function parseJson(text: string, label: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`${label} 输出不是 JSON:\n${text}`);
  }
}

async function mcpSession(requests: Array<Record<string, unknown>>): Promise<Array<Record<string, unknown>>> {
  const proc = Bun.spawn({
    cmd: [bin, "mcp"],
    cwd: project,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  proc.stdin.write(`${requests.map((request) => JSON.stringify(request)).join("\n")}\n`);
  await proc.stdin.end();
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  assert.equal(code, 0, `mcp 退出码 ${code}: ${stderr}`);
  return stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

try {
  console.log(`编译 host 目标 ${hostTarget()} …`);
  const build = Bun.spawnSync({
    cmd: ["bun", "build", "--compile", `--target=${hostTarget()}`, join(ROOT, "src", "cli.ts"), "--outfile", bin],
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  assert.equal(build.exitCode, 0, `编译失败:\n${build.stderr.toString()}`);
  console.log(`✓ 编译 ${bin}`);

  const version = run(["--version"], workDir);
  assert.equal(version.code, 0, version.stderr);
  assert.match(version.stdout, /^cairn \d+\.\d+\.\d+/);
  console.log(`✓ --version: ${version.stdout.trim()}`);

  const init = run(["init", "--json"], project);
  assert.equal(init.code, 0, init.stderr);
  assert.equal(parseJson(init.stdout, "init").ok, true);
  console.log("✓ init");

  const logged = run(
    [
      "log",
      "smoke experiment",
      "--verdict",
      "refute",
      "--final",
      "--conditions",
      "runner=smoke",
      "--evidence",
      "runs://smoke/1.json",
      "--json",
    ],
    project,
  );
  assert.equal(logged.code, 0, logged.stderr);
  const logJson = parseJson(logged.stdout, "log");
  const experimentId = (logJson.node as Record<string, unknown>).id as string;
  assert.ok(experimentId);
  console.log(`✓ log → ${experimentId}`);

  const checked = run(["check", "smoke experiment", "--json"], project);
  assert.equal(checked.code, 3, `check 期望 exit 3，实际 ${checked.code}: ${checked.stderr}`);
  const checkJson = parseJson(checked.stdout, "check");
  assert.ok(Array.isArray(checkJson.hits) && checkJson.hits.length > 0);
  console.log("✓ check → exit 3");

  const doctor = run(["doctor", "--json"], project);
  assert.equal(doctor.code, 0, doctor.stderr);
  assert.equal(parseJson(doctor.stdout, "doctor").ok, true);
  console.log("✓ doctor");

  const open = run(["log", "mcp verdict target", "--json"], project);
  assert.equal(open.code, 0, open.stderr);
  const openId = (parseJson(open.stdout, "log").node as Record<string, unknown>).id as string;

  const responses = await mcpSession([
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "smoke", version: "0" } },
    },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "check", arguments: { query: "smoke experiment", root: project } } },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "log", arguments: { title: "mcp smoke", verdict: "open", root: project } } },
    {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "verdict", arguments: { id: openId, verdict: "inconclusive", result: "smoke", root: project } },
    },
    { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "frontier", arguments: { root: project } } },
    { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "why", arguments: { node: openId, root: project } } },
    { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "brief", arguments: { root: project } } },
  ]);

  assert.equal(responses.length, 7, `MCP 响应数 ${responses.length}，期望 7`);
  const byId = new Map(responses.map((response) => [response.id, response]));
  for (const [id, tool] of [
    [2, "check"],
    [3, "log"],
    [4, "verdict"],
    [5, "frontier"],
    [6, "why"],
    [7, "brief"],
  ] as const) {
    const response = byId.get(id);
    assert.ok(response, `缺少 MCP 响应 id=${id} (${tool})`);
    const result = response.result as Record<string, unknown> | undefined;
    assert.ok(result, `MCP ${tool} 没有 result: ${JSON.stringify(response)}`);
    assert.notEqual(result.isError, true, `MCP ${tool} 返回错误: ${JSON.stringify(result)}`);
    const structured = result.structuredContent as Record<string, unknown> | undefined;
    assert.ok(structured, `MCP ${tool} 没有 structuredContent: ${JSON.stringify(result)}`);
    assert.equal(structured.ok, true, `MCP ${tool} ok=false: ${JSON.stringify(structured)}`);
    console.log(`✓ mcp ${tool}`);
  }

  console.log("");
  console.log(`PASS · ${hostTarget()} · ${bin}`);
} finally {
  if (KEEP) {
    console.log(`保留临时目录: ${workDir}`);
  } else {
    rmSync(workDir, { recursive: true, force: true });
  }
}
