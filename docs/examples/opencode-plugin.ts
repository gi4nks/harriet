import { execFileSync } from "node:child_process";

export function runHarrietHook(event: string, payload: unknown): unknown {
  const out = execFileSync("harriet", ["on", "--host", "opencode", event], {
    input: JSON.stringify(payload ?? {}),
    encoding: "utf8",
  });
  return JSON.parse(out || "{}");
}
