/**
 * 证据写入守卫：写入时分类（存在→放行 / 不存在→警告 / 占位符与裸节点 id→硬拒）、
 * log/edit/verdict/fnd 覆盖、doctor 同目录近邻提示、MCP log 透出 warnings。
 */

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { CLI } from "./helpers.ts";
import { classifyEvidenceForWrite, guardEvidenceForWrite } from "../src/evidence.ts";
import { Store, type TrailConfig } from "../src/store.ts";
import { runInProcess, tempDir } from "./helpers.ts";

function configWith(roots?: Record<string, string>): TrailConfig {
  return {
    version: 1,
    conditions: {},
    ...(roots ? { evidenceRoots: roots } : {}),
  };
}

async function initProject(name: string) {
  const project = tempDir(`cairn-evwrite-${name}-`);
  const init = await runInProcess(["--root", project.root, "init", "--name", name]);
  expect(init.code, init.err).toBe(0);
  const dir = await runInProcess(["--root", project.root, "dir", "方向一", "--id", "dir-one"]);
  expect(dir.code, dir.err).toBe(0);
  return project;
}

function writeEvidenceFile(root: string, relativePath: string): string {
  const absolute = join(root, relativePath);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, "content\n");
  return absolute;
}

describe("写入分类表 classifyEvidenceForWrite", () => {
  test("已存在相对路径、已注册根、commit、URI、行号定位均放行", () => {
    const project = tempDir("cairn-evcls-ok-");
    const external = tempDir("cairn-evcls-ext-");
    const home = mkdtempSync(join(homedir(), ".cairn-evcls-home-"));
    try {
      writeEvidenceFile(project.root, "records/real.md");
      writeEvidenceFile(external.root, "records/external.md");
      const homeFile = join(home, "outside.md");
      writeFileSync(homeFile, "x\n");
      const config = configWith({ ext: external.root });
      const known = new Set(["exp-known-01"]);

      const okCases = [
        "records/real.md",
        "records/real.md:5-13",
        "records/external.md",
        "ext:records/external.md",
        "ext:records/external.md:3",
        "commit:0123abcd",
        "commit:0123abcd:42", // 不当 locator 剥行号场景误拒，commit 整体放行
        "runs://run-001/result.json",
        "https://example.invalid/x.md",
        homeFile,
        "随手短名-exp-notes-01.md", // 含连字符的短名文件：先落盘同名再断言放行
      ];
      writeEvidenceFile(project.root, "随手短名-exp-notes-01.md");
      for (const pointer of okCases) {
        const check = classifyEvidenceForWrite(project.root, config, pointer, known);
        expect(check.status, pointer).toBe("ok");
      }
    } finally {
      project.cleanup();
      external.cleanup();
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("缺失、未配置命名空间、tmpdir 绝对路径只警告不拒绝", () => {
    const project = tempDir("cairn-evcls-warn-");
    const external = tempDir("cairn-evcls-warn-ext-");
    try {
      writeEvidenceFile(project.root, "records/real.md");
      const config = configWith({ ext: external.root });
      const known = new Set(["exp-known-01"]);

      const missing = classifyEvidenceForWrite(project.root, config, "records/nope.md", known);
      expect(missing.status).toBe("warn");
      expect(missing.reason).toContain("records/nope.md");

      const missingLocator = classifyEvidenceForWrite(project.root, config, "records/nope.md:5-13", known);
      expect(missingLocator.status).toBe("warn");

      const unmapped = classifyEvidenceForWrite(project.root, config, "nosuchns:records/x.md", known);
      expect(unmapped.status).toBe("warn");
      expect(unmapped.reason).toContain("evidenceRoots");

      const configuredMissing = classifyEvidenceForWrite(project.root, config, "ext:records/nope.md", known);
      expect(configuredMissing.status).toBe("warn");
      expect(configuredMissing.reason).toContain("artifacts");

      const tmpAbsolute = join(project.root, "records", "real.md");
      const tmpCheck = classifyEvidenceForWrite(project.root, config, tmpAbsolute, known);
      expect(tmpCheck.status).toBe("warn");
      expect(tmpCheck.reason).toContain("临时目录");

      // 图内查不到的 id 形字符串只按缺失路径警告，不硬拒（宁漏勿错）。
      const unknownIdLike = classifyEvidenceForWrite(project.root, config, "exp-9999-zz", known);
      expect(unknownIdLike.status).toBe("warn");
    } finally {
      project.cleanup();
      external.cleanup();
    }
  });

  test("尖括号占位与裸节点 id 硬拒", () => {
    const project = tempDir("cairn-evcls-reject-");
    try {
      const config = configWith();
      const known = new Set(["exp-sibling-01", "fnd-other-02"]);

      const placeholder = classifyEvidenceForWrite(project.root, config, "records/<本次记录>.md", known);
      expect(placeholder.status).toBe("reject");
      expect(placeholder.reason).toContain("占位");

      const bareId = classifyEvidenceForWrite(project.root, config, "exp-sibling-01", known);
      expect(bareId.status).toBe("reject");
      expect(bareId.reason).toContain("--replicates");

      const bareFindingId = classifyEvidenceForWrite(project.root, config, "fnd-other-02", known);
      expect(bareFindingId.status).toBe("reject");
    } finally {
      project.cleanup();
    }
  });
});

describe("log 写入守卫", () => {
  test("不存在的本地证据只警告、exit 0、节点照常写入；--json 带 warnings", async () => {
    const project = await initProject("logwarn");
    try {
      const logged = await runInProcess([
        "--root", project.root, "log", "缺证据实验", "--id", "exp-missing-ev",
        "--dir", "dir-one", "--verdict", "open",
        "--evidence", "records/20261217_032100_short-name.md",
      ]);
      expect(logged.code, logged.err).toBe(0);
      expect(logged.out).toContain("[evidence-write-warn]");
      expect(logged.out).toContain("exp-missing-ev");
      expect(logged.out).toContain("records/20261217_032100_short-name.md");
      // 警告必须出现在成功行之前。
      expect(logged.out.indexOf("[evidence-write-warn]")).toBeLessThan(logged.out.indexOf("✓"));

      const node = Store.open(project.root).nodes.get("exp-missing-ev");
      if (node?.kind !== "experiment") throw new Error("unexpected");
      expect(node.evidence).toEqual(["records/20261217_032100_short-name.md"]);

      const json = await runInProcess([
        "--root", project.root, "--json", "log", "缺证据实验二", "--id", "exp-missing-ev2",
        "--dir", "dir-one", "--verdict", "open", "--evidence", "records/nope2.md",
      ]);
      expect(json.code, json.err).toBe(0);
      const parsed = JSON.parse(json.out) as {
        warnings?: Array<{ code: string; evidence: string; reason: string }>;
        node: { id: string };
      };
      // 加法兼容：既有键集合不变。
      expect(Object.keys(parsed)).toEqual(expect.arrayContaining(["ok", "command", "node", "derived"]));
      expect(parsed.node.id).toBe("exp-missing-ev2");
      expect(parsed.warnings).toHaveLength(1);
      expect(parsed.warnings?.[0]?.code).toBe("evidence-write-warn");
      expect(parsed.warnings?.[0]?.evidence).toBe("records/nope2.md");
    } finally {
      project.cleanup();
    }
  });

  test("已存在证据与 commit:/URI 证据零警告", async () => {
    const project = await initProject("logok");
    try {
      writeEvidenceFile(project.root, "records/real.md");
      const logged = await runInProcess([
        "--root", project.root, "log", "好证据实验", "--id", "exp-good-ev",
        "--dir", "dir-one", "--verdict", "open",
        "--evidence", "records/real.md", "--evidence", "commit:0123abcd", "--evidence", "runs://r1",
      ]);
      expect(logged.code, logged.err).toBe(0);
      expect(logged.out).not.toContain("[evidence-write-warn]");
    } finally {
      project.cleanup();
    }
  });

  test("占位符证据硬拒：不落节点、不新建 hits 卡点", async () => {
    const project = await initProject("logplaceholder");
    try {
      const logged = await runInProcess([
        "--root", project.root, "log", "占位实验", "--id", "exp-placeholder",
        "--dir", "dir-one", "--verdict", "open",
        "--evidence", "records/<本次记录>.md", "--hits", "new:不应被创建的卡点",
      ]);
      expect(logged.code).toBe(1);
      expect(logged.err).toContain("占位");
      const store = Store.open(project.root);
      expect(store.nodes.has("exp-placeholder")).toBe(false);
      const blockerTitles = [...store.nodes.values()]
        .filter((node) => node.kind === "blocker")
        .map((node) => node.title);
      expect(blockerTitles).not.toContain("不应被创建的卡点");
    } finally {
      project.cleanup();
    }
  });

  test("姊妹节点 id 当证据硬拒并提示关系字段，图未新增", async () => {
    const project = await initProject("logsibling");
    try {
      const first = await runInProcess([
        "--root", project.root, "log", "姊妹实验", "--id", "exp-sister",
        "--dir", "dir-one", "--verdict", "open",
      ]);
      expect(first.code, first.err).toBe(0);

      const logged = await runInProcess([
        "--root", project.root, "log", "误填实验", "--id", "exp-badlink",
        "--dir", "dir-one", "--verdict", "open", "--evidence", "exp-sister",
      ]);
      expect(logged.code).toBe(1);
      expect(logged.err).toContain("--replicates");
      expect(Store.open(project.root).nodes.has("exp-badlink")).toBe(false);
    } finally {
      project.cleanup();
    }
  });
});

describe("edit 写入守卫", () => {
  test("实验 --evidence-append 缺失警告、--evidence 替换(--force 缩短)警告、占位与裸 id 硬拒不变", async () => {
    const project = await initProject("editev");
    try {
      writeEvidenceFile(project.root, "records/real.md");
      const logged = await runInProcess([
        "--root", project.root, "log", "被编辑实验", "--id", "exp-edit-ev",
        "--dir", "dir-one", "--verdict", "open", "--evidence", "runs://orig",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const appended = await runInProcess([
        "--root", project.root, "edit", "exp-edit-ev", "--evidence-append", "records/nope.md",
      ]);
      expect(appended.code, appended.err).toBe(0);
      expect(appended.out).toContain("[evidence-write-warn]");
      expect(appended.out.indexOf("[evidence-write-warn]")).toBeLessThan(appended.out.indexOf("✓ 已更新"));

      // 缩短替换须 --force，缺失指针同样只警告。
      const replaced = await runInProcess([
        "--root", project.root, "edit", "exp-edit-ev", "--force", "--evidence", "records/also-nope.md",
      ]);
      expect(replaced.code, replaced.err).toBe(0);
      expect(replaced.out).toContain("[evidence-write-warn]");
      let node = Store.open(project.root).nodes.get("exp-edit-ev");
      if (node?.kind !== "experiment") throw new Error("unexpected");
      expect(node.evidence).toEqual(["records/also-nope.md"]);

      const placeholder = await runInProcess([
        "--root", project.root, "edit", "exp-edit-ev", "--evidence-append", "records/<待填>.md",
      ]);
      expect(placeholder.code).toBe(1);
      expect(placeholder.err).toContain("占位");
      node = Store.open(project.root).nodes.get("exp-edit-ev");
      if (node?.kind !== "experiment") throw new Error("unexpected");
      expect(node.evidence).toEqual(["records/also-nope.md"]);

      const bareId = await runInProcess([
        "--root", project.root, "edit", "exp-edit-ev", "--evidence-append", "exp-edit-ev",
      ]);
      expect(bareId.code).toBe(1);
      expect(bareId.err).toContain("--continues");
      node = Store.open(project.root).nodes.get("exp-edit-ev");
      if (node?.kind !== "experiment") throw new Error("unexpected");
      expect(node.evidence).toEqual(["records/also-nope.md"]);
    } finally {
      project.cleanup();
    }
  });

  test("结论节点 append 缺失警告、裸 id 硬拒；定案实验的 verdict/final 守卫不变", async () => {
    const project = await initProject("editevfnd");
    try {
      const finding = await runInProcess([
        "--root", project.root, "fnd", "一条结论", "--id", "fnd-ev",
        "--evidence", "records/fnd-nope.md",
      ]);
      expect(finding.code, finding.err).toBe(0);
      expect(finding.out).toContain("[evidence-write-warn]");

      const appended = await runInProcess([
        "--root", project.root, "edit", "fnd-ev", "--evidence-append", "records/fnd-nope2.md",
      ]);
      expect(appended.code, appended.err).toBe(0);
      expect(appended.out).toContain("[evidence-write-warn]");

      const bareId = await runInProcess([
        "--root", project.root, "edit", "fnd-ev", "--evidence-append", "fnd-ev",
      ]);
      expect(bareId.code).toBe(1);
      const node = Store.open(project.root).nodes.get("fnd-ev");
      if (node?.kind !== "finding") throw new Error("unexpected");
      expect(node.evidence).toEqual(["records/fnd-nope.md", "records/fnd-nope2.md"]);

      // 定案节点：verdict 改写仍被 immutable 守卫拒绝（既有行为）。
      const logged = await runInProcess([
        "--root", project.root, "log", "定案实验", "--id", "exp-final-ev",
        "--dir", "dir-one", "--verdict", "refute", "--final",
        "--conditions", "runner=test", "--evidence", "runs://final",
      ]);
      expect(logged.code, logged.err).toBe(0);
      const reVerdict = await runInProcess([
        "--root", project.root, "verdict", "exp-final-ev", "support",
      ]);
      expect(reVerdict.code).toBe(1);
      expect(reVerdict.err).toContain("已定案");
    } finally {
      project.cleanup();
    }
  });
});

describe("verdict 写入守卫", () => {
  test("带缺失证据定判只警告且判决生效；占位证据拒绝且判决不变", async () => {
    const project = await initProject("verdictev");
    try {
      const logged = await runInProcess([
        "--root", project.root, "log", "待判实验", "--id", "exp-verdict-ev",
        "--dir", "dir-one", "--verdict", "open",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const rejected = await runInProcess([
        "--root", project.root, "verdict", "exp-verdict-ev", "support",
        "--evidence", "records/<本次记录>.md",
      ]);
      expect(rejected.code).toBe(1);
      expect(rejected.err).toContain("占位");
      let node = Store.open(project.root).nodes.get("exp-verdict-ev");
      if (node?.kind !== "experiment") throw new Error("unexpected");
      expect(node.verdict).toBe("open");
      expect(node.evidence).toEqual([]);

      const judged = await runInProcess([
        "--root", project.root, "verdict", "exp-verdict-ev", "support",
        "--evidence", "records/nope.md",
      ]);
      expect(judged.code, judged.err).toBe(0);
      expect(judged.out).toContain("[evidence-write-warn]");
      node = Store.open(project.root).nodes.get("exp-verdict-ev");
      if (node?.kind !== "experiment") throw new Error("unexpected");
      expect(node.verdict).toBe("support");
      expect(node.evidence).toEqual(["records/nope.md"]);

      // --json 加法：verdict 既有键（含 derived）保留，warnings 仅新增。
      const judgedJson = await runInProcess([
        "--root", project.root, "--json", "verdict", "exp-verdict-ev", "support",
        "--evidence-append", "records/nope2.md",
      ]);
      expect(judgedJson.code, judgedJson.err).toBe(0);
      const parsed = JSON.parse(judgedJson.out) as Record<string, unknown>;
      expect(Object.keys(parsed)).toEqual(expect.arrayContaining(["ok", "command", "node", "derived"]));
      const warnings = parsed.warnings as Array<{ code: string; evidence: string }>;
      expect(warnings[0]?.code).toBe("evidence-write-warn");
      expect(warnings[0]?.evidence).toBe("records/nope2.md");
      expect(Object.keys(parsed.derived as object)).toEqual(
        expect.arrayContaining(["hypotheses", "reopen"]),
      );
    } finally {
      project.cleanup();
    }
  });
});

describe("doctor 近邻提示", () => {
  test("短名缺失在同目录命中近邻实文件（仍是 error），无近邻不提示", async () => {
    const project = await initProject("doctornear");
    try {
      writeEvidenceFile(project.root, "records/b-—-短名（括号）.md");
      writeEvidenceFile(project.root, "records/20261217_032100_notes-—-part-a（首样本）.md");
      writeEvidenceFile(project.root, "records/alpha.md");

      const logged = await runInProcess([
        "--root", project.root, "log", "近邻实验", "--id", "exp-near",
        "--dir", "dir-one", "--verdict", "open",
        "--evidence", "records/b-短名.md",
        "--evidence", "records/20261217_032100_notes-part-a.md",
        "--evidence", "records/zzz-毫无关系的名字.md",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const doctor = await runInProcess(["--root", project.root, "doctor", "--json"]);
      expect(doctor.code).toBe(1);
      const parsed = JSON.parse(doctor.out) as {
        errors: Array<{
          code: string;
          evidence: string;
          message: string;
          candidates?: string[];
        }>;
      };
      const missing = parsed.errors.filter((item) => item.code === "evidence-missing");
      expect(missing).toHaveLength(3);

      const shortName = missing.find((item) => item.evidence === "records/b-短名.md");
      expect(shortName?.message).toContain("疑似实文件");
      expect(shortName?.message).toContain("records/b-—-短名（括号）.md");
      expect(shortName?.candidates).toContain("records/b-—-短名（括号）.md");

      const longName = missing.find((item) =>
        item.evidence === "records/20261217_032100_notes-part-a.md",
      );
      expect(longName?.message).toContain("records/20261217_032100_notes-—-part-a（首样本）.md");
      expect(longName?.candidates).toContain("records/20261217_032100_notes-—-part-a（首样本）.md");

      const unrelated = missing.find((item) => item.evidence === "records/zzz-毫无关系的名字.md");
      expect(unrelated?.message).not.toContain("疑似实文件");
      expect(unrelated?.candidates).toBeUndefined();
    } finally {
      project.cleanup();
    }
  });
});

describe("MCP log 透出写入警告", () => {
  test("缺失证据经 MCP log 写入时 structuredContent 带 warnings 且结构不变", async () => {
    const project = await initProject("mcpev");
    try {
      const proc = Bun.spawn({
        cmd: [process.execPath, CLI, "--root", project.root, "mcp"],
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
      const requests = [
        {
          jsonrpc: "2.0", id: 1, method: "initialize",
          params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "0" } },
        },
        {
          jsonrpc: "2.0", id: 2, method: "tools/call",
          params: {
            name: "log",
            arguments: {
              title: "MCP 缺证据实验", id: "exp-mcp-ev", dir: "dir-one",
              evidence: ["records/mcp-nope.md"],
            },
          },
        },
      ];
      proc.stdin.write(`${requests.map((request) => JSON.stringify(request)).join("\n")}\n`);
      proc.stdin.end();
      const stdout = await new Response(proc.stdout).text();
      const code = await proc.exited;
      expect(code).toBe(0);
      const responses = stdout.split("\n").map((line) => line.trim()).filter(Boolean)
        .map((line) => JSON.parse(line) as { id?: number; result?: Record<string, unknown> });
      const logged = responses.find((item) => item.id === 2)?.result as
        | { structuredContent: { ok: boolean; command: string; node: { id: string }; warnings?: Array<{ evidence: string }> } }
        | undefined;
      expect(logged?.structuredContent.ok).toBe(true);
      expect(logged?.structuredContent.command).toBe("log");
      expect(logged?.structuredContent.node.id).toBe("exp-mcp-ev");
      expect(logged?.structuredContent.warnings).toHaveLength(1);
      expect(logged?.structuredContent.warnings?.[0]?.evidence).toBe("records/mcp-nope.md");
      expect(existsSync(join(project.root, ".cairn", "nodes", "exp-mcp-ev.md"))).toBe(true);
    } finally {
      project.cleanup();
    }
  });
});

describe("审查回归补充（斜杠命名空间 / tmpdir 归一 / 多根歧义 / 上限）", () => {
  test("斜杠形态未配置命名空间警告与 doctor evidence-unmapped 同口径（含同批统计）", () => {
    const project = tempDir("cairn-evns-");
    try {
      const config = configWith();
      // 单条：首段在项目根下不存在 → unmapped 警告（与冒号形态一致）。
      const slash = classifyEvidenceForWrite(project.root, config, "memory/note.md", new Set());
      expect(slash.status).toBe("warn");
      expect(slash.reason).toContain("namespace memory 未配置 evidenceRoots");
      expect(slash.reason).toContain("evidence-unmapped");
      expect(slash.reason).toContain("evidenceRoots.memory");

      // 同批 ≥5 条缺失且零命中、目录存在时，统计分支同样落到 unmapped。
      mkdirSync(join(project.root, "memdir"), { recursive: true });
      const batch = ["memdir/a1.md", "memdir/a2.md", "memdir/a3.md", "memdir/a4.md", "memdir/a5.md"];
      const warnings = guardEvidenceForWrite(project.root, config, batch, new Set());
      expect(warnings).toHaveLength(5);
      expect(warnings.every((item) => item.reason.includes("evidence-unmapped"))).toBe(true);
      const single = classifyEvidenceForWrite(project.root, config, "memdir/a1.md", new Set());
      expect(single.reason).not.toContain("evidence-unmapped");
    } finally {
      project.cleanup();
    }
  });

  test("tmpdir 缺失绝对路径：symlink 祖先与尾斜杠都追加临时目录提示", () => {
    const project = tempDir("cairn-evtmpsym-");
    const realTmp = tempDir("cairn-evtmpreal-");
    const home = mkdtempSync(join(homedir(), ".cairn-evtmplink-"));
    try {
      writeFileSync(join(realTmp.root, "real.md"), "x\n");
      const link = join(home, "linktmp");
      symlinkSync(realTmp.root, link);
      const config = configWith();

      const missingViaLink = classifyEvidenceForWrite(
        project.root, config, join(link, "missing.md"), new Set(),
      );
      expect(missingViaLink.status).toBe("warn");
      expect(missingViaLink.reason).toContain("临时目录");

      const missingTrailingSlash = classifyEvidenceForWrite(
        project.root, config, `${join(link, "missing.md")}/`, new Set(),
      );
      expect(missingTrailingSlash.status).toBe("warn");
      expect(missingTrailingSlash.reason).toContain("临时目录");

      const existingViaLink = classifyEvidenceForWrite(
        project.root, config, join(link, "real.md"), new Set(),
      );
      expect(existingViaLink.status).toBe("warn");
      expect(existingViaLink.reason).toContain("临时目录");
      expect(existingViaLink.reason).not.toContain("证据目标不存在");
    } finally {
      project.cleanup();
      realTmp.cleanup();
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("多根同名在写入时警告 ambiguous（单候选仍放行）", () => {
    const project = tempDir("cairn-evamb-");
    const extA = tempDir("cairn-evamb-a-");
    const extB = tempDir("cairn-evamb-b-");
    try {
      writeFileSync(join(extA.root, "shared.md"), "a\n");
      writeFileSync(join(extB.root, "shared.md"), "b\n");
      writeFileSync(join(extB.root, "only-b.md"), "b\n");
      const config = configWith({ aroot: extA.root, broot: extB.root });

      const ambiguous = classifyEvidenceForWrite(project.root, config, "shared.md", new Set());
      expect(ambiguous.status).toBe("warn");
      expect(ambiguous.reason).toContain("多个已注册根");
      expect(ambiguous.reason).toContain("evidence-ambiguous");

      const single = classifyEvidenceForWrite(project.root, config, "only-b.md", new Set());
      expect(single.status).toBe("ok");
    } finally {
      project.cleanup();
      extA.cleanup();
      extB.cleanup();
    }
  });

  test("结论 --evidence 替换警告与占位硬拒、fnd 新建占位硬拒、verdict --evidence-append 同守卫；--json 既有键保留", async () => {
    const project = await initProject("reviewfix");
    try {
      const created = await runInProcess([
        "--root", project.root, "fnd", "结论一", "--id", "fnd-rx",
        "--evidence", "runs://seed",
      ]);
      expect(created.code, created.err).toBe(0);

      const replaced = await runInProcess([
        "--root", project.root, "edit", "fnd-rx", "--evidence", "records/fnd-replace-nope.md",
      ]);
      expect(replaced.code, replaced.err).toBe(0);
      expect(replaced.out).toContain("[evidence-write-warn]");

      const placeholder = await runInProcess([
        "--root", project.root, "edit", "fnd-rx", "--force", "--evidence", "records/<待填>.md",
      ]);
      expect(placeholder.code).toBe(1);
      expect(placeholder.err).toContain("占位");
      let finding = Store.open(project.root).nodes.get("fnd-rx");
      if (finding?.kind !== "finding") throw new Error("unexpected");
      expect(finding.evidence).toEqual(["records/fnd-replace-nope.md"]);

      const badCreate = await runInProcess([
        "--root", project.root, "fnd", "坏结论", "--id", "fnd-bad",
        "--evidence", "records/<本次记录>.md",
      ]);
      expect(badCreate.code).toBe(1);
      expect(Store.open(project.root).nodes.has("fnd-bad")).toBe(false);

      const logged = await runInProcess([
        "--root", project.root, "log", "待判实验", "--id", "exp-rx",
        "--dir", "dir-one", "--verdict", "open",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const appended = await runInProcess([
        "--root", project.root, "verdict", "exp-rx", "inconclusive",
        "--result", "追加证据", "--evidence-append", "records/verdict-nope.md",
      ]);
      expect(appended.code, appended.err).toBe(0);
      expect(appended.out).toContain("[evidence-write-warn]");

      const rejected = await runInProcess([
        "--root", project.root, "verdict", "exp-rx", "support",
        "--evidence-append", "records/<待填>.md",
      ]);
      expect(rejected.code).toBe(1);
      const experiment = Store.open(project.root).nodes.get("exp-rx");
      if (experiment?.kind !== "experiment") throw new Error("unexpected");
      expect(experiment.verdict).toBe("inconclusive");
      expect(experiment.evidence).toEqual(["records/verdict-nope.md"]);

      // --json 加法：edit/verdict/fnd(new) 既有键保留。
      const editJson = await runInProcess([
        "--root", project.root, "--json", "edit", "fnd-rx", "--evidence-append", "records/fnd-json-nope.md",
      ]);
      expect(editJson.code, editJson.err).toBe(0);
      const editParsed = JSON.parse(editJson.out) as Record<string, unknown>;
      expect(Object.keys(editParsed)).toEqual(expect.arrayContaining(["ok", "command", "node"]));
      expect(editParsed.warnings).toHaveLength(1);

      const fndJson = await runInProcess([
        "--root", project.root, "--json", "fnd", "结论JSON", "--id", "fnd-json",
        "--evidence", "records/fnd-json-nope.md",
      ]);
      expect(fndJson.code, fndJson.err).toBe(0);
      const fndParsed = JSON.parse(fndJson.out) as Record<string, unknown>;
      expect(Object.keys(fndParsed)).toEqual(expect.arrayContaining(["ok", "command", "kind", "node"]));
      expect(fndParsed.warnings).toHaveLength(1);
    } finally {
      project.cleanup();
    }
  });

  test("doctor 近邻：已配置根按真实目录扫描并格式化 ns: 路径；不可读目录静默；ambiguous 不受近邻影响", async () => {
    const project = await initProject("doctornear2");
    const external = tempDir("cairn-near-ext-");
    const extA = tempDir("cairn-near-amb-a-");
    const extB = tempDir("cairn-near-amb-b-");
    try {
      writeEvidenceFile(external.root, "records/note-2026.md");
      writeEvidenceFile(extA.root, "shared.md");
      writeEvidenceFile(extB.root, "shared.md");
      // 父路径 components 中有一段是普通文件 → readdir 必失败（不可读）确定性复现。
      writeFileSync(join(project.root, "blocked"), "not a dir\n");
      writeConfigEv(project.root, { ext: external.root, aroot: extA.root, broot: extB.root });

      const logged = await runInProcess([
        "--root", project.root, "log", "近邻实验二", "--id", "exp-near2",
        "--dir", "dir-one", "--verdict", "open",
        "--evidence", "ext/records/note-2025.md",
        "--evidence", "blocked/sub/note.md",
        "--evidence", "shared.md",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const doctor = await runInProcess(["--root", project.root, "doctor", "--json"]);
      expect(doctor.code).toBe(1);
      const parsed = JSON.parse(doctor.out) as {
        errors: Array<{ code: string; evidence: string; message: string; candidates?: string[] }>;
      };

      const configured = parsed.errors.find((item) => item.evidence === "ext/records/note-2025.md");
      expect(configured?.code).toBe("evidence-missing");
      expect(configured?.message).toContain("疑似实文件");
      expect(configured?.candidates).toContain("ext:records/note-2026.md");

      const unreadable = parsed.errors.find((item) => item.evidence === "blocked/sub/note.md");
      expect(unreadable?.code).toBe("evidence-missing");
      expect(unreadable?.message).not.toContain("疑似实文件");
      expect(unreadable?.candidates).toBeUndefined();

      const ambiguous = parsed.errors.find((item) => item.code === "evidence-ambiguous");
      expect(ambiguous?.evidence).toBe("shared.md");
      expect(ambiguous?.message).not.toContain("疑似实文件");
    } finally {
      project.cleanup();
      external.cleanup();
      extA.cleanup();
      extB.cleanup();
    }
  });

  test("doctor 近邻上限：超大目录跳过近邻提示（性能约束回归）", async () => {
    const project = await initProject("doctorbig");
    try {
      mkdirSync(join(project.root, "records-big"), { recursive: true });
      for (let index = 0; index <= 1000; index++) {
        writeFileSync(join(project.root, "records-big", `f-${String(index).padStart(4, "0")}.md`), "x\n");
      }
      const logged = await runInProcess([
        "--root", project.root, "log", "大目录实验", "--id", "exp-bigdir",
        "--dir", "dir-one", "--verdict", "open", "--evidence", "records-big/zzz-target.md",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const doctor = await runInProcess(["--root", project.root, "doctor", "--json"]);
      expect(doctor.code).toBe(1);
      const parsed = JSON.parse(doctor.out) as {
        errors: Array<{ code: string; evidence: string; message: string; candidates?: string[] }>;
      };
      const missing = parsed.errors.find((item) => item.evidence === "records-big/zzz-target.md");
      expect(missing?.code).toBe("evidence-missing");
      expect(missing?.message).not.toContain("疑似实文件");
      expect(missing?.candidates).toBeUndefined();
    } finally {
      project.cleanup();
    }
  });
});

function writeConfigEv(root: string, evidenceRoots: Record<string, string>): void {
  writeFileSync(
    join(root, ".cairn", "config.json"),
    `${JSON.stringify({ version: 1, name: "evwrite", conditions: {}, evidenceRoots }, null, 2)}\n`,
  );
}
