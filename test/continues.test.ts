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

describe("接着做", () => {
  test("这次接着做上次，不把上次的定案否定改成没死；exit 仍是 3，也不成为父子", async () => {
    const { root, cleanup } = tempDir("cairn-continues-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "resume"])).code).toBe(0);
      const earlier = await runInProcess([
        "--root",
        root,
        "log",
        "k=64 在长尾上还没跑完",
        "--id",
        "exp-old",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "k=64",
        "--evidence",
        "runs://old",
        "--yields",
        "new:长尾还没做完",
      ]);
      expect(earlier.code, earlier.err).toBe(0);
      const store = Store.open(root);
      const old = store.nodes.get("exp-old");
      if (old?.kind !== "experiment") throw new Error("exp-old missing");
      const findingId = old.yields[0]!;

      const next = await runInProcess([
        "--root",
        root,
        "log",
        "把长尾那条线拿起来",
        "--id",
        "exp-next",
        "--continues",
        "exp-old",
        "--continues",
        findingId,
        "--verdict",
        "support",
        "--final",
        "--conditions",
        "k=128",
        "--evidence",
        "runs://next",
      ]);
      expect(next.code, next.err).toBe(0);

      const resumed = Store.open(root).nodes.get("exp-next");
      if (resumed?.kind !== "experiment" || !resumed.file) throw new Error("exp-next missing");
      expect(resumed.continues).toEqual(["exp-old", findingId]);
      expect(resumed.from).toEqual([]);
      const file = readFileSync(resumed.file, "utf8");
      expect(file).toContain("continues:");
      expect(file).toContain("接着做");
      expect(file).not.toMatch(/^from:/m);

      const checkOld = await runInProcess(["--root", root, "--json", "check", "还没跑完"]);
      expect(checkOld.code, checkOld.out).toBe(3);
      const oldParsed = JSON.parse(checkOld.out) as {
        exitCode: number;
        hits: {
          id: string;
          deadEnd: boolean;
          reopenable: boolean;
          resumedBy?: { id: string; verdict: string; final: boolean }[];
        }[];
      };
      expect(oldParsed.exitCode).toBe(3);
      const oldHit = oldParsed.hits.find((hit) => hit.id === "exp-old");
      expect(oldHit?.deadEnd).toBe(true);
      expect(oldHit?.reopenable).toBe(false);
      expect(oldHit?.resumedBy).toEqual([{ id: "exp-next", verdict: "support", final: true }]);
      const checkFinding = await runInProcess(["--root", root, "--json", "check", "长尾还没做完"]);
      expect(checkFinding.code, checkFinding.out).toBe(0);
      const findingParsed = JSON.parse(checkFinding.out) as {
        hits: {
          id: string;
          deadEnd: boolean;
          resumedBy?: { id: string; verdict: string; final: boolean }[];
        }[];
      };
      const findingHit = findingParsed.hits.find((hit) => hit.id === findingId);
      expect(findingHit?.deadEnd).toBe(false);
      expect(findingHit?.resumedBy).toEqual([{ id: "exp-next", verdict: "support", final: true }]);

      const checkNext = await runInProcess(["--root", root, "--json", "check", "拿起来"]);
      expect(checkNext.code, checkNext.out).toBe(0);
      const nextParsed = JSON.parse(checkNext.out) as {
        exitCode: number;
        hits: {
          id: string;
          continues?: { id: string; kind: string; verdict?: string; final?: boolean; superseded?: boolean }[];
        }[];
      };
      expect(nextParsed.exitCode).toBe(0);
      const nextHit = nextParsed.hits.find((hit) => hit.id === "exp-next");
      expect(nextHit?.continues).toEqual([
        { id: "exp-old", kind: "experiment", verdict: "refute", final: true },
        { id: findingId, kind: "finding", superseded: false },
      ]);

      const textOld = await runInProcess(["--root", root, "check", "还没跑完"]);
      expect(textOld.out).toContain("被接着做: exp-next（支持·定案）");
      const textNext = await runInProcess(["--root", root, "check", "拿起来"]);
      expect(textNext.out).toContain("接着做: exp-old（否定·定案）");
      expect(textNext.out).toContain(findingId);

      const whyNext = await runInProcess(["--root", root, "why", "exp-next"]);
      expect(whyNext.code, whyNext.err).toBe(0);
      expect(whyNext.out).toContain("接着做");
      expect(whyNext.out).toContain("exp-old");
      expect(whyNext.out).toContain("被这些实验接续: 无");
      const whyOld = await runInProcess(["--root", root, "why", "exp-old"]);
      expect(whyOld.out).toContain("被这些实验接着做");
      expect(whyOld.out).toContain("exp-next");
      expect(whyOld.out).toContain("被这些实验接续: 无");

      const rendered = await runInProcess(["--root", root, "render", "--out", "-"]);
      expect(rendered.code, rendered.err).toBe(0);
      expect(rendered.out).toContain("接着做");

      const out = mkdtempSync(join(tmpdir(), "cairn-continues-tree-"));
      exportTree(loadTreeGraph(root), {
        outDir: out,
        projectRoot: root,
        directionId: null,
        scope: "full",
      });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("接着做");
      expect(treeText).toContain("被接着做");
      expect(treeText).toContain("exp-old");
      expect(treeText).not.toContain(`parent: "[[exp-old`);
    } finally {
      cleanup();
    }
  });

  test("接着做自己、写到结论上、指向不存在的节点都会被拒绝；手写的环由 doctor 报", async () => {
    const { root, cleanup } = tempDir("cairn-continues-refuse-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "甲", "--id", "exp-a"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "乙", "--id", "exp-b"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "fnd", "一条结论", "--id", "fnd-k"])).code).toBe(0);

      const self = await runInProcess(["--root", root, "edit", "exp-a", "--continues", "exp-a"]);
      expect(self.code).toBe(1);
      expect(self.err).toContain("自己");
      const still = Store.open(root).nodes.get("exp-a");
      if (still?.kind !== "experiment") throw new Error("exp-a missing");
      expect(still.continues).toEqual([]);
      expect(still.from).toEqual([]);

      const wrongKind = await runInProcess(["--root", root, "edit", "fnd-k", "--continues", "exp-a"]);
      expect(wrongKind.code).toBe(1);
      expect(wrongKind.err).toContain("实验");

      const missing = await runInProcess(["--root", root, "log", "新实验", "--continues", "not-a-node"]);
      expect(missing.code).toBe(1);
      const created = [...Store.open(root).nodes.values()].find((node) => node.title === "新实验");
      expect(created).toBeUndefined();

      const noted = await runInProcess(["--root", root, "edit", "exp-a", "--continues", "exp-b"]);
      expect(noted.code, noted.err).toBe(0);
      const back = await runInProcess(["--root", root, "edit", "exp-b", "--continues", "exp-a"]);
      expect(back.code).toBe(1);
      expect(back.err).toContain("绕回");
      const kept = Store.open(root).nodes.get("exp-b");
      if (kept?.kind !== "experiment") throw new Error("exp-b missing");
      expect(kept.continues).toEqual([]);

      const hand = Store.open(root).nodes.get("exp-b");
      if (hand?.kind !== "experiment" || !hand.file) throw new Error("exp-b missing");
      hand.continues = ["exp-a"];
      Store.open(root).save(hand);
      const cycle = await runInProcess(["--root", root, "doctor"]);
      expect(cycle.code).toBe(1);
      expect(cycle.out).toContain("continues-cycle");
    } finally {
      cleanup();
    }
  });

  test("edit 可追加、摘除；旧文件没有 continues 仍能读，干净时不写这个字段", async () => {
    const { root, cleanup } = tempDir("cairn-continues-edit-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "旧实验", "--id", "exp-old"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "另一次", "--id", "exp-other"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "fnd", "旧结论", "--id", "fnd-old"])).code).toBe(0);
      const before = Store.open(root).nodes.get("exp-old");
      if (before?.kind !== "experiment" || !before.file) throw new Error("exp-old missing");
      expect(before.continues).toEqual([]);
      expect(readFileSync(before.file, "utf8")).not.toMatch(/^continues:/m);

      const added = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-other",
        "--continues",
        "exp-old",
        "--continues",
        "fnd-old",
      ]);
      expect(added.code, added.err).toBe(0);
      const after = Store.open(root).nodes.get("exp-other");
      if (after?.kind !== "experiment") throw new Error("exp-other missing");
      expect(after.continues).toEqual(["exp-old", "fnd-old"]);
      expect(after.from).toEqual([]);

      const removed = await runInProcess(["--root", root, "edit", "exp-other", "--continues-remove", "exp-old"]);
      expect(removed.code, removed.err).toBe(0);
      const oneLeft = Store.open(root).nodes.get("exp-other");
      if (oneLeft?.kind !== "experiment") throw new Error("exp-other missing");
      expect(oneLeft.continues).toEqual(["fnd-old"]);

      const clearedRun = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-other",
        "--continues-remove",
        "fnd-old",
      ]);
      expect(clearedRun.code, clearedRun.err).toBe(0);
      const cleared = Store.open(root).nodes.get("exp-other");
      if (cleared?.kind !== "experiment" || !cleared.file) throw new Error("exp-other missing");
      expect(cleared.continues).toEqual([]);
      expect(readFileSync(cleared.file, "utf8")).not.toMatch(/^continues:/m);
    } finally {
      cleanup();
    }
  });
});
