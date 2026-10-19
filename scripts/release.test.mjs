import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const temp = mkdtempSync(path.join(tmpdir(), 'harriet-semver-test-'))
const run = (command, args, options = {}) => execFileSync(command, args, { cwd: temp, encoding: 'utf8', ...options }).trim()
const write = (relative, contents) => {
  const target = path.join(temp, relative)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, contents)
}

test('release preview is read-only and apply synchronizes package, changelog, commit, and tag', () => {
  try {
    mkdirSync(path.join(temp, 'scripts'), { recursive: true })
    mkdirSync(path.join(temp, 'dist/release'), { recursive: true })
    copyFileSync(path.join(projectRoot, 'scripts/release.mjs'), path.join(temp, 'scripts/release.mjs'))
    copyFileSync(path.join(projectRoot, 'dist/release/semver.js'), path.join(temp, 'dist/release/semver.js'))
    write('package.json', '{"name":"harriet","version":"0.1.0","type":"module"}\n')
    write('package-lock.json', '{"name":"harriet","version":"0.1.0","packages":{"":{"name":"harriet","version":"0.1.0"}}}\n')
    write('CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n### Added\n- Add rule inspection\n')
    run('git', ['init', '-q'])
    run('git', ['config', 'user.name', 'Harriet Test'])
    run('git', ['config', 'user.email', 'harriet-test@example.invalid'])
    run('git', ['add', '.'])
    run('git', ['commit', '-qm', 'chore(release): v0.1.0'])
    run('git', ['tag', '-a', 'v0.1.0', '-m', 'Harriet v0.1.0'])
    run('git', ['commit', '--allow-empty', '-m', 'feat(cli): add rules inspection'])

    const script = path.join(temp, 'scripts/release.mjs')
    const preview = run('node', [script, '--dry-run'])
    assert.match(preview, /0\.1\.0 → 0\.2\.0 \(minor\)/)
    assert.equal(JSON.parse(readFileSync(path.join(temp, 'package.json'))).version, '0.1.0')
    assert.equal(run('git', ['tag', '--list', 'v0.2.0']), '')

    run('node', [script, '--apply'])
    assert.equal(JSON.parse(readFileSync(path.join(temp, 'package.json'))).version, '0.2.0')
    assert.equal(JSON.parse(readFileSync(path.join(temp, 'package-lock.json'))).packages[''].version, '0.2.0')
    assert.match(readFileSync(path.join(temp, 'CHANGELOG.md'), 'utf8'), /## \[0\.2\.0\]/)
    assert.equal(run('git', ['tag', '--list', 'v0.2.0']), 'v0.2.0')
    assert.equal(run('git', ['cat-file', '-t', 'v0.2.0']), 'tag')
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})

test('release apply refuses a dirty worktree before changing version files', () => {
  const dirty = mkdtempSync(path.join(tmpdir(), 'harriet-semver-dirty-'))
  try {
    mkdirSync(path.join(dirty, 'scripts'), { recursive: true })
    mkdirSync(path.join(dirty, 'dist/release'), { recursive: true })
    copyFileSync(path.join(projectRoot, 'scripts/release.mjs'), path.join(dirty, 'scripts/release.mjs'))
    copyFileSync(path.join(projectRoot, 'dist/release/semver.js'), path.join(dirty, 'dist/release/semver.js'))
    writeFileSync(path.join(dirty, 'package.json'), '{"name":"harriet","version":"0.1.0","type":"module"}\n')
    writeFileSync(path.join(dirty, 'package-lock.json'), '{"name":"harriet","version":"0.1.0","packages":{"":{"name":"harriet","version":"0.1.0"}}}\n')
    writeFileSync(path.join(dirty, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n- Release notes\n')
    const exec = (args) => execFileSync('git', args, { cwd: dirty, encoding: 'utf8' })
    exec(['init', '-q'])
    exec(['config', 'user.name', 'Harriet Test'])
    exec(['config', 'user.email', 'harriet-test@example.invalid'])
    exec(['add', '.'])
    exec(['commit', '-qm', 'chore(release): v0.1.0'])
    exec(['tag', '-a', 'v0.1.0', '-m', 'Harriet v0.1.0'])
    exec(['commit', '--allow-empty', '-m', 'fix: repair a defect'])
    writeFileSync(path.join(dirty, 'README.md'), 'uncommitted\n')
    assert.throws(
      () => execFileSync('node', [path.join(dirty, 'scripts/release.mjs'), '--apply'], { cwd: dirty, encoding: 'utf8', stdio: 'pipe' }),
      (error) => /worktree must be clean/.test(error.stderr.toString()),
    )
    assert.equal(JSON.parse(readFileSync(path.join(dirty, 'package.json'))).version, '0.1.0')
    assert.equal(exec(['tag', '--list', 'v0.1.1']).trim(), '')
  } finally {
    rmSync(dirty, { recursive: true, force: true })
  }
})
