'use strict';

// Photo Backup server: accounts, photo upload API, gallery web UI.
// Runs as a Home Assistant add-on. Photos are written into the HA media folder
// so they also show up in Home Assistant > Media.

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');

const { Store } = require('./store');
const { hashPassword, verifyPassword, signToken, readToken } = require('./auth');

const VERSION = '0.1.4';
const PORT = Number(process.env.PORT || 8099);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', '..', '.dev-data');
const MEDIA_DIR = process.env.MEDIA_DIR || path.join(__dirname, '..', '..', '.dev-media');
const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_MB || 100) * 1024 * 1024;
// All add-on files sit in one folder next to this file.
const PUBLIC_DIR = __dirname;
const PUBLIC_FILES = new Set(['/index.html', '/app.js', '/style.css', '/icon.svg']);

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.dng': 'image/x-adobe-dng',
};

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(MEDIA_DIR, { recursive: true });

// The media folder can be a read-only mount when the add-on maps it wrong.
// Say it in the log at start, so the cause is visible without an upload.
function checkWritable(dir, label) {
  const probe = path.join(dir, `.write-test-${process.pid}`);
  try {
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe, { force: true });
    console.log(`[photobackup] ${label} folder is writable: ${dir}`);
  } catch (err) {
    console.error(`[photobackup] ${label} folder is NOT writable: ${dir} (${err.code || err.message})`);
  }
}
const store = new Store(path.join(DATA_DIR, 'db.json')).load();

// ---------- helpers ----------

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function fail(res, status, message) {
  json(res, status, { error: message });
}

async function readJsonBody(req, limit = 64 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('body too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('invalid json');
  }
}

function bearer(req) {
  const header = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : null;
}

function currentUser(req) {
  const token = bearer(req) || (req.headers['x-auth-token'] || '');
  const payload = readToken(token, store.data.secret);
  if (!payload) return null;
  return store.userById(payload.sub);
}

function publicUser(user) {
  return { id: user.id, email: user.email };
}

function publicPhoto(photo) {
  return {
    id: photo.id,
    name: photo.name,
    size: photo.size,
    mime: photo.mime,
    sha256: photo.sha256,
    takenAt: photo.takenAt,
    uploadedAt: photo.uploadedAt,
    url: `/api/photos/${photo.id}/file`,
  };
}

function safeName(raw) {
  let name = raw || 'photo';
  try {
    name = decodeURIComponent(name);
  } catch {
    /* keep raw */
  }
  name = path.basename(String(name)).replace(/[^\w.\-\u0E00-\u0E7F ]+/g, '_').trim();
  if (!name) name = 'photo';
  return name.slice(0, 120);
}

function folderFor(user) {
  const local = user.email.split('@')[0].replace(/[^a-z0-9._-]+/gi, '-').slice(0, 40) || 'user';
  return `${user.id}-${local.toLowerCase()}`;
}

function validEmail(value) {
  return typeof value === 'string' && value.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

// ---------- API ----------

async function handleRegister(req, res) {
  const body = await readJsonBody(req);
  if (!validEmail(body.email)) return fail(res, 400, 'invalid email');
  if (typeof body.password !== 'string' || body.password.length < 8) {
    return fail(res, 400, 'password must be at least 8 characters');
  }
  if (store.userByEmail(body.email)) return fail(res, 409, 'email already registered');
  const user = store.addUser(body.email, hashPassword(body.password));
  console.log('[photobackup] new user', user.email);
  await store.writing;
  return json(res, 201, { token: signToken(user, store.data.secret), user: publicUser(user) });
}

async function handleLogin(req, res) {
  const body = await readJsonBody(req);
  const user = store.userByEmail(body.email);
  const password = String(body.password || '');
  // Phone keyboards and autofill often add a space at the end. Accept the
  // text as typed, then the trimmed text.
  const ok = user && (verifyPassword(password, user.passwordHash)
    || (password !== password.trim() && verifyPassword(password.trim(), user.passwordHash)));
  if (!ok) return fail(res, 401, 'wrong email or password');
  return json(res, 200, { token: signToken(user, store.data.secret), user: publicUser(user) });
}

async function handleUpload(req, res, url, user) {
  const sha = String(req.headers['x-file-sha256'] || '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sha)) return fail(res, 400, 'missing or bad X-File-Sha256');

  const existing = store.photoBySha(user.id, sha);
  if (existing) {
    req.resume();
    await once(req, 'end');
    return json(res, 200, { duplicate: true, photo: publicPhoto(existing) });
  }

  const name = safeName(req.headers['x-file-name']);
  const mime = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0].trim();
  const takenAt = Number(req.headers['x-taken-at']) || Date.now();
  const ext = path.extname(name).toLowerCase();
  const extFromMime = Object.keys(MIME_BY_EXT).find((e) => MIME_BY_EXT[e] === mime) || '.jpg';

  const when = new Date(takenAt);
  const relDir = path.posix.join(
    folderFor(user),
    String(when.getUTCFullYear()),
    String(when.getUTCMonth() + 1).padStart(2, '0')
  );
  const fileName = `${sha.slice(0, 8)}${ext || extFromMime}`;
  const relPath = path.posix.join(relDir, fileName);
  const target = path.join(MEDIA_DIR, relPath);
  // The temp file must be on the same filesystem as the target. In Home Assistant
  // /data and /media are separate mounts, and rename() across mounts fails with
  // EXDEV. So the .part file goes next to the target, inside the media folder.
  const tmp = `${target}.part`;

  try {
    await fsp.mkdir(path.dirname(target), { recursive: true });
  } catch (err) {
    req.resume();
    console.error('[photobackup] cannot create media folder:', err.code || err.message);
    return fail(res, 500, `cannot create media folder (${err.code || 'error'})`);
  }

  let size = 0;
  const hash = crypto.createHash('sha256');
  const meter = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      if (size > MAX_UPLOAD_BYTES) return cb(new Error('UPLOAD_TOO_LARGE'));
      hash.update(chunk);
      cb(null, chunk);
    },
  });

  try {
    await pipeline(req, meter, fs.createWriteStream(tmp));
  } catch (err) {
    await fsp.rm(tmp, { force: true });
    if (err.message === 'UPLOAD_TOO_LARGE') return fail(res, 413, 'file too large');
    return fail(res, 400, 'upload failed');
  }

  const actual = hash.digest('hex');
  if (actual !== sha) {
    await fsp.rm(tmp, { force: true });
    return fail(res, 400, 'sha256 mismatch');
  }

  try {
    await fsp.rename(tmp, target);
  } catch (err) {
    try {
      // Fallback for a different mount or a filesystem without rename support.
      await fsp.copyFile(tmp, target);
      await fsp.rm(tmp, { force: true });
    } catch (err2) {
      await fsp.rm(tmp, { force: true });
      console.error('[photobackup] could not store file:', err2.code || err2.message);
      return fail(res, 500, `could not store file (${err2.code || 'error'})`);
    }
  }

  const photo = store.addPhoto({
    userId: user.id,
    sha256: sha,
    name,
    mime: mime.startsWith('image/') || mime.startsWith('video/') ? mime : MIME_BY_EXT[ext] || mime,
    size,
    takenAt,
    uploadedAt: new Date().toISOString(),
    relPath,
  });
  await store.writing;
  console.log(`[photobackup] stored ${relPath} (${size} bytes)`);
  return json(res, 201, { duplicate: false, photo: publicPhoto(photo) });
}

async function servePhoto(req, res, id, user) {
  const photo = store.photoById(id);
  if (!photo || photo.userId !== user.id) return fail(res, 404, 'not found');
  const file = path.join(MEDIA_DIR, photo.relPath);
  let stat;
  try {
    stat = await fsp.stat(file);
  } catch {
    return fail(res, 404, 'file missing');
  }
  const headers = {
    'Content-Type': photo.mime || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'private, max-age=31536000, immutable',
    ETag: `"${photo.sha256}"`,
  };
  if (req.headers['if-none-match'] === headers.ETag) {
    res.writeHead(304, { ETag: headers.ETag });
    return res.end();
  }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

async function serveDownload(req, res, id, user) {
  const photo = store.photoById(id);
  if (!photo || photo.userId !== user.id) return fail(res, 404, 'not found');
  const file = path.join(MEDIA_DIR, photo.relPath);
  try {
    await fsp.access(file);
  } catch {
    return fail(res, 404, 'file missing');
  }
  res.writeHead(200, {
    'Content-Type': photo.mime || 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${photo.name.replace(/["\\]/g, '')}"`,
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(file).pipe(res);
}

async function deletePhoto(res, id, user) {
  const photo = store.photoById(id);
  if (!photo || photo.userId !== user.id) return fail(res, 404, 'not found');
  await fsp.rm(path.join(MEDIA_DIR, photo.relPath), { force: true });
  store.removePhoto(id);
  await store.writing;
  return json(res, 200, { ok: true });
}

// ---------- static files ----------

const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

async function serveStatic(res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  if (!PUBLIC_FILES.has(rel)) return fail(res, 404, 'not found');
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) return fail(res, 403, 'forbidden');
  try {
    const body = await fsp.readFile(file);
    res.writeHead(200, {
      'Content-Type': STATIC_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
    });
    res.end(body);
  } catch {
    fail(res, 404, 'not found');
  }
}

// ---------- router ----------

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');

  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return fail(res, 400, 'bad url');
  }
  const { pathname } = url;
  const method = req.method || 'GET';

  // The mobile app runs on other devices, so it needs CORS.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-File-Sha256, X-File-Name, X-Taken-At, X-Device');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, HEAD, OPTIONS');
  if (method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  try {
    if (pathname === '/api/health') return json(res, 200, { ok: true, version: VERSION });
    if (pathname === '/api/auth/register' && method === 'POST') return await handleRegister(req, res);
    if (pathname === '/api/auth/login' && method === 'POST') return await handleLogin(req, res);

    if (pathname.startsWith('/api/')) {
      const user = currentUser(req);
      if (!user) return fail(res, 401, 'not logged in');

      if (pathname === '/api/me' && method === 'GET') {
        return json(res, 200, { user: publicUser(user), usage: store.usage(user.id) });
      }
      if (pathname === '/api/photos' && method === 'PUT') return await handleUpload(req, res, url, user);
      if (pathname === '/api/photos' && method === 'GET') {
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 60, 1), 200);
        const before = Number(url.searchParams.get('before')) || null;
        const result = store.listPhotos(user.id, { limit, before });
        return json(res, 200, {
          photos: result.photos.map(publicPhoto),
          hasMore: result.hasMore,
          usage: store.usage(user.id),
        });
      }
      const fileMatch = /^\/api\/photos\/(\d+)\/file$/.exec(pathname);
      if (fileMatch && (method === 'GET' || method === 'HEAD')) {
        return await servePhoto(req, res, Number(fileMatch[1]), user);
      }
      const downloadMatch = /^\/api\/photos\/(\d+)\/download$/.exec(pathname);
      if (downloadMatch && method === 'GET') {
        return await serveDownload(req, res, Number(downloadMatch[1]), user);
      }
      const deleteMatch = /^\/api\/photos\/(\d+)$/.exec(pathname);
      if (deleteMatch && method === 'DELETE') {
        return await deletePhoto(res, Number(deleteMatch[1]), user);
      }
      return fail(res, 404, 'unknown api route');
    }

    if (method !== 'GET' && method !== 'HEAD') return fail(res, 405, 'method not allowed');
    return await serveStatic(res, pathname);
  } catch (err) {
    console.error('[photobackup] error:', err && err.message);
    if (!res.headersSent) fail(res, 500, 'internal error');
    else res.end();
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[photobackup] listening on 0.0.0.0:${PORT}`);
  checkWritable(MEDIA_DIR, 'media');
  console.log(`[photobackup] media folder: ${MEDIA_DIR}`);
  console.log(`[photobackup] data folder: ${DATA_DIR}`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    console.log('[photobackup] stopping');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000);
  });
}
