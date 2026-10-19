import { describe, it, expect, vi, afterEach } from "vitest";
import { createOmlxLlm } from "./omlx.js";
import { parseProposal } from "./parse.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("parseProposal", () => {
  it("parses a tool_call proposal", () => {
    expect(parseProposal('{"type":"tool_call","tool":"search_flights","args":{"from":"FCO"}}')).toEqual({
      type: "tool_call",
      tool: "search_flights",
      args: { from: "FCO" },
    });
  });

  it("parses fenced JSON output", () => {
    expect(parseProposal('```json\n{"type":"reply"}\n```')).toEqual({ type: "reply" });
  });

  it("parses goal_spec proposals", () => {
    const p = parseProposal('{"type":"goal_spec","spec":{"predicates":[]}}');
    expect(p.type).toBe("goal_spec");
  });

  it("falls back to reply on unparseable output", () => {
    expect(parseProposal("sure, here is the answer you wanted!")).toEqual({ type: "reply" });
    expect(parseProposal("")).toEqual({ type: "reply" });
  });
});

describe("createOmlxLlm", () => {
  it("calls the OpenAI-compatible chat completions endpoint and maps the response", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => "",
      json: async () => ({
        choices: [{ message: { content: '{"type":"tool_call","tool":"lookup_weather","args":{"city":"Zurich"}}' } }],
        usage: { prompt_tokens: 123, completion_tokens: 7 },
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const llm = createOmlxLlm({
      baseUrl: "http://localhost:11434/v1",
      model: "mlx-community/Qwen2.5-32B-Instruct-4bit",
      apiKey: "test-key",
    });
    const proposal = await llm.plan("some context");

    expect(proposal).toEqual({
      type: "tool_call",
      tool: "lookup_weather",
      args: { city: "Zurich" },
      usage: { inputTokens: 123, outputTokens: 7 },
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://localhost:11434/v1/chat/completions");
    expect(init.headers).toMatchObject({ authorization: "Bearer test-key" });
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe("mlx-community/Qwen2.5-32B-Instruct-4bit");
    expect(body.messages).toHaveLength(2);
    expect(body.response_format).toEqual({ type: "json_object" });
  });

  it("throws on non-ok responses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 401, text: async () => "unauthorized" })));
    const llm = createOmlxLlm({ model: "m" });
    await expect(llm.plan("ctx")).rejects.toThrow(/401/);
  });

  it("aborts a hung request at the per-call timeout", async () => {
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    })));
    const llm = createOmlxLlm({ model: "m", timeoutMs: 5 });
    await expect(llm.plan("ctx")).rejects.toThrow(/aborted|AbortError/);
  });
});
