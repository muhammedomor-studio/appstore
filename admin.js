// App Store (MiniAppStoreBD) — Admin Studio (GitHub Releases + Firebase Approval Queue + Low-KB Image Compressor)
import {
  watchAuth,
  signInWithGoogle,
  logOut as fbLogOut,
  isVerifiedAdminEmail,
  fetchAllSubmissionsForAdmin,
  fetchSubmissionMedia,
  updateSubmissionStatusByAdmin,
  fetchDeveloperProfile,
} from './firebase-client.js';

const DEFAULT_REPO = 'muhammedomor-studio/appstore';
const DEFAULT_BRANCH = 'main';
const PKG_REGEX = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
const ROOT = document.getElementById('admin-root');
const TOKEN_KEY = 'miniappstorebd_gh_token';
const DELETE_WAIT_SEC = 15;
const BASE_PATH = window.location.pathname.startsWith('/appstore') ? '/appstore' : '';

const state = {
  token: '',
  repo: DEFAULT_REPO,
  branch: DEFAULT_BRANCH,
  user: null,
  fbUser: null,
  store: null,
  storeSha: '',
  apps: [],
  appsSha: '',
  submissions: [],
  subMediaCache: {}, // submissionId -> media[]
  subDevContactCache: {}, // uid -> privateProfile
  tab: 'apps', // 'apps' | 'queue' | 'edit' | 'settings'
  editingOriginalPkg: null,
  draft: null,
  shotQuality: 0.60,
  shotMaxDim: 720,
  uploadPct: -1,
  uploadMsg: '',
  releasesList: [],
  mediaStats: {},
  deleteTarget: null,
  deleteSeconds: DELETE_WAIT_SEC,
};

let deleteTimer = null;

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
  showToast._t = setTimeout(() => el.remove(), 3200);
}

function normalizePkg(val) { return String(val || '').trim().toLowerCase(); }
function todayIso() { return new Date().toISOString().slice(0, 10); }

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function decodeBase64Utf8(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result || '');
      const i = s.indexOf(',');
      resolve(i >= 0 ? s.slice(i + 1) : s);
    };
    r.onerror = () => reject(new Error('Failed to read blob'));
    r.readAsDataURL(blob);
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
  const res = await fetch(url, { ...options, headers: ghHeaders(options.headers || {}) });
  if (!res.ok) {
    let msg = `GitHub API error (${res.status})`;
    try { msg = (await res.json())?.message || msg; } catch {}
    throw new Error(msg);
  }
  return res.status === 204 ? null : res.json();
}

async function getRepoFile(filePath) {
  const data = await ghFetch(`/repos/${state.repo}/contents/${filePath}?ref=${encodeURIComponent(state.branch)}`);
  return { sha: data.sha, text: decodeBase64Utf8(data.content || '') };
}

async function putRepoFile(filePath, base64Content, message, sha = '') {
  const body = { message, content: base64Content, branch: state.branch };
  if (sha) body.sha = sha;
  return ghFetch(`/repos/${state.repo}/contents/${filePath}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function computeSha256(file) {
  const buf = await file.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not decode image')); };
    img.src = url;
  });
}

function canvasToJpegBlob(canvas, q) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Compression failed'))), 'image/jpeg', q);
  });
}

async function compressImage(file, { maxWidth, maxHeight, quality = 0.62, coverCrop = false, targetMaxBytes = 0 }) {
  const img = await loadImage(file);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (coverCrop && maxWidth && maxHeight) {
    canvas.width = maxWidth;
    canvas.height = maxHeight;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, maxWidth, maxHeight);
    const sr = img.naturalWidth / img.naturalHeight;
    const dr = maxWidth / maxHeight;
    let sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight;
    if (sr > dr) { sw = img.naturalHeight * dr; sx = (img.naturalWidth - sw) / 2; }
    else { sh = img.naturalWidth / dr; sy = (img.naturalHeight - sh) / 2; }
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, maxWidth, maxHeight);
  } else {
    const scale = Math.min(1, maxWidth / img.naturalWidth, maxHeight / img.naturalHeight);
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  }
  let q = quality;
  let blob = await canvasToJpegBlob(canvas, q);
  while (targetMaxBytes > 0 && blob.size > targetMaxBytes && q > 0.32) {
    q = Math.max(0.32, q - 0.08);
    blob = await canvasToJpegBlob(canvas, q);
  }
  return { blob, beforeBytes: file.size, afterBytes: blob.size };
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
    developer: state.store?.accountName || 'MiniAppStoreBD',
    developerUrl: state.store?.portfolioUrl || 'https://omor.is-a.dev',
    category: 'Productivity',
    featured: false,
    status: 'published',
    icon: '',
    ogImage: state.store?.defaultOgImage || 'assets/default-og.jpg',
    screenshots: [],
    version: '1.0.0',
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
  if (!PKG_REGEX.test(norm)) return 'Use lowercase reverse-DNS format like com.example.myapp';
  const conflict = state.apps.find((a) => normalizePkg(a.packageName) === norm && normalizePkg(a.packageName) !== normalizePkg(originalPkg));
  if (conflict) return `Package "${norm}" already exists (${conflict.title}). Only one app per package name is allowed.`;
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
  const [user, repoInfo] = await Promise.all([ghFetch('/user'), ghFetch(`/repos/${state.repo}`)]);
  if (repoInfo?.permissions && repoInfo.permissions.push === false) {
    throw new Error(`Token lacks push permission on ${state.repo}.`);
  }
  state.user = user;
  state.branch = repoInfo?.default_branch || DEFAULT_BRANCH;
  saveTokenStorage(state.token, remember);
  await reloadCatalog();
}

async function reloadCatalog() {
  const [storeFile, appsFile] = await Promise.all([getRepoFile('data/store.json'), getRepoFile('data/apps.json')]);
  state.storeSha = storeFile.sha;
  state.store = JSON.parse(storeFile.text);
  state.appsSha = appsFile.sha;
  const parsed = JSON.parse(appsFile.text);
  state.apps = Array.isArray(parsed) ? parsed : [];
}

async function persistApps(commitMessage) {
  const seen = new Set();
  for (const app of state.apps) {
    const pkg = normalizePkg(app.packageName);
    if (!PKG_REGEX.test(pkg)) throw new Error(`Invalid package name: ${pkg}`);
    if (seen.has(pkg)) throw new Error(`Duplicate package name blocked: ${pkg}`);
    seen.add(pkg);
    app.packageName = pkg;
  }
  const res = await putRepoFile('data/apps.json', encodeBase64Utf8(JSON.stringify(state.apps, null, 2) + '\n'), commitMessage, state.appsSha);
  state.appsSha = res?.content?.sha || state.appsSha;
}

async function persistStore(commitMessage) {
  const res = await putRepoFile('data/store.json', encodeBase64Utf8(JSON.stringify(state.store, null, 2) + '\n'), commitMessage, state.storeSha);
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
      body: JSON.stringify({ tag_name: tagName, name: releaseTitle, body: notes || '', draft: false, prerelease: false }),
    });
  }
}

function uploadReleaseAssetXhr(uploadUrlTemplate, file, onProgress) {
  return new Promise((resolve, reject) => {
    const url = `${uploadUrlTemplate.replace(/\{[^}]*\}/g, '')}?name=${encodeURIComponent(file.name)}`;
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    xhr.setRequestHeader('Authorization', `Bearer ${state.token}`);
    xhr.setRequestHeader('Accept', 'application/vnd.github+json');
    xhr.setRequestHeader('Content-Type', 'application/vnd.android.package-archive');
    xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) onProgress(Math.round((ev.loaded / ev.total) * 100)); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(JSON.parse(xhr.responseText));
      else {
        let msg = `APK upload failed (${xhr.status})`;
        try { msg = JSON.parse(xhr.responseText)?.message || msg; } catch {}
        reject(new Error(msg));
      }
    };
    xhr.onerror = () => reject(new Error('Network error during APK upload.'));
    xhr.send(file);
  });
}

async function loadApprovalQueue() {
  if (!isVerifiedAdminEmail(state.fbUser)) return;
  try {
    state.submissions = await fetchAllSubmissionsForAdmin();
  } catch (err) {
    showToast(`Queue load error: ${err.message}`);
  }
}

async function approveSubmission(sub) {
  const pkg = normalizePkg(sub.packageName);
  if (!PKG_REGEX.test(pkg)) { showToast('Invalid package name.'); return; }
  const dup = state.apps.find((a) => normalizePkg(a.packageName) === pkg);
  if (dup) {
    showToast(`Package "${pkg}" already exists in App Store (${dup.title}).`);
    return;
  }

  try {
    showToast(`Publishing ${sub.title}...`);
    let media = state.subMediaCache[sub.submissionId];
    if (!media && sub.hasPendingMedia) {
      media = await fetchSubmissionMedia(sub.submissionId, null);
      state.subMediaCache[sub.submissionId] = media;
    }
    media = media || [];

    let iconPath = sub.iconUrl || '';
    let ogPath = sub.ogImageUrl || state.store?.defaultOgImage || 'assets/default-og.jpg';
    const shotPaths = Array.isArray(sub.screenshotUrls) ? [...sub.screenshotUrls] : [];

    for (let i = 0; i < media.length; i++) {
      const m = media[i];
      const b64 = (m.dataUrl || '').split(',')[1];
      if (!b64) continue;
      const filename = m.kind === 'icon'
        ? `assets/apps/${pkg}/icon-${Date.now()}.jpg`
        : m.kind === 'og'
          ? `assets/apps/${pkg}/og-${Date.now()}.jpg`
          : `assets/apps/${pkg}/shot-${Date.now()}-${i}.jpg`;
      await putRepoFile(filename, b64, `Approve ${m.kind} for ${pkg}`);
      if (m.kind === 'icon') iconPath = filename;
      else if (m.kind === 'og') ogPath = filename;
      else shotPaths.push(filename);
    }

    const appObj = {
      packageName: pkg,
      title: sub.title,
      shortDesc: sub.shortDesc,
      fullDesc: sub.fullDesc || sub.shortDesc,
      developer: sub.developerName || sub.developerId || 'Independent Developer',
      developerUrl: '',
      category: sub.category || 'Tools',
      featured: false,
      status: 'published',
      icon: iconPath || 'assets/logo.png',
      ogImage: ogPath,
      screenshots: shotPaths,
      version: sub.version || '1.0.0',
      minAndroid: sub.minAndroid || 'Android 8.0+',
      size: sub.size || 'APK',
      sha256: sub.sha256 || '',
      releaseTag: '',
      downloadUrl: sub.downloadUrl || '',
      changelog: sub.changelog || '',
      updatedAt: todayIso(),
      releases: sub.downloadUrl ? [{
        version: sub.version || '1.0.0',
        tag: '',
        date: todayIso(),
        size: sub.size || 'APK',
        sha256: sub.sha256 || '',
        downloadUrl: sub.downloadUrl,
      }] : [],
    };

    state.apps.unshift(appObj);
    await persistApps(`Approve & publish ${pkg} v${appObj.version}`);
    await updateSubmissionStatusByAdmin(sub.submissionId, {
      status: 'approved',
      adminNote: 'Approved and published to App Store.',
    });
    showToast(`${sub.title} approved & published! Pages rebuilding now.`);
    await loadApprovalQueue();
    render();
  } catch (err) {
    showToast(`Approval failed: ${err.message}`);
  }
}

function startDelayedDelete(app) {
  clearInterval(deleteTimer);
  state.deleteTarget = app;
  state.deleteSeconds = DELETE_WAIT_SEC;
  renderDeleteModal();
  deleteTimer = setInterval(() => {
    state.deleteSeconds -= 1;
    if (state.deleteSeconds <= 0) { state.deleteSeconds = 0; clearInterval(deleteTimer); }
    const btn = document.getElementById('confirm-delete-btn');
    if (btn) {
      btn.disabled = state.deleteSeconds > 0;
      btn.textContent = state.deleteSeconds > 0 ? `Wait ${state.deleteSeconds}s to confirm` : 'Delete App Permanently';
    }
  }, 1000);
}

function closeDeleteModal() {
  clearInterval(deleteTimer);
  state.deleteTarget = null;
  document.getElementById('delete-modal')?.remove();
}

function renderDeleteModal() {
  document.getElementById('delete-modal')?.remove();
  const app = state.deleteTarget;
  if (!app) return;
  const el = document.createElement('div');
  el.id = 'delete-modal';
  el.className = 'modal-backdrop';
  el.innerHTML = `
    <div class="modal-box" role="dialog" aria-modal="true">
      <h3>Delete "${escapeHtml(app.title)}"?</h3>
      <p>Removes <code class="mono">${escapeHtml(app.packageName)}</code> from App Store. GitHub Release APK binaries remain safe in Releases.</p>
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
    <section class="panel" style="max-width:540px;margin:28px auto">
      <h2>Sign in to App Store Admin</h2>
      <p class="panel-sub">Connect with a GitHub Classic PAT (<code class="mono">repo</code> scope) to publish apps, upload APKs to Releases, and approve developer submissions in <code class="mono">${escapeHtml(state.repo)}</code>.</p>
      ${errorMsg ? `<div class="notice notice-error" style="margin-bottom:14px">${escapeHtml(errorMsg)}</div>` : ''}
      <form id="login-form">
        <div class="form-group" style="margin-bottom:14px">
          <label for="gh-repo">Repository</label>
          <input id="gh-repo" class="input mono" type="text" value="${escapeHtml(state.repo)}" required />
        </div>
        <div class="form-group" style="margin-bottom:14px">
          <label for="gh-token">GitHub Personal Access Token</label>
          <input id="gh-token" class="input mono" type="password" placeholder="ghp_..." required autocomplete="off" />
        </div>
        <label style="display:flex;align-items:center;gap:8px;font-size:0.86rem;color:var(--ink-secondary);margin-bottom:16px;cursor:pointer">
          <input id="gh-remember" type="checkbox" /> Remember token in this browser
        </label>
        <button class="btn btn-primary" type="submit" id="login-submit" style="width:100%">Connect to GitHub</button>
      </form>
    </section>
  `;
  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('login-submit');
    btn.disabled = true;
    btn.textContent = 'Connecting...';
    state.repo = document.getElementById('gh-repo').value.trim() || DEFAULT_REPO;
    try {
      await connectWithToken(document.getElementById('gh-token').value.trim(), document.getElementById('gh-remember').checked);
      showToast('Connected!');
      render();
    } catch (err) {
      renderLogin(err.message);
    }
  });
}

function renderToolbar() {
  const pendingCount = state.submissions.filter((s) => s.status === 'pending').length;
  return `
    <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-bottom:18px">
      <div>
        <h1 style="margin:0;font-size:1.5rem">App Store Admin · MiniAppStoreBD</h1>
        <div class="form-hint">GitHub: <strong>${escapeHtml(state.user?.login || '')}</strong> · <code class="mono">${escapeHtml(state.repo)}</code></div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px">
        <button class="btn btn-outline btn-sm" id="btn-rebuild" type="button">Rebuild Site</button>
        <button class="btn btn-outline btn-sm" id="btn-reload" type="button">Refresh</button>
        <button class="btn btn-danger-outline btn-sm" id="btn-logout" type="button">Sign Out</button>
      </div>
    </div>
    <div class="tabs-bar">
      <button type="button" class="tab-btn ${state.tab === 'apps' ? 'active' : ''}" data-tab="apps">Published (${state.apps.length})</button>
      <button type="button" class="tab-btn ${state.tab === 'queue' ? 'active' : ''}" data-tab="queue">Approval Queue${pendingCount ? ` (${pendingCount})` : ''}</button>
      <button type="button" class="tab-btn ${state.tab === 'edit' ? 'active' : ''}" data-tab="edit">${state.editingOriginalPkg ? 'Edit App' : '+ Add App'}</button>
      <button type="button" class="tab-btn ${state.tab === 'settings' ? 'active' : ''}" data-tab="settings">Settings</button>
    </div>
  `;
}

function renderAppsList() {
  return `
    ${renderToolbar()}
    <section class="panel">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px">
        <div>
          <h2 style="margin:0">Live Apps</h2>
          <p class="panel-sub" style="margin:2px 0 0">Strictly one app per unique Android package name.</p>
        </div>
        <button class="btn btn-primary btn-sm" id="btn-new-app" type="button">+ Add New App</button>
      </div>
      ${state.apps.length === 0 ? `<div class="notice">No apps published yet. Add one directly or approve a developer submission from the Approval Queue.</div>` : state.apps.map((app) => {
        const url = shareUrlFor(app.packageName);
        return `
          <div class="list-row">
            <img class="list-row-icon" src="${escapeHtml(withBase(app.icon || 'assets/logo.png'))}" alt="${escapeHtml(app.title)}" />
            <div class="list-row-meta">
              <div style="font-weight:700">${escapeHtml(app.title)} · v${escapeHtml(app.version || '1.0.0')}</div>
              <div class="mono" style="color:var(--ink-muted);font-size:0.78rem">${escapeHtml(app.packageName)}</div>
              <div style="font-size:0.8rem;color:var(--ink-muted)">${escapeHtml(app.category || '')} · ${escapeHtml(app.size || 'No APK')} · ${(app.screenshots || []).length} screenshots</div>
            </div>
            <div class="list-row-actions">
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

function renderQueue() {
  if (!isVerifiedAdminEmail(state.fbUser)) {
    return `
      ${renderToolbar()}
      <section class="panel" style="max-width:560px">
        <h2>Connect Admin Google Account</h2>
        <p class="panel-sub">Sign in with <strong>muhammedomor.dev@gmail.com</strong> to review, inspect media, approve, or reject developer submissions from Firebase.</p>
        ${state.fbUser ? `<div class="notice notice-error" style="margin-bottom:12px">Signed in as ${escapeHtml(state.fbUser.email)} (not authorized admin).</div>` : ''}
        <div style="display:flex;gap:10px">
          <button class="btn btn-primary btn-sm" id="btn-admin-google" type="button">Sign in with Google</button>
          ${state.fbUser ? `<button class="btn btn-outline btn-sm" id="btn-admin-fb-out" type="button">Switch Account</button>` : ''}
        </div>
      </section>
    `;
  }

  return `
    ${renderToolbar()}
    <section class="panel">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:14px">
        <div>
          <h2 style="margin:0">Developer Submission Approval Queue</h2>
          <p class="panel-sub" style="margin:2px 0 0">Signed in as <strong>${escapeHtml(state.fbUser.email)}</strong>. Nothing goes live until you approve.</p>
        </div>
        <div style="display:flex;gap:8px">
          <button class="btn btn-outline btn-sm" id="btn-refresh-queue" type="button">Refresh Queue</button>
          <button class="btn btn-outline btn-sm" id="btn-admin-fb-out" type="button">Google Sign Out</button>
        </div>
      </div>

      ${state.submissions.length === 0 ? `<div class="notice">No developer submissions yet.</div>` : state.submissions.map((sub) => {
        const cls = sub.status === 'approved' ? 'status-approved' : sub.status === 'rejected' ? 'status-rejected' : 'status-pending';
        const media = state.subMediaCache[sub.submissionId] || [];
        const priv = state.subDevContactCache[sub.ownerId];
        return `
          <div class="list-row" style="flex-direction:column;align-items:stretch">
            <div style="display:flex;flex-wrap:wrap;gap:14px;align-items:flex-start">
              <div class="list-row-meta">
                <div style="font-weight:700;font-size:1.02rem">
                  ${escapeHtml(sub.title)} · v${escapeHtml(sub.version)}
                  <span class="status-label ${cls}"> · ${escapeHtml(sub.status.toUpperCase())}</span>
                </div>
                <div class="mono" style="color:var(--ink-muted);font-size:0.8rem">${escapeHtml(sub.packageName)} · by @${escapeHtml(sub.developerId)} (${escapeHtml(sub.developerName)})</div>
                <p style="margin:6px 0;font-size:0.88rem;color:var(--ink-secondary)">${escapeHtml(sub.shortDesc)}</p>
                <div style="font-size:0.8rem;color:var(--ink-muted)">
                  APK: ${sub.downloadUrl ? `<a href="${escapeHtml(sub.downloadUrl)}" target="_blank" rel="noopener" style="color:var(--accent);text-decoration:underline">${escapeHtml(sub.downloadUrl)}</a>` : 'None'}
                  · ${escapeHtml(sub.size || '—')} · ${escapeHtml(sub.minAndroid || 'Android 8.0+')}
                  ${priv ? ` · Contact: ${escapeHtml(priv.email || '')} ${priv.whatsapp ? `(${escapeHtml(priv.whatsapp)})` : ''}` : ''}
                </div>
                ${sub.adminNote ? `<div class="form-hint" style="margin-top:4px">Note: ${escapeHtml(sub.adminNote)}</div>` : ''}
              </div>
              <div class="list-row-actions">
                <button class="btn btn-outline btn-sm" type="button" data-inspect-sub="${escapeHtml(sub.submissionId)}" data-owner="${escapeHtml(sub.ownerId)}">Inspect Media</button>
                ${sub.status === 'pending' ? `
                  <button class="btn btn-primary btn-sm" type="button" data-approve-sub="${escapeHtml(sub.submissionId)}">Approve &amp; Publish</button>
                  <button class="btn btn-danger-outline btn-sm" type="button" data-reject-sub="${escapeHtml(sub.submissionId)}">Reject</button>
                ` : ''}
              </div>
            </div>
            ${media.length > 0 ? `
              <div class="shot-admin-grid" style="margin-top:10px">
                ${media.map((m) => `
                  <div class="shot-admin-item">
                    <img src="${escapeHtml(m.dataUrl)}" alt="${escapeHtml(m.kind)}" />
                    <div class="shot-admin-foot"><span>${escapeHtml(m.kind)}</span><span>${formatBytes(m.byteSize)}</span></div>
                  </div>
                `).join('')}
              </div>
            ` : ''}
          </div>
        `;
      }).join('')}
    </section>
  `;
}

function renderEditor() {
  const d = state.draft || makeEmptyDraft();
  const isEditing = Boolean(state.editingOriginalPkg);
  const pkgErr = d.packageName ? validatePackageName(d.packageName, state.editingOriginalPkg) : '';
  const liveUrl = shareUrlFor(d.packageName || 'com.example.app');
  const ogSrc = d.ogImage || state.store?.defaultOgImage || 'assets/default-og.jpg';
  const cats = (state.store?.categories || ['All', 'Productivity', 'Media', 'Tools', 'Utilities', 'Education', 'Islamic', 'Games']).filter((c) => c !== 'All');

  return `
    ${renderToolbar()}
    <form id="app-editor-form">
      <section class="panel">
        <h2>${isEditing ? `Edit ${escapeHtml(d.title || d.packageName)}` : 'Add New Android App'}</h2>
        <p class="panel-sub">Share URL: <code class="mono">${escapeHtml(liveUrl)}</code></p>
        <div class="form-grid">
          <div class="form-group">
            <label for="f-pkg">Package Name (Unique) *</label>
            <input id="f-pkg" class="input mono" type="text" placeholder="com.example.myapp" value="${escapeHtml(d.packageName)}" ${isEditing ? 'readonly style="background:var(--surface-muted)"' : ''} required />
            <span class="form-hint" id="pkg-validation-msg" style="${pkgErr ? 'color:var(--danger);font-weight:600' : ''}">${pkgErr || (isEditing ? 'Locked while editing.' : 'Lowercase reverse-DNS, unique.')}</span>
          </div>
          <div class="form-group">
            <label for="f-title">App Title *</label>
            <input id="f-title" class="input" type="text" value="${escapeHtml(d.title)}" required />
          </div>
          <div class="form-group">
            <label for="f-dev">Developer</label>
            <input id="f-dev" class="input" type="text" value="${escapeHtml(d.developer)}" />
          </div>
          <div class="form-group">
            <label for="f-cat">Category</label>
            <select id="f-cat" class="select">${cats.map((c) => `<option value="${escapeHtml(c)}" ${d.category === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}</select>
          </div>
          <div class="form-group full">
            <label for="f-short">Short Description (WhatsApp / Facebook preview) *</label>
            <input id="f-short" class="input" type="text" maxlength="160" value="${escapeHtml(d.shortDesc)}" required />
          </div>
          <div class="form-group full">
            <label for="f-full">Full Description</label>
            <textarea id="f-full" class="textarea">${escapeHtml(d.fullDesc)}</textarea>
          </div>
          <div class="form-group">
            <label for="f-status">Visibility</label>
            <select id="f-status" class="select">
              <option value="published" ${d.status !== 'draft' ? 'selected' : ''}>Published</option>
              <option value="draft" ${d.status === 'draft' ? 'selected' : ''}>Draft</option>
            </select>
          </div>
          <div class="form-group" style="justify-content:center">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-top:18px">
              <input id="f-featured" type="checkbox" ${d.featured ? 'checked' : ''} /> Feature on top of Store
            </label>
          </div>
        </div>
      </section>

      <section class="panel">
        <h2>Compressed Media (Low-KB JPEG)</h2>
        <div class="form-grid">
          <div class="form-group">
            <label>App Icon (256×256 JPEG)</label>
            <div style="display:flex;gap:10px;align-items:center">
              <img src="${escapeHtml(withBase(d.icon || 'assets/logo.png'))}" alt="Icon" style="width:56px;height:56px;border-radius:12px;object-fit:cover;border:1px solid var(--border)" />
              <input id="file-icon" type="file" accept="image/*" class="input" />
            </div>
            ${state.mediaStats.icon ? `<span class="form-hint">${formatBytes(state.mediaStats.icon.beforeBytes)} → <strong>${formatBytes(state.mediaStats.icon.afterBytes)}</strong></span>` : ''}
          </div>
          <div class="form-group">
            <label>OG Banner (1200×630 JPEG)</label>
            <input id="file-og" type="file" accept="image/*" class="input" />
            ${state.mediaStats.ogImage ? `<span class="form-hint">${formatBytes(state.mediaStats.ogImage.beforeBytes)} → <strong>${formatBytes(state.mediaStats.ogImage.afterBytes)}</strong></span>` : ''}
          </div>
          <div class="form-group full">
            <label>Screenshots (multiple, auto low-KB JPEG)</label>
            <input id="file-shots" type="file" accept="image/*" multiple class="input" />
            ${(d.screenshots || []).length > 0 ? `
              <div class="shot-admin-grid">
                ${d.screenshots.map((src, idx) => `
                  <div class="shot-admin-item">
                    <img src="${escapeHtml(withBase(src))}" alt="Shot ${idx + 1}" />
                    <div class="shot-admin-foot">
                      <span>#${idx + 1}</span>
                      <button type="button" class="btn btn-danger-outline btn-sm" style="min-height:24px;padding:0 6px" data-shot-del="${idx}">×</button>
                    </div>
                  </div>
                `).join('')}
              </div>
            ` : ''}
          </div>
        </div>
        <div style="margin-top:16px">
          <div class="og-preview">
            <img class="og-preview-img" src="${escapeHtml(withBase(ogSrc))}" alt="OG preview" />
            <div class="og-preview-body">
              <p class="og-preview-domain">omor.is-a.dev</p>
              <p class="og-preview-title" id="og-prev-title">${escapeHtml(d.title || 'App Title')} APK v${escapeHtml(d.version || '1.0.0')}</p>
              <p class="og-preview-desc" id="og-prev-desc">${escapeHtml(d.shortDesc || 'Short description preview.')}</p>
            </div>
          </div>
        </div>
      </section>

      <section class="panel">
        <h2>APK Release</h2>
        <div class="form-grid">
          <div class="form-group"><label for="f-ver">Version *</label><input id="f-ver" class="input mono" type="text" value="${escapeHtml(d.version || '1.0.0')}" required /></div>
          <div class="form-group"><label for="f-min">Min Android</label><input id="f-min" class="input" type="text" value="${escapeHtml(d.minAndroid || 'Android 8.0+')}" /></div>
          <div class="form-group"><label for="f-tag">Release Tag</label><input id="f-tag" class="input mono" type="text" value="${escapeHtml(d.releaseTag)}" placeholder="auto: <pkg>-v<ver>" /></div>
          <div class="form-group"><label for="f-size">Size</label><input id="f-size" class="input" type="text" value="${escapeHtml(d.size)}" placeholder="12.4 MB" /></div>
          <div class="form-group full">
            <label>Upload .APK to GitHub Releases</label>
            <div style="display:flex;flex-wrap:wrap;gap:8px">
              <input id="f-apk-file" type="file" accept=".apk,application/vnd.android.package-archive" class="input" style="flex:1;min-width:220px" />
              <button class="btn btn-navy btn-sm" id="btn-upload-apk" type="button">Upload APK</button>
              <button class="btn btn-outline btn-sm" id="btn-load-releases" type="button">Pick Existing</button>
            </div>
            ${state.uploadPct >= 0 ? `<div class="progress-track"><div class="progress-fill" style="width:${state.uploadPct}%"></div></div><span class="form-hint">${escapeHtml(state.uploadMsg)} (${state.uploadPct}%)</span>` : ''}
          </div>
          ${state.releasesList.length > 0 ? `
            <div class="form-group full">
              <select id="f-pick-rel" class="select mono">
                <option value="">— Pick existing release APK —</option>
                ${state.releasesList.flatMap((rel) => (rel.assets || []).filter((a) => /\.apk$/i.test(a.name)).map((a) => `<option value="${escapeHtml(JSON.stringify({ tag: rel.tag_name, url: a.browser_download_url, size: formatBytes(a.size) }))}">${escapeHtml(rel.tag_name)} — ${escapeHtml(a.name)} (${formatBytes(a.size)})</option>`)).join('')}
              </select>
            </div>
          ` : ''}
          <div class="form-group full"><label for="f-dl">Direct APK URL</label><input id="f-dl" class="input mono" type="url" value="${escapeHtml(d.downloadUrl)}" /></div>
          <div class="form-group full"><label for="f-sha">SHA-256</label><input id="f-sha" class="input mono" type="text" value="${escapeHtml(d.sha256)}" /></div>
          <div class="form-group full"><label for="f-log">Changelog</label><textarea id="f-log" class="textarea" style="min-height:80px">${escapeHtml(d.changelog)}</textarea></div>
        </div>
      </section>

      <div style="display:flex;justify-content:space-between;gap:12px">
        <button class="btn btn-outline" type="button" id="btn-cancel-edit">Cancel</button>
        <button class="btn btn-primary" type="submit" id="btn-save-app">${isEditing ? 'Save Changes' : 'Publish App'}</button>
      </div>
    </form>
  `;
}

function renderSettings() {
  const s = state.store;
  return `
    ${renderToolbar()}
    <form id="settings-form" class="panel">
      <h2>Store Settings</h2>
      <div class="form-grid">
        <div class="form-group"><label for="s-name">Store Name</label><input id="s-name" class="input" type="text" value="${escapeHtml(s.name)}" required /></div>
        <div class="form-group"><label for="s-acct">Account Name</label><input id="s-acct" class="input" type="text" value="${escapeHtml(s.accountName || 'MiniAppStoreBD')}" required /></div>
        <div class="form-group full"><label for="s-ghb">Recommended APK Builder URL</label><input id="s-ghb" class="input mono" type="url" value="${escapeHtml(s.ghBuilderUrl || 'https://ghbuilder.web.app/')}" /></div>
        <div class="form-group full"><label for="s-cats">Categories (comma-separated)</label><input id="s-cats" class="input" type="text" value="${escapeHtml((s.categories || []).join(', '))}" /></div>
      </div>
      <div style="margin-top:18px;display:flex;justify-content:flex-end">
        <button class="btn btn-primary" type="submit" id="btn-save-settings">Save Settings</button>
      </div>
    </form>
  `;
}

function bindToolbar() {
  ROOT.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const next = btn.dataset.tab;
      if (next === 'edit' && !state.draft) {
        state.editingOriginalPkg = null;
        state.draft = makeEmptyDraft();
        state.mediaStats = {};
      }
      state.tab = next;
      if (next === 'queue' && isVerifiedAdminEmail(state.fbUser)) {
        await loadApprovalQueue();
      }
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
    await reloadCatalog();
    showToast('Refreshed from GitHub.');
    render();
  });

  document.getElementById('btn-rebuild')?.addEventListener('click', async () => {
    try {
      await ghFetch(`/repos/${state.repo}/actions/workflows/deploy.yml/dispatches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref: state.branch }),
      });
      showToast('Site rebuild triggered!');
    } catch (err) {
      showToast(err.message);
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

function bindEditorEvents() {
  const ensurePkg = () => {
    syncDraftFromInputs();
    const err = validatePackageName(state.draft.packageName, state.editingOriginalPkg);
    if (err) { showToast(err); return false; }
    return true;
  };

  document.getElementById('f-pkg')?.addEventListener('input', (e) => {
    const err = validatePackageName(e.target.value, state.editingOriginalPkg);
    const el = document.getElementById('pkg-validation-msg');
    if (el) { el.textContent = err || 'Unique package name.'; el.style.color = err ? 'var(--danger)' : 'var(--accent)'; }
  });

  document.getElementById('file-icon')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file || !ensurePkg()) return;
    const res = await compressImage(file, { maxWidth: 256, maxHeight: 256, quality: 0.78, coverCrop: true, targetMaxBytes: 35 * 1024 });
    const path = `assets/apps/${state.draft.packageName}/icon-${Date.now()}.jpg`;
    await putRepoFile(path, await blobToBase64(res.blob), `Upload icon for ${state.draft.packageName}`);
    state.draft.icon = path;
    state.mediaStats.icon = res;
    render();
  });

  document.getElementById('file-og')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file || !ensurePkg()) return;
    const res = await compressImage(file, { maxWidth: 1200, maxHeight: 630, quality: 0.72, coverCrop: true, targetMaxBytes: 120 * 1024 });
    const path = `assets/apps/${state.draft.packageName}/og-${Date.now()}.jpg`;
    await putRepoFile(path, await blobToBase64(res.blob), `Upload OG banner for ${state.draft.packageName}`);
    state.draft.ogImage = path;
    state.mediaStats.ogImage = res;
    render();
  });

  document.getElementById('file-shots')?.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length || !ensurePkg()) return;
    for (let i = 0; i < files.length; i++) {
      const res = await compressImage(files[i], { maxWidth: state.shotMaxDim, maxHeight: Math.round(state.shotMaxDim * 1.9), quality: state.shotQuality, targetMaxBytes: 70 * 1024 });
      const path = `assets/apps/${state.draft.packageName}/shot-${Date.now()}-${i + 1}.jpg`;
      await putRepoFile(path, await blobToBase64(res.blob), `Upload screenshot for ${state.draft.packageName}`);
      state.draft.screenshots = [...(state.draft.screenshots || []), path];
    }
    render();
  });

  ROOT.querySelectorAll('[data-shot-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncDraftFromInputs();
      state.draft.screenshots.splice(Number(btn.dataset.shotDel), 1);
      render();
    });
  });

  document.getElementById('btn-upload-apk')?.addEventListener('click', async () => {
    const file = document.getElementById('f-apk-file')?.files?.[0];
    if (!file || !ensurePkg()) return;
    try {
      state.uploadPct = 5;
      state.uploadMsg = 'Calculating SHA-256...';
      render();
      const sha = await computeSha256(file);
      const sizeStr = formatBytes(file.size);
      const tag = state.draft.releaseTag || `${state.draft.packageName}-v${state.draft.version}`;
      const rel = await createOrGetRelease(tag, `${state.draft.title || state.draft.packageName} v${state.draft.version}`, state.draft.changelog);
      state.uploadMsg = `Uploading ${file.name}...`;
      const asset = await uploadReleaseAssetXhr(rel.upload_url, file, (pct) => {
        state.uploadPct = Math.max(10, pct);
        const fill = document.querySelector('.progress-fill');
        if (fill) fill.style.width = `${state.uploadPct}%`;
      });
      state.draft.releaseTag = tag;
      state.draft.downloadUrl = asset.browser_download_url;
      state.draft.size = sizeStr;
      state.draft.sha256 = sha;
      state.draft.updatedAt = todayIso();
      state.uploadPct = -1;
      showToast('APK uploaded to Releases! Click Save/Publish.');
      render();
    } catch (err) {
      state.uploadPct = -1;
      showToast(err.message);
      render();
    }
  });

  document.getElementById('btn-load-releases')?.addEventListener('click', async () => {
    syncDraftFromInputs();
    await loadExistingReleases();
    render();
  });

  document.getElementById('f-pick-rel')?.addEventListener('change', (e) => {
    if (!e.target.value) return;
    syncDraftFromInputs();
    const p = JSON.parse(e.target.value);
    state.draft.releaseTag = p.tag;
    state.draft.downloadUrl = p.url;
    state.draft.size = p.size;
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
    if (!ensurePkg()) return;
    const btn = document.getElementById('btn-save-app');
    btn.disabled = true;
    try {
      const appObj = { ...state.draft, packageName: normalizePkg(state.draft.packageName), updatedAt: todayIso(), releases: Array.isArray(state.draft.releases) ? [...state.draft.releases] : [] };
      if (appObj.downloadUrl && !appObj.releases.some((r) => r.downloadUrl === appObj.downloadUrl)) {
        appObj.releases.unshift({ version: appObj.version, tag: appObj.releaseTag || '', date: appObj.updatedAt, size: appObj.size || 'APK', sha256: appObj.sha256 || '', downloadUrl: appObj.downloadUrl });
      }
      if (appObj.featured) state.apps.forEach((a) => { if (normalizePkg(a.packageName) !== appObj.packageName) a.featured = false; });
      if (state.editingOriginalPkg) {
        const idx = state.apps.findIndex((a) => normalizePkg(a.packageName) === normalizePkg(state.editingOriginalPkg));
        if (idx >= 0) state.apps[idx] = appObj;
        else state.apps.unshift(appObj);
      } else {
        state.apps.unshift(appObj);
      }
      await persistApps(`${state.editingOriginalPkg ? 'Update' : 'Add'} ${appObj.packageName} v${appObj.version}`);
      showToast('Published! GitHub Pages is updating share previews.');
      state.tab = 'apps';
      state.draft = null;
      state.editingOriginalPkg = null;
      render();
    } catch (err) {
      showToast(err.message);
      btn.disabled = false;
    }
  });
}

function render() {
  if (!state.user || !state.store) { renderLogin(); return; }
  if (state.tab === 'queue') {
    ROOT.innerHTML = renderQueue();
    bindToolbar();
    document.getElementById('btn-admin-google')?.addEventListener('click', async () => {
      try { await signInWithGoogle(); } catch (err) { showToast(err.message); }
    });
    document.getElementById('btn-admin-fb-out')?.addEventListener('click', async () => {
      await fbLogOut();
      state.submissions = [];
      render();
    });
    document.getElementById('btn-refresh-queue')?.addEventListener('click', async () => {
      await loadApprovalQueue();
      render();
    });
    ROOT.querySelectorAll('[data-inspect-sub]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const subId = btn.dataset.inspectSub;
        const owner = btn.dataset.owner;
        try {
          const [media, prof] = await Promise.all([
            fetchSubmissionMedia(subId, null),
            fetchDeveloperProfile(owner),
          ]);
          state.subMediaCache[subId] = media;
          if (prof.privateProfile) state.subDevContactCache[owner] = prof.privateProfile;
          render();
        } catch (err) {
          showToast(err.message);
        }
      });
    });
    ROOT.querySelectorAll('[data-approve-sub]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sub = state.submissions.find((s) => s.submissionId === btn.dataset.approveSub);
        if (sub) approveSubmission(sub);
      });
    });
    ROOT.querySelectorAll('[data-reject-sub]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const note = window.prompt('Reason for rejection (shown to developer):', 'Please fix the APK link or metadata and re-submit.');
        if (note === null) return;
        try {
          await updateSubmissionStatusByAdmin(btn.dataset.rejectSub, { status: 'rejected', adminNote: note.slice(0, 600) });
          showToast('Submission rejected.');
          await loadApprovalQueue();
          render();
        } catch (err) {
          showToast(err.message);
        }
      });
    });
    return;
  }
  if (state.tab === 'edit') {
    ROOT.innerHTML = renderEditor();
    bindToolbar();
    bindEditorEvents();
    return;
  }
  if (state.tab === 'settings') {
    ROOT.innerHTML = renderSettings();
    bindToolbar();
    document.getElementById('settings-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      state.store.name = document.getElementById('s-name').value.trim();
      state.store.accountName = document.getElementById('s-acct').value.trim();
      state.store.ghBuilderUrl = document.getElementById('s-ghb').value.trim();
      state.store.categories = document.getElementById('s-cats').value.split(',').map((c) => c.trim()).filter(Boolean);
      await persistStore('Update store settings');
      showToast('Settings saved!');
    });
    return;
  }
  ROOT.innerHTML = renderAppsList();
  bindToolbar();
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
      try { await navigator.clipboard.writeText(btn.dataset.copyUrl); showToast('Link copied!'); } catch {}
    });
  });
}

async function init() {
  watchAuth(async (u) => {
    state.fbUser = u || null;
    if (isVerifiedAdminEmail(u) && state.user) {
      await loadApprovalQueue();
      if (state.tab === 'queue') render();
    }
  }).catch(() => {});

  const saved = readStoredToken();
  if (!saved) { renderLogin(); return; }
  try {
    await connectWithToken(saved, Boolean(localStorage.getItem(TOKEN_KEY)));
    if (isVerifiedAdminEmail(state.fbUser)) await loadApprovalQueue();
    render();
  } catch (err) {
    clearTokenStorage();
    renderLogin(`Session expired: ${err.message}`);
  }
}

init();
