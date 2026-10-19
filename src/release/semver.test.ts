import { describe, expect, it } from 'vitest'
import { bumpVersion, compareVersions, parseConventionalCommit, parseVersion, releaseLevel } from './semver.js'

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
})
