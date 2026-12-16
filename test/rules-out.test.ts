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

const dead = ["--verdict", "refute", "--final", "--conditions", "k=1", "--evidence", "runs://dead"];

describe("排除", () => {
  test("还成立的结论标出别再走的定案否定，不改退出码，也不把范围收成到处都不行", async () => {
    const { root, cleanup } = tempDir("cairn-rules-out-");
    try {
      expect((await runInProcess(["--root", root, "init", "--name", "rules-out"])).code).toBe(0);
      const stream = await runInProcess([
        "--root",
        root,
        "log",
        "streaming 能吃大文件",
        "--id",
        "exp-stream",
        "--verdict",
        "support",
        "--final",
        "--conditions",
        "reader=stream",
        "--evidence",
        "runs://stream",
        "--yields",
        "new:streaming 能吃大文件",
      ]);
      expect(stream.code, stream.err).toBe(0);
      const store = Store.open(root);
      const streamed = store.nodes.get("exp-stream");
      if (streamed?.kind !== "experiment") throw new Error("exp-stream missing");
      const findingId = streamed.yields[0]!;

      const oom = await runInProcess([
        "--root",
        root,
        "log",
        "pandas 在拼接时 OOM",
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
        "chunked reader、文件大于 2GB",
        "--confidence",
        "low",
      ]);
      expect(oom.code, oom.err).toBe(0);
      const bare = await runInProcess([
        "--root",
        root,
        "log",
        "无范围的失败",
        "--id",
        "exp-bare",
        ...dead,
      ]);
      expect(bare.code, bare.err).toBe(0);

      const noted = await runInProcess([
        "--root",
        root,
        "edit",
        findingId,
        "--rules-out",
        "exp-oom",
        "--rules-out",
        "exp-bare",
      ]);
      expect(noted.code, noted.err).toBe(0);

      const finding = Store.open(root).nodes.get(findingId);
      if (finding?.kind !== "finding" || !finding.file) throw new Error("finding missing");
      expect(finding.rulesOut).toEqual(["exp-oom", "exp-bare"]);
      expect(finding.objects).toEqual([]);
      expect(finding.withstands).toEqual([]);
      expect(finding.supersedes).toEqual([]);
      expect(finding.scope).toBe("");
      const file = readFileSync(finding.file, "utf8");
      expect(file).toContain("rulesOut:");
      expect(file).toContain("排除");
      expect(file).toContain("exp-oom");
      expect(file).not.toMatch(/^objects:/m);
      expect(file).not.toMatch(/^withstands:/m);
      expect(file).not.toContain("supersedes:");

      const checkFinding = await runInProcess(["--root", root, "--json", "check", "streaming 能吃大文件"]);
      expect(checkFinding.code, checkFinding.out).toBe(0);
      const findingParsed = JSON.parse(checkFinding.out) as {
        exitCode: number;
        hits: {
          id: string;
          deadEnd: boolean;
          rulesOut?: {
            id: string;
            kind: string;
            verdict: string;
            final: boolean;
            scope: string;
            confidence: string;
            poisoned: boolean;
          }[];
        }[];
      };
      expect(findingParsed.exitCode).toBe(0);
      const findingHit = findingParsed.hits.find((hit) => hit.id === findingId);
      expect(findingHit?.deadEnd).toBe(false);
      expect(findingHit?.rulesOut).toEqual([
        {
          id: "exp-oom",
          kind: "experiment",
          verdict: "refute",
          final: true,
          scope: "chunked reader、文件大于 2GB",
          confidence: "low",
          poisoned: false,
        },
        {
          id: "exp-bare",
          kind: "experiment",
          verdict: "refute",
          final: true,
          scope: "",
          confidence: "",
          poisoned: false,
        },
      ]);

      const checkOom = await runInProcess(["--root", root, "--json", "check", "拼接时 OOM"]);
      expect(checkOom.code, checkOom.out).toBe(3);
      const oomParsed = JSON.parse(checkOom.out) as {
        exitCode: number;
        hits: { id: string; deadEnd: boolean; reopenable: boolean; ruledOutBy?: string[] }[];
      };
      expect(oomParsed.exitCode).toBe(3);
      const oomHit = oomParsed.hits.find((hit) => hit.id === "exp-oom");
      expect(oomHit?.deadEnd).toBe(true);
      expect(oomHit?.reopenable).toBe(false);
      expect(oomHit?.ruledOutBy).toEqual([findingId]);

      const text = await runInProcess(["--root", root, "check", "streaming 能吃大文件"]);
      expect(text.out).toContain(
        "排除: exp-oom（否定·定案；chunked reader、文件大于 2GB；把握 low） · exp-bare（否定·定案；范围未写）",
      );
      const textOom = await runInProcess(["--root", root, "check", "拼接时 OOM"]);
      expect(textOom.code).toBe(3);
      expect(textOom.out).toContain(`被排除: ${findingId}`);

      const whyFinding = await runInProcess(["--root", root, "why", findingId]);
      expect(whyFinding.code, whyFinding.err).toBe(0);
      expect(whyFinding.out).toContain("排除");
      expect(whyFinding.out).toContain("exp-oom");
      expect(whyFinding.out).toContain("状态: 成立");
      const whyOom = await runInProcess(["--root", root, "why", "exp-oom"]);
      expect(whyOom.out).toContain("被这些结论排除");
      expect(whyOom.out).toContain(findingId);

      const rendered = await runInProcess(["--root", root, "render", "--out", "-"]);
      expect(rendered.code, rendered.err).toBe(0);
      expect(rendered.out).toContain("排除");

      const out = mkdtempSync(join(tmpdir(), "cairn-rules-out-tree-"));
      exportTree(loadTreeGraph(root), {
        outDir: out,
        projectRoot: root,
        directionId: null,
        scope: "full",
      });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("被排除");
      expect(treeText).toContain(findingId);
      expect(treeText).not.toContain(`parent: "[[${findingId}`);
    } finally {
      cleanup();
    }
  });

  test("打破和排除可以指向同一次定案否定，退出码仍看各节点自己", async () => {
    const { root, cleanup } = tempDir("cairn-rules-out-break-");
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
            "k=1",
            "--evidence",
            "runs://old",
            "--yields",
            "new:旧主张成立",
          ])
        ).code,
      ).toBe(0);
      const old = Store.open(root).nodes.get("exp-old");
      if (old?.kind !== "experiment") throw new Error("exp-old missing");
      const oldFinding = old.yields[0]!;
      expect(
        (await runInProcess(["--root", root, "log", "把旧主张打掉的失败", "--id", "exp-oom", ...dead])).code,
      ).toBe(0);
      const created = await runInProcess([
        "--root",
        root,
        "fnd",
        "旧主张不行",
        "--id",
        "fnd-next",
        "--supersedes",
        oldFinding,
        "--broken-by",
        "exp-oom",
        "--rules-out",
        "exp-oom",
        "--evidence",
        "runs://next",
      ]);
      expect(created.code, created.err).toBe(0);
      const finding = Store.open(root).nodes.get("fnd-next");
      if (finding?.kind !== "finding") throw new Error("fnd-next missing");
      expect(finding.brokenBy).toEqual(["exp-oom"]);
      expect(finding.rulesOut).toEqual(["exp-oom"]);

      const checkNext = await runInProcess(["--root", root, "--json", "check", "旧主张不行"]);
      expect(checkNext.code, checkNext.out).toBe(0);
      const checkOom = await runInProcess(["--root", root, "--json", "check", "打掉的失败"]);
      expect(checkOom.code, checkOom.out).toBe(3);
    } finally {
      cleanup();
    }
  });

  test("产出自己、未定案、和顶住或异议撞车、坏测量，都会被拒绝；手写的由 doctor 报", async () => {
    const { root, cleanup } = tempDir("cairn-rules-out-refuse-");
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
            "--verdict",
            "refute",
            "--final",
            "--conditions",
            "k=1",
            "--evidence",
            "runs://a",
            "--yields",
            "new:甲的结论",
          ])
        ).code,
      ).toBe(0);
      expect((await runInProcess(["--root", root, "log", "另一次定案否定", "--id", "exp-dead", ...dead])).code).toBe(
        0,
      );
      expect(
        (
          await runInProcess([
            "--root",
            root,
            "log",
            "还没定案的否定",
            "--id",
            "exp-open-refute",
            "--verdict",
            "refute",
            "--result",
            "先记一笔",
          ])
        ).code,
      ).toBe(0);
      expect((await runInProcess(["--root", root, "log", "还在跑", "--id", "exp-open"])).code).toBe(0);
      const store = Store.open(root);
      const experiment = store.nodes.get("exp-a");
      if (experiment?.kind !== "experiment") throw new Error("exp-a missing");
      const findingId = experiment.yields[0]!;

      const back = await runInProcess(["--root", root, "edit", findingId, "--rules-out", "exp-a"]);
      expect(back.code).toBe(1);
      expect(back.err).toContain("绕回");
      const still = Store.open(root).nodes.get(findingId);
      if (still?.kind !== "finding") throw new Error("finding missing");
      expect(still.rulesOut).toEqual([]);

      const support = await runInProcess([
        "--root",
        root,
        "log",
        "一次支持",
        "--id",
        "exp-ok",
        "--verdict",
        "support",
        "--final",
        "--conditions",
        "k=2",
        "--evidence",
        "runs://ok",
      ]);
      expect(support.code, support.err).toBe(0);
      const notDead = await runInProcess([
        "--root",
        root,
        "fnd",
        "排除一次支持",
        "--id",
        "fnd-support",
        "--rules-out",
        "exp-ok",
      ]);
      expect(notDead.code).toBe(1);
      expect(notDead.err).toContain("定案否定");
      expect(Store.open(root).nodes.has("fnd-support")).toBe(false);

      const openRefute = await runInProcess([
        "--root",
        root,
        "edit",
        findingId,
        "--rules-out",
        "exp-open-refute",
      ]);
      expect(openRefute.code).toBe(1);
      expect(openRefute.err).toContain("定案否定");

      const running = await runInProcess(["--root", root, "edit", findingId, "--rules-out", "exp-open"]);
      expect(running.code).toBe(1);
      expect(running.err).toContain("进行中");

      const both = await runInProcess([
        "--root",
        root,
        "fnd",
        "又异议又排除",
        "--id",
        "fnd-both",
        "--objects",
        "exp-dead",
        "--rules-out",
        "exp-dead",
      ]);
      expect(both.code).toBe(1);
      expect(both.err).toContain("异议");
      expect(Store.open(root).nodes.has("fnd-both")).toBe(false);

      const noted = await runInProcess(["--root", root, "edit", findingId, "--rules-out", "exp-dead"]);
      expect(noted.code, noted.err).toBe(0);
      const overlap = await runInProcess(["--root", root, "edit", findingId, "--withstands", "exp-dead"]);
      expect(overlap.code).toBe(1);
      expect(overlap.err).toContain("顶住");
      const kept = Store.open(root).nodes.get(findingId);
      if (kept?.kind !== "finding" || !kept.file) throw new Error("finding missing");
      expect(kept.rulesOut).toEqual(["exp-dead"]);
      expect(kept.withstands).toEqual([]);

      const wrongKind = await runInProcess(["--root", root, "edit", "exp-a", "--rules-out", findingId]);
      expect(wrongKind.code).toBe(1);
      expect(wrongKind.err).toContain("结论");

      const finding = Store.open(root).nodes.get(findingId);
      if (finding?.kind !== "finding" || !finding.file) throw new Error("finding missing");
      finding.rulesOut = ["exp-a"];
      finding.objects = [];
      finding.withstands = [];
      store.save(finding);
      const cycle = await runInProcess(["--root", root, "doctor"]);
      expect(cycle.code).toBe(1);
      expect(cycle.out).toContain("rules-out-cycle");

      finding.rulesOut = ["exp-open"];
      writeFileSync(finding.file, serializeNode(finding));
      const verdict = await runInProcess(["--root", root, "doctor"]);
      expect(verdict.code).toBe(1);
      expect(verdict.out).toContain("rules-out-verdict");

      finding.rulesOut = ["exp-dead"];
      finding.objects = ["exp-dead"];
      writeFileSync(finding.file, serializeNode(finding));
      const conflict = await runInProcess(["--root", root, "doctor"]);
      expect(conflict.code).toBe(1);
      expect(conflict.out).toContain("rules-out-conflict");

      finding.objects = [];
      finding.withstands = [];
      writeFileSync(finding.file, serializeNode(finding));
      const poisoned = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-dead",
        "--poison-by",
        findingId,
        "--poison-reason",
        "计时器把空跑算进去了",
      ]);
      expect(poisoned.code, poisoned.err).toBe(0);
      const afterPoison = await runInProcess(["--root", root, "doctor"]);
      expect(afterPoison.code).toBe(1);
      expect(afterPoison.out).toContain("rules-out-poisoned");

      const checkDead = await runInProcess(["--root", root, "--json", "check", "定案否定"]);
      expect(checkDead.code, checkDead.out).toBe(4);
      const deadParsed = JSON.parse(checkDead.out) as {
        exitCode: number;
        hits: { id: string; deadEnd: boolean; reopenable: boolean; ruledOutBy?: string[] }[];
      };
      const deadHit = deadParsed.hits.find((hit) => hit.id === "exp-dead");
      expect(deadHit?.deadEnd).toBe(true);
      expect(deadHit?.reopenable).toBe(true);
      expect(deadHit?.ruledOutBy).toEqual([findingId]);
      const checkFinding = await runInProcess(["--root", root, "--json", "check", "甲的结论"]);
      expect(checkFinding.code, checkFinding.out).toBe(0);
      const findingParsed = JSON.parse(checkFinding.out) as {
        hits: { id: string; rulesOut?: { id: string; poisoned: boolean }[] }[];
      };
      const findingHit = findingParsed.hits.find((hit) => hit.id === findingId);
      expect(findingHit?.rulesOut?.[0]?.poisoned).toBe(true);

      const title = await runInProcess(["--root", root, "edit", findingId, "--title", "改一句"]);
      expect(title.code).toBe(1);
      expect(title.err).toContain("测量不可信");
      const unchanged = Store.open(root).nodes.get(findingId);
      if (unchanged?.kind !== "finding") throw new Error("finding missing");
      expect(unchanged.title).not.toBe("改一句");
      expect(unchanged.rulesOut).toEqual(["exp-dead"]);

      const removed = await runInProcess(["--root", root, "edit", findingId, "--rules-out-remove", "exp-dead"]);
      expect(removed.code, removed.err).toBe(0);
      const cleared = Store.open(root).nodes.get(findingId);
      if (cleared?.kind !== "finding") throw new Error("finding missing");
      expect(cleared.rulesOut).toEqual([]);
    } finally {
      cleanup();
    }
  });

  test("fnd 和 edit 可追加、摘除；旧文件没有 rulesOut 仍能读，干净时不写这个字段", async () => {
    const { root, cleanup } = tempDir("cairn-rules-out-edit-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "旧失败", "--id", "exp-old", ...dead])).code).toBe(0);
      expect(
        (
          await runInProcess([
            "--root",
            root,
            "log",
            "另一次失败",
            "--id",
            "exp-other",
            "--verdict",
            "refute",
            "--final",
            "--conditions",
            "k=2",
            "--evidence",
            "runs://other",
          ])
        ).code,
      ).toBe(0);
      expect((await runInProcess(["--root", root, "fnd", "旧结论", "--id", "fnd-old"])).code).toBe(0);
      const before = Store.open(root).nodes.get("fnd-old");
      if (before?.kind !== "finding" || !before.file) throw new Error("fnd-old missing");
      expect(before.rulesOut).toEqual([]);
      expect(readFileSync(before.file, "utf8")).not.toMatch(/^rulesOut:/m);

      const created = await runInProcess([
        "--root",
        root,
        "fnd",
        "别再走旧失败",
        "--id",
        "fnd-dead",
        "--rules-out",
        "exp-old",
        "--evidence",
        "runs://dead",
      ]);
      expect(created.code, created.err).toBe(0);
      const createdNode = Store.open(root).nodes.get("fnd-dead");
      if (createdNode?.kind !== "finding") throw new Error("fnd-dead missing");
      expect(createdNode.rulesOut).toEqual(["exp-old"]);
      expect(createdNode.objects).toEqual([]);
      expect(createdNode.supersedes).toEqual([]);

      const added = await runInProcess([
        "--root",
        root,
        "edit",
        "fnd-old",
        "--rules-out",
        "exp-old",
        "--rules-out",
        "exp-other",
      ]);
      expect(added.code, added.err).toBe(0);
      const after = Store.open(root).nodes.get("fnd-old");
      if (after?.kind !== "finding") throw new Error("fnd-old missing");
      expect(after.rulesOut).toEqual(["exp-old", "exp-other"]);

      const removed = await runInProcess(["--root", root, "edit", "fnd-old", "--rules-out-remove", "exp-old"]);
      expect(removed.code, removed.err).toBe(0);
      const oneLeft = Store.open(root).nodes.get("fnd-old");
      if (oneLeft?.kind !== "finding") throw new Error("fnd-old missing");
      expect(oneLeft.rulesOut).toEqual(["exp-other"]);

      const clearedRun = await runInProcess(["--root", root, "edit", "fnd-old", "--rules-out-remove", "exp-other"]);
      expect(clearedRun.code, clearedRun.err).toBe(0);
      const cleared = Store.open(root).nodes.get("fnd-old");
      if (cleared?.kind !== "finding" || !cleared.file) throw new Error("fnd-old missing");
      expect(cleared.rulesOut).toEqual([]);
      expect(readFileSync(cleared.file, "utf8")).not.toMatch(/^rulesOut:/m);
    } finally {
      cleanup();
    }
  });
});
