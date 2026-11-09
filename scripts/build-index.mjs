#!/usr/bin/env node
/**
 * Build deterministic keyword/date/source indexes from normalized Article JSON.
 *
 * Usage:
 *   node scripts/build-index.mjs [--articles <dir>] [--out <dir>] [--check] [--quiet]
 *
 * Outputs:
 *   <out>/corpus-index.json   full deterministic index (documents + postings + facets)
 *   <out>/facets.json         compact date/source/status facet summary
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CorpusIndex, INDEX_GENERATED_BY, INDEX_SCHEMA_VERSION, serializeIndex } from '../src/core/indexer/CorpusIndex.mjs';
import { ArticleError } from '../src/core/model/Article.mjs';

export const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_ARTICLES_DIR = join(DEFAULT_ROOT, 'data', 'normalized', 'articles');
export const DEFAULT_OUT_DIR = join(DEFAULT_ROOT, 'data', 'index');

/** Load normalized Article records from a directory of `<id>.json` files. */
export function loadArticles(articlesDir = DEFAULT_ARTICLES_DIR) {
  const dir = resolve(articlesDir);
  if (!existsSync(dir)) {
    throw new ArticleError(`Articles directory does not exist: ${dir}`, 'ARTICLES_NOT_FOUND');
  }
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort();
  if (files.length === 0) {
    throw new ArticleError(`No article JSON files found in: ${dir}`, 'EMPTY_ARTICLES');
  }
  return files.map((name) => {
    try {
      return JSON.parse(readFileSync(join(dir, name), 'utf8'));
    } catch (cause) {
      throw new ArticleError(`Cannot parse article file ${name}: ${cause.message}`, 'INVALID_ARTICLE_JSON', cause);
    }
  });
}

/** Build a compact facets summary from a CorpusIndex. */
export function buildFacetsSummary(index) {
  return {
    schemaVersion: INDEX_SCHEMA_VERSION,
    generatedBy: INDEX_GENERATED_BY,
    stats: index.stats,
    dateIndex: index.dateIndex,
    sourceIndex: index.sourceIndex,
    statusIndex: index.statusIndex,
  };
}

/** Build the in-memory output snapshot keyed by filename. */
export function buildIndexSnapshot(index) {
  return new Map([
    ['corpus-index.json', serializeIndex(index.toJSON())],
    ['facets.json', serializeIndex(buildFacetsSummary(index))],
  ]);
}

/** Atomically write index artifacts to outDir. */
export function writeIndex(index, outDir = DEFAULT_OUT_DIR) {
  const out = resolve(outDir);
  mkdirSync(out, { recursive: true });
  for (const [name, content] of buildIndexSnapshot(index)) {
    const target = join(out, name);
    const tmp = `${target}.tmp-${process.pid}`;
    try {
      writeFileSync(tmp, content, 'utf8');
      renameSync(tmp, target);
    } catch (error) {
      if (existsSync(tmp)) rmSync(tmp, { force: true });
      throw new ArticleError(`Failed to write ${name}: ${error.message}`, 'INDEX_WRITE_ERROR', error);
    }
  }
  return { outDir: out, ...index.stats };
}

/** Check that on-disk index artifacts exactly match a freshly built index. */
export function checkIndex(index, outDir = DEFAULT_OUT_DIR) {
  const out = resolve(outDir);
  for (const [name, content] of buildIndexSnapshot(index)) {
    const target = join(out, name);
    if (!existsSync(target) || readFileSync(target, 'utf8') !== content) {
      throw new ArticleError(`Index artifact is missing or out of date: ${target}`, 'CHECK_FAILED');
    }
  }
  return { outDir: out, checkedFiles: 2, ...index.stats };
}

/** CLI entry point. Returns an exit code. */
export function main(argv = process.argv.slice(2)) {
  let articlesDir = DEFAULT_ARTICLES_DIR;
  let outDir = DEFAULT_OUT_DIR;
  let check = false;
  let quiet = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') check = true;
    else if (arg === '--quiet') quiet = true;
    else if (arg === '--articles' || arg === '--out') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new ArticleError(`Missing value for ${arg}`, 'INVALID_ARGUMENT');
      }
      if (arg === '--articles') articlesDir = resolve(value);
      else outDir = resolve(value);
      i += 1;
    } else {
      throw new ArticleError(`Unknown argument: ${arg}`, 'INVALID_ARGUMENT');
    }
  }
  const index = CorpusIndex.fromArticles(loadArticles(articlesDir));
  const result = check ? checkIndex(index, outDir) : writeIndex(index, outDir);
  if (!quiet) {
    const verb = check ? 'Index up to date' : 'Wrote index';
    console.log(`${verb} (${result.documentCount} documents, ${result.distinctTerms} terms, ${result.distinctSources} sources) to ${result.outDir}`);
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`[build-index] ${error.message}`);
    process.exitCode = 1;
  }
}
