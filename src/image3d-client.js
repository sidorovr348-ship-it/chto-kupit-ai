'use strict';

const DEFAULT_HEIGHT_MM = 170;
const MAX_INPUT_BYTES = 15 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 24 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

function serviceConfig(env = process.env) {
  const raw = String(env.IMAGE3D_SERVICE_URL || '').trim();
  if (!raw) throw Object.assign(new Error('IMAGE3D_SERVICE_NOT_CONFIGURED'), { status: 503, code: 'IMAGE3D_SERVICE_NOT_CONFIGURED' });
  let url;
  try { url = new URL(raw); } catch { throw Object.assign(new Error('IMAGE3D_SERVICE_URL_INVALID'), { status: 503, code: 'IMAGE3D_SERVICE_URL_INVALID' }); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!['http:', 'https:'].includes(url.protocol) || (!local && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) {
    throw Object.assign(new Error('IMAGE3D_SERVICE_URL_MUST_BE_HTTPS'), { status: 503, code: 'IMAGE3D_SERVICE_URL_INVALID' });
  }
  const token = String(env.IMAGE3D_SERVICE_TOKEN || '');
  if (!local && !token) throw Object.assign(new Error('IMAGE3D_SERVICE_TOKEN_REQUIRED'), { status: 503, code: 'IMAGE3D_SERVICE_TOKEN_REQUIRED' });
  url.pathname = url.pathname.replace(/\/+$/, '');
  return { baseUrl: url, token, timeoutMs: Math.max(1000, Math.min(Number(env.IMAGE3D_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS, DEFAULT_TIMEOUT_MS)) };
}

function parseImage(value, mimeHint, filenameHint) {
  const raw = String(value || '').trim();
  if (!raw) throw Object.assign(new Error('IMAGE_REQUIRED'), { status: 400, code: 'IMAGE_REQUIRED' });
  const match = raw.match(/^data:([^;,]+);base64,([\s\S]+)$/i);
  const mime = String(match?.[1] || mimeHint || 'image/jpeg').toLowerCase();
  const encoded = match?.[2] || raw;
  if (!/^image\/(jpeg|png|webp)$/i.test(mime)) throw Object.assign(new Error('IMAGE_MIME_NOT_SUPPORTED'), { status: 415, code: 'IMAGE_MIME_NOT_SUPPORTED' });
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(encoded)) throw Object.assign(new Error('IMAGE_BASE64_INVALID'), { status: 400, code: 'IMAGE_BASE64_INVALID' });
  const buffer = Buffer.from(encoded.replace(/\s/g, ''), 'base64');
  if (!buffer.length || buffer.length > MAX_INPUT_BYTES) throw Object.assign(new Error('IMAGE_SIZE_INVALID'), { status: 413, code: 'IMAGE_SIZE_INVALID' });
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  const filename = String(filenameHint || `photo.${ext}`).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || `photo.${ext}`;
  return { buffer, mime, filename };
}

function rescaleBinaryStl(source, targetHeightMm = DEFAULT_HEIGHT_MM) {
  const buffer = Buffer.from(source);
  if (buffer.length < 84) throw Object.assign(new Error('IMAGE3D_STL_INVALID'), { status: 502, code: 'IMAGE3D_STL_INVALID' });
  const count = buffer.readUInt32LE(80);
  if (84 + count * 50 !== buffer.length) throw Object.assign(new Error('IMAGE3D_STL_FORMAT_UNSUPPORTED'), { status: 502, code: 'IMAGE3D_STL_FORMAT_UNSUPPORTED' });
  let minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < count; i++) {
    const offset = 84 + i * 50 + 12;
    for (let v = 0; v < 3; v++) {
      const y = buffer.readFloatLE(offset + v * 12 + 4);
      if (!Number.isFinite(y)) throw Object.assign(new Error('IMAGE3D_STL_COORDINATE_INVALID'), { status: 502, code: 'IMAGE3D_STL_INVALID' });
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  const currentHeight = maxY - minY;
  if (!Number.isFinite(currentHeight) || currentHeight <= 0) throw Object.assign(new Error('IMAGE3D_STL_HEIGHT_INVALID'), { status: 502, code: 'IMAGE3D_STL_INVALID' });
  const scale = targetHeightMm / currentHeight;
  for (let i = 0; i < count; i++) {
    const offset = 84 + i * 50 + 12;
    for (let v = 0; v < 3; v++) {
      const vertex = offset + v * 12;
      buffer.writeFloatLE(buffer.readFloatLE(vertex) * scale, vertex);
      buffer.writeFloatLE((buffer.readFloatLE(vertex + 4) - minY) * scale, vertex + 4);
      buffer.writeFloatLE(buffer.readFloatLE(vertex + 8) * scale, vertex + 8);
    }
  }
  return { buffer, sourceHeightMm: currentHeight, heightMm: targetHeightMm, triangles: count };
}

async function generateImage3D({ image, mime, filename, heightMm = DEFAULT_HEIGHT_MM, env = process.env } = {}) {
  const targetHeight = Number(heightMm);
  if (!Number.isFinite(targetHeight) || targetHeight < 10 || targetHeight > 170) {
    throw Object.assign(new Error('IMAGE3D_HEIGHT_MUST_BE_10_TO_170_MM'), { status: 400, code: 'IMAGE3D_HEIGHT_INVALID' });
  }
  const input = parseImage(image, mime, filename);
  const config = serviceConfig(env);
  const form = new FormData();
  form.append('image', new Blob([input.buffer], { type: input.mime }), input.filename);
  const headers = {};
  if (config.token) headers.Authorization = `Bearer ${config.token}`;
  const response = await fetch(new URL('/api/convert', config.baseUrl), {
    method: 'POST', headers, body: form, signal: AbortSignal.timeout(config.timeoutMs)
  });
  const raw = await response.text();
  let payload = {};
  try { payload = raw ? JSON.parse(raw) : {}; } catch {}
  if (!response.ok) throw Object.assign(new Error(`IMAGE3D_SERVICE_HTTP_${response.status}: ${String(payload.detail || payload.error || raw).slice(0, 300)}`), { status: response.status >= 500 ? 502 : response.status, code: 'IMAGE3D_SERVICE_FAILED' });
  const base = String(payload.base || '');
  const stlName = String(payload.files?.stl || '');
  if (!/^\/outputs\/web\/[A-Za-z0-9_-]+\/$/.test(base) || !/^[A-Za-z0-9._-]+\.stl$/i.test(stlName)) {
    throw Object.assign(new Error('IMAGE3D_SERVICE_RESPONSE_INVALID'), { status: 502, code: 'IMAGE3D_SERVICE_RESPONSE_INVALID' });
  }
  const fileUrl = new URL(base + encodeURIComponent(stlName), config.baseUrl);
  const fileResponse = await fetch(fileUrl, { headers, signal: AbortSignal.timeout(Math.min(config.timeoutMs, 120000)) });
  if (!fileResponse.ok) throw Object.assign(new Error(`IMAGE3D_STL_DOWNLOAD_HTTP_${fileResponse.status}`), { status: 502, code: 'IMAGE3D_STL_DOWNLOAD_FAILED' });
  const stl = Buffer.from(await fileResponse.arrayBuffer());
  if (!stl.length || stl.length > MAX_OUTPUT_BYTES) throw Object.assign(new Error('IMAGE3D_STL_SIZE_INVALID'), { status: 502, code: 'IMAGE3D_STL_SIZE_INVALID' });
  const scaled = rescaleBinaryStl(stl, targetHeight);
  const safeName = String(payload.name || 'ey-3d-model').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60) || 'ey-3d-model';
  return {
    buffer: scaled.buffer,
    filename: `${safeName}-${Math.round(targetHeight)}mm.stl`,
    mime: 'model/stl',
    heightMm: targetHeight,
    sourceHeightMm: Number(scaled.sourceHeightMm.toFixed(3)),
    triangles: scaled.triangles,
    stats: payload.stats || {},
    generationSeconds: Number(payload.seconds) || null,
    provider: 'image-to-3d-studio/triposr'
  };
}

function image3DStatus(env = process.env) {
  try {
    const config = serviceConfig(env);
    return { configured: true, secureTransport: config.baseUrl.protocol === 'https:', tokenProvided: Boolean(config.token), targetHeightMm: DEFAULT_HEIGHT_MM };
  } catch (error) {
    return { configured: false, reason: error.code || 'IMAGE3D_NOT_CONFIGURED', targetHeightMm: DEFAULT_HEIGHT_MM };
  }
}

module.exports = { DEFAULT_HEIGHT_MM, generateImage3D, image3DStatus, rescaleBinaryStl };
