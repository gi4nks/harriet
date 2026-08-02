import { Field, UserRequestIntent } from "./intent.js";
import { validateSchema } from "../tools/validator.js";

export function fromMissingInformation(fields: Field[], knownValues: Record<string, unknown>): UserRequestIntent {
  return {
    type: "QUESTION",
    reason: "MISSING_INFORMATION",
    purpose: "provide the missing values required to continue",
    requiredFields: fields,
    knownValues,
    blocking: true,
  };
}

export function fromConstraintConflict(purpose: string, knownValues: Record<string, unknown>): UserRequestIntent {
  return { type: "QUESTION", reason: "CONSTRAINT_CONFLICT", purpose, knownValues, blocking: true };
}

export function fromAmbiguity(purpose: string, knownValues: Record<string, unknown>, allowedAnswers?: unknown[]): UserRequestIntent {
  return { type: "QUESTION", reason: "AMBIGUITY", purpose, knownValues, allowedAnswers, blocking: true };
}

export function fromActionConfirmation(purpose: string, knownValues: Record<string, unknown>): UserRequestIntent {
  return { type: "CONFIRMATION", reason: "ACTION_CONFIRMATION", purpose, knownValues, blocking: true };
}

export function validateUserResponse(intent: UserRequestIntent, response: Record<string, unknown>) {
  const fields = intent.requiredFields ?? [];
  const schema = {
    type: "object",
    properties: Object.fromEntries(
      fields.map((f) => [
        f.id,
        f.type === "select" ? { type: "string", enum: f.options ?? undefined } : { type: f.type },
      ]),
    ),
    required: fields.filter((f) => f.required).map((f) => f.id),
    additionalProperties: false,
  };
  return validateSchema(response, schema);
}
