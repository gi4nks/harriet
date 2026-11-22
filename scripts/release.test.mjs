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

test('check-commits validates messages, env vars, commit ranges, and zero-base ranges', () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'harriet-commits-test-'))
  try {
    const checkScript = path.join(projectRoot, 'scripts/check-commits.mjs')
    const execGit = (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
    execGit(['init', '-q'])
    execGit(['config', 'user.name', 'Harriet Test'])
    execGit(['config', 'user.email', 'harriet-test@example.invalid'])
    execGit(['commit', '--allow-empty', '-m', 'chore: init repo'])
    const baseSha = execGit(['rev-parse', 'HEAD'])
    execGit(['commit', '--allow-empty', '-m', 'feat(release): support github releases'])
    execGit(['commit', '--allow-empty', '-m', 'Merge branch \'main\' into feat/release'])
    const headSha = execGit(['rev-parse', 'HEAD'])

    const msgOut = execFileSync('node', [checkScript, '--message', 'fix(core): handle edge case'], { encoding: 'utf8' })
    assert.match(msgOut, /Conventional Commits check passed/)

    const envOut = execFileSync('node', [checkScript, '--env', 'HARRIET_PR_TITLE'], {
      encoding: 'utf8',
      env: { ...process.env, HARRIET_PR_TITLE: 'docs(release): document semver workflow' },
    })
    assert.match(envOut, /Conventional Commits check passed/)

    const rangeOut = execFileSync('node', [checkScript, '--cwd', repo, '--range', `${baseSha}..${headSha}`], { encoding: 'utf8' })
    assert.match(rangeOut, /2 commits/)

    const zeroRangeOut = execFileSync('node', [
      checkScript,
      '--cwd', repo,
      '--range', `0000000000000000000000000000000000000000..${baseSha}`,
    ], { encoding: 'utf8' })
    assert.match(zeroRangeOut, /1 commit\)/)

    assert.throws(
      () => execFileSync('node', [checkScript, '--message', 'bad commit subject'], { encoding: 'utf8', stdio: 'pipe' }),
      (error) => error.status === 1 && /Invalid Conventional Commit/.test(error.stderr.toString()),
    )

    assert.throws(
      () => execFileSync('node', [checkScript, '--env', 'HARRIET_PR_TITLE'], {
        encoding: 'utf8',
        stdio: 'pipe',
        env: { ...process.env, HARRIET_PR_TITLE: 'WIP: broken title' },
      }),
      (error) => error.status === 1 && /Invalid Conventional Commit/.test(error.stderr.toString()),
    )

    execGit(['commit', '--allow-empty', '-m', 'update stuff without type'])
    const badHead = execGit(['rev-parse', 'HEAD'])
    assert.throws(
      () => execFileSync('node', [checkScript, '--cwd', repo, '--range', `${headSha}..${badHead}`], { encoding: 'utf8', stdio: 'pipe' }),
      (error) => error.status === 1 && /Invalid Conventional Commit/.test(error.stderr.toString()),
    )
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('release-notes extracts changelog sections, falls back on bootstrap, writes files, and enforces --strict', () => {
  const notesDir = mkdtempSync(path.join(tmpdir(), 'harriet-notes-test-'))
  try {
    const notesScript = path.join(projectRoot, 'scripts/release-notes.mjs')
    const releasedFile = path.join(notesDir, 'CHANGELOG.released.md')
    writeFileSync(releasedFile, [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '### Added',
      '- Unreleased item',
      '',
      '## [0.2.0] - 2026-11-22',
      '### Added',
      '- Automated GitHub Release workflow',
      '',
      '## [0.1.0] - 2026-10-19',
      '### Added',
      '- Initial release',
      '',
    ].join('\n'))

    const extracted = execFileSync('node', [notesScript, 'v0.2.0', '--changelog', releasedFile], { encoding: 'utf8' })
    assert.equal(extracted.trim(), '### Added\n- Automated GitHub Release workflow')

    const outFile = path.join(notesDir, 'release-notes.md')
    const writeMsg = execFileSync('node', [notesScript, '0.2.0', '--changelog', releasedFile, '--out', outFile], { encoding: 'utf8' })
    assert.match(writeMsg, /Wrote release notes for v0\.2\.0/)
    assert.equal(readFileSync(outFile, 'utf8'), '### Added\n- Automated GitHub Release workflow\n')

    const fallbackMissing = execFileSync('node', [notesScript, 'v0.3.0', '--changelog', releasedFile], { encoding: 'utf8' })
    assert.equal(fallbackMissing.trim(), 'Release v0.3.0. See CHANGELOG.md for details.')

    assert.throws(
      () => execFileSync('node', [notesScript, 'v0.3.0', '--changelog', releasedFile, '--strict'], { encoding: 'utf8', stdio: 'pipe' }),
      (error) => error.status === 1 && /No changelog notes found for 0\.3\.0/.test(error.stderr.toString()),
    )

    const bootstrapFile = path.join(notesDir, 'CHANGELOG.bootstrap.md')
    writeFileSync(bootstrapFile, '# Changelog\n\n## [Unreleased]\n\n### Added\n- First public baseline\n')
    const bootstrapNotes = execFileSync('node', [notesScript, 'v0.1.0', '--changelog', bootstrapFile], { encoding: 'utf8' })
    assert.equal(bootstrapNotes.trim(), '### Added\n- First public baseline')
  } finally {
    rmSync(notesDir, { recursive: true, force: true })
  }
})
