import type { z } from 'zod';

/**
 * Typed errors every tool (and the simulated billing adapter) may throw.
 * - TIMEOUT: the call may or may not have taken effect (outcome unknown).
 * - NOT_FOUND: the referenced record does not exist.
 * - CONFLICT: the request conflicts with current state (e.g. invoice already paid).
 * - INVALID_STATE: the call is not valid for the current state or its input is invalid.
 */
export const TOOL_ERROR_CODES = ['TIMEOUT', 'NOT_FOUND', 'CONFLICT', 'INVALID_STATE'] as const;
export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];

export class ToolError extends Error {
  readonly code: ToolErrorCode;
  readonly details: unknown;

  constructor(code: ToolErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'ToolError';
    this.code = code;
    this.details = details;
  }
}

export function isToolError(error: unknown): error is ToolError {
  return error instanceof ToolError;
}

/** True when the error means "the effect definitely did not happen". */
export function isDefinitiveToolError(error: unknown): error is ToolError {
  return error instanceof ToolError && error.code !== 'TIMEOUT';
}

/** Validate untrusted tool/model input with Zod; invalid input is an INVALID_STATE error. */
export function parseInput<T>(schema: z.ZodType<T>, input: unknown, label: string): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new ToolError('INVALID_STATE', `${label}: invalid input (${issues})`);
  }
  return parsed.data;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
