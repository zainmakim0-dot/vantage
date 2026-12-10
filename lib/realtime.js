// Node 20 has no built-in WebSocket (Node 22+ and browsers do), so hand supabase-js the "ws" package there.
export const realtime = globalThis.WebSocket ? {} : { transport: (await import('ws')).default }
