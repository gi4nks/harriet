import { mkdirSync as nodeMkdirSync, existsSync as nodeExistsSync, readFileSync as nodeReadFileSync, writeFileSync as nodeWriteFileSync } from "fs";
import { dirname, join } from "path";
import { collectTurnFacts, type CollectedFacts, type CollectorInput } from "./facts.js";

export interface CacheIo {
  existsSync: (p: string) => boolean;
  mkdirSync: (p: string, opts: { recursive: boolean }) => void;
  readFileSync: (p: string) => string;
  writeFileSync: (p: string, data: string) => void;
}

export const defaultCacheIo: CacheIo = {
  existsSync: (p) => nodeExistsSync(p),
  mkdirSync: (p, opts) => nodeMkdirSync(p, opts),
  readFileSync: (p) => nodeReadFileSync(p, "utf8"),
  writeFileSync: (p, data) => nodeWriteFileSync(p, data),
};

export function cachePath(sessionId: string, root = "/tmp/harriet"): string {
  return join(root, sessionId, "facts.json");
}

export function warmFactsCache(input: { facts: CollectedFacts; path: string; io?: CacheIo }): void {
  try {
    const io = input.io ?? defaultCacheIo;
    const dir = dirname(input.path);
    if (!io.existsSync(dir)) io.mkdirSync(dir, { recursive: true });
    io.writeFileSync(input.path, JSON.stringify(input.facts));
  } catch {
    // Best-effort (I-3 pass-by-default): a write failure must never crash the host.
  }
}

export function readCachedFacts(path: string, io?: CacheIo): CollectedFacts | null {
  try {
    const cacheIo = io ?? defaultCacheIo;
    if (!cacheIo.existsSync(path)) return null;
    const parsed = JSON.parse(cacheIo.readFileSync(path)) as CollectedFacts;
    if (typeof parsed !== "object" || parsed === null || !Array.isArray(parsed.sessionHistory)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export interface CachedCollect {
  facts: CollectedFacts;
  fromCache: boolean;
}

export function collectCachedFacts(
  input: CollectorInput & { cachePath?: string; cacheIo?: CacheIo }
): CachedCollect {
  if (input.cachePath) {
    const cached = readCachedFacts(input.cachePath, input.cacheIo);
    if (cached) return { facts: cached, fromCache: true };
  }
  const live = collectTurnFacts(input);
  if (input.cachePath) warmFactsCache({ facts: live, path: input.cachePath, io: input.cacheIo });
  return { facts: live, fromCache: false };
}