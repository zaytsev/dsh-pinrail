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

test('tracks nested PTC questions and approvals', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pinrail-reporter-ptc-'))
  const log = join(dir, 'hooks.log')
  const fake = join(dir, 'pinrail')
  writeFileSync(fake, '#!/bin/sh\nevent="$3"\ninput=$(cat)\nprintf "%s\\t%s\\n" "$event" "$input" >> "$PINRAIL_FAKE_LOG"\n')
  chmodSync(fake, 0o755)
  process.env.PINRAIL_FAKE_LOG = log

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
  apply(ctx, { pinrailCommand: fake, browserContext: false, promptHookTimeoutMs: 1500 })
  const emit = (event, ...args) => listeners.get(event)?.(...args)
  const read = () => {
    let text = ''
    try { text = readFileSync(log, 'utf8') } catch {}
    return text.split('\n').filter(Boolean).map(line => {
      const split = line.indexOf('\t')
      const event = split === -1 ? line : line.slice(0, split)
      const raw = split === -1 ? '' : line.slice(split + 1)
      let body
      try { body = JSON.parse(raw) } catch {}
      return { event, body }
    })
  }
  const workingCount = rows => rows.filter(row => row.event === 'working').length
  const session = { id: 'session-ptc', header: { cwd: dir }, seq: 0, eventAt() { return undefined } }
  const agent = { session, status: 'idle' }

  emit('agent/created', { agent, source: 'startup' })
  await waitFor(read, rows => rows.some(row => row.event === 'started'))
  emit('agent/status', { agent, status: 'running' })
  await waitFor(read, rows => workingCount(rows) === 1)

  emit('session/event', session, { type: 'turn/start', data: { turn: 1 } })
  emit('session/event', session, {
    type: 'tool/ptc-dispatch-start',
    data: {
      rootCallId: 'run-1', parentCallId: 'run-1', subCallId: 'run-1:ptc:1',
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'choice', question: 'Choose inside PTC?' }] },
    },
  })
  const questionWait = await waitFor(read, rows => rows.some(row => row.event === 'needs_input'))
  const questionBody = questionWait.find(row => row.event === 'needs_input').body
  assert.equal(questionBody.wait, 'question')
  assert.equal(questionBody.tool, 'ask_user_question')
  assert.equal(questionBody.summary, 'Choose inside PTC?')

  emit('session/event', session, {
    type: 'tool/ptc-dispatch',
    data: {
      rootCallId: 'run-1', parentCallId: 'run-1', subCallId: 'run-1:ptc:1',
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'choice', question: 'Choose inside PTC?' }] },
      isError: false,
      content: [{ type: 'text', text: '{"answers":[]}' }],
    },
  })
  await waitFor(read, rows => workingCount(rows) === 2)

  emit('session/event', session, {
    type: 'tool/ptc-dispatch-start',
    data: {
      rootCallId: 'run-1', parentCallId: 'run-1', subCallId: 'run-1:ptc:2',
      name: 'bash',
      arguments: { command: 'echo nested' },
    },
  })
  emit('session/event', session, {
    type: 'approval/asked',
    data: { id: 'approval-1', toolName: 'bash', callId: 'run-1:ptc:2', reason: 'approval needed' },
  })
  const permissionWait = await waitFor(read, rows => rows.some(row => row.body?.wait === 'permission'))
  const permissionBody = permissionWait.find(row => row.body?.wait === 'permission').body
  assert.equal(permissionBody.wait, 'permission')
  assert.equal(permissionBody.tool, 'bash')
  assert.equal(permissionBody.summary, 'echo nested')
  emit('session/event', session, { type: 'approval/decided', data: { id: 'approval-1', decision: 'allowed-once' } })
  await waitFor(read, rows => workingCount(rows) === 3)
})
