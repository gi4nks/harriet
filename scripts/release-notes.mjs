#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractChangelogNotes, parseVersion } from '../dist/release/semver.js'

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  const opts = { strict: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--strict') {
      opts.strict = true
    } else if (arg === '--changelog' || arg === '--out') {
      const value = argv[++i]
      if (value === undefined) throw new Error(`Missing value for ${arg}`)
      opts[arg.slice(2)] = value
    } else if (arg.startsWith('--changelog=') || arg.startsWith('--out=')) {
      const eq = arg.indexOf('=')
      opts[arg.slice(2, eq)] = arg.slice(eq + 1)
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`)
    } else if (!opts.version) {
      opts.version = arg
    } else {
      throw new Error(`Unexpected extra argument: ${arg}`)
    }
  }
  return opts
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (!opts.version) {
    throw new Error('Usage: release-notes.mjs <version-or-tag> [--changelog <path>] [--out <file>] [--strict]')
  }
  const parsed = parseVersion(opts.version)
  if (!parsed) {
    throw new Error(`Invalid stable SemVer version or tag: ${opts.version}`)
  }
  const canonical = `${parsed.major}.${parsed.minor}.${parsed.patch}`
  const changelogPath = opts.changelog ? path.resolve(opts.changelog) : path.join(defaultRoot, 'CHANGELOG.md')
  const changelog = readFileSync(changelogPath, 'utf8')
  const notes = extractChangelogNotes(changelog, canonical, { fallbackUnreleased: true })
  if (notes === null && opts.strict) {
    throw new Error(`No changelog notes found for ${canonical} in ${changelogPath}`)
  }
  const output = notes ?? `Release v${canonical}. See CHANGELOG.md for details.`

  if (opts.out) {
    const outPath = path.resolve(opts.out)
    writeFileSync(outPath, `${output}\n`, 'utf8')
    console.log(`Wrote release notes for v${canonical} to ${outPath}`)
    return
  }
  process.stdout.write(`${output}\n`)
}

try {
  main()
} catch (error) {
  console.error(`Release notes extraction failed: ${error.message}`)
  process.exitCode = 1
}
