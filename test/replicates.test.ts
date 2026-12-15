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

describe("复现", () => {
  test("log 记下复现，不改原实验的判决；check 仍按各次自己的退出码", async () => {
    const { root, cleanup } = tempDir("cairn-replicates-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "again"])).code).toBe(0);
      const original = await runInProcess([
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
      expect(original.code, original.err).toBe(0);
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

      const again = await runInProcess([
        "--root",
        root,
        "log",
        "换一台机器再跑 k=64",
        "--id",
        "exp-again",
        "--replicates",
        "exp-k64",
        "--replicates",
        "fnd-order",
        "--verdict",
        "support",
        "--final",
        "--conditions",
        "host=other",
        "--evidence",
        "runs://again",
      ]);
      expect(again.code, again.err).toBe(0);

      const store = Store.open(root);
      const node = store.nodes.get("exp-again");
      if (node?.kind !== "experiment") throw new Error("exp-again missing");
      expect(node.replicates).toEqual(["exp-k64", "fnd-order"]);
      expect(node.from).toEqual([]);
      expect(node.against).toEqual([]);
      expect(node.inspiredBy).toEqual([]);
      const file = node.file ? readFileSync(node.file, "utf8") : "";
      expect(file).toContain("replicates:");
      expect(file).toContain("复现");
      expect(file).toContain("exp-k64");
      expect(file).toContain("fnd-order");

      const source = Store.open(root).nodes.get("exp-k64");
      if (source?.kind !== "experiment") throw new Error("exp-k64 missing");
      expect(source.verdict).toBe("refute");
      expect(source.final).toBe(true);

      const checkOriginal = await runInProcess(["--root", root, "--json", "check", "k=64 已死"]);
      expect(checkOriginal.code, checkOriginal.out).toBe(3);
      const originalParsed = JSON.parse(checkOriginal.out) as {
        exitCode: number;
        hits: {
          id: string;
          deadEnd: boolean;
          replicatedBy?: { id: string; verdict: string; final: boolean }[];
        }[];
      };
      expect(originalParsed.exitCode).toBe(3);
      const originalHit = originalParsed.hits.find((hit) => hit.id === "exp-k64");
      expect(originalHit?.deadEnd).toBe(true);
      expect(originalHit?.replicatedBy).toEqual([{ id: "exp-again", verdict: "support", final: true }]);

      const checkAgain = await runInProcess(["--root", root, "--json", "check", "换一台机器"]);
      expect(checkAgain.code, checkAgain.out).toBe(0);
      const againParsed = JSON.parse(checkAgain.out) as {
        exitCode: number;
        hits: {
          id: string;
          deadEnd: boolean;
          replicates?: { id: string; kind: string; verdict?: string; final?: boolean }[];
        }[];
      };
      expect(againParsed.exitCode).toBe(0);
      const againHit = againParsed.hits.find((hit) => hit.id === "exp-again");
      expect(againHit?.deadEnd).toBe(false);
      expect(againHit?.replicates).toEqual([
        { id: "exp-k64", kind: "experiment", verdict: "refute", final: true },
        { id: "fnd-order", kind: "finding" },
      ]);

      const text = await runInProcess(["--root", root, "check", "k=64 已死"]);
      expect(text.out).toContain("被复现: exp-again（支持·定案）");
      const textAgain = await runInProcess(["--root", root, "check", "换一台机器"]);
      expect(textAgain.out).toContain("复现: exp-k64（否定·定案） · fnd-order");

      const why = await runInProcess(["--root", root, "why", "exp-again"]);
      expect(why.code, why.err).toBe(0);
      expect(why.out).toContain("复现");
      expect(why.out).toContain("exp-k64");
      const whyOriginal = await runInProcess(["--root", root, "why", "exp-k64"]);
      expect(whyOriginal.out).toContain("被这些实验复现");
      expect(whyOriginal.out).toContain("exp-again");
      const whyFinding = await runInProcess(["--root", root, "why", "fnd-order"]);
      expect(whyFinding.out).toContain("被这些实验复现");
      expect(whyFinding.out).toContain("exp-again");

      const rendered = await runInProcess(["--root", root, "render", "--out", "-"]);
      expect(rendered.code, rendered.err).toBe(0);
      expect(rendered.out).toContain("复现");

      const out = mkdtempSync(join(tmpdir(), "cairn-replicates-tree-"));
      exportTree(loadTreeGraph(root), {
        outDir: out,
        projectRoot: root,
        directionId: null,
        scope: "full",
      });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("复现");
      expect(treeText).toContain("exp-k64");
      expect(treeText).not.toContain('parent: "[[exp-k64');
    } finally {
      cleanup();
    }
  });

  test("复现成环被拒绝；手写进文件的环由 doctor 报 replicates-cycle", async () => {
    const { root, cleanup } = tempDir("cairn-replicates-cycle-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "甲", "--id", "exp-a"])).code).toBe(0);
      expect(
        (await runInProcess(["--root", root, "log", "乙", "--id", "exp-b", "--replicates", "exp-a"])).code,
      ).toBe(0);

      const self = await runInProcess(["--root", root, "edit", "exp-a", "--replicates", "exp-a"]);
      expect(self.code).toBe(1);
      expect(self.err).toContain("复现");

      const back = await runInProcess(["--root", root, "edit", "exp-a", "--replicates", "exp-b"]);
      expect(back.code).toBe(1);
      expect(back.err).toContain("绕回");
      const still = Store.open(root).nodes.get("exp-a");
      if (still?.kind !== "experiment") throw new Error("exp-a missing");
      expect(still.replicates).toEqual([]);

      const removed = await runInProcess(["--root", root, "edit", "exp-b", "--replicates-remove", "exp-a"]);
      expect(removed.code, removed.err).toBe(0);
      const cleared = Store.open(root).nodes.get("exp-b");
      if (cleared?.kind !== "experiment") throw new Error("exp-b missing");
      expect(cleared.replicates).toEqual([]);

      const store = Store.open(root);
      const left = store.nodes.get("exp-a");
      const right = store.nodes.get("exp-b");
      if (left?.kind !== "experiment" || right?.kind !== "experiment") throw new Error("pair missing");
      left.replicates = ["exp-b"];
      right.replicates = ["exp-a"];
      store.save(left);
      store.save(right);
      const doctor = await runInProcess(["--root", root, "doctor"]);
      expect(doctor.code).toBe(1);
      expect(doctor.out).toContain("replicates-cycle");

      const missing = await runInProcess(["--root", root, "edit", "exp-a", "--replicates", "not-a-node"]);
      expect(missing.code).toBe(1);
      const blocker = await runInProcess(["--root", root, "blk", "磁盘满了", "--id", "blk-disk"]);
      expect(blocker.code, blocker.err).toBe(0);
      const blockedKind = await runInProcess(["--root", root, "edit", "exp-a", "--replicates", "blk-disk"]);
      expect(blockedKind.code).toBe(1);
    } finally {
      cleanup();
    }
  });

  test("旧文件没有 replicates 仍能读，干净时不写这个字段", async () => {
    const { root, cleanup } = tempDir("cairn-replicates-absent-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "旧实验", "--id", "exp-old"])).code).toBe(0);
      const store = Store.open(root);
      const node = store.nodes.get("exp-old");
      if (node?.kind !== "experiment" || !node.file) throw new Error("exp-old missing");
      expect(node.replicates).toEqual([]);
      expect(readFileSync(node.file, "utf8")).not.toMatch(/^replicates:/m);
    } finally {
      cleanup();
    }
  });
});
