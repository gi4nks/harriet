export interface SemVer {
  major: number
  minor: number
  patch: number
}

const stableVersionPattern = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

export function parseVersion(value: string): SemVer | null {
  const match = stableVersionPattern.exec(value)
  if (!match) return null
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) }
}

export function compareVersions(a: SemVer, b: SemVer): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch
}

export type ReleaseLevel = 'major' | 'minor' | 'patch'

export function bumpVersion(version: string | SemVer, level: ReleaseLevel): string {
  const parsed = typeof version === 'string' ? parseVersion(version) : version
  if (!parsed) throw new Error(`Invalid stable SemVer version: ${version}`)
  if (level === 'major') return `${parsed.major + 1}.0.0`
  if (level === 'minor') return `${parsed.major}.${parsed.minor + 1}.0`
  return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`
}

export interface ParsedCommit {
  type: string | null
  scope: string | null
  subject: string
  breaking: boolean
  level: ReleaseLevel | null
}

export function parseConventionalCommit(message: string): ParsedCommit {
  const [subject, ...bodyLines] = message.trim().split(/\r?\n/)
  const match = /^(\w+)(?:\(([^)]+)\))?(!)?: (.+)$/.exec(subject ?? '')
  const body = bodyLines.join('\n')
  const breaking = Boolean(match?.[3]) || /^BREAKING CHANGE:\s*\S/im.test(body)
  const type = match?.[1]?.toLowerCase() ?? null
  const level: ReleaseLevel | null = breaking
    ? 'major'
    : type === 'feat'
      ? 'minor'
      : ['fix', 'perf', 'revert'].includes(type ?? '')
        ? 'patch'
        : null
  return { type, scope: match?.[2] ?? null, subject: match?.[4] ?? subject ?? '', breaking, level }
}

export function releaseLevel(commits: ParsedCommit[]): ReleaseLevel | null {
  const levels = commits.map((commit) => commit.level)
  if (levels.includes('major')) return 'major'
  if (levels.includes('minor')) return 'minor'
  if (levels.includes('patch')) return 'patch'
  return null
}

export const CONVENTIONAL_COMMIT_TYPES = [
  'feat',
  'fix',
  'perf',
  'revert',
  'docs',
  'style',
  'refactor',
  'test',
  'build',
  'ci',
  'chore',
] as const

export interface CommitValidationResult {
  ok: boolean
  reason?: string
  parsed: ParsedCommit
}

const strictCommitSubjectPattern = /^([a-z]+)(?:\(([^)\s]+)\))?(!)?: (.+)$/

export function validateConventionalCommit(
  message: string,
  options: { allowMerge?: boolean } = {},
): CommitValidationResult {
  const [rawSubject = ''] = message.split(/\r?\n/)
  const subject = rawSubject.trimStart()
  const parsed = parseConventionalCommit(message)
  if (!subject.trim()) {
    return { ok: false, reason: 'Commit message subject cannot be empty', parsed }
  }
  if (options.allowMerge && /^Merge\s+/i.test(subject)) {
    return { ok: true, parsed }
  }
  const match = strictCommitSubjectPattern.exec(subject)
  if (!match) {
    return {
      ok: false,
      reason: 'Subject must follow Conventional Commits format: <type>[optional (scope)][!]: <description>',
      parsed,
    }
  }
  const type = match[1]!
  if (!(CONVENTIONAL_COMMIT_TYPES as readonly string[]).includes(type)) {
    return {
      ok: false,
      reason: `Unsupported commit type "${type}". Allowed: ${CONVENTIONAL_COMMIT_TYPES.join(', ')}`,
      parsed,
    }
  }
  if (match[4]!.trim().length === 0) {
    return { ok: false, reason: 'Commit description cannot be empty', parsed }
  }
  return { ok: true, parsed }
}

export function extractChangelogNotes(
  changelog: string,
  version: string,
  options: { fallbackUnreleased?: boolean } = {},
): string | null {
  const parsed = parseVersion(version)
  if (!parsed) return null
  const normalized = changelog.replace(/\r\n/g, '\n')
  const canonical = `${parsed.major}.${parsed.minor}.${parsed.patch}`
  const escaped = canonical.replace(/\./g, '\\.')
  const versionMatch = new RegExp(`^## \\[${escaped}\\][^\\n]*\\n([\\s\\S]*?)(?=\\n## \\[|(?![\\s\\S]))`, 'm').exec(normalized)
  const versionBody = versionMatch?.[1]?.trim() ?? ''
  if (versionBody) return versionBody

  if (options.fallbackUnreleased && !/^## \[\d+\.\d+\.\d+\]/m.test(normalized)) {
    const unreleasedMatch = /^## \[Unreleased\]\s*\n([\s\S]*?)(?=\n## \[|(?![\s\S]))/m.exec(normalized)
    const unreleasedBody = unreleasedMatch?.[1]?.trim() ?? ''
    if (unreleasedBody) return unreleasedBody
  }
  return null
}
