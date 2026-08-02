import { ExecutionState, createInitialState, GoalState, BudgetState } from "./types.js";
import { EventLog } from "./state/event-log.js";
import { StateManager } from "./state/state-manager.js";
import { GoalSpec, parseGoalSpec } from "./dsl/goal-spec.js";
import { compileGoalSpec, buildCompileContext, CompileContext } from "./dsl/compiler.js";
import { evaluateProgress } from "./progress/progress-engine.js";
import { BudgetManager } from "./recovery/budgets.js";
import { RecoveryController } from "./recovery/controller.js";
import { compileContext } from "./context/compiler.js";
import { buildRecoveryContext } from "./recovery/directives.js";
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

function deepClone<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map((v) => deepClone(v)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = deepClone(v);
  }
  return out as unknown as T;
}

const DEFAULT_POLICY = "You propose actions only. The harness decides.";
const FALLBACK_CONTEXT = "No additional context is available. Propose the next action.";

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

  private satisfyGoals(state: ExecutionState): ExecutionState {
    let next = state;
    for (const p of next.goal.predicates) {
      if (!next.satisfiedGoals.includes(p.id) && p.evaluate(next)) {
        next = this.stateManager.markGoalSatisfied(next, p.id);
      }
    }
    return next;
  }

  private buildContext(state: ExecutionState): string {
    const recovery =
      state.recovery.level > 0 || state.recovery.reason ? buildRecoveryContext(state, "RECOVERY") : undefined;
    const raw = compileContext({
      systemPolicy: DEFAULT_POLICY,
      stateProjection: JSON.stringify(state.facts),
      memory: [],
      recovery,
      recentTurns: [],
    });
    return raw.length > 0 ? raw : FALLBACK_CONTEXT;
  }

  private withLiveBudgets(state: ExecutionState): ExecutionState {
    return { ...state, budgets: { ...this.budgets.get() } };
  }

  async runTurn(input: Record<string, unknown>): Promise<RunOutcome> {
    let state = createInitialState("exec-1", this.deps.budgets);
    state = this.stateManager.applyUserInput(state, Object.fromEntries(
      Object.entries(input).map(([k, v]) => [k, { value: v, source: "USER", confidence: "EXPLICIT" as const }]),
    ));

    while (this.budgets.hasCapacity()) {
      this.budgets.spendTurn();
      state = this.withLiveBudgets(state);
      const prevState = deepClone(state);
      const proposal = await this.deps.llm.plan(this.buildContext(state));
      this.traces.record({
        executionId: state.executionId,
        phase: "LLM_PROPOSAL",
        timestamp: new Date().toISOString(),
        model: { name: "llm", latencyMs: 0, inputTokens: 0, outputTokens: 0 },
      });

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
            return {
              status: "ABORTED",
              state: this.withLiveBudgets(state),
              reason: d.type === "ESCALATE" ? d.reason : "validation failed",
            };
          }
          const goal: GoalState = { predicates, utility: 0, specId: "spec-1" };
          state = this.stateManager.setGoal(state, goal);
          continue;
        }
        return { status: "ABORTED", state: this.withLiveBudgets(state), reason: "invalid goal spec" };
      }

      if (proposal.type === "tool_call" && proposal.tool) {
        const executor = this.deps.tools.get(proposal.tool);
        if (!executor) {
          state = this.stateManager.applyToolFailure(state, {
            id: `f${state.failures.length}`, type: "IMPOSSIBLE", tool: proposal.tool,
            signature: "", reason: `unknown tool: ${proposal.tool}`, timestamp: new Date().toISOString(),
          });
          const d = this.recovery.decide(state, state.progress);
          if (d.type === "ESCALATE" || d.type === "ABORT") {
            return { status: "ABORTED", state: this.withLiveBudgets(state), reason: d.reason };
          }
          if (d.type === "RECOVER") {
            state = this.stateManager.enterRecovery(this.withLiveBudgets(state), d.reason);
          }
          continue;
        }
        this.budgets.spendToolCall();
        state = this.withLiveBudgets(state);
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

      state = this.satisfyGoals(state);
      const progress = evaluateProgress(prevState, state);
      state = this.stateManager.recordProgress(state, progress);
      const decision = this.recovery.decide(state, progress);

      if (decision.type === "DONE") return { status: "DONE", state: this.withLiveBudgets(state) };
      if (decision.type === "ESCALATE") {
        return { status: "ESCALATED", state: this.withLiveBudgets(state), intent: { reason: decision.reason } };
      }
      if (decision.type === "ABORT") {
        return { status: "ABORTED", state: this.withLiveBudgets(state), reason: decision.reason };
      }
      if (decision.type === "RECOVER") {
        state = this.stateManager.enterRecovery(this.withLiveBudgets(state), decision.reason);
        continue;
      }
    }

    return { status: "ESCALATED", state: this.withLiveBudgets(state), intent: { reason: "budget exhausted" } };
  }
}
