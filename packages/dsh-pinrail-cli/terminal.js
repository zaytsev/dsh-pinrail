/**
 * Terminal I/O for the Pinrail DSH agent.
 *
 * This is deliberately not a full-screen TUI. One object owns both sides of
 * the terminal: plain output (with line endings adapted while the terminal is
 * raw), line input, bracketed paste, basic editing, and Ctrl-C/Ctrl-D.
 * Consumers never write to process.stdout or process.stderr directly.
 */
export class InputInterrupted extends Error {
  constructor({ hadInput = false } = {}) {
    super('interrupted')
    this.name = 'InputInterrupted'
    this.hadInput = hadInput
  }
}

export class InputEof extends Error {
  constructor() {
    super('end of input')
    this.name = 'InputEof'
  }
}

export class Terminal {
  constructor({ input = process.stdin, output = process.stdout, error = process.stderr } = {}) {
    this.input = input
    this.output = output
    this.error = error
    this.tty = Boolean(input.isTTY && typeof input.setRawMode === 'function')
    this.started = false
    this.closed = false
    this.buffer = ''
    this.prompt = ''
    this.paste = false
    this.pending = ''
    this.waiters = []
    this.lines = []
    this.interruptListener = undefined
    this.onData = chunk => this.consume(chunk.toString('utf8'))
    this.onEnd = () => this.end()
    this.onError = () => this.end()
  }

  start() {
    if (this.started || this.closed) return
    this.started = true
    this.input.setEncoding('utf8')
    this.input.on('data', this.onData)
    this.input.on('end', this.onEnd)
    this.input.on('error', this.onError)
    if (this.tty) {
      this.input.setRawMode(true)
      this.output.write('\x1b[?2004h')
    }
    this.input.resume()
  }

  setInterruptListener(listener) {
    this.interruptListener = listener
  }

  /** Write model/history/prompt output. Raw terminals get CRLF line endings. */
  write(text) {
    this.output.write(this.normalize(text))
  }

  /** Write diagnostics. Diagnostics stay on the error stream. */
  writeError(text) {
    this.error.write(this.normalize(text))
  }

  normalize(text) {
    const value = String(text)
    return this.started && this.tty ? value.replace(/\r?\n/g, '\r\n') : value
  }

  readLine(prompt, { signal, cancelOnInterrupt = false } = {}) {
    if (signal?.aborted) return Promise.reject(new InputInterrupted())
    if (this.lines.length > 0) return Promise.resolve(this.lines.shift())
    if (this.closed) return Promise.reject(new InputEof())
    if (!this.started) return Promise.reject(new Error('terminal input has not started'))
    this.prompt = prompt
    this.write(prompt)
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: value => {
          cleanup()
          resolve(value)
        },
        reject: error => {
          cleanup()
          reject(error)
        },
        cancelOnInterrupt,
      }
      const onAbort = () => waiter.reject(new InputInterrupted())
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort)
        const index = this.waiters.indexOf(waiter)
        if (index !== -1) this.waiters.splice(index, 1)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waiters.push(waiter)
    })
  }

  finishLine() {
    const line = this.buffer
    this.buffer = ''
    this.prompt = ''
    if (this.tty) this.write('\n')
    const waiter = this.waiters.shift()
    if (waiter) waiter.resolve(line)
    else this.lines.push(line)
  }

  interrupt() {
    const waiter = this.waiters[0]
    const hadInput = this.buffer !== ''
    this.buffer = ''
    this.prompt = ''
    if (this.tty) this.write('^C\n')
    if (waiter) {
      if (waiter.cancelOnInterrupt) waiter.reject(new InputInterrupted({ hadInput }))
      else if (this.interruptListener) this.interruptListener()
      else waiter.reject(new InputInterrupted({ hadInput }))
      return
    }
    this.interruptListener?.()
  }

  end() {
    if (this.closed) return
    this.closed = true
    for (const waiter of this.waiters.splice(0)) waiter.reject(new InputEof())
  }

  consume(chunk) {
    this.pending += chunk
    while (this.pending.length > 0) {
      if (this.paste) {
        const end = this.pending.indexOf('\x1b[201~')
        if (end === -1) {
          const keep = this.possiblePrefix(this.pending, '\x1b[201~')
          const safe = this.pending.length - keep
          this.append(this.pending.slice(0, safe))
          this.pending = this.pending.slice(safe)
          return
        }
        this.append(this.pending.slice(0, end))
        this.pending = this.pending.slice(end + 6)
        this.paste = false
        continue
      }
      if (this.pending.startsWith('\x1b[200~')) {
        this.pending = this.pending.slice(6)
        this.paste = true
        continue
      }
      if (this.pending.startsWith('\x1b[201~')) {
        this.pending = this.pending.slice(6)
        continue
      }
      if (this.pending.startsWith('\x1b')) {
        const end = this.csiEnd(this.pending)
        if (end === -1) return
        this.pending = this.pending.slice(end)
        continue
      }
      const esc = this.pending.indexOf('\x1b')
      const text = esc === -1 ? this.pending : this.pending.slice(0, esc)
      this.pending = esc === -1 ? '' : this.pending.slice(esc)
      for (const char of text) this.character(char)
    }
  }

  csiEnd(text) {
    if (text.length === 1) return -1
    if (text[1] !== '[') return text.length >= 2 ? 2 : -1
    for (let index = 2; index < text.length; index += 1) {
      const code = text.charCodeAt(index)
      if (code >= 0x40 && code <= 0x7e) return index + 1
    }
    return -1
  }

  possiblePrefix(text, target) {
    const max = Math.min(text.length, target.length - 1)
    for (let length = max; length > 0; length -= 1) {
      if (target.startsWith(text.slice(text.length - length))) return length
    }
    return 0
  }

  character(char) {
    if (char === '\r' || char === '\n') {
      this.finishLine()
      return
    }
    if (char === '\x7f' || char === '\b') {
      this.erase(1)
      return
    }
    if (char === '\x15') {
      this.erase([...this.buffer].length)
      return
    }
    if (char === '\x03') {
      this.interrupt()
      return
    }
    if (char === '\x04') {
      if (this.buffer === '') {
        this.end()
        if (this.tty) this.write('\n')
      } else {
        this.finishLine()
      }
      return
    }
    if (char === '\t') {
      this.append('  ')
      return
    }
    this.append(char)
  }

  append(text) {
    if (text === '') return
    this.buffer += text
    if (this.tty) this.write(text)
  }

  erase(count) {
    if (count <= 0) return
    const chars = [...this.buffer]
    chars.splice(Math.max(0, chars.length - count), count)
    this.buffer = chars.join('')
    if (this.tty) this.write('\r\x1b[2K' + this.prompt + this.buffer)
  }

  close() {
    this.end()
    if (!this.started) return
    this.started = false
    this.input.off('data', this.onData)
    this.input.off('end', this.onEnd)
    this.input.off('error', this.onError)
    if (this.tty) {
      this.input.setRawMode(false)
      this.output.write('\x1b[?2004l')
    }
    this.input.pause()
  }
}
