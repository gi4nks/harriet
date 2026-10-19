import type { LlmInterface, LlmProposal } from "../orchestrator.js";
import { PROPOSAL_INSTRUCTIONS, parseProposal } from "./parse.js";

export interface OmlxOptions {
  /** OpenAI-compatible base URL, e.g. http://localhost:11434/v1 */
  baseUrl?: string;
  /** Model id served by oMLX, e.g. mlx-community/Qwen2.5-32B-Instruct-4bit */
  model: string;
  apiKey?: string;
  temperature?: number;
  /** Abort/timeout guard for a single model request. */
  timeoutMs?: number;
}

/**
 * Zero-dependency oMLX adapter (OpenAI-compatible /chat/completions).
 * Default endpoint: a local OpenAI-compatible oMLX server (:11434/v1).
 * Uses native `fetch` (Node 18+) — no runtime dependencies.
 */
export function createOmlxLlm(opts: OmlxOptions): LlmInterface {
  const baseUrl = (opts.baseUrl ?? "http://localhost:11434/v1").replace(/\/+$/, "");
  const temperature = opts.temperature ?? 0;
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;

  return {
    async plan(context: string, options?: { signal?: AbortSignal }): Promise<LlmProposal> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onAbort = () => controller.abort();
      if (options?.signal) {
        if (options.signal.aborted) controller.abort();
        else options.signal.addEventListener("abort", onAbort, { once: true });
      }
      try {
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: opts.model,
          messages: [
            { role: "system", content: PROPOSAL_INSTRUCTIONS },
            { role: "user", content: `# context\n${context}\n\n# your proposal (JSON only)` },
          ],
          temperature,
          stream: false,
          response_format: { type: "json_object" },
        }),
      });
      if (!res.ok) {
        throw new Error(`omlx request failed: HTTP ${res.status} ${await res.text().catch(() => "")}`.trim());
      }
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const content = data.choices?.[0]?.message?.content ?? "";
      const proposal = parseProposal(content);
      if (data.usage) {
        proposal.usage = {
          ...(typeof data.usage.prompt_tokens === "number" ? { inputTokens: data.usage.prompt_tokens } : {}),
          ...(typeof data.usage.completion_tokens === "number" ? { outputTokens: data.usage.completion_tokens } : {}),
        };
      }
      return proposal;
      } finally {
        clearTimeout(timer);
        options?.signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}
