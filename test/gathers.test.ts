import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

describe("汇总", () => {
  test("结论收进实验，不把它当成产出；定案否定仍是 exit 3", async () => {
    const { root, cleanup } = tempDir("cairn-gathers-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "gather"])).code).toBe(0);
      const dead = await runInProcess([
        "--root",
        root,
        "log",
        "k=64 基线",
        "--id",
        "exp-k64",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "k=64",
        "--evidence",
        "runs://k64",
      ]);
      expect(dead.code, dead.err).toBe(0);
      expect(
        (await runInProcess([
          "--root",
          root,
          "log",
          "k=128",
          "--id",
          "exp-k128",
          "--verdict",
          "support",
          "--final",
          "--conditions",
          "k=128",
          "--evidence",
          "runs://k128",
        ])).code,
      ).toBe(0);

      const finding = await runInProcess([
        "--root",
        root,
        "fnd",
        "k 越大覆盖越好",
        "--id",
        "fnd-k",
        "--gathers",
        "exp-k64",
        "--gathers",
        "exp-k128",
        "--evidence",
        "runs://k",
      ]);
      expect(finding.code, finding.err).toBe(0);

      const store = Store.open(root);
      const node = store.nodes.get("fnd-k");
      if (node?.kind !== "finding") throw new Error("fnd-k missing");
      expect(node.gathers).toEqual(["exp-k64", "exp-k128"]);
      const file = node.file ? readFileSync(node.file, "utf8") : "";
      expect(file).toContain("汇总");
      expect(file).toContain("exp-k64");
      const experiment = store.nodes.get("exp-k64");
      if (experiment?.kind !== "experiment") throw new Error("exp-k64 missing");
      expect(experiment.yields).toEqual([]);

      const checkDead = await runInProcess(["--root", root, "check", "k=64 基线"]);
      expect(checkDead.code, checkDead.out).toBe(3);
      const checkFinding = await runInProcess(["--root", root, "check", "k 越大覆盖越好"]);
      expect(checkFinding.code, checkFinding.out).toBe(0);

      const whyFinding = await runInProcess(["--root", root, "why", "fnd-k"]);
      expect(whyFinding.code, whyFinding.err).toBe(0);
      expect(whyFinding.out).toContain("汇总实验");
      expect(whyFinding.out).toContain("exp-k128");
      const whyExperiment = await runInProcess(["--root", root, "why", "exp-k64"]);
      expect(whyExperiment.out).toContain("被这些结论汇总");
      expect(whyExperiment.out).toContain("fnd-k");

      const rendered = await runInProcess(["--root", root, "render", "--out", "-"]);
      expect(rendered.code, rendered.err).toBe(0);
      expect(rendered.out).toContain("汇总");

      const out = mkdtempSync(join(tmpdir(), "cairn-gathers-tree-"));
      exportTree(loadTreeGraph(root), {
        outDir: out,
        projectRoot: root,
        directionId: null,
        scope: "full",
      });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("被汇总");
      expect(treeText).toContain("fnd-k");
      expect(treeText).not.toContain('parent: "[[fnd-k');
    } finally {
      cleanup();
    }
  });

  test("汇总成环被拒绝；手写进文件的环由 doctor 报 gathers-cycle", async () => {
    const { root, cleanup } = tempDir("cairn-gathers-cycle-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect(
        (await runInProcess([
          "--root",
          root,
          "log",
          "甲",
          "--id",
          "exp-a",
          "--yields",
          "new:甲的结论",
        ])).code,
      ).toBe(0);
      const store = Store.open(root);
      const experiment = store.nodes.get("exp-a");
      if (experiment?.kind !== "experiment") throw new Error("exp-a missing");
      const findingId = experiment.yields[0]!;

      const back = await runInProcess(["--root", root, "edit", findingId, "--gathers", "exp-a"]);
      expect(back.code).toBe(1);
      expect(back.err).toContain("绕回");
      const still = Store.open(root).nodes.get(findingId);
      if (still?.kind !== "finding") throw new Error("finding missing");
      expect(still.gathers).toEqual([]);

      const finding = store.nodes.get(findingId);
      if (finding?.kind !== "finding") throw new Error("finding missing");
      finding.gathers = ["exp-a"];
      store.save(finding);
      const doctor = await runInProcess(["--root", root, "doctor"]);
      expect(doctor.code).toBe(1);
      expect(doctor.out).toContain("gathers-cycle");

      const wrongKind = await runInProcess(["--root", root, "edit", "exp-a", "--gathers", findingId]);
      expect(wrongKind.code).toBe(1);
      expect(wrongKind.err).toContain("结论");
    } finally {
      cleanup();
    }
  });

  test("edit 可追加和摘除；旧文件没有 gathers 仍能读，干净时不写这个字段", async () => {
    const { root, cleanup } = tempDir("cairn-gathers-absent-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "旧实验", "--id", "exp-old"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "fnd", "旧结论", "--id", "fnd-old"])).code).toBe(0);
      const before = Store.open(root).nodes.get("fnd-old");
      if (before?.kind !== "finding" || !before.file) throw new Error("fnd-old missing");
      expect(before.gathers).toEqual([]);
      expect(readFileSync(before.file, "utf8")).not.toMatch(/^gathers:/m);

      const added = await runInProcess(["--root", root, "edit", "fnd-old", "--gathers", "exp-old"]);
      expect(added.code, added.err).toBe(0);
      const after = Store.open(root).nodes.get("fnd-old");
      if (after?.kind !== "finding") throw new Error("fnd-old missing");
      expect(after.gathers).toEqual(["exp-old"]);

      const removed = await runInProcess(["--root", root, "edit", "fnd-old", "--gathers-remove", "exp-old"]);
      expect(removed.code, removed.err).toBe(0);
      const cleared = Store.open(root).nodes.get("fnd-old");
      if (cleared?.kind !== "finding" || !cleared.file) throw new Error("fnd-old missing");
      expect(cleared.gathers).toEqual([]);
      expect(readFileSync(cleared.file, "utf8")).not.toMatch(/^gathers:/m);
    } finally {
      cleanup();
    }
  });
});
