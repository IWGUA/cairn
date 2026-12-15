import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { serializeNode } from "../src/model.ts";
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

describe("顶住", () => {
  test("结论记下已经顶住的反证，不把结论作废；定案否定仍是 exit 3", async () => {
    const { root, cleanup } = tempDir("cairn-withstands-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "withstand"])).code).toBe(0);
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

      const contrary = await runInProcess([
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
      expect(contrary.code, contrary.err).toBe(0);

      const noted = await runInProcess(["--root", root, "edit", findingId, "--withstands", "exp-tail"]);
      expect(noted.code, noted.err).toBe(0);

      const finding = Store.open(root).nodes.get(findingId);
      if (finding?.kind !== "finding" || !finding.file) throw new Error("finding missing");
      expect(finding.withstands).toEqual(["exp-tail"]);
      expect(finding.objects).toEqual([]);
      expect(finding.supersedes).toEqual([]);
      const file = readFileSync(finding.file, "utf8");
      expect(file).toContain("withstands:");
      expect(file).toContain("顶住");
      expect(file).toContain("exp-tail");
      expect(file).not.toMatch(/^objects:/m);
      expect(file).not.toContain("supersedes:");

      const checkFinding = await runInProcess(["--root", root, "--json", "check", "k 越大越好"]);
      expect(checkFinding.code, checkFinding.out).toBe(0);
      const findingParsed = JSON.parse(checkFinding.out) as {
        exitCode: number;
        hits: {
          id: string;
          deadEnd: boolean;
          withstands?: { id: string; kind: string; verdict: string; final: boolean }[];
        }[];
      };
      expect(findingParsed.exitCode).toBe(0);
      const findingHit = findingParsed.hits.find((hit) => hit.id === findingId);
      expect(findingHit?.deadEnd).toBe(false);
      expect(findingHit?.withstands).toEqual([
        { id: "exp-tail", kind: "experiment", verdict: "refute", final: true },
      ]);

      const checkTail = await runInProcess(["--root", root, "--json", "check", "长尾上反而更差"]);
      expect(checkTail.code, checkTail.out).toBe(3);
      const tailParsed = JSON.parse(checkTail.out) as {
        exitCode: number;
        hits: { id: string; deadEnd: boolean; reopenable: boolean; withstoodBy?: string[] }[];
      };
      expect(tailParsed.exitCode).toBe(3);
      const tailHit = tailParsed.hits.find((hit) => hit.id === "exp-tail");
      expect(tailHit?.deadEnd).toBe(true);
      expect(tailHit?.reopenable).toBe(false);
      expect(tailHit?.withstoodBy).toEqual([findingId]);

      const text = await runInProcess(["--root", root, "check", "k 越大越好"]);
      expect(text.out).toContain("顶住: exp-tail（否定·定案）");
      const textTail = await runInProcess(["--root", root, "check", "长尾上反而更差"]);
      expect(textTail.out).toContain(`被顶住: ${findingId}`);

      const whyFinding = await runInProcess(["--root", root, "why", findingId]);
      expect(whyFinding.code, whyFinding.err).toBe(0);
      expect(whyFinding.out).toContain("顶住");
      expect(whyFinding.out).toContain("exp-tail");
      expect(whyFinding.out).toContain("状态: 成立");
      const whyTail = await runInProcess(["--root", root, "why", "exp-tail"]);
      expect(whyTail.out).toContain("被这些结论顶住");
      expect(whyTail.out).toContain(findingId);

      const rendered = await runInProcess(["--root", root, "render", "--out", "-"]);
      expect(rendered.code, rendered.err).toBe(0);
      expect(rendered.out).toContain("顶住");

      const out = mkdtempSync(join(tmpdir(), "cairn-withstands-tree-"));
      exportTree(loadTreeGraph(root), {
        outDir: out,
        projectRoot: root,
        directionId: null,
        scope: "full",
      });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("被顶住");
      expect(treeText).toContain(findingId);
      expect(treeText).not.toContain(`parent: "[[${findingId}`);
    } finally {
      cleanup();
    }
  });

  test("顶住产出自己、和异议撞车、写到实验上都会被拒绝；手写的环和冲突由 doctor 报", async () => {
    const { root, cleanup } = tempDir("cairn-withstands-refuse-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect(
        (
          await runInProcess([
            "--root",
            root,
            "log",
            "甲",
            "--id",
            "exp-a",
            "--yields",
            "new:甲的结论",
          ])
        ).code,
      ).toBe(0);
      expect((await runInProcess(["--root", root, "log", "乙", "--id", "exp-b"])).code).toBe(0);
      const store = Store.open(root);
      const experiment = store.nodes.get("exp-a");
      if (experiment?.kind !== "experiment") throw new Error("exp-a missing");
      const findingId = experiment.yields[0]!;

      const back = await runInProcess(["--root", root, "edit", findingId, "--withstands", "exp-a"]);
      expect(back.code).toBe(1);
      expect(back.err).toContain("绕回");
      const still = Store.open(root).nodes.get(findingId);
      if (still?.kind !== "finding") throw new Error("finding missing");
      expect(still.withstands).toEqual([]);

      const both = await runInProcess([
        "--root",
        root,
        "fnd",
        "又异议又顶住",
        "--id",
        "fnd-both",
        "--objects",
        "exp-b",
        "--withstands",
        "exp-b",
      ]);
      expect(both.code).toBe(1);
      expect(both.err).toContain("异议");
      expect(Store.open(root).nodes.has("fnd-both")).toBe(false);

      const noted = await runInProcess(["--root", root, "edit", findingId, "--withstands", "exp-b"]);
      expect(noted.code, noted.err).toBe(0);
      const overlap = await runInProcess(["--root", root, "edit", findingId, "--objects", "exp-b"]);
      expect(overlap.code).toBe(1);
      expect(overlap.err).toContain("异议");
      const kept = Store.open(root).nodes.get(findingId);
      if (kept?.kind !== "finding") throw new Error("finding missing");
      expect(kept.withstands).toEqual(["exp-b"]);
      expect(kept.objects).toEqual([]);

      const wrongKind = await runInProcess(["--root", root, "edit", "exp-a", "--withstands", findingId]);
      expect(wrongKind.code).toBe(1);
      expect(wrongKind.err).toContain("结论");

      const missing = await runInProcess(["--root", root, "fnd", "新结论", "--withstands", "not-a-node"]);
      expect(missing.code).toBe(1);

      const finding = store.nodes.get(findingId);
      if (finding?.kind !== "finding" || !finding.file) throw new Error("finding missing");
      finding.withstands = ["exp-a"];
      finding.objects = [];
      store.save(finding);
      const cycle = await runInProcess(["--root", root, "doctor"]);
      expect(cycle.code).toBe(1);
      expect(cycle.out).toContain("withstands-cycle");

      finding.withstands = ["exp-b"];
      finding.objects = ["exp-b"];
      writeFileSync(finding.file, serializeNode(finding));
      const conflict = await runInProcess(["--root", root, "doctor"]);
      expect(conflict.code).toBe(1);
      expect(conflict.out).toContain("withstands-conflict");
    } finally {
      cleanup();
    }
  });

  test("fnd 和 edit 可追加、摘除；旧文件没有 withstands 仍能读，干净时不写这个字段", async () => {
    const { root, cleanup } = tempDir("cairn-withstands-edit-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "旧实验", "--id", "exp-old"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "另一次", "--id", "exp-other"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "fnd", "旧结论", "--id", "fnd-old"])).code).toBe(0);
      const before = Store.open(root).nodes.get("fnd-old");
      if (before?.kind !== "finding" || !before.file) throw new Error("fnd-old missing");
      expect(before.withstands).toEqual([]);
      expect(readFileSync(before.file, "utf8")).not.toMatch(/^withstands:/m);

      const created = await runInProcess([
        "--root",
        root,
        "fnd",
        "顶住长尾",
        "--id",
        "fnd-tail",
        "--withstands",
        "exp-old",
        "--evidence",
        "runs://tail",
      ]);
      expect(created.code, created.err).toBe(0);
      const createdNode = Store.open(root).nodes.get("fnd-tail");
      if (createdNode?.kind !== "finding") throw new Error("fnd-tail missing");
      expect(createdNode.withstands).toEqual(["exp-old"]);
      expect(createdNode.objects).toEqual([]);
      expect(createdNode.supersedes).toEqual([]);

      const added = await runInProcess([
        "--root",
        root,
        "edit",
        "fnd-old",
        "--withstands",
        "exp-old",
        "--withstands",
        "exp-other",
      ]);
      expect(added.code, added.err).toBe(0);
      const after = Store.open(root).nodes.get("fnd-old");
      if (after?.kind !== "finding") throw new Error("fnd-old missing");
      expect(after.withstands).toEqual(["exp-old", "exp-other"]);

      const removed = await runInProcess(["--root", root, "edit", "fnd-old", "--withstands-remove", "exp-old"]);
      expect(removed.code, removed.err).toBe(0);
      const oneLeft = Store.open(root).nodes.get("fnd-old");
      if (oneLeft?.kind !== "finding") throw new Error("fnd-old missing");
      expect(oneLeft.withstands).toEqual(["exp-other"]);

      const clearedRun = await runInProcess(["--root", root, "edit", "fnd-old", "--withstands-remove", "exp-other"]);
      expect(clearedRun.code, clearedRun.err).toBe(0);
      const cleared = Store.open(root).nodes.get("fnd-old");
      if (cleared?.kind !== "finding" || !cleared.file) throw new Error("fnd-old missing");
      expect(cleared.withstands).toEqual([]);
      expect(readFileSync(cleared.file, "utf8")).not.toMatch(/^withstands:/m);
    } finally {
      cleanup();
    }
  });
});
