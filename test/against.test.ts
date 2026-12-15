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

describe("对照", () => {
  test("log 记下对照，不把它当成接续；定案否定仍是 exit 3", async () => {
    const { root, cleanup } = tempDir("cairn-against-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "compare"])).code).toBe(0);
      const baseline = await runInProcess([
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
      expect(baseline.code, baseline.err).toBe(0);

      const compared = await runInProcess([
        "--root",
        root,
        "log",
        "k=128 对照 k=64",
        "--id",
        "exp-k128",
        "--against",
        "exp-k64",
        "--verdict",
        "support",
        "--final",
        "--conditions",
        "k=128",
        "--evidence",
        "runs://k128",
      ]);
      expect(compared.code, compared.err).toBe(0);

      const store = Store.open(root);
      const node = store.nodes.get("exp-k128");
      if (node?.kind !== "experiment") throw new Error("exp-k128 missing");
      expect(node.against).toEqual(["exp-k64"]);
      expect(node.from).toEqual([]);
      const file = node.file ? readFileSync(node.file, "utf8") : "";
      expect(file).toContain("对照");
      expect(file).toContain("exp-k64");

      const checkBaseline = await runInProcess(["--root", root, "check", "k=64 基线"]);
      expect(checkBaseline.code, checkBaseline.out).toBe(3);
      const checkCompared = await runInProcess(["--root", root, "check", "k=128"]);
      expect(checkCompared.code, checkCompared.out).toBe(0);

      const why = await runInProcess(["--root", root, "why", "exp-k128"]);
      expect(why.code, why.err).toBe(0);
      expect(why.out).toContain("对照");
      expect(why.out).toContain("exp-k64");
      const whyBaseline = await runInProcess(["--root", root, "why", "exp-k64"]);
      expect(whyBaseline.out).toContain("被这些实验当作对照");
      expect(whyBaseline.out).toContain("exp-k128");

      const rendered = await runInProcess(["--root", root, "render", "--out", "-"]);
      expect(rendered.code, rendered.err).toBe(0);
      expect(rendered.out).toContain("对照");

      const out = mkdtempSync(join(tmpdir(), "cairn-against-tree-"));
      exportTree(loadTreeGraph(root), {
        outDir: out,
        projectRoot: root,
        directionId: null,
        scope: "full",
      });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("对照");
      expect(treeText).toContain("exp-k64");
      expect(treeText).not.toContain("parent: \"[[exp-k64");
    } finally {
      cleanup();
    }
  });

  test("对照成环被拒绝；手写进文件的环由 doctor 报 compares-cycle", async () => {
    const { root, cleanup } = tempDir("cairn-against-cycle-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "甲", "--id", "exp-a"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "乙", "--id", "exp-b", "--against", "exp-a"])).code).toBe(0);

      const self = await runInProcess(["--root", root, "edit", "exp-a", "--against", "exp-a"]);
      expect(self.code).toBe(1);
      expect(self.err).toContain("对照");

      const back = await runInProcess(["--root", root, "edit", "exp-a", "--against", "exp-b"]);
      expect(back.code).toBe(1);
      expect(back.err).toContain("绕回");
      const still = Store.open(root).nodes.get("exp-a");
      if (still?.kind !== "experiment") throw new Error("exp-a missing");
      expect(still.against).toEqual([]);

      const removed = await runInProcess(["--root", root, "edit", "exp-b", "--against-remove", "exp-a"]);
      expect(removed.code, removed.err).toBe(0);
      const cleared = Store.open(root).nodes.get("exp-b");
      if (cleared?.kind !== "experiment") throw new Error("exp-b missing");
      expect(cleared.against).toEqual([]);

      const store = Store.open(root);
      const left = store.nodes.get("exp-a");
      const right = store.nodes.get("exp-b");
      if (left?.kind !== "experiment" || right?.kind !== "experiment") throw new Error("pair missing");
      left.against = ["exp-b"];
      right.against = ["exp-a"];
      store.save(left);
      store.save(right);
      const doctor = await runInProcess(["--root", root, "doctor"]);
      expect(doctor.code).toBe(1);
      expect(doctor.out).toContain("compares-cycle");

      const wrongKind = await runInProcess(["--root", root, "edit", "exp-a", "--against", "not-an-experiment"]);
      expect(wrongKind.code).toBe(1);
    } finally {
      cleanup();
    }
  });

  test("旧文件没有 against 仍能读，干净时不写这个字段", async () => {
    const { root, cleanup } = tempDir("cairn-against-absent-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "旧实验", "--id", "exp-old"])).code).toBe(0);
      const store = Store.open(root);
      const node = store.nodes.get("exp-old");
      if (node?.kind !== "experiment" || !node.file) throw new Error("exp-old missing");
      expect(node.against).toEqual([]);
      expect(readFileSync(node.file, "utf8")).not.toMatch(/^against:/m);
    } finally {
      cleanup();
    }
  });
});
