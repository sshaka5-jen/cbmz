/**
 * Ranked deterministic search over a CorpusIndex.
 *
 * Scoring combines BM25-style term weighting for title and body fields with
 * exact phrase bonuses. Candidate sets are intersected with date/source/status
 * facets before ranking; ties are always broken by descending score and then
 * ascending document ID. Results are paginated only after full ranking.
 */
import { INDEX_SCHEMA_VERSION, compareStrings, normalizeText } from '../indexer/tokenizer.mjs';
import { facetIntersection, facetUnion } from '../indexer/DateSourceIndex.mjs';
import { QueryError, parseQuery } from './QueryParser.mjs';
import { buildSnippet } from './SnippetBuilder.mjs';

export const SEARCH_SCHEMA_VERSION = INDEX_SCHEMA_VERSION;
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

const K1 = 1.2;
const B_TITLE = 0.6;
const B_BODY = 0.75;
const TITLE_WEIGHT = 3.0;
const BODY_WEIGHT = 1.0;
const PHRASE_TITLE_BONUS = 6.0;
const PHRASE_BODY_BONUS = 2.5;

function isPositiveInteger(value) {
  return Number.isInteger(value) && value >= 1;
}

/** Phrase match using normalized token spans from the tokenizer. */
function phraseMatch(text, phrase) {
  const normalized = normalizeText(text);
  const needle = normalizeText(phrase).replace(/\s+/g, ' ').trim();
  if (!needle) return false;
  const haystack = ` ${normalized.replace(/[\p{L}\p{N}]+/gu, ' $& ').replace(/\s+/g, ' ').trim()} `;
  return haystack.includes(` ${needle} `);
}

function bm25(tf, docLength, avgLength, df, totalDocs) {
  if (tf <= 0 || df <= 0 || totalDocs <= 0 || avgLength <= 0) return 0;
  const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
  return idf * (tf * (K1 + 1)) / (tf + K1 * (1 - B_BODY + B_BODY * docLength / avgLength));
}

/** Build the set of allowed document IDs from include/exclude facet keys. */
export function applyFacets(query, index) {
  const facetGroups = [
    ['dateIndex', query.includeDates, query.excludeDates],
    ['sourceIndex', query.includeSources, query.excludeSources],
    ['statusIndex', query.includeStatuses, query.excludeStatuses],
  ];
  let allowed = null;
  for (const [facetName, includeKeys, excludeKeys] of facetGroups) {
    const facet = index[facetName];
    const included = facetUnion(facet, includeKeys);
    const excluded = facetUnion(facet, excludeKeys);
    if (included !== null) {
      const set = new Set(included);
      allowed = allowed === null ? set : new Set([...allowed].filter((id) => set.has(id)));
    }
    if (excluded !== null) {
      const set = new Set(excluded);
      allowed = allowed === null ? new Set(index.documents.map((doc) => doc.id).filter((id) => !set.has(id)))
        : new Set([...allowed].filter((id) => !set.has(id)));
    }
  }
  return allowed;
}

/**
 * Validate pagination options.
 * @returns {{page: number, pageSize: number}}
 */
export function normalizePagination(options = {}) {
  const page = options.page === undefined ? 1 : options.page;
  const pageSize = options.pageSize === undefined ? DEFAULT_PAGE_SIZE : options.pageSize;
  if (!isPositiveInteger(page)) throw new QueryError('page must be a positive integer', 'INVALID_PAGE');
  if (!isPositiveInteger(pageSize) || pageSize > MAX_PAGE_SIZE) {
    throw new QueryError(`pageSize must be an integer between 1 and ${MAX_PAGE_SIZE}`, 'INVALID_PAGE_SIZE');
  }
  return { page, pageSize };
}

/** Compute deterministic rank score for a single document against a parsed query. */
export function scoreDocument(doc, query, index) {
  const totalDocs = index.documents.length;
  const avgTitleLength = index.stats.avgTitleLength || 1;
  const avgBodyLength = index.stats.avgBodyLength || 1;
  let score = 0;
  const matchedTerms = new Set();

  for (const term of query.includeTerms) {
    const posting = index.keywordIndex.getPostings(term).find((entry) => entry.id === doc.id);
    if (!posting) return null;
    matchedTerms.add(term);
    const titleDf = index.keywordIndex.documentFrequency(term);
    const titleScore = bm25(posting.titleTf, index.keywordIndex.titleLength(doc.id), avgTitleLength, titleDf, totalDocs);
    const bodyScore = bm25(posting.bodyTf, index.keywordIndex.bodyLength(doc.id), avgBodyLength, titleDf, totalDocs);
    score += TITLE_WEIGHT * titleScore + BODY_WEIGHT * bodyScore;
  }

  for (const term of query.excludeTerms) {
    if (index.keywordIndex.getPostings(term).some((entry) => entry.id === doc.id)) return null;
  }

  for (const phrase of query.includePhrases) {
    if (!phraseMatch(doc.title, phrase) && !phraseMatch(doc.body, phrase)) return null;
    matchedTerms.add(normalizeText(phrase).replace(/\s+/g, ' ').trim());
    score += (phraseMatch(doc.title, phrase) ? PHRASE_TITLE_BONUS : 0)
      + (phraseMatch(doc.body, phrase) ? PHRASE_BODY_BONUS : 0);
  }

  for (const phrase of query.excludePhrases) {
    if (phraseMatch(doc.title, phrase) || phraseMatch(doc.body, phrase)) return null;
  }

  return { score: Math.round(score * 1e6) / 1e6, matchedTerms: [...matchedTerms].sort(compareStrings) };
}

/** Search an index and return a deterministic ranked, paginated response. */
export function search(index, input, options = {}) {
  if (!index || !Array.isArray(index.documents) || !index.keywordIndex) {
    throw new QueryError('A valid CorpusIndex is required', 'INVALID_INDEX');
  }
  const query = typeof input === 'string' || input === undefined || input === null
    ? parseQuery(input ?? '')
    : input;
  if (!query || typeof query !== 'object' || !Array.isArray(query.includeTerms)) {
    throw new QueryError('Invalid query object', 'INVALID_QUERY');
  }
  const { page, pageSize } = normalizePagination(options);
  const snippetChars = options.snippetChars;
  const allowed = applyFacets(query, index);
  const candidates = allowed === null
    ? index.documents
    : index.documents.filter((doc) => allowed.has(doc.id));

  const scored = [];
  for (const doc of candidates) {
    const result = scoreDocument(doc, query, index);
    if (result === null) continue;
    scored.push({ doc, ...result });
  }
  scored.sort((a, b) => b.score - a.score || compareStrings(a.doc.id, b.doc.id));

  const total = scored.length;
  const totalPages = Math.ceil(total / pageSize);
  const start = (page - 1) * pageSize;
  const hits = scored.slice(start, start + pageSize).map((item, offset) => {
    const snippet = buildSnippet(item.doc.body, item.matchedTerms, snippetChars);
    return {
      rank: start + offset + 1,
      score: item.score,
      id: item.doc.id,
      title: item.doc.title,
      date: item.doc.date,
      source: item.doc.source,
      status: item.doc.status,
      relativePath: item.doc.relativePath,
      snippet: snippet.text,
      highlights: snippet.highlights,
    };
  });

  return {
    schemaVersion: SEARCH_SCHEMA_VERSION,
    query: query.raw ?? '',
    page,
    pageSize,
    total,
    totalPages,
    hits,
  };
}
