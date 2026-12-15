import { put, get } from '@vercel/blob';
import { createHash } from 'node:crypto';
import { passwordOk, sleep, blobReady, BLOB_ACCESS } from '../lib/auth.js';
import { kvReady, kv } from '../lib/kv.js';
const KS = 'ficc2026:mapa360:estado', KI = 'ficc2026:mapa360:';

// Mapa 360 del FICC editable desde la propia página.
//   GET  /api/mapa360                      -> último estado guardado (o 404: la página usa el que trae incluido)
//   POST /api/mapa360                      -> guarda el estado (JSON)      · header x-admin-password
//   POST /api/mapa360?asset=1              -> sube una foto o imagen nueva · header x-admin-password, cuerpo = la imagen
const STATE_PATH = 'mapa360/estado.json';
const IMG_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_BYTES = 4.3 * 1024 * 1024; // límite de Vercel por petición: 4.5 MB

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BYTES) { reject(Object.assign(new Error('too_large'), { code: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'GET') {
    if (!blobReady() && !kvReady()) return res.status(404).json({ error: 'Almacenamiento no configurado' });
    const img = String((req.query || {}).img || '');
    if (img && kvReady()) {
      if (!/^img-[a-f0-9]{24}\.(jpg|png|webp)$/.test(img)) return res.status(400).json({ error: 'Imagen inválida' });
      try {
        const b64 = await kv(['GET', KI + img]);
        if (b64) {
          const ext = img.split('.').pop();
          res.setHeader('Content-Type', ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg');
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          return res.status(200).send(Buffer.from(b64, 'base64'));
        }
      } catch { /* se intenta en Blob */ }
    }
    if (!img && kvReady()) {
      try {
        const st = await kv(['GET', KS]);
        if (st) {
          const o = JSON.parse(st);
          // agregado único: letrero de la Orquesta en la vista del escenario
          const esc = (o.views || []).find(v => v.id === 'v2');
          if (esc && !(esc.items || []).some(i => i.id === 'orqletr')) {
            (esc.items = esc.items || []).push({ type: 'text', title: 'Orquesta Filarmónica', sub: 'Marina · Vie 18 y Sáb 19 · 7:30 PM', style: 'oro', size: 1.2, id: 'orqletr', dir: [-0.4732, 0.1874, 0.8608], yaw: 0, tilt: 0, anchored: false, roll: 0 });
            try { await kv(['SET', KS, JSON.stringify(o)]); } catch { /* se reintenta */ }
          }
          return res.status(200).json(o);
        }
      } catch { /* se intenta en Blob */ }
    }
    if (img) {
      // imágenes del mapa guardadas en el almacenamiento
      if (!/^img-[a-f0-9]{24}\.(jpg|png|webp)$/.test(img)) return res.status(400).json({ error: 'Imagen inválida' });
      try {
        const r = await get(`mapa360/${img}`, { access: BLOB_ACCESS });
        if (!r) return res.status(404).json({ error: 'No encontrada' });
        const buf = Buffer.from(await new Response(r.stream).arrayBuffer());
        res.setHeader('Content-Type', r.blob.contentType || 'image/jpeg');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        return res.status(200).send(buf);
      } catch {
        return res.status(404).json({ error: 'No encontrada' });
      }
    }
    try {
      const r = await get(STATE_PATH, { access: BLOB_ACCESS, useCache: false });
      if (!r) throw new Error('none');
      const txt = await new Response(r.stream).text();
      // copia de una sola vez a Redis para no depender de Blob
      if (kvReady()) { try { await kv(['SET', KS, txt, 'NX']); } catch { /* sin copia */ } }
      return res.status(200).json(JSON.parse(txt));
    } catch {
      return res.status(404).json({ error: 'Todavía no se ha guardado el mapa desde la página' });
    }
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Método no permitido' });
  }
  if (!blobReady() && !kvReady()) {
    return res.status(503).json({ error: 'Falta conectar el almacenamiento en Vercel.' });
  }
  if (!passwordOk(String(req.headers['x-admin-password'] || ''))) {
    await sleep(900);
    return res.status(401).json({ error: 'Contraseña incorrecta' });
  }

  let raw;
  try { raw = await readRaw(req); }
  catch (e) { return res.status(413).json({ error: 'Archivo demasiado grande', code: 'too_large' }); }

  try {
    if ('asset' in (req.query || {})) {
      const type = String(req.headers['content-type'] || '').split(';')[0].trim();
      const ext = IMG_TYPES[type];
      if (!ext || !raw.length) return res.status(400).json({ error: 'Solo imágenes JPG, PNG o WEBP' });
      const name = createHash('sha256').update(raw).digest('hex').slice(0, 24);
      if (kvReady()) {
        await kv(['SET', `${KI}img-${name}.${ext}`, raw.toString('base64')]);
        return res.status(200).json({ url: `/api/mapa360?img=img-${name}.${ext}` });
      }
      await put(`mapa360/img-${name}.${ext}`, raw, {
        access: BLOB_ACCESS, contentType: type, addRandomSuffix: false, allowOverwrite: true,
        cacheControlMaxAge: 31536000, // el nombre cambia si la imagen cambia
      });
      return res.status(200).json({ url: `/api/mapa360?img=img-${name}.${ext}` });
    }

    let st;
    try { st = JSON.parse(raw.toString('utf8')); } catch { st = null; }
    if (!st || !Array.isArray(st.views) || !st.views.length) return res.status(400).json({ error: 'Datos del mapa inválidos' });
    if (/"data:image\//.test(raw.toString('utf8'))) return res.status(400).json({ error: 'Las imágenes deben subirse aparte' });
    if (kvReady()) {
      await kv(['SET', KS, JSON.stringify(st)]);
      return res.status(200).json({ ok: true, savedAt: new Date().toISOString() });
    }
    await put(STATE_PATH, JSON.stringify(st), {
      access: BLOB_ACCESS, contentType: 'application/json', addRandomSuffix: false, allowOverwrite: true,
      cacheControlMaxAge: 60,
    });
    return res.status(200).json({ ok: true, savedAt: new Date().toISOString() });
  } catch (err) {
    return res.status(500).json({ error: 'No se pudo guardar en el almacenamiento' });
  }
}
