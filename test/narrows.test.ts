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

describe("收窄", () => {
  test("结论记下把哪条更宽的主张收窄，不改它的判决；没写范围的定案否定仍是 exit 3", async () => {
    const { root, cleanup } = tempDir("cairn-narrows-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "narrow"])).code).toBe(0);
      const broad = await runInProcess([
        "--root",
        root,
        "log",
        "整路都死了",
        "--id",
        "exp-broad",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "reader=chunked",
        "--evidence",
        "runs://broad",
      ]);
      expect(broad.code, broad.err).toBe(0);
      const claim = await runInProcess([
        "--root",
        root,
        "fnd",
        "chunked 做法已经死了",
        "--id",
        "fnd-broad",
      ]);
      expect(claim.code, claim.err).toBe(0);

      const narrowed = await runInProcess([
        "--root",
        root,
        "fnd",
        "只在大文件上死了",
        "--id",
        "fnd-narrow",
        "--scope",
        "只在文件大于 2GB",
        "--narrows",
        "exp-broad",
        "--narrows",
        "fnd-broad",
        "--evidence",
        "runs://narrow",
      ]);
      expect(narrowed.code, narrowed.err).toBe(0);

      const finding = Store.open(root).nodes.get("fnd-narrow");
      if (finding?.kind !== "finding" || !finding.file) throw new Error("fnd-narrow missing");
      expect(finding.narrows).toEqual(["exp-broad", "fnd-broad"]);
      expect(finding.supersedes).toEqual([]);
      expect(finding.generalizes).toEqual([]);
      const file = readFileSync(finding.file, "utf8");
      expect(file).toContain("narrows:");
      expect(file).toContain("收窄");
      expect(file).toContain("exp-broad");
      expect(file).not.toContain("supersedes:");

      const checkNarrow = await runInProcess(["--root", root, "--json", "check", "只在大文件上死了"]);
      expect(checkNarrow.code, checkNarrow.out).toBe(0);
      const narrowParsed = JSON.parse(checkNarrow.out) as {
        exitCode: number;
        hits: {
          id: string;
          deadEnd: boolean;
          narrows?: {
            id: string;
            kind: string;
            scope: string;
            verdict?: string;
            final?: boolean;
            superseded?: boolean;
          }[];
        }[];
      };
      expect(narrowParsed.exitCode).toBe(0);
      const narrowHit = narrowParsed.hits.find((hit) => hit.id === "fnd-narrow");
      expect(narrowHit?.deadEnd).toBe(false);
      expect(narrowHit?.narrows).toEqual([
        { id: "exp-broad", kind: "experiment", verdict: "refute", final: true, scope: "" },
        { id: "fnd-broad", kind: "finding", scope: "", superseded: false },
      ]);

      const checkBroad = await runInProcess(["--root", root, "--json", "check", "整路都死了"]);
      expect(checkBroad.code, checkBroad.out).toBe(3);
      const broadParsed = JSON.parse(checkBroad.out) as {
        exitCode: number;
        hits: { id: string; deadEnd: boolean; reopenable: boolean; narrowedBy?: { id: string; scope: string }[] }[];
      };
      expect(broadParsed.exitCode).toBe(3);
      const broadHit = broadParsed.hits.find((hit) => hit.id === "exp-broad");
      expect(broadHit?.deadEnd).toBe(true);
      expect(broadHit?.reopenable).toBe(false);
      expect(broadHit?.narrowedBy).toEqual([{ id: "fnd-narrow", scope: "只在文件大于 2GB" }]);

      const checkClaim = await runInProcess(["--root", root, "--json", "check", "做法已经死了"]);
      expect(checkClaim.code, checkClaim.out).toBe(0);
      const claimParsed = JSON.parse(checkClaim.out) as {
        hits: { id: string; narrowedBy?: { id: string; scope: string }[] }[];
      };
      expect(claimParsed.hits.find((hit) => hit.id === "fnd-broad")?.narrowedBy).toEqual([
        { id: "fnd-narrow", scope: "只在文件大于 2GB" },
      ]);

      const text = await runInProcess(["--root", root, "check", "只在大文件上死了"]);
      expect(text.out).toContain("收窄: exp-broad（否定·定案，范围未写）");
      expect(text.out).toContain("fnd-broad（范围未写）");
      const textBroad = await runInProcess(["--root", root, "check", "整路都死了"]);
      expect(textBroad.out).toContain("被收窄: fnd-narrow（范围: 只在文件大于 2GB）");

      const depend = await runInProcess([
        "--root",
        root,
        "log",
        "用了那条还活着的主张",
        "--id",
        "exp-depend",
        "--assumes",
        "fnd-broad",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "k=1",
        "--evidence",
        "runs://dep",
      ]);
      expect(depend.code, depend.err).toBe(0);
      const checkDepend = await runInProcess(["--root", root, "--json", "check", "还活着的主张"]);
      expect(checkDepend.code, checkDepend.out).toBe(3);
      const dependParsed = JSON.parse(checkDepend.out) as {
        exitCode: number;
        hits: { id: string; reopenable: boolean }[];
      };
      expect(dependParsed.exitCode).toBe(3);
      expect(dependParsed.hits.find((hit) => hit.id === "exp-depend")?.reopenable).toBe(false);

      const whyNarrow = await runInProcess(["--root", root, "why", "fnd-narrow"]);
      expect(whyNarrow.code, whyNarrow.err).toBe(0);
      expect(whyNarrow.out).toContain("收窄");
      expect(whyNarrow.out).toContain("exp-broad");
      expect(whyNarrow.out).toContain("状态: 成立");
      const whyClaim = await runInProcess(["--root", root, "why", "fnd-broad"]);
      expect(whyClaim.out).toContain("被这些结论收窄");
      expect(whyClaim.out).toContain("fnd-narrow");
      expect(whyClaim.out).toContain("状态: 成立");
      expect(whyClaim.out).not.toContain("已作废");
      const whyBroad = await runInProcess(["--root", root, "why", "exp-broad"]);
      expect(whyBroad.out).toContain("被这些结论收窄");
      expect(whyBroad.out).toContain("fnd-narrow");

      const hyp = await runInProcess([
        "--root",
        root,
        "log",
        "检验整路假设",
        "--id",
        "exp-hyp",
        "--hyp",
        "new:整路在大文件上不行",
        "--of",
        "exp-broad",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "reader=chunked",
        "--evidence",
        "runs://hyp",
      ]);
      expect(hyp.code, hyp.err).toBe(0);
      const graph = Store.open(root);
      const checking = graph.nodes.get("exp-hyp");
      if (checking?.kind !== "experiment") throw new Error("exp-hyp missing");
      const hypId = checking.hypothesis[0]!;
      const status = await runInProcess(["--root", root, "why", hypId]);
      expect(status.code, status.out).toBe(0);
      expect(status.out).toContain("已证伪");

      const rendered = await runInProcess(["--root", root, "render", "--out", "-"]);
      expect(rendered.code, rendered.err).toBe(0);
      expect(rendered.out).toContain("收窄");

      const out = mkdtempSync(join(tmpdir(), "cairn-narrows-tree-"));
      exportTree(loadTreeGraph(root), {
        outDir: out,
        projectRoot: root,
        directionId: null,
        scope: "full",
      });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("被收窄");
      expect(treeText).toContain("fnd-narrow");
      expect(treeText).not.toContain('parent: "[[fnd-narrow');
    } finally {
      cleanup();
    }
  });

  test("没写自己的范围、收窄自己、绕回产出、既收宽又推翻都写不进去；手写的环、缺范围和冲突由 doctor 报", async () => {
    const { root, cleanup } = tempDir("cairn-narrows-refuse-");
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
            "--scope",
            "只在甲",
            "--yields",
            "new:甲的结论",
          ])
        ).code,
      ).toBe(0);
      const store = Store.open(root);
      const experiment = store.nodes.get("exp-a");
      if (experiment?.kind !== "experiment") throw new Error("exp-a missing");
      const findingId = experiment.yields[0]!;
      expect((await runInProcess(["--root", root, "edit", findingId, "--scope", "只在甲的结论"])).code).toBe(0);

      const noScope = await runInProcess([
        "--root",
        root,
        "fnd",
        "没收窄范围",
        "--narrows",
        "exp-a",
      ]);
      expect(noScope.code).toBe(1);
      expect(noScope.err).toContain("范围");

      const bare = await runInProcess(["--root", root, "log", "乙", "--id", "exp-b"]);
      expect(bare.code, bare.err).toBe(0);
      const targetNoScope = await runInProcess([
        "--root",
        root,
        "fnd",
        "对象没范围也能收窄",
        "--id",
        "fnd-bare",
        "--scope",
        "只在乙的大文件",
        "--narrows",
        "exp-b",
      ]);
      expect(targetNoScope.code, targetNoScope.err).toBe(0);
      const bareFinding = Store.open(root).nodes.get("fnd-bare");
      if (bareFinding?.kind !== "finding") throw new Error("fnd-bare missing");
      expect(bareFinding.narrows).toEqual(["exp-b"]);

      const back = await runInProcess(["--root", root, "edit", findingId, "--narrows", "exp-a"]);
      expect(back.code).toBe(1);
      expect(back.err).toContain("绕回");
      const still = Store.open(root).nodes.get(findingId);
      if (still?.kind !== "finding") throw new Error("finding missing");
      expect(still.narrows).toEqual([]);

      expect((await runInProcess(["--root", root, "fnd", "自己", "--id", "fnd-self", "--scope", "只在自己"])).code).toBe(
        0,
      );
      const self = await runInProcess(["--root", root, "edit", "fnd-self", "--narrows", "fnd-self"]);
      expect(self.code).toBe(1);
      expect(self.err).toContain("绕回");

      const both = await runInProcess([
        "--root",
        root,
        "fnd",
        "又宽又窄",
        "--id",
        "fnd-both",
        "--scope",
        "比甲更窄",
        "--narrows",
        "exp-a",
        "--generalizes",
        "exp-a",
      ]);
      expect(both.code).toBe(1);
      expect(both.err).toContain("收窄");
      expect(Store.open(root).nodes.has("fnd-both")).toBe(false);

      const voided = await runInProcess([
        "--root",
        root,
        "fnd",
        "边收窄边推翻",
        "--id",
        "fnd-void",
        "--scope",
        "只剩一段",
        "--narrows",
        "fnd-self",
        "--supersedes",
        "fnd-self",
      ]);
      expect(voided.code).toBe(1);
      expect(voided.err).toContain("推翻");
      expect(Store.open(root).nodes.has("fnd-void")).toBe(false);
      const kept = Store.open(root).nodes.get("fnd-self");
      if (kept?.kind !== "finding") throw new Error("fnd-self missing");
      expect(kept.supersedes).toEqual([]);

      const finding = Store.open(root).nodes.get(findingId);
      if (finding?.kind !== "finding" || !finding.file) throw new Error("finding missing");
      finding.narrows = ["exp-a"];
      store.save(finding);
      const cycle = await runInProcess(["--root", root, "doctor"]);
      expect(cycle.code).toBe(1);
      expect(cycle.out).toContain("narrows-cycle");

      finding.narrows = ["exp-b"];
      finding.scope = "";
      writeFileSync(finding.file, serializeNode(finding));
      const missingScope = await runInProcess(["--root", root, "doctor"]);
      expect(missingScope.code).toBe(1);
      expect(missingScope.out).toContain("narrows-scope");

      finding.scope = "只在甲的结论";
      finding.narrows = ["exp-a"];
      finding.generalizes = ["exp-a"];
      writeFileSync(finding.file, serializeNode(finding));
      const conflict = await runInProcess(["--root", root, "doctor"]);
      expect(conflict.code).toBe(1);
      expect(conflict.out).toContain("narrows-conflict");

      const wrongKind = await runInProcess(["--root", root, "edit", "exp-a", "--narrows", findingId]);
      expect(wrongKind.code).toBe(1);
      expect(wrongKind.err).toContain("结论");
    } finally {
      cleanup();
    }
  });

  test("fnd 和 edit 可追加、摘除；收窄的结论不能去掉自己的范围，对象可以；旧文件没有这个字段仍能读", async () => {
    const { root, cleanup } = tempDir("cairn-narrows-edit-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect(
        (await runInProcess(["--root", root, "log", "旧实验", "--id", "exp-old", "--scope", "只在旧实验"])).code,
      ).toBe(0);
      expect((await runInProcess(["--root", root, "log", "另一次", "--id", "exp-other"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "fnd", "旧结论", "--id", "fnd-old"])).code).toBe(0);
      const before = Store.open(root).nodes.get("fnd-old");
      if (before?.kind !== "finding" || !before.file) throw new Error("fnd-old missing");
      expect(before.narrows).toEqual([]);
      expect(readFileSync(before.file, "utf8")).not.toMatch(/^narrows:/m);

      const created = await runInProcess([
        "--root",
        root,
        "fnd",
        "收得更窄",
        "--id",
        "fnd-narrow",
        "--scope",
        "只在旧实验的大文件",
        "--narrows",
        "exp-old",
        "--evidence",
        "runs://narrow",
      ]);
      expect(created.code, created.err).toBe(0);

      const added = await runInProcess(["--root", root, "edit", "fnd-narrow", "--narrows", "exp-other"]);
      expect(added.code, added.err).toBe(0);
      const after = Store.open(root).nodes.get("fnd-narrow");
      if (after?.kind !== "finding") throw new Error("fnd-narrow missing");
      expect(after.narrows).toEqual(["exp-old", "exp-other"]);

      const erasedSelf = await runInProcess(["--root", root, "edit", "fnd-narrow", "--scope", ""]);
      expect(erasedSelf.code).toBe(1);
      expect(erasedSelf.err).toContain("范围");
      const keptSelf = Store.open(root).nodes.get("fnd-narrow");
      if (keptSelf?.kind !== "finding") throw new Error("fnd-narrow missing");
      expect(keptSelf.scope).toBe("只在旧实验的大文件");

      const erasedTarget = await runInProcess(["--root", root, "edit", "exp-old", "--scope", ""]);
      expect(erasedTarget.code, erasedTarget.err).toBe(0);
      const freed = Store.open(root).nodes.get("exp-old");
      if (freed?.kind !== "experiment") throw new Error("exp-old missing");
      expect(freed.scope).toBe("");

      const overlap = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-old",
        "--scope",
        "只在旧实验",
      ]);
      expect(overlap.code, overlap.err).toBe(0);
      const widened = await runInProcess([
        "--root",
        root,
        "edit",
        "fnd-narrow",
        "--generalizes",
        "exp-old",
      ]);
      expect(widened.code).toBe(1);
      expect(widened.err).toContain("收窄");
      const unchanged = Store.open(root).nodes.get("fnd-narrow");
      if (unchanged?.kind !== "finding") throw new Error("fnd-narrow missing");
      expect(unchanged.generalizes).toEqual([]);
      expect(unchanged.narrows).toEqual(["exp-old", "exp-other"]);

      const removed = await runInProcess([
        "--root",
        root,
        "edit",
        "fnd-narrow",
        "--narrows-remove",
        "exp-old",
        "--narrows-remove",
        "exp-other",
      ]);
      expect(removed.code, removed.err).toBe(0);
      const cleared = Store.open(root).nodes.get("fnd-narrow");
      if (cleared?.kind !== "finding" || !cleared.file) throw new Error("fnd-narrow missing");
      expect(cleared.narrows).toEqual([]);
      expect(readFileSync(cleared.file, "utf8")).not.toMatch(/^narrows:/m);

      const nowFree = await runInProcess(["--root", root, "edit", "fnd-narrow", "--scope", ""]);
      expect(nowFree.code, nowFree.err).toBe(0);
      const freedFinding = Store.open(root).nodes.get("fnd-narrow");
      if (freedFinding?.kind !== "finding") throw new Error("fnd-narrow missing");
      expect(freedFinding.scope).toBe("");
    } finally {
      cleanup();
    }
  });
});
