import { createServer, request } from 'node:http'
import { createHmac, randomUUID } from 'node:crypto'

// 与 App 侧 PhoneRequestSignature 对齐：HmacSHA256(secret, raw body) 的十六进制。
export function signature(secret, body) {
  return createHmac('sha256', secret).update(body).digest('hex')
}

// 只对这些错误重试：连接被拒/被重置，说明请求没送达。
const RETRYABLE_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH'])
const RETRY_DELAYS = [200, 600, 1500]

export function retryable(error) {
  const code = error?.code || ''
  return RETRYABLE_CODES.has(code) || /socket hang up/i.test(String(error?.message || ''))
}

const sleep = ms => new Promise(done => setTimeout(done, ms))

function forward(target, req, body, secret) {
  return new Promise((resolve, reject) => {
    const headers = { ...req.headers }
    delete headers.host
    delete headers.connection
    headers['content-length'] = Buffer.byteLength(body)
    if (secret) headers['x-deck-signature'] = signature(secret, body)
    const outgoing = request({
      protocol: target.protocol, hostname: target.hostname, port: target.port,
      path: req.url, method: req.method, headers, agent: false,
    }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }))
      response.on('error', reject)
    })
    outgoing.on('error', reject)
    outgoing.end(body)
  })
}

function withCallId(body) {
  let message
  try { message = JSON.parse(body.toString('utf8')) } catch { return { body, callId: null } }
  if (message?.method !== 'tools/call') return { body, callId: null }
  const params = message.params || {}
  const meta = params._meta || {}
  if (!meta.callId) meta.callId = randomUUID()
  params._meta = meta
  message.params = params
  return { body: Buffer.from(JSON.stringify(message)), callId: meta.callId }
}

/**
 * 本地重试代理：包一层 Android 的 MCP 端点。
 * - 每次 tools/call 注入稳定的 callId（重试复用同一个，App 侧幂等表据此回放结果）；
 * - 只在「请求确认没送达」时重试，动作类错误一律原样透传；
 * - 其它 JSON-RPC 方法只转发一次。
 */
export function createRetryProxy({ targetUrl, logger = console, delays = RETRY_DELAYS, secret = null }) {
  const target = new URL(targetUrl)
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', async () => {
      const raw = Buffer.concat(chunks)
      const { body } = withCallId(raw)
      const attempts = body === raw ? 1 : delays.length + 1
      let lastError = null
      for (let attempt = 0; attempt < attempts; attempt++) {
        try {
          const reply = await forward(target, req, body, secret)
          if (reply.status >= 500 && attempt + 1 < attempts) {
            lastError = new Error(`upstream ${reply.status}`)
          } else {
            res.writeHead(reply.status, reply.headers)
            res.end(reply.body)
            return
          }
        } catch (error) {
          lastError = error
        }
        if (attempt + 1 < attempts) {
          const wait = delays[Math.min(attempt, delays.length - 1)]
          logger.warn?.(`dsh-deck-phone: retrying phone call in ${wait}ms (${String(lastError)})`)
          await sleep(wait)
        }
      }
      res.writeHead(502, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: String(lastError) } }))
    })
  })
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({ url: `http://127.0.0.1:${port}/mcp`, close: () => new Promise(done => server.close(done)) })
    })
  })
}