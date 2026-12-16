/**
 * 检索：精确 id -> 标题 -> 别名 -> 正文，逐级降权。
 *
 * 中英混排用 NFKC + 小写 + 子串匹配；中文不做分词（避免词典依赖），
 * 别名机制负责同义说法。查询参数按空白 / 中英文逗号拆成多个词，要求全部命中。
 */

import type { AnyNode } from "./model.ts";

export type SearchField = "id" | "title" | "alias" | "body" | "mixed";

export interface SearchMatch {
  node: AnyNode;
  score: number;
  field: SearchField;
}

export function normalizeText(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

export function splitQueryArgs(args: readonly string[]): string[] {
  return args
    .flatMap((arg) => normalizeText(arg).split(/[\s,，、;；]+/u))
    .map((term) => term.trim())
    .filter(Boolean);
}

function searchableExtra(node: AnyNode): string {
  switch (node.kind) {
    case "direction":
      return node.goal;
    case "experiment":
      return `${node.method}\n${node.exitCriteria}\n${node.scope}\n${node.confidence}\n${node.poisonScope}\n${node.result}\n${node.runs.map((run) => `${run.where}\n${run.pointer}\n${run.seed}\n${run.command}\n${run.outdir}\n${run.invalidReason}`).join("\n")}\n${node.artifacts.map((artifact) => `${artifact.label}\n${artifact.pointer}`).join("\n")}`

    case "finding":
      return node.scope;
    default:
      return "";
  }
}

export function searchNodes(nodes: Iterable<AnyNode>, rawTerms: readonly string[]): SearchMatch[] {
  const terms = rawTerms.map(normalizeText).filter(Boolean);
  if (terms.length === 0) return [];
  const query = terms.join(" ");
  const results: SearchMatch[] = [];

  for (const node of nodes) {
    const id = normalizeText(node.id);
    const title = normalizeText(node.title);
    const aliases = node.aliases.map(normalizeText);
    const body = `${normalizeText(node.body)}\n${normalizeText(searchableExtra(node))}`;
    const everything = [id, title, ...aliases, body];

    if (!terms.every((term) => everything.some((field) => field.includes(term)))) continue;

    let score = 0;
    let field: SearchField = "mixed";

    if (id === query) {
      score = 1000;
      field = "id";
    } else if (title === query) {
      score = 950;
      field = "title";
    } else if (aliases.some((alias) => alias === query)) {
      score = 900;
      field = "alias";
    } else if (title.includes(query)) {
      score = 700 + Math.round((100 * query.length) / Math.max(title.length, 1));
      field = "title";
    } else if (aliases.some((alias) => alias.includes(query))) {
      score = 650;
      field = "alias";
    } else if (terms.every((term) => title.includes(term))) {
      score = 600;
      field = "title";
    } else if (terms.every((term) => aliases.some((alias) => alias.includes(term)))) {
      score = 550;
      field = "alias";
    } else if (terms.every((term) => id.includes(term))) {
      score = 500;
      field = "id";
    } else if (terms.every((term) => body.includes(term))) {
      score = 150;
      field = "body";
    } else {
      score = 100;
      field = "mixed";
    }

    results.push({ node, score, field });
  }

  results.sort(
    (left, right) =>
      right.score - left.score ||
      (right.node.date || "").localeCompare(left.node.date || "") ||
      left.node.id.localeCompare(right.node.id),
  );
  return results;
}
