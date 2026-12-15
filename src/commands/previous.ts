/**
 * 上一提交里的字段差异。
 *
 * 不建历史目录。基线先取 HEAD：工作区文件与 HEAD 有语义字段差异时用它。
 * 没有差异再看 HEAD 与 HEAD~1 里的同一路径；仍无差异或取不到基线则为 null。
 * 两侧都走 parseNode，关系块、键名别名和空白不算改口。
 */

import { dirname, relative, resolve, sep } from "node:path";

import { parseNode, type AnyNode } from "../model.ts";

export interface PreviousRevision {
  /** 基线提交的完整 sha。 */
  commit: string;
  /** 相对基线变了的字段名，固定顺序，不含正文。 */
  changed: string[];
}

const SCALAR_FIELDS = [
  "title",
  "date",
  "body",
  "goal",
  "status",
  "method",
  "result",
  "verdict",
  "final",
  "commit",
  "bead",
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
  "yields",
  "evidence",
  "resolvedBy",
  "supersedes",
] as const;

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

/** 解析后的字段名；不包括 file。extra 按子键单独比。 */
export function changedFieldNames(current: AnyNode, baseline: AnyNode): string[] {
  const changed: string[] = [];
  for (const field of SCALAR_FIELDS) {
    if (!(field in current) && !(field in baseline)) continue;
    const left = fieldValue(current, field);
    const right = fieldValue(baseline, field);
    if (left === undefined && right === undefined) continue;
    if (left !== right) changed.push(field);
  }
  for (const field of LIST_FIELDS) {
    if (!(field in current) && !(field in baseline)) continue;
    const left = fieldValue(current, field);
    const right = fieldValue(baseline, field);
    if (left === undefined && right === undefined) continue;
    const leftList = Array.isArray(left) ? (left as string[]) : [];
    const rightList = Array.isArray(right) ? (right as string[]) : [];
    if (!sameList(leftList, rightList)) changed.push(field);
  }

  const leftExtra = current.extra ?? {};
  const rightExtra = baseline.extra ?? {};
  const extraKeys = [...new Set([...Object.keys(leftExtra), ...Object.keys(rightExtra)])].sort();
  for (const key of extraKeys) {
    if (JSON.stringify(leftExtra[key]) !== JSON.stringify(rightExtra[key])) changed.push(key);
  }
  return changed;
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
  const changed = changedFieldNames(current, parsed.node);
  if (changed.length === 0) return null;
  const sha = git(repo, ["rev-parse", rev]);
  if (!sha?.ok) return null;
  return { commit: sha.text.trim(), changed };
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
