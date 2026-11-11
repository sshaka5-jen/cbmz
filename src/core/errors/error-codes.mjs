/**
 * Canonical structured error taxonomy for corpus ingestion and indexing.
 *
 * Codes are stable, machine-readable strings shared by thrown `CbmzError`
 * instances, per-article issues, parse reports, and CLI output. Severity and
 * recoverability metadata let callers implement fail-fast or continue-on-error
 * execution modes without inspecting message text.
 */

/** Structured error codes grouped by boundary category. */
export const ERROR_CODES = Object.freeze({
  // Input encoding / textual boundaries
  INVALID_UTF8: 'INVALID_UTF8',
  BOM_DETECTED: 'BOM_DETECTED',
  ZERO_WIDTH_CHARACTERS: 'ZERO_WIDTH_CHARACTERS',
  EMPTY_FILE: 'EMPTY_FILE',
  EMPTY_BODY: 'EMPTY_BODY',
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  TITLE_TOO_LONG: 'TITLE_TOO_LONG',
  SOURCE_TOO_LONG: 'SOURCE_TOO_LONG',

  // Metadata boundaries
  MISSING_TITLE: 'MISSING_TITLE',
  MISSING_SOURCE: 'MISSING_SOURCE',
  MISSING_DATE: 'MISSING_DATE',
  INVALID_YEAR: 'INVALID_YEAR',
  INVALID_DATE: 'INVALID_DATE',
  YEAR_MISMATCH: 'YEAR_MISMATCH',

  // Identity / path boundaries
  DUPLICATE_ID: 'DUPLICATE_ID',
  DUPLICATE_FILENAME: 'DUPLICATE_FILENAME',
  UNSUPPORTED_INPUT_PATH: 'UNSUPPORTED_INPUT_PATH',
  NON_MARKDOWN_FILE: 'NON_MARKDOWN_FILE',
  PATH_TRAVERSAL: 'PATH_TRAVERSAL',
  UNREADABLE_FILE: 'UNREADABLE_FILE',

  // Execution / configuration boundaries
  ROOT_NOT_FOUND: 'ROOT_NOT_FOUND',
  ROOT_NOT_DIRECTORY: 'ROOT_NOT_DIRECTORY',
  EMPTY_CORPUS: 'EMPTY_CORPUS',
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
  INVALID_ARTICLE_JSON: 'INVALID_ARTICLE_JSON',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
});

/** Severity of a code-independent failure. */
export const SEVERITIES = Object.freeze({
  ERROR: 'error',
  WARNING: 'warning',
});

/** Codes that are fatal article-level errors (article status = malformed). */
export const ARTICLE_ERROR_CODES = Object.freeze(new Set([
  ERROR_CODES.INVALID_UTF8,
  ERROR_CODES.EMPTY_FILE,
  ERROR_CODES.EMPTY_BODY,
  ERROR_CODES.FILE_TOO_LARGE,
  ERROR_CODES.MISSING_TITLE,
  ERROR_CODES.INVALID_YEAR,
  ERROR_CODES.INVALID_DATE,
  ERROR_CODES.TITLE_TOO_LONG,
  ERROR_CODES.SOURCE_TOO_LONG,
  ERROR_CODES.DUPLICATE_ID,
  ERROR_CODES.DUPLICATE_FILENAME,
  ERROR_CODES.UNSUPPORTED_INPUT_PATH,
  ERROR_CODES.NON_MARKDOWN_FILE,
  ERROR_CODES.PATH_TRAVERSAL,
  ERROR_CODES.UNREADABLE_FILE,
]));

/** Codes that are non-fatal article-level warnings (article status = incomplete). */
export const ARTICLE_WARNING_CODES = Object.freeze(new Set([
  ERROR_CODES.BOM_DETECTED,
  ERROR_CODES.ZERO_WIDTH_CHARACTERS,
  ERROR_CODES.MISSING_SOURCE,
  ERROR_CODES.MISSING_DATE,
  ERROR_CODES.YEAR_MISMATCH,
]));

/** Codes that stop the entire run in fail-fast mode. */
export const FATAL_CODES = Object.freeze(new Set([
  ERROR_CODES.ROOT_NOT_FOUND,
  ERROR_CODES.ROOT_NOT_DIRECTORY,
  ERROR_CODES.EMPTY_CORPUS,
  ERROR_CODES.INVALID_ARGUMENT,
  ERROR_CODES.INVALID_ARTICLE_JSON,
  ERROR_CODES.VALIDATION_ERROR,
  ERROR_CODES.PATH_TRAVERSAL,
  ERROR_CODES.INTERNAL_ERROR,
]));

/** Default human-readable descriptions for structured codes. */
export const ERROR_MESSAGES = Object.freeze({
  [ERROR_CODES.INVALID_UTF8]: 'File is not valid UTF-8',
  [ERROR_CODES.BOM_DETECTED]: 'File contains a UTF-8 byte-order mark',
  [ERROR_CODES.ZERO_WIDTH_CHARACTERS]: 'File contains zero-width or invisible characters',
  [ERROR_CODES.EMPTY_FILE]: 'File is empty',
  [ERROR_CODES.EMPTY_BODY]: 'Article body is empty',
  [ERROR_CODES.FILE_TOO_LARGE]: 'File exceeds the configured maximum size',
  [ERROR_CODES.TITLE_TOO_LONG]: 'Article title exceeds the maximum length',
  [ERROR_CODES.SOURCE_TOO_LONG]: 'Article source exceeds the maximum length',
  [ERROR_CODES.MISSING_TITLE]: 'No usable title found',
  [ERROR_CODES.MISSING_SOURCE]: 'No usable source found',
  [ERROR_CODES.MISSING_DATE]: 'No usable date found',
  [ERROR_CODES.INVALID_YEAR]: 'Year is outside the supported range',
  [ERROR_CODES.INVALID_DATE]: 'Date or timestamp is not a valid calendar value',
  [ERROR_CODES.YEAR_MISMATCH]: 'Filename year differs from body year',
  [ERROR_CODES.DUPLICATE_ID]: 'Duplicate stable article ID',
  [ERROR_CODES.DUPLICATE_FILENAME]: 'Duplicate normalized filename',
  [ERROR_CODES.UNSUPPORTED_INPUT_PATH]: 'Input path is not a supported Markdown file',
  [ERROR_CODES.NON_MARKDOWN_FILE]: 'File is not Markdown',
  [ERROR_CODES.PATH_TRAVERSAL]: 'Path escapes the corpus root',
  [ERROR_CODES.UNREADABLE_FILE]: 'File cannot be read',
  [ERROR_CODES.ROOT_NOT_FOUND]: 'Corpus root does not exist',
  [ERROR_CODES.ROOT_NOT_DIRECTORY]: 'Corpus root is not a directory',
  [ERROR_CODES.EMPTY_CORPUS]: 'No Markdown files found in corpus',
  [ERROR_CODES.INVALID_ARGUMENT]: 'Invalid CLI argument',
  [ERROR_CODES.INVALID_ARTICLE_JSON]: 'Cannot parse article JSON',
  [ERROR_CODES.VALIDATION_ERROR]: 'Article validation failed',
  [ERROR_CODES.INTERNAL_ERROR]: 'Unexpected internal error',
});

/** Return true when a value is a known structured error code. */
export function isErrorCode(code) {
  return typeof code === 'string' && Object.hasOwn(ERROR_MESSAGES, code);
}

/** Return the default severity for a structured error code. */
export function severityForCode(code) {
  if (ARTICLE_ERROR_CODES.has(code)) return SEVERITIES.ERROR;
  if (ARTICLE_WARNING_CODES.has(code)) return SEVERITIES.WARNING;
  return SEVERITIES.ERROR;
}

/** Return whether a structured error code is fatal to the whole run. */
export function isFatalCode(code) {
  return FATAL_CODES.has(code);
}
