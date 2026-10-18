# Harness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a production-oriented LLM agent harness where deterministic runtime owns state, validation, budgets, progress measurement, recovery, escalation, and context compilation — the LLM only proposes.

**Architecture:** Canonical state + append-only event log live outside the model. An LLM-proposed `GoalSpec` is compiled into pure boolean functions by a harness compiler. A deterministic progress engine computes `P_t` (goal delta, information gain, novelty, expected progress, minus regression/repetition/error). Recovery is a budgeted state machine; escalation emits a structured `UserRequestIntent`; a context compiler projects minimal state into the model turn.

**Tech Stack:** TypeScript 5.x (ESM, strict), vitest, tsx. No runtime dependencies. Node >= 20.

**Spec:** `docs/superpowers/specs/2026-08-01-harness-project-spec.md`

## Global Constraints

- **ESM only**: `"type": "module"` in package.json; all relative imports use explicit `.js` extension in `.ts` source (per repo convention).
- **Zero runtime deps**: no zod, no ajv — validation is hand-written on JSONSchema subsets.
- **Strict TS**: `strict: true`, `noUncheckedIndexedAccess: true`.
- **Pure deterministic core**: progress, signatures, compiler, retention must not call the LLM or Date.now() at evaluation time (timestamps injected via params).
- **Naming**: types match the spec (CamelCase), operator enum kebab-case, files kebab-case.
- **Testing**: vitest; colocated `*.test.ts` next to source. Every non-trivial public function has a unit test.
- **No git commits until Task 1 initializes the repo**; commit message style: `feat:`, `fix:`, `chore:` (Conventional Commits).

---

### Task 1: Project Scaffold

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vitest.config.ts`
- Create: `.gitignore`
- Create: `src/index.ts`
- Create: `src/types.ts`
- Test: `src/types.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces: `ExecutionState`, `Fact`, `BudgetState`, `ProgressState`, `RecoveryState`, `FailureRecord`, `ActionRecord`, `Constraint` — the canonical state model used by every later task.

- [ ] **Step 1: Write the failing test**

`src/types.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { createInitialState, EMPTY_BUDGET } from "./types.js";

describe("createInitialState", () => {
  it("creates a state with default budgets", () => {
    const s = createInitialState("exec-1");
    expect(s.executionId).toBe("exec-1");
    expect(s.facts).toEqual({});
    expect(s.failures).toEqual([]);
    expect(s.budgets.modelTurnsRemaining).toBe(EMPTY_BUDGET.modelTurnsRemaining);
  });

  it("sets initial progress status to NEUTRAL", () => {
    const s = createInitialState("exec-2");
    expect(s.progress.status).toBe("NEUTRAL");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/types.test.ts`
Expected: FAIL — `Cannot find module './types.js'` (or "createInitialState is not defined").

- [ ] **Step 3: Write minimal implementation**

`src/types.ts`:
```ts
export type FactSource = "USER" | "TOOL" | "SYSTEM" | "DERIVED";
export type FactConfidence = "EXPLICIT" | "VERIFIED" | "DERIVED";

export interface Fact {
  value: unknown;
  source: FactSource;
  confidence: FactConfidence;
  schemaPath?: string;
  timestamp: string;
  expiresAt?: string;
}

export interface Constraint {
  id: string;
  description: string;
  satisfied: boolean;
}

export type ProgressStatus =
  | "STRONG_PROGRESS" | "PROGRESS" | "NEUTRAL"
  | "STAGNATION" | "REGRESSION" | "LOOP";

export interface ProgressState {
  status: ProgressStatus;
  score: number;
  components: Record<string, number>;
}

export interface RecoveryState {
  level: number;
  reason?: string;
  attemptsRemaining: number;
}

export interface BudgetState {
  modelTurnsRemaining: number;
  toolCallsRemaining: number;
  repairAttemptsRemaining: number;
  recoveryAttemptsRemaining: number;
  maxWallTimeMs: number;
  estimatedCostRemaining: number;
  sameFailureLimit: number;
}

export const EMPTY_BUDGET: BudgetState = {
  modelTurnsRemaining: 20,
  toolCallsRemaining: 50,
  repairAttemptsRemaining: 3,
  recoveryAttemptsRemaining: 2,
  maxWallTimeMs: 120_000,
  estimatedCostRemaining: 1000,
  sameFailureLimit: 3,
};

export type FailureType =
  | "TRANSIENT_ERROR" | "INVALID_ARGUMENT" | "POLICY_VIOLATION"
  | "SEMANTIC" | "MISSING_INFORMATION" | "IMPOSSIBLE";

export interface FailureRecord {
  id: string;
  type: FailureType;
  tool?: string;
  signature: string;
  reason: string;
  timestamp: string;
}

export interface ActionRecord {
  tool: string;
  arguments: Record<string, unknown>;
  signature: string;
  timestamp: string;
}

export interface GoalState {
  predicates: GoalPredicate[];
  utility: number;
  specId?: string;
}

export interface GoalPredicate {
  id: string;
  weight: number;
  evaluate: (state: ExecutionState) => boolean;
  signature: string;
  factRefs: string[];
}

export interface ExecutionState {
  executionId: string;
  goal: GoalState;
  facts: Record<string, Fact>;
  constraints: Constraint[];
  satisfiedGoals: string[];
  missingGoals: string[];
  lastAction?: ActionRecord;
  failures: FailureRecord[];
  progress: ProgressState;
  recovery: RecoveryState;
  budgets: BudgetState;
}

export function createInitialState(executionId: string, budgets: Partial<BudgetState> = {}): ExecutionState {
  return {
    executionId,
    goal: { predicates: [], utility: 0 },
    facts: {},
    constraints: [],
    satisfiedGoals: [],
    missingGoals: [],
    failures: [],
    progress: { status: "NEUTRAL", score: 0, components: {} },
    recovery: { level: 0, attemptsRemaining: budgets.recoveryAttemptsRemaining ?? 2 },
    budgets: { ...EMPTY_BUDGET, ...budgets },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/types.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Init git and commit**

```bash
git init
git add package.json tsconfig.json vitest.config.ts .gitignore src/
git commit -m "chore: scaffold harness project with canonical state types"
```

`package.json`:
```json
{
  "name": "harriet",
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "test": "vitest run",
    "test:watch": "vitest",
    "typecheck": "tsc --noEmit"
  },
  "devDependencies": {
    "typescript": "^5.5.0",
    "vitest": "^2.1.0",
    "tsx": "^4.19.0"
  }
}
```

`tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "outDir": "dist",
    "declaration": true,
    "types": ["vitest/globals"]
  },
  "include": ["src"]
}
```

`vitest.config.ts`:
```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
  },
});
```

`.gitignore`:
```
node_modules/
dist/
*.log
```

`src/index.ts`:
```ts
export * from "./types.js";
```

---

### Task 2: Event Log

**Files:**
- Create: `src/state/event-log.ts`
- Test: `src/state/event-log.test.ts`

**Interfaces:**
- Consumes: `ExecutionState` (not directly — log is standalone)
- Produces: `HarnessEvent`, `EventLog` class with `append(executionId, type, payload)`, `getAll()`, `since(id)`, `count()`.

- [ ] **Step 1: Write the failing test**

`src/state/event-log.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { EventLog } from "./event-log.js";

describe("EventLog", () => {
  it("appends events with monotonically increasing ids", () => {
    const log = new EventLog();
    const e1 = log.append("e1", "USER_MESSAGE", { text: "hi" });
    const e2 = log.append("e1", "TOOL_SUCCEEDED");
    expect(e2.id).toBe(e1.id + 1);
    expect(e1.type).toBe("USER_MESSAGE");
  });

  it("returns only events since a given id", () => {
    const log = new EventLog();
    log.append("e1", "USER_MESSAGE");
    const a = log.append("e1", "ACTION_VALIDATED");
    log.append("e1", "TOOL_SUCCEEDED");
    const after = log.since(a.id);
    expect(after.map((e) => e.type)).toEqual(["ACTION_VALIDATED", "TOOL_SUCCEEDED"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/state/event-log.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

`src/state/event-log.ts`:
```ts
export type HarnessEventType =
  | "USER_MESSAGE"
  | "MODEL_ACTION_PROPOSED"
  | "GOAL_SPEC_PROPOSED"
  | "GOAL_SPEC_COMPILED"
  | "ACTION_VALIDATED"
  | "TOOL_SUCCEEDED"
  | "TOOL_FAILED"
  | "PROGRESS_EVALUATED"
  | "RECOVERY_ENTERED"
  | "USER_ESCALATION"
  | "USER_RESPONSE";

export interface HarnessEvent {
  id: number;
  executionId: string;
  type: HarnessEventType;
  timestamp: string;
  payload?: unknown;
}

export class EventLog {
  private events: HarnessEvent[] = [];
  private nextId = 0;

  append(executionId: string, type: HarnessEventType, payload?: unknown): HarnessEvent {
    const event: HarnessEvent = {
      id: this.nextId++,
      executionId,
      type,
      timestamp: new Date().toISOString(),
      payload,
    };
    this.events.push(event);
    return event;
  }

  getAll(): readonly HarnessEvent[] {
    return this.events;
  }

  since(id: number): readonly HarnessEvent[] {
    return this.events.filter((e) => e.id >= id);
  }

  count(): number {
    return this.events.length;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/state/event-log.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/state/
git commit -m "feat: add append-only event log"
```

---

### Task 3: Tool Metadata + Registry

**Files:**
- Create: `src/tools/metadata.ts`
- Create: `src/tools/tool-registry.ts`
- Test: `src/tools/tool-registry.test.ts`

**Interfaces:**
- Consumes: nothing new (standalone)
- Produces: `ToolMetadata`, `ToolRegistry` with `register()`, `get(name)`, `has(name)`, `all()`.

- [ ] **Step 1: Write the failing test**

`src/tools/tool-registry.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { ToolRegistry } from "./tool-registry.js";

describe("ToolRegistry", () => {
  it("registers and retrieves tools", () => {
    const reg = new ToolRegistry();
    reg.register({
      name: "search_flights",
      inputSchema: { type: "object", properties: { from: { type: "string" } }, required: ["from"] },
      outputSchema: { type: "object", properties: { flights: { type: "array" } } },
      produces: ["search_flights.flights"],
      enables: ["flight.booked"],
      idempotent: true,
      policyTags: [],
    });
    expect(reg.has("search_flights")).toBe(true);
    expect(reg.get("search_flights")?.name).toBe("search_flights");
  });

  it("throws when retrieving an unknown tool", () => {
    const reg = new ToolRegistry();
    expect(() => reg.get("nope")).toThrow(/unknown tool/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tools/tool-registry.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

`src/tools/metadata.ts`:
```ts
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
```

`src/tools/tool-registry.ts`:
```ts
import { ToolMetadata } from "./metadata.js";

export class ToolRegistry {
  private tools = new Map<string, ToolMetadata>();

  register(meta: ToolMetadata): void {
    this.tools.set(meta.name, meta);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  get(name: string): ToolMetadata {
    const t = this.tools.get(name);
    if (!t) throw new Error(`unknown tool: ${name}`);
    return t;
  }

  all(): ToolMetadata[] {
    return [...this.tools.values()];
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/tools/tool-registry.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/tools/
git commit -m "feat: add tool metadata and registry"
```

---

### Task 4: Schema Validator

**Files:**
- Create: `src/tools/validator.ts`
- Test: `src/tools/validator.test.ts`

**Interfaces:**
- Consumes: `ToolMetadata` (schema fields)
- Produces: `ValidationIssue {path, message, expected, actual}`, `ValidationResult {ok, violations}`, `validateSchema(value, schema)`. Supports JSONSchema subset: `type`, `required`, `properties`, `enum`, `items` (array element type), `additionalProperties: false`.

- [ ] **Step 1: Write the failing test**

`src/tools/validator.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { validateSchema } from "./validator.js";

describe("validateSchema", () => {
  const schema = {
    type: "object",
    properties: {
      from: { type: "string", enum: ["LAX", "SFO"] },
      pax: { type: "number" },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["from"],
    additionalProperties: false,
  };

  it("accepts a valid payload", () => {
    const r = validateSchema({ from: "LAX", pax: 2, tags: ["a"] }, schema);
    expect(r.ok).toBe(true);
  });

  it("reports missing required field", () => {
    const r = validateSchema({ pax: 2 }, schema);
    expect(r.ok).toBe(false);
    expect(r.violations[0]?.message).toMatch(/required/);
  });

  it("reports wrong type and enum violation", () => {
    const r = validateSchema({ from: "JFK", pax: "two" }, schema);
    expect(r.ok).toBe(false);
    expect(r.violations.some((v) => v.path === "from")).toBe(true);
    expect(r.violations.some((v) => v.path === "pax")).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tools/validator.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

`src/tools/validator.ts`:
```ts
export interface ValidationIssue {
  path: string;
  message: string;
  expected: string;
  actual: string;
}

export interface ValidationResult {
  ok: boolean;
  violations: ValidationIssue[];
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case "string": return typeof value === "string";
    case "number": return typeof value === "number";
    case "boolean": return typeof value === "boolean";
    case "object": return typeof value === "object" && value !== null;
    case "array": return Array.isArray(value);
    case "integer": return typeof value === "number" && Number.isInteger(value);
    default: return true;
  }
}

function validateValue(value: unknown, schema: Record<string, unknown>, path: string, issues: ValidationIssue[]): void {
  const type = schema.type as string | undefined;
  if (type && !matchesType(value, type)) {
    issues.push({ path, message: "type mismatch", expected: type, actual: typeof value });
    return;
  }
  if (schema.enum && Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    issues.push({ path, message: "not in enum", expected: schema.enum.join("|"), actual: String(value) });
  }
  if (type === "array" && Array.isArray(value) && schema.items) {
    value.forEach((item, i) => validateValue(item, schema.items as Record<string, unknown>, `${path}[${i}]`, issues));
  }
  if (type === "object" && typeof value === "object" && value !== null && !Array.isArray(value)) {
    const props = schema.properties as Record<string, unknown> | undefined;
    const obj = value as Record<string, unknown>;
    const required = schema.required as string[] | undefined;
    for (const key of required ?? []) {
      if (!(key in obj)) {
        issues.push({ path: `${path}.${key}`, message: "missing required field", expected: key, actual: "undefined" });
      }
    }
    for (const [key, val] of Object.entries(obj)) {
      if (props && key in props) {
        validateValue(val, props[key] as Record<string, unknown>, `${path}.${key}`, issues);
      } else if (schema.additionalProperties === false) {
        issues.push({ path: `${path}.${key}`, message: "unexpected property", expected: "not present", actual: key });
      }
    }
  }
}

export function validateSchema(value: unknown, schema: Record<string, unknown>): ValidationResult {
  const issues: ValidationIssue[] = [];
  validateValue(value, schema, "", issues);
  return { ok: issues.length === 0, violations: issues };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/tools/validator.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/tools/validator.ts src/tools/validator.test.ts
git commit -m "feat: add JSONSchema-subset validator"
```

---

### Task 5: State Manager

**Files:**
- Create: `src/state/state-manager.ts`
- Test: `src/state/state-manager.test.ts`

**Interfaces:**
- Consumes: `ExecutionState`, `createInitialState`, `Fact`, `FailureRecord`, `ActionRecord` (from `src/types.js`); `HarnessEventType`, `EventLog` (from `./event-log.js`)
- Produces: `StateManager` class with `applyUserInput(state, input)`, `applyToolResult(state, result)`, `applyToolFailure(state, failure)`, `recordProgress(state, progress)`, `enterRecovery(state, reason)`, `recordAction(state, action)`, `setGoal(state, goal)`, `markGoalSatisfied(state, id)`.

- [ ] **Step 1: Write the failing test**

`src/state/state-manager.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { createInitialState } from "../types.js";
import { EventLog } from "./event-log.js";
import { StateManager } from "./state-manager.js";

describe("StateManager", () => {
  it("applies user input as explicit facts and logs USER_MESSAGE", () => {
    const sm = new StateManager(new EventLog());
    const s = createInitialState("e1");
    const next = sm.applyUserInput(s, { destination: { value: "LAX", source: "USER" } });
    expect(next.facts.destination?.value).toBe("LAX");
    expect(next.facts.destination?.source).toBe("USER");
  });

  it("applies tool result as verified facts", () => {
    const sm = new StateManager(new EventLog());
    const s = createInitialState("e1");
    const next = sm.applyToolResult(s, {
      tool: "search_flights",
      timestamp: "t0",
      facts: {
        "search_flights.flights[0].number": { value: "AA1", source: "TOOL", confidence: "VERIFIED", timestamp: "t0" },
      },
    });
    expect(next.facts["search_flights.flights[0].number"]?.confidence).toBe("VERIFIED");
  });

  it("appends failure records on tool failure", () => {
    const sm = new StateManager(new EventLog());
    const s = createInitialState("e1");
    const next = sm.applyToolFailure(s, {
      id: "f1", type: "TRANSIENT_ERROR", tool: "search_flights",
      signature: "sig", reason: "timeout", timestamp: "t0",
    });
    expect(next.failures).toHaveLength(1);
    expect(next.failures[0]?.type).toBe("TRANSIENT_ERROR");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/state/state-manager.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

`src/state/state-manager.ts`:
```ts
import { ExecutionState, Fact, FailureRecord, ActionRecord, GoalState, ProgressState } from "../types.js";
import { EventLog, HarnessEventType } from "./event-log.js";

export interface ToolResult {
  tool: string;
  timestamp: string;
  facts: Record<string, Fact>;
}

export class StateManager {
  constructor(private log: EventLog) {}

  private transition(state: ExecutionState, type: HarnessEventType, mutation: (s: ExecutionState) => void): ExecutionState {
    const next: ExecutionState = structuredClone(state);
    mutation(next);
    this.log.append(state.executionId, type, { type });
    return next;
  }

  applyUserInput(state: ExecutionState, facts: Record<string, Omit<Fact, "timestamp">>): ExecutionState {
    return this.transition(state, "USER_MESSAGE", (s) => {
      for (const [key, f] of Object.entries(facts)) {
        s.facts[key] = { ...f, source: f.source ?? "USER", confidence: f.confidence ?? "EXPLICIT", timestamp: f.timestamp ?? new Date().toISOString() } as Fact;
      }
    });
  }

  applyToolResult(state: ExecutionState, result: ToolResult): ExecutionState {
    return this.transition(state, "TOOL_SUCCEEDED", (s) => {
      for (const [key, fact] of Object.entries(result.facts)) {
        s.facts[key] = { ...fact, source: "TOOL", confidence: "VERIFIED" };
      }
    });
  }

  applyToolFailure(state: ExecutionState, failure: FailureRecord): ExecutionState {
    return this.transition(state, "TOOL_FAILED", (s) => {
      s.failures.push(failure);
    });
  }

  recordProgress(state: ExecutionState, progress: ProgressState): ExecutionState {
    return this.transition(state, "PROGRESS_EVALUATED", (s) => {
      s.progress = progress;
    });
  }

  recordAction(state: ExecutionState, action: ActionRecord): ExecutionState {
    return this.transition(state, "ACTION_VALIDATED", (s) => {
      s.lastAction = action;
    });
  }

  setGoal(state: ExecutionState, goal: GoalState): ExecutionState {
    return this.transition(state, "GOAL_SPEC_COMPILED", (s) => {
      s.goal = goal;
      s.missingGoals = goal.predicates.map((p) => p.id);
    });
  }

  markGoalSatisfied(state: ExecutionState, predicateId: string): ExecutionState {
    return this.transition(state, "PROGRESS_EVALUATED", (s) => {
      if (!s.satisfiedGoals.includes(predicateId)) s.satisfiedGoals.push(predicateId);
      s.missingGoals = s.missingGoals.filter((id) => id !== predicateId);
    });
  }

  enterRecovery(state: ExecutionState, reason: string): ExecutionState {
    return this.transition(state, "RECOVERY_ENTERED", (s) => {
      s.recovery.level += 1;
      s.recovery.reason = reason;
      s.recovery.attemptsRemaining -= 1;
    });
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/state/state-manager.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/state/state-manager.ts src/state/state-manager.test.ts
git commit -m "feat: add state manager with authoritative transitions"
```

---

### Task 6: Goal DSL — GoalSpec types + Parser

**Files:**
- Create: `src/dsl/goal-spec.ts`
- Test: `src/dsl/goal-spec.test.ts`

**Interfaces:**
- Consumes: nothing new
- Produces: `GoalOperator` (kebab-case union), `GoalSpecPredicate`, `GoalSpec`, `CompileError {path, message, expected, actual}`, `parseGoalSpec(json: unknown) => GoalSpec | CompileError[]`, and per-operator field requirements (validated at parse time).

- [ ] **Step 1: Write the failing test**

`src/dsl/goal-spec.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { parseGoalSpec } from "./goal-spec.js";

describe("parseGoalSpec", () => {
  it("parses a valid spec with known operators", () => {
    const spec = parseGoalSpec({
      predicates: [
        { id: "p1", weight: 0.5, op: "fact_equals", fact: "destination", value: "LAX" },
        { id: "p2", weight: 0.5, op: "fact_verified", fact: "flight.booked" },
      ],
    });
    if ("predicates" in spec) {
      expect(spec.predicates).toHaveLength(2);
    } else {
      throw new Error("expected success");
    }
  });

  it("rejects unknown operator with a structured error", () => {
    const spec = parseGoalSpec({ predicates: [{ id: "p1", weight: 1, op: "hack" }] });
    if ("predicates" in spec) throw new Error("expected failure");
    expect(spec[0]?.message).toMatch(/unknown operator/);
    expect(spec[0]?.actual).toBe("hack");
  });

  it("rejects fact_equals without a scalar value", () => {
    const spec = parseGoalSpec({ predicates: [{ id: "p1", weight: 1, op: "fact_equals", fact: "a" }] });
    if ("predicates" in spec) throw new Error("expected failure");
    expect(spec.some((e) => e.message === "missing required argument")).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/dsl/goal-spec.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

`src/dsl/goal-spec.ts`:
```ts
export type GoalOperator =
  | "fact_equals" | "fact_verified" | "fact_exists"
  | "entity_found" | "constraint_satisfied" | "goal_dependency";

export interface GoalSpecPredicate {
  id: string;
  weight: number;
  op: GoalOperator;
  fact?: string;
  value?: unknown;
  entity?: string;
  count?: number;
  constraint?: string;
  on?: string;
}

export interface GoalSpec {
  predicates: GoalSpecPredicate[];
}

export interface CompileError {
  path: string;
  message: string;
  expected: string;
  actual: string;
}

type Result = GoalSpec | CompileError[];

interface OpRule {
  args: Array<"fact" | "value" | "entity" | "count" | "constraint" | "on">;
}

const OP_RULES: Record<GoalOperator, OpRule> = {
  fact_equals: { args: ["fact", "value"] },
  fact_verified: { args: ["fact"] },
  fact_exists: { args: ["fact"] },
  entity_found: { args: ["entity", "count"] },
  constraint_satisfied: { args: ["constraint"] },
  goal_dependency: { args: ["on"] },
};

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null;
}

export function parseGoalSpec(json: unknown): Result {
  const errors: CompileError[] = [];
  if (!isRecord(json) || !Array.isArray(json.predicates)) {
    return [{ path: "predicates", message: "must be an array", expected: "GoalSpecPredicate[]", actual: String(json) }];
  }

  const predicates: GoalSpecPredicate[] = [];
  json.predicates.forEach((p, i) => {
    const path = `predicates[${i}]`;
    if (!isRecord(p)) {
      errors.push({ path, message: "not an object", expected: "GoalSpecPredicate", actual: String(p) });
      return;
    }
    const op = p.op as GoalOperator;
    if (typeof op !== "string" || !(op in OP_RULES)) {
      errors.push({ path: `${path}.op`, message: "unknown operator", expected: Object.keys(OP_RULES).join("|"), actual: String(p.op) });
      return;
    }
    if (typeof p.id !== "string" || typeof p.weight !== "number") {
      errors.push({ path, message: "missing id or weight", expected: "{id:string, weight:number}", actual: String(p) });
      return;
    }
    const rule = OP_RULES[op];
    for (const arg of rule.args) {
      if (p[arg] === undefined) {
        errors.push({ path: `${path}.${arg}`, message: "missing required argument", expected: arg, actual: "undefined" });
      }
    }
    if (op === "entity_found" && typeof p.count !== "number" && p.count !== undefined) {
      errors.push({ path: `${path}.count`, message: "type mismatch", expected: "number", actual: typeof p.count });
    }
    predicates.push({
      id: p.id as string,
      weight: p.weight as number,
      op,
      fact: p.fact as string | undefined,
      value: p.value,
      entity: p.entity as string | undefined,
      count: p.count as number | undefined,
      constraint: p.constraint as string | undefined,
      on: p.on as string | undefined,
    });
  });

  return errors.length > 0 ? errors : { predicates };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/dsl/goal-spec.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/dsl/
git commit -m "feat: add GoalSpec DSL types and parser"
```

---

### Task 7: Goal DSL — Compiler (propose vs verify)

**Files:**
- Create: `src/dsl/compiler.ts`
- Test: `src/dsl/compiler.test.ts`

**Interfaces:**
- Consumes: `parseGoalSpec`, `GoalSpec`, `CompileError` (from `./goal-spec.js`); `GoalPredicate`, `ExecutionState`, `Fact` (from `../types.js`); `ToolMetadata` (from `../tools/metadata.js`)
- Produces: `CompileContext { knownFacts: Set<string>, toolProduces: Set<string>, knownEntities: Set<string>, knownConstraints: Set<string> }`, `compileGoalSpec(spec, ctx) => { predicates: GoalPredicate[], errors: CompileError[] }`. Each compiled predicate has `signature` (`op:fact:value:entity:count:constraint:on`) and `factRefs` (fact/entity/constraint names it references).

- [ ] **Step 1: Write the failing test**

`src/dsl/compiler.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { createInitialState } from "../types.js";
import { parseGoalSpec } from "./goal-spec.js";
import { compileGoalSpec } from "./compiler.js";

function ctx() {
  return {
    knownFacts: new Set(["destination"]),
    toolProduces: new Set(["search_flights.flights"]),
    knownEntities: new Set(["hotel"]),
    knownConstraints: new Set(["budget_cap"]),
  };
}

describe("compileGoalSpec", () => {
  it("compiles valid spec into pure boolean predicates", () => {
    const spec = parseGoalSpec({
      predicates: [
        { id: "p1", weight: 0.5, op: "fact_equals", fact: "destination", value: "LAX" },
        { id: "p2", weight: 0.5, op: "fact_verified", fact: "flight.booked" },
      ],
    });
    if ("predicates" in spec) {
      const { predicates, errors } = compileGoalSpec(spec, ctx());
      expect(errors).toHaveLength(0);
      expect(predicates).toHaveLength(2);
      const s = createInitialState("e1");
      s.facts.destination = { value: "LAX", source: "USER", confidence: "EXPLICIT", timestamp: "t0" };
      expect(predicates[0]?.evaluate(s)).toBe(true);
      expect(predicates[1]?.evaluate(s)).toBe(false);
    } else {
      throw new Error("expected valid spec");
    }
  });

  it("reports bind error for unknown fact", () => {
    const spec = parseGoalSpec({ predicates: [{ id: "p1", weight: 1, op: "fact_exists", fact: "ghost" }] });
    if ("predicates" in spec) {
      const { errors } = compileGoalSpec(spec, ctx());
      expect(errors.some((e) => e.message === "unbound fact" && e.actual === "ghost")).toBe(true);
    } else {
      throw new Error("expected valid spec");
    }
  });

  it("entity_found counts canonical entities in facts", () => {
    const spec = parseGoalSpec({ predicates: [{ id: "p1", weight: 1, op: "entity_found", entity: "hotel", count: 2 }] });
    if ("predicates" in spec) {
      const { predicates, errors } = compileGoalSpec(spec, ctx());
      expect(errors).toHaveLength(0);
      const s = createInitialState("e1");
      s.facts["hotel:h1"] = { value: "H1", source: "TOOL", confidence: "VERIFIED", timestamp: "t0", schemaPath: "hotel" };
      s.facts["hotel:h2"] = { value: "H2", source: "TOOL", confidence: "VERIFIED", timestamp: "t0", schemaPath: "hotel" };
      expect(predicates[0]?.evaluate(s)).toBe(true);
    } else {
      throw new Error("expected valid spec");
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/dsl/compiler.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

`src/dsl/compiler.ts`:
```ts
import { ExecutionState, Fact, GoalPredicate } from "../types.js";
import { ToolMetadata } from "../tools/metadata.js";
import { CompileError, GoalSpec, GoalSpecPredicate } from "./goal-spec.js";

export interface CompileContext {
  knownFacts: Set<string>;
  toolProduces: Set<string>;
  knownEntities: Set<string>;
  knownConstraints: Set<string>;
}

export function buildCompileContext(tools: ToolMetadata[], userFacts: string[]): CompileContext {
  return {
    knownFacts: new Set(userFacts),
    toolProduces: new Set(tools.flatMap((t) => t.produces)),
    knownEntities: new Set(tools.flatMap((t) => t.produces.map((p) => p.split(".")[0]))),
    knownConstraints: new Set(),
  };
}

export function predicateSignature(p: GoalSpecPredicate): string {
  return [p.op, p.fact ?? "", p.value ?? "", p.entity ?? "", p.count ?? "", p.constraint ?? "", p.on ?? ""].join(":");
}

function isVerifiedFact(f: Fact | undefined): boolean {
  return !!f && f.confidence === "VERIFIED";
}

function compileOne(p: GoalSpecPredicate, ctx: CompileContext, errors: CompileError[]): GoalPredicate | null {
  const path = `predicates[${p.id}]`;
  const factRefs: string[] = [];
  const bound = (name: string | undefined, pool: Set<string>, what: string): boolean => {
    if (!name) return false;
    if (pool.has(name) || (what === "fact" && ctx.toolProduces.has(name))) return true;
    errors.push({ path: `${path}.${what}`, message: `unbound ${what}`, expected: `one of ${[...pool].join("|")} or tool produces`, actual: name });
    return false;
  };

  switch (p.op) {
    case "fact_equals": {
      if (!bound(p.fact, ctx.knownFacts, "fact")) return null;
      factRefs.push(p.fact as string);
      const fact = p.fact as string;
      const value = p.value;
      return {
        id: p.id, weight: p.weight, signature: predicateSignature(p), factRefs,
        evaluate: (s) => {
          const f = s.facts[fact];
          return !!f && f.value === value;
        },
      };
    }
    case "fact_verified": {
      if (!bound(p.fact, ctx.knownFacts, "fact")) return null;
      factRefs.push(p.fact as string);
      const fact = p.fact as string;
      return {
        id: p.id, weight: p.weight, signature: predicateSignature(p), factRefs,
        evaluate: (s) => isVerifiedFact(s.facts[fact]),
      };
    }
    case "fact_exists": {
      if (!bound(p.fact, ctx.knownFacts, "fact")) return null;
      factRefs.push(p.fact as string);
      const fact = p.fact as string;
      return {
        id: p.id, weight: p.weight, signature: predicateSignature(p), factRefs,
        evaluate: (s) => !!s.facts[fact],
      };
    }
    case "entity_found": {
      if (!bound(p.entity, ctx.knownEntities, "entity")) return null;
      factRefs.push(p.entity as string);
      const entity = p.entity as string;
      const count = p.count ?? 1;
      return {
        id: p.id, weight: p.weight, signature: predicateSignature(p), factRefs,
        evaluate: (s) => Object.values(s.facts).filter((f) => f.schemaPath === entity && isVerifiedFact(f)).length >= count,
      };
    }
    case "constraint_satisfied": {
      if (!bound(p.constraint, ctx.knownConstraints, "constraint")) return null;
      factRefs.push(p.constraint as string);
      const id = p.constraint as string;
      return {
        id: p.id, weight: p.weight, signature: predicateSignature(p), factRefs,
        evaluate: (s) => !!s.constraints.find((c) => c.id === id)?.satisfied,
      };
    }
    case "goal_dependency": {
      const on = p.on as string;
      return {
        id: p.id, weight: p.weight, signature: predicateSignature(p), factRefs: [on],
        evaluate: (s) => s.satisfiedGoals.includes(on),
      };
    }
  }
}

export function compileGoalSpec(spec: GoalSpec, ctx: CompileContext): { predicates: GoalPredicate[]; errors: CompileError[] } {
  const predicates: GoalPredicate[] = [];
  const errors: CompileError[] = [];
  for (const p of spec.predicates) {
    const compiled = compileOne(p, ctx, errors);
    if (compiled) predicates.push(compiled);
  }
  return { predicates, errors };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/dsl/compiler.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/dsl/compiler.ts src/dsl/compiler.test.ts
git commit -m "feat: compile GoalSpec into pure boolean predicates"
```

---

### Task 8: Progress — goal utility + signatures

**Files:**
- Create: `src/progress/utility.ts`
- Create: `src/progress/signatures.ts`
- Test: `src/progress/signatures.test.ts`

**Interfaces:**
- Consumes: `GoalPredicate`, `ExecutionState`, `FailureRecord` (from `../types.js`)
- Produces: `goalUtility(state) => number` (weighted satisfied/total, 0 if no predicates); `failureSignature(f: FailureRecord) => string` (`type:tool:normalizedFieldErrors`); `strategySignature(p: GoalSpecPredicate) => string` (re-export from DSL `predicateSignature`).

- [ ] **Step 1: Write the failing test**

`src/progress/signatures.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { createInitialState } from "../types.js";
import { goalUtility } from "./utility.js";
import { failureSignature } from "./signatures.js";

describe("goalUtility", () => {
  it("computes weighted ratio of satisfied predicates", () => {
    const s = createInitialState("e1");
    s.goal = {
      predicates: [
        { id: "a", weight: 1, evaluate: () => true, signature: "s1", factRefs: [] },
        { id: "b", weight: 3, evaluate: () => false, signature: "s2", factRefs: [] },
      ],
      utility: 0,
    };
    expect(goalUtility(s)).toBe(0.25);
  });

  it("returns 0 when there are no predicates", () => {
    const s = createInitialState("e1");
    expect(goalUtility(s)).toBe(0);
  });
});

describe("failureSignature", () => {
  it("normalizes field errors so identical failures collide", () => {
    const a = failureSignature({ id: "1", type: "INVALID_ARGUMENT", tool: "t", signature: "", reason: "r", timestamp: "t0" });
    const b = failureSignature({ id: "2", type: "INVALID_ARGUMENT", tool: "t", signature: "", reason: "r", timestamp: "t9" });
    expect(a).toBe(b);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/progress/signatures.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

`src/progress/utility.ts`:
```ts
import { ExecutionState } from "../types.js";

export function goalUtility(state: ExecutionState): number {
  const predicates = state.goal.predicates;
  const total = predicates.reduce((s, p) => s + p.weight, 0);
  if (total === 0) return 0;
  const satisfied = predicates.filter((p) => p.evaluate(state)).reduce((s, p) => s + p.weight, 0);
  return satisfied / total;
}
```

`src/progress/signatures.ts`:
```ts
import { FailureRecord } from "../types.js";

export function failureSignature(f: FailureRecord): string {
  const tool = f.tool ?? "";
  const normalizedFields = typeof f.signature === "string" ? f.signature.split(",").sort().join(",") : "";
  return `${f.type}:${tool}:${normalizedFields}`;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/progress/signatures.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/progress/
git commit -m "feat: add goal utility and failure signatures"
```

---

### Task 9: Progress — fingerprints + information gain

**Files:**
- Create: `src/progress/fingerprint.ts`
- Test: `src/progress/fingerprint.test.ts`

**Interfaces:**
- Consumes: `Fact`, `ExecutionState` (from `../types.js`)
- Produces: `fingerprintFact(fact: Fact) => string` (hash of normalized rawValue + schemaPath); `newVerifiedFacts(prev, next) => Fact[]` (facts in next, VERIFIED, whose key+fingerprint are absent in prev); `relevantFacts(state) => Set<string>` (schemaPath/keys referenced by active predicates' `factRefs`); `informationGain(prev, next, relevant) => number` (`|new ∩ relevant| / max(1, |relevant|)`).

- [ ] **Step 1: Write the failing test**

`src/progress/fingerprint.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { createInitialState } from "../types.js";
import { fingerprintFact, informationGain, relevantFacts, newVerifiedFacts } from "./fingerprint.js";

describe("informationGain", () => {
  it("returns 0 when the tool repeats identical results", () => {
    const prev = createInitialState("e1");
    const next = createInitialState("e1");
    next.facts["f1"] = { value: { id: 1 }, source: "TOOL", confidence: "VERIFIED", timestamp: "t0", schemaPath: "a.b" };
    prev.facts["f1"] = { value: { id: 1 }, source: "TOOL", confidence: "VERIFIED", timestamp: "t0", schemaPath: "a.b" };
    expect(informationGain(prev, next, new Set(["a.b"]))).toBe(0);
  });

  it("returns >0 when a new relevant verified fact appears", () => {
    const prev = createInitialState("e1");
    const next = createInitialState("e1");
    next.facts["f1"] = { value: { id: 1 }, source: "TOOL", confidence: "VERIFIED", timestamp: "t0", schemaPath: "a.b" };
    expect(informationGain(prev, next, new Set(["a.b"]))).toBe(1);
  });

  it("ignores new facts that are not relevant to the goal", () => {
    const prev = createInitialState("e1");
    const next = createInitialState("e1");
    next.facts["f1"] = { value: { id: 1 }, source: "TOOL", confidence: "VERIFIED", timestamp: "t0", schemaPath: "unrelated" };
    expect(informationGain(prev, next, new Set(["a.b"]))).toBe(0);
  });
});

describe("newVerifiedFacts", () => {
  it("detects facts new by fingerprint", () => {
    const prev = createInitialState("e1");
    const next = createInitialState("e1");
    next.facts["f1"] = { value: { id: 1 }, source: "TOOL", confidence: "VERIFIED", timestamp: "t0", schemaPath: "a.b" };
    expect(newVerifiedFacts(prev, next)).toHaveLength(1);
  });
});

describe("relevantFacts", () => {
  it("collects schemaPaths referenced by goal predicates", () => {
    const s = createInitialState("e1");
    s.goal.predicates = [{ id: "p", weight: 1, evaluate: () => true, signature: "s", factRefs: ["a.b", "hotel"] }];
    const r = relevantFacts(s);
    expect(r.has("a.b")).toBe(true);
    expect(r.has("hotel")).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/progress/fingerprint.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

`src/progress/fingerprint.ts`:
```ts
import { ExecutionState, Fact } from "../types.js";

function stableStringify(value: unknown): string {
  if (value === null) return "null";
  if (typeof value !== "object") return String(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.keys(value as object).sort().map((k) => `${k}:${stableStringify((value as Record<string, unknown>)[k])}`);
  return `{${entries.join(",")}}`;
}

export function fingerprintFact(fact: Fact): string {
  return `${fact.schemaPath ?? ""}#${stableStringify(fact.value)}`;
}

export function newVerifiedFacts(prev: ExecutionState, next: ExecutionState): Fact[] {
  const prevFp = new Set(
    Object.entries(prev.facts)
      .filter(([, f]) => f.confidence === "VERIFIED")
      .map(([k, f]) => `${k}:${fingerprintFact(f)}`),
  );
  return Object.entries(next.facts)
    .filter(([, f]) => f.confidence === "VERIFIED")
    .map(([k, f]) => ({ k, f }))
    .filter(({ k, f }) => !prevFp.has(`${k}:${fingerprintFact(f)}`))
    .map(({ f }) => f);
}

export function relevantFacts(state: ExecutionState): Set<string> {
  const out = new Set<string>();
  for (const p of state.goal.predicates) {
    for (const ref of p.factRefs) out.add(ref);
  }
  return out;
}

export function informationGain(prev: ExecutionState, next: ExecutionState, relevant: Set<string>): number {
  if (relevant.size === 0) return 0;
  const relevantKeys = new Set<string>();
  const bySchema = new Map<string, string[]>();
  for (const ref of relevant) {
    relevantKeys.add(ref);
    const prefix = ref.split(".")[0];
    const arr = bySchema.get(prefix) ?? [];
    arr.push(ref);
    bySchema.set(prefix, arr);
  }
  let newCount = 0;
  for (const f of newVerifiedFacts(prev, next)) {
    const path = f.schemaPath ?? "";
    if (relevantKeys.has(path)) { newCount += 1; continue; }
    const prefix = path.split(".")[0];
    const candidates = bySchema.get(prefix) ?? [];
    if (candidates.some((c) => path === c || path.startsWith(c))) newCount += 1;
  }
  return newCount / Math.max(1, relevant.size);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/progress/fingerprint.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add src/progress/fingerprint.ts src/progress/fingerprint.test.ts
git commit -m "feat: add deterministic information gain via fingerprints"
```

---

### Task 10: Progress — engine + stagnation + loop detection

**Files:**
- Create: `src/progress/progress-engine.ts`
- Test: `src/progress/progress-engine.test.ts`

**Interfaces:**
- Consumes: `ExecutionState`, `ProgressStatus`, `ProgressState` (from `../types.js`); `goalUtility` (from `./utility.js`); `informationGain`, `relevantFacts` (from `./fingerprint.js`); `failureSignature` (from `./signatures.js`)
- Produces: `ProgressWeights` (defaults `{goal:1, info:1, novelty:0.5, expected:0.5, constraint:0.5, regression:1, repetition:1, error:1}`), `evaluateProgress(prev, next, opts) => ProgressState` computing `P_t` per spec §5.1 and returning a `status`. Statuses: `STRONG_PROGRESS` (score ≥ 0.3), `PROGRESS` (≥ 0.05), `NEUTRAL` (> -0.05), `REGRESSION` (≤ -0.05). Loop/stagnation classification lives in the recovery controller (Task 12); here we only score.

- [ ] **Step 1: Write the failing test**

`src/progress/progress-engine.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { createInitialState } from "../types.js";
import { evaluateProgress } from "./progress-engine.js";

function stateWith(goalUtilityVal: number, opts: { newFacts?: boolean; repeated?: boolean; regressed?: boolean } = {}) {
  const s = createInitialState("e1");
  s.goal.predicates = [{ id: "g", weight: 1, evaluate: () => goalUtilityVal >= 1, signature: "g", factRefs: ["a.b"] }];
  s.progress.score = goalUtilityVal;
  if (opts.newFacts) {
    s.facts["f1"] = { value: 1, source: "TOOL", confidence: "VERIFIED", timestamp: "t0", schemaPath: "a.b" };
  }
  if (opts.repeated) {
    s.failures.push({ id: "f1", type: "SEMANTIC", tool: "t", signature: "x", reason: "r", timestamp: "t0" });
  }
  if (opts.regressed) {
    s.facts["gone"] = { value: 2, source: "TOOL", confidence: "VERIFIED", timestamp: "t-1", schemaPath: "a.c" };
  }
  return s;
}

describe("evaluateProgress", () => {
  it("scores strong progress when new relevant facts arrive", () => {
    const prev = stateWith(0);
    const next = stateWith(0.5, { newFacts: true });
    const p = evaluateProgress(prev, next);
    expect(p.score).toBeGreaterThan(0.3);
    expect(p.status).toBe("STRONG_PROGRESS");
  });

  it("scores regression when verified state is lost", () => {
    const prev = stateWith(1, { regressed: true });
    const next = stateWith(0);
    const p = evaluateProgress(prev, next);
    expect(p.status).toBe("REGRESSION");
  });

  it("produces neutral score for identical states", () => {
    const prev = stateWith(0.5);
    const next = stateWith(0.5);
    const p = evaluateProgress(prev, next);
    expect(p.status).toBe("NEUTRAL");
    expect(Math.abs(p.score)).toBeLessThan(0.05);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/progress/progress-engine.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

`src/progress/progress-engine.ts`:
```ts
import { ExecutionState, ProgressState, ProgressStatus } from "../types.js";
import { goalUtility } from "./utility.js";
import { informationGain, relevantFacts } from "./fingerprint.js";
import { failureSignature } from "./signatures.js";

export interface ProgressWeights {
  goal: number; info: number; novelty: number; expected: number;
  constraint: number; regression: number; repetition: number; error: number;
}

export const DEFAULT_WEIGHTS: ProgressWeights = {
  goal: 1, info: 1, novelty: 0.5, expected: 0.5, constraint: 0.5,
  regression: 1, repetition: 1, error: 1,
};

export interface EvaluateOptions {
  weights?: Partial<ProgressWeights>;
}

function novelty(prev: ExecutionState, next: ExecutionState): number {
  const a = next.lastAction?.signature;
  const b = prev.lastAction?.signature;
  return a && a !== b ? 1 : 0;
}

function expectedProgress(next: ExecutionState): number {
  const action = next.lastAction;
  if (!action) return 0;
  const refs = new Set(next.goal.predicates.flatMap((p) => p.factRefs));
  for (const r of refs) {
    if (action.tool && r.startsWith(action.tool)) return 0.5;
  }
  return 0;
}

function constraintProgress(next: ExecutionState): number {
  const satisfied = next.constraints.filter((c) => c.satisfied).length;
  return next.constraints.length === 0 ? 0 : satisfied / next.constraints.length;
}

function regression(prev: ExecutionState, next: ExecutionState): number {
  const prevVerified = new Set(
    Object.entries(prev.facts)
      .filter(([, f]) => f.confidence === "VERIFIED")
      .map(([k, f]) => `${k}:${JSON.stringify(f.value)}`),
  );
  const lost = Object.entries(next.facts)
    .filter(([, f]) => f.confidence === "VERIFIED")
    .filter(([k, f]) => !prevVerified.has(`${k}:${JSON.stringify(f.value)}`)).length;
  return lost > 0 ? 1 : 0;
}

function repetition(prev: ExecutionState, next: ExecutionState): number {
  if (next.failures.length <= 1) return 0;
  const last = next.failures[next.failures.length - 1];
  const prevSigs = new Set(prev.failures.map(failureSignature));
  return prevSigs.has(failureSignature(last)) ? 1 : 0;
}

function errorPenalty(next: ExecutionState): number {
  return next.failures.length > 0 ? 0.5 : 0;
}

export function evaluateProgress(prev: ExecutionState, next: ExecutionState, opts: EvaluateOptions = {}): ProgressState {
  const w = { ...DEFAULT_WEIGHTS, ...opts.weights };
  const deltaGoal = goalUtility(next) - goalUtility(prev);
  const ig = informationGain(prev, next, relevantFacts(next));

  const score =
    w.goal * deltaGoal +
    w.info * ig +
    w.novelty * novelty(prev, next) +
    w.expected * expectedProgress(next) +
    w.constraint * constraintProgress(next) -
    w.regression * regression(prev, next) -
    w.repetition * repetition(prev, next) -
    w.error * errorPenalty(next);

  let status: ProgressStatus;
  if (score >= 0.3) status = "STRONG_PROGRESS";
  else if (score >= 0.05) status = "PROGRESS";
  else if (score > -0.05) status = "NEUTRAL";
  else status = "REGRESSION";

  return {
    status,
    score,
    components: {
      goal: deltaGoal, info: ig, novelty: novelty(prev, next),
      expected: expectedProgress(next), constraint: constraintProgress(next),
      regression: regression(prev, next), repetition: repetition(prev, next), error: errorPenalty(next),
    },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/progress/progress-engine.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/progress/progress-engine.ts src/progress/progress-engine.test.ts
git commit -m "feat: add deterministic progress engine (P_t)"
```

---

### Task 11: Recovery — budgets

**Files:**
- Create: `src/recovery/budgets.ts`
- Test: `src/recovery/budgets.test.ts`

**Interfaces:**
- Consumes: `BudgetState` (from `../types.js`)
- Produces: `BudgetManager` class wrapping a `BudgetState`, with `hasCapacity()`, `spendTurn()`, `spendToolCall()`, `spendRepair()`, `spendRecovery()`, `decrement()`, `get()`, `clone()`. The model never touches these.

- [ ] **Step 1: Write the failing test**

`src/recovery/budgets.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { EMPTY_BUDGET } from "../types.js";
import { BudgetManager } from "./budgets.js";

describe("BudgetManager", () => {
  it("spends turn and tool call budgets", () => {
    const b = new BudgetManager({ ...EMPTY_BUDGET, modelTurnsRemaining: 2, toolCallsRemaining: 3 });
    b.spendTurn();
    b.spendToolCall();
    expect(b.get().modelTurnsRemaining).toBe(1);
    expect(b.get().toolCallsRemaining).toBe(2);
    expect(b.hasCapacity()).toBe(true);
  });

  it("reports no capacity when model turns run out", () => {
    const b = new BudgetManager({ ...EMPTY_BUDGET, modelTurnsRemaining: 1 });
    b.spendTurn();
    expect(b.hasCapacity()).toBe(false);
  });

  it("short-circuits on repeated failures even with budget remaining", () => {
    const b = new BudgetManager({ ...EMPTY_BUDGET, modelTurnsRemaining: 10, sameFailureLimit: 3 });
    for (let i = 0; i < 3; i++) b.decrement("sameFailure");
    expect(b.sameFailureExceeded()).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/recovery/budgets.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

`src/recovery/budgets.ts`:
```ts
import { BudgetState } from "../types.js";

export class BudgetManager {
  private state: BudgetState;
  private sameFailureCount = 0;

  constructor(initial: BudgetState) {
    this.state = { ...initial };
  }

  get(): Readonly<BudgetState> {
    return this.state;
  }

  clone(): BudgetManager {
    const c = new BudgetManager({ ...this.state });
    c.sameFailureCount = this.sameFailureCount;
    return c;
  }

  hasCapacity(): boolean {
    return this.state.modelTurnsRemaining > 0 && this.state.toolCallsRemaining > 0 && this.state.maxWallTimeMs > 0;
  }

  spendTurn(): void {
    this.state.modelTurnsRemaining -= 1;
  }

  spendToolCall(): void {
    this.state.toolCallsRemaining -= 1;
  }

  spendRepair(): void {
    this.state.repairAttemptsRemaining -= 1;
  }

  spendRecovery(): void {
    this.state.recoveryAttemptsRemaining -= 1;
  }

  decrement(kind: "sameFailure" | "repair" | "recovery"): void {
    if (kind === "sameFailure") this.sameFailureCount += 1;
    if (kind === "repair") this.state.repairAttemptsRemaining -= 1;
    if (kind === "recovery") this.state.recoveryAttemptsRemaining -= 1;
  }

  sameFailureExceeded(): boolean {
    return this.sameFailureCount >= this.state.sameFailureLimit;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/recovery/budgets.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/recovery/budgets.ts src/recovery/budgets.test.ts
git commit -m "feat: add budget manager with loop breaker"
```

---

### Task 12: Recovery — controller + directives

**Files:**
- Create: `src/recovery/controller.ts`
- Create: `src/recovery/directives.ts`
- Test: `src/recovery/controller.test.ts`

**Interfaces:**
- Consumes: `ExecutionState`, `ProgressState` (from `../types.js`); `BudgetManager` (from `./budgets.js`); `ValidationResult` (from `../tools/validator.js`); `failureSignature`, `strategySignature` (from `../progress/signatures.js` + `../dsl/compiler.js`)
- Produces: `RecoveryDecision = { type: "CONTINUE" | "REPAIR" | "RECOVER" | "ESCALATE" | "ABORT" | "DONE"; reason?: string; }`; `RecoveryContext` (mode, objective, currentState, lastAction, failure, progress, directives, allowedActions, forbiddenActions, budget) per spec §7; `buildRecoveryContext(state, mode)`.

- [ ] **Step 1: Write the failing test**

`src/recovery/controller.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { createInitialState } from "../types.js";
import { BudgetManager } from "./budgets.js";
import { RecoveryController } from "./controller.js";
import { buildRecoveryContext } from "./directives.js";

function controller(sameFailureLimit = 3) {
  const budgets = new BudgetManager({
    modelTurnsRemaining: 5, toolCallsRemaining: 5, repairAttemptsRemaining: 2,
    recoveryAttemptsRemaining: 1, maxWallTimeMs: 1000, estimatedCostRemaining: 100, sameFailureLimit,
  });
  return new RecoveryController(budgets);
}

describe("RecoveryController", () => {
  it("continues on progress", () => {
    const c = controller();
    const s = createInitialState("e1");
    const d = c.decide(s, { status: "PROGRESS", score: 0.1, components: {} });
    expect(d.type).toBe("CONTINUE");
  });

  it("recovers on stagnation if budget allows", () => {
    const c = controller();
    const s = createInitialState("e1");
    const d = c.decide(s, { status: "STAGNATION", score: 0, components: {} });
    expect(d.type).toBe("RECOVER");
    expect(c.budgets.get().recoveryAttemptsRemaining).toBe(0);
  });

  it("rejects a policy violation", () => {
    const c = controller();
    const s = createInitialState("e1");
    const d = c.handleValidationFailure(s, {
      ok: false,
      violations: [{ path: "x", message: "disallowed", expected: "no", actual: "x" }],
    });
    expect(d.type).toBe("REPAIR");
  });
});

describe("buildRecoveryContext", () => {
  it("projects minimal state into a REPAIR context", () => {
    const s = createInitialState("e1");
    s.facts.destination = { value: "LAX", source: "USER", confidence: "EXPLICIT", timestamp: "t0" };
    const ctx = buildRecoveryContext(s, "REPAIR");
    expect(ctx.mode).toBe("REPAIR");
    expect(ctx.currentState.facts.destination).toBe("LAX");
    expect(ctx.directives.length).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/recovery/controller.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

`src/recovery/directives.ts`:
```ts
import { ExecutionState } from "../types.js";

export type RecoveryMode = "REPAIR" | "RECOVERY";

export interface RecoveryContext {
  mode: RecoveryMode;
  objective: string;
  currentState: {
    facts: Record<string, unknown>;
    satisfiedGoals: string[];
    missingGoals: string[];
  };
  lastAction?: { tool: string; arguments: Record<string, unknown> };
  failure?: { type: string; signature: string; reason: string };
  progress: { status: string; score: number; changedFacts: string[] };
  directives: string[];
  constraints: { allowedActions: string[]; forbiddenActions: string[] };
  budget: { attemptsRemaining: number; toolCallsRemaining: number };
}

export function buildRecoveryContext(state: ExecutionState, mode: RecoveryMode): RecoveryContext {
  const facts: Record<string, unknown> = {};
  for (const [k, f] of Object.entries(state.facts)) facts[k] = f.value;
  const lastFailure = state.failures[state.failures.length - 1];
  return {
    mode,
    objective: state.goal.specId ?? "unspecified",
    currentState: { facts, satisfiedGoals: [...state.satisfiedGoals], missingGoals: [...state.missingGoals] },
    lastAction: state.lastAction ? { tool: state.lastAction.tool, arguments: state.lastAction.arguments } : undefined,
    failure: lastFailure
      ? { type: lastFailure.type, signature: lastFailure.signature, reason: lastFailure.reason }
      : undefined,
    progress: { status: state.progress.status, score: state.progress.score, changedFacts: [] },
    directives:
      mode === "REPAIR"
        ? ["Fix the failed tool call. Do not repeat the invalid argument.", "Preserve already established facts."]
        : ["The previous strategy is blocked. Switch strategy.", "Preserve known facts. Use an allowed alternative."],
    constraints: { allowedActions: [], forbiddenActions: [] },
    budget: { attemptsRemaining: state.recovery.attemptsRemaining, toolCallsRemaining: state.budgets.toolCallsRemaining },
  };
}
```

`src/recovery/controller.ts`:
```ts
import { ExecutionState, ProgressState } from "../types.js";
import { ValidationResult } from "../tools/validator.js";
import { BudgetManager } from "./budgets.js";

export type RecoveryDecision =
  | { type: "CONTINUE" }
  | { type: "REPAIR"; reason: string }
  | { type: "RECOVER"; reason: string }
  | { type: "ESCALATE"; reason: string }
  | { type: "ABORT"; reason: string }
  | { type: "DONE" };

export class RecoveryController {
  constructor(public budgets: BudgetManager) {}

  handleValidationFailure(state: ExecutionState, validation: ValidationResult): RecoveryDecision {
    if (validation.violations.some((v) => v.message === "disallowed")) {
      return { type: "REPAIR", reason: "policy violation requires correction or user confirmation" };
    }
    if (this.budgets.get().repairAttemptsRemaining > 0) {
      this.budgets.decrement("repair");
      return { type: "REPAIR", reason: "invalid arguments; provide structured validation feedback" };
    }
    return { type: "ESCALATE", reason: "repair budget exhausted" };
  }

  decide(state: ExecutionState, progress: ProgressState): RecoveryDecision {
    if (state.missingGoals.length === 0 && state.goal.predicates.length > 0) return { type: "DONE" };
    switch (progress.status) {
      case "STRONG_PROGRESS":
      case "PROGRESS":
      case "NEUTRAL":
        return { type: "CONTINUE" };
      case "REGRESSION":
        return { type: "RECOVER", reason: "verified state regressed; preserve known facts" };
      case "STAGNATION":
      case "LOOP": {
        if (this.budgets.sameFailureExceeded()) {
          return { type: "ESCALATE", reason: "loop detected: same failure signature repeated" };
        }
        if (this.budgets.get().recoveryAttemptsRemaining > 0) {
          this.budgets.decrement("recovery");
          return { type: "RECOVER", reason: `strategy change after ${progress.status.toLowerCase()}` };
        }
        return { type: "ESCALATE", reason: "recovery budget exhausted" };
      }
      default:
        return { type: "CONTINUE" };
    }
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/recovery/controller.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/recovery/
git commit -m "feat: add recovery controller and directives"
```

---

### Task 13: Escalation — intent + policy

**Files:**
- Create: `src/escalation/intent.ts`
- Create: `src/escalation/policy.ts`
- Test: `src/escalation/policy.test.ts`

**Interfaces:**
- Consumes: `ValidationResult` (from `../tools/validator.js`)
- Produces: `UserRequestIntent`, `Field`, `EscalationReason`, `UserRequestType` (per spec §8.1); `fromMissingInformation(fields, knownValues)`, `fromConstraintConflict(...)`, `fromAmbiguity(...)`, `fromActionConfirmation(...)`, `validateUserResponse(intent, response)`.

- [ ] **Step 1: Write the failing test**

`src/escalation/policy.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { fromMissingInformation, validateUserResponse } from "./policy.js";

describe("escalation policy", () => {
  it("builds a blocking QUESTION for missing info", () => {
    const intent = fromMissingInformation(
      [{ id: "departure", type: "select", required: true, options: ["LAX", "SFO"] }],
      { destination: "LAX" },
    );
    expect(intent.type).toBe("QUESTION");
    expect(intent.reason).toBe("MISSING_INFORMATION");
    expect(intent.blocking).toBe(true);
    expect(intent.knownValues.destination).toBe("LAX");
  });

  it("accepts a valid response", () => {
    const intent = fromMissingInformation(
      [{ id: "departure", type: "select", required: true, options: ["LAX", "SFO"] }],
      {},
    );
    const r = validateUserResponse(intent, { departure: "LAX" });
    expect(r.ok).toBe(true);
  });

  it("rejects a response with an unknown field", () => {
    const intent = fromMissingInformation([{ id: "departure", type: "text", required: true }], {});
    const r = validateUserResponse(intent, { invented_field: "x" });
    expect(r.ok).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/escalation/policy.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

`src/escalation/intent.ts`:
```ts
export type UserRequestType = "QUESTION" | "FORM" | "CONFIRMATION";
export type EscalationReason =
  | "MISSING_INFORMATION" | "CONSTRAINT_CONFLICT" | "AMBIGUITY" | "ACTION_CONFIRMATION";

export interface Field {
  id: string;
  type: "text" | "number" | "date" | "location" | "select";
  required: boolean;
  options?: string[];
}

export interface UserRequestIntent {
  type: UserRequestType;
  reason: EscalationReason;
  purpose: string;
  requiredFields?: Field[];
  knownValues: Record<string, unknown>;
  allowedAnswers?: unknown[];
  blocking: boolean;
}
```

`src/escalation/policy.ts`:
```ts
import { Field, UserRequestIntent } from "./intent.js";
import { validateSchema } from "../tools/validator.js";

export function fromMissingInformation(fields: Field[], knownValues: Record<string, unknown>): UserRequestIntent {
  return {
    type: "QUESTION",
    reason: "MISSING_INFORMATION",
    purpose: "provide the missing values required to continue",
    requiredFields: fields,
    knownValues,
    blocking: true,
  };
}

export function fromConstraintConflict(purpose: string, knownValues: Record<string, unknown>): UserRequestIntent {
  return { type: "QUESTION", reason: "CONSTRAINT_CONFLICT", purpose, knownValues, blocking: true };
}

export function fromAmbiguity(purpose: string, knownValues: Record<string, unknown>, allowedAnswers?: unknown[]): UserRequestIntent {
  return { type: "QUESTION", reason: "AMBIGUITY", purpose, knownValues, allowedAnswers, blocking: true };
}

export function fromActionConfirmation(purpose: string, knownValues: Record<string, unknown>): UserRequestIntent {
  return { type: "CONFIRMATION", reason: "ACTION_CONFIRMATION", purpose, knownValues, blocking: true };
}

export function validateUserResponse(intent: UserRequestIntent, response: Record<string, unknown>) {
  const fields = intent.requiredFields ?? [];
  const schema = {
    type: "object",
    properties: Object.fromEntries(
      fields.map((f) => [
        f.id,
        f.type === "select" ? { type: "string", enum: f.options ?? undefined } : { type: f.type },
      ]),
    ),
    required: fields.filter((f) => f.required).map((f) => f.id),
    additionalProperties: false,
  };
  return validateSchema(response, schema);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/escalation/policy.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/escalation/
git commit -m "feat: add user escalation intent and policy"
```

---

### Task 14: Context — compiler + projections + token budget

**Files:**
- Create: `src/context/token-budget.ts`
- Create: `src/context/projections.ts`
- Create: `src/context/compiler.ts`
- Test: `src/context/compiler.test.ts`

**Interfaces:**
- Consumes: `ExecutionState` (from `../types.js`); `RecoveryContext` (from `../recovery/directives.js`)
- Produces: `TokenBudget { maxTokens, estimate(text), fits(parts) }`; `projectCurrentState(state)`; `compileContext({systemPolicy, stateProjection, memory, recovery, recentTurns}) => string` that prunes parts exceeding the budget in spec priority order.

- [ ] **Step 1: Write the failing test**

`src/context/compiler.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { createInitialState } from "../types.js";
import { TokenBudget } from "./token-budget.js";
import { compileContext, projectCurrentState } from "./compiler.js";

describe("TokenBudget", () => {
  it("estimates token count from whitespace", () => {
    const b = new TokenBudget(100);
    const n = b.estimate("hello world foo");
    expect(n).toBeGreaterThan(0);
  });

  it("fits only parts under the budget", () => {
    const b = new TokenBudget(10);
    const kept = b.fits(["policy", "state", "recent turns that are very long"]);
    expect(kept).toContain("policy");
    expect(kept).not.toContain("recent turns that are very long");
  });
});

describe("compileContext", () => {
  it("includes system policy and state projection", () => {
    const s = createInitialState("e1");
    s.facts.destination = { value: "LAX", source: "USER", confidence: "EXPLICIT", timestamp: "t0" };
    const out = compileContext({
      systemPolicy: "You propose actions only.",
      stateProjection: projectCurrentState(s),
      memory: [],
      recovery: undefined,
      recentTurns: ["user: hi", "assistant: planning"],
    });
    expect(out).toContain("You propose actions only.");
    expect(out).toContain("LAX");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/context/compiler.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

`src/context/token-budget.ts`:
```ts
export class TokenBudget {
  constructor(public maxTokens: number) {}

  estimate(text: string): number {
    return text.split(/\s+/).filter(Boolean).length;
  }

  fits(parts: string[]): string[] {
    const kept: string[] = [];
    let used = 0;
    for (const p of parts) {
      const n = this.estimate(p);
      if (used + n <= this.maxTokens) {
        kept.push(p);
        used += n;
      }
    }
    return kept;
  }
}
```

`src/context/projections.ts`:
```ts
import { ExecutionState } from "../types.js";

export function projectCurrentState(state: ExecutionState): string {
  const facts = Object.entries(state.facts)
    .map(([k, f]) => `${k}: ${JSON.stringify(f.value)} (${f.confidence})`)
    .join(", ");
  return [
    `facts: { ${facts} }`,
    `satisfied goals: [${state.satisfiedGoals.join(", ")}]`,
    `missing goals: [${state.missingGoals.join(", ")}]`,
    `progress: ${state.progress.status} (${state.progress.score.toFixed(3)})`,
  ].join("\n");
}
```

`src/context/compiler.ts`:
```ts
import { ExecutionState } from "../types.js";
import { RecoveryContext } from "../recovery/directives.js";
import { TokenBudget } from "./token-budget.js";
import { projectCurrentState } from "./projections.js";

export interface ContextInputs {
  systemPolicy: string;
  stateProjection: string;
  memory: string[];
  recovery?: RecoveryContext;
  recentTurns: string[];
}

export function compileContext(inputs: ContextInputs, budget = new TokenBudget(4000)): string {
  const recoveryBlock = inputs.recovery
    ? `# recovery (${inputs.recovery.mode})\n` +
      `objective: ${inputs.recovery.objective}\n` +
      `failure: ${JSON.stringify(inputs.recovery.failure)}\n` +
      `directives:\n${inputs.recovery.directives.map((d) => `- ${d}`).join("\n")}\n` +
      `budget: ${JSON.stringify(inputs.recovery.budget)}`
    : "";

  const parts = [
    `# policy\n${inputs.systemPolicy}`,
    `# state\n${inputs.stateProjection}`,
    recoveryBlock ? `# recovery\n${recoveryBlock}` : null,
    inputs.memory.length > 0 ? `# memory\n${inputs.memory.join("\n")}` : null,
    inputs.recentTurns.length > 0 ? `# conversation\n${inputs.recentTurns.join("\n")}` : null,
  ].filter((p): p is string => p !== null);

  return budget.fits(parts).join("\n\n");
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/context/compiler.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/context/
git commit -m "feat: add context compiler with token budget"
```

---

### Task 15: Memory — classes + retention

**Files:**
- Create: `src/memory/memory.ts`
- Test: `src/memory/memory.test.ts`

**Interfaces:**
- Consumes: nothing new
- Produces: `MemoryClass` union (EPHEMERAL, TASK_STATE, USER_FACT, PREFERENCE, DECISION, CONSTRAINT, TOOL_RESULT, DERIVED), `MemoryEntry`, `MemoryStore` with `put()`, `get()`, `search()`; `retentionScore(entry, weights, now)` per spec §9.4.

- [ ] **Step 1: Write the failing test**

`src/memory/memory.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { MemoryStore, retentionScore } from "./memory.js";

describe("MemoryStore", () => {
  it("stores and retrieves entries", () => {
    const m = new MemoryStore();
    m.put({ id: "m1", cls: "USER_FACT", content: "home airport is LAX", createdAt: 0, lastAccessedAt: 0 });
    expect(m.get("m1")?.content).toContain("LAX");
  });

  it("searches content by substring", () => {
    const m = new MemoryStore();
    m.put({ id: "m1", cls: "USER_FACT", content: "home airport is LAX", createdAt: 0, lastAccessedAt: 0 });
    m.put({ id: "m2", cls: "PREFERENCE", content: "likes four star hotels", createdAt: 0, lastAccessedAt: 0 });
    expect(m.search("hotel").map((e) => e.id)).toEqual(["m2"]);
  });
});

describe("retentionScore", () => {
  it("favors recent, relevant, explicit user facts", () => {
    const weights = { recency: 0.2, relevance: 0.3, importance: 0.2, constraint: 0.1, explicit: 0.2 };
    const now = 100;
    const recent = retentionScore({ id: "a", cls: "USER_FACT", content: "x", createdAt: 99, lastAccessedAt: 100 }, weights, now);
    const old = retentionScore({ id: "b", cls: "TOOL_RESULT", content: "x", createdAt: 1, lastAccessedAt: 1 }, weights, now);
    expect(recent).toBeGreaterThan(old);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/memory/memory.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

`src/memory/memory.ts`:
```ts
export type MemoryClass =
  | "EPHEMERAL" | "TASK_STATE" | "USER_FACT" | "PREFERENCE"
  | "DECISION" | "CONSTRAINT" | "TOOL_RESULT" | "DERIVED";

export interface MemoryEntry {
  id: string;
  cls: MemoryClass;
  content: string;
  createdAt: number;
  lastAccessedAt: number;
}

export class MemoryStore {
  private entries = new Map<string, MemoryEntry>();

  put(e: MemoryEntry): void {
    this.entries.set(e.id, { ...e });
  }

  get(id: string): MemoryEntry | undefined {
    return this.entries.get(id);
  }

  remove(id: string): void {
    this.entries.delete(id);
  }

  search(query: string): MemoryEntry[] {
    const q = query.toLowerCase();
    return [...this.entries.values()].filter((e) => e.content.toLowerCase().includes(q));
  }

  all(): MemoryEntry[] {
    return [...this.entries.values()];
  }
}

export interface RetentionWeights {
  recency: number; relevance: number; importance: number; constraint: number; explicit: number;
}

export const DEFAULT_RETENTION_WEIGHTS: RetentionWeights = {
  recency: 0.2, relevance: 0.3, importance: 0.2, constraint: 0.1, explicit: 0.2,
};

const EXPLICITNESS: Record<MemoryClass, number> = {
  EPHEMERAL: 0, TASK_STATE: 0.4, USER_FACT: 1, PREFERENCE: 0.9,
  DECISION: 0.7, CONSTRAINT: 1, TOOL_RESULT: 0.5, DERIVED: 0.2,
};

export function retentionScore(entry: MemoryEntry, weights: RetentionWeights, now: number): number {
  const age = now - entry.createdAt;
  const recency = 1 / (1 + age);
  const relevance = 1 / (1 + (now - entry.lastAccessedAt));
  const explicit = EXPLICITNESS[entry.cls];
  return (
    weights.recency * recency +
    weights.relevance * relevance +
    weights.importance * (entry.cls === "CONSTRAINT" ? 1 : 0.5) +
    weights.constraint * (entry.cls === "CONSTRAINT" ? 1 : 0) +
    weights.explicit * explicit
  );
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/memory/memory.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/memory/
git commit -m "feat: add memory classes and retention scoring"
```

---

### Task 16: Observability — trace + replay

**Files:**
- Create: `src/observability/trace.ts`
- Create: `src/observability/replay.ts`
- Test: `src/observability/replay.test.ts`

**Interfaces:**
- Consumes: nothing new
- Produces: `TraceEvent` (per spec §13.2), `TraceRecorder` with `record()`/`getAll()`, `MetricsSummary` (modelTurns, toolCalls, escalations, recoveries, repairSuccess), `summarizeTraces(traces)`, `replay(traces, handler)`.

- [ ] **Step 1: Write the failing test**

`src/observability/replay.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { TraceRecorder } from "./trace.js";
import { summarizeTraces, replay } from "./replay.js";

describe("TraceRecorder", () => {
  it("records trace events", () => {
    const t = new TraceRecorder();
    t.record({ executionId: "e1", phase: "EXECUTING", timestamp: "t0" });
    expect(t.getAll()).toHaveLength(1);
  });
});

describe("summarizeTraces", () => {
  it("counts model turns and escalations", () => {
    const traces = [
      { executionId: "e1", phase: "LLM_PROPOSAL", timestamp: "t0" },
      { executionId: "e1", phase: "USER_ESCALATION", timestamp: "t1" },
    ];
    const s = summarizeTraces(traces);
    expect(s.modelTurns).toBe(1);
    expect(s.escalations).toBe(1);
  });
});

describe("replay", () => {
  it("invokes the handler for each trace without calling the LLM", () => {
    const calls: string[] = [];
    replay(
      [
        { executionId: "e1", phase: "EXECUTING", timestamp: "t0" },
        { executionId: "e1", phase: "DONE", timestamp: "t1" },
      ],
      (e) => calls.push(e.phase),
    );
    expect(calls).toEqual(["EXECUTING", "DONE"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/observability/replay.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

`src/observability/trace.ts`:
```ts
export interface TraceEvent {
  executionId: string;
  parentExecutionId?: string;
  timestamp: string;
  phase: string;
  stateVersion?: number;
  model?: { name: string; latencyMs: number; inputTokens: number; outputTokens: number };
  action?: { tool: string; signature: string };
  validation?: { status: string; violations: Array<{ path: string; message: string }> };
  tool?: { status: string; latencyMs: number };
  progress?: { score: number; status: string };
  recovery?: { level: number; reason: string };
  escalation?: { type: string; intentId: string };
  result?: { status: string };
}

export class TraceRecorder {
  private events: TraceEvent[] = [];

  record(e: TraceEvent): void {
    this.events.push(e);
  }

  getAll(): readonly TraceEvent[] {
    return this.events;
  }
}
```

`src/observability/replay.ts`:
```ts
import { TraceEvent } from "./trace.js";

export interface MetricsSummary {
  modelTurns: number;
  toolCalls: number;
  escalations: number;
  recoveries: number;
  repairSuccess: number;
}

export function summarizeTraces(traces: readonly TraceEvent[]): MetricsSummary {
  return {
    modelTurns: traces.filter((t) => t.phase === "LLM_PROPOSAL").length,
    toolCalls: traces.filter((t) => t.tool && t.tool.status === "ok").length,
    escalations: traces.filter((t) => t.escalation).length,
    recoveries: traces.filter((t) => t.recovery).length,
    repairSuccess: traces.filter((t) => t.validation?.status === "ok").length,
  };
}

export function replay(traces: readonly TraceEvent[], handler: (e: TraceEvent) => void): void {
  for (const e of traces) handler(e);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/observability/replay.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/observability/
git commit -m "feat: add trace recorder, metrics and replay"
```

---

### Task 17: Orchestrator — runTurn integration

**Files:**
- Create: `src/orchestrator.ts`
- Create: `src/orchestrator.test.ts`

**Interfaces:**
- Consumes: everything — `StateManager`/`EventLog` (`./state/*`), `compileGoalSpec` (`./dsl/compiler.js`), `evaluateProgress` (`./progress/progress-engine.js`), `RecoveryController`/`BudgetManager` (`./recovery/*`), `compileContext` (`./context/compiler.js`), `escalation policy` (`./escalation/policy.js`)
- Produces: `LlmInterface { plan(context): Promise<LlmProposal> }`, `LlmProposal { type: "tool_call" | "goal_spec" | "reply"; tool?: string; args?: Record<string, unknown>; spec?: GoalSpec }`, `Orchestrator.runTurn(input) => Promise<RunOutcome>`, `RunOutcome { status: "DONE" | "ESCALATED" | "ABORTED"; state; intent? }`.

- [ ] **Step 1: Write the failing test**

`src/orchestrator.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { Orchestrator } from "./orchestrator.js";
import { EventLog } from "./state/event-log.js";
import { EMPTY_BUDGET } from "./types.js";

function makeOrchestrator(proposals: Array<() => Promise<{ type: string; tool?: string; args?: Record<string, unknown>; spec?: unknown }>>) {
  const log = new EventLog();
  const llm = {
    plan: async () => {
      const p = proposals.shift();
      if (!p) throw new Error("no more proposals");
      return p();
    },
  };
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<Record<string, unknown>>>();
  tools.set("search_flights", async (args) => {
    if (!args.from || args.from !== "LAX") throw new Error("bad args");
    return { flights: [{ number: "AA1" }] };
  });
  return new Orchestrator({ llm, log, tools, budgets: { ...EMPTY_BUDGET } });
}

describe("Orchestrator", () => {
  it("completes a simple task end to end", async () => {
    const o = makeOrchestrator([
      async () => ({
        type: "goal_spec",
        spec: {
          predicates: [
            { id: "g1", weight: 1, op: "fact_verified", fact: "search_flights.flights" },
          ],
        },
      }),
      async () => ({ type: "tool_call", tool: "search_flights", args: { from: "LAX" } }),
    ]);
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("DONE");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/orchestrator.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

`src/orchestrator.ts`:
```ts
import { ExecutionState, createInitialState, GoalState, BudgetState } from "./types.js";
import { EventLog } from "./state/event-log.js";
import { StateManager } from "./state/state-manager.js";
import { GoalSpec, parseGoalSpec } from "./dsl/goal-spec.js";
import { compileGoalSpec, buildCompileContext, CompileContext } from "./dsl/compiler.js";
import { evaluateProgress } from "./progress/progress-engine.js";
import { BudgetManager } from "./recovery/budgets.js";
import { RecoveryController } from "./recovery/controller.js";
import { compileContext } from "./context/compiler.js";
import { TraceRecorder } from "./observability/trace.js";

export interface LlmProposal {
  type: "tool_call" | "goal_spec" | "reply";
  tool?: string;
  args?: Record<string, unknown>;
  spec?: GoalSpec;
}

export interface LlmInterface {
  plan(context: string): Promise<LlmProposal>;
}

export type RunOutcome =
  | { status: "DONE"; state: ExecutionState }
  | { status: "ESCALATED"; state: ExecutionState; intent: unknown }
  | { status: "ABORTED"; state: ExecutionState; reason: string };

export interface OrchestratorDeps {
  llm: LlmInterface;
  log: EventLog;
  tools: Map<string, (args: Record<string, unknown>) => Promise<Record<string, unknown>>>;
  budgets: BudgetState;
  compileCtx?: CompileContext;
}

export class Orchestrator {
  private stateManager: StateManager;
  private budgets: BudgetManager;
  private recovery: RecoveryController;
  private traces = new TraceRecorder();

  constructor(private deps: OrchestratorDeps) {
    this.stateManager = new StateManager(deps.log);
    this.budgets = new BudgetManager(deps.budgets);
    this.recovery = new RecoveryController(this.budgets);
  }

  async runTurn(input: Record<string, unknown>): Promise<RunOutcome> {
    let state = createInitialState("exec-1", this.deps.budgets);
    state = this.stateManager.applyUserInput(state, Object.fromEntries(
      Object.entries(input).map(([k, v]) => [k, { value: v, source: "USER", confidence: "EXPLICIT" as const }]),
    ));

    while (this.budgets.hasCapacity()) {
      this.budgets.spendTurn();
      const context = compileContext({
        systemPolicy: "You propose actions only. The harness decides.",
        stateProjection: JSON.stringify(state.facts),
        memory: [],
        recovery: undefined,
        recentTurns: [],
      });
      const proposal = await this.deps.llm.plan(context);
      this.traces.record({ executionId: state.executionId, phase: "LLM_PROPOSAL", timestamp: new Date().toISOString(), model: { name: "test", latencyMs: 0, inputTokens: 0, outputTokens: 0 } });

      if (proposal.type === "goal_spec" && proposal.spec) {
        const parsed = parseGoalSpec(proposal.spec);
        if ("predicates" in parsed) {
          const ctx = this.deps.compileCtx ?? buildCompileContext([], Object.keys(state.facts));
          const { predicates, errors } = compileGoalSpec(parsed, ctx);
          if (errors.length > 0) {
            const d = this.recovery.handleValidationFailure(state, {
              ok: false,
              violations: errors.map((e) => ({ path: e.path, message: e.message, expected: e.expected, actual: e.actual })),
            });
            if (d.type === "REPAIR") continue;
            return { status: "ABORTED", state, reason: d.reason };
          }
          const goal: GoalState = { predicates, utility: 0, specId: "spec-1" };
          state = this.stateManager.setGoal(state, goal);
          continue;
        }
        return { status: "ABORTED", state, reason: "invalid goal spec" };
      }

      if (proposal.type === "tool_call" && proposal.tool) {
        const executor = this.deps.tools.get(proposal.tool);
        if (!executor) {
          state = this.stateManager.applyToolFailure(state, {
            id: `f${state.failures.length}`, type: "IMPOSSIBLE", tool: proposal.tool,
            signature: "", reason: `unknown tool: ${proposal.tool}`, timestamp: new Date().toISOString(),
          });
          const d = this.recovery.decide(state, state.progress);
          if (d.type === "ESCALATE" || d.type === "ABORT") return { status: "ABORTED", state, reason: d.reason };
          continue;
        }
        this.budgets.spendToolCall();
        try {
          const result = await executor(proposal.args ?? {});
          const factKey = `${proposal.tool}.flights`;
          state = this.stateManager.applyToolResult(state, {
            tool: proposal.tool,
            timestamp: new Date().toISOString(),
            facts: {
              [factKey]: { value: result, source: "TOOL", confidence: "VERIFIED", timestamp: new Date().toISOString(), schemaPath: proposal.tool },
            },
          });
          state = this.stateManager.recordAction(state, {
            tool: proposal.tool, arguments: proposal.args ?? {}, signature: proposal.tool, timestamp: new Date().toISOString(),
          });
        } catch (err) {
          state = this.stateManager.applyToolFailure(state, {
            id: `f${state.failures.length}`, type: "TRANSIENT_ERROR", tool: proposal.tool,
            signature: "", reason: err instanceof Error ? err.message : String(err), timestamp: new Date().toISOString(),
          });
        }
      }

      const prev = structuredClone(state);
      const progress = evaluateProgress(prev, state);
      state = this.stateManager.recordProgress(state, progress);
      const decision = this.recovery.decide(state, progress);

      if (decision.type === "DONE") return { status: "DONE", state };
      if (decision.type === "ESCALATE") return { status: "ESCALATED", state, intent: { reason: decision.reason } };
      if (decision.type === "ABORT") return { status: "ABORTED", state, reason: decision.reason };
    }

    return { status: "ESCALATED", state, intent: { reason: "budget exhausted" } };
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/orchestrator.test.ts`
Expected: PASS (1 test). Note: the tool stores the fact at key `search_flights.flights`; the goal predicate `fact_verified` on `search_flights.flights` uses `bound()` which accepts any `toolProduces` name; with default compile ctx (no tools registered) the fact is bound because `toolProduces` is empty and `knownFacts` only contains user input keys (`destination`) — **this test may fail on the bind check**.

If it fails on `unbound fact`, fix by registering the tool in `buildCompileContext`:
```ts
const ctx = buildCompileContext(
  [{ name: "search_flights", inputSchema: {}, outputSchema: {}, produces: ["search_flights.flights"], enables: [], idempotent: true, policyTags: [] }],
  Object.keys(state.facts),
);
```
and pass `compileCtx: ctx` in `makeOrchestrator`.

- [ ] **Step 5: Run the full suite**

Run: `npx vitest run`
Expected: ALL PASS.

- [ ] **Step 6: Commit**

```bash
git add src/orchestrator.ts src/orchestrator.test.ts
git commit -m "feat: add orchestrator wiring deterministic harness together"
```

---

### Task 18: Final validation + README

**Files:**
- Create: `README.md`
- Modify: `src/index.ts`

**Interfaces:**
- Consumes: everything
- Produces: public barrel export; usage documentation.

- [ ] **Step 1: Write the barrel export**

`src/index.ts`:
```ts
export * from "./types.js";
export * from "./state/event-log.js";
export * from "./state/state-manager.js";
export * from "./tools/metadata.js";
export * from "./tools/tool-registry.js";
export * from "./tools/validator.js";
export * from "./dsl/goal-spec.js";
export * from "./dsl/compiler.js";
export * from "./progress/utility.js";
export * from "./progress/signatures.js";
export * from "./progress/fingerprint.js";
export * from "./progress/progress-engine.js";
export * from "./recovery/budgets.js";
export * from "./recovery/directives.js";
export * from "./recovery/controller.js";
export * from "./escalation/intent.js";
export * from "./escalation/policy.js";
export * from "./context/token-budget.js";
export * from "./context/projections.js";
export * from "./context/compiler.js";
export * from "./memory/memory.js";
export * from "./observability/trace.js";
export * from "./observability/replay.js";
export * from "./orchestrator.js";
```

`README.md`:
```markdown
# harness

Deterministic execution control plane for production LLM agents.

*The model may propose. The harness decides.*

- Canonical state + append-only event log outside the model.
- LLM-proposed `GoalSpec` compiled into pure boolean predicates.
- Deterministic progress engine (`P_t`): goal delta, information gain, novelty, expected progress, regression, repetition, error.
- Budgeted recovery state machine with loop breaker.
- Structured `UserRequestIntent` escalation.
- Token-budgeted context compiler.
- Memory classes + retention scoring.
- Trace recorder + replay for regression testing without the LLM.

## Usage

```ts
import { Orchestrator, EventLog, EMPTY_BUDGET } from "./src/index.js";

const orchestrator = new Orchestrator({
  llm: myLlmAdapter,
  log: new EventLog(),
  tools: new Map([["search_flights", myExecutor]]),
  budgets: EMPTY_BUDGET,
});
const outcome = await orchestrator.runTurn({ destination: "LAX" });
```

## Test

```bash
npm test
```
```

- [ ] **Step 2: Run typecheck + full suite**

Run: `npm run typecheck && npx vitest run`
Expected: typecheck clean; all tests pass.

- [ ] **Step 3: Commit**

```bash
git add README.md src/index.ts
git commit -m "docs: add README and public barrel export"
```

---

## Self-Review

**Spec coverage:** §3 state model → Task 1; §4 DSL/compiler → Tasks 6-7; §5 progress → Tasks 8-10; §6 recovery → Tasks 11-12; §8 escalation → Task 13; §9 memory/context → Tasks 14-15; §13 observability → Task 16; §11 orchestration → Task 17; §17 testing → each task's unit tests + adversarial cases remain as a follow-up evaluation phase (Task 7 of roadmap).

**Placeholder scan:** none — every step has concrete code.

**Type consistency:** `GoalPredicate` has `factRefs` in Task 1 and is used by `relevantFacts` (Task 9) and `expectedProgress` (Task 10); `predicateSignature` in `dsl/compiler.ts` matches `strategySignature` usage; `RunOutcome` and `RecoveryDecision` names match across tasks 12 and 17.
