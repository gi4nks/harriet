import { readFileSync as nodeReadFileSync } from "node:fs";
import { homedir } from "node:os";
import { createHostRuntime, type HostDecision, type HostRuntime, type HostRuntimeDeps } from "../runtime/host-runtime.js";

export type AntigravityEvent =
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

export interface AntigravityPayload {
  conversationId?: string;
  session_id?: string;
  workspacePaths?: string[];
  cwd?: string;
  transcriptPath?: string;
  prompt?: string;
  lastAssistantMessage?: string;
  last_assistant_message?: string;
  stop_hook_active?: boolean;
  permission_mode?: string;
  toolCall?: {
    name?: string;
    args?: Record<string, unknown>;
  };
  toolResult?: {
    isError?: boolean;
    error?: string;
  };
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  is_error?: boolean;
  error?: string;
}

export interface AntigravityAdapterDeps extends HostRuntimeDeps {
  readFileSync?: (p: string) => string;
}

function normalizeAntigravityEvent(
  event: AntigravityEvent,
): "SessionStart" | "UserPromptSubmit" | "PreToolUse" | "PostToolUse" | "Stop" {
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

function mapAntigravityTool(name: string): string {
  switch (name) {
    case "run_command":
      return "Bash";
    case "view_file":
    case "read_file":
      return "Read";
    case "write_to_file":
    case "write_file":
    case "replace_file_content":
    case "multi_replace_file_content":
    case "edit_file":
      return "Edit";
    default:
      return name;
  }
}

function normalizeAntigravityArgs(rawName: string, rawArgs: Record<string, unknown> | undefined): Record<string, unknown> {
  const args = { ...(rawArgs ?? {}) };
  if (rawName === "run_command" && typeof args.CommandLine === "string" && args.command === undefined) {
    args.command = args.CommandLine;
  }
  if (args.path === undefined) {
    const candidate = args.Path ?? args.AbsolutePath ?? args.TargetFile ?? args.file_path;
    if (typeof candidate === "string") args.path = candidate;
  }
  return args;
}

function extractLatestPlannerResponse(
  transcriptPath: string | undefined,
  homeDir: string,
  readFile: (p: string) => string,
): string {
  if (!transcriptPath) return "";
  try {
    const resolved = transcriptPath.replace(/^~(?=\/)/, homeDir);
    const raw = readFile(resolved);
    const lines = raw.split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const parsed = JSON.parse(lines[i]!) as { type?: unknown; content?: unknown };
        if (parsed.type === "PLANNER_RESPONSE" && typeof parsed.content === "string") {
          return parsed.content;
        }
      } catch {
        // skip invalid line
      }
    }
  } catch {
    // unreadable transcript fails open
  }
  return "";
}

export function handleAntigravityEvent(
  event: AntigravityEvent,
  payload: AntigravityPayload,
  runtimeOrDeps: HostRuntime | AntigravityAdapterDeps = {},
): HostDecision {
  const isRuntime = "handle" in runtimeOrDeps;
  const runtime: HostRuntime = isRuntime ? runtimeOrDeps : createHostRuntime(runtimeOrDeps);
  const deps = isRuntime ? {} : runtimeOrDeps;
  const canonical = normalizeAntigravityEvent(event);
  const session = payload.conversationId ?? payload.session_id ?? "default";
  const cwd = payload.cwd ?? (Array.isArray(payload.workspacePaths) ? payload.workspacePaths[0] : undefined);

  if (canonical === "SessionStart") {
    return runtime.handle({ type: "session_start", host: "antigravity", session, cwd });
  }

  if (canonical === "UserPromptSubmit") {
    return runtime.handle({
      type: "prompt",
      host: "antigravity",
      session,
      cwd,
      prompt: payload.prompt ?? "",
    });
  }

  const rawToolName = payload.toolCall?.name ?? payload.tool_name ?? "Bash";
  const mappedTool = mapAntigravityTool(rawToolName);
  const mappedArgs = normalizeAntigravityArgs(rawToolName, payload.toolCall?.args ?? payload.tool_input);

  if (canonical === "PreToolUse") {
    return runtime.handle({
      type: "pre_tool",
      host: "antigravity",
      session,
      cwd,
      tool: mappedTool,
      args: mappedArgs,
      permission_mode: payload.permission_mode,
    });
  }

  if (canonical === "PostToolUse") {
    const failed = Boolean(payload.toolResult?.isError || payload.is_error || payload.toolResult?.error || payload.error);
    const sig = payload.toolResult?.error ?? payload.error;
    return runtime.handle({
      type: "post_tool",
      host: "antigravity",
      session,
      cwd,
      tool: mappedTool,
      args: mappedArgs,
      ok: !failed,
      signature: failed ? (sig ?? "tool failed") : undefined,
    });
  }

  const explicitReply = payload.lastAssistantMessage ?? payload.last_assistant_message;
  const replyText = explicitReply
    || extractLatestPlannerResponse(
      payload.transcriptPath,
      deps.homeDir ?? homedir(),
      deps.readFileSync ?? ((p) => nodeReadFileSync(p, "utf8")),
    );

  return runtime.handle({
    type: "stop",
    host: "antigravity",
    session,
    cwd,
    replyText,
    stopContinuations: payload.stop_hook_active ? 1 : 0,
  });
}

export function serializeAntigravity(
  decision: HostDecision,
  event: AntigravityEvent = "PreToolUse",
): { stdout: string; exitCode: number } {
  const canonical = normalizeAntigravityEvent(event);

  if (decision.kind === "pass") {
    return { stdout: "{}", exitCode: 0 };
  }
  if (decision.kind === "block") {
    return {
      stdout: JSON.stringify({
        decision: canonical === "Stop" ? "continue" : "deny",
        reason: decision.reason ?? "Blocked by Harriet policy",
      }),
      exitCode: 0,
    };
  }
  if (decision.kind === "rewrite") {
    return {
      stdout: JSON.stringify({ decision: "allow", updatedInput: decision.updatedInput ?? {} }),
      exitCode: 0,
    };
  }
  if (canonical === "Stop") {
    return {
      stdout: JSON.stringify({ decision: "continue", reason: decision.text ?? "" }),
      exitCode: 0,
    };
  }
  return {
    stdout: JSON.stringify({ additionalContext: decision.text ?? "" }),
    exitCode: 0,
  };
}
