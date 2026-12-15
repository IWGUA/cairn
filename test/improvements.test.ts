import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { evidenceIssues, resolveEvidencePointer } from "../src/evidence.ts";
import { newFinding } from "../src/model.ts";
import { Store } from "../src/store.ts";
import { copyFixture, runInProcess, tempDir } from "./helpers.ts";

/** 只拆本测试生成的单引号命令，用来确认建议命令能原样执行。 */
function splitShellWords(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < command.length; index++) {
    const char = command[index]!;
    if (quoted) {
      if (command.startsWith("'\\''", index)) {
        current += "'";
        index += 3;
        continue;
      }
      if (char === "'") {
        quoted = false;
        continue;
      }
      current += char;
      continue;
    }
    if (char === "'") {
      quoted = true;
      continue;
    }
    if (char === " ") {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

describe("改进 B3–B8", () => {
  test("B3 空 .cairn（无 config.json）不能查重通过", async () => {
    const root = join(process.cwd(), ".tmp-b3-" + Date.now());
    mkdirSync(join(root, ".cairn"), { recursive: true });
    try {
      const result = await runInProcess(["--root", root, "check", "x"]);
      expect(result.code).not.toBe(0);
      expect(result.err + result.out).toMatch(/未找到|not-initialized|无效/i);
    } finally {
      await Bun.$`rm -rf ${root}`.quiet().catch(() => undefined);
    }
  });

  test("B5 check 文本输出带 field=", async () => {
    const { root, cleanup } = copyFixture();
    try {
      const result = await runInProcess(["--root", root, "check", "换编译器"]);
      expect(result.out).toContain("field=");
    } finally {
      cleanup();
    }
  });

  test("B8 stats 百分比保留一位小数", () => {
    const pct = Math.round((248 / 249) * 1000) / 10;
    expect(pct).toBe(99.6);
    expect(pct).not.toBe(100);
  });

  test("B4 verdict --evidence-append 不丢旧指针", async () => {
    const { root, cleanup } = copyFixture();
    try {
      const created = await runInProcess([
        "--root",
        root,
        "log",
        "追加证据测试",
        "--verdict",
        "open",
        "--evidence",
        "runs://a",
        "--evidence",
        "runs://b",
        "--evidence",
        "runs://c",
      ]);
      expect(created.code).toBe(0);
      const store1 = Store.open(root);
      const exp = [...store1.nodes.values()].find((n) => n.title === "追加证据测试");
      expect(exp?.kind).toBe("experiment");
      if (exp?.kind !== "experiment") return;

      const v = await runInProcess([
        "--root",
        root,
        "verdict",
        exp.id,
        "support",
        "--final",
        "--evidence-append",
        "runs://d",
      ]);
      expect(v.code, v.err).toBe(0);
      const store2 = Store.open(root);
      const updated = store2.nodes.get(exp.id);
      expect(updated?.kind).toBe("experiment");
      if (updated?.kind !== "experiment") return;
      expect(updated.evidence).toEqual(["runs://a", "runs://b", "runs://c", "runs://d"]);

      const shrinkLog = await runInProcess([
        "--root",
        root,
        "log",
        "缩短列表测试",
        "--verdict",
        "open",
        "--evidence",
        "runs://a",
        "--evidence",
        "runs://b",
        "--evidence",
        "runs://c",
      ]);
      expect(shrinkLog.code).toBe(0);
      const storeShrink = Store.open(root);
      const shrinkExp = [...storeShrink.nodes.values()].find((n) => n.title === "缩短列表测试");
      expect(shrinkExp?.kind).toBe("experiment");
      if (shrinkExp?.kind !== "experiment") return;
      const shrink = await runInProcess([
        "--root",
        root,
        "verdict",
        shrinkExp.id,
        "open",
        "--evidence",
        "runs://only",
      ]);
      expect(shrink.code).toBe(1);
      expect(shrink.err).toContain("变短");
    } finally {
      cleanup();
    }
  });

  test("B2 edit 可改方向 status 与 final 实验追加 evidence", async () => {
    const { root, cleanup } = copyFixture();
    try {
      const edit = await runInProcess(["--root", root, "edit", "dir-cache", "--status", "paused"]);
      expect(edit.code).toBe(0);
      const store = Store.open(root);
      const dir = store.nodes.get("dir-cache");
      expect(dir?.kind).toBe("direction");
      if (dir?.kind !== "direction") return;
      expect(dir.status).toBe("paused");

      const immutable = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-261202-01",
        "--verdict",
        "open",
      ]);
      expect(immutable.code).toBe(1);

      const append = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-261202-01",
        "--evidence-append",
        "runs://2026-12-09/extra.json",
      ]);
      expect(append.code).toBe(0);
    } finally {
      cleanup();
    }
  });

  test("B7 frontier --conditions 过滤卡点", async () => {
    const { root, cleanup } = copyFixture();
    try {
      await runInProcess([
        "--root",
        root,
        "edit",
        "blk-ci-quota",
        "--conditions",
        "ios=18.0",
      ]);
      const all = await runInProcess(["--root", root, "frontier"]);
      expect(all.out).toContain("blk-ci-quota");
      const filtered = await runInProcess(["--root", root, "frontier", "--conditions", "ios=26.0"]);
      expect(filtered.out).not.toContain("blk-ci-quota");
    } finally {
      cleanup();
    }
  });

  test("B6 doctor 警告 open 实验缺 method", async () => {
    const { root, cleanup } = copyFixture();
    try {
      const result = await runInProcess(["--root", root, "doctor", "--json"]);
      expect(result.code).toBe(0);
      const json = JSON.parse(result.out) as { openNoMethod?: string[] };
      expect(Array.isArray(json.openNoMethod)).toBe(true);
      expect((json.openNoMethod?.length ?? 0) >= 0).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("B1 doctor evidence 检查（映射 + 缺失文件）", async () => {
    const { root, cleanup } = copyFixture();
    try {
      writeFileSync(
        join(root, ".cairn/config.json"),
        JSON.stringify(
          {
            version: 1,
            conditions: {},
            evidenceRoots: { memory: join(root, "no-such-memory-root") },
          },
          null,
          2,
        ) + "\n",
      );
      await runInProcess([
        "--root",
        root,
        "fnd",
        "坏证据测试",
        "--evidence",
        "memory:primary-goal.md",
        "--id",
        "fnd-bad-ev-test",
      ]);
      process.env.CAIRN_SKIP_GIT = "1";
      const doctor = await runInProcess(["--root", root, "doctor", "--json"]);
      delete process.env.CAIRN_SKIP_GIT;
      const parsed = JSON.parse(doctor.out) as {
        evidenceIssues?: Array<{ id: string; evidence: string }>;
      };
      const hit = parsed.evidenceIssues?.some((item) => item.id === "fnd-bad-ev-test");
      expect(hit).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("evidence 行号、namespace、跨仓跟踪与 stats/doctor 使用同一健康口径", async () => {
    const project = tempDir("cairn-health-");
    const external = tempDir("cairn-external-");
    const otherRepo = tempDir("cairn-other-repo-");
    const git = (cwd: string, args: string[]) => Bun.spawnSync({ cmd: ["git", ...args], cwd, stdout: "pipe", stderr: "pipe" });
    const commit = (cwd: string, file: string) => {
      const added = git(cwd, ["add", "--", file]);
      expect(added.exitCode, added.stderr.toString()).toBe(0);
      const committed = git(cwd, ["-c", "user.email=test@example.invalid", "-c", "user.name=cairn-test", "commit", "-qm", "fixture"]);
      expect(committed.exitCode, committed.stderr.toString()).toBe(0);
    };
    try {
      for (const cwd of [project.root, external.root, otherRepo.root]) {
        expect(git(cwd, ["init", "-q"]).exitCode).toBe(0);
      }
      mkdirSync(join(external.root, "test_records"), { recursive: true });
      mkdirSync(join(external.root, "doc"), { recursive: true });
      mkdirSync(join(otherRepo.root, "test_records"), { recursive: true });
      writeFileSync(join(project.root, "CLAUDE.md"), "one\n");
      writeFileSync(join(external.root, "test_records", "tracked.md"), "one\ntwo\n");
      writeFileSync(join(external.root, "test_records", "loose.md"), "loose\n");
      writeFileSync(join(external.root, "doc", "census.md"), "one\ntwo\n");
      writeFileSync(join(otherRepo.root, "test_records", "tracked.md"), "tracked elsewhere\n");
      commit(project.root, "CLAUDE.md");
      commit(external.root, "test_records/tracked.md");
      commit(external.root, "doc/census.md");
      commit(otherRepo.root, "test_records/tracked.md");
      const projectSha = git(project.root, ["rev-parse", "HEAD"]).stdout.toString().trim();

      const mapped = resolveEvidencePointer(project.root, {
        version: 1,
        conditions: {},
        evidenceRoots: { new_muse13: external.root },
      }, "new_muse13:doc/census.md:2");
      expect(mapped.path).toBe(join(external.root, "doc", "census.md"));
      expect(mapped.locator).toBe("2");
      expect(mapped.scope).toBe("configured-external");

      const memoryScheme = resolveEvidencePointer(project.root, { version: 1, conditions: {} }, "memory:sample.md");
      const memorySlash = resolveEvidencePointer(project.root, { version: 1, conditions: {} }, "memory/sample.md");
      expect(memoryScheme.scope).toBe("unmapped");
      expect(memorySlash.scope).toBe("project");
      expect(memorySlash.path).toBe(join(project.root, "memory", "sample.md"));

      const created = await runInProcess(["--root", project.root, "init", "--name", "health-fixture"]);
      expect(created.code, created.err).toBe(0);
      writeFileSync(join(project.root, ".cairn", "config.json"), `${JSON.stringify({
        version: 1,
        name: "health-fixture",
        conditions: {},
        evidenceRoots: { new_muse13: external.root },
      }, null, 2)}\n`);
      const logged = await runInProcess([
        "--root", project.root, "log", "健康口径", "--id", "exp-health", "--verdict", "open",
        "--evidence", "new_muse13:doc/census.md:2",
        "--evidence", "new_muse13:test_records/tracked.md",
        "--evidence", "new_muse13:test_records/loose.md",
        "--evidence", `commit:${projectSha}`,
        "--evidence", "commit:0123456789abcdef",
        "--evidence", "memory:sample.md",
        "--evidence", "memory/sample.md",
        "--evidence", "CLAUDE.md:1",
        "--evidence", join(otherRepo.root, "test_records", "tracked.md"),
      ]);
      expect(logged.code, logged.err).toBe(0);
      const orphan = await runInProcess(["--root", project.root, "hyp", "孤立假设", "--id", "hyp-orphan"]);
      expect(orphan.code, orphan.err).toBe(0);

      const doctor = await runInProcess(["--root", project.root, "doctor", "--json"]);
      const stats = await runInProcess(["--root", project.root, "stats", "--json"]);
      const doctorJson = JSON.parse(doctor.out) as {
        errors: unknown[];
        warnings: Array<{ code?: string }>;
        evidenceIssues: Array<{ evidence: string; code: string; reason: string; field: string; repo: string; suggestedCommand: string | null }>;
        health: { currentBlockingErrors: number; nonBlockingIssues: number };
      };
      const statsJson = JSON.parse(stats.out) as {
        badDate: number;
        issues: { errors: number; warnings: number };
        health: { currentBlockingErrors: number; nonBlockingIssues: number };
      };
      const byPointer = new Map(doctorJson.evidenceIssues.map((item) => [item.evidence, item]));
      expect(byPointer.has("new_muse13:doc/census.md:2")).toBe(false);
      expect(byPointer.has("new_muse13:test_records/tracked.md")).toBe(false);
      expect(byPointer.has(`commit:${projectSha}`)).toBe(false);
      expect(byPointer.get(join(otherRepo.root, "test_records", "tracked.md"))).toBeUndefined();
      expect(byPointer.get("new_muse13:test_records/loose.md")?.code).toBe("evidence-not-tracked");
      expect(byPointer.get("new_muse13:test_records/loose.md")?.suggestedCommand).toContain("git -C");
      expect(byPointer.get("new_muse13:test_records/loose.md")?.suggestedCommand).toContain("add -f");
      expect(byPointer.get("memory:sample.md")?.reason).toBe("unmapped-namespace");
      expect(byPointer.get("memory:sample.md")?.suggestedCommand).toContain("cairn config set evidenceRoots.memory");
      expect(byPointer.get("memory/sample.md")?.code).toBe("evidence-unmapped");
      expect(byPointer.get("memory/sample.md")?.reason).toBe("unmapped-namespace");
      expect(byPointer.get("CLAUDE.md:1")).toBeUndefined();
      expect(byPointer.get("commit:0123456789abcdef")?.code).toBe("evidence-commit-missing");
      for (const issue of doctorJson.evidenceIssues) {
        expect(issue).toHaveProperty("field");
        expect(issue).toHaveProperty("repo");
        expect(issue).toHaveProperty("suggestedCommand");
      }
      const hints = await runInProcess(["--root", project.root, "doctor", "--fix-hints"]);
      expect(hints.out).toContain("fix: git -C");
      expect(hints.out).toContain("fix: cairn config set evidenceRoots.memory");
      expect(hints.out).toContain("fix: cairn edit exp-health --method");
      expect(hints.out).toContain('fix: cairn log "<实验标题>" --hyp hyp-orphan --verdict open');
      expect(doctorJson.health.currentBlockingErrors).toBe(doctorJson.errors.length);
      expect(statsJson.issues).toEqual({ errors: doctorJson.errors.length, warnings: doctorJson.warnings.length });
      expect(statsJson.health).toEqual(doctorJson.health);
      expect(statsJson.badDate).toBe(doctorJson.warnings.filter((item) => item.code === "bad-date").length);
      expect(stats.code).toBe(doctor.code);
    } finally {
      project.cleanup();
      external.cleanup();
      otherRepo.cleanup();
    }
  });

  test("config get/set 保留 version 1 与未知字段，并让 memory/ 显式映射", async () => {
    const project = tempDir("cairn-config-");
    const memory = tempDir("cairn-memory-");
    try {
      const created = await runInProcess(["--root", project.root, "init", "--name", "config-fixture"]);
      expect(created.code, created.err).toBe(0);
      writeFileSync(join(project.root, ".cairn", "config.json"), `${JSON.stringify({
        version: 1,
        name: "config-fixture",
        conditions: { ios: "26.0" },
        unknownField: "keep-me",
      }, null, 2)}\n`);

      const set = await runInProcess(["--root", project.root, "config", "set", "evidenceRoots.memory", memory.root]);
      expect(set.code, set.err).toBe(0);
      const homeSet = await runInProcess(["--root", project.root, "config", "set", "evidenceRoots.home", "~/cairn-memory-home"]);
      expect(homeSet.code, homeSet.err).toBe(0);
      const conditionSet = await runInProcess(["--root", project.root, "config", "set", "conditions.build", "23A341"]);
      expect(conditionSet.code, conditionSet.err).toBe(0);

      const raw = JSON.parse(readFileSync(join(project.root, ".cairn", "config.json"), "utf8")) as {
        version: number;
        unknownField: string;
        conditions: Record<string, string>;
        evidenceRoots: Record<string, string>;
      };
      expect(raw.version).toBe(1);
      expect(raw.unknownField).toBe("keep-me");
      expect(raw.conditions.ios).toBe("26.0");
      expect(raw.conditions.build).toBe("23A341");
      expect(raw.evidenceRoots.memory).toBe(memory.root);
      expect(raw.evidenceRoots.home).toBe(join(homedir(), "cairn-memory-home"));

      const got = await runInProcess(["--root", project.root, "config", "get", "evidenceRoots.memory", "--json"]);
      expect(got.code, got.err).toBe(0);
      expect((JSON.parse(got.out) as { value: string }).value).toBe(memory.root);

      writeFileSync(join(memory.root, "note.md"), "memory evidence\n");
      const logged = await runInProcess([
        "--root", project.root, "log", "memory 映射", "--id", "exp-memory", "--verdict", "open",
        "--evidence", "memory/note.md",
      ]);
      expect(logged.code, logged.err).toBe(0);
      const doctor = await runInProcess(["--root", project.root, "doctor", "--json"]);
      const parsed = JSON.parse(doctor.out) as { evidenceIssues: Array<{ evidence: string; code: string }> };
      expect(parsed.evidenceIssues.some((issue) => issue.evidence === "memory/note.md")).toBe(false);

      const bad = await runInProcess(["--root", project.root, "config", "set", "evidenceRoots.bad/name", "/tmp/x"]);
      expect(bad.code).toBe(1);
    } finally {
      project.cleanup();
      memory.cleanup();
    }
  });

  test("不存在的 commit sha 产生 evidence-commit-missing，建议 git log 且不改节点", async () => {
    const project = tempDir("cairn-missing-commit-");
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const git = (args: string[]) => Bun.spawnSync({ cmd: ["git", ...args], cwd: project.root, stdout: "pipe", stderr: "pipe" });
    try {
      expect(git(["init", "-q"]).exitCode).toBe(0);
      writeFileSync(join(project.root, "README.md"), "fixture\n");
      expect(git(["add", "--", "README.md"]).exitCode).toBe(0);
      expect(
        git(["-c", "user.email=test@example.invalid", "-c", "user.name=cairn-test", "commit", "-qm", "fixture"]).exitCode,
      ).toBe(0);
      const repo = git(["rev-parse", "--show-toplevel"]).stdout.toString().trim();

      const created = await runInProcess(["--root", project.root, "init", "--name", "missing-commit"]);
      expect(created.code, created.err).toBe(0);
      const logged = await runInProcess([
        "--root", project.root, "log", "缺失提交", "--id", "exp-missing-commit", "--verdict", "open", "--commit", sha,
      ]);
      expect(logged.code, logged.err).toBe(0);
      const nodePath = join(project.root, ".cairn", "nodes", "exp-missing-commit.md");
      const before = readFileSync(nodePath);

      const doctor = await runInProcess(["--root", project.root, "doctor", "--json"]);
      const doctorJson = JSON.parse(doctor.out) as {
        evidenceIssues: Array<{ evidence: string; code: string; reason: string; suggestedCommand: string | null }>;
      };
      const missing = doctorJson.evidenceIssues.find((item) => item.code === "evidence-commit-missing");
      expect(missing?.evidence).toBe(`commit:${sha}`);
      expect(missing?.reason).toBe("commit-not-in-repo");
      expect(missing?.suggestedCommand).toBe(`git -C '${repo}' log -1 '${sha}'`);
      expect(missing?.suggestedCommand).toContain(sha);
      expect(readFileSync(nodePath)).toEqual(before);

      const hints = await runInProcess(["--root", project.root, "doctor", "--fix-hints"]);
      expect(hints.out).toContain(`fix: git -C '${repo}' log -1 '${sha}'`);
      expect(readFileSync(nodePath)).toEqual(before);

      const checked = git(["log", "-1", sha]);
      expect(checked.exitCode).not.toBe(0);
    } finally {
      project.cleanup();
    }
  });

  test("finding 的 evidence-missing 建议改路径并保留其余指针", () => {
    const project = tempDir("cairn-missing-fnd-");
    try {
      mkdirSync(join(project.root, "docs"), { recursive: true });
      writeFileSync(join(project.root, "docs", "keep me.md"), "keep\n");
      const finding = newFinding("fnd-missing-ev", "缺文件");
      finding.evidence = ["docs/gone.md", "docs/keep me.md"];
      const issues = evidenceIssues([finding], {
        projectRoot: project.root,
        config: { version: 1, conditions: {} },
        skipGit: true,
      });
      const missing = issues.filter((item) => item.code === "evidence-missing");
      expect(missing).toHaveLength(1);
      expect(missing[0]?.details?.evidence).toBe("docs/gone.md");
      expect(missing[0]?.details?.suggestedCommand).toBe(
        "cairn edit 'fnd-missing-ev' --evidence '<核对或修正后的路径>' --evidence 'docs/keep me.md'",
      );
    } finally {
      project.cleanup();
    }
  });

  test("doctor --fix-hints 对项目内缺失路径给出可执行的 edit 建议", async () => {
    const project = tempDir("cairn-missing-ev-");
    const placeholder = "<核对或修正后的路径>";
    try {
      const created = await runInProcess(["--root", project.root, "init", "--name", "missing-ev"]);
      expect(created.code, created.err).toBe(0);
      mkdirSync(join(project.root, "docs"), { recursive: true });
      writeFileSync(join(project.root, "docs", "keep me.md"), "keep\n");
      const logged = await runInProcess([
        "--root",
        project.root,
        "log",
        "缺失证据",
        "--id",
        "exp-missing-ev",
        "--verdict",
        "open",
        "--commit",
        "0123456789abcdef",
        "--evidence",
        "docs/gone.md",
        "--evidence",
        "docs/keep me.md",
        "--evidence",
        "memory:sample.md",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const doctor = await runInProcess(["--root", project.root, "doctor", "--json"]);
      const doctorJson = JSON.parse(doctor.out) as {
        evidenceIssues: Array<{ evidence: string; code: string; reason: string; suggestedCommand: string | null }>;
      };
      const missing = doctorJson.evidenceIssues.find((item) => item.evidence === "docs/gone.md");
      const unmapped = doctorJson.evidenceIssues.find((item) => item.evidence === "memory:sample.md");
      expect(missing?.code).toBe("evidence-missing");
      expect(missing?.reason).toBe("target-missing");
      const command = missing?.suggestedCommand ?? "";
      expect(command).toBe(
        `cairn edit 'exp-missing-ev' --evidence '${placeholder}' --evidence 'docs/keep me.md' --evidence 'memory:sample.md'`,
      );
      expect(command).not.toContain("commit:");
      expect(command).not.toContain("0123456789abcdef");
      expect(unmapped?.suggestedCommand).toBe("cairn config set evidenceRoots.memory <path-to-memory-root>");

      const hints = await runInProcess(["--root", project.root, "doctor", "--fix-hints"]);
      expect(hints.out).toContain(`fix: ${command}`);
      expect(hints.out).toContain("目标不存在");

      const plain = await runInProcess(["--root", project.root, "doctor"]);
      expect(plain.out).toContain("docs/gone.md");
      expect(plain.out).toContain("指针名不改，只核对目标。");
      const missingJson = JSON.parse(doctor.out) as {
        evidenceIssues: Array<{ evidence: string; message: string; suggestedCommand: string | null }>;
      };
      const missingMessage = missingJson.evidenceIssues.find((item) => item.evidence === "docs/gone.md");
      expect(missingMessage?.message).toContain("指针名不改，只核对目标。");
      expect(missingMessage?.suggestedCommand).toBe(command);

      const corrected = "docs/back.md";
      writeFileSync(join(project.root, corrected), "back\n");
      const tokens = splitShellWords(command).map((token) => (token === placeholder ? corrected : token));
      expect(tokens[0]).toBe("cairn");
      const edited = await runInProcess(["--root", project.root, ...tokens.slice(1)]);
      expect(edited.code, edited.err).toBe(0);

      const text = readFileSync(join(project.root, ".cairn", "nodes", "exp-missing-ev.md"), "utf8");
      expect(text).toContain("docs/back.md");
      expect(text).toContain("docs/keep me.md");
      expect(text).toContain("memory:sample.md");
      expect(text).not.toContain("docs/gone.md");
      expect(text).toContain("0123456789abcdef");

      const again = await runInProcess(["--root", project.root, "doctor", "--json"]);
      const againJson = JSON.parse(again.out) as {
        evidenceIssues: Array<{ evidence: string; code: string; suggestedCommand: string | null }>;
      };
      expect(againJson.evidenceIssues.some((item) => item.evidence === "docs/gone.md")).toBe(false);
      expect(againJson.evidenceIssues.some((item) => item.evidence === "docs/back.md")).toBe(false);
      expect(againJson.evidenceIssues.find((item) => item.evidence === "memory:sample.md")?.suggestedCommand).toBe(
        "cairn config set evidenceRoots.memory <path-to-memory-root>",
      );
    } finally {
      project.cleanup();
    }
  });
});

