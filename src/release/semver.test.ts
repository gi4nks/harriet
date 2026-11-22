import { describe, expect, it } from 'vitest'
import {
  bumpVersion,
  compareVersions,
  CONVENTIONAL_COMMIT_TYPES,
  extractChangelogNotes,
  parseConventionalCommit,
  parseVersion,
  releaseLevel,
  validateConventionalCommit,
} from './semver.js'

describe('stable semantic versions', () => {
  it('parses valid versions and rejects malformed or non-canonical versions', () => {
    expect(parseVersion('v1.12.3')).toEqual({ major: 1, minor: 12, patch: 3 })
    expect(parseVersion('0.1.0')).toEqual({ major: 0, minor: 1, patch: 0 })
    expect(parseVersion('01.2.3')).toBeNull()
    expect(parseVersion('1.2')).toBeNull()
    expect(parseVersion('1.2.3-rc.1')).toBeNull()
  })

  it('bumps each release level and compares versions numerically', () => {
    expect(bumpVersion('1.2.3', 'major')).toBe('2.0.0')
    expect(bumpVersion('1.2.3', 'minor')).toBe('1.3.0')
    expect(bumpVersion('1.2.3', 'patch')).toBe('1.2.4')
    expect(() => bumpVersion('v01.2.3', 'patch')).toThrow('Invalid stable SemVer version')
    expect(compareVersions(parseVersion('1.10.0')!, parseVersion('1.9.99')!)).toBeGreaterThan(0)
  })

  it('maps Conventional Commits to the highest applicable release level', () => {
    expect(parseConventionalCommit('feat(cli): explain active rules').level).toBe('minor')
    expect(parseConventionalCommit('fix(policy): preserve project override').level).toBe('patch')
    expect(parseConventionalCommit('perf: reduce ledger allocations').level).toBe('patch')
    expect(parseConventionalCommit('docs: clarify configuration').level).toBeNull()
    expect(parseConventionalCommit('not a conventional commit')).toMatchObject({ type: null, scope: null, breaking: false, level: null })
    expect(parseConventionalCommit('refactor(api)!: change return contract').level).toBe('major')
    expect(parseConventionalCommit('refactor: change API\n\nBREAKING CHANGE: callers need context').level).toBe('major')
    expect(releaseLevel([
      parseConventionalCommit('fix: repair ledger'),
      parseConventionalCommit('feat(cli): add rules command'),
    ])).toBe('minor')
    expect(releaseLevel([parseConventionalCommit('fix: repair ledger')])).toBe('patch')
    expect(releaseLevel([parseConventionalCommit('feat!: change policy contract')])).toBe('major')
    expect(releaseLevel([parseConventionalCommit('chore: update deps')])).toBeNull()
  })

  it('validates strict Conventional Commit subjects and optional merge commits', () => {
    expect(CONVENTIONAL_COMMIT_TYPES).toContain('feat')
    expect(validateConventionalCommit('feat(cli): add rules command')).toMatchObject({
      ok: true,
      parsed: { type: 'feat', scope: 'cli', level: 'minor' },
    })
    expect(validateConventionalCommit('fix!: drop legacy flag\n\nBREAKING CHANGE: flag removed')).toMatchObject({
      ok: true,
      parsed: { breaking: true, level: 'major' },
    })
    expect(validateConventionalCommit('')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('empty'),
    })
    expect(validateConventionalCommit('   \nbody')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('empty'),
    })
    expect(validateConventionalCommit('Feat: uppercase type')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('Conventional Commits format'),
    })
    expect(validateConventionalCommit('feat(bad scope): spaces in scope')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('Conventional Commits format'),
    })
    expect(validateConventionalCommit('wip: unsupported type')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('Unsupported commit type "wip"'),
    })
    expect(validateConventionalCommit('fix:    ')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('description cannot be empty'),
    })
    expect(validateConventionalCommit('Merge branch \'main\' into feat/test')).toMatchObject({
      ok: false,
    })
    expect(validateConventionalCommit('Merge pull request #12 from org/feat', { allowMerge: true })).toMatchObject({
      ok: true,
    })
  })

  it('extracts versioned changelog sections or bootstrap [Unreleased] notes', () => {
    const releasedChangelog = `# Changelog

## [Unreleased]

### Added
- Pending work

## [0.2.0] - 2026-10-20
### Added
- Add GitHub Release workflow

## [0.1.0] - 2026-10-19
### Added
- Initial release
`
    expect(extractChangelogNotes(releasedChangelog, '0.2.0')).toBe('### Added\n- Add GitHub Release workflow')
    expect(extractChangelogNotes(releasedChangelog, 'v0.1.0')).toBe('### Added\n- Initial release')
    expect(extractChangelogNotes(releasedChangelog, '0.3.0', { fallbackUnreleased: true })).toBeNull()
    expect(extractChangelogNotes(releasedChangelog, 'bad-version')).toBeNull()

    const crlfChangelog = '## [Unreleased]\r\n\r\n### Added\r\n- Bootstrap notes\r\n'
    expect(extractChangelogNotes(crlfChangelog, 'v0.1.0', { fallbackUnreleased: true })).toBe('### Added\n- Bootstrap notes')
    expect(extractChangelogNotes(crlfChangelog, 'v0.1.0')).toBeNull()

    const emptyUnreleased = '## [Unreleased]\n\n'
    expect(extractChangelogNotes(emptyUnreleased, '0.1.0', { fallbackUnreleased: true })).toBeNull()

    const emptyVersioned = '## [0.2.0] - 2026-10-20\n\n## [0.1.0] - 2026-10-19\n- Init\n'
    expect(extractChangelogNotes(emptyVersioned, '0.2.0')).toBeNull()
  })
})
