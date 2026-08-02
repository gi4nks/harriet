import { ExecutionState, Fact } from "../types.js";

function stableStringify(value: unknown): string {
  if (value === null) return "null";
  if (typeof value !== "object") {
    if (typeof value === "string") return JSON.stringify(value);
    return String(value);
  }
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
    const prefix = ref.split(".")[0] ?? "";
    const arr = bySchema.get(prefix) ?? [];
    arr.push(ref);
    bySchema.set(prefix, arr);
  }
  let newCount = 0;
  for (const f of newVerifiedFacts(prev, next)) {
    const path = f.schemaPath ?? "";
    if (relevantKeys.has(path)) { newCount += 1; continue; }
    const prefix = path.split(".")[0] ?? "";
    const candidates = bySchema.get(prefix) ?? [];
    if (candidates.some((c) => path === c || path.startsWith(c))) newCount += 1;
  }
  return newCount / Math.max(1, relevant.size);
}
