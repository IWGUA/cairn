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

describe("异议", () => {
  test("结论记下还没回答的反对意见，不把结论作废；定案否定仍是 exit 3", async () => {
    const { root, cleanup } = tempDir("cairn-objects-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "object"])).code).toBe(0);
      const claim = await runInProcess([
        "--root",
        root,
        "log",
        "k 越大覆盖越好",
        "--id",
        "exp-claim",
        "--verdict",
        "support",
        "--final",
        "--conditions",
        "k=128",
        "--evidence",
        "runs://claim",
        "--yields",
        "new:k 越大越好",
      ]);
      expect(claim.code, claim.err).toBe(0);
      const store = Store.open(root);
      const claimed = store.nodes.get("exp-claim");
      if (claimed?.kind !== "experiment") throw new Error("exp-claim missing");
      const findingId = claimed.yields[0]!;

      const objection = await runInProcess([
        "--root",
        root,
        "log",
        "大 k 在长尾上反而更差",
        "--id",
        "exp-tail",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "tail=long",
        "--evidence",
        "runs://tail",
      ]);
      expect(objection.code, objection.err).toBe(0);

      const noted = await runInProcess([
        "--root",
        root,
        "edit",
        findingId,
        "--objects",
        "exp-tail",
      ]);
      expect(noted.code, noted.err).toBe(0);

      const finding = Store.open(root).nodes.get(findingId);
      if (finding?.kind !== "finding" || !finding.file) throw new Error("finding missing");
      expect(finding.objects).toEqual(["exp-tail"]);
      expect(finding.supersedes).toEqual([]);
      const file = readFileSync(finding.file, "utf8");
      expect(file).toContain("objects:");
      expect(file).toContain("异议");
      expect(file).toContain("exp-tail");
      expect(file).not.toContain("supersedes:");

      const checkFinding = await runInProcess(["--root", root, "--json", "check", "k 越大越好"]);
      expect(checkFinding.code, checkFinding.out).toBe(0);
      const findingParsed = JSON.parse(checkFinding.out) as {
        exitCode: number;
        hits: {
          id: string;
          deadEnd: boolean;
          objects?: { id: string; kind: string; verdict: string; final: boolean }[];
        }[];
      };
      expect(findingParsed.exitCode).toBe(0);
      const findingHit = findingParsed.hits.find((hit) => hit.id === findingId);
      expect(findingHit?.deadEnd).toBe(false);
      expect(findingHit?.objects).toEqual([{ id: "exp-tail", kind: "experiment", verdict: "refute", final: true }]);

      const checkTail = await runInProcess(["--root", root, "--json", "check", "长尾上反而更差"]);
      expect(checkTail.code, checkTail.out).toBe(3);
      const tailParsed = JSON.parse(checkTail.out) as {
        exitCode: number;
        hits: { id: string; deadEnd: boolean; objectedBy?: string[] }[];
      };
      expect(tailParsed.exitCode).toBe(3);
      const tailHit = tailParsed.hits.find((hit) => hit.id === "exp-tail");
      expect(tailHit?.deadEnd).toBe(true);
      expect(tailHit?.objectedBy).toEqual([findingId]);

      const text = await runInProcess(["--root", root, "check", "k 越大越好"]);
      expect(text.out).toContain("异议: exp-tail（否定·定案）");
      const textTail = await runInProcess(["--root", root, "check", "长尾上反而更差"]);
      expect(textTail.out).toContain(`被记为异议: ${findingId}`);

      const whyFinding = await runInProcess(["--root", root, "why", findingId]);
      expect(whyFinding.code, whyFinding.err).toBe(0);
      expect(whyFinding.out).toContain("异议");
      expect(whyFinding.out).toContain("exp-tail");
      expect(whyFinding.out).toContain("状态: 成立");
      const whyTail = await runInProcess(["--root", root, "why", "exp-tail"]);
      expect(whyTail.out).toContain("被这些结论记为异议");
      expect(whyTail.out).toContain(findingId);

      const rendered = await runInProcess(["--root", root, "render", "--out", "-"]);
      expect(rendered.code, rendered.err).toBe(0);
      expect(rendered.out).toContain("异议");

      const out = mkdtempSync(join(tmpdir(), "cairn-objects-tree-"));
      exportTree(loadTreeGraph(root), {
        outDir: out,
        projectRoot: root,
        directionId: null,
        scope: "full",
      });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("被记为异议");
      expect(treeText).toContain(findingId);
      expect(treeText).not.toContain(`parent: "[[${findingId}`);
    } finally {
      cleanup();
    }
  });

  test("异议成环被拒绝；手写进文件的环由 doctor 报 objects-cycle", async () => {
    const { root, cleanup } = tempDir("cairn-objects-cycle-");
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

      const back = await runInProcess(["--root", root, "edit", findingId, "--objects", "exp-a"]);
      expect(back.code).toBe(1);
      expect(back.err).toContain("绕回");
      const still = Store.open(root).nodes.get(findingId);
      if (still?.kind !== "finding") throw new Error("finding missing");
      expect(still.objects).toEqual([]);

      const finding = store.nodes.get(findingId);
      if (finding?.kind !== "finding") throw new Error("finding missing");
      finding.objects = ["exp-a"];
      store.save(finding);
      const doctor = await runInProcess(["--root", root, "doctor"]);
      expect(doctor.code).toBe(1);
      expect(doctor.out).toContain("objects-cycle");

      const wrongKind = await runInProcess(["--root", root, "edit", "exp-a", "--objects", findingId]);
      expect(wrongKind.code).toBe(1);
      expect(wrongKind.err).toContain("结论");

      const missing = await runInProcess(["--root", root, "fnd", "新结论", "--objects", "not-a-node"]);
      expect(missing.code).toBe(1);
    } finally {
      cleanup();
    }
  });

  test("fnd 写下异议；edit 可追加和摘除；旧文件没有 objects 仍能读，干净时不写这个字段", async () => {
    const { root, cleanup } = tempDir("cairn-objects-absent-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "旧实验", "--id", "exp-old"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "另一次", "--id", "exp-other"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "fnd", "旧结论", "--id", "fnd-old"])).code).toBe(0);
      const before = Store.open(root).nodes.get("fnd-old");
      if (before?.kind !== "finding" || !before.file) throw new Error("fnd-old missing");
      expect(before.objects).toEqual([]);
      expect(readFileSync(before.file, "utf8")).not.toMatch(/^objects:/m);

      const created = await runInProcess([
        "--root",
        root,
        "fnd",
        "还没回答长尾",
        "--id",
        "fnd-tail",
        "--objects",
        "exp-old",
        "--evidence",
        "runs://tail",
      ]);
      expect(created.code, created.err).toBe(0);
      const createdNode = Store.open(root).nodes.get("fnd-tail");
      if (createdNode?.kind !== "finding") throw new Error("fnd-tail missing");
      expect(createdNode.objects).toEqual(["exp-old"]);
      expect(createdNode.supersedes).toEqual([]);

      const added = await runInProcess(["--root", root, "edit", "fnd-old", "--objects", "exp-old", "--objects", "exp-other"]);
      expect(added.code, added.err).toBe(0);
      const after = Store.open(root).nodes.get("fnd-old");
      if (after?.kind !== "finding") throw new Error("fnd-old missing");
      expect(after.objects).toEqual(["exp-old", "exp-other"]);

      const removed = await runInProcess(["--root", root, "edit", "fnd-old", "--objects-remove", "exp-old"]);
      expect(removed.code, removed.err).toBe(0);
      const oneLeft = Store.open(root).nodes.get("fnd-old");
      if (oneLeft?.kind !== "finding") throw new Error("fnd-old missing");
      expect(oneLeft.objects).toEqual(["exp-other"]);

      const clearedRun = await runInProcess(["--root", root, "edit", "fnd-old", "--objects-remove", "exp-other"]);
      expect(clearedRun.code, clearedRun.err).toBe(0);
      const cleared = Store.open(root).nodes.get("fnd-old");
      if (cleared?.kind !== "finding" || !cleared.file) throw new Error("fnd-old missing");
      expect(cleared.objects).toEqual([]);
      expect(readFileSync(cleared.file, "utf8")).not.toMatch(/^objects:/m);
    } finally {
      cleanup();
    }
  });
});
