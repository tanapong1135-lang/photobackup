'use strict';

// Gallery UI. All URLs are relative so the page also works behind the
// Home Assistant ingress proxy.

const $ = (id) => document.getElementById(id);
const TOKEN_KEY = 'photobackup.token';
const EMAIL_KEY = 'photobackup.email';

// Behind the Home Assistant ingress proxy this page opens under a prefix such as
// /api/hassio_ingress/<token>/. An absolute /api/... URL would miss the add-on.
const BASE = location.pathname.replace(/\/+$/, '');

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

async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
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

$('authForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const email = $('email').value.trim();
  const password = $('password').value;
  $('authSubmit').disabled = true;
  setMsg('');
  try {
    const res = await fetch(apiUrl(`/api/auth/${mode === 'login' ? 'login' : 'register'}`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `ไม่สำเร็จ (HTTP ${res.status})`);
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
  if (!token) return showAuth();
  const res = await api('/api/me');
  if (!res.ok) return logout();
  const data = await res.json();
  showApp(data.user.email);
  await loadPhotos(true);
})();
