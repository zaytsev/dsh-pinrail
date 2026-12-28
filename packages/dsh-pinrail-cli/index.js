/**
 * dsh-pinrail-cli: a small interactive DSH agent for Pinrail-run terminals.
 *
 * It creates or adopts one DSH session, runs ordinary turns, prints a plain
 * terminal transcript, and answers DSH approvals and user questions on the
 * terminal. The dsh-pinrail reporter plugin supplies Pinrail's state and
 * browser context. Nothing here is a Web server or a full-screen TUI.
 */
import { randomUUID } from 'node:crypto'
import { Terminal, InputEof, InputInterrupted } from './terminal.js'

function createUserMessage(input) {
  return Object.freeze({
    ...input,
    id: randomUUID(),
    role: 'user',
  })
}

export const name = 'dsh-pinrail-cli'
export const inject = ['agentDefaultModel', 'agents', 'sessions']

const HELP = `Run one interactive DeepSeek Harness session in this terminal.

Usage: dsh --profile pinrail [options]

Options:
  --resume <session>          adopt an existing session from this profile
  --task <text>               submit an initial task (or use a pinrail task)
  --permission-mode <preset>  choose a configured permission preset
  --approval-policy <policy>  ask or never
  -h, --help                  show this help

Free text entered at the prompt is sent as a user message. Pinrail may type
messages into this terminal while the agent is idle. DSH approvals and
ask_user_question prompts are answered here.

To leave the session, enter exit, quit, /exit or /quit, or press Ctrl-D or
Ctrl-C at an empty prompt. While a turn is running, Ctrl-C cancels the turn.
`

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
  return line.length > limit ? line.slice(0, limit - 1) + '…' : line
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

function argsSummary(raw) {
  const value = parsedArguments(raw)
  if (value === undefined) return oneLine(raw) ?? ''
  for (const key of ['command', 'file_path', 'path', 'url', 'description', 'question']) {
    const found = oneLine(value[key])
    if (found !== undefined) return found
  }
  return ''
}

const EXIT_COMMANDS = new Set(['exit', 'quit', '/exit', '/quit'])

function parseArgs(args) {
  const result = {}
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (argument === '--pinrail-cli') continue
    if (argument === '--help' || argument === '-h') {
      result.help = true
      continue
    }
    if (argument === '--resume' || argument === '--task' || argument === '--permission-mode' || argument === '--approval-policy') {
      const value = args[index + 1]
      if (value === undefined) throw new Error(argument + ' needs a value')
      index += 1
      if (argument === '--resume') {
        if (value.trim() === '') throw new Error('--resume needs a non-empty session id')
        result.resume = value
      } else if (argument === '--task') {
        if (value.trim() === '') throw new Error('--task needs a non-empty task')
        result.task = value
      } else if (argument === '--permission-mode') {
        if (value.trim() === '') throw new Error('--permission-mode needs a preset name')
        result.permissionMode = value.trim()
      } else {
        if (value !== 'ask' && value !== 'never') throw new Error('--approval-policy must be ask or never')
        result.approvalPolicy = value
      }
      continue
    }
    throw new Error('unknown argument: ' + argument)
  }
  return result
}

function currentPreset(header, events) {
  let preset = header.agentPreset
  for (const event of events) {
    if (event.type !== 'agent-preset/selected') continue
    const selected = event.data?.agentPreset
    if (typeof selected !== 'string' || selected === '') {
      throw new Error('the session records a malformed agent-preset selection')
    }
    preset = selected
  }
  return preset
}

function toolCallFor(agent, callId) {
  if (callId === undefined) return undefined
  for (let index = agent.session.seq - 1; index >= 0; index -= 1) {
    const event = agent.session.eventAt(index)
    if (!event) break
    if (event.type === 'tool/call' && event.data?.callId === callId) return event.data
    if (event.type === 'tool/ptc-dispatch-start' || event.type === 'tool/ptc-dispatch') {
      if (event.data?.subCallId === callId) return event.data
    }
  }
  return undefined
}

function recentHistory(session, limit = 16) {
  const messages = []
  for (let index = 0; index < session.seq; index += 1) {
    const event = session.eventAt(index)
    if (!event) continue
    if (event.type === 'user/message' && event.data?.source?.kind === 'user') {
      const text = textOf(event.data.content).trim()
      if (text !== '') messages.push({ role: 'you', text })
    } else if (event.type === 'assistant/message') {
      const text = textOf(event.data?.message?.content).trim()
      if (text !== '') messages.push({ role: 'assistant', text })
    }
  }
  return messages.slice(-limit)
}

function printHistory(terminal, session) {
  const messages = recentHistory(session)
  if (messages.length === 0) return
  terminal.write('\n--- recent messages ---\n')
  for (const message of messages) {
    const text = message.text.length > 4000 ? message.text.slice(0, 4000) + '…' : message.text
    terminal.write((message.role === 'you' ? 'You: ' : 'Assistant: ') + text.replace(/\n/g, '\n  ') + '\n\n')
  }
  terminal.write('--- end recent messages ---\n\n')
}

function waitForIdle(agent, subagents) {
  return (async () => {
    for (;;) {
      await agent.whenIdle()
      const seq = agent.session.seq
      if (subagents !== undefined && await subagents.waitForTreeWork(agent)) continue
      if (agent.status === 'idle' && agent.session.seq === seq) return
    }
  })()
}

export function apply(ctx) {
  const exit = ctx.get('appExit')
  if (exit === undefined) {
    throw new Error('dsh-pinrail-cli: the launcher must provide ctx.appExit')
  }
  const terminal = new Terminal()
  void run(ctx, exit, terminal).catch(error => {
    terminal.writeError('dsh: ' + (error instanceof Error ? error.message : String(error)) + '\n')
    terminal.close()
    exit(1)
  })
}

export async function run(ctx, exit, terminal) {
  let args
  try {
    args = parseArgs(ctx.get('cmdlineArgs')?.get() ?? [])
  } catch (error) {
    terminal.writeError('dsh: ' + error.message + '\n')
    terminal.write(HELP)
    terminal.close()
    exit(2)
    return
  }
  if (args.help) {
    terminal.write(HELP)
    terminal.close()
    exit(0)
    return
  }

  await ctx.get('loader')?.await()
  const agents = ctx.get('agents')
  const defaultModel = ctx.get('agentDefaultModel')
  const sessions = ctx.get('sessions')
  if (agents === undefined || defaultModel === undefined || sessions === undefined) {
    throw new Error('the Pinrail DSH profile is missing core agent services')
  }
  const query = ctx.get('sessionQuery')
  const permissions = ctx.get('permissionPresets')
  const approval = ctx.get('approval')
  const subagents = ctx.get('subagents')
  const fs = ctx.get('fs')
  const agentPresets = ctx.get('agentPresets')
  if (args.permissionMode !== undefined && permissions === undefined) {
    throw new Error('--permission-mode requires the permission-presets service')
  }
  if (args.approvalPolicy !== undefined && approval === undefined) {
    throw new Error('--approval-policy requires the approval service')
  }
  if (args.permissionMode !== undefined) permissions.resolve(args.permissionMode)

  terminal.start()
  let agent
  let stopping = false
  let flushing = false

  const flush = async () => {
    if (flushing || agent === undefined) return
    flushing = true
    try {
      await sessions.flush(agent.session)
    } catch {
      // The session may already be closed while the process is shutting down.
    }
    flushing = false
  }

  const shutdown = async (code) => {
    if (stopping) return
    stopping = true
    try {
      if (agent !== undefined && agent.status === 'running') agent.cancel({ kind: 'user' })
    } catch {
      // A turn that cannot be cancelled still must not prevent shutdown.
    }
    await flush()
    terminal.close()
    exit(code)
  }

  const onSignal = () => { void shutdown(0) }
  process.once('SIGTERM', onSignal)
  process.once('SIGINT', onSignal)

  try {
    terminal.setInterruptListener(() => {
      if (agent !== undefined && agent.status === 'running') {
        terminal.write('\n[interrupting]\n')
        try {
          agent.cancel({ kind: 'user' })
        } catch {
          // The turn may have just settled.
        }
      }
    })

    const cwd = fs === undefined
      ? process.cwd()
      : fs.processPath(await fs.resolve('.'))
    const selection = defaultModel.currentSelection()
    const agentOptions = { ...selection }
    let agentPreset

    const setup = async (agentCtx, created) => {
      if (agentPreset !== undefined) {
        await agentPresets.mount(agentCtx, agentPreset)
      }
      if (args.resume !== undefined) {
        const previous = created.model.current()
        const configured = { ...selection }
        if (configured.reasoningEffort === undefined && previous !== undefined
          && previous.provider === configured.provider && previous.model === configured.model
          && previous.reasoningEffort !== undefined) {
          configured.reasoningEffort = previous.reasoningEffort
        }
        created.model.select(configured)
      }
    }

    if (args.resume !== undefined) {
      if (query === undefined) throw new Error('--resume needs the session-query service')
      const observation = await query.observeSession(args.resume)
      try {
        if (observation.header.origin === 'subagent') {
          throw new Error('session "' + args.resume + '" is a subagent session and cannot be driven directly')
        }
        const recordedPreset = currentPreset(observation.header, observation.events)
        if (recordedPreset !== undefined && agentPresets === undefined) {
          throw new Error('session "' + args.resume + '" runs under agent preset "' + recordedPreset + '", but this Pinrail DSH profile has no agent-preset registry')
        }
        if (agentPresets !== undefined) {
          agentPreset = (await agentPresets.resolve(recordedPreset)).id
        }
      } finally {
        observation[Symbol.dispose]?.()
      }
      const resumed = await agents.resume({
        resumeSessionId: args.resume,
        agentOptions,
        setup,
      })
      agent = resumed.agent
      await agent.whenIdle()
      terminal.write('Resumed DSH session ' + String(agent.session.id) + '\n')
      printHistory(terminal, agent.session)
    } else {
      if (agentPresets !== undefined) {
        agentPreset = (await agentPresets.resolve()).id
      }
      const sessionId = 'session-' + randomUUID()
      const created = await agents.create({
        sessionId,
        meta: {
          cwd,
          ...(agentPreset === undefined ? {} : { agentPreset }),
        },
        agentOptions,
        setup,
      })
      agent = created.agent
      await agent.whenIdle()
      terminal.write('DSH session ' + String(agent.session.id) + '\n')
    }

    if (args.permissionMode !== undefined) permissions.set(agent.session, args.permissionMode)
    if (args.approvalPolicy !== undefined) approval.setPolicy(agent, args.approvalPolicy)

    ctx.on('session/event', (session, event) => {
      if (session !== agent.session) return
      if (event.type === 'assistant/message') {
        const text = textOf(event.data?.message?.content).trim()
        if (text !== '') terminal.write('\n' + text + '\n')
      } else if (event.type === 'tool/call') {
        const data = event.data ?? {}
        const summary = argsSummary(data.arguments)
        terminal.write('\n[' + (data.name ?? 'tool') + ']' + (summary === '' ? '' : ' ' + summary) + '\n')
      } else if (event.type === 'tool/ptc-dispatch-start') {
        const data = event.data ?? {}
        const summary = argsSummary(data.arguments)
        terminal.write('\n  [' + (data.name ?? 'tool') + ']' + (summary === '' ? '' : ' ' + summary) + '\n')
      } else if (event.type === 'turn/end') {
        const reason = event.data?.reason
        if (reason?.kind === 'error') {
          terminal.write('\nError: ' + (reason.error?.message ?? 'the turn failed') + '\n')
        }
      }
    })

    ctx.on('approval/request', async (request, next) => {
      if (request.agent !== agent) return next()
      const call = toolCallFor(agent, request.callId)
      const summary = call === undefined ? undefined : argsSummary(call.arguments)
      const reason = oneLine(request.reason)
      for (;;) {
        terminal.write('\nAllow ' + request.toolName + '?' + (reason === undefined ? '' : ' ' + reason) + '\n')
        if (summary !== undefined && summary !== '') terminal.write('  ' + summary + '\n')
        let answer
        try {
          answer = await terminal.readLine('[y] allow once / [n] reject > ', { signal: request.signal, cancelOnInterrupt: true })
        } catch (error) {
          if (error instanceof InputEof) throw error
          return 'cancelled'
        }
        const choice = answer.trim().toLowerCase()
        if (choice === 'y' || choice === 'yes' || choice === 'allow') return 'allowed-once'
        if (choice === 'n' || choice === 'no' || choice === 'reject') return 'rejected'
        terminal.write('Please answer y or n.\n')
      }
    })

    const questionAnswer = async (question, signal) => {
      terminal.write('\n' + question.question + '\n')
      if (question.detail) terminal.write(question.detail + '\n')
      const options = Array.isArray(question.options) ? question.options : []
      for (let index = 0; index < options.length; index += 1) {
        const option = options[index]
        terminal.write('  ' + (index + 1) + '. ' + option.label + (option.description ? ' — ' + option.description : '') + '\n')
      }
      for (;;) {
        const hint = options.length === 0
          ? 'answer (empty skips) > '
          : question.multiSelect
            ? 'choose numbers separated by commas, or type text (empty skips) > '
            : 'choose a number or type text (empty skips) > '
        let raw
        try {
          raw = await terminal.readLine(hint, { signal, cancelOnInterrupt: true })
        } catch (error) {
          if (error instanceof InputEof) throw error
          throw new Error('the question was interrupted')
        }
        const value = raw.trim()
        if (value === '') return { id: question.id, selected: [] }
        if (options.length === 0) return { id: question.id, selected: [], custom: value }
        const labels = options.map(option => option.label)
        if (question.multiSelect) {
          const parts = value.split(',').map(part => part.trim()).filter(Boolean)
          const selected = []
          let custom
          for (const part of parts) {
            const index = Number(part)
            if (Number.isInteger(index) && index >= 1 && index <= options.length) selected.push(labels[index - 1])
            else custom = custom === undefined ? part : custom + ', ' + part
          }
          if (selected.length > 0 || custom !== undefined) {
            return { id: question.id, selected, ...(custom === undefined ? {} : { custom }) }
          }
        } else {
          const number = Number(value)
          if (Number.isInteger(number) && number >= 1 && number <= options.length) return { id: question.id, selected: [labels[number - 1]] }
          const exact = labels.find(label => label === value)
          if (exact !== undefined) return { id: question.id, selected: [exact] }
          const requiresOption = question.intent?.kind === 'approval' || question.intent?.kind === 'plan-review'
          if (!requiresOption) return { id: question.id, selected: [], custom: value }
        }
        terminal.write('Please choose one of the listed options.\n')
      }
    }

    ctx.on('user-questions/request', async (request, next) => {
      if (request.agent !== agent) return next()
      const answers = []
      for (const question of request.questions ?? []) {
        answers.push(await questionAnswer(question, request.signal))
      }
      return { answers }
    })

    const submit = (text) => {
      agent.followup(createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: 'user' },
      }))
    }

    let initialTask = args.task
    for (;;) {
      if (stopping) break
      if (initialTask !== undefined) {
        terminal.write('\n> ' + initialTask + '\n')
        submit(initialTask)
        initialTask = undefined
      } else {
        let line
        try {
          line = await terminal.readLine('dsh> ', { cancelOnInterrupt: true })
        } catch (error) {
          if (error instanceof InputEof) break
          if (error instanceof InputInterrupted) {
            if (error.hadInput) continue
            break
          }
          throw error
        }
        const command = line.trim()
        if (command === '') continue
        if (EXIT_COMMANDS.has(command)) break
        submit(line)
      }
      try {
        await waitForIdle(agent, subagents)
      } catch (error) {
        terminal.writeError('\ndsh: ' + (error instanceof Error ? error.message : String(error)) + '\n')
        await agent.whenIdle().catch(() => {})
      }
      await flush()
    }
  } finally {
    process.off('SIGTERM', onSignal)
    process.off('SIGINT', onSignal)
    await flush()
    terminal.close()
  }
  exit(0)
}
