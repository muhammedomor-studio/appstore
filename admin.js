// Omor App Store — Admin Studio (GitHub Contents API + Releases + Low-KB Image Compressor)
const DEFAULT_REPO = 'muhammedomor-studio/appstore';
const DEFAULT_BRANCH = 'main';
const PKG_REGEX = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
const ROOT = document.getElementById('admin-root');
const TOKEN_KEY = 'omor_appstore_gh_token';
const DELETE_WAIT_SEC = 15;

const state = {
  token: '',
  repo: DEFAULT_REPO,
  branch: DEFAULT_BRANCH,
  user: null,
  store: null,
  storeSha: '',
  apps: [],
  appsSha: '',
  tab: 'apps', // 'apps' | 'edit' | 'settings'
  editingOriginalPkg: null, // null when creating new app
  draft: null,
  shotQuality: 0.60,
  shotMaxDim: 720,
  busy: false,
  uploadPct: -1,
  uploadMsg: '',
  releasesList: [],
  mediaStats: {}, // key -> { beforeKB, afterKB }
  deleteTarget: null,
  deleteSeconds: DELETE_WAIT_SEC,
};

let deleteTimer = null;

function detectBasePath() {
  const path = window.location.pathname;
  if (path === '/appstore' || path.startsWith('/appstore/')) return '/appstore';
  return '';
}

const BASE_PATH = detectBasePath();

function withBase(rel) {
  if (!rel) return '';
  if (/^https?:\/\//i.test(rel) || rel.startsWith('data:')) return rel;
  return `${BASE_PATH}/${rel.replace(/^\/+/, '')}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(msg) {
  document.getElementById('toast-msg')?.remove();
  const el = document.createElement('div');
  el.id = 'toast-msg';
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.remove(), 3000);
}

function normalizePkg(val) {
  return String(val || '').trim().toLowerCase();
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function decodeBase64Utf8(b64) {
  const clean = b64.replace(/\s/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(new Error('Failed to read compressed file'));
    reader.readAsDataURL(blob);
  });
}

function ghHeaders(extra = {}) {
  return {
    Authorization: `Bearer ${state.token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...extra,
  };
}

async function ghFetch(path, options = {}) {
  const url = path.startsWith('https://') ? path : `https://api.github.com${path}`;
  const res = await fetch(url, {
    ...options,
    headers: ghHeaders(options.headers || {}),
  });
  if (!res.ok) {
    let msg = `GitHub API error (${res.status})`;
    try {
      const body = await res.json();
      if (body?.message) msg = body.message;
    } catch {}
    throw new Error(msg);
  }
  if (res.status === 204) return null;
  return res.json();
}

async function getRepoFile(filePath) {
  const data = await ghFetch(
    `/repos/${state.repo}/contents/${filePath}?ref=${encodeURIComponent(state.branch)}`
  );
  return { sha: data.sha, text: decodeBase64Utf8(data.content || '') };
}

async function putRepoFile(filePath, base64Content, message, sha = '') {
  const body = {
    message,
    content: base64Content,
    branch: state.branch,
  };
  if (sha) body.sha = sha;
  return ghFetch(`/repos/${state.repo}/contents/${filePath}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function getExistingFileSha(filePath) {
  try {
    const data = await ghFetch(
      `/repos/${state.repo}/contents/${filePath}?ref=${encodeURIComponent(state.branch)}`
    );
    return data?.sha || '';
  } catch {
    return '';
  }
}

async function computeSha256(file) {
  const buf = await file.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// Client-side Canvas JPEG compressor (reliable WhatsApp & Facebook OG preview support)
function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode image file.'));
    };
    img.src = url;
  });
}

function canvasToJpegBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Compression failed'))),
      'image/jpeg',
      quality
    );
  });
}

async function compressImage(file, { maxWidth, maxHeight, quality = 0.62, coverCrop = false, targetMaxBytes = 0 }) {
  const img = await loadImageFromFile(file);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');

  if (coverCrop && maxWidth && maxHeight) {
    canvas.width = maxWidth;
    canvas.height = maxHeight;
    ctx.fillStyle = '#0A1628';
    ctx.fillRect(0, 0, maxWidth, maxHeight);
    const srcRatio = img.naturalWidth / img.naturalHeight;
    const dstRatio = maxWidth / maxHeight;
    let sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight;
    if (srcRatio > dstRatio) {
      sw = img.naturalHeight * dstRatio;
      sx = (img.naturalWidth - sw) / 2;
    } else {
      sh = img.naturalWidth / dstRatio;
      sy = (img.naturalHeight - sh) / 2;
    }
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, maxWidth, maxHeight);
  } else {
    let w = img.naturalWidth;
    let h = img.naturalHeight;
    const scale = Math.min(1, maxWidth / w, maxHeight / h);
    w = Math.max(1, Math.round(w * scale));
    h = Math.max(1, Math.round(h * scale));
    canvas.width = w;
    canvas.height = h;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
  }

  let q = quality;
  let blob = await canvasToJpegBlob(canvas, q);
  if (targetMaxBytes > 0) {
    while (blob.size > targetMaxBytes && q > 0.32) {
      q = Math.max(0.32, q - 0.08);
      blob = await canvasToJpegBlob(canvas, q);
    }
  }
  return {
    blob,
    beforeBytes: file.size,
    afterBytes: blob.size,
    width: canvas.width,
    height: canvas.height,
  };
}

function shareUrlFor(pkg) {
  const base = (state.store?.siteUrl || 'https://omor.is-a.dev/appstore').replace(/\/+$/, '');
  return `${base}/apk/${encodeURIComponent(pkg || 'com.example.app')}`;
}

function makeEmptyDraft() {
  return {
    packageName: '',
    title: '',
    shortDesc: '',
    fullDesc: '',
    developer: state.store?.ownerName || 'Muhammed Omor',
    developerUrl: state.store?.portfolioUrl || 'https://omor.is-a.dev',
    category: 'Productivity',
    featured: false,
    status: 'published',
    icon: '',
    ogImage: state.store?.defaultOgImage || 'assets/default-og.png',
    screenshots: [],
    version: '1.0.0',
    versionCode: 1,
    minAndroid: 'Android 8.0+',
    size: '',
    sha256: '',
    releaseTag: '',
    downloadUrl: '',
    changelog: '',
    updatedAt: todayIso(),
    releases: [],
  };
}

function validatePackageName(pkg, originalPkg) {
  const norm = normalizePkg(pkg);
  if (!norm) return 'Package name is required (e.g. com.example.myapp).';
  if (!PKG_REGEX.test(norm)) {
    return 'Invalid format. Use lowercase reverse-DNS like com.example.myapp';
  }
  const conflict = state.apps.find(
    (a) => normalizePkg(a.packageName) === norm && normalizePkg(a.packageName) !== normalizePkg(originalPkg)
  );
  if (conflict) {
    return `Package "${norm}" already exists (${conflict.title}). Only one app per package name is allowed.`;
  }
  return '';
}

function saveTokenStorage(token, remember) {
  sessionStorage.setItem(TOKEN_KEY, token);
  if (remember) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

function clearTokenStorage() {
  sessionStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(TOKEN_KEY);
}

function readStoredToken() {
  return sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY) || '';
}

async function connectWithToken(token, remember = false) {
  state.token = token.trim();
  const [user, repoInfo] = await Promise.all([
    ghFetch('/user'),
    ghFetch(`/repos/${state.repo}`),
  ]);
  if (repoInfo?.permissions && repoInfo.permissions.push === false) {
    throw new Error(`Token does not have write (push) permission to ${state.repo}.`);
  }
  state.user = user;
  state.branch = repoInfo?.default_branch || DEFAULT_BRANCH;
  saveTokenStorage(state.token, remember);
  await reloadCatalog();
}

async function reloadCatalog() {
  const [storeFile, appsFile] = await Promise.all([
    getRepoFile('data/store.json'),
    getRepoFile('data/apps.json'),
  ]);
  state.storeSha = storeFile.sha;
  state.store = JSON.parse(storeFile.text);
  state.appsSha = appsFile.sha;
  const parsed = JSON.parse(appsFile.text);
  state.apps = Array.isArray(parsed) ? parsed : [];
}

async function persistApps(commitMessage) {
  // Final duplicate safety guard before saving to GitHub
  const seen = new Set();
  for (const app of state.apps) {
    const pkg = normalizePkg(app.packageName);
    if (!PKG_REGEX.test(pkg)) throw new Error(`Invalid package name: ${pkg}`);
    if (seen.has(pkg)) throw new Error(`Duplicate package name blocked: ${pkg}`);
    seen.add(pkg);
    app.packageName = pkg;
  }
  const content = encodeBase64Utf8(JSON.stringify(state.apps, null, 2) + '\n');
  const res = await putRepoFile('data/apps.json', content, commitMessage, state.appsSha);
  state.appsSha = res?.content?.sha || state.appsSha;
}

async function persistStore(commitMessage) {
  const content = encodeBase64Utf8(JSON.stringify(state.store, null, 2) + '\n');
  const res = await putRepoFile('data/store.json', content, commitMessage, state.storeSha);
  state.storeSha = res?.content?.sha || state.storeSha;
}

async function loadExistingReleases() {
  const list = await ghFetch(`/repos/${state.repo}/releases?per_page=20`);
  state.releasesList = Array.isArray(list) ? list : [];
}

async function createOrGetRelease(tagName, releaseTitle, notes) {
  try {
    return await ghFetch(`/repos/${state.repo}/releases/tags/${encodeURIComponent(tagName)}`);
  } catch {
    return ghFetch(`/repos/${state.repo}/releases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tag_name: tagName,
        name: releaseTitle,
        body: notes || '',
        draft: false,
        prerelease: false,
      }),
    });
  }
}

function uploadReleaseAssetXhr(uploadUrlTemplate, file, onProgress) {
  return new Promise((resolve, reject) => {
    const base = uploadUrlTemplate.replace(/\{[^}]*\}/g, '');
    const url = `${base}?name=${encodeURIComponent(file.name)}`;
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    xhr.setRequestHeader('Authorization', `Bearer ${state.token}`);
    xhr.setRequestHeader('Accept', 'application/vnd.github+json');
    xhr.setRequestHeader('Content-Type', 'application/vnd.android.package-archive');
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) onProgress(Math.round((ev.loaded / ev.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText)); }
        catch { reject(new Error('Unexpected upload response.')); }
      } else {
        let msg = `APK upload failed (${xhr.status})`;
        try { msg = JSON.parse(xhr.responseText)?.message || msg; } catch {}
        reject(new Error(msg));
      }
    };
    xhr.onerror = () => reject(new Error('Network error while uploading APK.'));
    xhr.send(file);
  });
}

function startDelayedDelete(app) {
  clearInterval(deleteTimer);
  state.deleteTarget = app;
  state.deleteSeconds = DELETE_WAIT_SEC;
  renderDeleteModal();
  deleteTimer = setInterval(() => {
    state.deleteSeconds -= 1;
    if (state.deleteSeconds <= 0) {
      state.deleteSeconds = 0;
      clearInterval(deleteTimer);
    }
    updateDeleteModalButton();
  }, 1000);
}

function closeDeleteModal() {
  clearInterval(deleteTimer);
  state.deleteTarget = null;
  document.getElementById('delete-modal')?.remove();
}

function updateDeleteModalButton() {
  const btn = document.getElementById('confirm-delete-btn');
  if (!btn) return;
  if (state.deleteSeconds > 0) {
    btn.disabled = true;
    btn.textContent = `Wait ${state.deleteSeconds}s to confirm`;
  } else {
    btn.disabled = false;
    btn.textContent = 'Delete App Permanently';
  }
}

function renderDeleteModal() {
  document.getElementById('delete-modal')?.remove();
  const app = state.deleteTarget;
  if (!app) return;
  const el = document.createElement('div');
  el.id = 'delete-modal';
  el.className = 'modal-backdrop';
  el.innerHTML = `
    <div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="del-title">
      <h3 id="del-title">Delete "${escapeHtml(app.title)}"?</h3>
      <p>
        This will remove <code class="mono">${escapeHtml(app.packageName)}</code> from the App Store catalog.
        GitHub Release APK files remain preserved safely in Releases.
      </p>
      <div class="modal-actions">
        <button class="btn btn-outline" id="cancel-delete-btn" type="button">Cancel</button>
        <button class="btn btn-danger" id="confirm-delete-btn" type="button" disabled>Wait ${state.deleteSeconds}s to confirm</button>
      </div>
    </div>
  `;
  el.querySelector('#cancel-delete-btn').addEventListener('click', closeDeleteModal);
  el.querySelector('#confirm-delete-btn').addEventListener('click', async () => {
    if (state.deleteSeconds > 0) return;
    const pkg = normalizePkg(app.packageName);
    closeDeleteModal();
    try {
      state.apps = state.apps.filter((a) => normalizePkg(a.packageName) !== pkg);
      await persistApps(`Remove app ${pkg}`);
      showToast(`Deleted ${app.title}`);
      render();
    } catch (err) {
      showToast(`Delete failed: ${err.message}`);
    }
  });
  document.body.appendChild(el);
}

function renderLogin(errorMsg = '') {
  ROOT.innerHTML = `
    <section class="panel" style="max-width:540px;margin:32px auto">
      <h2>Sign in to App Store Admin</h2>
      <p class="panel-sub">
        Enter a GitHub Personal Access Token (Classic with <code class="mono">repo</code> scope) to manage apps, compressed screenshots, and APK releases in <code class="mono">${escapeHtml(state.repo)}</code>.
      </p>
      ${errorMsg ? `<div class="notice notice-error" style="margin-bottom:16px">${escapeHtml(errorMsg)}</div>` : ''}
      <form id="login-form">
        <div class="form-group" style="margin-bottom:14px">
          <label for="gh-repo">Repository</label>
          <input id="gh-repo" class="input mono" type="text" value="${escapeHtml(state.repo)}" required />
        </div>
        <div class="form-group" style="margin-bottom:14px">
          <label for="gh-token">GitHub Personal Access Token</label>
          <input id="gh-token" class="input mono" type="password" placeholder="ghp_..." required autocomplete="off" />
          <span class="form-hint">Never stored on any server — only sent directly to GitHub API from your browser.</span>
        </div>
        <label style="display:flex;align-items:center;gap:8px;font-size:0.86rem;color:var(--ink-secondary);margin-bottom:18px;cursor:pointer">
          <input id="gh-remember" type="checkbox" />
          Remember token in this browser
        </label>
        <button class="btn btn-primary" type="submit" id="login-submit" style="width:100%">Connect to GitHub</button>
      </form>
    </section>
  `;

  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const repo = document.getElementById('gh-repo').value.trim();
    const token = document.getElementById('gh-token').value.trim();
    const remember = document.getElementById('gh-remember').checked;
    const btn = document.getElementById('login-submit');
    btn.disabled = true;
    btn.textContent = 'Connecting...';
    state.repo = repo || DEFAULT_REPO;
    try {
      await connectWithToken(token, remember);
      showToast('Connected to App Store repo!');
      render();
    } catch (err) {
      renderLogin(err.message);
    }
  });
}

function renderTopToolbar() {
  return `
    <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:14px;margin-bottom:20px">
      <div>
        <h1 style="margin:0;font-size:1.55rem;color:var(--navy)">App Store Admin</h1>
        <div style="font-size:0.84rem;color:var(--ink-muted)">
          Signed in as <strong>${escapeHtml(state.user?.login || '')}</strong> · <code class="mono">${escapeHtml(state.repo)}</code>
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px">
        <button class="btn btn-outline btn-sm" id="btn-rebuild" type="button">Trigger Site Rebuild</button>
        <button class="btn btn-outline btn-sm" id="btn-reload" type="button">Refresh</button>
        <button class="btn btn-danger-outline btn-sm" id="btn-logout" type="button">Sign Out</button>
      </div>
    </div>
    <div class="admin-tabs">
      <button type="button" class="admin-tab ${state.tab === 'apps' ? 'active' : ''}" data-tab="apps">Apps (${state.apps.length})</button>
      <button type="button" class="admin-tab ${state.tab === 'edit' ? 'active' : ''}" data-tab="edit">${state.editingOriginalPkg ? 'Edit App' : 'Add New App'}</button>
      <button type="button" class="admin-tab ${state.tab === 'settings' ? 'active' : ''}" data-tab="settings">Store Settings</button>
    </div>
  `;
}

function renderAppsList() {
  return `
    ${renderTopToolbar()}
    <section class="panel">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px">
        <div>
          <h2 style="margin:0">Published &amp; Draft Apps</h2>
          <p class="panel-sub" style="margin:2px 0 0">Strictly one app per Android package name.</p>
        </div>
        <button class="btn btn-primary btn-sm" id="btn-new-app" type="button">+ Add New App</button>
      </div>
      ${state.apps.length === 0 ? `
        <div class="notice">No apps yet. Click "Add New App" to publish your first Android APK.</div>
      ` : state.apps.map((app) => {
        const url = shareUrlFor(app.packageName);
        return `
          <div class="admin-app-row">
            <img src="${escapeHtml(withBase(app.icon || 'assets/brand-mark.svg'))}" alt="${escapeHtml(app.title)}" />
            <div class="admin-app-meta">
              <div style="font-weight:700;color:var(--navy)">
                ${escapeHtml(app.title)}
                <span style="font-weight:500;font-size:0.8rem;color:var(--ink-muted)"> · v${escapeHtml(app.version || '1.0.0')} · ${escapeHtml(app.status === 'draft' ? 'Draft' : 'Published')}</span>
              </div>
              <div class="mono" style="color:var(--ink-muted);font-size:0.78rem">${escapeHtml(app.packageName)}</div>
              <div style="font-size:0.78rem;color:var(--ink-muted)">
                ${escapeHtml(app.category || '')} · ${escapeHtml(app.size || 'No APK')} · ${(app.screenshots || []).length} screenshots
              </div>
            </div>
            <div class="admin-app-actions">
              <button class="btn btn-outline btn-sm" type="button" data-copy-url="${escapeHtml(url)}">Copy Link</button>
              <button class="btn btn-outline btn-sm" type="button" data-edit-pkg="${escapeHtml(app.packageName)}">Edit</button>
              <button class="btn btn-danger-outline btn-sm" type="button" data-del-pkg="${escapeHtml(app.packageName)}">Delete</button>
            </div>
          </div>
        `;
      }).join('')}
    </section>
  `;
}

function renderEditor() {
  const d = state.draft || makeEmptyDraft();
  const isEditing = Boolean(state.editingOriginalPkg);
  const pkgError = d.packageName ? validatePackageName(d.packageName, state.editingOriginalPkg) : '';
  const liveShareUrl = shareUrlFor(d.packageName || 'com.example.app');
  const ogImgSrc = d.ogImage || state.store?.defaultOgImage || 'assets/default-og.png';
  const categories = (state.store?.categories || ['All', 'Productivity', 'Media', 'Tools', 'Utilities', 'Education', 'Islamic', 'Games'])
    .filter((c) => c !== 'All');
  const iconStat = state.mediaStats.icon;
  const ogStat = state.mediaStats.ogImage;

  return `
    ${renderTopToolbar()}
    <form id="app-editor-form">
      <section class="panel">
        <h2>${isEditing ? `Edit ${escapeHtml(d.title || d.packageName)}` : 'Add New Android App'}</h2>
        <p class="panel-sub">Each package name can only be registered once. Share URL will be <code class="mono">${escapeHtml(liveShareUrl)}</code></p>

        <div class="form-grid">
          <div class="form-group">
            <label for="f-pkg">Package Name (Unique) *</label>
            <input id="f-pkg" class="input mono" type="text" placeholder="com.example.myapp" value="${escapeHtml(d.packageName)}" ${isEditing ? 'readonly style="background:var(--surface-muted)"' : ''} required />
            <span class="form-hint" id="pkg-validation-msg" style="${pkgError ? 'color:var(--danger);font-weight:600' : ''}">
              ${pkgError || (isEditing ? 'Locked while editing to preserve shared links.' : 'Format: com.author.appname (lowercase only, unique).')}
            </span>
          </div>

          <div class="form-group">
            <label for="f-title">App Title *</label>
            <input id="f-title" class="input" type="text" placeholder="My Android App" value="${escapeHtml(d.title)}" required />
          </div>

          <div class="form-group">
            <label for="f-dev">Developer Name</label>
            <input id="f-dev" class="input" type="text" value="${escapeHtml(d.developer)}" />
          </div>

          <div class="form-group">
            <label for="f-cat">Category</label>
            <select id="f-cat" class="select">
              ${categories.map((c) => `<option value="${escapeHtml(c)}" ${d.category === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
            </select>
          </div>

          <div class="form-group full">
            <label for="f-short">Short Description (used in WhatsApp / Facebook preview) *</label>
            <input id="f-short" class="input" type="text" maxlength="160" placeholder="One concise sentence explaining what the app does." value="${escapeHtml(d.shortDesc)}" required />
          </div>

          <div class="form-group full">
            <label for="f-full">Full Description</label>
            <textarea id="f-full" class="textarea" placeholder="Detailed features, privacy highlights, offline support...">${escapeHtml(d.fullDesc)}</textarea>
          </div>

          <div class="form-group">
            <label for="f-status">Visibility</label>
            <select id="f-status" class="select">
              <option value="published" ${d.status !== 'draft' ? 'selected' : ''}>Published (Visible &amp; OG page built)</option>
              <option value="draft" ${d.status === 'draft' ? 'selected' : ''}>Draft (Hidden)</option>
            </select>
          </div>

          <div class="form-group" style="justify-content:center">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-top:18px">
              <input id="f-featured" type="checkbox" ${d.featured ? 'checked' : ''} />
              Feature this app at the top of the store
            </label>
          </div>
        </div>
      </section>

      <section class="panel">
        <h2>Compressed Media (Low-KB &amp; WhatsApp / Facebook Ready)</h2>
        <p class="panel-sub">Images are automatically resized and compressed in your browser as compact JPEG before uploading to GitHub — zero server needed.</p>

        <div class="form-grid">
          <div class="form-group">
            <label>App Icon (256×256 JPEG, ~10–25 KB)</label>
            <div class="media-preview-row">
              <img id="prev-icon" src="${escapeHtml(withBase(d.icon || 'assets/brand-mark.svg'))}" alt="Icon preview" style="width:64px;height:64px;border-radius:14px;object-fit:cover;border:1px solid var(--border)" />
              <div style="flex:1;min-width:180px">
                <input id="file-icon" type="file" accept="image/*" class="input" />
                <div class="form-hint" id="stat-icon">
                  ${iconStat ? `Compressed: ${formatBytes(iconStat.beforeBytes)} → <strong>${formatBytes(iconStat.afterBytes)}</strong>` : 'Pick PNG/JPG/WebP to auto-compress & upload.'}
                </div>
              </div>
            </div>
          </div>

          <div class="form-group">
            <label>Share Preview Banner (1200×630 JPEG, target &le; 120 KB)</label>
            <div class="media-preview-row">
              <input id="file-og" type="file" accept="image/*" class="input" />
              <div class="form-hint" id="stat-og">
                ${ogStat ? `Compressed: ${formatBytes(ogStat.beforeBytes)} → <strong>${formatBytes(ogStat.afterBytes)}</strong>` : 'Shown in WhatsApp & Facebook link cards (JPEG for best compatibility).'}
              </div>
            </div>
          </div>

          <div class="form-group full">
            <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px">
              <label for="file-shots" style="margin:0">Screenshots (Auto Low-KB JPEG)</label>
              <div style="display:flex;align-items:center;gap:10px;font-size:0.8rem;color:var(--ink-muted)">
                <label for="shot-quality" style="font-weight:500">Quality: <strong id="shot-q-lbl">${Math.round(state.shotQuality * 100)}%</strong></label>
                <input id="shot-quality" type="range" min="0.40" max="0.80" step="0.05" value="${state.shotQuality}" />
                <select id="shot-max" class="select" style="width:auto;padding:4px 8px;font-size:0.8rem">
                  <option value="640" ${state.shotMaxDim === 640 ? 'selected' : ''}>640px (Ultra small)</option>
                  <option value="720" ${state.shotMaxDim === 720 ? 'selected' : ''}>720px (Recommended)</option>
                  <option value="900" ${state.shotMaxDim === 900 ? 'selected' : ''}>900px (Sharper)</option>
                </select>
              </div>
            </div>
            <input id="file-shots" type="file" accept="image/*" multiple class="input" style="margin-top:6px" />
            <span class="form-hint">You can select multiple screenshots at once. Enter a valid unique package name first so files organize cleanly.</span>

            ${(d.screenshots || []).length > 0 ? `
              <div class="shot-admin-grid">
                ${d.screenshots.map((src, idx) => `
                  <div class="shot-admin-item">
                    <img src="${escapeHtml(withBase(src))}" alt="Screenshot ${idx + 1}" />
                    <div class="shot-admin-foot">
                      <span>#${idx + 1}</span>
                      <div style="display:flex;gap:4px">
                        ${idx > 0 ? `<button type="button" class="btn btn-outline btn-sm" style="min-height:26px;padding:0 6px" data-shot-move="${idx}:-1">‹</button>` : ''}
                        <button type="button" class="btn btn-danger-outline btn-sm" style="min-height:26px;padding:0 6px" data-shot-del="${idx}">×</button>
                      </div>
                    </div>
                  </div>
                `).join('')}
              </div>
            ` : ''}
          </div>
        </div>

        <div style="margin-top:20px;padding-top:18px;border-top:1px solid var(--border)">
          <div style="font-size:0.84rem;font-weight:600;color:var(--navy);margin-bottom:10px">Live WhatsApp &amp; Facebook Link Preview</div>
          <div class="og-preview">
            <img class="og-preview-img" id="og-prev-img" src="${escapeHtml(withBase(ogImgSrc))}" alt="OG preview" />
            <div class="og-preview-body">
              <p class="og-preview-domain">omor.is-a.dev</p>
              <p class="og-preview-title" id="og-prev-title">${escapeHtml(d.title || 'App Title')} APK v${escapeHtml(d.version || '1.0.0')}</p>
              <p class="og-preview-desc" id="og-prev-desc">${escapeHtml(d.shortDesc || 'Short description appears here when shared on WhatsApp or Facebook.')}</p>
            </div>
          </div>
        </div>
      </section>

      <section class="panel">
        <h2>APK Release &amp; Version Details</h2>
        <p class="panel-sub">Upload your APK directly to GitHub Releases (size &amp; SHA-256 auto-calculated), or paste an existing Release download URL.</p>

        <div class="form-grid">
          <div class="form-group">
            <label for="f-ver">Version *</label>
            <input id="f-ver" class="input mono" type="text" value="${escapeHtml(d.version || '1.0.0')}" required />
          </div>
          <div class="form-group">
            <label for="f-min">Minimum Android</label>
            <input id="f-min" class="input" type="text" value="${escapeHtml(d.minAndroid || 'Android 8.0+')}" />
          </div>
          <div class="form-group">
            <label for="f-tag">GitHub Release Tag</label>
            <input id="f-tag" class="input mono" type="text" placeholder="auto: <package>-v<version>" value="${escapeHtml(d.releaseTag)}" />
          </div>
          <div class="form-group">
            <label for="f-size">APK File Size</label>
            <input id="f-size" class="input" type="text" placeholder="e.g. 12.4 MB" value="${escapeHtml(d.size)}" />
          </div>
          <div class="form-group full">
            <label for="f-apk-file">Upload .APK to GitHub Releases</label>
            <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center">
              <input id="f-apk-file" type="file" accept=".apk,application/vnd.android.package-archive" class="input" style="flex:1;min-width:220px" />
              <button class="btn btn-navy btn-sm" id="btn-upload-apk" type="button">Upload APK to Release</button>
              <button class="btn btn-outline btn-sm" id="btn-load-releases" type="button">Pick Existing Release</button>
            </div>
            ${state.uploadPct >= 0 ? `
              <div class="progress-track"><div class="progress-fill" style="width:${state.uploadPct}%"></div></div>
              <span class="form-hint">${escapeHtml(state.uploadMsg)} (${state.uploadPct}%)</span>
            ` : ''}
          </div>
          ${state.releasesList.length > 0 ? `
            <div class="form-group full">
              <label for="f-pick-rel">Existing Release Assets</label>
              <select id="f-pick-rel" class="select mono">
                <option value="">— Select an existing APK asset —</option>
                ${state.releasesList.flatMap((rel) =>
                  (rel.assets || [])
                    .filter((a) => /\.apk$/i.test(a.name))
                    .map((a) => `<option value="${escapeHtml(JSON.stringify({ tag: rel.tag_name, url: a.browser_download_url, size: formatBytes(a.size) }))}">${escapeHtml(rel.tag_name)} — ${escapeHtml(a.name)} (${formatBytes(a.size)})</option>`)
                ).join('')}
              </select>
            </div>
          ` : ''}
          <div class="form-group full">
            <label for="f-dl">Direct APK Download URL</label>
            <input id="f-dl" class="input mono" type="url" placeholder="https://github.com/muhammedomor-studio/appstore/releases/download/..." value="${escapeHtml(d.downloadUrl)}" />
          </div>
          <div class="form-group full">
            <label for="f-sha">SHA-256 Checksum (optional)</label>
            <input id="f-sha" class="input mono" type="text" placeholder="Auto-filled when uploading APK" value="${escapeHtml(d.sha256)}" />
          </div>
          <div class="form-group full">
            <label for="f-log">What's New / Changelog</label>
            <textarea id="f-log" class="textarea" style="min-height:80px" placeholder="Bug fixes, new features, performance improvements...">${escapeHtml(d.changelog)}</textarea>
          </div>
        </div>
      </section>

      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:12px">
        <button class="btn btn-outline" type="button" id="btn-cancel-edit">Cancel</button>
        <div style="display:flex;gap:10px">
          ${isEditing ? `<a class="btn btn-outline" href="${escapeHtml(liveShareUrl)}" target="_blank" rel="noopener">Open Live Page</a>` : ''}
          <button class="btn btn-primary" type="submit" id="btn-save-app">${isEditing ? 'Save Changes' : 'Publish App'}</button>
        </div>
      </div>
    </form>
  `;
}

function renderSettings() {
  const s = state.store;
  return `
    ${renderTopToolbar()}
    <form id="settings-form" class="panel">
      <h2>Store Settings</h2>
      <p class="panel-sub">Update store title, WhatsApp submission number, and categories in <code class="mono">data/store.json</code>.</p>
      <div class="form-grid">
        <div class="form-group">
          <label for="s-name">Store Name</label>
          <input id="s-name" class="input" type="text" value="${escapeHtml(s.name)}" required />
        </div>
        <div class="form-group">
          <label for="s-wa">WhatsApp Number (with country code)</label>
          <input id="s-wa" class="input mono" type="text" value="${escapeHtml(s.whatsapp)}" required />
        </div>
        <div class="form-group full">
          <label for="s-tagline">Tagline</label>
          <input id="s-tagline" class="input" type="text" value="${escapeHtml(s.tagline)}" />
        </div>
        <div class="form-group full">
          <label for="s-desc">Meta Description (SEO &amp; Share Preview)</label>
          <textarea id="s-desc" class="textarea" style="min-height:80px">${escapeHtml(s.description)}</textarea>
        </div>
        <div class="form-group full">
          <label for="s-cats">Categories (comma-separated)</label>
          <input id="s-cats" class="input" type="text" value="${escapeHtml((s.categories || []).join(', '))}" />
        </div>
        <div class="form-group full">
          <label for="s-wamsg">Default WhatsApp App-Submission Message</label>
          <input id="s-wamsg" class="input" type="text" value="${escapeHtml(s.whatsappSubmissionText || '')}" />
        </div>
      </div>
      <div style="margin-top:20px;display:flex;justify-content:flex-end">
        <button class="btn btn-primary" type="submit" id="btn-save-settings">Save Store Settings</button>
      </div>
    </form>
  `;
}

function bindCommonToolbarEvents() {
  ROOT.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.tab;
      if (next === 'edit' && !state.draft) {
        state.editingOriginalPkg = null;
        state.draft = makeEmptyDraft();
        state.mediaStats = {};
      }
      state.tab = next;
      render();
    });
  });

  document.getElementById('btn-logout')?.addEventListener('click', () => {
    clearTokenStorage();
    state.token = '';
    state.user = null;
    renderLogin();
  });

  document.getElementById('btn-reload')?.addEventListener('click', async () => {
    try {
      await reloadCatalog();
      showToast('Catalog refreshed from GitHub.');
      render();
    } catch (err) {
      showToast(`Refresh failed: ${err.message}`);
    }
  });

  document.getElementById('btn-rebuild')?.addEventListener('click', async () => {
    try {
      await ghFetch(`/repos/${state.repo}/actions/workflows/deploy.yml/dispatches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref: state.branch }),
      });
      showToast('Site rebuild triggered! Live pages update in ~30–60s.');
    } catch (err) {
      showToast(`Could not trigger rebuild: ${err.message}`);
    }
  });
}

function syncDraftFromInputs() {
  if (!state.draft) return;
  const g = (id) => document.getElementById(id);
  if (g('f-pkg') && !state.editingOriginalPkg) state.draft.packageName = normalizePkg(g('f-pkg').value);
  if (g('f-title')) state.draft.title = g('f-title').value;
  if (g('f-dev')) state.draft.developer = g('f-dev').value;
  if (g('f-cat')) state.draft.category = g('f-cat').value;
  if (g('f-short')) state.draft.shortDesc = g('f-short').value;
  if (g('f-full')) state.draft.fullDesc = g('f-full').value;
  if (g('f-status')) state.draft.status = g('f-status').value;
  if (g('f-featured')) state.draft.featured = g('f-featured').checked;
  if (g('f-ver')) state.draft.version = g('f-ver').value.trim();
  if (g('f-min')) state.draft.minAndroid = g('f-min').value.trim();
  if (g('f-tag')) state.draft.releaseTag = g('f-tag').value.trim();
  if (g('f-size')) state.draft.size = g('f-size').value.trim();
  if (g('f-dl')) state.draft.downloadUrl = g('f-dl').value.trim();
  if (g('f-sha')) state.draft.sha256 = g('f-sha').value.trim();
  if (g('f-log')) state.draft.changelog = g('f-log').value;
}

function ensureValidPkgForUpload() {
  syncDraftFromInputs();
  const err = validatePackageName(state.draft.packageName, state.editingOriginalPkg);
  if (err) {
    showToast(err);
    document.getElementById('f-pkg')?.focus();
    return false;
  }
  return true;
}

function bindEditorEvents() {
  const liveUpdateOg = () => {
    const t = document.getElementById('og-prev-title');
    const d = document.getElementById('og-prev-desc');
    const titleVal = document.getElementById('f-title')?.value || 'App Title';
    const verVal = document.getElementById('f-ver')?.value || '1.0.0';
    const shortVal = document.getElementById('f-short')?.value || 'Short description appears here when shared on WhatsApp or Facebook.';
    if (t) t.textContent = `${titleVal} APK v${verVal}`;
    if (d) d.textContent = shortVal;
  };

  document.getElementById('f-title')?.addEventListener('input', liveUpdateOg);
  document.getElementById('f-ver')?.addEventListener('input', liveUpdateOg);
  document.getElementById('f-short')?.addEventListener('input', liveUpdateOg);

  document.getElementById('f-pkg')?.addEventListener('input', (e) => {
    const err = validatePackageName(e.target.value, state.editingOriginalPkg);
    const msg = document.getElementById('pkg-validation-msg');
    if (msg) {
      msg.textContent = err || 'Looks good — unique package name.';
      msg.style.color = err ? 'var(--danger)' : 'var(--accent)';
      msg.style.fontWeight = '600';
    }
  });

  document.getElementById('shot-quality')?.addEventListener('input', (e) => {
    state.shotQuality = Number(e.target.value);
    const lbl = document.getElementById('shot-q-lbl');
    if (lbl) lbl.textContent = `${Math.round(state.shotQuality * 100)}%`;
  });

  document.getElementById('shot-max')?.addEventListener('change', (e) => {
    state.shotMaxDim = Number(e.target.value);
  });

  // Icon upload + low-KB compression
  document.getElementById('file-icon')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file || !ensureValidPkgForUpload()) { e.target.value = ''; return; }
    try {
      showToast('Compressing & uploading icon...');
      const res = await compressImage(file, {
        maxWidth: 256,
        maxHeight: 256,
        quality: 0.78,
        coverCrop: true,
        targetMaxBytes: 35 * 1024,
      });
      const b64 = await blobToBase64(res.blob);
      const path = `assets/apps/${state.draft.packageName}/icon-${Date.now()}.jpg`;
      await putRepoFile(path, b64, `Upload icon for ${state.draft.packageName}`);
      state.draft.icon = path;
      state.mediaStats.icon = res;
      showToast(`Icon uploaded (${formatBytes(res.beforeBytes)} → ${formatBytes(res.afterBytes)})`);
      render();
    } catch (err) {
      showToast(`Icon upload failed: ${err.message}`);
    }
  });

  // OG preview banner upload (1200x630 JPEG for WhatsApp & Facebook)
  document.getElementById('file-og')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file || !ensureValidPkgForUpload()) { e.target.value = ''; return; }
    try {
      showToast('Compressing OG banner (1200×630)...');
      const res = await compressImage(file, {
        maxWidth: 1200,
        maxHeight: 630,
        quality: 0.72,
        coverCrop: true,
        targetMaxBytes: 120 * 1024,
      });
      const b64 = await blobToBase64(res.blob);
      const path = `assets/apps/${state.draft.packageName}/og-${Date.now()}.jpg`;
      await putRepoFile(path, b64, `Upload OG banner for ${state.draft.packageName}`);
      state.draft.ogImage = path;
      state.mediaStats.ogImage = res;
      showToast(`OG banner uploaded (${formatBytes(res.beforeBytes)} → ${formatBytes(res.afterBytes)})`);
      render();
    } catch (err) {
      showToast(`OG upload failed: ${err.message}`);
    }
  });

  // Multiple screenshots upload + ultra-low-KB compression
  document.getElementById('file-shots')?.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length || !ensureValidPkgForUpload()) { e.target.value = ''; return; }
    try {
      let totalBefore = 0;
      let totalAfter = 0;
      for (let i = 0; i < files.length; i++) {
        showToast(`Compressing screenshot ${i + 1}/${files.length}...`);
        const res = await compressImage(files[i], {
          maxWidth: state.shotMaxDim,
          maxHeight: Math.round(state.shotMaxDim * 1.9),
          quality: state.shotQuality,
          targetMaxBytes: 70 * 1024,
        });
        totalBefore += res.beforeBytes;
        totalAfter += res.afterBytes;
        const b64 = await blobToBase64(res.blob);
        const path = `assets/apps/${state.draft.packageName}/shot-${Date.now()}-${i + 1}.jpg`;
        await putRepoFile(path, b64, `Upload screenshot for ${state.draft.packageName}`);
        state.draft.screenshots = [...(state.draft.screenshots || []), path];
      }
      showToast(`Uploaded ${files.length} screenshot(s): ${formatBytes(totalBefore)} → ${formatBytes(totalAfter)}`);
      render();
    } catch (err) {
      showToast(`Screenshot upload failed: ${err.message}`);
    }
  });

  ROOT.querySelectorAll('[data-shot-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncDraftFromInputs();
      const idx = Number(btn.dataset.shotDel);
      state.draft.screenshots.splice(idx, 1);
      render();
    });
  });

  ROOT.querySelectorAll('[data-shot-move]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncDraftFromInputs();
      const [idxStr, dirStr] = btn.dataset.shotMove.split(':');
      const idx = Number(idxStr);
      const next = idx + Number(dirStr);
      const list = state.draft.screenshots;
      if (next >= 0 && next < list.length) {
        [list[idx], list[next]] = [list[next], list[idx]];
        render();
      }
    });
  });

  // Upload APK to GitHub Releases
  document.getElementById('btn-upload-apk')?.addEventListener('click', async () => {
    const file = document.getElementById('f-apk-file')?.files?.[0];
    if (!file) { showToast('Choose an .apk file first.'); return; }
    if (!ensureValidPkgForUpload()) return;
    if (!state.draft.version) { showToast('Enter a version number (e.g. 1.0.0).'); return; }

    try {
      state.uploadPct = 2;
      state.uploadMsg = 'Calculating SHA-256 checksum...';
      render();

      const sha = await computeSha256(file);
      const sizeStr = formatBytes(file.size);
      const tag = state.draft.releaseTag || `${state.draft.packageName}-v${state.draft.version}`;

      state.uploadPct = 8;
      state.uploadMsg = `Preparing release ${tag}...`;
      render();

      const release = await createOrGetRelease(
        tag,
        `${state.draft.title || state.draft.packageName} v${state.draft.version}`,
        state.draft.changelog || `APK release for ${state.draft.packageName}`
      );

      state.uploadMsg = `Uploading ${file.name}...`;
      const asset = await uploadReleaseAssetXhr(release.upload_url, file, (pct) => {
        state.uploadPct = Math.max(10, pct);
        const fill = document.querySelector('.progress-fill');
        if (fill) fill.style.width = `${state.uploadPct}%`;
      });

      state.draft.releaseTag = tag;
      state.draft.downloadUrl = asset.browser_download_url;
      state.draft.size = sizeStr;
      state.draft.sha256 = sha;
      state.draft.updatedAt = todayIso();

      const relEntry = {
        version: state.draft.version,
        tag,
        date: todayIso(),
        size: sizeStr,
        sha256: sha,
        downloadUrl: asset.browser_download_url,
      };
      const existingRels = Array.isArray(state.draft.releases) ? state.draft.releases : [];
      state.draft.releases = [relEntry, ...existingRels.filter((r) => r.version !== relEntry.version)];

      state.uploadPct = -1;
      state.uploadMsg = '';
      showToast('APK uploaded to GitHub Releases! Click Save/Publish to update catalog.');
      render();
    } catch (err) {
      state.uploadPct = -1;
      state.uploadMsg = '';
      showToast(`APK upload failed: ${err.message}`);
      render();
    }
  });

  document.getElementById('btn-load-releases')?.addEventListener('click', async () => {
    try {
      syncDraftFromInputs();
      await loadExistingReleases();
      showToast(`Loaded ${state.releasesList.length} release(s).`);
      render();
    } catch (err) {
      showToast(`Failed to load releases: ${err.message}`);
    }
  });

  document.getElementById('f-pick-rel')?.addEventListener('change', (e) => {
    if (!e.target.value) return;
    syncDraftFromInputs();
    const picked = JSON.parse(e.target.value);
    state.draft.releaseTag = picked.tag;
    state.draft.downloadUrl = picked.url;
    state.draft.size = picked.size;
    state.draft.updatedAt = todayIso();
    showToast('Selected existing release APK.');
    render();
  });

  document.getElementById('btn-cancel-edit')?.addEventListener('click', () => {
    state.tab = 'apps';
    state.draft = null;
    state.editingOriginalPkg = null;
    render();
  });

  document.getElementById('app-editor-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    syncDraftFromInputs();
    const pkgErr = validatePackageName(state.draft.packageName, state.editingOriginalPkg);
    if (pkgErr) {
      showToast(pkgErr);
      return;
    }

    const saveBtn = document.getElementById('btn-save-app');
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving...'; }

    try {
      const appObj = {
        ...state.draft,
        packageName: normalizePkg(state.draft.packageName),
        updatedAt: todayIso(),
        releases: Array.isArray(state.draft.releases) ? [...state.draft.releases] : [],
      };

      // Keep release history synced if manual download URL provided
      if (appObj.downloadUrl && !appObj.releases.some((r) => r.downloadUrl === appObj.downloadUrl)) {
        appObj.releases.unshift({
          version: appObj.version,
          tag: appObj.releaseTag || '',
          date: appObj.updatedAt,
          size: appObj.size || 'APK',
          sha256: appObj.sha256 || '',
          downloadUrl: appObj.downloadUrl,
        });
      }

      if (appObj.featured) {
        state.apps.forEach((a) => {
          if (normalizePkg(a.packageName) !== appObj.packageName) a.featured = false;
        });
      }

      if (state.editingOriginalPkg) {
        const idx = state.apps.findIndex((a) => normalizePkg(a.packageName) === normalizePkg(state.editingOriginalPkg));
        if (idx >= 0) state.apps[idx] = appObj;
        else state.apps.unshift(appObj);
      } else {
        state.apps.unshift(appObj);
      }

      await persistApps(`${state.editingOriginalPkg ? 'Update' : 'Add'} app ${appObj.packageName} v${appObj.version}`);
      showToast('Saved! GitHub Pages is rebuilding the share preview page.');
      state.tab = 'apps';
      state.draft = null;
      state.editingOriginalPkg = null;
      state.mediaStats = {};
      render();
    } catch (err) {
      showToast(`Save failed: ${err.message}`);
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save Changes'; }
    }
  });
}

function render() {
  if (!state.user || !state.store) {
    renderLogin();
    return;
  }

  if (state.tab === 'edit') {
    ROOT.innerHTML = renderEditor();
    bindCommonToolbarEvents();
    bindEditorEvents();
    return;
  }

  if (state.tab === 'settings') {
    ROOT.innerHTML = renderSettings();
    bindCommonToolbarEvents();
    document.getElementById('settings-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('btn-save-settings');
      btn.disabled = true;
      btn.textContent = 'Saving...';
      try {
        state.store.name = document.getElementById('s-name').value.trim();
        state.store.whatsapp = document.getElementById('s-wa').value.replace(/\D/g, '');
        state.store.tagline = document.getElementById('s-tagline').value.trim();
        state.store.description = document.getElementById('s-desc').value.trim();
        state.store.categories = document.getElementById('s-cats').value
          .split(',')
          .map((c) => c.trim())
          .filter(Boolean);
        state.store.whatsappSubmissionText = document.getElementById('s-wamsg').value.trim();
        await persistStore('Update store settings');
        showToast('Store settings saved!');
      } catch (err) {
        showToast(`Failed: ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Save Store Settings';
      }
    });
    return;
  }

  ROOT.innerHTML = renderAppsList();
  bindCommonToolbarEvents();

  document.getElementById('btn-new-app')?.addEventListener('click', () => {
    state.editingOriginalPkg = null;
    state.draft = makeEmptyDraft();
    state.mediaStats = {};
    state.tab = 'edit';
    render();
  });

  ROOT.querySelectorAll('[data-edit-pkg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = state.apps.find((a) => normalizePkg(a.packageName) === normalizePkg(btn.dataset.editPkg));
      if (!target) return;
      state.editingOriginalPkg = target.packageName;
      state.draft = JSON.parse(JSON.stringify(target));
      state.mediaStats = {};
      state.tab = 'edit';
      render();
    });
  });

  ROOT.querySelectorAll('[data-del-pkg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = state.apps.find((a) => normalizePkg(a.packageName) === normalizePkg(btn.dataset.delPkg));
      if (target) startDelayedDelete(target);
    });
  });

  ROOT.querySelectorAll('[data-copy-url]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copyUrl);
        showToast('Share link copied!');
      } catch {
        showToast(btn.dataset.copyUrl);
      }
    });
  });
}

async function init() {
  const saved = readStoredToken();
  if (!saved) {
    renderLogin();
    return;
  }
  try {
    await connectWithToken(saved, Boolean(localStorage.getItem(TOKEN_KEY)));
    render();
  } catch (err) {
    clearTokenStorage();
    renderLogin(`Saved session expired: ${err.message}`);
  }
}

init();
