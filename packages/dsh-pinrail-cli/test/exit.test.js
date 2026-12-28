import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { run } from '../index.js'
import { Terminal } from '../terminal.js'

function agentStub() {
  const messages = []
  const agent = {
    session: { id: 'session-1', seq: 0, eventAt() { return undefined } },
    status: 'idle',
    model: {
      current() { return { provider: 'deepseek-official', model: 'deepseek-flash' } },
      select() {},
    },
    async whenIdle() {},
    followup(message) { messages.push(message) },
  }
  return { agent, messages }
}

async function execute({ steps, endAfterSteps = true }) {
  const { agent, messages } = agentStub()
  const services = {
    cmdlineArgs: { get: () => ['--pinrail-cli'] },
    loader: { await: async () => {} },
    agents: {
      async create(options) {
        await options.setup({ kind: 'agent-scope' }, agent)
        return { agent, dispose: async () => {} }
      },
    },
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }),
    },
    sessions: { flush: async () => {} },
    fs: { resolve: async path => path, processPath: path => path },
  }
  const ctx = {
    get: name => services[name],
    on() { return () => {} },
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
  let timedOut = false
  const running = run(ctx, code => { exitCode = code }, terminal)

  return await new Promise(resolve => {
    let settled = false
    const settle = value => {
      if (settled) return
      settled = true
      clearTimeout(safety)
      resolve(value)
    }
    const safety = setTimeout(() => {
      timedOut = true
      input.end()
    }, 250)
    running.then(
      () => settle({ exitCode, timedOut, messages, stdout, stderr }),
      failure => settle({ failure, timedOut, messages, stdout, stderr }),
    )
    setImmediate(async () => {
      for (const step of steps) {
        if (typeof step === 'number') await new Promise(done => setTimeout(done, step))
        else input.write(step)
      }
      if (endAfterSteps) input.end()
    })
  })
}

test('Ctrl-C at an empty prompt exits the session', async () => {
  const result = await execute({ steps: ['\x03'], endAfterSteps: false })

  assert.equal(result.failure, undefined)
  assert.equal(result.timedOut, false)
  assert.equal(result.exitCode, 0)
  assert.deepEqual(result.messages, [])
})

test('exit commands leave without sending a message', async () => {
  for (const command of ['exit', 'quit', '/exit', '/quit']) {
    const result = await execute({ steps: [command + '\r'], endAfterSteps: false })

    assert.equal(result.failure, undefined)
    assert.equal(result.timedOut, false, command + ' did not exit')
    assert.equal(result.exitCode, 0)
    assert.deepEqual(result.messages, [])
  }
})

test('Ctrl-C clears typed input and keeps the prompt until an empty Ctrl-C', async () => {
  const result = await execute({ steps: ['draft\x03', 10, '\x03'], endAfterSteps: false })

  assert.equal(result.failure, undefined)
  assert.equal(result.timedOut, false)
  assert.equal(result.exitCode, 0)
  assert.deepEqual(result.messages, [])
  assert.equal(result.stdout.match(/dsh> /g)?.length, 2)
})
