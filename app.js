'use strict';

// Gallery UI. All URLs are relative so the page also works behind the
// Home Assistant ingress proxy.

const $ = (id) => document.getElementById(id);
const PAGE_VERSION = '0.1.4';
const TOKEN_KEY = 'photobackup.token';
const EMAIL_KEY = 'photobackup.email';

// Behind the Home Assistant ingress proxy this page opens under a prefix such as
// /api/hassio_ingress/<token>/. An absolute /api/... URL would miss the add-on.
// A page opened as .../index.html must not keep the file name in the API URL.
const BASE = location.pathname.replace(/\/index\.html?$/i, '').replace(/\/+$/, '');

function apiUrl(path) {
  return BASE + (path.charAt(0) === '/' ? path : '/' + path);
}

let token = localStorage.getItem(TOKEN_KEY) || '';
let mode = 'login';
let cursor = null;
let uploading = 0;

function api(path, options = {}) {
  const headers = Object.assign({}, options.headers || {});
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(apiUrl(path), Object.assign({}, options, { headers }));
}

function setMsg(text, ok) {
  const el = $('authMsg');
  el.textContent = text || '';
  el.className = ok ? 'msg ok' : 'msg';
}

function showAuth() {
  $('authView').hidden = false;
  $('appView').hidden = true;
  $('who').hidden = true;
}

function showApp(email) {
  $('authView').hidden = true;
  $('appView').hidden = false;
  $('who').hidden = false;
  $('whoEmail').textContent = email || '';
}

// Shows which page code and which server code are running, so an old cached
// page or an add-on that was not rebuilt is visible at once.
async function showVersion() {
  const el = $('serverInfo');
  if (!el) return;
  el.textContent = `หน้าเว็บ ${PAGE_VERSION} · กำลังถามเวอร์ชันเซิร์ฟเวอร์...`;
  try {
    const res = await fetch(apiUrl('/api/health'), { cache: 'no-store' });
    const data = await res.json();
    el.textContent = `หน้าเว็บ ${PAGE_VERSION} · เซิร์ฟเวอร์ ${data.version || '?'}`;
  } catch (_err) {
    el.textContent = `หน้าเว็บ ${PAGE_VERSION} · ต่อเซิร์ฟเวอร์ไม่ได้`;
  }
}

async function loadPhotos(reset = true) {
  const query = reset ? '?limit=60' : `?limit=60&before=${cursor}`;
  const res = await api('/api/photos' + query);
  if (res.status === 401) return logout();
  if (!res.ok) return;
  const data = await res.json();

  const grid = $('grid');
  if (reset) grid.textContent = '';
  for (const photo of data.photos) {
    grid.appendChild(tile(photo));
  }
  $('empty').hidden = grid.children.length > 0;
  $('moreBtn').hidden = !data.hasMore;
  const last = data.photos[data.photos.length - 1];
  cursor = data.photos.length ? last.takenAt : null;
  $('usage').textContent = `${data.usage.count} รูป · ${formatBytes(data.usage.bytes)}`;
}

function tile(photo) {
  const wrap = document.createElement('div');
  wrap.className = 'tile';

  if (photo.mime.startsWith('video/')) {
    const video = document.createElement('video');
    video.src = apiUrl(photo.url);
    video.muted = true;
    video.preload = 'metadata';
    wrap.appendChild(video);
  } else {
    const img = document.createElement('img');
    img.src = apiUrl(photo.url);
    img.alt = photo.name;
    img.loading = 'lazy';
    img.decoding = 'async';
    wrap.appendChild(img);
  }

  const tools = document.createElement('div');
  tools.className = 'tools';

  const open = document.createElement('a');
  open.href = apiUrl(photo.url);
  open.target = '_blank';
  open.rel = 'noopener';
  open.textContent = 'เปิด';

  const del = document.createElement('button');
  del.type = 'button';
  del.textContent = 'ลบ';
  del.addEventListener('click', async () => {
    if (!confirm(`ลบ ${photo.name} ?`)) return;
    const res = await api(`/api/photos/${photo.id}`, { method: 'DELETE' });
    if (res.ok) wrap.remove();
  });

  tools.append(open, del);
  wrap.appendChild(tools);
  return wrap;
}

function formatBytes(bytes) {
  if (!bytes) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb < 1024 ? `${mb.toFixed(1)} MB` : `${(mb / 1024).toFixed(2)} GB`;
}

function logout() {
  token = '';
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(EMAIL_KEY);
  showAuth();
  setMsg('กรุณาเข้าสู่ระบบอีกครั้ง');
}

// crypto.subtle works only on a secure origin (https or localhost).
// This page is often opened over plain http:// on a LAN address, where
// crypto.subtle is undefined. This small JS version covers that case.
const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function sha256HexJS(buffer) {
  const bytes = new Uint8Array(buffer);
  const len = bytes.length;
  const total = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(bytes);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  const bits = len * 8;
  view.setUint32(total - 8, Math.floor(bits / 0x100000000));
  view.setUint32(total - 4, bits >>> 0);

  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Uint32Array(64);
  const rotr = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0;

  for (let off = 0; off < total; off += 64) {
    for (let t = 0; t < 16; t++) w[t] = view.getUint32(off + t * 4);
    for (let t = 16; t < 64; t++) {
      const a1 = w[t - 15];
      const b1 = w[t - 2];
      const s0 = (rotr(a1, 7) ^ rotr(a1, 18) ^ (a1 >>> 3)) >>> 0;
      const s1 = (rotr(b1, 17) ^ rotr(b1, 19) ^ (b1 >>> 10)) >>> 0;
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let t = 0; t < 64; t++) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const t1 = (hh + S1 + ch + SHA256_K[t] + w[t]) >>> 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  return h.map((x) => x.toString(16).padStart(8, '0')).join('');
}

function toHex(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sha256Hex(buffer) {
  const subtle = typeof crypto !== 'undefined' && crypto && crypto.subtle;
  if (subtle && typeof subtle.digest === 'function') {
    try {
      const digest = await subtle.digest('SHA-256', buffer);
      return toHex(new Uint8Array(digest));
    } catch (_err) {
      // fall through to the JS version
    }
  }
  return sha256HexJS(buffer);
}

async function uploadFile(file) {
  const item = document.createElement('li');
  item.textContent = `⏳ ${file.name}`;
  $('queue').appendChild(item);
  uploading += 1;

  try {
    const buffer = await file.arrayBuffer();
    const sha = await sha256Hex(buffer);
    const res = await api('/api/photos', {
      method: 'PUT',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-File-Sha256': sha,
        'X-File-Name': encodeURIComponent(file.name),
        'X-Taken-At': String(file.lastModified || Date.now()),
      },
      body: buffer,
    });
    if (res.status === 401) {
      logout();
      item.textContent = `✖ ${file.name} (ต้องเข้าสู่ระบบใหม่)`;
      return;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'upload failed');
    item.textContent = data.duplicate ? `↺ ${file.name} (มีอยู่แล้ว)` : `✔ ${file.name}`;
    if (!data.duplicate) await loadPhotos(true);
  } catch (err) {
    item.textContent = `✖ ${file.name} (${err.message})`;
  } finally {
    uploading -= 1;
  }
}

async function uploadFiles(files) {
  for (const file of files) {
    if (!file.type.startsWith('image/') && !file.type.startsWith('video/')) continue;
    await uploadFile(file);
  }
}

// ---------- events ----------

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    mode = tab.dataset.mode;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    $('authSubmit').textContent = mode === 'login' ? 'เข้าสู่ระบบ' : 'สมัครและเข้าสู่ระบบ';
    $('password').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    setMsg('');
  });
});

const AUTH_ERRORS = {
  400: 'ข้อมูลไม่ถูกต้อง (อีเมล หรือรหัสผ่านสั้นกว่า 8 ตัวอักษร)',
  401: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง',
  409: 'อีเมลนี้สมัครไว้แล้ว กดแท็บ “เข้าสู่ระบบ” แล้วลองอีกครั้ง',
};

$('authForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const email = $('email').value.trim();
  const password = $('password').value;
  const path = `/api/auth/${mode === 'login' ? 'login' : 'register'}`;
  const url = apiUrl(path);
  $('authSubmit').disabled = true;
  setMsg('');
  try {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
    } catch (err) {
      setMsg(`ต่อเซิร์ฟเวอร์ไม่ได้: ${url} (${err.message})`);
      return;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const known = AUTH_ERRORS[res.status];
      const detail = data.error ? ` — ${data.error}` : '';
      setMsg(known || `ไม่สำเร็จ (HTTP ${res.status}) ที่ ${url}${detail}`);
      return;
    }
    token = data.token;
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(EMAIL_KEY, data.user.email);
    $('password').value = '';
    showApp(data.user.email);
    await loadPhotos(true);
  } catch (err) {
    setMsg(err.message);
  } finally {
    $('authSubmit').disabled = false;
  }
});

$('logoutBtn').addEventListener('click', logout);
$('refreshBtn').addEventListener('click', () => loadPhotos(true));
$('moreBtn').addEventListener('click', () => loadPhotos(false));
$('pickBtn').addEventListener('click', () => $('fileInput').click());
$('fileInput').addEventListener('change', (event) => {
  uploadFiles(Array.from(event.target.files || []));
  event.target.value = '';
});

const drop = $('drop');
['dragenter', 'dragover'].forEach((type) =>
  drop.addEventListener(type, (event) => {
    event.preventDefault();
    drop.classList.add('over');
  })
);
['dragleave', 'drop'].forEach((type) =>
  drop.addEventListener(type, () => drop.classList.remove('over'))
);
drop.addEventListener('drop', (event) => {
  event.preventDefault();
  uploadFiles(Array.from(event.dataTransfer.files || []));
});

// Delete after leaving the page? No: uploads run one by one, no need to block.
window.addEventListener('beforeunload', (event) => {
  if (uploading > 0) event.preventDefault();
});

(async function start() {
  showVersion();
  if (!token) return showAuth();
  const res = await api('/api/me');
  if (!res.ok) return logout();
  const data = await res.json();
  showApp(data.user.email);
  await loadPhotos(true);
})();
