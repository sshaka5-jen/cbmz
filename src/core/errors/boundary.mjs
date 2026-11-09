/**
 * Pure boundary validation helpers shared by ingest, indexing, and CLI layers.
 *
 * Every helper returns structured findings (`{ code, message, severity, incomplete }`)
 * or throws a `CbmzError` with a canonical code so callers can choose fail-fast
 * or continue-on-error semantics.
 */
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { CbmzError } from './CbmzError.mjs';
import {
  ARTICLE_ERROR_CODES,
  ERROR_CODES,
  SEVERITIES,
  isErrorCode,
  severityForCode,
} from './error-codes.mjs';

/** Configurable boundary limits (bytes and characters). */
export const BOUNDARY_LIMITS = Object.freeze({
  MIN_FILE_BYTES: 1,
  MAX_FILE_BYTES: 2 * 1024 * 1024, // 2 MiB per Markdown file
  MAX_TITLE_CHARS: 500,
  MAX_SOURCE_CHARS: 200,
  MIN_YEAR: 2000,
  MAX_YEAR: 2099,
  MAX_RELATIVE_PATH_CHARS: 1024,
  MAX_FILENAME_CHARS: 255,
  SUPPORTED_EXTENSIONS: Object.freeze(['.md']),
});

/** Zero-width / BOM / invisible characters that corrupt metadata parsing. */
export const ZERO_WIDTH_RE = /[\uFEFF\u200B-\u200D\u2060\u00AD\u180E]/;
export const BOM_RE = /^\uFEFF/;

/** Build a normalized issue/finding object with a canonical code. */
export function createFinding(code, message, context = {}, options = {}) {
  if (!isErrorCode(code)) {
    throw new CbmzError('INTERNAL_ERROR', `Unknown structured error code: ${code}`, { code });
  }
  const severity = options.severity ?? severityForCode(code);
  const finding = { code, severity, message };
  if (severity === SEVERITIES.WARNING) finding.incomplete = options.incomplete ?? true;
  if (Object.keys(context).length > 0) finding.context = context;
  return finding;
}
