/**
 * The command palette's matcher: every character of the query appears in the text, in order, ignoring case. Lower
 * scores are better: a match at the start of a word, and characters close together, rank first. null: no match.
 */
export function paletteScore(query: string, text: string): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const t = text.toLowerCase();
  let score = 0;
  let from = 0;
  let last = -1;
  for (const ch of q) {
    if (ch === ' ') continue;
    const i = t.indexOf(ch, from);
    if (i < 0) return null;
    const wordStart = i === 0 || /[\s·:/_-]/.test(t[i - 1]!);
    score += (last < 0 ? i : i - last - 1) + (wordStart ? 0 : 1);
    last = i;
    from = i + 1;
  }
  return score;
}

/** Items that match, best first; ties keep their order. */
export function paletteFilter<T>(query: string, items: readonly T[], text: (it: T) => string): T[] {
  return items
    .map((it, n) => ({ it, n, s: paletteScore(query, text(it)) }))
    .filter((x): x is { it: T; n: number; s: number } => x.s !== null)
    .sort((a, b) => a.s - b.s || a.n - b.n)
    .map((x) => x.it);
}
