import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Store } from "../src/store.ts";
import { copyFixture, runInProcess, tempDir } from "./helpers.ts";

describe("记录命令", () => {
  test("A6 一条 log 命令从开实验写到定案，耗时 < 30 秒", async () => {
    const { root, cleanup } = copyFixture();
    try {
      const startedAt = performance.now();
      const result = await runInProcess([
        "--root",
        root,
        "log",
        "缓存键加盐实验",
        "--dir",
        "dir-cache",
        "--hyp",
        "hyp-cache-prod",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "runner=small",
        "--conditions",
        "jobs=2",
        "--evidence",
        "runs://2026-12-09/salt.json",
        "--hits",
        "blk-cache-shared",
        "--yields",
        "new:缓存 salt 无效",
      ]);
      const elapsed = performance.now() - startedAt;
      expect(result.code, result.err).toBe(0);
      expect(elapsed).toBeLessThan(30_000);
      expect(result.out).toContain("实验 · 否定 · 定案");
      expect(result.out).toContain("定案否定已记录");

      const store = Store.open(root);
      expect(store.nodes.size).toBe(51);
      const experiment = [...store.nodes.values()].find((node) => node.title === "缓存键加盐实验");
      expect(experiment?.kind).toBe("experiment");
      if (experiment?.kind === "experiment") {
        expect(experiment.direction).toEqual(["dir-cache"]);
        expect(experiment.hypothesis).toEqual(["hyp-cache-prod"]);
        expect(experiment.verdict).toBe("refute");
        expect(experiment.final).toBe(true);
        expect(experiment.conditions).toEqual(["runner=small", "jobs=2"]);
        expect(experiment.hits).toEqual(["blk-cache-shared"]);
        expect(experiment.yields.length).toBe(1);
        const finding = store.nodes.get(experiment.yields[0]!);
        expect(finding?.title).toBe("缓存 salt 无效");
      }
    } finally {
      cleanup();
    }
  });

  test("定案否定 / blocked / inconclusive / final 的校验会拦截", async () => {
    const { root, cleanup } = copyFixture();
    try {
      const noConditions = await runInProcess([
        "--root",
        root,
        "log",
        "缺条件",
        "--verdict",
        "refute",
        "--final",
        "--evidence",
        "runs://x",
      ]);
      expect(noConditions.code).toBe(1);
      expect(noConditions.err).toContain("conditions");

      const noEvidence = await runInProcess([
        "--root",
        root,
        "log",
        "缺证据",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "runner=small",
      ]);
      expect(noEvidence.code).toBe(1);
      expect(noEvidence.err).toContain("evidence");

      const blocked = await runInProcess(["--root", root, "log", "被卡住但没卡点", "--verdict", "blocked"]);
      expect(blocked.code).toBe(1);
      expect(blocked.err).toContain("卡点");

      const inconclusive = await runInProcess(["--root", root, "log", "不确定但没原因", "--verdict", "inconclusive"]);
      expect(inconclusive.code).toBe(1);
      expect(inconclusive.err).toContain("原因");

      const finalWithoutVerdict = await runInProcess(["--root", root, "log", "只有 final", "--final"]);
      expect(finalWithoutVerdict.code).toBe(1);
      expect(finalWithoutVerdict.err).toContain("--final");
    } finally {
      cleanup();
    }
  });

  test("verdict 更新未定案实验；可能补 hits 后改 blocked；已定案不可改写", async () => {
    const { root, cleanup } = copyFixture();
    try {
      const created = await runInProcess([
        "--root",
        root,
        "log",
        "待判实验",
        "--id",
        "exp-manual",
        "--date",
        "2026-12-09",
        "--dir",
        "dir-cache",
      ]);
      expect(created.code, created.err).toBe(0);

      const refuted = await runInProcess([
        "--root",
        root,
        "verdict",
        "exp-manual",
        "refute",
        "--conditions",
        "runner=small",
        "--evidence",
        "runs://manual",
      ]);
      expect(refuted.code, refuted.err).toBe(0);
      let node = Store.open(root).nodes.get("exp-manual");
      expect(node?.kind).toBe("experiment");
      if (node?.kind === "experiment") {
        expect(node.verdict).toBe("refute");
        expect(node.final).toBe(false);
      }

      const blockedWithoutHits = await runInProcess(["--root", root, "verdict", "exp-manual", "blocked"]);
      expect(blockedWithoutHits.code).toBe(1);
      expect(blockedWithoutHits.err).toContain("卡点");

      const blocked = await runInProcess([
        "--root",
        root,
        "verdict",
        "exp-manual",
        "blocked",
        "--hits",
        "blk-ci-quota",
      ]);
      expect(blocked.code, blocked.err).toBe(0);
      node = Store.open(root).nodes.get("exp-manual");
      if (node?.kind === "experiment") {
        expect(node.verdict).toBe("blocked");
        expect(node.final).toBe(false);
        expect(node.hits).toEqual(["blk-ci-quota"]);
      }

      const finalized = await runInProcess([
        "--root",
        root,
        "log",
        "已定案实验",
        "--id",
        "exp-final-test",
        "--date",
        "2026-12-09",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "runner=small",
        "--evidence",
        "runs://final",
      ]);
      expect(finalized.code, finalized.err).toBe(0);

      const rewrite = await runInProcess(["--root", root, "verdict", "exp-final-test", "support"]);
      expect(rewrite.code).toBe(1);
      expect(rewrite.err).toContain("已定案");
      expect(rewrite.err).toContain("判决不改写");
    } finally {
      cleanup();
    }
  });

  test("dir / hyp / blk / fnd 新建与引用解析", async () => {
    const { root, cleanup } = copyFixture();
    try {
      const dir = await runInProcess([
        "--root",
        root,
        "dir",
        "新方向",
        "--goal",
        "验证新路线",
        "--needs",
        "fnd-baseline-repro",
        "--hits",
        "new:新卡点",
      ]);
      expect(dir.code, dir.err).toBe(0);

      const hyp = await runInProcess(["--root", root, "hyp", "新假设", "--dir", "新方向"]);
      expect(hyp.code, hyp.err).toBe(0);

      const blk = await runInProcess(["--root", root, "blk", "新卡点 2", "--type", "tooling"]);
      expect(blk.code, blk.err).toBe(0);

      const fnd = await runInProcess([
        "--root",
        root,
        "fnd",
        "新结论",
        "--confidence",
        "high",
        "--conditions",
        "runner=small",
        "--evidence",
        "runs://new",
        "--supersedes",
        "fnd-timeout-8",
        "--assumes",
        "fnd-baseline-repro",
      ]);
      expect(fnd.code, fnd.err).toBe(0);

      const store = Store.open(root);
      const direction = [...store.nodes.values()].find((node) => node.title === "新方向");
      expect(direction?.kind).toBe("direction");
      if (direction?.kind === "direction") {
        expect(direction.goal).toBe("验证新路线");
        expect(direction.needs).toEqual(["fnd-baseline-repro"]);
        expect(direction.hits.length).toBe(1);
        expect(store.nodes.get(direction.hits[0]!)?.title).toBe("新卡点");
      }

      const hypothesis = [...store.nodes.values()].find((node) => node.title === "新假设");
      if (hypothesis?.kind === "hypothesis") expect(hypothesis.direction).toEqual([direction!.id]);

      const finding = [...store.nodes.values()].find((node) => node.title === "新结论");
      if (finding?.kind === "finding") {
        expect(finding.confidence).toBe("high");
        expect(finding.supersedes).toEqual(["fnd-timeout-8"]);
        expect(finding.assumes).toEqual(["fnd-baseline-repro"]);
      }
    } finally {
      cleanup();
    }
  });

  test("A3 解掉卡点后 frontier 出现可重开的实验与方向", async () => {
    const { root, cleanup } = copyFixture();
    try {
      const before = await runInProcess(["--root", root, "frontier"]);
      const beforeRetry = before.out.split("♻ 可重开")[1] ?? "";
      expect(beforeRetry).not.toContain("exp-261203-03");

      const resolveExperiment = await runInProcess([
        "--root",
        root,
        "resolve",
        "blk-ci-quota",
        "--by",
        "exp-261203-04",
      ]);
      expect(resolveExperiment.code, resolveExperiment.err).toBe(0);
      expect(resolveExperiment.out).toContain("exp-261203-03");

      const middle = await runInProcess(["--root", root, "frontier"]);
      const middleRetry = middle.out.split("♻ 可重开")[1] ?? "";
      expect(middleRetry).toContain("exp-261203-03");

      const resolveDirection = await runInProcess([
        "--root",
        root,
        "resolve",
        "blk-no-mac-runner",
        "--by",
        "exp-261204-01",
      ]);
      expect(resolveDirection.code, resolveDirection.err).toBe(0);
      expect(resolveDirection.out).toContain("dir-toolchain");

      const after = await runInProcess(["--root", root, "frontier"]);
      const afterRetry = after.out.split("♻ 可重开")[1] ?? "";
      expect(afterRetry).toContain("exp-261204-04");
      expect(afterRetry).toContain("dir-toolchain");
    } finally {
      cleanup();
    }
  });
});

describe("查看命令", () => {
  test("why 给出证据、前提、导入关系与重开信号", async () => {
    const fixture = copyFixture();
    try {
      const result = await runInProcess(["--root", fixture.root, "why", "exp-261205-02"]);
      expect(result.code).toBe(0);
      expect(result.out).toContain("runs://2026-12-05/timeout-15.json");
      expect(result.out).toContain("fnd-timeout-8");
      expect(result.out).toContain("推翻");
      expect(result.out).toContain("fnd-timeout-15");
    } finally {
      fixture.cleanup();
    }
  });

  test("why 在没有 git 时 previous 为 null", async () => {
    const { root, cleanup } = tempDir("cairn-why-nogit-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      const created = await runInProcess([
        "--root",
        root,
        "log",
        "无仓库节点",
        "--id",
        "exp-nogit",
        "--date",
        "2026-12-15",
      ]);
      expect(created.code, created.err).toBe(0);
      const json = await runInProcess(["--root", root, "why", "exp-nogit", "--json"]);
      expect(json.code, json.err).toBe(0);
      expect((JSON.parse(json.out) as { previous: unknown }).previous).toBeNull();
      const human = await runInProcess(["--root", root, "why", "exp-nogit"]);
      expect(human.code, human.err).toBe(0);
      expect(human.out).not.toContain("相对提交");
    } finally {
      cleanup();
    }
  });

  test.skipIf(!Bun.which("git"))("why 在空仓库里 previous 为 null", async () => {
    const { root, cleanup } = tempDir("cairn-why-empty-");
    const git = (args: string[]) =>
      Bun.spawnSync({
        cmd: ["git", "-c", "user.email=test@example.com", "-c", "user.name=Cairn Test", ...args],
        cwd: root,
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
        stdout: "pipe",
        stderr: "pipe",
      });
    try {
      expect(git(["init", "-b", "main"]).exitCode).toBe(0);
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      const created = await runInProcess([
        "--root",
        root,
        "log",
        "空仓库节点",
        "--id",
        "exp-empty",
        "--date",
        "2026-12-15",
      ]);
      expect(created.code, created.err).toBe(0);
      const beforeAdd = await runInProcess(["--root", root, "why", "exp-empty", "--json"]);
      expect(beforeAdd.code, beforeAdd.err).toBe(0);
      expect((JSON.parse(beforeAdd.out) as { previous: unknown }).previous).toBeNull();

      expect(git(["add", "-A"]).exitCode).toBe(0);
      const afterAdd = await runInProcess(["--root", root, "why", "exp-empty", "--json"]);
      expect(afterAdd.code, afterAdd.err).toBe(0);
      expect((JSON.parse(afterAdd.out) as { previous: unknown }).previous).toBeNull();
      const human = await runInProcess(["--root", root, "why", "exp-empty"]);
      expect(human.out).not.toContain("相对提交");
    } finally {
      cleanup();
    }
  });

  test.skipIf(!Bun.which("git"))("why 列出相对上一提交变了的字段，未跟踪则为 null", async () => {
    const { root, cleanup } = tempDir("cairn-why-prev-");
    const git = (args: string[]) =>
      Bun.spawnSync({
        cmd: [
          "git",
          "-c",
          "user.email=test@example.com",
          "-c",
          "user.name=Cairn Test",
          "-c",
          "commit.gpgsign=false",
          ...args,
        ],
        cwd: root,
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
        stdout: "pipe",
        stderr: "pipe",
      });
    const why = async (id: string) => {
      const result = await runInProcess(["--root", root, "why", id, "--json"]);
      expect(result.code, result.err).toBe(0);
      return JSON.parse(result.out) as {
        previous: {
          commit: string;
          changed: string[];
          values: Record<string, { from?: string; to?: string; added?: string[]; removed?: string[] }>;
        } | null;
      };
    };

    try {
      expect(git(["init", "-b", "main"]).exitCode).toBe(0);
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      const created = await runInProcess([
        "--root",
        root,
        "log",
        "原标题",
        "--id",
        "exp-prev",
        "--date",
        "2026-12-15",
        "--alias",
        "旧别名",
        "--evidence",
        "runs://old.json",
      ]);
      expect(created.code, created.err).toBe(0);

      const untracked = await why("exp-prev");
      expect(untracked.previous).toBeNull();
      const untrackedHuman = await runInProcess(["--root", root, "why", "exp-prev"]);
      expect(untrackedHuman.out).not.toContain("相对提交");

      expect(git(["add", "-A"]).exitCode).toBe(0);
      expect(git(["commit", "-m", "add node"]).exitCode).toBe(0);
      expect((await why("exp-prev")).previous).toBeNull();

      const edited = await runInProcess(["--root", root, "edit", "exp-prev", "--title", "新标题"]);
      expect(edited.code, edited.err).toBe(0);
      const dirty = await why("exp-prev");
      expect(dirty.previous?.changed).toEqual(["title"]);
      expect(dirty.previous?.commit).toMatch(/^[0-9a-f]{40}$/);

      const dirtyHuman = await runInProcess(["--root", root, "why", "exp-prev"]);
      expect(dirtyHuman.out).toContain(
        `相对提交 ${dirty.previous?.commit.slice(0, 7)} 改了: title: 原标题 -> 新标题`,
      );
      expect(dirty.previous?.values.title).toEqual({ from: "原标题", to: "新标题" });

      expect(git(["add", "-A"]).exitCode).toBe(0);
      expect(git(["commit", "-m", "rename"]).exitCode).toBe(0);
      const committed = await why("exp-prev");
      expect(committed.previous?.changed).toEqual(["title"]);

      const other = await runInProcess([
        "--root",
        root,
        "log",
        "无关节点",
        "--id",
        "exp-other",
        "--date",
        "2026-12-15",
      ]);
      expect(other.code, other.err).toBe(0);
      expect(git(["add", "-A"]).exitCode).toBe(0);
      expect(git(["commit", "-m", "other"]).exitCode).toBe(0);
      expect((await why("exp-prev")).previous).toBeNull();

      const file = join(root, ".cairn", "nodes", "exp-prev.md");
      const text = readFileSync(file, "utf8");
      writeFileSync(
        file,
        `${text.trimEnd()}\n\n<!-- cairn:relations -->\n- 接续: [exp-missing](exp-missing.md)\n<!-- /cairn:relations -->\n`,
      );
      expect((await why("exp-prev")).previous).toBeNull();

      const aliased = await runInProcess(["--root", root, "edit", "exp-prev", "--alias", "+新别名"]);
      expect(aliased.code, aliased.err).toBe(0);
      const aliasDiff = await why("exp-prev");
      expect(aliasDiff.previous?.changed).toEqual(["aliases"]);
      expect(aliasDiff.previous?.values.aliases).toEqual({ added: ["新别名"], removed: [] });
      const aliasHuman = await runInProcess(["--root", root, "why", "exp-prev"]);
      expect(aliasHuman.out).toContain("aliases: + 新别名");
      expect(aliasHuman.out).not.toContain("旧别名");

      const evidenced = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-prev",
        "--evidence-append",
        "runs://new.json",
      ]);
      expect(evidenced.code, evidenced.err).toBe(0);
      const evidenceDiff = await why("exp-prev");
      expect(evidenceDiff.previous?.changed).toEqual(["aliases", "evidence"]);
      expect(evidenceDiff.previous?.values.evidence).toEqual({ added: ["runs://new.json"], removed: [] });
      const evidenceHuman = await runInProcess(["--root", root, "why", "exp-prev"]);
      const evidenceLine = evidenceHuman.out.split("\n").find((line) => line.includes("改了:"));
      expect(evidenceLine).toContain("evidence: + runs://new.json");
      expect(evidenceLine).not.toContain("runs://old.json");
    } finally {
      cleanup();
    }
  });

  test.skipIf(!Bun.which("git"))("why 短字段写出旧值到新值，正文只写字段名", async () => {
    const { root, cleanup } = tempDir("cairn-why-values-");
    const git = (args: string[]) =>
      Bun.spawnSync({
        cmd: [
          "git",
          "-c",
          "user.email=test@example.com",
          "-c",
          "user.name=Cairn Test",
          "-c",
          "commit.gpgsign=false",
          ...args,
        ],
        cwd: root,
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
        stdout: "pipe",
        stderr: "pipe",
      });
    const sentence = "这次只改了正文里的一句说明";

    try {
      expect(git(["init", "-b", "main"]).exitCode).toBe(0);
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      const created = await runInProcess([
        "--root",
        root,
        "log",
        "值变化实验",
        "--id",
        "exp-values",
        "--date",
        "2026-12-15",
        "--verdict",
        "open",
        "--method",
        "旧方法说明不该出现在差异行",
      ]);
      expect(created.code, created.err).toBe(0);
      expect(git(["add", "-A"]).exitCode).toBe(0);
      expect(git(["commit", "-m", "add open experiment"]).exitCode).toBe(0);

      const judged = await runInProcess(["--root", root, "verdict", "exp-values", "refute"]);
      expect(judged.code, judged.err).toBe(0);
      const rewritten = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-values",
        "--body",
        sentence,
        "--method",
        "新方法说明同样不该出现",
      ]);
      expect(rewritten.code, rewritten.err).toBe(0);

      const human = await runInProcess(["--root", root, "why", "exp-values"]);
      expect(human.code, human.err).toBe(0);
      const diffLine = human.out.split("\n").find((line) => line.includes("改了:"));
      expect(diffLine).toContain("verdict: open -> refute");
      expect(diffLine).toContain("body");
      expect(diffLine).toContain("method");
      expect(diffLine).not.toContain(sentence);
      expect(diffLine).not.toContain("旧方法说明不该出现在差异行");
      expect(diffLine).not.toContain("新方法说明同样不该出现");
      expect(human.out).not.toContain(sentence);
      expect(human.out).not.toContain("旧方法说明不该出现在差异行");

      const json = await runInProcess(["--root", root, "why", "exp-values", "--json"]);
      const previous = (
        JSON.parse(json.out) as {
          previous: { changed: string[]; values: Record<string, { from?: string; to?: string }> } | null;
        }
      ).previous;
      expect(previous?.changed).toEqual(["body", "method", "verdict"]);
      expect(previous?.values.verdict).toEqual({ from: "open", to: "refute" });
      expect(previous?.values.body).toBeUndefined();
      expect(previous?.values.method).toBeUndefined();

      expect(git(["add", "-A"]).exitCode).toBe(0);
      expect(git(["commit", "-m", "record refute"]).exitCode).toBe(0);
      const clean = await runInProcess(["--root", root, "why", "exp-values", "--json"]);
      expect(clean.code, clean.err).toBe(0);
      expect((JSON.parse(clean.out) as { previous: unknown }).previous).not.toBeNull();

      const other = await runInProcess([
        "--root",
        root,
        "log",
        "另一个实验",
        "--id",
        "exp-other-values",
        "--date",
        "2026-12-15",
      ]);
      expect(other.code, other.err).toBe(0);
      expect(git(["add", "-A"]).exitCode).toBe(0);
      expect(git(["commit", "-m", "unrelated"]).exitCode).toBe(0);
      const quiet = await runInProcess(["--root", root, "why", "exp-values", "--json"]);
      expect(quiet.code, quiet.err).toBe(0);
      expect((JSON.parse(quiet.out) as { previous: unknown }).previous).toBeNull();
      const quietHuman = await runInProcess(["--root", root, "why", "exp-values"]);
      expect(quietHuman.code, quietHuman.err).toBe(0);
    } finally {
      cleanup();
    }
  });

  test("why 节点日期不是合法公历日时在日期后标日期无效，闰日不加，不改节点", async () => {
    const { root, cleanup } = tempDir("cairn-why-date-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      const leap = await runInProcess([
        "--root",
        root,
        "log",
        "闰日合法",
        "--id",
        "exp-leap",
        "--date",
        "2024-02-29",
      ]);
      expect(leap.code, leap.err).toBe(0);
      const bad = await runInProcess(["--root", root, "log", "占位", "--id", "exp-bad-date"]);
      expect(bad.code, bad.err).toBe(0);

      const badPath = join(root, ".cairn", "nodes", "exp-bad-date.md");
      const before = readFileSync(badPath, "utf8");
      writeFileSync(badPath, before.replace(/^date: .*\n/m, "date: 2026-02-30\n"));

      const whyBad = await runInProcess(["--root", root, "why", "exp-bad-date"]);
      expect(whyBad.code, whyBad.err).toBe(0);
      const badDateLine = whyBad.out.split("\n").find((text) => text.includes("2026-02-30"));
      expect(badDateLine).toBeDefined();
      expect(badDateLine!.trimEnd().endsWith("日期无效")).toBe(true);
      expect(whyBad.out).toContain("日期无效");

      const whyLeap = await runInProcess(["--root", root, "why", "exp-leap"]);
      expect(whyLeap.code, whyLeap.err).toBe(0);
      expect(whyLeap.out).toContain("2024-02-29");
      expect(whyLeap.out).not.toContain("日期无效");

      const json = await runInProcess(["--root", root, "why", "exp-bad-date", "--json"]);
      expect(json.code, json.err).toBe(0);
      const payload = JSON.parse(json.out) as { node: Record<string, unknown> };
      expect(payload.node.date).toBe("2026-02-30");
      expect(JSON.stringify(payload)).not.toContain("日期无效");
      expect(readFileSync(badPath, "utf8")).toContain("date: 2026-02-30");
    } finally {
      cleanup();
    }
  });

  test("why 列出 from 指向它的实验，没有就写无", async () => {
    const { root, cleanup } = tempDir("cairn-why-incoming-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      const earlier = await runInProcess([
        "--root",
        root,
        "log",
        "先做的实验",
        "--id",
        "exp-b",
        "--date",
        "2026-12-15",
      ]);
      expect(earlier.code, earlier.err).toBe(0);
      const later = await runInProcess([
        "--root",
        root,
        "log",
        "接续它的实验",
        "--id",
        "exp-a",
        "--date",
        "2026-12-15",
        "--from",
        "exp-b",
      ]);
      expect(later.code, later.err).toBe(0);

      const whyEarlier = await runInProcess(["--root", root, "why", "exp-b"]);
      expect(whyEarlier.code, whyEarlier.err).toBe(0);
      const incomingEarlier = whyEarlier.out.split("被这些实验接续:")[1] ?? "";
      expect(incomingEarlier).toContain("exp-a");
      expect(incomingEarlier).toContain("接续它的实验");

      const whyLater = await runInProcess(["--root", root, "why", "exp-a"]);
      expect(whyLater.code, whyLater.err).toBe(0);
      const incomingLater = (whyLater.out.split("被这些实验接续:")[1] ?? "").trimStart();
      expect(incomingLater.startsWith("无")).toBe(true);
      expect(incomingLater.split("──")[0]).not.toContain("exp-b");
    } finally {
      cleanup();
    }
  });

  test("why 对已作废结论显示推翻者与依赖者", async () => {
    const fixture = copyFixture();
    try {
      const result = await runInProcess(["--root", fixture.root, "why", "fnd-timeout-8"]);
      expect(result.code).toBe(0);
      expect(result.out).toContain("已作废");
      expect(result.out).toContain("fnd-timeout-15");
      expect(result.out).toContain("exp-261205-02");
    } finally {
      fixture.cleanup();
    }
  });

  test("path 输出起点到节点的路线", async () => {
    const fixture = copyFixture();
    try {
      const result = await runInProcess(["--root", fixture.root, "path", "fnd-timeout-15"]);
      expect(result.code).toBe(0);
      expect(result.out).toContain("dir-cache");
      expect(result.out).toContain("exp-261205-02");
      expect(result.out).toContain("fnd-timeout-15");
      expect(result.out).toContain("→");
    } finally {
      fixture.cleanup();
    }
  });

  test("path 路线上的实验有 bead 才带 id，没有则那一行不含 bd-", async () => {
    const { root, cleanup } = tempDir();
    try {
      const init = await runInProcess(["--root", root, "init", "--name", "path-bead"]);
      expect(init.code, init.err).toBe(0);
      const start = await runInProcess([
        "--root",
        root,
        "log",
        "路线起点，没有 bead",
        "--id",
        "exp-no-bead",
      ]);
      expect(start.code, start.err).toBe(0);
      const next = await runInProcess([
        "--root",
        root,
        "log",
        "接着走的实验",
        "--id",
        "exp-with-bead",
        "--bead",
        "bd-a1b2",
        "--from",
        "exp-no-bead",
      ]);
      expect(next.code, next.err).toBe(0);

      const result = await runInProcess(["--root", root, "path", "exp-with-bead"]);
      expect(result.code, result.err).toBe(0);
      expect(result.out).toContain("exp-with-bead  beads: bd-a1b2");
      const noBeadLine = result.out.split("\n").find((text) => text.includes("exp-no-bead"));
      expect(noBeadLine).toBeDefined();
      expect(noBeadLine).not.toContain("bd-");
    } finally {
      cleanup();
    }
  });

  test("ls 过滤与 JSON", async () => {
    const fixture = copyFixture();
    try {
      const human = await runInProcess([
        "--root",
        fixture.root,
        "ls",
        "--kind",
        "blocker",
        "--status",
        "open",
      ]);
      expect(human.code).toBe(0);
      expect(human.out).toContain("共 3 个节点");
      expect(human.out).toContain("blk-ci-quota");
      expect(human.out).not.toContain("blk-cache-shared");

      const json = await runInProcess([
        "--root",
        fixture.root,
        "--json",
        "ls",
        "--kind",
        "experiment",
        "--verdict",
        "refute",
        "--limit",
        "5",
      ]);
      expect(json.code).toBe(0);
      const data = JSON.parse(json.out) as { total: number; nodes: unknown[] };
      expect(data.total).toBe(11);
      expect(data.nodes.length).toBe(5);
    } finally {
      fixture.cleanup();
    }
  });

  test("ls --bead 只列出 bead 字段等于该 id 的实验，没有匹配时退出码 0", async () => {
    const { root, cleanup } = tempDir();
    try {
      const init = await runInProcess(["--root", root, "init", "--name", "ls-bead"]);
      expect(init.code, init.err).toBe(0);
      const first = await runInProcess([
        "--root",
        root,
        "log",
        "带 bead 的实验",
        "--id",
        "exp-with-bead",
        "--bead",
        "bd-a1b2",
      ]);
      expect(first.code, first.err).toBe(0);
      const second = await runInProcess([
        "--root",
        root,
        "log",
        "另一个 bead",
        "--id",
        "exp-other-bead",
        "--bead",
        "bd-zzzz",
      ]);
      expect(second.code, second.err).toBe(0);

      const listed = await runInProcess(["--root", root, "--json", "ls", "--bead", "bd-a1b2"]);
      expect(listed.code, listed.err).toBe(0);
      const data = JSON.parse(listed.out) as { total: number; nodes: { id: string; bead: string }[] };
      expect(data.total).toBe(1);
      expect(data.nodes.map((node) => node.id)).toEqual(["exp-with-bead"]);
      expect(data.nodes[0]?.bead).toBe("bd-a1b2");

      const human = await runInProcess(["--root", root, "ls", "--bead", "bd-a1b2"]);
      expect(human.code, human.err).toBe(0);
      expect(human.out).toContain("共 1 个节点");
      expect(human.out).toContain("exp-with-bead");
      expect(human.out).not.toContain("exp-other-bead");

      const combined = await runInProcess([
        "--root",
        root,
        "--json",
        "ls",
        "--bead",
        "bd-a1b2",
        "--kind",
        "experiment",
        "--verdict",
        "open",
      ]);
      expect(combined.code, combined.err).toBe(0);
      const combinedData = JSON.parse(combined.out) as { total: number; nodes: { id: string }[] };
      expect(combinedData.total).toBe(1);
      expect(combinedData.nodes.map((node) => node.id)).toEqual(["exp-with-bead"]);

      const none = await runInProcess(["--root", root, "--json", "ls", "--bead", "bd-none"]);
      expect(none.code, none.err).toBe(0);
      const empty = JSON.parse(none.out) as { total: number; nodes: unknown[] };
      expect(empty.total).toBe(0);
      expect(empty.nodes).toEqual([]);

      const blank = await runInProcess(["--root", root, "ls", "--bead", "bd-none"]);
      expect(blank.code, blank.err).toBe(0);
      expect(blank.out).toContain("共 0 个节点");
    } finally {
      cleanup();
    }
  });

  test("ls --bead-bad 只列出 bead 非空且不是 bd- 形式的实验，退出码 0", async () => {
    const { root, cleanup } = tempDir();
    try {
      const init = await runInProcess(["--root", root, "init", "--name", "ls-bead-bad"]);
      expect(init.code, init.err).toBe(0);
      const good = await runInProcess([
        "--root",
        root,
        "log",
        "合法 bead",
        "--id",
        "exp-good-bead",
        "--bead",
        "bd-a1b2",
      ]);
      expect(good.code, good.err).toBe(0);
      const empty = await runInProcess(["--root", root, "log", "空 bead", "--id", "exp-empty-bead"]);
      expect(empty.code, empty.err).toBe(0);
      const bad = await runInProcess(["--root", root, "log", "坏 bead", "--id", "exp-bad-bead"]);
      expect(bad.code, bad.err).toBe(0);

      const badPath = join(root, ".cairn", "nodes", "exp-bad-bead.md");
      const before = readFileSync(badPath, "utf8");
      writeFileSync(badPath, before.replace("verdict: open", "verdict: open\nbead: bad bead!"));

      const listed = await runInProcess(["--root", root, "--json", "ls", "--bead-bad"]);
      expect(listed.code, listed.err).toBe(0);
      const data = JSON.parse(listed.out) as { total: number; nodes: { id: string; bead: string }[] };
      expect(data.total).toBe(1);
      expect(data.nodes.map((node) => node.id)).toEqual(["exp-bad-bead"]);
      expect(data.nodes[0]?.bead).toBe("bad bead!");

      const human = await runInProcess(["--root", root, "ls", "--bead-bad"]);
      expect(human.code, human.err).toBe(0);
      expect(human.out).toContain("共 1 个节点");
      expect(human.out).toContain("exp-bad-bead");
      expect(human.out).not.toContain("exp-good-bead");
      expect(human.out).not.toContain("exp-empty-bead");
      expect(readFileSync(badPath, "utf8")).toContain("bead: bad bead!");
    } finally {
      cleanup();
    }
  });

  test("ls --date-bad 只列出 date 不是合法公历日的节点，空日期不列，退出码 0", async () => {
    const { root, cleanup } = tempDir();
    try {
      const init = await runInProcess(["--root", root, "init", "--name", "ls-date-bad"]);
      expect(init.code, init.err).toBe(0);
      const leap = await runInProcess([
        "--root",
        root,
        "log",
        "闰年合法",
        "--id",
        "exp-leap",
        "--date",
        "2024-02-29",
      ]);
      expect(leap.code, leap.err).toBe(0);
      const empty = await runInProcess(["--root", root, "log", "空日期", "--id", "exp-empty-date"]);
      expect(empty.code, empty.err).toBe(0);
      const bad = await runInProcess(["--root", root, "log", "占位", "--id", "exp-bad-date"]);
      expect(bad.code, bad.err).toBe(0);

      const emptyPath = join(root, ".cairn", "nodes", "exp-empty-date.md");
      const emptyBefore = readFileSync(emptyPath, "utf8");
      writeFileSync(emptyPath, emptyBefore.replace(/^date: .*\n/m, ""));

      const badPath = join(root, ".cairn", "nodes", "exp-bad-date.md");
      const before = readFileSync(badPath, "utf8");
      writeFileSync(badPath, before.replace(/^date: .*\n/m, "date: 2026-02-30\n"));

      const listed = await runInProcess(["--root", root, "--json", "ls", "--date-bad"]);
      expect(listed.code, listed.err).toBe(0);
      const data = JSON.parse(listed.out) as { total: number; nodes: { id: string; date: string }[] };
      expect(data.total).toBe(1);
      expect(data.nodes.map((node) => node.id)).toEqual(["exp-bad-date"]);
      expect(data.nodes[0]?.date).toBe("2026-02-30");

      const human = await runInProcess(["--root", root, "ls", "--date-bad"]);
      expect(human.code, human.err).toBe(0);
      expect(human.out).toContain("共 1 个节点");
      expect(human.out).toContain("exp-bad-date");
      expect(human.out).toContain("2026-02-30");
      expect(human.out).not.toContain("exp-leap");
      expect(human.out).not.toContain("exp-empty-date");
      expect(readFileSync(badPath, "utf8")).toContain("date: 2026-02-30");
      expect(readFileSync(emptyPath, "utf8")).not.toMatch(/^date:/m);
    } finally {
      cleanup();
    }
  });

  test("stats 与 doctor 的常规输出", async () => {
    const fixture = copyFixture();
    try {
      const stats = await runInProcess(["--root", fixture.root, "stats"]);
      expect(stats.code).toBe(0);
      expect(stats.out).toContain("49 节点");
      expect(stats.out).toContain("87.5%");
      expect(stats.out).toContain("疑似重复实验: 1 条");
      expect(stats.out).toContain("1 可重试");
      expect(stats.out).toContain("记了 beads id: 0");

      const doctor = await runInProcess(["--root", fixture.root, "doctor"]);
      expect(doctor.code).toBe(0);
      expect(doctor.out).toContain("0 error");
    } finally {
      fixture.cleanup();
    }
  });

  test("doctor 对定案否定缺证据报 error 并 exit 1；inconclusive 缺原因报 warning", async () => {
    const fixture = copyFixture();
    try {
      writeFileSync(
        join(fixture.root, ".cairn", "nodes", "exp-bad.md"),
        [
          "---",
          "id: exp-bad",
          "kind: experiment",
          "title: 坏实验",
          "conditions:",
          "  - runner=small",
          "verdict: refute",
          "final: true",
          "date: 2026-12-09",
          "---",
          "# 坏实验",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(fixture.root, ".cairn", "nodes", "exp-inconclusive-bad.md"),
        [
          "---",
          "id: exp-inconclusive-bad",
          "kind: experiment",
          "title: 不确定但没写原因",
          "verdict: inconclusive",
          "date: 2026-12-09",
          "---",
          "# 不确定但没写原因",
          "",
        ].join("\n"),
      );
      const doctor = await runInProcess(["--root", fixture.root, "doctor"]);
      expect(doctor.code).toBe(1);
      expect(doctor.out).toContain("final-refute-no-evidence");
      expect(doctor.out).toContain("inconclusive-no-reason");
    } finally {
      fixture.cleanup();
    }
  });

  test("doctor 对非 bd- 格式的 bead 报 bead-format，合法 id 不报这条", async () => {
    const { root, cleanup } = tempDir();
    try {
      const init = await runInProcess(["--root", root, "init", "--name", "doctor-bead"]);
      expect(init.code, init.err).toBe(0);
      const bad = await runInProcess(["--root", root, "log", "坏 bead", "--id", "exp-bad-bead"]);
      expect(bad.code, bad.err).toBe(0);
      const good = await runInProcess([
        "--root",
        root,
        "log",
        "合法 bead",
        "--id",
        "exp-good-bead",
        "--bead",
        "bd-a1b2",
      ]);
      expect(good.code, good.err).toBe(0);
      const blank = await runInProcess(["--root", root, "log", "空 bead", "--id", "exp-empty-bead"]);
      expect(blank.code, blank.err).toBe(0);

      const badPath = join(root, ".cairn", "nodes", "exp-bad-bead.md");
      const before = readFileSync(badPath, "utf8");
      writeFileSync(badPath, before.replace("verdict: open", "verdict: open\nbead: bad bead!"));

      const doctor = await runInProcess(["--root", root, "doctor", "--json"]);
      expect(doctor.code, doctor.err).toBe(0);
      const parsed = JSON.parse(doctor.out) as {
        warnings: Array<{ code: string; id?: string; details?: { id?: string } }>;
      };
      const formatWarnings = parsed.warnings.filter((item) => item.code === "bead-format");
      expect(formatWarnings.map((item) => item.id ?? item.details?.id)).toEqual(["exp-bad-bead"]);
      expect(readFileSync(badPath, "utf8")).toContain("bead: bad bead!");
    } finally {
      cleanup();
    }
  });

  test("brief 输出 ~1KB 前沿摘要与 JSON", async () => {
    const fixture = copyFixture();
    try {
      const human = await runInProcess(["--root", fixture.root, "brief"]);
      expect(human.code, human.err).toBe(0);
      expect(human.out).toContain("# cairn brief · neutral-ci");
      expect(human.out).toContain("已判读 87.5%");
      expect(human.out).toContain("blk-no-mac-runner");
      expect(human.out).toContain("exp-261206-05");
      expect(human.out).toContain("exp-261203-01");
      expect(human.out).toContain("## 用法");
      expect(human.out.length).toBeLessThan(4000);

      const json = await runInProcess(["--root", fixture.root, "--json", "brief"]);
      expect(json.code).toBe(0);
      const data = JSON.parse(json.out) as {
        project: string;
        openBlockers: unknown[];
        recentDeadEnds: unknown[];
      };
      expect(data.project).toBe("neutral-ci");
      expect(data.openBlockers.length).toBe(3);
      expect(data.recentDeadEnds.length).toBe(5);
    } finally {
      fixture.cleanup();
    }
  });

  test("frontier 进行中实验有 bead 才带 id，没有则不出现 bd-", async () => {
    const { root, cleanup } = tempDir();
    try {
      const init = await runInProcess(["--root", root, "init", "--name", "frontier-bead"]);
      expect(init.code, init.err).toBe(0);
      const withBead = await runInProcess([
        "--root",
        root,
        "log",
        "带 bead 的进行中实验",
        "--id",
        "exp-with-bead",
        "--bead",
        "bd-a1b2",
      ]);
      expect(withBead.code, withBead.err).toBe(0);
      const withoutBead = await runInProcess([
        "--root",
        root,
        "log",
        "没有 bead 的进行中实验",
        "--id",
        "exp-no-bead",
      ]);
      expect(withoutBead.code, withoutBead.err).toBe(0);

      const human = await runInProcess(["--root", root, "frontier"]);
      expect(human.code, human.err).toBe(0);
      expect(human.out).toContain("exp-with-bead  beads: bd-a1b2");
      expect(human.out).toContain("exp-no-bead");
      const noBeadLine = human.out.split("\n").find((text) => text.includes("exp-no-bead"));
      expect(noBeadLine).toBeDefined();
      expect(noBeadLine).not.toContain("bd-");

      const json = await runInProcess(["--root", root, "--json", "frontier"]);
      expect(json.code, json.err).toBe(0);
      const data = JSON.parse(json.out) as {
        inProgress: { id: string; bead?: string }[];
      };
      const tagged = data.inProgress.find((item) => item.id === "exp-with-bead");
      const plain = data.inProgress.find((item) => item.id === "exp-no-bead");
      expect(tagged?.bead).toBe("bd-a1b2");
      expect(plain).toBeDefined();
      expect(plain && "bead" in plain).toBe(false);
      expect(JSON.stringify(plain)).not.toContain("bd-");
    } finally {
      cleanup();
    }
  });

  test("frontier 进行中实验日期不是合法公历日时行末标日期无效，合法日和空日期不加，不改节点", async () => {
    const { root, cleanup } = tempDir();
    try {
      const init = await runInProcess(["--root", root, "init", "--name", "frontier-date"]);
      expect(init.code, init.err).toBe(0);
      const leap = await runInProcess([
        "--root",
        root,
        "log",
        "闰日合法",
        "--id",
        "exp-leap",
        "--date",
        "2024-02-29",
      ]);
      expect(leap.code, leap.err).toBe(0);
      const empty = await runInProcess(["--root", root, "log", "空日期", "--id", "exp-empty-date"]);
      expect(empty.code, empty.err).toBe(0);
      const bad = await runInProcess(["--root", root, "log", "占位", "--id", "exp-bad-date"]);
      expect(bad.code, bad.err).toBe(0);

      const emptyPath = join(root, ".cairn", "nodes", "exp-empty-date.md");
      const emptyBefore = readFileSync(emptyPath, "utf8");
      writeFileSync(emptyPath, emptyBefore.replace(/^date: .*\n/m, ""));

      const badPath = join(root, ".cairn", "nodes", "exp-bad-date.md");
      const before = readFileSync(badPath, "utf8");
      writeFileSync(badPath, before.replace(/^date: .*\n/m, "date: 2026-02-30\n"));

      const human = await runInProcess(["--root", root, "frontier"]);
      expect(human.code, human.err).toBe(0);
      const badLine = human.out.split("\n").find((text) => text.includes("exp-bad-date"));
      const leapLine = human.out.split("\n").find((text) => text.includes("exp-leap"));
      const emptyLine = human.out.split("\n").find((text) => text.includes("exp-empty-date"));
      expect(badLine).toBeDefined();
      expect(leapLine).toBeDefined();
      expect(emptyLine).toBeDefined();
      expect(badLine!.trimEnd().endsWith("日期无效")).toBe(true);
      expect(leapLine).not.toContain("日期无效");
      expect(emptyLine).not.toContain("日期无效");
      expect(human.out.match(/日期无效/g)?.length).toBe(1);
      expect(readFileSync(badPath, "utf8")).toContain("date: 2026-02-30");
      expect(readFileSync(emptyPath, "utf8")).not.toMatch(/^date:/m);
    } finally {
      cleanup();
    }
  });

  test("brief 进行中实验有 bead 才带 id，没有则不显示", async () => {
    const { root, cleanup } = tempDir();
    try {
      const init = await runInProcess(["--root", root, "init", "--name", "brief-bead"]);
      expect(init.code, init.err).toBe(0);
      const withBead = await runInProcess([
        "--root",
        root,
        "log",
        "带 bead 的进行中实验",
        "--id",
        "exp-with-bead",
        "--bead",
        "bd-a1b2",
      ]);
      expect(withBead.code, withBead.err).toBe(0);
      const withoutBead = await runInProcess([
        "--root",
        root,
        "log",
        "没有 bead 的进行中实验",
        "--id",
        "exp-no-bead",
      ]);
      expect(withoutBead.code, withoutBead.err).toBe(0);

      const human = await runInProcess(["--root", root, "brief"]);
      expect(human.code, human.err).toBe(0);
      expect(human.out).toContain("exp-with-bead · beads: bd-a1b2");
      expect(human.out).toContain("exp-no-bead");
      const noBeadLine = human.out.split("\n").find((text) => text.includes("exp-no-bead"));
      expect(noBeadLine).toBeDefined();
      expect(noBeadLine).not.toContain("bd-");

      const json = await runInProcess(["--root", root, "--json", "brief"]);
      expect(json.code, json.err).toBe(0);
      const data = JSON.parse(json.out) as {
        inProgress: { id: string; bead?: string }[];
      };
      const tagged = data.inProgress.find((item) => item.id === "exp-with-bead");
      const plain = data.inProgress.find((item) => item.id === "exp-no-bead");
      expect(tagged?.bead).toBe("bd-a1b2");
      expect(plain).toBeDefined();
      expect(plain && "bead" in plain).toBe(false);
      expect(JSON.stringify(plain)).not.toContain("bd-");
    } finally {
      cleanup();
    }
  });

  test("check 定案否定带 bead 才显示 id，退出码仍是 3", async () => {
    const { root, cleanup } = tempDir();
    try {
      const init = await runInProcess(["--root", root, "init", "--name", "check-bead"]);
      expect(init.code, init.err).toBe(0);
      const withBead = await runInProcess([
        "--root",
        root,
        "log",
        "盐实验定案否定",
        "--id",
        "exp-with-bead",
        "--bead",
        "bd-a1b2",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "runner=small",
        "--evidence",
        "runs://salt",
      ]);
      expect(withBead.code, withBead.err).toBe(0);
      const withoutBead = await runInProcess([
        "--root",
        root,
        "log",
        "盐实验没有 bead",
        "--id",
        "exp-no-bead",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "runner=small",
        "--evidence",
        "runs://plain",
      ]);
      expect(withoutBead.code, withoutBead.err).toBe(0);

      const human = await runInProcess(["--root", root, "check", "盐实验"]);
      expect(human.code, human.err).toBe(3);
      expect(human.out).toContain("beads: bd-a1b2");
      const noBeadLines = human.out.split("\n");
      const start = noBeadLines.findIndex((text) => text.includes("exp-no-bead"));
      expect(start).toBeGreaterThanOrEqual(0);
      const block: string[] = [];
      for (let index = start; index < noBeadLines.length; index++) {
        const text = noBeadLines[index]!;
        if (index > start && text.length > 0 && !text.startsWith(" ")) break;
        block.push(text);
      }
      expect(block.join("\n")).not.toContain("bd-");
      expect(block.join("\n")).not.toContain("beads:");

      const json = await runInProcess(["--root", root, "--json", "check", "盐实验"]);
      expect(json.code, json.err).toBe(3);
      const data = JSON.parse(json.out) as {
        exitCode: number;
        hits: { id: string; bead?: string }[];
      };
      expect(data.exitCode).toBe(3);
      const tagged = data.hits.find((item) => item.id === "exp-with-bead");
      const plain = data.hits.find((item) => item.id === "exp-no-bead");
      expect(tagged?.bead).toBe("bd-a1b2");
      expect(plain).toBeDefined();
      expect(plain && "bead" in plain).toBe(false);
      expect(JSON.stringify(plain)).not.toContain("bd-");
    } finally {
      cleanup();
    }
  });

  test("render 输出 Mermaid 子图", async () => {
    const fixture = copyFixture();
    try {
      const direction = await runInProcess([
        "--root",
        fixture.root,
        "render",
        "--direction",
        "dir-cache",
      ]);
      expect(direction.code, direction.err).toBe(0);
      expect(direction.out).toContain("flowchart LR");
      expect(direction.out).toContain("subgraph sg_n_dir_cache");
      expect(direction.out).toContain("exp_261202_01");
      expect(direction.out).toContain("classDef blocker");

      const blocker = await runInProcess(["--root", fixture.root, "render", "--blocker", "blk-cache-shared"]);
      expect(blocker.code, blocker.err).toBe(0);
      expect(blocker.out).toContain("n_blk_cache_shared");

      const outPath = join(fixture.root, "view", "graph.md");
      const exported = await runInProcess([
        "--root",
        fixture.root,
        "render",
        "--direction",
        "dir-cache",
        "--out",
        outPath,
      ]);
      expect(exported.code, exported.err).toBe(0);
      expect(existsSync(outPath)).toBe(true);
      const markdown = readFileSync(outPath, "utf8");
      expect(markdown).toContain("# 探索图 · 缓存构建依赖与产物");
      expect(markdown).toContain("```mermaid");
      expect(markdown).toContain("flowchart LR");
      expect(markdown).toContain("n_exp_261202_01");

      const both = await runInProcess([
        "--root",
        fixture.root,
        "render",
        "--direction",
        "dir-cache",
        "--blocker",
        "blk-cache-shared",
      ]);
      expect(both.code).toBe(1);
    } finally {
      fixture.cleanup();
    }
  });

  test("render 实验标签末尾带合法 bead id，没有就不加", async () => {
    const { root, cleanup } = tempDir();
    try {
      const init = await runInProcess(["--root", root, "init", "--name", "render-bead"]);
      expect(init.code, init.err).toBe(0);
      const tagged = await runInProcess([
        "--root",
        root,
        "log",
        "带 bead 的实验",
        "--id",
        "exp-with-bead",
        "--bead",
        "bd-a1b2",
      ]);
      expect(tagged.code, tagged.err).toBe(0);
      const plain = await runInProcess([
        "--root",
        root,
        "log",
        "没有 bead 的实验",
        "--id",
        "exp-no-bead",
      ]);
      expect(plain.code, plain.err).toBe(0);
      const long = await runInProcess([
        "--root",
        root,
        "log",
        "长标题".repeat(30),
        "--id",
        "exp-long-bead",
        "--bead",
        "bd-a3f8.1",
      ]);
      expect(long.code, long.err).toBe(0);
      const bad = await runInProcess(["--root", root, "log", "非法 bead", "--id", "exp-bad-bead"]);
      expect(bad.code, bad.err).toBe(0);
      const badPath = join(root, ".cairn", "nodes", "exp-bad-bead.md");
      writeFileSync(badPath, readFileSync(badPath, "utf8").replace("verdict: open", "verdict: open\nbead: bad bead!"));

      const result = await runInProcess(["--root", root, "render"]);
      expect(result.code, result.err).toBe(0);
      const lines = result.out.split("\n");
      const withBead = lines.find((text) => text.includes("n_exp_with_bead["));
      const noBead = lines.find((text) => text.includes("n_exp_no_bead["));
      const longBead = lines.find((text) => text.includes("n_exp_long_bead["));
      const badBead = lines.find((text) => text.includes("n_exp_bad_bead["));
      expect(withBead).toBeDefined();
      expect(noBead).toBeDefined();
      expect(longBead).toBeDefined();
      expect(badBead).toBeDefined();
      expect(result.out).toContain("bd-a1b2");
      expect(withBead).toMatch(/ · bd-a1b2"\]$/);
      expect(noBead).not.toContain("bd-");
      expect(longBead).toMatch(/ · bd-a3f8\.1"\]$/);
      expect(badBead).not.toContain("bd-");
      expect(badBead).not.toContain("bad bead!");
    } finally {
      cleanup();
    }
  });
});

describe("beads id", () => {
  test("log --bead 写在实验 frontmatter，why 多一行，且不进 evidence", async () => {
    const { root, cleanup } = copyFixture();
    try {
      const before = Store.open(root).nodes.size;
      const logged = await runInProcess([
        "--root",
        root,
        "log",
        "记下 bead",
        "--id",
        "exp-bead",
        "--bead",
        "bd-a1b2",
        "--evidence",
        "runs://salt",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const store = Store.open(root);
      expect(store.nodes.size).toBe(before + 1);
      const node = store.nodes.get("exp-bead");
      expect(node?.kind).toBe("experiment");
      if (node?.kind !== "experiment") throw new Error("unexpected");
      expect(node.bead).toBe("bd-a1b2");
      expect(node.evidence).toEqual(["runs://salt"]);
      expect(node.extra.bead).toBeUndefined();
      const text = readFileSync(node.file!, "utf8");
      expect(text).toContain("\nbead: bd-a1b2\n");
      expect(text.split("\nbead:")[0]).not.toContain("bd-a1b2");

      const why = await runInProcess(["--root", root, "why", "exp-bead"]);
      expect(why.code, why.err).toBe(0);
      expect(why.out).toContain("beads: bd-a1b2");
    } finally {
      cleanup();
    }
  });

  test("非法或空的 --bead 被拒绝，且不建节点", async () => {
    const { root, cleanup } = copyFixture();
    try {
      const before = Store.open(root).nodes.size;
      const nope = await runInProcess([
        "--root",
        root,
        "log",
        "坏 bead",
        "--bead",
        "bad bead!",
        "--hits",
        "new:不该出现的卡点",
      ]);
      expect(nope.code).toBe(1);
      expect(nope.err).toContain("不合法");
      const afterNope = Store.open(root);
      expect(afterNope.nodes.size).toBe(before);
      expect([...afterNope.nodes.values()].some((node) => node.title === "坏 bead")).toBe(false);
      expect([...afterNope.nodes.values()].some((node) => node.title === "不该出现的卡点")).toBe(false);

      const empty = await runInProcess(["--root", root, "log", "空 bead", "--bead", ""]);
      expect(empty.code).toBe(1);
      expect(empty.err).toContain("空");
      expect(Store.open(root).nodes.size).toBe(before);

      const blank = await runInProcess(["--root", root, "log", "空白 bead", "--bead", "   "]);
      expect(blank.code).toBe(1);
      expect(Store.open(root).nodes.size).toBe(before);
    } finally {
      cleanup();
    }
  });

  test("不带 --bead 不写字段；edit 可改成层级 id，方向节点拒绝", async () => {
    const { root, cleanup } = copyFixture();
    try {
      const logged = await runInProcess([
        "--root",
        root,
        "log",
        "没有 bead",
        "--id",
        "exp-no-bead",
      ]);
      expect(logged.code, logged.err).toBe(0);
      const created = Store.open(root).nodes.get("exp-no-bead");
      if (created?.kind !== "experiment") throw new Error("unexpected");
      expect(created.bead).toBe("");
      expect(readFileSync(created.file!, "utf8")).not.toMatch(/^bead:/m);

      const edited = await runInProcess(["--root", root, "edit", "exp-no-bead", "--bead", "bd-a3f8.1"]);
      expect(edited.code, edited.err).toBe(0);
      const updated = Store.open(root).nodes.get("exp-no-bead");
      if (updated?.kind !== "experiment") throw new Error("unexpected");
      expect(updated.bead).toBe("bd-a3f8.1");
      expect(updated.evidence).toEqual([]);

      const rejected = await runInProcess(["--root", root, "edit", "exp-no-bead", "--bead", "bad bead!"]);
      expect(rejected.code).toBe(1);
      const kept = Store.open(root).nodes.get("exp-no-bead");
      if (kept?.kind !== "experiment") throw new Error("unexpected");
      expect(kept.bead).toBe("bd-a3f8.1");

      const direction = await runInProcess(["--root", root, "edit", "dir-cache", "--bead", "bd-a1b2"]);
      expect(direction.code).toBe(1);
      expect(direction.err).toContain("实验");
      const directionNode = Store.open(root).nodes.get("dir-cache");
      expect(directionNode?.kind).toBe("direction");
      expect(readFileSync(directionNode!.file!, "utf8")).not.toMatch(/^bead:/m);
    } finally {
      cleanup();
    }
  });

  test("verdict --bead 写在未定案实验上；非法 id 不改文件，非实验拒绝", async () => {
    const { root, cleanup } = copyFixture();
    try {
      const opened = await runInProcess(["--root", root, "log", "待判 bead", "--id", "exp-verdict-bead"]);
      expect(opened.code, opened.err).toBe(0);
      const created = Store.open(root).nodes.get("exp-verdict-bead");
      if (created?.kind !== "experiment") throw new Error("unexpected");
      const before = readFileSync(created.file!, "utf8");
      const beforeCount = Store.open(root).nodes.size;

      const nope = await runInProcess([
        "--root",
        root,
        "verdict",
        "exp-verdict-bead",
        "support",
        "--bead",
        "bad bead!",
        "--hits",
        "new:不该出现的卡点",
      ]);
      expect(nope.code).toBe(1);
      expect(nope.err).toContain("不合法");
      expect(readFileSync(created.file!, "utf8")).toBe(before);
      const afterNope = Store.open(root);
      expect(afterNope.nodes.size).toBe(beforeCount);
      expect([...afterNope.nodes.values()].some((node) => node.title === "不该出现的卡点")).toBe(false);
      const kept = afterNope.nodes.get("exp-verdict-bead");
      if (kept?.kind !== "experiment") throw new Error("unexpected");
      expect(kept.verdict).toBe("open");
      expect(kept.bead).toBe("");

      const accepted = await runInProcess([
        "--root",
        root,
        "verdict",
        "exp-verdict-bead",
        "support",
        "--bead",
        "bd-a1b2",
        "--evidence",
        "runs://verdict-bead",
      ]);
      expect(accepted.code, accepted.err).toBe(0);
      const updated = Store.open(root).nodes.get("exp-verdict-bead");
      if (updated?.kind !== "experiment") throw new Error("unexpected");
      expect(updated.verdict).toBe("support");
      expect(updated.bead).toBe("bd-a1b2");
      expect(updated.evidence).toEqual(["runs://verdict-bead"]);
      expect(updated.extra.bead).toBeUndefined();
      const text = readFileSync(updated.file!, "utf8");
      expect(text).toContain("\nbead: bd-a1b2\n");
      expect(text.split("\nbead:")[0]).not.toContain("bd-a1b2");

      const keptAgain = await runInProcess(["--root", root, "verdict", "exp-verdict-bead", "open"]);
      expect(keptAgain.code, keptAgain.err).toBe(0);
      const still = Store.open(root).nodes.get("exp-verdict-bead");
      if (still?.kind !== "experiment") throw new Error("unexpected");
      expect(still.verdict).toBe("open");
      expect(still.bead).toBe("bd-a1b2");

      const directionNode = Store.open(root).nodes.get("dir-cache");
      expect(directionNode?.kind).toBe("direction");
      const directionBefore = readFileSync(directionNode!.file!, "utf8");
      const direction = await runInProcess(["--root", root, "verdict", "dir-cache", "support", "--bead", "bd-a1b2"]);
      expect(direction.code).toBe(1);
      expect(direction.err).toContain("实验");
      expect(readFileSync(directionNode!.file!, "utf8")).toBe(directionBefore);
    } finally {
      cleanup();
    }
  });

  test("stats 只数记了 bead 的实验，JSON 是数字，文本不列出 id", async () => {
    const { root, cleanup } = tempDir();
    try {
      const init = await runInProcess(["--root", root, "init", "--name", "stats-bead"]);
      expect(init.code, init.err).toBe(0);
      const tagged = await runInProcess([
        "--root",
        root,
        "log",
        "带 bead 的实验",
        "--id",
        "exp-with-bead",
        "--bead",
        "bd-a1b2",
      ]);
      expect(tagged.code, tagged.err).toBe(0);
      const plain = await runInProcess(["--root", root, "log", "没有 bead 的实验", "--id", "exp-no-bead"]);
      expect(plain.code, plain.err).toBe(0);

      const json = await runInProcess(["--root", root, "--json", "stats"]);
      expect(json.code, json.err).toBe(0);
      const data = JSON.parse(json.out) as { experimentsWithBead: number; badDate: number };
      expect(data.experimentsWithBead).toBe(1);
      expect(data.badDate).toBe(0);
      expect(json.out).not.toContain("bd-a1b2");

      const human = await runInProcess(["--root", root, "stats"]);
      expect(human.code, human.err).toBe(0);
      expect(human.out).toContain("记了 beads id: 1");
      expect(human.out).toContain("日期不是合法公历日: 0");
      expect(human.out).not.toContain("bd-a1b2");
    } finally {
      cleanup();
    }
  });

  test("stats 把非法公历日单独计数，零也列出，不改节点", async () => {
    const { root, cleanup } = tempDir();
    try {
      const init = await runInProcess(["--root", root, "init", "--name", "stats-date"]);
      expect(init.code, init.err).toBe(0);
      const badDay = await runInProcess(["--root", root, "log", "二月三十", "--id", "exp-bad-day"]);
      expect(badDay.code, badDay.err).toBe(0);
      const badMonth = await runInProcess(["--root", root, "log", "十三月", "--id", "exp-bad-month"]);
      expect(badMonth.code, badMonth.err).toBe(0);
      const leap = await runInProcess(["--root", root, "log", "闰日", "--id", "exp-leap", "--date", "2024-02-29"]);
      expect(leap.code, leap.err).toBe(0);

      const dayPath = join(root, ".cairn", "nodes", "exp-bad-day.md");
      const monthPath = join(root, ".cairn", "nodes", "exp-bad-month.md");
      const leapPath = join(root, ".cairn", "nodes", "exp-leap.md");
      writeFileSync(dayPath, readFileSync(dayPath, "utf8").replace(/^date: .*$/m, "date: 2026-02-30"));
      writeFileSync(monthPath, readFileSync(monthPath, "utf8").replace(/^date: .*$/m, "date: 2026-13-01"));
      const dayBefore = readFileSync(dayPath, "utf8");
      const monthBefore = readFileSync(monthPath, "utf8");
      const leapBefore = readFileSync(leapPath, "utf8");

      const json = await runInProcess(["--root", root, "--json", "stats"]);
      expect(json.code, json.err).toBe(0);
      const data = JSON.parse(json.out) as {
        badDate: number;
        issues: { errors: number; warnings: number };
      };
      expect(data.badDate).toBe(2);
      expect(data.badDate).toBeLessThanOrEqual(data.issues.warnings);
      // open 且没写 method 的实验另有一条警告，非法日期是在这之上的 2。
      expect(data.issues.warnings).toBe(data.badDate + 1);

      const human = await runInProcess(["--root", root, "stats"]);
      expect(human.code, human.err).toBe(0);
      expect(human.out).toContain("日期不是合法公历日: 2");
      expect(human.out).toContain(`数据问题: 0 error · ${data.issues.warnings} warning`);
      expect(readFileSync(dayPath, "utf8")).toBe(dayBefore);
      expect(readFileSync(monthPath, "utf8")).toBe(monthBefore);
      expect(readFileSync(leapPath, "utf8")).toBe(leapBefore);
    } finally {
      cleanup();
    }
  });
});
