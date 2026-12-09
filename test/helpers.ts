import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { main, type IO } from "../src/cli.ts";
import { Session } from "../src/session.ts";

export const FIXTURE = join(import.meta.dir, "fixtures/neutral");
export const CLI = join(import.meta.dir, "../src/cli.ts");

export interface TempTrail {
  root: string;
  cleanup: () => void;
}

export function copyFixture(): TempTrail {
  const root = mkdtempSync(join(tmpdir(), "cairn-fixture-"));
  cpSync(FIXTURE, root, { recursive: true });
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

export function tempDir(prefix = "cairn-test-"): TempTrail {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

export function fixtureSession(): Session {
  return new Session(FIXTURE);
}

export interface RunResult {
  code: number;
  out: string;
  err: string;
}

export async function runInProcess(args: string[]): Promise<RunResult> {
  const out: string[] = [];
  const err: string[] = [];
  const io: IO = {
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  };
  const code = await main(args, io);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

export function runCli(args: string[], options: { cwd?: string; stdin?: string } = {}): RunResult {
  const proc = Bun.spawnSync({
    cmd: [process.execPath, CLI, ...args],
    cwd: options.cwd ?? process.cwd(),
    env: { ...process.env, NO_COLOR: "1" },
    stdin: options.stdin === undefined ? "ignore" : new TextEncoder().encode(options.stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: proc.exitCode ?? -1,
    out: proc.stdout.toString(),
    err: proc.stderr.toString(),
  };
}

export async function runCliAsync(args: string[], options: { cwd?: string } = {}): Promise<RunResult> {
  const proc = Bun.spawn({
    cmd: [process.execPath, CLI, ...args],
    cwd: options.cwd ?? process.cwd(),
    env: { ...process.env, NO_COLOR: "1" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, out, err };
}
