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

describe("打破", () => {
  test("新结论记下打破旧结论的实验；产出它的那次也可以是打破的那次；定案否定仍是 exit 3", async () => {
    const { root, cleanup } = tempDir("cairn-broken-by-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "broken"])).code).toBe(0);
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
      const oldId = Store.open(root).nodes.get("exp-claim");
      if (oldId?.kind !== "experiment") throw new Error("exp-claim missing");
      const oldFinding = oldId.yields[0]!;

      const breaker = await runInProcess([
        "--root",
        root,
        "log",
        "大 k 在长尾上把覆盖打穿",
        "--id",
        "exp-break",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "tail=long",
        "--evidence",
        "runs://break",
      ]);
      expect(breaker.code, breaker.err).toBe(0);

      const created = await runInProcess([
        "--root",
        root,
        "fnd",
        "长尾才是边界",
        "--id",
        "fnd-new",
        "--supersedes",
        oldFinding,
        "--broken-by",
        "exp-break",
        "--evidence",
        "runs://break",
      ]);
      expect(created.code, created.err).toBe(0);

      const yielded = await runInProcess([
        "--root",
        root,
        "log",
        "把打破写进产出",
        "--id",
        "exp-yield",
        "--verdict",
        "refute",
        "--final",
        "--conditions",
        "tail=long",
        "--evidence",
        "runs://yield",
        "--yields",
        "fnd-new",
      ]);
      expect(yielded.code, yielded.err).toBe(0);
      const also = await runInProcess(["--root", root, "edit", "fnd-new", "--broken-by", "exp-yield"]);
      expect(also.code, also.err).toBe(0);

      const finding = Store.open(root).nodes.get("fnd-new");
      if (finding?.kind !== "finding" || !finding.file) throw new Error("fnd-new missing");
      expect(finding.brokenBy).toEqual(["exp-break", "exp-yield"]);
      expect(finding.supersedes).toEqual([oldFinding]);
      expect(finding.objects).toEqual([]);
      expect(finding.withstands).toEqual([]);
      const file = readFileSync(finding.file, "utf8");
      expect(file).toContain("brokenBy:");
      expect(file).toContain("打破");
      expect(file).toContain("exp-break");
      const old = Store.open(root).nodes.get(oldFinding);
      if (old?.kind !== "finding" || !old.file) throw new Error("old finding missing");
      expect(readFileSync(old.file, "utf8")).not.toMatch(/^brokenBy:/m);

      const checkNew = await runInProcess(["--root", root, "--json", "check", "长尾才是边界"]);
      expect(checkNew.code, checkNew.out).toBe(0);
      const newParsed = JSON.parse(checkNew.out) as {
        exitCode: number;
        hits: {
          id: string;
          deadEnd: boolean;
          brokenBy?: { id: string; kind: string; verdict: string; final: boolean }[];
        }[];
      };
      expect(newParsed.exitCode).toBe(0);
      const newHit = newParsed.hits.find((hit) => hit.id === "fnd-new");
      expect(newHit?.deadEnd).toBe(false);
      expect(newHit?.brokenBy).toEqual([
        { id: "exp-break", kind: "experiment", verdict: "refute", final: true },
        { id: "exp-yield", kind: "experiment", verdict: "refute", final: true },
      ]);

      const checkOld = await runInProcess(["--root", root, "--json", "check", "k 越大越好"]);
      expect(checkOld.code, checkOld.out).toBe(0);
      const oldParsed = JSON.parse(checkOld.out) as {
        hits: { id: string; brokenFor?: { experimentId: string; findingId: string }[] }[];
      };
      const oldHit = oldParsed.hits.find((hit) => hit.id === oldFinding);
      expect(oldHit?.brokenFor).toEqual([
        { experimentId: "exp-break", findingId: "fnd-new" },
        { experimentId: "exp-yield", findingId: "fnd-new" },
      ]);

      const checkBreak = await runInProcess(["--root", root, "--json", "check", "把覆盖打穿"]);
      expect(checkBreak.code, checkBreak.out).toBe(3);
      const breakParsed = JSON.parse(checkBreak.out) as {
        exitCode: number;
        hits: { id: string; deadEnd: boolean; reopenable: boolean; brokenByFindings?: string[] }[];
      };
      expect(breakParsed.exitCode).toBe(3);
      const breakHit = breakParsed.hits.find((hit) => hit.id === "exp-break");
      expect(breakHit?.deadEnd).toBe(true);
      expect(breakHit?.reopenable).toBe(false);
      expect(breakHit?.brokenByFindings).toEqual(["fnd-new"]);

      const textNew = await runInProcess(["--root", root, "check", "长尾才是边界"]);
      expect(textNew.out).toContain("打破: exp-break（否定·定案）");
      const textOld = await runInProcess(["--root", root, "check", "k 越大越好"]);
      expect(textOld.out).toContain(`被打破: exp-break（经 fnd-new）`);
      const textBreak = await runInProcess(["--root", root, "check", "把覆盖打穿"]);
      expect(textBreak.out).toContain("被记为打破: fnd-new");

      const whyNew = await runInProcess(["--root", root, "why", "fnd-new"]);
      expect(whyNew.code, whyNew.err).toBe(0);
      expect(whyNew.out).toContain("打破");
      expect(whyNew.out).toContain("exp-break");
      const whyOld = await runInProcess(["--root", root, "why", oldFinding]);
      expect(whyOld.out).toContain("被打破");
      expect(whyOld.out).toContain("exp-yield");
      const whyBreak = await runInProcess(["--root", root, "why", "exp-break"]);
      expect(whyBreak.out).toContain("被这些结论记为打破");
      expect(whyBreak.out).toContain("fnd-new");

      const rendered = await runInProcess(["--root", root, "render", "--out", "-"]);
      expect(rendered.code, rendered.err).toBe(0);
      expect(rendered.out).toContain("打破");

      const doctor = await runInProcess(["--root", root, "doctor"]);
      expect(doctor.code, doctor.out).toBe(0);
      expect(doctor.out).not.toContain("broken-");

      const out = mkdtempSync(join(tmpdir(), "cairn-broken-by-tree-"));
      exportTree(loadTreeGraph(root), {
        outDir: out,
        projectRoot: root,
        directionId: null,
        scope: "full",
      });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("被记为打破");
      expect(treeText).toContain("fnd-new");
      expect(treeText).not.toContain('parent: "[[fnd-new');
    } finally {
      cleanup();
    }
  });

  test("没推翻、和顶住或异议撞车、写到实验上都会被拒绝；手写的缺推翻和冲突由 doctor 报", async () => {
    const { root, cleanup } = tempDir("cairn-broken-by-refuse-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect(
        (
          await runInProcess([
            "--root",
            root,
            "log",
            "旧主张",
            "--id",
            "exp-old",
            "--verdict",
            "support",
            "--final",
            "--conditions",
            "k=64",
            "--evidence",
            "runs://old",
            "--yields",
            "new:旧结论",
          ])
        ).code,
      ).toBe(0);
      expect(
        (
          await runInProcess([
            "--root",
            root,
            "log",
            "反证",
            "--id",
            "exp-no",
            "--verdict",
            "refute",
            "--final",
            "--conditions",
            "tail=long",
            "--evidence",
            "runs://no",
          ])
        ).code,
      ).toBe(0);
      const oldFinding = Store.open(root).nodes.get("exp-old");
      if (oldFinding?.kind !== "experiment") throw new Error("exp-old missing");
      const oldId = oldFinding.yields[0]!;

      const bare = await runInProcess([
        "--root",
        root,
        "fnd",
        "只打破不推翻",
        "--id",
        "fnd-bare",
        "--broken-by",
        "exp-no",
      ]);
      expect(bare.code).toBe(1);
      expect(bare.err).toContain("推翻");
      expect(Store.open(root).nodes.has("fnd-bare")).toBe(false);

      const made = await runInProcess([
        "--root",
        root,
        "fnd",
        "换上的结论",
        "--id",
        "fnd-next",
        "--supersedes",
        oldId,
        "--evidence",
        "runs://next",
      ]);
      expect(made.code, made.err).toBe(0);

      const both = await runInProcess([
        "--root",
        root,
        "edit",
        "fnd-next",
        "--broken-by",
        "exp-no",
        "--withstands",
        "exp-no",
      ]);
      expect(both.code).toBe(1);
      expect(both.err).toContain("顶住");
      const kept = Store.open(root).nodes.get("fnd-next");
      if (kept?.kind !== "finding") throw new Error("fnd-next missing");
      expect(kept.brokenBy).toEqual([]);
      expect(kept.withstands).toEqual([]);

      const objected = await runInProcess(["--root", root, "edit", oldId, "--objects", "exp-no"]);
      expect(objected.code, objected.err).toBe(0);
      const clash = await runInProcess(["--root", root, "edit", "fnd-next", "--broken-by", "exp-no"]);
      expect(clash.code).toBe(1);
      expect(clash.err).toContain("异议");
      const still = Store.open(root).nodes.get("fnd-next");
      if (still?.kind !== "finding") throw new Error("fnd-next missing");
      expect(still.brokenBy).toEqual([]);

      const wrongKind = await runInProcess(["--root", root, "edit", "exp-no", "--broken-by", oldId]);
      expect(wrongKind.code).toBe(1);
      expect(wrongKind.err).toContain("结论");

      const missing = await runInProcess([
        "--root",
        root,
        "fnd",
        "指向空气",
        "--supersedes",
        oldId,
        "--broken-by",
        "not-a-node",
      ]);
      expect(missing.code).toBe(1);

      const store = Store.open(root);
      const finding = store.nodes.get("fnd-next");
      if (finding?.kind !== "finding" || !finding.file) throw new Error("fnd-next missing");
      finding.brokenBy = ["exp-no"];
      finding.supersedes = [];
      writeFileSync(finding.file, serializeNode(finding));
      const bareDoctor = await runInProcess(["--root", root, "doctor"]);
      expect(bareDoctor.code).toBe(1);
      expect(bareDoctor.out).toContain("broken-without-supersede");

      finding.supersedes = [oldId];
      finding.withstands = ["exp-no"];
      writeFileSync(finding.file, serializeNode(finding));
      const conflict = await runInProcess(["--root", root, "doctor"]);
      expect(conflict.code).toBe(1);
      expect(conflict.out).toContain("broken-conflict");
    } finally {
      cleanup();
    }
  });

  test("fnd 和 edit 可追加、摘除；旧文件没有 brokenBy 仍能读，干净时不写这个字段", async () => {
    const { root, cleanup } = tempDir("cairn-broken-by-edit-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "fnd", "旧结论", "--id", "fnd-old"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "一次", "--id", "exp-a"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "另一次", "--id", "exp-b"])).code).toBe(0);
      const before = Store.open(root).nodes.get("fnd-old");
      if (before?.kind !== "finding" || !before.file) throw new Error("fnd-old missing");
      expect(before.brokenBy).toEqual([]);
      expect(readFileSync(before.file, "utf8")).not.toMatch(/^brokenBy:/m);

      const created = await runInProcess([
        "--root",
        root,
        "fnd",
        "换掉",
        "--id",
        "fnd-next",
        "--supersedes",
        "fnd-old",
        "--broken-by",
        "exp-a",
        "--evidence",
        "runs://a",
      ]);
      expect(created.code, created.err).toBe(0);
      const createdNode = Store.open(root).nodes.get("fnd-next");
      if (createdNode?.kind !== "finding") throw new Error("fnd-next missing");
      expect(createdNode.brokenBy).toEqual(["exp-a"]);

      const added = await runInProcess([
        "--root",
        root,
        "edit",
        "fnd-next",
        "--broken-by",
        "exp-a",
        "--broken-by",
        "exp-b",
      ]);
      expect(added.code, added.err).toBe(0);
      const after = Store.open(root).nodes.get("fnd-next");
      if (after?.kind !== "finding") throw new Error("fnd-next missing");
      expect(after.brokenBy).toEqual(["exp-a", "exp-b"]);

      const removed = await runInProcess(["--root", root, "edit", "fnd-next", "--broken-by-remove", "exp-a"]);
      expect(removed.code, removed.err).toBe(0);
      const oneLeft = Store.open(root).nodes.get("fnd-next");
      if (oneLeft?.kind !== "finding") throw new Error("fnd-next missing");
      expect(oneLeft.brokenBy).toEqual(["exp-b"]);

      const clearedRun = await runInProcess(["--root", root, "edit", "fnd-next", "--broken-by-remove", "exp-b"]);
      expect(clearedRun.code, clearedRun.err).toBe(0);
      const cleared = Store.open(root).nodes.get("fnd-next");
      if (cleared?.kind !== "finding" || !cleared.file) throw new Error("fnd-next missing");
      expect(cleared.brokenBy).toEqual([]);
      expect(readFileSync(cleared.file, "utf8")).not.toMatch(/^brokenBy:/m);

      const noSupersede = await runInProcess(["--root", root, "edit", "fnd-old", "--broken-by", "exp-a"]);
      expect(noSupersede.code).toBe(1);
      expect(noSupersede.err).toContain("推翻");
    } finally {
      cleanup();
    }
  });
});
