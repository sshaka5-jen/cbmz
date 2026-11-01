/**
 * Article domain model and validation rules for the normalized corpus.
 *
 * An Article is a plain, JSON-serializable record conforming to
 * schemas/article.schema.json. All construction and validation is pure
 * (no filesystem access), so it can be reused by parsers and tests.
 */
import { createHash } from 'node:crypto';

export const ARTICLE_SCHEMA_VERSION = '1.0.0';

/** Issue codes emitted by the parser and validator. */
export const ISSUE_CODES = Object.freeze({
  MISSING_TITLE: 'MISSING_TITLE',
  MISSING_SOURCE: 'MISSING_SOURCE',
  MISSING_DATE: 'MISSING_DATE',
  EMPTY_BODY: 'EMPTY_BODY',
  INVISIBLE_CHARACTERS: 'INVISIBLE_CHARACTERS',
  INVALID_UTF8: 'INVALID_UTF8',
  YEAR_MISMATCH: 'YEAR_MISMATCH',
  NON_MARKDOWN_FILE: 'NON_MARKDOWN_FILE',
  UNREADABLE_FILE: 'UNREADABLE_FILE',
});

const ERROR_CODES = new Set([
  ISSUE_CODES.MISSING_TITLE,
  ISSUE_CODES.EMPTY_BODY,
  ISSUE_CODES.INVALID_UTF8,
  ISSUE_CODES.NON_MARKDOWN_FILE,
  ISSUE_CODES.UNREADABLE_FILE,
]);

const ID_RE = /^art_[0-9a-f]{16}$/;
const DATE_RE = /^20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;
const TIMESTAMP_RE = /^20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const ISSUE_CODE_RE = /^[A-Z][A-Z0-9_]*$/;

export class ArticleError extends Error {
  constructor(message, code = 'ARTICLE_ERROR', cause) {
    super(message, { cause });
    this.name = 'ArticleError';
    this.code = code;
  }
}

/** Check whether a string is a real calendar date (not e.g. 2026-02-31). */
export function isValidCalendarDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

/** Check whether a string is a real ISO-like local timestamp. */
export function isValidTimestamp(value) {
  return typeof value === 'string'
    && TIMESTAMP_RE.test(value)
    && isValidCalendarDate(value.slice(0, 10));
}

/** Build a deterministic stable article ID from a POSIX relative path. */
export function articleIdFromPath(relativePath) {
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    throw new ArticleError('articleIdFromPath expects a non-empty relative path', 'INVALID_INPUT');
  }
  return `art_${createHash('sha256').update(relativePath.replace(/\\/g, '/')).digest('hex').slice(0, 16)}`;
}

/** Normalize an issue definition, enforcing schema constraints. */
export function createIssue(code, message, severity = 'error', incomplete = false) {
  if (typeof code !== 'string' || !ISSUE_CODE_RE.test(code)) {
    throw new ArticleError(`Invalid issue code: ${code}`, 'INVALID_ISSUE');
  }
  if (typeof message !== 'string' || message.length === 0) {
    throw new ArticleError('Issue message must be a non-empty string', 'INVALID_ISSUE');
  }
  if (severity !== 'error' && severity !== 'warning') {
    throw new ArticleError(`Invalid issue severity: ${severity}`, 'INVALID_ISSUE');
  }
  const issue = { code, severity, message };
  if (severity === 'warning') issue.incomplete = Boolean(incomplete);
  return issue;
}

/**
 * Validate an Article record against the common schema rules.
 * @param {object} article
 * @returns {string[]} human-readable validation errors (empty when valid)
 */
export function validateArticle(article) {
  const errors = [];
  if (!article || typeof article !== 'object' || Array.isArray(article)) {
    return ['Article must be an object'];
  }
  if (article.schemaVersion !== ARTICLE_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${ARTICLE_SCHEMA_VERSION}`);
  }
  if (typeof article.id !== 'string' || !ID_RE.test(article.id)) {
    errors.push('id must match ^art_[0-9a-f]{16}$');
  }
  if (typeof article.title !== 'string' || article.title.length < 1 || article.title.length > 500) {
    errors.push('title must be a non-empty string of at most 500 characters');
  }
  if (article.date !== null) {
    if (!isValidCalendarDate(article.date)) errors.push('date must be null or a real YYYY-MM-DD date');
  }
  if (article.updatedAt !== null) {
    if (!isValidTimestamp(article.updatedAt)) errors.push('updatedAt must be null or a valid timestamp');
  }
  if (!['body', 'filename', 'none'].includes(article.dateSource)) {
    errors.push('dateSource must be body, filename, or none');
  }
  if (!['second', 'year', 'none'].includes(article.datePrecision)) {
    errors.push('datePrecision must be second, year, or none');
  }
  if (article.filenameYear !== null
    && (!Number.isInteger(article.filenameYear) || article.filenameYear < 1900 || article.filenameYear > 2199)) {
    errors.push('filenameYear must be null or an integer between 1900 and 2199');
  }
  if (typeof article.yearMismatch !== 'boolean') errors.push('yearMismatch must be a boolean');
  if (article.source !== null
    && (typeof article.source !== 'string' || article.source.length < 1 || article.source.length > 200)) {
    errors.push('source must be null or a non-empty string of at most 200 characters');
  }
  for (const field of ['normalizedFilename', 'relativePath']) {
    if (typeof article[field] !== 'string' || article[field].length === 0) {
      errors.push(`${field} must be a non-empty string`);
    }
  }
  if (typeof article.body !== 'string') errors.push('body must be a string');
  if (!Number.isInteger(article.bodyChars) || article.bodyChars < 0 || article.bodyChars !== article.body.length) {
    errors.push('bodyChars must equal body.length');
  }
  if (!Number.isInteger(article.bodyLines) || article.bodyLines < 0) {
    errors.push('bodyLines must be a non-negative integer');
  }
  if (typeof article.contentSha256 !== 'string' || !SHA256_RE.test(article.contentSha256)) {
    errors.push('contentSha256 must be a 64-character lowercase hex digest');
  }
  if (!['valid', 'incomplete', 'malformed'].includes(article.status)) {
    errors.push('status must be valid, incomplete, or malformed');
  }
  if (!Array.isArray(article.issues)) {
    errors.push('issues must be an array');
  } else {
    article.issues.forEach((issue, index) => {
      if (ERROR_CODES.has(issue?.code) && issue?.severity !== 'error') {
        errors.push(`issues[${index}]: ${issue.code} must have severity error`);
      }
    });
  }
  return errors;
}

/** Derive status from issues: errors make an article malformed, warnings make it incomplete. */
export function statusForIssues(issues) {
  if (issues.some((issue) => issue.severity === 'error')) return 'malformed';
  if (issues.length > 0) return 'incomplete';
  return 'valid';
}

/** Build a validated Article instance (plain object). */
export function createArticle(fields) {
  const issues = (fields.issues ?? []).map((issue) =>
    (issue && typeof issue === 'object' && 'severity' in issue ? issue : createIssue(issue.code ?? 'UNKNOWN', issue.message ?? '', issue.severity, issue.incomplete)));
  const article = {
    schemaVersion: ARTICLE_SCHEMA_VERSION,
    id: fields.id,
    title: fields.title ?? '',
    date: fields.date ?? null,
    updatedAt: fields.updatedAt ?? null,
    dateSource: fields.dateSource ?? 'none',
    datePrecision: fields.datePrecision ?? 'none',
    filenameYear: fields.filenameYear ?? null,
    yearMismatch: Boolean(fields.yearMismatch),
    source: fields.source ?? null,
    normalizedFilename: fields.normalizedFilename,
    relativePath: fields.relativePath,
    body: fields.body ?? '',
    bodyChars: (fields.body ?? '').length,
    bodyLines: (fields.body ?? '').split(/\r\n|\r|\n/).length,
    contentSha256: fields.contentSha256,
    status: fields.status ?? statusForIssues(issues),
    issues,
  };
  const errors = validateArticle(article);
  if (errors.length > 0) {
    throw new ArticleError(`Invalid article ${article.relativePath}: ${errors.join('; ')}`, 'VALIDATION_ERROR');
  }
  return article;
}

/** Build a parse-report entry for a non-valid article. */
export function createReportEntry(article) {
  if (article.status === 'valid') {
    throw new ArticleError('Valid articles are not listed in the parse report', 'INVALID_REPORT_ENTRY');
  }
  return {
    id: article.id,
    relativePath: article.relativePath,
    normalizedFilename: article.normalizedFilename,
    status: article.status,
    issues: article.issues.map((issue) => ({ ...issue })),
  };
}
