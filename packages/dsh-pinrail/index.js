/**
 * dsh-pinrail: report DeepSeek Harness sessions to Pinrail.
 *
 * The plugin reports the existing DSH session lifecycle to Pinrail through
 * `pinrail hook deepseek-harness <event>`. It does not install tools, skills,
 * UI, or write new session event types. Pinrail owns the skill and its UI.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'

export const name = 'dsh-pinrail'

const START_SOURCES = new Set(['startup', 'resume', 'clear', 'compact'])

function createUserMessage(input) {
  return Object.freeze({
    ...input,
    id: randomUUID(),
    role: 'user',
  })
}

function textOf(content) {
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('')
}

function oneLine(value, limit = 200) {
  if (typeof value !== 'string') return undefined
  const line = value.split(/\s+/).filter(Boolean).join(' ')
  if (line === '') return undefined
  return line.length > limit ? line.slice(0, limit) : line
}

function parsedArguments(raw) {
  if (raw !== null && typeof raw === 'object') return raw
  if (typeof raw !== 'string' || raw.trim() === '') return undefined
  try {
    const value = JSON.parse(raw)
    return value !== null && typeof value === 'object' ? value : undefined
  } catch {
    return undefined
  }
}

function summaryOfArguments(raw) {
  const value = parsedArguments(raw)
  if (value === undefined) return oneLine(raw)
  for (const key of ['command', 'file_path', 'path', 'url', 'description', 'question']) {
    const found = oneLine(value[key])
    if (found !== undefined) return found
  }
  return undefined
}

function firstQuestion(raw) {
  const value = parsedArguments(raw)
  if (value === undefined) return undefined
  const question = Array.isArray(value.questions) ? value.questions[0] : undefined
  return oneLine(question?.question ?? question?.id)
    ?? (typeof raw === 'string' ? oneLine(raw) : undefined)
}

/**
 * Mount the Pinrail reporter.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{pinrailCommand?: string, reportSubagents?: boolean, browserContext?: boolean, promptHookTimeoutMs?: number}} [config]
 */
export function apply(ctx, config = {}) {
  const command = config.pinrailCommand || process.env.PINRAIL_CLI || 'pinrail'
  const reportSubagents = config.reportSubagents === true
  const browserContext = config.browserContext !== false
  const timeoutMs = Number.isFinite(config.promptHookTimeoutMs) ? config.promptHookTimeoutMs : 1500
  const states = new Map()
  const bySession = new Map()
  const queues = new Map()
  let warned = false
  let unloading = false

  ctx.effect(() => () => {
    unloading = true
    for (const entries of queues.values()) {
      for (const child of entries.children ?? []) child.kill('SIGKILL')
    }
  })

  function warn(error) {
    if (warned) return
    warned = true
    try {
      ctx.logger?.warn?.(`dsh-pinrail: cannot report to Pinrail (${String(error?.message ?? error)})`)
    } catch {
      // Reporting must never disturb the agent.
    }
  }

  function runHook(state, event, body, { capture = false } = {}) {
    const input = {
      protocol: 1,
      pid: process.pid,
      cwd: state.cwd,
      ...body,
    }
    return new Promise((resolve) => {
      let stdout = ''
      let settled = false
      let child
      const finish = (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      }
      let timer
      try {
        child = spawn(command, ['hook', 'deepseek-harness', event], {
          cwd: state.cwd,
          env: { ...process.env, DSH_SESSION_ID: state.sessionId },
          stdio: ['pipe', 'pipe', 'ignore'],
        })
      } catch (error) {
        warn(error)
        finish({ stdout: '' })
        return
      }
      const entry = queues.get(state.sessionId)
      if (entry) entry.children.add(child)
      child.stdout?.on('data', chunk => {
        if (capture) stdout += chunk.toString('utf8')
      })
      child.on('error', error => {
        warn(error)
        finish({ stdout: '' })
      })
      child.on('close', () => {
        child?.stdout?.destroy()
        finish({ stdout: stdout.trim() })
      })
      timer = setTimeout(() => {
        child.kill('SIGKILL')
        finish({ stdout: stdout.trim() })
      }, timeoutMs)
      timer.unref?.()
      try {
        child.stdin.end(JSON.stringify(input))
      } catch {
        // A command that cannot accept stdin is treated as absent.
      }
    })
  }

  function enqueue(state, event, body, options) {
    const previous = queues.get(state.sessionId)?.tail ?? Promise.resolve()
    const children = new Set()
    const tail = previous.catch(() => {}).then(() => runHook(state, event, body, options))
    queues.set(state.sessionId, { tail, children })
    // Keep the entry long enough for the callbacks to find their child.
    void tail.finally(() => {
      if (queues.get(state.sessionId)?.tail === tail) queues.delete(state.sessionId)
    })
    return tail
  }

  function report(state, event, body, options) {
    void enqueue(state, event, body, options).catch(warn)
  }

  function waits(state) {
    return state.approvals.size > 0 || state.questions.size > 0
  }

  function reportWorking(state, tool, summary) {
    if (waits(state) || state.lastState === 'working') return
    state.lastState = 'working'
    report(state, 'working', {
      ...(tool === undefined ? {} : { tool }),
      ...(summary === undefined ? {} : { summary }),
    })
  }

  function reportNeedsInput(state, kind, tool, summary) {
    state.lastState = 'needs'
    report(state, 'needs_input', {
      wait: kind,
      ...(tool === undefined ? {} : { tool }),
      ...(summary === undefined ? {} : { summary }),
    })
  }

  function startCall(state, data, callId) {
    const tool = data.name
    const summary = summaryOfArguments(data.arguments)
    if (callId !== undefined) state.calls.set(callId, { tool, summary })
    if (tool !== 'ask_user_question' || callId === undefined) return
    const text = firstQuestion(data.arguments)
    state.questions.set(callId, { tool: 'ask_user_question', summary: text })
    reportNeedsInput(state, 'question', 'ask_user_question', text)
  }

  function settleCall(state, callId) {
    if (callId === undefined) return
    state.calls.delete(callId)
    if (state.questions.delete(callId) && !waits(state)) reportWorking(state)
  }

  function addState(agent) {
    const header = agent.session?.header ?? {}
    const sessionId = String(agent.session?.id ?? header.id ?? '')
    if (!sessionId) return undefined
    const state = {
      agent,
      session: agent.session,
      sessionId,
      cwd: header.cwd || process.cwd(),
      path: agent.session,
      lastState: 'new',
      turnPrompted: false,
      lastAssistant: '',
      approvals: new Map(),
      questions: new Map(),
      calls: new Map(),
    }
    states.set(sessionId, state)
    bySession.set(agent.session, state)
    return state
  }

  function removeState(state) {
    states.delete(state.sessionId)
    bySession.delete(state.session)
    const entry = queues.get(state.sessionId)
    if (entry) {
      for (const child of entry.children) child.kill('SIGKILL')
      queues.delete(state.sessionId)
    }
  }

  ctx.on('agent/created', ({ agent, source }) => {
    const header = agent.session?.header ?? {}
    if (!reportSubagents && header.origin === 'subagent') return
    const state = addState(agent)
    if (!state) return
    const start = START_SOURCES.has(source) ? source : 'startup'
    report(state, 'started', { source: start })
  })

  ctx.on('agent/disposed', ({ agent }) => {
    const state = bySession.get(agent.session)
    if (!state) return
    removeState(state)
    if (!unloading) report(state, 'ended', { reason: 'exited' })
  })

  ctx.on('agent/status', ({ agent, status }) => {
    const state = bySession.get(agent.session)
    if (!state || status !== 'running') return
    reportWorking(state)
  })

  ctx.on('session/event', (session, event) => {
    const state = bySession.get(session)
    if (!state) return
    switch (event.type) {
      case 'turn/start':
        state.turnPrompted = false
        state.lastAssistant = ''
        break
      case 'assistant/message': {
        const text = textOf(event.data?.message?.content)
        if (text.trim() !== '') state.lastAssistant = text
        break
      }
      case 'tool/call': {
        const data = event.data ?? {}
        startCall(state, data, data.callId ?? data.id)
        break
      }
      case 'tool/ptc-dispatch-start': {
        const data = event.data ?? {}
        startCall(state, data, data.subCallId)
        break
      }
      case 'tool/result': {
        const callId = event.data?.callId ?? event.data?.message?.toolCallId
        settleCall(state, callId)
        break
      }
      case 'tool/ptc-dispatch': {
        settleCall(state, event.data?.subCallId)
        break
      }
      case 'approval/asked': {
        const data = event.data ?? {}
        const call = data.callId === undefined ? undefined : state.calls.get(data.callId)
        const summary = call?.summary ?? oneLine(data.reason)
        state.approvals.set(data.id ?? 'approval', { tool: data.toolName, summary })
        reportNeedsInput(state, 'permission', data.toolName, summary)
        break
      }
      case 'approval/decided': {
        if (state.approvals.delete(event.data?.id ?? 'approval')) {
          if (!waits(state)) reportWorking(state)
        }
        break
      }
      case 'turn/end': {
        const reason = event.data?.reason
        const kind = reason?.kind
        let end = 'done'
        let error
        if (kind === 'aborted' || kind === 'interrupted' || kind === 'forked') end = 'interrupted'
        else if (kind === 'error' || kind === 'max-tokens' || kind === 'blocked') {
          end = 'failed'
          error = kind === 'error'
            ? (reason.error?.message ?? oneLine(JSON.stringify(reason.error)) ?? 'the turn failed')
            : kind === 'max-tokens' ? 'the turn reached its output-token limit' : 'the turn was blocked'
        }
        state.approvals.clear()
        state.questions.clear()
        state.calls.clear()
        state.lastState = 'idle'
        report(state, 'turn_ended', {
          end,
          ...(state.lastAssistant ? { reply: state.lastAssistant } : {}),
          ...(error === undefined ? {} : { error }),
        })
        break
      }
      default:
        break
    }
  })

  ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
    const state = bySession.get(agent.session)
    if (!state) return next()
    const humans = (messages ?? []).filter(message => message?.role === 'user' && message?.source?.kind === 'user')
    if (humans.length === 0) return next()
    const prompt = humans.map(message => textOf(message.content)).join('\n\n')
    const first = !state.turnPrompted
    state.turnPrompted = true
    let context = ''
    if (first) {
      const body = { prompt, ...(state.lastAssistant ? {} : {}) }
      if (browserContext) {
        const result = await enqueue(state, 'prompt', body, { capture: true }).catch(error => {
          warn(error)
          return { stdout: '' }
        })
        context = result.stdout
      } else {
        report(state, 'prompt', body)
      }
    } else {
      report(state, 'queued', { prompt })
    }
    const downstream = await next()
    if (context !== '' && downstream?.kind === 'enter') {
      const ours = createUserMessage({
        content: [{ type: 'text', text: context }],
        source: { kind: 'pinrail-context' },
      })
      return { ...downstream, messages: [...downstream.messages, ours] }
    }
    return downstream
  })
}
