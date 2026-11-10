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
