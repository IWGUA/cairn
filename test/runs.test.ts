import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { formatRunRecord, parseNode, parseRunRecord } from "../src/model.ts";
import { Store } from "../src/store.ts";
import { exportTree, loadTreeGraph } from "../src/tree.ts";
import { runInProcess, tempDir } from "./helpers.ts";

function readMarkdown(dir: string): string {
  let text = "";
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) text += readMarkdown(path);
    else if (entry.name.endsWith(".md")) text += readFileSync(path, "utf8");
  }
  return text;
}

async function refute(root: string, title: string, id: string): Promise<void> {
  const result = await runInProcess([
    "--root",
    root,
    "log",
    title,
    "--id",
    id,
    "--verdict",
    "refute",
    "--final",
    "--conditions",
    "k=64",
    "--evidence",
    "runs://verdict",
  ]);
  expect(result.code, result.err).toBe(0);
}

describe("跑的记录", () => {
  test("log 记下跑过没有，不把它当成证据，也不改退出码", async () => {
    const { root, cleanup } = tempDir("cairn-runs-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "runs"])).code).toBe(0);
      const logged = await runInProcess([
        "--root",
        root,
        "log",
        "k=64 已死",
        "--id",
        "exp-k64",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "k=64",
        "--evidence",
        "runs://verdict",
        "--ran",
        "completed@runner|runs://k64",
        "--ran",
        "failed@device|test_records/k64.log",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const store = Store.open(root);
      const node = store.nodes.get("exp-k64");
      if (node?.kind !== "experiment") throw new Error("exp-k64 missing");
      expect(node.runs).toEqual([
        { status: "completed", where: "runner", pointer: "runs://k64", seed: "", command: "", outdir: "", invalidReason: "" },
        { status: "failed", where: "device", pointer: "test_records/k64.log", seed: "", command: "", outdir: "", invalidReason: "" },
      ]);
      expect(node.evidence).toEqual(["runs://verdict"]);
      const file = node.file ? readFileSync(node.file, "utf8") : "";
      expect(file).toContain("completed@runner|runs://k64");
      expect(file).toContain("failed@device|test_records/k64.log");

      const check = await runInProcess(["--root", root, "check", "k=64 已死"]);
      expect(check.code, check.out).toBe(3);
      const why = await runInProcess(["--root", root, "why", "exp-k64"]);
      expect(why.code, why.err).toBe(0);
      expect(why.out).toContain("跑过");
      expect(why.out).toContain("completed@runner|runs://k64");
      expect(why.out).toContain("runs://verdict");

      const out = mkdtempSync(join(tmpdir(), "cairn-runs-tree-"));
      exportTree(loadTreeGraph(root), { outDir: out, projectRoot: root, directionId: null, scope: "full" });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("跑过");
      expect(treeText).toContain("completed@runner runs://k64");
      expect(treeText).toContain("failed@device test_records/k64.log");
    } finally {
      cleanup();
    }
  });

  test("edit 追加与摘除；相同一行只留一次；已定案也能补，判决不动", async () => {
    const { root, cleanup } = tempDir("cairn-runs-edit-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      await refute(root, "基线", "exp-base");

      const added = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-base",
        "--ran",
        "running@runner",
        "--ran",
        "running@runner",
      ]);
      expect(added.code, added.err).toBe(0);
      const store = Store.open(root);
      const node = store.nodes.get("exp-base");
      if (node?.kind !== "experiment") throw new Error("exp-base missing");
      expect(node.runs).toEqual([{ status: "running", where: "runner", pointer: "", seed: "", command: "", outdir: "", invalidReason: "" }]);
      expect(node.verdict).toBe("refute");
      expect(node.final).toBe(true);

      const replaced = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-base",
        "--ran-remove",
        "running@runner",
        "--ran",
        "completed@runner|runs://base",
      ]);
      expect(replaced.code, replaced.err).toBe(0);
      const again = Store.open(root).nodes.get("exp-base");
      if (again?.kind !== "experiment") throw new Error("exp-base missing");
      expect(again.runs).toEqual([{ status: "completed", where: "runner", pointer: "runs://base", seed: "", command: "", outdir: "", invalidReason: "" }]);
      expect(again.verdict).toBe("refute");
    } finally {
      cleanup();
    }
  });

  test("格式不对拒绝且不写文件；手写的坏行让节点读不进来；没有指针由 doctor 报 run-no-pointer", async () => {
    const { root, cleanup } = tempDir("cairn-runs-bad-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      await refute(root, "基线", "exp-base");

      const bad = await runInProcess(["--root", root, "log", "乱写", "--id", "exp-bad", "--ran", "done@runner|runs://x"]);
      expect(bad.code).toBe(1);
      expect(bad.err).toContain("状态不对");
      expect(Store.open(root).nodes.has("exp-bad")).toBe(false);

      const onFinding = await runInProcess([
        "--root",
        root,
        "fnd",
        "一条结论",
        "--id",
        "fnd-one",
        "--evidence",
        "runs://one",
      ]);
      expect(onFinding.code, onFinding.err).toBe(0);
      const wrongKind = await runInProcess(["--root", root, "edit", "fnd-one", "--ran", "completed@runner|runs://one"]);
      expect(wrongKind.code).toBe(1);
      expect(wrongKind.err).toContain("只用于实验");

      const file = Store.open(root).nodes.get("exp-base")?.file;
      if (!file) throw new Error("exp-base file missing");
      const text = readFileSync(file, "utf8");
      writeFileSync(file, text.replace("verdict: refute", "verdict: refute\nruns:\n  - done@runner|runs://x"));
      const broken = Store.open(root);
      expect(broken.nodes.has("exp-base")).toBe(false);
      expect(broken.issues.some((issue) => issue.message.includes("状态不对"))).toBe(true);

      writeFileSync(file, text.replace("verdict: refute", "verdict: refute\nruns:\n  - completed@runner"));
      const doctor = await runInProcess(["--root", root, "doctor"]);
      expect(doctor.code, doctor.err).toBe(0);
      expect(doctor.out).toContain("run-no-pointer");
      expect(doctor.out).toContain("exp-base");
    } finally {
      cleanup();
    }
  });

  test("省略的段读回来还是同一条；空列表不写进文件", () => {
    expect(parseRunRecord("completed|runs://id").record).toEqual({
      status: "completed",
      where: "",
      pointer: "runs://id",
      seed: "",
      command: "", outdir: "",
      invalidReason: "",
    });
    expect(parseRunRecord("canceled").record).toEqual({
      status: "canceled",
      where: "",
      pointer: "",
      seed: "",
      command: "", outdir: "",
      invalidReason: "",
    });
    expect(formatRunRecord({ status: "failed", where: "", pointer: "runs://id", seed: "", command: "", outdir: "", invalidReason: "" })).toBe(
      "failed|runs://id",
    );
    expect(formatRunRecord({ status: "running", where: "runner", pointer: "", seed: "", command: "", outdir: "", invalidReason: "" })).toBe(
      "running@runner",
    );

    const parsed = parseNode(
      "---\nid: exp-plain\nkind: experiment\ntitle: 没跑过\nverdict: open\n---\n# 没跑过\n",
    );
    if (parsed.node?.kind !== "experiment") throw new Error(parsed.error ?? "parse failed");
    expect(parsed.node.runs).toEqual([]);
    expect(parsed.error).toBeNull();
  });

  test("这一次的数字不算只记在这一条上，不改判决，也不改退出码", async () => {
    const { root, cleanup } = tempDir("cairn-runs-void-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "voided"])).code).toBe(0);
      const logged = await runInProcess([
        "--root",
        root,
        "log",
        "k=64 已死",
        "--result",
        "数字不算的那一次",
        "--id",
        "exp-void",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "k=64",
        "--evidence",
        "runs://verdict",
        "--ran",
        "completed#分母用错了@runner|runs://void",
        "--ran",
        "completed@runner|runs://kept",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const store = Store.open(root);
      const node = store.nodes.get("exp-void");
      if (node?.kind !== "experiment") throw new Error("exp-void missing");
      expect(node.runs).toEqual([
        { status: "completed", where: "runner", pointer: "runs://void", seed: "", command: "", outdir: "", invalidReason: "分母用错了" },
        { status: "completed", where: "runner", pointer: "runs://kept", seed: "", command: "", outdir: "", invalidReason: "" },
      ]);
      expect(node.verdict).toBe("refute");
      expect(node.final).toBe(true);
      expect(node.evidenceStatus).toBe("clean");
      const file = node.file ? readFileSync(node.file, "utf8") : "";
      expect(file).toContain("completed#分母用错了@runner|runs://void");
      expect(file).not.toContain("evidenceStatus");

      const check = await runInProcess(["--root", root, "check", "k=64 已死"]);
      expect(check.code, check.out).toBe(3);
      expect(check.out).toContain("这次跑的数字不算: completed#分母用错了@runner|runs://void");
      expect(check.out).not.toContain("runs://kept");

      const byReason = await runInProcess(["--root", root, "--json", "check", "数字不算的那一次"]);
      expect(byReason.code, byReason.out).toBe(3);
      const hit = JSON.parse(byReason.out).hits.find((item: { id: string }) => item.id === "exp-void");
      expect(hit.field).toBe("body");
      expect(hit.voidedRuns).toEqual(["completed#分母用错了@runner|runs://void"]);
      expect(hit.signals.poisonedEvidence).toBeNull();

      const why = await runInProcess(["--root", root, "why", "exp-void"]);
      expect(why.code, why.err).toBe(0);
      expect(why.out).toContain("completed#分母用错了@runner|runs://void（数字不算，不是判决）");
      expect(why.out).toContain("completed@runner|runs://kept");

      const hyp = await runInProcess([
        "--root",
        root,
        "hyp",
        "分母错了所以 k=64 死了",
        "--id",
        "hyp-void",
      ]);
      expect(hyp.code, hyp.err).toBe(0);
      const linked = await runInProcess(["--root", root, "edit", "exp-void", "--hyp", "hyp-void"]);
      expect(linked.code, linked.err).toBe(0);
      const status = await runInProcess(["--root", root, "why", "hyp-void"]);
      expect(status.code, status.err).toBe(0);
      expect(status.out).toContain("已证伪");

      const out = mkdtempSync(join(tmpdir(), "cairn-runs-void-tree-"));
      exportTree(loadTreeGraph(root), { outDir: out, projectRoot: root, directionId: null, scope: "full" });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("completed@runner runs://void（不算: 分母用错了）");
      expect(treeText).toContain("completed@runner runs://kept");
      expect(treeText).not.toContain("runs://kept（不算");

      const empty = await runInProcess(["--root", root, "edit", "exp-void", "--ran", "completed#@runner|runs://empty"]);
      expect(empty.code).toBe(1);
      expect(empty.err).toContain("没写原因");
      const still = Store.open(root).nodes.get("exp-void");
      if (still?.kind !== "experiment") throw new Error("exp-void missing");
      expect(still.runs).toHaveLength(2);

      const withMark = await runInProcess([
        "--root",
        root,
        "log",
        "指针里有井号",
        "--id",
        "exp-hash",
        "--ran",
        "completed@runner|runs://id#7",
      ]);
      expect(withMark.code, withMark.err).toBe(0);
      const hashed = Store.open(root).nodes.get("exp-hash");
      if (hashed?.kind !== "experiment") throw new Error("exp-hash missing");
      expect(hashed.runs).toEqual([
        { status: "completed", where: "runner", pointer: "runs://id#7", seed: "", command: "", outdir: "", invalidReason: "" },
      ]);

      const broken = Store.open(root).nodes.get("exp-void")?.file;
      if (!broken) throw new Error("exp-void file missing");
      const text = readFileSync(broken, "utf8");
      writeFileSync(
        broken,
        text.replace("completed#分母用错了@runner|runs://void", "completed#@runner|runs://void"),
      );
      const reloaded = Store.open(root);
      expect(reloaded.nodes.has("exp-void")).toBe(false);
      expect(reloaded.issues.some((issue) => issue.message.includes("没写原因"))).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("种子只记在这一条上；没写不是 seed 0；不改判决，也不改退出码", async () => {
    const { root, cleanup } = tempDir("cairn-runs-seed-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "seeded"])).code).toBe(0);
      const hyp = await runInProcess(["--root", root, "hyp", "种子决定覆盖", "--id", "hyp-seed"]);
      expect(hyp.code, hyp.err).toBe(0);
      const logged = await runInProcess([
        "--root",
        root,
        "log",
        "k=64 已死",
        "--id",
        "exp-seed",
        "--hyp",
        "hyp-seed",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "k=64",
        "--evidence",
        "runs://verdict",
        "--ran",
        "completed@runner|runs://a~42",
        "--ran",
        " completed#分母用错了@runner|runs://b~7 ",
        "--ran",
        "failed@device|test_records/plain.log",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const store = Store.open(root);
      const node = store.nodes.get("exp-seed");
      if (node?.kind !== "experiment") throw new Error("exp-seed missing");
      expect(node.runs).toEqual([
        { status: "completed", where: "runner", pointer: "runs://a", seed: "42", command: "", outdir: "", invalidReason: "" },
        { status: "completed", where: "runner", pointer: "runs://b", seed: "7", command: "", outdir: "", invalidReason: "分母用错了" },
        { status: "failed", where: "device", pointer: "test_records/plain.log", seed: "", command: "", outdir: "", invalidReason: "" },
      ]);
      expect(node.verdict).toBe("refute");
      expect(node.final).toBe(true);
      expect(node.method).toBe("");
      const file = node.file ? readFileSync(node.file, "utf8") : "";
      expect(file).toContain("completed@runner|runs://a~42");
      expect(file).toContain("completed#分母用错了@runner|runs://b~7");
      expect(file).toContain("failed@device|test_records/plain.log");
      expect(file).not.toContain("~0");
      expect(file).not.toContain("seed:");

      const bare = parseRunRecord("completed~42");
      expect(bare.record).toEqual({
        status: "completed",
        where: "",
        pointer: "",
        seed: "42",
        command: "", outdir: "",
        invalidReason: "",
      });
      expect(formatRunRecord(bare.record!)).toBe("completed~42");
      const whereOnly = parseRunRecord("running@runner~abc");
      expect(whereOnly.record).toEqual({
        status: "running",
        where: "runner",
        pointer: "",
        seed: "abc",
        command: "", outdir: "",
        invalidReason: "",
      });
      expect(formatRunRecord(whereOnly.record!)).toBe("running@runner~abc");
      expect(parseRunRecord("completed@runner|runs://id~").error).toContain("没写是哪一个");
      expect(parseRunRecord("completed@runner|runs://id~4~2").error).toContain("不能再写");
      expect(parseRunRecord("completed#分母用错了~42").record).toEqual({
        status: "completed",
        where: "",
        pointer: "",
        seed: "42",
        command: "", outdir: "",
        invalidReason: "分母用错了",
      });
      expect(parseRunRecord("completed#~42").error).toContain("没写原因");

      const check = await runInProcess(["--root", root, "check", "k=64 已死"]);
      expect(check.code, check.out).toBe(3);
      expect(check.out).toContain("这次的种子: completed@runner|runs://a~42");
      expect(check.out).toContain("这次的种子: completed#分母用错了@runner|runs://b~7");
      expect(check.out).toContain("这次跑的数字不算: completed#分母用错了@runner|runs://b~7");
      expect(check.out).not.toContain("test_records/plain.log");

      const bySeed = await runInProcess(["--root", root, "--json", "check", "42"]);
      expect(bySeed.code, bySeed.out).toBe(3);
      const hit = JSON.parse(bySeed.out).hits.find((item: { id: string }) => item.id === "exp-seed");
      expect(hit.field).toBe("body");
      expect(hit.deadEnd).toBe(true);
      expect(hit.reopenable).toBe(false);
      expect(hit.seededRuns).toEqual([
        "completed@runner|runs://a~42",
        "completed#分母用错了@runner|runs://b~7",
      ]);
      expect(hit.voidedRuns).toEqual(["completed#分母用错了@runner|runs://b~7"]);
      expect(hit.signals.poisonedEvidence).toBeNull();

      const why = await runInProcess(["--root", root, "why", "exp-seed"]);
      expect(why.code, why.err).toBe(0);
      expect(why.out).toContain("completed@runner|runs://a~42（种子，不是判决）");
      expect(why.out).toContain("completed#分母用错了@runner|runs://b~7（种子，不是判决）（数字不算，不是判决）");
      expect(why.out).toContain("failed@device|test_records/plain.log");
      expect(why.out).not.toContain("plain.log（种子");

      const status = await runInProcess(["--root", root, "why", "hyp-seed"]);
      expect(status.out).toContain("已证伪");

      const out = mkdtempSync(join(tmpdir(), "cairn-runs-seed-tree-"));
      exportTree(loadTreeGraph(root), { outDir: out, projectRoot: root, directionId: null, scope: "full" });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("completed@runner runs://a 种子 42");
      expect(treeText).toContain("completed@runner runs://b 种子 7（不算: 分母用错了）");
      expect(treeText).toContain("failed@device test_records/plain.log");
      expect(treeText).not.toContain("plain.log 种子");

      const empty = await runInProcess(["--root", root, "edit", "exp-seed", "--ran", "completed@runner|runs://c~"]);
      expect(empty.code).toBe(1);
      expect(empty.err).toContain("没写是哪一个");
      const still = Store.open(root).nodes.get("exp-seed");
      if (still?.kind !== "experiment") throw new Error("exp-seed missing");
      expect(still.runs).toHaveLength(3);
      expect(still.verdict).toBe("refute");

      const added = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-seed",
        "--ran",
        "running@runner~9",
        "--ran",
        "running@runner~9",
      ]);
      expect(added.code, added.err).toBe(0);
      const edited = Store.open(root).nodes.get("exp-seed");
      if (edited?.kind !== "experiment") throw new Error("exp-seed missing");
      expect(edited.runs.filter((run) => run.seed === "9")).toEqual([
        { status: "running", where: "runner", pointer: "", seed: "9", command: "", outdir: "", invalidReason: "" },
      ]);
      expect(edited.final).toBe(true);

      const removed = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-seed",
        "--ran-remove",
        "running@runner~9",
      ]);
      expect(removed.code, removed.err).toBe(0);
      const after = Store.open(root).nodes.get("exp-seed");
      if (after?.kind !== "experiment") throw new Error("exp-seed missing");
      expect(after.runs.some((run) => run.seed === "9")).toBe(false);
      expect(after.runs).toHaveLength(3);

      const broken = Store.open(root).nodes.get("exp-seed")?.file;
      if (!broken) throw new Error("exp-seed file missing");
      const text = readFileSync(broken, "utf8");
      writeFileSync(broken, text.replace("completed@runner|runs://a~42", "completed@runner|runs://a~"));
      const reloaded = Store.open(root);
      expect(reloaded.nodes.has("exp-seed")).toBe(false);
      expect(reloaded.issues.some((issue) => issue.message.includes("没写是哪一个"))).toBe(true);
      expect(() => loadTreeGraph(root)).toThrow(/没写是哪一个/);

      writeFileSync(broken, text.replace("completed@runner|runs://a~42", "completed@runner|runs://a~4~2"));
      expect(Store.open(root).issues.some((issue) => issue.message.includes("不能再写"))).toBe(true);
      expect(() => loadTreeGraph(root)).toThrow(/不能再写/);
    } finally {
      cleanup();
    }
  });

  test("命令只记在这一条上；没写不是空命令；不改判决，也不改退出码", async () => {
    const { root, cleanup } = tempDir("cairn-runs-command-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "commanded"])).code).toBe(0);
      const hyp = await runInProcess(["--root", root, "hyp", "命令决定覆盖", "--id", "hyp-cmd"]);
      expect(hyp.code, hyp.err).toBe(0);
      const logged = await runInProcess([
        "--root",
        root,
        "log",
        "k=64 已死",
        "--id",
        "exp-cmd",
        "--hyp",
        "hyp-cmd",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "k=64",
        "--evidence",
        "runs://verdict",
        "--ran",
        "completed@runner|runs://a~42~~python eval.py --k 64",
        "--ran",
        " completed#分母用错了@runner|runs://b~~python eval.py --k 128 ",
        "--ran",
        "failed@device|test_records/plain.log",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const store = Store.open(root);
      const node = store.nodes.get("exp-cmd");
      if (node?.kind !== "experiment") throw new Error("exp-cmd missing");
      expect(node.runs).toEqual([
        {
          status: "completed",
          where: "runner",
          pointer: "runs://a",
          seed: "42",
          command: "python eval.py --k 64", outdir: "",
          invalidReason: "",
        },
        {
          status: "completed",
          where: "runner",
          pointer: "runs://b",
          seed: "",
          command: "python eval.py --k 128", outdir: "",
          invalidReason: "分母用错了",
        },
        {
          status: "failed",
          where: "device",
          pointer: "test_records/plain.log",
          seed: "",
          command: "", outdir: "",
          invalidReason: "",
        },
      ]);
      expect(node.verdict).toBe("refute");
      expect(node.final).toBe(true);
      expect(node.method).toBe("");
      const file = node.file ? readFileSync(node.file, "utf8") : "";
      expect(file).toContain("completed@runner|runs://a~42~~python eval.py --k 64");
      expect(file).toContain("completed#分母用错了@runner|runs://b~~python eval.py --k 128");
      expect(file).toContain("failed@device|test_records/plain.log");
      expect(file).not.toContain("command:");

      const bare = parseRunRecord("completed~~python eval.py");
      expect(bare.record).toEqual({
        status: "completed",
        where: "",
        pointer: "",
        seed: "",
        command: "python eval.py", outdir: "",
        invalidReason: "",
      });
      expect(formatRunRecord(bare.record!)).toBe("completed~~python eval.py");
      const tildeInCommand = parseRunRecord("running@runner~~python eval.py --seed ~7");
      expect(tildeInCommand.record).toEqual({
        status: "running",
        where: "runner",
        pointer: "",
        seed: "",
        command: "python eval.py --seed ~7", outdir: "",
        invalidReason: "",
      });
      expect(formatRunRecord(tildeInCommand.record!)).toBe("running@runner~~python eval.py --seed ~7");
      expect(parseRunRecord("completed@runner|runs://id~~").error).toContain("没写是哪一条");
      expect(parseRunRecord("completed@runner|runs://id~42~~").error).toContain("没写是哪一条");
      // 一个 ~ 仍是种子，空格也留在种子里。命令要从 ~~ 开始。
      expect(parseRunRecord("completed@runner|runs://id~python eval.py").record).toEqual({
        status: "completed",
        where: "runner",
        pointer: "runs://id",
        seed: "python eval.py",
        command: "", outdir: "",
        invalidReason: "",
      });
      expect(parseRunRecord("completed@runner|runs://id~42~python").error).toContain("不能再写");

      const check = await runInProcess(["--root", root, "check", "k=64 已死"]);
      expect(check.code, check.out).toBe(3);
      expect(check.out).toContain("这次的命令: completed@runner|runs://a~42~~python eval.py --k 64");
      expect(check.out).toContain("这次的命令: completed#分母用错了@runner|runs://b~~python eval.py --k 128");
      expect(check.out).toContain("这次的种子: completed@runner|runs://a~42~~python eval.py --k 64");
      expect(check.out).toContain("这次跑的数字不算: completed#分母用错了@runner|runs://b~~python eval.py --k 128");
      expect(check.out).not.toContain("test_records/plain.log");

      const byCommand = await runInProcess(["--root", root, "--json", "check", "eval.py"]);
      expect(byCommand.code, byCommand.out).toBe(3);
      const hit = JSON.parse(byCommand.out).hits.find((item: { id: string }) => item.id === "exp-cmd");
      expect(hit.field).toBe("body");
      expect(hit.deadEnd).toBe(true);
      expect(hit.reopenable).toBe(false);
      expect(hit.commandedRuns).toEqual([
        "completed@runner|runs://a~42~~python eval.py --k 64",
        "completed#分母用错了@runner|runs://b~~python eval.py --k 128",
      ]);
      expect(hit.seededRuns).toEqual(["completed@runner|runs://a~42~~python eval.py --k 64"]);
      expect(hit.voidedRuns).toEqual(["completed#分母用错了@runner|runs://b~~python eval.py --k 128"]);
      expect(hit.signals.poisonedEvidence).toBeNull();

      const why = await runInProcess(["--root", root, "why", "exp-cmd"]);
      expect(why.code, why.err).toBe(0);
      expect(why.out).toContain(
        "completed@runner|runs://a~42~~python eval.py --k 64（种子，不是判决）（命令，不是判决）",
      );
      expect(why.out).toContain(
        "completed#分母用错了@runner|runs://b~~python eval.py --k 128（命令，不是判决）（数字不算，不是判决）",
      );
      expect(why.out).toContain("failed@device|test_records/plain.log");
      expect(why.out).not.toContain("plain.log（命令");

      const status = await runInProcess(["--root", root, "why", "hyp-cmd"]);
      expect(status.out).toContain("已证伪");

      const out = mkdtempSync(join(tmpdir(), "cairn-runs-command-tree-"));
      exportTree(loadTreeGraph(root), { outDir: out, projectRoot: root, directionId: null, scope: "full" });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("completed@runner runs://a 种子 42 命令 python eval.py --k 64");
      expect(treeText).toContain("completed@runner runs://b 命令 python eval.py --k 128（不算: 分母用错了）");
      expect(treeText).toContain("failed@device test_records/plain.log");
      expect(treeText).not.toContain("plain.log 命令");

      const empty = await runInProcess(["--root", root, "edit", "exp-cmd", "--ran", "completed@runner|runs://c~~"]);
      expect(empty.code).toBe(1);
      expect(empty.err).toContain("没写是哪一条");
      const still = Store.open(root).nodes.get("exp-cmd");
      if (still?.kind !== "experiment") throw new Error("exp-cmd missing");
      expect(still.runs).toHaveLength(3);
      expect(still.verdict).toBe("refute");

      const added = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-cmd",
        "--ran",
        "running@runner~~python eval.py --k 256",
        "--ran",
        "running@runner~~python eval.py --k 256",
      ]);
      expect(added.code, added.err).toBe(0);
      const edited = Store.open(root).nodes.get("exp-cmd");
      if (edited?.kind !== "experiment") throw new Error("exp-cmd missing");
      expect(edited.runs.filter((run) => run.command === "python eval.py --k 256")).toEqual([
        {
          status: "running",
          where: "runner",
          pointer: "",
          seed: "",
          command: "python eval.py --k 256", outdir: "",
          invalidReason: "",
        },
      ]);
      expect(edited.final).toBe(true);

      const removed = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-cmd",
        "--ran-remove",
        "running@runner~~python eval.py --k 256",
      ]);
      expect(removed.code, removed.err).toBe(0);
      const after = Store.open(root).nodes.get("exp-cmd");
      if (after?.kind !== "experiment") throw new Error("exp-cmd missing");
      expect(after.runs.some((run) => run.command === "python eval.py --k 256")).toBe(false);
      expect(after.runs).toHaveLength(3);

      const broken = Store.open(root).nodes.get("exp-cmd")?.file;
      if (!broken) throw new Error("exp-cmd file missing");
      const text = readFileSync(broken, "utf8");
      writeFileSync(
        broken,
        text.replace(
          "completed@runner|runs://a~42~~python eval.py --k 64",
          "completed@runner|runs://a~42~~",
        ),
      );
      const reloaded = Store.open(root);
      expect(reloaded.nodes.has("exp-cmd")).toBe(false);
      expect(reloaded.issues.some((issue) => issue.message.includes("没写是哪一条"))).toBe(true);
      expect(() => loadTreeGraph(root)).toThrow(/没写是哪一条/);
    } finally {
      cleanup();
    }
  });

  test("产物目录只记在这一条上；没写不是空目录；不改判决，也不改退出码", async () => {
    const { root, cleanup } = tempDir("cairn-runs-outdir-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "outed"])).code).toBe(0);
      const hyp = await runInProcess(["--root", root, "hyp", "目录决定覆盖", "--id", "hyp-out"]);
      expect(hyp.code, hyp.err).toBe(0);
      const logged = await runInProcess([
        "--root",
        root,
        "log",
        "k=64 已死",
        "--id",
        "exp-out",
        "--hyp",
        "hyp-out",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "k=64",
        "--evidence",
        "runs://verdict",
        "--artifact",
        "指标|runs://metrics",
        "--ran",
        "completed@runner|runs://a~42~~python eval.py --k 64~~~/tmp/run_64",
        "--ran",
        " completed#分母用错了@runner|runs://b~~~/tmp/run_128 ",
        "--ran",
        "failed@device|test_records/plain.log",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const store = Store.open(root);
      const node = store.nodes.get("exp-out");
      if (node?.kind !== "experiment") throw new Error("exp-out missing");
      expect(node.runs).toEqual([
        {
          status: "completed",
          where: "runner",
          pointer: "runs://a",
          seed: "42",
          command: "python eval.py --k 64",
          outdir: "/tmp/run_64",
          invalidReason: "",
        },
        {
          status: "completed",
          where: "runner",
          pointer: "runs://b",
          seed: "",
          command: "",
          outdir: "/tmp/run_128",
          invalidReason: "分母用错了",
        },
        {
          status: "failed",
          where: "device",
          pointer: "test_records/plain.log",
          seed: "",
          command: "",
          outdir: "",
          invalidReason: "",
        },
      ]);
      expect(node.artifacts).toEqual([{ label: "指标", pointer: "runs://metrics" }]);
      expect(node.verdict).toBe("refute");
      expect(node.final).toBe(true);
      expect(node.method).toBe("");
      const file = node.file ? readFileSync(node.file, "utf8") : "";
      expect(file).toContain("completed@runner|runs://a~42~~python eval.py --k 64~~~/tmp/run_64");
      expect(file).toContain("completed#分母用错了@runner|runs://b~~~/tmp/run_128");
      expect(file).toContain("failed@device|test_records/plain.log");
      expect(file).not.toMatch(/^outdir:/m);

      const bare = parseRunRecord("completed~~~/tmp/run_7");
      expect(bare.error).toBeNull();
      expect(bare.record).toEqual({
        status: "completed",
        where: "",
        pointer: "",
        seed: "",
        command: "",
        outdir: "/tmp/run_7",
        invalidReason: "",
      });
      expect(formatRunRecord(bare.record!)).toBe("completed~~~/tmp/run_7");
      const tildeInOutdir = parseRunRecord("running@runner~~~/tmp/run~7");
      expect(tildeInOutdir.record).toEqual({
        status: "running",
        where: "runner",
        pointer: "",
        seed: "",
        command: "",
        outdir: "/tmp/run~7",
        invalidReason: "",
      });
      expect(formatRunRecord(tildeInOutdir.record!)).toBe("running@runner~~~/tmp/run~7");
      // 两个 ~ 仍是命令。目录要从 ~~~ 开始。命令里的 ~ 留在命令里。
      expect(parseRunRecord("completed~~python eval.py --out ~/tmp").record).toEqual({
        status: "completed",
        where: "",
        pointer: "",
        seed: "",
        command: "python eval.py --out ~/tmp",
        outdir: "",
        invalidReason: "",
      });
      // 三个连着的 ~ 切开目录，即使它写在命令里面。
      expect(parseRunRecord("completed~~echo ~~~/tmp/out").record).toEqual({
        status: "completed",
        where: "",
        pointer: "",
        seed: "",
        command: "echo",
        outdir: "/tmp/out",
        invalidReason: "",
      });
      expect(parseRunRecord("completed@runner|runs://id~~~").error).toContain("没写是哪一个");
      expect(parseRunRecord("completed@runner|runs://id~42~~~").error).toContain("没写是哪一个");
      expect(parseRunRecord("completed@runner|runs://id~~python~~~").error).toContain("没写是哪一个");

      const check = await runInProcess(["--root", root, "check", "k=64 已死"]);
      expect(check.code, check.out).toBe(3);
      expect(check.out).toContain(
        "这次的产物目录: completed@runner|runs://a~42~~python eval.py --k 64~~~/tmp/run_64",
      );
      expect(check.out).toContain("这次的产物目录: completed#分母用错了@runner|runs://b~~~/tmp/run_128");
      expect(check.out).toContain("这次的命令: completed@runner|runs://a~42~~python eval.py --k 64~~~/tmp/run_64");
      expect(check.out).toContain("这次的种子: completed@runner|runs://a~42~~python eval.py --k 64~~~/tmp/run_64");
      expect(check.out).toContain("这次跑的数字不算: completed#分母用错了@runner|runs://b~~~/tmp/run_128");
      expect(check.out).not.toContain("test_records/plain.log");

      const byOutdir = await runInProcess(["--root", root, "--json", "check", "run_64"]);
      expect(byOutdir.code, byOutdir.out).toBe(3);
      const hit = JSON.parse(byOutdir.out).hits.find((item: { id: string }) => item.id === "exp-out");
      expect(hit.field).toBe("body");
      expect(hit.deadEnd).toBe(true);
      expect(hit.reopenable).toBe(false);
      expect(hit.outdirRuns).toEqual([
        "completed@runner|runs://a~42~~python eval.py --k 64~~~/tmp/run_64",
        "completed#分母用错了@runner|runs://b~~~/tmp/run_128",
      ]);
      expect(hit.commandedRuns).toEqual(["completed@runner|runs://a~42~~python eval.py --k 64~~~/tmp/run_64"]);
      expect(hit.seededRuns).toEqual(["completed@runner|runs://a~42~~python eval.py --k 64~~~/tmp/run_64"]);
      expect(hit.voidedRuns).toEqual(["completed#分母用错了@runner|runs://b~~~/tmp/run_128"]);
      expect(hit.signals.poisonedEvidence).toBeNull();

      const why = await runInProcess(["--root", root, "why", "exp-out"]);
      expect(why.code, why.err).toBe(0);
      expect(why.out).toContain(
        "completed@runner|runs://a~42~~python eval.py --k 64~~~/tmp/run_64（种子，不是判决）（命令，不是判决）（产物目录，不是产物）",
      );
      expect(why.out).toContain(
        "completed#分母用错了@runner|runs://b~~~/tmp/run_128（产物目录，不是产物）（数字不算，不是判决）",
      );
      expect(why.out).toContain("failed@device|test_records/plain.log");
      expect(why.out).not.toContain("plain.log（产物目录");

      const status = await runInProcess(["--root", root, "why", "hyp-out"]);
      expect(status.out).toContain("已证伪");

      const out = mkdtempSync(join(tmpdir(), "cairn-runs-outdir-tree-"));
      exportTree(loadTreeGraph(root), { outDir: out, projectRoot: root, directionId: null, scope: "full" });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("completed@runner runs://a 种子 42 命令 python eval.py --k 64 目录 /tmp/run_64");
      expect(treeText).toContain("completed@runner runs://b 目录 /tmp/run_128（不算: 分母用错了）");
      expect(treeText).toContain("failed@device test_records/plain.log");
      expect(treeText).not.toContain("plain.log 目录");

      const empty = await runInProcess(["--root", root, "edit", "exp-out", "--ran", "completed@runner|runs://c~~~"]);
      expect(empty.code).toBe(1);
      expect(empty.err).toContain("没写是哪一个");
      const still = Store.open(root).nodes.get("exp-out");
      if (still?.kind !== "experiment") throw new Error("exp-out missing");
      expect(still.runs).toHaveLength(3);
      expect(still.verdict).toBe("refute");

      const added = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-out",
        "--ran",
        "running@runner~~~/tmp/run_256",
        "--ran",
        "running@runner~~~/tmp/run_256",
      ]);
      expect(added.code, added.err).toBe(0);
      const edited = Store.open(root).nodes.get("exp-out");
      if (edited?.kind !== "experiment") throw new Error("exp-out missing");
      expect(edited.runs.filter((run) => run.outdir === "/tmp/run_256")).toEqual([
        {
          status: "running",
          where: "runner",
          pointer: "",
          seed: "",
          command: "",
          outdir: "/tmp/run_256",
          invalidReason: "",
        },
      ]);
      expect(edited.final).toBe(true);

      const removed = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-out",
        "--ran-remove",
        "running@runner~~~/tmp/run_256",
      ]);
      expect(removed.code, removed.err).toBe(0);
      const after = Store.open(root).nodes.get("exp-out");
      if (after?.kind !== "experiment") throw new Error("exp-out missing");
      expect(after.runs.some((run) => run.outdir === "/tmp/run_256")).toBe(false);
      expect(after.runs).toHaveLength(3);

      const broken = Store.open(root).nodes.get("exp-out")?.file;
      if (!broken) throw new Error("exp-out file missing");
      const text = readFileSync(broken, "utf8");
      writeFileSync(
        broken,
        text.replace(
          "completed@runner|runs://a~42~~python eval.py --k 64~~~/tmp/run_64",
          "completed@runner|runs://a~42~~python eval.py --k 64~~~",
        ),
      );
      const reloaded = Store.open(root);
      expect(reloaded.nodes.has("exp-out")).toBe(false);
      expect(reloaded.issues.some((issue) => issue.message.includes("没写是哪一个"))).toBe(true);
      expect(() => loadTreeGraph(root)).toThrow(/没写是哪一个/);
    } finally {
      cleanup();
    }
  });
});
