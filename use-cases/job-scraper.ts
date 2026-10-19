/**
 * use-case: job-scraper
 *
 * LLM agent for searching job listings, retrieving their details, and scoring
 * their match against a CV profile. Orchestrated by the harness with 3 tools,
 * input/output validation, retries, and recovery.
 *
 * Run: npx tsx use-cases/job-scraper.ts
 */

import {
  Orchestrator,
  LlmInterface,
  LlmProposal,
  EventLog,
  ToolMetadata,
  EMPTY_BUDGET,
  RunOutcome,
} from "../src/index.js";

// ── mock job board ─────────────────────────────────────────────────
const MOCK_JOBS = [
  {
    id: "j1",
    title: "Senior TypeScript Developer",
    company: "Acme Corp",
    location: "Remote",
    salary: "€70-90k",
    url: "https://jobs.example.com/j1",
  },
  {
    id: "j2",
    title: "Backend Engineer (Go)",
    company: "DataFlow Inc",
    location: "Berlin",
    salary: "€65-85k",
    url: "https://jobs.example.com/j2",
  },
  {
    id: "j3",
    title: "Full-Stack TS/React",
    company: "StartupXYZ",
    location: "Remote",
    salary: "€55-75k",
    url: "https://jobs.example.com/j3",
  },
];

const MOCK_DETAILS: Record<string, Record<string, unknown>> = {
  j1: {
    description: "Build and maintain TypeScript microservices...",
    requirements: ["TypeScript", "Node.js", "PostgreSQL", "Docker"],
    benefits: ["Remote", "Stock options", "Conference budget"],
  },
  j2: {
    description: "Design data pipelines in Go...",
    requirements: ["Go", "gRPC", "Kafka", "Kubernetes"],
    benefits: ["Relocation support", "Health insurance"],
  },
  j3: {
    description: "Own the full stack from React to API...",
    requirements: ["TypeScript", "React", "Next.js", "Prisma"],
    benefits: ["Remote-first", "4-day week", "Equity"],
  },
};

// ── tool: search_jobs ─────────────────────────────────────────────
const searchJobsMeta: ToolMetadata = {
  name: "search_jobs",
  inputSchema: {
    type: "object",
    required: ["query"],
    properties: {
      query: { type: "string" },
      location: { type: "string" },
    },
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    required: ["results"],
    properties: {
      results: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "title", "url"],
          properties: {
            id: { type: "string" },
            title: { type: "string" },
            company: { type: "string" },
            location: { type: "string" },
            salary: { type: "string" },
            url: { type: "string" },
          },
        },
      },
    },
    additionalProperties: false,
  },
  produces: ["search_jobs.results"],
  enables: ["fetch_job_details"],
  idempotent: true,
  retryPolicy: { maxAttempts: 2, backoffMs: 0 },
  policyTags: ["read"],
};

async function searchJobsExecutor(args: Record<string, unknown>) {
  const q = String(args.query ?? "").toLowerCase();
  if (!q) throw new Error("empty query");
  const results = MOCK_JOBS.filter(
    (j) =>
      j.title.toLowerCase().includes(q) ||
      j.company.toLowerCase().includes(q),
  );
  return { results };
}

// ── tool: fetch_job_details ───────────────────────────────────────
const fetchJobDetailsMeta: ToolMetadata = {
  name: "fetch_job_details",
  inputSchema: {
    type: "object",
    required: ["url"],
    properties: { url: { type: "string" } },
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    required: ["detail"],
    properties: {
      detail: {
        type: "object",
        required: ["description", "requirements", "benefits"],
        properties: {
          description: { type: "string" },
          requirements: { type: "array" },
          benefits: { type: "array" },
        },
      },
    },
    additionalProperties: false,
  },
  produces: ["fetch_job_details.detail"],
  enables: ["score_match"],
  idempotent: true,
  retryPolicy: { maxAttempts: 3, backoffMs: 50 },
  policyTags: ["read"],
};

async function fetchJobDetailsExecutor(args: Record<string, unknown>) {
  const url = String(args.url ?? "");
  const id = MOCK_JOBS.find((j) => j.url === url)?.id;
  if (!id) throw new Error(`not found: ${url}`);
  return { detail: MOCK_DETAILS[id] };
}

// ── tool: score_match ─────────────────────────────────────────────
const scoreMatchMeta: ToolMetadata = {
  name: "score_match",
  inputSchema: {
    type: "object",
    required: ["job_id", "profile"],
    properties: {
      job_id: { type: "string" },
      profile: {
        type: "object",
        required: ["skills"],
        properties: { skills: { type: "array", items: { type: "string" } } },
      },
    },
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    required: ["score"],
    properties: {
      score: { type: "object", required: ["overall", "skills_match", "breakdown"], properties: {} },
    },
    additionalProperties: false,
  },
  produces: ["score_match.score"],
  enables: [],
  idempotent: true,
  policyTags: ["compute"],
};

async function scoreMatchExecutor(args: Record<string, unknown>) {
  const jobId = String(args.job_id ?? "");
  const detail = MOCK_DETAILS[jobId];
  if (!detail) throw new Error(`unknown job: ${jobId}`);

  const profile = (args.profile as Record<string, unknown>) ?? {};
  const profileSkills: string[] = (profile.skills as string[]) ?? [];
  const required: string[] = (detail.requirements as string[]) ?? [];

  const matched = required.filter((r) =>
    profileSkills.some((s) => s.toLowerCase() === r.toLowerCase()),
  );
  const skillsMatch = required.length > 0 ? matched.length / required.length : 0;

  return {
    score: {
      overall: skillsMatch,
      skills_match: skillsMatch,
      breakdown: { matched, missing: required.filter((r) => !matched.includes(r as never)) },
    },
  };
}

// ── scripted LLM ──────────────────────────────────────────────────
const PROFILE = {
  skills: ["TypeScript", "Node.js", "React", "Next.js", "Prisma", "Docker"],
};

function createLlm(script: LlmProposal[]): LlmInterface {
  const copy = [...script];
  return {
    plan: async () => {
      const p = copy.shift();
      if (!p) return { type: "reply" as const };
      return p;
    },
  };
}

// ── helper output ─────────────────────────────────────────────────
function printOutcome(label: string, out: RunOutcome) {
  console.log(`\n--- ${label} ---`);
  console.log(`  status: ${out.status}`);
  if (out.status === "DONE") {
    const results = out.state.facts["search_jobs.results"]?.value as unknown[];
    const detail = out.state.facts["fetch_job_details.detail"]?.value as Record<string, unknown> | undefined;
    const score = out.state.facts["score_match.score"]?.value as Record<string, unknown> | undefined;
    console.log(`  jobs found:     ${results?.length ?? 0}`);
    console.log(`  detail:         ${detail?.description?.toString().slice(0, 50)}...`);
    console.log(`  match score:    ${(score as any)?.overall ?? "—"}`);
    console.log(`  satisfiedGoals: ${out.state.satisfiedGoals.join(", ")}`);
  } else if (out.status === "ESCALATED") {
    console.log(`  intent:         ${JSON.stringify(out.intent)}`);
    console.log(`  recovery.level: ${out.state.recovery.level}`);
  } else {
    console.log(`  reason:         ${out.reason}`);
    console.log(`  violations:     ${out.state.failures.length}`);
  }
}

async function main() {
  const allMetadata = new Map<string, ToolMetadata>([
    ["search_jobs", searchJobsMeta],
    ["fetch_job_details", fetchJobDetailsMeta],
    ["score_match", scoreMatchMeta],
  ]);

  // ── Scenario 1: complete flow search → detail → score → DONE ───
  {
    const llm = createLlm([
      {
        type: "goal_spec",
        spec: {
          predicates: [
            { id: "search",  weight: 0.3, op: "fact_verified" as const, fact: "search_jobs.results" },
            { id: "detail",  weight: 0.3, op: "fact_verified" as const, fact: "fetch_job_details.detail" },
            { id: "scored",  weight: 0.4, op: "fact_verified" as const, fact: "score_match.score" },
          ],
        },
      },
      { type: "tool_call", tool: "search_jobs", args: { query: "TypeScript", location: "Remote" } },
      { type: "tool_call", tool: "fetch_job_details", args: { url: "https://jobs.example.com/j1" } },
      { type: "tool_call", tool: "score_match", args: { job_id: "j1", profile: PROFILE } },
    ]);

    const o = new Orchestrator({
      llm,
      log: new EventLog(),
      tools: new Map([
        ["search_jobs", searchJobsExecutor],
        ["fetch_job_details", fetchJobDetailsExecutor],
        ["score_match", scoreMatchExecutor],
      ]),
      toolMetadata: allMetadata,
      budgets: { ...EMPTY_BUDGET },
    });

    const out = await o.runTurn({ query: "TypeScript developer" });
    printOutcome("Scenario 1: search → detail → score (DONE)", out);
  }

  // ── Scenario 2: same tool repeated without progress → STAGNATION → RECOVER → ESCALATE ──
  {
    const repeatedSearch = { type: "tool_call" as const, tool: "search_jobs", args: { query: "TypeScript" } };
    const llm = createLlm([
      {
        type: "goal_spec",
        spec: {
          predicates: [
            { id: "search", weight: 0.3, op: "fact_verified" as const, fact: "search_jobs.results" },
            { id: "detail", weight: 0.3, op: "fact_verified" as const, fact: "fetch_job_details.detail" },
            { id: "scored", weight: 0.4, op: "fact_verified" as const, fact: "score_match.score" },
          ],
        },
      },
      repeatedSearch,   // T2: success (IG>0, expected 0.5, STRONG_PROGRESS), but other predicates remain unsatisfied
      repeatedSearch,   // T3: no new facts → IG=0 → STAGNATION → RECOVER
      repeatedSearch,   // T4: STAGNATION → RECOVER
      repeatedSearch,   // T5: STAGNATION → recovery budget 0 → ESCALATE
      repeatedSearch,
      repeatedSearch,
    ]);

    const o = new Orchestrator({
      llm,
      log: new EventLog(),
      tools: new Map([["search_jobs", searchJobsExecutor]]),
      toolMetadata: new Map([["search_jobs", searchJobsMeta]]),
      budgets: { ...EMPTY_BUDGET, modelTurnsRemaining: 8, recoveryAttemptsRemaining: 2 },
    });

    const out = await o.runTurn({ query: "developer" });
    printOutcome("Scenario 2: same tool ×5 → STAGNATION → RECOVER → ESCALATE", out);
  }

  // ── Scenario 3: invalid args → REPAIR → success ────────────────
  {
    const llm = createLlm([
      {
        type: "goal_spec",
        spec: {
          predicates: [
            { id: "search", weight: 1, op: "fact_verified" as const, fact: "search_jobs.results" },
          ],
        },
      },
      { type: "tool_call", tool: "search_jobs", args: { query: 42 } }, // not a string → REPAIR
      { type: "tool_call", tool: "search_jobs", args: { query: "TypeScript" } },
    ]);

    const o = new Orchestrator({
      llm,
      log: new EventLog(),
      tools: new Map([["search_jobs", searchJobsExecutor]]),
      toolMetadata: new Map([["search_jobs", searchJobsMeta]]),
      budgets: { ...EMPTY_BUDGET },
    });

    const out = await o.runTurn({ query: "developer" });
    printOutcome("Scenario 3: invalid args → REPAIR → success (DONE)", out);
  }

  // ── Scenario 4: missing URL → deterministic retry → RECOVER ────
  {
    const llm = createLlm([
      {
        type: "goal_spec",
        spec: {
          predicates: [
            { id: "detail", weight: 1, op: "fact_verified" as const, fact: "fetch_job_details.detail" },
          ],
        },
      },
      { type: "tool_call", tool: "fetch_job_details", args: { url: "https://jobs.example.com/nope" } },
      { type: "tool_call", tool: "fetch_job_details", args: { url: "https://jobs.example.com/nope" } },
      { type: "tool_call", tool: "fetch_job_details", args: { url: "https://jobs.example.com/nope" } },
      { type: "tool_call", tool: "fetch_job_details", args: { url: "https://jobs.example.com/nope" } },
    ]);

    const o = new Orchestrator({
      llm,
      log: new EventLog(),
      tools: new Map([["fetch_job_details", fetchJobDetailsExecutor]]),
      toolMetadata: new Map([["fetch_job_details", fetchJobDetailsMeta]]),
      budgets: { ...EMPTY_BUDGET, modelTurnsRemaining: 6 },
    });

    const out = await o.runTurn({ url: "https://jobs.example.com/nope" });
    printOutcome("Scenario 4: missing URL → retry → RECOVER → ESCALATE", out);
  }
}

main().catch(console.error);
