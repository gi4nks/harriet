# Changelog

All notable changes to Harriet are documented here. This project follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Gitea Actions CI with the same quality gates and release-tag validation as GitHub Actions.
- Semantic versioning release workflow based on Conventional Commits.

### Fixed
- Reset `sameFailureCount` (`loop-break`) when a successful `tool_result` or passing `test_run` occurs after earlier failures.
- Eliminated duplicate fact collection in `handleCodexEvent` and skipped Git subprocesses on `pre_bash`/`pre_edit` tool gates while warming the session facts cache on `stop`.
- Removed hardcoded Harriet-specific file paths from `clarify-deictic` and gated built-in `spec-preflight` and `spec-sync` rules on `specs_present: true` (`docs/specs` existence).
