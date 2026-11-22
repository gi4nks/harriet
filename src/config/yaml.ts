export interface YamlParseResult {
  value: unknown;
  errors: string[];
  hasLegacyExtendsDefaults: boolean;
}

interface LineEntry {
  lineNo: number;
  indent: number;
  text: string;
}

const LEGACY_EXTENDS_RE = /^\s*#\s*extends:\s*defaults\s*$/i;

function stripComment(line: string): { content: string; error?: string } {
  let quote: '"' | "'" | null = null;
  let i = 0;
  while (i < line.length) {
    const ch = line[i]!;
    if (quote === '"') {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') quote = null;
      i++;
      continue;
    }
    if (quote === "'") {
      if (ch === "'" && line[i + 1] === "'") {
        i += 2;
        continue;
      }
      if (ch === "'") quote = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i++;
      continue;
    }
    if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]!))) {
      return { content: line.slice(0, i) };
    }
    i++;
  }
  if (quote !== null) {
    return { content: line, error: `unterminated ${quote} quote` };
  }
  return { content: line };
}

function unquoteDouble(inner: string): string {
  let out = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (ch === "\\" && i + 1 < inner.length) {
      const next = inner[i + 1]!;
      if (next === '"') { out += '"'; i++; continue; }
      if (next === "\\") { out += "\\"; i++; continue; }
      if (next === "n") { out += "\n"; i++; continue; }
      if (next === "r") { out += "\r"; i++; continue; }
      if (next === "t") { out += "\t"; i++; continue; }
      // Preserve regex escapes such as \s, \., \d, \b as-is.
      out += "\\" + next;
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

function parseScalar(raw: string): unknown {
  const s = raw.trim();
  if (s === "" || s === "null" || s === "~") return null;
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s);
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return unquoteDouble(s.slice(1, -1));
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

function splitDelimited(inner: string): { items: string[]; error?: string } {
  const items: string[] = [];
  let buf = "";
  let quote: '"' | "'" | null = null;
  let braceDepth = 0;
  let bracketDepth = 0;

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (quote === '"') {
      buf += ch;
      if (ch === "\\" && i + 1 < inner.length) {
        buf += inner[i + 1]!;
        i++;
        continue;
      }
      if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      buf += ch;
      if (ch === "'" && inner[i + 1] === "'") {
        buf += inner[i + 1]!;
        i++;
        continue;
      }
      if (ch === "'") quote = null;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
    } else if (ch === "{") {
      braceDepth++;
      buf += ch;
    } else if (ch === "}") {
      braceDepth--;
      if (braceDepth < 0) return { items, error: "unexpected `}`" };
      buf += ch;
    } else if (ch === "[") {
      bracketDepth++;
      buf += ch;
    } else if (ch === "]") {
      bracketDepth--;
      if (bracketDepth < 0) return { items, error: "unexpected `]`" };
      buf += ch;
    } else if (ch === "," && braceDepth === 0 && bracketDepth === 0) {
      if (buf.trim()) items.push(buf);
      buf = "";
    } else {
      buf += ch;
    }
  }

  if (quote !== null) return { items, error: `unterminated ${quote} quote` };
  if (braceDepth !== 0) return { items, error: "unbalanced `{ ... }`" };
  if (bracketDepth !== 0) return { items, error: "unbalanced `[ ... ]`" };
  if (buf.trim()) items.push(buf);
  return { items };
}

function findFlowColon(entry: string): number {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < entry.length; i++) {
    const ch = entry[i]!;
    if (quote === '"') {
      if (ch === "\\") { i++; continue; }
      if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'" && entry[i + 1] === "'") { i++; continue; }
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ":") return i;
  }
  return -1;
}

function findBlockColon(line: string): number {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote === '"') {
      if (ch === "\\") { i++; continue; }
      if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'" && line[i + 1] === "'") { i++; continue; }
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "{" || ch === "[") {
      return -1;
    } else if (ch === ":") {
      const next = line[i + 1];
      if (next === undefined || /\s/.test(next)) return i;
    }
  }
  return -1;
}

function parseInlineValue(raw: string, lineNo: number, errors: string[]): unknown {
  const s = raw.trim();
  if (s.startsWith("{")) {
    if (!s.endsWith("}")) {
      errors.push(`line ${lineNo}: expected a flow map { ... }, got: ${s}`);
      return {};
    }
    const split = splitDelimited(s.slice(1, -1));
    if (split.error) {
      errors.push(`line ${lineNo}: ${split.error}`);
      return {};
    }
    const obj: Record<string, unknown> = {};
    for (const part of split.items) {
      const colon = findFlowColon(part);
      if (colon === -1) {
        errors.push(`line ${lineNo}: invalid map entry: ${part.trim()}`);
        continue;
      }
      const key = String(parseScalar(part.slice(0, colon)));
      const valRaw = part.slice(colon + 1).trim();
      obj[key] = parseInlineValue(valRaw, lineNo, errors);
    }
    return obj;
  }
  if (s.startsWith("[")) {
    if (!s.endsWith("]")) {
      errors.push(`line ${lineNo}: expected a flow array [ ... ], got: ${s}`);
      return [];
    }
    const split = splitDelimited(s.slice(1, -1));
    if (split.error) {
      errors.push(`line ${lineNo}: ${split.error}`);
      return [];
    }
    return split.items.map((item) => parseInlineValue(item, lineNo, errors));
  }
  return parseScalar(s);
}

function isSequenceLine(text: string): boolean {
  return text === "-" || text.startsWith("- ");
}

function parseBlock(
  lines: LineEntry[],
  startIdx: number,
  expectedIndent: number,
  errors: string[],
): { value: unknown; nextIdx: number } {
  const first = lines[startIdx];
  if (!first) return { value: null, nextIdx: startIdx };

  if (isSequenceLine(first.text)) {
    return parseSequence(lines, startIdx, expectedIndent, errors);
  }
  return parseMapping(lines, startIdx, expectedIndent, errors);
}

function parseSequence(
  lines: LineEntry[],
  startIdx: number,
  seqIndent: number,
  errors: string[],
): { value: unknown[]; nextIdx: number } {
  const items: unknown[] = [];
  let idx = startIdx;

  while (idx < lines.length) {
    const entry = lines[idx]!;
    if (entry.indent < seqIndent) break;
    if (entry.indent > seqIndent) {
      errors.push(`line ${entry.lineNo}: unexpected indentation`);
      idx++;
      continue;
    }
    if (!isSequenceLine(entry.text)) break;

    const restRaw = entry.text.slice(1);
    const leadingSpaces = restRaw.length - restRaw.trimStart().length;
    const afterDash = restRaw.trimStart();
    idx++;

    if (!afterDash) {
      const next = lines[idx];
      if (next && next.indent > seqIndent) {
        const child = parseBlock(lines, idx, next.indent, errors);
        items.push(child.value);
        idx = child.nextIdx;
      } else {
        items.push(null);
      }
      continue;
    }

    const colon = findBlockColon(afterDash);
    if (colon !== -1) {
      const itemIndent = seqIndent + 1 + Math.max(1, leadingSpaces);
      const key = String(parseScalar(afterDash.slice(0, colon)));
      const valStr = afterDash.slice(colon + 1).trim();
      const obj: Record<string, unknown> = {};

      if (valStr) {
        obj[key] = parseInlineValue(valStr, entry.lineNo, errors);
      } else {
        const next = lines[idx];
        if (next && (next.indent > itemIndent || (next.indent === itemIndent && isSequenceLine(next.text)))) {
          const child = parseBlock(lines, idx, next.indent, errors);
          obj[key] = child.value;
          idx = child.nextIdx;
        } else {
          obj[key] = null;
        }
      }

      const next = lines[idx];
      if (next && next.indent > seqIndent && !isSequenceLine(next.text)) {
        const mapIndent = next.indent;
        const restMap = parseMapping(lines, idx, mapIndent, errors);
        Object.assign(obj, restMap.value);
        idx = restMap.nextIdx;
      }
      items.push(obj);
      continue;
    }

    items.push(parseInlineValue(afterDash, entry.lineNo, errors));
  }

  return { value: items, nextIdx: idx };
}

function parseMapping(
  lines: LineEntry[],
  startIdx: number,
  mapIndent: number,
  errors: string[],
): { value: Record<string, unknown>; nextIdx: number } {
  const obj: Record<string, unknown> = {};
  let idx = startIdx;

  while (idx < lines.length) {
    const entry = lines[idx]!;
    if (entry.indent < mapIndent) break;
    if (entry.indent > mapIndent) {
      errors.push(`line ${entry.lineNo}: unexpected indentation`);
      idx++;
      continue;
    }
    if (isSequenceLine(entry.text)) break;

    const colon = findBlockColon(entry.text);
    if (colon === -1) {
      errors.push(`line ${entry.lineNo}: cannot parse line: ${entry.text}`);
      idx++;
      continue;
    }

    const key = String(parseScalar(entry.text.slice(0, colon)));
    const valStr = entry.text.slice(colon + 1).trim();
    idx++;

    if (valStr) {
      obj[key] = parseInlineValue(valStr, entry.lineNo, errors);
    } else {
      const next = lines[idx];
      if (next && (next.indent > mapIndent || (next.indent === mapIndent && isSequenceLine(next.text)))) {
        const child = parseBlock(lines, idx, next.indent, errors);
        obj[key] = child.value;
        idx = child.nextIdx;
      } else {
        obj[key] = null;
      }
    }
  }

  return { value: obj, nextIdx: idx };
}

/**
 * Zero-dependency YAML (block + flow) and JSON parser tailored for Harriet configs.
 * Detects `# extends: defaults` anywhere within the leading comment block.
 */
export function parseYaml(source: string): YamlParseResult {
  const rawLines = source.split(/\r?\n/);
  let hasLegacyExtendsDefaults = false;
  let seenContent = false;
  const entries: LineEntry[] = [];
  const errors: string[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i]!;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("#")) {
      if (!seenContent && LEGACY_EXTENDS_RE.test(trimmed)) {
        hasLegacyExtendsDefaults = true;
      }
      continue;
    }
    seenContent = true;
    const stripped = stripComment(raw);
    if (stripped.error) {
      errors.push(`line ${i + 1}: ${stripped.error}`);
      continue;
    }
    const cleanRight = stripped.content.trimEnd();
    if (!cleanRight.trim()) continue;
    const indent = cleanRight.length - cleanRight.trimStart().length;
    entries.push({ lineNo: i + 1, indent, text: cleanRight.trimStart() });
  }

  if (entries.length === 0) {
    return { value: null, errors, hasLegacyExtendsDefaults };
  }

  const joined = entries.map((e) => e.text).join("\n").trim();
  if (joined.startsWith("{") || joined.startsWith("[")) {
    try {
      const parsed = JSON.parse(joined) as unknown;
      return { value: parsed, errors, hasLegacyExtendsDefaults };
    } catch {
      const inline = parseInlineValue(joined, entries[0]!.lineNo, errors);
      return { value: inline, errors, hasLegacyExtendsDefaults };
    }
  }

  const root = parseBlock(entries, 0, entries[0]!.indent, errors);
  if (root.nextIdx < entries.length) {
    errors.push(`line ${entries[root.nextIdx]!.lineNo}: unexpected trailing content`);
  }
  return { value: root.value, errors, hasLegacyExtendsDefaults };
}
