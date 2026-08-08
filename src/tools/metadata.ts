import type { ValidationResult } from "./validator.js";

export interface ToolRetryPolicy {
  maxAttempts: number;
  backoffMs: number;
}

export interface ToolMetadata {
  name: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  produces: string[];
  enables: string[];
  idempotent: boolean;
  retryPolicy?: ToolRetryPolicy;
  policyTags: string[];
  /**
   * Optional pre-execution policy hook (SPEC-103). Return a non-ok
   * ValidationResult to block execution; violations with message
   * "disallowed" trigger the POLICY_VIOLATION path in RecoveryController.
   * Return null/undefined to allow.
   */
  policyCheck?: (args: Record<string, unknown>) => ValidationResult | null;
}
