/** Deterministic ranked snippet extraction around the best matching term. */
import { normalizeText, uniqueTokens } from '../indexer/tokenizer.mjs';

const DEFAULT_SNIPPET_CHARS = 160;

/** Map an index token back to its source character span in the original text. */
export function buildOffsetMap(original) {
  const normalized = normalizeText(original);
  const mapped = new Map();
  let sourceIndex = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    while (sourceIndex < original.length && normalizeText(original[sourceIndex]) === '') {
      sourceIndex += 1;
    }
    if (sourceIndex >= original.length) break;
    mapped.set(i, sourceIndex);
    const char = original[sourceIndex];
    sourceIndex += char.length;
  }
  return mapped;
}

/**
 * Return a snippet with surrounding context plus match positions in the
 * snippet, best window centered on the highest-weighted matching token.
 */
export function buildSnippet(body, terms, maxChars = DEFAULT_SNIPPET_CHARS) {
  if (typeof body !== 'string') return { text: '', highlights: [] };
  const limit = Number.isInteger(maxChars) && maxChars >= 40 && maxChars <= 600 ? maxChars : DEFAULT_SNIPPET_CHARS;
  if (body.length <= limit) {
    return { text: body, highlights: findHighlightRanges(body, terms) };
  }
  const offsets = buildOffsetMap(body);
  const normalized = normalizeText(body);
  const needles = [...new Set(terms.filter((term) => typeof term === 'string' && term.length > 0))]
    .sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
  let bestPos = -1;
  let bestScore = -1;
  for (const needle of needles) {
    let pos = normalized.indexOf(needle);
    while (pos !== -1) {
      const origin = offsets.get(pos);
      if (origin !== undefined) {
        const score = needle.length * 2 + (pos === 0 ? 1 : 0);
        if (score > bestScore) {
          bestScore = score;
          bestPos = origin;
        }
      }
      pos = normalized.indexOf(needle, pos + 1);
    }
  }
  const start = bestPos === -1 ? 0 : Math.max(0, bestPos - Math.floor(limit / 4));
  const end = Math.min(body.length, start + limit);
  const adjustedStart = Math.max(0, end - limit);
  const text = `${adjustedStart > 0 ? '…' : ''}${body.slice(adjustedStart, end)}${end < body.length ? '…' : ''}`;
  return { text, highlights: findHighlightRanges(text, terms) };
}

/** Compute character ranges of matching tokens within a snippet string. */
export function findHighlightRanges(text, terms) {
  const haystack = normalizeText(text);
  const offsets = buildOffsetMap(text);
  const needles = [...new Set([
    ...terms.filter((term) => typeof term === 'string' && term.length > 0),
    ...uniqueTokens(text).filter((token) => terms.some((term) => token.includes(term))),
  ])].filter((term) => haystack.includes(term)).sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
  const ranges = [];
  for (const needle of needles) {
    let pos = haystack.indexOf(needle);
    while (pos !== -1) {
      const start = offsets.get(pos);
      const end = offsets.get(pos + needle.length - 1);
      if (start !== undefined && end !== undefined) {
        ranges.push([start, end + 1]);
      }
      pos = haystack.indexOf(needle, pos + 1);
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [];
  for (const [start, end] of ranges) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}
