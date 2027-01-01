import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

function setup(config = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pinrail-tool-'))
  const fake = join(dir, 'pinrail')
  writeFileSync(fake, '#!/bin/sh\nprintf "stdout:%s\\n" "$*"\nprintf "session:%s\\n" "$DSH_SESSION_ID" >&2\nexit 0\n')
  chmodSync(fake, 0o755)
  let registered
  const ctx = {
    on() { return () => {} },
    effect(factory) { factory(); return () => {} },
    logger: { warn() {} },
    tools: { register(definition) { registered = definition; return () => {} } },
  }
  apply(ctx, { pinrailCommand: fake, browserContext: false, promptHookTimeoutMs: 1500, ...config })
  return { dir, registered }
}

function execution(dir, signal = new AbortController().signal) {
  return {
    signal,
    agent: { session: { id: 'session-tool', header: { cwd: dir } } },
  }
}

test('registers a pinrail tool with no timeout and runs the CLI directly', async () => {
  const { dir, registered } = setup()

  assert.equal(registered?.name, 'pinrail')
  assert.equal(registered.timeoutMs, undefined)
  assert.equal(registered.parameters.required.includes('args'), true)
  assert.match(registered.description, /instead of bash or any shell/)
  assert.match(registered.description, /Do not run `pinrail` in bash/)

  const result = await registered.execute({ args: ['status', 'hello world'] }, execution(dir))
  assert.equal(result.exitCode, 0)
  assert.equal(result.signal, null)
  assert.equal(result.aborted, false)
  assert.equal(result.stdout, 'stdout:status hello world\n')
  assert.equal(result.stderr, 'session:session-tool\n')
  assert.deepEqual(registered.output.render({}, result), [{ type: 'text', text: 'stdout:status hello world\n\nsession:session-tool' }])
})

test('pinrail tool rejects invalid arguments', async () => {
  const { dir, registered } = setup()
  const exec = execution(dir)

  await assert.rejects(() => registered.execute({}, exec), /invalid arguments: \/args: must be an array of strings/)
  await assert.rejects(() => registered.execute({ args: ['status', 1] }, exec), /\/args\/1: must be a string/)
})

test('pinrail tool registration can be disabled in config', () => {
  const { registered } = setup({ pinrailTool: false })
  assert.equal(registered, undefined)
})

test('pinrail tool cancellation kills the CLI process', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pinrail-tool-cancel-'))
  const fake = join(dir, 'pinrail')
  writeFileSync(fake, '#!/bin/sh\nsleep 30\n')
  chmodSync(fake, 0o755)
  let registered
  const ctx = {
    on() { return () => {} },
    effect(factory) { factory(); return () => {} },
    logger: { warn() {} },
    tools: { register(definition) { registered = definition; return () => {} } },
  }
  apply(ctx, { pinrailCommand: fake, browserContext: false, promptHookTimeoutMs: 1500 })
  const controller = new AbortController()
  const running = registered.execute({ args: ['ask', 'wait'] }, execution(dir, controller.signal))
  setTimeout(() => controller.abort(), 50)
  const result = await running
  assert.equal(result.aborted, true)
  assert.equal(result.signal, 'SIGKILL')
})
