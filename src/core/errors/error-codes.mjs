/**
 * Canonical structured error taxonomy for corpus ingestion and indexing.
 *
 * Codes are stable, machine-readable strings shared by thrown `CbmzError`
 * instances, per-article issues, parse reports, and CLI output. Severity and
 * recoverability metadata let callers implement fail-fast or continue-on-error
 * execution modes without inspecting message text.
 */

/** Structured error codes grouped by boundary category. */
