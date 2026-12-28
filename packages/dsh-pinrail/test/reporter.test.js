import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(read, predicate, timeout = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (predicate(read())) return read()
    await sleep(20)
  }
  throw new Error('timed out waiting for hook reports: ' + JSON.stringify(read()))
}

test('reports lifecycle, waits and prompt context in order', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pinrail-reporter-'))
  const log = join(dir, 'hooks.log')
  const fake = join(dir, 'pinrail')
  writeFileSync(fake, '#!/bin/sh\ncat > /dev/null\nevent="$3"\njson=$(cat 2>/dev/null || true)\nprintf "%s\\n" "$event" >> "$PINRAIL_FAKE_LOG"\nprintf "%s" "$PINRAIL_FAKE_CONTEXT"\n')
  chmodSync(fake, 0o755)
  process.env.PINRAIL_FAKE_LOG = log
  process.env.PINRAIL_FAKE_CONTEXT = 'tab context'

  const listeners = new Map()
  const ctx = {
    on(event, listener) {
      listeners.set(event, listener)
      return () => listeners.delete(event)
    },
    effect(factory) {
      factory()
      return () => {}
    },
    logger: { warn() {} },
  }
  apply(ctx, { pinrailCommand: fake, browserContext: true, promptHookTimeoutMs: 1500 })
  const emit = (event, ...args) => listeners.get(event)?.(...args)
  const read = () => {
    try { return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) } catch { return [] }
  }
  const session = { id: 'session-1', header: { cwd: dir }, seq: 0, eventAt() { return undefined } }
  const agent = { session, status: 'idle' }
  emit('agent/created', { agent, source: 'startup' })
  await waitFor(read, lines => lines.includes('started'))
  emit('agent/status', { agent, status: 'running' })

  emit('session/event', session, { type: 'turn/start', data: { turn: 1 } })
  emit('session/event', session, { type: 'tool/call', data: { name: 'ask_user_question', callId: 'q1', arguments: '{"questions":[{"question":"Proceed?"}]}' } })
  await waitFor(read, lines => lines.includes('needs_input'))
  emit('session/event', session, { type: 'approval/asked', data: { id: 'a1', toolName: 'bash', callId: 'c1' } })
  emit('session/event', session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Done' }] } } })
  emit('session/event', session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await waitFor(read, lines => lines.includes('turn_ended'))

  const promptMessages = [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Hello' }] }]
  const decision = await emit('agent/pre-step', { agent, messages: promptMessages, turn: 2 }, async () => ({ kind: 'enter', messages: [] }))
  assert.equal(decision.kind, 'enter')
  assert.equal(decision.messages.at(-1).source.kind, 'pinrail-context')
  await waitFor(read, lines => lines.includes('prompt'))

  const events = read()
  assert.deepEqual(events.slice(0, 6), ['started', 'working', 'needs_input', 'needs_input', 'turn_ended', 'prompt'])
  emit('agent/disposed', { agent })
  await waitFor(read, lines => lines.includes('ended'))
})
