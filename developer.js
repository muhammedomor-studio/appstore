// MiniAppStoreBD — Developer Console (Google Login, Developer ID, Low-KB Media Compression, Approval Queue Submission)
import { getLang, setLang, t, catLabel } from '../i18n.js';
import {
  watchAuth,
  signInWithGoogle,
  logOut,
  fetchDeveloperProfile,
  isDeveloperIdTaken,
  saveDeveloperProfile,
  fetchMySubmissions,
  createSubmission,
  deletePendingSubmission,
} from '../firebase-client.js';

const PKG_REGEX = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
const DEV_ID_REGEX = /^[a-z0-9][a-z0-9_-]{2,39}$/;
const ROOT = document.getElementById('dev-root');
const BASE_PATH = window.location.pathname.startsWith('/appstore') ? '/appstore' : '';

const state = {
  lang: getLang(),
  user: null,
  pubProfile: null,
  privProfile: null,
  storeApps: [],
  submissions: [],
  tab: 'submissions', // 'submissions' | 'submit' | 'profile'
  pendingIcon: null, // { dataUrl, byteSize, beforeBytes }
  pendingOg: null,
  pendingShots: [],
  draft: null,
  loading: true,
};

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

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function normalizePkg(v) {
  return String(v || '').trim().toLowerCase();
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Invalid image file')); };
    img.src = url;
  });
}

function canvasToDataUrl(canvas, q) {
  return canvas.toDataURL('image/jpeg', q);
}

function dataUrlByteSize(dataUrl) {
  const b64 = dataUrl.split(',')[1] || '';
  return Math.floor((b64.length * 3) / 4);
}

async function compressToJpegDataUrl(file, { maxW, maxH, quality = 0.65, cover = false, maxBytes = 85000 }) {
  const img = await loadImage(file);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (cover) {
    canvas.width = maxW;
    canvas.height = maxH;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, maxW, maxH);
    const sr = img.naturalWidth / img.naturalHeight;
    const dr = maxW / maxH;
    let sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight;
    if (sr > dr) { sw = img.naturalHeight * dr; sx = (img.naturalWidth - sw) / 2; }
    else { sh = img.naturalWidth / dr; sy = (img.naturalHeight - sh) / 2; }
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, maxW, maxH);
  } else {
    const scale = Math.min(1, maxW / img.naturalWidth, maxH / img.naturalHeight);
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  }
  let q = quality;
  let dataUrl = canvasToDataUrl(canvas, q);
  let byteSize = dataUrlByteSize(dataUrl);
  while ((byteSize > maxBytes || dataUrl.length > 155000) && q > 0.30) {
    q = Math.max(0.30, q - 0.08);
    dataUrl = canvasToDataUrl(canvas, q);
    byteSize = dataUrlByteSize(dataUrl);
  }
  if (byteSize > 118000 || dataUrl.length > 159000) {
    throw new Error('Image is still too large after compression. Try a smaller image.');
  }
  return { dataUrl, byteSize, beforeBytes: file.size };
}

function emptyDraft() {
  return {
    packageName: '',
    title: '',
    shortDesc: '',
    fullDesc: '',
    category: 'Productivity',
    version: '1.0.0',
    minAndroid: 'Android 8.0+',
    size: '',
    sha256: '',
    downloadUrl: '',
    changelog: '',
    iconUrl: '',
    ogImageUrl: '',
    screenshotUrlsText: '',
    termsAccepted: false,
  };
}

function validatePkg(pkg) {
  const norm = normalizePkg(pkg);
  if (!norm) return 'Package name is required.';
  if (!PKG_REGEX.test(norm)) return 'Use lowercase reverse-DNS format (e.g. com.author.myapp).';
  if (state.storeApps.some((a) => normalizePkg(a.packageName) === norm)) {
    return `Package "${norm}" is already published in App Store.`;
  }
  if (state.submissions.some((s) => normalizePkg(s.packageName) === norm && s.status === 'pending')) {
    return `You already have a pending submission for "${norm}".`;
  }
  return '';
}

function syncChrome() {
  const L = t(state.lang);
  document.documentElement.lang = state.lang;
  document.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.lang === state.lang);
  });
  const copy = document.getElementById('footer-copy');
  if (copy) copy.textContent = L.footerRights(new Date().getFullYear());
  const pub = document.getElementById('footer-publish-link');
  if (pub) pub.textContent = state.lang === 'bn' ? 'টার্মস ও প্রাইভেসি' : 'Terms & Privacy';

  const slot = document.getElementById('dev-auth-slot');
  if (!slot) return;
  if (state.user) {
    slot.innerHTML = `
      <button type="button" class="avatar-btn" id="btn-dev-logout">
        ${state.user.photoURL ? `<img src="${escapeHtml(state.user.photoURL)}" alt="" referrerpolicy="no-referrer" />` : ''}
        <span>${escapeHtml(L.signOut)}</span>
      </button>
    `;
    document.getElementById('btn-dev-logout')?.addEventListener('click', async () => {
      await logOut();
      state.user = null;
      state.pubProfile = null;
      state.privProfile = null;
      state.submissions = [];
      render();
    });
  } else {
    slot.innerHTML = '';
  }
}

function renderSignIn() {
  const L = t(state.lang);
  ROOT.innerHTML = `
    <section class="panel" style="max-width:520px;margin:32px auto;text-align:center">
      <img src="${escapeHtml(withBase('assets/logo.png'))}" alt="MiniAppStoreBD" style="width:60px;height:60px;border-radius:14px;margin:0 auto 14px;background:#000" />
      <h1 style="margin:0 0 8px;font-size:1.5rem">${escapeHtml(L.devTitle)}</h1>
      <p class="panel-sub" style="margin:0 auto 20px;max-width:42ch">${escapeHtml(L.devSub)}</p>
      <button class="btn btn-primary" id="btn-google-login" type="button" style="width:100%">
        ${escapeHtml(L.signInGoogle)}
      </button>
      <div style="margin-top:16px">
        <a class="footer-publish-link" href="${withBase('publish/')}">${state.lang === 'bn' ? 'টার্মস ও প্রাইভেসি পলিসি পড়ুন' : 'Read Terms & Privacy Policy'}</a>
      </div>
    </section>
  `;
  document.getElementById('btn-google-login')?.addEventListener('click', async () => {
    try {
      await signInWithGoogle();
    } catch (err) {
      showToast(err.message);
    }
  });
}

function renderProfileForm(isOnboarding = false) {
  const L = t(state.lang);
  const pub = state.pubProfile || {};
  const priv = state.privProfile || {};
  return `
    <section class="panel" ${isOnboarding ? 'style="max-width:600px;margin:20px auto"' : ''}>
      <h2>${escapeHtml(L.devCreateIdTitle)}</h2>
      <p class="panel-sub">${escapeHtml(L.devCreateIdSub)}</p>
      <form id="dev-profile-form">
        <div class="form-grid">
          <div class="form-group">
            <label for="p-devid">${escapeHtml(L.devIdLabel)} *</label>
            <input id="p-devid" class="input mono" type="text" placeholder="my-studio" value="${escapeHtml(pub.developerId || '')}" ${pub.developerId ? 'readonly style="background:var(--surface-muted)"' : ''} required />
            <span class="form-hint">3–40 chars: lowercase letters, digits, - or _</span>
          </div>
          <div class="form-group">
            <label for="p-name">${escapeHtml(L.devNameLabel)} *</label>
            <input id="p-name" class="input" type="text" value="${escapeHtml(pub.displayName || state.user?.displayName || '')}" required />
          </div>
          <div class="form-group">
            <label for="p-wa">${escapeHtml(L.devWhatsappLabel)}</label>
            <input id="p-wa" class="input mono" type="text" placeholder="+8801XXXXXXXXX" value="${escapeHtml(priv.whatsapp || '')}" />
          </div>
          <div class="form-group">
            <label for="p-web">${escapeHtml(L.devWebsiteLabel)}</label>
            <input id="p-web" class="input" type="url" placeholder="https://..." value="${escapeHtml(pub.website || '')}" />
          </div>
          <div class="form-group full">
            <label for="p-bio">${escapeHtml(L.devBioLabel)}</label>
            <textarea id="p-bio" class="textarea" style="min-height:80px" maxlength="300">${escapeHtml(pub.bio || '')}</textarea>
          </div>
        </div>
        <div style="margin-top:18px;display:flex;justify-content:flex-end">
          <button class="btn btn-primary" type="submit" id="btn-save-profile">${escapeHtml(L.devSaveProfile)}</button>
        </div>
      </form>
    </section>
  `;
}

function bindProfileForm() {
  const L = t(state.lang);
  document.getElementById('dev-profile-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const devId = document.getElementById('p-devid').value.trim().toLowerCase();
    const displayName = document.getElementById('p-name').value.trim();
    const whatsapp = document.getElementById('p-wa').value.trim();
    const website = document.getElementById('p-web').value.trim();
    const bio = document.getElementById('p-bio').value.trim();

    if (!DEV_ID_REGEX.test(devId)) {
      showToast('Developer ID must be 3–40 chars (a-z, 0-9, -, _).');
      return;
    }
    const btn = document.getElementById('btn-save-profile');
    btn.disabled = true;
    try {
      if (!state.pubProfile?.developerId) {
        const taken = await isDeveloperIdTaken(devId, state.user.uid);
        if (taken) {
          showToast(`Developer ID "${devId}" is already taken.`);
          btn.disabled = false;
          return;
        }
      }
      await saveDeveloperProfile({ developerId: devId, displayName, bio, website, whatsapp });
      const res = await fetchDeveloperProfile(state.user.uid);
      state.pubProfile = res.publicProfile;
      state.privProfile = res.privateProfile;
      showToast(L.devProfileSaved);
      state.tab = 'submissions';
      render();
    } catch (err) {
      showToast(`Error: ${err.message}`);
      btn.disabled = false;
    }
  });
}

function renderTabs() {
  const L = t(state.lang);
  return `
    <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-bottom:18px">
      <div>
        <h1 style="margin:0;font-size:1.5rem">${escapeHtml(L.devTitle)}</h1>
        <div class="form-hint">
          ${escapeHtml(state.pubProfile?.displayName || '')} · <code class="mono">@${escapeHtml(state.pubProfile?.developerId || '')}</code>
        </div>
      </div>
      <a class="btn btn-outline btn-sm" href="https://ghbuilder.web.app/" target="_blank" rel="noopener">GH Builder ↗</a>
    </div>
    <div class="tabs-bar">
      <button type="button" class="tab-btn ${state.tab === 'submissions' ? 'active' : ''}" data-tab="submissions">${escapeHtml(L.devMyApps)} (${state.submissions.length})</button>
      <button type="button" class="tab-btn ${state.tab === 'submit' ? 'active' : ''}" data-tab="submit">+ ${escapeHtml(L.devNewSubmission)}</button>
      <button type="button" class="tab-btn ${state.tab === 'profile' ? 'active' : ''}" data-tab="profile">Developer ID</button>
    </div>
  `;
}

function renderSubmissionsList() {
  const L = t(state.lang);
  return `
    ${renderTabs()}
    <section class="panel">
      ${state.submissions.length === 0 ? `
        <div style="text-align:center;padding:28px 10px">
          <p style="margin:0 0 14px;color:var(--ink-muted)">${state.lang === 'bn' ? 'আপনি এখনো কোনো অ্যাপ সাবমিট করেননি।' : 'No app submissions yet.'}</p>
          <button class="btn btn-primary btn-sm" id="btn-first-sub" type="button">+ ${escapeHtml(L.devNewSubmission)}</button>
        </div>
      ` : state.submissions.map((s) => {
        const statusCls = s.status === 'approved' ? 'status-approved' : s.status === 'rejected' ? 'status-rejected' : 'status-pending';
        const statusTxt = s.status === 'approved' ? L.devStatusApproved : s.status === 'rejected' ? L.devStatusRejected : L.devStatusPending;
        return `
          <div class="list-row">
            <img class="list-row-icon" src="${escapeHtml(s.iconUrl || withBase('assets/logo.png'))}" alt="${escapeHtml(s.title)}" />
            <div class="list-row-meta">
              <div style="font-weight:700;color:var(--ink)">
                ${escapeHtml(s.title)} · v${escapeHtml(s.version)}
                <span class="status-label ${statusCls}"> · ${escapeHtml(statusTxt)}</span>
              </div>
              <div class="mono" style="color:var(--ink-muted);font-size:0.78rem">${escapeHtml(s.packageName)}</div>
              <div style="font-size:0.82rem;color:var(--ink-secondary);margin-top:4px">${escapeHtml(s.shortDesc)}</div>
              ${s.adminNote ? `<div class="notice ${s.status === 'rejected' ? 'notice-error' : 'notice-ok'}" style="margin-top:8px;padding:8px 12px">Admin note: ${escapeHtml(s.adminNote)}</div>` : ''}
            </div>
            <div class="list-row-actions">
              ${s.status === 'approved' ? `<a class="btn btn-outline btn-sm" href="${withBase(`apk/${s.packageName}`)}" target="_blank" rel="noopener">View Live</a>` : ''}
              ${s.status === 'pending' ? `<button class="btn btn-danger-outline btn-sm" type="button" data-del-sub="${escapeHtml(s.submissionId)}">${escapeHtml(L.deleteReview)}</button>` : ''}
            </div>
          </div>
        `;
      }).join('')}
    </section>
  `;
}

function renderSubmitForm() {
  const L = t(state.lang);
  const d = state.draft || (state.draft = emptyDraft());
  const cats = ['Productivity', 'Media', 'Tools', 'Utilities', 'Education', 'Islamic', 'Games'];
  const ogSrc = state.pendingOg?.dataUrl || d.ogImageUrl || withBase('assets/default-og.jpg');
  const iconSrc = state.pendingIcon?.dataUrl || d.iconUrl || withBase('assets/logo.png');

  return `
    ${renderTabs()}
    <div class="ghbuilder-card">
      <div>
        <h3>${escapeHtml(L.ghBuilderTitle)}</h3>
        <p>${escapeHtml(L.ghBuilderDesc)}</p>
      </div>
      <a class="btn btn-light btn-sm" href="https://ghbuilder.web.app/" target="_blank" rel="noopener">${escapeHtml(L.ghBuilderBtn)} →</a>
    </div>

    <form id="sub-form">
      <section class="panel">
        <h2>${escapeHtml(L.devNewSubmission)}</h2>
        <p class="panel-sub">${state.lang === 'bn' ? 'সাবমিট করলে সরাসরি লাইভ হবে না—অ্যাডমিন যাচাই করে অ্যাপ্রুভ করার পর App Store-এ প্রকাশিত হবে।' : 'Submissions go to the Admin approval queue before going live on App Store.'}</p>

        <div class="form-grid">
          <div class="form-group">
            <label for="s-pkg">Package Name (Unique) *</label>
            <input id="s-pkg" class="input mono" type="text" placeholder="com.author.myapp" value="${escapeHtml(d.packageName)}" required />
            <span class="form-hint" id="s-pkg-msg"></span>
          </div>
          <div class="form-group">
            <label for="s-title">App Title *</label>
            <input id="s-title" class="input" type="text" value="${escapeHtml(d.title)}" required />
          </div>
          <div class="form-group">
            <label for="s-cat">Category</label>
            <select id="s-cat" class="select">
              ${cats.map((c) => `<option value="${c}" ${d.category === c ? 'selected' : ''}>${escapeHtml(catLabel(c, state.lang))}</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label for="s-ver">Version *</label>
            <input id="s-ver" class="input mono" type="text" value="${escapeHtml(d.version)}" required />
          </div>
          <div class="form-group full">
            <label for="s-short">Short Description (used in WhatsApp / Facebook preview) *</label>
            <input id="s-short" class="input" type="text" minlength="10" maxlength="160" value="${escapeHtml(d.shortDesc)}" required />
          </div>
          <div class="form-group full">
            <label for="s-full">Full Description</label>
            <textarea id="s-full" class="textarea">${escapeHtml(d.fullDesc)}</textarea>
          </div>
          <div class="form-group">
            <label for="s-min">Minimum Android</label>
            <input id="s-min" class="input" type="text" value="${escapeHtml(d.minAndroid)}" />
          </div>
          <div class="form-group">
            <label for="s-size">APK Size (e.g. 12.4 MB)</label>
            <input id="s-size" class="input" type="text" value="${escapeHtml(d.size)}" />
          </div>
          <div class="form-group full">
            <label for="s-dl">Direct APK Download URL *</label>
            <input id="s-dl" class="input mono" type="url" placeholder="https://github.com/.../releases/download/.../app.apk" value="${escapeHtml(d.downloadUrl)}" required />
          </div>
          <div class="form-group full">
            <label for="s-sha">SHA-256 Checksum (optional)</label>
            <input id="s-sha" class="input mono" type="text" value="${escapeHtml(d.sha256)}" />
          </div>
          <div class="form-group full">
            <label for="s-log">What's New / Changelog</label>
            <textarea id="s-log" class="textarea" style="min-height:80px">${escapeHtml(d.changelog)}</textarea>
          </div>
        </div>
      </section>

      <section class="panel">
        <h2>Compressed Media (Low-KB JPEG)</h2>
        <p class="panel-sub">${state.lang === 'bn' ? 'আপনার ব্রাউজারেই ছবি খুব কম KB-তে কম্প্রেস হয়ে যুক্ত হবে (WhatsApp ও Facebook প্রিভিউর উপযোগী)।' : 'Images are automatically compressed in your browser to ultra-low-KB JPEG for fast loading and WhatsApp/Facebook previews.'}</p>
        <div class="form-grid">
          <div class="form-group">
            <label>App Icon (256×256 JPEG)</label>
            <div style="display:flex;gap:10px;align-items:center">
              <img src="${escapeHtml(iconSrc)}" alt="Icon" style="width:52px;height:52px;border-radius:12px;object-fit:cover;border:1px solid var(--border)" />
              <input id="sub-icon-file" type="file" accept="image/*" class="input" />
            </div>
            ${state.pendingIcon ? `<span class="form-hint">Compressed: ${formatBytes(state.pendingIcon.beforeBytes)} → <strong>${formatBytes(state.pendingIcon.byteSize)}</strong></span>` : ''}
          </div>
          <div class="form-group">
            <label>Share Preview Banner (1200×630 JPEG)</label>
            <input id="sub-og-file" type="file" accept="image/*" class="input" />
            ${state.pendingOg ? `<span class="form-hint">Compressed: ${formatBytes(state.pendingOg.beforeBytes)} → <strong>${formatBytes(state.pendingOg.byteSize)}</strong></span>` : ''}
          </div>
          <div class="form-group full">
            <label>Screenshots (up to 6, auto low-KB JPEG)</label>
            <input id="sub-shots-file" type="file" accept="image/*" multiple class="input" />
            ${state.pendingShots.length > 0 ? `
              <div class="shot-admin-grid">
                ${state.pendingShots.map((s, idx) => `
                  <div class="shot-admin-item">
                    <img src="${escapeHtml(s.dataUrl)}" alt="Shot ${idx + 1}" />
                    <div class="shot-admin-foot">
                      <span>${formatBytes(s.byteSize)}</span>
                      <button type="button" class="btn btn-danger-outline btn-sm" style="min-height:24px;padding:0 6px" data-rm-shot="${idx}">×</button>
                    </div>
                  </div>
                `).join('')}
              </div>
            ` : ''}
          </div>
        </div>

        <div style="margin-top:18px;padding-top:16px;border-top:1px solid var(--border)">
          <div style="font-size:0.84rem;font-weight:600;margin-bottom:8px">WhatsApp &amp; Facebook Preview</div>
          <div class="og-preview">
            <img class="og-preview-img" src="${escapeHtml(ogSrc)}" alt="OG Preview" />
            <div class="og-preview-body">
              <p class="og-preview-domain">omor.is-a.dev</p>
              <p class="og-preview-title" id="sub-og-t">${escapeHtml(d.title || 'App Title')} APK v${escapeHtml(d.version || '1.0.0')}</p>
              <p class="og-preview-desc" id="sub-og-d">${escapeHtml(d.shortDesc || 'Short description preview.')}</p>
            </div>
          </div>
        </div>
      </section>

      <section class="panel">
        <label style="display:flex;align-items:flex-start;gap:10px;cursor:pointer;font-size:0.9rem">
          <input id="s-terms" type="checkbox" ${d.termsAccepted ? 'checked' : ''} required style="margin-top:4px" />
          <span>
            ${escapeHtml(L.devTermsAgree)}
            (<a href="${withBase('publish/')}" target="_blank" rel="noopener" style="color:var(--accent);text-decoration:underline">${state.lang === 'bn' ? 'পড়ুন' : 'Read'}</a>)
          </span>
        </label>
        <div style="margin-top:18px;display:flex;justify-content:flex-end;gap:10px">
          <button class="btn btn-outline" type="button" id="btn-sub-cancel">${state.lang === 'bn' ? 'বাতিল' : 'Cancel'}</button>
          <button class="btn btn-primary" type="submit" id="btn-sub-save">${escapeHtml(L.devSubmitBtn)}</button>
        </div>
      </section>
    </form>
  `;
}

function syncDraft() {
  if (!state.draft) return;
  const g = (id) => document.getElementById(id);
  if (g('s-pkg')) state.draft.packageName = normalizePkg(g('s-pkg').value);
  if (g('s-title')) state.draft.title = g('s-title').value;
  if (g('s-cat')) state.draft.category = g('s-cat').value;
  if (g('s-ver')) state.draft.version = g('s-ver').value.trim();
  if (g('s-short')) state.draft.shortDesc = g('s-short').value;
  if (g('s-full')) state.draft.fullDesc = g('s-full').value;
  if (g('s-min')) state.draft.minAndroid = g('s-min').value.trim();
  if (g('s-size')) state.draft.size = g('s-size').value.trim();
  if (g('s-dl')) state.draft.downloadUrl = g('s-dl').value.trim();
  if (g('s-sha')) state.draft.sha256 = g('s-sha').value.trim();
  if (g('s-log')) state.draft.changelog = g('s-log').value;
  if (g('s-terms')) state.draft.termsAccepted = g('s-terms').checked;
}

function bindTabs() {
  ROOT.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tab = btn.dataset.tab;
      render();
    });
  });
}

function bindSubmitEvents() {
  const L = t(state.lang);
  document.getElementById('s-pkg')?.addEventListener('input', (e) => {
    const err = validatePkg(e.target.value);
    const el = document.getElementById('s-pkg-msg');
    if (el) {
      el.textContent = err || 'Unique package name looks good.';
      el.style.color = err ? 'var(--danger)' : 'var(--accent)';
    }
  });

  const liveOg = () => {
    const titleEl = document.getElementById('sub-og-t');
    const descEl = document.getElementById('sub-og-d');
    if (titleEl) titleEl.textContent = `${document.getElementById('s-title')?.value || 'App Title'} APK v${document.getElementById('s-ver')?.value || '1.0.0'}`;
    if (descEl) descEl.textContent = document.getElementById('s-short')?.value || 'Short description preview.';
  };
  document.getElementById('s-title')?.addEventListener('input', liveOg);
  document.getElementById('s-ver')?.addEventListener('input', liveOg);
  document.getElementById('s-short')?.addEventListener('input', liveOg);

  document.getElementById('sub-icon-file')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    syncDraft();
    try {
      state.pendingIcon = await compressToJpegDataUrl(f, { maxW: 256, maxH: 256, quality: 0.76, cover: true, maxBytes: 35000 });
      showToast(`Icon compressed: ${formatBytes(state.pendingIcon.byteSize)}`);
      render();
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('sub-og-file')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    syncDraft();
    try {
      state.pendingOg = await compressToJpegDataUrl(f, { maxW: 1200, maxH: 630, quality: 0.65, cover: true, maxBytes: 85000 });
      showToast(`OG banner compressed: ${formatBytes(state.pendingOg.byteSize)}`);
      render();
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('sub-shots-file')?.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    syncDraft();
    const space = Math.max(0, 6 - state.pendingShots.length);
    for (const f of files.slice(0, space)) {
      try {
        const comp = await compressToJpegDataUrl(f, { maxW: 640, maxH: 1280, quality: 0.58, maxBytes: 70000 });
        state.pendingShots.push(comp);
      } catch (err) {
        showToast(err.message);
      }
    }
    render();
  });

  ROOT.querySelectorAll('[data-rm-shot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncDraft();
      state.pendingShots.splice(Number(btn.dataset.rmShot), 1);
      render();
    });
  });

  document.getElementById('btn-sub-cancel')?.addEventListener('click', () => {
    state.tab = 'submissions';
    render();
  });

  document.getElementById('sub-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    syncDraft();
    const pkgErr = validatePkg(state.draft.packageName);
    if (pkgErr) { showToast(pkgErr); return; }
    if (!state.draft.termsAccepted) { showToast('Please accept the Terms & Privacy Policy.'); return; }

    const btn = document.getElementById('btn-sub-save');
    btn.disabled = true;
    btn.textContent = 'Submitting...';
    try {
      const media = [];
      if (state.pendingIcon) media.push({ kind: 'icon', dataUrl: state.pendingIcon.dataUrl, byteSize: state.pendingIcon.byteSize });
      if (state.pendingOg) media.push({ kind: 'og', dataUrl: state.pendingOg.dataUrl, byteSize: state.pendingOg.byteSize });
      for (const s of state.pendingShots) {
        media.push({ kind: 'screenshot', dataUrl: s.dataUrl, byteSize: s.byteSize });
      }
      await createSubmission({
        ...state.draft,
        developerId: state.pubProfile.developerId,
        developerName: state.pubProfile.displayName,
        screenshotUrls: [],
      }, media);

      showToast(L.devSubmittedMsg);
      state.draft = emptyDraft();
      state.pendingIcon = null;
      state.pendingOg = null;
      state.pendingShots = [];
      state.submissions = await fetchMySubmissions();
      state.tab = 'submissions';
      render();
    } catch (err) {
      showToast(`Error: ${err.message}`);
      btn.disabled = false;
      btn.textContent = L.devSubmitBtn;
    }
  });
}

function render() {
  syncChrome();
  if (state.loading) return;
  if (!state.user) { renderSignIn(); return; }
  if (!state.pubProfile?.developerId) {
    ROOT.innerHTML = renderProfileForm(true);
    bindProfileForm();
    return;
  }
  if (state.tab === 'profile') {
    ROOT.innerHTML = `${renderTabs()}${renderProfileForm(false)}`;
    bindTabs();
    bindProfileForm();
    return;
  }
  if (state.tab === 'submit') {
    ROOT.innerHTML = renderSubmitForm();
    bindTabs();
    bindSubmitEvents();
    return;
  }
  ROOT.innerHTML = renderSubmissionsList();
  bindTabs();
  document.getElementById('btn-first-sub')?.addEventListener('click', () => {
    state.tab = 'submit';
    render();
  });
  ROOT.querySelectorAll('[data-del-sub]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await deletePendingSubmission(btn.dataset.delSub);
        showToast('Submission removed.');
        state.submissions = await fetchMySubmissions();
        render();
      } catch (err) {
        showToast(`Error: ${err.message}`);
      }
    });
  });
}

async function init() {
  document.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.lang = setLang(btn.dataset.lang);
      render();
    });
  });

  try {
    const res = await fetch(withBase(`data/apps.json?v=${Date.now()}`));
    if (res.ok) state.storeApps = await res.json();
  } catch {}

  watchAuth(async (user) => {
    state.user = user || null;
    if (user) {
      try {
        const [{ publicProfile, privateProfile }, subs] = await Promise.all([
          fetchDeveloperProfile(user.uid),
          fetchMySubmissions(),
        ]);
        state.pubProfile = publicProfile;
        state.privProfile = privateProfile;
        state.submissions = subs || [];
      } catch (err) {
        console.error(err);
      }
    }
    state.loading = false;
    render();
  }).catch(() => {
    state.loading = false;
    render();
  });
}

init();
