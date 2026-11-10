/**
 * Structured error object carrying stable codes, context and recovery metadata.
 */
import { ERROR_MESSAGES, isErrorCode, isFatalCode, severityForCode } from './error-codes.mjs';

/** Normalize arbitrary context into a JSON-serializable plain object. */
export function sanitizeContext(context) {
  if (!context || typeof context !== 'object') return {};
  const result = {};
  for (const [key, value] of Object.entries(context)) {
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol') continue;
    if (value instanceof Error) {
      result[key] = { name: value.name, message: value.message, code: value.code ?? null };
    } else if (value === null || typeof value !== 'object') {
      result[key] = value;
    } else {
      try {
        result[key] = JSON.parse(JSON.stringify(value));
      } catch {
        result[key] = String(value);
      }
    }
  }
  return result;
}

/** Error with structured code, path context, and severity/fatality metadata. */
export class CbmzError extends Error {
  constructor(code, message, context = {}, options = {}) {
    const resolvedCode = isErrorCode(code) ? code : 'INTERNAL_ERROR';
    const text = message || ERROR_MESSAGES[resolvedCode] || ERROR_MESSAGES.INTERNAL_ERROR;
    super(text, { cause: options.cause });
    this.name = 'CbmzError';
    this.code = resolvedCode;
    this.severity = options.severity ?? severityForCode(resolvedCode);
    this.fatal = options.fatal ?? isFatalCode(resolvedCode);
    this.context = sanitizeContext(context);
    this.retryable = false;
  }

  /** Attach related sub-errors (e.g. from continue-on-error runs). */
  withCauses(errors) {
    this.causes = errors.map((error) => CbmzError.from(error).toJSON());
    return this;
  }

  /** Plain, JSON-serializable representation for reports and CLI logs. */
  toJSON() {
    const payload = {
      name: this.name,
      code: this.code,
      severity: this.severity,
      fatal: this.fatal,
      message: this.message,
    };
    if (Object.keys(this.context).length > 0) payload.context = this.context;
    if (Array.isArray(this.causes)) payload.causes = this.causes;
    return payload;
  }

  /** Convert any thrown value into a CbmzError without losing structured codes. */
  static from(error, context = {}) {
    if (error instanceof CbmzError) {
      return Object.keys(context).length > 0
        ? new CbmzError(error.code, error.message, { ...error.context, ...context }, {
            severity: error.severity,
            fatal: error.fatal,
            cause: error.cause,
          })
        : error;
    }
    if (error && typeof error === 'object' && typeof error.code === 'string' && isErrorCode(error.code)) {
      return new CbmzError(error.code, error.message, { ...error.context, ...context }, {
        severity: error.severity,
        fatal: error.fatal,
      });
    }
    return new CbmzError('INTERNAL_ERROR', error instanceof Error ? error.message : String(error), context, {
      cause: error instanceof Error ? error : undefined,
    });
  }
}

/** Format a structured error as a single-line diagnostic string for CLI output. */
export function formatError(error) {
  const normalized = CbmzError.from(error);
  const parts = [`[${normalized.code}] ${normalized.message}`];
  if (normalized.context.relativePath) parts.push(`(${normalized.context.relativePath})`);
  return parts.join(' ');
}

/** Build a structured error for a path violation. */
export function pathTraversalError(relativePath, rootPath) {
  return new CbmzError('PATH_TRAVERSAL', `Path escapes the corpus root: ${relativePath}`, {
    relativePath,
    rootPath,
  });
}
