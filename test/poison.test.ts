import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Graph } from "../src/graph.ts";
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

function nodeFile(root: string, id: string): string {
  return readFileSync(join(root, ".cairn", "nodes", `${id}.md`), "utf8");
}

function idByTitle(root: string, title: string): string {
  const node = [...Store.open(root).nodes.values()].find((item) => item.title === title);
  if (!node) throw new Error(`找不到 ${title}`);
  return node.id;
}

async function refute(root: string, title: string, id: string, extra: string[] = []): Promise<void> {
  const result = await runInProcess([
    "--root",
    root,
    "log",
    title,
    "--id",
    id,
    "--verdict",
    "refute",
    "--final",
    "--conditions",
    "runner=small",
    "--evidence",
    `runs://${id}`,
    ...extra,
  ]);
  expect(result.code, result.err).toBe(0);
}

describe("测量不可信", () => {
  test("判决留着，这次测量不再把路判死；接续不继承", async () => {
    const { root, cleanup } = tempDir("cairn-poison-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      await refute(root, "关掉 sourcemap", "exp-map", ["--yields", "new:关掉 sourcemap 没收益"]);
      const finding = idByTitle(root, "关掉 sourcemap 没收益");

      const before = nodeFile(root, "exp-map");
      const half = await runInProcess(["--root", root, "edit", "exp-map", "--poison-reason", "计时器把空跑算进去了"]);
      expect(half.code).toBe(1);
      expect(half.err).toContain("poisonedBy");
      expect(nodeFile(root, "exp-map")).toBe(before);

      const marked = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-map",
        "--poison-by",
        finding,
        "--poison-reason",
        "计时器把空跑算进去了",
      ]);
      expect(marked.code, marked.err).toBe(0);

      const file = nodeFile(root, "exp-map");
      expect(file).toContain("verdict: refute");
      expect(file).toContain("final: true");
      expect(file).toContain("evidenceStatus: poisoned");
      expect(file).toContain("计时器把空跑算进去了");
      expect(file).toContain("测量问题");

      const check = await runInProcess(["--root", root, "check", "关掉 sourcemap"]);
      expect(check.code, check.out).toBe(4);
      expect(check.out).toContain("测量不可信");
      expect(check.out).toContain("不能当这条路已死");

      const why = await runInProcess(["--root", root, "why", "exp-map"]);
      expect(why.code, why.err).toBe(0);
      expect(why.out).toContain("测量不可信");
      expect(why.out).toContain("不能当这条路已死");

      const frontier = await runInProcess(["--root", root, "frontier"]);
      expect(frontier.out).toContain("测量不可信");
      expect(frontier.out).toContain("计时器把空跑算进去了");

      const stats = await runInProcess(["--root", root, "--json", "stats"]);
      expect(stats.code, stats.err).toBe(0);
      expect(JSON.parse(stats.out).poisonedEvidence).toBe(1);
      const statsText = await runInProcess(["--root", root, "stats"]);
      expect(statsText.out).toContain("1 测量不可信");

      const rendered = await runInProcess(["--root", root, "render"]);
      expect(rendered.code, rendered.err).toBe(0);
      expect(rendered.out).toContain("测量问题");

      await refute(root, "再用那个结论", "exp-depends", ["--assumes", finding]);
      const depends = await runInProcess(["--root", root, "check", "再用那个结论"]);
      expect(depends.code, depends.out).toBe(4);
      expect(depends.out).toContain("exp-map");

      await refute(root, "换一台计时器再试", "exp-next", ["--from", "exp-map"]);
      const next = await runInProcess(["--root", root, "check", "换一台计时器"]);
      expect(next.code, next.out).toBe(3);
      expect(next.out).not.toContain("测量不可信");
      expect(new Graph(Store.open(root)).poisonHit("exp-next")).toBeNull();

      const cleared = await runInProcess(["--root", root, "edit", "exp-map", "--poison-clear"]);
      expect(cleared.code, cleared.err).toBe(0);
      expect(nodeFile(root, "exp-map")).not.toContain("evidenceStatus");
      const again = await runInProcess(["--root", root, "check", "关掉 sourcemap"]);
      expect(again.code, again.out).toBe(3);
    } finally {
      cleanup();
    }
  });

  test("坏测量不计入假设状态；干净否定才把这支判死", async () => {
    const { root, cleanup } = tempDir("cairn-poison-hyp-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "准确率掉了", "--id", "exp-drop"])).code).toBe(0);
      await refute(root, "坏的重排", "exp-bad", ["--of", "exp-drop", "--hyp", "new:dataloader 改了顺序"]);
      const hypothesis = idByTitle(root, "dataloader 改了顺序");
      const finding = await runInProcess(["--root", root, "fnd", "脚本算错分母", "--id", "fnd-metric"]);
      expect(finding.code, finding.err).toBe(0);
      const marked = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-bad",
        "--poison-by",
        "fnd-metric",
        "--poison-reason",
        "合法样本进了分母",
      ]);
      expect(marked.code, marked.err).toBe(0);

      const openCheck = await runInProcess(["--root", root, "check", "dataloader 改了顺序"]);
      expect(openCheck.code, openCheck.out).toBe(0);
      expect(openCheck.out).toContain("不计入状态");
      expect(openCheck.out).toContain("exp-bad");

      const graph = new Graph(Store.open(root));
      const tree = loadTreeGraph(root);
      expect(graph.hypothesisStatus(hypothesis)).toBe("open");
      expect(tree.hypothesisStatus(hypothesis)).toBe("open");
      expect(tree.poisonHit("exp-bad")).toEqual({ id: "exp-bad", reason: "合法样本进了分母", via: [] });

      await refute(root, "干净重排", "exp-clean", ["--of", "exp-drop", "--hyp", hypothesis]);
      const dead = await runInProcess(["--root", root, "check", "dataloader 改了顺序"]);
      expect(dead.code, dead.out).toBe(3);
      expect(dead.out).toContain("不计入状态");
      expect(new Graph(Store.open(root)).hypothesisStatus(hypothesis)).toBe("refuted");
      expect(loadTreeGraph(root).hypothesisStatus(hypothesis)).toBe("refuted");
    } finally {
      cleanup();
    }
  });

  test("结论只由坏测量产出时才传染；有一条干净产出就不传染", async () => {
    const { root, cleanup } = tempDir("cairn-poison-yield-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      await refute(root, "坏快照上的测量", "exp-bad", ["--yields", "new:坏快照"]);
      const finding = idByTitle(root, "坏快照");
      const marked = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-bad",
        "--poison-by",
        finding,
        "--poison-reason",
        "快照是旧的",
      ]);
      expect(marked.code, marked.err).toBe(0);

      await refute(root, "依赖坏快照", "exp-depends", ["--assumes", finding]);
      const blocked = await runInProcess(["--root", root, "check", "依赖坏快照"]);
      expect(blocked.code, blocked.out).toBe(4);
      expect(new Graph(Store.open(root)).poisonHit("exp-depends")?.id).toBe("exp-bad");

      const clean = await runInProcess([
        "--root",
        root,
        "log",
        "同一结论的干净产出",
        "--id",
        "exp-clean-yield",
        "--yields",
        finding,
        "--verdict",
        "support",
        "--final",
        "--evidence",
        "runs://clean-yield",
      ]);
      expect(clean.code, clean.err).toBe(0);

      const released = await runInProcess(["--root", root, "check", "依赖坏快照"]);
      expect(released.code, released.out).toBe(3);
      expect(released.out).not.toContain("测量不可信");
      expect(new Graph(Store.open(root)).poisonHit("exp-depends")).toBeNull();
      expect(new Graph(Store.open(root)).poisonHit("exp-bad")?.id).toBe("exp-bad");
    } finally {
      cleanup();
    }
  });

  test("残缺标记 doctor 报错，树上仍能看见原因", async () => {
    const { root, cleanup } = tempDir("cairn-poison-doctor-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      await refute(root, "一次坏跑", "exp-bad");
      expect((await runInProcess(["--root", root, "fnd", "快照丢了", "--id", "fnd-snap"])).code).toBe(0);
      const marked = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-bad",
        "--poison-by",
        "fnd-snap",
        "--poison-reason",
        "快照丢了",
      ]);
      expect(marked.code, marked.err).toBe(0);

      const out = mkdtempSync(join(tmpdir(), "cairn-poison-tree-"));
      exportTree(loadTreeGraph(root), { outDir: out, projectRoot: root, directionId: null, scope: "full" });
      const treeText = readMarkdown(out);
      expect(treeText).toContain("测量不可信");
      expect(treeText).toContain("快照丢了");
      expect(treeText).toContain("判决仍保留");

      const path = join(root, ".cairn", "nodes", "exp-bad.md");
      const intact = readFileSync(path, "utf8");
      writeFileSync(path, intact.replace(/^poisonReason:.*$/m, "poisonReason: \"\""));
      const doctor = await runInProcess(["--root", root, "doctor"]);
      expect(doctor.code).toBe(1);
      expect(doctor.out).toContain("poison-reason");

      writeFileSync(path, intact.replace("evidenceStatus: poisoned", "evidenceStatus: rotten"));
      const invalid = await runInProcess(["--root", root, "doctor"]);
      expect(invalid.code).toBe(1);
      expect(invalid.out).toContain("无效的 evidenceStatus");
    } finally {
      cleanup();
    }
  });

  test("标错对象或和清除一起用会被拒绝", async () => {
    const { root, cleanup } = tempDir("cairn-poison-usage-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "hyp", "一条假设", "--id", "hyp-one"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "log", "观察", "--id", "exp-obs"])).code).toBe(0);
      expect((await runInProcess(["--root", root, "fnd", "原因", "--id", "fnd-why"])).code).toBe(0);

      const onHyp = await runInProcess([
        "--root",
        root,
        "edit",
        "hyp-one",
        "--poison-by",
        "fnd-why",
        "--poison-reason",
        "不行",
      ]);
      expect(onHyp.code).toBe(1);
      expect(onHyp.err).toContain("只用于实验");

      const onExp = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-obs",
        "--poison-by",
        "exp-obs",
        "--poison-reason",
        "不行",
      ]);
      expect(onExp.code).toBe(1);
      expect(onExp.err).toContain("结论");

      const both = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-obs",
        "--poison-clear",
        "--poison-by",
        "fnd-why",
      ]);
      expect(both.code).toBe(1);
      expect(both.err).toContain("--poison-clear");
      expect(nodeFile(root, "exp-obs")).not.toContain("evidenceStatus");
    } finally {
      cleanup();
    }
  });

  test("测量范围只划定坏测量落在哪，不改退出码，也不写成结果的范围", async () => {
    const bound = "只在 remoto32d 的原始提示";
    const { root, cleanup } = tempDir("cairn-poison-scope-");
    try {
      expect((await runInProcess(["--root", root, "init"])).code).toBe(0);
      await refute(root, "关掉 sourcemap", "exp-map", [
        "--yields",
        "new:关掉 sourcemap 没收益",
        "--scope",
        "所有解码器",
      ]);
      const finding = idByTitle(root, "关掉 sourcemap 没收益");

      const bare = await runInProcess(["--root", root, "edit", "exp-map", "--poison-scope", bound]);
      expect(bare.code).toBe(1);
      expect(bare.err).toContain("测量不可信");
      expect(nodeFile(root, "exp-map")).not.toContain("poisonScope");

      const marked = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-map",
        "--poison-by",
        finding,
        "--poison-reason",
        "计时器把空跑算进去了",
        "--poison-scope",
        bound,
      ]);
      expect(marked.code, marked.err).toBe(0);
      const file = nodeFile(root, "exp-map");
      expect(file).toContain(`poisonScope: ${bound}`);
      expect(file).toContain("scope: 所有解码器");
      expect(file).toContain("verdict: refute");
      expect(file).toContain("final: true");

      const check = await runInProcess(["--root", root, "check", "关掉 sourcemap"]);
      expect(check.code, check.out).toBe(4);
      expect(check.out).toContain("范围: 所有解码器");
      expect(check.out).toContain(`测量范围: ${bound}`);

      const byBound = await runInProcess(["--root", root, "--json", "check", "remoto32d"]);
      expect(byBound.code, byBound.out).toBe(4);
      const hit = JSON.parse(byBound.out).hits.find((item: { id: string }) => item.id === "exp-map");
      expect(hit.field).toBe("body");
      expect(hit.scope).toBe("所有解码器");
      expect(hit.poisonScope).toBe(bound);
      expect(hit.signals.poisonedEvidence.poisonScope).toBe(bound);

      await refute(root, "再用那个结论", "exp-depends", ["--assumes", finding]);
      const depends = await runInProcess(["--root", root, "check", "再用那个结论"]);
      expect(depends.code, depends.out).toBe(4);
      expect(depends.out).toContain(`测量范围: ${bound}`);

      await refute(root, "换一台计时器再试", "exp-next", ["--from", "exp-map"]);
      const next = await runInProcess(["--root", root, "check", "换一台计时器"]);
      expect(next.code, next.out).toBe(3);
      expect(next.out).not.toContain("测量范围");
      expect(next.out).not.toContain("测量不可信");

      const why = await runInProcess(["--root", root, "why", "exp-map"]);
      expect(why.code, why.err).toBe(0);
      expect(why.out).toContain(`测量范围: ${bound}`);
      expect(why.out).toContain("范围: 所有解码器");
      const whyDepends = await runInProcess(["--root", root, "why", "exp-depends"]);
      expect(whyDepends.out).toContain(`测量范围: ${bound}`);

      const frontier = await runInProcess(["--root", root, "frontier"]);
      expect(frontier.out).toContain(`测量范围: ${bound}`);
      const frontierJson = JSON.parse((await runInProcess(["--root", root, "--json", "frontier"])).out);
      const poisoned = frontierJson.poisoned.find((item: { id: string }) => item.id === "exp-map");
      expect(poisoned.poisonScope).toBe(bound);
      const child = frontierJson.poisoned.find((item: { id: string }) => item.id === "exp-next");
      expect(child).toBeUndefined();

      const out = mkdtempSync(join(tmpdir(), "cairn-poison-scope-tree-"));
      exportTree(loadTreeGraph(root), { outDir: out, projectRoot: root, directionId: null, scope: "full" });
      const treeText = readMarkdown(out);
      expect(treeText).toContain(`- 测量范围: ${bound}`);
      expect(treeText).toContain("- 范围: 所有解码器");

      const clearedScope = await runInProcess(["--root", root, "edit", "exp-map", "--poison-scope", ""]);
      expect(clearedScope.code, clearedScope.err).toBe(0);
      expect(nodeFile(root, "exp-map")).not.toContain("poisonScope");
      expect(nodeFile(root, "exp-map")).toContain("evidenceStatus: poisoned");
      const still = await runInProcess(["--root", root, "check", "关掉 sourcemap"]);
      expect(still.code, still.out).toBe(4);
      expect(still.out).not.toContain("测量范围");

      const again = await runInProcess(["--root", root, "edit", "exp-map", "--poison-scope", bound]);
      expect(again.code, again.err).toBe(0);
      const withClear = await runInProcess([
        "--root",
        root,
        "edit",
        "exp-map",
        "--poison-clear",
        "--poison-scope",
        bound,
      ]);
      expect(withClear.code).toBe(1);
      expect(nodeFile(root, "exp-map")).toContain(`poisonScope: ${bound}`);

      const cleared = await runInProcess(["--root", root, "edit", "exp-map", "--poison-clear"]);
      expect(cleared.code, cleared.err).toBe(0);
      expect(nodeFile(root, "exp-map")).not.toContain("poisonScope");
      expect(nodeFile(root, "exp-map")).not.toContain("evidenceStatus");

      const path = join(root, ".cairn", "nodes", "exp-map.md");
      writeFileSync(path, nodeFile(root, "exp-map").replace("\n---\n", "\npoisonScope: 不该出现\n---\n"));
      const doctor = await runInProcess(["--root", root, "doctor"]);
      expect(doctor.code).toBe(1);
      expect(doctor.out).toContain("poison-fields");

      const onFinding = await runInProcess(["--root", root, "edit", finding, "--poison-scope", bound]);
      expect(onFinding.code).toBe(1);
      expect(onFinding.err).toContain("只用于实验");
    } finally {
      cleanup();
    }
  });
});
