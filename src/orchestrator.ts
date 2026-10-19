import { ExecutionState, createInitialState, GoalState, BudgetState, Constraint, ProgressState, GoalPredicate } from "./types.js";
import type { LlmProposal } from "./llm/proposal.js";
export type { LlmProposal, LlmUsage } from "./llm/proposal.js";
import { EventLog } from "./state/event-log.js";
import { StateManager } from "./state/state-manager.js";
import { GoalSpec, parseGoalSpec } from "./dsl/goal-spec.js";
import { compileGoalSpec, buildCompileContext, CompileContext } from "./dsl/compiler.js";
import { evaluateProgress } from "./progress/progress-engine.js";
import { BudgetManager } from "./recovery/budgets.js";
import { RecoveryController } from "./recovery/controller.js";
import { compileContext } from "./context/compiler.js";
import { buildRecoveryContext, type RecoveryMode } from "./recovery/directives.js";
import { TraceEvent, TraceRecorder } from "./observability/trace.js";
import { ToolMetadata } from "./tools/metadata.js";
import { ToolRegistry } from "./tools/tool-registry.js";
import { MemoryStore } from "./memory/memory.js";
import { ValidationResult, validateSchema } from "./tools/validator.js";
import { UserRequestIntent } from "./escalation/intent.js";
import { fromBudgetExhaustion, fromNoAction, fromRecoveryReason } from "./escalation/policy.js";

export interface LlmInterface {
  plan(context: string, options?: { signal?: AbortSignal }): Promise<LlmProposal>;
}

export type RunOutcome =
  | { status: "DONE"; state: ExecutionState }
  | { status: "ESCALATED"; state: ExecutionState; intent: UserRequestIntent }
  | { status: "ABORTED"; state: ExecutionState; reason: string };

export interface OrchestratorDeps {
  llm: LlmInterface;
  log: EventLog;
  tools: Map<string, (args: Record<string, unknown>) => Promise<Record<string, unknown>>>;
  budgets: BudgetState;
  compileCtx?: CompileContext;
  toolMetadata: Map<string, ToolMetadata>;
  /** Optional authoritative metadata registry; the legacy map is registered into it at construction. */
  toolRegistry?: ToolRegistry;
  /** Optional memory source projected into every compiled context. */
  memory?: MemoryStore;
  /** Explicit user constraints; auto-satisfied by the harness when `fact` matches `value` (or when the fact exists, if `value` is omitted). */
  constraints?: Constraint[];
  /** Optional per-turn callback after each progress evaluation — enables live progress streaming (SPEC-105/106). */
  onTurn?: (progress: ProgressState, state: ExecutionState) => void;
}

function deepClone<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map((v) => deepClone(v)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = deepClone(v);
  }
  return out as unknown as T;
}

/** Canonical predicate equality via compiled signatures for redundant goal_spec detection. */
function predicatesEqual(a: GoalPredicate[], b: GoalPredicate[]): boolean {
  if (a.length !== b.length) return false;
  const as = a.map((p) => p.signature).sort().join("|");
  const bs = b.map((p) => p.signature).sort().join("|");
  return as === bs;
}

const DEFAULT_POLICY = "You propose actions only. The harness decides.";
const FALLBACK_CONTEXT = "No additional context is available. Propose the next action.";

export class Orchestrator {
  private stateManager: StateManager;
  private budgets: BudgetManager;
  private recovery: RecoveryController;
  private traces = new TraceRecorder();
  private toolRegistry: ToolRegistry;

  constructor(private deps: OrchestratorDeps) {
    this.stateManager = new StateManager(deps.log);
    this.budgets = new BudgetManager(deps.budgets);
    this.recovery = new RecoveryController(this.budgets);
    this.toolRegistry = deps.toolRegistry ?? new ToolRegistry();
    for (const metadata of deps.toolMetadata.values()) this.toolRegistry.register(metadata);
  }

  private satisfyGoals(state: ExecutionState): ExecutionState {
    let next = state;
    // Constraints first: predicate evaluation must observe freshly satisfied constraints.
    for (const c of next.constraints) {
      if (c.satisfied || c.fact === undefined) continue;
      const fact = next.facts[c.fact];
      const matches = !!fact && (c.value === undefined || fact.value === c.value);
      if (matches) next = this.stateManager.markConstraintSatisfied(next, c.id);
    }
    for (const p of next.goal.predicates) {
      if (!next.satisfiedGoals.includes(p.id) && p.evaluate(next)) {
        next = this.stateManager.markGoalSatisfied(next, p.id);
      }
    }
    return next;
  }

  private buildContext(state: ExecutionState, recentTurns: string[] = [], recoveryMode?: RecoveryMode): string {
    const recovery =
      recoveryMode
        ? buildRecoveryContext(state, recoveryMode)
        : state.recovery.level > 0 || state.recovery.reason
          ? buildRecoveryContext(state, "RECOVERY")
          : undefined;
    // Project goal + progress alongside facts so the model can see that the
    // goal is registered and which predicates are still missing (live finding,
    // 2026-08-08: without the goal projection the model kept re-proposing
    // goal_spec because it never saw the goal was already set).
    const stateProjection = JSON.stringify({
      goal: state.goal.predicates.map((p) => ({
        id: p.id,
        signature: p.signature,
        satisfied: state.satisfiedGoals.includes(p.id),
      })),
      facts: state.facts,
      progress: state.progress,
    });
    const raw = compileContext({
      systemPolicy: DEFAULT_POLICY,
      stateProjection,
      memory: this.deps.memory?.all().map((entry) => entry.content) ?? [],
      recovery,
      recentTurns,
    });
    return raw.length > 0 ? raw : FALLBACK_CONTEXT;
  }

  private withLiveBudgets(state: ExecutionState): ExecutionState {
    return { ...state, budgets: { ...this.budgets.get() } };
  }

  private formatValidationFeedback(reason: string, validation: ValidationResult): string {
    const details = validation.violations.map(
      (v) => `- ${v.path}: ${v.message} (expected ${v.expected}, actual ${v.actual})`,
    );
    return [
      `repair required: ${reason}`,
      ...details,
    ].join("\n");
  }

  private getToolMetadata(name: string): ToolMetadata | undefined {
    return this.toolRegistry.has(name) ? this.toolRegistry.get(name) : undefined;
  }

  private async planWithDeadline(context: string, deadlineMs: number): Promise<LlmProposal> {
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) throw new Error("model wall-time deadline exceeded");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    try {
      return await this.withDeadline(this.deps.llm.plan(context, { signal: controller.signal }), deadlineMs);
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }

  private getProducedValue(result: Record<string, unknown>, produce: string, tool: string): unknown {
    const prefix = `${tool}.`;
    const path = produce.startsWith(prefix) ? produce.slice(prefix.length) : produce;
    if (!path) return result;
    return path.split(".").reduce<unknown>((value, key) => {
      if (typeof value !== "object" || value === null || !(key in value)) return undefined;
      return (value as Record<string, unknown>)[key];
    }, result);
  }

  private buildToolFacts(tool: string, result: Record<string, unknown>, metadata?: ToolMetadata): Record<string, ExecutionState["facts"][string]> {
    if (!metadata || metadata.produces.length === 0) {
      // Generic fallback fact key — never a domain-specific key.
      return {
        [`${tool}.result`]: {
          value: result,
          source: "TOOL",
          confidence: "VERIFIED",
          timestamp: new Date().toISOString(),
          schemaPath: tool,
        },
      };
    }
    return Object.fromEntries(
      metadata.produces.map((produce) => [
        produce,
        {
          value: this.getProducedValue(result, produce, tool),
          source: "TOOL",
          confidence: "VERIFIED",
          timestamp: new Date().toISOString(),
          schemaPath: produce.split(".")[0] ?? produce,
        },
      ]),
    );
  }

  private validateToolOutput(tool: string, result: Record<string, unknown>, metadata?: ToolMetadata): ValidationResult {
    if (!metadata) return { ok: true, violations: [] };

    const validation = validateSchema(result, metadata.outputSchema);
    const violations = [...validation.violations];
    for (const produce of metadata.produces) {
      if (this.getProducedValue(result, produce, tool) === undefined) {
        violations.push({
          path: produce,
          message: "missing produced field",
          expected: produce,
          actual: "undefined",
        });
      }
    }
    return { ok: violations.length === 0, violations };
  }

  /** Rejects the promise with a timeout error once `deadlineMs` (absolute) is reached. */
  private withDeadline<T>(promise: Promise<T>, deadlineMs?: number): Promise<T> {
    if (deadlineMs === undefined) return promise;
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) return Promise.reject(new Error("tool wall-time deadline exceeded"));
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("tool wall-time deadline exceeded")), remaining);
      promise.then(
        (v) => { clearTimeout(timer); resolve(v); },
        (e) => { clearTimeout(timer); reject(e); },
      );
    });
  }

  private async executeTool(
    state: ExecutionState,
    tool: string,
    args: Record<string, unknown>,
    executor: (args: Record<string, unknown>) => Promise<Record<string, unknown>>,
    metadata?: ToolMetadata,
    deadlineMs?: number,
  ): Promise<{ state: ExecutionState; result: Record<string, unknown> }> {
    const retryPolicy = metadata?.retryPolicy;
    const maxAttempts = retryPolicy?.maxAttempts ?? 1;
    let current = state;
    let lastError: unknown;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (this.budgets.get().toolCallsRemaining <= 0) break;
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) {
        throw new Error(`tool wall-time deadline exceeded: ${tool}`);
      }
      this.budgets.spendToolCall();
      current = this.withLiveBudgets(current);
      try {
        const result = await this.withDeadline(executor(args), deadlineMs);
        return { state: current, result };
      } catch (error) {
        lastError = error;
        if (attempt < maxAttempts - 1 && (retryPolicy?.backoffMs ?? 0) > 0) {
          await new Promise((resolve) => setTimeout(resolve, retryPolicy?.backoffMs ?? 0));
        }
      }
    }

    throw lastError ?? new Error(`tool call budget exhausted: ${tool}`);
  }

  private record(phase: string, partial: Partial<Omit<TraceEvent, "executionId" | "phase" | "timestamp">>): void {
    this.traces.record({
      executionId: "exec-1",
      phase,
      timestamp: new Date().toISOString(),
      ...partial,
    });
  }

  async runTurn(input: Record<string, unknown>): Promise<RunOutcome> {
    const startedAt = Date.now();
    const deadlineMs = startedAt + this.budgets.get().maxWallTimeMs;
    let state = createInitialState("exec-1", this.deps.budgets);
    if (this.deps.constraints && this.deps.constraints.length > 0) {
      state = this.stateManager.seedConstraints(state, this.deps.constraints);
    }
    let recentTurns: string[] = [];
    let recoveryMode: RecoveryMode | undefined;
    let noOpStreak = 0;
    state = this.stateManager.applyUserInput(state, Object.fromEntries(
      Object.entries(input).map(([k, v]) => [k, { value: v, source: "USER", confidence: "EXPLICIT" as const }]),
    ));

    while (this.budgets.hasCapacity()) {
      if (Date.now() >= deadlineMs) {
        this.record("USER_ESCALATION", { escalation: { type: "QUESTION", intentId: state.executionId } });
        return {
          status: "ESCALATED",
          state: this.withLiveBudgets(state),
          intent: fromBudgetExhaustion("wall-time budget exhausted"),
        };
      }
      this.budgets.spendTurn();
      state = this.withLiveBudgets(state);
      const prevState = deepClone(state);
      let proposal: LlmProposal;
      const modelStartedAt = Date.now();
      try {
        proposal = await this.planWithDeadline(this.buildContext(state, recentTurns, recoveryMode), deadlineMs);
      } catch (error) {
        if (error instanceof Error && /wall-time deadline|aborted/i.test(error.message)) {
          const intent = fromBudgetExhaustion("wall-time budget exhausted during model call");
          this.record("USER_ESCALATION", { escalation: { type: intent.type, intentId: state.executionId } });
          return { status: "ESCALATED", state: this.withLiveBudgets(state), intent };
        }
        throw error;
      }
      recentTurns = [];
      recoveryMode = undefined;
      this.record("LLM_PROPOSAL", {
        model: {
          name: "llm",
          latencyMs: Date.now() - modelStartedAt,
          ...(proposal.usage?.inputTokens !== undefined ? { inputTokens: proposal.usage.inputTokens } : {}),
          ...(proposal.usage?.outputTokens !== undefined ? { outputTokens: proposal.usage.outputTokens } : {}),
        },
      });

      if (proposal.type === "goal_spec" && proposal.spec) {
        const parsed = parseGoalSpec(proposal.spec);
        if ("predicates" in parsed) {
          const ctx = this.deps.compileCtx ?? buildCompileContext(
            [...this.deps.toolMetadata.values()],
            Object.keys(state.facts),
            state.constraints.map((c) => c.id),
          );
          const { predicates, errors } = compileGoalSpec(parsed, ctx);
          if (errors.length > 0) {
            const violations = errors.map((e) => ({ path: e.path, message: e.message, expected: e.expected, actual: e.actual }));
            this.record("GOAL_SPEC_REJECTED", { validation: { status: "failed", violations } });
            const d = this.recovery.handleValidationFailure(state, { ok: false, violations });
            if (d.type === "REPAIR") {
              recentTurns = [this.formatValidationFeedback(d.reason, { ok: false, violations })];
              recoveryMode = "REPAIR";
              continue;
            }
            return {
              status: "ABORTED",
              state: this.withLiveBudgets(state),
              reason: d.type === "ESCALATE" ? d.reason : "validation failed",
            };
          }
          const goal: GoalState = { predicates, utility: 0, specId: "spec-1" };
          // Redundant goal_spec: re-registering an identical goal changes
          // nothing → count as no-op so the loop escalates NO_ACTION instead of
          // silently burning the whole turn budget (live finding, 2026-08-08).
          const redundant = state.goal.predicates.length > 0 && predicatesEqual(state.goal.predicates, predicates);
          if (redundant) {
            this.record("GOAL_SPEC_REDUNDANT", { stateVersion: goal.predicates.length });
            noOpStreak += 1;
            if (noOpStreak >= this.deps.budgets.sameFailureLimit) {
              const intent = fromNoAction(`agent repeated an identical goal_spec for ${noOpStreak} consecutive turns instead of proposing actions`);
              this.record("USER_ESCALATION", { escalation: { type: intent.type, intentId: state.executionId } });
              return { status: "ESCALATED", state: this.withLiveBudgets(state), intent };
            }
            continue;
          }
          state = this.stateManager.setGoal(state, goal);
          this.record("GOAL_SPEC_COMPILED", { stateVersion: goal.predicates.length });
          continue;
        }
        return { status: "ABORTED", state: this.withLiveBudgets(state), reason: "invalid goal spec" };
      }

      if (proposal.type === "tool_call" && proposal.tool) {
        const executor = this.deps.tools.get(proposal.tool);
        const metadata = this.getToolMetadata(proposal.tool);
        if (!executor) {
          state = this.stateManager.applyToolFailure(state, {
            id: `f${state.failures.length}`, type: "IMPOSSIBLE", tool: proposal.tool,
            signature: "", reason: `unknown tool: ${proposal.tool}`, timestamp: new Date().toISOString(),
          });
          this.record("TOOL_FAILED", { tool: { status: "failed", latencyMs: 0 } });
        } else {
          if (metadata) {
            const validation = validateSchema(proposal.args ?? {}, metadata.inputSchema);
            if (!validation.ok) {
              this.record("VALIDATION_FAILED", { validation: { status: "failed", violations: validation.violations } });
              const d = this.recovery.handleValidationFailure(state, validation);
              if (d.type === "REPAIR") {
                recentTurns = [this.formatValidationFeedback(d.reason, validation)];
                recoveryMode = "REPAIR";
                continue;
              }
              if (d.type === "ESCALATE" || d.type === "ABORT") {
                return { status: "ABORTED", state: this.withLiveBudgets(state), reason: d.reason };
              }
              return { status: "ABORTED", state: this.withLiveBudgets(state), reason: "validation failed" };
            }
            this.record("VALIDATION_OK", { validation: { status: "ok", violations: [] } });

            // Policy gate (SPEC-103): pre-execution policyCheck blocks the command
            // before any side effect. "disallowed" violations route through the
            // POLICY_VIOLATION path (REPAIR with budget, then ESCALATE).
            const policyResult = metadata.policyCheck?.(proposal.args ?? {}) ?? null;
            if (policyResult && !policyResult.ok) {
              this.record("POLICY_VIOLATION", { validation: { status: "failed", violations: policyResult.violations } });
              const d = this.recovery.handleValidationFailure(state, policyResult);
              if (d.type === "REPAIR") {
                recentTurns = [this.formatValidationFeedback(d.reason, policyResult)];
                recoveryMode = "REPAIR";
                continue;
              }
              if (d.type === "ESCALATE" || d.type === "ABORT") {
                const intent = fromRecoveryReason(d.reason);
                this.record("USER_ESCALATION", { escalation: { type: intent.type, intentId: state.executionId } });
                return { status: "ESCALATED", state: this.withLiveBudgets(state), intent };
              }
              return { status: "ABORTED", state: this.withLiveBudgets(state), reason: "policy violation" };
            }
          }
          const toolStartedAt = Date.now();
          try {
            const executed = await this.executeTool(state, proposal.tool, proposal.args ?? {}, executor, metadata, deadlineMs);
            state = executed.state;
            const outputValidation = this.validateToolOutput(proposal.tool, executed.result, metadata);
            if (!outputValidation.ok) {
              this.record("OUTPUT_INVALID", { validation: { status: "failed", violations: outputValidation.violations } });
              state = this.stateManager.applyToolFailure(state, {
                id: `f${state.failures.length}`,
                type: "SEMANTIC",
                tool: proposal.tool,
                signature: proposal.tool,
                reason: outputValidation.violations.map((v) => `${v.path}: ${v.message}`).join("; "),
                timestamp: new Date().toISOString(),
              });
            } else {
              this.record("TOOL_SUCCEEDED", { tool: { status: "ok", latencyMs: Date.now() - toolStartedAt } });
              state = this.stateManager.applyToolResult(state, {
                tool: proposal.tool,
                timestamp: new Date().toISOString(),
                facts: this.buildToolFacts(proposal.tool, executed.result, metadata),
              });
              state = this.stateManager.recordAction(state, {
                tool: proposal.tool, arguments: proposal.args ?? {}, signature: proposal.tool, timestamp: new Date().toISOString(),
              });
            }
          } catch (err) {
            this.record("TOOL_FAILED", { tool: { status: "failed", latencyMs: Date.now() - toolStartedAt } });
            state = this.stateManager.applyToolFailure(state, {
              id: `f${state.failures.length}`, type: "TRANSIENT_ERROR", tool: proposal.tool,
              signature: "", reason: err instanceof Error ? err.message : String(err), timestamp: new Date().toISOString(),
            });
          }
        }
      }

      // No-op detection: consecutive non-actionable proposals (reply / unknown shape)
      // burn turns without state change → explicit escalation instead of a spurious
      // "budget exhausted" after silently draining the turn budget.
      const actionable = proposal.type === "goal_spec" || proposal.type === "tool_call";
      if (!actionable) {
        noOpStreak += 1;
        if (noOpStreak >= this.deps.budgets.sameFailureLimit) {
          const intent = fromNoAction(`agent produced no actionable proposal for ${noOpStreak} consecutive turns`);
          this.record("USER_ESCALATION", { escalation: { type: intent.type, intentId: state.executionId } });
          return { status: "ESCALATED", state: this.withLiveBudgets(state), intent };
        }
      } else {
        noOpStreak = 0;
      }

      state = this.satisfyGoals(state);
      const progress = evaluateProgress(prevState, state);
      if (progress.status === "LOOP") this.budgets.decrement("sameFailure");
      state = this.stateManager.recordProgress(state, progress);
      this.record("PROGRESS_EVALUATED", { progress: { score: progress.score, status: progress.status } });
      this.deps.onTurn?.(progress, state);
      const decision = this.recovery.decide(state, progress);

      if (decision.type === "DONE") {
        this.record("DONE", { result: { status: "DONE" } });
        return { status: "DONE", state: this.withLiveBudgets(state) };
      }
      if (decision.type === "ESCALATE") {
        const intent = fromRecoveryReason(decision.reason);
        this.record("USER_ESCALATION", { escalation: { type: intent.type, intentId: state.executionId } });
        return { status: "ESCALATED", state: this.withLiveBudgets(state), intent };
      }
      if (decision.type === "ABORT") {
        this.record("ABORTED", { result: { status: "ABORTED" } });
        return { status: "ABORTED", state: this.withLiveBudgets(state), reason: decision.reason };
      }
      if (decision.type === "RECOVER") {
        state = this.stateManager.enterRecovery(this.withLiveBudgets(state), decision.reason);
        this.record("RECOVERY_ENTERED", { recovery: { level: state.recovery.level, reason: decision.reason } });
        continue;
      }
    }

    this.record("USER_ESCALATION", { escalation: { type: "QUESTION", intentId: state.executionId } });
    return { status: "ESCALATED", state: this.withLiveBudgets(state), intent: fromBudgetExhaustion("budget exhausted") };
  }
}
