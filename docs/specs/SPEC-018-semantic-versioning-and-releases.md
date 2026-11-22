# SPEC-018 — Semantic versioning and releases

## Purpose

Keep Harriet's package version, release notes, and Git tags consistent while
making release decisions reviewable before local repository changes.

## Contract

- Harriet uses stable `MAJOR.MINOR.PATCH` versions. Pre-release identifiers are
  not accepted by the release helper.
- `package.json` is authoritative. `package-lock.json` and its root package
  entry must match it before a release can be prepared.
- Annotated release tags have the form `vX.Y.Z` and match both package files.
- Conventional Commit mapping: `feat` → minor; `fix`, `perf`, and `revert` →
  patch; `!` or a `BREAKING CHANGE:` footer → major. Breaking changes take
  precedence. Other commit types (`docs`, `style`, `refactor`, `test`, `build`,
  `ci`, `chore`) do not trigger a release.
- CI enforces Conventional Commits formatting via `scripts/check-commits.mjs`
  on pull request titles and pushed non-tag commit ranges (`Merge ...`
  commit subjects are permitted in pushed commit ranges).
- A release preview is read-only. Applying a release requires a clean worktree,
  updates package manifests and the changelog, creates a release commit, then
  an annotated local tag. It does not push or publish.
- The initial baseline tag may be created only when no valid SemVer tag exists
  and the worktree is clean.
- Release notes extraction (`scripts/release-notes.mjs`) extracts the
  `## [X.Y.Z]` section from `CHANGELOG.md`, falling back to `## [Unreleased]`
  only when no versioned sections exist yet (bootstrap), or returning a default
  banner unless `--strict` is set.
- CI runs on version tag pushes, `main`, and pull requests on GitHub Actions,
  validating version parity, npm audit, coverage tests, typecheck, build,
  Conventional Commits, release-script tests, and `npm pack --dry-run`.
- Pushing a `vX.Y.Z` tag triggers `.github/workflows/release.yml`, which
  verifies version parity, runs typecheck/coverage/build/release tests, extracts
  changelog notes, packs `.tgz` + `.sha256` artifacts, and idempotently creates
  or updates the GitHub Release via `gh`. npm registry publishing remains
  explicit and manual.
- `.github/workflows/release.yml` also supports manual `workflow_dispatch` on
  `main`: default `auto` selects `bootstrap` when no valid SemVer tag exists
  and `release` otherwise. Explicit `bootstrap` and `release` modes are
  available. Both paths run audit, tests, typecheck and build before
  publishing. Release mode commits the version/changelog update, then the
  workflow pushes the prepared commit and tag and publishes the GitHub
  Release. npm registry publishing remains explicit and manual.

## Acceptance criteria

- **G1:** Valid canonical versions parse to numeric components; malformed
  versions, leading zeroes, and pre-release versions are rejected.
- **G2:** Conventional Commit classification follows the mapping above,
  including breaking-change precedence.
- **G3:** Divergent package and lockfile versions fail before release changes.
- **G4:** Preview without a SemVer baseline changes no files, commits, or tags
  and prints setup guidance.
- **G5:** Given a tagged baseline and releasable commits, preview reports the
  next version without changing repository state.
- **G6:** Apply with a clean worktree keeps version files, changelog, commit,
  and annotated tag in agreement.
- **G7:** Apply/bootstrap with a dirty worktree exits before writing or tagging.
- **G8:** Pushes to `main`, pull requests, and version tag pushes run version
  validation, dependency audit, coverage tests, typecheck, build, Conventional
  Commits checks, release tests, and `npm pack --dry-run` on GitHub Actions.
- **G9:** `validateConventionalCommit` / `scripts/check-commits.mjs` accept
  supported lowercase Conventional Commit subjects (and optional `Merge ...`
  history commits when enabled) while rejecting empty, non-conforming, or
  unsupported types.
- **G10:** `extractChangelogNotes` / `scripts/release-notes.mjs` extract exact
  `## [X.Y.Z]` release notes, fall back to `## [Unreleased]` only on
  unversioned bootstrap changelogs, and fail cleanly under `--strict` when
  notes are missing.
- **G11:** Pushing a `vX.Y.Z` tag runs `.github/workflows/release.yml` to verify
  tag/manifest agreement, pack the tarball and `.sha256` checksum, and create
  or update the GitHub Release with changelog notes.
- **G12:** A manual release workflow can run only from `main`; default `auto`
  selects `bootstrap` when no valid SemVer baseline exists and `release`
  otherwise. `bootstrap` creates the current version's baseline tag, while
  `release` derives the next SemVer from commits since the latest tag and
  records the matching changelog entry.
- **G13:** The manual workflow runs audit, coverage, typecheck, release tests,
  and build before pushing its release commit/tag; it then packages the build
  and creates or updates the GitHub Release. A failed check must stop before
  pushing release refs.
- **G14:** An empty or unsupported release mode fails before invoking either
  release script. Explicit `release` without a valid baseline tag fails with
  guidance to select `bootstrap`; `auto` never falls through to `release` when
  no baseline exists.

## Implementation references

- `src/release/semver.ts`
- `scripts/release.mjs`
- `scripts/check-version.mjs`, `scripts/check-commits.mjs`, `scripts/release-notes.mjs`, `scripts/release.test.mjs`
- `package.json`, `package-lock.json`, `CHANGELOG.md`
- `.github/workflows/ci.yml`, `.github/workflows/release.yml`
- `src/release/semver.test.ts`
