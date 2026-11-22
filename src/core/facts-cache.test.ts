import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cachePath,
  defaultCacheIo,
  readCachedFacts,
  warmFactsCache,
  collectCachedFacts,
  invalidateFactsCache,
  type CacheIo,
} from "./facts-cache.js";
import type { Io } from "./facts.js";

const memCache = (initial: string | null): { io: CacheIo; written: Array<[string, string]>; get: () => string | null } => {
  const written: Array<[string, string]> = [];
  let content = initial;
  const io: CacheIo = {
    existsSync: () => content !== null,
    mkdirSync: () => {},
    readFileSync: () => content ?? "",
    writeFileSync: (p, d) => {
      written.push([p, d]);
      content = d;
    },
    unlinkSync: () => {
      content = null;
    },
  };
  return { io, written, get: () => content };
};

const SAMPLE = {
  sessionHistory: [{ event: "failure", signature: "make test:1", action: "failure", bytes_injected: 0 }],
  sameFailureCount: 1,
  touchedPaths: ["src/a.ts"],
  diffSize: 10,
  substantive: false,
};

describe("facts-cache — TTL & invalidation", () => {
  it("cachePath uses user-scoped directory by default and custom root when provided", () => {
    const p = cachePath("s1");
    expect(p).toMatch(/harriet-[^/\\]+[/\\]s1[/\\]facts\.json$/);
    expect(cachePath("s1", "/root")).toBe(join("/root", "s1", "facts.json"));
  });

  it("round-trips facts through the versioned cache envelope", () => {
    const { io, get } = memCache(null);
    warmFactsCache({ facts: SAMPLE as never, path: cachePath("s2", "/root"), io, now: 1000, ledgerSize: 42 });
    const cached = readCachedFacts(cachePath("s2", "/root"), io, { ttlMs: 3000, now: 2000, expectedLedgerSize: 42 });
    expect(cached).toEqual(SAMPLE);
    expect(JSON.parse(get()!).version).toBe(1);
  });

  it("expires cache entries past ttlMs or when ledger size changes", () => {
    const { io } = memCache(null);
    const p = cachePath("s2", "/root");
    warmFactsCache({ facts: SAMPLE as never, path: p, io, now: 1000, ledgerSize: 100 });
    expect(readCachedFacts(p, io, { ttlMs: 3000, now: 4500 })).toBeNull();
    expect(readCachedFacts(p, io, { ttlMs: 3000, now: 2000, expectedLedgerSize: 150 })).toBeNull();
  });

  it("invalidateFactsCache removes cached snapshot cleanly", () => {
    const { io, get } = memCache(null);
    const p = cachePath("s3", "/root");
    warmFactsCache({ facts: SAMPLE as never, path: p, io });
    expect(get()).not.toBeNull();
    invalidateFactsCache(p, io);
    expect(get()).toBeNull();
    expect(readCachedFacts(p, io)).toBeNull();
  });

  it("warm writes even when the directory does not exist (mkdir recursive)", () => {
    const { io, written } = memCache(null);
    warmFactsCache({ facts: SAMPLE as never, path: "/d/harriet/s/facts.json", io });
    expect(written[0]![0]).toBe("/d/harriet/s/facts.json");
  });

  it("reads the cache without touching git when cache is warm and fresh", () => {
    const { io } = memCache(JSON.stringify({ version: 1, cachedAt: 1000, ledgerSize: 0, facts: SAMPLE }));
    const throwingIo = {
      ...io,
      execSync: () => {
        throw new Error("git must not run at prompt time");
      },
      existsSync: () => true,
    };
    const out = collectCachedFacts({
      cachePath: cachePath("s", "/root"),
      cacheIo: throwingIo,
      cwd: "/r",
      io: throwingIo as Io,
      ttlMs: 3000,
      now: 1500,
    });
    expect(out.fromCache).toBe(true);
    expect(out.facts.sameFailureCount).toBe(1);
  });

  it("treats malformed JSON and wrong shapes as cache misses", () => {
    expect(readCachedFacts("/bad.json", memCache("{").io)).toBeNull();
    expect(readCachedFacts("/wrong-shape.json", memCache(JSON.stringify({ touchedPaths: [] })).io)).toBeNull();
  });

  it("collects live on cache miss and warms the cache", () => {
    const cache = memCache(null);
    const io: Io = {
      execSync: () => "",
      existsSync: () => false,
      readFileSync: () => "",
    };
    const out = collectCachedFacts({ cachePath: cachePath("s", "/root"), cacheIo: cache.io, cwd: "/r", io });
    expect(out.fromCache).toBe(false);
    expect(out.facts.sessionHistory).toEqual([]);
    expect(cache.written.length).toBe(1);
  });

  it("warmFactsCache swallows write failures (best-effort, never crashes)", () => {
    const io: CacheIo = {
      existsSync: () => false,
      mkdirSync: () => {
        throw new Error("disk full");
      },
      readFileSync: () => "",
      writeFileSync: () => {},
    };
    expect(() => warmFactsCache({ facts: SAMPLE as never, path: "/x/facts.json", io })).not.toThrow();
  });

  it("does not touch the cache when no cache path is configured", () => {
    const io = { execSync: () => "", existsSync: () => false, readFileSync: () => "" } as Io;
    const out = collectCachedFacts({ cwd: "/repo", io });
    expect(out.fromCache).toBe(false);
    expect(out.facts.sessionHistory).toEqual([]);
  });

  it("round-trips and invalidates through the real filesystem adapter in a disposable temp directory", () => {
    const root = mkdtempSync(join(tmpdir(), "harriet-facts-cache-"));
    try {
      const path = cachePath("test-session", root);
      warmFactsCache({ facts: SAMPLE as never, path, io: defaultCacheIo });
      expect(readCachedFacts(path, defaultCacheIo)).toEqual(SAMPLE);
      expect(defaultCacheIo.statSize?.(path)).toBeGreaterThan(0);
      expect(defaultCacheIo.statSize?.(join(root, "missing"))).toBeNull();
      invalidateFactsCache(path, defaultCacheIo);
      expect(readCachedFacts(path, defaultCacheIo)).toBeNull();

      // Legacy bare object compatibility + fallback invalidation without unlinkSync
      const bareIo = memCache(JSON.stringify(SAMPLE)).io;
      delete bareIo.unlinkSync;
      expect(readCachedFacts("/legacy.json", bareIo)).toEqual(SAMPLE);
      invalidateFactsCache("/legacy.json", bareIo);
      expect(readCachedFacts("/legacy.json", bareIo)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
