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

describe("收宽", () => {
  test("结论记下把哪段局部结果收宽，不改局部的判决；定案否定仍是 exit 3", async () => {
    const { root, cleanup } = tempDir("cairn-generalizes-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "widen"])).code).toBe(0);
      const local = await runInProcess([
        "--root",
        root,
        "log",
        "chunked reader 在大文件上爆内存",
        "--id",
        "exp-oom",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "reader=chunked",
        "--evidence",
        "runs://oom",
        "--scope",
        "只在 chunked reader、文件大于 2GB",
        "--yields",
        "new:chunked 不适合大文件",
      ]);
      expect(local.code, local.err).toBe(0);
      const store = Store.open(root);
      const experiment = store.nodes.get("exp-oom");
      if (experiment?.kind !== "experiment") throw new Error("exp-oom missing");
      const localFinding = experiment.yields[0]!;
      const scoped = await runInProcess([
        "--root",
        root,
        "edit",
        localFinding,
        "--scope",
        "不含 streaming",
      ]);
      expect(scoped.code, scoped.err).toBe(0);

      const widened = await runInProcess([
        "--root",
        root,
        "fnd",
        "chunked 这一路都不适合大文件",
        "--id",
        "fnd-wide",
        "--scope",
        "含 pandas 和自写 chunked，不含 streaming",
        "--generalizes",
        "exp-oom",
        "--generalizes",
        localFinding,
        "--evidence",
        "runs://wide",
      ]);
      expect(widened.code, widened.err).toBe(0);

      const finding = Store.open(root).nodes.get("fnd-wide");
      if (finding?.kind !== "finding" || !finding.file) throw new Error("fnd-wide missing");
      expect(finding.generalizes).toEqual(["exp-oom", localFinding]);
      expect(finding.supersedes).toEqual([]);
      const file = readFileSync(finding.file, "utf8");
      expect(file).toContain("generalizes:");
      expect(file).toContain("收宽");
      expect(file).toContain("exp-oom");
      expect(file).not.toContain("supersedes:");

      const checkWide = await runInProcess(["--root", root, "--json", "check", "都不适合大文件"]);
      expect(checkWide.code, checkWide.out).toBe(0);
      const wideParsed = JSON.parse(checkWide.out) as {
        exitCode: number;
        hits: {
          id: string;
          deadEnd: boolean;
          generalizes?: {
            id: string;
            kind: string;
            scope: string;
            verdict?: string;
            final?: boolean;
            superseded?: boolean;
          }[];
        }[];
      };
      expect(wideParsed.exitCode).toBe(0);
      const wideHit = wideParsed.hits.find((hit) => hit.id === "fnd-wide");
      expect(wideHit?.deadEnd).toBe(false);
      expect(wideHit?.generalizes).toEqual([
        { id: "exp-oom", kind: "experiment", verdict: "refute", final: true, scope: "只在 chunked reader、文件大于 2GB" },
        { id: localFinding, kind: "finding", scope: "不含 streaming", superseded: false },
      ]);

      const checkLocal = await runInProcess(["--root", root, "--json", "check", "chunked reader 在大文件"]);
      expect(checkLocal.code, checkLocal.out).toBe(3);
      const localParsed = JSON.parse(checkLocal.out) as {
        exitCode: number;
        hits: { id: string; deadEnd: boolean; scope?: string; generalizedBy?: { id: string; scope: string }[] }[];
      };
      expect(localParsed.exitCode).toBe(3);
      const localHit = localParsed.hits.find((hit) => hit.id === "exp-oom");
      expect(localHit?.deadEnd).toBe(true);
      expect(localHit?.scope).toBe("只在 chunked reader、文件大于 2GB");
      expect(localHit?.generalizedBy).toEqual([
        { id: "fnd-wide", scope: "含 pandas 和自写 chunked，不含 streaming" },
      ]);

      const text = await runInProcess(["--root", root, "check", "都不适合大文件"]);
      expect(text.out).toContain("收宽: exp-oom（否定·定案，范围: 只在 chunked reader、文件大于 2GB）");
      expect(text.out).toContain(`${localFinding}（范围: 不含 streaming）`);
      const textLocal = await runInProcess(["--root", root, "check", "chunked reader 在大文件"]);
      expect(textLocal.out).toContain("被收宽: fnd-wide（范围: 含 pandas 和自写 chunked，不含 streaming）");

      const whyWide = await runInProcess(["--root", root, "why", "fnd-wide"]);
      expect(whyWide.code, whyWide.err).toBe(0);
      expect(whyWide.out).toContain("收宽");
      expect(whyWide.out).toContain("exp-oom");
      expect(whyWide.out).toContain("状态: 成立");
      const whyLocal = await runInProcess(["--root", root, "why", "exp-oom"]);
      expect(whyLocal.out).toContain("被这些结论收宽");
      expect(whyLocal.out).toContain("fnd-wide");

      const hyp = await runInProcess([
        "--root",
        root,
        "log",
        "检验 chunked 假设",
        "--id",
        "exp-hyp",
        "--hyp",
        "new:chunked 在大文件上不行",
        "--of",
        "exp-oom",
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
      const hypothesis = graph.nodes.get(hypId);
      if (hypothesis?.kind !== "hypothesis") throw new Error("hypothesis missing");
      const status = await runInProcess(["--root", root, "why", hypId]);
      expect(status.code, status.out).toBe(0);
      expect(status.out).toContain("已证伪");

      const rendered = await runInProcess(["--root", root, "render", "--out", "-"]);
      expect(rendered.code, rendered.err).toBe(0);
      expect(rendered.out).toContain("收宽");

      const out = mkdtempSync(join(tmpdir(), "cairn-generalizes-tree-"));
      exportTree(loadTreeGraph(root), {
        outDir: out,
        projectRoot: root,
        directionId: null,
        scope: "full",
      });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("被收宽");
      expect(treeText).toContain("fnd-wide");
      expect(treeText).not.toContain('parent: "[[fnd-wide');
    } finally {
      cleanup();
    }
  });

  test("没写范围、收宽自己或绕回产出的收宽写不进去；手写的环和缺范围由 doctor 报", async () => {
    const { root, cleanup } = tempDir("cairn-generalizes-refuse-");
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
      expect(
        (await runInProcess(["--root", root, "edit", findingId, "--scope", "只在甲的结论"])).code,
      ).toBe(0);

      const noScope = await runInProcess([
        "--root",
        root,
        "fnd",
        "没收宽范围",
        "--generalizes",
        "exp-a",
      ]);
      expect(noScope.code).toBe(1);
      expect(noScope.err).toContain("范围");

      const targetBare = await runInProcess([
        "--root",
        root,
        "log",
        "乙",
        "--id",
        "exp-b",
      ]);
      expect(targetBare.code, targetBare.err).toBe(0);
      const targetNoScope = await runInProcess([
        "--root",
        root,
        "fnd",
        "对象没范围",
        "--id",
        "fnd-bare",
        "--scope",
        "比乙更宽",
        "--generalizes",
        "exp-b",
      ]);
      expect(targetNoScope.code).toBe(1);
      expect(targetNoScope.err).toContain("exp-b");

      const back = await runInProcess([
        "--root",
        root,
        "edit",
        findingId,
        "--generalizes",
        "exp-a",
      ]);
      expect(back.code).toBe(1);
      expect(back.err).toContain("绕回");
      const still = Store.open(root).nodes.get(findingId);
      if (still?.kind !== "finding") throw new Error("finding missing");
      expect(still.generalizes).toEqual([]);

      expect(
        (await runInProcess(["--root", root, "fnd", "自己", "--id", "fnd-self", "--scope", "只在自己"])).code,
      ).toBe(0);
      const self = await runInProcess(["--root", root, "edit", "fnd-self", "--generalizes", "fnd-self"]);
      expect(self.code).toBe(1);
      expect(self.err).toContain("绕回");

      const finding = Store.open(root).nodes.get(findingId);
      if (finding?.kind !== "finding") throw new Error("finding missing");
      finding.generalizes = ["exp-a"];
      store.save(finding);
      const cycle = await runInProcess(["--root", root, "doctor"]);
      expect(cycle.code).toBe(1);
      expect(cycle.out).toContain("generalizes-cycle");

      finding.generalizes = ["exp-b"];
      finding.scope = "";
      if (!finding.file) throw new Error("finding file missing");
      writeFileSync(finding.file, serializeNode(finding));
      const missingScope = await runInProcess(["--root", root, "doctor"]);
      expect(missingScope.code).toBe(1);
      expect(missingScope.out).toContain("generalizes-scope");

      const wrongKind = await runInProcess(["--root", root, "edit", "exp-a", "--generalizes", findingId]);
      expect(wrongKind.code).toBe(1);
      expect(wrongKind.err).toContain("结论");
    } finally {
      cleanup();
    }
  });

  test("fnd 和 edit 可追加、摘除；被收宽的节点不能去掉范围；旧文件没有这个字段仍能读", async () => {
    const { root, cleanup } = tempDir("cairn-generalizes-edit-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect(
        (await runInProcess(["--root", root, "log", "旧实验", "--id", "exp-old", "--scope", "只在旧实验"])).code,
      ).toBe(0);
      expect(
        (await runInProcess(["--root", root, "log", "另一次", "--id", "exp-other", "--scope", "只在另一次"])).code,
      ).toBe(0);
      expect((await runInProcess(["--root", root, "fnd", "旧结论", "--id", "fnd-old"])).code).toBe(0);
      const before = Store.open(root).nodes.get("fnd-old");
      if (before?.kind !== "finding" || !before.file) throw new Error("fnd-old missing");
      expect(before.generalizes).toEqual([]);
      expect(readFileSync(before.file, "utf8")).not.toMatch(/^generalizes:/m);

      const created = await runInProcess([
        "--root",
        root,
        "fnd",
        "收得更宽",
        "--id",
        "fnd-wide",
        "--scope",
        "旧实验加上另一次",
        "--generalizes",
        "exp-old",
        "--evidence",
        "runs://wide",
      ]);
      expect(created.code, created.err).toBe(0);
      expect(Store.open(root).nodes.get("fnd-wide")?.kind).toBe("finding");

      const added = await runInProcess([
        "--root",
        root,
        "edit",
        "fnd-wide",
        "--generalizes",
        "exp-other",
      ]);
      expect(added.code, added.err).toBe(0);
      const after = Store.open(root).nodes.get("fnd-wide");
      if (after?.kind !== "finding") throw new Error("fnd-wide missing");
      expect(after.generalizes).toEqual(["exp-old", "exp-other"]);

      const erased = await runInProcess(["--root", root, "edit", "exp-old", "--scope", ""]);
      expect(erased.code).toBe(1);
      expect(erased.err).toContain("不能去掉范围");
      const kept = Store.open(root).nodes.get("exp-old");
      if (kept?.kind !== "experiment") throw new Error("exp-old missing");
      expect(kept.scope).toBe("只在旧实验");

      const removed = await runInProcess([
        "--root",
        root,
        "edit",
        "fnd-wide",
        "--generalizes-remove",
        "exp-old",
        "--generalizes-remove",
        "exp-other",
      ]);
      expect(removed.code, removed.err).toBe(0);
      const cleared = Store.open(root).nodes.get("fnd-wide");
      if (cleared?.kind !== "finding" || !cleared.file) throw new Error("fnd-wide missing");
      expect(cleared.generalizes).toEqual([]);
      expect(readFileSync(cleared.file, "utf8")).not.toMatch(/^generalizes:/m);

      const nowFree = await runInProcess(["--root", root, "edit", "exp-old", "--scope", ""]);
      expect(nowFree.code, nowFree.err).toBe(0);
      const freed = Store.open(root).nodes.get("exp-old");
      if (freed?.kind !== "experiment") throw new Error("exp-old missing");
      expect(freed.scope).toBe("");
    } finally {
      cleanup();
    }
  });
});
