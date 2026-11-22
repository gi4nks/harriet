#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateConventionalCommit } from '../dist/release/semver.js'

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  const opts = { cwd: defaultRoot }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--message' || arg === '--env' || arg === '--range' || arg === '--cwd') {
      const value = argv[++i]
      if (value === undefined) throw new Error(`Missing value for ${arg}`)
      opts[arg.slice(2)] = value
    } else if (arg.startsWith('--message=') || arg.startsWith('--env=') || arg.startsWith('--range=') || arg.startsWith('--cwd=')) {
      const eq = arg.indexOf('=')
      opts[arg.slice(2, eq)] = arg.slice(eq + 1)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  const modes = ['message', 'env', 'range'].filter((key) => opts[key] !== undefined)
  if (modes.length > 1) {
    throw new Error('Choose at most one of --message, --env, or --range.')
  }
  return opts
}

function readGitCommits(cwd, range) {
  let args
  if (range) {
    const sep = range.indexOf('..')
    const from = sep >= 0 ? range.slice(0, sep) : ''
    const to = sep >= 0 ? range.slice(sep + 2) : ''
    if (!from || !to || to.includes('..')) {
      throw new Error(`Invalid commit range "${range}". Expected <from>..<to>.`)
    }
    args = /^0+$/.test(from)
      ? ['log', '-1', '--format=%H%x1f%s%x1f%b%x1e', to]
      : ['log', `${from}..${to}`, '--format=%H%x1f%s%x1f%b%x1e']
  } else {
    args = ['log', '-1', '--format=%H%x1f%s%x1f%b%x1e', 'HEAD']
  }

  const raw = execFileSync('git', args, { cwd, encoding: 'utf8' })
  return raw
    .split('\x1e')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [hash = '', subject = '', ...rest] = entry.split('\x1f')
      const body = rest.join('\x1f').trim()
      return {
        hash: hash.slice(0, 8),
        subject,
        message: body ? `${subject}\n\n${body}` : subject,
      }
    })
}

function failInvalid(failures) {
  for (const failure of failures) {
    console.error(`Invalid Conventional Commit ${failure.label}: ${failure.reason}`)
  }
  console.error('Expected format: <type>[optional (scope)][!]: <description>')
  process.exitCode = 1
}

function main() {
  const opts = parseArgs(process.argv.slice(2))

  if (opts.message !== undefined || opts.env !== undefined) {
    const text = opts.env !== undefined ? (process.env[opts.env] ?? '') : opts.message
    const res = validateConventionalCommit(text, { allowMerge: false })
    if (!res.ok) {
      const preview = text.trim().split(/\r?\n/)[0] || '(empty)'
      failInvalid([{ label: `"${preview}"`, reason: res.reason }])
      return
    }
    console.log(`Conventional Commits check passed (${res.parsed.type}${res.parsed.scope ? `(${res.parsed.scope})` : ''}).`)
    return
  }

  const commits = readGitCommits(path.resolve(opts.cwd), opts.range)
  const failures = []
  for (const commit of commits) {
    const res = validateConventionalCommit(commit.message, { allowMerge: true })
    if (!res.ok) {
      failures.push({ label: `${commit.hash} ("${commit.subject}")`, reason: res.reason })
    }
  }
  if (failures.length > 0) {
    failInvalid(failures)
    return
  }
  console.log(`Conventional Commits check passed (${commits.length} commit${commits.length === 1 ? '' : 's'}).`)
}

try {
  main()
} catch (error) {
  console.error(`Commit check failed: ${error.message}`)
  process.exitCode = 1
}
