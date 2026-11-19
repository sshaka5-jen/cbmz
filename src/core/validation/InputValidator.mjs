/**
 * High-level input path validator for corpus ingestion entry points.
 *
 * Combines root checks, path traversal protection, symlink rejection,
 * extension filtering, and fail-fast / continue-on-error collection.
 */
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { CbmzError } from '../errors/CbmzError.mjs';
import { BOUNDARY_LIMITS } from '../errors/boundary.mjs';
import { ERROR_CODES } from '../errors/error-codes.mjs';
import { ExecutionMode, runWithMode } from '../errors/execution-mode.mjs';
import { checkPathWithinRoot } from '../errors/boundary.mjs';
import { validateInputPath } from './index.mjs';

export const SUPPORTED_EXTENSIONS = BOUNDARY_LIMITS.SUPPORTED_EXTENSIONS;

/** Validate that a corpus root exists and is a real directory. */
export function validateCorpusRoot(rootPath) {
  const root = resolve(rootPath);
  if (!existsSync(root)) {
    throw new CbmzError('ROOT_NOT_FOUND', `Corpus root does not exist: ${root}`, { rootPath: root });
  }
  if (!statSync(root).isDirectory()) {
    throw new CbmzError('ROOT_NOT_DIRECTORY', `Corpus root is not a directory: ${root}`, { rootPath: root });
  }
  return { rootPath: root, realRootPath: realpathSync(root) };
}

/** Validate one input path relative to root, with optional mode-driven error capture. */
export function validateInputPathEntry(inputPath, rootPath, options = {}) {
  try {
    return { ok: true, ...validateInputPath(inputPath, rootPath, options) };
  } catch (cause) {
    const error = CbmzError.from(cause, { relativePath: inputPath, rootPath: resolve(rootPath) });
    if (options.mode === ExecutionMode.FAIL_FAST) throw error;
    return { ok: false, relativePath: inputPath, error: error.toJSON() };
  }
}
