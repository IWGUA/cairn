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
        { status: "completed", where: "runner", pointer: "runs://k64", invalidReason: "" },
        { status: "failed", where: "device", pointer: "test_records/k64.log", invalidReason: "" },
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
      expect(node.runs).toEqual([{ status: "running", where: "runner", pointer: "", invalidReason: "" }]);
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
      expect(again.runs).toEqual([{ status: "completed", where: "runner", pointer: "runs://base", invalidReason: "" }]);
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
      invalidReason: "",
    });
    expect(parseRunRecord("canceled").record).toEqual({ status: "canceled", where: "", pointer: "", invalidReason: "" });
    expect(formatRunRecord({ status: "failed", where: "", pointer: "runs://id", invalidReason: "" })).toBe(
      "failed|runs://id",
    );
    expect(formatRunRecord({ status: "running", where: "runner", pointer: "", invalidReason: "" })).toBe(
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
        { status: "completed", where: "runner", pointer: "runs://void", invalidReason: "分母用错了" },
        { status: "completed", where: "runner", pointer: "runs://kept", invalidReason: "" },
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
        { status: "completed", where: "runner", pointer: "runs://id#7", invalidReason: "" },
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
});
