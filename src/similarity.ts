/**
 * 标题相似度：用于 stats / doctor 的“疑似重复”检测。
 *
 * 中英混排：英文按词切分，中文按单字 + 二元组切分，过滤停用字。
 * 相似度用“包含度”（交集 / 较短集合），比 Jaccard 更适合一长一短的标题。
 */

const STOP_CHARS = new Set("的了和与及或在把是有无个次中上下为用到从能会就都而其这那地得着过".split(""));
const STOP_WORDS = new Set(["the", "a", "an", "of", "to", "and", "or", "in", "on", "for", "with", "is", "are"]);

export function titleTerms(text: string): Set<string> {
  const normalized = text.normalize("NFKC").toLowerCase();
  const terms = new Set<string>();

  for (const word of normalized.split(/[^\p{L}\p{N}]+/u)) {
    if (!word) continue;
    if (/^\p{Script=Han}+$/u.test(word)) {
      for (const char of word) {
        if (!STOP_CHARS.has(char)) terms.add(char);
      }
      for (let i = 0; i + 1 < word.length; i++) {
        const bigram = word.slice(i, i + 2);
        if ([...bigram].every((char) => STOP_CHARS.has(char))) continue;
        terms.add(bigram);
      }
    } else if (word.length > 1 && !STOP_WORDS.has(word)) {
      terms.add(word);
    }
  }
  return terms;
}

export function containment(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const item of small) if (large.has(item)) shared++;
  return shared / small.size;
}

export interface SimilarPair {
  a: string;
  b: string;
  score: number;
}

export function similarTitlePairs(
  items: ReadonlyArray<{ id: string; title: string }>,
  threshold = 0.6,
  maxCandidatesPerItem = 200,
): SimilarPair[] {
  if (items.length < 2) return [];
  const terms = items.map((item) => titleTerms(item.title));
  const index = new Map<string, number[]>();
  for (let i = 0; i < items.length; i++) {
    for (const term of terms[i]!) {
      const posting = index.get(term);
      if (posting) posting.push(i);
      else index.set(term, [i]);
    }
  }

  const pairs = new Map<string, SimilarPair>();
  for (let i = 0; i < items.length; i++) {
    const candidates = new Set<number>();
    for (const term of terms[i]!) {
      for (const j of index.get(term) ?? []) {
        if (j !== i) candidates.add(j);
        if (candidates.size >= maxCandidatesPerItem) break;
      }
      if (candidates.size >= maxCandidatesPerItem) break;
    }
    for (const j of candidates) {
      const score = containment(terms[i]!, terms[j]!);
      if (score < threshold) continue;
      const a = items[i]!;
      const b = items[j]!;
      const key = a.id < b.id ? `${a.id}\u0000${b.id}` : `${b.id}\u0000${a.id}`;
      pairs.set(key, { a: a.id, b: b.id, score });
    }
  }
  return [...pairs.values()].sort((left, right) => right.score - left.score || left.a.localeCompare(right.a));
}
