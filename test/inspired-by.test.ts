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

describe("来源", () => {
  test("log 记下来源，不把它当成接续；来源的定案否定仍是 exit 3", async () => {
    const { root, cleanup } = tempDir("cairn-inspired-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "spark"])).code).toBe(0);
      const source = await runInProcess([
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
        "runs://k64",
      ]);
      expect(source.code, source.err).toBe(0);
      const finding = await runInProcess([
        "--root",
        root,
        "fnd",
        "顺序不该影响准确率",
        "--id",
        "fnd-order",
        "--evidence",
        "runs://order",
      ]);
      expect(finding.code, finding.err).toBe(0);

      const sparked = await runInProcess([
        "--root",
        root,
        "log",
        "换一种顺序再量",
        "--id",
        "exp-reorder",
        "--inspired-by",
        "exp-k64",
        "--inspired-by",
        "fnd-order",
        "--verdict",
        "support",
        "--final",
        "--conditions",
        "order=fixed",
        "--evidence",
        "runs://reorder",
      ]);
      expect(sparked.code, sparked.err).toBe(0);

      const store = Store.open(root);
      const node = store.nodes.get("exp-reorder");
      if (node?.kind !== "experiment") throw new Error("exp-reorder missing");
      expect(node.inspiredBy).toEqual(["exp-k64", "fnd-order"]);
      expect(node.from).toEqual([]);
      const file = node.file ? readFileSync(node.file, "utf8") : "";
      expect(file).toContain("来源");
      expect(file).toContain("exp-k64");
      expect(file).toContain("fnd-order");

      const checkSource = await runInProcess(["--root", root, "check", "k=64 已死"]);
      expect(checkSource.code, checkSource.out).toBe(3);
      const checkSparked = await runInProcess(["--root", root, "check", "换一种顺序"]);
      expect(checkSparked.code, checkSparked.out).toBe(0);

      const why = await runInProcess(["--root", root, "why", "exp-reorder"]);
      expect(why.code, why.err).toBe(0);
      expect(why.out).toContain("来源");
      expect(why.out).toContain("exp-k64");
      const whySource = await runInProcess(["--root", root, "why", "exp-k64"]);
      expect(whySource.out).toContain("被这些实验当来源");
      expect(whySource.out).toContain("exp-reorder");
      const whyFinding = await runInProcess(["--root", root, "why", "fnd-order"]);
      expect(whyFinding.out).toContain("被这些实验当来源");
      expect(whyFinding.out).toContain("exp-reorder");

      const rendered = await runInProcess(["--root", root, "render", "--out", "-"]);
      expect(rendered.code, rendered.err).toBe(0);
      expect(rendered.out).toContain("来源");

      const out = mkdtempSync(join(tmpdir(), "cairn-inspired-tree-"));
      exportTree(loadTreeGraph(root), {
        outDir: out,
        projectRoot: root,
        directionId: null,
        scope: "full",
      });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("来源");
      expect(treeText).toContain("exp-k64");
      expect(treeText).not.toContain('parent: "[[exp-k64');
    } finally {
      cleanup();
    }
  });

  test("来源成环被拒绝；手写进文件的环由 doctor 报 inspired-cycle", async () => {
    const { root, cleanup } = tempDir("cairn-inspired-cycle-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "甲", "--id", "exp-a"])).code).toBe(0);
      expect(
        (await runInProcess(["--root", root, "log", "乙", "--id", "exp-b", "--inspired-by", "exp-a"])).code,
      ).toBe(0);

      const self = await runInProcess(["--root", root, "edit", "exp-a", "--inspired-by", "exp-a"]);
      expect(self.code).toBe(1);
      expect(self.err).toContain("来源");

      const back = await runInProcess(["--root", root, "edit", "exp-a", "--inspired-by", "exp-b"]);
      expect(back.code).toBe(1);
      expect(back.err).toContain("绕回");
      const still = Store.open(root).nodes.get("exp-a");
      if (still?.kind !== "experiment") throw new Error("exp-a missing");
      expect(still.inspiredBy).toEqual([]);

      const removed = await runInProcess(["--root", root, "edit", "exp-b", "--inspired-by-remove", "exp-a"]);
      expect(removed.code, removed.err).toBe(0);
      const cleared = Store.open(root).nodes.get("exp-b");
      if (cleared?.kind !== "experiment") throw new Error("exp-b missing");
      expect(cleared.inspiredBy).toEqual([]);

      const store = Store.open(root);
      const left = store.nodes.get("exp-a");
      const right = store.nodes.get("exp-b");
      if (left?.kind !== "experiment" || right?.kind !== "experiment") throw new Error("pair missing");
      left.inspiredBy = ["exp-b"];
      right.inspiredBy = ["exp-a"];
      store.save(left);
      store.save(right);
      const doctor = await runInProcess(["--root", root, "doctor"]);
      expect(doctor.code).toBe(1);
      expect(doctor.out).toContain("inspired-cycle");

      const wrongKind = await runInProcess(["--root", root, "edit", "exp-a", "--inspired-by", "not-a-node"]);
      expect(wrongKind.code).toBe(1);
      const blocker = await runInProcess([
        "--root",
        root,
        "blk",
        "磁盘满了",
        "--id",
        "blk-disk",
      ]);
      expect(blocker.code, blocker.err).toBe(0);
      const blockedKind = await runInProcess(["--root", root, "edit", "exp-a", "--inspired-by", "blk-disk"]);
      expect(blockedKind.code).toBe(1);
    } finally {
      cleanup();
    }
  });

  test("旧文件没有 inspiredBy 仍能读，干净时不写这个字段", async () => {
    const { root, cleanup } = tempDir("cairn-inspired-absent-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "旧实验", "--id", "exp-old"])).code).toBe(0);
      const store = Store.open(root);
      const node = store.nodes.get("exp-old");
      if (node?.kind !== "experiment" || !node.file) throw new Error("exp-old missing");
      expect(node.inspiredBy).toEqual([]);
      expect(readFileSync(node.file, "utf8")).not.toMatch(/^inspiredBy:/m);
    } finally {
      cleanup();
    }
  });
});
