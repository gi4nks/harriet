import {
  existsSync as nodeExistsSync,
  mkdirSync as nodeMkdirSync,
  readFileSync as nodeReadFileSync,
  statSync as nodeStatSync,
  unlinkSync as nodeUnlinkSync,
  writeFileSync as nodeWriteFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { resolveCacheDir } from "../config/paths.js";
import { collectTurnFacts, defaultIo, type CollectedFacts, type CollectorInput, type Io } from "./facts.js";

export interface CacheIo {
  existsSync: (p: string) => boolean;
  mkdirSync: (p: string, opts: { recursive: boolean }) => void;
  readFileSync: (p: string) => string;
  writeFileSync: (p: string, data: string) => void;
  statSize?: (p: string) => number | null;
  unlinkSync?: (p: string) => void;
}

export const defaultCacheIo: CacheIo = {
  existsSync: (p) => nodeExistsSync(p),
  mkdirSync: (p, opts) => nodeMkdirSync(p, opts),
  readFileSync: (p) => nodeReadFileSync(p, "utf8"),
  writeFileSync: (p, data) => nodeWriteFileSync(p, data),
  statSize: (p) => {
    try {
      return nodeStatSync(p).size;
    } catch {
      return null;
    }
  },
  unlinkSync: (p) => {
    try {
      if (nodeExistsSync(p)) nodeUnlinkSync(p);
    } catch {
      // ignore
    }
  },
};

export interface CacheEnvelope {
  version: 1;
  cachedAt: number;
  ledgerSize: number;
  facts: CollectedFacts;
}

export interface ReadCacheOptions {
  ttlMs?: number;
  now?: number;
  expectedLedgerSize?: number | null;
}

export function cachePath(sessionId: string, root: string = resolveCacheDir()): string {
  const safeSession = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_") || "default";
  return join(root, safeSession, "facts.json");
}

export function ledgerByteSize(ledgerPath: string | undefined, io: Pick<Io, "existsSync" | "readFileSync"> = defaultIo, statSize?: (p: string) => number | null): number {
  if (!ledgerPath) return 0;
  if (statSize) {
    const size = statSize(ledgerPath);
    if (typeof size === "number") return size;
  }
  try {
    if (!io.existsSync(ledgerPath)) return 0;
    return Buffer.byteLength(io.readFileSync(ledgerPath), "utf8");
  } catch {
    return 0;
  }
}

export function warmFactsCache(input: {
  facts: CollectedFacts;
  path: string;
  io?: CacheIo;
  now?: number;
  ledgerSize?: number;
  ledgerPath?: string;
  factsIo?: Pick<Io, "existsSync" | "readFileSync">;
}): void {
  try {
    const io = input.io ?? defaultCacheIo;
    const dir = dirname(input.path);
    if (!io.existsSync(dir)) io.mkdirSync(dir, { recursive: true });
    const size = input.ledgerSize ?? (input.ledgerPath ? ledgerByteSize(input.ledgerPath, input.factsIo ?? defaultIo, io.statSize) : 0);
    const envelope: CacheEnvelope = {
      version: 1,
      cachedAt: input.now ?? Date.now(),
      ledgerSize: size,
      facts: input.facts,
    };
    io.writeFileSync(input.path, JSON.stringify(envelope));
  } catch {
    // Best-effort: cache write failures must never crash the host.
  }
}

export function invalidateFactsCache(path: string, io: CacheIo = defaultCacheIo): void {
  try {
    if (io.unlinkSync) {
      io.unlinkSync(path);
    } else if (io.existsSync(path)) {
      io.writeFileSync(path, "");
    }
  } catch {
    // Best-effort invalidation.
  }
}

export function readCachedFacts(
  path: string,
  io?: CacheIo,
  opts: ReadCacheOptions = {},
): CollectedFacts | null {
  try {
    const cacheIo = io ?? defaultCacheIo;
    if (!cacheIo.existsSync(path)) return null;
    const raw = cacheIo.readFileSync(path);
    if (!raw.trim()) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return null;

    if ("version" in parsed && "facts" in parsed) {
      const env = parsed as Partial<CacheEnvelope>;
      if (env.version !== 1 || !env.facts || !Array.isArray(env.facts.sessionHistory)) return null;
      if (opts.ttlMs !== undefined) {
        const now = opts.now ?? Date.now();
        if (typeof env.cachedAt !== "number" || now - env.cachedAt > opts.ttlMs) return null;
      }
      if (
        opts.expectedLedgerSize !== undefined
        && opts.expectedLedgerSize !== null
        && env.ledgerSize !== opts.expectedLedgerSize
      ) {
        return null;
      }
      return env.facts;
    }

    // Bare CollectedFacts compatibility for legacy cache snapshots.
    const legacy = parsed as CollectedFacts;
    if (!Array.isArray(legacy.sessionHistory)) return null;
    return legacy;
  } catch {
    return null;
  }
}

export interface CachedCollect {
  facts: CollectedFacts;
  fromCache: boolean;
}

export function collectCachedFacts(
  input: CollectorInput & { cachePath?: string; cacheIo?: CacheIo; ttlMs?: number; now?: number },
): CachedCollect {
  const cIo = input.cacheIo ?? defaultCacheIo;
  const fIo = input.io ?? defaultIo;
  const expectedLedgerSize = input.ledgerPath ? ledgerByteSize(input.ledgerPath, fIo, cIo.statSize) : undefined;
  if (input.cachePath) {
    const cached = readCachedFacts(input.cachePath, cIo, {
      ttlMs: input.ttlMs,
      now: input.now,
      expectedLedgerSize,
    });
    if (cached) return { facts: cached, fromCache: true };
  }
  const live = collectTurnFacts(input);
  if (input.cachePath) {
    warmFactsCache({
      facts: live,
      path: input.cachePath,
      io: cIo,
      now: input.now,
      ledgerSize: expectedLedgerSize ?? 0,
    });
  }
  return { facts: live, fromCache: false };
}
