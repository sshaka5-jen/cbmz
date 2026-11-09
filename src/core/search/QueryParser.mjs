/**
 * Query parser for the documented search format.
 *
 * Grammar (whitespace-separated clauses):
 *   term                required token (AND semantics)
 *   -term               excluded token
 *   "phrase"            required phrase (tokens must appear consecutively)
 *   -"phrase"           excluded phrase
 *   date:2026           date/year/month/day facet filter (repeatable)
 *   -date:2026          exclude a date facet
 *   source:财经         source facet filter (repeatable)
 *   -source:财经        exclude a source facet
 *   status:valid        status facet filter (valid|incomplete|malformed)
 *
 * Date values must match YYYY, YYYY-MM, YYYY-MM-DD, or `undated`.
 * All terms are normalized with the index tokenizer; clauses are deduplicated
 * and sorted to keep canonical query representations deterministic.
 */
import { INDEX_SCHEMA_VERSION, compareStrings, normalizeText, uniqueTokens } from '../indexer/tokenizer.mjs';

export const QUERY_SCHEMA_VERSION = INDEX_SCHEMA_VERSION;

const DATE_VALUE_RE = /^(?:20\d{2}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?|undated)$/;
const VALID_STATUSES = new Set(['valid', 'incomplete', 'malformed']);

/** Errors raised for malformed user queries. */
export class QueryError extends Error {
  constructor(message, code = 'INVALID_QUERY', cause) {
    super(message, { cause });
    this.name = 'QueryError';
    this.code = code;
  }
}

function pushUnique(list, value) {
  if (!list.includes(value)) list.push(value);
}

/** Validate a date facet value against the supported date bucket formats. */
export function isValidDateFacet(value) {
  return typeof value === 'string' && DATE_VALUE_RE.test(value);
}

/**
 * Parse a query string into a normalized, deterministic Query AST.
 * @param {string} input
 * @returns {{raw: string, includeTerms: string[], excludeTerms: string[], includePhrases: string[][], excludePhrases: string[][], includeDates: string[], excludeDates: string[], includeSources: string[], excludeSources: string[], includeStatuses: string[], excludeStatuses: string[]}}
 */
export function parseQuery(input) {
  if (typeof input !== 'string') {
    throw new QueryError('Query must be a string', 'INVALID_INPUT');
  }
  const raw = input.trim();
  const query = {
    raw,
    includeTerms: [],
    excludeTerms: [],
    includePhrases: [],
    excludePhrases: [],
    includeDates: [],
    excludeDates: [],
    includeSources: [],
    excludeSources: [],
    includeStatuses: [],
    excludeStatuses: [],
  };
  if (raw.length === 0) return query;
  if (raw.length > 1000) {
    throw new QueryError('Query exceeds the maximum length of 1000 characters', 'QUERY_TOO_LONG');
  }

  const clauses = raw.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
  for (const clause of clauses) {
    const negated = clause.startsWith('-');
    const body = negated ? clause.slice(1) : clause;
    if (body.length === 0) {
      throw new QueryError('Empty negation clause in query', 'INVALID_CLAUSE');
    }
    if (body.startsWith('"')) {
      if (!body.endsWith('"') || body.length < 3) {
        throw new QueryError(`Unterminated or empty phrase clause: ${body}`, 'INVALID_PHRASE');
      }
      const phraseText = normalizeText(body.slice(1, -1)).replace(/\s+/g, ' ').trim();
      if (uniqueTokens(phraseText).length === 0) {
        throw new QueryError(`Phrase has no searchable tokens: ${body}`, 'INVALID_PHRASE');
      }
      const target = negated ? query.excludePhrases : query.includePhrases;
      pushUnique(target, phraseText);
      continue;
    }
    if (body.includes('"')) {
      throw new QueryError(`Misplaced quote in clause: ${body}`, 'INVALID_PHRASE');
    }

    const colon = body.indexOf(':');
    if (colon !== -1) {
      const field = normalizeText(body.slice(0, colon));
      const value = body.slice(colon + 1);
      if (value.length === 0) {
        throw new QueryError(`Missing value for facet: ${body}`, 'INVALID_FACET');
      }
      if (field === 'date') {
        if (!isValidDateFacet(value)) {
          throw new QueryError(`Invalid date facet value: ${value}`, 'INVALID_DATE_FACET');
        }
        pushUnique(negated ? query.excludeDates : query.includeDates, value);
      } else if (field === 'source') {
        const source = normalizeText(value);
        if (!source) throw new QueryError(`Missing source facet value: ${body}`, 'INVALID_FACET');
        pushUnique(negated ? query.excludeSources : query.includeSources, source);
      } else if (field === 'status') {
        const status = normalizeText(value);
        if (!VALID_STATUSES.has(status)) {
          throw new QueryError(`Invalid status facet value: ${value}`, 'INVALID_STATUS_FACET');
        }
        pushUnique(negated ? query.excludeStatuses : query.includeStatuses, status);
      } else {
        throw new QueryError(`Unknown facet field: ${field}`, 'UNKNOWN_FACET');
      }
      continue;
    }

    const tokens = uniqueTokens(body);
    if (tokens.length === 0) {
      throw new QueryError(`Clause has no searchable tokens: ${body}`, 'INVALID_CLAUSE');
    }
    const target = negated ? query.excludeTerms : query.includeTerms;
    for (const token of tokens) pushUnique(target, token);
  }

  query.includeTerms.sort(compareStrings);
  query.excludeTerms.sort(compareStrings);
  query.includePhrases.sort((a, b) => compareStrings(a.join(' '), b.join(' ')));
  query.excludePhrases.sort((a, b) => compareStrings(a.join(' '), b.join(' ')));
  query.includeDates.sort(compareStrings);
  query.excludeDates.sort(compareStrings);
  query.includeSources.sort(compareStrings);
  query.excludeSources.sort(compareStrings);
  query.includeStatuses.sort(compareStrings);
  query.excludeStatuses.sort(compareStrings);
  return query;
}

/** Return the canonical string representation of a parsed query. */
export function canonicalizeQuery(input) {
  const q = parseQuery(input);
  const parts = [];
  for (const term of q.includeTerms) parts.push(term);
  for (const term of q.excludeTerms) parts.push(`-${term}`);
  for (const phrase of q.includePhrases) parts.push(`"${phrase.join('')}"`);
  for (const phrase of q.excludePhrases) parts.push(`-"${phrase.join('')}"`);
  for (const value of q.includeDates) parts.push(`date:${value}`);
  for (const value of q.excludeDates) parts.push(`-date:${value}`);
  for (const value of q.includeSources) parts.push(`source:${value}`);
  for (const value of q.excludeSources) parts.push(`-source:${value}`);
  for (const value of q.includeStatuses) parts.push(`status:${value}`);
  for (const value of q.excludeStatuses) parts.push(`-status:${value}`);
  return parts.join(' ');
}
