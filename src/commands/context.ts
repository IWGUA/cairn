/** 命令共享上下文、引用解析、状态显示。 */

import { relative } from "node:path";

import { getValue, hasValue, type ParsedArgs } from "../args.ts";
import { CairnError } from "../errors.ts";
import type { Graph } from "../graph.ts";
import {
  beadIdError,
  blankNode,
  BLOCKER_STATUS_LABEL,
  DIRECTION_STATUS_LABEL,
  HYPOTHESIS_STATUS_LABEL,
  KIND_LABEL,
  VERDICT_LABEL,
  type AnyNode,
  type Kind,
} from "../model.ts";
import { searchNodes, splitQueryArgs } from "../search.ts";
import type { Session } from "../session.ts";
import type { Store } from "../store.ts";

export interface Ctx {
  session: Session;
  args: ParsedArgs;
  json: boolean;
  out: (text: string) => void;
  /** `--body -` 时由 CLI 从 stdin 读入。 */
  stdinText?: string;
}

export function printJson(ctx: Pick<Ctx, "out">, value: unknown): void {
  ctx.out(JSON.stringify(value, null, 2));
}

/** `--bead` 缺省则不写。给出的值必须是 bd- id；空串拒绝。不调用 bd。 */
export function takeBead(ctx: Pick<Ctx, "args">): string | undefined {
  if (!hasValue(ctx.args, "bead")) return undefined;
  const raw = getValue(ctx.args, "bead") ?? "";
  const error = beadIdError(raw);
  if (error) throw new CairnError("bad-bead", error);
  return raw.trim();
}

export function nodeView(node: AnyNode, store: Store): Record<string, unknown> {
  const { file, ...rest } = node;
  return {
    ...rest,
    ...(file ? { file: relative(store.root, file) } : {}),
  };
}

export function nodeState(graph: Graph, node: AnyNode): { label: string; detail: string } {
  switch (node.kind) {
    case "experiment":
      return {
        label: `${VERDICT_LABEL[node.verdict]}${node.final ? " · 定案" : ""}`,
        detail: node.verdict,
      };
    case "hypothesis": {
      const status = graph.hypothesisStatus(node.id);
      return { label: HYPOTHESIS_STATUS_LABEL[status], detail: status };
    }
    case "direction":
      return { label: DIRECTION_STATUS_LABEL[node.status], detail: node.status };
    case "blocker": {
      const state = graph.blockerState(node.id);
      if (state.effective === "resolved") return { label: "已解", detail: "resolved" };
      if (state.effective === "dubious") return { label: "解药失效", detail: "dubious" };
      return { label: BLOCKER_STATUS_LABEL.open, detail: "open" };
    }
    case "finding":
      return graph.isSuperseded(node.id)
        ? { label: "已作废", detail: "superseded" }
        : { label: `成立 · ${node.confidence}`, detail: "active" };
  }
}

export function stateIcon(graph: Graph, node: AnyNode): string {
  if (node.kind === "finding" && graph.isSuperseded(node.id)) return "⚠";
  if (node.kind === "blocker") {
    const state = graph.blockerState(node.id);
    if (state.effective === "resolved") return "✅";
    if (state.effective === "dubious") return "⚠";
    return "🧱";
  }
  if (node.kind === "experiment") {
    if (node.verdict === "refute" && node.final) return "⛔";
    if (node.verdict === "blocked") return "⏸";
    if (node.verdict === "support" && node.final) return "✅";
    if (node.verdict === "open") return "▶";
    if (node.verdict === "untriaged") return "◻";
    return "•";
  }
  if (node.kind === "direction" && node.status === "dead") return "☠";
  if (node.kind === "hypothesis") {
    const status = graph.hypothesisStatus(node.id);
    if (status === "refuted") return "✗";
    if (status === "supported") return "✓";
    if (status === "mixed") return "◐";
  }
  return "•";
}

export function nodeRef(graph: Graph, id: string): string {
  const node = graph.node(id);
  if (!node) return `${id}（缺失）`;
  return `${node.id} ${KIND_LABEL[node.kind]} ${node.title}`;
}

export function findOne(ctx: Ctx, input: string, expect?: Kind[]): AnyNode {
  const raw = input.trim();
  if (!raw) throw new CairnError("empty-ref", "节点引用不能为空");

  const candidates = ctx.session.graph.findExact(raw);
  if (candidates.length === 0) {
    const near = searchNodes(ctx.session.graph.nodes.values(), splitQueryArgs([raw])).slice(0, 5);
    const hint =
      near.length > 0
        ? `\n相近记录:\n${near.map((match) => `  - ${match.node.id}  ${KIND_LABEL[match.node.kind]}  ${match.node.title}`).join("\n")}`
        : "";
    throw new CairnError(
      "not-found",
      `找不到节点: “${raw}”${hint}\n新建请用 new:<标题>（仅 --hits / --yields 支持）`,
      { candidates: near.map((match) => match.node.id) },
    );
  }
  if (candidates.length > 1) {
    throw new CairnError(
      "ambiguous-ref",
      `引用不唯一: “${raw}”\n候选:\n${candidates.map((node) => `  - ${node.id}  ${KIND_LABEL[node.kind]}  ${node.title}`).join("\n")}\n提示: 用更完整的标题、别名或 id；新建请用 new:<标题>`,
      { candidates: candidates.map((node) => node.id) },
    );
  }

  const node = candidates[0]!;
  if (expect && !expect.includes(node.kind)) {
    throw new CairnError(
      "wrong-kind",
      `“${raw}” 是${KIND_LABEL[node.kind]}（${node.id}），这里需要${expect.map((kind) => KIND_LABEL[kind]).join(" / ")}`,
    );
  }
  return node;
}

export interface ResolveRefsOptions {
  field: string;
  expect: Kind[];
  create?: Kind;
  /** 新建节点落盘前调用，用来给 new: 假设挂上 of。 */
  onCreate?: (node: AnyNode) => void;
}

/** 解析引用；`new:<标题>` 按 create 指定的类型新建。先校验完所有旧引用，再落新节点。 */
export function resolveRefs(ctx: Ctx, rawValues: readonly string[], options: ResolveRefsOptions): string[] {
  const plans: Array<{ kind: "existing"; id: string } | { kind: "new"; title: string }> = [];

  for (const raw of rawValues) {
    const value = raw.trim();
    if (!value) continue;
    if (value.startsWith("new:")) {
      if (!options.create) {
        throw new CairnError("bad-ref", `${options.field} 不支持 new:<标题>，请先显式创建`);
      }
      const title = value.slice(4).trim();
      if (!title) throw new CairnError("bad-ref", `${options.field} 的 new: 后面缺少标题`);
      plans.push({ kind: "new", title });
      continue;
    }
    plans.push({ kind: "existing", id: findOne(ctx, value, options.expect).id });
  }

  const ids: string[] = [];
  for (const plan of plans) {
    if (plan.kind === "existing") {
      ids.push(plan.id);
      continue;
    }
    const node = blankNode(options.create!, plan.title);
    if (node.kind === "finding") node.confidence = "medium";
    options.onCreate?.(node);
    ctx.session.store.create(node);
    ids.push(node.id);
  }

  return [...new Set(ids)];
}

/**
 * 汇总不能绕回这条结论。
 * 结论收实验，实验的 yields 又产出结论；顺着这两条边走回自己就是环。
 * 已有环由 doctor 报，这里只拦即将写入的那一跳。
 */
export function assertGatherLink(graph: Graph, findingId: string, experimentIds: readonly string[]): void {
  const seen = new Set<string>();
  const stack = [...experimentIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (findingId && id === findingId) {
      throw new CairnError(
        "gathers-cycle",
        `汇总绕回了 ${findingId}。汇总不是产出，也不能成环`,
      );
    }
    const node = graph.node(id);
    if (node?.kind === "experiment") {
      for (const finding of node.yields) {
        if (!seen.has(finding)) stack.push(finding);
      }
    } else if (node?.kind === "finding") {
      for (const experimentId of node.gathers) {
        if (!seen.has(experimentId)) stack.push(experimentId);
      }
    }
  }
}

/**
 * 异议不能绕回这条结论。
 * 结论指向提出异议的实验，实验的 yields 又产出结论；顺着这两条边走回自己就是环。
 * 已有环由 doctor 报，这里只拦即将写入的那一跳。
 */
export function assertObjectionLink(graph: Graph, findingId: string, experimentIds: readonly string[]): void {
  const seen = new Set<string>();
  const stack = [...experimentIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (findingId && id === findingId) {
      throw new CairnError(
        "objects-cycle",
        `异议绕回了 ${findingId}。异议不是推翻，也不能成环`,
      );
    }
    const node = graph.node(id);
    if (node?.kind === "experiment") {
      for (const finding of node.yields) {
        if (!seen.has(finding)) stack.push(finding);
      }
    } else if (node?.kind === "finding") {
      for (const experimentId of node.objects) {
        if (!seen.has(experimentId)) stack.push(experimentId);
      }
    }
  }
}

/**
 * 顶住不能绕回这条结论。
 * 结论指向反证实验，实验的 yields 又产出结论；顺着这两条边走回自己就是环。
 * 已有环由 doctor 报，这里只拦即将写入的那一跳。
 */
export function assertWithstandsLink(graph: Graph, findingId: string, experimentIds: readonly string[]): void {
  const seen = new Set<string>();
  const stack = [...experimentIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (findingId && id === findingId) {
      throw new CairnError(
        "withstands-cycle",
        `顶住绕回了 ${findingId}。顶住不是推翻，也不是异议，也不能成环`,
      );
    }
    const node = graph.node(id);
    if (node?.kind === "experiment") {
      for (const finding of node.yields) {
        if (!seen.has(finding)) stack.push(finding);
      }
    } else if (node?.kind === "finding") {
      for (const experimentId of node.withstands) {
        if (!seen.has(experimentId)) stack.push(experimentId);
      }
    }
  }
}

/** 同一条不能既把一次实验记成还没回答的异议，又说已经顶住了它。 */
export function assertWithstandsDistinct(withstands: readonly string[], objects: readonly string[]): void {
  const stood = new Set(withstands);
  const open = objects.filter((id) => stood.has(id));
  if (open.length === 0) return;
  throw new CairnError(
    "withstands-conflict",
    `同一条不能既记异议又顶住 ${open.join("、")}。顶住不是还没回答的反对`,
  );
}

/**
 * 打破记在新结论上，指向把旧结论打破的实验。
 * 必须已经推翻至少一条旧结论。不顺着 yields 走：
 * 产出这条新结论的实验也可以是打破旧结论的那次，这不是空环。
 * 同一条不能既顶住或异议，又说这次实验把主张打破。
 * 被推翻的那条如果还顶住或异议同一次实验，也拒绝。
 */
export function assertBrokenByLink(
  graph: Graph,
  brokenBy: readonly string[],
  supersedes: readonly string[],
  withstands: readonly string[],
  objects: readonly string[],
): void {
  if (brokenBy.length === 0) return;
  if (supersedes.length === 0) {
    throw new CairnError(
      "broken-without-supersede",
      "打破要先推翻一条旧结论。没推翻就不是打破，只是还没回答的异议，或已经顶住的反证",
    );
  }
  const broke = new Set(brokenBy);
  const selfStood = withstands.filter((id) => broke.has(id));
  if (selfStood.length > 0) {
    throw new CairnError(
      "broken-conflict",
      `同一条不能既顶住又打破 ${selfStood.join("、")}。打破不是已经顶住的反证`,
    );
  }
  const selfOpen = objects.filter((id) => broke.has(id));
  if (selfOpen.length > 0) {
    throw new CairnError(
      "broken-conflict",
      `同一条不能既记异议又打破 ${selfOpen.join("、")}。打破不是还没回答的反对`,
    );
  }
  for (const oldId of supersedes) {
    const old = graph.node(oldId);
    if (old?.kind !== "finding") continue;
    const stood = old.withstands.filter((id) => broke.has(id));
    if (stood.length > 0) {
      throw new CairnError(
        "broken-conflict",
        `${oldId} 仍顶住 ${stood.join("、")}。打破不是已经顶住的反证`,
      );
    }
    const open = old.objects.filter((id) => broke.has(id));
    if (open.length > 0) {
      throw new CairnError(
        "broken-conflict",
        `${oldId} 仍把 ${open.join("、")} 记为异议。打破不是还没回答的反对`,
      );
    }
  }
}

/**
 * 排除记在还成立的结论上，指向别再走的死路实验。
 * 只能是已经定案否定、而且测量还可信的实验。
 * 顺着 yields 走回这条结论就是环：产出自己的那次不是旁边的死路。
 * 同一条不能既排除，又把同一次实验记成异议或顶住。
 * 已有环、手改的判决和事后标上的坏测量由 doctor 报，这里只拦即将写入的那一跳。
 */
export function assertRulesOutLink(
  graph: Graph,
  findingId: string,
  experimentIds: readonly string[],
  objects: readonly string[],
  withstands: readonly string[],
): void {
  if (experimentIds.length === 0) return;
  const ruled = new Set(experimentIds);
  const open = objects.filter((id) => ruled.has(id));
  if (open.length > 0) {
    throw new CairnError(
      "rules-out-conflict",
      `同一条不能既记异议又排除 ${open.join("、")}。排除不是还没回答的反对`,
    );
  }
  const stood = withstands.filter((id) => ruled.has(id));
  if (stood.length > 0) {
    throw new CairnError(
      "rules-out-conflict",
      `同一条不能既顶住又排除 ${stood.join("、")}。排除不是已经顶住的反证`,
    );
  }
  for (const id of experimentIds) {
    const target = graph.node(id);
    if (target?.kind !== "experiment") continue;
    if (target.verdict !== "refute" || !target.final) {
      const mark = `${VERDICT_LABEL[target.verdict]}${target.final ? "·定案" : ""}`;
      throw new CairnError(
        "rules-out-verdict",
        `排除只指向已经定案否定的实验（${id} 是${mark}）。还没定案，或不是否定，就不是别再走的死路`,
      );
    }
    const poison = graph.poisonHit(id);
    if (poison) {
      const via = poison.id === id ? "" : `，经 ${poison.via.join(" → ")}`;
      throw new CairnError(
        "rules-out-poisoned",
        `排除不能指向测量不可信的实验（${id}${via}）。坏测量不是一条死路`,
      );
    }
  }
  const seen = new Set<string>();
  const stack = [...experimentIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (findingId && id === findingId) {
      throw new CairnError(
        "rules-out-cycle",
        `排除绕回了 ${findingId}。排除不是产出，也不能成环`,
      );
    }
    const node = graph.node(id);
    if (node?.kind === "experiment") {
      for (const finding of node.yields) {
        if (!seen.has(finding)) stack.push(finding);
      }
    } else if (node?.kind === "finding") {
      for (const experimentId of node.rulesOut) {
        if (!seen.has(experimentId)) stack.push(experimentId);
      }
    }
  }
}

/**
 * 收宽不能绕回这条结论，而且结论自己和每个对象都要已经写了范围。
 * 结论指向实验或另一条结论，实验的 yields 又产出结论；顺着这些边走回自己就是环。
 * 已有环和手改掉的范围由 doctor 报，这里只拦即将写入的那一跳。
 */
export function assertGeneralizesLink(
  graph: Graph,
  findingId: string,
  targetIds: readonly string[],
  findingScope: string,
): void {
  if (targetIds.length === 0) return;
  if (!findingScope.trim()) {
    throw new CairnError(
      "generalizes-scope",
      "收宽要先写这条结论自己的范围。没写范围不是到处成立，收宽也不是判决",
    );
  }
  for (const id of targetIds) {
    const target = graph.node(id);
    if (target?.kind !== "experiment" && target?.kind !== "finding") continue;
    if (!target.scope.trim()) {
      throw new CairnError(
        "generalizes-scope",
        `收宽的对象要先写范围（${id} 没有）。没写范围不是已划定的局部结果，也不是到处成立`,
      );
    }
  }
  const seen = new Set<string>();
  const stack = [...targetIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (findingId && id === findingId) {
      throw new CairnError(
        "generalizes-cycle",
        `收宽绕回了 ${findingId}。收宽不是推翻，也不是产出，也不能成环`,
      );
    }
    const node = graph.node(id);
    if (node?.kind === "experiment") {
      for (const finding of node.yields) {
        if (!seen.has(finding)) stack.push(finding);
      }
    } else if (node?.kind === "finding" && node.id !== findingId) {
      for (const nextId of node.generalizes) {
        if (!seen.has(nextId)) stack.push(nextId);
      }
    }
  }
}

/**
 * 收窄不能绕回这条结论，而且结论自己要已经写了范围。
 * 对象可以没写范围：没写不是到处成立，收窄正是在给这种主张划界。
 * 结论指向实验或另一条结论，实验的 yields 又产出结论；顺着这些边走回自己就是环。
 * 已有环和手改掉的范围由 doctor 报，这里只拦即将写入的那一跳。
 */
export function assertNarrowsLink(
  graph: Graph,
  findingId: string,
  targetIds: readonly string[],
  findingScope: string,
): void {
  if (targetIds.length === 0) return;
  if (!findingScope.trim()) {
    throw new CairnError(
      "narrows-scope",
      "收窄要先写这条结论自己的范围。没写范围不是到处成立，收窄也不是判决",
    );
  }
  const seen = new Set<string>();
  const stack = [...targetIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (findingId && id === findingId) {
      throw new CairnError(
        "narrows-cycle",
        `收窄绕回了 ${findingId}。收窄不是推翻，也不是产出，也不能成环`,
      );
    }
    const node = graph.node(id);
    if (node?.kind === "experiment") {
      for (const finding of node.yields) {
        if (!seen.has(finding)) stack.push(finding);
      }
    } else if (node?.kind === "finding" && node.id !== findingId) {
      for (const nextId of node.narrows) {
        if (!seen.has(nextId)) stack.push(nextId);
      }
    }
  }
}

/** 同一条不能既收宽又收窄同一个对象，也不能边收窄边推翻它。 */
export function assertNarrowsDistinct(
  narrows: readonly string[],
  generalizes: readonly string[],
  supersedes: readonly string[],
): void {
  const narrowed = new Set(narrows);
  const bothWays = generalizes.filter((id) => narrowed.has(id));
  if (bothWays.length > 0) {
    throw new CairnError(
      "narrows-conflict",
      `同一条不能既收宽又收窄 ${bothWays.join("、")}。收窄不是收宽`,
    );
  }
  const voided = supersedes.filter((id) => narrowed.has(id));
  if (voided.length > 0) {
    throw new CairnError("narrows-conflict", `收窄不是推翻，不能同时推翻 ${voided.join("、")}`);
  }
}

/** 被收宽的节点不能再把范围擦掉。没写范围不是到处成立。 */
export function assertScopeRetainedIfWidened(graph: Graph, nodeId: string, scope: string | undefined): void {
  if (scope === undefined || scope.trim()) return;
  const widened = graph.generalizedBy(nodeId);
  if (widened.length === 0) return;
  throw new CairnError(
    "generalizes-scope",
    `${nodeId} 被 ${widened.map((finding) => finding.id).join("、")} 收宽，不能去掉范围。没写范围不是到处成立`,
  );
}

/** 接着做不能绕回这条实验。已有环由 doctor 报，这里只拦即将写入的那一跳。 */
export function assertContinuationLink(
  graph: Graph,
  experimentId: string,
  targetIds: readonly string[],
): void {
  const next = new Set(targetIds);
  if (experimentId && next.has(experimentId)) {
    throw new CairnError("continues-cycle", "实验不能接着做自己");
  }
  const seen = new Set<string>();
  const stack = [...targetIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (experimentId && id === experimentId) {
      throw new CairnError(
        "continues-cycle",
        `接着做绕回了 ${experimentId}。接着做不是 --from，也不能成环`,
      );
    }
    const node = graph.node(id);
    if (node?.kind !== "experiment") continue;
    for (const targetId of node.continues) {
      if (!seen.has(targetId)) stack.push(targetId);
    }
  }
}

/** 来源不能绕回这条实验。已有环由 doctor 报，这里只拦即将写入的那一跳。 */
export function assertInspirationLink(
  graph: Graph,
  experimentId: string,
  sourceIds: readonly string[],
): void {
  const next = new Set(sourceIds);
  if (experimentId && next.has(experimentId)) {
    throw new CairnError("inspired-cycle", "实验不能把自己当来源");
  }
  const seen = new Set<string>();
  const stack = [...sourceIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (experimentId && id === experimentId) {
      throw new CairnError(
        "inspired-cycle",
        `来源绕回了 ${experimentId}。来源不是 --from，也不能成环`,
      );
    }
    const node = graph.node(id);
    if (node?.kind !== "experiment") continue;
    for (const sourceId of node.inspiredBy) {
      if (!seen.has(sourceId)) stack.push(sourceId);
    }
  }
}

/**
 * 依靠不能绕回这条实验。已有环由 doctor 报，这里只拦即将写入的那一跳。
 * 同一条不能既记用过又记依靠。已有的冲突由 doctor 报。
 */
export function assertRelianceLink(
  graph: Graph,
  experimentId: string,
  targetIds: readonly string[],
  uses: readonly string[],
): void {
  const next = new Set(targetIds);
  const both = uses.filter((id) => next.has(id));
  if (both.length > 0) {
    throw new CairnError(
      "relies-conflict",
      `同一条不能既用过又依靠 ${both.join("、")}。用过不是依靠：一个只说数字进了这次，一个说对方不再成立时这次要重看`,
    );
  }
  if (experimentId && next.has(experimentId)) {
    throw new CairnError("relies-cycle", "实验不能依靠自己");
  }
  const seen = new Set<string>();
  const stack = [...targetIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (experimentId && id === experimentId) {
      throw new CairnError(
        "relies-cycle",
        `依靠绕回了 ${experimentId}。依靠不是前提，也不能成环`,
      );
    }
    const node = graph.node(id);
    if (node?.kind !== "experiment") continue;
    for (const targetId of node.reliesOn) {
      if (!seen.has(targetId)) stack.push(targetId);
    }
  }
}

/** 用过不能绕回这条实验。已有环由 doctor 报，这里只拦即将写入的那一跳。 */
export function assertUsageLink(graph: Graph, experimentId: string, targetIds: readonly string[]): void {
  const next = new Set(targetIds);
  if (experimentId && next.has(experimentId)) {
    throw new CairnError("uses-cycle", "实验不能把自己当用过");
  }
  const seen = new Set<string>();
  const stack = [...targetIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (experimentId && id === experimentId) {
      throw new CairnError(
        "uses-cycle",
        `用过绕回了 ${experimentId}。用过不是前提，也不能成环`,
      );
    }
    const node = graph.node(id);
    if (node?.kind !== "experiment") continue;
    for (const targetId of node.uses) {
      if (!seen.has(targetId)) stack.push(targetId);
    }
  }
}

/** 复现不能绕回这条实验。已有环由 doctor 报，这里只拦即将写入的那一跳。 */
export function assertReplicationLink(
  graph: Graph,
  experimentId: string,
  targetIds: readonly string[],
): void {
  const next = new Set(targetIds);
  if (experimentId && next.has(experimentId)) {
    throw new CairnError("replicates-cycle", "实验不能把自己当复现");
  }
  const seen = new Set<string>();
  const stack = [...targetIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (experimentId && id === experimentId) {
      throw new CairnError(
        "replicates-cycle",
        `复现绕回了 ${experimentId}。复现不是 --from，也不能成环`,
      );
    }
    const node = graph.node(id);
    if (node?.kind !== "experiment") continue;
    for (const targetId of node.replicates) {
      if (!seen.has(targetId)) stack.push(targetId);
    }
  }
}

/** 对照不能绕回这条实验。已有环由 doctor 报，这里只拦即将写入的那一跳。 */
export function assertComparisonLink(
  graph: Graph,
  experimentId: string,
  baselineIds: readonly string[],
): void {
  const next = new Set(baselineIds);
  if (experimentId && next.has(experimentId)) {
    throw new CairnError("compares-cycle", "实验不能把自己当成对照");
  }
  const seen = new Set<string>();
  const stack = [...baselineIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (experimentId && id === experimentId) {
      throw new CairnError(
        "compares-cycle",
        `对照绕回了 ${experimentId}。对照不是 --from，也不能成环`,
      );
    }
    const node = graph.node(id);
    if (node?.kind !== "experiment") continue;
    for (const baselineId of node.against) {
      if (!seen.has(baselineId)) stack.push(baselineId);
    }
  }
}

/** 实验不能既检验一条假设、又被这条假设当成要解释的观察。 */
export function assertExplanationLink(
  graph: Graph,
  hypothesisId: string,
  observationIds: readonly string[],
): void {
  if (!hypothesisId) return;
  for (const observationId of observationIds) {
    const observation = graph.node(observationId);
    if (observation?.kind === "experiment" && observation.hypothesis.includes(hypothesisId)) {
      throw new CairnError(
        "explains-cycle",
        `实验 ${observation.id} 正在检验假设 ${hypothesisId}，不能同时又是它要解释的观察`,
      );
    }
  }
}

/** 供命令输出使用：把 signals 变成中文原因。 */
export function reopenReasons(graph: Graph, node: AnyNode): string[] {
  const signals = graph.reopenSignals(node);
  const reasons: string[] = [];
  for (const blocker of signals.resolvedBlockers) {
    reasons.push(`♻ 卡点 ${blocker.id} 已由 ${blocker.by.join(", ") || "(未记录)"} 解掉 → 可重试`);
  }
  for (const premise of signals.stalePremises) {
    reasons.push(`⚠ 前提 ${premise.id} 已被 ${premise.supersededBy.join(", ")} 推翻 → 判决可能失效`);
  }
  for (const diff of signals.conditionDiffs) {
    if (diff.status === "differs") reasons.push(`⚠ 条件差异 ${diff.axis}=${diff.actual}（记录） / ${diff.axis}=${diff.expected}（当前默认）`);
  }
  const poison = signals.poisonedEvidence;
  if (poison) {
    if (poison.id === node.id) {
      reasons.push(`⚠ 测量不可信: ${poison.reason}。判决还在，但不能当这条路已死。`);
    } else {
      const via = poison.via.length > 0 ? `，经 ${poison.via.join(" → ")}` : "";
      reasons.push(`⚠ 测量不可信，来自 ${poison.id}${via}: ${poison.reason}。判决还在，但不能当这条路已死。`);
    }
  }
  return reasons;
}
