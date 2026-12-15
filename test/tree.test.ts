import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import {
  newBlocker,
  newDirection,
  newExperiment,
  newFinding,
  newHypothesis,
  serializeNode,
  type AnyNode,
} from "../src/model.ts";
import { Session } from "../src/session.ts";
import {
  TreeError,
  buildTreePlan,
  exportTree,
  firstSentence,
  frontmatterField,
  isPlanDirection,
  RECENT_FINISHED_EXPERIMENTS,
  loadTreeGraph,
  PAPER_PARAGRAPH_PLACEHOLDER,
  sanitizeName,
  setPlanMarker,
  type TreeEntry,
} from "../src/tree.ts";
import { tempDir } from "./helpers.ts";

const TREE_CLI = join(import.meta.dir, "../src/tree-cli.ts");
const FIXED_DATE = "2026-12-14";

function buildFixture(): { root: string; cleanup: () => void; graph: Session["graph"] } {
  const tmp = tempDir("cairn-tree-test-");
  const nodes: AnyNode[] = [];

  const dirMain = newDirection("dir-main", "主线方向");
  dirMain.goal = "把构建压到 5 分钟以内。后续说明不进 metric";
  dirMain.date = "2026-12-01";
  const dirPaused = newDirection("dir-paused", "暂停方向");
  dirPaused.goal = "暂停目标";
  dirPaused.status = "paused";
  dirPaused.date = "2026-12-01";
  const dirDead = newDirection("dir-dead", "死方向");
  dirDead.goal = "死目标";
  dirDead.status = "dead";
  dirDead.hits = ["blk-cross"];
  dirDead.date = "2026-12-01";
  const dirDone = newDirection("dir-done", "完成方向");
  dirDone.goal = "完成目标";
  dirDone.status = "done";
  dirDone.date = "2026-12-01";
  const dirDup = newDirection("dir-dup", "主线方向");
  dirDup.goal = "同名目标";
  dirDup.date = "2026-12-01";
  nodes.push(dirMain, dirPaused, dirDead, dirDone, dirDup);

  const hyp = (id: string, title: string, direction: string[], date = "2026-12-01") => {
    const node = newHypothesis(id, title);
    node.direction = direction;
    node.date = date;
    nodes.push(node);
    return node;
  };
  hyp("hyp-supported", "假设-已支持", ["dir-main"]);
  hyp("hyp-refuted", "假设-已证伪", ["dir-main"]);
  hyp("hyp-mixed", "假设-混合", ["dir-main"]);
  hyp("hyp-open", "假设-进行中", ["dir-main"]);
  hyp("hyp-multidir", "假设-跨方向", ["dir-paused", "dir-main"]);
  hyp("hyp-nodir", "假设-无方向", []);
  hyp("hyp-dup-a", "重复假设", ["dir-main"]);
  hyp("hyp-dup-b", "重复假设", ["dir-main"]);

  const exp = (
    id: string,
    title: string,
    patch: Partial<ReturnType<typeof newExperiment>>,
  ) => {
    const node = newExperiment(id, title);
    Object.assign(node, patch);
    if (!node.date) node.date = "2026-12-02";
    nodes.push(node);
    return node;
  };
  exp("exp-hyp-supported", "支持实验", {
    direction: ["dir-main"], hypothesis: ["hyp-supported"], verdict: "support", final: true,
    method: "连续跑 5 次", result: "2.8 分钟", evidence: ["runs://supported.json"],
    yields: ["fnd-out"], hits: ["blk-resolved"], date: "2026-12-02",
  });
  exp("exp-refuted-early", "早期定案否定", {
    direction: ["dir-main"], hypothesis: ["hyp-refuted"], verdict: "refute", final: true,
    conditions: ["runner=small"], result: "命中率 18%。细节不进 reason", evidence: ["runs://early.json"],
    date: "2026-12-03",
  });
  exp("exp-refuted-late", "晚期定案否定", {
    direction: ["dir-main"], hypothesis: ["hyp-refuted"], verdict: "refute", final: true,
    conditions: ["runner=big"], result: "更晚的否定", evidence: ["runs://late.json"], date: "2026-12-10",
  });
  exp("exp-mixed-support", "混合-支持", {
    direction: ["dir-main"], hypothesis: ["hyp-mixed"], verdict: "support", final: true, result: "有效",
  });
  exp("exp-mixed-refute", "混合-否定", {
    direction: ["dir-main"], hypothesis: ["hyp-mixed"], verdict: "refute", final: true,
    conditions: ["jobs=8"], result: "混合否定结果。细节", evidence: ["runs://mixed.json"],
  });
  exp("exp-open-main", "进行中实验", {
    direction: ["dir-main"], hypothesis: ["hyp-open"], verdict: "open",
  });
  exp("exp-inconclusive", "不确定实验", {
    direction: ["dir-main"], hypothesis: ["hyp-open"], verdict: "inconclusive", result: "样本不足",
    hits: ["blk-dubious"],
  });
  exp("exp-untriaged", "未判读实验", {
    direction: ["dir-main"], hypothesis: ["hyp-open"], verdict: "untriaged",
  });
  exp("exp-refute-nonfinal", "非定案否定", {
    direction: ["dir-main"], hypothesis: ["hyp-open"], verdict: "refute", final: false, result: "倾向否定",
  });
  exp("exp-under-multidir", "跨方向假设下实验", {
    direction: ["dir-main"], hypothesis: ["hyp-multidir"], verdict: "open",
  });
  exp("exp-under-nodir-hyp", "无方向假设下实验", {
    direction: ["dir-main"], hypothesis: ["hyp-nodir"], verdict: "open",
  });
  exp("exp-dup-a1", "重复假设子实验甲", {
    direction: ["dir-main"], hypothesis: ["hyp-dup-a"], verdict: "open",
  });
  exp("exp-dup-b1", "重复假设子实验乙", {
    direction: ["dir-main"], hypothesis: ["hyp-dup-b"], verdict: "open",
  });
  exp("exp-nohyp", "未挂假设实验", { direction: ["dir-main"], verdict: "support" });
  exp("exp-missinghyp", "假设缺失实验", {
    direction: ["dir-main"], hypothesis: ["hyp-not-exist"], verdict: "open",
  });
  exp("exp-multihyp", "多假设实验", {
    direction: ["dir-main"], hypothesis: ["hyp-open", "hyp-supported"], verdict: "open",
  });
  exp("exp-multidir", "多方向实验", { direction: ["dir-paused", "dir-main"], verdict: "open" });
  exp("exp-nodir", "无方向实验", { verdict: "open", assumes: ["fnd-premise"] });
  exp("exp-blocked", "被卡实验", {
    direction: ["dir-main"], hypothesis: ["hyp-open"], verdict: "blocked", hits: ["blk-open"],
    result: "被配额挡住",
  });
  exp("exp-crossblocked", "跨方向卡点实验", {
    direction: ["dir-main"], hypothesis: ["hyp-supported"], verdict: "blocked", hits: ["blk-cross"],
  });

  const blk = (
    id: string,
    title: string,
    patch: Partial<ReturnType<typeof newBlocker>>,
  ) => {
    const node = newBlocker(id, title);
    Object.assign(node, patch);
    node.date = "2026-12-02";
    nodes.push(node);
    return node;
  };
  blk("blk-open", "配额上限卡点", { type: "resource", status: "open" });
  blk("blk-cross", "跨方向卡点", { type: "environment", status: "open" });
  blk("blk-resolved", "已解卡点", { type: "tooling", status: "resolved", resolvedBy: ["fnd-fix"] });
  blk("blk-dubious", "解药失效卡点", { type: "knowledge", status: "resolved", resolvedBy: ["fnd-old"] });
  blk("blk-orphan", "孤儿卡点", { type: "unknown", status: "open" });

  const fnd = (id: string, title: string, patch: Partial<ReturnType<typeof newFinding>>) => {
    const node = newFinding(id, title);
    Object.assign(node, patch);
    node.date = "2026-12-02";
    nodes.push(node);
    return node;
  };
  fnd("fnd-out", "产出结论一", {});
  fnd("fnd-premise", "前提结论", {});
  fnd("fnd-fix", "解药结论", { evidence: ["tickets://fix-1"] });
  fnd("fnd-old", "旧解药结论", {});
  fnd("fnd-new", "新结论", { supersedes: ["fnd-old"] });

  const nodesDir = join(tmp.root, ".cairn", "nodes");
  mkdirSync(nodesDir, { recursive: true });
  writeFileSync(
    join(tmp.root, ".cairn", "config.json"),
    `${JSON.stringify({ version: 1, name: "tree-test", conditions: { runner: "small" } }, null, 2)}\n`,
  );
  for (const node of nodes) writeFileSync(join(nodesDir, `${node.id}.md`), serializeNode(node));
  const session = new Session(tmp.root);
  return { root: tmp.root, cleanup: tmp.cleanup, graph: session.graph };
}

function entryById(entries: TreeEntry[], id: string): TreeEntry {
  const entry = entries.find((candidate) => candidate.cairnId === id);
  if (!entry) throw new Error(`入口缺失: ${id}`);
  return entry;
}

function walkFiles(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (current: string) => {
    for (const item of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, item.name);
      if (item.isDirectory()) walk(full);
      else if (item.isFile()) out.set(relative(dir, full).split("\\").join("/"), readFileSync(full, "utf8"));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

function exportFixture(): { fixture: ReturnType<typeof buildFixture>; out: string; files: Map<string, string>; byCairn: Map<string, { rel: string; text: string }> } {
  const fixture = buildFixture();
  const out = join(fixture.root, "out");
  exportTree(fixture.graph, { outDir: out, projectRoot: fixture.root, date: FIXED_DATE });
  const files = walkFiles(out);
  const byCairn = new Map<string, { rel: string; text: string }>();
  for (const [rel, text] of files) {
    if (!rel.endsWith(".md")) continue;
    const id = frontmatterField(text, "cairn_id");
    if (id) byCairn.set(id, { rel, text });
  }
  return { fixture, out, files, byCairn };
}

function runTreeCli(args: string[]): { code: number; out: string; err: string } {
  const proc = Bun.spawnSync({
    cmd: [process.execPath, TREE_CLI, ...args],
    env: { ...process.env, NO_COLOR: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: proc.exitCode ?? -1, out: proc.stdout.toString(), err: proc.stderr.toString() };
}

describe("tree: sanitize 与状态/类型映射", () => {
  test("sanitizeName 与插件正则一致", () => {
    expect(sanitizeName('a/b:c*d?e"f<g>h|i#j^k[l]m\\n')).toBe("a b c d e f g h i j k l m n");
    expect(sanitizeName("  多  空格\t合并  ")).toBe("多 空格 合并");
    expect(firstSentence("第一句。第二句")).toBe("第一句。");
    expect(firstSentence("No period here")).toBe("No period here");
  });

  test("direction / hypothesis / experiment / blocker 状态映射表", () => {
    const fixture = buildFixture();
    try {
      const plan = buildTreePlan(fixture.graph);
      const by = (id: string) => entryById(plan.entries, id);

      expect(by("dir-main")).toMatchObject({ thesisType: "motivation", status: "main" });
      expect(by("dir-paused").status).toBe("exploring");
      expect(by("dir-done").status).toBe("validated");
      expect(by("dir-dead")).toMatchObject({ status: "abandoned" });
      expect(by("dir-dead").reason).toContain("撞卡点");
      expect(by("dir-dead").reason).toContain("跨方向卡点");

      expect(by("hyp-supported")).toMatchObject({ thesisType: "method", status: "validated" });
      expect(by("hyp-supported").statusDate).toBe("2026-12-02");
      expect(by("hyp-refuted")).toMatchObject({ status: "abandoned" });
      expect(by("hyp-refuted").reason).toContain("runner=small");
      expect(by("hyp-refuted").reason).toContain("命中率 18%。");
      expect(by("hyp-refuted").reason).not.toContain("更晚的否定");
      expect(by("hyp-mixed").status).toBe("main");
      expect(by("hyp-open").status).toBe("exploring");

      expect(by("exp-hyp-supported")).toMatchObject({ thesisType: "experiment", status: "validated" });
      expect(by("exp-hyp-supported").fields.verdict).toBe("supports");
      expect(by("exp-refuted-early")).toMatchObject({ status: "abandoned" });
      expect(by("exp-refuted-early").reason).toContain("runner=small");
      expect(by("exp-refuted-early").reason).toContain("命中率 18%。");
      expect(by("exp-refuted-early").fields.verdict).toBe("refutes");
      expect(by("exp-refute-nonfinal")).toMatchObject({ status: "exploring" });
      expect(by("exp-refute-nonfinal").fields.verdict).toBe("refutes");
      expect(by("exp-inconclusive")).toMatchObject({ status: "exploring" });
      expect(by("exp-inconclusive").fields.verdict).toBe("inconclusive");
      expect(by("exp-untriaged")).toMatchObject({ status: "exploring" });
      expect(by("exp-untriaged").fields.verdict).toBe("");
      expect(by("exp-open-main").status).toBe("main");
      expect(by("exp-blocked")).toMatchObject({ status: "exploring" });
      expect(by("exp-blocked").next).toBe("解卡点: 配额上限卡点");

      expect(by("blk-resolved")).toMatchObject({ thesisType: "constraint", status: "validated" });
      expect(by("blk-open")).toMatchObject({ thesisType: "constraint", status: "exploring" });
      expect(by("blk-dubious")).toMatchObject({ thesisType: "constraint", status: "exploring" });

      const objective = by("synthetic:objective:dir-main");
      expect(objective.thesisType).toBe("objective");
      expect(objective.fields).toMatchObject({
        metric: "把构建压到 5 分钟以内。",
        direction: "",
        baseline: "",
      });
    } finally {
      fixture.cleanup();
    }
  });

  test("单亲不变量：真实节点至多出现一次，finding 不进树，孤儿卡点排除", () => {
    const { fixture, byCairn } = exportFixture();
    try {
      const realIds = [...byCairn.keys()].filter((id) => !id.startsWith("synthetic:"));
      expect(new Set(realIds).size).toBe(realIds.length);
      expect(realIds).toHaveLength(37);
      expect(byCairn.has("blk-orphan")).toBe(false);
      for (const findingId of ["fnd-out", "fnd-premise", "fnd-fix", "fnd-old", "fnd-new"]) {
        expect(byCairn.has(findingId)).toBe(false);
      }
    } finally {
      fixture.cleanup();
    }
  });

  test("未挂假设桶、多方向主父、跨方向卡点归属", () => {
    const fixture = buildFixture();
    try {
      const plan = buildTreePlan(fixture.graph);
      const by = (id: string) => entryById(plan.entries, id);

      const bucketMain = by("synthetic:bucket:dir-main");
      expect(bucketMain).toMatchObject({ thesisType: "method", title: "未挂假设的实验" });
      expect(bucketMain.parentCairnId).toBe("synthetic:objective:dir-main");
      expect(by("exp-nohyp").parentCairnId).toBe(bucketMain.cairnId);
      expect(by("exp-missinghyp").parentCairnId).toBe(bucketMain.cairnId);
      expect(plan.projects.find((p) => p.directionId === "dir-main")?.bucketExperiments).toBe(2);

      expect(by("exp-multidir").projectKey).toBe("dir-paused");
      expect(by("exp-multidir").parentCairnId).toBe("synthetic:bucket:dir-paused");
      expect(by("hyp-multidir").projectKey).toBe("dir-paused");
      expect(by("exp-under-multidir").projectKey).toBe("dir-paused");
      expect(by("exp-multihyp").parentCairnId).toBe("hyp-open");
      // 跨方向卡点排序后第一个方向: dir-dead < dir-main
      expect(by("blk-cross").projectKey).toBe("dir-dead");
      expect(plan.entries.filter((e) => e.cairnId === "blk-cross")).toHaveLength(1);

      expect(plan.orphans.experimentsWithoutDirection).toBe(1);
      expect(plan.orphans.hypothesesWithoutDirection).toBe(1);
      expect(plan.orphans.blockersNotPlaced).toBe(1);
      expect(plan.unowned).toMatchObject({ projectCreated: true, experiments: 2, hypotheses: 1 });
      expect(by("exp-nodir").projectKey).toBe("__unowned__");
      expect(by("exp-under-nodir-hyp").projectKey).toBe("__unowned__");
    } finally {
      fixture.cleanup();
    }
  });
});

describe("tree: 输出文件", () => {
  test("必填字段填充、parent 与文件名一致、文件头注释不破坏 frontmatter", () => {
    const { fixture, byCairn } = exportFixture();
    try {
      const dirMain = byCairn.get("dir-main")!;
      expect(dirMain.text.startsWith("---\n")).toBe(true);
      expect(dirMain.text).toContain("<!-- GENERATED by cairn-tree · ca. 2026-12-14 · 请勿手改，重新运行生成 -->");
      expect(frontmatterField(dirMain.text, "type")).toBe("motivation");
      expect(frontmatterField(dirMain.text, "problem")).toBe("把构建压到 5 分钟以内。后续说明不进 metric");
      expect(frontmatterField(dirMain.text, "parent")).toBeNull();

      const exp = byCairn.get("exp-hyp-supported")!;
      expect(frontmatterField(exp.text, "type")).toBe("experiment");
      expect(frontmatterField(exp.text, "setup")).toBe("连续跑 5 次");
      expect(frontmatterField(exp.text, "result")).toBe("2.8 分钟");
      expect(frontmatterField(exp.text, "verdict")).toBe("supports");
      expect(frontmatterField(exp.text, "status_date")).toBe("2026-12-02");
      expect(exp.text).toContain("## Paper paragraph");
      expect(exp.text).toContain("2.8 分钟");
      expect(exp.text).toContain("## 产出结论/前提");
      expect(exp.text).toContain("fnd-out");

      const hyp = byCairn.get("hyp-supported")!;
      expect(frontmatterField(hyp.text, "idea")).toBe("假设-已支持");

      const objective = byCairn.get("synthetic:objective:dir-main")!;
      expect(frontmatterField(objective.text, "metric")).toBe("把构建压到 5 分钟以内。");
      expect(frontmatterField(objective.text, "direction")).toBe("");
      expect(frontmatterField(objective.text, "baseline")).toBe("");

      const blocker = byCairn.get("blk-open")!;
      expect(blocker.text).toContain("items:");
      expect(blocker.text).toContain("配额上限卡点");

      const dubious = byCairn.get("blk-dubious")!;
      expect(dubious.text).toContain("解药失效");

      // parent wikilink 指向真实存在的文件 basename（同项目内）
      const basenames = new Set([...byCairn.values()].map(({ rel }) => rel.split("/").at(-1)!.replace(/\.md$/, "")));
      expect(basenames.size).toBe(byCairn.size);
      for (const { text } of byCairn.values()) {
        const parent = frontmatterField(text, "parent");
        if (parent) {
          const match = /^\[\[(.+)\]\]$/.exec(parent);
          expect(match).not.toBeNull();
          expect(basenames.has(match![1]!)).toBe(true);
        }
      }
    } finally {
      fixture.cleanup();
    }
  });

  test("Paper paragraph：实验用 result，方向用 goal 第一段，其余用已有标题或首句，缺文字写待补", () => {
    const { fixture, byCairn } = exportFixture();
    try {
      const draftOf = (text: string): string => {
        const lines = text.replace(/^---\n[\s\S]*?\n---\n?/, "").split("\n");
        let level = 0;
        const out: string[] = [];
        for (const line of lines) {
          const heading = /^(#{1,6})\s+(.*?)\s*$/.exec(line);
          if (!level) {
            if (heading && (heading[2] === "Paper paragraph" || heading[2] === "論文段落")) level = heading[1]!.length;
            continue;
          }
          if (heading && heading[1]!.length <= level) break;
          out.push(line);
        }
        return out.join("\n").trim();
      };

      const supported = byCairn.get("exp-hyp-supported")!;
      expect(supported.text).toContain("## Paper paragraph");
      expect(draftOf(supported.text)).toBe("2.8 分钟");
      expect(draftOf(supported.text)).not.toContain("连续跑 5 次");

      const open = byCairn.get("exp-open-main")!;
      expect(open.text).toContain("## Paper paragraph");
      expect(draftOf(open.text)).toBe(PAPER_PARAGRAPH_PLACEHOLDER);

      const motivation = byCairn.get("dir-main")!;
      expect(draftOf(motivation.text)).toBe("把构建压到 5 分钟以内。后续说明不进 metric");

      const method = byCairn.get("hyp-supported")!;
      expect(draftOf(method.text)).toBe("假设-已支持");
      expect(frontmatterField(method.text, "hypothesis")).toBe("");

      const objective = byCairn.get("synthetic:objective:dir-main")!;
      expect(draftOf(objective.text)).toBe("主线方向 · 目标");
      expect(frontmatterField(objective.text, "direction")).toBe("");
      expect(objective.text).not.toMatch(/higher|lower/);

      const bucket = [...byCairn.values()].find((file) => frontmatterField(file.text, "cairn_id")?.startsWith("synthetic:bucket:"));
      expect(bucket).toBeDefined();
      expect(draftOf(bucket!.text)).toBe("未挂假设的实验");

      const blocker = byCairn.get("blk-open")!;
      expect(draftOf(blocker.text)).toBe("配额上限卡点");

      const unowned = byCairn.get("synthetic:unowned")!;
      expect(draftOf(unowned.text)).toBe(PAPER_PARAGRAPH_PLACEHOLDER);
      const unownedObjective = byCairn.get("synthetic:objective:__unowned__")!;
      expect(draftOf(unownedObjective.text)).toBe("未归属方向 · 目标");
    } finally {
      fixture.cleanup();
    }
  });

  test("方向根笔记正文有一行 Scope，其它类型没有", () => {
    const { fixture, byCairn } = exportFixture();
    try {
      const scopeLine = "- Scope: 本帧只含这一方向；卡点不是目标的父；结论不进树。";

      for (const id of ["dir-main", "dir-paused", "dir-dead", "dir-done", "dir-dup"]) {
        const text = byCairn.get(id)!.text;
        const paper = text.indexOf("\n## Paper paragraph\n");
        const head = paper < 0 ? text : text.slice(0, paper);
        expect(frontmatterField(text, "type")).toBe("motivation");
        expect(head.split(scopeLine)).toHaveLength(2);
        expect(head).toContain("本帧只含这一方向");
        expect(head).toContain("卡点不是目标的父");
        expect(head).toContain("结论不进树");
      }

      for (const { text } of byCairn.values()) {
        const type = frontmatterField(text, "type");
        const id = frontmatterField(text, "cairn_id") ?? "";
        if (type === "motivation" && !id.startsWith("synthetic:")) continue;
        expect(text).not.toContain(scopeLine);
      }
    } finally {
      fixture.cleanup();
    }
  });

  test("实验笔记有证据指针才写 ## References，每行一个；没有就不写这一节", () => {
    const { fixture, byCairn } = exportFixture();
    try {
      const section = (text: string): string[] | null => {
        const lines = text.split("\n");
        const start = lines.indexOf("## References");
        if (start < 0) return null;
        const body: string[] = [];
        for (const line of lines.slice(start + 1)) {
          if (line.startsWith("## ")) break;
          if (line.trim() !== "") body.push(line);
        }
        return body;
      };

      const withEvidence = byCairn.get("exp-hyp-supported")!.text;
      expect(section(withEvidence)).toEqual(["runs://supported.json"]);
      expect(withEvidence).toContain("sources:\n  - runs://supported.json");
      expect(withEvidence).not.toMatch(/已知|新文献|新资料/);
      expect(frontmatterField(withEvidence, "references")).toBeNull();

      const withCommit = byCairn.get("exp-refuted-early")!.text;
      expect(section(withCommit)).toEqual(["runs://early.json"]);

      const without = byCairn.get("exp-open-main")!.text;
      expect(section(without)).toBeNull();
      expect(without).not.toContain("## References");
      expect(without).toContain("sources: []");
    } finally {
      fixture.cleanup();
    }
  });

  test("References 只给项目根下不存在的相对路径加（缺失）", () => {
    const fixture = buildFixture();
    try {
      const present = join(fixture.root, "notes", "present.md");
      mkdirSync(join(fixture.root, "notes"), { recursive: true });
      writeFileSync(present, "here\n");
      const nodePath = join(fixture.root, ".cairn", "nodes", "exp-open-main.md");
      const evidence = [
        "notes/present.md",
        "notes/present.md:12",
        "notes/gone.md",
        "notes/gone.md:4-9",
        "runs://supported.json",
        "commit:abcdef1",
        "tickets://fix-1",
        "notes:missing.md",
        "/tmp/cairn-missing-ref-absolute.md",
      ];
      writeFileSync(
        nodePath,
        readFileSync(nodePath, "utf8").replace(
          "\nverdict: open\n",
          `\nverdict: open\nevidence:\n${evidence.map((item) => `  - ${item}\n`).join("")}`,
        ),
      );

      const out = join(fixture.root, "out-missing-ref");
      exportTree(loadTreeGraph(fixture.root), { outDir: out, projectRoot: fixture.root, date: FIXED_DATE });
      const note = [...walkFiles(out).values()].find((text) => frontmatterField(text, "cairn_id") === "exp-open-main");
      expect(note).toBeDefined();
      const lines = note!.split("\n");
      const start = lines.indexOf("## References");
      const body: string[] = [];
      for (const line of lines.slice(start + 1)) {
        if (line.startsWith("## ")) break;
        if (line.trim() !== "") body.push(line);
      }
      expect(body).toEqual([
        "notes/present.md",
        "notes/present.md:12",
        "notes/gone.md（缺失）",
        "notes/gone.md:4-9（缺失）",
        "runs://supported.json",
        "commit:abcdef1",
        "tickets://fix-1",
        "notes:missing.md",
        "/tmp/cairn-missing-ref-absolute.md",
      ]);
      const sourcesBlock = note!.slice(note!.indexOf("sources:"), note!.indexOf("setup:"));
      expect(sourcesBlock).toContain("  - notes/present.md\n");
      expect(sourcesBlock).toContain("  - notes/gone.md\n");
      expect(sourcesBlock).not.toContain("（缺失）");
    } finally {
      fixture.cleanup();
    }
  });

  test("实验有 bead 字段才在正文写对应任务；没有就不加，也不写进 evidence", () => {
    const fixture = buildFixture();
    try {
      const nodesDir = join(fixture.root, ".cairn", "nodes");
      const withBead = join(nodesDir, "exp-open-main.md");
      const text = readFileSync(withBead, "utf8").replace(
        "\nverdict: open\n",
        "\nverdict: open\nbead: bd-a3f8.1\n",
      );
      writeFileSync(withBead, text);
      const badBead = join(nodesDir, "exp-untriaged.md");
      writeFileSync(
        badBead,
        readFileSync(badBead, "utf8").replace("\nverdict: untriaged\n", "\nverdict: untriaged\nbead: not-a-bead\n"),
      );
      const listBead = join(nodesDir, "exp-inconclusive.md");
      writeFileSync(
        listBead,
        readFileSync(listBead, "utf8").replace(
          "\nverdict: inconclusive\n",
          "\nverdict: inconclusive\nbead:\n  - bd-list\n",
        ),
      );

      const out = join(fixture.root, "out-bead");
      exportTree(loadTreeGraph(fixture.root), { outDir: out, projectRoot: fixture.root, date: FIXED_DATE });
      const files = walkFiles(out);
      const byCairn = new Map<string, string>();
      for (const [, note] of files) {
        if (!note.startsWith("---")) continue;
        const id = frontmatterField(note, "cairn_id");
        if (id) byCairn.set(id, note);
      }

      const open = byCairn.get("exp-open-main")!;
      expect(open).toContain("- 对应任务: bd-a3f8.1");
      expect(open.indexOf("- 对应任务: bd-a3f8.1")).toBeLessThan(open.indexOf("- method:"));
      expect(open).not.toContain("sources:\n  - bd-a3f8.1");
      expect(frontmatterField(open, "bead")).toBeNull();

      const plain = byCairn.get("exp-hyp-supported")!;
      expect(plain).not.toContain("对应任务");
      expect(byCairn.get("exp-untriaged")).not.toContain("对应任务");
      expect(byCairn.get("exp-inconclusive")).not.toContain("对应任务");
      expect(byCairn.get("dir-main")).not.toContain("对应任务");
    } finally {
      fixture.cleanup();
    }
  });

  test("重名标题：全局唯一 basename，后缀 cairn id，子节点 parent 指向实际文件", () => {
    const { fixture, byCairn } = exportFixture();
    try {
      const a = byCairn.get("hyp-dup-a")!;
      const b = byCairn.get("hyp-dup-b")!;
      const aBase = a.rel.split("/").at(-1)!.replace(/\.md$/, "");
      const bBase = b.rel.split("/").at(-1)!.replace(/\.md$/, "");
      expect(aBase).toBe("重复假设");
      expect(bBase).toBe("重复假设 hyp-dup-b");
      expect(frontmatterField(byCairn.get("exp-dup-b1")!.text, "parent")).toBe(`[[${bBase}]]`);
      // 同名方向 motivation 也不撞名
      const dirBasenames = [byCairn.get("dir-main")!.rel, byCairn.get("dir-dup")!.rel];
      expect(new Set(dirBasenames).size).toBe(2);
    } finally {
      fixture.cleanup();
    }
  });

  test("幂等重生成：除 manifest 时间戳外内容不变", () => {
    const fixture = buildFixture();
    try {
      const out = join(fixture.root, "out");
      exportTree(fixture.graph, { outDir: out, projectRoot: fixture.root, date: FIXED_DATE });
      const first = walkFiles(out);
      const manifest1 = JSON.parse(first.get(".cairn-tree-manifest.json")!) as {
        files: unknown[];
      };
      exportTree(fixture.graph, { outDir: out, projectRoot: fixture.root, date: FIXED_DATE });
      const second = walkFiles(out);
      const manifest2 = JSON.parse(second.get(".cairn-tree-manifest.json")!) as {
        files: unknown[];
      };
      expect(manifest2.files).toEqual(manifest1.files);
      first.delete(".cairn-tree-manifest.json");
      second.delete(".cairn-tree-manifest.json");
      expect(second).toEqual(first);
    } finally {
      fixture.cleanup();
    }
  });

  test("人工 next 保留（含清空），重复生成不覆盖", () => {
    const fixture = buildFixture();
    try {
      const out = join(fixture.root, "out");
      exportTree(fixture.graph, { outDir: out, projectRoot: fixture.root, date: FIXED_DATE });
      const blockedRel = walkFiles(out);
      const findRel = (id: string) => {
        for (const [rel, text] of blockedRel) {
          if (rel.endsWith(".md") && frontmatterField(text, "cairn_id") === id) return rel;
        }
        throw new Error(`找不到 ${id}`);
      };
      const editNext = (id: string, value: string) => {
        const rel = findRel(id);
        const path = join(out, rel);
        const text = readFileSync(path, "utf8").replace(/^next:.*$/m, `next: ${value}`);
        writeFileSync(path, text);
      };
      editNext("exp-blocked", '"去申请配额"');
      editNext("exp-crossblocked", '""');
      editNext("exp-open-main", '"重跑一遍"');

      const summary = exportTree(fixture.graph, {
        outDir: out,
        projectRoot: fixture.root,
        date: FIXED_DATE,
      });
      expect(summary.preservedNext).toBe(3);
      const after = walkFiles(out);
      const byId = (id: string) => {
        for (const [rel, text] of after) {
          if (frontmatterField(text, "cairn_id") === id) return text;
        }
        throw new Error(`找不到 ${id}`);
      };
      expect(frontmatterField(byId("exp-blocked"), "next")).toBe("去申请配额");
      expect(frontmatterField(byId("exp-crossblocked"), "next")).toBe("");
      expect(frontmatterField(byId("exp-open-main"), "next")).toBe("重跑一遍");
    } finally {
      fixture.cleanup();
    }
  });

  test("manifest 覆盖保护：无清单非空拒绝、有清单保用户文件并删过期生成文件、坏清单拒绝", () => {
    const fixture = buildFixture();
    try {
      const guarded = join(fixture.root, "guarded");
      mkdirSync(guarded, { recursive: true });
      writeFileSync(join(guarded, "keep.txt"), "user\n");
      expect(() =>
        exportTree(fixture.graph, { outDir: guarded, projectRoot: fixture.root, date: FIXED_DATE }),
      ).toThrow(/拒绝写入/);
      expect(readFileSync(join(guarded, "keep.txt"), "utf8")).toBe("user\n");

      const out = join(fixture.root, "out");
      exportTree(fixture.graph, { outDir: out, projectRoot: fixture.root, date: FIXED_DATE });
      writeFileSync(join(out, "我的笔记.md"), "# mine\n");
      const summary = exportTree(fixture.graph, {
        outDir: out,
        projectRoot: fixture.root,
        directionId: "dir-main",
        date: FIXED_DATE,
      });
      expect(summary.projects).toHaveLength(1);
      expect(summary.projects[0]!.directionId).toBe("dir-main");
      expect(summary.deletedStale).toBeGreaterThan(0);
      expect(existsSync(join(out, "我的笔记.md"))).toBe(true);
      const after = walkFiles(out);
      for (const rel of after.keys()) {
        if (rel.endsWith(".md") && rel !== "我的笔记.md") expect(rel.startsWith("主线方向")).toBe(true);
      }

      writeFileSync(join(out, ".cairn-tree-manifest.json"), "{bad json\n");
      expect(() =>
        exportTree(fixture.graph, { outDir: out, projectRoot: fixture.root, date: FIXED_DATE }),
      ).toThrow(/manifest 损坏/);
    } finally {
      fixture.cleanup();
    }
  });

  test("--out 指向 .cairn 内时拒绝", () => {
    const fixture = buildFixture();
    try {
      expect(() =>
        exportTree(fixture.graph, {
          outDir: join(fixture.root, ".cairn", "tree"),
          projectRoot: fixture.root,
          date: FIXED_DATE,
        }),
      ).toThrow(/\.cairn/);
    } finally {
      fixture.cleanup();
    }
  });
});

describe("tree: 独立 loader（脱离 cairn 底层依赖）", () => {
  test("loadTreeGraph 与 Session 图的投影结果一致；tree 源码不再 import cairn 内部模块", () => {
    const fixture = buildFixture();
    try {
      const loaded = loadTreeGraph(fixture.root);
      for (const scope of ["full", "progress"] as const) {
        const fromSession = buildTreePlan(fixture.graph, { scope });
        const fromLoader = buildTreePlan(loaded, { scope });
        const summarize = (plan: ReturnType<typeof buildTreePlan>) =>
          plan.entries.map((entry) => ({
            cairnId: entry.cairnId,
            thesisType: entry.thesisType,
            status: entry.status,
            parentCairnId: entry.parentCairnId,
            relPath: entry.relPath,
          }));
        expect(summarize(fromLoader)).toEqual(summarize(fromSession));
        expect(fromLoader.projects).toEqual(fromSession.projects);
        expect(fromLoader.filtered).toEqual(fromSession.filtered);
      }
      expect(loaded.hypothesisStatus("hyp-supported")).toBe(fixture.graph.hypothesisStatus("hyp-supported"));
      expect(loaded.blockerState("blk-dubious").effective).toBe("dubious");
      expect(loaded.findExact("dir-main").map((node) => node.id)).toEqual(["dir-main"]);
      expect(loaded.findExact("不存在方向XYZ")).toEqual([]);
    } finally {
      fixture.cleanup();
    }

    const treeSource = readFileSync(join(import.meta.dir, "../src/tree.ts"), "utf8");
    const cliSource = readFileSync(join(import.meta.dir, "../src/tree-cli.ts"), "utf8");
    for (const source of [treeSource, cliSource]) {
      expect(source).not.toMatch(/from\s+["']\.\/(session|store|graph|model|args|errors|version|commands)\//);
      expect(source).not.toMatch(/from\s+["']\.\.\//);
    }
    expect(cliSource).toContain('from "./tree.ts"');
    expect(cliSource).not.toContain("new Session");
    expect(cliSource).not.toContain("cmdCreate");
  });
});

describe("tree: 进度视图", () => {
  test("progress scope 只含 active 方向，未收尾全留并额外保留每方向最近 5 条已收尾实验；full 保留全量", () => {
    const fixture = buildFixture();
    try {
      const full = buildTreePlan(fixture.graph);
      expect(full.scope).toBe("full");
      expect(full.filtered).toEqual({ directions: 0, hypotheses: 0, experiments: 0, blockers: 0, findings: 5 });

      const progress = buildTreePlan(fixture.graph, { scope: "progress" });
      expect(progress.scope).toBe("progress");
      expect(progress.projects.map((project) => project.directionId)).toEqual(["dir-dup", "dir-main"]);
      const ids = new Set(progress.entries.map((entry) => entry.cairnId));
      // 非 active 方向与未归属项目不进进度视图
      expect(ids.has("dir-paused")).toBe(false);
      expect(ids.has("dir-dead")).toBe(false);
      expect(ids.has("dir-done")).toBe(false);
      expect(ids.has("synthetic:unowned")).toBe(false);
      // 未收尾实验全部保留；已收尾实验只额外留该方向日期最新的 5 条（同日按 id 倒序）
      expect(ids.has("exp-multidir")).toBe(false);
      expect(ids.has("exp-nodir")).toBe(false);
      expect(ids.has("blk-resolved")).toBe(false);
      expect(ids.has("exp-open-main")).toBe(true);
      expect(ids.has("exp-inconclusive")).toBe(true);
      expect(ids.has("exp-blocked")).toBe(true);
      expect(ids.has("blk-open")).toBe(true);
      expect(ids.has("blk-dubious")).toBe(true);
      const keptFinished = progress.entries
        .filter(
          (entry) =>
            entry.projectKey === "dir-main" &&
            entry.node?.kind === "experiment" &&
            (entry.status === "validated" || entry.status === "abandoned"),
        )
        .map((entry) => entry.cairnId)
        .sort();
      expect(keptFinished).toEqual(
        [
          "exp-mixed-refute",
          "exp-mixed-support",
          "exp-nohyp",
          "exp-refuted-early",
          "exp-refuted-late",
        ].sort(),
      );
      expect(ids.has("exp-hyp-supported")).toBe(false);
      expect(entryById(progress.entries, "exp-nohyp").parentCairnId).toBe("synthetic:bucket:dir-main");
      // 仍有未收尾实验、或名下有被保留的已收尾实验时，假设作为父节点留下
      expect(ids.has("hyp-supported")).toBe(true);
      expect(ids.has("hyp-refuted")).toBe(true);
      expect(ids.has("exp-crossblocked")).toBe(true);
      // 单亲不变量仍成立
      const realIds = progress.entries.filter((entry) => !entry.synthetic).map((entry) => entry.cairnId);
      expect(new Set(realIds).size).toBe(realIds.length);
      // 每项条目都有父（除 motivation）且父在本计划内
      for (const entry of progress.entries) {
        if (entry.thesisType === "motivation") continue;
        expect(entry.parentCairnId).not.toBeNull();
        expect(ids.has(entry.parentCairnId!)).toBe(true);
      }
      expect(progress.filtered).toEqual({
        directions: fixture.graph.directions().length - progress.projects.filter((p) => p.directionId).length,
        hypotheses: fixture.graph.hypotheses().length - progress.entries.filter((e) => !e.synthetic && e.node?.kind === "hypothesis").length,
        experiments: fixture.graph.experiments().length - progress.entries.filter((e) => !e.synthetic && e.node?.kind === "experiment").length,
        blockers: fixture.graph.blockers().length - progress.entries.filter((e) => !e.synthetic && e.node?.kind === "blocker").length,
        findings: fixture.graph.findings().length,
      });
      expect(progress.entries.length).toBeLessThan(full.entries.length);
    } finally {
      fixture.cleanup();
    }
  });

  test("includeDirectionIds 可强制纳入非 active 方向（add --status paused）", () => {
    const fixture = buildFixture();
    try {
      const progress = buildTreePlan(fixture.graph, {
        scope: "progress",
        includeDirectionIds: ["dir-paused"],
      });
      expect(progress.projects.map((project) => project.directionId)).toEqual([
        "dir-dup",
        "dir-main",
        "dir-paused",
      ]);
      expect(progress.entries.some((entry) => entry.cairnId === "dir-paused")).toBe(true);
    } finally {
      fixture.cleanup();
    }
  });

  test("一个方向有 7 条已收尾实验时，进度视图只多出日期最新的 5 条，未收尾仍都在", () => {
    const tmp = tempDir("cairn-tree-recent-");
    try {
      const nodes: AnyNode[] = [];
      const directionA = newDirection("dir-a", "方向A");
      directionA.goal = "看最近收尾";
      directionA.date = "2026-01-01";
      const directionB = newDirection("dir-b", "方向B");
      directionB.goal = "不足 5 条全留";
      directionB.date = "2026-01-01";
      nodes.push(directionA, directionB);

      const hyp = (id: string, title: string, direction: string) => {
        const node = newHypothesis(id, title);
        node.direction = [direction];
        node.date = "2026-01-01";
        nodes.push(node);
      };
      hyp("hyp-abandoned", "已废弃假设", "dir-a");
      hyp("hyp-validated", "已验证假设", "dir-a");
      hyp("hyp-mixed", "还有未收尾兄弟的假设", "dir-a");
      hyp("hyp-b", "方向B假设", "dir-b");

      // 方向 A：7 条已收尾，support 与定案 refute 混着，挂在不同父节点下（含一条不挂假设走桶）。
      const finishedA: Array<{
        id: string;
        date: string;
        hypothesis: string | null;
        verdict: "support" | "refute";
        keep: boolean;
      }> = [
        { id: "exp-a-07", date: "2026-03-07", hypothesis: "hyp-abandoned", verdict: "refute", keep: true },
        { id: "exp-a-06", date: "2026-03-06", hypothesis: "hyp-validated", verdict: "support", keep: true },
        { id: "exp-a-05", date: "2026-03-05", hypothesis: "hyp-mixed", verdict: "support", keep: true },
        { id: "exp-a-04", date: "2026-03-04", hypothesis: null, verdict: "refute", keep: true },
        { id: "exp-a-03", date: "2026-03-03", hypothesis: "hyp-abandoned", verdict: "refute", keep: true },
        { id: "exp-a-02", date: "2026-03-02", hypothesis: "hyp-validated", verdict: "support", keep: false },
        { id: "exp-a-01", date: "2026-03-01", hypothesis: "hyp-abandoned", verdict: "refute", keep: false },
      ];
      for (const item of finishedA) {
        const node = newExperiment(item.id, item.id);
        node.direction = ["dir-a"];
        node.hypothesis = item.hypothesis ? [item.hypothesis] : [];
        node.verdict = item.verdict;
        node.final = true;
        node.date = item.date;
        node.result = item.verdict === "refute" ? "定案否定" : "支持";
        if (item.verdict === "refute") node.conditions = ["runner=small"];
        nodes.push(node);
      }

      const openKinds = [
        { id: "exp-open", verdict: "open" as const },
        { id: "exp-blocked", verdict: "blocked" as const },
        { id: "exp-inconclusive", verdict: "inconclusive" as const },
        { id: "exp-untriaged", verdict: "untriaged" as const },
        { id: "exp-refute-open", verdict: "refute" as const },
      ];
      for (const item of openKinds) {
        const node = newExperiment(item.id, item.id);
        node.direction = ["dir-a"];
        node.hypothesis = ["hyp-mixed"];
        node.verdict = item.verdict;
        node.final = false;
        node.date = "2026-01-15";
        node.result = "未收尾";
        nodes.push(node);
      }

      // 方向 B：只有 2 条已收尾，不足 5 条则全留；上限按方向而不是全局。
      const finishedB = [
        { id: "exp-b-02", date: "2026-04-02" },
        { id: "exp-b-01", date: "2026-04-01" },
      ];
      for (const item of finishedB) {
        const node = newExperiment(item.id, item.id);
        node.direction = ["dir-b"];
        node.hypothesis = ["hyp-b"];
        node.verdict = "support";
        node.final = true;
        node.date = item.date;
        node.result = "支持";
        nodes.push(node);
      }

      const nodesDir = join(tmp.root, ".cairn", "nodes");
      mkdirSync(nodesDir, { recursive: true });
      writeFileSync(
        join(tmp.root, ".cairn", "config.json"),
        `${JSON.stringify({ version: 1, name: "recent", conditions: {} }, null, 2)}\n`,
      );
      for (const node of nodes) writeFileSync(join(nodesDir, `${node.id}.md`), serializeNode(node));
      const graph = new Session(tmp.root).graph;

      expect(RECENT_FINISHED_EXPERIMENTS).toBe(5);
      const progress = buildTreePlan(graph, { scope: "progress" });
      const experimentIds = progress.entries
        .filter((entry) => entry.node?.kind === "experiment")
        .map((entry) => entry.cairnId)
        .sort();
      const keptFinishedA = finishedA.filter((item) => item.keep).map((item) => item.id);
      const expected = [
        ...openKinds.map((item) => item.id),
        ...keptFinishedA,
        ...finishedB.map((item) => item.id),
      ].sort();
      expect(experimentIds).toEqual(expected);
      const ids = new Set(progress.entries.map((entry) => entry.cairnId));
      expect(ids.has("exp-a-02")).toBe(false);
      expect(ids.has("exp-a-01")).toBe(false);
      expect(ids.has("hyp-abandoned")).toBe(true);
      expect(ids.has("hyp-validated")).toBe(true);
      expect(ids.has("hyp-mixed")).toBe(true);
      expect(ids.has("hyp-b")).toBe(true);
      expect(entryById(progress.entries, "hyp-abandoned").status).toBe("abandoned");
      expect(entryById(progress.entries, "hyp-validated").status).toBe("validated");
      expect(entryById(progress.entries, "exp-a-04").parentCairnId).toBe("synthetic:bucket:dir-a");
      expect(entryById(progress.entries, "exp-a-07").status).toBe("abandoned");
      expect(entryById(progress.entries, "exp-a-06").status).toBe("validated");
      for (const entry of progress.entries) {
        if (entry.thesisType === "motivation") continue;
        expect(entry.parentCairnId).not.toBeNull();
        expect(ids.has(entry.parentCairnId!)).toBe(true);
      }
      expect(progress.filtered.experiments).toBe(finishedA.length - RECENT_FINISHED_EXPERIMENTS);
      const fromLoader = buildTreePlan(loadTreeGraph(tmp.root), { scope: "progress" });
      expect(fromLoader.entries.map((entry) => entry.cairnId).sort()).toEqual(
        progress.entries.map((entry) => entry.cairnId).sort(),
      );
      expect(fromLoader.filtered).toEqual(progress.filtered);

      const full = buildTreePlan(graph);
      const fullIds = new Set(full.entries.map((entry) => entry.cairnId));
      for (const item of [...finishedA, ...finishedB]) expect(fullIds.has(item.id)).toBe(true);
      for (const item of openKinds) expect(fullIds.has(item.id)).toBe(true);
      expect(full.filtered).toEqual({ directions: 0, hypotheses: 0, experiments: 0, blockers: 0, findings: 0 });
      expect(full.scope).toBe("full");
    } finally {
      tmp.cleanup();
    }
  });
});

describe("tree: CLI", () => {
  test("--json / 文本 / 单方向 / 错误引用 / 覆盖保护 exit 1", () => {
    const fixture = buildFixture();
    try {
      const out = join(fixture.root, "cli-out");
      const jsonRun = runTreeCli(["--root", fixture.root, "--out", out, "--json"]);
      expect(jsonRun.code).toBe(0);
      const summary = JSON.parse(jsonRun.out) as {
        ok: boolean;
        direction: unknown;
        totals: { files: number; experiments: number };
        unowned: { experiments: number };
        orphans: { experimentsWithoutDirection: number; blockersNotPlaced: number };
      };
      expect(summary.ok).toBe(true);
      expect(summary.direction).toBeNull();
      expect(summary.totals.experiments).toBe(20);
      expect(summary.unowned.experiments).toBe(2);
      expect(summary.orphans).toMatchObject({ experimentsWithoutDirection: 1, blockersNotPlaced: 1 });

      const out2 = join(fixture.root, "cli-out2");
      const textRun = runTreeCli(["--root", fixture.root, "--out", out2, "--direction", "dir-main"]);
      expect(textRun.code).toBe(0);
      expect(textRun.out).toContain("dir-main");
      expect(textRun.out).toContain("实验无方向归属: 1");

      const badRef = runTreeCli([
        "--root", fixture.root, "--out", join(fixture.root, "cli-out3"), "--direction", "不存在方向XYZ",
      ]);
      expect(badRef.code).toBe(1);

      const guarded = join(fixture.root, "cli-guarded");
      mkdirSync(guarded, { recursive: true });
      writeFileSync(join(guarded, "x.md"), "# x\n");
      const refused = runTreeCli(["--root", fixture.root, "--out", guarded]);
      expect(refused.code).toBe(1);
      expect(refused.err).toContain("拒绝写入");
    } finally {
      fixture.cleanup();
    }
  });
});

describe("tree: init / 默认落点 / 列表守卫", () => {
  test("init：把当前开发进度写入 cairn-tree/Research Tree，打印 Obsidian 步骤，不写 .obsidian，重复运行不报错", () => {
    const fixture = buildFixture();
    try {
      const vault = join(fixture.root, "cairn-tree");
      const outDir = join(vault, "Research Tree");
      const first = runTreeCli(["init", "--root", fixture.root]);
      expect(first.code).toBe(0);
      expect(first.out).toContain("Obsidian");
      expect(first.out).toContain("Research Notes Tree");
      expect(first.out).toContain("Research Tree");
      expect(existsSync(join(outDir, ".cairn-tree-manifest.json"))).toBe(true);
      expect(existsSync(join(vault, ".obsidian"))).toBe(false);
      const mdBefore = [...walkFiles(outDir).keys()].filter((rel) => rel.endsWith(".md")).sort();
      expect(mdBefore.length).toBeGreaterThan(0);
      expect(mdBefore.some((rel) => rel.endsWith("/主线方向.md"))).toBe(true);

      // 用户在 vault 根放 .obsidian 和笔记后再 init：不报错、不删、不改用户文件
      mkdirSync(join(vault, ".obsidian"), { recursive: true });
      writeFileSync(join(vault, ".obsidian", "app.json"), '{"legacy":true}\n');
      writeFileSync(join(vault, "我的笔记.md"), "# mine\n");
      const second = runTreeCli(["init", "--root", fixture.root]);
      expect(second.code).toBe(0);
      expect(readFileSync(join(vault, ".obsidian", "app.json"), "utf8")).toBe('{"legacy":true}\n');
      expect(readFileSync(join(vault, "我的笔记.md"), "utf8")).toBe("# mine\n");
      const mdAfter = [...walkFiles(outDir).keys()].filter((rel) => rel.endsWith(".md")).sort();
      expect(mdAfter).toEqual(mdBefore);
    } finally {
      fixture.cleanup();
    }
  });

  test("init：无 .cairn 沿用 not-initialized；Research Tree 非空无清单沿用拒绝", () => {
    const empty = tempDir("cairn-tree-init-empty-");
    try {
      const missing = runTreeCli(["init", "--root", empty.root, "--json"]);
      expect(missing.code).toBe(1);
      const parsed = JSON.parse(missing.out) as { ok: boolean; error: { code: string } };
      expect(parsed.ok).toBe(false);
      expect(parsed.error.code).toBe("not-initialized");
    } finally {
      empty.cleanup();
    }

    const fixture = buildFixture();
    try {
      const outDir = join(fixture.root, "cairn-tree", "Research Tree");
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, "user.md"), "# user\n");
      const refused = runTreeCli(["init", "--root", fixture.root]);
      expect(refused.code).toBe(1);
      expect(refused.err).toContain("拒绝写入");
      expect(readFileSync(join(outDir, "user.md"), "utf8")).toBe("# user\n");
    } finally {
      fixture.cleanup();
    }
  });

  test("init --json 给出 vault、节点文件夹和导出摘要", () => {
    const fixture = buildFixture();
    try {
      const run = runTreeCli(["init", "--root", fixture.root, "--json"]);
      expect(run.code).toBe(0);
      const parsed = JSON.parse(run.out) as {
        ok: boolean;
        command: string;
        vault: string;
        out: string;
        nodeFolder: string;
        totals: { files: number };
      };
      expect(parsed.ok).toBe(true);
      expect(parsed.command).toBe("cairn-tree-init");
      expect(parsed.vault).toBe(join(fixture.root, "cairn-tree"));
      expect(parsed.out).toBe(join(fixture.root, "cairn-tree", "Research Tree"));
      expect(parsed.nodeFolder).toBe("Research Tree");
      expect(parsed.totals.files).toBeGreaterThan(0);
    } finally {
      fixture.cleanup();
    }
  });

  test("裸跑默认落点不依赖 init；.obsidian 等非生成文件不碰", () => {
    const fixture = buildFixture();
    try {
      const vault = join(fixture.root, "cairn-tree");
      const outDir = join(vault, "Research Tree");
      mkdirSync(join(vault, ".obsidian"), { recursive: true });
      writeFileSync(join(vault, ".obsidian", "app.json"), '{"a":1}\n');
      writeFileSync(join(vault, "根目录笔记.md"), "# root note\n");
      const run = runTreeCli(["--root", fixture.root]);
      expect(run.code).toBe(0);
      expect(existsSync(join(outDir, ".cairn-tree-manifest.json"))).toBe(true);
      expect(existsSync(join(vault, ".cairn-tree-manifest.json"))).toBe(false);
      expect(run.out).toContain(outDir);
      expect(run.out).toContain("当前开发进度视图");
      expect(readFileSync(join(vault, ".obsidian", "app.json"), "utf8")).toBe('{"a":1}\n');
      expect(readFileSync(join(vault, "根目录笔记.md"), "utf8")).toBe("# root note\n");
      const files = [...walkFiles(outDir).keys()];
      expect(files.some((rel) => rel.endsWith("/主线方向.md"))).toBe(true);
      // 默认落点只产出当前开发进度：paused/dead/done 方向与未归属项目不进树
      expect(existsSync(join(outDir, "暂停方向"))).toBe(false);
      expect(existsSync(join(outDir, "死方向"))).toBe(false);
      expect(existsSync(join(outDir, "完成方向"))).toBe(false);
      expect(existsSync(join(outDir, "未归属方向"))).toBe(false);

      const jsonRun = runTreeCli(["--root", fixture.root, "--json"]);
      expect(jsonRun.code).toBe(0);
      const parsed = JSON.parse(jsonRun.out) as {
        scope: string;
        filtered: { directions: number; hypotheses: number; experiments: number; blockers: number; findings: number };
        projects: Array<{ directionId: string | null }>;
      };
      expect(parsed.scope).toBe("progress");
      expect(parsed.filtered.directions).toBe(3);
      expect(parsed.projects.map((project) => project.directionId)).toEqual(["dir-dup", "dir-main"]);
    } finally {
      fixture.cleanup();
    }
  });

  test("显式 --out 行为不变：全量导出、直接作为生成目录，不写默认 cairn-tree/", () => {
    const fixture = buildFixture();
    try {
      const out = join(fixture.root, "custom-out");
      const run = runTreeCli(["--root", fixture.root, "--out", out]);
      expect(run.code).toBe(0);
      expect(run.out).toContain("全量视图");
      expect(existsSync(join(out, ".cairn-tree-manifest.json"))).toBe(true);
      expect(existsSync(join(fixture.root, "cairn-tree"))).toBe(false);
      const files = walkFiles(out);
      expect([...files.keys()].some((rel) => rel.endsWith("/主线方向.md"))).toBe(true);
      expect(existsSync(join(out, "暂停方向", "暂停方向.md"))).toBe(true);
      expect(existsSync(join(out, "死方向", "死方向.md"))).toBe(true);
      expect(existsSync(join(out, "完成方向", "完成方向.md"))).toBe(true);
      expect(existsSync(join(out, "未归属方向", "未归属方向.md"))).toBe(true);

      const jsonRun = runTreeCli(["--root", fixture.root, "--out", join(fixture.root, "custom-out-json"), "--json"]);
      expect(jsonRun.code).toBe(0);
      const parsed = JSON.parse(jsonRun.out) as {
        scope: string;
        filtered: { directions: number; hypotheses: number; experiments: number; blockers: number; findings: number };
        projects: Array<{ directionId: string | null }>;
      };
      expect(parsed.scope).toBe("full");
      expect(parsed.filtered).toEqual({ directions: 0, hypotheses: 0, experiments: 0, blockers: 0, findings: 5 });
      expect(parsed.projects.some((project) => project.directionId === "dir-paused")).toBe(true);
      expect(parsed.projects.some((project) => project.directionId === null)).toBe(true);
    } finally {
      fixture.cleanup();
    }
  });

  test("--direction 不带 --out 拒绝执行并要求显式 --out，不写默认目录", () => {
    const fixture = buildFixture();
    try {
      const run = runTreeCli(["--root", fixture.root, "--direction", "dir-main"]);
      expect(run.code).toBe(1);
      expect(run.err).toContain("--out");
      expect(run.err).toContain("--direction");
      expect(existsSync(join(fixture.root, "cairn-tree"))).toBe(false);

      const jsonRun = runTreeCli(["--root", fixture.root, "--direction", "dir-main", "--json"]);
      expect(jsonRun.code).toBe(1);
      const parsed = JSON.parse(jsonRun.out) as { ok: boolean; error: { code: string; message: string } };
      expect(parsed.ok).toBe(false);
      expect(parsed.error.code).toBe("direction-requires-out");
      expect(parsed.error.message).toContain("--out");

      const withOut = runTreeCli([
        "--root", fixture.root, "--direction", "dir-main", "--out", join(fixture.root, "one-out"),
      ]);
      expect(withOut.code).toBe(0);
      expect(existsSync(join(fixture.root, "one-out", ".cairn-tree-manifest.json"))).toBe(true);
    } finally {
      fixture.cleanup();
    }
  });

  test("旧布局（清单在 cairn-tree/ 根）stderr 提示一句，不自动删", () => {
    const fixture = buildFixture();
    try {
      const vault = join(fixture.root, "cairn-tree");
      mkdirSync(vault, { recursive: true });
      const legacyManifest = join(vault, ".cairn-tree-manifest.json");
      const legacyFile = join(vault, "旧生成文件.md");
      writeFileSync(legacyManifest, '{"version":1,"files":[]}\n');
      writeFileSync(legacyFile, "# old\n");
      const run = runTreeCli(["--root", fixture.root]);
      expect(run.code).toBe(0);
      expect(run.err).toContain("旧布局");
      expect(existsSync(legacyManifest)).toBe(true);
      expect(readFileSync(legacyFile, "utf8")).toBe("# old\n");
      expect(existsSync(join(vault, "Research Tree", ".cairn-tree-manifest.json"))).toBe(true);
    } finally {
      fixture.cleanup();
    }
  });
});

describe("tree: add", () => {
  test("add：经 cairn dir 新建方向并立即导出，默认目录出现新子文件夹，参数同 cairn dir", () => {
    const fixture = buildFixture();
    try {
      const outDir = join(fixture.root, "cairn-tree", "Research Tree");
      const run = runTreeCli([
        "add", "新增方向",
        "--goal", "新目标。第二句",
        "--status", "paused",
        "--alias", "新别名",
        "--id", "dir-added",
        "--root", fixture.root,
      ]);
      expect(run.code).toBe(0);
      expect(run.out).toContain("dir-added");
      expect(run.out).toContain("导出目录");
      expect(run.out).toContain("所在子文件夹");
      expect(run.out).toContain(outDir);
      expect(existsSync(join(fixture.root, ".cairn", "nodes", "dir-added.md"))).toBe(true);
      const node = new Session(fixture.root).graph.node("dir-added");
      expect(node?.kind).toBe("direction");
      if (node?.kind === "direction") {
        expect(node.title).toBe("新增方向");
        expect(node.goal).toBe("新目标。第二句");
        expect(node.status).toBe("paused");
        expect(node.aliases).toEqual(["新别名"]);
      }
      const folder = join(outDir, "新增方向");
      expect(existsSync(folder)).toBe(true);
      const folderFiles = readdirSync(folder);
      expect(folderFiles).toContain("新增方向.md");
      expect(folderFiles).toContain("新增方向 · 目标.md");

      // --json：新方向 id、导出目录、子文件夹都在
      const jsonRun = runTreeCli(["add", "JSON 方向", "--goal", "目标", "--root", fixture.root, "--json"]);
      expect(jsonRun.code).toBe(0);
      const parsed = JSON.parse(jsonRun.out) as {
        ok: boolean;
        command: string;
        directionId: string;
        out: string;
        projectFolder: string;
        summary: { projects: Array<{ directionId: string | null; folder: string }> };
      };
      expect(parsed.ok).toBe(true);
      expect(parsed.command).toBe("cairn-tree-add");
      expect(parsed.directionId).toMatch(/^dir-/);
      expect(parsed.out).toBe(outDir);
      expect(parsed.projectFolder).toBe("JSON 方向");
      expect(parsed.summary.projects.some((p) => p.directionId === parsed.directionId)).toBe(true);
      expect(existsSync(join(outDir, "JSON 方向", "JSON 方向.md"))).toBe(true);
    } finally {
      fixture.cleanup();
    }
  });

  test("add 重名方向：不建、不导出，报已有 id，非零退出", () => {
    const fixture = buildFixture();
    try {
      const first = runTreeCli(["add", "重复方向", "--goal", "第一次", "--root", fixture.root, "--json"]);
      expect(first.code).toBe(0);
      const created = JSON.parse(first.out) as { directionId: string };
      const outDir = join(fixture.root, "cairn-tree", "Research Tree");
      const nodesBefore = readdirSync(join(fixture.root, ".cairn", "nodes")).sort();
      const treeBefore = walkFiles(outDir);

      const second = runTreeCli(["add", "重复方向", "--goal", "第二次", "--root", fixture.root]);
      expect(second.code).toBe(1);
      expect(second.err).toContain(created.directionId);
      expect(second.err).toContain("未新建");
      expect(readdirSync(join(fixture.root, ".cairn", "nodes")).sort()).toEqual(nodesBefore);
      expect(walkFiles(outDir)).toEqual(treeBefore);

      const dupExisting = runTreeCli(["add", "主线方向", "--root", fixture.root, "--json"]);
      expect(dupExisting.code).toBe(1);
      const parsed = JSON.parse(dupExisting.out) as {
        ok: boolean;
        error: { code: string; message: string; details: { id: string; ids: string[] } };
      };
      expect(parsed.ok).toBe(false);
      expect(parsed.error.code).toBe("title-exists");
      expect(parsed.error.details.ids).toEqual(["dir-dup", "dir-main"]);
      expect(parsed.error.message).toContain("dir-dup");
      expect(parsed.error.message).toContain("dir-main");
    } finally {
      fixture.cleanup();
    }
  });

  test("add 导出失败：方向已建（id），树没刷新：原因，非零退出", () => {
    const fixture = buildFixture();
    try {
      const outDir = join(fixture.root, "cairn-tree", "Research Tree");
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, "user.md"), "# user\n");
      const run = runTreeCli(["add", "失败方向", "--id", "dir-fail", "--root", fixture.root]);
      expect(run.code).toBe(1);
      expect(run.err).toContain("方向已建（dir-fail），树没刷新：");
      expect(run.err).toContain("拒绝写入");
      expect(existsSync(join(fixture.root, ".cairn", "nodes", "dir-fail.md"))).toBe(true);
      expect(readFileSync(join(outDir, "user.md"), "utf8")).toBe("# user\n");

      const jsonRun = runTreeCli([
        "add", "失败方向二", "--id", "dir-fail2", "--root", fixture.root, "--json",
      ]);
      expect(jsonRun.code).toBe(1);
      const parsed = JSON.parse(jsonRun.out) as {
        ok: boolean;
        error: { code: string; message: string; details: { directionId: string; created: boolean } };
      };
      expect(parsed.ok).toBe(false);
      expect(parsed.error.code).toBe("tree-refresh-failed");
      expect(parsed.error.message).toContain("方向已建（dir-fail2），树没刷新：");
      expect(parsed.error.details.directionId).toBe("dir-fail2");
      expect(parsed.error.details.created).toBe(true);
      expect(existsSync(join(fixture.root, ".cairn", "nodes", "dir-fail2.md"))).toBe(true);
    } finally {
      fixture.cleanup();
    }
  });
});

describe("tree: 开发计划方向标记（plan: true）", () => {
  const nodesDir = (root: string): string => join(root, ".cairn", "nodes");
  const topDirs = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

  test("有标记时进度视图只导出该方向（不论状态）；未标记回退 active；全量与单方向不受影响", () => {
    const fixture = buildFixture();
    try {
      const before = buildTreePlan(fixture.graph, { scope: "progress" });
      expect(before.selection).toBe("active");
      expect(before.planDirections).toEqual([]);

      const paused = fixture.graph.directions().find((direction) => direction.id === "dir-paused")!;
      expect(setPlanMarker(fixture.root, paused, true).changed).toBe(true);

      const graph = loadTreeGraph(fixture.root);
      expect(isPlanDirection(graph.node("dir-paused"))).toBe(true);
      expect(isPlanDirection(graph.node("dir-main"))).toBe(false);

      const plan = buildTreePlan(graph, { scope: "progress" });
      expect(plan.selection).toBe("plan");
      expect(plan.planDirections).toEqual([{ id: "dir-paused", title: "暂停方向" }]);
      expect(plan.projects.map((project) => project.directionId)).toEqual(["dir-paused"]);
      expect(plan.unowned.projectCreated).toBe(false);
      for (const entry of plan.entries) expect(entry.projectKey).toBe("dir-paused");
      const ids = plan.entries.map((entry) => entry.cairnId);
      expect(ids).toContain("dir-paused");
      expect(ids).toContain("hyp-multidir");
      expect(ids).toContain("exp-under-multidir");
      expect(ids).toContain("exp-multidir");
      expect(ids).not.toContain("dir-main");

      // 显式 --out 的全量 / 单方向导出不看标记
      expect(buildTreePlan(graph).selection).toBe("full");
      expect(buildTreePlan(graph).projects.length).toBe(buildTreePlan(fixture.graph).projects.length);
      expect(buildTreePlan(graph, { directionId: "dir-main" }).selection).toBe("direction");
      expect(buildTreePlan(graph, { directionId: "dir-main" }).projects.length).toBe(1);
    } finally {
      fixture.cleanup();
    }
  });

  test("标记写入只增删 frontmatter 一行：幂等、保留其余字节与 CRLF、冲突值拒绝、cairn 原样保留", () => {
    const fixture = buildFixture();
    try {
      // 1) 只多一行，其余字节不变；重复标记幂等；取消后恢复原文
      const mainFile = join(nodesDir(fixture.root), "dir-main.md");
      const original = readFileSync(mainFile, "utf8");
      expect(setPlanMarker(fixture.root, loadTreeGraph(fixture.root).node("dir-main")!, true).changed).toBe(true);
      const marked = readFileSync(mainFile, "utf8");
      const markedLines = marked.split("\n");
      const closing = markedLines.indexOf("---", 1);
      expect(markedLines[closing - 1]).toBe("plan: true");
      markedLines.splice(closing - 1, 1);
      expect(markedLines.join("\n")).toBe(original);
      expect(setPlanMarker(fixture.root, loadTreeGraph(fixture.root).node("dir-main")!, true).changed).toBe(false);
      expect(readFileSync(mainFile, "utf8")).toBe(marked);

      // 2) cairn 自己的解析与序列化都保留该标记（未识别字段留在 extra 并回写）
      const byCairn = new Session(fixture.root).graph.node("dir-main")!;
      expect(byCairn.kind).toBe("direction");
      expect(byCairn.extra.plan).toBe(true);
      expect(isPlanDirection(byCairn)).toBe(true);
      expect(serializeNode(byCairn)).toContain("plan: true");

      expect(setPlanMarker(fixture.root, loadTreeGraph(fixture.root).node("dir-main")!, false).changed).toBe(true);
      expect(readFileSync(mainFile, "utf8")).toBe(original);
      expect(setPlanMarker(fixture.root, loadTreeGraph(fixture.root).node("dir-main")!, false).changed).toBe(false);

      // 3) CRLF 文件：插入的行跟随原行尾，取消后恢复原文
      const doneFile = join(nodesDir(fixture.root), "dir-done.md");
      const crlfText = readFileSync(doneFile, "utf8").replaceAll("\n", "\r\n");
      writeFileSync(doneFile, crlfText);
      expect(setPlanMarker(fixture.root, loadTreeGraph(fixture.root).node("dir-done")!, true).changed).toBe(true);
      expect(readFileSync(doneFile, "utf8").replace("plan: true\r\n", "")).toBe(crlfText);
      expect(isPlanDirection(loadTreeGraph(fixture.root).node("dir-done"))).toBe(true);
      expect(setPlanMarker(fixture.root, loadTreeGraph(fixture.root).node("dir-done")!, false).changed).toBe(true);
      expect(readFileSync(doneFile, "utf8")).toBe(crlfText);

      // 4) plan 字段已有非布尔值：标记与取消都拒绝，文件不动
      const deadFile = join(nodesDir(fixture.root), "dir-dead.md");
      const deadOriginal = readFileSync(deadFile, "utf8");
      const deadCustom = deadOriginal.replace("\n---\n", '\nplan: "周末计划"\n---\n');
      writeFileSync(deadFile, deadCustom);
      for (const enabled of [true, false]) {
        let thrown: unknown;
        try {
          setPlanMarker(fixture.root, loadTreeGraph(fixture.root).node("dir-dead")!, enabled);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(TreeError);
        expect((thrown as TreeError).code).toBe("plan-marker-conflict");
      }
      expect(readFileSync(deadFile, "utf8")).toBe(deadCustom);

      // 5) 非 direction 不能标记
      let kindError: unknown;
      try {
        setPlanMarker(fixture.root, loadTreeGraph(fixture.root).node("hyp-open")!, true);
      } catch (error) {
        kindError = error;
      }
      expect((kindError as TreeError).code).toBe("wrong-kind");
    } finally {
      fixture.cleanup();
    }
  });

  test("CLI plan / unplan：标记后默认目录只剩一个方向文件夹（init 同样）；错误引用非零退出", () => {
    const fixture = buildFixture();
    try {
      const outDir = join(fixture.root, "cairn-tree", "Research Tree");
      const pausedFile = join(nodesDir(fixture.root), "dir-paused.md");

      const run = runTreeCli(["plan", "dir-paused", "--root", fixture.root]);
      expect(run.code).toBe(0);
      expect(run.out).toContain("开发计划方向: dir-paused 暂停方向");
      expect(run.out).toContain("所在子文件夹: 暂停方向");
      expect(run.out).toContain("当前开发进度视图");
      expect(topDirs(outDir)).toEqual(["暂停方向"]);
      expect(readFileSync(pausedFile, "utf8")).toContain("\nplan: true\n");

      const jsonRun = runTreeCli(["--root", fixture.root, "--json"]);
      expect(jsonRun.code).toBe(0);
      const parsed = JSON.parse(jsonRun.out) as {
        scope: string;
        selection: string;
        planDirections: Array<{ id: string; title: string }>;
        projects: Array<{ directionId: string | null }>;
      };
      expect(parsed.scope).toBe("progress");
      expect(parsed.selection).toBe("plan");
      expect(parsed.planDirections).toEqual([{ id: "dir-paused", title: "暂停方向" }]);
      expect(parsed.projects.map((project) => project.directionId)).toEqual(["dir-paused"]);

      const init = runTreeCli(["init", "--root", fixture.root]);
      expect(init.code).toBe(0);
      expect(topDirs(outDir)).toEqual(["暂停方向"]);
      // 重复标记不报错
      expect(runTreeCli(["plan", "暂停方向", "--root", fixture.root]).code).toBe(0);
      expect(readFileSync(pausedFile, "utf8").match(/\nplan: true\n/g)?.length).toBe(1);

      const un = runTreeCli(["unplan", "dir-paused", "--root", fixture.root, "--json"]);
      expect(un.code).toBe(0);
      const unParsed = JSON.parse(un.out) as {
        command: string;
        planMarked: boolean;
        projectFolder: string | null;
        summary: { selection: string };
      };
      expect(unParsed.command).toBe("cairn-tree-unplan");
      expect(unParsed.planMarked).toBe(false);
      expect(unParsed.summary.selection).toBe("active");
      expect(unParsed.projectFolder).toBeNull();
      expect(readFileSync(pausedFile, "utf8")).not.toContain("plan:");
      expect(topDirs(outDir).length).toBe(2);
      expect(topDirs(outDir)).toContain("主线方向");

      // 未标记时的提示
      const bare = runTreeCli(["--root", fixture.root]);
      expect(bare.out).toContain("开发计划方向: 未标记");
      expect(bare.out).toContain("cairn-tree plan <方向>");

      const missing = runTreeCli(["plan", "不存在方向XYZ", "--root", fixture.root, "--json"]);
      expect(missing.code).toBe(1);
      expect((JSON.parse(missing.out) as { error: { code: string } }).error.code).toBe("not-found");
      const wrongKind = runTreeCli(["plan", "hyp-open", "--root", fixture.root]);
      expect(wrongKind.code).toBe(1);
      expect(wrongKind.err).toContain("direction");
      const badFlag = runTreeCli(["plan", "dir-main", "--out", join(fixture.root, "x"), "--root", fixture.root]);
      expect(badFlag.code).toBe(1);
      expect(badFlag.err).toContain("未知选项");
    } finally {
      fixture.cleanup();
    }
  });

  test("add --plan 新建即标记（paused 也进开发计划视图）；开发计划视图里未带 --plan 的新方向不进树并给提示", () => {
    const fixture = buildFixture();
    try {
      const outDir = join(fixture.root, "cairn-tree", "Research Tree");
      const run = runTreeCli([
        "add", "开发计划",
        "--goal", "只管开发计划与进度",
        "--plan",
        "--status", "paused",
        "--id", "dir-plan",
        "--root", fixture.root,
      ]);
      expect(run.code).toBe(0);
      expect(run.out).toContain("开发计划方向: dir-plan 开发计划");
      expect(run.out).toContain("所在子文件夹: 开发计划");
      expect(topDirs(outDir)).toEqual(["开发计划"]);
      expect(existsSync(join(outDir, "开发计划", "开发计划.md"))).toBe(true);
      expect(existsSync(join(outDir, "开发计划", "开发计划 · 目标.md"))).toBe(true);
      const planFile = join(nodesDir(fixture.root), "dir-plan.md");
      expect(readFileSync(planFile, "utf8")).toContain("plan: true");
      const byCairn = new Session(fixture.root).graph.node("dir-plan")!;
      expect(byCairn.kind).toBe("direction");
      expect(byCairn.extra.plan).toBe(true);

      // 之后不带 --plan 的新方向：建了，但不进开发计划视图
      const plain = runTreeCli(["add", "普通方向", "--goal", "普通目标", "--id", "dir-plain", "--root", fixture.root]);
      expect(plain.code).toBe(0);
      expect(plain.out).toContain("新方向 id: dir-plain");
      expect(plain.out).toContain("不在开发计划视图内");
      expect(plain.out).toContain("cairn-tree plan dir-plain");
      expect(existsSync(join(nodesDir(fixture.root), "dir-plain.md"))).toBe(true);
      expect(existsSync(join(outDir, "普通方向"))).toBe(false);
      expect(topDirs(outDir)).toEqual(["开发计划"]);

      const jsonRun = runTreeCli([
        "add", "另一个方向", "--goal", "y", "--id", "dir-plain2", "--root", fixture.root, "--json",
      ]);
      expect(jsonRun.code).toBe(0);
      const parsed = JSON.parse(jsonRun.out) as {
        planMarked: boolean;
        projectFolder: string | null;
        hint?: string;
        summary: { selection: string; planDirections: Array<{ id: string }> };
      };
      expect(parsed.planMarked).toBe(false);
      expect(parsed.projectFolder).toBeNull();
      expect(parsed.hint).toContain("cairn-tree plan dir-plain2");
      expect(parsed.summary.selection).toBe("plan");
      expect(parsed.summary.planDirections.map((item) => item.id)).toEqual(["dir-plan"]);

      // 把它也标记：两个都进树，并提示只保留一个
      const mark = runTreeCli(["plan", "dir-plain2", "--root", fixture.root]);
      expect(mark.code).toBe(0);
      expect(topDirs(outDir)).toEqual(["另一个方向", "开发计划"].sort());
      expect(mark.err).toContain("标记了 2 个开发计划方向");
    } finally {
      fixture.cleanup();
    }
  });
});
