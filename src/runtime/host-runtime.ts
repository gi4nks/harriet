import { loadHarrietConfig, type RuleConfigIo } from "../config/rules.js";
import { resolveCacheDir, resolveStateDir } from "../config/paths.js";
import type { HarrietConfig } from "../config/schema.js";
import { collectCachedFacts, invalidateFactsCache, cachePath, warmFactsCache, type CacheIo, defaultCacheIo } from "../core/facts-cache.js";
import { collectTurnFacts, type Io } from "../core/facts.js";
import {
  appendRow,
  compileOpenState,
  defaultLedgerIo,
  ledgerFilePath,
  readRows,
  recordToolResult,
  type LedgerIo,
  type LedgerRecord,
} from "../core/ledger.js";
import { runTool, runTurn } from "../core/orchestrator.js";
import { ENFORCEMENT, emittedFromHistory, type Action, type HostId, type Rule, type Strength } from "../core/policy.js";
import { isTestCommand } from "../core/test-commands.js";
import type { FactInput } from "../core/triage.js";

export type CanonicalEvent =
  | { type: "session_start"; host: HostId; session: string; cwd?: string; source?: string }
  | { type: "pre_compact"; host: HostId; session: string; cwd?: string }
  | {
      type: "prompt";
      host: HostId;
      session: string;
      cwd?: string;
      turnId?: number | string;
      prompt: string;
      history?: string[];
      facts?: FactInput;
    }
  | {
      type: "pre_tool";
      host: HostId;
      session: string;
      cwd?: string;
      turnId?: number | string;
      tool: string;
      args: Record<string, unknown>;
      permission_mode?: string;
    }
  | {
      type: "post_tool";
      host: HostId;
      session: string;
      cwd?: string;
      tool: string;
      args?: Record<string, unknown>;
      ok: boolean;
      signature?: string;
    }
  | {
      type: "stop";
      host: HostId;
      session: string;
      cwd?: string;
      turnId?: number | string;
      replyText?: string;
      stopContinuations?: number;
      facts?: FactInput;
    };

export interface HostDecision {
  kind: "pass" | "context" | "block" | "rewrite";
  text?: string;
  reason?: string;
  updatedInput?: Record<string, unknown>;
  actions: Action[];
  observedActions: Action[];
  rows: LedgerRecord[];
  configError?: string;
}

export interface HostRuntimeDeps {
  config?: HarrietConfig;
  rules?: Rule[];
  globalSource?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  configIo?: RuleConfigIo;
  ledgerIo?: LedgerIo;
  ledgerPath?: string;
  factsIo?: Io;
  cacheIo?: CacheIo;
  cacheRoot?: string;
  now?: () => Date;
  observeOnly?: boolean;
  onError?: (message: string) => void;
}

export interface HostRuntime {
  handle: (event: CanonicalEvent) => HostDecision;
  getEmitted: () => Set<string>;
}

const STRENGTH_RANK: Record<Strength, number> = { block: 0, "anchor-nudge": 1, pass: 2 };

export function formatActionTag(a: Action): string {
  const body = a.text ?? (a.textRef ? `see ${a.textRef}` : a.obligation ?? a.reason ?? "");
  return `[harriet:${a.ruleId}]${body ? " " + body : ""}`;
}

export function canonicalToolForRule(name: string): string {
  const lower = name.toLowerCase();
  if (lower === "bash" || lower === "run_command" || lower === "shell") return "Bash";
  if (lower === "read" || lower === "read_file" || lower === "view_file") return "Read";
  if (
    lower === "apply_patch"
    || lower === "write_file"
    || lower === "write_to_file"
    || lower === "edit_file"
    || lower === "replace_file_content"
    || lower === "multi_replace_file_content"
  ) {
    return "Edit";
  }
  return name;
}

export function canonicalToolForLedger(name: string): string {
  const lower = name.toLowerCase();
  if (
    lower === "apply_patch"
    || lower === "write"
    || lower === "edit"
    || lower === "multiedit"
    || lower === "write_file"
    || lower === "write_to_file"
    || lower === "edit_file"
    || lower === "replace_file_content"
    || lower === "multi_replace_file_content"
    || lower === "notebookedit"
  ) {
    return "edit";
  }
  if (lower === "bash" || lower === "run_command" || lower === "shell") return "bash";
  return lower;
}

function commandFromArgs(args: Record<string, unknown> | undefined): unknown {
  if (!args) return undefined;
  return args.command ?? args.cmd ?? args.CommandLine;
}

function actionsToHostDecision(
  actions: Action[],
  observedActions: Action[],
  rows: LedgerRecord[],
  host: HostId,
  args?: Record<string, unknown>,
): HostDecision {
  const blocks: Action[] = [];
  const contexts: Action[] = [];

  for (const a of actions) {
    const strength = ENFORCEMENT[a.kind][host];
    if (strength === "block") blocks.push(a);
    else if (strength === "anchor-nudge") contexts.push(a);
  }

  if (blocks.length > 0) {
    blocks.sort((a, b) => STRENGTH_RANK[ENFORCEMENT[a.kind][host]] - STRENGTH_RANK[ENFORCEMENT[b.kind][host]]);
    const deny = blocks.find((a) => a.kind !== "gate_rewrite");
    if (deny) {
      return {
        kind: "block",
        reason: deny.reason ?? deny.obligation ?? `[harriet:${deny.ruleId}]`,
        actions,
        observedActions,
        rows,
      };
    }
    const rw = blocks.find((a) => a.kind === "gate_rewrite" && a.rewrite);
    if (rw?.rewrite) {
      return {
        kind: "rewrite",
        updatedInput: { ...(args ?? {}), [rw.rewrite.key]: rw.rewrite.value },
        actions,
        observedActions,
        rows,
      };
    }
  }

  if (contexts.length > 0) {
    return {
      kind: "context",
      text: contexts.map(formatActionTag).join("\n"),
      actions,
      observedActions,
      rows,
    };
  }

  return { kind: "pass", actions, observedActions, rows };
}

export function createHostRuntime(deps: HostRuntimeDeps = {}): HostRuntime {
  const emittedSession = new Set<string>();
  const clock = deps.now ?? (() => new Date());
  const ledgerIo = deps.ledgerIo ?? defaultLedgerIo;
  const cacheIo = deps.cacheIo ?? defaultCacheIo;

  const resolveEffective = (cwd?: string): { config: HarrietConfig; rules: Rule[]; error?: string } => {
    if (deps.config) {
      return { config: deps.config, rules: deps.rules ?? deps.config.rules };
    }
    const loaded = loadHarrietConfig({
      cwd,
      homeDir: deps.homeDir,
      env: deps.env,
      io: deps.configIo,
      globalSource: deps.globalSource,
    });
    if (loaded.errors.length > 0) {
      const msg = loaded.errors.join("; ");
      deps.onError?.(msg);
      return { config: loaded.config, rules: [], error: msg };
    }
    return { config: loaded.config, rules: deps.rules ?? loaded.rules };
  };

  const resolvePaths = (config: HarrietConfig, session: string, nowDate: Date) => {
    const ledgerPath = deps.ledgerPath ?? ledgerFilePath(
      resolveStateDir({ configured: config.storage.stateDir, homeDir: deps.homeDir, env: deps.env }),
      nowDate,
    );
    const cacheDir = deps.cacheRoot ?? resolveCacheDir({
      configured: config.storage.cacheDir,
      homeDir: deps.homeDir,
      env: deps.env,
    });
    const cPath = cachePath(session || "default", cacheDir);
    return { ledgerPath, cPath };
  };

  return {
    getEmitted: () => emittedSession,

    handle(event: CanonicalEvent): HostDecision {
      const nowDate = clock();
      const nowIso = nowDate.toISOString();
      const session = event.session || "default";
      const { config, rules, error } = resolveEffective(event.cwd);
      if (error) {
        return { kind: "pass", actions: [], observedActions: [], rows: [], configError: error };
      }

      const observeOnly = deps.observeOnly ?? config.mode === "observe";
      const { ledgerPath, cPath } = resolvePaths(config, session, nowDate);

      if (event.type === "session_start" || event.type === "pre_compact") {
        const rows = ledgerIo.existsSync(ledgerPath) ? readRows(ledgerIo, ledgerPath) : [];
        const summary = compileOpenState(rows, { session, limit: config.limits.openStateMaxChars });
        if (!summary || summary === "no open obligations") {
          return { kind: "pass", actions: [], observedActions: [], rows: [] };
        }
        return { kind: "context", text: summary, actions: [], observedActions: [], rows: [] };
      }

      if (event.type === "post_tool") {
        const tool = canonicalToolForLedger(event.tool);
        const rows: LedgerRecord[] = [];
        rows.push(
          recordToolResult(ledgerIo, ledgerPath, {
            session,
            host: event.host,
            tool,
            ok: event.ok,
            signature: event.signature,
            now: nowIso,
          }),
        );
        const cmd = commandFromArgs(event.args);
        if (tool === "bash" && event.ok && isTestCommand(cmd, config.detection.testCommands)) {
          const testRow: LedgerRecord = {
            ts: nowIso,
            host: event.host,
            session,
            event: "test_run",
            band: "PASS",
            action: "test_run",
            bytes_injected: 0,
            outcome: "pass",
            tool,
          };
          appendRow(ledgerIo, ledgerPath, testRow);
          rows.push(testRow);
        }
        invalidateFactsCache(cPath, cacheIo);
        return { kind: "pass", actions: [], observedActions: [], rows };
      }

      if (event.type === "pre_tool") {
        const ledgerFacts = collectTurnFacts({
          cwd: event.cwd,
          ledgerPath,
          sessionId: session,
          paths: config.paths,
          locales: config.detection.locales,
          includeGit: false,
          io: deps.factsIo,
        });
        const tool = canonicalToolForRule(event.tool);
        const out = runTool(
          {
            tool,
            args: event.args,
            host: event.host,
            session,
            turnId: event.turnId ?? 0,
            permission_mode: event.permission_mode,
            sameFailureCount: ledgerFacts.sameFailureCount,
            editsSinceTest: ledgerFacts.editsSinceTest,
          },
          {
            rules,
            observeOnly,
            ledger: { io: ledgerIo, path: ledgerPath, now: nowIso },
          },
        );
        return actionsToHostDecision(out.actions, out.observedActions, out.rows, event.host, event.args);
      }

      if (event.type === "prompt") {
        const collected = collectCachedFacts({
          cwd: event.cwd,
          prompt: event.prompt,
          history: event.history,
          ledgerPath,
          sessionId: session,
          paths: config.paths,
          locales: config.detection.locales,
          substantiveThreshold: config.detection.substantiveDiffLines,
          gitTimeoutMs: config.limits.gitTimeoutMs,
          io: deps.factsIo,
          cachePath: cPath,
          cacheIo,
          ttlMs: config.limits.factsCacheTtlMs,
          now: nowDate.getTime(),
        }).facts;
        const facts: FactInput = { ...collected, ...(event.facts ?? {}) };
        const emitted = new Set([...emittedFromHistory(facts.sessionHistory ?? []), ...emittedSession]);
        const out = runTurn(
          {
            event: "prompt",
            prompt: event.prompt,
            host: event.host,
            session,
            turnId: event.turnId ?? 0,
            facts,
          },
          {
            rules,
            observeOnly,
            locales: config.detection.locales,
            clarifyDeicticTokens: config.limits.clarifyDeicticTokens,
            budgets: {
              maxContinuations: config.limits.maxContinuations,
              nudgeBytes: config.limits.nudgeBudgetBytes,
            },
            ledger: { io: ledgerIo, path: ledgerPath, now: nowIso },
            emitted,
          },
        );
        for (const a of out.actions) emittedSession.add(a.dedupeKey);
        return actionsToHostDecision(out.actions, out.observedActions, out.rows, event.host);
      }

      // stop event
      const liveFacts = collectTurnFacts({
        cwd: event.cwd,
        ledgerPath,
        sessionId: session,
        paths: config.paths,
        locales: config.detection.locales,
        replyText: event.replyText,
        substantiveThreshold: config.detection.substantiveDiffLines,
        gitTimeoutMs: config.limits.gitTimeoutMs,
        io: deps.factsIo,
      });
      warmFactsCache({
        facts: liveFacts,
        path: cPath,
        io: cacheIo,
        now: nowDate.getTime(),
        ledgerPath,
        factsIo: deps.factsIo,
      });
      const facts: FactInput = { ...liveFacts, ...(event.facts ?? {}) };
      const emitted = new Set([...emittedFromHistory(facts.sessionHistory ?? []), ...emittedSession]);
      const out = runTurn(
        {
          event: "stop",
          prompt: event.replyText ?? "",
          host: event.host,
          session,
          turnId: event.turnId ?? 0,
          facts,
          stopContinuations: event.stopContinuations ?? 0,
        },
        {
          rules,
          observeOnly,
          locales: config.detection.locales,
          clarifyDeicticTokens: config.limits.clarifyDeicticTokens,
          budgets: {
            maxContinuations: config.limits.maxContinuations,
            nudgeBytes: config.limits.nudgeBudgetBytes,
          },
          ledger: { io: ledgerIo, path: ledgerPath, now: nowIso },
          emitted,
        },
      );
      for (const a of out.actions) emittedSession.add(a.dedupeKey);
      return actionsToHostDecision(out.actions, out.observedActions, out.rows, event.host);
    },
  };
}
