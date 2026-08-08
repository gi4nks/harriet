import { ExecutionState, Fact, GoalPredicate } from "../types.js";
import { ToolMetadata } from "../tools/metadata.js";
import { CompileError, GoalSpec, GoalSpecPredicate } from "./goal-spec.js";

export interface CompileContext {
  knownFacts: Set<string>;
  toolProduces: Set<string>;
  knownEntities: Set<string>;
  knownConstraints: Set<string>;
}

export function buildCompileContext(tools: ToolMetadata[], userFacts: string[], constraintIds: string[] = []): CompileContext {
  // Tools without `produces` expose a generic fact key `${tool}.result`.
  const toolProduces = new Set(
    tools.flatMap((t) => (t.produces.length > 0 ? t.produces : [`${t.name}.result`])),
  );
  return {
    knownFacts: new Set(userFacts),
    toolProduces,
    knownEntities: new Set(tools.flatMap((t) => t.produces.map((p) => p.split(".")[0] ?? p))),
    knownConstraints: new Set(constraintIds),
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
