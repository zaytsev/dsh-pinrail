#!/usr/bin/env node
/**
 * Install the minimal Pinrail DSH profile and the manifest Pinrail uses to
 * launch and resume it. This does not modify any other DSH profile.
 *
 * Usage:
 *   node scripts/install-profile.mjs --dsh /path/to/dsh [--home /path/to/dsh-home] [--profile pinrail]
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '..')
const reporterDir = join(repo, 'packages', 'dsh-pinrail')
const cliDir = join(repo, 'packages', 'dsh-pinrail-cli')

function fail(message) {
  process.stderr.write('dsh-pinrail setup: ' + message + '\n')
  process.exit(1)
}

function parse(argv) {
  const options = {}
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--help' || argument === '-h') {
      process.stdout.write('Usage: node scripts/install-profile.mjs --dsh <dsh-launcher> [--home <dsh-home>] [--profile pinrail]\n')
      process.exit(0)
    }
    if (argument === '--dsh' || argument === '--home' || argument === '--profile' || argument === '--source-profile') {
      const value = argv[index + 1]
      if (value === undefined) fail(argument + ' needs a value')
      index += 1
      options[argument.slice(2)] = value
      continue
    }
    fail('unknown argument: ' + argument)
  }
  if (!options.dsh) fail('--dsh <dsh-launcher> is required; use the launcher of the DSH installation that should run Pinrail sessions')
  options.dsh = resolve(options.dsh)
  if (!existsSync(options.dsh)) fail('DSH launcher does not exist: ' + options.dsh)
  options.profile = options.profile || 'pinrail'
  options.sourceProfile = options['source-profile'] || 'web'
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(options.profile)) fail('--profile must use lowercase letters, digits, hyphens and underscores')
  options.home = resolve(options.home || process.env.DSH_HOME || join(homedir(), '.dsh'))
  return options
}

function installDir(dsh) {
  const fromEnv = process.env.DSH_INSTALL_DIR
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  try {
    const launcher = readFileSync(dsh, 'utf8')
    const match = launcher.match(/(\/[^'"\s]+\/apps\/cli)\/lib\/bin\.js/)
    if (match && existsSync(match[1])) return match[1]
  } catch {
    // A binary launcher has no readable script text; the environment candidate remains.
  }
  return undefined
}

function toolPath() {
  const entries = [dirname(process.execPath), ...String(process.env.PATH || '').split(delimiter).filter(Boolean)]
  const install = installDir(options.dsh)
  if (install) {
    for (const candidate of [
      join(install, '..', '..', 'node_modules', '.bin'),
      join(install, 'node_modules', '.bin'),
      join(install, '..', '..', '..', 'node_modules', '.bin'),
    ]) {
      if (existsSync(join(candidate, 'pnpm')) || existsSync(join(candidate, 'pnpm.cmd'))) entries.unshift(candidate)
    }
  }
  return [...new Set(entries)].join(delimiter)
}

function run(dsh, args, env, { timeout = 120000 } = {}) {
  const result = spawnSync(dsh, args, {
    env: { ...process.env, ...env, PATH: toolPath() },
    encoding: 'utf8',
    timeout,
  })
  if (result.error) fail(String(result.error.message))
  if (result.status !== 0) {
    fail('command failed: ' + dsh + ' ' + args.join(' ') + '\n' + (result.stderr || '') + (result.stdout || ''))
  }
  return result
}

const options = parse(process.argv.slice(2))
const env = { DSH_HOME: options.home }
const profileDir = join(options.home, 'profiles', options.profile)
const marker = join(profileDir, '.dsh-pinrail-profile.json')

mkdirSync(options.home, { recursive: true })
if (existsSync(profileDir)) {
  if (!existsSync(marker)) {
    fail('profile "' + options.profile + '" already exists and was not created by this setup; choose another --profile name')
  }
} else {
  // Start from the shipped base-only headless template, then replace its bundle
  // list with base plus our reporter and terminal agent.
  run(options.dsh, ['--profile', options.profile, '--from-default-profile', 'headless', '--dump-config'], env)
}

if (!existsSync(join(profileDir, 'package.json'))) fail('the profile was not initialized: ' + profileDir)

run(options.dsh, ['plugin', '--profile', options.profile, 'add', reporterDir, cliDir], env)

const packagePath = join(profileDir, 'package.json')
const manifest = JSON.parse(readFileSync(packagePath, 'utf8'))
manifest.dsh = manifest.dsh ?? {}
manifest.dsh.profile = manifest.dsh.profile ?? {}
manifest.dsh.profile.bundles = ['@deepseek-ai/dsh-base', 'dsh-pinrail', 'dsh-pinrail-cli']
writeFileSync(packagePath, JSON.stringify(manifest, null, 2) + '\n')
writeFileSync(marker, JSON.stringify({ protocol: 1, createdBy: 'dsh-pinrail setup' }, null, 2) + '\n')

// Reuse the model/provider configuration of the profile the person already
// uses. These rows name providers and credential references, never secret
// values. UI-only rows are not copied.
const sourcePatch = join(options.home, 'profiles', options.sourceProfile, 'cordis.patch.yml')
if (existsSync(sourcePatch)) {
  const wanted = id => id === 'agent-default-model' || id.startsWith('llm-')
  const lines = readFileSync(sourcePatch, 'utf8').split(/\r?\n/)
  const entries = []
  let current
  for (const line of lines) {
    if (line.startsWith('- ')) {
      if (current) entries.push(current)
      current = { lines: [line] }
    } else if (current) {
      current.lines.push(line)
    }
  }
  if (current) entries.push(current)
  const kept = []
  for (const entry of entries) {
    const match = entry.lines[0].match(/^-\s*id:\s*["']?([^"'\s]+)/)
    const id = match ? match[1].trim() : ''
    if (id && wanted(id)) kept.push(entry.lines.join('\n').trimEnd())
  }
  if (kept.length > 0) {
    const header = lines.filter(line => line.startsWith('#')).join('\n')
    writeFileSync(join(profileDir, 'cordis.patch.yml'), (header ? header + '\n' : '') + kept.join('\n') + '\n')
  }
}

run(options.dsh, ['--profile', options.profile, '--help'], env, { timeout: 60000 })

const pinrailDir = join(options.home, 'pinrail')
mkdirSync(pinrailDir, { recursive: true })
const agent = {
  protocol: 1,
  dsh: options.dsh,
  profile: options.profile,
}
writeFileSync(join(pinrailDir, 'agent.json'), JSON.stringify(agent, null, 2) + '\n')

process.stdout.write('Installed DSH profile "' + options.profile + '" in ' + options.home + '\n')
process.stdout.write('Pinrail will launch: ' + options.dsh + ' --profile ' + options.profile + '\n')
process.stdout.write('Manifest: ' + join(pinrailDir, 'agent.json') + '\n')
process.stdout.write('Next: install/connect the Pinrail skill for DSH in Pinrail, then start a DSH session from Pinrail.\n')
