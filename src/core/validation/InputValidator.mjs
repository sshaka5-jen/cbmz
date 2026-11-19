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
