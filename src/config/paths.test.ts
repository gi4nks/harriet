import { describe, it, expect } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  expandHome,
  resolveCacheDir,
  resolveDefaultGlobalConfigPath,
  resolveGlobalConfigCandidates,
  resolveProjectConfigCandidates,
  resolveStateDir,
} from "./paths.js";

describe("config.paths", () => {
  it("expands ~ home prefixes", () => {
    expect(expandHome("~", "/home/alice")).toBe("/home/alice");
    expect(expandHome("~/state", "/home/alice")).toBe(join("/home/alice", "state"));
    expect(expandHome("/abs/path", "/home/alice")).toBe("/abs/path");
  });

  it("orders global candidates by HARRIET_CONFIG -> HARRIET_HOME -> XDG -> ~/.config -> legacy ~/.harriet", () => {
    const candidates = resolveGlobalConfigCandidates({
      homeDir: "/home/alice",
      env: {
        HARRIET_CONFIG: "~/custom.yaml",
        HARRIET_HOME: "/opt/harriet",
        XDG_CONFIG_HOME: "/xdg",
      },
    });
    expect(candidates[0]).toBe(join("/home/alice", "custom.yaml"));
    expect(candidates).toContain(join("/opt/harriet", "config.yaml"));
    expect(candidates).toContain(join("/xdg", "harriet", "config.yaml"));
    expect(candidates).toContain(join("/home/alice", ".config", "harriet", "config.yaml"));
    expect(candidates[candidates.length - 1]).toBe(join("/home/alice", ".harriet", "rules.yaml"));
  });

  it("computes default global config path from overrides", () => {
    expect(resolveDefaultGlobalConfigPath({ homeDir: "/home/a", env: {} })).toBe(
      join("/home/a", ".config", "harriet", "config.yaml"),
    );
    expect(resolveDefaultGlobalConfigPath({ homeDir: "/home/a", env: { XDG_CONFIG_HOME: "/xdg" } })).toBe(
      join("/xdg", "harriet", "config.yaml"),
    );
    expect(resolveDefaultGlobalConfigPath({ homeDir: "/home/a", env: { HARRIET_CONFIG: "/etc/h.json" } })).toBe(
      "/etc/h.json",
    );
  });

  it("resolves project config candidates in precedence order", () => {
    expect(resolveProjectConfigCandidates("/repo")).toEqual([
      join("/repo", ".harriet.yaml"),
      join("/repo", ".harriet.yml"),
      join("/repo", ".harriet.json"),
      join("/repo", "rules.yaml"),
    ]);
  });

  it("resolves XDG-compliant state and user-scoped cache directories", () => {
    expect(resolveStateDir({ homeDir: "/home/a", env: {} })).toBe(
      join("/home/a", ".local", "state", "harriet", "ledger"),
    );
    expect(resolveStateDir({ homeDir: "/home/a", env: { XDG_STATE_HOME: "/state" } })).toBe(
      join("/state", "harriet", "ledger"),
    );
    expect(resolveStateDir({ homeDir: "/home/a", configured: "~/my-ledger", env: {} })).toBe(
      join("/home/a", "my-ledger"),
    );

    expect(resolveCacheDir({ homeDir: "/home/a", env: { XDG_CACHE_HOME: "/cache" } })).toBe(
      join("/cache", "harriet"),
    );
    expect(resolveCacheDir({ homeDir: "/home/a", env: {}, uid: 1001 })).toBe(
      join(tmpdir(), "harriet-1001"),
    );
    expect(resolveCacheDir({ homeDir: "/home/a", env: {}, username: "alice/dev" })).toBe(
      join(tmpdir(), "harriet-alice_dev"),
    );
  });
});
