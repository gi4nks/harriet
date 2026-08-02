import { FailureRecord } from "../types.js";
import { predicateSignature as strategySignature } from "../dsl/compiler.js";

export function failureSignature(f: FailureRecord): string {
  const tool = f.tool ?? "";
  const normalizedFields = typeof f.signature === "string" ? f.signature.split(",").sort().join(",") : "";
  return `${f.type}:${tool}:${normalizedFields}`;
}

export { strategySignature, strategySignature as predicateSignature };
