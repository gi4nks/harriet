/**
 * use-case: greenhouse-job-scraper (LIVE API)
 *
 * LLM agent that searches for jobs through Greenhouse's public API
 * (no auth, no dependencies — only native `fetch` in Node 18+).
 * Searches a company job board, retrieves listing details, and scores
 * their match against a CV profile. Orchestrated by the harness.
 *
 * Run: npx tsx use-cases/greenhouse-job-scraper.ts
 *
 * Preconfigured boards: GitLab, Airtable, Stripe, Cloudflare, GitHub...
 * Set the COMPANY_BOARD variable below to customize it.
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

// ── configuration ────────────────────────────────────────────────
const COMPANY_BOARD = "gitlab";
const API_BASE = `https://boards-api.greenhouse.io/v1/boards/${COMPANY_BOARD}`;

const MY_PROFILE: Record<string, unknown> = {
  skills: ["TypeScript", "Node.js", "React", "Go", "PostgreSQL"],
  title: "Senior Full-Stack Developer",
  years: 7,
  preferredLocations: ["Remote", "Italy"],
  minSalary: 60000,
};

// ── in-memory cache (avoids duplicate calls) ──────────────────────
const cache = new Map<string, unknown>();

async function cachedFetch(url: string) {
  if (cache.has(url)) return cache.get(url);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
  const data = await res.json();
  cache.set(url, data);
  return data;
}

// ── tool: greenhouse_search_jobs ──────────────────────────────────
const searchMeta: ToolMetadata = {
  name: "greenhouse_search_jobs",
  inputSchema: {
    type: "object",
    required: ["keywords"],
    properties: {
      keywords: { type: "string" },
      location: { type: "string" },
    },
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    required: ["results", "totalCount"],
    properties: {
      results: { type: "array" },
      totalCount: { type: "number" },
    },
    additionalProperties: false,
  },
  produces: ["greenhouse_search_jobs.results"],
  enables: ["greenhouse_fetch_job"],
  idempotent: true,
  retryPolicy: { maxAttempts: 3, backoffMs: 500 },
  policyTags: ["read", "greenhouse"],
};

async function searchExecutor(args: Record<string, unknown>) {
  const keywords = String(args.keywords ?? "").toLowerCase();
  if (!keywords) throw new Error("keywords required");

  const data = (await cachedFetch(`${API_BASE}/jobs?content=true`)) as Record<string, unknown>;
  const jobs = (data.jobs as Array<Record<string, unknown>>) ?? [];

  let results = jobs.filter(
    (j) =>
      String(j.title ?? "").toLowerCase().includes(keywords) ||
      String(j.departments?.[0]?.name ?? "").toLowerCase().includes(keywords) ||
      String(j.location?.name ?? "").toLowerCase().includes(keywords),
  );

  if (args.location) {
    const loc = String(args.location).toLowerCase();
    results = results.filter((j) => String(j.location?.name ?? "").toLowerCase().includes(loc));
  }

  const hits = results.slice(0, 10).map((j) => ({
    id: j.id,
    title: j.title,
    location: j.location?.name ?? "—",
    url: j.absolute_url,
    department: j.departments?.[0]?.name ?? "—",
    postedAt: j.updated_at,
  }));

  return { results: hits, totalCount: hits.length };
}

// ── tool: greenhouse_fetch_job ────────────────────────────────────
const fetchMeta: ToolMetadata = {
  name: "greenhouse_fetch_job",
  inputSchema: {
    type: "object",
    required: ["jobId"],
    properties: { jobId: { type: "number" } },
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    required: ["detail"],
    properties: {
      detail: {
        type: "object",
        required: ["title", "description", "requirements"],
        properties: {
          title: { type: "string" },
          location: { type: "string" },
          url: { type: "string" },
          description: { type: "string" },
          requirements: { type: "array", items: { type: "string" } },
        },
      },
    },
    additionalProperties: false,
  },
  produces: ["greenhouse_fetch_job.detail"],
  enables: ["greenhouse_score_match"],
  idempotent: true,
  retryPolicy: { maxAttempts: 2, backoffMs: 300 },
  policyTags: ["read", "greenhouse"],
};

function extractSkills(text: string): string[] {
  const tech = new Set([
    "TypeScript", "JavaScript", "Python", "Go", "Rust", "Java", "Ruby",
    "React", "Vue", "Angular", "Next.js", "Node.js", "Svelte",
    "PostgreSQL", "MySQL", "MongoDB", "Redis", "GraphQL",
    "Docker", "Kubernetes", "AWS", "GCP", "Azure", "Terraform",
    "Kafka", "gRPC", "CI/CD", "Git", "Linux",
    "Machine Learning", "AI", "LLM", "Data Engineering",
  ]);
  const found = new Set<string>();
  for (const t of tech) {
    if (text.toLowerCase().includes(t.toLowerCase())) found.add(t);
  }
  return [...found].slice(0, 20);
}

async function fetchExecutor(args: Record<string, unknown>) {
  const jobId = args.jobId;
  const data = (await cachedFetch(`${API_BASE}/jobs/${jobId}`)) as Record<string, unknown>;

  const description = String(data.content ?? "");
  const cleanDesc = description.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  return {
    detail: {
      title: data.title,
      location: data.location?.name ?? "—",
      url: data.absolute_url,
      description: cleanDesc.slice(0, 2000),
      requirements: extractSkills(cleanDesc),
    },
  };
}

// ── tool: greenhouse_score_match ──────────────────────────────────
const scoreMeta: ToolMetadata = {
  name: "greenhouse_score_match",
  inputSchema: {
    type: "object",
    required: ["jobId", "profile"],
    properties: {
      jobId: { type: "number" },
      profile: {
        type: "object",
        required: ["skills"],
        properties: {
          skills: { type: "array", items: { type: "string" } },
          title: { type: "string" },
          years: { type: "number" },
          preferredLocations: { type: "array", items: { type: "string" } },
        },
      },
    },
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    required: ["score"],
    properties: {
      score: {
        type: "object",
        required: ["overall", "skillsMatch", "recommendation"],
        properties: {},
      },
    },
    additionalProperties: false,
  },
  produces: ["greenhouse_score_match.score"],
  enables: [],
  idempotent: true,
  policyTags: ["compute", "greenhouse"],
};

async function scoreExecutor(args: Record<string, unknown>) {
  const jobId = args.jobId;
  const data = (await cachedFetch(`${API_BASE}/jobs/${jobId}`)) as Record<string, unknown>;
  const description = String(data.content ?? "");
  const cleanDesc = description.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  const jobSkills = extractSkills(cleanDesc);
  const profile = (args.profile as Record<string, unknown>) ?? {};
  const profileSkills: string[] = (profile.skills as string[]) ?? [];

  const matched = jobSkills.filter((s) =>
    profileSkills.some((ps) => ps.toLowerCase() === s.toLowerCase()),
  );

  const skillsMatch = jobSkills.length > 0 ? matched.length / Math.min(jobSkills.length, profileSkills.length) : 0;

  const profileLocations: string[] = (profile.preferredLocations as string[]) ?? [];
  const jobLoc = String(data.location?.name ?? "");
  const locationMatch = profileLocations.length > 0
    ? profileLocations.some((l) => jobLoc.toLowerCase().includes(l.toLowerCase())) ? 1 : 0
    : 0.5;

  const overall = +(skillsMatch * 0.7 + locationMatch * 0.3).toFixed(2);

  return {
    score: {
      overall,
      skillsMatch: +skillsMatch.toFixed(2),
      locationMatch,
      recommendation:
        overall >= 0.7 ? "Strong match — apply now"
        : overall >= 0.4 ? "Decent match — worth applying"
        : "Low match — review before applying",
      matchedSkills: matched,
      allJobSkills: jobSkills,
    },
  };
}

// ── scripted LLM (with dynamic jobId resolution) ──────────────────
function createLlm(script: LlmProposal[]): LlmInterface {
  const copy = [...script];
  let jobId: number | null = null;
  return {
    plan: async (context: string) => {
      if (!jobId && /greenhouse_search_jobs\.results/.test(context)) {
        const m = context.match(/"id"\s*:\s*(\d+)/);
        if (m) jobId = Number(m[1]);
      }
      const p = copy.shift();
      if (!p) return { type: "reply" as const };
      if (p.type === "tool_call" && p.args?.jobId === 0 && jobId != null) {
        return { ...p, args: { ...p.args, jobId } };
      }
      return p;
    },
  };
}

// ── helper output ─────────────────────────────────────────────────
function printOutcome(label: string, out: RunOutcome) {
  console.log(`\n--- ${label} ---`);
  console.log(`  status: ${out.status}`);
  if (out.status === "DONE") {
    const results = out.state.facts["greenhouse_search_jobs.results"]?.value as unknown[];
    const detail = out.state.facts["greenhouse_fetch_job.detail"]?.value as Record<string, unknown> | undefined;
    const score = out.state.facts["greenhouse_score_match.score"]?.value as Record<string, any> | undefined;
    console.log(`  jobs found:       ${results?.length ?? 0}`);
    console.log(`  position:         ${detail?.title ?? "—"}`);
    console.log(`  location:         ${detail?.location ?? "—"}`);
    console.log(`  required skills:  ${(detail?.requirements as string[])?.join(", ") ?? "—"}`);
    console.log(`  match score:      ${score?.overall ?? "—"}`);
    console.log(`  skill match:      ${(score?.matchedSkills as string[])?.join(", ") ?? "—"}`);
    console.log(`  recommendation:   ${score?.recommendation ?? "—"}`);
    console.log(`  satisfiedGoals:   ${out.state.satisfiedGoals.join(", ")}`);
  } else if (out.status === "ESCALATED") {
    console.log(`  intent:           ${JSON.stringify(out.intent)}`);
    console.log(`  recovery.level:   ${out.state.recovery.level}`);
    console.log(`  failures:         ${out.state.failures.map((f) => `${f.type}/${f.tool}`).join(", ") || "none"}`);
  } else {
    console.log(`  reason:           ${out.reason}`);
  }
}

async function main() {
  const allMetadata = new Map<string, ToolMetadata>([
    ["greenhouse_search_jobs", searchMeta],
    ["greenhouse_fetch_job", fetchMeta],
    ["greenhouse_score_match", scoreMeta],
  ]);

  const allTools = new Map<string, (args: Record<string, unknown>) => Promise<Record<string, unknown>>>([
    ["greenhouse_search_jobs", searchExecutor],
    ["greenhouse_fetch_job", fetchExecutor],
    ["greenhouse_score_match", scoreExecutor],
  ]);

  const goalSpec = {
    type: "goal_spec" as const,
    spec: {
      predicates: [
        { id: "search", weight: 0.25, op: "fact_verified" as const, fact: "greenhouse_search_jobs.results" },
        { id: "detail", weight: 0.35, op: "fact_verified" as const, fact: "greenhouse_fetch_job.detail" },
        { id: "scored", weight: 0.40, op: "fact_verified" as const, fact: "greenhouse_score_match.score" },
      ],
    },
  };

  console.log(`🌱 Greenhouse Board: ${COMPANY_BOARD} (${API_BASE})`);

  // ── Scenario 1: search → fetch job #0 → score → DONE
  {
    const llm = createLlm([
      goalSpec,
      { type: "tool_call", tool: "greenhouse_search_jobs", args: { keywords: "Engineer" } },
      { type: "tool_call", tool: "greenhouse_fetch_job", args: { jobId: 0 } },
      { type: "tool_call", tool: "greenhouse_score_match", args: { jobId: 0, profile: MY_PROFILE } },
    ]);

    const o = new Orchestrator({ llm, log: new EventLog(), tools: allTools, toolMetadata: allMetadata, budgets: { ...EMPTY_BUDGET } });
    printOutcome("Scenario 1: search → fetch → score (DONE)", await o.runTurn({ keywords: "Engineer" }));
  }

  // ── Scenario 2: invalid args → REPAIR → success
  {
    const llm = createLlm([
      goalSpec,
      { type: "tool_call", tool: "greenhouse_search_jobs", args: { keywords: 42 } },
      { type: "tool_call", tool: "greenhouse_search_jobs", args: { keywords: "Engineer" } },
      { type: "tool_call", tool: "greenhouse_fetch_job", args: { jobId: 0 } },
      { type: "tool_call", tool: "greenhouse_score_match", args: { jobId: 0, profile: MY_PROFILE } },
    ]);

    const o = new Orchestrator({ llm, log: new EventLog(), tools: allTools, toolMetadata: allMetadata, budgets: { ...EMPTY_BUDGET } });
    printOutcome("Scenario 2: invalid args → REPAIR → success (DONE)", await o.runTurn({ keywords: "dev" }));
  }

  // ── Scenario 3: same-tool loop → STAGNATION → RECOVER → ESCALATE
  {
    const searchCall = { type: "tool_call" as const, tool: "greenhouse_search_jobs", args: { keywords: "Engineer" } };
    const llm = createLlm([goalSpec, searchCall, searchCall, searchCall, searchCall, searchCall]);

    const o = new Orchestrator({
      llm, log: new EventLog(), tools: allTools, toolMetadata: allMetadata,
      budgets: { ...EMPTY_BUDGET, modelTurnsRemaining: 8, recoveryAttemptsRemaining: 2 },
    });
    printOutcome("Scenario 3: same tool ×5 → STAGNATION → ESCALATE", await o.runTurn({ keywords: "Engineer" }));
  }
}

main().catch(console.error);
