import { createHostRuntime, type HostDecision, type HostRuntime, type HostRuntimeDeps } from "../runtime/host-runtime.js";

export type ClaudeCodeEvent =
  | "SessionStart"
  | "UserPromptSubmit"
  | "PreToolUse"
  | "PostToolUse"
  | "Stop"
  | "session_start"
  | "prompt"
  | "pre_tool"
  | "post_tool"
  | "stop";

export interface ClaudeCodePayload {
  session_id?: string;
  cwd?: string;
  prompt?: string;
  source?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_response?: { is_error?: boolean; error?: string; content?: string } | Record<string, unknown>;
  is_error?: boolean;
  error?: string;
  stop_hook_active?: boolean;
  last_assistant_message?: string;
  permission_mode?: string;
  turn_id?: number | string;
}

function normalizeClaudeToolInput(input: Record<string, unknown> | undefined): Record<string, unknown> {
  const args = { ...(input ?? {}) };
  if (args.path === undefined && typeof args.file_path === "string") {
    args.path = args.file_path;
  }
  if (args.command === undefined && typeof args.cmd === "string") {
    args.command = args.cmd;
  }
  return args;
}

function claudeHookEventName(event: ClaudeCodeEvent): "SessionStart" | "UserPromptSubmit" | "PreToolUse" | "PostToolUse" | "Stop" {
  switch (event) {
    case "SessionStart":
    case "session_start":
      return "SessionStart";
    case "UserPromptSubmit":
    case "prompt":
      return "UserPromptSubmit";
    case "PreToolUse":
    case "pre_tool":
      return "PreToolUse";
    case "PostToolUse":
    case "post_tool":
      return "PostToolUse";
    case "Stop":
    case "stop":
      return "Stop";
  }
}

export function handleClaudeCodeEvent(
  event: ClaudeCodeEvent,
  payload: ClaudeCodePayload,
  runtimeOrDeps: HostRuntime | HostRuntimeDeps = {},
): HostDecision {
  const runtime: HostRuntime = "handle" in runtimeOrDeps ? runtimeOrDeps : createHostRuntime(runtimeOrDeps);
  const canonical = claudeHookEventName(event);
  const session = payload.session_id ?? "default";
  const cwd = payload.cwd;

  if (canonical === "SessionStart") {
    return runtime.handle({ type: "session_start", host: "claude-code", session, cwd, source: payload.source });
  }
  if (canonical === "UserPromptSubmit") {
    return runtime.handle({
      type: "prompt",
      host: "claude-code",
      session,
      cwd,
      turnId: payload.turn_id,
      prompt: payload.prompt ?? "",
    });
  }
  if (canonical === "PreToolUse") {
    return runtime.handle({
      type: "pre_tool",
      host: "claude-code",
      session,
      cwd,
      turnId: payload.turn_id,
      tool: payload.tool_name ?? "Bash",
      args: normalizeClaudeToolInput(payload.tool_input),
      permission_mode: payload.permission_mode,
    });
  }
  if (canonical === "PostToolUse") {
    const resp = payload.tool_response;
    const isErr = Boolean(
      payload.is_error
      || payload.error
      || (resp && typeof resp === "object" && ("is_error" in resp ? resp.is_error : false))
      || (resp && typeof resp === "object" && "error" in resp && resp.error !== undefined),
    );
    const sig = payload.error
      ?? (resp && typeof resp === "object" && typeof (resp as { error?: unknown }).error === "string"
        ? String((resp as { error: string }).error)
        : undefined);
    return runtime.handle({
      type: "post_tool",
      host: "claude-code",
      session,
      cwd,
      tool: payload.tool_name ?? "Bash",
      args: normalizeClaudeToolInput(payload.tool_input),
      ok: !isErr,
      signature: isErr ? (sig ?? "tool failed") : undefined,
    });
  }

  return runtime.handle({
    type: "stop",
    host: "claude-code",
    session,
    cwd,
    turnId: payload.turn_id,
    replyText: payload.last_assistant_message ?? "",
    stopContinuations: payload.stop_hook_active ? 1 : 0,
  });
}

export function serializeClaudeCode(
  decision: HostDecision,
  event: ClaudeCodeEvent = "UserPromptSubmit",
): { stdout: string; exitCode: number } {
  const hookName = claudeHookEventName(event);

  if (decision.kind === "pass") {
    return { stdout: "{}", exitCode: 0 };
  }

  if (decision.kind === "block") {
    if (hookName === "PreToolUse") {
      return {
        stdout: JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: decision.reason ?? "Blocked by Harriet policy",
          },
        }),
        exitCode: 0,
      };
    }
    return {
      stdout: JSON.stringify({ decision: "block", reason: decision.reason ?? "Blocked by Harriet policy" }),
      exitCode: 0,
    };
  }

  if (decision.kind === "rewrite") {
    return {
      stdout: JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "allow",
          updatedInput: decision.updatedInput ?? {},
        },
      }),
      exitCode: 0,
    };
  }

  if (hookName === "Stop") {
    return {
      stdout: JSON.stringify({ decision: "block", reason: decision.text ?? "" }),
      exitCode: 0,
    };
  }

  return {
    stdout: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: hookName,
        additionalContext: decision.text ?? "",
      },
    }),
    exitCode: 0,
  };
}
