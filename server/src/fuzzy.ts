import { normName } from "./util.ts";

/** Typo-tolerant search matching: each query word must match a distinct
 * target word by prefix or a few edits. Words with digits match exactly. */

/** Edits a query word of this length may carry and still count as a match. */
export function allowedEdits(length: number): number {
  if (length < 4) return 0;
  if (length < 7) return 1;
  if (length < 10) return 2;
  return 3;
}

/**
 * Smallest edit distance between `query` and any prefix of `target`
 * (optimal string alignment, so a swapped pair of letters is one edit).
 * Returns Infinity once the distance must exceed `limit`.
 */
export function prefixDistance(query: string, target: string, limit: number): number {
  const n = query.length;
  const m = target.length;
  if (!n) return 0;
  if (!m) return n <= limit ? n : Infinity;
  let prevPrev: number[] = [];
  let prev = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const row = [i];
    let rowMin = i;
    for (let j = 1; j <= m; j++) {
      const cost = query[i - 1] === target[j - 1] ? 0 : 1;
      let value = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && query[i - 1] === target[j - 2] && query[i - 2] === target[j - 1]) {
        value = Math.min(value, prevPrev[j - 2] + 1);
      }
      row.push(value);
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > limit) return Infinity;
    prevPrev = prev;
    prev = row;
  }
  // Any prefix of the target may end the match, so take the best column.
  const best = Math.min(...prev);
  return best <= limit ? best : Infinity;
}

function wordDistance(query: string, target: string): number {
  if (target.startsWith(query)) return 0;
  if (/\d/.test(query) || /\d/.test(target)) return Infinity;
  const limit = allowedEdits(query.length);
  if (!limit) return Infinity;
  return prefixDistance(query, target, limit);
}

export type FuzzyTarget = { words: string[]; compact: string };

export function fuzzyTarget(...texts: (string | null | undefined)[]): FuzzyTarget {
  const words = texts.flatMap((text) => normName(text).split(" ")).filter(Boolean);
  return { words, compact: normName(texts[0]).replace(/ /g, "") };
}

/** A query read once for every row it is scored against. Longer words come
 *  first: they are more distinctive, so they claim their target word first.
 *  Names share most of their words, so each distance is kept. */
export type FuzzyQuery = { word: string; distances: Map<string, number> }[];

export function fuzzyQuery(query: string): FuzzyQuery {
  return normName(query).split(" ").filter(Boolean).sort((a, b) => b.length - a.length)
    .map((word) => ({ word, distances: new Map() }));
}

/**
 * Total edits needed for `query` to match `target`, or Infinity when it does
 * not. Query words are matched to distinct target words in any order.
 */
export function fuzzyScore(query: FuzzyQuery, target: FuzzyTarget): number {
  if (!query.length || !target.words.length) return Infinity;
  const used = new Set<number>();
  let total = 0;
  for (const { word, distances } of query) {
    let best = Infinity;
    let bestIndex = -1;
    for (let index = 0; index < target.words.length; index++) {
      if (used.has(index)) continue;
      const candidate = target.words[index];
      let distance = distances.get(candidate);
      if (distance === undefined) { distance = wordDistance(word, candidate); distances.set(candidate, distance); }
      if (distance < best) { best = distance; bestIndex = index; }
    }
    if (bestIndex < 0) return compactScore(query, target);
    used.add(bestIndex);
    total += best;
  }
  return Math.min(total, compactScore(query, target));
}

/** "jonjones" typed as one run against the whole name. */
function compactScore(query: FuzzyQuery, target: FuzzyTarget): number {
  const joined = query[0].word;
  if (query.length !== 1 || joined.length < 7 || !target.compact) return Infinity;
  if (target.compact.startsWith(joined)) return 0;
  if (/\d/.test(joined)) return Infinity;
  return prefixDistance(joined, target.compact, allowedEdits(joined.length));
}

/**
 * Splits "a vs b", "a v b", "a versus b" or "a @ b" into its two sides, or
 * returns null for a query that names only one side.
 */
export function splitMatchup(query: string): [string, string] | null {
  const parts = normName(query.replace(/@/g, " vs ")).split(/\s+(?:vs|v|versus)\s+/);
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return [parts[0], parts[1]];
}

/**
 * The rows a typed filter finds, by the rules the site's list filters share
 * (`client/src/search.ts`): spacing, punctuation and word order never matter
 * ("tmobile" finds "T-Mobile Arena"), words may be cut short, and only when
 * nothing matches that way may a longer word carry a typo or two.
 */
export function searchList<T>(rows: T[], query: string, text: (row: T) => string): T[] {
  const normalized = normName(query);
  if (!normalized) return rows;
  const words = normalized.split(" ");
  const haystacks = rows.map((row) => normName(text(row)));
  const strict = rows.filter((_, index) => containsTyped(haystacks[index], normalized));
  if (strict.length) return strict;
  return rows.filter((_, index) => {
    const targets = haystacks[index].split(" ");
    return words.every((word) => targets.some((target) => wordDistance(word, target) !== Infinity));
  });
}

/** The first half of `searchList`, for a row tested on its own: `text` holds
 *  every word of `query` (both already `normName`d), spacing ignored. */
export function containsTyped(text: string, query: string): boolean {
  if (text.includes(query)) return true;
  const compact = text.replace(/ /g, "");
  if (compact.includes(query.replace(/ /g, ""))) return true;
  // A word of one or two letters has to start a word, or "t" would be found anywhere.
  const words = text.split(" ");
  return query.split(" ").every((word) => (word.length > 2 ? compact.includes(word) : words.some((target) => target.startsWith(word))));
}
