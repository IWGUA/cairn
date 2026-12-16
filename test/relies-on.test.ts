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

describe("依靠", () => {
  test("log 记下依靠，对方作废也不让这次重开；check 仍按各次自己的退出码", async () => {
    const { root, cleanup } = tempDir("cairn-relies-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "relied"])).code).toBe(0);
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
        "靠覆盖率去改长尾",
        "--id",
        "exp-tail",
        "--relies-on",
        "exp-k64",
        "--relies-on",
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
      expect(node.reliesOn).toEqual(["exp-k64", "fnd-k"]);
      expect(node.assumes).toEqual([]);
      expect(node.uses).toEqual([]);
      expect(node.from).toEqual([]);
      const file = node.file ? readFileSync(node.file, "utf8") : "";
      expect(file).toContain("reliesOn:");
      expect(file).toContain("依靠");
      expect(file).toContain("exp-k64");
      expect(file).toContain("fnd-k");
      expect(file).not.toMatch(/^uses:/m);
      expect(file).not.toMatch(/^assumes:/m);

      const later = await runInProcess([
        "--root",
        root,
        "fnd",
        "k 越大覆盖越好不成立",
        "--id",
        "fnd-k-no",
        "--supersedes",
        "fnd-k",
        "--evidence",
        "runs://no",
      ]);
      expect(later.code, later.err).toBe(0);

      const checkNext = await runInProcess(["--root", root, "--json", "check", "靠覆盖率"]);
      expect(checkNext.code, checkNext.out).toBe(0);
      const parsed = JSON.parse(checkNext.out) as {
        exitCode: number;
        hits: {
          id: string;
          deadEnd: boolean;
          reopenable: boolean;
          reliesOn?: { id: string; kind: string; verdict?: string; final?: boolean; superseded?: boolean }[];
          signals: { stalePremises: unknown[] };
        }[];
      };
      expect(parsed.exitCode).toBe(0);
      const hit = parsed.hits.find((item) => item.id === "exp-tail");
      expect(hit?.deadEnd).toBe(false);
      expect(hit?.reopenable).toBe(false);
      expect(hit?.signals.stalePremises).toEqual([]);
      expect(hit?.reliesOn).toEqual([
        { id: "exp-k64", kind: "experiment", verdict: "support", final: true },
        { id: "fnd-k", kind: "finding", superseded: true },
      ]);

      const checkFinding = await runInProcess(["--root", root, "--json", "check", "k 越大覆盖越好"]);
      expect(checkFinding.code, checkFinding.out).toBe(0);
      const findingParsed = JSON.parse(checkFinding.out) as {
        hits: { id: string; reliedBy?: string[] }[];
      };
      expect(findingParsed.hits.find((item) => item.id === "fnd-k")?.reliedBy).toEqual(["exp-tail"]);

      const text = await runInProcess(["--root", root, "check", "靠覆盖率"]);
      expect(text.out).toContain("依靠: exp-k64（支持·定案） · fnd-k（已作废）");
      const textFinding = await runInProcess(["--root", root, "check", "k 越大覆盖越好"]);
      expect(textFinding.out).toContain("被这些实验依靠: exp-tail");

      const why = await runInProcess(["--root", root, "why", "exp-tail"]);
      expect(why.code, why.err).toBe(0);
      expect(why.out).toContain("依靠");
      expect(why.out).toContain("exp-k64");
      expect(why.out).not.toContain("判决可能失效");
      const whyFinding = await runInProcess(["--root", root, "why", "fnd-k"]);
      expect(whyFinding.out).toContain("被这些实验依靠");
      expect(whyFinding.out).toContain("exp-tail");

      const rendered = await runInProcess(["--root", root, "render", "--out", "-"]);
      expect(rendered.code, rendered.err).toBe(0);
      expect(rendered.out).toContain("依靠");

      const out = mkdtempSync(join(tmpdir(), "cairn-relies-tree-"));
      exportTree(loadTreeGraph(root), {
        outDir: out,
        projectRoot: root,
        directionId: null,
        scope: "full",
      });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("依靠");
      expect(treeText).toContain("exp-k64");
      expect(treeText).toContain("被依靠");
      expect(treeText).not.toContain('parent: "[[exp-k64');
    } finally {
      cleanup();
    }
  });

  test("依靠成环被拒绝；和用过撞在同一条上被拒绝；手写进文件的环由 doctor 报 relies-cycle", async () => {
    const { root, cleanup } = tempDir("cairn-relies-cycle-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "甲", "--id", "exp-a"])).code).toBe(0);
      expect(
        (await runInProcess(["--root", root, "log", "乙", "--id", "exp-b", "--relies-on", "exp-a"])).code,
      ).toBe(0);

      const self = await runInProcess(["--root", root, "edit", "exp-a", "--relies-on", "exp-a"]);
      expect(self.code).toBe(1);
      expect(self.err).toContain("依靠自己");

      const back = await runInProcess(["--root", root, "edit", "exp-a", "--relies-on", "exp-b"]);
      expect(back.code).toBe(1);
      expect(back.err).toContain("绕回");

      const both = await runInProcess([
        "--root",
        root,
        "log",
        "丙",
        "--id",
        "exp-c",
        "--uses",
        "exp-a",
        "--relies-on",
        "exp-a",
      ]);
      expect(both.code).toBe(1);
      expect(both.err).toContain("既用过又依靠");

      const later = await runInProcess(["--root", root, "edit", "exp-b", "--uses", "exp-a"]);
      expect(later.code).toBe(1);
      expect(later.err).toContain("既用过又依靠");

      const store = Store.open(root);
      const left = store.nodes.get("exp-a");
      const right = store.nodes.get("exp-b");
      if (left?.kind !== "experiment" || right?.kind !== "experiment") throw new Error("pair missing");
      left.reliesOn = ["exp-b"];
      right.reliesOn = ["exp-a"];
      store.save(left);
      store.save(right);

      const doctor = await runInProcess(["--root", root, "doctor"]);
      expect(doctor.code).toBe(1);
      expect(doctor.out).toContain("relies-cycle");
    } finally {
      cleanup();
    }
  });

  test("edit 可追加、摘除；旧文件没有 reliesOn 仍能读，干净时不写这个字段", async () => {
    const { root, cleanup } = tempDir("cairn-relies-edit-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect(
        (
          await runInProcess([
            "--root",
            root,
            "log",
            "基线",
            "--id",
            "exp-base",
            "--verdict",
            "refute",
            "--final",
            "--conditions",
            "k=64",
            "--evidence",
            "runs://base",
          ])
        ).code,
      ).toBe(0);
      expect((await runInProcess(["--root", root, "log", "另一次", "--id", "exp-other"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "fnd", "一条结论", "--id", "fnd-one"])).code).toBe(0);

      const before = Store.open(root).nodes.get("exp-base");
      if (before?.kind !== "experiment" || !before.file) throw new Error("exp-base missing");
      expect(before.reliesOn).toEqual([]);
      expect(readFileSync(before.file, "utf8")).not.toMatch(/^reliesOn:/m);

      const added = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-base",
        "--relies-on",
        "exp-other",
        "--relies-on",
        "fnd-one",
      ]);
      expect(added.code, added.err).toBe(0);
      const after = Store.open(root).nodes.get("exp-base");
      if (after?.kind !== "experiment") throw new Error("exp-base missing");
      expect(after.reliesOn).toEqual(["exp-other", "fnd-one"]);
      expect(after.verdict).toBe("refute");
      expect(after.final).toBe(true);

      const removed = await runInProcess(["--root", root, "edit", "exp-base", "--relies-on-remove", "exp-other"]);
      expect(removed.code, removed.err).toBe(0);
      const oneLeft = Store.open(root).nodes.get("exp-base");
      if (oneLeft?.kind !== "experiment") throw new Error("exp-base missing");
      expect(oneLeft.reliesOn).toEqual(["fnd-one"]);

      const cleared = await runInProcess(["--root", root, "edit", "exp-base", "--relies-on-remove", "fnd-one"]);
      expect(cleared.code, cleared.err).toBe(0);
      const empty = Store.open(root).nodes.get("exp-base");
      if (empty?.kind !== "experiment" || !empty.file) throw new Error("exp-base missing");
      expect(empty.reliesOn).toEqual([]);
      expect(readFileSync(empty.file, "utf8")).not.toMatch(/^reliesOn:/m);

      const check = await runInProcess(["--root", root, "check", "基线"]);
      expect(check.code).toBe(3);
    } finally {
      cleanup();
    }
  });

  test("手写既用过又依靠，doctor 报 relies-conflict，不改退出码", async () => {
    const { root, cleanup } = tempDir("cairn-relies-conflict-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "甲", "--id", "exp-a"])).code).toBe(0);
      expect(
        (await runInProcess(["--root", root, "log", "乙", "--id", "exp-b", "--uses", "exp-a"])).code,
      ).toBe(0);

      const store = Store.open(root);
      const node = store.nodes.get("exp-b");
      if (node?.kind !== "experiment") throw new Error("exp-b missing");
      node.reliesOn = ["exp-a"];
      store.save(node);

      const doctor = await runInProcess(["--root", root, "doctor"]);
      expect(doctor.code).toBe(1);
      expect(doctor.out).toContain("relies-conflict");
      expect(doctor.out).toContain("exp-a");

      const check = await runInProcess(["--root", root, "check", "乙"]);
      expect(check.code).toBe(0);
    } finally {
      cleanup();
    }
  });
});
