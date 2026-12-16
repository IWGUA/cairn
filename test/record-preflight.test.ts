import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import type { IO } from "../src/record-cli.ts";
import { main } from "../src/record-cli.ts";
import { tempDir } from "./helpers.ts";

async function runRecord(args: string[], stdin?: string): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: IO = {
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  };
  const code = await main(args, io, stdin);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function md5File(path: string): string {
  return createHash("md5").update(readFileSync(path)).digest("hex");
}

function writeFile(root: string, relativePath: string, content: string): string {
  const absolute = join(root, ...relativePath.split("/"));
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, content);
  return absolute;
}

function manifestLine(root: string, relativePath: string): string {
  const absolute = join(root, ...relativePath.split("/"));
  return `${md5File(absolute)}  ${relativePath}`;
}

function makeProject(prefix: string) {
  const project = tempDir(prefix);
  writeFile(project.root, "src/a.txt", "alpha\n");
  writeFile(project.root, "doc/prereg.md", "# 预注册\n");
  writeFile(
    project.root,
    "freeze/113/manifest.txt",
    `${manifestLine(project.root, "src/a.txt")}\n${manifestLine(project.root, "doc/prereg.md")}\n`,
  );
  return project;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

describe("cairn-record preflight", () => {
  test("manifest 全绿：flags 与 --json - 两种输入，gate 显式给出才执行", async () => {
    const project = makeProject("cairn-preflight-ok-");
    try {
      const result = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--json",
        "--manifest",
        "freeze/113/manifest.txt",
        "--prereg",
        "doc/prereg.md",
      ]);
      expect(result.code, result.out).toBe(0);
      const report = JSON.parse(result.out) as {
        ok: boolean;
        command: string;
        manifest: string;
        prereg: string;
        entries: number;
        verified: number;
        preregMd5: string;
        gate: unknown;
        failures: unknown[];
      };
      expect(report.ok).toBe(true);
      expect(report.command).toBe("preflight");
      expect(report.manifest).toBe("freeze/113/manifest.txt");
      expect(report.prereg).toBe("doc/prereg.md");
      expect(report.entries).toBe(2);
      expect(report.verified).toBe(2);
      expect(report.preregMd5).toBe(md5File(join(project.root, "doc/prereg.md")));
      expect(report.gate).toBeNull();
      expect(report.failures).toEqual([]);

      const marker = join(project.root, "gate-ran.txt");
      const gated = await runRecord(
        ["--root", project.root, "preflight", "--json", "-"],
        JSON.stringify({
          manifest: "freeze/113/manifest.txt",
          prereg: "doc/prereg.md",
          gate: `echo gate-ok > ${shellQuote(marker)}`,
        }),
      );
      expect(gated.code, gated.out).toBe(0);
      const gatedReport = JSON.parse(gated.out) as {
        ok: boolean;
        gate: { ran: boolean; command: string; exitCode: number };
      };
      expect(gatedReport.ok).toBe(true);
      expect(gatedReport.gate.ran).toBe(true);
      expect(gatedReport.gate.exitCode).toBe(0);
      expect(existsSync(marker)).toBe(true);

      const human = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--manifest",
        "freeze/113/manifest.txt",
        "--prereg",
        "doc/prereg.md",
      ]);
      expect(human.code, human.out).toBe(0);
      expect(human.out).toContain("preflight 通过");
    } finally {
      project.cleanup();
    }
  });

  test("文件缺失、md5 不符、prereg 不在 manifest 都 exit 1 并列出失败项", async () => {
    const project = makeProject("cairn-preflight-fail-");
    try {
      // 文件缺失
      writeFile(
        project.root,
        "freeze/113/missing-manifest.txt",
        `${manifestLine(project.root, "src/a.txt")}\n${"0".repeat(32)}  src/gone.txt\n${manifestLine(project.root, "doc/prereg.md")}\n`,
      );
      const gone = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--json",
        "--manifest",
        "freeze/113/missing-manifest.txt",
        "--prereg",
        "doc/prereg.md",
      ]);
      expect(gone.code).toBe(1);
      const goneReport = JSON.parse(gone.out) as { ok: boolean; failures: Array<{ code: string; message: string }> };
      expect(goneReport.ok).toBe(false);
      expect(goneReport.failures.some((item) => item.code === "manifest-file-missing")).toBe(true);
      expect(goneReport.failures.map((item) => item.message).join("\n")).toContain("src/gone.txt");

      // md5 不符
      writeFile(project.root, "src/a.txt", "changed\n");
      const mismatch = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--json",
        "--manifest",
        "freeze/113/manifest.txt",
        "--prereg",
        "doc/prereg.md",
      ]);
      expect(mismatch.code).toBe(1);
      const mismatchReport = JSON.parse(mismatch.out) as {
        failures: Array<{ code: string; path?: string; message: string }>;
      };
      expect(mismatchReport.failures.some((item) => item.code === "manifest-md5-mismatch")).toBe(true);
      expect(mismatchReport.failures.map((item) => item.message).join("\n")).toContain("src/a.txt");

      // prereg 不在 manifest
      writeFile(project.root, "src/a.txt", "alpha\n");
      writeFile(project.root, "doc/other.md", "other\n");
      writeFile(project.root, "freeze/113/no-prereg-manifest.txt", `${manifestLine(project.root, "src/a.txt")}\n`);
      const notListed = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--json",
        "--manifest",
        "freeze/113/no-prereg-manifest.txt",
        "--prereg",
        "doc/prereg.md",
      ]);
      expect(notListed.code).toBe(1);
      const notListedReport = JSON.parse(notListed.out) as { failures: Array<{ code: string }> };
      expect(notListedReport.failures.some((item) => item.code === "prereg-not-in-manifest")).toBe(true);

      // manifest 输入文件本身缺失
      const noManifest = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--json",
        "--manifest",
        "freeze/113/nope.txt",
        "--prereg",
        "doc/prereg.md",
      ]);
      expect(noManifest.code).toBe(1);
      expect(JSON.parse(noManifest.out).failures.some((item: { code: string }) => item.code === "manifest-missing")).toBe(true);

      // prereg 输入文件本身缺失
      const noPrereg = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--json",
        "--manifest",
        "freeze/113/manifest.txt",
        "--prereg",
        "doc/nope.md",
      ]);
      expect(noPrereg.code).toBe(1);
      expect(JSON.parse(noPrereg.out).failures.some((item: { code: string }) => item.code === "prereg-missing")).toBe(true);
    } finally {
      project.cleanup();
    }
  });

  test("逃出项目根、绝对路径、.cairn/ 下与非法 manifest 行都拒绝", async () => {
    const project = makeProject("cairn-preflight-path-");
    const outside = tempDir("cairn-preflight-outside-");
    try {
      const outsideFile = writeFile(outside.root, "outside.txt", "outside\n");
      const outsideRel = relative(project.root, outsideFile);

      const escapeManifest = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--json",
        "--manifest",
        "freeze/113/manifest.txt",
        "--prereg",
        "doc/prereg.md",
      ]);
      expect(escapeManifest.code).toBe(0);

      // manifest 行里的路径逃出根
      writeFile(
        project.root,
        "freeze/113/escape-manifest.txt",
        `${md5File(outsideFile)}  ${outsideRel}\n${manifestLine(project.root, "doc/prereg.md")}\n`,
      );
      const escapeRow = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--json",
        "--manifest",
        "freeze/113/escape-manifest.txt",
        "--prereg",
        "doc/prereg.md",
      ]);
      expect(escapeRow.code).toBe(1);
      expect(JSON.parse(escapeRow.out).failures.some((item: { code: string }) => item.code === "bad-manifest-path")).toBe(true);

      // manifest 参数本身逃出根
      const escapeInput = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--json",
        "--manifest",
        outsideRel,
        "--prereg",
        "doc/prereg.md",
      ]);
      expect(escapeInput.code).toBe(1);
      expect(JSON.parse(escapeInput.out).failures.some((item: { code: string }) => item.code === "bad-manifest-path")).toBe(true);

      // 绝对路径也拒绝（必须是相对路径）
      const absoluteInput = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--json",
        "--manifest",
        join(project.root, "freeze/113/manifest.txt"),
        "--prereg",
        "doc/prereg.md",
      ]);
      expect(absoluteInput.code).toBe(1);
      expect(JSON.parse(absoluteInput.out).failures.some((item: { code: string }) => item.code === "bad-manifest-path")).toBe(true);

      // .cairn/ 下拒绝
      writeFile(project.root, ".cairn/config.json", "{\"version\":1}\n");
      const cairnPath = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--json",
        "--manifest",
        ".cairn/config.json",
        "--prereg",
        "doc/prereg.md",
      ]);
      expect(cairnPath.code).toBe(1);
      expect(JSON.parse(cairnPath.out).failures.some((item: { code: string }) => item.code === "bad-manifest-path")).toBe(true);

      const preregCairn = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--json",
        "--manifest",
        "freeze/113/manifest.txt",
        "--prereg",
        ".cairn/config.json",
      ]);
      expect(preregCairn.code).toBe(1);
      expect(JSON.parse(preregCairn.out).failures.some((item: { code: string }) => item.code === "bad-prereg-path")).toBe(true);

      // 非法 manifest 行
      writeFile(
        project.root,
        "freeze/113/bad-lines.txt",
        `not-a-hash src/a.txt\n${"a".repeat(31)}  src/a.txt\n${manifestLine(project.root, "src/a.txt")}\n${manifestLine(project.root, "doc/prereg.md")}\n`,
      );
      const badLines = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--json",
        "--manifest",
        "freeze/113/bad-lines.txt",
        "--prereg",
        "doc/prereg.md",
      ]);
      expect(badLines.code).toBe(1);
      const badReport = JSON.parse(badLines.out) as {
        failures: Array<{ code: string; line?: number; message: string }>;
      };
      const lineFailures = badReport.failures.filter((item) => item.code === "bad-manifest-line");
      expect(lineFailures.map((item) => item.line)).toEqual([1, 2]);

      // 缺 manifest / prereg 字段
      const missingFields = await runRecord(["--root", project.root, "preflight", "--json"]);
      expect(missingFields.code).toBe(1);
      const missingReport = JSON.parse(missingFields.out) as { failures: Array<{ code: string }> };
      expect(missingReport.failures.map((item) => item.code)).toEqual(
        expect.arrayContaining(["missing-manifest", "missing-prereg"]),
      );
    } finally {
      project.cleanup();
      outside.cleanup();
    }
  });

  test("gate exit 0 放行；exit 1 拒绝并带输出尾部；前面失败或没给 gate 时不执行", async () => {
    const project = makeProject("cairn-preflight-gate-");
    try {
      const ok = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--json",
        "--manifest",
        "freeze/113/manifest.txt",
        "--prereg",
        "doc/prereg.md",
        "--gate",
        "echo positive-signal && exit 0",
      ]);
      expect(ok.code, ok.out).toBe(0);

      const failing = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--json",
        "--manifest",
        "freeze/113/manifest.txt",
        "--prereg",
        "doc/prereg.md",
        "--gate",
        "echo before-fail; echo boom-error >&2; exit 3",
      ]);
      expect(failing.code).toBe(1);
      const failingReport = JSON.parse(failing.out) as {
        ok: boolean;
        gate: { ran: boolean; exitCode: number; outputTail: string };
        failures: Array<{ code: string; exitCode?: number; outputTail?: string; message: string }>;
      };
      expect(failingReport.ok).toBe(false);
      expect(failingReport.gate.ran).toBe(true);
      expect(failingReport.gate.exitCode).toBe(3);
      expect(failingReport.gate.outputTail).toContain("boom-error");
      const gateFailure = failingReport.failures.find((item) => item.code === "gate-failed");
      expect(gateFailure).toBeDefined();
      expect(gateFailure?.exitCode).toBe(3);
      expect(gateFailure?.message).toContain("输出尾部");
      expect(gateFailure?.outputTail).toContain("before-fail");

      // manifest 失败时 gate 不执行
      const marker = join(project.root, "should-not-exist.txt");
      const blockedGate = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--json",
        "--manifest",
        "freeze/113/missing.txt",
        "--prereg",
        "doc/prereg.md",
        "--gate",
        `echo ran > ${shellQuote(marker)}`,
      ]);
      expect(blockedGate.code).toBe(1);
      expect(existsSync(marker)).toBe(false);
      const blockedReport = JSON.parse(blockedGate.out) as { gate: { ran: boolean } };
      expect(blockedReport.gate.ran).toBe(false);

      // 文本模式失败列出具体失败项
      const human = await runRecord([
        "--root",
        project.root,
        "preflight",
        "--manifest",
        "freeze/113/manifest.txt",
        "--prereg",
        "doc/prereg.md",
        "--gate",
        "echo nope; exit 1",
      ]);
      expect(human.code).toBe(1);
      expect(human.out).toContain("preflight 没通过");
      expect(human.out).toContain("[gate-failed]");
      expect(human.out).toContain("nope");
    } finally {
      project.cleanup();
    }
  });

  test("window 带 preflight：失败零写入且不调 cairn edit；修好后正常写", async () => {
    const project = makeProject("cairn-preflight-window-");
    const previous = process.env.PATH;
    const previousBin = process.env.CAIRN_BIN;
    try {
      const marker = join(project.root, "cairn-edit-args.txt");
      const bin = join(project.root, "bin");
      mkdirSync(bin);
      const fake = join(bin, "cairn");
      writeFileSync(fake, `#!/bin/sh\necho "$@" >> ${shellQuote(marker)}\n`);
      chmodSync(fake, 0o755);
      process.env.PATH = bin;
      process.env.CAIRN_BIN = fake;
      writeFile(project.root, ".cairn/nodes/exp-pf.md", "---\nid: exp-pf\nkind: experiment\ntitle: 预检实验\n---\n");

      const baseWindow = {
        title: "窗113 预检门",
        date: "2026-12-16",
        time: "213000",
        branch: "test",
        commit: "abc123",
        strategy: "预检",
        result: "INCONCLUSIVE",
        file: "test_records/20261216_213000_窗113-预检门.md",
        experiment: "exp-pf",
        sections: { 判决段: "先预检再写" },
        ledger: { file: "doc/ledger.md", op: "end", span: "21:00–21:30", status: "完成" },
        appends: [{ file: "progress.md", text: "窗113 进度" }],
        preflight: {
          manifest: "freeze/113/manifest.txt",
          prereg: "doc/prereg.md",
          gate: "echo gate-ok",
        },
      };

      // 破坏 manifest 里的 md5：preflight 失败
      writeFile(project.root, "src/a.txt", "tampered\n");
      const failed = await runRecord(
        ["--root", project.root, "window", "--json"],
        JSON.stringify(baseWindow),
      );
      expect(failed.code).toBe(1);
      const error = JSON.parse(failed.out) as {
        ok: boolean;
        error: {
          code: string;
          message: string;
          details: {
            preflight: {
              ok: boolean;
              failures: Array<{ code: string; path?: string }>;
            };
          };
        };
      };
      expect(error.ok).toBe(false);
      expect(error.error.code).toBe("preflight-failed");
      expect(error.error.message).toContain("preflight");
      expect(error.error.details.preflight.ok).toBe(false);
      expect(error.error.details.preflight.failures.some((item) => item.code === "manifest-md5-mismatch")).toBe(true);
      expect(existsSync(join(project.root, baseWindow.file))).toBe(false);
      expect(existsSync(join(project.root, "doc/ledger.md"))).toBe(false);
      expect(existsSync(join(project.root, "progress.md"))).toBe(false);
      expect(existsSync(marker)).toBe(false);

      // 修好 manifest，再跑 window：正常写记录、账本、追加并调 cairn edit
      writeFile(project.root, "src/a.txt", "alpha\n");
      const ok = await runRecord(["--root", project.root, "window", "--json"], JSON.stringify(baseWindow));
      expect(ok.code, ok.out).toBe(0);
      expect(readFileSync(join(project.root, baseWindow.file), "utf8")).toContain("# 窗113 预检门");
      expect(readFileSync(join(project.root, "doc/ledger.md"), "utf8")).toContain("窗113");
      expect(readFileSync(join(project.root, "progress.md"), "utf8")).toContain("窗113 进度");
      expect(readFileSync(marker, "utf8")).toContain("exp-pf");
      expect(readFileSync(marker, "utf8")).toContain("--artifact");
    } finally {
      process.env.PATH = previous;
      if (previousBin === undefined) delete process.env.CAIRN_BIN;
      else process.env.CAIRN_BIN = previousBin;
      project.cleanup();
    }
  });

  test("preflight 帮助与全局帮助列出该子命令", async () => {
    const help = await runRecord(["preflight", "--help"]);
    expect(help.code).toBe(0);
    expect(help.out).toContain("--manifest");
    expect(help.out).toContain("--prereg");
    expect(help.out).toContain("--gate");
    expect(help.out).toContain('"manifest"');
    const top = await runRecord(["--help"]);
    expect(top.code).toBe(0);
    expect(top.out).toContain("preflight");
    const windowHelp = await runRecord(["window", "--help"]);
    expect(windowHelp.out).toContain('"preflight"');
  });
});
