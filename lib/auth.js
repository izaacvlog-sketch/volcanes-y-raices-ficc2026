import { createHash, timingSafeEqual } from 'node:crypto';

// Where the current edition lives in Vercel Blob. Every upload overwrites it.
export const PDF_PATHNAME = 'revista/actual.pdf';

// Compare the typed password with ADMIN_PASSWORD without leaking timing information.
export function passwordOk(candidate) {
  // sin espacios de más y sin importar mayúsculas (el celular suele poner la primera letra en mayúscula)
  const expected = String(process.env.ADMIN_PASSWORD || '').trim().toLowerCase();
  if (!expected || typeof candidate !== 'string') return false;
  const given = candidate.trim().toLowerCase();
  if (!given) return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body) {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return {};
}

// Vercel Blob: works with a read-write token or with the store connected to the project (OIDC + BLOB_STORE_ID).
export const blobReady = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
// The store connected to this project is private: blobs are read back through our own API.
export const BLOB_ACCESS = process.env.BLOB_ACCESS === 'public' ? 'public' : 'private';
