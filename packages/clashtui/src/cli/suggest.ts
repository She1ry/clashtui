/**
 * clap-compatible "did you mean" suggestions.
 *
 * clap 4.5 uses `strsim::jaro` and keeps every candidate with a confidence
 * strictly greater than 0.7, sorted ascending by confidence. Argument and
 * value suggestions use only the last (most similar) candidate; subcommand
 * suggestions keep the whole list. Porting the metric exactly keeps the
 * rendered error text identical to the Rust binary.
 */

/** Jaro similarity, ported from `strsim` 0.11 `generic_jaro`. */
export function jaro(a: string, b: string): number {
  const aChars = Array.from(a);
  const bChars = Array.from(b);
  const aLen = aChars.length;
  const bLen = bChars.length;

  if (aLen === 0 && bLen === 0) return 1;
  if (aLen === 0 || bLen === 0) return 0;

  const searchRange = Math.max(0, Math.floor(Math.max(aLen, bLen) / 2) - 1);
  const aFlags = new Array<boolean>(aLen).fill(false);
  const bFlags = new Array<boolean>(bLen).fill(false);
  let matches = 0;

  for (let i = 0; i < aLen; i += 1) {
    const aChar = aChars[i]!;
    const minBound = i > searchRange ? i - searchRange : 0;
    const maxBound = Math.min(bLen, i + searchRange + 1);
    for (let j = 0; j < maxBound; j += 1) {
      if (minBound <= j && aChar === bChars[j] && bFlags[j] !== true) {
        aFlags[i] = true;
        bFlags[j] = true;
        matches += 1;
        break;
      }
    }
  }

  if (matches === 0) return 0;

  let transpositions = 0;
  let bIndex = 0;
  for (let i = 0; i < aLen; i += 1) {
    if (aFlags[i] !== true) continue;
    while (bIndex < bLen) {
      const flag = bFlags[bIndex];
      const bChar = bChars[bIndex];
      bIndex += 1;
      if (flag !== true) continue;
      if (aChars[i] !== bChar) transpositions += 1;
      break;
    }
  }
  transpositions = Math.floor(transpositions / 2);

  return (
    (matches / aLen + matches / bLen + (matches - transpositions) / matches) / 3
  );
}

/** Candidates above clap's threshold, least similar first. */
export function didYouMean(
  value: string,
  candidates: readonly string[],
): string[] {
  const scored: { score: number; candidate: string }[] = [];
  for (const candidate of candidates) {
    const score = jaro(value, candidate);
    if (score <= 0.7) continue;
    // Insert after every candidate with an equal or smaller score, matching
    // clap's binary-search insertion order.
    let index = scored.length;
    while (index > 0 && scored[index - 1]!.score > score) index -= 1;
    scored.splice(index, 0, { score, candidate });
  }
  return scored.map((entry) => entry.candidate);
}

/** The single best suggestion, or `undefined`. */
export function bestMatch(
  value: string,
  candidates: readonly string[],
): string | undefined {
  return didYouMean(value, candidates).at(-1);
}
