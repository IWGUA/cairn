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

describe("用过", () => {
  test("log 记下用过，对方作废也不让这次重开；check 仍按各次自己的退出码", async () => {
    const { root, cleanup } = tempDir("cairn-uses-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "used"])).code).toBe(0);
      const older = await runInProcess([
        "--root",
        root,
        "log",
        "k=64 的覆盖率",
        "--id",
        "exp-k64",
        "--verdict",
        "support",
        "--final",
        "--conditions",
        "k=64",
        "--evidence",
        "runs://k64",
      ]);
      expect(older.code, older.err).toBe(0);
      const finding = await runInProcess([
        "--root",
        root,
        "fnd",
        "k 越大覆盖越好",
        "--id",
        "fnd-k",
        "--evidence",
        "runs://k",
      ]);
      expect(finding.code, finding.err).toBe(0);

      const next = await runInProcess([
        "--root",
        root,
        "log",
        "用 k=64 的数字再量长尾",
        "--id",
        "exp-tail",
        "--uses",
        "exp-k64",
        "--uses",
        "fnd-k",
        "--verdict",
        "support",
        "--final",
        "--conditions",
        "tail=long",
        "--evidence",
        "runs://tail",
      ]);
      expect(next.code, next.err).toBe(0);

      const store = Store.open(root);
      const node = store.nodes.get("exp-tail");
      if (node?.kind !== "experiment") throw new Error("exp-tail missing");
      expect(node.uses).toEqual(["exp-k64", "fnd-k"]);
      expect(node.assumes).toEqual([]);
      expect(node.from).toEqual([]);
      expect(node.against).toEqual([]);
      expect(node.inspiredBy).toEqual([]);
      expect(node.replicates).toEqual([]);
      const file = node.file ? readFileSync(node.file, "utf8") : "";
      expect(file).toContain("uses:");
      expect(file).toContain("用过");
      expect(file).toContain("exp-k64");
      expect(file).toContain("fnd-k");

      const later = await runInProcess([
        "--root",
        root,
        "fnd",
        "k=64 的覆盖率不成立",
        "--id",
        "fnd-k64-no",
        "--supersedes",
        "fnd-k",
        "--evidence",
        "runs://no",
      ]);
      expect(later.code, later.err).toBe(0);

      const checkNext = await runInProcess(["--root", root, "--json", "check", "再量长尾"]);
      expect(checkNext.code, checkNext.out).toBe(0);
      const parsed = JSON.parse(checkNext.out) as {
        exitCode: number;
        hits: {
          id: string;
          deadEnd: boolean;
          reopenable: boolean;
          uses?: { id: string; kind: string; verdict?: string; final?: boolean; superseded?: boolean }[];
          signals: { stalePremises: unknown[] };
        }[];
      };
      expect(parsed.exitCode).toBe(0);
      const hit = parsed.hits.find((item) => item.id === "exp-tail");
      expect(hit?.deadEnd).toBe(false);
      expect(hit?.reopenable).toBe(false);
      expect(hit?.signals.stalePremises).toEqual([]);
      expect(hit?.uses).toEqual([
        { id: "exp-k64", kind: "experiment", verdict: "support", final: true },
        { id: "fnd-k", kind: "finding", superseded: true },
      ]);

      const checkFinding = await runInProcess(["--root", root, "--json", "check", "k 越大覆盖越好"]);
      expect(checkFinding.code, checkFinding.out).toBe(0);
      const findingParsed = JSON.parse(checkFinding.out) as {
        hits: { id: string; usedBy?: string[] }[];
      };
      expect(findingParsed.hits.find((item) => item.id === "fnd-k")?.usedBy).toEqual(["exp-tail"]);

      const text = await runInProcess(["--root", root, "check", "再量长尾"]);
      expect(text.out).toContain("用过: exp-k64（支持·定案） · fnd-k（已作废）");
      const textFinding = await runInProcess(["--root", root, "check", "k 越大覆盖越好"]);
      expect(textFinding.out).toContain("被这些实验用过: exp-tail");

      const why = await runInProcess(["--root", root, "why", "exp-tail"]);
      expect(why.code, why.err).toBe(0);
      expect(why.out).toContain("用过");
      expect(why.out).toContain("exp-k64");
      expect(why.out).not.toContain("判决可能失效");
      const whyFinding = await runInProcess(["--root", root, "why", "fnd-k"]);
      expect(whyFinding.out).toContain("被这些实验用过");
      expect(whyFinding.out).toContain("exp-tail");

      const rendered = await runInProcess(["--root", root, "render", "--out", "-"]);
      expect(rendered.code, rendered.err).toBe(0);
      expect(rendered.out).toContain("用过");

      const out = mkdtempSync(join(tmpdir(), "cairn-uses-tree-"));
      exportTree(loadTreeGraph(root), {
        outDir: out,
        projectRoot: root,
        directionId: null,
        scope: "full",
      });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("用过");
      expect(treeText).toContain("exp-k64");
      expect(treeText).not.toContain('parent: "[[exp-k64');
    } finally {
      cleanup();
    }
  });

  test("用过成环被拒绝；手写进文件的环由 doctor 报 uses-cycle", async () => {
    const { root, cleanup } = tempDir("cairn-uses-cycle-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "甲", "--id", "exp-a"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "乙", "--id", "exp-b", "--uses", "exp-a"])).code).toBe(0);

      const self = await runInProcess(["--root", root, "edit", "exp-a", "--uses", "exp-a"]);
      expect(self.code).toBe(1);
      expect(self.err).toContain("用过");

      const back = await runInProcess(["--root", root, "edit", "exp-a", "--uses", "exp-b"]);
      expect(back.code).toBe(1);
      expect(back.err).toContain("绕回");
      const still = Store.open(root).nodes.get("exp-a");
      if (still?.kind !== "experiment") throw new Error("exp-a missing");
      expect(still.uses).toEqual([]);

      const removed = await runInProcess(["--root", root, "edit", "exp-b", "--uses-remove", "exp-a"]);
      expect(removed.code, removed.err).toBe(0);
      const cleared = Store.open(root).nodes.get("exp-b");
      if (cleared?.kind !== "experiment") throw new Error("exp-b missing");
      expect(cleared.uses).toEqual([]);

      const store = Store.open(root);
      const left = store.nodes.get("exp-a");
      const right = store.nodes.get("exp-b");
      if (left?.kind !== "experiment" || right?.kind !== "experiment") throw new Error("pair missing");
      left.uses = ["exp-b"];
      right.uses = ["exp-a"];
      store.save(left);
      store.save(right);
      const doctor = await runInProcess(["--root", root, "doctor"]);
      expect(doctor.code).toBe(1);
      expect(doctor.out).toContain("uses-cycle");

      const missing = await runInProcess(["--root", root, "edit", "exp-a", "--uses", "not-a-node"]);
      expect(missing.code).toBe(1);
      const blocker = await runInProcess(["--root", root, "blk", "磁盘满了", "--id", "blk-disk"]);
      expect(blocker.code, blocker.err).toBe(0);
      const blockedKind = await runInProcess(["--root", root, "edit", "exp-a", "--uses", "blk-disk"]);
      expect(blockedKind.code).toBe(1);
    } finally {
      cleanup();
    }
  });

  test("旧文件没有 uses 仍能读，干净时不写这个字段", async () => {
    const { root, cleanup } = tempDir("cairn-uses-absent-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "旧实验", "--id", "exp-old"])).code).toBe(0);
      const store = Store.open(root);
      const node = store.nodes.get("exp-old");
      if (node?.kind !== "experiment" || !node.file) throw new Error("exp-old missing");
      expect(node.uses).toEqual([]);
      expect(readFileSync(node.file, "utf8")).not.toMatch(/^uses:/m);
    } finally {
      cleanup();
    }
  });
});
