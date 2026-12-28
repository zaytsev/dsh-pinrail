import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { run } from '../index.js'
import { Terminal } from '../terminal.js'

function agentStub() {
  const selectedModels = []
  const messages = []
  const agent = {
    session: { id: 'session-1', seq: 0, eventAt() { return undefined } },
    status: 'idle',
    model: {
      current() { return { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'max' } },
      select(selection) { selectedModels.push(selection) },
    },
    async whenIdle() {},
    followup(message) { messages.push(message) },
  }
  return { agent, selectedModels, messages }
}

async function execute({ argv, agentPresets, observation, events = [] }) {
  const { agent, selectedModels, messages } = agentStub()
  let operation
  let observed = false
  let disposed = false
  const listeners = new Map()

  const services = {
    cmdlineArgs: { get: () => argv },
    loader: { await: async () => {} },
    agents: {
      async create(options) {
        operation = { kind: 'create', options }
        await options.setup({ kind: 'agent-scope' }, agent)
        return { agent, dispose: async () => {} }
      },
      async resume(options) {
        operation = { kind: 'resume', options }
        await options.setup({ kind: 'agent-scope' }, agent)
        return { agent, dispose: async () => {} }
      },
    },
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }),
    },
    sessions: { flush: async () => {} },
    sessionQuery: observation === undefined
      ? undefined
      : {
          async observeSession(sessionId) {
            observed = sessionId
            return {
              ...observation,
              [Symbol.dispose]() { disposed = true },
            }
          },
        },
    agentPresets,
    fs: { resolve: async path => path, processPath: path => path },
  }

  const ctx = {
    get: name => services[name],
    on(name, listener) {
      const entries = listeners.get(name) ?? []
      entries.push(listener)
      listeners.set(name, entries)
      return () => {
        const index = entries.indexOf(listener)
        if (index !== -1) entries.splice(index, 1)
      }
    },
  }
  const input = new PassThrough()
  const output = new PassThrough()
  const error = new PassThrough()
  let stdout = ''
  let stderr = ''
  output.on('data', chunk => { stdout += chunk.toString('utf8') })
  error.on('data', chunk => { stderr += chunk.toString('utf8') })
  const terminal = new Terminal({ input, output, error })
  let exitCode
  const running = run(ctx, code => { exitCode = code }, terminal)
  setImmediate(() => {
    for (const event of events) {
      for (const listener of listeners.get('session/event') ?? []) listener(agent.session, event)
    }
    input.end()
  })
  try {
    await running
  } catch (failure) {
    return { failure, operation, selectedModels, messages, observed, disposed, stdout, stderr }
  }
  return { exitCode, operation, selectedModels, messages, observed, disposed, stdout, stderr }
}

test('a new session mounts and records the profile default agent preset', async () => {
  const resolved = []
  const mounted = []
  const result = await execute({
    argv: ['--pinrail-cli', '--task', 'hello'],
    agentPresets: {
      async resolve(preset) {
        resolved.push(preset)
        return { id: 'ptc' }
      },
      async mount(scope, preset) {
        mounted.push({ scope, preset })
        return { id: preset }
      },
    },
  })

  assert.equal(result.failure, undefined)
  assert.equal(result.exitCode, 0)
  assert.deepEqual(resolved, [undefined])
  assert.deepEqual(mounted, [{ scope: { kind: 'agent-scope' }, preset: 'ptc' }])
  assert.equal(result.operation.kind, 'create')
  assert.equal(result.operation.options.meta.agentPreset, 'ptc')
  assert.equal(result.messages.length, 1)
})

test('resume mounts the latest preset recorded by the session', async () => {
  const resolved = []
  const mounted = []
  const result = await execute({
    argv: ['--resume', 'ses_1', '--task', 'continue'],
    observation: {
      header: { cwd: '/work', agentPreset: 'native' },
      events: [
        { type: 'agent-preset/selected', data: { agentPreset: 'ptc' } },
      ],
    },
    agentPresets: {
      async resolve(preset) {
        resolved.push(preset)
        return { id: preset }
      },
      async mount(scope, preset) {
        mounted.push({ scope, preset })
        return { id: preset }
      },
    },
  })

  assert.equal(result.failure, undefined)
  assert.equal(result.exitCode, 0)
  assert.deepEqual(resolved, ['ptc'])
  assert.deepEqual(mounted, [{ scope: { kind: 'agent-scope' }, preset: 'ptc' }])
  assert.equal(result.observed, 'ses_1')
  assert.equal(result.disposed, true)
  assert.deepEqual(result.selectedModels, [
    { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'max' },
  ])
})

test('resume rejects a recorded preset when the profile has no preset registry', async () => {
  const result = await execute({
    argv: ['--resume', 'ses_1', '--task', 'continue'],
    observation: {
      header: { cwd: '/work', agentPreset: 'ptc' },
      events: [],
    },
  })

  assert.match(result.failure.message, /has no agent-preset registry/)
  assert.equal(result.operation, undefined)
  assert.equal(result.observed, 'ses_1')
  assert.equal(result.disposed, true)
})

test('a preset-free profile creates the same metadata as before', async () => {
  const result = await execute({ argv: ['--task', 'hello'] })

  assert.equal(result.failure, undefined)
  assert.equal(result.exitCode, 0)
  assert.equal(result.operation.kind, 'create')
  assert.deepEqual(result.operation.options.meta, { cwd: '.' })
})

test('prints nested PTC calls with their parsed arguments', async () => {
  const result = await execute({
    argv: ['--task', 'hello'],
    events: [
      {
        type: 'tool/ptc-dispatch-start',
        data: { name: 'read', arguments: { file_path: '/tmp/example.txt' } },
      },
    ],
  })

  assert.equal(result.failure, undefined)
  assert.equal(result.exitCode, 0)
  assert.match(result.stdout, /\n  \[read\] \/tmp\/example\.txt\n/)
})
