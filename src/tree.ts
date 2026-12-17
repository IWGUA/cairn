/**
 * cairn-tree：把 cairn 两层属性图投影成 thesis-tree（Research Notes Tree）兼容的单亲树。
 *
 * 上游：https://github.com/bangyou0912/obsidian-research-notes-tree
 * （Obsidian 社区页：https://community.obsidian.md/plugins/thesis-tree 。格式依赖，不是代码依赖：
 * 不 vendoring、不 import 上游代码，只生成与其 frontmatter 契约兼容的 Markdown；上游改名/删字段
 * 或语义时须同步本文件。下游集成通知已发上游 Issue #2，请求把下述契约当兼容面维护。）
 *
 * 插件契约（id: thesis-tree，main.js 已核对，2026-12-17 对 v0.5.0）：
 * - TYPES = motivation → constraint → objective → method → experiment；
 *   childTypesOf: motivation→[constraint]，constraint→[objective]，
 *   objective→[method]，method→[method, experiment]，experiment→[]。
 * - FIELDS（必填带 *）：motivation.problem* / evidence；
 *   constraint.items*(list) / origin；objective.metric* / direction*(higher|lower) / baseline；
 *   method.idea* / hypothesis；experiment.setup / result* / verdict*(supports|refutes|inconclusive)。
 * - 汇出论文大纲只认正文 `## Paper paragraph`（或 `## 論文段落`）到下一个同级及以上标题之间的文字；
 *   缺这一节时主线全标「待写」。每个生成笔记都写这一节，内容只用节点已有文字，没有就写「待补」。
 * - STATUSES = exploring / main / validated / abandoned；兄弟排序 rank: main=0, validated=0,
 *   exploring=1, abandoned=2，再按创建时间。collect() 只按 parent 链接建树，不校验类型链，
 *   因此下述偏离可以渲染（只是插件 UI 的“新增子节点”菜单不提供该组合）：
 *
 * 偏离插件类型链（有意为之，见 README）：
 * - synthetic objective 直挂 motivation，而非挂到某个 constraint 下。
 *   原因：方向的 goal 不属于任何单个卡点；多卡点时挂哪一个是任意的，无卡点时还要凭空造节点。
 * - blocker→constraint 为叶节点（插件链中 constraint 的子节点应为 objective），
 *   因为同一方向有多个卡点，而 objective 只有一个，不可能同时是每个卡点的子节点。
 *
 * 状态映射（cairn 派生状态 → thesis 四态）：
 * - direction: active→main, paused→exploring, dead→abandoned(reason=hits/最近结论), done→validated
 * - hypothesis: supported→validated, refuted→abandoned(reason=定案 refute 实验的
 *   conditions+result 首句), mixed→main, open→exploring
 * - experiment: support→validated; refute 且 final→abandoned(reason=conditions+result 首句);
 *   refute 非 final / inconclusive / untriaged→exploring; blocked→exploring 且
 *   next="解卡点: <卡点标题>"; open→main
 * - blocker: 有效已解→validated, 未解→exploring, 解药失效(dubious)→exploring 且正文注明
 * - synthetic objective 继承所属方向的 direction 状态；合成桶 / 未归属方向 motivation 为 exploring。
 * - status_date 取节点 date；hypothesis 取其实验最新 date。
 *
 * 本模块只读所在项目的 `.cairn/`，绝不写 `.cairn`；输出全部进目标目录。
 * 唯一例外是 setPlanMarker()：只在方向节点 frontmatter 增删一行 `plan: true`（开发计划标记）。
 * 独立实现：只依赖 Node/Bun 内置模块与 `.cairn/nodes/*.md` 节点文件格式契约，
 * 不 import cairn 的 Session / Store / Graph / model（读图、派生状态都在本文件内）。
 * 唯一例外是证据指针解析：正文 References 的「（缺失）」判断复用 evidence.ts 的
 * resolveEvidencePointer，并用 store.ts 的 loadConfig 只读一次 `.cairn/config.json`
 * 的 evidenceRoots，与 doctor 同一套指针解析；不实例化 Store，不借它读图。
 */

import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { resolveEvidencePointer } from "./evidence.ts";
import { loadConfig, type TrailConfig } from "./store.ts";

// ---------------------------------------------------------------------------
// 独立错误与本地节点契约（不依赖 cairn 的 Session / Store / Graph / model）
// ---------------------------------------------------------------------------

export class TreeError extends Error {
  readonly code: string;
  readonly exitCode = 1;
  readonly details?: unknown;

  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = "TreeError";
    this.code = code;
    this.details = details;
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function todayIso(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export const TREE_DATA_DIR = ".cairn";

export const TREE_KINDS = ["direction", "hypothesis", "experiment", "blocker", "finding"] as const;
export type Kind = (typeof TREE_KINDS)[number];
export type Verdict = "support" | "refute" | "inconclusive" | "blocked" | "open" | "untriaged";
export type DirectionStatus = "active" | "paused" | "dead" | "done";
export type BlockerType = "mechanism" | "environment" | "resource" | "tooling" | "knowledge" | "unknown";
export type BlockerStatus = "open" | "resolved";

export interface NodeBase {
  id: string;
  kind: Kind;
  title: string;
  aliases: string[];
  date: string;
  body: string;
  file?: string;
  extra: Record<string, unknown>;
}

export interface DirectionNode extends NodeBase {
  kind: "direction";
  goal: string;
  status: DirectionStatus;
  needs: string[];
  hits: string[];
  assumes: string[];
  conditions: string[];
}

export interface HypothesisNode extends NodeBase {
  kind: "hypothesis";
  direction: string[];
  /** 要解释的观察（实验或方向）。空数组表示没有。 */
  of: string[];
  conditions: string[];
}

export interface ExperimentNode extends NodeBase {
  kind: "experiment";
  direction: string[];
  hypothesis: string[];
  from: string[];
  /** 对照的实验。不是父子。空数组表示没有。 */
  against: string[];
  /** 看见谁才做的这次。不是父子。空数组表示没有。 */
  inspiredBy: string[];
  /** 这次接着做谁。不是 from，也不是父子。空数组表示没有。 */
  continues: string[];
  /** 这次在复现谁。不是父子。空数组表示没有。 */
  replicates: string[];
  /** 这次用了谁的结果。不是前提，也不是父子。空数组表示没有。 */
  uses: string[];
  /** 这次做工依靠谁还成立。不是前提，也不是父子。空数组表示没有。 */
  reliesOn: string[];
  /** 这次实验实际跑过的记录。不是证据，也不是判决。空数组表示没有。 */
  runs: TreeRun[];
  /** 这次实验产出的文件。不是证据，也不是跑的记录。空数组表示没有。 */
  artifacts: TreeArtifact[];
  method: string;
  /** 什么情况算这次做完。不是判决。空串表示没有。 */
  exitCriteria: string;
  /** 这次结果在哪一段成立。不是判决。空串表示没有，也不表示到处成立。 */
  scope: string;
  /** 这次结果的把握。不是判决。空串表示没写，也不表示 medium。 */
  confidence: string;
  conditions: string[];
  result: string;
  verdict: Verdict;
  final: boolean;
  hits: string[];
  yields: string[];
  assumes: string[];
  evidence: string[];
  commit: string;
  /** clean 或缺省表示测量可用。poisoned 不改 verdict。 */
  evidenceStatus: "clean" | "poisoned";
  poisonedBy: string[];
  poisonReason: string;
  /** 坏测量落在哪一段。不是结果的适用范围。空串表示没写。 */
  poisonScope: string;
}

export interface BlockerNode extends NodeBase {
  kind: "blocker";
  type: BlockerType;
  status: BlockerStatus;
  resolvedBy: string[];
  conditions: string[];
}

export interface FindingNode extends NodeBase {
  kind: "finding";
  confidence: string;
  /** 这条结论在哪一段成立。空串表示没有。结论不进树，这句不单独成行。 */
  scope: string;
  conditions: string[];
  supersedes: string[];
  assumes: string[];
  evidence: string[];
  /** 这条结论收进来的实验。不是产出，也不是树的父子。空数组表示没有。 */
  gathers: string[];
  /** 这条结论还没回答的反对意见，指向提出它的实验。不是推翻，也不是树的父子。空数组表示没有。 */
  objects: string[];
  /** 这条结论收宽的局部结果。不是推翻，也不是树的父子。空数组表示没有。 */
  generalizes: string[];
  /** 这条结论收窄的更宽主张。不是推翻，也不是树的父子。空数组表示没有。 */
  narrows: string[];
  /** 这条结论已经顶住的反证。不是异议，也不是树的父子。空数组表示没有。 */
  withstands: string[];
  /** 推翻旧结论时，打破它的是哪次实验。不是推翻本身，也不是树的父子。空数组表示没有。 */
  brokenBy: string[];
  /** 这条结论标成别再走的定案否定实验。不是顶住，也不是树的父子。空数组表示没有。 */
  rulesOut: string[];
}

export type AnyNode = DirectionNode | HypothesisNode | ExperimentNode | BlockerNode | FindingNode;
export type HypothesisStatus = "open" | "supported" | "refuted" | "mixed";

/** 与 cairn 的 RunRecord 同形。树不另存状态，只在正文里写一行。 */
export interface TreeRun {
  status: string;
  where: string;
  pointer: string;
  /** 这一次的种子。空串表示没写。不是方法，也不是判决。没写不是 seed 0。 */
  seed: string;
  /** 这一次实际跑的命令。空串表示没写。不是方法，也不是判决。没写不是空命令。 */
  command: string;
  /** 这一次的产物目录。空串表示没写。不是产物，也不是判决。没写不是空目录。 */
  outdir: string;
  /** 这一次跑的数字不算。空串表示没这么说。不是判决，也不是测量不可信。 */
  invalidReason: string;
}

/** 与 cairn 的 ArtifactRecord 同形。树不另存状态，只在正文里写一行。 */
export interface TreeArtifact {
  label: string;
  pointer: string;
}

const TREE_RUN_STATUSES = ["running", "completed", "failed", "canceled"] as const;

/**
 * 与 src/model.ts parseRunRecord 同口径。树不 import model，改格式时两处一起改。
 * 读不回来就让整份节点失败，不把坏行丢掉。
 */
function parseTreeRun(value: string): { run: TreeRun | null; error: string | null } {
  const text = value.trim();
  if (!text) return { run: null, error: "跑的记录不能为空" };
  if (/[\n\r]/.test(text)) return { run: null, error: `跑的记录 "${text}" 不能跨行` };
  // 目录先切。`~~~` 也以 `~~` 开头，后切会把目录吞进命令。与 parseRunRecord 同一口径。
  const outdirAt = text.indexOf("~~~");
  let outdir = "";
  let beforeOutdir = text;
  if (outdirAt >= 0) {
    outdir = text.slice(outdirAt + 3).trim();
    beforeOutdir = text.slice(0, outdirAt).trim();
    if (!outdir) {
      return {
        run: null,
        error: `跑的记录 "${text}" 写了产物目录，但没写是哪一个。格式是 状态@在哪|指针~~~目录，例如 completed@runner|runs://id~~~/tmp/run_7`,
      };
    }
  }
  const commandAt = beforeOutdir.indexOf("~~");
  let command = "";
  let head = beforeOutdir;
  if (commandAt >= 0) {
    command = beforeOutdir.slice(commandAt + 2).trim();
    head = beforeOutdir.slice(0, commandAt).trim();
    if (!command) {
      return {
        run: null,
        error: `跑的记录 "${text}" 写了命令，但没写是哪一条。格式是 状态@在哪|指针~~命令，例如 completed@runner|runs://id~~python eval.py`,
      };
    }
  }
  const tilde = head.indexOf("~");
  let seed = "";
  let rest = head;
  if (tilde >= 0) {
    seed = head.slice(tilde + 1).trim();
    rest = head.slice(0, tilde).trim();
    if (!seed) {
      return {
        run: null,
        error: `跑的记录 "${text}" 写了种子，但没写是哪一个。格式是 状态@在哪|指针~seed，例如 completed@runner|runs://id~42`,
      };
    }
    if (seed.includes("~")) {
      return {
        run: null,
        error: `跑的记录 "${text}" 的种子里不能再写 ~，因为这个符号用来切开种子`,
      };
    }
  }
  const at = rest.indexOf("@");
  const bar = rest.indexOf("|");
  const hash = rest.indexOf("#");
  const cut = at < 0 ? bar : bar < 0 ? at : Math.min(at, bar);
  const hashIsReason = hash >= 0 && (cut < 0 || hash < cut);
  let status: string;
  let invalidReason = "";
  if (hashIsReason) {
    status = rest.slice(0, hash).trim();
    invalidReason = rest.slice(hash + 1, cut < 0 ? rest.length : cut).trim();
  } else {
    status = (cut < 0 ? rest : rest.slice(0, cut)).trim();
  }
  if (!(TREE_RUN_STATUSES as readonly string[]).includes(status)) {
    return {
      run: null,
      error: `跑的记录 "${text}" 状态不对：须以 ${TREE_RUN_STATUSES.join(" / ")} 开头，例如 completed@runner|runs://id`,
    };
  }
  if (hashIsReason && !invalidReason) {
    return {
      run: null,
      error: `跑的记录 "${text}" 写了不算，但没写原因。格式是 状态#原因@在哪|指针，例如 completed#分母用错了@runner|runs://id`,
    };
  }
  let where = "";
  let pointer = "";
  if (at >= 0 && (bar < 0 || at < bar)) {
    where = rest.slice(at + 1, bar >= 0 ? bar : undefined).trim();
    if (bar >= 0) pointer = rest.slice(bar + 1).trim();
  } else if (bar >= 0) {
    pointer = rest.slice(bar + 1).trim();
  }
  return { run: { status, where, pointer, seed, command, outdir, invalidReason }, error: null };
}

function treeRuns(value: unknown, id: string): TreeRun[] {
  return yamlAsArray(value).map((item) => {
    const parsed = parseTreeRun(item);
    if (!parsed.run) throw new Error(`${id}: ${parsed.error ?? "跑的记录不合法"}`);
    return parsed.run;
  });
}

/** 与 src/model.ts parseArtifactRecord 同口径。读不回来的行拒绝，不把坏行悄悄丢掉。 */
function parseTreeArtifact(value: string): TreeArtifact | null {
  const text = value.trim();
  const bar = text.indexOf("|");
  if (bar < 0) return null;
  const label = text.slice(0, bar).trim();
  const pointer = text.slice(bar + 1).trim();
  if (!label || !pointer) return null;
  return { label, pointer };
}

function treeArtifacts(value: unknown, id: string): TreeArtifact[] {
  return yamlAsArray(value).map((item) => {
    const artifact = parseTreeArtifact(item);
    if (!artifact) {
      throw new Error(`${id}: 产物记录 "${item}" 读不回来：格式是 产物|指针，例如 指标|runs://id`);
    }
    return artifact;
  });
}

/** 与 cairn Graph.poisonHit 同形的子集。树不另存状态。 */
export interface TreePoisonHit {
  id: string;
  reason: string;
  /** 坏测量落在哪一段。不写表示没记，也不缩小这次不可信。 */
  poisonScope?: string;
  via: string[];
}

export interface BlockerState {
  declared: BlockerStatus;
  effective: "open" | "resolved" | "dubious";
  resolvers: AnyNode[];
  supersededResolvers: string[];
  note?: string;
}

/** tree 投影实际需要的读图接口；CLI 用本地 loader 实现，测试可传入兼容的图对象。 */
export interface TreeGraph {
  readonly nodes: ReadonlyMap<string, AnyNode>;
  node(id: string): AnyNode | undefined;
  directions(): DirectionNode[];
  hypotheses(): HypothesisNode[];
  experiments(): ExperimentNode[];
  blockers(): BlockerNode[];
  findings(): FindingNode[];
  experimentsForDirection(id: string): ExperimentNode[];
  experimentsForHypothesis(id: string): ExperimentNode[];
  hypothesisStatus(id: string): HypothesisStatus;
  blockerState(id: string): BlockerState;
  blockedCount(blockerId: string): number;
  nodesHittingBlocker(blockerId: string): { experiments: ExperimentNode[]; directions: DirectionNode[] };
  findExact(input: string): AnyNode[];
  isSuperseded(id: string): boolean;
  /** 与 cairn 同口径：坏测量，或依赖只由坏测量产出的结论。不沿 from 传染。 */
  poisonHit(id: string): TreePoisonHit | null;
}

export function stripHeading(body: string): string {
  return body.replace(/^\s*#\s+.*(?:\n|$)/, "").trim();
}

/** 证据指针：evidence 列表 + commit 字段（若未重复）。 */
export function evidencePointers(node: ExperimentNode | FindingNode): string[] {
  const pointers = [...node.evidence];
  if (node.kind === "experiment" && node.commit.trim()) {
    const ref = `commit:${node.commit.trim()}`;
    if (!pointers.includes(ref)) pointers.push(ref);
  }
  return pointers;
}

const RELATIONS_START = "<!-- cairn:relations -->";
const RELATIONS_END = "<!-- /cairn:relations -->";

function stripRelationsBlock(body: string): string {
  const start = body.indexOf(RELATIONS_START);
  if (start < 0) return body;
  const end = body.indexOf(RELATIONS_END, start + RELATIONS_START.length);
  const cut = end >= 0 ? end + RELATIONS_END.length : body.length;
  return `${body.slice(0, start)}${body.slice(cut)}`.replace(/\n{3,}/g, "\n\n").trimEnd();
}

const TREE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function isTreeKind(value: unknown): value is Kind {
  return typeof value === "string" && (TREE_KINDS as readonly string[]).includes(value);
}

function isVerdictValue(value: unknown): value is Verdict {
  return (
    typeof value === "string" &&
    (["support", "refute", "inconclusive", "blocked", "open", "untriaged"] as readonly string[]).includes(value)
  );
}

function isDirectionStatusValue(value: unknown): value is DirectionStatus {
  return typeof value === "string" && (["active", "paused", "dead", "done"] as readonly string[]).includes(value);
}

function isBlockerTypeValue(value: unknown): value is BlockerType {
  return (
    typeof value === "string" &&
    (["mechanism", "environment", "resource", "tooling", "knowledge", "unknown"] as readonly string[]).includes(
      value,
    )
  );
}

function isBlockerStatusValue(value: unknown): value is BlockerStatus {
  return typeof value === "string" && (["open", "resolved"] as readonly string[]).includes(value);
}

type YamlValue = string | number | boolean | null | YamlValue[];

function splitFrontmatterDocument(text: string): { lines: string[]; end: number; body: string } | null {
  let normalized = text;
  if (normalized.charCodeAt(0) === 0xfeff) normalized = normalized.slice(1);
  if (normalized.includes("\r")) normalized = normalized.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  if (lines[0]?.trim() !== "---") return null;
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line === "---" || line === "...") {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  return { lines, end, body: lines.slice(end + 1).join("\n").replace(/^\n+/, "").trimEnd() };
}

function splitFlowList(text: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quote) {
      current += char;
      if (char === "\\" && quote === '"' && i + 1 < text.length) current += text[++i]!;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === ",") {
      parts.push(current);
      current = "";
    } else current += char;
  }
  if (current.trim() !== "" || parts.length > 0) parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

function parseYamlScalar(raw: string): YamlValue {
  const value = raw.trim();
  if (value === "") return "";
  if (value.startsWith('"')) {
    try {
      return JSON.parse(value) as YamlValue;
    } catch {
      return value.endsWith('"') ? value.slice(1, -1) : value.slice(1);
    }
  }
  if (value.startsWith("'")) {
    const inner = value.endsWith("'") && value.length >= 2 ? value.slice(1, -1) : value.slice(1);
    return inner.replace(/''/g, "'");
  }
  if (value === "[]") return [];
  if (value.startsWith("[") && value.endsWith("]")) return splitFlowList(value.slice(1, -1)).map(parseYamlScalar);
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null" || value === "~") return null;
  if (/^-?\d+$/.test(value)) return Number(value);
  return value;
}

function parseYamlLines(lines: readonly string[], start: number, end: number): Record<string, YamlValue> {
  const data: Record<string, YamlValue> = {};
  let pendingKey: string | null = null;
  for (let lineNumber = start; lineNumber < end; lineNumber++) {
    const line = lines[lineNumber] ?? "";
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;

    if (trimmed.startsWith("- ") || trimmed === "-") {
      if (!pendingKey) throw new Error(`第 ${lineNumber + 1} 行: 列表项没有对应的键`);
      const item = parseYamlScalar(trimmed === "-" ? "" : trimmed.slice(2));
      const current = data[pendingKey];
      if (current === null || current === undefined) data[pendingKey] = [item];
      else if (Array.isArray(current)) current.push(item);
      else throw new Error(`第 ${lineNumber + 1} 行: 键 "${pendingKey}" 已有标量值，不能再接列表`);
      continue;
    }

    if (line.startsWith(" ") || line.startsWith("\t")) {
      throw new Error(`第 ${lineNumber + 1} 行: 不支持嵌套或多行 YAML（只支持 key: value 与列表）`);
    }

    const colon = line.indexOf(":");
    if (colon <= 0) throw new Error(`第 ${lineNumber + 1} 行: 无法解析 "${line}"`);
    const key = line.slice(0, colon);
    if (!/^[A-Za-z0-9_.-]+$/.test(key)) throw new Error(`第 ${lineNumber + 1} 行: 无法解析键 "${key}"`);
    const rest = line.slice(colon + 1).trim();
    if (rest === "") {
      pendingKey = key;
      data[key] = null;
    } else {
      data[key] = parseYamlScalar(rest);
      pendingKey = null;
    }
  }
  return data;
}

function yamlAsString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(yamlAsString).filter(Boolean).join(", ");
  return "";
}

function yamlAsArray(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.map(yamlAsString).map((item) => item.trim()).filter(Boolean);
  const scalar = yamlAsString(value).trim();
  return scalar ? [scalar] : [];
}

function yamlAsBoolean(value: unknown): boolean {
  return value === true || value === "true" || value === 1 || value === "1";
}

function yamlPick(data: Record<string, YamlValue>, ...keys: string[]): YamlValue | undefined {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(data, key)) return data[key];
  }
  return undefined;
}

const COMMON_NODE_KEYS = ["id", "kind", "title", "aliases", "alias", "date"];
const KIND_NODE_KEYS: Record<Kind, string[]> = {
  direction: ["goal", "status", "needs", "hits", "assumes", "conditions"],
  hypothesis: ["direction", "of", "conditions"],
  experiment: [
    "direction",
    "hypothesis",
    "from",
    "against",
    "inspiredBy",
    "continues",
    "replicates",
    "uses",
    "reliesOn",
    "runs",
    "artifacts",
    "method",
    "exitCriteria",
    "scope",
    "confidence",
    "conditions",
    "result",
    "verdict",
    "final",
    "hits",
    "yields",
    "assumes",
    "evidence",
    "commit",
    "evidenceStatus",
    "poisonedBy",
    "poisonReason",
    "poisonScope",
  ],
  blocker: ["type", "status", "resolvedBy", "resolved_by", "resolved-by", "conditions"],
  finding: ["confidence", "scope", "conditions", "supersedes", "assumes", "evidence", "gathers", "objects", "generalizes", "narrows", "withstands", "brokenBy", "rulesOut"],
};

function parseTreeNodeFile(text: string, file: string): AnyNode {
  const fail = (message: string): never => {
    throw new TreeError("bad-node", `${file}: ${message}`, { file });
  };
  const document = splitFrontmatterDocument(text);
  if (!document) return fail("缺少 YAML frontmatter（文件需以 --- 开头，并在正文前以 --- 结束）");

  let data: Record<string, YamlValue>;
  try {
    data = parseYamlLines(document.lines, 1, document.end);
  } catch (error) {
    return fail(`frontmatter 解析失败: ${errorMessage(error)}`);
  }

  const id = yamlAsString(data.id).trim();
  if (!id) return fail("缺少 id");
  if (!TREE_ID_RE.test(id)) return fail(`id "${id}" 格式非法`);

  const kindRaw = yamlAsString(data.kind).trim();
  if (!isTreeKind(kindRaw)) return fail(`无效的 kind: ${kindRaw || "(空)"}`);

  const title = yamlAsString(data.title).trim();
  if (!title) return fail(`${id}: 缺少 title`);

  const common: NodeBase = {
    id,
    kind: kindRaw,
    title,
    aliases: yamlAsArray(yamlPick(data, "aliases", "alias")),
    date: yamlAsString(data.date).trim(),
    body: stripRelationsBlock(document.body),
    file,
    extra: {},
  };

  const known = new Set([...COMMON_NODE_KEYS, ...KIND_NODE_KEYS[kindRaw]]);
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (!known.has(key)) extra[key] = value;
  }
  common.extra = extra;

  switch (kindRaw) {
    case "direction": {
      const statusRaw = yamlAsString(data.status).trim() || "active";
      if (!isDirectionStatusValue(statusRaw)) return fail(`${id}: 无效的 status "${statusRaw}"`);
      return {
        ...common,
        kind: "direction",
        goal: yamlAsString(data.goal),
        status: statusRaw,
        needs: yamlAsArray(data.needs),
        hits: yamlAsArray(data.hits),
        assumes: yamlAsArray(data.assumes),
        conditions: yamlAsArray(data.conditions),
      };
    }
    case "hypothesis":
      return {
        ...common,
        kind: "hypothesis",
        direction: yamlAsArray(data.direction),
        of: yamlAsArray(data.of),
        conditions: yamlAsArray(data.conditions),
      };
    case "experiment": {
      const verdictRaw = yamlAsString(data.verdict).trim() || "open";
      if (!isVerdictValue(verdictRaw)) return fail(`${id}: 无效的 verdict "${verdictRaw}"`);
      const evidenceStatusRaw = yamlAsString(data.evidenceStatus).trim() || "clean";
      if (evidenceStatusRaw !== "clean" && evidenceStatusRaw !== "poisoned") {
        return fail(`${id}: 无效的 evidenceStatus "${evidenceStatusRaw}"`);
      }
      const confidenceRaw = yamlAsString(data.confidence).trim();
      if (confidenceRaw !== "" && confidenceRaw !== "low" && confidenceRaw !== "medium" && confidenceRaw !== "high") {
        return fail(`${id}: 无效的 confidence "${confidenceRaw}"`);
      }
      let runs: TreeRun[];
      let artifacts: TreeArtifact[];
      try {
        runs = treeRuns(data.runs, id);
        artifacts = treeArtifacts(data.artifacts, id);
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
      return {
        ...common,
        kind: "experiment",
        direction: yamlAsArray(data.direction),
        hypothesis: yamlAsArray(data.hypothesis),
        from: yamlAsArray(data.from),
        against: yamlAsArray(data.against),
        inspiredBy: yamlAsArray(data.inspiredBy),
        continues: yamlAsArray(data.continues),
        replicates: yamlAsArray(data.replicates),
        uses: yamlAsArray(data.uses),
        reliesOn: yamlAsArray(data.reliesOn),
        runs,
        artifacts,
        method: yamlAsString(data.method),
        exitCriteria: yamlAsString(data.exitCriteria).trim(),
        scope: yamlAsString(data.scope).trim(),
        confidence: confidenceRaw,
        conditions: yamlAsArray(data.conditions),
        result: yamlAsString(data.result),
        verdict: verdictRaw,
        final: yamlAsBoolean(data.final),
        hits: yamlAsArray(data.hits),
        yields: yamlAsArray(data.yields),
        assumes: yamlAsArray(data.assumes),
        evidence: yamlAsArray(data.evidence),
        commit: yamlAsString(data.commit),
        evidenceStatus: evidenceStatusRaw,
        poisonedBy: yamlAsArray(data.poisonedBy),
        poisonReason: yamlAsString(data.poisonReason).trim(),
        poisonScope: yamlAsString(data.poisonScope).trim(),
      };
    }
    case "blocker": {
      const typeRaw = yamlAsString(data.type).trim() || "unknown";
      if (!isBlockerTypeValue(typeRaw)) return fail(`${id}: 无效的 type "${typeRaw}"`);
      const statusRaw = yamlAsString(data.status).trim() || "open";
      if (!isBlockerStatusValue(statusRaw)) return fail(`${id}: 无效的 status "${statusRaw}"`);
      return {
        ...common,
        kind: "blocker",
        type: typeRaw,
        status: statusRaw,
        resolvedBy: yamlAsArray(yamlPick(data, "resolvedBy", "resolved_by", "resolved-by")),
        conditions: yamlAsArray(data.conditions),
      };
    }
    case "finding":
      return {
        ...common,
        kind: "finding",
        confidence: yamlAsString(data.confidence).trim() || "medium",
        scope: yamlAsString(data.scope).trim(),
        conditions: yamlAsArray(data.conditions),
        supersedes: yamlAsArray(data.supersedes),
        assumes: yamlAsArray(data.assumes),
        evidence: yamlAsArray(data.evidence),
        gathers: yamlAsArray(data.gathers),
        objects: yamlAsArray(data.objects),
        generalizes: yamlAsArray(data.generalizes),
        narrows: yamlAsArray(data.narrows),
        withstands: yamlAsArray(data.withstands),
        brokenBy: yamlAsArray(data.brokenBy),
        rulesOut: yamlAsArray(data.rulesOut),
      };
  }
}

function normalizeTreeRef(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase();
}

function pushTreeIndex(index: Map<string, string[]>, key: string, id: string): void {
  const list = index.get(key);
  if (list) list.push(id);
  else index.set(key, [id]);
}

function treeRefLists(node: AnyNode): string[][] {
  switch (node.kind) {
    case "direction":
      return [node.needs, node.hits, node.assumes];
    case "hypothesis":
      return [node.direction, node.of];
    case "experiment":
      return [
        node.direction,
        node.hypothesis,
        node.from,
        node.against,
        node.inspiredBy,
        node.continues,
        node.replicates,
        node.uses,
        node.reliesOn,
        node.hits,
        node.yields,
        node.assumes,
        node.poisonedBy,
      ];
    case "blocker":
      return [node.resolvedBy];
    case "finding":
      return [node.supersedes, node.assumes, node.gathers, node.objects, node.generalizes, node.narrows, node.withstands, node.brokenBy, node.rulesOut];
  }
}

/** 本地读图实现：与 cairn Graph 的派生口径保持一致，但不依赖 cairn 代码。 */
export class LocalTreeGraph implements TreeGraph {
  readonly nodes: Map<string, AnyNode>;
  private readonly titleIndex = new Map<string, string[]>();
  private readonly aliasIndex = new Map<string, string[]>();
  private readonly normalizedIdIndex = new Map<string, string[]>();
  private readonly supersededIndex = new Map<string, string[]>();
  private readonly poisonMemo = new Map<string, TreePoisonHit | null>();

  constructor(nodes: Map<string, AnyNode>) {
    this.nodes = nodes;
    this.buildIndexes();
    this.canonicalizeRefs();
    this.buildSuperseded();
  }

  private buildIndexes(): void {
    for (const node of this.nodes.values()) {
      pushTreeIndex(this.normalizedIdIndex, normalizeTreeRef(node.id), node.id);
      pushTreeIndex(this.titleIndex, normalizeTreeRef(node.title), node.id);
      for (const alias of node.aliases) pushTreeIndex(this.aliasIndex, normalizeTreeRef(alias), node.id);
    }
  }

  private resolveExactRef(raw: string): { status: "unique"; id: string } | { status: "ambiguous"; ids: string[] } | { status: "missing" } {
    const key = normalizeTreeRef(raw);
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

  private canonicalizeRefs(): void {
    for (const node of this.nodes.values()) {
      for (const values of treeRefLists(node)) {
        for (let index = 0; index < values.length; index++) {
          const raw = values[index]!.trim();
          if (!raw) continue;
          const resolved = this.resolveExactRef(raw);
          if (resolved.status === "unique") values[index] = resolved.id;
        }
      }
    }
  }

  private buildSuperseded(): void {
    for (const node of this.nodes.values()) {
      if (node.kind !== "finding") continue;
      for (const target of node.supersedes) pushTreeIndex(this.supersededIndex, target, node.id);
    }
  }

  node(id: string): AnyNode | undefined {
    return this.nodes.get(id);
  }

  directions(): DirectionNode[] {
    return [...this.nodes.values()].filter((node): node is DirectionNode => node.kind === "direction");
  }

  hypotheses(): HypothesisNode[] {
    return [...this.nodes.values()].filter((node): node is HypothesisNode => node.kind === "hypothesis");
  }

  experiments(): ExperimentNode[] {
    return [...this.nodes.values()].filter((node): node is ExperimentNode => node.kind === "experiment");
  }

  blockers(): BlockerNode[] {
    return [...this.nodes.values()].filter((node): node is BlockerNode => node.kind === "blocker");
  }

  findings(): FindingNode[] {
    return [...this.nodes.values()].filter((node): node is FindingNode => node.kind === "finding");
  }

  findExact(input: string): AnyNode[] {
    const raw = input.trim();
    if (!raw) return [];
    const key = normalizeTreeRef(raw);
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

  /**
   * 与 src/graph.ts poisonHit 同口径。实验自己标了 poisoned，或 assumes 的结论只由这类实验产出。
   * 不沿 from 传染。
   */
  poisonHit(id: string): TreePoisonHit | null {
    return this.poisonVisit(id, new Set());
  }

  private yieldedBy(findingId: string): ExperimentNode[] {
    return this.experiments().filter((experiment) => experiment.yields.includes(findingId));
  }

  private poisonVisit(id: string, stack: Set<string>): TreePoisonHit | null {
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

  private poisonOf(node: AnyNode, stack: Set<string>): TreePoisonHit | null {
    if (node.kind === "experiment" && node.evidenceStatus === "poisoned") {
      const poisonScope = node.poisonScope.trim();
      return { id: node.id, reason: node.poisonReason, ...(poisonScope ? { poisonScope } : {}), via: [] };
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
    if (node.kind === "experiment" || node.kind === "direction") return this.poisonThrough(node.assumes, stack);
    return null;
  }

  private poisonThrough(ids: readonly string[], stack: Set<string>): TreePoisonHit | null {
    for (const id of ids) {
      const hit = this.poisonVisit(id, stack);
      if (hit) return { ...hit, via: [id, ...hit.via] };
    }
    return null;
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

  blockerState(id: string): BlockerState {
    const blocker = this.nodes.get(id);
    if (!blocker || blocker.kind !== "blocker") throw new TreeError("not-blocker", `${id} 不是卡点`);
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
    const valid = resolvers.filter((node) => !(node.kind === "finding" && this.isSuperseded(node.id)));
    if (valid.length > 0) {
      return {
        declared: "resolved",
        effective: "resolved",
        resolvers,
        supersededResolvers,
        ...(supersededResolvers.length > 0 ? { note: `部分解药已作废: ${supersededResolvers.join(", ")}` } : {}),
      };
    }
    return {
      declared: "resolved",
      effective: "dubious",
      resolvers,
      supersededResolvers,
      note: resolvers.length === 0 ? "resolvedBy 指向的节点不存在" : "解掉它的结论已作废",
    };
  }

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
}

function hasTreeTrail(dir: string): boolean {
  return existsSync(join(dir, TREE_DATA_DIR, "config.json"));
}

function isGitBoundaryDir(dir: string): boolean {
  return existsSync(join(dir, ".git"));
}

function isHomeOrAboveDir(dir: string): boolean {
  const home = resolve(homedir());
  const rel = relative(resolve(dir), home);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function insideGitWorkTreeDir(dir: string): boolean {
  let current = resolve(dir);
  for (;;) {
    if (isHomeOrAboveDir(current)) return false;
    if (isGitBoundaryDir(current)) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/** --root 既可指项目根，也可直接指 .cairn 目录；不带时按当前目录向上找（不越过 git/家目录边界）。 */
export function resolveTreeProjectRoot(input?: string): string | null {
  if (!input) {
    const origin = resolve(process.cwd());
    if (isHomeOrAboveDir(origin)) return null;
    if (hasTreeTrail(origin)) return origin;

    let current = origin;
    for (;;) {
      if (isGitBoundaryDir(current)) return null;
      const parent = dirname(current);
      if (parent === current || isHomeOrAboveDir(parent)) return null;
      current = parent;
      if (hasTreeTrail(current)) return insideGitWorkTreeDir(current) ? current : null;
      if (isGitBoundaryDir(current)) return null;
    }
  }
  const absolute = resolve(input);
  if (basename(absolute) === TREE_DATA_DIR && existsSync(join(absolute, "config.json"))) return dirname(absolute);
  return absolute;
}

function walkTreeMarkdown(dir: string, out: string[]): void {
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of sorted) {
    if (entry.name.startsWith(".")) continue;
    if (entry.isSymbolicLink()) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkTreeMarkdown(full, out);
    else if (entry.isFile() && entry.name.endsWith(".md")) out.push(full);
  }
}

/** 只读加载所在项目的 .cairn 图；不依赖 cairn 包代码。 */
export function loadTreeGraph(rootInput: string): LocalTreeGraph {
  const root = resolve(rootInput);
  const dataDir = join(root, TREE_DATA_DIR);
  if (!existsSync(join(dataDir, "config.json"))) {
    throw new TreeError(
      "not-initialized",
      `未找到有效的 ${TREE_DATA_DIR}/（需要 config.json，在 ${root}）。先运行: cairn init`,
    );
  }
  const nodesDir = join(dataDir, "nodes");
  const files: string[] = [];
  if (existsSync(nodesDir)) walkTreeMarkdown(nodesDir, files);

  const nodes = new Map<string, AnyNode>();
  for (const file of files) {
    const node = parseTreeNodeFile(readFileSync(file, "utf8"), file);
    if (nodes.has(node.id)) {
      throw new TreeError("bad-node", `${file}: 重复 id "${node.id}"`, { file, id: node.id });
    }
    nodes.set(node.id, node);
  }
  return new LocalTreeGraph(nodes);
}

// ---------------------------------------------------------------------------
// 开发计划方向标记（`plan: true`）
// ---------------------------------------------------------------------------

export const PLAN_MARKER_KEY = "plan";

/** 开发计划方向：frontmatter 写了 `plan: true` 的 direction（值留在节点 extra 里）。 */
export function isPlanDirection(node: AnyNode | undefined): boolean {
  if (!node || node.kind !== "direction") return false;
  const value = node.extra[PLAN_MARKER_KEY];
  return value === true || value === "true" || value === 1 || value === "1";
}

export interface PlanMarkerResult {
  file: string;
  /** 文件是否真的被改写（重复标记 / 本就没有标记时为 false）。 */
  changed: boolean;
}

/**
 * 写入 / 移除方向节点的开发计划标记（`plan: true`）。
 * 只在 frontmatter 里增删这一行，其余字节原样保留（不重新序列化，保留人工排版与注释）；原子写。
 * cairn 把未识别字段留在 extra 里并在回写时原样输出，所以这个标记不需要改 cairn 的数据格式。
 */
export function setPlanMarker(projectRoot: string, node: AnyNode, enabled: boolean): PlanMarkerResult {
  if (node.kind !== "direction") {
    throw new TreeError("wrong-kind", `${node.id} 是 ${node.kind}，只有 direction 能标记为开发计划`);
  }
  if (!node.file) throw new TreeError("internal", `${node.id} 没有来源文件路径，无法写入开发计划标记`);
  const dataDir = resolve(projectRoot, TREE_DATA_DIR);
  const file = resolve(node.file);
  if (!file.startsWith(`${dataDir}/`)) {
    throw new TreeError("outside-data-dir", `节点文件不在 ${TREE_DATA_DIR}/ 内，拒绝写入: ${file}`);
  }

  const text = readFileSync(file, "utf8");
  const bom = text.charCodeAt(0) === 0xfeff ? text[0]! : "";
  const lines = text.slice(bom.length).split("\n");
  if ((lines[0] ?? "").trim() !== "---") {
    throw new TreeError("bad-node", `${file}: 缺少 YAML frontmatter，无法写入开发计划标记`);
  }
  let end = -1;
  for (let index = 1; index < lines.length; index++) {
    const bare = (lines[index] ?? "").replace(/\r$/, "");
    if (bare === "---" || bare === "...") {
      end = index;
      break;
    }
  }
  if (end < 0) {
    throw new TreeError("bad-node", `${file}: frontmatter 没有结束标记，无法写入开发计划标记`);
  }

  const trailingCr = (line: string): string => (line.endsWith("\r") ? "\r" : "");
  const fileCr = text.includes("\r\n") ? "\r" : "";
  let planIndex = -1;
  for (let index = 1; index < end; index++) {
    if (/^plan[ \t]*:/.test(lines[index] ?? "")) {
      planIndex = index;
      break;
    }
  }

  // 已有 plan 字段但不是布尔值（例如用户自己写的自由文本）：标记和取消都拒绝，不覆盖用户数据。
  if (planIndex >= 0) {
    const existing = parseYamlScalar(lines[planIndex]!.replace(/\r$/, "").replace(/^plan[ \t]*:/, ""));
    const booleanLike =
      existing === null ||
      typeof existing === "boolean" ||
      (typeof existing === "number" && (existing === 0 || existing === 1)) ||
      (typeof existing === "string" && ["", "true", "false", "1", "0"].includes(existing));
    if (!booleanLike) {
      throw new TreeError(
        "plan-marker-conflict",
        `${file}: plan 字段已有非布尔值（${JSON.stringify(existing)}），拒绝改写；请先手动处理该字段`,
      );
    }
  }

  if (enabled) {
    if (planIndex >= 0) lines[planIndex] = `plan: true${trailingCr(lines[planIndex]!)}`;
    else lines.splice(end, 0, `plan: true${fileCr}`);
  } else if (planIndex >= 0) {
    lines.splice(planIndex, 1);
  }

  const next = `${bom}${lines.join("\n")}`;
  if (next === text) return { file, changed: false };
  writeAtomic(file, next);
  return { file, changed: true };
}

export const MANIFEST_NAME = ".cairn-tree-manifest.json";
/** 默认 vault 根：<项目根>/cairn-tree/（.obsidian/ 在这一层）。 */
export const DEFAULT_VAULT_DIR = "cairn-tree";
/** 默认节点文件夹：vault 根下的 Research Tree/（插件设置里的节点文件夹）。 */
export const DEFAULT_NODE_FOLDER = "Research Tree";

export function defaultVaultDir(projectRoot: string): string {
  return join(projectRoot, DEFAULT_VAULT_DIR);
}

export function defaultTreeOutDir(projectRoot: string): string {
  return join(defaultVaultDir(projectRoot), DEFAULT_NODE_FOLDER);
}

const UNOWNED_KEY = "__unowned__";
const UNOWNED_TITLE = "未归属方向";
const BUCKET_TITLE = "未挂假设的实验";

export type ThesisType = "motivation" | "constraint" | "objective" | "method" | "experiment";
export type ThesisStatus = "exploring" | "main" | "validated" | "abandoned";

/** 插件 collect() 的兄弟排序 rank（main/validated 并列最前，abandoned 沉底）。 */
export const STATUS_RANK: Record<ThesisStatus, number> = {
  main: 0,
  validated: 0,
  exploring: 1,
  abandoned: 2,
};

const FIELD_KEYS: Record<ThesisType, string[]> = {
  motivation: ["problem", "evidence"],
  constraint: ["items", "origin"],
  objective: ["metric", "direction", "baseline"],
  method: ["idea", "hypothesis"],
  experiment: ["setup", "result", "verdict"],
};

const utf8 = new TextEncoder();

export function sanitizeName(name: string): string {
  return name.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim();
}

function byteLen(text: string): number {
  return utf8.encode(text).length;
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (byteLen(text) <= maxBytes) return text;
  let out = "";
  let bytes = 0;
  for (const ch of text) {
    const len = utf8.encode(ch).length;
    if (bytes + len > maxBytes) break;
    out += ch;
    bytes += len;
  }
  return out.trimEnd();
}

/** 文件名基底：sanitize 后的标题；为空/点号时回退 id；过长截断并后缀 id（保唯一且适配 255 字节上限）。 */
function baseNameFor(title: string, suffixId: string): string {
  const suffix = ` ${sanitizeName(suffixId)}`;
  let base = sanitizeName(title);
  if (!base || base === "." || base === "..") base = suffixId;
  if (byteLen(base) > 180) {
    base = `${truncateUtf8(base, Math.max(16, 180 - byteLen(suffix)))}${suffix}`;
  }
  return base;
}

export function firstSentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const first = trimmed.split(/(?<=[。！？.!?])\s*|\n/)[0] ?? "";
  return first.trim();
}

/** 第一段：按空行分段，取第一个非空块（块内换行保留）。没有空行时整段都算第一段。 */
export function firstParagraph(text: string): string {
  const blocks = text.trim().split(/\n\s*\n/);
  for (const block of blocks) {
    const paragraph = block.trim();
    if (paragraph) return paragraph;
  }
  return "";
}

function yamlScalar(value: string): string {
  if (value === "") return '""';
  if (/^\s|\s$/.test(value)) return JSON.stringify(value);
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(value)) return JSON.stringify(value);
  if (/:\s|#\s|:$|[\n\r\t]/.test(value)) return JSON.stringify(value);
  if (/^(true|false|null|~|yes|no|on|off)$/i.test(value)) return JSON.stringify(value);
  if (/^[-+]?\d+(?:\.\d+)?$/.test(value)) return JSON.stringify(value);
  return value;
}

// ---------------------------------------------------------------------------
// 状态映射（纯函数部分可直接单测；需要 TreeGraph 的走 TreeGraph 派生状态）
// ---------------------------------------------------------------------------

export function directionThesisStatus(node: DirectionNode): ThesisStatus {
  switch (node.status) {
    case "active":
      return "main";
    case "paused":
      return "exploring";
    case "dead":
      return "abandoned";
    case "done":
      return "validated";
  }
}

export function directionAbandonReason(graph: TreeGraph, node: DirectionNode): string {
  const hitTitles = node.hits
    .map((id) => graph.node(id))
    .filter((target): target is BlockerNode => target?.kind === "blocker")
    .map((blocker) => blocker.title);
  if (hitTitles.length > 0) return `撞卡点: ${hitTitles.join("、")}`;
  const recent = graph
    .experimentsForDirection(node.id)
    .slice()
    .sort((a, b) => compareText(b.date || "0000-00-00", a.date || "0000-00-00") || compareText(b.id, a.id));
  for (const experiment of recent) {
    for (const findingId of experiment.yields) {
      const finding = graph.node(findingId);
      if (finding) return `最近结论: ${finding.title}（${experiment.id}）`;
    }
  }
  return "cairn 标记已判死";
}

/** 定案否定等 abandoned 原因：conditions + result 首句（result 空时回退正文首句）。 */
export function refuteReason(experiment: ExperimentNode): string {
  const result = firstSentence(experiment.result) || firstSentence(stripHeading(experiment.body));
  const parts = [experiment.conditions.join("; "), result].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : `定案否定（${experiment.id}）`;
}

export function experimentThesisStatus(node: ExperimentNode): { status: ThesisStatus; reason: string } {
  switch (node.verdict) {
    case "support":
      return { status: "validated", reason: "" };
    case "refute":
      return node.final
        ? { status: "abandoned", reason: refuteReason(node) }
        : { status: "exploring", reason: "" };
    case "inconclusive":
    case "untriaged":
    case "blocked":
      return { status: "exploring", reason: "" };
    case "open":
      return { status: "main", reason: "" };
  }
}

export function experimentThesisVerdict(node: ExperimentNode): string {
  switch (node.verdict) {
    case "support":
      return "supports";
    case "refute":
      return "refutes";
    case "inconclusive":
      return "inconclusive";
    default:
      return "";
  }
}

export function blockedNext(graph: TreeGraph, node: ExperimentNode): string {
  for (const blockerId of node.hits) {
    const blocker = graph.node(blockerId);
    if (blocker?.kind === "blocker") return `解卡点: ${blocker.title}`;
  }
  return "解卡点: (未记录卡点)";
}

export function hypothesisThesisStatus(
  graph: TreeGraph,
  node: HypothesisNode,
): { status: ThesisStatus; reason: string } {
  const derived = graph.hypothesisStatus(node.id);
  switch (derived) {
    case "supported":
      return { status: "validated", reason: "" };
    case "mixed":
      return { status: "main", reason: "" };
    case "open":
      return { status: "exploring", reason: "" };
    case "refuted": {
      const deciding = graph
        .experimentsForHypothesis(node.id)
        .filter((experiment) => experiment.verdict === "refute" && experiment.final)
        .slice()
        .sort(
          (a, b) =>
            compareText(a.date || "9999-12-31", b.date || "9999-12-31") || compareText(a.id, b.id),
        )[0];
      return { status: "abandoned", reason: deciding ? refuteReason(deciding) : "定案否定" };
    }
  }
}

export function blockerThesisStatus(
  graph: TreeGraph,
  node: BlockerNode,
): { status: ThesisStatus; dubious: boolean; note: string } {
  const state = graph.blockerState(node.id);
  if (state.effective === "resolved") return { status: "validated", dubious: false, note: state.note ?? "" };
  if (state.effective === "dubious") {
    return { status: "exploring", dubious: true, note: state.note ?? "解掉它的结论已作废" };
  }
  return { status: "exploring", dubious: false, note: "" };
}

// ---------------------------------------------------------------------------
// 树计划：赋值（单亲）→ 建条目 → 连父子 → 排序 → 分配文件名（全局唯一）
// ---------------------------------------------------------------------------

export interface TreeEntry {
  /** 真实 cairn id，或 synthetic:<kind>:<projectKey> 合成 id。 */
  cairnId: string;
  synthetic: "objective" | "bucket" | "unowned" | null;
  /** 真实节点时为源节点；synthetic objective/bucket 为所属方向（未归属项目为 null）。 */
  node: AnyNode | null;
  sourceDirectionId: string | null;
  projectKey: string;
  thesisType: ThesisType;
  title: string;
  parentCairnId: string | null;
  status: ThesisStatus;
  reason: string;
  statusDate: string;
  /** 生成的 next（合并人工 next 之前的值）。 */
  next: string;
  sources: string[];
  fields: Record<string, string | string[]>;
  basename: string;
  folder: string;
  relPath: string;
  children: TreeEntry[];
}

/**
 * thesis-tree 「汇出论文大纲」认的正文节。只复用节点里已有的文字，不编造：
 * - motivation：方向 goal 的第一段；
 * - experiment：result；
 * - 其余：标题，或 idea / metric 的第一句（二者相同时只写一次）。
 * 都没有就写「待补」。不填 objective.direction（higher/lower），也不编 method.hypothesis。
 */
export const PAPER_PARAGRAPH_PLACEHOLDER = "待补";

export function paperParagraph(entry: TreeEntry): string {
  const node = entry.node;
  if (entry.thesisType === "motivation") {
    const goal = node?.kind === "direction" ? firstParagraph(node.goal) : "";
    return goal || PAPER_PARAGRAPH_PLACEHOLDER;
  }
  if (entry.thesisType === "experiment") {
    const result = node?.kind === "experiment" ? node.result.trim() : "";
    return result || PAPER_PARAGRAPH_PLACEHOLDER;
  }
  const idea = typeof entry.fields.idea === "string" ? firstSentence(entry.fields.idea) : "";
  const metric = typeof entry.fields.metric === "string" ? firstSentence(entry.fields.metric) : "";
  const title = entry.title.trim();
  if (title && title !== idea && title !== metric) return title;
  return idea || metric || title || PAPER_PARAGRAPH_PLACEHOLDER;
}

export interface TreeProjectSummary {
  key: string;
  directionId: string | null;
  title: string;
  folder: string;
  nodes: number;
  motivation: number;
  constraint: number;
  objective: number;
  method: number;
  experiment: number;
  experiments: number;
  hypotheses: number;
  blockers: number;
  buckets: number;
  bucketExperiments: number;
}

export type TreeScope = "progress" | "full";

/**
 * 进度视图里，每个已纳入方向在全部未收尾实验之外，额外保留的已收尾实验条数。
 * 已收尾 = thesis 状态 validated 或 abandoned（support，或 refute 且 final）。
 * 按 date 从新到旧，同一天按 id 倒序；不足此数则全留。全量视图不截断。
 * 计数按实验在单亲树中的项目（假设的主方向，无假设则实验自己的主方向）。
 */
export const RECENT_FINISHED_EXPERIMENTS = 5;

/**
 * 这次导出的方向范围：
 * - plan：有 `plan: true` 标记时，默认目录只导出被标记的开发计划方向；
 * - active：没有标记时的回退，导出全部 active 方向；
 * - direction：显式 `--direction X --out` 的单方向导出；
 * - full：显式 `--out` 的全量导出。
 */
export type TreeSelection = "plan" | "active" | "direction" | "full";

export interface TreePlanDirection {
  id: string;
  title: string;
}

export interface TreeFilterCounts {
  directions: number;
  hypotheses: number;
  experiments: number;
  blockers: number;
  /** 结论（finding）从不进树：恒为图内结论总数（设计排除，不是导出丢失）。 */
  findings: number;
}

/** 本次导出的实验构成（仅进度视图有 recentFinished 拆分；全量视图 recentFinished 为 0）。 */
export interface TreeExportedExperiments {
  total: number;
  unfinished: number;
  recentFinished: number;
}

export interface TreePlan {
  /** 创建顺序（父先于子、兄弟主线优先）的全部条目。 */
  entries: TreeEntry[];
  projects: TreeProjectSummary[];
  scope: TreeScope;
  selection: TreeSelection;
  /** 图里所有带 `plan: true` 标记的开发计划方向（不论本次是否被选中）。 */
  planDirections: TreePlanDirection[];
  /** 进度视图下被过滤掉、未进入本计划的真实节点数；全量视图前四项为 0，findings 为结论总数（不进树）。 */
  filtered: TreeFilterCounts;
  exportedExperiments: TreeExportedExperiments;
  unowned: { projectCreated: boolean; experiments: number; hypotheses: number; blockers: number };
  orphans: {
    experimentsWithoutDirection: number;
    experimentsWithoutHypothesis: number;
    hypothesesWithoutDirection: number;
    blockersNotPlaced: number;
  };
  bucketExperiments: number;
}

interface ExperimentPlacement {
  projectKey: string;
  parentHypothesisId: string | null;
  inBucket: boolean;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function existingOfKind(graph: TreeGraph, ids: readonly string[], kind: Kind): AnyNode[] {
  const out: AnyNode[] = [];
  for (const id of ids) {
    const node = graph.node(id);
    if (node?.kind === kind) out.push(node);
  }
  return out;
}

function firstOfKind<T extends AnyNode>(graph: TreeGraph, ids: readonly string[], kind: T["kind"]): T | null {
  for (const id of ids) {
    const node = graph.node(id);
    if (node?.kind === kind) return node as T;
  }
  return null;
}

function dedup(values: readonly string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function latestDate(dates: readonly string[], fallback: string): string {
  const valid = dates.filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort();
  return valid.length > 0 ? valid[valid.length - 1]! : fallback;
}

function byCreation(a: TreeEntry, b: TreeEntry): number {
  return (
    STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
    compareText(a.statusDate || "9999-12-31", b.statusDate || "9999-12-31") ||
    compareText(a.cairnId, b.cairnId)
  );
}

function makeEntry(partial: Omit<TreeEntry, "basename" | "folder" | "relPath" | "children">): TreeEntry {
  return { ...partial, basename: "", folder: "", relPath: "", children: [] };
}

export function buildTreePlan(
  graph: TreeGraph,
  options: {
    directionId?: string | null;
    /** progress（默认落点）：只投影当前开发进度；full（显式 --out）：全量。 */
    scope?: TreeScope;
    /**
     * 强制纳入的方向 id。只在「没有开发计划标记、回退到 active 方向」时生效
     * （例如 add --status paused 的新方向也要以子文件夹出现）；
     * 已标记开发计划方向时，只有带标记的方向进默认视图。
     */
    includeDirectionIds?: readonly string[];
  } = {},
): TreePlan {
  const directionId = options.directionId ?? null;
  const scope = options.scope ?? "full";
  const progressOnly = scope === "progress";
  const includeDirectionSet = new Set(options.includeDirectionIds ?? []);
  const allDirections = graph.directions().slice().sort((a, b) => compareText(a.id, b.id));
  const planDirections = allDirections.filter(isPlanDirection);
  const usePlan = progressOnly && directionId === null && planDirections.length > 0;
  const selection: TreeSelection = directionId !== null ? "direction" : progressOnly ? (usePlan ? "plan" : "active") : "full";
  const selectedDirections = directionId
    ? allDirections.filter((direction) => direction.id === directionId)
    : usePlan
      ? planDirections
      : progressOnly
        ? allDirections.filter(
            (direction) => direction.status === "active" || includeDirectionSet.has(direction.id),
          )
        : allDirections;
  const selectedSet = new Set(selectedDirections.map((direction) => direction.id));
  const includedProject = (key: string): boolean =>
    key === UNOWNED_KEY ? !progressOnly && directionId === null : selectedSet.has(key);

  // 假设归属：列表第一个存在的方向；没有则未归属项目。
  const hypothesisProject = new Map<string, string>();
  for (const hypothesis of graph.hypotheses()) {
    const primary = firstOfKind<DirectionNode>(graph, hypothesis.direction, "direction");
    hypothesisProject.set(hypothesis.id, primary ? primary.id : UNOWNED_KEY);
  }

  // 实验归属：第一个存在的 hypothesis 为主父（项目随假设走）；没有可用假设时进本方向（或未归属）桶。
  const experimentPlacement = new Map<string, ExperimentPlacement>();
  for (const experiment of graph.experiments()) {
    const hypothesis = firstOfKind<HypothesisNode>(graph, experiment.hypothesis, "hypothesis");
    if (hypothesis) {
      experimentPlacement.set(experiment.id, {
        projectKey: hypothesisProject.get(hypothesis.id) ?? UNOWNED_KEY,
        parentHypothesisId: hypothesis.id,
        inBucket: false,
      });
    } else {
      const direction = firstOfKind<DirectionNode>(graph, experiment.direction, "direction");
      experimentPlacement.set(experiment.id, {
        projectKey: direction ? direction.id : UNOWNED_KEY,
        parentHypothesisId: null,
        inBucket: true,
      });
    }
  }

  // 卡点归属：候选方向（方向自身 hits + 命中它的实验的方向列表）排序后第一个；
  // 候选为空但撞了无方向实验 → 未归属项目；其余（什么都没撞）不进树。
  const blockerProject = new Map<string, string | null>();
  for (const blocker of graph.blockers()) {
    const hitting = graph.nodesHittingBlocker(blocker.id);
    const candidates = new Set<string>();
    for (const direction of hitting.directions) candidates.add(direction.id);
    let hitsDirlessExperiment = false;
    for (const experiment of hitting.experiments) {
      const dirs = existingOfKind(graph, experiment.direction, "direction");
      if (dirs.length === 0) hitsDirlessExperiment = true;
      for (const direction of dirs) candidates.add(direction.id);
    }
    const sorted = [...candidates].sort();
    if (sorted.length > 0) blockerProject.set(blocker.id, sorted[0]!);
    else if (hitsDirlessExperiment) blockerProject.set(blocker.id, UNOWNED_KEY);
    else blockerProject.set(blocker.id, null);
  }

  const currentExperiment = (experiment: ExperimentNode): boolean => {
    if (!progressOnly) return true;
    const status = experimentThesisStatus(experiment).status;
    return status === "main" || status === "exploring";
  };

  // 进度视图：未收尾实验全留；每个已纳入方向再留日期最新的 N 条已收尾实验。
  // 全量视图不走这条（currentExperiment 在非 progress 下恒为 true）。
  const recentFinishedIds = new Set<string>();
  if (progressOnly) {
    const finishedByProject = new Map<string, ExperimentNode[]>();
    for (const experiment of graph.experiments()) {
      if (currentExperiment(experiment)) continue;
      const placement = experimentPlacement.get(experiment.id);
      if (!placement || !includedProject(placement.projectKey)) continue;
      const list = finishedByProject.get(placement.projectKey) ?? [];
      list.push(experiment);
      finishedByProject.set(placement.projectKey, list);
    }
    for (const list of finishedByProject.values()) {
      list.sort(
        (a, b) =>
          compareText(b.date || "0000-00-00", a.date || "0000-00-00") || compareText(b.id, a.id),
      );
      for (const experiment of list.slice(0, RECENT_FINISHED_EXPERIMENTS)) {
        recentFinishedIds.add(experiment.id);
      }
    }
  }

  const includedExperiment = (experiment: ExperimentNode): boolean =>
    currentExperiment(experiment) || recentFinishedIds.has(experiment.id);

  const needUnowned =
    !progressOnly &&
    directionId === null &&
    ([...hypothesisProject.values()].includes(UNOWNED_KEY) ||
      [...experimentPlacement.values()].some((placement) => placement.projectKey === UNOWNED_KEY) ||
      [...blockerProject.values()].includes(UNOWNED_KEY));
  const projectKeys: string[] = [
    ...selectedDirections.map((direction) => direction.id),
    ...(needUnowned ? [UNOWNED_KEY] : []),
  ];

  const directionById = new Map(selectedDirections.map((direction) => [direction.id, direction]));
  const entriesById = new Map<string, TreeEntry>();
  const motivationByProject = new Map<string, TreeEntry>();
  const objectiveByProject = new Map<string, TreeEntry>();
  const hypothesisEntryById = new Map<string, TreeEntry>();
  const bucketByProject = new Map<string, TreeEntry>();

  const register = (entry: TreeEntry): TreeEntry => {
    entriesById.set(entry.cairnId, entry);
    return entry;
  };

  for (const key of projectKeys) {
    const direction = key === UNOWNED_KEY ? null : (directionById.get(key) ?? null);
    const syntheticUnowned = key === UNOWNED_KEY;
    const motivation = register(
      makeEntry({
        cairnId: syntheticUnowned ? "synthetic:unowned" : direction!.id,
        synthetic: syntheticUnowned ? "unowned" : null,
        node: direction,
        sourceDirectionId: direction?.id ?? null,
        projectKey: key,
        thesisType: "motivation",
        title: direction?.title ?? UNOWNED_TITLE,
        parentCairnId: null,
        status: direction ? directionThesisStatus(direction) : "exploring",
        reason: direction?.status === "dead" ? directionAbandonReason(graph, direction) : "",
        statusDate: direction?.date ?? "",
        next: "",
        sources: [],
        fields: { problem: direction?.goal ?? "", evidence: "" },
      }),
    );
    motivationByProject.set(key, motivation);

    const objective = register(
      makeEntry({
        cairnId: syntheticUnowned ? `synthetic:objective:${key}` : `synthetic:objective:${direction!.id}`,
        synthetic: "objective",
        node: direction,
        sourceDirectionId: direction?.id ?? null,
        projectKey: key,
        thesisType: "objective",
        title: syntheticUnowned ? `${UNOWNED_TITLE} · 目标` : `${direction!.title} · 目标`,
        parentCairnId: motivation.cairnId,
        status: direction ? directionThesisStatus(direction) : "exploring",
        reason: "",
        statusDate: direction?.date ?? "",
        next: "",
        sources: [],
        fields: {
          metric: direction ? firstSentence(direction.goal) : "",
          direction: "",
          baseline: "",
        },
      }),
    );
    objectiveByProject.set(key, objective);
  }

  for (const blocker of graph.blockers()) {
    const owner = blockerProject.get(blocker.id);
    if (!owner || !includedProject(owner)) continue;
    const mapped = blockerThesisStatus(graph, blocker);
    if (progressOnly && mapped.status === "validated") continue;
    const resolversEvidence: string[] = [];
    for (const resolverId of blocker.resolvedBy) {
      const resolver = graph.node(resolverId);
      if (resolver?.kind === "finding") resolversEvidence.push(...resolver.evidence);
      else if (resolver?.kind === "experiment") resolversEvidence.push(...evidencePointers(resolver));
    }
    register(
      makeEntry({
        cairnId: blocker.id,
        synthetic: null,
        node: blocker,
        sourceDirectionId: owner === UNOWNED_KEY ? null : owner,
        projectKey: owner,
        thesisType: "constraint",
        title: blocker.title,
        parentCairnId: motivationByProject.get(owner)!.cairnId,
        status: mapped.status,
        reason: "",
        statusDate: blocker.date,
        next: "",
        sources: dedup(resolversEvidence),
        fields: {
          items: blocker.conditions.length > 0 ? [...blocker.conditions] : [blocker.title],
          origin: blocker.type,
        },
      }),
    );
  }

  for (const hypothesis of graph.hypotheses()) {
    const projectKey = hypothesisProject.get(hypothesis.id)!;
    if (!includedProject(projectKey)) continue;
    const mapped = hypothesisThesisStatus(graph, hypothesis);
    const experiments = graph
      .experimentsForHypothesis(hypothesis.id)
      .slice()
      .sort((a, b) => compareText(a.date, b.date) || compareText(a.id, b.id));
    const hasKeptFinished = experiments.some((experiment) => recentFinishedIds.has(experiment.id));
    if (
      progressOnly &&
      mapped.status !== "main" &&
      mapped.status !== "exploring" &&
      !experiments.some(currentExperiment) &&
      !hasKeptFinished
    ) {
      continue;
    }
    register(
      makeEntry({
        cairnId: hypothesis.id,
        synthetic: null,
        node: hypothesis,
        sourceDirectionId: projectKey === UNOWNED_KEY ? null : projectKey,
        projectKey,
        thesisType: "method",
        title: hypothesis.title,
        parentCairnId: objectiveByProject.get(projectKey)!.cairnId,
        status: mapped.status,
        reason: mapped.reason,
        statusDate: latestDate(
          experiments.map((experiment) => experiment.date),
          hypothesis.date,
        ),
        next: "",
        sources: dedup(experiments.flatMap((experiment) => evidencePointers(experiment))),
        fields: { idea: hypothesis.title, hypothesis: "" },
      }),
    );
    hypothesisEntryById.set(hypothesis.id, entriesById.get(hypothesis.id)!);
  }

  const bucketMembers = new Map<string, ExperimentNode[]>();
  for (const experiment of graph.experiments()) {
    const placement = experimentPlacement.get(experiment.id)!;
    if (!includedExperiment(experiment)) continue;
    if (placement.inBucket && includedProject(placement.projectKey)) {
      const list = bucketMembers.get(placement.projectKey) ?? [];
      list.push(experiment);
      bucketMembers.set(placement.projectKey, list);
    }
  }
  for (const [projectKey, members] of bucketMembers) {
    const direction = projectKey === UNOWNED_KEY ? null : (directionById.get(projectKey) ?? null);
    // 桶的日期与来源仍只反映未收尾成员；保留的已收尾实验只作为子节点出现。
    // 全量视图里 currentExperiment 恒为 true，与改前一致。
    const openMembers = members.filter((member) => currentExperiment(member));
    register(
      makeEntry({
        cairnId: `synthetic:bucket:${projectKey}`,
        synthetic: "bucket",
        node: direction,
        sourceDirectionId: direction?.id ?? null,
        projectKey,
        thesisType: "method",
        title: BUCKET_TITLE,
        parentCairnId: objectiveByProject.get(projectKey)!.cairnId,
        status: "exploring",
        reason: "",
        statusDate: latestDate(
          openMembers.map((member) => member.date),
          direction?.date ?? "",
        ),
        next: "",
        sources: dedup(
          openMembers
            .slice()
            .sort((a, b) => compareText(a.date, b.date) || compareText(a.id, b.id))
            .flatMap((member) => evidencePointers(member)),
        ),
        fields: { idea: BUCKET_TITLE, hypothesis: "" },
      }),
    );
    bucketByProject.set(projectKey, entriesById.get(`synthetic:bucket:${projectKey}`)!);
  }

  for (const experiment of graph.experiments()) {
    const placement = experimentPlacement.get(experiment.id)!;
    if (!includedProject(placement.projectKey)) continue;
    if (!includedExperiment(experiment)) continue;
    const mapped = experimentThesisStatus(experiment);
    const parent = placement.parentHypothesisId
      ? hypothesisEntryById.get(placement.parentHypothesisId)
      : bucketByProject.get(placement.projectKey);
    if (!parent) continue; // 父条目应已登记：未收尾子实验，或本方向保留的已收尾实验
    register(
      makeEntry({
        cairnId: experiment.id,
        synthetic: null,
        node: experiment,
        sourceDirectionId: placement.projectKey === UNOWNED_KEY ? null : placement.projectKey,
        projectKey: placement.projectKey,
        thesisType: "experiment",
        title: experiment.title,
        parentCairnId: parent.cairnId,
        status: mapped.status,
        reason: mapped.reason,
        statusDate: experiment.date,
        next: experiment.verdict === "blocked" ? blockedNext(graph, experiment) : "",
        sources: evidencePointers(experiment),
        fields: {
          setup: experiment.method,
          result: experiment.result,
          verdict: experimentThesisVerdict(experiment),
        },
      }),
    );
  }

  // 连父子（motivation 的子节点 = objective + 本项目 constraints；其余按类型链）。
  for (const key of projectKeys) {
    const motivation = motivationByProject.get(key)!;
    motivation.children.push(objectiveByProject.get(key)!);
    for (const entry of entriesById.values()) {
      if (entry.projectKey !== key) continue;
      if (entry.thesisType === "constraint") motivation.children.push(entry);
      else if (entry.thesisType === "method") objectiveByProject.get(key)!.children.push(entry);
      else if (entry.thesisType === "experiment") {
        const parent = entriesById.get(entry.parentCairnId ?? "");
        if (parent) parent.children.push(entry);
      }
    }
  }

  // 创建顺序：DFS 父先子后，每层兄弟按 rank→日期→id；同时全局分配唯一 basename。
  const folders = new Map<string, string>();
  const usedFolders = new Set<string>();
  for (const key of projectKeys) {
    const direction = key === UNOWNED_KEY ? null : (directionById.get(key) ?? null);
    const title = direction?.title ?? UNOWNED_TITLE;
    const fallback = direction?.id ?? "synthetic-unowned";
    let folder = baseNameFor(title, fallback);
    if (usedFolders.has(folder.toLowerCase())) {
      folder = `${truncateUtf8(folder, Math.max(16, 180 - byteLen(` ${fallback}`)))} ${fallback}`;
    }
    usedFolders.add(folder.toLowerCase());
    folders.set(key, folder);
  }

  const ordered: TreeEntry[] = [];
  const usedBasenames = new Set<string>();
  const visit = (entry: TreeEntry): void => {
    entry.folder = folders.get(entry.projectKey)!;
    const suffixId = entry.synthetic
      ? entry.synthetic === "objective"
        ? `${entry.sourceDirectionId ?? "synthetic-unowned"}-objective`
        : entry.synthetic === "bucket"
          ? `${entry.sourceDirectionId ?? "synthetic-unowned"}-bucket`
          : "synthetic-unowned"
      : entry.cairnId;
    let basename = baseNameFor(entry.title, suffixId);
    if (usedBasenames.has(basename.toLowerCase())) {
      const suffix = ` ${sanitizeName(suffixId)}`;
      basename = `${truncateUtf8(basename, Math.max(16, 200 - byteLen(suffix)))}${suffix}`;
    }
    usedBasenames.add(basename.toLowerCase());
    entry.basename = basename;
    entry.relPath = `${entry.folder}/${basename}.md`;
    ordered.push(entry);
    entry.children.sort(byCreation);
    for (const child of entry.children) visit(child);
  };
  for (const key of projectKeys) visit(motivationByProject.get(key)!);

  const projects: TreeProjectSummary[] = projectKeys.map((key) => {
    const direction = key === UNOWNED_KEY ? null : (directionById.get(key) ?? null);
    const inProject = ordered.filter((entry) => entry.projectKey === key);
    const bucketExperiments = inProject.filter(
      (entry) => entry.thesisType === "experiment" && entry.parentCairnId?.startsWith("synthetic:bucket:"),
    ).length;
    return {
      key,
      directionId: direction?.id ?? null,
      title: direction?.title ?? UNOWNED_TITLE,
      folder: folders.get(key)!,
      nodes: inProject.length,
      motivation: inProject.filter((e) => e.thesisType === "motivation").length,
      constraint: inProject.filter((e) => e.thesisType === "constraint").length,
      objective: inProject.filter((e) => e.thesisType === "objective").length,
      method: inProject.filter((e) => e.thesisType === "method").length,
      experiment: inProject.filter((e) => e.thesisType === "experiment").length,
      experiments: inProject.filter((e) => e.node?.kind === "experiment").length,
      hypotheses: inProject.filter((e) => e.node?.kind === "hypothesis").length,
      blockers: inProject.filter((e) => e.node?.kind === "blocker").length,
      buckets: inProject.filter((e) => e.synthetic === "bucket").length,
      bucketExperiments,
    };
  });

  const unownedExperiments = ordered.filter(
    (e) => e.projectKey === UNOWNED_KEY && e.node?.kind === "experiment",
  ).length;
  const unownedHypotheses = ordered.filter(
    (e) => e.projectKey === UNOWNED_KEY && e.node?.kind === "hypothesis",
  ).length;
  const unownedBlockers = ordered.filter(
    (e) => e.projectKey === UNOWNED_KEY && e.node?.kind === "blocker",
  ).length;

  const includedKind = (kind: Kind) =>
    ordered.filter((entry) => !entry.synthetic && entry.node?.kind === kind).length;
  const filtered: TreeFilterCounts = progressOnly
    ? {
        directions: graph.directions().length - includedKind("direction"),
        hypotheses: graph.hypotheses().length - includedKind("hypothesis"),
        experiments: graph.experiments().length - includedKind("experiment"),
        blockers: graph.blockers().length - includedKind("blocker"),
        findings: graph.findings().length,
      }
    : { directions: 0, hypotheses: 0, experiments: 0, blockers: 0, findings: graph.findings().length };

  const exportedExperimentEntries = ordered.filter((entry) => !entry.synthetic && entry.node?.kind === "experiment");
  const exportedExperiments: TreeExportedExperiments = {
    total: exportedExperimentEntries.length,
    unfinished: exportedExperimentEntries.filter((entry) => currentExperiment(entry.node as ExperimentNode)).length,
    recentFinished: progressOnly
      ? exportedExperimentEntries.filter((entry) => recentFinishedIds.has(entry.node!.id)).length
      : 0,
  };

  return {
    entries: ordered,
    projects,
    scope,
    selection,
    planDirections: planDirections.map(({ id, title }) => ({ id, title })),
    filtered,
    exportedExperiments,
    unowned: {
      projectCreated: needUnowned,
      experiments: unownedExperiments,
      hypotheses: unownedHypotheses,
      blockers: unownedBlockers,
    },
    orphans: {
      experimentsWithoutDirection: graph
        .experiments()
        .filter((experiment) => existingOfKind(graph, experiment.direction, "direction").length === 0).length,
      experimentsWithoutHypothesis: graph
        .experiments()
        .filter((experiment) => firstOfKind<HypothesisNode>(graph, experiment.hypothesis, "hypothesis") === null)
        .length,
      hypothesesWithoutDirection: graph
        .hypotheses()
        .filter((hypothesis) => existingOfKind(graph, hypothesis.direction, "direction").length === 0).length,
      blockersNotPlaced: [...blockerProject.values()].filter((project) => project === null).length,
    },
    bucketExperiments: ordered.filter(
      (e) => e.thesisType === "experiment" && e.parentCairnId?.startsWith("synthetic:bucket:"),
    ).length,
  };
}

// ---------------------------------------------------------------------------
// 渲染：frontmatter + 正文（跨边以 id+标题列出，已导出节点附 wikilink）
// ---------------------------------------------------------------------------

function renderFields(entry: TreeEntry): string[] {
  const lines: string[] = [];
  for (const key of FIELD_KEYS[entry.thesisType]) {
    const value = entry.fields[key];
    if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        for (const item of value) lines.push(`  - ${yamlScalar(item)}`);
      }
    } else {
      lines.push(`${key}: ${yamlScalar(value ?? "")}`);
    }
  }
  return lines;
}

interface RenderCtx {
  graph: TreeGraph;
  date: string;
  basenameById: Map<string, string>;
  /** 项目根。正文 References 用它配合 config 做指针解析（与 doctor 同一套）。 */
  projectRoot: string;
  /** 只读一次的 `.cairn/config.json` 解析结果，供 References 判断 evidenceRoots 映射。 */
  config: TrailConfig;
}

function refText(ctx: RenderCtx, id: string): string {
  const node = ctx.graph.node(id);
  const title = node ? node.title : "(缺失)";
  const basename = ctx.basenameById.get(id);
  return `\`${id}\` ${title}${basename ? ` [[${basename}]]` : ""}`;
}

function gatheredBy(graph: TreeGraph, experimentId: string): FindingNode[] {
  return graph
    .findings()
    .filter((finding) => finding.gathers.includes(experimentId))
    .sort((left, right) => left.id.localeCompare(right.id));
}

function objectedBy(graph: TreeGraph, experimentId: string): FindingNode[] {
  return graph
    .findings()
    .filter((finding) => finding.objects.includes(experimentId))
    .sort((left, right) => left.id.localeCompare(right.id));
}

function generalizedBy(graph: TreeGraph, targetId: string): FindingNode[] {
  return graph
    .findings()
    .filter((finding) => finding.generalizes.includes(targetId))
    .sort((left, right) => left.id.localeCompare(right.id));
}

function narrowedBy(graph: TreeGraph, targetId: string): FindingNode[] {
  return graph
    .findings()
    .filter((finding) => finding.narrows.includes(targetId))
    .sort((left, right) => left.id.localeCompare(right.id));
}

function reliedBy(graph: TreeGraph, targetId: string): ExperimentNode[] {
  return graph
    .experiments()
    .filter((experiment) => experiment.reliesOn.includes(targetId))
    .sort((left, right) => left.id.localeCompare(right.id));
}

function resumedBy(graph: TreeGraph, targetId: string): ExperimentNode[] {
  return graph
    .experiments()
    .filter((experiment) => experiment.continues.includes(targetId))
    .sort((left, right) => left.id.localeCompare(right.id));
}

function withstoodBy(graph: TreeGraph, experimentId: string): FindingNode[] {
  return graph
    .findings()
    .filter((finding) => finding.withstands.includes(experimentId))
    .sort((left, right) => left.id.localeCompare(right.id));
}

function brokenByFindings(graph: TreeGraph, experimentId: string): FindingNode[] {
  return graph
    .findings()
    .filter((finding) => finding.brokenBy.includes(experimentId))
    .sort((left, right) => left.id.localeCompare(right.id));
}

function ruledOutBy(graph: TreeGraph, experimentId: string): FindingNode[] {
  return graph
    .findings()
    .filter((finding) => finding.rulesOut.includes(experimentId))
    .sort((left, right) => left.id.localeCompare(right.id));
}

function relationLines(ctx: RenderCtx, label: string, ids: readonly string[]): string[] {
  if (ids.length === 0) return [];
  return ids.map((id) => `- ${label}: ${refText(ctx, id)}`);
}

function bodyOf(node: AnyNode | null): string {
  if (!node) return "";
  return stripHeading(node.body).trim();
}

/**
 * 正文「## References」：每行一个已有证据指针（与 frontmatter `sources` 同序）。
 * 没有指针就不写这一节。不编「已知 / 新」，也不把指针拷进 sources 以外的新字段。
 *
 * 缺失判断与 doctor 共用 resolveEvidencePointer（读传入的 config 里的 evidenceRoots）：
 * uri / commit、未配置的 namespace、绝对路径不判断；显式配置的外部根与项目内路径
 * 文件不存在时在行尾加「（缺失）」。行号（path:12、path:12-30）由解析器去掉再看文件。
 * 标记只出现在正文；frontmatter 的 sources 仍是原始指针。
 */
function referenceDisplay(projectRoot: string, config: TrailConfig, source: string): string {
  const resolved = resolveEvidencePointer(projectRoot, config, source.trim());
  if (resolved.kind === "uri" || resolved.kind === "commit") return source;
  if (resolved.scope === "unmapped" || resolved.scope === "absolute-external") return source;
  if (resolved.scope === "project" || resolved.scope === "configured-external") {
    if (resolved.path && existsSync(resolved.path)) return source;
    return `${source}（缺失）`;
  }
  return source;
}

function referenceLines(projectRoot: string, config: TrailConfig, sources: readonly string[]): string[] {
  if (sources.length === 0) return [];
  return ["", "## References", "", ...sources.map((source) => referenceDisplay(projectRoot, config, source))];
}

/**
 * 实验 frontmatter 里的 beads 任务 id。
 * `bead` 不是 cairn 已知字段，解析时留在 extra 里；只认 `bd-…` 形式的标量。
 * 不读 .beads/，也不调用 bd。
 */
function experimentBeadId(experiment: ExperimentNode): string | null {
  const value = experiment.extra.bead;
  if (typeof value !== "string") return null;
  const id = value.trim();
  if (!/^bd-[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) return null;
  return id;
}

function experimentBody(ctx: RenderCtx, entry: TreeEntry, experiment: ExperimentNode): string[] {
  const lines: string[] = ["", "## 实验", ""];
  const bead = experimentBeadId(experiment);
  if (bead) lines.push(`- 对应任务: ${bead}`);
  lines.push(`- method: ${experiment.method || "(未记录)"}`);
  if (experiment.exitCriteria.trim()) lines.push(`- 收尾: ${experiment.exitCriteria.trim()}`);
  if (experiment.scope.trim()) lines.push(`- 范围: ${experiment.scope.trim()}`);
  if (experiment.confidence.trim()) lines.push(`- 置信度: ${experiment.confidence.trim()}`);
  lines.push(`- conditions: ${experiment.conditions.length > 0 ? experiment.conditions.join("; ") : "(无)"}`);
  lines.push(`- result: ${experiment.result || "(未记录)"}`);
  if (experiment.runs.length > 0) {
    lines.push("- 跑过:");
    for (const run of experiment.runs) {
      const where = run.where ? `@${run.where}` : "";
      const pointer = run.pointer ? ` ${run.pointer}` : "";
      const seed = run.seed.trim() ? ` 种子 ${run.seed.trim()}` : "";
      const command = run.command.trim() ? ` 命令 ${run.command.trim()}` : "";
      const outdir = run.outdir.trim() ? ` 目录 ${run.outdir.trim()}` : "";
      const invalid = run.invalidReason.trim() ? `（不算: ${run.invalidReason.trim()}）` : "";
      lines.push(`  - ${run.status}${where}${pointer}${seed}${command}${outdir}${invalid}`);
    }
  }
  if (experiment.artifacts.length > 0) {
    lines.push("- 产物:");
    for (const artifact of experiment.artifacts) {
      lines.push(`  - ${artifact.label} ${artifact.pointer}`);
    }
  }
  lines.push(
    `- 判决: ${experiment.verdict}${experiment.final ? " · 定案" : ""} → verdict: ${entry.fields.verdict || "(未定)"}`,
  );
  const poison = ctx.graph.poisonHit(experiment.id);
  if (poison) {
    const via =
      poison.id === experiment.id
        ? ""
        : `（来自 ${poison.id}${poison.via.length > 0 ? `，经 ${poison.via.join(" → ")}` : ""}）`;
    lines.push(`- 测量不可信${via}: ${poison.reason || "(未写原因)"}。判决仍保留。`);
    if (poison.poisonScope) lines.push(`- 测量范围: ${poison.poisonScope}`);
  }
  lines.push("", "## 产出结论/前提", "");
  const produced = [
    ...relationLines(ctx, "产出", experiment.yields),
    ...relationLines(ctx, "前提", experiment.assumes),
    ...relationLines(ctx, "测量问题", experiment.poisonedBy),
  ];
  lines.push(...(produced.length > 0 ? produced : ["- （无）"]));
  lines.push(...referenceLines(ctx.projectRoot, ctx.config, entry.sources));
  lines.push("", "## 跨边关系", "");
  const cross = [
    ...relationLines(ctx, "direction", experiment.direction),
    ...relationLines(ctx, "hypothesis", experiment.hypothesis),
    ...relationLines(ctx, "from", experiment.from),
    ...relationLines(ctx, "对照", experiment.against),
    ...relationLines(ctx, "来源", experiment.inspiredBy),
    ...relationLines(ctx, "接着做", experiment.continues),
    ...relationLines(ctx, "被接着做", resumedBy(ctx.graph, experiment.id).map((item) => item.id)),
    ...relationLines(ctx, "复现", experiment.replicates),
    ...relationLines(ctx, "用过", experiment.uses),
    ...relationLines(ctx, "依靠", experiment.reliesOn),
    ...relationLines(ctx, "被依靠", reliedBy(ctx.graph, experiment.id).map((item) => item.id)),
    ...relationLines(ctx, "hits", experiment.hits),
    ...relationLines(ctx, "被汇总", gatheredBy(ctx.graph, experiment.id).map((finding) => finding.id)),
    ...relationLines(ctx, "被记为异议", objectedBy(ctx.graph, experiment.id).map((finding) => finding.id)),
    ...relationLines(ctx, "被顶住", withstoodBy(ctx.graph, experiment.id).map((finding) => finding.id)),
    ...relationLines(ctx, "被记为打破", brokenByFindings(ctx.graph, experiment.id).map((finding) => finding.id)),
    ...relationLines(ctx, "被排除", ruledOutBy(ctx.graph, experiment.id).map((finding) => finding.id)),
    ...relationLines(ctx, "被收宽", generalizedBy(ctx.graph, experiment.id).map((finding) => finding.id)),
    ...relationLines(ctx, "被收窄", narrowedBy(ctx.graph, experiment.id).map((finding) => finding.id)),
  ];
  lines.push(...(cross.length > 0 ? cross : ["- （无）"]));
  return lines;
}

function entryBody(ctx: RenderCtx, entry: TreeEntry): string[] {
  const { graph } = ctx;
  const lines: string[] = [];
  const node = entry.node;

  if (entry.synthetic === "objective" && node?.kind === "direction") {
    lines.push("", "## 目标（合成节点）", "");
    lines.push(`- 本节点由方向 \`${node.id}\` 的 goal 生成，不是独立的 cairn 节点。`);
    lines.push(`- goal 全文: ${node.goal || "(未记录)"}`);
    lines.push(`- metric（goal 首句）: ${entry.fields.metric || "(未记录)"}`);
  } else if (entry.synthetic === "objective") {
    lines.push("", "## 目标（合成节点）", "");
    lines.push("- 本节点属于合成项目「未归属方向」，没有对应的方向 goal。");
  } else if (entry.thesisType === "motivation" && node?.kind === "direction") {
    lines.push("", "## 目标", "");
    lines.push(`- goal: ${node.goal || "(未记录)"}`);
    lines.push(
      `- 关联假设 ${graph.hypotheses().filter((h) => h.direction.includes(node.id)).length} 个 · 关联实验 ${graph.experimentsForDirection(node.id).length} 个`,
    );
    lines.push("- Scope: 本帧只含这一方向；卡点不是目标的父；结论不进树。");
    const cross = [
      ...relationLines(ctx, "needs", node.needs),
      ...relationLines(ctx, "hits", node.hits),
      ...relationLines(ctx, "assumes", node.assumes),
    ];
    if (cross.length > 0) lines.push("", "## 跨边关系", "", ...cross);
  } else if (entry.synthetic === "unowned") {
    lines.push("", "## 说明", "");
    lines.push("- 合成项目：收纳没有归属方向的假设 / 实验 / 卡点（cairn-tree 自动归入）。");
    lines.push("- 回到 cairn 给节点补 direction 链接后，重新生成即可归位。");
  } else if (entry.thesisType === "constraint" && node?.kind === "blocker") {
    const mapped = blockerThesisStatus(graph, node);
    lines.push("", "## 卡点", "");
    lines.push(`- 类型: ${node.type}`);
    lines.push(`- conditions: ${node.conditions.length > 0 ? node.conditions.join("; ") : "(无)"}`);
    lines.push(`- 挡住数量（blocked 实验 + dead 方向）: ${graph.blockedCount(node.id)}`);
    if (mapped.dubious) lines.push(`- ⚠ 解药失效（dubious）: ${mapped.note}`);
    else if (mapped.note) lines.push(`- 备注: ${mapped.note}`);
    const hitting = graph.nodesHittingBlocker(node.id);
    const hitLines = [
      ...hitting.directions.map((direction) => `- 撞到的方向: ${refText(ctx, direction.id)}`),
      ...hitting.experiments.map((experiment) => `- 撞到的实验: ${refText(ctx, experiment.id)}`),
    ];
    if (hitLines.length > 0) lines.push("", "### 撞到它的节点", "", ...hitLines);
    if (node.resolvedBy.length > 0) {
      lines.push("", "### 解药（resolvedBy）", "", ...relationLines(ctx, "resolvedBy", node.resolvedBy));
    }
    lines.push("", "## 跨边关系", "");
    const owners = new Set<string>();
    for (const direction of hitting.directions) owners.add(direction.id);
    for (const experiment of hitting.experiments) for (const id of experiment.direction) owners.add(id);
    const ownerList = [...owners].sort();
    if (ownerList.length > 0) {
      lines.push(...ownerList.map((id) => `- 相关方向: ${refText(ctx, id)}`));
      if (ownerList.length > 1 && entry.sourceDirectionId) {
        lines.push(`- 说明: 跨方向卡点只在排序后第一个方向（\`${entry.sourceDirectionId}\`）下成节点，其余方向见上。`);
      }
    } else {
      lines.push("- （无关联方向；本卡点归入「未归属方向」）");
    }
  } else if (entry.synthetic === "bucket") {
    const members = entry.children.filter((child) => child.node?.kind === "experiment");
    lines.push("", "## 说明", "");
    lines.push("- 合成方法桶：收纳本方向没有可用 hypothesis 链接的实验（cairn-tree 自动归桶）。");
    lines.push(`- 成员实验 ${members.length} 个，回到 cairn 补 hypothesis 链接后重新生成即可归位。`);
  } else if (entry.thesisType === "method" && node?.kind === "hypothesis") {
    lines.push("", "## 假设", "");
    lines.push(`- 派生状态: ${graph.hypothesisStatus(node.id)}`);
    lines.push(`- conditions: ${node.conditions.length > 0 ? node.conditions.join("; ") : "(无)"}`);
    const experiments = graph.experimentsForHypothesis(node.id);
    if (experiments.length > 0) {
      lines.push(
        "",
        "### 检验它的实验",
        "",
        ...experiments.map((experiment) => `- ${refText(ctx, experiment.id)}`),
      );
    }
    const cross = [
      ...relationLines(ctx, "direction", node.direction),
      ...relationLines(ctx, "解释", node.of),
    ];
    if (cross.length > 0) lines.push("", "## 跨边关系", "", ...cross);
  } else if (entry.thesisType === "experiment" && node?.kind === "experiment") {
    lines.push(...experimentBody(ctx, entry, node));
  }

  const original = bodyOf(node);
  if (original) lines.push("", "## cairn 正文", "", original);
  return lines;
}

export function renderEntry(entry: TreeEntry, ctx: RenderCtx, effectiveNext: string): string {
  const lines: string[] = ["---", `type: ${entry.thesisType}`, `cairn_id: ${yamlScalar(entry.cairnId)}`];
  const parentBasename = entry.parentCairnId ? ctx.basenameById.get(entry.parentCairnId) : undefined;
  if (parentBasename) lines.push(`parent: ${JSON.stringify(`[[${parentBasename}]]`)}`);
  lines.push(`status: ${entry.status}`);
  if (entry.status === "abandoned") lines.push(`reason: ${yamlScalar(entry.reason)}`);
  lines.push(`status_date: ${entry.statusDate ? yamlScalar(entry.statusDate) : '""'}`);
  lines.push(`next: ${yamlScalar(effectiveNext)}`);
  if (entry.sources.length === 0) {
    lines.push("sources: []");
  } else {
    lines.push("sources:");
    for (const source of entry.sources) lines.push(`  - ${yamlScalar(source)}`);
  }
  lines.push(...renderFields(entry));
  lines.push("---");
  // 生成注释放在 frontmatter 之后：放文件第一行会破坏 Obsidian 的 YAML frontmatter 识别。
  lines.push(`<!-- GENERATED by cairn-tree · ca. ${ctx.date} · 请勿手改，重新运行生成 -->`);
  lines.push("", `# ${entry.title}`, "");
  lines.push(`- cairn id: \`${entry.cairnId}\``);
  if (entry.synthetic) {
    lines.push("- 类型: synthetic → " + entry.thesisType);
  } else if (entry.node) {
    lines.push(`- 类型: ${entry.node.kind} → ${entry.thesisType}`);
  }
  lines.push(`- 状态: ${entry.status}${entry.reason ? `（${entry.reason}）` : ""}`);
  lines.push(...entryBody(ctx, entry));
  // 插件大纲只收这一节到下一个同级及以上标题之间的文字。放在正文最后，
  // 前面的 ## 说明不会被卷进来，后面也没有同级标题把它截断。
  lines.push("", "## Paper paragraph", "", paperParagraph(entry));
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// 写盘：manifest 覆盖保护 + 原子写 + 人工 next 合并 + 幂等
// ---------------------------------------------------------------------------

export interface TreeSummary {
  ok: true;
  command: "cairn-tree";
  root: string;
  out: string;
  date: string;
  direction: string | null;
  scope: TreeScope;
  selection: TreeSelection;
  planDirections: TreePlanDirection[];
  /** 进度视图下未进入本次导出的节点计数（全量视图前四项为 0；findings 为结论总数，不进树）。 */
  filtered: TreeFilterCounts;
  exportedExperiments: TreeExportedExperiments;
  projects: TreeProjectSummary[];
  totals: {
    files: number;
    projects: number;
    directions: number;
    hypotheses: number;
    experiments: number;
    blockers: number;
    findings: number;
    constraints: number;
    methods: number;
    objectives: number;
    buckets: number;
    bucketExperiments: number;
  };
  unowned: TreePlan["unowned"];
  orphans: TreePlan["orphans"];
  warnings: string[];
  preservedNext: number;
  deletedStale: number;
}

interface ManifestFile {
  path: string;
  cairn_id: string;
  generated_next: string;
  explicitNext: boolean;
}

interface Manifest {
  version: number;
  generated_at: string;
  files: ManifestFile[];
}

function writeAtomic(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = join(dirname(path), `.tmp-${process.pid}-${randomUUID()}`);
  const fd = openSync(temp, "wx", 0o644);
  try {
    writeSync(fd, content);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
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

/** 读取单个标量 frontmatter 字段（足够解析本工具写出及 Obsidian 回写过的 next/cairn_id）。 */
export function frontmatterField(text: string, key: string): string | null {
  const normalized = text.replace(/^﻿/, "");
  const lines = normalized.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return null;
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === "---" || lines[i]?.trim() === "...") {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  for (let i = 1; i < end; i++) {
    const match = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(lines[i] ?? "");
    if (!match || match[1] !== key) continue;
    const raw = (match[2] ?? "").trim();
    if (raw === "") return "";
    if (raw === "[]") return "";
    if (raw.startsWith('"')) {
      try {
        const parsed: unknown = JSON.parse(raw);
        return typeof parsed === "string" ? parsed : String(parsed);
      } catch {
        return raw.endsWith('"') && raw.length >= 2 ? raw.slice(1, -1) : raw.slice(1);
      }
    }
    if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) {
      return raw.slice(1, -1).replace(/''/g, "'");
    }
    return raw;
  }
  return null;
}

function parseManifest(raw: string, manifestPath: string): Manifest {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new TreeError("bad-manifest", `manifest 损坏，拒绝覆盖: ${manifestPath}（${(error as Error).message}）`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new TreeError("bad-manifest", `manifest 格式不对，拒绝覆盖: ${manifestPath}`);
  }
  const filesRaw = (data as { files?: unknown }).files;
  if (!Array.isArray(filesRaw)) {
    throw new TreeError("bad-manifest", `manifest 缺少 files 清单，拒绝覆盖: ${manifestPath}`);
  }
  const files: ManifestFile[] = filesRaw.map((item) => {
    if (typeof item === "string") return { path: item, cairn_id: "", generated_next: "", explicitNext: false };
    if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      const explicit = Object.prototype.hasOwnProperty.call(record, "generated_next");
      return {
        path: String(record.path ?? ""),
        cairn_id: String(record.cairn_id ?? ""),
        generated_next: explicit ? String(record.generated_next ?? "") : "",
        explicitNext: explicit,
      };
    }
    return { path: "", cairn_id: "", generated_next: "", explicitNext: false };
  });
  return {
    version: typeof (data as { version?: unknown }).version === "number" ? (data as { version: number }).version : 1,
    generated_at: String((data as { generated_at?: unknown }).generated_at ?? ""),
    files,
  };
}

function safeRelPath(outDir: string, rel: string): string {
  const normalized = rel.replaceAll("\\", "/");
  const target = resolve(join(outDir, normalized));
  const base = resolve(outDir);
  if (target !== base && !target.startsWith(`${base}/`)) {
    throw new TreeError("bad-manifest", `manifest 含越界路径，拒绝覆盖: ${rel}`);
  }
  return target;
}

export interface ExportOptions {
  outDir: string;
  projectRoot: string;
  directionId?: string | null;
  scope?: TreeScope;
  includeDirectionIds?: readonly string[];
  /** 生成日期（默认今天）；测试可固定以验证幂等。 */
  date?: string;
}

export function exportTree(graph: TreeGraph, options: ExportOptions): TreeSummary {
  const outDir = resolve(options.outDir);
  const projectRoot = resolve(options.projectRoot);
  const dataDir = join(projectRoot, ".cairn");
  if (outDir === projectRoot) {
    throw new TreeError("bad-out", "--out 不能是项目根目录（会混入非生成文件）；请给一个空目录或 cairn-tree/ 子目录");
  }
  if (outDir === dataDir || outDir.startsWith(`${dataDir}/`)) {
    throw new TreeError("bad-out", "--out 不能指向 .cairn/ 内（cairn-tree 只读 .cairn，绝不回写）");
  }
  const date = options.date ?? todayIso();
  const plan = buildTreePlan(graph, {
    directionId: options.directionId ?? null,
    scope: options.scope ?? "full",
    ...(options.includeDirectionIds !== undefined
      ? { includeDirectionIds: options.includeDirectionIds }
      : {}),
  });
  // References 的指针解析要吃 evidenceRoots：只读一次 config，坏 JSON 时回退无映射，
  // 不让整次导出失败（loadTreeGraph 也只查 config.json 存在、不解析它）。
  let treeConfig: TrailConfig;
  try {
    treeConfig = loadConfig(dataDir);
  } catch {
    treeConfig = { version: 1, conditions: {} };
  }

  const basenameById = new Map(plan.entries.map((entry) => [entry.cairnId, entry.basename]));

  const manifestPath = join(outDir, MANIFEST_NAME);
  let oldManifest: Manifest | null = null;
  if (existsSync(outDir)) {
    if (!lstatSync(outDir).isDirectory()) {
      throw new TreeError("bad-out", `--out 不是目录: ${outDir}`);
    }
    const existing = readdirSync(outDir);
    if (existing.length > 0) {
      if (!existsSync(manifestPath)) {
        throw new TreeError(
          "out-not-empty",
          `--out 目录非空且没有 ${MANIFEST_NAME}，拒绝写入: ${outDir}（换一个空目录，或先移走其中文件）`,
        );
      }
      oldManifest = parseManifest(readFileSync(manifestPath, "utf8"), manifestPath);
    }
  }

  // 人工 next 合并：旧文件 next 与当时生成的 generated_next 不同即视为人工改过（含清空），原样保留。
  const oldById = new Map<string, { next: string; generatedNext: string; explicitNext: boolean }>();
  const oldByPath = new Map<string, { next: string; generatedNext: string; explicitNext: boolean }>();
  if (oldManifest) {
    for (const file of oldManifest.files) {
      const target = safeRelPath(outDir, file.path);
      let text: string;
      try {
        text = readFileSync(target, "utf8");
      } catch {
        continue;
      }
      const next = frontmatterField(text, "next") ?? "";
      const cairnId = frontmatterField(text, "cairn_id") ?? file.cairn_id;
      const record = { next, generatedNext: file.generated_next, explicitNext: file.explicitNext };
      if (cairnId) oldById.set(cairnId, record);
      oldByPath.set(file.path.replaceAll("\\", "/"), record);
    }
  }

  const effectiveNext = (entry: TreeEntry): { next: string; preserved: boolean } => {
    const old = oldById.get(entry.cairnId) ?? oldByPath.get(entry.relPath);
    if (!old) return { next: entry.next, preserved: false };
    if (old.explicitNext) {
      return old.next !== old.generatedNext
        ? { next: old.next, preserved: true }
        : { next: entry.next, preserved: false };
    }
    return old.next !== "" ? { next: old.next, preserved: true } : { next: entry.next, preserved: false };
  };

  mkdirSync(outDir, { recursive: true });

  // 先建父后建子即 entries 顺序；内容全部内存生成后逐个原子写。
  let preservedNext = 0;
  const contents = new Map<string, string>();
  for (const entry of plan.entries) {
    const effective = effectiveNext(entry);
    if (effective.preserved) preservedNext++;
    contents.set(
      entry.relPath,
      renderEntry(entry, { graph, date, basenameById, projectRoot, config: treeConfig }, effective.next),
    );
  }
  for (const entry of plan.entries) {
    writeAtomic(join(outDir, entry.relPath), contents.get(entry.relPath)!);
  }

  // 只删除旧 manifest 清单内、这次不再生成的文件；清单外用户文件不碰。
  let deletedStale = 0;
  if (oldManifest) {
    const newPaths = new Set(plan.entries.map((entry) => entry.relPath));
    const staleDirs = new Set<string>();
    for (const file of oldManifest.files) {
      const rel = file.path.replaceAll("\\", "/");
      if (newPaths.has(rel)) continue;
      const target = safeRelPath(outDir, rel);
      try {
        if (lstatSync(target).isFile()) {
          unlinkSync(target);
          deletedStale++;
          staleDirs.add(dirname(target));
        }
      } catch {
        // 已不存在则忽略
      }
    }
    for (const dir of [...staleDirs].sort((a, b) => b.length - a.length)) {
      try {
        rmdirSync(dir);
      } catch {
        // 非空（可能有用户文件）则保留
      }
    }
  }

  const manifest: Manifest = {
    version: 1,
    generated_at: new Date().toISOString(),
    files: plan.entries.map((entry) => ({
      path: entry.relPath,
      cairn_id: entry.cairnId,
      generated_next: entry.next,
      explicitNext: true,
    })),
  };
  writeAtomic(
    manifestPath,
    `${JSON.stringify(
      {
        version: manifest.version,
        generated_at: manifest.generated_at,
        files: manifest.files.map(({ path, cairn_id, generated_next }) => ({ path, cairn_id, generated_next })),
      },
      null,
      2,
    )}\n`,
  );

  const warnings: string[] = [];
  if (plan.selection === "plan" && plan.planDirections.length > 1) {
    warnings.push(
      `标记了 ${plan.planDirections.length} 个开发计划方向（${plan.planDirections.map((item) => item.id).join(", ")}），默认视图会把它们都导出；只保留一个可用 cairn-tree unplan <方向>`,
    );
  }
  if (plan.scope === "full") {
    if (plan.orphans.experimentsWithoutDirection > 0) {
      warnings.push(
        plan.unowned.projectCreated
          ? `无方向归属的实验 ${plan.orphans.experimentsWithoutDirection} 个（已放入「${UNOWNED_TITLE}」项目）`
          : `无方向归属的实验 ${plan.orphans.experimentsWithoutDirection} 个（单方向导出未单独成项目）`,
      );
    }
    if (plan.orphans.blockersNotPlaced > 0) {
      warnings.push(
        `未放置的卡点 ${plan.orphans.blockersNotPlaced} 个（没有撞到任何方向或实验，不进树）`,
      );
    }
  }

  const realCount = (kind: Kind) => plan.entries.filter((e) => e.node?.kind === kind).length;
  return {
    ok: true,
    command: "cairn-tree",
    root: projectRoot,
    out: outDir,
    date,
    direction: options.directionId ?? null,
    scope: plan.scope,
    selection: plan.selection,
    planDirections: plan.planDirections,
    filtered: plan.filtered,
    exportedExperiments: plan.exportedExperiments,
    projects: plan.projects,
    totals: {
      files: plan.entries.length,
      projects: plan.projects.length,
      directions: realCount("direction"),
      hypotheses: realCount("hypothesis"),
      experiments: realCount("experiment"),
      blockers: realCount("blocker"),
      findings: plan.filtered.findings,
      constraints: plan.entries.filter((e) => e.thesisType === "constraint").length,
      methods: plan.entries.filter((e) => e.thesisType === "method").length,
      objectives: plan.entries.filter((e) => e.thesisType === "objective").length,
      buckets: plan.entries.filter((e) => e.synthetic === "bucket").length,
      bucketExperiments: plan.bucketExperiments,
    },
    unowned: plan.unowned,
    orphans: plan.orphans,
    warnings,
    preservedNext,
    deletedStale,
  };
}
