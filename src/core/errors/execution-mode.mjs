/**
 * Execution modes for boundary validation: fail-fast vs continue-on-error.
 *
 * `fail-fast` throws the first structured `CbmzError`; `continue-on-error`
 * accumulates findings/errors and returns a deterministic summary so callers
 * can report every violation in a single pass.
 */
import { CbmzError } from './CbmzError.mjs';
import { ERROR_CODES, isFatalCode } from './error-codes.mjs';
import { toIssue } from './boundary.mjs';

export const ExecutionMode = Object.freeze({
  FAIL_FAST: 'fail-fast',
  CONTINUE_ON_ERROR: 'continue-on-error',
});

/** Parse and validate an execution mode string. */
export function parseExecutionMode(value = ExecutionMode.FAIL_FAST) {
  if (value === ExecutionMode.FAIL_FAST || value === ExecutionMode.CONTINUE_ON_ERROR) return value;
  throw new CbmzError('INVALID_ARGUMENT', `Unknown execution mode: ${value}`, {
    mode: value,
    allowedModes: Object.values(ExecutionMode),
  });
}

/**
 * Run an array of boundary checks under the selected execution mode.
 *
 * Each check is a thunk returning `null` (pass), a finding object, an array of
 * findings, or throwing a `CbmzError`. In `fail-fast`, the first error or
 * error-severity finding throws immediately; in `continue-on-error`, all
 * checks run and structured errors are collected.
 *
 * @param {Array<() => any>} checks
 * @param {{ mode?: string, context?: object }} options
 */
export function executeBoundaryChecks(checks, options = {}) {
  const mode = parseExecutionMode(options.mode);
  const errors = [];
  const findings = [];
  let passed = 0;

  for (let i = 0; i < checks.length; i += 1) {
    let result;
    try {
      result = checks[i]();
    } catch (cause) {
      const error = CbmzError.from(cause, options.context);
      if (mode === ExecutionMode.FAIL_FAST) throw error;
      errors.push(error.toJSON());
      continue;
    }
    const items = Array.isArray(result) ? result : [result];
    let failed = false;
    for (const item of items) {
      if (!item) continue;
      if (item instanceof CbmzError) {
        const error = CbmzError.from(item, options.context);
        if (mode === ExecutionMode.FAIL_FAST) throw error;
        errors.push(error.toJSON());
        failed = true;
        continue;
      }
      const normalized = toIssue(item);
      findings.push(normalized);
      if (normalized.severity === 'error') {
        failed = true;
        if (mode === ExecutionMode.FAIL_FAST) {
          throw new CbmzError(normalized.code, normalized.message, {
            ...options.context,
            ...(item.context ?? {}),
          });
        }
        errors.push(new CbmzError(normalized.code, normalized.message, {
          ...options.context,
          ...(item.context ?? {}),
        }).toJSON());
      }
    }
    if (!failed) passed += 1;
  }

  return {
    mode,
    passed,
    errors,
    findings,
    errorCount: errors.length,
    warningCount: findings.filter((item) => item.severity === 'warning').length,
    ok: errors.length === 0,
  };
}

/**
 * Execute a batch of named items under a mode, isolating per-item failures.
 * `continue-on-error` records item errors and continues; `fail-fast` throws on
 * the first error (including fatal structured code violations).
 *
 * @param {Array<{ name: string, run: () => any }>} items
 * @param {{ mode?: string, context?: object }} options
 */
export function runWithMode(items, options = {}) {
  const mode = parseExecutionMode(options.mode);
  const results = [];
  const errors = [];
  let succeeded = 0;

  for (const item of items) {
    try {
      const value = item.run();
      results.push({ name: item.name, ok: true, value });
      succeeded += 1;
    } catch (cause) {
      const error = CbmzError.from(cause, { ...options.context, item: item.name });
      if (mode === ExecutionMode.FAIL_FAST || isFatalCode(error.code)) throw error;
      errors.push(error.toJSON());
      results.push({ name: item.name, ok: false, error: error.toJSON() });
    }
  }

  return {
    mode,
    total: items.length,
    succeeded,
    failed: errors.length,
    ok: errors.length === 0,
    results,
    errors,
  };
}

/** Build a structured aggregated error from a continue-on-error result. */
export function aggregateErrors(errors, message = 'Multiple boundary validation errors') {
  const codes = [...new Set(errors.map((error) => error.code ?? ERROR_CODES.INTERNAL_ERROR))].sort();
  return new CbmzError('VALIDATION_ERROR', `${message}: ${codes.join(', ')}`, { codes, count: errors.length })
    .withCauses(errors);
}
