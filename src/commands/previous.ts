/**
 * 上一提交里的字段差异。
 *
 * 不建历史目录。基线先取 HEAD：工作区文件与 HEAD 有语义字段差异时用它。
 * 没有差异再看 HEAD 与 HEAD~1 里的同一路径；仍无差异或取不到基线则为 null。
 * 两侧都走 parseNode，关系块、键名别名和空白不算改口。
 * 短字段附旧值到新值，列表附增减，body / method / result 只留字段名。
 */

import { dirname, relative, resolve, sep } from "node:path";

import { formatArtifactRecord, formatRunRecord, parseNode, type AnyNode, type ArtifactRecord, type RunRecord } from "../model.ts";

export interface PreviousRevision {
  /** 基线提交的完整 sha。 */
  commit: string;
  /** 相对基线变了的字段名，固定顺序，不含正文。 */
  changed: string[];
  /**
   * 短字段的旧值到新值，以及列表字段的增减。
   * 键是字段名，顺序与 changed 一致。body / method / result 只出现在 changed 里。
   */
  values: Record<string, FieldChange>;
}

/** 短字段写旧值到新值；列表字段只写增了什么、去掉了什么。 */
export type FieldChange =
  | { from: string; to: string }
  | { added: string[]; removed: string[] };

/** 输出形如 `verdict: open -> refute`。空串写成 (空)。 */
export const SHORT_FIELDS = ["title", "verdict", "status", "bead", "reopen", "exitCriteria", "scope", "confidence", "poisonScope"] as const;

/** 只写字段名，不贴正文。 */
const NAME_ONLY_FIELDS = ["body", "method", "result"] as const;

const SCALAR_FIELDS = [
  "title",
  "date",
  "body",
  "goal",
  "status",
  "method",
  "exitCriteria",
  "scope",
  "poisonScope",
  "result",
  "verdict",
  "final",
  "commit",
  "bead",
  "reopen",
  "type",
  "confidence",
] as const;

const LIST_FIELDS = [
  "aliases",
  "needs",
  "hits",
  "assumes",
  "conditions",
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
  "yields",
  "evidence",
  "resolvedBy",
  "supersedes",
  "gathers",
  "objects",
  "generalizes",
  "narrows",
  "withstands",
  "brokenBy",
  "rulesOut",
] as const;

const SHORT_FIELD_SET = new Set<string>(SHORT_FIELDS);
const NAME_ONLY_SET = new Set<string>(NAME_ONLY_FIELDS);
const LIST_FIELD_SET = new Set<string>(LIST_FIELDS);

interface GitText {
  ok: boolean;
  text: string;
}

function git(cwd: string, args: string[]): GitText | null {
  try {
    const proc = Bun.spawnSync({
      cmd: ["git", "-C", cwd, ...args],
      stdout: "pipe",
      stderr: "ignore",
    });
    if (proc.exitCode !== 0) return { ok: false, text: "" };
    return { ok: true, text: proc.stdout.toString() };
  } catch {
    return null;
  }
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((item, index) => item === right[index]);
}

function fieldValue(node: AnyNode, field: string): unknown {
  return (node as unknown as Record<string, unknown>)[field];
}

function isRunRecord(value: unknown): value is RunRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as RunRecord;
  return (
    typeof record.status === "string" &&
    typeof record.where === "string" &&
    typeof record.pointer === "string" &&
    typeof record.seed === "string" &&
    typeof record.command === "string" &&
    typeof record.outdir === "string" &&
    typeof record.invalidReason === "string"
  );
}

function isArtifactRecord(value: unknown): value is ArtifactRecord {
  if (!value || typeof value !== "object" || isRunRecord(value)) return false;
  const record = value as ArtifactRecord;
  return typeof record.label === "string" && typeof record.pointer === "string";
}

function asList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === "string") return [item];
    if (isRunRecord(item)) return [formatRunRecord(item)];
    if (isArtifactRecord(item)) return [formatArtifactRecord(item)];
    return [];
  });
}

/** 空串写成 (空)，避免 `-> refute` 看不出旧值。 */
function displayScalar(value: unknown): string {
  if (value === undefined || value === null) return "(空)";
  if (typeof value === "boolean") return value ? "true" : "false";
  const text = String(value).replace(/\s+/g, " ").trim();
  return text || "(空)";
}

/**
 * 多次出现按次数相减：左侧多出来的是增加，右侧多出来的是去掉。
 * 顺序变了但成员没变时两侧都是空。
 */
export function listMembershipDiff(
  current: readonly string[],
  baseline: readonly string[],
): { added: string[]; removed: string[] } {
  const baselineCount = new Map<string, number>();
  for (const item of baseline) baselineCount.set(item, (baselineCount.get(item) ?? 0) + 1);
  const currentCount = new Map<string, number>();
  for (const item of current) currentCount.set(item, (currentCount.get(item) ?? 0) + 1);

  const added: string[] = [];
  const seenAdded = new Map<string, number>();
  for (const item of current) {
    const used = (seenAdded.get(item) ?? 0) + 1;
    seenAdded.set(item, used);
    if (used > (baselineCount.get(item) ?? 0)) added.push(item);
  }

  const removed: string[] = [];
  const seenRemoved = new Map<string, number>();
  for (const item of baseline) {
    const used = (seenRemoved.get(item) ?? 0) + 1;
    seenRemoved.set(item, used);
    if (used > (currentCount.get(item) ?? 0)) removed.push(item);
  }
  return { added, removed };
}

function pushChange(changed: string[], values: Record<string, FieldChange>, field: string, change: FieldChange | null): void {
  changed.push(field);
  if (change) values[field] = change;
}

/** 解析后的字段差异；不包括 file。extra 按子键单独比，只报字段名。 */
export function changedFields(current: AnyNode, baseline: AnyNode): { changed: string[]; values: Record<string, FieldChange> } {
  const changed: string[] = [];
  const values: Record<string, FieldChange> = {};
  for (const field of SCALAR_FIELDS) {
    if (!(field in current) && !(field in baseline)) continue;
    const left = fieldValue(current, field);
    const right = fieldValue(baseline, field);
    if (left === undefined && right === undefined) continue;
    if (left === right) continue;
    if (NAME_ONLY_SET.has(field)) {
      pushChange(changed, values, field, null);
      continue;
    }
    if (SHORT_FIELD_SET.has(field)) {
      pushChange(changed, values, field, { from: displayScalar(right), to: displayScalar(left) });
      continue;
    }
    pushChange(changed, values, field, null);
  }
  for (const field of LIST_FIELDS) {
    if (!(field in current) && !(field in baseline)) continue;
    const leftList = asList(fieldValue(current, field));
    const rightList = asList(fieldValue(baseline, field));
    if (sameList(leftList, rightList)) continue;
    const diff = listMembershipDiff(leftList, rightList);
    pushChange(changed, values, field, diff);
  }

  const leftExtra = current.extra ?? {};
  const rightExtra = baseline.extra ?? {};
  const extraKeys = [...new Set([...Object.keys(leftExtra), ...Object.keys(rightExtra)])].sort();
  for (const key of extraKeys) {
    if (JSON.stringify(leftExtra[key]) === JSON.stringify(rightExtra[key])) continue;
    if (LIST_FIELD_SET.has(key) || SCALAR_FIELDS.includes(key as (typeof SCALAR_FIELDS)[number])) continue;
    pushChange(changed, values, key, null);
  }
  return { changed, values };
}

/** 解析后的字段名；不包括 file。extra 按子键单独比。 */
export function changedFieldNames(current: AnyNode, baseline: AnyNode): string[] {
  return changedFields(current, baseline).changed;
}

function repoRelative(repo: string, file: string): string | null {
  const rel = relative(resolve(repo), resolve(file));
  if (rel === "" || rel.startsWith(`..${sep}`) || rel === ".." || rel.startsWith("/")) return null;
  return rel.split(sep).join("/");
}

function blobText(repo: string, rev: string, path: string): string | null {
  const blob = git(repo, ["cat-file", "blob", `${rev}:${path}`]);
  if (!blob?.ok) return null;
  return blob.text;
}

function revisionAgainst(
  current: AnyNode,
  repo: string,
  rev: string,
  path: string,
): PreviousRevision | null {
  const text = blobText(repo, rev, path);
  if (text === null) return null;
  const parsed = parseNode(text, current.file);
  if (!parsed.node) return null;
  const { changed, values } = changedFields(current, parsed.node);
  if (changed.length === 0) return null;
  const sha = git(repo, ["rev-parse", rev]);
  if (!sha?.ok) return null;
  return { commit: sha.text.trim(), changed, values };
}

/**
 * 节点文件相对上一提交的字段差异。
 * 没有 git、未跟踪、与上一提交相同、或基线解析失败时返回 null，不抛错。
 */
export function previousRevision(node: AnyNode): PreviousRevision | null {
  const file = node.file;
  if (!file) return null;
  const top = git(dirname(file), ["rev-parse", "--show-toplevel"]);
  if (!top?.ok) return null;
  const repo = top.text.trim();
  const path = repoRelative(repo, file);
  if (!path) return null;

  const tracked = git(repo, ["ls-files", "--error-unmatch", "--", path]);
  if (!tracked?.ok) return null;

  const head = revisionAgainst(node, repo, "HEAD", path);
  if (head) return head;

  const parentExists = git(repo, ["rev-parse", "--verify", "--quiet", "HEAD~1"]);
  if (!parentExists?.ok) return null;
  return revisionAgainst(node, repo, "HEAD~1", path);
}
