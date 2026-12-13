import { lastName, normalizeSearch } from "./format.ts";

/** The title can outlive a replacement, and card order isn't reliable billing.
 * Only use portraits for an unambiguous pairing, in the advertised order. */
export function posterSides<T extends { name: string }>(names: string[], fights: { f1: T; f2: T }[]) {
  if (names.length !== 2) return null;
  const left = normalizeSearch(names[0]);
  const right = normalizeSearch(names[1].replace(/\s+\d+$/, ""));
  if (!left || !right || left === right) return null;
  let pair: [T, T] | null = null;
  for (const { f1, f2 } of fights) {
    const a = normalizeSearch(lastName(f1.name));
    const b = normalizeSearch(lastName(f2.name));
    if (a === left && b === right) {
      if (pair) return null;
      pair = [f1, f2];
    } else if (b === left && a === right) {
      if (pair) return null;
      pair = [f2, f1];
    }
  }
  return pair;
}
