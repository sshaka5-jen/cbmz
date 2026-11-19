/**
 * Filename and metadata boundary validator for corpus Markdown files.
 *
 * Wraps the legacy filename parser with strict range checks (title/source
 * length, year range, BOM/zero-width characters) and structured findings.
 */
import { CbmzError } from '../errors/CbmzError.mjs';
import { BOUNDARY_LIMITS, createFinding, toIssue, validateMetadataLengths, validateYear } from '../errors/boundary.mjs';
import { ERROR_CODES, SEVERITIES } from '../errors/error-codes.mjs';
import { parseCorpusFilename } from '../../../scripts/inventory-corpus.mjs';

/** Characters that are stripped from filenames when building display labels. */
const INVISIBLE_RE = /[\uFEFF\u200B-\u200D\u2060\u00AD\u0300-\u036F\u0000-\u001F\u007F]/g;

/** Normalize a display title or source label. */
export function normalizeLabel(value) {
  if (typeof value !== 'string') return null;
  const cleaned = value.normalize('NFKC').replace(INVISIBLE_RE, '').replace(/\s+/g, ' ').trim();
  return cleaned || null;
}

/**
 * Validate a corpus filename and extract normalized metadata.
 *
 * @param {string} filename
 * @param {object} options
 * @returns {{ ok: boolean, title: string|null, source: string|null, year: number|null, findings: object[] }}
 */
export function validateFilename(filename, options = {}) {
  const limits = options.limits ?? BOUNDARY_LIMITS;
  const context = { filename };
  const findings = [];
  const add = (finding) => {
    if (finding) findings.push(toIssue(finding));
  };

  if (typeof filename !== 'string' || filename.length === 0) {
    throw new CbmzError('UNSUPPORTED_INPUT_PATH', 'Filename must be a non-empty string');
  }
  if (!limits.SUPPORTED_EXTENSIONS.some((ext) => filename.toLowerCase().endsWith(ext))) {
    add(createFinding(ERROR_CODES.NON_MARKDOWN_FILE, `File is not Markdown: ${filename}`, context));
  }
  if (filename.length > limits.MAX_FILENAME_CHARS) {
    add(createFinding(ERROR_CODES.UNSUPPORTED_INPUT_PATH, `Filename exceeds length limit: ${filename}`, context));
  }
  if (/[\uFEFF\u200B-\u200D\u2060\u00AD]/.test(filename)) {
    add(createFinding(ERROR_CODES.ZERO_WIDTH_CHARACTERS, `Filename contains BOM or zero-width characters: ${filename}`, context));
  }

  let parsed;
  try {
    parsed = parseCorpusFilename(filename);
  } catch (cause) {
    throw new CbmzError('UNSUPPORTED_INPUT_PATH', `Cannot parse filename ${filename}: ${cause.message}`, context, { cause });
  }
  const title = normalizeLabel(parsed.title);
  const source = normalizeLabel(parsed.source);
  const year = parsed.detectedYear;

  if (!title) add(createFinding(ERROR_CODES.MISSING_TITLE, `No usable title in filename: ${filename}`, context));
  if (!source) add(createFinding(ERROR_CODES.MISSING_SOURCE, `No usable source in filename: ${filename}`, context));
  add(validateYear(year, limits));
  if (year === null) {
    add(createFinding(ERROR_CODES.INVALID_YEAR, `No valid year prefix in filename: ${filename}`, context));
  }
  for (const finding of validateMetadataLengths(title ?? '', source ?? '', limits)) add(finding);

  if (options.mode === 'fail-fast' && findings.some((item) => item.severity === SEVERITIES.ERROR)) {
    const first = findings.find((item) => item.severity === SEVERITIES.ERROR);
    throw new CbmzError(first.code, first.message, context);
  }

  return {
    ok: findings.every((item) => item.severity !== SEVERITIES.ERROR),
    title,
    source,
    year,
    findings,
  };
}
