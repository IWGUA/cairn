/** Mermaid 子图导出（可包成 Markdown 供 GUI 渲染）。 */

import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { getValue } from "../args.ts";
import { CairnError } from "../errors.ts";
import { BEAD_ID_RE, type AnyNode } from "../model.ts";
import { displayWidth, truncateDisplay } from "../ui.ts";
import { findOne, nodeState, printJson, stateIcon, type Ctx } from "./context.ts";

function labelOf(ctx: Ctx, node: AnyNode): string {
  const state = nodeState(ctx.session.graph, node);
  const text = `${stateIcon(ctx.session.graph, node)} ${node.title}<br/>${state.label}`;
  // 合法 bead 接在标签末尾。先从截断预算里扣掉，避免长标题把 id 切成半截。不调用 bd。
  const bead = node.kind === "experiment" && BEAD_ID_RE.test(node.bead) ? ` · ${node.bead}` : "";
  return truncateDisplay(text, 70 - displayWidth(bead)).replace(/"/g, "'").replace(/\n/g, " ") + bead;
}

function shapeOf(node: AnyNode, id: string, label: string): string {
  switch (node.kind) {
    case "direction":
      return `${id}[["${label}"]]`;
    case "hypothesis":
      return `${id}("${label}")`;
    case "experiment":
      return `${id}["${label}"]`;
    case "blocker":
      return `${id}{{"${label}"}}`;
    case "finding":
      return `${id}(["${label}"])`;
  }
}

function writeAtomic(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = join(dirname(path), `.tmp-${process.pid}-${randomUUID()}`);
  writeFileSync(temp, content);
  try {
    renameSync(temp, path);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // ignore
    }
    throw error;
  }
}

export function cmdRender(ctx: Ctx): number {
  const graph = ctx.session.graph;
  const directionRef = getValue(ctx.args, "direction");
  const blockerRef = getValue(ctx.args, "blocker");
  if (directionRef && blockerRef) throw new CairnError("usage", "--direction 与 --blocker 只能选一个");

  let included: Set<string> | null = null;
  let focus: AnyNode | null = null;
  if (directionRef) {
    focus = findOne(ctx, directionRef, ["direction"]);
    included = graph.neighborhoodForDirection(focus.id);
  } else if (blockerRef) {
    focus = findOne(ctx, blockerRef, ["blocker"]);
    included = graph.neighborhoodForBlocker(focus.id);
  }

  const nodes = [...graph.nodes.values()].filter((node) => !included || included.has(node.id));
  if (nodes.length > 500) {
    throw new CairnError("too-large", `子图有 ${nodes.length} 个节点，超过 500。请用 --direction 或 --blocker 缩小范围`);
  }

  const mapped = new Map<string, string>();
  const used = new Set<string>();
  for (const node of nodes) {
    // n_ 前缀避开 Mermaid 关键字（end / graph / class / style …）。
    const base = `n_${node.id.replace(/[^A-Za-z0-9]/g, "_")}`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) candidate = `${base}_${suffix++}`;
    used.add(candidate);
    mapped.set(node.id, candidate);
  }
  const mid = (id: string) => mapped.get(id) ?? `n_${id.replace(/[^A-Za-z0-9]/g, "_")}`;

  const group = new Set<string>();
  if (focus?.kind === "direction") {
    group.add(focus.id);
    for (const node of nodes) {
      if (node.kind === "hypothesis" && node.direction.includes(focus.id)) group.add(node.id);
      if (node.kind === "experiment" && node.direction.includes(focus.id)) group.add(node.id);
    }
  }

  const lines: string[] = ["flowchart LR"];
  lines.push("  classDef direction fill:#e8f0fe,stroke:#4a6fa5,color:#1a1a1a;");
  lines.push("  classDef hypothesis fill:#f3e8fd,stroke:#7e57c2,color:#1a1a1a;");
  lines.push("  classDef experiment fill:#fff8e1,stroke:#c49000,color:#1a1a1a;");
  lines.push("  classDef blocker fill:#fdecea,stroke:#c62828,color:#1a1a1a;");
  lines.push("  classDef finding fill:#e8f5e9,stroke:#2e7d32,color:#1a1a1a;");

  const emitShape = (node: AnyNode, indent: string) => {
    lines.push(`${indent}${shapeOf(node, mid(node.id), labelOf(ctx, node))}`);
  };

  if (focus?.kind === "direction") {
    lines.push(`  subgraph sg_${mid(focus.id)}["${focus.title.replace(/"/g, "'")}"]`);
    for (const node of nodes) if (group.has(node.id)) emitShape(node, "    ");
    lines.push("  end");
    for (const node of nodes) if (!group.has(node.id)) emitShape(node, "  ");
  } else {
    for (const node of nodes) emitShape(node, "  ");
  }

  for (const node of nodes) {
    lines.push(`  class ${mid(node.id)} ${node.kind};`);
  }

  const inside = (id: string) => mapped.has(id);
  const edge = (from: string, arrow: string, to: string, label: string) => {
    if (!inside(from) || !inside(to)) return;
    lines.push(`  ${mid(from)} ${arrow}|${label}| ${mid(to)}`);
  };

  for (const node of nodes) {
    if (node.kind === "hypothesis") {
      for (const directionId of node.direction) edge(node.id, "-->", directionId, "属于");
      for (const observationId of node.of) edge(node.id, "-.->", observationId, "解释");
    } else if (node.kind === "experiment") {
      for (const directionId of node.direction) edge(node.id, "-.->", directionId, "属于");
      for (const hypothesisId of node.hypothesis) edge(node.id, "-->", hypothesisId, "检验");
      for (const fromId of node.from) edge(fromId, "-->", node.id, "接续");
      for (const baselineId of node.against) edge(node.id, "-.->", baselineId, "对照");
      for (const sourceId of node.inspiredBy) edge(node.id, "-.->", sourceId, "来源");
      for (const targetId of node.continues) edge(node.id, "-.->", targetId, "接着做");
      for (const targetId of node.replicates) edge(node.id, "-.->", targetId, "复现");
      for (const targetId of node.uses) edge(node.id, "-.->", targetId, "用过");
      for (const targetId of node.reliesOn) edge(node.id, "-.->", targetId, "依靠");
      for (const blockerId of node.hits) edge(node.id, "-->", blockerId, "撞到");
      for (const findingId of node.yields) edge(node.id, "-->", findingId, "产出");
      for (const findingId of node.assumes) edge(node.id, "-.->", findingId, "前提");
      for (const findingId of node.poisonedBy) edge(node.id, "-.->", findingId, "测量问题");
    } else if (node.kind === "blocker") {
      for (const resolverId of node.resolvedBy) edge(resolverId, "-->", node.id, "解掉");
    } else if (node.kind === "finding") {
      for (const targetId of node.supersedes) edge(node.id, "-->", targetId, "推翻");
      for (const premiseId of node.assumes) edge(node.id, "-.->", premiseId, "前提");
      for (const experimentId of node.gathers) edge(node.id, "-.->", experimentId, "汇总");
      for (const experimentId of node.objects) edge(node.id, "-.->", experimentId, "异议");
      for (const targetId of node.generalizes) edge(node.id, "-.->", targetId, "收宽");
      for (const targetId of node.narrows) edge(node.id, "-.->", targetId, "收窄");
      for (const experimentId of node.withstands) edge(node.id, "-.->", experimentId, "顶住");
      for (const experimentId of node.brokenBy) edge(node.id, "-.->", experimentId, "打破");
      for (const experimentId of node.rulesOut) edge(node.id, "-.->", experimentId, "排除");
    } else if (node.kind === "direction") {
      for (const blockerId of node.hits) edge(node.id, "-->", blockerId, "撞到");
      for (const needId of node.needs) edge(node.id, "-.->", needId, "需要");
      for (const premiseId of node.assumes) edge(node.id, "-.->", premiseId, "前提");
    }
  }

  const mermaid = `${lines.join("\n")}\n`;
  const out = getValue(ctx.args, "out");
  const coverage = graph.coverage();
  const projectName = ctx.session.store.config.name ?? "cairn";
  const title = focus ? `探索图 · ${focus.title}` : `探索图 · ${projectName}`;
  const markdown = [
    `# ${title}`,
    "",
    `> 由 \`cairn render\` 生成 · ${nodes.length} 节点 · 已判读 ${coverage.percent}%（${coverage.adjudicated}/${coverage.total} 实验）`,
    ">",
    "> 图例: 🎯 方向 · 💭 假设 · 🧪 实验 · 🧱 卡点 · 📌 结论；⛔ 定案否定 · ♻ 可重开 · ✅ 已解",
    "",
    "```mermaid",
    mermaid.replace(/\n$/, ""),
    "```",
    "",
  ].join("\n");

  if (ctx.json) {
    printJson(ctx, {
      ok: true,
      command: "render",
      focus: focus?.id ?? null,
      nodes: nodes.map((node) => node.id),
      mermaid,
      ...(out ? { out: out === "-" ? "-" : resolve(out) } : {}),
    });
    if (!out) return 0;
  }

  if (out === undefined) {
    ctx.out(mermaid.replace(/\n$/, ""));
    return 0;
  }
  if (out.trim() === "") throw new CairnError("bad-out", "--out 需要一个文件路径（或 - 表示 stdout）");
  if (out === "-") {
    if (!ctx.json) ctx.out(markdown.replace(/\n$/, ""));
    return 0;
  }

  const outPath = resolve(out);
  writeAtomic(outPath, markdown);
  if (!ctx.json) {
    ctx.out(`✓ 已写入 ${outPath}（${nodes.length} 节点）`);
    ctx.out("Gitea / GitHub / Obsidian 的 Markdown 预览会直接渲染 Mermaid。");
  }
  return 0;
}
