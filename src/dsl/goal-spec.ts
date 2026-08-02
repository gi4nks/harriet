export type GoalOperator =
  | "fact_equals" | "fact_verified" | "fact_exists"
  | "entity_found" | "constraint_satisfied" | "goal_dependency";

export interface GoalSpecPredicate {
  id: string;
  weight: number;
  op: GoalOperator;
  fact?: string;
  value?: unknown;
  entity?: string;
  count?: number;
  constraint?: string;
  on?: string;
}

export interface GoalSpec {
  predicates: GoalSpecPredicate[];
}

export interface CompileError {
  path: string;
  message: string;
  expected: string;
  actual: string;
}

type Result = GoalSpec | CompileError[];

interface OpRule {
  args: Array<"fact" | "value" | "entity" | "count" | "constraint" | "on">;
}

const OP_RULES: Record<GoalOperator, OpRule> = {
  fact_equals: { args: ["fact", "value"] },
  fact_verified: { args: ["fact"] },
  fact_exists: { args: ["fact"] },
  entity_found: { args: ["entity", "count"] },
  constraint_satisfied: { args: ["constraint"] },
  goal_dependency: { args: ["on"] },
};

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null;
}

export function parseGoalSpec(json: unknown): Result {
  const errors: CompileError[] = [];
  if (!isRecord(json) || !Array.isArray(json.predicates)) {
    return [{ path: "predicates", message: "must be an array", expected: "GoalSpecPredicate[]", actual: String(json) }];
  }

  const predicates: GoalSpecPredicate[] = [];
  json.predicates.forEach((p, i) => {
    const path = `predicates[${i}]`;
    if (!isRecord(p)) {
      errors.push({ path, message: "not an object", expected: "GoalSpecPredicate", actual: String(p) });
      return;
    }
    const op = p.op as GoalOperator;
    if (typeof op !== "string" || !(op in OP_RULES)) {
      errors.push({ path: `${path}.op`, message: "unknown operator", expected: Object.keys(OP_RULES).join("|"), actual: String(p.op) });
      return;
    }
    if (typeof p.id !== "string" || typeof p.weight !== "number") {
      errors.push({ path, message: "missing id or weight", expected: "{id:string, weight:number}", actual: String(p) });
      return;
    }
    const rule = OP_RULES[op];
    for (const arg of rule.args) {
      if (p[arg] === undefined) {
        errors.push({ path: `${path}.${arg}`, message: "missing required argument", expected: arg, actual: "undefined" });
      }
    }
    if (op === "entity_found" && typeof p.count !== "number" && p.count !== undefined) {
      errors.push({ path: `${path}.count`, message: "type mismatch", expected: "number", actual: typeof p.count });
    }
    predicates.push({
      id: p.id as string,
      weight: p.weight as number,
      op,
      fact: p.fact as string | undefined,
      value: p.value,
      entity: p.entity as string | undefined,
      count: p.count as number | undefined,
      constraint: p.constraint as string | undefined,
      on: p.on as string | undefined,
    });
  });

  return errors.length > 0 ? errors : { predicates };
}
