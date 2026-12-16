/**
 * 图索引与派生状态。
 *
 * 派生规则（不写进文件）：
 * - 假设状态：只看 final 实验；同时有 final support 与 final refute -> mixed。
 * - 结论作废：任一 finding.supersedes 指向它即作废（链式仍算作废）。
 * - 卡点已解：status=resolved，且 resolvedBy 里至少有一个仍然有效的节点；
 *   若解药全是已作废的结论，则标为 dubious（视为未解）。
 * - 可重开：blocked 实验 / dead 方向所撞卡点已解；或 assumes 的前提已作废；或条件与当前默认值不同；
 *   或测量不可信（实验标了 poisoned，或依赖的结论只由这类实验产出）。不沿 from 传染。
 * - 假设状态忽略测量不可信的实验。一次坏测量不能把假设判死，也不能把它判成成立。
 */

import { CairnError } from "./errors.ts";
import {
  KIND_LABEL,
  VERDICT_LABEL,
  stripHeading,
  type AnyNode,
  type BlockerNode,
  type BlockerStatus,
  type DirectionNode,
  type ExperimentNode,
  type FindingNode,
  type HypothesisNode,
  type HypothesisStatus,
  type Kind,
} from "./model.ts";
import { similarTitlePairs } from "./similarity.ts";
import { type LoadIssue, type Store } from "./store.ts";

export interface ConditionDiff {
  axis: string;
  expected: string;
  actual?: string;
  status: "differs" | "missing" | "untracked";
}

export interface StalePremise {
  id: string;
  title: string;
  supersededBy: string[];
}

export interface AlternativeRead {
  id: string;
  title: string;
  status: HypothesisStatus;
}

/** 同一观察下竞争解释的派生读法。不落盘。 */
export interface ObservationRead {
  observationId: string;
  alternatives: AlternativeRead[];
  /** 恰好一支已支持、其余都已证伪。否则为 null。 */
  winnerId: string | null;
  /** 每一支都已证伪。观察本身仍开着。 */
  exhausted: boolean;
}

export interface ResolvedBlockerInfo {
  id: string;
  title: string;
  by: string[];
}

/** 一次测量为什么不能拿来判生死。派生，不另存一份。 */
export interface PoisonHit {
  /** 被标成测量不可信的那次实验。 */
  id: string;
  title: string;
  reason: string;
  poisonedBy: string[];
  /**
   * 坏测量落在哪一段。不写表示没记，也不表示到处都算数，也不缩小这次不可信。
   */
  poisonScope?: string;
  /** 从被查询的节点走到那次实验，不含查询节点自己。空表示就是它自己。 */
  via: string[];
}

export interface ReopenSignals {
  retryable: boolean;
  resolvedBlockers: ResolvedBlockerInfo[];
  stalePremises: StalePremise[];
  conditionDiffs: ConditionDiff[];
  poisonedEvidence: PoisonHit | null;
}

export interface BlockerState {
  declared: BlockerStatus;
  effective: "open" | "resolved" | "dubious";
  resolvers: AnyNode[];
  supersededResolvers: string[];
  note?: string;
}

export interface Coverage {
  total: number;
  adjudicated: number;
  percent: number;
}

export interface DuplicateExperiment {
  id: string;
  matches: string[];
  reason: "title" | "blocker" | "both";
}

interface RefField {
  field: string;
  values: string[];
  expect: Kind[];
}

function normalizeRef(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase();
}

function refFields(node: AnyNode): RefField[] {
  switch (node.kind) {
    case "direction":
      return [
        { field: "needs", values: node.needs, expect: ["finding"] },
        { field: "hits", values: node.hits, expect: ["blocker"] },
        { field: "assumes", values: node.assumes, expect: ["finding"] },
      ];
    case "hypothesis":
      return [
        { field: "direction", values: node.direction, expect: ["direction"] },
        { field: "of", values: node.of, expect: ["experiment", "direction"] },
      ];
    case "experiment":
      return [
        { field: "direction", values: node.direction, expect: ["direction"] },
        { field: "hypothesis", values: node.hypothesis, expect: ["hypothesis"] },
        { field: "from", values: node.from, expect: ["experiment"] },
        { field: "against", values: node.against, expect: ["experiment"] },
        { field: "inspiredBy", values: node.inspiredBy, expect: ["experiment", "finding"] },
        { field: "continues", values: node.continues, expect: ["experiment", "finding"] },
        { field: "replicates", values: node.replicates, expect: ["experiment", "finding"] },
        { field: "uses", values: node.uses, expect: ["experiment", "finding"] },
        { field: "reliesOn", values: node.reliesOn, expect: ["experiment", "finding"] },
        { field: "hits", values: node.hits, expect: ["blocker"] },
        { field: "yields", values: node.yields, expect: ["finding"] },
        { field: "assumes", values: node.assumes, expect: ["finding"] },
        { field: "poisonedBy", values: node.poisonedBy, expect: ["finding"] },
      ];
    case "blocker":
      return [{ field: "resolvedBy", values: node.resolvedBy, expect: ["experiment", "finding"] }];
    case "finding":
      return [
        { field: "supersedes", values: node.supersedes, expect: ["finding"] },
        { field: "assumes", values: node.assumes, expect: ["finding"] },
        { field: "gathers", values: node.gathers, expect: ["experiment"] },
        { field: "objects", values: node.objects, expect: ["experiment"] },
        { field: "generalizes", values: node.generalizes, expect: ["experiment", "finding"] },
        { field: "narrows", values: node.narrows, expect: ["experiment", "finding"] },
        { field: "withstands", values: node.withstands, expect: ["experiment"] },
        { field: "brokenBy", values: node.brokenBy, expect: ["experiment"] },
        { field: "rulesOut", values: node.rulesOut, expect: ["experiment"] },
      ];
  }
}

export class Graph {
  readonly nodes: Map<string, AnyNode>;
  readonly issues: LoadIssue[];
  private readonly titleIndex = new Map<string, string[]>();
  private readonly aliasIndex = new Map<string, string[]>();
  private readonly normalizedIdIndex = new Map<string, string[]>();
  private readonly supersededIndex = new Map<string, string[]>();
  private readonly poisonMemo = new Map<string, PoisonHit | null>();

  constructor(readonly store: Store) {
    this.nodes = store.nodes;
    this.issues = store.issues.map((issue) => ({ ...issue }));
    this.buildIndexes();
    this.canonicalizeRefs();
    this.flagExplanationCycles();
    this.flagComparisonCycles();
    this.flagInspirationCycles();
    this.flagContinuationCycles();
    this.flagReplicationCycles();
    this.flagUsageCycles();
    this.flagRelianceCycles();
    this.flagRelianceConflicts();
    this.flagGatherCycles();
    this.flagObjectionCycles();
    this.flagGeneralizeCycles();
    this.flagGeneralizeScope();
    this.flagNarrowCycles();
    this.flagNarrowScope();
    this.flagNarrowConflicts();
    this.flagWithstandCycles();
    this.flagWithstandConflicts();
    this.flagBrokenBy();
    this.flagRulesOutCycles();
    this.flagRulesOutTargets();
    this.buildSuperseded();
  }

  private buildIndexes(): void {
    for (const node of this.nodes.values()) {
      const idKey = normalizeRef(node.id);
      pushIndex(this.normalizedIdIndex, idKey, node.id);
      pushIndex(this.titleIndex, normalizeRef(node.title), node.id);
      for (const alias of node.aliases) pushIndex(this.aliasIndex, normalizeRef(alias), node.id);
    }
  }

  private canonicalizeRefs(): void {
    for (const node of this.nodes.values()) {
      for (const refField of refFields(node)) {
        for (let index = 0; index < refField.values.length; index++) {
          const raw = refField.values[index]!.trim();
          if (!raw) continue;
          const resolved = this.resolveExactRef(raw);
          if (resolved.status === "unique") {
            refField.values[index] = resolved.id;
            const target = this.nodes.get(resolved.id);
            if (target && !refField.expect.includes(target.kind)) {
              this.issues.push({
                severity: "warning",
                code: "ref-kind",
                message: `${node.id}.${refField.field} 指向 ${resolved.id}（${KIND_LABEL[target.kind]}），预期是 ${refField.expect.map((kind) => KIND_LABEL[kind]).join(" / ")}`,
                ...(node.file ? { file: node.file } : {}),
              });
            }
          } else if (resolved.status === "ambiguous") {
            this.issues.push({
              severity: "error",
              code: "ref-ambiguous",
              message: `${node.id}.${refField.field} 引用不唯一: "${raw}"（候选: ${resolved.ids.join(", ")}）`,
              ...(node.file ? { file: node.file } : {}),
            });
          } else {
            this.issues.push({
              severity: "error",
              code: "ref-missing",
              message: `${node.id}.${refField.field} 引用了不存在的节点: "${raw}"`,
              ...(node.file ? { file: node.file } : {}),
            });
          }
        }
      }
    }
  }

  private resolveExactRef(raw: string): { status: "unique"; id: string } | { status: "ambiguous"; ids: string[] } | { status: "missing" } {
    const key = normalizeRef(raw);
    const byId = this.normalizedIdIndex.get(key) ?? [];
    if (byId.length === 1) return { status: "unique", id: byId[0]! };
    if (byId.length > 1) return { status: "ambiguous", ids: [...byId] };

    const candidates = new Set<string>();
    for (const id of this.titleIndex.get(key) ?? []) candidates.add(id);
    for (const id of this.aliasIndex.get(key) ?? []) candidates.add(id);
    if (candidates.size === 1) return { status: "unique", id: [...candidates][0]! };
    if (candidates.size > 1) return { status: "ambiguous", ids: [...candidates] };
    return { status: "missing" };
  }

  /** 来源不能绕回自己。来源不是父链，但互相指、或隔着几跳指回来，仍是环。 */
  private flagInspirationCycles(): void {
    const ids = [...this.nodes.keys()];
    const indexOf = new Map(ids.map((id, index) => [id, index]));
    const outgoing = ids.map((id) => {
      const node = this.nodes.get(id);
      if (node?.kind !== "experiment") return [];
      return [...new Set(node.inspiredBy.filter((target) => indexOf.has(target)))];
    });
    const state = new Array<number>(ids.length).fill(0);
    const stack: number[] = [];
    const onStack = new Array<boolean>(ids.length).fill(false);
    const reported = new Set<string>();

    const visit = (index: number): void => {
      state[index] = 1;
      stack.push(index);
      onStack[index] = true;
      for (const nextId of outgoing[index] ?? []) {
        const next = indexOf.get(nextId);
        if (next === undefined) continue;
        if (state[next] === 0) visit(next);
        else if (onStack[next]) {
          const start = stack.indexOf(next);
          const cycle = stack.slice(start).map((item) => ids[item]!);
          const key = [...cycle].sort().join(",");
          if (reported.has(key)) continue;
          reported.add(key);
          const node = this.nodes.get(ids[index]!)!;
          this.issues.push({
            severity: "error",
            code: "inspired-cycle",
            message: `来源绕回了自己: ${[...cycle, cycle[0]!].join(" → ")}。来源不是接续，也不能成环`,
            ...(node.file ? { file: node.file } : {}),
          });
        }
      }
      stack.pop();
      onStack[index] = false;
      state[index] = 2;
    };

    for (let index = 0; index < ids.length; index++) {
      if (state[index] === 0) visit(index);
    }
  }

  /** 接着做不能绕回自己。接着做不是父链，但互相指、或隔着几跳指回来，仍是环。 */
  private flagContinuationCycles(): void {
    const ids = [...this.nodes.keys()];
    const indexOf = new Map(ids.map((id, index) => [id, index]));
    const outgoing = ids.map((id) => {
      const node = this.nodes.get(id);
      if (node?.kind !== "experiment") return [];
      return [...new Set(node.continues.filter((target) => indexOf.has(target)))];
    });
    const state = new Array<number>(ids.length).fill(0);
    const stack: number[] = [];
    const onStack = new Array<boolean>(ids.length).fill(false);
    const reported = new Set<string>();

    const visit = (index: number): void => {
      state[index] = 1;
      stack.push(index);
      onStack[index] = true;
      for (const nextId of outgoing[index] ?? []) {
        const next = indexOf.get(nextId);
        if (next === undefined) continue;
        if (state[next] === 0) visit(next);
        else if (onStack[next]) {
          const start = stack.indexOf(next);
          const cycle = stack.slice(start).map((item) => ids[item]!);
          const key = [...cycle].sort().join(",");
          if (reported.has(key)) continue;
          reported.add(key);
          const node = this.nodes.get(ids[index]!)!;
          this.issues.push({
            severity: "error",
            code: "continues-cycle",
            message: `接着做绕回了自己: ${[...cycle, cycle[0]!].join(" → ")}。接着做不是接续，也不能成环`,
            ...(node.file ? { file: node.file } : {}),
          });
        }
      }
      stack.pop();
      onStack[index] = false;
      state[index] = 2;
    };

    for (let index = 0; index < ids.length; index++) {
      if (state[index] === 0) visit(index);
    }
  }

  /** 复现不能绕回自己。复现不是父链，但互相指、或隔着几跳指回来，仍是环。 */
  private flagReplicationCycles(): void {
    const ids = [...this.nodes.keys()];
    const indexOf = new Map(ids.map((id, index) => [id, index]));
    const outgoing = ids.map((id) => {
      const node = this.nodes.get(id);
      if (node?.kind !== "experiment") return [];
      return [...new Set(node.replicates.filter((target) => indexOf.has(target)))];
    });
    const state = new Array<number>(ids.length).fill(0);
    const stack: number[] = [];
    const onStack = new Array<boolean>(ids.length).fill(false);
    const reported = new Set<string>();

    const visit = (index: number): void => {
      state[index] = 1;
      stack.push(index);
      onStack[index] = true;
      for (const nextId of outgoing[index] ?? []) {
        const next = indexOf.get(nextId);
        if (next === undefined) continue;
        if (state[next] === 0) visit(next);
        else if (onStack[next]) {
          const start = stack.indexOf(next);
          const cycle = stack.slice(start).map((item) => ids[item]!);
          const key = [...cycle].sort().join(",");
          if (reported.has(key)) continue;
          reported.add(key);
          const node = this.nodes.get(ids[index]!)!;
          this.issues.push({
            severity: "error",
            code: "replicates-cycle",
            message: `复现绕回了自己: ${[...cycle, cycle[0]!].join(" → ")}。复现不是接续，也不能成环`,
            ...(node.file ? { file: node.file } : {}),
          });
        }
      }
      stack.pop();
      onStack[index] = false;
      state[index] = 2;
    };

    for (let index = 0; index < ids.length; index++) {
      if (state[index] === 0) visit(index);
    }
  }

  /** 用过不能绕回自己。用过不是父链，也不是前提，但互相指、或隔着几跳指回来，仍是环。 */
  private flagUsageCycles(): void {
    const ids = [...this.nodes.keys()];
    const indexOf = new Map(ids.map((id, index) => [id, index]));
    const outgoing = ids.map((id) => {
      const node = this.nodes.get(id);
      if (node?.kind !== "experiment") return [];
      return [...new Set(node.uses.filter((target) => indexOf.has(target)))];
    });
    const state = new Array<number>(ids.length).fill(0);
    const stack: number[] = [];
    const onStack = new Array<boolean>(ids.length).fill(false);
    const reported = new Set<string>();

    const visit = (index: number): void => {
      state[index] = 1;
      stack.push(index);
      onStack[index] = true;
      for (const nextId of outgoing[index] ?? []) {
        const next = indexOf.get(nextId);
        if (next === undefined) continue;
        if (state[next] === 0) visit(next);
        else if (onStack[next]) {
          const start = stack.indexOf(next);
          const cycle = stack.slice(start).map((item) => ids[item]!);
          const key = [...cycle].sort().join(",");
          if (reported.has(key)) continue;
          reported.add(key);
          const node = this.nodes.get(ids[index]!)!;
          this.issues.push({
            severity: "error",
            code: "uses-cycle",
            message: `用过绕回了自己: ${[...cycle, cycle[0]!].join(" → ")}。用过不是前提，也不能成环`,
            ...(node.file ? { file: node.file } : {}),
          });
        }
      }
      stack.pop();
      onStack[index] = false;
      state[index] = 2;
    };

    for (let index = 0; index < ids.length; index++) {
      if (state[index] === 0) visit(index);
    }
  }

  /** 依靠不能绕回自己。依靠不是父链，也不是前提，但互相指、或隔着几跳指回来，仍是环。 */
  private flagRelianceCycles(): void {
    const ids = [...this.nodes.keys()];
    const indexOf = new Map(ids.map((id, index) => [id, index]));
    const outgoing = ids.map((id) => {
      const node = this.nodes.get(id);
      if (node?.kind !== "experiment") return [];
      return [...new Set(node.reliesOn.filter((target) => indexOf.has(target)))];
    });
    const state = new Array<number>(ids.length).fill(0);
    const stack: number[] = [];
    const onStack = new Array<boolean>(ids.length).fill(false);
    const reported = new Set<string>();

    const visit = (index: number): void => {
      state[index] = 1;
      stack.push(index);
      onStack[index] = true;
      for (const nextId of outgoing[index] ?? []) {
        const next = indexOf.get(nextId);
        if (next === undefined) continue;
        if (state[next] === 0) visit(next);
        else if (onStack[next]) {
          const start = stack.indexOf(next);
          const cycle = stack.slice(start).map((item) => ids[item]!);
          const key = [...cycle].sort().join(",");
          if (reported.has(key)) continue;
          reported.add(key);
          const node = this.nodes.get(ids[index]!)!;
          this.issues.push({
            severity: "error",
            code: "relies-cycle",
            message: `依靠绕回了自己: ${[...cycle, cycle[0]!].join(" → ")}。依靠不是前提，也不能成环`,
            ...(node.file ? { file: node.file } : {}),
          });
        }
      }
      stack.pop();
      onStack[index] = false;
      state[index] = 2;
    };

    for (let index = 0; index < ids.length; index++) {
      if (state[index] === 0) visit(index);
    }
  }

  /** 同一条不能既记用过又记依靠。用过是数字进了这次，依靠是对方不再成立时这次要重看。 */
  private flagRelianceConflicts(): void {
    for (const experiment of this.experiments()) {
      if (experiment.reliesOn.length === 0) continue;
      const relied = new Set(experiment.reliesOn);
      const both = experiment.uses.filter((id) => relied.has(id));
      if (both.length === 0) continue;
      this.issues.push({
        severity: "error",
        code: "relies-conflict",
        message: `${experiment.id} 既用过又依靠 ${both.join("、")}。用过不是依靠：一个只说数字进了这次，一个说对方不再成立时这次要重看`,
        ...(experiment.file ? { file: experiment.file } : {}),
      });
    }
  }

  /** 对照不能绕回自己。对照不是父链，但互相指、或隔着几跳指回来，仍是环。 */
  private flagComparisonCycles(): void {
    const experiments = this.experiments();
    const ids = experiments.map((experiment) => experiment.id);
    const indexOf = new Map(ids.map((id, index) => [id, index]));
    const outgoing = experiments.map((experiment) =>
      [...new Set(experiment.against.filter((id) => indexOf.has(id)))],
    );
    const state = new Array<number>(ids.length).fill(0);
    const stack: number[] = [];
    const onStack = new Array<boolean>(ids.length).fill(false);
    const reported = new Set<string>();

    const visit = (index: number): void => {
      state[index] = 1;
      stack.push(index);
      onStack[index] = true;
      for (const nextId of outgoing[index] ?? []) {
        const next = indexOf.get(nextId);
        if (next === undefined) continue;
        if (state[next] === 0) visit(next);
        else if (onStack[next]) {
          const start = stack.indexOf(next);
          const cycle = stack.slice(start).map((item) => ids[item]!);
          const key = [...cycle].sort().join(",");
          if (reported.has(key)) continue;
          reported.add(key);
          const node = experiments[index]!;
          this.issues.push({
            severity: "error",
            code: "compares-cycle",
            message: `对照绕回了自己: ${[...cycle, cycle[0]!].join(" → ")}。对照不是接续，也不能成环`,
            ...(node.file ? { file: node.file } : {}),
          });
        }
      }
      stack.pop();
      onStack[index] = false;
      state[index] = 2;
    };

    for (let index = 0; index < ids.length; index++) {
      if (state[index] === 0) visit(index);
    }
  }

  /**
   * 汇总不能绕回自己。结论收实验，实验的 yields 又产出结论；隔着这几跳指回来仍是环。
   * 汇总不是产出，也不改判决，但互相指没有信息。
   */
  private flagGatherCycles(): void {
    const findings = this.findings();
    const findingIndex = new Map(findings.map((finding) => [finding.id, finding]));
    const state = new Map<string, number>();
    const stack: string[] = [];
    const onStack = new Set<string>();
    const reported = new Set<string>();

    const visit = (id: string): void => {
      state.set(id, 1);
      stack.push(id);
      onStack.add(id);
      const node = this.nodes.get(id);
      const nextIds: string[] = [];
      if (node?.kind === "finding") nextIds.push(...node.gathers);
      else if (node?.kind === "experiment") nextIds.push(...node.yields);
      for (const nextId of [...new Set(nextIds)]) {
        if (!this.nodes.has(nextId)) continue;
        const mark = state.get(nextId) ?? 0;
        if (mark === 0) visit(nextId);
        else if (onStack.has(nextId)) {
          const start = stack.indexOf(nextId);
          const cycle = stack.slice(start);
          const key = [...cycle].sort().join(",");
          if (reported.has(key)) continue;
          reported.add(key);
          const owner = cycle.map((item) => findingIndex.get(item)).find((item) => item !== undefined);
          const anchor = owner ?? findings[0];
          if (!anchor) continue;
          this.issues.push({
            severity: "error",
            code: "gathers-cycle",
            message: `汇总绕回了自己: ${[...cycle, cycle[0]!].join(" → ")}。汇总不是产出，也不能成环`,
            ...(anchor.file ? { file: anchor.file } : {}),
          });
        }
      }
      stack.pop();
      onStack.delete(id);
      state.set(id, 2);
    };

    for (const finding of findings) {
      if ((state.get(finding.id) ?? 0) === 0) visit(finding.id);
    }
  }

  /**
   * 异议不能绕回自己。结论指向提出异议的实验，实验的 yields 又产出结论；
   * 隔着这几跳指回来仍是环。异议不是推翻，也不改判决，但互相指没有信息。
   */
  private flagObjectionCycles(): void {
    const findings = this.findings();
    const findingIndex = new Map(findings.map((finding) => [finding.id, finding]));
    const state = new Map<string, number>();
    const stack: string[] = [];
    const onStack = new Set<string>();
    const reported = new Set<string>();

    const visit = (id: string): void => {
      state.set(id, 1);
      stack.push(id);
      onStack.add(id);
      const node = this.nodes.get(id);
      const nextIds: string[] = [];
      if (node?.kind === "finding") nextIds.push(...node.objects);
      else if (node?.kind === "experiment") nextIds.push(...node.yields);
      for (const nextId of [...new Set(nextIds)]) {
        if (!this.nodes.has(nextId)) continue;
        const mark = state.get(nextId) ?? 0;
        if (mark === 0) visit(nextId);
        else if (onStack.has(nextId)) {
          const start = stack.indexOf(nextId);
          const cycle = stack.slice(start);
          const key = [...cycle].sort().join(",");
          if (reported.has(key)) continue;
          reported.add(key);
          const owner = cycle.map((item) => findingIndex.get(item)).find((item) => item !== undefined);
          const anchor = owner ?? findings[0];
          if (!anchor) continue;
          this.issues.push({
            severity: "error",
            code: "objects-cycle",
            message: `异议绕回了自己: ${[...cycle, cycle[0]!].join(" → ")}。异议不是推翻，也不能成环`,
            ...(anchor.file ? { file: anchor.file } : {}),
          });
        }
      }
      stack.pop();
      onStack.delete(id);
      state.set(id, 2);
    };

    for (const finding of findings) {
      if ((state.get(finding.id) ?? 0) === 0) visit(finding.id);
    }
  }

  /**
   * 收宽不能绕回自己。结论指向实验或另一条结论，实验的 yields 又产出结论；
   * 隔着这几跳指回来仍是环。收宽不是推翻，也不改判决，但互相指没有信息。
   */
  private flagGeneralizeCycles(): void {
    const findings = this.findings();
    const findingIndex = new Map(findings.map((finding) => [finding.id, finding]));
    const state = new Map<string, number>();
    const stack: string[] = [];
    const onStack = new Set<string>();
    const reported = new Set<string>();

    const visit = (id: string): void => {
      state.set(id, 1);
      stack.push(id);
      onStack.add(id);
      const node = this.nodes.get(id);
      const nextIds: string[] = [];
      if (node?.kind === "finding") nextIds.push(...node.generalizes);
      else if (node?.kind === "experiment") nextIds.push(...node.yields);
      for (const nextId of [...new Set(nextIds)]) {
        if (!this.nodes.has(nextId)) continue;
        const mark = state.get(nextId) ?? 0;
        if (mark === 0) visit(nextId);
        else if (onStack.has(nextId)) {
          const start = stack.indexOf(nextId);
          const cycle = stack.slice(start);
          const key = [...cycle].sort().join(",");
          if (reported.has(key)) continue;
          reported.add(key);
          const owner = cycle.map((item) => findingIndex.get(item)).find((item) => item !== undefined);
          const anchor = owner ?? findings[0];
          if (!anchor) continue;
          this.issues.push({
            severity: "error",
            code: "generalizes-cycle",
            message: `收宽绕回了自己: ${[...cycle, cycle[0]!].join(" → ")}。收宽不是推翻，也不是产出，也不能成环`,
            ...(anchor.file ? { file: anchor.file } : {}),
          });
        }
      }
      stack.pop();
      onStack.delete(id);
      state.set(id, 2);
    };

    for (const finding of findings) {
      if ((state.get(finding.id) ?? 0) === 0) visit(finding.id);
    }
  }

  /** 收宽的结论和它指向的局部结果都要有范围。没写范围不是到处成立。 */
  private flagGeneralizeScope(): void {
    for (const finding of this.findings()) {
      if (finding.generalizes.length === 0) continue;
      const missing: string[] = [];
      if (!finding.scope.trim()) missing.push(finding.id);
      for (const id of finding.generalizes) {
        const target = this.nodes.get(id);
        if (target?.kind !== "experiment" && target?.kind !== "finding") continue;
        if (!target.scope.trim()) missing.push(id);
      }
      if (missing.length === 0) continue;
      this.issues.push({
        severity: "error",
        code: "generalizes-scope",
        message: `${finding.id} 在收宽，但范围没写: ${[...new Set(missing)].join("、")}。没写范围不是到处成立，收宽也不是判决`,
        ...(finding.file ? { file: finding.file } : {}),
      });
    }
  }

  /**
   * 收窄不能绕回自己。结论指向实验或另一条结论，实验的 yields 又产出结论；
   * 隔着这几跳指回来仍是环。收窄不是推翻，也不改判决，但互相指没有信息。
   */
  private flagNarrowCycles(): void {
    const findings = this.findings();
    const findingIndex = new Map(findings.map((finding) => [finding.id, finding]));
    const state = new Map<string, number>();
    const stack: string[] = [];
    const onStack = new Set<string>();
    const reported = new Set<string>();

    const visit = (id: string): void => {
      state.set(id, 1);
      stack.push(id);
      onStack.add(id);
      const node = this.nodes.get(id);
      const nextIds: string[] = [];
      if (node?.kind === "finding") nextIds.push(...node.narrows);
      else if (node?.kind === "experiment") nextIds.push(...node.yields);
      for (const nextId of [...new Set(nextIds)]) {
        if (!this.nodes.has(nextId)) continue;
        const mark = state.get(nextId) ?? 0;
        if (mark === 0) visit(nextId);
        else if (onStack.has(nextId)) {
          const start = stack.indexOf(nextId);
          const cycle = stack.slice(start);
          const key = [...cycle].sort().join(",");
          if (reported.has(key)) continue;
          reported.add(key);
          const owner = cycle.map((item) => findingIndex.get(item)).find((item) => item !== undefined);
          const anchor = owner ?? findings[0];
          if (!anchor) continue;
          this.issues.push({
            severity: "error",
            code: "narrows-cycle",
            message: `收窄绕回了自己: ${[...cycle, cycle[0]!].join(" → ")}。收窄不是推翻，也不是产出，也不能成环`,
            ...(anchor.file ? { file: anchor.file } : {}),
          });
        }
      }
      stack.pop();
      onStack.delete(id);
      state.set(id, 2);
    };

    for (const finding of findings) {
      if ((state.get(finding.id) ?? 0) === 0) visit(finding.id);
    }
  }

  /** 收窄的结论自己要有范围。对象没写范围不是到处成立，也不因此拒绝这条边。 */
  private flagNarrowScope(): void {
    for (const finding of this.findings()) {
      if (finding.narrows.length === 0) continue;
      if (finding.scope.trim()) continue;
      this.issues.push({
        severity: "error",
        code: "narrows-scope",
        message: `${finding.id} 在收窄，但自己的范围没写。没写范围不是到处成立，收窄也不是判决`,
        ...(finding.file ? { file: finding.file } : {}),
      });
    }
  }

  /**
   * 顶住不能绕回自己。结论指向反证实验，实验的 yields 又产出结论；
   * 隔着这几跳指回来仍是环。顶住不是异议，也不改判决，但互相指没有信息。
   */
  private flagWithstandCycles(): void {
    const findings = this.findings();
    const findingIndex = new Map(findings.map((finding) => [finding.id, finding]));
    const state = new Map<string, number>();
    const stack: string[] = [];
    const onStack = new Set<string>();
    const reported = new Set<string>();

    const visit = (id: string): void => {
      state.set(id, 1);
      stack.push(id);
      onStack.add(id);
      const node = this.nodes.get(id);
      const nextIds: string[] = [];
      if (node?.kind === "finding") nextIds.push(...node.withstands);
      else if (node?.kind === "experiment") nextIds.push(...node.yields);
      for (const nextId of [...new Set(nextIds)]) {
        if (!this.nodes.has(nextId)) continue;
        const mark = state.get(nextId) ?? 0;
        if (mark === 0) visit(nextId);
        else if (onStack.has(nextId)) {
          const start = stack.indexOf(nextId);
          const cycle = stack.slice(start);
          const key = [...cycle].sort().join(",");
          if (reported.has(key)) continue;
          reported.add(key);
          const owner = cycle.map((item) => findingIndex.get(item)).find((item) => item !== undefined);
          const anchor = owner ?? findings[0];
          if (!anchor) continue;
          this.issues.push({
            severity: "error",
            code: "withstands-cycle",
            message: `顶住绕回了自己: ${[...cycle, cycle[0]!].join(" → ")}。顶住不是推翻，也不是异议，也不能成环`,
            ...(anchor.file ? { file: anchor.file } : {}),
          });
        }
      }
      stack.pop();
      onStack.delete(id);
      state.set(id, 2);
    };

    for (const finding of findings) {
      if ((state.get(finding.id) ?? 0) === 0) visit(finding.id);
    }
  }

  /** 同一条不能既把一次实验记成还没回答的异议，又说已经顶住了它。 */
  private flagWithstandConflicts(): void {
    for (const finding of this.findings()) {
      if (finding.withstands.length === 0) continue;
      const stood = new Set(finding.withstands);
      const open = finding.objects.filter((id) => stood.has(id));
      if (open.length === 0) continue;
      this.issues.push({
        severity: "error",
        code: "withstands-conflict",
        message: `${finding.id} 在顶住 ${open.join("、")}，但又把它们记为异议。顶住不是还没回答的反对`,
        ...(finding.file ? { file: finding.file } : {}),
      });
    }
  }

  /**
   * 打破必须挂在已经推翻了旧结论的那条上。
   * 不把 yields 算成环：产出这条新结论的实验，也可以是打破旧结论的那次。
   * 同一条不能既顶住或异议，又说这次实验把主张打破。被推翻的那条也一样。
   */
  private flagBrokenBy(): void {
    for (const finding of this.findings()) {
      if (finding.brokenBy.length === 0) continue;
      if (finding.supersedes.length === 0) {
        this.issues.push({
          severity: "error",
          code: "broken-without-supersede",
          message: `${finding.id} 记了打破，但没有推翻任何旧结论。没推翻就不是打破`,
          ...(finding.file ? { file: finding.file } : {}),
        });
      }
      const broke = new Set(finding.brokenBy);
      const selfStood = finding.withstands.filter((id) => broke.has(id));
      const selfOpen = finding.objects.filter((id) => broke.has(id));
      if (selfStood.length > 0 || selfOpen.length > 0) {
        const bits = [
          selfStood.length > 0 ? `又顶住 ${selfStood.join("、")}` : "",
          selfOpen.length > 0 ? `又记为异议 ${selfOpen.join("、")}` : "",
        ].filter(Boolean);
        this.issues.push({
          severity: "error",
          code: "broken-conflict",
          message: `${finding.id} 在打破，但${bits.join("，")}。打破不是顶住，也不是还没回答的反对`,
          ...(finding.file ? { file: finding.file } : {}),
        });
      }
      for (const oldId of finding.supersedes) {
        const old = this.nodes.get(oldId);
        if (old?.kind !== "finding") continue;
        const stood = old.withstands.filter((id) => broke.has(id));
        const open = old.objects.filter((id) => broke.has(id));
        if (stood.length === 0 && open.length === 0) continue;
        const bits = [
          stood.length > 0 ? `仍顶住 ${stood.join("、")}` : "",
          open.length > 0 ? `仍把 ${open.join("、")} 记为异议` : "",
        ].filter(Boolean);
        this.issues.push({
          severity: "error",
          code: "broken-conflict",
          message: `${finding.id} 说这些实验打破了 ${oldId}，但 ${oldId} ${bits.join("，")}。打破不是顶住，也不是还没回答的反对`,
          ...(finding.file ? { file: finding.file } : {}),
        });
      }
    }
  }

  /**
   * 排除不能绕回自己。结论指向死路实验，实验的 yields 又产出结论；
   * 隔着这几跳指回来仍是环。排除不是产出。
   */
  private flagRulesOutCycles(): void {
    const findings = this.findings();
    const findingIndex = new Map(findings.map((finding) => [finding.id, finding]));
    const state = new Map<string, number>();
    const stack: string[] = [];
    const onStack = new Set<string>();
    const reported = new Set<string>();

    const visit = (id: string): void => {
      state.set(id, 1);
      stack.push(id);
      onStack.add(id);
      const node = this.nodes.get(id);
      const nextIds: string[] = [];
      if (node?.kind === "finding") nextIds.push(...node.rulesOut);
      else if (node?.kind === "experiment") nextIds.push(...node.yields);
      for (const nextId of [...new Set(nextIds)]) {
        if (!this.nodes.has(nextId)) continue;
        const mark = state.get(nextId) ?? 0;
        if (mark === 0) visit(nextId);
        else if (onStack.has(nextId)) {
          const start = stack.indexOf(nextId);
          const cycle = stack.slice(start);
          const key = [...cycle].sort().join(",");
          if (reported.has(key)) continue;
          reported.add(key);
          const owner = cycle.map((item) => findingIndex.get(item)).find((item) => item !== undefined);
          const anchor = owner ?? findings[0];
          if (!anchor) continue;
          this.issues.push({
            severity: "error",
            code: "rules-out-cycle",
            message: `排除绕回了自己: ${[...cycle, cycle[0]!].join(" → ")}。排除不是产出，也不能成环`,
            ...(anchor.file ? { file: anchor.file } : {}),
          });
        }
      }
      stack.pop();
      onStack.delete(id);
      state.set(id, 2);
    };

    for (const finding of findings) {
      if ((state.get(finding.id) ?? 0) === 0) visit(finding.id);
    }
  }

  /**
   * 排除只指向已经定案否定、而且测量还可信的实验。
   * 同一条不能既排除，又把同一次实验记成异议或顶住。
   */
  private flagRulesOutTargets(): void {
    for (const finding of this.findings()) {
      if (finding.rulesOut.length === 0) continue;
      const ruled = new Set(finding.rulesOut);
      const open = finding.objects.filter((id) => ruled.has(id));
      const stood = finding.withstands.filter((id) => ruled.has(id));
      if (open.length > 0 || stood.length > 0) {
        const bits = [
          open.length > 0 ? `又记为异议 ${open.join("、")}` : "",
          stood.length > 0 ? `又顶住 ${stood.join("、")}` : "",
        ].filter(Boolean);
        this.issues.push({
          severity: "error",
          code: "rules-out-conflict",
          message: `${finding.id} 在排除，但${bits.join("，")}。排除不是还没回答的反对，也不是已经顶住的反证`,
          ...(finding.file ? { file: finding.file } : {}),
        });
      }
      for (const experimentId of finding.rulesOut) {
        const target = this.nodes.get(experimentId);
        if (target?.kind !== "experiment") continue;
        if (target.verdict !== "refute" || !target.final) {
          const mark = `${VERDICT_LABEL[target.verdict]}${target.final ? "·定案" : ""}`;
          this.issues.push({
            severity: "error",
            code: "rules-out-verdict",
            message: `${finding.id} 排除了 ${experimentId}，但它是${mark}。排除只指向已经定案否定的实验`,
            ...(finding.file ? { file: finding.file } : {}),
          });
        }
        const poison = this.poisonHit(experimentId);
        if (poison) {
          const via = poison.id === experimentId ? "" : `，经 ${poison.via.join(" → ")}`;
          this.issues.push({
            severity: "error",
            code: "rules-out-poisoned",
            message: `${finding.id} 排除了 ${experimentId}${via}，但这测量不可信。坏测量不是一条死路`,
            ...(finding.file ? { file: finding.file } : {}),
          });
        }
      }
    }
  }

  /** 同一条不能既收宽又收窄同一个对象，也不能边收窄边推翻它。 */
  private flagNarrowConflicts(): void {
    for (const finding of this.findings()) {
      if (finding.narrows.length === 0) continue;
      const narrowed = new Set(finding.narrows);
      const bothWays = finding.generalizes.filter((id) => narrowed.has(id));
      const voided = finding.supersedes.filter((id) => narrowed.has(id));
      if (bothWays.length === 0 && voided.length === 0) continue;
      const bits = [
        bothWays.length > 0 ? `又收宽 ${bothWays.join("、")}` : "",
        voided.length > 0 ? `又推翻 ${voided.join("、")}` : "",
      ].filter(Boolean);
      this.issues.push({
        severity: "error",
        code: "narrows-conflict",
        message: `${finding.id} 在收窄，但${bits.join("，")}。收窄不是收宽，也不是推翻`,
        ...(finding.file ? { file: finding.file } : {}),
      });
    }
  }

  /** 观察和检验不能是同一个实验：那会把「要解释的现象」和「对解释的检验」缠成环。 */
  private flagExplanationCycles(): void {
    for (const hypothesis of this.hypotheses()) {
      for (const observationId of hypothesis.of) {
        const observation = this.nodes.get(observationId);
        if (observation?.kind !== "experiment") continue;
        if (!observation.hypothesis.includes(hypothesis.id)) continue;
        this.issues.push({
          severity: "error",
          code: "explains-cycle",
          message: `${hypothesis.id}.of 指向 ${observation.id}，但该实验正在检验这条假设。观察和检验不能是同一个实验`,
          ...(hypothesis.file ? { file: hypothesis.file } : {}),
        });
      }
    }
  }

  private buildSuperseded(): void {
    for (const node of this.nodes.values()) {
      if (node.kind !== "finding") continue;
      for (const target of node.supersedes) {
        if (!this.nodes.has(target)) continue;
        const list = this.supersededIndex.get(target);
        if (list) list.push(node.id);
        else this.supersededIndex.set(target, [node.id]);
      }
    }
  }

  node(id: string): AnyNode | undefined {
    return this.nodes.get(id);
  }

  require(id: string): AnyNode {
    const node = this.nodes.get(id);
    if (!node) throw new CairnError("not-found", `找不到节点: ${id}`);
    return node;
  }

  byKind(kind: Kind): AnyNode[] {
    return [...this.nodes.values()].filter((node) => node.kind === kind);
  }

  directions(): DirectionNode[] {
    return this.byKind("direction") as DirectionNode[];
  }

  hypotheses(): HypothesisNode[] {
    return this.byKind("hypothesis") as HypothesisNode[];
  }

  experiments(): ExperimentNode[] {
    return this.byKind("experiment") as ExperimentNode[];
  }

  blockers(): BlockerNode[] {
    return this.byKind("blocker") as BlockerNode[];
  }

  findings(): FindingNode[] {
    return this.byKind("finding") as FindingNode[];
  }

  /** 精确匹配 id / 标题 / 别名；返回全部同键候选。 */
  findExact(input: string): AnyNode[] {
    const raw = input.trim();
    if (!raw) return [];
    const key = normalizeRef(raw);
    const byId = this.normalizedIdIndex.get(key) ?? [];
    if (byId.length > 0) return byId.map((id) => this.nodes.get(id)!).filter(Boolean);

    const candidates = new Set<string>();
    for (const id of this.titleIndex.get(key) ?? []) candidates.add(id);
    for (const id of this.aliasIndex.get(key) ?? []) candidates.add(id);
    return [...candidates].map((id) => this.nodes.get(id)!).filter(Boolean);
  }

  isSuperseded(id: string): boolean {
    return this.supersededIndex.has(id);
  }

  supersededBy(id: string): string[] {
    return [...(this.supersededIndex.get(id) ?? [])];
  }

  /** 把这次实验收进汇总的结论，按 id 排序。汇总不是产出。 */
  gatheredBy(experimentId: string): FindingNode[] {
    return this.findings()
      .filter((finding) => finding.gathers.includes(experimentId))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  /** 还没回答这次实验所提异议的结论，按 id 排序。异议不是推翻。 */
  objectedBy(experimentId: string): FindingNode[] {
    return this.findings()
      .filter((finding) => finding.objects.includes(experimentId))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  /** 把这个实验或这条结论收得更宽的结论，按 id 排序。收宽不是推翻。 */
  generalizedBy(targetId: string): FindingNode[] {
    return this.findings()
      .filter((finding) => finding.generalizes.includes(targetId))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  /** 把这个实验或这条结论收得更窄的结论，按 id 排序。收窄不是推翻。 */
  narrowedBy(targetId: string): FindingNode[] {
    return this.findings()
      .filter((finding) => finding.narrows.includes(targetId))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  /** 已经顶住这次实验所提反证的结论，按 id 排序。顶住不是异议。 */
  withstoodBy(experimentId: string): FindingNode[] {
    return this.findings()
      .filter((finding) => finding.withstands.includes(experimentId))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  /** 把这次实验记为打破旧结论的那次的结论，按 id 排序。打破不是推翻本身。 */
  brokenByFindings(experimentId: string): FindingNode[] {
    return this.findings()
      .filter((finding) => finding.brokenBy.includes(experimentId))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  /** 把这次实验标成别再走的死路的结论，按 id 排序。排除不是顶住。 */
  ruledOutBy(experimentId: string): FindingNode[] {
    return this.findings()
      .filter((finding) => finding.rulesOut.includes(experimentId))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  /**
   * 哪些实验被记为打破了这条结论。
   * 边写在推翻它的那条新结论上，这里只是读出来。
   */
  brokenFor(findingId: string): { experimentId: string; findingId: string }[] {
    const out: { experimentId: string; findingId: string }[] = [];
    for (const finding of this.findings()) {
      if (!finding.supersedes.includes(findingId)) continue;
      for (const experimentId of finding.brokenBy) {
        out.push({ experimentId, findingId: finding.id });
      }
    }
    return out.sort(
      (left, right) =>
        left.experimentId.localeCompare(right.experimentId) || left.findingId.localeCompare(right.findingId),
    );
  }

  /** 把这次实验当成对照的实验，按 id 排序。对照不是子节点。 */
  comparedBy(experimentId: string): ExperimentNode[] {
    return this.experiments()
      .filter((experiment) => experiment.against.includes(experimentId))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  /** 接着做这个节点的实验，按 id 排序。接着做不是子节点，也不是 --from 的入边。 */
  resumedBy(targetId: string): ExperimentNode[] {
    return this.experiments()
      .filter((experiment) => experiment.continues.includes(targetId))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  /** 看见这个节点才做的实验，按 id 排序。来源不是子节点。 */
  inspiredFrom(sourceId: string): ExperimentNode[] {
    return this.experiments()
      .filter((experiment) => experiment.inspiredBy.includes(sourceId))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  /** 把这个节点再做一遍的实验，按 id 排序。复现不是子节点。 */
  replicatedBy(targetId: string): ExperimentNode[] {
    return this.experiments()
      .filter((experiment) => experiment.replicates.includes(targetId))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  /** 用了这个节点的结果的实验，按 id 排序。用过不是前提，也不是子节点。 */
  usedBy(targetId: string): ExperimentNode[] {
    return this.experiments()
      .filter((experiment) => experiment.uses.includes(targetId))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  /** 做工依靠这个节点还成立的实验，按 id 排序。依靠不是前提，也不是子节点。 */
  reliedBy(targetId: string): ExperimentNode[] {
    return this.experiments()
      .filter((experiment) => experiment.reliesOn.includes(targetId))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  /** 把这个观察当成要解释的对象的假设，按 id 排序。 */
  alternativesOf(observationId: string): HypothesisNode[] {
    return this.hypotheses()
      .filter((hypothesis) => hypothesis.of.includes(observationId))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  /**
   * 同一观察下各解释的派生状态。
   * winner 只在「恰好一支已支持、其余都已证伪」时出现。
   * exhausted 是这些解释都已证伪，观察本身并不因此被判死。
   */
  observationRead(observationId: string): ObservationRead | null {
    const alternatives = this.alternativesOf(observationId).map((hypothesis) => ({
      id: hypothesis.id,
      title: hypothesis.title,
      status: this.hypothesisStatus(hypothesis.id),
    }));
    if (alternatives.length === 0) return null;
    const supported = alternatives.filter((item) => item.status === "supported");
    const refuted = alternatives.filter((item) => item.status === "refuted");
    return {
      observationId,
      alternatives,
      winnerId:
        supported.length === 1 && refuted.length === alternatives.length - 1 ? supported[0]!.id : null,
      exhausted: refuted.length === alternatives.length,
    };
  }

  hypothesisStatus(id: string): HypothesisStatus {
    const experiments = this.experiments().filter((experiment) => experiment.hypothesis.includes(id));
    let supported = false;
    let refuted = false;
    for (const experiment of experiments) {
      if (!experiment.final) continue;
      if (this.poisonHit(experiment.id)) continue;
      if (experiment.verdict === "support") supported = true;
      if (experiment.verdict === "refute") refuted = true;
    }
    if (supported && refuted) return "mixed";
    if (refuted) return "refuted";
    if (supported) return "supported";
    return "open";
  }

  experimentsForHypothesis(id: string): ExperimentNode[] {
    return this.experiments().filter((experiment) => experiment.hypothesis.includes(id));
  }

  experimentsForDirection(id: string): ExperimentNode[] {
    return this.experiments().filter((experiment) => experiment.direction.includes(id));
  }

  blockersForDirection(id: string): BlockerNode[] {
    const direction = this.nodes.get(id);
    if (!direction || direction.kind !== "direction") return [];
    return direction.hits
      .map((blockerId) => this.nodes.get(blockerId))
      .filter((node): node is BlockerNode => node?.kind === "blocker");
  }

  yieldedBy(findingId: string): ExperimentNode[] {
    return this.experiments().filter((experiment) => experiment.yields.includes(findingId));
  }

  /** from 指向这条实验的实验（接续入边）。 */
  continuedBy(experimentId: string): ExperimentNode[] {
    return this.experiments().filter((experiment) => experiment.from.includes(experimentId));
  }

  usersOfPremise(findingId: string): AnyNode[] {
    return [...this.nodes.values()].filter((node) => {
      if (node.kind === "experiment" || node.kind === "finding" || node.kind === "direction") {
        return node.assumes.includes(findingId);
      }
      return false;
    });
  }

  blockerState(id: string): BlockerState {
    const blocker = this.require(id);
    if (blocker.kind !== "blocker") throw new CairnError("not-blocker", `${id} 不是卡点`);
    const resolvers = blocker.resolvedBy
      .map((resolverId) => this.nodes.get(resolverId))
      .filter((node): node is AnyNode => Boolean(node));
    const supersededResolvers = resolvers
      .filter((node) => node.kind === "finding" && this.isSuperseded(node.id))
      .map((node) => node.id);

    if (blocker.status === "open") {
      return { declared: "open", effective: "open", resolvers, supersededResolvers };
    }
    if (blocker.resolvedBy.length === 0) {
      return {
        declared: "resolved",
        effective: "resolved",
        resolvers,
        supersededResolvers,
        note: "已标为解掉，但没有记录 resolvedBy",
      };
    }
    const valid = resolvers.filter(
      (node) => !(node.kind === "finding" && this.isSuperseded(node.id)),
    );
    if (valid.length > 0) {
      return {
        declared: "resolved",
        effective: "resolved",
        resolvers,
        supersededResolvers,
        ...(supersededResolvers.length > 0 ? { note: `部分解药已作废: ${supersededResolvers.join(", ")}` } : {}),
      };
    }
    const allMissing = resolvers.length === 0;
    return {
      declared: "resolved",
      effective: "dubious",
      resolvers,
      supersededResolvers,
      note: allMissing ? "resolvedBy 指向的节点不存在" : "解掉它的结论已作废",
    };
  }

  conditionDiffs(conditions: readonly string[]): ConditionDiff[] {
    const actual = new Map<string, string>();
    for (const condition of conditions) {
      const index = condition.indexOf("=");
      if (index <= 0) continue;
      actual.set(condition.slice(0, index).trim(), condition.slice(index + 1).trim());
    }

    const diffs: ConditionDiff[] = [];
    for (const [axis, expected] of Object.entries(this.store.config.conditions)) {
      const value = actual.get(axis);
      if (value === undefined) diffs.push({ axis, expected, status: "missing" });
      else if (value !== expected) diffs.push({ axis, expected, actual: value, status: "differs" });
    }
    for (const [axis, value] of actual) {
      if (!Object.prototype.hasOwnProperty.call(this.store.config.conditions, axis)) {
        diffs.push({ axis, expected: "", actual: value, status: "untracked" });
      }
    }
    return diffs;
  }

  stalePremisesFor(node: AnyNode): StalePremise[] {
    if (!("assumes" in node)) return [];
    const out: StalePremise[] = [];
    for (const premiseId of node.assumes) {
      if (!this.isSuperseded(premiseId)) continue;
      const premise = this.nodes.get(premiseId);
      out.push({
        id: premiseId,
        title: premise?.title ?? "(缺失)",
        supersededBy: this.supersededBy(premiseId),
      });
    }
    return out;
  }

  reopenSignals(node: AnyNode): ReopenSignals {
    const resolvedBlockers: ResolvedBlockerInfo[] = [];
    const isBlockedExperiment = node.kind === "experiment" && node.verdict === "blocked";
    const isDeadDirection = node.kind === "direction" && node.status === "dead";
    if (isBlockedExperiment || isDeadDirection) {
      for (const blockerId of node.hits) {
        const blocker = this.nodes.get(blockerId);
        if (!blocker || blocker.kind !== "blocker") continue;
        const state = this.blockerState(blockerId);
        if (state.effective === "resolved") {
          resolvedBlockers.push({
            id: blocker.id,
            title: blocker.title,
            by: state.resolvers.map((resolver) => resolver.id),
          });
        }
      }
    }

    const stalePremises = this.stalePremisesFor(node);
    const conditionDiffs =
      node.kind === "experiment" || node.kind === "finding" ? this.conditionDiffs(node.conditions) : [];
    const poisonedEvidence =
      node.kind === "experiment" || node.kind === "finding" || node.kind === "direction"
        ? this.poisonHit(node.id)
        : null;

    return {
      retryable: resolvedBlockers.length > 0,
      resolvedBlockers,
      stalePremises,
      conditionDiffs,
      poisonedEvidence,
    };
  }

  /**
   * 这次测量能不能拿来判生死。
   * 实验自己标了 poisoned，或它 assumes 的结论只由这类实验产出。不沿 from 传染：
   * 接续是一次新测量。环返回 null，不当成不可信，避免把自己算成自己的证据。
   */
  poisonHit(id: string): PoisonHit | null {
    return this.poisonVisit(id, new Set());
  }

  private poisonVisit(id: string, stack: Set<string>): PoisonHit | null {
    if (this.poisonMemo.has(id)) return this.poisonMemo.get(id) ?? null;
    if (stack.has(id)) return null;
    const node = this.nodes.get(id);
    if (!node) return null;
    stack.add(id);
    const hit = this.poisonOf(node, stack);
    stack.delete(id);
    this.poisonMemo.set(id, hit);
    return hit;
  }

  private poisonOf(node: AnyNode, stack: Set<string>): PoisonHit | null {
    if (node.kind === "experiment" && node.evidenceStatus === "poisoned") {
      const poisonScope = node.poisonScope.trim();
      return {
        id: node.id,
        title: node.title,
        reason: node.poisonReason,
        poisonedBy: [...node.poisonedBy],
        ...(poisonScope ? { poisonScope } : {}),
        via: [],
      };
    }
    if (node.kind === "finding") {
      const yielders = this.yieldedBy(node.id).sort((left, right) => left.id.localeCompare(right.id));
      if (yielders.length > 0) {
        const hits = yielders.map((experiment) => this.poisonVisit(experiment.id, stack));
        if (hits.every((item) => item !== null)) {
          const yielder = yielders[0]!;
          const first = hits[0]!;
          return { ...first, via: [yielder.id, ...first.via] };
        }
      }
      return this.poisonThrough(node.assumes, stack);
    }
    if (node.kind === "experiment" || node.kind === "direction") {
      return this.poisonThrough(node.assumes, stack);
    }
    return null;
  }

  private poisonThrough(ids: readonly string[], stack: Set<string>): PoisonHit | null {
    for (const id of ids) {
      const hit = this.poisonVisit(id, stack);
      if (hit) return { ...hit, via: [id, ...hit.via] };
    }
    return null;
  }

  /** 任一重开信号（卡点已解 / 前提作废 / 条件变化 / 测量不可信）。 */
  hasReopenSignal(node: AnyNode): boolean {
    const signals = this.reopenSignals(node);
    return (
      signals.retryable ||
      signals.stalePremises.length > 0 ||
      signals.conditionDiffs.some((diff) => diff.status === "differs") ||
      signals.poisonedEvidence !== null
    );
  }

  coverage(): Coverage {
    const experiments = this.experiments();
    const adjudicated = experiments.filter(
      (experiment) => experiment.verdict !== "open" && experiment.verdict !== "untriaged",
    ).length;
    const percent =
      experiments.length === 0
        ? 100
        : Math.round((adjudicated / experiments.length) * 1000) / 10;
    return {
      total: experiments.length,
      adjudicated,
      percent,
    };
  }

  /** 卡点“挡住”的数量：blocked 实验 + dead 方向。 */
  blockedCount(blockerId: string): number {
    let count = 0;
    for (const experiment of this.experiments()) {
      if (experiment.verdict === "blocked" && experiment.hits.includes(blockerId)) count++;
    }
    for (const direction of this.directions()) {
      if (direction.status === "dead" && direction.hits.includes(blockerId)) count++;
    }
    return count;
  }

  nodesHittingBlocker(blockerId: string): { experiments: ExperimentNode[]; directions: DirectionNode[] } {
    return {
      experiments: this.experiments().filter((experiment) => experiment.hits.includes(blockerId)),
      directions: this.directions().filter((direction) => direction.hits.includes(blockerId)),
    };
  }

  /** 起点到目标的最短路线（沿 from / 检验假设 / 属于方向 / 产出 反向）。 */
  pathTo(targetId: string): AnyNode[] {
    const target = this.require(targetId);
    const predecessors = (node: AnyNode): string[] => {
      switch (node.kind) {
        case "experiment":
          return [...node.from, ...node.hypothesis, ...node.direction];
        case "hypothesis":
          return [...node.direction];
        case "finding":
          return this.yieldedBy(node.id).map((experiment) => experiment.id);
        default:
          return [];
      }
    };

    const chain: AnyNode[] = [target];
    const visited = new Set<string>([target.id]);
    let current = target;
    for (let depth = 0; depth < 100; depth++) {
      const nextId = predecessors(current).filter((id) => this.nodes.has(id) && !visited.has(id)).sort()[0];
      if (!nextId) break;
      const next = this.nodes.get(nextId)!;
      chain.unshift(next);
      visited.add(next.id);
      current = next;
    }
    return chain;
  }

  duplicateBlockerPairs(threshold = 0.6): Array<{ a: string; b: string; score: number }> {
    return similarTitlePairs(
      this.blockers().map((blocker) => ({ id: blocker.id, title: blocker.title })),
      threshold,
    );
  }

  duplicateExperimentPairs(threshold = 0.6): Array<{ a: string; b: string; score: number }> {
    return similarTitlePairs(
      this.experiments().map((experiment) => ({ id: experiment.id, title: experiment.title })),
      threshold,
    );
  }

  /** 新实验（未判读 / 进行中）疑似重复：命中已有定案否定的标题或同一个卡点。 */
  duplicateNewExperiments(threshold = 0.6): DuplicateExperiment[] {
    const experiments = this.experiments();
    const refutes = experiments.filter(
      (experiment) => experiment.verdict === "refute" && experiment.final,
    );
    const fresh = experiments.filter(
      (experiment) => experiment.verdict === "open" || experiment.verdict === "untriaged",
    );
    if (fresh.length === 0 || refutes.length === 0) return [];

    const matches = new Map<string, Set<string>>();
    const reasons = new Map<string, Set<"title" | "blocker">>();
    const add = (id: string, otherId: string, reason: "title" | "blocker") => {
      let set = matches.get(id);
      if (!set) {
        set = new Set();
        matches.set(id, set);
      }
      set.add(otherId);
      let reasonSet = reasons.get(id);
      if (!reasonSet) {
        reasonSet = new Set();
        reasons.set(id, reasonSet);
      }
      reasonSet.add(reason);
    };

    const byBlocker = new Map<string, string[]>();
    for (const experiment of refutes) {
      for (const blockerId of experiment.hits) {
        const list = byBlocker.get(blockerId);
        if (list) list.push(experiment.id);
        else byBlocker.set(blockerId, [experiment.id]);
      }
    }
    for (const experiment of fresh) {
      for (const blockerId of experiment.hits) {
        for (const refuteId of byBlocker.get(blockerId) ?? []) add(experiment.id, refuteId, "blocker");
      }
    }

    const combined = [...fresh, ...refutes].map((experiment) => ({ id: experiment.id, title: experiment.title }));
    const refuteIds = new Set(refutes.map((experiment) => experiment.id));
    const freshIds = new Set(fresh.map((experiment) => experiment.id));
    for (const pair of similarTitlePairs(combined, threshold)) {
      if (freshIds.has(pair.a) && refuteIds.has(pair.b)) add(pair.a, pair.b, "title");
      if (freshIds.has(pair.b) && refuteIds.has(pair.a)) add(pair.b, pair.a, "title");
    }

    return fresh
      .filter((experiment) => matches.has(experiment.id))
      .map((experiment) => {
        const reasonSet = reasons.get(experiment.id)!;
        return {
          id: experiment.id,
          matches: [...matches.get(experiment.id)!].sort(),
          reason: reasonSet.size > 1 ? "both" : (reasonSet.values().next().value ?? "title"),
        } as DuplicateExperiment;
      });
  }

  /** 邻域：用于 render --direction / --blocker。 */
  neighborhoodForDirection(directionId: string): Set<string> {
    const direction = this.require(directionId);
    if (direction.kind !== "direction") throw new CairnError("not-direction", `${directionId} 不是方向`);
    const ids = new Set<string>([direction.id]);
    for (const hypothesis of this.hypotheses()) {
      if (hypothesis.direction.includes(direction.id)) ids.add(hypothesis.id);
    }
    for (const experiment of this.experimentsForDirection(direction.id)) {
      ids.add(experiment.id);
      for (const id of [
        ...experiment.hypothesis,
        ...experiment.from,
        ...experiment.against,
        ...experiment.inspiredBy,
        ...experiment.replicates,
        ...experiment.uses,
        ...experiment.reliesOn,
      ]) {
        ids.add(id);
      }
      for (const id of [...experiment.hits, ...experiment.yields, ...experiment.assumes]) ids.add(id);
    }
    for (const id of [...direction.hits, ...direction.needs, ...direction.assumes]) ids.add(id);
    for (const id of [...ids]) {
      const node = this.nodes.get(id);
      if (node?.kind === "finding") {
        for (const superseder of this.supersededBy(id)) ids.add(superseder);
      }
    }
    return ids;
  }

  neighborhoodForBlocker(blockerId: string): Set<string> {
    const blocker = this.require(blockerId);
    if (blocker.kind !== "blocker") throw new CairnError("not-blocker", `${blockerId} 不是卡点`);
    const ids = new Set<string>([blocker.id, ...blocker.resolvedBy]);
    const hits = this.nodesHittingBlocker(blocker.id);
    for (const experiment of hits.experiments) {
      ids.add(experiment.id);
      for (const id of [
        ...experiment.direction,
        ...experiment.hypothesis,
        ...experiment.from,
        ...experiment.against,
        ...experiment.inspiredBy,
        ...experiment.replicates,
        ...experiment.uses,
        ...experiment.reliesOn,
        ...experiment.yields,
        ...experiment.assumes,
      ]) {
        ids.add(id);
      }
      const direction = experiment.direction[0];
      if (direction) {
        const node = this.nodes.get(direction);
        if (node?.kind === "direction") {
          for (const id of [...node.hits, ...node.needs]) ids.add(id);
        }
      }
    }
    for (const direction of hits.directions) {
      ids.add(direction.id);
      for (const id of [...direction.needs, ...direction.assumes]) ids.add(id);
    }
    return ids;
  }

  /** doctor 用的不变式扫描。 */
  invariantIssues(): LoadIssue[] {
    const issues: LoadIssue[] = [];
    for (const node of this.nodes.values()) {
      if (node.kind === "experiment") {
        if (node.verdict === "refute" && node.final) {
          if (node.conditions.length === 0) {
            issues.push(issue(node, "error", "final-refute-no-conditions", `${node.id}: 定案否定缺少 conditions`));
          }
          if (node.evidence.length === 0) {
            issues.push(issue(node, "error", "final-refute-no-evidence", `${node.id}: 定案否定缺少 evidence`));
          }
        }
        if (node.verdict === "blocked" && node.hits.length === 0) {
          issues.push(issue(node, "error", "blocked-no-blocker", `${node.id}: 被卡住但没有 hits`));
        }
        if (node.verdict === "inconclusive" && !node.result.trim() && !stripHeading(node.body)) {
          issues.push(issue(node, "warning", "inconclusive-no-reason", `${node.id}: inconclusive 没写原因`));
        }
        if (node.final && node.verdict === "support" && node.evidence.length === 0) {
          issues.push(issue(node, "warning", "final-support-no-evidence", `${node.id}: 定案支持没有 evidence`));
        }
        for (const [index, run] of node.runs.entries()) {
          if (!run.pointer.trim()) {
            issues.push(
              issue(
                node,
                "warning",
                "run-no-pointer",
                `${node.id}: 第 ${index + 1} 条跑的记录（${run.status}${run.where ? `@${run.where}` : ""}）没有日志指针`,
              ),
            );
          }
        }
        if (node.evidenceStatus === "poisoned") {
          if (!node.poisonReason.trim()) {
            issues.push(issue(node, "error", "poison-reason", `${node.id}: 测量不可信但没有 poisonReason`));
          }
          if (node.poisonedBy.length === 0) {
            issues.push(issue(node, "error", "poison-by", `${node.id}: 测量不可信但没有 poisonedBy`));
          }
          for (const findingId of node.poisonedBy) {
            const target = this.nodes.get(findingId);
            if (target && target.kind !== "finding") {
              issues.push(
                issue(node, "error", "poison-by-kind", `${node.id}: poisonedBy 必须指向结论，${findingId} 是${target.kind}`),
              );
            }
          }
        } else if (node.poisonedBy.length > 0 || node.poisonReason.trim() || node.poisonScope.trim()) {
          issues.push(
            issue(
              node,
              "error",
              "poison-fields",
              `${node.id}: 干净的实验不能带 poisonedBy / poisonReason / poisonScope`,
            ),
          );
        }
      } else if (node.kind === "blocker") {
        if (node.status === "resolved" && node.resolvedBy.length === 0) {
          issues.push(issue(node, "warning", "resolved-no-resolver", `${node.id}: 已解但没有 resolvedBy`));
        }
        const state = this.blockerState(node.id);
        if (state.effective === "dubious") {
          issues.push(issue(node, "warning", "dubious-resolution", `${node.id}: ${state.note ?? "解药失效"}`));
        }
      } else if (node.kind === "hypothesis") {
        if (this.experimentsForHypothesis(node.id).length === 0) {
          issues.push(issue(node, "warning", "orphan-hypothesis", `${node.id}: 还没有实验检验它`));
        }
      } else if (node.kind === "direction") {
        for (const needId of node.needs) {
          if (this.isSuperseded(needId)) {
            issues.push(issue(node, "warning", "needs-superseded", `${node.id}: 需要的前提 ${needId} 已作废`));
          }
        }
      } else if (node.kind === "finding") {
        if (node.supersedes.includes(node.id)) {
          issues.push(issue(node, "error", "self-supersede", `${node.id}: 结论推翻自己`));
        }
        if (node.gathers.includes(node.id)) {
          issues.push(issue(node, "error", "self-gather", `${node.id}: 结论汇总自己`));
        }
        if (node.objects.includes(node.id)) {
          issues.push(issue(node, "error", "self-object", `${node.id}: 结论反对自己`));
        }
        if (node.withstands.includes(node.id)) {
          issues.push(issue(node, "error", "self-withstand", `${node.id}: 结论顶住自己`));
        }
        if (node.brokenBy.includes(node.id)) {
          issues.push(issue(node, "error", "self-break", `${node.id}: 结论打破自己`));
        }
        if (node.rulesOut.includes(node.id)) {
          issues.push(issue(node, "error", "self-rules-out", `${node.id}: 结论排除自己`));
        }
      }
    }

    for (const pair of this.duplicateBlockerPairs()) {
      issues.push({
        severity: "warning",
        code: "duplicate-blocker",
        message: `疑似重复卡点: ${pair.a} / ${pair.b}（相似度 ${pair.score.toFixed(2)}）`,
      });
    }

    return issues;
  }
}

function pushIndex(index: Map<string, string[]>, key: string, id: string): void {
  if (!key) return;
  const list = index.get(key);
  if (list) list.push(id);
  else index.set(key, [id]);
}

function issue(node: AnyNode, severity: "error" | "warning", code: string, message: string): LoadIssue {
  return { severity, code, message, ...(node.file ? { file: node.file } : {}), details: { id: node.id } };
}

export { normalizeRef };
