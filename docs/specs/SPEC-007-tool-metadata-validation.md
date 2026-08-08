# SPEC-007: Tool Metadata & Schema Validation

- **ID**: SPEC-007
- **Cluster**: Tools
- **Status**: Implemented (baseline)
- **Date**: 2026-08-08
- **Source**: reverse-engineered from code (files listed in §8)

## 1. Purpose
The contract between the LLM and the deterministic world. Every tool exposes
`ToolMetadata`: input/output JSON schemas, produced fact keys, idempotency,
retry policy, policy tags, and — since 2026-08-08 — an optional pre-execution
`policyCheck` hook. The validator rejects malformed calls BEFORE any side effect.

## 2. Scope
- **In scope**: ToolMetadata shape, validateSchema semantics, ToolRegistry.
- **Out of scope**: execution semantics (SPEC-008), the lens safety plugin
  (lens SPEC-103).
- **Entry points**: `ToolMetadata` (type), `validateSchema`, `ToolRegistry` (public).

## 3. Data Model
- `ToolRetryPolicy` (src/tools/metadata.ts:3): `{ maxAttempts, backoffMs }`.
- `ToolMetadata` (src/tools/metadata.ts:8-28): `{ name, inputSchema,
  outputSchema, produces: string[], enables: string[], idempotent: boolean,
  retryPolicy?, policyTags: string[], policyCheck? }`.
- `ValidationIssue` (src/tools/validator.ts:1): `{ path, message, expected, actual }`.
- `ValidationResult` (src/tools/validator.ts:8): `{ ok, violations }`.

## 4. Flows

### 4.1 Schema validation (src/tools/validator.ts:57-61)
`validateSchema(value, schema)` walks the value against the schema:
1. `type` check via `matchesType` (string/number/boolean/object/array/integer —
   validator.ts:13-23).
2. `enum` membership (validator.ts:31-33).
3. Arrays: recursive `items` validation with indexed paths (validator.ts:34-36).
4. Objects: required fields (validator.ts:42-46), property validation
   (validator.ts:47-49), and `additionalProperties === false` rejects unknown
   keys (validator.ts:50-52).

### 4.2 Policy gate (metadata.ts:24-27, orchestrator.ts:362-386)
`metadata.policyCheck?.(args)` runs AFTER input schema validation, BEFORE the
executor. A non-ok result with `message: "disallowed"` routes through
`handleValidationFailure` → REPAIR (budgeted) or ESCALATE POLICY_VIOLATION.
The tool executor is NEVER called on a policy violation (verified: `executed`
counter stays 0 in tests).

### 4.3 ToolRegistry (src/tools/tool-registry.ts:3)
Thin registry class (register/get/list). NOTE: the orchestrator uses plain
`Map`s for tools + metadata — the registry is not wired into `runTurn`
(SPEC-ISSUES-006).

## 5. Invariants & Business rules
- Validation is schema-driven and deterministic — no LLM in the loop.
- `produces` keys become fact names; tools without `produces` expose
  `${tool}.result` (src/dsl/compiler.ts:14-16).
- Policy check happens pre-execution — a blocked command has zero side effects.
- `additionalProperties: false` is strict: unknown args are rejected.

## 6. UI / UX surface
None — library. Lens `run_command` metadata (input/output schemas, produces
`run_command.exit_code`/`run_command.output`, policyCheck from SafetyChecker)
is defined in lens src/harness/shell-tool.ts.

## 7. Acceptance criteria (Given/When/Then)
- **G1**: Given `validateSchema({cmd:"x"}, schema)` with a valid value, When run,
  Then `ok === true` and `violations === []` (validator.ts:57-61).
- **G2**: Given a missing required field, When `validateSchema` runs, Then a
  violation `{ message: "missing required field", … }` is returned
  (validator.ts:42-46).
- **G3**: Given an unexpected key and `additionalProperties: false`, When
  `validateSchema` runs, Then a violation `{ message: "unexpected property", … }`
  is returned (validator.ts:50-52).
- **G4**: Given `metadata.policyCheck` returning a disallowed violation, When the
  orchestrator processes a tool_call, Then the executor is NOT invoked and the
  run escalates POLICY_VIOLATION after the repair budget is exhausted
  (orchestrator.ts:362-386; orchestrator.test.ts policy tests).
- **G5**: Given a `type: "integer"` schema and a float value, When `validateSchema`
  runs, Then a "type mismatch" violation is returned (validator.ts:20).

## 8. Key implementation map
| Concern | File(s) |
|---|---|
| ToolMetadata (incl. policyCheck) | src/tools/metadata.ts:3-28 |
| Validator | src/tools/validator.ts:13-61 |
| Registry (unwired) | src/tools/tool-registry.ts:3 |
| Policy gate in the loop | src/orchestrator.ts:362-386 |

## 9. Open questions / discrepancies
- Unknown schema `type` values pass validation (validator.ts:21-22) — a typo
  silently accepts anything (SPEC-ISSUES-007).
- `ToolRegistry` is dead code from the loop's perspective (SPEC-ISSUES-006).

## 10. Related
- SPEC-008 (validation + policy wiring), SPEC-002 (produces → compile context),
  lens SPEC-103 (policy plugin). Tests: tools/validator.test.ts,
  tools/tool-registry.test.ts, orchestrator.test.ts (policy tests).
