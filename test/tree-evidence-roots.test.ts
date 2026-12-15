import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import {
  newDirection,
  newExperiment,
  newHypothesis,
  serializeNode,
  type AnyNode,
} from "../src/model.ts";
import { exportTree, frontmatterField, loadTreeGraph } from "../src/tree.ts";
import { tempDir } from "./helpers.ts";

const FIXED_DATE = "2026-12-14";
const MISSING = "（缺失）";
const EXP_ID = "exp-refs";

interface ExportedExperiment {
  text: string;
  references: string[];
  sourcesBlock: string;
  cleanup: () => void;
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

function referencesOf(text: string): string[] {
  const lines = text.split("\n");
  const start = lines.indexOf("## References");
  expect(start).toBeGreaterThanOrEqual(0);
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    if (line.trim() !== "") body.push(line);
  }
  return body;
}

function sourcesBlockOf(text: string): string {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line === "sources:" || line.startsWith("sources:"));
  expect(start).toBeGreaterThanOrEqual(0);
  const block = [lines[start]!];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("  - ")) break;
    block.push(line);
  }
  return block.join("\n");
}

/**
 * 建一个最小项目（一个 direction、一个 hypothesis、一个带 evidence 的 experiment），
 * 导出后返回该实验笔记的正文 References 行与 frontmatter sources 段。
 * 给了 memoryFiles（哪怕空数组）就另建一个临时外部目录、把文件写好，
 * 并在 .cairn/config.json 里用 evidenceRoots.memory 指向它；没给则不写 evidenceRoots。
 */
function exportExperiment(options: {
  evidence: string[];
  memoryFiles?: string[];
  projectFiles?: string[];
}): ExportedExperiment {
  const project = tempDir("cairn-tree-evidence-project-");
  const external = options.memoryFiles ? tempDir("cairn-tree-evidence-memory-") : null;
  const cleanup = () => {
    project.cleanup();
    external?.cleanup();
  };
  try {
    if (external) {
      for (const file of options.memoryFiles!) {
        const target = join(external.root, file);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, "evidence\n");
      }
    }
    for (const file of options.projectFiles ?? []) {
      const target = join(project.root, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, "evidence\n");
    }

    const direction = newDirection("dir-main", "证据根方向");
    direction.goal = "验证 evidenceRoots 对 References 缺失标记的影响";
    direction.date = "2026-12-01";
    const hypothesis = newHypothesis("hyp-main", "证据根假设");
    hypothesis.direction = ["dir-main"];
    hypothesis.date = "2026-12-01";
    const experiment = newExperiment(EXP_ID, "证据根实验");
    experiment.direction = ["dir-main"];
    experiment.hypothesis = ["hyp-main"];
    experiment.date = "2026-12-01";
    experiment.method = "导出后读 References";
    experiment.evidence = options.evidence;
    const nodes: AnyNode[] = [direction, hypothesis, experiment];

    const nodesDir = join(project.root, ".cairn", "nodes");
    mkdirSync(nodesDir, { recursive: true });
    const config: Record<string, unknown> = { version: 1, name: "evidence-roots-test", conditions: {} };
    if (external) config.evidenceRoots = { memory: external.root };
    writeFileSync(join(project.root, ".cairn", "config.json"), `${JSON.stringify(config, null, 2)}\n`);
    for (const node of nodes) writeFileSync(join(nodesDir, `${node.id}.md`), serializeNode(node));

    const out = join(project.root, "out");
    exportTree(loadTreeGraph(project.root), { outDir: out, projectRoot: project.root, date: FIXED_DATE });
    const note = [...walkFiles(out).values()].find((text) => frontmatterField(text, "cairn_id") === EXP_ID);
    expect(note).toBeDefined();
    return { text: note!, references: referencesOf(note!), sourcesBlock: sourcesBlockOf(note!), cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

describe("tree: References 缺失标记与 evidenceRoots", () => {
  test("evidenceRoots.memory 指向的外部文件存在：memory/note.md 与 memory:note.md 都不标缺失", () => {
    const { references, cleanup } = exportExperiment({
      memoryFiles: ["note.md"],
      evidence: ["memory/note.md", "memory:note.md"],
    });
    try {
      expect(references).toEqual(["memory/note.md", "memory:note.md"]);
    } finally {
      cleanup();
    }
  });

  test("evidenceRoots.memory 指向的外部文件不存在：memory/missing.md 与 memory:missing.md 都标缺失", () => {
    const { references, cleanup } = exportExperiment({
      memoryFiles: [],
      evidence: ["memory/missing.md", "memory:missing.md"],
    });
    try {
      expect(references).toEqual([`memory/missing.md${MISSING}`, `memory:missing.md${MISSING}`]);
    } finally {
      cleanup();
    }
  });

  test("已映射根里存在文件的行号指针不标缺失", () => {
    const { references, cleanup } = exportExperiment({
      memoryFiles: ["note.md"],
      evidence: ["memory/note.md:12"],
    });
    try {
      expect(references).toEqual(["memory/note.md:12"]);
    } finally {
      cleanup();
    }
  });

  test("没有配置 memory 时，未映射的显式 namespace notes:missing.md 不标缺失", () => {
    const { references, cleanup } = exportExperiment({
      evidence: ["notes:missing.md"],
    });
    try {
      expect(references).toEqual(["notes:missing.md"]);
    } finally {
      cleanup();
    }
  });

  test("配了别的 evidenceRoots 时，项目内相对路径仍按项目根判：存在不标、缺失标", () => {
    const { references, cleanup } = exportExperiment({
      memoryFiles: [],
      projectFiles: ["notes/present.md"],
      evidence: ["notes/present.md", "notes/gone.md"],
    });
    try {
      expect(references).toEqual(["notes/present.md", `notes/gone.md${MISSING}`]);
    } finally {
      cleanup();
    }
  });

  test("runs://、commit: 与绝对路径都不标缺失（绝对路径不存在也不标）", () => {
    const evidence = ["runs://supported.json", "commit:abcdef1", "/tmp/cairn-missing-ref-absolute.md"];
    const { references, cleanup } = exportExperiment({ evidence });
    try {
      expect(references).toEqual(evidence);
    } finally {
      cleanup();
    }
  });

  test("frontmatter sources 保持原始指针，整段不含缺失标记", () => {
    const { references, sourcesBlock, cleanup } = exportExperiment({
      memoryFiles: [],
      evidence: ["memory/missing.md", "memory:missing.md"],
    });
    try {
      // 正文确实标了缺失，sources 干净才有对比意义
      expect(references).toEqual([`memory/missing.md${MISSING}`, `memory:missing.md${MISSING}`]);
      expect(sourcesBlock).toContain("  - memory/missing.md");
      expect(sourcesBlock).toContain("  - memory:missing.md");
      expect(sourcesBlock).not.toContain(MISSING);
    } finally {
      cleanup();
    }
  });

  test("config.json 没有 evidenceRoots 时导出不抛错，未映射的 memory:note.md 不标缺失", () => {
    // exportExperiment 内部直接导出：抛错会让本用例直接失败
    const { references, cleanup } = exportExperiment({
      evidence: ["memory:note.md"],
    });
    try {
      expect(references).toEqual(["memory:note.md"]);
    } finally {
      cleanup();
    }
  });
});
