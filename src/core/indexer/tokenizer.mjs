/**
 * Deterministic text normalization and tokenization shared by the indexer and
 * the query engine. Uses only code-point ordering so results never depend on
 * the host ICU/locale configuration.
 */

export const INDEX_SCHEMA_VERSION = '1.0.0';

const INVISIBLE_RE = /[\uFEFF\u200B-\u200D\u2060\u00AD\u0300-\u036F\u0000-\u001F\u007F]/g;
const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const WORD_RUN_RE = /[\p{L}\p{N}]+/gu;

/** Locale-independent lexicographic comparison. */
export function compareStrings(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Normalize text to lowercase NFKC without invisible or combining characters. */
export function normalizeText(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').replace(INVISIBLE_RE, '').toLowerCase();
}

/**
 * Produce tokens with duplicates preserved (for term-frequency counting).
 *
 * CJK characters produce unigrams plus adjacent bigrams (including bigrams
 * crossing CJK/Latin/digit boundaries such as `快3`), while contiguous
 * Latin/digit runs produce whole words. This lets short Chinese keywords and
 * mixed alphanumeric keywords match without a dictionary-based segmenter.
 */
export function tokenize(value) {
  const normalized = normalizeText(value);
  const tokens = [];
  for (const run of normalized.match(WORD_RUN_RE) ?? []) {
    const chars = [...run];
    let ascii = '';
    for (const ch of chars) {
      if (CJK_RE.test(ch)) {
        if (ascii) {
          tokens.push(ascii);
          ascii = '';
        }
        tokens.push(ch);
      } else {
        ascii += ch;
      }
    }
    if (ascii) tokens.push(ascii);
    for (let i = 0; i + 1 < chars.length; i += 1) {
      if (CJK_RE.test(chars[i]) || CJK_RE.test(chars[i + 1])) {
        tokens.push(chars[i] + chars[i + 1]);
      }
    }
  }
  return tokens;
}

/** Return the deduplicated token list in first-appearance order. */
export function uniqueTokens(value) {
  return [...new Set(tokenize(value))];
}

/** Count token frequencies as a plain object with deterministic key order. */
export function termFrequencies(value) {
  const counts = new Map();
  for (const token of tokenize(value)) {
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  return new Map([...counts].sort(([a], [b]) => compareStrings(a, b)));
}
