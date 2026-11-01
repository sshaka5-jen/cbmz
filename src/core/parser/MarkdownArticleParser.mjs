/**
 * First ingestion parser for the Markdown corpus.
 *
 * Extracts a stable ID, title, date, source, normalized filename, and body text
 * from each Markdown file and produces Article records plus a parse report for
 * malformed or incomplete inputs. Metadata comes from the filename and the
 * in-body `更新时间：` timestamp; the raw body is preserved verbatim.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeBytes, detectSuspiciousUnicode, parseCorpusFilename } from '../../../scripts/inventory-corpus.mjs';
import {
  ARTICLE_SCHEMA_VERSION,
  ArticleError,
  ISSUE_CODES,
  articleIdFromPath,
  createArticle,
  createIssue,
  createReportEntry,
  isValidCalendarDate,
  statusForIssues,
} from '../model/Article.mjs';

export const PARSER_SCHEMA_VERSION = ARTICLE_SCHEMA_VERSION;
export const GENERATED_BY = 'scripts/parse-corpus.mjs';

const DEFAULT_ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const DEFAULT_CORPUS_ROOT = join(DEFAULT_ROOT, 'data', 'corpus');
const INVISIBLE_RE = /[\uFEFF\u200B-\u200D\u2060\u00AD\u0300-\u036F\u0000-\u001F\u007F]/g;
const BODY_TIMESTAMP_RE = /更新时间[：:]\s*(20\d{2})年(\d{2})月(\d{2})日(\d{2})时(\d{2})分(\d{2})秒/;

/** Errors that make an article malformed rather than incomplete. */
const ERROR_CODES = new Set([
  ISSUE_CODES.MISSING_TITLE,
  ISSUE_CODES.EMPTY_BODY,
  ISSUE_CODES.INVALID_UTF8,
  ISSUE_CODES.NON_MARKDOWN_FILE,
  ISSUE_CODES.UNREADABLE_FILE,
]);

/** Optional migration-map index for recovering original titles/sources after filename normalization. */
let migrationIndex = null;

/** Load (once) the migration map keyed by normalized relative path. */
export function loadMigrationIndex(mapPath = join(DEFAULT_ROOT, 'data', 'migration-map.json')) {
  if (!mapPath) {
    migrationIndex = new Map();
    return migrationIndex;
  }
  if (migrationIndex && migrationIndex.sourcePath === mapPath) return migrationIndex;
  const index = new Map();
  if (existsSync(mapPath)) {
    try {
      const map = JSON.parse(readFileSync(mapPath, 'utf8'));
      for (const entry of map.entries ?? []) {
        if (entry.newRelativePath) index.set(entry.newRelativePath, entry);
      }
    } catch {
      // A corrupt or absent migration map must not prevent corpus ingestion.
    }
  }
  index.sourcePath = mapPath;
  migrationIndex = index;
  return index;
}

function lookupMigrationEntry(relPath, filename) {
  const index = loadMigrationIndex();
  return index.get(relPath) ?? index.get(`data/corpus/${relPath}`) ?? index.get(filename) ?? null;
}

/** Extract a valid ISO date/timestamp pair from an in-body timestamp marker. */
export function extractBodyDate(text) {
  if (typeof text !== 'string') {
    throw new ArticleError('extractBodyDate expects a string', 'INVALID_INPUT');
  }
  const match = BODY_TIMESTAMP_RE.exec(text);
  if (!match) return { updatedAt: null, date: null };
  const [, year, month, day, hour, minute, second] = match;
  const isoDate = `${year}-${month}-${day}`;
  const timestamp = `${isoDate}T${hour}:${minute}:${second}`;
  if (!isValidCalendarDate(isoDate)) {
    return { updatedAt: null, date: null, malformed: true };
  }
  return { updatedAt: timestamp, date: isoDate, malformed: false };
}

/** Build the normalized display title from the filename title component. */
export function normalizeTitle(title) {
  if (typeof title !== 'string') return '';
  return title
    .normalize('NFKC')
    .replace(INVISIBLE_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Build the normalized source label from the filename source component. */
export function normalizeSource(source) {
  if (typeof source !== 'string') return null;
  const value = source
    .normalize('NFKC')
    .replace(INVISIBLE_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  return value || null;
}

/**
 * Parse a single Markdown file into an Article record.
 *
 * @param {string} absolutePath
 * @param {string} rootPath root used to compute stable relative paths and IDs
 * @returns {object} Article conforming to schemas/article.schema.json
 */
export function parseArticleFile(absolutePath, rootPath = DEFAULT_CORPUS_ROOT) {
  const absPath = resolve(absolutePath);
  const root = resolve(rootPath);
  const relPath = relative(root, absPath).split(sep).join('/');
  const filename = basename(absPath);
  const normalizedFilename = filename.normalize('NFKC');
  const id = articleIdFromPath(relPath);
  const issues = [];
  const addIssue = (code, message, severity = 'error', incomplete = false) => {
    issues.push(createIssue(code, message, severity, incomplete));
  };

  if (!filename.toLowerCase().endsWith('.md')) {
    addIssue(ISSUE_CODES.NON_MARKDOWN_FILE, `File is not Markdown: ${filename}`);
  }

  let buffer;
  try {
    buffer = readFileSync(absPath);
  } catch (cause) {
    addIssue(ISSUE_CODES.UNREADABLE_FILE, `Cannot read file ${relPath}: ${cause.message}`);
    return createArticle({
      id,
      title: normalizeTitle(parseCorpusFilename(filename).title ?? '') || filename,
      normalizedFilename,
      relativePath: relPath,
      body: '',
      contentSha256: createHash('sha256').update(relPath).digest('hex'),
      status: 'malformed',
      issues,
    });
  }

  const { encoding, validUtf8, text } = analyzeBytes(buffer);
  const contentSha256 = createHash('sha256').update(buffer).digest('hex');
  if (!validUtf8) {
    addIssue(ISSUE_CODES.INVALID_UTF8, `File is not valid UTF-8 (${encoding}): ${relPath}`);
  }

  // Migrated filenames use single-hyphen delimiters: <year>-<title>-<source>.md
  // Legacy originals used "--" before the source; match the source component
  // against the migration map when available, otherwise parse the normalized form.
  const migrationEntry = lookupMigrationEntry(relPath, filename);
  let parsedName;
  if (migrationEntry) {
    parsedName = {
      title: migrationEntry.title ?? null,
      source: migrationEntry.source ?? null,
      detectedYear: migrationEntry.year ?? null,
    };
  } else {
    try {
      parsedName = parseCorpusFilename(filename);
    } catch {
      parsedName = { title: null, source: null, detectedYear: null };
    }
  }

  const title = normalizeTitle(parsedName.title ?? '');
  const source = normalizeSource(parsedName.source ?? null);
  const filenameYear = Number.isInteger(parsedName.detectedYear) ? parsedName.detectedYear : null;
  const bodyDate = extractBodyDate(text);

  if (!title) {
    addIssue(ISSUE_CODES.MISSING_TITLE, `No usable title in filename: ${filename}`, 'error');
  }
  if (!source) {
    addIssue(ISSUE_CODES.MISSING_SOURCE, `No usable source in filename: ${filename}`, 'warning', true);
  }
  if (text.trim().length === 0) {
    addIssue(ISSUE_CODES.EMPTY_BODY, `Empty body in: ${relPath}`, 'error');
  }

  let date = null;
  let updatedAt = null;
  let dateSource = 'none';
  let datePrecision = 'none';

  if (bodyDate.malformed) {
    addIssue(ISSUE_CODES.MISSING_DATE, `Invalid body timestamp calendar date in: ${relPath}`, 'warning', true);
  }
  if (bodyDate.date) {
    date = bodyDate.date;
    updatedAt = bodyDate.updatedAt;
    dateSource = 'body';
    datePrecision = 'second';
  } else if (filenameYear !== null) {
    date = `${filenameYear}-01-01`;
    dateSource = 'filename';
    datePrecision = 'year';
    addIssue(ISSUE_CODES.MISSING_DATE, `No body timestamp; date inferred from filename year in: ${relPath}`, 'warning', true);
  } else {
    addIssue(ISSUE_CODES.MISSING_DATE, `No date available in body or filename: ${relPath}`, 'warning', true);
  }

  const bodyYear = date ? Number(date.slice(0, 4)) : null;
  const yearMismatch = filenameYear !== null && bodyYear !== null && filenameYear !== bodyYear;
  if (yearMismatch) {
    addIssue(
      ISSUE_CODES.YEAR_MISMATCH,
      `Filename year ${filenameYear} differs from body year ${bodyYear} in: ${relPath}`,
      'warning',
      false,
    );
  }

  const suspicious = detectSuspiciousUnicode(text);
  if (suspicious.length > 0) {
    const occurrences = suspicious.reduce((sum, item) => sum + item.count, 0);
    addIssue(
      ISSUE_CODES.INVISIBLE_CHARACTERS,
      `Found ${occurrences} suspicious Unicode characters across ${suspicious.length} categories in: ${relPath}`,
      'warning',
      false,
    );
  }

  return createArticle({
    id,
    title,
    date,
    updatedAt,
    dateSource,
    datePrecision,
    filenameYear,
    yearMismatch,
    source,
    normalizedFilename,
    relativePath: relPath,
    body: text,
    contentSha256,
    status: statusForIssues(issues),
    issues,
  });
}

/** Recursively collect Markdown files from a corpus root, sorted deterministically. */
export function collectMarkdownFiles(rootPath = DEFAULT_CORPUS_ROOT) {
  const root = resolve(rootPath);
  if (!existsSync(root)) {
    throw new ArticleError(`Corpus root does not exist: ${root}`, 'ROOT_NOT_FOUND');
  }
  if (!statSync(root).isDirectory()) {
    throw new ArticleError(`Corpus root is not a directory: ${root}`, 'ROOT_NOT_DIRECTORY');
  }
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))) {
      const path = join(dir, entry.name);
      if (entry.isDirectory() && !entry.name.startsWith('.')) walk(path);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) files.push(path);
    }
  };
  walk(root);
  return files;
}

/** Summarize issue counts for a corpus parse run. */
export function summarizeParse(articles) {
  const issueCounts = {};
  let totalIssues = 0;
  let warningCount = 0;
  let errorCount = 0;
  const titles = new Set();
  const sources = new Set();
  const entries = [];

  for (const article of articles) {
    if (article.status !== 'valid') entries.push(createReportEntry(article));
    if (article.title) titles.add(article.title);
    if (article.source) sources.add(article.source);
    for (const issue of article.issues) {
      issueCounts[issue.code] = (issueCounts[issue.code] ?? 0) + 1;
      totalIssues += 1;
      if (issue.severity === 'warning') warningCount += 1;
      else errorCount += 1;
    }
  }

  return {
    schemaVersion: PARSER_SCHEMA_VERSION,
    generatedBy: GENERATED_BY,
    corpusRoot: '.',
    summary: {
      totalFiles: articles.length,
      validArticles: articles.filter((article) => article.status === 'valid').length,
      incompleteArticles: articles.filter((article) => article.status === 'incomplete').length,
      malformedArticles: articles.filter((article) => article.status === 'malformed').length,
      reportedIssues: entries.length,
      totalIssues,
      warningCount,
      errorCount,
      distinctTitles: titles.size,
      distinctSources: sources.size,
    },
    issueCounts: Object.fromEntries(Object.entries(issueCounts).sort(([a], [b]) => a.localeCompare(b))),
    entries,
  };
}

/**
 * Parse every Markdown file in a corpus root into validated Article records
 * and a parse report.
 * @param {string} rootPath
 */
export function parseCorpus(rootPath = DEFAULT_CORPUS_ROOT) {
  const files = collectMarkdownFiles(rootPath);
  if (files.length === 0) {
    throw new ArticleError(`No Markdown files found in corpus: ${resolve(rootPath)}`, 'EMPTY_CORPUS');
  }
  const articles = files.map((file) => parseArticleFile(file, rootPath));
  const report = summarizeParse(articles);
  return { articles, report };
}

export { ERROR_CODES };
