import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cachePath, defaultCacheIo, readCachedFacts, warmFactsCache, collectCachedFacts, type CacheIo } from "./facts-cache.js";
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

describe("facts-cache — G-6 latency", () => {
  it("cachePath is /tmp/harriet/<session>/facts.json per plan", () => {
    expect(cachePath("s1")).toBe("/tmp/harriet/s1/facts.json");
    expect(cachePath("s1", "/root")).toBe("/root/s1/facts.json");
  });

  it("round-trips facts through the cache file", () => {
    const { io, get } = memCache(JSON.stringify(SAMPLE));
    const cached = readCachedFacts(cachePath("s1"), io);
    expect(cached).toEqual(SAMPLE);
    warmFactsCache({ facts: SAMPLE as never, path: cachePath("s2"), io });
    expect(JSON.stringify(JSON.parse(get()!))).toBe(JSON.stringify(SAMPLE));
  });

  it("warm writes even when the directory does not exist (mkdir recursive)", () => {
    const { io, written } = memCache(null);
    warmFactsCache({ facts: SAMPLE as never, path: "/d/harriet/s/facts.json", io });
    expect(written[0]![0]).toBe("/d/harriet/s/facts.json");
  });

  it("reads the cache without touching git (no execSync on prompt-time path)", () => {
    const { io } = memCache(JSON.stringify(SAMPLE));
    const throwingIo = {
      ...io,
      execSync: () => {
        throw new Error("git must not run at prompt time");
      },
      existsSync: (p: string) => true,
    };
    const out = collectCachedFacts({ cachePath: cachePath("s"), cacheIo: throwingIo, cwd: "/r", io: throwingIo as Io });
    expect(out.fromCache).toBe(true);
    expect(out.facts.sameFailureCount).toBe(1);
  });

  it("treats malformed JSON and cache objects with the wrong shape as cache misses", () => {
    expect(readCachedFacts("/bad.json", memCache("{").io)).toBeNull();
    expect(readCachedFacts("/wrong-shape.json", memCache(JSON.stringify({ touchedPaths: [] })).io)).toBeNull();
  });

  it("collects live on cache miss and warms the cache", () => {
    const cache = memCache(null);
    const io: Io & { exec: string[] } = {
      execSync: () => "",
      existsSync: () => false,
      readFileSync: () => "",
      exec: [],
    };
    const out = collectCachedFacts({ cachePath: cachePath("s"), cacheIo: cache.io, cwd: "/r", io });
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

  it("round-trips through the real filesystem adapter in a disposable temp directory", () => {
    const root = mkdtempSync(join(tmpdir(), "harriet-facts-cache-"));
    try {
      const path = cachePath("test-session", root);
      warmFactsCache({ facts: SAMPLE as never, path, io: defaultCacheIo });
      expect(readCachedFacts(path, defaultCacheIo)).toEqual(SAMPLE);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
