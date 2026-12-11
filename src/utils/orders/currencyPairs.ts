/** Stable label for a directed pair so AED/USDT and USDT/AED share one option. */
export function canonicalCurrencyPair(pair: string): string {
  const [left, right] = pair.split("/").map((part) => part.trim());
  if (!left || !right) return pair;
  return left.localeCompare(right) <= 0 ? `${left}/${right}` : `${right}/${left}`;
}

export function uniqueCanonicalCurrencyPairs(pairs: string[]): string[] {
  return Array.from(new Set(pairs.map(canonicalCurrencyPair))).sort();
}

/** Expand each selected pair so the query matches both buy and sell directions. */
export function expandCurrencyPairs(pairs: string[]): string[] {
  const expanded = new Set<string>();
  for (const pair of pairs) {
    const [left, right] = pair.split("/").map((part) => part.trim());
    if (!left || !right) continue;
    expanded.add(`${left}/${right}`);
    if (left !== right) expanded.add(`${right}/${left}`);
  }
  return Array.from(expanded);
}
