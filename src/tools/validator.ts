export interface ValidationIssue {
  path: string;
  message: string;
  expected: string;
  actual: string;
}

export interface ValidationResult {
  ok: boolean;
  violations: ValidationIssue[];
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case "string": return typeof value === "string";
    case "number": return typeof value === "number";
    case "boolean": return typeof value === "boolean";
    case "object": return typeof value === "object" && value !== null && !Array.isArray(value);
    case "array": return Array.isArray(value);
    case "integer": return typeof value === "number" && Number.isInteger(value);
    default: return false;
  }
}

function validateValue(value: unknown, schema: Record<string, unknown>, path: string, issues: ValidationIssue[]): void {
  const type = schema.type as string | undefined;
  if (type && !matchesType(value, type)) {
    issues.push({ path, message: "type mismatch", expected: type, actual: typeof value });
    return;
  }
  if (schema.enum && Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    issues.push({ path, message: "not in enum", expected: schema.enum.join("|"), actual: String(value) });
  }
  if (type === "array" && Array.isArray(value) && schema.items) {
    value.forEach((item, i) => validateValue(item, schema.items as Record<string, unknown>, `${path}[${i}]`, issues));
  }
  if (type === "object" && typeof value === "object" && value !== null && !Array.isArray(value)) {
    const props = schema.properties as Record<string, unknown> | undefined;
    const obj = value as Record<string, unknown>;
    const required = schema.required as string[] | undefined;
    const childPath = (key: string) => (path ? `${path}.${key}` : key);
    for (const key of required ?? []) {
      if (!(key in obj)) {
        issues.push({ path: childPath(key), message: "missing required field", expected: key, actual: "undefined" });
      }
    }
    for (const [key, val] of Object.entries(obj)) {
      if (props && key in props) {
        validateValue(val, props[key] as Record<string, unknown>, childPath(key), issues);
      } else if (schema.additionalProperties === false) {
        issues.push({ path: childPath(key), message: "unexpected property", expected: "not present", actual: key });
      }
    }
  }
}

export function validateSchema(value: unknown, schema: Record<string, unknown>): ValidationResult {
  const issues: ValidationIssue[] = [];
  validateValue(value, schema, "", issues);
  return { ok: issues.length === 0, violations: issues };
}
