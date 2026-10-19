/**
 * use-case: linkedin-job-scraper
 *
 * LLM agent for searching jobs on LinkedIn, retrieving listing details,
 * and scoring their match against a CV profile. Orchestrated by the harness
 * with 3 tools, input/output validation, deterministic retries, and recovery.
 *
 * Run: npx tsx use-cases/linkedin-job-scraper.ts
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

// ── sample CV profile ─────────────────────────────────────────────
const MY_PROFILE = {
  skills: ["TypeScript", "Node.js", "React", "Next.js", "Prisma", "Docker"],
  title: "Senior Full-Stack Developer",
  years: 7,
  preferredLocations: ["Remote", "Milan"],
  minSalary: 60000,
};

// ── simulated LinkedIn listings ───────────────────────────────────
const LINKEDIN_JOBS = [
  {
    id: "li-j1",
    title: "Senior TypeScript Developer",
    company: "Acme Corp",
    location: "Remote",
    salary: "€70.000 – €90.000",
    postedAt: "2 giorni fa",
    applicants: 34,
    easyApply: true,
    url: "https://linkedin.com/jobs/view/li-j1",
  },
  {
    id: "li-j2",
    title: "Backend Engineer (Go / Node.js)",
    company: "DataFlow Inc",
    location: "Berlin · Ibrido",
    salary: "€65.000 – €85.000",
    postedAt: "1 settimana fa",
    applicants: 12,
    easyApply: false,
    url: "https://linkedin.com/jobs/view/li-j2",
  },
  {
    id: "li-j3",
    title: "Full-Stack Engineer — TypeScript & React",
    company: "StartupXYZ",
    location: "Remote",
    salary: "€55.000 – €75.000",
    postedAt: "3 ore fa",
    applicants: 8,
    easyApply: true,
    url: "https://linkedin.com/jobs/view/li-j3",
  },
  {
    id: "li-j4",
    title: "Platform Engineer (Kubernetes)",
    company: "CloudScale",
    location: "Milano",
    salary: "€80.000 – €100.000",
    postedAt: "5 giorni fa",
    applicants: 56,
    easyApply: false,
    url: "https://linkedin.com/jobs/view/li-j4",
  },
];

const LINKEDIN_DETAILS: Record<string, Record<string, unknown>> = {
  "li-j1": {
    description:
      "Join our core platform team building TypeScript microservices...",
    seniority: "Senior",
    employmentType: "Full-time",
    requirements: ["TypeScript", "Node.js", "PostgreSQL", "Docker", "AWS"],
    niceToHave: ["GraphQL", "Terraform", "Next.js"],
    benefits: ["Remote", "Stock options", "Conference budget", "Hardware"],
    recruiterName: "Maria Rossi",
    companySize: "200–500",
    industry: "SaaS",
  },
  "li-j2": {
    description: "Design and scale data pipelines across our Go and Node services...",
    seniority: "Mid-Senior",
    employmentType: "Full-time",
    requirements: ["Go", "Node.js", "gRPC", "Kafka", "Kubernetes"],
    niceToHave: ["TypeScript", "Temporal"],
    benefits: ["Relocation support", "Health insurance", "Lunch vouchers"],
    recruiterName: "Thomas Weber",
    companySize: "1000+",
    industry: "Fintech",
  },
  "li-j3": {
    description: "Own the full stack from React components to API design...",
    seniority: "Mid",
    employmentType: "Full-time",
    requirements: ["TypeScript", "React", "Next.js", "Prisma", "PostgreSQL"],
    niceToHave: ["TailwindCSS", "tRPC", "Vercel"],
    benefits: ["Remote-first", "4-day week", "Equity", "Learning budget"],
    recruiterName: "Anna Bianchi",
    companySize: "10–50",
    industry: "Developer Tools",
  },
  "li-j4": {
    description: "Manage our multi-cloud Kubernetes infrastructure...",
    seniority: "Senior",
    employmentType: "Full-time",
    requirements: ["Kubernetes", "Terraform", "Go", "AWS", "GCP"],
    niceToHave: ["TypeScript", "ArgoCD"],
    benefits: ["On-site gym", "Stock", "Car allowance"],
    recruiterName: "Luca Verdi",
    companySize: "500–1000",
    industry: "Cloud Infrastructure",
  },
};

// ── tool: linkedin_search_jobs ────────────────────────────────────
const linkedinSearchMeta: ToolMetadata = {
  name: "linkedin_search_jobs",
  inputSchema: {
    type: "object",
    required: ["keywords"],
    properties: {
      keywords: { type: "string" },
      location: { type: "string" },
      remote: { type: "boolean" },
      easyApply: { type: "boolean" },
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
  produces: ["linkedin_search_jobs.results"],
  enables: ["linkedin_fetch_job"],
  idempotent: true,
  retryPolicy: { maxAttempts: 2, backoffMs: 100 },
  policyTags: ["read", "linkedin"],
};

async function linkedinSearchExecutor(args: Record<string, unknown>) {
  const keywords = String(args.keywords ?? "").toLowerCase();
  if (!keywords) throw new Error("keywords required");

  let results = LINKEDIN_JOBS.filter(
    (j) =>
      j.title.toLowerCase().includes(keywords) ||
      j.company.toLowerCase().includes(keywords),
  );

  if (args.location) {
    const loc = String(args.location).toLowerCase();
    results = results.filter((j) => j.location.toLowerCase().includes(loc));
  }
  if (args.remote) {
    results = results.filter((j) => j.location.toLowerCase().includes("remote"));
  }
  if (args.easyApply) {
    results = results.filter((j) => j.easyApply);
  }

  return { results, totalCount: results.length };
}

// ── tool: linkedin_fetch_job ──────────────────────────────────────
const linkedinFetchMeta: ToolMetadata = {
  name: "linkedin_fetch_job",
  inputSchema: {
    type: "object",
    required: ["jobId"],
    properties: { jobId: { type: "string" } },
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
          seniority: { type: "string" },
          employmentType: { type: "string" },
          requirements: { type: "array" },
          niceToHave: { type: "array" },
          benefits: { type: "array" },
          recruiterName: { type: "string" },
          companySize: { type: "string" },
          industry: { type: "string" },
        },
      },
    },
    additionalProperties: false,
  },
  produces: ["linkedin_fetch_job.detail"],
  enables: ["linkedin_score_match"],
  idempotent: true,
  retryPolicy: { maxAttempts: 3, backoffMs: 200 },
  policyTags: ["read", "linkedin"],
};

async function linkedinFetchExecutor(args: Record<string, unknown>) {
  const jobId = String(args.jobId ?? "");
  const detail = LINKEDIN_DETAILS[jobId];
  if (!detail) throw new Error(`job not found: ${jobId}`);
  return { detail };
}

// ── tool: linkedin_score_match ────────────────────────────────────
const linkedinScoreMeta: ToolMetadata = {
  name: "linkedin_score_match",
  inputSchema: {
    type: "object",
    required: ["jobId", "profile"],
    properties: {
      jobId: { type: "string" },
      profile: {
        type: "object",
        required: ["skills"],
        properties: {
          skills: { type: "array", items: { type: "string" } },
          title: { type: "string" },
          years: { type: "number" },
          preferredLocations: { type: "array", items: { type: "string" } },
          minSalary: { type: "number" },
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
        required: ["overall", "skillsMatch", "seniorityMatch", "locationMatch", "recommendation"],
        properties: {},
      },
    },
    additionalProperties: false,
  },
  produces: ["linkedin_score_match.score"],
  enables: [],
  idempotent: true,
  policyTags: ["compute", "linkedin"],
};

async function linkedinScoreExecutor(args: Record<string, unknown>) {
  const jobId = String(args.jobId ?? "");
  const detail = LINKEDIN_DETAILS[jobId];
  if (!detail) throw new Error(`unknown job: ${jobId}`);

  const profile = (args.profile as Record<string, unknown>) ?? {};
  const profileSkills: string[] = (profile.skills as string[]) ?? [];
  const required: string[] = (detail.requirements as string[]) ?? [];
  const niceToHave: string[] = (detail.niceToHave as string[]) ?? [];

  const hardMatched = required.filter((r) =>
    profileSkills.some((s) => s.toLowerCase() === r.toLowerCase()),
  );
  const niceMatched = niceToHave.filter((r) =>
    profileSkills.some((s) => s.toLowerCase() === r.toLowerCase()),
  );

  const skillsMatch = required.length > 0
    ? (hardMatched.length + niceMatched.length * 0.5) / required.length
    : 0;

  const seniorityMatch =
    detail.seniority === "Senior" && (profile.years as number) >= 5 ? 1
    : detail.seniority === "Mid" ? 1
    : 0.5;

  const profileLocations: string[] = (profile.preferredLocations as string[]) ?? [];
  const job = LINKEDIN_JOBS.find((j) => j.id === jobId);
  const locationMatch = job && profileLocations.length > 0
    ? profileLocations.some((l) => job.location.toLowerCase().includes(l.toLowerCase())) ? 1 : 0
    : 0.5;

  const overall = +(skillsMatch * 0.5 + seniorityMatch * 0.25 + locationMatch * 0.25).toFixed(2);

  return {
    score: {
      overall,
      skillsMatch: +skillsMatch.toFixed(2),
      seniorityMatch,
      locationMatch,
      recommendation:
        overall >= 0.7 ? "Strong match — apply now"
        : overall >= 0.4 ? "Decent match — worth applying"
        : "Low match — review before applying",
      breakdown: {
        hardSkills: hardMatched,
        niceToHaveMatched: niceMatched,
        hardSkillsMissing: required.filter((r) => !hardMatched.includes(r as never)),
      },
    },
  };
}

// ── scripted LLM ──────────────────────────────────────────────────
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
    const results = out.state.facts["linkedin_search_jobs.results"]?.value as unknown[];
    const detail = out.state.facts["linkedin_fetch_job.detail"]?.value as Record<string, unknown> | undefined;
    const score = out.state.facts["linkedin_score_match.score"]?.value as Record<string, any> | undefined;
    console.log(`  jobs found:       ${results?.length ?? 0}`);
    console.log(`  detail:           ${(detail?.description as string)?.slice(0, 60) ?? "—"}...`);
    console.log(`  match score:      ${score?.overall ?? "—"}`);
    console.log(`  recommendation:   ${score?.recommendation ?? "—"}`);
    console.log(`  satisfiedGoals:   ${out.state.satisfiedGoals.join(", ")}`);
  } else if (out.status === "ESCALATED") {
    console.log(`  intent:           ${JSON.stringify(out.intent)}`);
    console.log(`  recovery.level:   ${out.state.recovery.level}`);
    console.log(`  failures:         ${out.state.failures.map((f) => `${f.type}/${f.tool}`).join(", ") || "none"}`);
  } else {
    console.log(`  reason:           ${out.reason}`);
    console.log(`  failures:         ${out.state.failures.length}`);
  }
}

async function main() {
  const allMetadata = new Map<string, ToolMetadata>([
    ["linkedin_search_jobs", linkedinSearchMeta],
    ["linkedin_fetch_job", linkedinFetchMeta],
    ["linkedin_score_match", linkedinScoreMeta],
  ]);

  const allTools = new Map([
    ["linkedin_search_jobs", linkedinSearchExecutor],
    ["linkedin_fetch_job", linkedinFetchExecutor],
    ["linkedin_score_match", linkedinScoreExecutor],
  ] as [string, (args: Record<string, unknown>) => Promise<Record<string, unknown>>][]);

  const goalSpec = {
    type: "goal_spec" as const,
    spec: {
      predicates: [
        { id: "search", weight: 0.25, op: "fact_verified" as const, fact: "linkedin_search_jobs.results" },
        { id: "detail", weight: 0.35, op: "fact_verified" as const, fact: "linkedin_fetch_job.detail" },
        { id: "scored", weight: 0.40, op: "fact_verified" as const, fact: "linkedin_score_match.score" },
      ],
    },
  };

  // ── Scenario 1: search → fetch → score → DONE with recommendation
  {
    const llm = createLlm([
      goalSpec,
      { type: "tool_call", tool: "linkedin_search_jobs", args: { keywords: "TypeScript", remote: true } },
      { type: "tool_call", tool: "linkedin_fetch_job", args: { jobId: "li-j3" } },
      { type: "tool_call", tool: "linkedin_score_match", args: { jobId: "li-j3", profile: MY_PROFILE } },
    ]);

    const o = new Orchestrator({ llm, log: new EventLog(), tools: allTools, toolMetadata: allMetadata, budgets: { ...EMPTY_BUDGET } });
    printOutcome("Scenario 1: search → fetch → score (DONE)", await o.runTurn({ keywords: "TypeScript" }));
  }

  // ── Scenario 2: same-tool loop → STAGNATION → RECOVER → ESCALATE
  {
    const searchCall = { type: "tool_call" as const, tool: "linkedin_search_jobs", args: { keywords: "TypeScript" } };
    const llm = createLlm([goalSpec, searchCall, searchCall, searchCall, searchCall, searchCall, searchCall]);

    const o = new Orchestrator({
      llm, log: new EventLog(), tools: allTools, toolMetadata: allMetadata,
      budgets: { ...EMPTY_BUDGET, modelTurnsRemaining: 8, recoveryAttemptsRemaining: 2 },
    });
    printOutcome("Scenario 2: same tool ×5 → STAGNATION → ESCALATE", await o.runTurn({ keywords: "dev" }));
  }

  // ── Scenario 3: invalid args → REPAIR → success
  {
    const llm = createLlm([
      goalSpec,
      { type: "tool_call", tool: "linkedin_search_jobs", args: { keywords: 123 } },
      { type: "tool_call", tool: "linkedin_search_jobs", args: { keywords: "TypeScript", remote: true } },
      { type: "tool_call", tool: "linkedin_fetch_job", args: { jobId: "li-j1" } },
      { type: "tool_call", tool: "linkedin_score_match", args: { jobId: "li-j1", profile: MY_PROFILE } },
    ]);

    const o = new Orchestrator({ llm, log: new EventLog(), tools: allTools, toolMetadata: allMetadata, budgets: { ...EMPTY_BUDGET } });
    printOutcome("Scenario 3: invalid args → REPAIR → success (DONE)", await o.runTurn({ keywords: "dev" }));
  }

  // ── Scenario 4: unknown jobId → retry → RECOVER → ESCALATE
  {
    const badCall = { type: "tool_call" as const, tool: "linkedin_fetch_job", args: { jobId: "li-gone" } };
    const llm = createLlm([goalSpec, badCall, badCall, badCall, badCall, badCall]);

    const o = new Orchestrator({
      llm, log: new EventLog(), tools: allTools, toolMetadata: allMetadata,
      budgets: { ...EMPTY_BUDGET, modelTurnsRemaining: 6, recoveryAttemptsRemaining: 2 },
    });
    printOutcome("Scenario 4: unknown jobId → retry → RECOVER → ESCALATE", await o.runTurn({ keywords: "dev" }));
  }
}

main().catch(console.error);
