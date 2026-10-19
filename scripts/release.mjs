#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bumpVersion, compareVersions, parseConventionalCommit, parseVersion, releaseLevel } from '../dist/release/semver.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
}

function readJson(relativePath) {
  return JSON.parse(readFileSync(path.join(root, relativePath), 'utf8'))
}

function currentVersion() {
  const pkg = readJson('package.json')
  const lock = readJson('package-lock.json')
  const versions = { 'package.json': pkg.version, 'package-lock.json': lock.version, 'package-lock.json (root)': lock.packages?.['']?.version }
  const invalid = Object.entries(versions).filter(([, version]) => version !== pkg.version || !parseVersion(version))
  if (invalid.length) throw new Error(`Version mismatch or invalid SemVer; package.json says ${pkg.version}:\n${invalid.map(([file, version]) => `  ${file}: ${version ?? '(missing)'}`).join('\n')}`)
  return pkg.version
}

function latestVersionTag() {
  return git(['tag', '--list', 'v[0-9]*']).split('\n')
    .filter(Boolean)
    .map((tag) => ({ tag, version: parseVersion(tag) }))
    .filter((entry) => entry.version)
    .sort((a, b) => compareVersions(b.version, a.version))[0] ?? null
}

function commitsSince(tag) {
  return git(['log', `${tag}..HEAD`, '--format=%s%x1f%b%x1e'])
    .split('\x1e').map((record) => record.trim()).filter(Boolean).map(parseConventionalCommit)
}

function ensureCleanWorktree() {
  if (git(['status', '--porcelain'])) throw new Error('The worktree must be clean before applying a release.')
}

function notesFor(commits) {
  const changelog = readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')
  const unreleased = /^## \[Unreleased\]\s*\n([\s\S]*?)(?=\n## \[|$)/m.exec(changelog)
  const manual = unreleased?.[1]?.trim() ?? ''
  if (manual) return manual
  const sections = [['major', 'Breaking Changes'], ['minor', 'Added'], ['patch', 'Fixed']]
  return sections.flatMap(([level, title]) => {
    const entries = commits.filter((commit) => commit.level === level)
    return entries.length ? [`### ${title}`, ...entries.map(({ scope, subject }) => `- ${scope ? `**${scope}:** ` : ''}${subject}`)] : []
  }).join('\n')
}

function updateChangelog(version, notes) {
  const changelogPath = path.join(root, 'CHANGELOG.md')
  const changelog = readFileSync(changelogPath, 'utf8')
  const unreleased = /^## \[Unreleased\]\s*\n([\s\S]*?)(?=\n## \[|$)/m.exec(changelog)
  const date = new Date().toISOString().slice(0, 10)
  const section = `## [${version}] - ${date}\n${notes}`
  writeFileSync(changelogPath, unreleased
    ? changelog.replace(unreleased[0], `## [Unreleased]\n\n${section}`)
    : `${changelog.replace(/\s*$/, '\n\n')}## [Unreleased]\n\n${section}\n`)
}

function writeVersion(version) {
  const pkg = readJson('package.json')
  pkg.version = version
  writeFileSync(path.join(root, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`)
  const lock = readJson('package-lock.json')
  lock.version = version
  lock.packages[''].version = version
  writeFileSync(path.join(root, 'package-lock.json'), `${JSON.stringify(lock, null, 2)}\n`)
}

function bootstrap() {
  ensureCleanWorktree()
  const version = currentVersion()
  if (latestVersionTag()) throw new Error('A SemVer tag already exists; use --apply instead.')
  const tag = `v${version}`
  git(['tag', '-a', tag, '-m', `Harriet ${tag} baseline`])
  console.log(`Created local baseline tag ${tag}. Push the tag to the remote hosting Harriet.`)
}

function release(apply) {
  const version = currentVersion()
  const baseline = latestVersionTag()
  if (!baseline) {
    const guidance = `No SemVer baseline tag found. Commit the current ${version} release state, then run: npm run release:bootstrap`
    if (apply) throw new Error(guidance)
    console.log(guidance)
    console.log('Dry run only. No files, commits, or tags were changed.')
    return
  }
  if (`v${version}` !== baseline.tag) throw new Error(`Latest tag is ${baseline.tag}, but package manifests say ${version}. Restore parity before releasing.`)
  const commits = commitsSince(baseline.tag)
  const level = releaseLevel(commits)
  if (!level) throw new Error('No releasable Conventional Commits found. feat => minor, fix/perf/revert => patch, BREAKING CHANGE or ! => major.')
  const next = bumpVersion(version, level)
  const notes = notesFor(commits)
  if (!notes) throw new Error('Add release notes under [Unreleased] in CHANGELOG.md before creating a release.')
  console.log(`SemVer: ${version} → ${next} (${level})`)
  console.log(`Commits considered: ${commits.filter((commit) => commit.level).length}`)
  if (!apply) {
    console.log('Dry run only. Pass --apply on a clean worktree to update package manifests, changelog, commit, and tag.')
    return
  }
  ensureCleanWorktree()
  writeVersion(next)
  updateChangelog(next, notes)
  git(['add', 'package.json', 'package-lock.json', 'CHANGELOG.md'])
  git(['commit', '-m', `chore(release): v${next}`])
  git(['tag', '-a', `v${next}`, '-m', `Harriet v${next}`])
  console.log(`Created release commit and local tag v${next}. Review and push the commit and tag to the intended remote.`)
}

function main() {
  const args = process.argv.slice(2)
  const allowed = new Set(['--dry-run', '--apply', '--bootstrap'])
  const unknown = args.find((arg) => !allowed.has(arg))
  if (unknown) throw new Error(`Unknown argument: ${unknown}`)
  if (args.includes('--apply') && args.includes('--bootstrap')) throw new Error('Choose either --apply or --bootstrap.')
  if (args.includes('--apply') && args.includes('--dry-run')) throw new Error('Choose either --dry-run or --apply.')
  if (args.includes('--bootstrap')) return bootstrap()
  return release(args.includes('--apply'))
}

try {
  main()
} catch (error) {
  console.error(`Release failed: ${error.message}`)
  process.exitCode = 1
}
