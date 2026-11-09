#!/usr/bin/env node
/**
 * Query the deterministic corpus index from the command line.
 *
 * Usage:
 *   node scripts/search-corpus.mjs <query> [--page 1] [--page-size 20] [--snippet-chars 160] [--json]
 *   node scripts/search-corpus.mjs --index <file> <query> [...]
 *
 * Query format is documented in docs/query-format.md.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CorpusIndex } from '../src/core/indexer/CorpusIndex.mjs';
import { DEFAULT_OUT_DIR } from './build-index.mjs';
import { search } from '../src/core/search/SearchEngine.mjs';

export const DEFAULT_INDEX_FILE = join(DEFAULT_OUT_DIR, 'corpus-index.json');

/** Load a persisted CorpusIndex JSON file. */
export function loadIndex(indexPath = DEFAULT_INDEX_FILE) {
  const target = resolve(indexPath);
  if (!existsSync(target)) {
    throw new Error(`Index file not found: ${target} (run scripts/build-index.mjs first)`);
  }
  return CorpusIndex.fromJSON(JSON.parse(readFileSync(target, 'utf8')));
}

/** Format search results for human-readable CLI output. */
export function formatResults(result) {
  const lines = [
    `Query: ${result.query || '(all)'}`,
    `Hits: ${result.total} (page ${result.page}/${Math.max(1, result.totalPages)}, ${result.pageSize} per page)`,
  ];
  for (const hit of result.hits) {
    lines.push('');
    lines.push(`${hit.rank}. [${hit.score}] ${hit.title || hit.id} (${hit.date ?? 'undated'} / ${hit.source ?? 'undated'})`);
    lines.push(`   ${hit.id}  ${hit.relativePath}`);
    lines.push(`   ${hit.snippet}`);
  }
  return lines.join('\n');
}

/** CLI entry point. Returns an exit code. */
export function main(argv = process.argv.slice(2)) {
  let indexFile = DEFAULT_INDEX_FILE;
  let page = 1;
  let pageSize = 20;
  let snippetChars;
  let json = false;
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--index' || arg === '--page' || arg === '--page-size' || arg === '--snippet-chars') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error(`Missing value for ${arg}`);
      if (arg === '--index') indexFile = resolve(value);
      else if (arg === '--page') page = Number(value);
      else if (arg === '--page-size') pageSize = Number(value);
      else snippetChars = Number(value);
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown argument: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length === 0) throw new Error('Missing query string');
  const index = loadIndex(indexFile);
  const result = search(index, positional.join(' '), { page, pageSize, snippetChars });
  console.log(json ? JSON.stringify(result, null, 2) : formatResults(result));
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`[search-corpus] ${error.message}`);
    process.exitCode = 1;
  }
}
