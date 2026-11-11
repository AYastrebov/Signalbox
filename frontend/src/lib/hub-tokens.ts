// The hub's API tokens (spec 30): listed, made and revoked from a signed-in
// session only. A new token's text is in the one answer that makes it; the
// panel shows it once and keeps it nowhere.
import { hubFetch } from './hub-api'
import { ApiRequestError } from './api-error'
import type { McpSetting } from '../types/hub.generated'

/** The hub's MCP server switch (spec 30), and the path it answers on. */
export type { McpSetting }

export type TokenScope = 'read' | 'admin'

export interface ApiToken {
  id: number
  name: string
  scope: TokenScope
  /** Unix seconds. */
  created_at: number
  /** Unix seconds; written at most once a minute. */
  last_used_at: number | null
}

async function fail(res: Response): Promise<never> {
  const body = await res.json().catch(() => null)
  throw new ApiRequestError(body?.message || `HTTP ${res.status}`, res.status)
}

const JSON_HEADERS = { 'Content-Type': 'application/json' }

export async function listTokens(): Promise<ApiToken[]> {
  const res = await hubFetch('/tokens')
  if (!res.ok) return fail(res)
  return ((await res.json()) as { tokens: ApiToken[] }).tokens
}

export async function createToken(name: string, scope: TokenScope): Promise<{ token: string; row: ApiToken }> {
  const res = await hubFetch('/tokens', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ name, scope }) })
  if (!res.ok) return fail(res)
  return (await res.json()) as { token: string; row: ApiToken }
}

export async function revokeToken(id: number): Promise<void> {
  const res = await hubFetch(`/tokens/${id}`, { method: 'DELETE' })
  if (!res.ok) return fail(res)
}


export async function getMcp(): Promise<McpSetting> {
  const res = await hubFetch('/settings/mcp')
  if (!res.ok) return fail(res)
  return (await res.json()) as McpSetting
}

export async function setMcp(enabled: boolean): Promise<McpSetting> {
  const res = await hubFetch('/settings/mcp', { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ enabled }) })
  if (!res.ok) return fail(res)
  return (await res.json()) as McpSetting
}
