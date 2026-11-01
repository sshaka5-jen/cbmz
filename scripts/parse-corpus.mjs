#!/usr/bin/env node
/**
 * Ingest the Markdown corpus into normalized Article JSON records and a parse report.
 *
 * Usage:
 *   node scripts/parse-corpus.mjs [--corpus <dir>] [--out <dir>] [--check] [--quiet]
 *
 * Outputs:
 *   <out>/articles/<article-id>.json   one normalized record per source file
 *   <out>/parse-report.json            parse report for malformed/incomplete inputs
 */
import {
  existsSync,
  mkdirSync,
  renameSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PARSER_SCHEMA_VERSION, parseCorpus } from '../src/core/parser/MarkdownArticleParser.mjs';
import { ArticleError, validateArticle } from '../src/core/model/Article.mjs';

export const SCHEMA_VERSION = PARSER_SCHEMA_VERSION;
export const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_CORPUS_ROOT = join(DEFAULT_ROOT, 'data', 'corpus');
export const DEFAULT_OUT_ROOT = join(DEFAULT_ROOT, 'data', 'normalized');
export const DEFAULT_REPORT_FILE = join(DEFAULT_ROOT, 'data', 'parse-report.json');

/** Serialize a value to stable, indented JSON with a trailing newline. */
export function serializeJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** Build an in-memory snapshot of the normalized output files keyed by relative POSIX path. */
export function buildOutputSnapshot(articles, report) {
  const files = new Map();
  for (const article of articles) {
    const errors = validateArticle(article);
    if (errors.length > 0) {
      throw new ArticleError(`Cannot serialize invalid article ${article.relativePath}: ${errors.join('; ')}`, 'VALIDATION_ERROR');
    }
    files.set(`articles/${article.id}.json`, serializeJson(article));
  }
  if (report.summary.reportedIssues !== report.entries.length) {
    throw new ArticleError('Parse report summary does not match report entries', 'REPORT_MISMATCH');
  }
  files.set('parse-report.json', serializeJson(report));
  return files;
}

/** Write the normalized articles and parse report atomically into outRoot. */
export function writeNormalizedOutput(articles, report, outRoot = DEFAULT_OUT_ROOT, reportFile = DEFAULT_REPORT_FILE) {
  const files = buildOutputSnapshot(articles, report);
  const out = resolve(outRoot);
  const articlesDir = join(out, 'articles');
  mkdirSync(articlesDir, { recursive: true });

  // Remove stale article records from previous runs before writing fresh ones.
  for (const entry of readdirSync(articlesDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.json')) {
      rmSync(join(articlesDir, entry.name), { force: true });
    }
  }

  for (const [relPath, content] of files) {
    if (relPath === 'parse-report.json') continue;
    writeFileSync(join(out, relPath), content, 'utf8');
  }

  const reportTarget = resolve(reportFile);
  mkdirSync(dirname(reportTarget), { recursive: true });
  const tmp = `${reportTarget}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, files.get('parse-report.json'), 'utf8');
    // Note: the temp file lives beside the report; if outRoot differs, keep a copy there too.
    if (resolve(out, 'parse-report.json') !== reportTarget) {
      writeFileSync(join(out, 'parse-report.json'), files.get('parse-report.json'), 'utf8');
    }
    renameSync(tmp, reportTarget);
  } catch (error) {
    if (existsSync(tmp)) rmSync(tmp, { force: true });
    throw new ArticleError(`Failed to write parse report: ${error.message}`, 'REPORT_WRITE_ERROR', error);
  }
  return {
    articleCount: articles.length,
    reportedIssues: report.summary.reportedIssues,
    outRoot: out,
    reportFile: reportTarget,
  };
}

/** Check that the on-disk normalized output exactly matches a fresh parse. */
export function checkNormalizedOutput(articles, report, outRoot = DEFAULT_OUT_ROOT, reportFile = DEFAULT_REPORT_FILE) {
  const expected = buildOutputSnapshot(articles, report);
  const out = resolve(outRoot);
  const articlesDir = join(out, 'articles');
  const actual = new Map();

  if (existsSync(articlesDir)) {
    for (const entry of readdirSync(articlesDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.json')) {
        actual.set(`articles/${entry.name}`, readFileSync(join(articlesDir, entry.name), 'utf8'));
      }
    }
  }

  for (const [relPath, content] of expected) {
    if (relPath === 'parse-report.json') continue;
    if (actual.get(relPath) !== content) {
      throw new ArticleError(`Normalized article is missing or out of date: ${relPath}`, 'CHECK_FAILED');
    }
    actual.delete(relPath);
  }
  if (actual.size > 0) {
    throw new ArticleError(`Unexpected normalized article files: ${[...actual.keys()].join(', ')}`, 'CHECK_FAILED');
  }

  const targets = new Set([resolve(reportFile), resolve(out, 'parse-report.json')]);
  for (const target of targets) {
    if (!existsSync(target) || readFileSync(target, 'utf8') !== expected.get('parse-report.json')) {
      throw new ArticleError(`Parse report is missing or out of date: ${target.split(sep).join('/')}`, 'CHECK_FAILED');
    }
  }
  return { checkedArticles: articles.length, checkedReports: targets.size };
}

/** CLI entry point. Returns an exit code. */
export function main(argv = process.argv.slice(2)) {
  let corpusRoot = DEFAULT_CORPUS_ROOT;
  let outRoot = DEFAULT_OUT_ROOT;
  let reportFile = DEFAULT_REPORT_FILE;
  let check = false;
  let quiet = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') check = true;
    else if (arg === '--quiet') quiet = true;
    else if (arg === '--corpus' || arg === '--out' || arg === '--report') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new ArticleError(`Missing value for ${arg}`, 'INVALID_ARGUMENT');
      }
      if (arg === '--corpus') corpusRoot = resolve(value);
      else if (arg === '--out') outRoot = resolve(value);
      else reportFile = resolve(value);
      i += 1;
    } else {
      throw new ArticleError(`Unknown argument: ${arg}`, 'INVALID_ARGUMENT');
    }
  }

  const { articles, report } = parseCorpus(corpusRoot);
  if (check) {
    const result = checkNormalizedOutput(articles, report, outRoot, reportFile);
    if (!quiet) {
      console.log(`Normalized output up to date (${result.checkedArticles} articles, ${report.summary.reportedIssues} reported issues).`);
    }
    return 0;
  }

  const result = writeNormalizedOutput(articles, report, outRoot, reportFile);
  if (!quiet) {
    console.log(`Wrote ${result.articleCount} normalized articles to ${join(result.outRoot, 'articles')} and parse report (${result.reportedIssues} entries) to ${result.reportFile}`);
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`[parse-corpus] ${error.message}`);
    process.exitCode = 1;
  }
}
