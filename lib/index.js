import { request } from 'node:http'
import { randomUUID } from 'node:crypto'
import * as McpClient from '@deepseek-ai/dsh-mcp-client'
import { createRetryProxy } from './retry-proxy.js'

export const name = 'dsh-deck-phone'
export const inject = ['agents']

const HOST_ID = /^[0-9a-f]{16,64}$/
const SESSION_ID = /^[a-zA-Z0-9_-]{1,128}$/

// The MCP SDK always arms a request timer. Android's authenticated loopback endpoint
// handles this JSON-RPC request directly and still accepts explicit cancellation.
function phoneRpc(url, headers, message, signal) {
  const body = JSON.stringify({ jsonrpc: '2.0', ...message })
  return new Promise((resolve, reject) => {
    const connection = request(url, {
      method: 'POST',
      agent: false,
      timeout: 0,
      headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Connection: 'close' },
      signal,
    }, response => {
      response.setEncoding('utf8')
      response.on('error', reject)
      let text = ''
      response.on('data', chunk => { text += chunk })
      response.on('end', () => {
        try {
          if (response.statusCode === 202 && message.id === undefined) return resolve()
          if (response.statusCode !== 200) throw new Error(`Deck phone MCP HTTP ${response.statusCode}`)
          const decoded = JSON.parse(text)
          if (decoded.id !== message.id) throw new Error('Deck phone MCP returned a mismatched request ID')
          if (decoded.error) throw new Error(decoded.error.message || 'Deck phone MCP request failed')
          resolve(decoded.result)
        } catch (error) {
          reject(error)
        }
      })
    })
    connection.on('error', reject)
    connection.end(body)
  })
}

/** 启动时和 Android 对齐协议版本与工具清单；失败只告警，不阻断工具注册。 */
async function negotiate(url, headers, logger) {
  try {
    const caps = await phoneRpc(url, headers, { id: randomUUID(), method: 'phone/capabilities', params: {} }, AbortSignal.timeout(5000))
    if (!caps || typeof caps.schemaVersion !== 'number') {
      logger?.warn?.('dsh-deck-phone: Android returned an unexpected capabilities payload')
      return null
    }
    const count = Array.isArray(caps.tools) ? caps.tools.length : 0
    logger?.info?.('dsh-deck-phone: protocol v' + caps.schemaVersion + ', ' + count + ' tools')
    return caps
  } catch (error) {
    logger?.warn?.('dsh-deck-phone: capabilities negotiation failed: ' + String(error))
    return null
  }
}

async function addHandoffTool(agent, url, headers) {
  if (typeof McpClient.createMcpToolDefinition !== 'function') throw new Error('DSH runtime lacks native MCP tool registration')
  const waitingHeaders = { ...headers, 'X-Deck-Tool-Scope': 'user' }
  const listed = await phoneRpc(url, waitingHeaders, { id: randomUUID(), method: 'tools/list' }, AbortSignal.timeout(5000))
  const tool = listed.tools.find(tool => tool.name === 'hand_to_user')
  if (!tool) throw new Error('Android did not offer the handoff tool')
  await agent.ctx.plugin({
    name: 'deck-phone-handoff',
    inject: ['tools'],
    apply(ctx) {
      const lifetime = new AbortController()
      ctx.effect(() => () => lifetime.abort())
      const definition = McpClient.createMcpToolDefinition(ctx, {
        name: `mcp__deck_phone__${tool.name}`,
        rawName: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        async call(args, execution) {
          const signal = AbortSignal.any([execution.signal, lifetime.signal])
          signal.throwIfAborted()
          const id = String(execution.callId)
          try {
            return await phoneRpc(url, waitingHeaders, {
              id, method: 'tools/call', params: { name: tool.name, arguments: args },
            }, signal)
          } catch (error) {
            // Stop the Android job even if this socket failed before it could return a response.
            await phoneRpc(url, waitingHeaders, {
              method: 'notifications/cancelled', params: { requestId: id },
            }, AbortSignal.timeout(5000)).catch(() => {})
            throw error
          }
        },
      })
      ctx.tools.register(definition)
    },
  })
}

function registerPhoneOwnership(ctx, webHost, url, authorization) {
  // A DSH turn includes model thinking between phone calls. Release its reservation
  // on the terminal session event (including stop), or when the session is disposed.
  const turns = new WeakMap()
  const interactive = new WeakSet()
  const releasing = new WeakMap()
  function release(session) {
    const turn = turns.get(session)
    if (!turn) return
    turns.delete(session)
    const cleanup = turn.claim.catch(() => {}).then(async () => {
      // A lost claim response may still have acquired the phone on Android.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await turn.rpc('deck/releaseTurn')
          return
        } catch (error) {
          if (attempt) ctx.logger.warn(`dsh-deck-phone: could not release phone ownership: ${String(error)}`)
        }
      }
    })
    releasing.set(session, cleanup)
  }
  ctx.on('session/event', (session, event) => {
    if (event.type === 'user/message') {
      if (event.data.source?.kind === 'user') interactive.add(session)
      else interactive.delete(session)
    } else if (event.type === 'turn/end') {
      interactive.delete(session)
      release(session)
    }
  })
  ctx.on('session/disposed', release)
  ctx.on('tools/execute', async (exec, next) => {
    if (!exec.name.startsWith('mcp__deck_phone__') || !exec.agent) return next()
    const session = exec.agent.session
    if (!SESSION_ID.test(session.id)) return next()
    let turn = turns.get(session)
    if (!turn) {
      const token = (interactive.has(session) ? 'u.' : 's.') + randomUUID()
      const headers = { Authorization: authorization, 'X-Deck-Session': `${webHost}.${session.id}` }
      const rpc = method => phoneRpc(url, headers, {
        id: randomUUID(), method, params: { token },
      }, AbortSignal.timeout(5000))
      turn = { rpc, claim: Promise.resolve(releasing.get(session)).then(() => rpc('deck/claimTurn')) }
      turns.set(session, turn)
    }
    const result = await turn.claim
    exec.signal.throwIfAborted()
    if (turns.get(session) !== turn) throw new Error('Deck phone turn ended')
    // Also preserves the occupied result for repeat attempts within this turn.
    return result.isError ? result : next()
  })
}

/**
 * One MCP client per DSH agent, so every phone call carries the session that asked for it.
 *
 * SDK profile: X-Deck-Session is the DSH session id that Android itself created.
 * Web profile: Android binds a workspace/turn to each DSH session. The host prefixes
 * the id with DECK_WEB_HOST_ID so Android can refuse sessions from an unregistered host
 * instead of falling back to whichever phone turn happens to be current.
 */
export function apply(ctx) {
  let retryProxy = null
  // 所有手机工具都经过本地重试代理：注入稳定 callId，只在请求确认没送达时重试。
  const phoneEndpoint = async () => {
    const target = process.env.DECK_PHONE_MCP_URL
    if (!target) return null
    if (!retryProxy) {
      retryProxy = await createRetryProxy({
        targetUrl: target, logger: ctx.logger, secret: process.env.DECK_PHONE_MCP_AUTH || null,
      })
      ctx.on?.('dispose', () => { retryProxy?.close?.().catch(() => {}) })
    }
    return retryProxy.url
  }
  const webBinding = process.env.DECK_WEB_PHONE_BINDING === '1'
  const webHost = process.env.DECK_WEB_HOST_ID
  if (webBinding && !HOST_ID.test(webHost ?? '')) {
    throw new Error('dsh-deck-phone: DECK_WEB_PHONE_BINDING=1 requires a valid DECK_WEB_HOST_ID')
  }
  if (webBinding && process.env.DECK_PHONE_MCP_URL && process.env.DECK_PHONE_MCP_AUTH) {
    registerPhoneOwnership(ctx, webHost, process.env.DECK_PHONE_MCP_URL, process.env.DECK_PHONE_MCP_AUTH)
  }
  ctx.on('agent/created', async ({ agent }) => {
    if (agent.session.header.origin === 'subagent') return
    const sessionId = agent.session.id
    if (!SESSION_ID.test(sessionId)) {
      ctx.logger.warn('dsh-deck-phone: refusing a DSH session id that cannot be bound')
      return
    }
    const session = webBinding ? `${webHost}.${sessionId}` : sessionId
    const cwd = agent.session.header.cwd
    const servers = [['deck_phone', process.env.DECK_PHONE_MCP_URL, process.env.DECK_PHONE_MCP_AUTH]]
    await Promise.all(servers.filter(([, url, auth]) => url && auth).map(async ([serverName, url, Authorization]) => {
      const headers = { Authorization, 'X-Deck-Session': session }
      if (webBinding && typeof cwd === 'string' && cwd.startsWith('/')) headers['X-Deck-Cwd'] = cwd
      if (serverName === 'deck_phone') {
        await negotiate(url, headers, ctx.logger)
        // Never advertise the SDK timer-backed version of a user handoff.
        headers['X-Deck-Tool-Scope'] = 'automatic'
        await addHandoffTool(agent, url, headers).catch(error => {
          ctx.logger.warn(`dsh-deck-phone: could not register the handoff tool: ${String(error)}`)
        })
      }
      const endpoint = (await phoneEndpoint()) || url
      const config = McpClient.Config({
        serverName,
        transport: 'streamable-http',
        url: endpoint,
        headers,
        startupTimeoutMs: 5_000,
        toolCallTimeoutMs: 17 * 60_000,
        failOnStartupError: false,
      })
      return agent.ctx.plugin(McpClient, { ...config, headers })
    }))
  })
}