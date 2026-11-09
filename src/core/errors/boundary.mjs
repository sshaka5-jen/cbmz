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

/** Strip structured findings down to the schema-compatible issue shape. */
export function toIssue(finding) {
  const issue = { code: finding.code, severity: finding.severity, message: finding.message };
  if (issue.severity === SEVERITIES.WARNING) issue.incomplete = finding.incomplete ?? true;
  return issue;
}

/** Classify a legacy or structured issue code as an article error or warning. */
export function classifyIssueCode(code) {
  if (ARTICLE_ERROR_CODES.has(code)) return SEVERITIES.ERROR;
  if (isErrorCode(code)) return severityForCode(code);
  return SEVERITIES.WARNING;
}

/** Format a sorted, de-duplicated list of codes for diagnostics. */
export function formatCodeList(codes) {
  return [...new Set(codes)].sort().join(', ');
}

/** Validate a relative path stays inside root and uses a supported Markdown extension. */
export function checkPathWithinRoot(relativePath, rootPath, options = {}) {
  const root = resolve(rootPath);
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    throw new CbmzError('UNSUPPORTED_INPUT_PATH', 'Input path must be a non-empty string', { rootPath: root });
  }
  const normalized = relativePath.replace(/\\/g, '/');
  if (normalized.includes('\0')) {
    throw new CbmzError('PATH_TRAVERSAL', `NUL byte in path: ${normalized}`, { relativePath: normalized, rootPath: root });
  }
  if (isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized)) {
    throw new CbmzError('PATH_TRAVERSAL', `Absolute path is not allowed: ${normalized}`, { relativePath: normalized, rootPath: root });
  }
  if (normalized.split('/').includes('..')) {
    throw new CbmzError('PATH_TRAVERSAL', `Parent-directory traversal is not allowed: ${normalized}`, {
      relativePath: normalized,
      rootPath: root,
    });
  }

  const absolute = resolve(root, normalized);
  const relToRoot = relative(root, absolute);
  if (relToRoot === '..' || relToRoot.startsWith(`..${sep}`) || isAbsolute(relToRoot)) {
    throw new CbmzError('PATH_TRAVERSAL', `Path escapes the corpus root: ${normalized}`, {
      relativePath: normalized,
      rootPath: root,
    });
  }

  const allowed = options.extensions ?? BOUNDARY_LIMITS.SUPPORTED_EXTENSIONS;
  const ext = extname(absolute).toLowerCase();
  if (!allowed.includes(ext)) {
    throw new CbmzError('UNSUPPORTED_INPUT_PATH', `Unsupported input path extension "${ext || '(none)'}": ${normalized}`, {
      relativePath: normalized,
      rootPath: root,
      extension: ext,
      allowedExtensions: [...allowed],
    });
  }
  return { relativePath: relToRoot.split(sep).join('/'), absolutePath: absolute };
}

/** Validate file byte size against configured minimum and maximum. */
export function validateFileSize(sizeBytes, limits = BOUNDARY_LIMITS) {
  if (!Number.isInteger(sizeBytes) || sizeBytes < limits.MIN_FILE_BYTES) {
    return createFinding(ERROR_CODES.EMPTY_FILE, `File is empty (${sizeBytes} bytes)`);
  }
  if (sizeBytes > limits.MAX_FILE_BYTES) {
    return createFinding(
      ERROR_CODES.FILE_TOO_LARGE,
      `File size ${sizeBytes} bytes exceeds limit ${limits.MAX_FILE_BYTES} bytes`,
      { sizeBytes, maxBytes: limits.MAX_FILE_BYTES },
    );
  }
  return null;
}

/** Validate a year value is an integer in the supported corpus range. */
export function validateYear(year, limits = BOUNDARY_LIMITS) {
  if (year === null || year === undefined) return null;
  if (!Number.isInteger(year) || year < limits.MIN_YEAR || year > limits.MAX_YEAR) {
    return createFinding(
      ERROR_CODES.INVALID_YEAR,
      `Year ${year} is outside supported range ${limits.MIN_YEAR}-${limits.MAX_YEAR}`,
      { year, minYear: limits.MIN_YEAR, maxYear: limits.MAX_YEAR },
    );
  }
  return null;
}

/** Validate title and source lengths against schema limits. */
export function validateMetadataLengths(title, source, limits = BOUNDARY_LIMITS) {
  const findings = [];
  if (typeof title === 'string' && title.length > limits.MAX_TITLE_CHARS) {
    findings.push(createFinding(
      ERROR_CODES.TITLE_TOO_LONG,
      `Title length ${title.length} exceeds limit ${limits.MAX_TITLE_CHARS}`,
      { length: title.length, maxLength: limits.MAX_TITLE_CHARS },
    ));
  }
  if (typeof source === 'string' && source.length > limits.MAX_SOURCE_CHARS) {
    findings.push(createFinding(
      ERROR_CODES.SOURCE_TOO_LONG,
      `Source length ${source.length} exceeds limit ${limits.MAX_SOURCE_CHARS}`,
      { length: source.length, maxLength: limits.MAX_SOURCE_CHARS },
    ));
  }
  return findings;
}

/** Validate textual boundaries: BOM and zero-width characters. */
export function validateTextualBoundaries(text) {
  const findings = [];
  if (typeof text !== 'string') return findings;
  if (BOM_RE.test(text)) {
    findings.push(createFinding(ERROR_CODES.BOM_DETECTED, 'Text starts with a UTF-8 BOM (U+FEFF)'));
  }
  if (ZERO_WIDTH_RE.test(text)) {
    findings.push(createFinding(
      ERROR_CODES.ZERO_WIDTH_CHARACTERS,
      'Text contains zero-width or invisible characters',
    ));
  }
  return findings;
}

/** Validate a single boundary value by code, throwing a structured CbmzError on violation. */
export function validateBoundary(code, value, options = {}) {
  const limits = options.limits ?? BOUNDARY_LIMITS;
  let finding = null;
  switch (code) {
    case ERROR_CODES.EMPTY_FILE:
    case ERROR_CODES.FILE_TOO_LARGE:
      finding = validateFileSize(value, limits);
      break;
    case ERROR_CODES.INVALID_YEAR:
      finding = validateYear(value, limits);
      break;
    case ERROR_CODES.MISSING_TITLE:
      if (typeof value !== 'string' || value.trim().length === 0) {
        finding = createFinding(code, options.message ?? 'Missing article title');
      }
      break;
    case ERROR_CODES.MISSING_SOURCE:
      if (value === null || value === undefined || (typeof value === 'string' && value.trim().length === 0)) {
        finding = createFinding(code, options.message ?? 'Missing article source');
      }
      break;
    case ERROR_CODES.EMPTY_BODY:
      if (typeof value !== 'string' || value.trim().length === 0) {
        finding = createFinding(code, options.message ?? 'Empty article body');
      }
      break;
    case ERROR_CODES.TITLE_TOO_LONG:
      finding = validateMetadataLengths(value, null, limits).find((item) => item.code === code) ?? null;
      break;
    case ERROR_CODES.SOURCE_TOO_LONG:
      finding = validateMetadataLengths(null, value, limits).find((item) => item.code === code) ?? null;
      break;
    case ERROR_CODES.BOM_DETECTED:
    case ERROR_CODES.ZERO_WIDTH_CHARACTERS:
      finding = validateTextualBoundaries(value).find((item) => item.code === code) ?? null;
      break;
    case ERROR_CODES.UNSUPPORTED_INPUT_PATH:
    case ERROR_CODES.PATH_TRAVERSAL:
      checkPathWithinRoot(value, options.rootPath ?? '.');
      return null;
    default:
      throw new CbmzError('INVALID_ARGUMENT', `Unsupported boundary check: ${code}`, { code });
  }
  if (finding) {
    throw new CbmzError(finding.code, finding.message, { ...finding.context, ...options.context });
  }
  return null;
}
