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
