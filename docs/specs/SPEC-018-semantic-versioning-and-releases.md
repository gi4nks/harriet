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
  precedence. Other commit types do not trigger a release.
- A release preview is read-only. Applying a release requires a clean worktree,
  updates package manifests and the changelog, creates a release commit, then
  an annotated local tag. It does not push or publish.
- The initial baseline tag may be created only when no valid SemVer tag exists
  and the worktree is clean.
- CI runs on version tag pushes as well as main and pull requests on both
  GitHub Actions and Gitea Actions; both providers run the same quality gates.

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
- **G8:** Pushes to `main`, pull requests targeting `main`, and version tag
  pushes run the same version check, dependency audit, coverage tests,
  typecheck, build, and release-script tests on GitHub Actions and Gitea Actions.

## Implementation references

- `src/release/semver.ts`
- `scripts/release.mjs`
- `scripts/check-version.mjs`, `scripts/release.test.mjs`
- `package.json`, `package-lock.json`, `CHANGELOG.md`
- `.github/workflows/ci.yml`, `.gitea/workflows/ci.yml`
- `src/release/semver.test.ts`
