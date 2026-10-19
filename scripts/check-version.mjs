#!/usr/bin/env node
import { readFileSync } from 'node:fs'

const stableVersionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'))
const expected = pkg.version

if (!stableVersionPattern.test(expected)) {
  throw new Error(`package.json version is not stable SemVer: ${expected}`)
}
if (lock.version !== expected || lock.packages?.['']?.version !== expected) {
  throw new Error(`Version mismatch: package.json=${expected}, package-lock.json=${lock.version}, package-lock root=${lock.packages?.['']?.version}`)
}

const tag = process.argv[2]
if (tag !== undefined) {
  const tagVersion = tag.startsWith('v') ? tag.slice(1) : ''
  if (!stableVersionPattern.test(tagVersion) || tagVersion !== expected) {
    throw new Error(`Release tag ${tag} must be v${expected} to match package manifests`)
  }
}

console.log(`Version metadata is consistent: ${expected}${tag ? ` (${tag})` : ''}`)
