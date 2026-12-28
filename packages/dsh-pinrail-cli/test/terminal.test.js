import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { Terminal, InputEof, InputInterrupted } from '../terminal.js'

function capture(stream) {
  let text = ''
  stream.on('data', chunk => { text += chunk.toString('utf8') })
  return () => text
}

test('line input, bracketed paste and EOF share one terminal object', async () => {
  const input = new PassThrough()
  const output = new PassThrough()
  const errors = new PassThrough()
  const outputText = capture(output)
  const terminal = new Terminal({ input, output, error: errors })
  terminal.start()

  const first = terminal.readLine('> ')
  input.write('\x1b[200~one\ntwo\x1b[201~\r')
  assert.equal(await first, 'one\ntwo')

  const second = terminal.readLine('> ')
  input.write('three\r')
  assert.equal(await second, 'three')

  const interrupted = terminal.readLine('> ', { cancelOnInterrupt: true })
  input.write('\x03')
  await assert.rejects(interrupted, error => error instanceof InputInterrupted && error.hadInput === false)

  const interruptedWithInput = terminal.readLine('> ', { cancelOnInterrupt: true })
  input.write('draft\x03')
  await assert.rejects(interruptedWithInput, error => error instanceof InputInterrupted && error.hadInput === true)

  input.end()
  await new Promise(resolve => setTimeout(resolve, 0))
  await assert.rejects(terminal.readLine('> '), InputEof)
  assert.equal(outputText(), '> > > > ')
  terminal.close()
})

test('tty output normalizes newlines and bracketed paste mode', async () => {
  const input = new PassThrough()
  input.isTTY = true
  let raw = false
  input.setRawMode = value => { raw = value }
  const output = new PassThrough()
  const outputText = capture(output)
  const terminal = new Terminal({ input, output, error: output })
  terminal.start()
  assert.equal(raw, true)
  terminal.write('a\nb\n')
  const pending = terminal.readLine('> ')
  input.write('hi\r')
  assert.equal(await pending, 'hi')
  terminal.close()
  assert.equal(raw, false)
  const text = outputText()
  assert.ok(text.includes('\x1b[?2004h'))
  assert.ok(text.includes('a\r\nb\r\n'))
  assert.ok(text.includes('\x1b[?2004l'))
})
