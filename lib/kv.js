// Upstash Redis (REST) — almacenamiento rápido y barato para contadores y el mapa 360.
// Se conecta desde Vercel → Storage → Upstash Redis; Vercel crea las variables solas.
const URL_ = () => process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const TOKEN = () => process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';

export const kvReady = () => Boolean(URL_() && TOKEN());

// Un comando: kv(['INCRBY', 'clave', 3])
export async function kv(cmd) {
  const r = await fetch(URL_(), {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) throw new Error(d.error || `Redis ${r.status}`);
  return d.result;
}

// Varios comandos en una sola llamada
export async function kvPipe(cmds) {
  const r = await fetch(URL_().replace(/\/$/, '') + '/pipeline', {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds),
  });
  const d = await r.json().catch(() => []);
  if (!r.ok || !Array.isArray(d)) throw new Error(`Redis ${r.status}`);
  return d.map((x) => {
    if (x && x.error) throw new Error(x.error);
    return x ? x.result : null;
  });
}
