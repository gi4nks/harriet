import { execFileSync } from "node:child_process";

export function runHarrietExtension(event: string, payload: unknown): unknown {
  const out = execFileSync("harriet", ["on", "--host", "pi", event], {
    input: JSON.stringify(payload ?? {}),
    encoding: "utf8",
  });
  return JSON.parse(out || "{}");
}
