'use strict'
// Status line de los agentes de Orquesta. Se copia a userData y la lanza Claude Code con `node`.
// Reenvía el JSON de stdin a Orquesta (127.0.0.1:$ORQUESTA_PORT/status) e imprime "modelo · ctx 42%".
// Sin dependencias. Sale con 0 pase lo que pase y nunca espera más de ~300 ms al servidor.
/* global require, process, Buffer, setTimeout */
/* eslint-disable @typescript-eslint/no-require-imports */

const http = require('node:http')

const MAX_INPUT = 1024 * 1024
let input = ''
let finished = false

function label(data) {
  const model = data && data.model && typeof data.model.display_name === 'string' ? data.model.display_name : ''
  const pct = data && data.context_window ? data.context_window.used_percentage : null
  const parts = []
  if (model) parts.push(model)
  if (typeof pct === 'number' && isFinite(pct)) parts.push('ctx ' + Math.round(pct) + '%')
  return parts.join(' · ')
}

function finish(text) {
  if (finished) return
  finished = true
  try {
    process.stdout.write(text || '', () => process.exit(0))
  } catch {
    process.exit(0)
  }
}

function send(text) {
  const port = Number(process.env.ORQUESTA_PORT)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return finish(text)
  const headers = {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(input),
    Authorization: 'Bearer ' + (process.env.ORQUESTA_TOKEN || '')
  }
  if (process.env.ORQUESTA_AGENT_ID) headers['X-Orquesta-Agent'] = process.env.ORQUESTA_AGENT_ID
  const req = http.request({ host: '127.0.0.1', port, path: '/status', method: 'POST', headers, timeout: 300 }, (res) => {
    res.resume()
    res.on('end', () => finish(text))
    res.on('error', () => finish(text))
  })
  req.on('timeout', () => {
    req.destroy()
    finish(text)
  })
  req.on('error', () => finish(text))
  req.end(input)
}

process.on('uncaughtException', () => finish(''))
// Tope total: si stdin no se cierra o el servidor no contesta, se sale igualmente.
setTimeout(() => finish(''), 800)

process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  if (input.length < MAX_INPUT) input += chunk
})
process.stdin.on('error', () => finish(''))
process.stdin.on('end', () => {
  let data
  try {
    data = JSON.parse(input)
  } catch {
    data = null
  }
  send(label(data))
})
