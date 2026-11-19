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
