import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { formatArtifactRecord, parseArtifactRecord, parseNode } from "../src/model.ts";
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

describe("产物", () => {
  test("log 记下产出的文件，不把它当成证据，也不改退出码", async () => {
    const { root, cleanup } = tempDir("cairn-artifacts-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "artifacts"])).code).toBe(0);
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
        "--artifact",
        "指标|runs://k64/metrics.json",
        "--artifact",
        "曲线|plots/k64.png",
      ]);
      expect(logged.code, logged.err).toBe(0);

      const store = Store.open(root);
      const node = store.nodes.get("exp-k64");
      if (node?.kind !== "experiment") throw new Error("exp-k64 missing");
      expect(node.artifacts).toEqual([
        { label: "指标", pointer: "runs://k64/metrics.json" },
        { label: "曲线", pointer: "plots/k64.png" },
      ]);
      expect(node.evidence).toEqual(["runs://verdict"]);
      expect(node.runs).toEqual([]);
      const file = node.file ? readFileSync(node.file, "utf8") : "";
      expect(file).toContain("指标|runs://k64/metrics.json");
      expect(file).toContain("曲线|plots/k64.png");

      const check = await runInProcess(["--root", root, "check", "k=64 已死"]);
      expect(check.code, check.out).toBe(3);
      const byPointer = await runInProcess(["--root", root, "check", "metrics.json"]);
      expect(byPointer.code, byPointer.out).toBe(3);
      const why = await runInProcess(["--root", root, "why", "exp-k64"]);
      expect(why.code, why.err).toBe(0);
      expect(why.out).toContain("产物");
      expect(why.out).toContain("指标|runs://k64/metrics.json");
      expect(why.out).toContain("runs://verdict");

      const out = mkdtempSync(join(tmpdir(), "cairn-artifacts-tree-"));
      exportTree(loadTreeGraph(root), { outDir: out, projectRoot: root, directionId: null, scope: "full" });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("产物");
      expect(treeText).toContain("指标 runs://k64/metrics.json");
      expect(treeText).toContain("曲线 plots/k64.png");
    } finally {
      cleanup();
    }
  });

  test("edit 追加与摘除；相同一行只留一次；已定案也能补，判决不动", async () => {
    const { root, cleanup } = tempDir("cairn-artifacts-edit-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      await refute(root, "基线", "exp-base");

      const added = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-base",
        "--artifact",
        "指标|runs://base/metrics.json",
        "--artifact",
        "指标|runs://base/metrics.json",
      ]);
      expect(added.code, added.err).toBe(0);
      const store = Store.open(root);
      const node = store.nodes.get("exp-base");
      if (node?.kind !== "experiment") throw new Error("exp-base missing");
      expect(node.artifacts).toEqual([{ label: "指标", pointer: "runs://base/metrics.json" }]);
      expect(node.verdict).toBe("refute");
      expect(node.final).toBe(true);
      expect(node.evidence).toEqual(["runs://verdict"]);

      const replaced = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-base",
        "--artifact-remove",
        "指标|runs://base/metrics.json",
        "--artifact",
        "曲线|plots/base.png",
      ]);
      expect(replaced.code, replaced.err).toBe(0);
      const again = Store.open(root).nodes.get("exp-base");
      if (again?.kind !== "experiment") throw new Error("exp-base missing");
      expect(again.artifacts).toEqual([{ label: "曲线", pointer: "plots/base.png" }]);
      expect(again.verdict).toBe("refute");
      expect(again.evidence).toEqual(["runs://verdict"]);
    } finally {
      cleanup();
    }
  });

  test("格式不对拒绝且不写文件；手写的坏行让节点读不进来；结论上不接受", async () => {
    const { root, cleanup } = tempDir("cairn-artifacts-bad-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      await refute(root, "基线", "exp-base");

      const missingBar = await runInProcess([
        "--root",
        root,
        "log",
        "乱写",
        "--id",
        "exp-bad",
        "--artifact",
        "只有名字",
      ]);
      expect(missingBar.code).toBe(1);
      expect(missingBar.err).toContain("缺少指针");
      expect(Store.open(root).nodes.has("exp-bad")).toBe(false);

      const emptyPointer = await runInProcess([
        "--root",
        root,
        "log",
        "乱写",
        "--id",
        "exp-empty",
        "--artifact",
        "指标|",
      ]);
      expect(emptyPointer.code).toBe(1);
      expect(emptyPointer.err).toContain("缺少指针");
      expect(Store.open(root).nodes.has("exp-empty")).toBe(false);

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
      const wrongKind = await runInProcess([
        "--root",
        root,
        "edit",
        "fnd-one",
        "--artifact",
        "指标|runs://one",
      ]);
      expect(wrongKind.code).toBe(1);
      expect(wrongKind.err).toContain("只用于实验");

      const file = Store.open(root).nodes.get("exp-base")?.file;
      if (!file) throw new Error("exp-base file missing");
      const text = readFileSync(file, "utf8");
      writeFileSync(file, text.replace("verdict: refute", "verdict: refute\nartifacts:\n  - 只有名字"));
      const broken = Store.open(root);
      expect(broken.nodes.has("exp-base")).toBe(false);
      expect(broken.issues.some((issue) => issue.message.includes("缺少指针"))).toBe(true);

      writeFileSync(file, text);
      expect(Store.open(root).nodes.get("exp-base")?.kind).toBe("experiment");
    } finally {
      cleanup();
    }
  });

  test("竖线只切第一处；空列表不写进文件；旧文件没有这个字段", () => {
    expect(parseArtifactRecord("指标|runs://id|extra").record).toEqual({
      label: "指标",
      pointer: "runs://id|extra",
    });
    expect(parseArtifactRecord(" 曲线 | plots/a.png ").record).toEqual({
      label: "曲线",
      pointer: "plots/a.png",
    });
    expect(formatArtifactRecord({ label: "指标", pointer: "runs://id" })).toBe("指标|runs://id");
    expect(parseArtifactRecord("|runs://id").error).toContain("缺少产物名");

    const parsed = parseNode(
      "---\nid: exp-plain\nkind: experiment\ntitle: 没产物\nverdict: open\n---\n# 没产物\n",
    );
    if (parsed.node?.kind !== "experiment") throw new Error(parsed.error ?? "parse failed");
    expect(parsed.node.artifacts).toEqual([]);
    expect(parsed.error).toBeNull();
  });
});
