# SPEC-002: GoalSpec DSL & Compiler

- **ID**: SPEC-002
- **Cluster**: DSL
- **Status**: Implemented (baseline)
- **Date**: 2026-08-08
- **Source**: reverse-engineered from code (files listed in §8)

## 1. Purpose
The only language the LLM uses to say "what does done look like". GoalSpec is a
JSON structure of predicates that the compiler turns into pure `(state) => boolean`
functions, bound at compile time against known facts, tool outputs, entities and
constraints. Anything unbound → structured `CompileError[]` → REPAIR path.

## 2. Scope
- **In scope**: predicate operators, parse, compile-time binding, signatures.
- **Out of scope**: how the LLM produces the spec (SPEC-009), how progress
  evaluates satisfied predicates (SPEC-003).
- **Entry points**: `parseGoalSpec`, `compileGoalSpec`, `buildCompileContext`,
  `predicateSignature` (all exported via index.ts).

## 3. Data Model
- `GoalOperator` (src/dsl/goal-spec.ts:1): `fact_equals | fact_verified |
  fact_exists | entity_found | constraint_satisfied | goal_dependency`.
- `GoalSpecPredicate` (src/dsl/goal-spec.ts:5): `{ id, weight, op, fact?, value?,
  entity?, count?, constraint?, on? }`.
- `GoalSpec` (src/dsl/goal-spec.ts:17): `{ predicates: GoalSpecPredicate[] }`.
- `CompileError` (src/dsl/goal-spec.ts:21): `{ path, message, expected, actual }`.
- `CompiledGoalPredicate` = `GoalPredicate` (src/types.ts:84): `{ id, weight,
  evaluate(state) => boolean, signature, factRefs }`.
- `CompileContext` (src/dsl/compiler.ts:5): knownFacts, toolProduces,
  knownEntities, knownConstraints.

## 4. Flows

### 4.1 Happy path
1. LLM text → `parseGoalSpec(json)` (src/dsl/goal-spec.ts:47) validates the shape.
2. Orchestrator builds `CompileContext` via `buildCompileContext(tools, facts,
   constraintIds)` (src/dsl/compiler.ts:12) — tools without `produces` get the
   generic key `${tool}.result` (line 15).
3. `compileGoalSpec` compiles each predicate (src/dsl/compiler.ts:104):
   - `fact_equals` → `facts[fact].value === value` (line 44-56)
   - `fact_verified` → `facts[fact].confidence === "VERIFIED"` (line 57-65)
   - `fact_exists` → `!!facts[fact]` (line 66-74)
   - `entity_found` → count of verified facts with `schemaPath === entity` ≥ count (line 75-84)
   - `constraint_satisfied` → `constraints.find(id).satisfied` (line 85-93)
   - `goal_dependency` → `satisfiedGoals.includes(on)` (line 94-100)
4. Each compiled predicate gets `signature = predicateSignature(p)` — a canonical
   `op:fact:value:entity:count:constraint:on` string (src/dsl/compiler.ts:25-27).

### 4.2 Edge cases & error handling
- Unbound fact/entity/constraint → `CompileError` with `message: "unbound …"`
  and the predicate is dropped (src/dsl/compiler.ts:36-41, 45/58/67/76/86).
- Non-object spec / malformed → parse error result (src/dsl/goal-spec.ts:47).
- The orchestrator routes any compile errors through
  `RecoveryController.handleValidationFailure` → REPAIR with structured feedback
  (src/orchestrator.ts:299-311).

## 5. Invariants & Business rules
- Predicates are pure functions of state — no side effects, no LLM.
- A predicate referencing an unknown fact is REJECTED at compile time (never
  silently false at runtime).
- The compile context is built from the ACTUAL tool metadata, so the model cannot
  hallucinate fact keys that no tool can produce.

## 6. UI / UX surface
None — library. Surface = error objects consumed by the REPAIR prompt.

## 7. Acceptance criteria (Given/When/Then)
- **G1**: Given a `fact_equals` predicate on a known fact, When `compileGoalSpec`
  runs, Then a `GoalPredicate` with `evaluate` returning true iff the fact value
  matches is produced (src/dsl/compiler.ts:44-56).
- **G2**: Given a predicate referencing an unknown fact, When `compileGoalSpec`
  runs, Then an error `{ message: "unbound fact", … }` is returned and the
  predicate is not compiled (src/dsl/compiler.ts:36-41).
- **G3**: Given a tool WITHOUT `produces` metadata, When `buildCompileContext`
  runs, Then `${toolName}.result` is in `toolProduces` (src/dsl/compiler.ts:14-16).
- **G4**: Given two semantically identical predicates with different ids, When
  `predicateSignature` runs, Then the signatures are equal (op:fact:value…)
  (src/dsl/compiler.ts:25-27).
- **G5**: Given `goal_dependency` on `g1`, When evaluated on a state where `g1`
  is satisfied, Then the predicate is true (src/dsl/compiler.ts:94-100).

## 8. Key implementation map
| Concern | File(s) |
|---|---|
| DSL types + parse | src/dsl/goal-spec.ts:1-47 |
| Compile context + signature + compileGoalSpec | src/dsl/compiler.ts:12-112 |
| Compiled predicate type | src/types.ts:84-90 |

## 9. Open questions / discrepancies
- `compileOne` returns `null` on error and the error is pushed to `errors`; the
  orchestrator treats ANY error as REPAIR (src/orchestrator.ts:299-311) — a
  predicate mix of valid+invalid is fully rejected, not partially applied.
- `goal_dependency` does not call `bound(...)` for its `on` target (line 94-100):
  an unbound goal id compiles fine and evaluates against `satisfiedGoals`.

## 10. Related
- SPEC-008 (orchestrator wiring), SPEC-009 (proposal parsing), SPEC-003
  (satisfied predicates drive progress). Tests: dsl/goal-spec.test.ts,
  dsl/compiler.test.ts.
