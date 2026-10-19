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
