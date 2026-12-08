import { createServer } from 'node:http'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRetryProxy, retryable } from '../lib/retry-proxy.js'

function upstream(handler) {
  return new Promise(resolve => {
    const server = createServer((req, res) => {
      const chunks = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => handler(JSON.parse(Buffer.concat(chunks).toString('utf8')), res, req))
    })
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}/mcp`, close: () => new Promise(d => server.close(d)) }))
  })
}

test('retries a transport failure with the same callId', async () => {
  const seen = []
  const up = await upstream((message, res) => {
    seen.push(message.params?._meta?.callId)
    if (seen.length < 3) return res.destroy()
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { ok: true } }))
  })
  const proxy = await createRetryProxy({ targetUrl: up.url, logger: {} })
  const reply = await fetch(proxy.url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: '1', method: 'tools/call', params: { name: 'phone_tap', arguments: {} } }),
  })
  assert.equal(reply.status, 200)
  assert.equal(seen.length, 3)
  assert.equal(new Set(seen).size, 1)
  await proxy.close(); await up.close()
})

test('does not retry an action error returned by Android', async () => {
  let calls = 0
  const up = await upstream((message, res) => {
    calls++
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { isError: true, error: 'phone_permission_denied' } }))
  })
  const proxy = await createRetryProxy({ targetUrl: up.url, logger: {} })
  const reply = await fetch(proxy.url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: '2', method: 'tools/call', params: { name: 'phone_tap', arguments: {} } }),
  })
  assert.equal(reply.status, 200)
  assert.equal(calls, 1)
  await proxy.close(); await up.close()
})

test('forwards non tool methods once without injecting a callId', async () => {
  const seen = []
  const up = await upstream((message, res) => {
    seen.push(message)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools: [] } }))
  })
  const proxy = await createRetryProxy({ targetUrl: up.url, logger: {} })
  await fetch(proxy.url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: '3', method: 'tools/list' }),
  })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].params, undefined)
  await proxy.close(); await up.close()
})

test('signs every forwarded request with the shared secret', async () => {
  const { signature } = await import('../lib/retry-proxy.js')
  let seen = null
  let raw = null
  const up = await new Promise(resolve => {
    const server = createServer((req, res) => {
      const chunks = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        raw = Buffer.concat(chunks)
        seen = req.headers['x-deck-signature']
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }))
      })
    })
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}/mcp`, close: () => new Promise(d => server.close(d)) }))
  })
  const proxy = await createRetryProxy({ targetUrl: up.url, logger: {}, secret: 'tok' })
  await fetch(proxy.url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })
  assert.equal(seen, signature('tok', raw))
  await proxy.close(); await up.close()
})

test('classifies transport errors as retryable', () => {
  assert.equal(retryable({ code: 'ECONNREFUSED' }), true)
  assert.equal(retryable({ message: 'socket hang up' }), true)
  assert.equal(retryable({ code: 'ERR_ASSERTION' }), false)
})