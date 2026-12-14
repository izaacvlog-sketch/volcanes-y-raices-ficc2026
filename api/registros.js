import { put, list } from '@vercel/blob';
import { blobReady, BLOB_ACCESS } from '../lib/auth.js';
import { kvReady, kv, kvPipe } from '../lib/kv.js';

// Contador de registros del FICC 2026.
//   POST /api/registros {tipo, personas} -> suma un registro (no guarda datos personales)
//   GET  /api/registros                  -> { registros, asistentes, porTipo }
// Cada registro es un archivo vacío en Vercel Blob: registros/<tipo>/<fecha>-<azar>-p<personas>.txt
// Así dos registros al mismo tiempo nunca se pisan.
const PREFIX = 'ficc2026-registros/';
const TIPOS = {
  'Concurso Grano de Oro': 'grano-de-oro',
  'Visitante': 'visitante',
  'Rentar espacio para stand': 'espacio',
  'Expositor / stand comercial': 'expositor',
  'Productor de café': 'productor',
  'Barista o catador': 'barista',
  'Medio de comunicación': 'medio',
  'Patrocinador': 'patrocinador',
  'Torneo de Ajedrez': 'ajedrez',
  'Encuentro Marimbístico': 'marimba',
  'Orquesta Filarmónica': 'orquesta',
  'Orquesta · Viernes 18': 'orquesta-18',
  'Orquesta · Sábado 19': 'orquesta-19',
};
const NOMBRES = Object.fromEntries(Object.entries(TIPOS).map(([k, v]) => [v, k]));

const K = 'ficc2026:reg:';

// Pasa una sola vez los conteos que ya había en Blob (list sigue funcionando aunque el Blob esté suspendido).
async function seedFromBlob() {
  if (await kv(['GET', K + '_seeded'])) return;
  if (!blobReady()) { await kv(['SET', K + '_seeded', '1']); return; }
  const porSlug = {}; let registros = 0, cursor;
  try {
    do {
      const r = await list({ prefix: PREFIX, cursor, limit: 1000 });
      for (const b of r.blobs) {
        const m = b.pathname.slice(PREFIX.length).match(/^([a-z0-9-]+)\/.*-p(\d+)\.txt$/);
        if (!m) continue;
        registros += 1;
        porSlug[m[1]] = (porSlug[m[1]] || 0) + Math.max(1, Math.min(200, parseInt(m[2], 10) || 1));
      }
      cursor = r.hasMore ? r.cursor : undefined;
    } while (cursor);
  } catch { return; } // si no se pudo leer, se intenta en la próxima visita
  const ok = await kv(['SET', K + '_seeded', '1', 'NX']);
  if (!ok) return;
  const cmds = Object.entries(porSlug).map(([slug, n]) => ['INCRBY', K + slug, n]);
  if (registros) cmds.push(['INCRBY', K + '_registros', registros]);
  if (cmds.length) await kvPipe(cmds);
}

async function handlerKV(req, res) {
  await seedFromBlob().catch(() => {});
  const slugs = Object.values(TIPOS);
  if (req.method === 'GET') {
    try {
      const vals = await kvPipe([['MGET', ...slugs.map((x) => K + x)], ['GET', K + '_registros']]);
      const porTipo = {}; let asistentes = 0;
      (vals[0] || []).forEach((v, i) => { const n = parseInt(v, 10) || 0; if (n) { porTipo[NOMBRES[slugs[i]]] = n; asistentes += n; } });
      res.setHeader('Cache-Control', 'public, s-maxage=20, stale-while-revalidate=60');
      return res.status(200).json({ registros: parseInt(vals[1], 10) || 0, asistentes, porTipo });
    } catch {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(500).json({ error: 'No se pudo leer el contador' });
    }
  }
  if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return res.status(405).json({ error: 'Método no permitido' }); }
  res.setHeader('Cache-Control', 'no-store');
  const origin = String(req.headers.origin || req.headers.referer || '');
  if (origin && !/revistavolcanesyraices\.com\.mx|vercel\.app|localhost/.test(origin)) return res.status(403).json({ error: 'Origen no permitido' });
  const body = typeof req.body === 'string' ? safeJson(req.body) : (req.body || {});
  const slug = TIPOS[String(body.tipo || '')];
  if (!slug) return res.status(400).json({ error: 'Tipo de registro inválido' });
  const personas = Math.max(1, Math.min(200, parseInt(body.personas, 10) || 1));
  try {
    const [total] = await kvPipe([['INCRBY', K + slug, personas], ['INCR', K + '_registros']]);
    const hasta = parseInt(total, 10) || personas;
    return res.status(200).json({ ok: true, numero: hasta, desde: hasta - personas + 1, hasta, total: hasta });
  } catch (e) {
    return res.status(500).json({ error: 'No se pudo registrar', detalle: String((e && e.message) || e).slice(0, 200) });
  }
}

export default async function handler(req, res) {
  if (kvReady()) return handlerKV(req, res);
  if (!blobReady()) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(503).json({ error: 'Almacenamiento no configurado' });
  }

  if (req.method === 'GET') {
    try {
      const porTipo = {};
      let registros = 0, asistentes = 0, cursor;
      do {
        const r = await list({ prefix: PREFIX, cursor, limit: 1000 });
        for (const b of r.blobs) {
          const m = b.pathname.slice(PREFIX.length).match(/^([a-z0-9-]+)\/.*-p(\d+)\.txt$/);
          if (!m) continue;
          const tipo = NOMBRES[m[1]] || m[1];
          const p = Math.max(1, Math.min(200, parseInt(m[2], 10) || 1));
          registros += 1; asistentes += p;
          porTipo[tipo] = (porTipo[tipo] || 0) + p;
        }
        cursor = r.hasMore ? r.cursor : undefined;
      } while (cursor);
      // caché corto: el número se actualiza cada ~30 s sin gastar operaciones de más
      res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=120');
      return res.status(200).json({ registros, asistentes, porTipo });
    } catch {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(500).json({ error: 'No se pudo leer el contador' });
    }
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Método no permitido' });
  }
  res.setHeader('Cache-Control', 'no-store');

  // solo desde la página del festival
  const origin = String(req.headers.origin || req.headers.referer || '');
  if (origin && !/revistavolcanesyraices\.com\.mx|vercel\.app|localhost/.test(origin)) {
    return res.status(403).json({ error: 'Origen no permitido' });
  }

  const body = typeof req.body === 'string' ? safeJson(req.body) : (req.body || {});
  const slug = TIPOS[String(body.tipo || '')];
  if (!slug) return res.status(400).json({ error: 'Tipo de registro inválido' });
  const personas = Math.max(1, Math.min(200, parseInt(body.personas, 10) || 1));

  try {
    const name = `${PREFIX}${slug}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-p${personas}.txt`;
    await put(name, '1', { access: BLOB_ACCESS, contentType: 'text/plain', addRandomSuffix: false });
    // números de asistente: cada persona recibe un número consecutivo (un grupo de 5 recibe 5 números)
    let desde = null, hasta = null, total = 0;
    try {
      const items = []; let cursor;
      do {
        const r = await list({ prefix: `${PREFIX}${slug}/`, cursor, limit: 1000 });
        for (const b of r.blobs) {
          const m = b.pathname.match(/-p(\d+)\.txt$/);
          items.push([b.pathname, m ? Math.max(1, Math.min(200, parseInt(m[1], 10) || 1)) : 1]);
        }
        cursor = r.hasMore ? r.cursor : undefined;
      } while (cursor);
      if (!items.some((x) => x[0] === name)) items.push([name, personas]);
      items.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      for (const [k, p] of items) {
        if (k === name) { desde = total + 1; hasta = total + p; }
        total += p;
      }
    } catch { /* el registro ya quedó guardado aunque no se pueda numerar */ }
    return res.status(200).json({ ok: true, numero: hasta, desde, hasta, total });
  } catch (e) {
    return res.status(500).json({ error: 'No se pudo registrar', detalle: String((e && e.message) || e).slice(0, 300) });
  }
}

function safeJson(s) { try { return JSON.parse(s); } catch { return {}; } }
