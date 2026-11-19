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

/**
 * Validate a batch of input paths under fail-fast or continue-on-error mode.
 * Returns a deterministic summary of accepted and rejected paths.
 */
export function validateInputPaths(paths, rootPath, options = {}) {
  const mode = options.mode ?? ExecutionMode.CONTINUE_ON_ERROR;
  if (mode !== ExecutionMode.FAIL_FAST && mode !== ExecutionMode.CONTINUE_ON_ERROR) {
    throw new CbmzError('INVALID_ARGUMENT', `Unknown execution mode: ${mode}`, { mode });
  }
  validateCorpusRoot(rootPath);
  if (!Array.isArray(paths)) {
    throw new CbmzError('INVALID_ARGUMENT', 'Input paths must be an array', { mode });
  }
  const accepted = [];
  const rejected = [];
  for (const inputPath of paths) {
    const result = validateInputPathEntry(inputPath, rootPath, { ...options, mode });
    if (result.ok) accepted.push({ relativePath: result.relativePath, absolutePath: result.absolutePath });
    else rejected.push(result.error);
  }
  return {
    mode,
    ok: rejected.length === 0,
    total: paths.length,
    accepted,
    rejected,
  };
}

/**
 * Safely resolve a relative path against a root, rejecting traversal or symlinks.
 * Useful for CLI `--corpus` and `--out` arguments that must stay within a workspace.
 */
export function resolveSafeRelativePath(relativePath, rootPath) {
  const root = resolve(rootPath);
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    throw new CbmzError('UNSUPPORTED_INPUT_PATH', 'Path must be a non-empty string', { rootPath: root });
  }
  if (isAbsolute(relativePath) || relativePath.includes('\0') || relativePath.replace(/\\/g, '/').split('/').includes('..')) {
    throw new CbmzError('PATH_TRAVERSAL', `Path escapes the allowed root: ${relativePath}`, {
      relativePath,
      rootPath: root,
    });
  }
  const checked = checkPathWithinRoot(relativePath, root, { extensions: ['*'] });
  const lstat = lstatSync(checked.absolutePath, { throwIfNoEntry: false });
  if (lstat?.isSymbolicLink()) {
    throw new CbmzError('PATH_TRAVERSAL', `Symlink is not allowed: ${relativePath}`, { relativePath, rootPath: root });
  }
  if (existsSync(checked.absolutePath)) {
    const realRel = relative(realpathSync(root), realpathSync(checked.absolutePath));
    if (realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
      throw new CbmzError('PATH_TRAVERSAL', `Resolved path escapes the allowed root: ${relativePath}`, {
        relativePath,
        rootPath: root,
      });
    }
  }
  return checked.absolutePath;
}

export { ERROR_CODES, extname, runWithMode };
