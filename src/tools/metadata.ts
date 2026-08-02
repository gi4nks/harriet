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
}
