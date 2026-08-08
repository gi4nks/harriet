import type { LlmInterface, LlmProposal } from "../orchestrator.js";
import { PROPOSAL_INSTRUCTIONS, parseProposal } from "./parse.js";

export interface OmlxOptions {
  /** OpenAI-compatible base URL, e.g. http://localhost:8010/v1 */
  baseUrl?: string;
  /** Model id served by oMLX, e.g. mlx-community/Qwen2.5-32B-Instruct-4bit */
  model: string;
  apiKey?: string;
  temperature?: number;
}

/**
 * Zero-dependency oMLX adapter (OpenAI-compatible /chat/completions).
 * Default endpoint: the self-hosted oMLX server on localhost (:8010/v1).
 * Uses native `fetch` (Node 18+) — no runtime dependencies.
 */
export function createOmlxLlm(opts: OmlxOptions): LlmInterface {
  const baseUrl = (opts.baseUrl ?? "http://localhost:8010/v1").replace(/\/+$/, "");
  const temperature = opts.temperature ?? 0;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;

  return {
    async plan(context: string): Promise<LlmProposal> {
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers,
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
      };
      const content = data.choices?.[0]?.message?.content ?? "";
      return parseProposal(content);
    },
  };
}
