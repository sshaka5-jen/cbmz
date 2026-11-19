/**
 * Boundary validation for corpus ingestion inputs.
 *
 * Provides structured checks for encoding, BOM/zero-width characters, file
 * size, metadata, years, duplicate IDs, unsupported paths and path traversal,
 * plus fail-fast / continue-on-error execution orchestration.
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { CbmzError } from '../errors/CbmzError.mjs';
import {
  BOUNDARY_LIMITS,
  ZERO_WIDTH_RE,
  checkPathWithinRoot,
  createFinding,
  toIssue,
  validateFileSize,
  validateMetadataLengths,
  validateTextualBoundaries,
  validateYear,
} from '../errors/boundary.mjs';
import { ERROR_CODES, SEVERITIES } from '../errors/error-codes.mjs';
import { ExecutionMode, executeBoundaryChecks, runWithMode } from '../errors/execution-mode.mjs';
import { analyzeBytes, detectSuspiciousUnicode } from '../../../scripts/inventory-corpus.mjs';
import { isValidCalendarDate, isValidTimestamp } from '../model/Article.mjs';

const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const LOOSE_DECODER = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });

export { BOUNDARY_LIMITS, ExecutionMode, executeBoundaryChecks, runWithMode };

/** Check whether a path component or relative path escapes the root via symlink or traversal. */
export function validateInputPath(inputPath, rootPath, options = {}) {
  const root = resolve(rootPath);
  if (!existsSync(root)) {
    throw new CbmzError('ROOT_NOT_FOUND', `Corpus root does not exist: ${root}`, { rootPath: root });
  }
  if (!statSync(root).isDirectory()) {
    throw new CbmzError('ROOT_NOT_DIRECTORY', `Corpus root is not a directory: ${root}`, { rootPath: root });
  }
  if (typeof inputPath !== 'string' || inputPath.length === 0) {
    throw new CbmzError('UNSUPPORTED_INPUT_PATH', 'Input path must be a non-empty string', { rootPath: root });
  }
  if (inputPath.includes('\0')) {
    throw new CbmzError('PATH_TRAVERSAL', `NUL byte in path: ${inputPath}`, { relativePath: inputPath, rootPath: root });
  }
  const relText = inputPath.replace(/\\/g, '/');
  if (isAbsolute(relText) || /^[A-Za-z]:/.test(relText) || relText.split('/').includes('..')) {
    throw new CbmzError('PATH_TRAVERSAL', `Path escapes the corpus root: ${inputPath}`, {
      relativePath: inputPath,
      rootPath: root,
    });
  }
  const checked = checkPathWithinRoot(relText, root, options);
  const absPath = checked.absolutePath;
  if (!existsSync(absPath)) {
    throw new CbmzError('UNREADABLE_FILE', `Input file does not exist: ${checked.relativePath}`, {
      relativePath: checked.relativePath,
      rootPath: root,
    });
  }
  const lstat = lstatSync(absPath);
  if (lstat.isSymbolicLink()) {
    throw new CbmzError('PATH_TRAVERSAL', `Symlink inputs are not allowed: ${checked.relativePath}`, {
      relativePath: checked.relativePath,
      rootPath: root,
    });
  }
  if (!lstat.isFile()) {
    throw new CbmzError('UNSUPPORTED_INPUT_PATH', `Input path is not a regular file: ${checked.relativePath}`, {
      relativePath: checked.relativePath,
      rootPath: root,
    });
  }
  if (checked.relativePath.length > BOUNDARY_LIMITS.MAX_RELATIVE_PATH_CHARS) {
    throw new CbmzError('UNSUPPORTED_INPUT_PATH', `Relative path exceeds length limit: ${checked.relativePath}`, {
      relativePath: checked.relativePath,
      rootPath: root,
    });
  }
  const realRoot = realpathSync(root);
  const realFile = realpathSync(absPath);
  const realRel = relative(realRoot, realFile);
  if (realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
    throw new CbmzError('PATH_TRAVERSAL', `Resolved path escapes the corpus root: ${checked.relativePath}`, {
      relativePath: checked.relativePath,
      rootPath: root,
    });
  }
  return { relativePath: checked.relativePath, absolutePath: absPath };
}

/** Decode raw bytes with strict UTF-8 validation, returning text and encoding flags. */
export function decodeUtf8(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    throw new CbmzError('INVALID_ARGUMENT', 'decodeUtf8 expects a Buffer');
  }
  let validUtf8 = true;
  try {
    UTF8_DECODER.decode(buffer);
  } catch {
    validUtf8 = false;
  }
  const hasBom = buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
  const text = (validUtf8 ? LOOSE_DECODER : new TextDecoder('latin1')).decode(buffer);
  return { validUtf8, hasBom, text, encoding: !validUtf8 ? 'non-utf8' : hasBom ? 'utf-8-bom' : 'utf-8' };
}

/**
 * Validate all input boundaries for a corpus Markdown file.
 *
 * Returns `{ ok, buffer, text, findings, issues, errors }`; findings are
 * schema-compatible issues, errors are structured `CbmzError` instances.
 * When `throwOnError` is true, throws the first error-severity finding.
 */
export function validateInputFile(absolutePath, rootPath, options = {}) {
  const limits = options.limits ?? BOUNDARY_LIMITS;
  const mode = options.mode ?? ExecutionMode.CONTINUE_ON_ERROR;
  const filename = basename(absolutePath);
  const relPath = relative(resolve(rootPath), resolve(absolutePath)).split(sep).join('/');
  const context = { relativePath: relPath, filename };
  const findings = [];
  const errors = [];
  const record = (finding) => {
    if (!finding) return;
    findings.push(toIssue(finding));
    if (finding.severity === SEVERITIES.ERROR) {
      errors.push(new CbmzError(finding.code, finding.message, { ...context, ...(finding.context ?? {}) }));
    }
  };

  const ext = extname(filename).toLowerCase();
  if (!limits.SUPPORTED_EXTENSIONS.includes(ext)) {
    record(createFinding(ERROR_CODES.UNSUPPORTED_INPUT_PATH, `Unsupported input extension "${ext || '(none)'}": ${filename}`, context));
  }
  if (filename.length > limits.MAX_FILENAME_CHARS) {
    record(createFinding(ERROR_CODES.UNSUPPORTED_INPUT_PATH, `Filename exceeds length limit: ${filename}`, context));
  }
  if (relPath.split('/').some((part) => part === '..') || isAbsolute(relPath)) {
    const error = new CbmzError('PATH_TRAVERSAL', `Path escapes the corpus root: ${relPath}`, context);
    errors.push(error);
    findings.push(toIssue(createFinding(ERROR_CODES.PATH_TRAVERSAL, error.message, context)));
  }

  let buffer = null;
  let text = '';
  try {
    buffer = readFileSync(absolutePath);
  } catch (cause) {
    const error = new CbmzError('UNREADABLE_FILE', `Cannot read file ${relPath}: ${cause.message}`, context, { cause });
    errors.push(error);
    findings.push(toIssue(createFinding(ERROR_CODES.UNREADABLE_FILE, error.message, context)));
  }

  if (buffer) {
    record(validateFileSize(buffer.length, limits));
    const decoded = decodeUtf8(buffer);
    text = decoded.text;
    if (!decoded.validUtf8) {
      record(createFinding(
        ERROR_CODES.INVALID_UTF8,
        `File is not valid UTF-8: ${relPath}`,
        { ...context, encoding: decoded.encoding },
      ));
    }
    if (decoded.hasBom) {
      record(createFinding(ERROR_CODES.BOM_DETECTED, `UTF-8 BOM detected at start of ${relPath}`, context));
    }
    for (const finding of validateTextualBoundaries(text)) {
      record({ ...finding, message: `${finding.message}: ${relPath}` });
    }
    if (buffer.length > 0 && text.trim().length === 0) {
      record(createFinding(ERROR_CODES.EMPTY_BODY, `Empty body in: ${relPath}`, context));
    }
    if (CONTROL_RE.test(text)) {
      record(createFinding(ERROR_CODES.ZERO_WIDTH_CHARACTERS, `Unexpected control characters in: ${relPath}`, context));
    }
  }

  if (mode === ExecutionMode.FAIL_FAST && errors.length > 0) throw errors[0];
  return {
    ok: errors.length === 0,
    buffer,
    text,
    findings,
    issues: findings,
    errors,
    context,
  };
}

/** Validate metadata boundaries for a parsed article candidate. */
export function validateArticleBoundaries(fields, options = {}) {
  const limits = options.limits ?? BOUNDARY_LIMITS;
  const context = options.context ?? {};
  const findings = [];
  const add = (finding) => {
    if (finding) findings.push(toIssue(finding));
  };

  const title = typeof fields.title === 'string' ? fields.title.trim() : '';
  const source = typeof fields.source === 'string' ? fields.source.trim() : null;
  if (!title) add(createFinding(ERROR_CODES.MISSING_TITLE, options.titleMessage ?? 'No usable title', context));
  if (!source) add(createFinding(ERROR_CODES.MISSING_SOURCE, options.sourceMessage ?? 'No usable source', context));
  for (const finding of validateMetadataLengths(title, source, limits)) add(finding);

  const year = fields.filenameYear ?? null;
  add(validateYear(year, limits));
  if (fields.date !== null && fields.date !== undefined && !isValidCalendarDate(fields.date)) {
    add(createFinding(ERROR_CODES.INVALID_DATE, `Invalid calendar date: ${fields.date}`, { ...context, date: fields.date }));
  }
  if (fields.updatedAt !== null && fields.updatedAt !== undefined && !isValidTimestamp(fields.updatedAt)) {
    add(createFinding(ERROR_CODES.INVALID_DATE, `Invalid timestamp: ${fields.updatedAt}`, { ...context, updatedAt: fields.updatedAt }));
  }
  if (typeof fields.body === 'string' && fields.body.trim().length === 0) {
    add(createFinding(ERROR_CODES.EMPTY_BODY, 'Empty article body', context));
  }
  if (typeof fields.body === 'string' && Buffer.byteLength(fields.body, 'utf8') > limits.MAX_FILE_BYTES) {
    add(createFinding(ERROR_CODES.FILE_TOO_LARGE, 'Article body exceeds the maximum size', context));
  }
  for (const finding of validateTextualBoundaries(title)) {
    add({ ...finding, message: `Title ${finding.message.toLowerCase()}` });
  }
  return { ok: findings.every((item) => item.severity !== SEVERITIES.ERROR), findings };
}

/** Detect duplicate stable IDs and duplicate normalized filenames across articles. */
export function detectDuplicateIdentifiers(articles) {
  const ids = new Map();
  const filenames = new Map();
  const findings = [];

  for (const article of articles) {
    const context = { relativePath: article.relativePath, id: article.id };
    if (article.id) {
      if (ids.has(article.id)) {
        findings.push(toIssue(createFinding(
          ERROR_CODES.DUPLICATE_ID,
          `Duplicate article ID ${article.id}: ${article.relativePath} and ${ids.get(article.id)}`,
          { ...context, firstPath: ids.get(article.id) },
        )));
      } else {
        ids.set(article.id, article.relativePath);
      }
    }
    const key = (article.normalizedFilename ?? '').normalize('NFKC').toLowerCase();
    if (key) {
      if (filenames.has(key)) {
        findings.push(toIssue(createFinding(
          ERROR_CODES.DUPLICATE_FILENAME,
          `Duplicate normalized filename: ${article.relativePath} and ${filenames.get(key)}`,
          { ...context, normalizedFilename: article.normalizedFilename, firstPath: filenames.get(key) },
        )));
      } else {
        filenames.set(key, article.relativePath);
      }
    }
  }
  return { ok: findings.length === 0, findings };
}

/** Compute the stable article ID from a POSIX relative path. */
export function stableArticleId(relativePath) {
  return `art_${createHash('sha256').update(relativePath.replace(/\\/g, '/')).digest('hex').slice(0, 16)}`;
}

/**
 * Validate an entire corpus run with fail-fast or continue-on-error semantics.
 *
 * Returns `{ mode, ok, articles, issues, errors, fileCount }`. In fail-fast
 * mode the first error-severity finding throws a structured `CbmzError`; in
 * continue-on-error mode offending files are recorded in `errors` and `issues`
 * while valid/incomplete articles continue to be produced.
 */
export function validateCorpus(inputPaths, options = {}) {
  const mode = parseCorpusMode(options.mode);
  const rootPath = resolve(options.rootPath ?? '.');
  const articles = options.articles ?? [];
  const errors = [];
  const findings = [];
  let fileCount = inputPaths.length;

  const checks = inputPaths.map((inputPath) => () => {
    const validatedPath = validateInputPath(inputPath, rootPath, options);
    if (options.readFiles === false) return null;
    const result = validateInputFile(validatedPath.absolutePath, rootPath, { ...options, mode });
    findings.push(...result.findings);
    return result.ok ? null : result.errors[0].toJSON();
  });

  const run = executeBoundaryChecks(checks, { mode, context: { rootPath } });
  for (const error of run.errors) errors.push(error);
  fileCount = inputPaths.length;

  if (articles.length > 0) {
    const duplicates = detectDuplicateIdentifiers(articles);
    for (const issue of duplicates.findings) {
      findings.push(issue);
      const error = new CbmzError(issue.code, issue.message, { relativePath: issue.context?.relativePath });
      if (mode === ExecutionMode.FAIL_FAST) throw error;
      errors.push(error.toJSON());
    }
  }

  return {
    mode,
    ok: errors.length === 0,
    fileCount,
    articles,
    findings,
    errors,
  };
}

/** Parse and validate a mode for corpus validation. */
function parseCorpusMode(mode) {
  if (mode === undefined || mode === null) return ExecutionMode.CONTINUE_ON_ERROR;
  if (mode === ExecutionMode.FAIL_FAST || mode === ExecutionMode.CONTINUE_ON_ERROR) return mode;
  throw new CbmzError('INVALID_ARGUMENT', `Unknown execution mode: ${mode}`, {
    mode,
    allowedModes: Object.values(ExecutionMode),
  });
}

/** Re-export unicode and byte inspection helpers from the inventory module. */
export { analyzeBytes, detectSuspiciousUnicode };
