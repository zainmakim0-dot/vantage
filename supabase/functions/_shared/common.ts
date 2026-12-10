// Shared by the three ingest functions. No dependencies: plain fetch against the project's REST API.

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
// SB_SECRET_KEY is set with `supabase secrets set`; the built-in service role key is the fallback.
const SERVICE_KEY = Deno.env.get('SB_SECRET_KEY') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const INGEST_SECRET = Deno.env.get('INGEST_SECRET') ?? ''

export const USER_AGENT = 'vantage-live-earth/1.0 (hackathon project; Supabase Edge Function)'

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Returns a 401/500 response if the caller did not send the shared secret, otherwise null. */
export function rejectCaller(req: Request): Response | null {
  if (!INGEST_SECRET || !SERVICE_KEY || !SUPABASE_URL) {
    return json({ ok: false, error: 'function secrets are not configured' }, 500)
  }
  const sent = req.headers.get('x-ingest-secret') ?? ''
  if (sent.length !== INGEST_SECRET.length) return json({ ok: false, error: 'unauthorized' }, 401)
  let diff = 0
  for (let i = 0; i < sent.length; i++) diff |= sent.charCodeAt(i) ^ INGEST_SECRET.charCodeAt(i)
  return diff === 0 ? null : json({ ok: false, error: 'unauthorized' }, 401)
}

/** Calls a server-only database function with the service key. Throws on any error. */
export async function rpc<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`rpc ${name} failed: HTTP ${res.status} ${text.slice(0, 300)}`)
  return (text ? JSON.parse(text) : null) as T
}

/** Records a failure for a layer; never throws. */
export async function reportFailure(layer: string, note: string): Promise<void> {
  try {
    await rpc('report_feed_failure', { p_layer: layer, p_note: note })
  } catch (err) {
    console.error('could not record failure', err)
  }
}

export function errorText(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err)
}

export async function readBody(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json()
    return body && typeof body === 'object' ? body : {}
  } catch {
    return {}
  }
}
