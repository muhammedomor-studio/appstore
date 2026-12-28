// Unified Google Login Console for App Store (MiniAppStoreBD).
// - Normal Google user -> Developer Console (Profile, Social Links, New/Update Submit, Low-KB JPEG compressor, My Submissions)
// - muhammedomor.dev@gmail.com (verified) -> Super Admin Console (Analytics KPIs, Approval Queue, Live App CRUD,
//   Reports, Developers Verified/Ban, Reviews moderation, Branding/Logo/OG upload, Settings, Blocked Keywords, Terms/Privacy, Banned Packages)

import {
  getLang, setLang, getTheme, themeIconSvg, toggleThemeAnimated, verifiedBadgeHtml,
  t, catLabel, reportLabel, REPORT_REASONS,
  DEFAULT_TERMS, DEFAULT_PRIVACY,
} from '/appstore/i18n.js?v=10';
import {
  ADMIN_EMAIL, PKG_REGEX, DEV_ID_REGEX, SOCIAL_KEYS,
  watchAuth, signInWithGoogle, signOutUser, formatAuthError, isAdminUser,
  compressImageToDataUrl, compressCover1200x630, computeSha256,
  uploadApkToWorker, notifyWorker, createTelegramLinkCode, fetchDevAnalytics,
  getStoreConfig, saveStoreConfig, getStoreAsset, saveStoreAsset,
  listAllAppsAdmin, listPublishedApps, listMyApps, setMyAppVisibility, ownerUpdateApp, deleteMyApp, adminSaveApp, adminSaveAppMediaItem, listAppMedia, adminDeleteAppMedia, adminDeleteApp, adminRollbackApp,
  listBannedPackages, banPackage, unbanPackage,
  getDeveloperProfile, getDeveloperPrivate, saveDeveloperProfile, listAllDevelopers, adminUpdateDeveloperFlags,
  getMyDeveloperInvite, adminListDeveloperInvites, adminCreateDeveloperInvite, adminDeleteDeveloperInvite, checkHandleAvailable,
  createSubmission, listMySubmissions, listAllSubmissions, listSubmissionMedia,
  updateSubmissionStatus, adminApproveAndPublishSubmission, deleteSubmission,
  listReviewsForPackages, replyToReview, listAllReviewsAdmin, deleteReview,
  listReportsAdmin, updateReportStatus, deleteReport,
  submitFeedback, listMyFeedback, listAllFeedbackAdmin, updateFeedbackAdmin, deleteFeedback,
} from '/appstore/firebase-client.js?v=16';

const BASE = '/appstore';

const VIOLATION_PRESETS = [
  'Gambling / Betting content',
  'Adult / Pornography content',
  'Malware / Scam / Phishing',
  'Copyright / Impersonation',
  'Broken APK / Invalid link',
  'Incomplete description or screenshots',
];

const state = {
  lang: getLang(),
  theme: getTheme(),
  user: null,
  authReady: false,
  authError: '',
  isAdmin: false,
  storeConfig: null,
  logoAsset: null,
  ogAsset: null,
  profile: null,
  priv: null,
  myInvite: null,
  mySubs: [],
  myApps: [],
  myReviews: [],
  myFeedbacks: [],
  devStats: null,
  myAppsFilter: 'all',
  myAppsQuery: '',
  reviewAppFilter: 'all',
  reviewStatusFilter: 'all',
  devEditingPkg: null,
  devEditIcon: null,
  devEditOg: null,
  devEditShots: [],
  devEditExistingMedia: [],
  pendingUpdatePkg: '',
  // Admin data
  allApps: [],
  allSubs: [],
  allDevs: [],
  allInvites: [],
  allReports: [],
  allReviews: [],
  allFeedbacks: [],
  bannedPkgs: [],
  queueFilter: 'all',
  tab: 'my',
  // Upload buffers (Developer submit)
  subIcon: null,
  subOg: null,
  subShots: [],
  subApkFile: null,
  tgLinkInfo: null,
  subType: 'new',
  subUpdateShowInfo: false,
  profAvatar: undefined,
  profCover: undefined,
  // Admin edit app
  editingPkg: null,
  editIcon: null,
  editOg: null,
  editShots: [],
  editExistingMedia: [],
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeImgSrc(val) {
  const s = String(val || '').trim();
  if (!s) return '';
  if (/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/i.test(s)) return s;
  if (/^https?:\/\//i.test(s) || s.startsWith('/appstore/')) return s;
  return '';
}

function showToast(msg, ms = 2800) {
  const old = document.querySelector('.toast');
  if (old) old.remove();
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

function submitDraftKey() {
  return `miniappstorebd_submit_draft_${state.user?.uid || 'anon'}`;
}

function loadSubmitDraft() {
  try {
    const raw = JSON.parse(localStorage.getItem(submitDraftKey()) || 'null');
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

function clearSubmitDraft() {
  try { localStorage.removeItem(submitDraftKey()); } catch {}
}

function writeSubmitDraft(draft) {
  try {
    localStorage.setItem(submitDraftKey(), JSON.stringify(draft));
    return true;
  } catch {
    // Fallback if screenshots exceed localStorage quota: keep text + icon + og
    try {
      localStorage.setItem(submitDraftKey(), JSON.stringify({ ...draft, subShots: [] }));
      return true;
    } catch {
      try {
        localStorage.setItem(submitDraftKey(), JSON.stringify({ ...draft, subIcon: null, subOg: null, subShots: [] }));
        return true;
      } catch {
        return false;
      }
    }
  }
}

function showBusy(title, sub = '', progress = null) {
  let el = document.getElementById('busy-overlay');
  if (!el) {
    el = document.createElement('div');
    el.id = 'busy-overlay';
    el.className = 'busy-overlay';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.innerHTML = `<div class="busy-card">
      <div class="busy-spinner" aria-hidden="true"></div>
      <p class="busy-title" id="busy-title"></p>
      <p class="busy-sub" id="busy-sub"></p>
      <div class="busy-progress" id="busy-prog" style="display:none;">
        <div class="progress-track"><div class="progress-fill" id="busy-fill" style="width:0%;"></div></div>
      </div>
    </div>`;
    document.body.appendChild(el);
  }
  updateBusy({ title, sub, progress });
}

function updateBusy({ title, sub, progress } = {}) {
  const tEl = document.getElementById('busy-title');
  const sEl = document.getElementById('busy-sub');
  const pEl = document.getElementById('busy-prog');
  const fEl = document.getElementById('busy-fill');
  if (tEl && title !== undefined) tEl.textContent = title;
  if (sEl && sub !== undefined) {
    sEl.textContent = sub;
    sEl.style.display = sub ? 'block' : 'none';
  }
  if (pEl && fEl && progress !== undefined) {
    if (progress === null) {
      pEl.style.display = 'none';
    } else {
      pEl.style.display = 'block';
      fEl.style.width = `${Math.max(2, Math.min(100, Number(progress) || 0))}%`;
    }
  }
}

function hideBusy() {
  document.getElementById('busy-overlay')?.remove();
}

async function withBusy(title, sub, fn) {
  showBusy(title, sub);
  try {
    return await fn();
  } finally {
    hideBusy();
  }
}

// ============================================================
// NON-BLOCKING BACKGROUND APK UPLOAD MANAGER
// ============================================================
const MAX_DIRECT_APK_BYTES = 520 * 1024 * 1024;
const bgJobs = new Map();
let bgJobSeq = 0;
let activeWakeLock = null;

function formatSpeed(bps) {
  if (!bps || bps <= 0) return '';
  if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(bps / 1024))} KB/s`;
}

function formatEta(sec) {
  if (!sec || sec <= 0) return '';
  if (sec < 60) return `~${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `~${m}m ${s}s` : `~${m}m`;
}

function hasActiveBgUpload() {
  for (const j of bgJobs.values()) {
    if (j.status === 'uploading' || j.status === 'saving' || j.status === 'preparing') return true;
  }
  return false;
}

async function syncWakeLock() {
  try {
    if (hasActiveBgUpload()) {
      if (!activeWakeLock && navigator.wakeLock?.request) {
        activeWakeLock = await navigator.wakeLock.request('screen');
        activeWakeLock.addEventListener('release', () => { activeWakeLock = null; });
      }
    } else if (activeWakeLock) {
      await activeWakeLock.release();
      activeWakeLock = null;
    }
  } catch {}
}

if (!window.__masUploadUnloadGuard) {
  window.__masUploadUnloadGuard = true;
  window.addEventListener('beforeunload', (ev) => {
    if (hasActiveBgUpload()) {
      ev.preventDefault();
      ev.returnValue = '';
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && hasActiveBgUpload()) syncWakeLock();
  });
}

function renderBgUploadDock() {
  let dock = document.getElementById('bg-upload-dock');
  if (bgJobs.size === 0) {
    if (dock) dock.remove();
    return;
  }
  if (!dock) {
    dock = document.createElement('div');
    dock.id = 'bg-upload-dock';
    dock.className = 'bg-upload-dock';
    dock.setAttribute('role', 'status');
    dock.setAttribute('aria-live', 'polite');
    document.body.appendChild(dock);
  }
  const bn = state.lang === 'bn';
  const jobs = [...bgJobs.values()].reverse();
  dock.innerHTML = jobs.map((j) => {
    const pct = Math.max(0, Math.min(100, Number(j.pct) || 0));
    const fillCls = j.status === 'error' || j.status === 'cancelled'
      ? ' error'
      : j.status === 'done'
        ? ' done'
        : '';
    const isBusy = j.status === 'preparing' || j.status === 'uploading' || j.status === 'saving';
    const titleLabel = `${j.title || j.packageName} v${j.version || ''}`.trim();
    return `
      <div class="bg-upload-item" data-bg-job="${esc(j.id)}">
        <div class="bg-upload-head">
          <div class="bg-upload-title">${esc(titleLabel)}</div>
          <span data-bg-pct="${esc(j.id)}" style="font-size:0.74rem;font-weight:700;color:var(--ink-muted);flex-shrink:0;">${j.status === 'done' ? '100%' : `${pct}%`}</span>
        </div>
        <div class="bg-upload-sub" data-bg-sub="${esc(j.id)}">${esc(j.sub || '')}</div>
        <div class="bg-upload-track">
          <div class="bg-upload-fill${fillCls}" data-bg-fill="${esc(j.id)}" style="width:${j.status === 'done' ? 100 : Math.max(2, pct)}%;"></div>
        </div>
        <div class="bg-upload-actions">
          ${isBusy ? `<button type="button" class="btn btn-outline btn-sm" data-bg-cancel="${esc(j.id)}">${bn ? 'বাতিল' : 'Cancel'}</button>` : ''}
          ${(j.status === 'error' || j.status === 'cancelled') ? `<button type="button" class="btn btn-primary btn-sm" data-bg-retry="${esc(j.id)}">${bn ? 'আবার চেষ্টা করুন' : 'Retry'}</button>` : ''}
          ${!isBusy ? `<button type="button" class="btn btn-outline btn-sm" data-bg-dismiss="${esc(j.id)}">${bn ? 'বন্ধ করুন' : 'Dismiss'}</button>` : ''}
        </div>
      </div>
    `;
  }).join('<hr style="border:none;border-top:1px solid var(--border);margin:4px 0;" />');

  dock.querySelectorAll('[data-bg-cancel]').forEach((b) => {
    b.addEventListener('click', () => {
      const job = bgJobs.get(b.dataset.bgCancel);
      if (job?.controller) job.controller.abort();
    });
  });
  dock.querySelectorAll('[data-bg-retry]').forEach((b) => {
    b.addEventListener('click', () => {
      const job = bgJobs.get(b.dataset.bgRetry);
      if (job) runBgJob(job);
    });
  });
  dock.querySelectorAll('[data-bg-dismiss]').forEach((b) => {
    b.addEventListener('click', () => {
      bgJobs.delete(b.dataset.bgDismiss);
      renderBgUploadDock();
      syncWakeLock();
    });
  });
}

function updateBgJobProgress(job) {
  const dock = document.getElementById('bg-upload-dock');
  if (!dock) { renderBgUploadDock(); return; }
  const pctEl = dock.querySelector(`[data-bg-pct="${job.id}"]`);
  const subEl = dock.querySelector(`[data-bg-sub="${job.id}"]`);
  const fillEl = dock.querySelector(`[data-bg-fill="${job.id}"]`);
  if (!pctEl || !subEl || !fillEl) { renderBgUploadDock(); return; }
  const pct = Math.max(0, Math.min(100, Number(job.pct) || 0));
  pctEl.textContent = `${pct}%`;
  subEl.textContent = job.sub || '';
  fillEl.style.width = `${Math.max(2, pct)}%`;
}

async function runBgJob(job) {
  const bn = job.bn;
  const ac = new AbortController();
  job.controller = ac;
  job.status = 'preparing';
  job.pct = 2;
  job.sub = bn ? 'আপলোড প্রস্তুত হচ্ছে... (অন্য ট্যাবে যেতে পারেন)' : 'Preparing upload... (you can switch tabs)';
  renderBgUploadDock();
  syncWakeLock();

  try {
    let sha = job.payload.sha256 || '';
    if (!sha && job.file.size <= 50 * 1024 * 1024) {
      try {
        sha = await computeSha256(job.file);
        job.payload.sha256 = sha;
      } catch {}
    }

    job.status = 'uploading';
    renderBgUploadDock();

    const up = await uploadApkToWorker({
      workerBaseUrl: job.workerBase,
      file: job.file,
      packageName: job.payload.packageName,
      version: job.payload.version,
      sha256: sha,
      maxRetries: 2,
      signal: ac.signal,
      onProgress: (pct, loaded, total, bps, etaSec, partIdx, partCount) => {
        const mbDone = (loaded / 1048576).toFixed(1);
        const mbTotal = (total / 1048576).toFixed(1);
        const spd = formatSpeed(bps);
        const eta = formatEta(etaSec);
        const partLbl = partCount > 1 ? ` · Part ${partIdx}/${partCount}` : '';
        const extra = [spd, eta].filter(Boolean).join(' · ');
        job.pct = pct;
        job.sub = `${mbDone} / ${mbTotal} MB${partLbl}${extra ? ` · ${extra}` : ''}`;
        updateBgJobProgress(job);
      },
      onRetry: (attempt, total, err) => {
        job.sub = bn
          ? `নেটওয়ার্ক সমস্যা, আবার চেষ্টা হচ্ছে (${attempt}/${total})...`
          : `Network issue, retrying (${attempt}/${total})...`;
        if (err?.message && attempt === total) job.sub = err.message;
        updateBgJobProgress(job);
      },
    });

    job.status = 'saving';
    job.pct = 99;
    job.sub = bn ? 'রিভিউতে পাঠানো হচ্ছে...' : 'Saving and submitting for review...';
    renderBgUploadDock();

    const res = await createSubmission({
      ...job.payload,
      downloadUrl: up.downloadUrl,
      releaseTag: up.releaseTag || '',
      releaseId: Number(up.releaseId || 0),
      sha256: up.sha256 || job.payload.sha256 || '',
      size: up.size || job.payload.size || `${(job.file.size / 1048576).toFixed(2)} MB`,
      mediaItems: job.mediaItems,
    });
    notifyWorker(job.workerBase, { type: 'submission', submissionId: res.submissionId });
    clearSubmitDraft();
    job.status = 'done';
    job.pct = 100;
    job.sub = bn ? 'সফলভাবে সাবমিট হয়েছে — রিভিউর জন্য অপেক্ষমান।' : 'Submitted successfully — waiting for review.';
    job.controller = null;
    renderBgUploadDock();
    syncWakeLock();

    if (state.user?.uid) {
      try {
        state.mySubs = await listMySubmissions(state.user.uid);
        if (state.tab === 'my') render();
      } catch {}
    }
    showToast(t(state.lang).underReviewNotice, 4500);
  } catch (err) {
    const cancelled = Boolean(err?.cancelled || ac.signal.aborted);
    job.status = cancelled ? 'cancelled' : 'error';
    job.controller = null;
    job.sub = cancelled
      ? (bn ? 'আপলোড বাতিল হয়েছে। আবার চেষ্টা করতে Retry চাপুন।' : 'Upload cancelled. Tap Retry to resume.')
      : (err?.message || (bn ? 'আপলোড ব্যর্থ হয়েছে। Retry চাপুন।' : 'Upload failed. Tap Retry.'));
    renderBgUploadDock();
    syncWakeLock();
    showToast(job.sub, 5000);
  }
}

function startBackgroundAppSubmit({ file, payload, mediaItems, workerBase, bn }) {
  const id = `job_${Date.now()}_${++bgJobSeq}`;
  const job = {
    id,
    title: payload.title || payload.packageName,
    packageName: payload.packageName,
    version: payload.version,
    file,
    payload,
    mediaItems,
    workerBase,
    bn,
    status: 'preparing',
    pct: 0,
    sub: '',
    controller: null,
  };
  bgJobs.set(id, job);
  renderBgUploadDock();
  showToast(
    bn
      ? 'ব্যাকগ্রাউন্ডে APK আপলোড শুরু হয়েছে — আপনি অন্য ট্যাবে যেতে পারেন।'
      : 'APK upload started in background — you can switch tabs.',
    4000
  );
  runBgJob(job);
}

function kbLabel(bytes) {
  return `${Math.max(1, Math.round((bytes || 0) / 1024))} KB`;
}

function getHashTab() {
  const h = location.hash.replace(/^#/, '').trim().toLowerCase();
  return h || '';
}

function switchTab(nextTab, replace = false) {
  state.tab = nextTab;
  state.editingPkg = null;
  state.devEditingPkg = null;
  const newHash = `#${nextTab}`;
  if (location.hash !== newHash) {
    if (replace) history.replaceState({}, '', newHash);
    else history.pushState({}, '', newHash);
  }
  render();
}

function syncChrome() {
  const L = t(state.lang);
  document.documentElement.lang = state.lang;
  document.documentElement.setAttribute('data-theme', state.theme);
  const titleEl = document.getElementById('console-brand-title');
  if (titleEl) {
    const isNarrow = window.innerWidth <= 520;
    if (state.isAdmin) titleEl.textContent = isNarrow ? 'Admin' : L.adminTitle;
    else titleEl.textContent = isNarrow ? 'Console' : L.consoleTitle;
  }
  document.querySelectorAll('.lang-btn').forEach((b) => b.classList.toggle('active', b.dataset.lang === state.lang));
  const themeBtn = document.getElementById('theme-toggle');
  if (themeBtn) themeBtn.innerHTML = themeIconSvg(state.theme);
  const slot = document.getElementById('auth-slot');
  if (slot) {
    if (state.user) {
      const name = (state.user.displayName || 'User').split(' ')[0];
      slot.innerHTML = `<button type="button" class="avatar-btn" id="con-signout" title="${esc(L.signOut)}">
        ${state.user.photoURL ? `<img src="${esc(state.user.photoURL)}" alt="" referrerpolicy="no-referrer" />` : ''}
        <span>${esc(name)}</span>
      </button>`;
      document.getElementById('con-signout')?.addEventListener('click', () => signOutUser());
    } else {
      slot.innerHTML = '';
    }
  }
}

function getCategories() {
  const raw = state.storeConfig?.categories;
  const list = Array.isArray(raw) && raw.length ? raw : ['Productivity', 'Media', 'Tools', 'Utilities', 'Education', 'Islamic', 'Games'];
  return list.filter((c) => c && c !== 'All');
}

async function loadWorkspace() {
  if (!state.user) return;
  state.isAdmin = isAdminUser(state.user);
  state.storeConfig = await getStoreConfig().catch(() => null);
  const [profile, priv, mySubs, myFeedbacks] = await Promise.all([
    getDeveloperProfile(state.user.uid).catch(() => null),
    getDeveloperPrivate(state.user.uid).catch(() => null),
    listMySubmissions(state.user.uid).catch(() => []),
    listMyFeedback(state.user.uid).catch(() => []),
  ]);
  state.profile = profile;
  state.priv = priv;
  state.mySubs = mySubs || [];
  state.myFeedbacks = myFeedbacks || [];
  state.myInvite = (!profile && !state.isAdmin && state.user.email)
    ? await getMyDeveloperInvite(state.user.email).catch(() => null)
    : null;
  try {
    state.myApps = await listMyApps(state.user.uid);
  } catch { state.myApps = []; }
  try {
    state.myReviews = (!state.isAdmin && state.myApps.length)
      ? await listReviewsForPackages(state.myApps.map((a) => a.packageName))
      : [];
  } catch { state.myReviews = []; }
  if (state.storeConfig?.workerBaseUrl) {
    fetchDevAnalytics(state.storeConfig.workerBaseUrl).then((ds) => {
      if (ds && ds.ok) {
        state.devStats = ds;
        if (!state.isAdmin && state.tab === 'my') render();
      }
    }).catch(() => {});
  }

  const hTab = getHashTab();
  if (state.isAdmin) {
    const allowed = ['analytics', 'queue', 'apps', 'reports', 'feedback', 'devs', 'reviews', 'settings', 'bans'];
    state.tab = allowed.includes(hTab) ? hTab : (allowed.includes(state.tab) ? state.tab : 'analytics');
    const [allApps, allSubs, allDevs, allInvites, allReports, allReviews, allFeedbacks, bannedPkgs, logoAsset, ogAsset] = await Promise.all([
      listAllAppsAdmin().catch(() => []),
      listAllSubmissions().catch(() => []),
      listAllDevelopers().catch(() => []),
      adminListDeveloperInvites().catch(() => []),
      listReportsAdmin().catch(() => []),
      listAllReviewsAdmin().catch(() => []),
      listAllFeedbackAdmin().catch(() => []),
      listBannedPackages().catch(() => []),
      getStoreAsset('logo').catch(() => null),
      getStoreAsset('default_og').catch(() => null),
    ]);
    state.allApps = allApps || [];
    state.allSubs = allSubs || [];
    state.allDevs = allDevs || [];
    state.allInvites = allInvites || [];
    state.allReports = allReports || [];
    state.allReviews = allReviews || [];
    state.allFeedbacks = allFeedbacks || [];
    state.bannedPkgs = bannedPkgs || [];
    state.logoAsset = logoAsset;
    state.ogAsset = ogAsset;
  } else {
    const allowed = ['my', 'reviews', 'submit', 'profile', 'feedback'];
    state.tab = allowed.includes(hTab) ? hTab : (allowed.includes(state.tab) ? state.tab : (state.profile ? 'my' : 'profile'));
  }
}

function renderLogin() {
  const root = document.getElementById('console-root');
  const bn = state.lang === 'bn';
  root.innerHTML = `
    <div class="panel" style="max-width:480px;margin:28px auto;text-align:center;padding:30px 22px;">
      <img src="/appstore/assets/logo.png" alt="App Store" style="width:68px;height:68px;border-radius:18px;margin:0 auto 14px;background:#000;" />
      <h1 style="margin:0 0 8px;font-size:1.5rem;">${bn ? 'App Store কনসোলে লগইন করুন' : 'Sign in to App Store Console'}</h1>
      <p style="margin:0 0 20px;color:var(--ink-muted);font-size:0.9rem;">
        ${bn
          ? 'Google অ্যাকাউন্ট দিয়ে লগইন করে আপনার ডেভেলপার প্রোফাইল তৈরি করুন ও Android APK সাবমিট করুন। কোনো আলাদা পাসওয়ার্ড বা টোকেন লাগে না।'
          : 'Sign in with Google to manage your developer profile and publish Android APKs. No password or token required.'}
      </p>
      ${state.authError ? `<div class="notice notice-error" style="margin-bottom:14px;text-align:left;">${esc(state.authError)}</div>` : ''}
      <button type="button" class="btn btn-primary" id="google-login-btn" style="width:100%;">
        ${bn ? 'Google দিয়ে লগইন করুন' : 'Continue with Google'}
      </button>
      <p style="margin:14px 0 0;font-size:0.78rem;color:var(--ink-muted);">
        <a href="${BASE}/publish/" style="text-decoration:underline;">${bn ? 'টার্মস ও প্রাইভেসি পলিসি দেখুন' : 'Read Terms & Privacy Policy'}</a>
      </p>
    </div>
  `;
  document.getElementById('google-login-btn')?.addEventListener('click', async () => {
    state.authError = '';
    try {
      await signInWithGoogle();
    } catch (err) {
      state.authError = formatAuthError(err, state.lang);
      renderLogin();
    }
  });
}

function render() {
  syncChrome();
  if (!state.authReady) return;
  if (!state.user) return renderLogin();
  const root = document.getElementById('console-root');
  if (state.isAdmin) renderAdminConsole(root);
  else renderDeveloperConsole(root);
}

// ============================================================
// DEVELOPER CONSOLE (Normal Google Users)
// ============================================================
function renderDeveloperConsole(root) {
  const bn = state.lang === 'bn';
  const myCount = Math.max(state.myApps.length, 0) + Math.max(state.mySubs.filter((s) => s.status !== 'approved').length, 0);
  const unrepliedCount = (state.myReviews || []).filter((r) => !String(r.developerReply || '').trim()).length;
  const tabs = [
    { key: 'my', label: bn ? `আমার অ্যাপ (${myCount})` : `My Apps (${myCount})` },
    { key: 'reviews', label: bn ? `রিভিউ${unrepliedCount ? ` (${unrepliedCount})` : ''}` : `Reviews${unrepliedCount ? ` (${unrepliedCount})` : ''}` },
    { key: 'submit', label: bn ? 'অ্যাপ সাবমিট' : 'Submit App' },
    { key: 'profile', label: bn ? 'প্রোফাইল ও বট' : 'Profile & Bot' },
    { key: 'feedback', label: bn ? 'ফিডব্যাক' : 'Feedback' },
  ];
  const bannedNotice = state.profile?.banned
    ? `<div class="notice notice-error" style="margin-bottom:14px;">${bn ? 'আপনার ডেভেলপার অ্যাকাউন্টটি স্থগিত করা হয়েছে।' : 'Your developer account has been suspended.'}</div>`
    : '';
  root.innerHTML = `
    ${bannedNotice}
    <div class="tabs-bar">
      ${tabs.map((tb) => `<button type="button" class="tab-btn ${state.tab === tb.key ? 'active' : ''}" data-con-tab="${tb.key}">${esc(tb.label)}</button>`).join('')}
    </div>
    <div id="con-body"></div>
  `;
  root.querySelectorAll('[data-con-tab]').forEach((b) => {
    b.addEventListener('click', () => switchTab(b.dataset.conTab));
  });
  const body = document.getElementById('con-body');
  if (state.tab === 'profile') renderDevProfileTab(body);
  else if (state.tab === 'submit') renderDevSubmitTab(body);
  else if (state.tab === 'reviews') renderDevReviewsTab(body);
  else if (state.tab === 'feedback') renderDevFeedbackTab(body);
  else renderDevMySubsTab(body);
}

function renderDevAnalyticsBlock(bn) {
  const pubApps = (state.myApps || []).filter((a) => a.status === 'published');
  const totalDl = state.devStats?.totalDownloads ?? pubApps.reduce((s, a) => s + Number(a.downloadCount || 0), 0);
  const rated = pubApps.filter((a) => Number(a.ratingCount || 0) > 0);
  const avgRating = state.devStats?.avgRating ?? (rated.length ? (rated.reduce((s, a) => s + Number(a.ratingAvg || 0), 0) / rated.length) : 0);
  const followers = Math.max(0, Number(state.profile?.followerCount || 0));
  const days = Array.isArray(state.devStats?.days) && state.devStats.days.length
    ? state.devStats.days
    : Array.from({ length: 7 }, (_, i) => ({
        date: new Date(Date.now() - (6 - i) * 86400000).toISOString().slice(0, 10),
        downloads: 0,
      }));
  const maxBar = Math.max(1, ...days.map((d) => Number(d.downloads || 0)));
  const topList = (state.devStats?.topApps && state.devStats.topApps.length)
    ? state.devStats.topApps
    : [...pubApps].sort((a, b) => Number(b.downloadCount || 0) - Number(a.downloadCount || 0)).slice(0, 5);
  const maxAppDl = Math.max(1, ...topList.map((a) => Number(a.downloadCount || 0)));

  return `<div class="panel" style="margin-bottom:16px;">
    <h2 style="margin:0 0 12px;font-size:1.1rem;">${bn ? 'অ্যানালিটিক্স ও ডাউনলোড রিপোর্ট' : 'Analytics & Download Trends'}</h2>
    <div class="kpi-grid">
      <div class="kpi-card"><div class="kpi-val">${totalDl.toLocaleString()}</div><div class="kpi-lbl">${bn ? 'মোট ডাউনলোড' : 'Total Downloads'}</div></div>
      <div class="kpi-card"><div class="kpi-val">${pubApps.length}</div><div class="kpi-lbl">${bn ? 'লাইভ অ্যাপ' : 'Live Apps'}</div></div>
      <div class="kpi-card"><div class="kpi-val">${avgRating > 0 ? `★ ${Number(avgRating).toFixed(1)}` : '—'}</div><div class="kpi-lbl">${bn ? 'গড় রেটিং' : 'Avg Rating'}</div></div>
      <div class="kpi-card"><div class="kpi-val">${followers.toLocaleString()}</div><div class="kpi-lbl">${bn ? 'ফলোয়ার' : 'Followers'}</div></div>
    </div>
    <div style="font-size:0.84rem;font-weight:600;color:var(--ink-secondary);">${bn ? 'গত ৭ দিনের ডাউনলোড' : 'Last 7 days downloads'}</div>
    <div class="analytics-chart" role="img" aria-label="7-day download trend">
      ${days.map((d) => {
        const val = Number(d.downloads || 0);
        const pct = Math.round((val / maxBar) * 100);
        const lbl = String(d.date || '').slice(5);
        return `<div class="bar-col">
          <div class="bar-val">${val > 0 ? val : ''}</div>
          <div class="bar-track"><div class="bar-fill" style="height:${val > 0 ? Math.max(8, pct) : 4}%;"></div></div>
          <div class="bar-lbl">${esc(lbl)}</div>
        </div>`;
      }).join('')}
    </div>
    ${topList.length ? `
      <div style="margin-top:16px;">
        <div style="font-size:0.84rem;font-weight:600;color:var(--ink-secondary);">${bn ? 'জনপ্রিয় অ্যাপসমূহ' : 'Top Apps'}</div>
        <div class="top-apps-bars">
          ${topList.map((a) => {
            const cnt = Number(a.downloadCount || 0);
            const pct = Math.round((cnt / maxAppDl) * 100);
            return `<div class="top-app-item">
              <div class="top-app-head"><span>${esc(a.title || a.packageName)}</span><span class="mono">${cnt.toLocaleString()}</span></div>
              <div class="top-app-track"><div class="top-app-fill" style="width:${cnt > 0 ? Math.max(4, pct) : 0}%;"></div></div>
            </div>`;
          }).join('')}
        </div>
      </div>
    ` : ''}
  </div>`;
}

let activeDeleteCountdownTimer = null;
let activeDeleteCountdownEsc = null;

function clearDeleteCountdownModal() {
  if (activeDeleteCountdownTimer) {
    clearInterval(activeDeleteCountdownTimer);
    activeDeleteCountdownTimer = null;
  }
  if (activeDeleteCountdownEsc) {
    document.removeEventListener('keydown', activeDeleteCountdownEsc);
    activeDeleteCountdownEsc = null;
  }
  document.getElementById('delete-app-countdown-modal')?.remove();
}

function openDeleteAppCountdownModal(app) {
  clearDeleteCountdownModal();
  const bn = state.lang === 'bn';
  const pkg = String(app?.packageName || '').toLowerCase();
  const title = String(app?.title || pkg);
  const TOTAL_SEC = 30;
  let remaining = TOTAL_SEC;
  let deleting = false;

  const backdrop = document.createElement('div');
  backdrop.id = 'delete-app-countdown-modal';
  backdrop.className = 'modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', 'del-cd-title');
  backdrop.innerHTML = `
    <div class="modal-box delete-countdown-box">
      <h3 id="del-cd-title" style="color:var(--danger);">${bn ? 'অ্যাপটি স্থায়ীভাবে ডিলিট করবেন?' : 'Permanently delete this app?'}</h3>
      <div class="notice notice-error" style="margin:10px 0 14px;font-weight:500;">
        ${bn
          ? `সতর্কবার্তা: নিচের কাউন্টডাউন শেষ হলে <strong>${esc(title)}</strong> (<span class="mono">${esc(pkg)}</span>) অ্যাপটি স্থায়ীভাবে মুছে ফেলা হবে। ডিলিট হয়ে গেলে এটি আর কখনোই ফিরিয়ে আনা যাবে না!`
          : `Warning: When the countdown ends, <strong>${esc(title)}</strong> (<span class="mono">${esc(pkg)}</span>) will be permanently deleted. This action cannot be undone and it cannot be restored!`}
      </div>
      <div class="delete-countdown-display">
        <div class="delete-countdown-num" id="del-cd-num">${remaining}</div>
        <div style="font-size:0.86rem;color:var(--ink-muted);" id="del-cd-label">
          ${bn ? `${remaining} সেকেন্ড পরে অটোমেটিক ডিলিট হবে...` : `Deleting automatically in ${remaining}s...`}
        </div>
        <div class="delete-countdown-track" aria-hidden="true">
          <div class="delete-countdown-fill" id="del-cd-fill" style="width:100%;"></div>
        </div>
      </div>
      <div class="modal-actions" style="justify-content:space-between;align-items:center;">
        <span style="font-size:0.78rem;color:var(--ink-muted);">${bn ? 'বাতিল করতে এখনই চাপুন' : 'Cancel anytime before 0s'}</span>
        <button type="button" class="btn btn-outline" id="del-cd-cancel">${bn ? 'বাতিল করুন' : 'Cancel'}</button>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);

  const numEl = document.getElementById('del-cd-num');
  const lblEl = document.getElementById('del-cd-label');
  const fillEl = document.getElementById('del-cd-fill');
  const cancelBtn = document.getElementById('del-cd-cancel');

  const cancelNow = () => {
    if (deleting) return;
    clearDeleteCountdownModal();
    showToast(bn ? 'ডিলিট বাতিল করা হয়েছে।' : 'Deletion cancelled.');
  };

  cancelBtn?.addEventListener('click', cancelNow);
  backdrop.addEventListener('click', (ev) => {
    if (ev.target === backdrop) cancelNow();
  });
  activeDeleteCountdownEsc = (ev) => {
    if (ev.key === 'Escape') cancelNow();
  };
  document.addEventListener('keydown', activeDeleteCountdownEsc);

  const executeDelete = async () => {
    deleting = true;
    if (activeDeleteCountdownTimer) {
      clearInterval(activeDeleteCountdownTimer);
      activeDeleteCountdownTimer = null;
    }
    if (cancelBtn) {
      cancelBtn.disabled = true;
      cancelBtn.textContent = bn ? 'ডিলিট হচ্ছে...' : 'Deleting...';
    }
    if (numEl) numEl.textContent = '0';
    if (fillEl) fillEl.style.width = '0%';
    if (lblEl) lblEl.textContent = bn ? 'স্থায়ীভাবে ডিলিট করা হচ্ছে...' : 'Deleting permanently...';
    try {
      await deleteMyApp(pkg, state.storeConfig?.workerBaseUrl || '');
      state.myApps = await listMyApps(state.user.uid);
      clearDeleteCountdownModal();
      showToast(bn ? 'অ্যাপটি স্থায়ীভাবে ডিলিট করা হয়েছে।' : 'App permanently deleted.', 3600);
      render();
    } catch (err) {
      deleting = false;
      clearDeleteCountdownModal();
      showToast(err.message || (bn ? 'ডিলিট ব্যর্থ হয়েছে।' : 'Delete failed.'), 4000);
    }
  };

  activeDeleteCountdownTimer = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      executeDelete();
      return;
    }
    if (numEl) numEl.textContent = String(remaining);
    if (lblEl) {
      lblEl.textContent = bn
        ? `${remaining} সেকেন্ড পরে অটোমেটিক ডিলিট হবে...`
        : `Deleting automatically in ${remaining}s...`;
    }
    if (fillEl) {
      fillEl.style.width = `${Math.max(0, Math.round((remaining / TOTAL_SEC) * 100))}%`;
    }
  }, 1000);
}

function devAppIconSrc(app) {
  const workerBase = String(state.storeConfig?.workerBaseUrl || '').replace(/\/+$/, '');
  const direct = safeImgSrc(app?.iconUrl || '');
  if (direct) return direct;
  if (workerBase && app?.packageName) return `${workerBase}/media/app/${encodeURIComponent(app.packageName)}/icon`;
  return '';
}

function renderDevAppEditor(body) {
  const bn = state.lang === 'bn';
  const existing = (state.myApps || []).find((a) => a.packageName === state.devEditingPkg);
  if (!existing || existing.status === 'banned') {
    state.devEditingPkg = null;
    return renderDevMySubsTab(body);
  }
  const cats = getCategories();
  const curIcon = safeImgSrc(state.devEditIcon?.dataUrl || state.devEditExistingMedia.find((m) => m.kind === 'icon')?.dataUrl || devAppIconSrc(existing));
  const curOg = safeImgSrc(state.devEditOg?.dataUrl || state.devEditExistingMedia.find((m) => m.kind === 'og')?.dataUrl || existing.ogImageUrl || '');
  body.innerHTML = `<div class="panel">
    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:14px;">
      <div>
        <h2 style="margin:0;font-size:1.18rem;">${bn ? `অ্যাপ এডিট: ${esc(existing.title)}` : `Edit App: ${esc(existing.title)}`}</h2>
        <div class="mono" style="font-size:0.76rem;color:var(--ink-muted);margin-top:2px;">${esc(existing.packageName)} · v${esc(existing.version || '1.0.0')}</div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" class="btn btn-outline btn-sm" id="dev-edit-update-apk">${bn ? 'নতুন APK আপডেট' : 'Update APK'}</button>
        <button type="button" class="btn btn-outline btn-sm" id="dev-edit-cancel">${bn ? '← ফিরে যান' : '← Back'}</button>
      </div>
    </div>
    <div class="notice" style="margin-bottom:14px;font-size:0.82rem;">
      ${bn
        ? 'এখান থেকে নাম, বর্ণনা, ক্যাটাগরি, ট্যাগ, চ্যাঞ্জলগ, আইকন, ব্যানার ও স্ক্রিনশট সরাসরি আপডেট করতে পারবেন। নতুন APK ফাইল বা ভার্সন আপলোড করতে “নতুন APK আপডেট” বাটনে যান।'
        : 'Update title, descriptions, category, tags, changelog, icon, banner, and screenshots directly. To upload a new APK version, click “Update APK”.'}
    </div>
    <form id="dev-app-edit-form">
      <div class="form-grid">
        <div class="form-group">
          <label>${bn ? 'অ্যাপের নাম *' : 'App Title *'}</label>
          <input class="input" id="de-title" required maxlength="80" value="${esc(existing.title || '')}" />
        </div>
        <div class="form-group">
          <label>${bn ? 'ক্যাটাগরি' : 'Category'}</label>
          <select class="select" id="de-cat">${cats.map((c) => `<option value="${esc(c)}" ${existing.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
        </div>
        <div class="form-group full">
          <label>${bn ? 'সংক্ষিপ্ত বর্ণনা * (সর্বোচ্চ ১৬০ অক্ষর)' : 'Short Description * (max 160 chars)'}</label>
          <input class="input" id="de-short" required maxlength="160" value="${esc(existing.shortDesc || '')}" />
        </div>
        <div class="form-group full">
          <label>${bn ? 'বিস্তারিত বর্ণনা' : 'Full Description'}</label>
          <textarea class="textarea" id="de-full" maxlength="4000">${esc(existing.fullDesc || '')}</textarea>
        </div>
        <div class="form-group full">
          <label>${bn ? 'কী নতুন / Changelog' : "What's New / Changelog"}</label>
          <textarea class="textarea" id="de-change" maxlength="1500" style="min-height:76px;">${esc(existing.changelog || '')}</textarea>
        </div>
        <div class="form-group">
          <label>${bn ? 'ট্যাগসমূহ (কমা দিয়ে)' : 'Tags (comma separated)'}</label>
          <input class="input" id="de-tags" maxlength="200" value="${esc(Array.isArray(existing.tags) ? existing.tags.join(', ') : '')}" placeholder="utility, offline, fast" />
        </div>
        <div class="form-group">
          <label>${bn ? 'সর্বনিম্ন Android' : 'Min Android'}</label>
          <input class="input" id="de-min" maxlength="40" value="${esc(existing.minAndroid || 'Android 7.0+')}" />
        </div>
        <div class="form-group full" style="display:flex;flex-wrap:wrap;flex-direction:row;gap:16px;align-items:center;">
          <label style="display:flex;align-items:center;gap:6px;"><input type="checkbox" id="de-offline" ${existing.offline ? 'checked' : ''} /> ${bn ? 'অফলাইনে চলে' : 'Works offline'}</label>
          <label style="display:flex;align-items:center;gap:6px;"><input type="checkbox" id="de-noads" ${existing.noAds ? 'checked' : ''} /> ${bn ? 'বিজ্ঞাপনমুক্ত' : 'No ads'}</label>
          <label style="display:flex;align-items:center;gap:6px;">
            <span>${bn ? 'দৃশ্যমানতা:' : 'Visibility:'}</span>
            <select class="select" id="de-status" style="width:auto;padding:5px 10px;">
              <option value="published" ${existing.status === 'published' ? 'selected' : ''}>${bn ? 'লাইভ (Published)' : 'Published'}</option>
              <option value="hidden" ${existing.status === 'hidden' ? 'selected' : ''}>${bn ? 'হাইড (Hidden)' : 'Hidden'}</option>
            </select>
          </label>
        </div>
        <div class="form-group">
          <label>${bn ? 'নতুন আইকন আপলোড (ঐচ্ছিক)' : 'Replace Icon (optional)'}</label>
          <input type="file" class="input" id="de-icon-file" accept="image/*" />
          <span class="form-hint" id="de-icon-hint">${curIcon ? (bn ? 'বর্তমান আইকন সেট আছে।' : 'Current icon loaded.') : ''}</span>
        </div>
        <div class="form-group">
          <label>${bn ? 'শেয়ার ব্যানার (1200×630)' : 'Share Banner / OG Image (1200×630)'}</label>
          <input type="file" class="input" id="de-og-file" accept="image/*" />
          <span class="form-hint" id="de-og-hint">${curOg ? (bn ? 'বর্তমান ব্যানার সেট আছে।' : 'Current banner loaded.') : ''}</span>
        </div>
        <div class="form-group full">
          <label>${bn ? 'নতুন স্ক্রিনশট যোগ করুন (সর্বোচ্চ ৬টি)' : 'Add Screenshots (up to 6)'}</label>
          <input type="file" class="input" id="de-shots-file" accept="image/*" multiple />
          <span class="form-hint" id="de-shots-hint"></span>
        </div>
      </div>

      ${(curIcon || curOg) ? `
        <div style="display:flex;flex-wrap:wrap;gap:14px;align-items:flex-start;margin-top:14px;">
          ${curIcon ? `<div><div style="font-size:0.78rem;color:var(--ink-muted);margin-bottom:4px;">${bn ? 'আইকন প্রিভিউ' : 'Icon Preview'}</div><img id="de-icon-prev" src="${esc(curIcon)}" alt="" style="width:68px;height:68px;border-radius:16px;object-fit:cover;border:1px solid var(--border);background:var(--surface-muted);" /></div>` : ''}
          ${curOg ? `<div class="og-preview" style="max-width:300px;"><img class="og-preview-img" id="de-og-prev" src="${esc(curOg)}" alt="" /><div class="og-preview-body"><p class="og-preview-domain">omor.is-a.dev</p><p class="og-preview-title" id="de-og-title">${esc(existing.title)} — App Store</p><p class="og-preview-desc" id="de-og-desc">${esc(existing.shortDesc || '')}</p></div></div>` : ''}
        </div>
      ` : ''}

      ${state.devEditExistingMedia.length ? `
        <div style="margin-top:14px;">
          <div style="font-size:0.82rem;font-weight:600;">${bn ? `সংরক্ষিত মিডিয়া (${state.devEditExistingMedia.length})` : `Stored Media (${state.devEditExistingMedia.length})`}</div>
          <div class="shot-admin-grid">
            ${state.devEditExistingMedia.map((m) => `<div class="shot-admin-item"><img src="${esc(safeImgSrc(m.dataUrl))}" alt="" /><div class="shot-admin-foot"><span>${esc(m.kind)}</span><button type="button" data-dev-del-media="${esc(m.id)}" title="Delete" style="border:none;background:none;color:var(--danger);cursor:pointer;font-weight:700;font-size:1rem;">×</button></div></div>`).join('')}
          </div>
        </div>
      ` : ''}

      ${state.devEditShots.length ? `
        <div style="margin-top:12px;">
          <div style="font-size:0.82rem;font-weight:600;">${bn ? `নতুন স্ক্রিনশট (${state.devEditShots.length})` : `New Screenshots (${state.devEditShots.length})`}</div>
          <div class="shot-admin-grid">
            ${state.devEditShots.map((s, idx) => `<div class="shot-admin-item"><img src="${esc(safeImgSrc(s.dataUrl))}" alt="" /><div class="shot-admin-foot"><span>+${idx + 1}</span><button type="button" data-dev-drop-shot="${idx}" style="border:none;background:none;color:var(--danger);cursor:pointer;font-weight:700;font-size:1rem;">×</button></div></div>`).join('')}
          </div>
        </div>
      ` : ''}

      <div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:18px;align-items:center;">
        <button type="submit" class="btn btn-primary">${bn ? 'পরিবর্তন সেভ করুন' : 'Save Changes'}</button>
        <button type="button" class="btn btn-outline" id="dev-edit-cancel-2">${bn ? 'বাতিল' : 'Cancel'}</button>
      </div>
    </form>
  </div>`;

  const closeEditor = () => {
    state.devEditingPkg = null;
    state.devEditIcon = null;
    state.devEditOg = null;
    state.devEditShots = [];
    state.devEditExistingMedia = [];
    render();
  };
  document.getElementById('dev-edit-cancel')?.addEventListener('click', closeEditor);
  document.getElementById('dev-edit-cancel-2')?.addEventListener('click', closeEditor);
  document.getElementById('dev-edit-update-apk')?.addEventListener('click', () => {
    state.pendingUpdatePkg = existing.packageName;
    state.subType = 'update';
    state.subUpdateShowInfo = false;
    state.devEditingPkg = null;
    switchTab('submit');
  });

  document.getElementById('de-title')?.addEventListener('input', (e) => {
    const el = document.getElementById('de-og-title');
    if (el) el.textContent = `${e.target.value || existing.title} — App Store`;
  });
  document.getElementById('de-short')?.addEventListener('input', (e) => {
    const el = document.getElementById('de-og-desc');
    if (el) el.textContent = e.target.value || '';
  });

  document.getElementById('de-icon-file')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      state.devEditIcon = await compressImageToDataUrl(f, { maxW: 320, maxH: 320, maxBytes: 55000, quality: 0.78 });
      document.getElementById('de-icon-hint').textContent = `Compressed: ${Math.round(state.devEditIcon.byteSize / 1024)} KB`;
      const prev = document.getElementById('de-icon-prev');
      if (prev) prev.src = state.devEditIcon.dataUrl;
    } catch (err) { showToast(err.message); }
  });
  document.getElementById('de-og-file')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      state.devEditOg = await compressCover1200x630(f, 95000);
      document.getElementById('de-og-hint').textContent = `Compressed 1200×630: ${Math.round(state.devEditOg.byteSize / 1024)} KB`;
      const prev = document.getElementById('de-og-prev');
      if (prev) prev.src = state.devEditOg.dataUrl;
    } catch (err) { showToast(err.message); }
  });
  document.getElementById('de-shots-file')?.addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])].slice(0, 6);
    if (!files.length) return;
    try {
      for (const f of files) {
        const c = await compressImageToDataUrl(f, { maxW: 720, maxH: 1280, maxBytes: 90000, quality: 0.75 });
        state.devEditShots.push(c);
      }
      render();
    } catch (err) { showToast(err.message); }
  });
  body.querySelectorAll('[data-dev-drop-shot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.devEditShots.splice(Number(btn.dataset.devDropShot), 1);
      render();
    });
  });
  body.querySelectorAll('[data-dev-del-media]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm(bn ? 'এই ছবিটি মুছে ফেলবেন?' : 'Delete this media item?')) return;
      try {
        await adminDeleteAppMedia(existing.packageName, btn.dataset.devDelMedia);
        state.devEditExistingMedia = await listAppMedia(existing.packageName);
        render();
      } catch (err) { showToast(err.message || (bn ? 'মুছে ফেলা যায়নি।' : 'Could not delete media.')); }
    });
  });

  document.getElementById('dev-app-edit-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const pkg = existing.packageName;
    try {
      await withBusy(bn ? 'পরিবর্তন সেভ হচ্ছে...' : 'Saving changes...', '', async () => {
        await ownerUpdateApp(pkg, {
          title: document.getElementById('de-title').value.trim(),
          category: document.getElementById('de-cat').value,
          shortDesc: document.getElementById('de-short').value.trim(),
          fullDesc: document.getElementById('de-full').value.trim(),
          changelog: document.getElementById('de-change').value.trim(),
          tags: document.getElementById('de-tags').value,
          minAndroid: document.getElementById('de-min').value.trim(),
          offline: document.getElementById('de-offline').checked,
          noAds: document.getElementById('de-noads').checked,
          status: document.getElementById('de-status').value,
        });
        if (state.devEditIcon) {
          await adminSaveAppMediaItem(pkg, 'icon', { kind: 'icon', order: 0, ...state.devEditIcon });
        }
        if (state.devEditOg) {
          await adminSaveAppMediaItem(pkg, 'og', { kind: 'og', order: 0, ...state.devEditOg });
        }
        const shotBase = state.devEditExistingMedia.filter((m) => m.kind === 'screenshot').length;
        for (let i = 0; i < state.devEditShots.length; i++) {
          await adminSaveAppMediaItem(pkg, `shot_${Date.now()}_${i}`, { kind: 'screenshot', order: shotBase + i + 1, ...state.devEditShots[i] });
        }
        state.myApps = await listMyApps(state.user.uid);
      });
      showToast(bn ? 'অ্যাপ সফলভাবে আপডেট হয়েছে!' : 'App updated successfully!');
      closeEditor();
    } catch (err) {
      showToast(err.message || (bn ? 'আপডেট ব্যর্থ হয়েছে।' : 'Update failed.'), 4200);
    }
  });
}

function renderDevReviewsTab(body) {
  const bn = state.lang === 'bn';
  const myApps = state.myApps || [];
  const allReviews = state.myReviews || [];
  const appByPkg = new Map(myApps.map((a) => [a.packageName, a]));
  const totalCount = allReviews.length;
  const unrepliedCount = allReviews.filter((r) => !String(r.developerReply || '').trim()).length;
  const avgRating = totalCount
    ? (allReviews.reduce((s, r) => s + Number(r.rating || 0), 0) / totalCount).toFixed(1)
    : '—';

  const filtered = allReviews.filter((r) => {
    if (state.reviewAppFilter !== 'all' && r.packageName !== state.reviewAppFilter) return false;
    const hasReply = Boolean(String(r.developerReply || '').trim());
    if (state.reviewStatusFilter === 'unreplied' && hasReply) return false;
    if (state.reviewStatusFilter === 'replied' && !hasReply) return false;
    return true;
  });

  const formatDate = (ts) => {
    const sec = ts?.seconds || 0;
    if (!sec) return '';
    try { return new Date(sec * 1000).toLocaleDateString(bn ? 'bn-BD' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric' }); } catch { return ''; }
  };

  body.innerHTML = `
    <div class="panel" style="margin-bottom:16px;">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;">
        <div>
          <h2 style="margin:0;font-size:1.15rem;">${bn ? 'ইউজার রিভিউ ও রিপ্লাই' : 'User Reviews & Replies'}</h2>
          <p style="margin:2px 0 0;font-size:0.82rem;color:var(--ink-muted);">
            ${bn ? 'আপনার অ্যাপে আসা রিভিউ দেখুন এবং সরাসরি অফিসিয়াল রিপ্লাই দিন।' : 'Respond directly to users reviewing your apps.'}
          </p>
        </div>
        <button type="button" class="btn btn-outline btn-sm" id="dev-rev-refresh">${bn ? 'রিফ্রেশ' : 'Refresh'}</button>
      </div>
      <div class="kpi-grid" style="margin-bottom:14px;">
        <div class="kpi-card"><div class="kpi-val">${totalCount}</div><div class="kpi-lbl">${bn ? 'মোট রিভিউ' : 'Total Reviews'}</div></div>
        <div class="kpi-card"><div class="kpi-val">${avgRating === '—' ? '—' : `★ ${avgRating}`}</div><div class="kpi-lbl">${bn ? 'গড় রেটিং' : 'Avg Rating'}</div></div>
        <div class="kpi-card"><div class="kpi-val" style="${unrepliedCount ? 'color:var(--warn);' : ''}">${unrepliedCount}</div><div class="kpi-lbl">${bn ? 'রিপ্লাই বাকি' : 'Needs Reply'}</div></div>
      </div>
      <div class="dev-toolbar">
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          ${[
            { k: 'all', l: bn ? `সব (${totalCount})` : `All (${totalCount})` },
            { k: 'unreplied', l: bn ? `রিপ্লাই বাকি (${unrepliedCount})` : `Needs Reply (${unrepliedCount})` },
            { k: 'replied', l: bn ? `রিপ্লাই দেওয়া (${totalCount - unrepliedCount})` : `Replied (${totalCount - unrepliedCount})` },
          ].map((f) => `<button type="button" class="sort-btn ${state.reviewStatusFilter === f.k ? 'active' : ''}" data-rv-status="${f.k}">${esc(f.l)}</button>`).join('')}
        </div>
        ${myApps.length > 1 ? `
          <select class="select" id="dev-rev-app-filter" style="width:auto;min-width:170px;padding:7px 10px;font-size:0.84rem;">
            <option value="all">${bn ? 'সব অ্যাপ' : 'All Apps'}</option>
            ${myApps.map((a) => `<option value="${esc(a.packageName)}" ${state.reviewAppFilter === a.packageName ? 'selected' : ''}>${esc(a.title || a.packageName)}</option>`).join('')}
          </select>
        ` : ''}
      </div>
    </div>

    ${filtered.length === 0 ? `<div class="empty-state">
      <h3 style="margin:0 0 6px;">${totalCount === 0 ? (bn ? 'এখনো কোনো রিভিউ আসেনি' : 'No reviews yet') : (bn ? 'এই ফিল্টারে কোনো রিভিউ নেই' : 'No reviews match this filter')}</h3>
      <p style="margin:0;color:var(--ink-muted);font-size:0.86rem;">${bn ? 'ইউজাররা আপনার অ্যাপে রিভিউ দিলে এখানে দেখা যাবে।' : 'User reviews on your apps will appear here.'}</p>
    </div>` : `
      <div class="dev-reviews-list">
        ${filtered.map((r) => {
          const app = appByPkg.get(r.packageName);
          const stars = '★'.repeat(Math.max(0, Math.min(5, Number(r.rating || 0)))) + '☆'.repeat(Math.max(0, 5 - Math.max(0, Math.min(5, Number(r.rating || 0)))));
          const hasReply = Boolean(String(r.developerReply || '').trim());
          const dateTxt = formatDate(r.updatedAt || r.createdAt);
          return `<div class="panel dev-review-card">
            <div class="dev-review-head">
              <div>
                <div style="font-weight:700;font-size:0.94rem;">${esc(r.userName || 'User')} <span style="color:#d97706;font-size:0.86rem;letter-spacing:1px;">${stars}</span></div>
                <div class="mono" style="font-size:0.74rem;color:var(--ink-muted);">${esc(app?.title || r.packageName)} · ${esc(r.packageName)}${dateTxt ? ` · ${esc(dateTxt)}` : ''}</div>
              </div>
              <span class="dev-chip ${hasReply ? 'chip-live' : 'chip-warn'}">${hasReply ? (bn ? 'রিপ্লাই দেওয়া' : 'Replied') : (bn ? 'রিপ্লাই বাকি' : 'Needs reply')}</span>
            </div>
            <p style="margin:10px 0 12px;font-size:0.9rem;line-height:1.5;color:var(--ink);">${esc(r.comment || (bn ? '(কোনো মন্তব্য লেখা হয়নি)' : '(No written comment)'))}</p>
            <div class="dev-reply-box">
              <textarea class="textarea" data-rev-input="${esc(r.id)}" maxlength="600" style="min-height:66px;font-size:0.85rem;" placeholder="${bn ? 'ইউজারের জন্য আপনার অফিসিয়াল রিপ্লাই লিখুন...' : 'Write your official developer reply...'}">${esc(r.developerReply || '')}</textarea>
              <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-top:8px;">
                <span style="font-size:0.75rem;color:var(--ink-muted);">${bn ? 'রিপ্লাইটি স্টোর পেজে “Developer Reply” হিসেবে দেখা যাবে।' : 'Shown publicly on the app page as “Developer Reply”.'}</span>
                <button type="button" class="btn btn-primary btn-sm" data-rev-save="${esc(r.id)}">${hasReply ? (bn ? 'রিপ্লাই আপডেট' : 'Update Reply') : (bn ? 'রিপ্লাই পাঠান' : 'Send Reply')}</button>
              </div>
            </div>
          </div>`;
        }).join('')}
      </div>
    `}
  `;

  document.getElementById('dev-rev-refresh')?.addEventListener('click', async () => {
    try {
      await withBusy(bn ? 'রিভিউ লোড হচ্ছে...' : 'Refreshing reviews...', '', async () => {
        state.myReviews = await listReviewsForPackages((state.myApps || []).map((a) => a.packageName));
      });
      render();
    } catch (err) {
      showToast(err.message || (bn ? 'রিফ্রেশ ব্যর্থ।' : 'Refresh failed.'));
    }
  });
  body.querySelectorAll('[data-rv-status]').forEach((b) => {
    b.addEventListener('click', () => { state.reviewStatusFilter = b.dataset.rvStatus; render(); });
  });
  document.getElementById('dev-rev-app-filter')?.addEventListener('change', (e) => {
    state.reviewAppFilter = e.target.value;
    render();
  });
  body.querySelectorAll('[data-rev-save]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const rid = btn.dataset.revSave;
      const inp = body.querySelector(`[data-rev-input="${CSS.escape(rid)}"]`);
      const text = String(inp?.value || '').trim();
      try {
        await withBusy(bn ? 'রিপ্লাই সেভ হচ্ছে...' : 'Saving reply...', '', async () => {
          await replyToReview(rid, text);
          const target = state.myReviews.find((x) => x.id === rid);
          if (target) target.developerReply = text;
        });
        showToast(text ? (bn ? 'রিপ্লাই সেভ হয়েছে!' : 'Reply saved!') : (bn ? 'রিপ্লাই মুছে ফেলা হয়েছে।' : 'Reply cleared.'));
        render();
      } catch (err) {
        showToast(err.message || (bn ? 'রিপ্লাই সেভ করা যায়নি।' : 'Could not save reply.'), 4000);
      }
    });
  });
}

function renderDevMySubsTab(body) {
  if (state.devEditingPkg) return renderDevAppEditor(body);
  const bn = state.lang === 'bn';
  const L = t(state.lang);
  const analyticsHtml = (state.myApps?.length || state.profile) ? renderDevAnalyticsBlock(bn) : '';
  const allMyApps = [...(state.myApps || [])].sort((a, b) => {
    const order = { published: 0, hidden: 1, banned: 2 };
    return (order[a.status] ?? 9) - (order[b.status] ?? 9);
  });
  const liveCount = allMyApps.filter((a) => a.status === 'published').length;
  const hiddenCount = allMyApps.filter((a) => a.status === 'hidden').length;
  const bannedCount = allMyApps.filter((a) => a.status === 'banned').length;
  const livePkgSet = new Set(allMyApps.filter((a) => a.status === 'published').map((a) => a.packageName));

  const q = String(state.myAppsQuery || '').trim().toLowerCase();
  const filteredApps = allMyApps.filter((a) => {
    if (state.myAppsFilter !== 'all' && a.status !== state.myAppsFilter) return false;
    if (q && !`${a.title || ''} ${a.packageName || ''} ${a.category || ''}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const revCountByPkg = new Map();
  const unrepliedByPkg = new Map();
  for (const r of (state.myReviews || [])) {
    revCountByPkg.set(r.packageName, (revCountByPkg.get(r.packageName) || 0) + 1);
    if (!String(r.developerReply || '').trim()) {
      unrepliedByPkg.set(r.packageName, (unrepliedByPkg.get(r.packageName) || 0) + 1);
    }
  }

  const myAppsHtml = allMyApps.length > 0 ? `<div class="panel" style="margin-bottom:16px;">
    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;">
      <div>
        <h2 style="margin:0;font-size:1.15rem;">${bn ? 'অ্যাপ ম্যানেজমেন্ট' : 'App Management'}</h2>
        <p style="margin:2px 0 0;font-size:0.82rem;color:var(--ink-muted);">
          ${bn
            ? 'তথ্য এডিট, নতুন APK আপডেট, রিভিউ রিপ্লাই, হাইড/আনহাইড বা ৩০ সেকেন্ড কাউন্টডাউন সহ ডিলিট করুন।'
            : 'Edit details, publish updates, reply to reviews, hide/unhide, or delete with a 30s countdown.'}
        </p>
      </div>
      <button type="button" class="btn btn-primary btn-sm" id="dev-new-app-cta">${bn ? '+ নতুন অ্যাপ' : '+ New App'}</button>
    </div>

    <div class="dev-toolbar" style="margin-bottom:12px;">
      <div style="display:flex;flex-wrap:wrap;gap:6px;">
        ${[
          { k: 'all', l: bn ? `সব (${allMyApps.length})` : `All (${allMyApps.length})` },
          { k: 'published', l: bn ? `লাইভ (${liveCount})` : `Live (${liveCount})` },
          { k: 'hidden', l: bn ? `হাইড (${hiddenCount})` : `Hidden (${hiddenCount})` },
          ...(bannedCount ? [{ k: 'banned', l: bn ? `স্থগিত (${bannedCount})` : `Banned (${bannedCount})` }] : []),
        ].map((f) => `<button type="button" class="sort-btn ${state.myAppsFilter === f.k ? 'active' : ''}" data-myf="${f.k}">${esc(f.l)}</button>`).join('')}
      </div>
      ${allMyApps.length > 2 ? `<input class="input" id="dev-apps-search" value="${esc(state.myAppsQuery)}" placeholder="${bn ? 'অ্যাপ খুঁজুন...' : 'Search apps...'}" style="max-width:220px;padding:7px 10px;font-size:0.84rem;" />` : ''}
    </div>

    ${filteredApps.length === 0 ? `<p style="margin:8px 0 0;color:var(--ink-muted);font-size:0.86rem;">${bn ? 'এই ফিল্টারে কোনো অ্যাপ পাওয়া যায়নি।' : 'No apps match this filter.'}</p>` : `
      <div class="dev-app-grid">
        ${filteredApps.map((a) => {
          const isPub = a.status === 'published';
          const isHidden = a.status === 'hidden';
          const isBanned = a.status === 'banned';
          const chipCls = isPub ? 'chip-live' : (isHidden ? 'chip-hidden' : 'chip-banned');
          const stLbl = isPub
            ? (bn ? 'লাইভ' : 'Live')
            : isHidden
              ? (bn ? 'হাইড' : 'Hidden')
              : (bn ? 'স্থগিত' : 'Banned');
          const iconSrc = devAppIconSrc(a);
          const initial = String(a.title || a.packageName || 'A').charAt(0).toUpperCase();
          const rc = revCountByPkg.get(a.packageName) || 0;
          const uc = unrepliedByPkg.get(a.packageName) || 0;
          return `<article class="dev-app-card">
            <div class="dev-app-card-head">
              <div class="dev-app-icon">
                ${iconSrc ? `<img src="${esc(iconSrc)}" alt="" loading="lazy" onerror="this.remove();" />` : ''}
                <span>${esc(initial)}</span>
              </div>
              <div class="dev-app-info">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                  <div class="dev-app-title">${esc(a.title || a.packageName)}</div>
                  <span class="dev-chip ${chipCls}">${esc(stLbl)}</span>
                </div>
                <div class="mono" style="font-size:0.74rem;color:var(--ink-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(a.packageName)}</div>
                <div class="dev-app-stats">
                  <span>v${esc(a.version || '1.0.0')}</span>
                  <span>·</span>
                  <span>${Number(a.downloadCount || 0).toLocaleString()} ${bn ? 'ডাউনলোড' : 'dl'}</span>
                  ${Number(a.ratingCount || 0) > 0 ? `<span>·</span><span>★ ${Number(a.ratingAvg || 0).toFixed(1)}</span>` : ''}
                  ${rc > 0 ? `<span>·</span><span>${rc} ${bn ? 'রিভিউ' : 'rev'}${uc ? ` (${uc})` : ''}</span>` : ''}
                </div>
              </div>
            </div>
            <div class="dev-app-actions">
              ${!isBanned ? `<button type="button" class="btn btn-primary btn-sm" data-dev-edit-app="${esc(a.packageName)}">${bn ? 'এডিট' : 'Edit'}</button>` : ''}
              ${!isBanned ? `<button type="button" class="btn btn-outline btn-sm" data-dev-upd-apk="${esc(a.packageName)}">${bn ? 'আপডেট APK' : 'Update APK'}</button>` : ''}
              <button type="button" class="btn btn-outline btn-sm" data-dev-app-revs="${esc(a.packageName)}">${bn ? `রিভিউ${uc ? ` (${uc})` : ''}` : `Reviews${uc ? ` (${uc})` : ''}`}</button>
              ${isPub ? `<a class="btn btn-outline btn-sm" href="${BASE}/apk/${encodeURIComponent(a.packageName)}" target="_blank">${bn ? 'দেখুন' : 'View'}</a>` : ''}
              ${!isBanned ? `<button type="button" class="btn btn-outline btn-sm" data-dev-toggle-hide="${esc(a.packageName)}">${isPub ? (bn ? 'হাইড' : 'Hide') : (bn ? 'আনহাইড' : 'Unhide')}</button>` : ''}
              ${!isBanned ? `<button type="button" class="btn btn-danger-outline btn-sm" data-dev-del-app="${esc(a.packageName)}">${bn ? 'ডিলিট' : 'Delete'}</button>` : `<span style="font-size:0.78rem;color:var(--danger);align-self:center;">${bn ? 'অ্যাডমিন কর্তৃক স্থগিত' : 'Suspended by admin'}</span>`}
            </div>
          </article>`;
        }).join('')}
      </div>
    `}
  </div>` : '';

  if (state.mySubs.length === 0 && allMyApps.length === 0) {
    body.innerHTML = `${analyticsHtml}<div class="empty-state">
      <h3 style="margin:0 0 6px;">${bn ? 'এখনো কোনো অ্যাপ সাবমিট করেননি' : 'No submissions yet'}</h3>
      <p style="margin:0 0 14px;color:var(--ink-muted);">${bn ? 'আপনার প্রথম Android APK সাবমিট করুন।' : 'Submit your first Android APK for review.'}</p>
      <button type="button" class="btn btn-primary btn-sm" id="go-submit-btn">${esc(L.submitNewBtn)}</button>
    </div>`;
    document.getElementById('go-submit-btn')?.addEventListener('click', () => { state.subType = 'new'; switchTab('submit'); });
    return;
  }

  const subsHtml = state.mySubs.length > 0 ? `<div class="panel">
    <h2 style="margin:0 0 8px;font-size:1.15rem;">${bn ? 'আমার সাবমিশনসমূহ' : 'My Submissions'}</h2>
    ${state.mySubs.map((s) => {
      // STRICT: NEVER expose publishAfterMs or auto-approve countdown! Always show manual review message.
      const stClass = s.status === 'approved' ? 'status-approved' : (s.status === 'rejected' ? 'status-rejected' : 'status-pending');
      const stText = s.status === 'approved'
        ? (livePkgSet.has(s.packageName) ? (bn ? 'প্রকাশিত (লাইভ)' : 'Published (Live)') : (bn ? 'অনুমোদিত (হাইড/মুছে ফেলা)' : 'Approved (Hidden/Removed)'))
        : s.status === 'rejected'
          ? (bn ? 'প্রত্যাখ্যাত' : 'Rejected')
          : L.underReviewNotice;
      return `<div class="list-row">
        <div class="list-row-meta">
          <div style="font-weight:700;">${esc(s.title)} <span class="mono" style="font-weight:400;color:var(--ink-muted);">v${esc(s.version)}</span></div>
          <div class="mono" style="font-size:0.75rem;color:var(--ink-muted);">${esc(s.packageName)} · ${esc(s.submissionType === 'update' ? 'Update' : 'New')}</div>
          <div style="font-size:0.82rem;margin-top:4px;" class="${stClass}">${esc(stText)}</div>
          ${s.status === 'rejected' && s.adminNote ? `<div style="font-size:0.8rem;color:var(--danger);margin-top:2px;">${esc(s.adminNote)}</div>` : ''}
        </div>
        <div class="list-row-actions">
          ${s.status === 'approved' && livePkgSet.has(s.packageName) ? `<a class="btn btn-outline btn-sm" href="${BASE}/apk/${encodeURIComponent(s.packageName)}" target="_blank">${bn ? 'দেখুন' : 'View Live'}</a>` : ''}
          ${s.status === 'pending' ? `<button type="button" class="btn btn-danger-outline btn-sm" data-del-mysub="${esc(s.submissionId)}">${bn ? 'মুছুন' : 'Delete'}</button>` : ''}
        </div>
      </div>`;
    }).join('')}
  </div>` : '';

  body.innerHTML = `${analyticsHtml}${myAppsHtml}${subsHtml}`;

  document.getElementById('dev-new-app-cta')?.addEventListener('click', () => {
    state.subType = 'new';
    state.pendingUpdatePkg = '';
    switchTab('submit');
  });
  body.querySelectorAll('[data-myf]').forEach((b) => {
    b.addEventListener('click', () => { state.myAppsFilter = b.dataset.myf; render(); });
  });
  document.getElementById('dev-apps-search')?.addEventListener('input', (e) => {
    state.myAppsQuery = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const el = document.getElementById('dev-apps-search');
    if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch {} }
  });
  body.querySelectorAll('[data-dev-edit-app]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const pkg = btn.dataset.devEditApp;
      state.devEditingPkg = pkg;
      state.devEditIcon = null;
      state.devEditOg = null;
      state.devEditShots = [];
      state.devEditExistingMedia = [];
      try {
        state.devEditExistingMedia = await listAppMedia(pkg);
      } catch {}
      render();
    });
  });
  body.querySelectorAll('[data-dev-upd-apk]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.pendingUpdatePkg = btn.dataset.devUpdApk;
      state.subType = 'update';
      state.subUpdateShowInfo = false;
      switchTab('submit');
    });
  });
  body.querySelectorAll('[data-dev-app-revs]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.reviewAppFilter = btn.dataset.devAppRevs;
      state.reviewStatusFilter = 'all';
      switchTab('reviews');
    });
  });
  body.querySelectorAll('[data-dev-toggle-hide]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const pkg = btn.dataset.devToggleHide;
      const app = (state.myApps || []).find((a) => a.packageName === pkg);
      if (!app || app.status === 'banned') return;
      const nextStatus = app.status === 'published' ? 'hidden' : 'published';
      try {
        await withBusy(
          nextStatus === 'hidden'
            ? (bn ? 'অ্যাপ হাইড করা হচ্ছে...' : 'Hiding app...')
            : (bn ? 'অ্যাপ পাবলিশ করা হচ্ছে...' : 'Publishing app...'),
          '',
          async () => {
            await setMyAppVisibility(pkg, nextStatus);
            state.myApps = await listMyApps(state.user.uid);
          }
        );
        showToast(nextStatus === 'hidden'
          ? (bn ? 'অ্যাপটি স্টোর থেকে হাইড করা হয়েছে।' : 'App hidden from the store.')
          : (bn ? 'অ্যাপটি পুনরায় স্টোরে পাবলিশ করা হয়েছে।' : 'App is live again.'));
        render();
      } catch (err) {
        showToast(err.message || (bn ? 'আপডেট ব্যর্থ হয়েছে।' : 'Update failed.'));
      }
    });
  });
  body.querySelectorAll('[data-dev-del-app]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pkg = btn.dataset.devDelApp;
      const app = (state.myApps || []).find((a) => a.packageName === pkg);
      if (!app || app.status === 'banned') return;
      openDeleteAppCountdownModal(app);
    });
  });
  body.querySelectorAll('[data-del-mysub]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm(bn ? 'এই সাবমিশনটি মুছবেন?' : 'Delete this pending submission?')) return;
      try {
        await withBusy(bn ? 'মুছে ফেলা হচ্ছে...' : 'Deleting submission...', '', async () => {
          await deleteSubmission(btn.dataset.delMysub);
          state.mySubs = await listMySubmissions(state.user.uid);
        });
        showToast(bn ? 'মুছে ফেলা হয়েছে।' : 'Deleted.');
        render();
      } catch (err) {
        showToast(err.message || 'Delete failed.');
      }
    });
  });
}

function renderDevProfileTab(body) {
  const bn = state.lang === 'bn';
  const p = state.profile;
  const invite = !p ? state.myInvite : null;
  const regClosed = !p && !state.isAdmin && state.storeConfig?.registrationOpen === false && !invite;
  if (regClosed) {
    body.innerHTML = `<div class="panel" style="max-width:560px;margin:10px auto;">
      <h2 style="margin:0 0 8px;font-size:1.15rem;">${bn ? 'নতুন ডেভেলপার রেজিস্ট্রেশন বন্ধ আছে' : 'Developer registration is closed'}</h2>
      <p style="margin:0 0 14px;color:var(--ink-secondary);font-size:0.9rem;line-height:1.55;">
        ${bn
          ? 'বর্তমানে নতুন ডেভেলপার অ্যাকাউন্ট খোলা সাময়িকভাবে বন্ধ আছে। আপনার ইমেইলে ইনভাইট পাঠানো হয়ে থাকলে সেই একই Google অ্যাকাউন্ট দিয়ে লগইন করুন।'
          : 'New developer sign-ups are currently closed. If you received an invite, please sign in with that invited Google account.'}
      </p>
      <a class="btn btn-outline btn-sm" href="${BASE}/">${bn ? '← স্টোরে ফিরে যান' : '← Back to App Store'}</a>
    </div>`;
    return;
  }
  const social = p?.socialLinks || {};
  const avatarSrc = state.profAvatar !== undefined
    ? (state.profAvatar?.dataUrl || state.user.photoURL || '/appstore/assets/logo.png')
    : (p?.avatarDataUrl || p?.photoUrl || state.user.photoURL || '/appstore/assets/logo.png');
  const coverSrc = state.profCover !== undefined
    ? (state.profCover?.dataUrl || '')
    : (p?.coverDataUrl || '');
  const liveUrl = p?.developerId ? `${BASE}/dev/${encodeURIComponent(p.developerId)}/` : '';
  const shareUrl = p?.developerId ? `https://omor.is-a.dev${liveUrl}` : '';
  const pubApps = (state.myApps || []).filter((a) => a.status === 'published');
  let earliestMs = Infinity;
  for (const a of pubApps) {
    const c = a.createdAt;
    const ms = typeof c === 'number' ? c : (c?.seconds ? c.seconds * 1000 : Date.parse(String(c || '')));
    if (Number.isFinite(ms) && ms > 0 && ms < earliestMs) earliestMs = ms;
  }
  const verifyAfterMs = 24 * 60 * 60 * 1000;
  let verifyBanner = '';
  if (p) {
    if (p.verified) {
      verifyBanner = `<div class="notice notice-ok" style="margin-bottom:14px;display:flex;align-items:center;gap:6px;">${verifiedBadgeHtml('Verified')} <span>${bn ? 'আপনার ডেভেলপার অ্যাকাউন্টটি ভেরিফায়েড।' : 'Your developer account is Verified.'}</span></div>`;
    } else if (pubApps.length && Number.isFinite(earliestMs)) {
      const rem = verifyAfterMs - (Date.now() - earliestMs);
      if (rem > 0) {
        const hrs = Math.floor(rem / 3600000);
        const mins = Math.max(1, Math.ceil((rem % 3600000) / 60000));
        verifyBanner = `<div class="notice" style="margin-bottom:14px;font-size:0.84rem;">${bn ? `অটো ভেরিফিকেশন ব্যাজ পেতে বাকি: <strong>${hrs} ঘন্টা ${mins} মিনিট</strong>` : `Auto-verification badge unlocks in <strong>${hrs}h ${mins}m</strong>.`}</div>`;
      } else {
        verifyBanner = `<div class="notice notice-ok" style="margin-bottom:14px;font-size:0.84rem;">${bn ? 'আপনি ভেরিফিকেশন ব্যাজের যোগ্য—শীঘ্রই স্বয়ংক্রিয়ভাবে যুক্ত হয়ে যাবে।' : 'Eligible for Verified badge — activating automatically shortly.'}</div>`;
      }
    } else {
      verifyBanner = `<div class="notice" style="margin-bottom:14px;font-size:0.84rem;">${bn ? 'কমপক্ষে ১টি অ্যাপ পাবলিশ করার ২৪ ঘন্টা পর আপনি স্বয়ংক্রিয়ভাবে ভেরিফিকেশন ব্যাজ পাবেন।' : 'Publish at least 1 app to automatically receive your Verified badge after 24 hours.'}</div>`;
    }
  }

  body.innerHTML = `<div class="panel">
    <h2 style="margin:0 0 10px;font-size:1.15rem;">${bn ? 'ডেভেলপার প্রোফাইল' : 'Developer Profile'}</h2>
    ${liveUrl ? `<div class="notice notice-ok" style="margin-bottom:14px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
      <span>${bn ? 'পাবলিক প্রোফাইল:' : 'Public profile:'} <strong class="mono">https://omor.is-a.dev${esc(liveUrl)}</strong></span>
      <div style="display:flex;flex-wrap:wrap;gap:6px;">
        <button type="button" class="btn btn-outline btn-sm" id="copy-prof-share-btn" data-url="${esc(shareUrl)}">${bn ? 'শেয়ার লিংক কপি (প্রিভিউসহ)' : 'Copy Share Link'}</button>
        <a class="btn btn-outline btn-sm" href="${esc(liveUrl)}" target="_blank">${bn ? 'দেখুন' : 'Open'}</a>
      </div>
    </div>` : invite
      ? `<div class="notice notice-ok" style="margin-bottom:14px;">${bn ? `আপনার Google অ্যাকাউন্টটি <strong>@${esc(invite.developerId)}</strong> আইডির জন্য ইনভাইটেড — নিচের ফর্মটি সেভ করলেই প্রোফাইল চালু হবে।` : `Your Google account is invited for <strong>@${esc(invite.developerId)}</strong> — save this form to activate your profile.`}</div>`
      : `<div class="notice" style="margin-bottom:14px;">${bn ? 'অ্যাপ সাবমিট করার আগে একটি ইউনিক ইউজারনেম (Developer ID) তৈরি করুন।' : 'Create a unique Developer ID before submitting apps.'}</div>`}
    ${verifyBanner}

    <form id="dev-profile-form">
      <div style="margin-bottom:16px;">
        <div class="dev-cover-preview" id="prof-cover-box" style="margin-bottom:10px;">
          ${coverSrc ? `<img id="prof-cover-preview" src="${esc(coverSrc)}" alt="Cover banner" />` : `<img id="prof-cover-preview" src="" alt="" style="display:none;" />`}
          <img id="prof-avatar-preview-ov" class="dev-cover-avatar-ov" src="${esc(avatarSrc)}" alt="Avatar overlay" />
        </div>
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;">
          <label class="btn btn-outline btn-sm" style="cursor:pointer;">
            ${bn ? 'ব্যাকগ্রাউন্ড কভার আপলোড (১৬:৯)' : 'Upload Background Cover (16:9)'}
            <input type="file" id="prof-cover-input" accept="image/*" hidden />
          </label>
          <button type="button" class="btn btn-outline btn-sm" id="prof-cover-remove" style="${coverSrc ? '' : 'display:none;'}">${bn ? 'কভার মুছুন' : 'Remove Cover'}</button>
          <span class="form-hint" id="prof-cover-hint">${bn ? '১৬:৯ (1200×630) · সোশ্যাল মিডিয়া প্রিভিউতে দেখা যাবে' : '16:9 (1200×630) · Shown on profile & social previews'}</span>
        </div>
      </div>

      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:14px;margin-bottom:16px;">
        <img id="prof-avatar-preview" src="${esc(avatarSrc)}" alt="Avatar" style="width:72px;height:72px;border-radius:999px;object-fit:cover;border:2px solid var(--border);" />
        <div>
          <label class="btn btn-outline btn-sm" style="cursor:pointer;">
            ${bn ? 'প্রোফাইল ছবি আপলোড (কম KB)' : 'Upload Avatar (Low KB)'}
            <input type="file" id="prof-avatar-input" accept="image/*" hidden />
          </label>
          <div class="form-hint" id="prof-avatar-hint" style="margin-top:4px;">JPEG · max ~35 KB</div>
        </div>
      </div>

      <div class="form-grid">
        <div class="form-group">
          <label>${bn ? 'ডেভেলপার আইডি (@ ছাড়া) *' : 'Developer ID (without @) *'}</label>
          <input class="input mono" id="pf-devid" required maxlength="40" value="${esc(p?.developerId || invite?.developerId || '')}" ${(p || invite) ? 'readonly' : ''} placeholder="muhammedomor369" autocomplete="off" autocapitalize="none" spellcheck="false" />
          <span class="form-hint">${bn ? 'ছোট হাতের ইংরেজি অক্ষর (a–z), সংখ্যা (0–9), - বা _ দিন। @ বা স্পেস দেবেন না (স্থায়ী)।' : 'Use 3–40 lowercase letters (a–z), numbers (0–9), - or _. No @ or spaces (permanent).'}</span>
          <span class="form-hint" id="pf-devid-err" style="color:var(--danger);display:none;"></span>
        </div>
        <div class="form-group">
          <label>${bn ? 'ডিসপ্লে নাম (ঐচ্ছিক)' : 'Display Name (optional)'}</label>
          <input class="input" id="pf-name" maxlength="60" value="${esc(p?.displayName || invite?.displayName || state.user.displayName || '')}" placeholder="${bn ? 'খালি রাখলে আইডি দেখানো হবে' : 'Defaults to your Developer ID'}" />
        </div>
        <div class="form-group full">
          <label>${bn ? 'বায়ো' : 'Bio'}</label>
          <textarea class="textarea" id="pf-bio" maxlength="400" style="min-height:72px;">${esc(p?.bio || '')}</textarea>
        </div>
        <div class="form-group">
          <label>Website (https://...)</label>
          <input class="input" id="pf-web" type="url" maxlength="250" value="${esc(p?.website || '')}" placeholder="https://example.com" />
        </div>
        <div class="form-group">
          <label>WhatsApp (${bn ? 'শুধু প্রাইভেট' : 'Private only'})</label>
          <input class="input" id="pf-wa" maxlength="32" value="${esc(state.priv?.whatsapp || '')}" placeholder="8801XXXXXXXXX" />
        </div>
        <div class="form-group">
          <label>Telegram Username (${bn ? 'বট কানেক্টের জন্য' : 'For Telegram Bot'})</label>
          <input class="input mono" id="pf-tg-user" maxlength="64" value="${esc(p?.telegramUsername || state.priv?.telegramUsername || '')}" placeholder="@username" />
        </div>
        ${SOCIAL_KEYS.map((k) => {
          const pretty = { github: 'GitHub', youtube: 'YouTube', facebook: 'Facebook', x: 'X (Twitter)', telegram: 'Telegram', instagram: 'Instagram', linkedin: 'LinkedIn' }[k] || (k.charAt(0).toUpperCase() + k.slice(1));
          return `
          <div class="form-group">
            <label>${pretty} URL</label>
            <input class="input" data-social="${k}" type="url" maxlength="260" value="${esc(social[k] || '')}" placeholder="https://..." />
          </div>
        `;
        }).join('')}
      </div>
      <div style="margin-top:16px;">
        <button type="submit" class="btn btn-primary">${bn ? 'প্রোফাইল সেভ করুন' : 'Save Profile'}</button>
      </div>
    </form>
  </div>

  ${p ? `<div class="panel">
    <h3 style="margin:0 0 6px;font-size:1.05rem;">${bn ? 'Telegram ডেভেলপার বট সংযোগ' : 'Telegram Developer Bot'}</h3>
    <p class="form-hint" style="margin:0 0 12px;">${bn
      ? 'বট কানেক্ট করলে Telegram থেকেই অ্যাপ স্ট্যাটাস, ডাউনলোড রিপোর্ট, রিভিউ অ্যালার্ট, ফিডব্যাক ও ছোট APK আপলোড ম্যানেজ করতে পারবেন। নিরাপত্তার জন্য নিচের বাটনে ট্যাপ করে ১-বারের কোড দিয়ে বটে Start চাপুন।'
      : 'Connect your Telegram account to manage apps, stats, review alerts, feedback, and APK uploads right from Telegram using a secure one-time link.'}</p>
    ${p.telegramLinked
      ? `<div class="notice notice-ok" style="margin-bottom:10px;">✓ ${bn ? 'সংযুক্ত আছে:' : 'Connected:'} <strong>${esc(p.telegramUsername || 'Telegram')}</strong></div>`
      : ''}
    <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
      <button type="button" class="btn btn-primary btn-sm" id="gen-tg-link-btn">${p.telegramLinked ? (bn ? 'নতুন লিংক কোড তৈরি করুন' : 'Reconnect Telegram') : (bn ? 'Telegram বট কানেক্ট করুন' : 'Connect Telegram Bot')}</button>
    </div>
    <div id="tg-link-slot" style="margin-top:10px;">
      ${state.tgLinkInfo ? `<div class="notice notice-ok">
        ${bn ? 'এই কোডটি ১৫ মিনিট বৈধ:' : 'Valid for 15 minutes:'} <strong class="mono">${esc(state.tgLinkInfo.code)}</strong>
        ${state.storeConfig?.telegramBotUsername
          ? `<div style="margin-top:8px;"><a class="btn btn-primary btn-sm" href="https://t.me/${encodeURIComponent(state.storeConfig.telegramBotUsername)}?start=${encodeURIComponent(state.tgLinkInfo.code)}" target="_blank" rel="noopener">${bn ? 'Telegram বটে খুলুন ↗' : 'Open Telegram Bot ↗'}</a></div>`
          : `<div class="form-hint" style="margin-top:6px;">${bn ? 'বটে গিয়ে পাঠান:' : 'Send this to the bot:'} <code class="mono">/start ${esc(state.tgLinkInfo.code)}</code></div>`}
      </div>` : ''}
    </div>
  </div>` : ''}`;

  document.getElementById('copy-prof-share-btn')?.addEventListener('click', async (e) => {
    const url = e.currentTarget.dataset.url || '';
    if (!url) return;
    try { await navigator.clipboard.writeText(url); showToast(bn ? 'শেয়ার লিংক কপি হয়েছে!' : 'Share link copied!'); }
    catch { showToast(url); }
  });

  document.getElementById('prof-cover-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const comp = await compressCover1200x630(file, 95000);
      state.profCover = comp;
      const img = document.getElementById('prof-cover-preview');
      if (img) { img.src = comp.dataUrl; img.style.display = 'block'; }
      const rem = document.getElementById('prof-cover-remove');
      if (rem) rem.style.display = '';
      const hint = document.getElementById('prof-cover-hint');
      if (hint) hint.textContent = `1200×630 JPEG · ${kbLabel(comp.byteSize)}`;
    } catch (err) { showToast(err.message); }
  });

  document.getElementById('prof-cover-remove')?.addEventListener('click', () => {
    state.profCover = null;
    const img = document.getElementById('prof-cover-preview');
    if (img) { img.src = ''; img.style.display = 'none'; }
    const rem = document.getElementById('prof-cover-remove');
    if (rem) rem.style.display = 'none';
    const hint = document.getElementById('prof-cover-hint');
    if (hint) hint.textContent = bn ? 'সেভ করলে কভার মুছে যাবে' : 'Cover will be removed when saved';
  });

  document.getElementById('prof-avatar-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const comp = await compressImageToDataUrl(file, { maxW: 256, maxH: 256, maxBytes: 38000, quality: 0.78 });
      state.profAvatar = comp;
      document.getElementById('prof-avatar-preview').src = comp.dataUrl;
      const ov = document.getElementById('prof-avatar-preview-ov');
      if (ov) ov.src = comp.dataUrl;
      document.getElementById('prof-avatar-hint').textContent = `Compressed: ${kbLabel(comp.byteSize)}`;
    } catch (err) { showToast(err.message); }
  });

  document.getElementById('gen-tg-link-btn')?.addEventListener('click', async () => {
    try {
      const expectedUsername = document.getElementById('pf-tg-user')?.value.trim() || p?.telegramUsername || '';
      const info = await withBusy(
        bn ? 'বট কোড তৈরি হচ্ছে...' : 'Generating bot link code...',
        bn ? 'একটু অপেক্ষা করুন' : 'Please wait a moment',
        () => createTelegramLinkCode({ user: state.user, profile: p, expectedUsername })
      );
      state.tgLinkInfo = info;
      render();
    } catch (err) { showToast(err.message || 'Failed to generate code.'); }
  });

  const devIdInp = document.getElementById('pf-devid');
  const devIdErr = document.getElementById('pf-devid-err');
  devIdInp?.addEventListener('input', () => {
    if (devIdInp.readOnly) return;
    const cleaned = devIdInp.value.trim().replace(/^@+/, '').toLowerCase().replace(/\s+/g, '');
    if (devIdInp.value !== cleaned) devIdInp.value = cleaned;
    if (devIdErr) { devIdErr.style.display = 'none'; devIdErr.textContent = ''; }
  });

  document.getElementById('dev-profile-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const rawDevId = document.getElementById('pf-devid').value;
    const devId = rawDevId.trim().replace(/^@+/, '').toLowerCase().replace(/\s+/g, '');
    document.getElementById('pf-devid').value = devId;
    if (!DEV_ID_REGEX.test(devId)) {
      const msg = bn
        ? 'সঠিক Developer ID দিন: ৩–৪০ অক্ষর, শুধু ছোট হাতের a–z, সংখ্যা 0–9, - বা _ (@ বা স্পেস ছাড়া)।'
        : 'Use 3–40 lowercase letters (a–z), numbers (0–9), - or _ (no @ or spaces).';
      if (devIdErr) { devIdErr.textContent = msg; devIdErr.style.display = 'block'; }
      document.getElementById('pf-devid').focus();
      return showToast(msg);
    }
    if (!p && !invite) {
      const available = await checkHandleAvailable(devId).catch(() => true);
      if (!available) {
        const msg = bn
          ? `Developer ID "@${devId}" ইতিমধ্যেই ব্যবহৃত হচ্ছে। অন্য একটি বেছে নিন।`
          : `Developer ID "@${devId}" is already taken. Please pick another.`;
        if (devIdErr) { devIdErr.textContent = msg; devIdErr.style.display = 'block'; }
        document.getElementById('pf-devid').focus();
        return showToast(msg);
      }
    }
    const socialLinks = {};
    body.querySelectorAll('[data-social]').forEach((inp) => { socialLinks[inp.dataset.social] = inp.value.trim(); });
    try {
      await withBusy(
        bn ? 'প্রোফাইল সংরক্ষণ হচ্ছে...' : 'Saving profile...',
        bn ? 'একটু অপেক্ষা করুন' : 'Please wait a moment',
        async () => {
          await saveDeveloperProfile({
            user: state.user,
            developerId: devId,
            displayName: document.getElementById('pf-name').value.trim(),
            bio: document.getElementById('pf-bio').value.trim(),
            website: document.getElementById('pf-web').value.trim(),
            avatarDataUrl: state.profAvatar !== undefined ? state.profAvatar.dataUrl : undefined,
            coverDataUrl: state.profCover !== undefined ? (state.profCover ? state.profCover.dataUrl : '') : undefined,
            socialLinks,
            whatsapp: document.getElementById('pf-wa').value.trim(),
            telegramUsername: document.getElementById('pf-tg-user').value.trim(),
          });
          state.profAvatar = undefined;
          state.profCover = undefined;
          state.profile = await getDeveloperProfile(state.user.uid);
          state.priv = await getDeveloperPrivate(state.user.uid);
          notifyWorker(state.storeConfig?.workerBaseUrl, { type: 'seo_rebuild' });
        }
      );
      showToast(bn ? 'প্রোফাইল সংরক্ষিত হয়েছে!' : 'Profile saved!');
      render();
    } catch (err) { showToast(err.message || 'Save failed.'); }
  });
}

function renderDevFeedbackTab(body) {
  const bn = state.lang === 'bn';
  const L = t(state.lang);
  if (!state.profile) {
    body.innerHTML = `<div class="notice notice-warn">
      ${esc(L.feedbackDevOnly)}
      <button type="button" class="btn btn-primary btn-sm" id="fb-goto-prof" style="margin-left:8px;">${bn ? 'প্রোফাইল তৈরি করুন' : 'Create Profile'}</button>
    </div>`;
    document.getElementById('fb-goto-prof')?.addEventListener('click', () => switchTab('profile'));
    return;
  }
  body.innerHTML = `<div class="panel">
    <h2 style="margin:0 0 6px;font-size:1.15rem;">${esc(L.feedbackTitle)}</h2>
    <p class="form-hint" style="margin:0 0 14px;">${esc(L.feedbackSub)}</p>
    <form id="dev-fb-form">
      <div class="form-grid">
        <div class="form-group">
          <label>${bn ? 'ধরন' : 'Category'}</label>
          <select class="select" id="dev-fb-cat">
            <option value="improvement">${bn ? 'উন্নয়ন' : 'Improvement'}</option>
            <option value="feature">${bn ? 'নতুন ফিচার' : 'Feature request'}</option>
            <option value="bug">${bn ? 'বাগ রিপোর্ট' : 'Bug report'}</option>
            <option value="other">${bn ? 'অন্যান্য' : 'Other'}</option>
          </select>
        </div>
        <div class="form-group full">
          <label>${bn ? 'আপনার মতামত *' : 'Message *'}</label>
          <textarea class="textarea" id="dev-fb-msg" required minlength="5" maxlength="1500" placeholder="${esc(L.feedbackPlaceholder)}"></textarea>
        </div>
      </div>
      <div style="margin-top:12px;">
        <button type="submit" class="btn btn-primary" id="dev-fb-send">${esc(L.feedbackSubmit)}</button>
      </div>
    </form>
  </div>
  <div class="panel">
    <h3 style="margin:0 0 8px;font-size:1.05rem;">${bn ? 'আমার পাঠানো ফিডব্যাক' : 'My Feedback History'}</h3>
    ${state.myFeedbacks.length === 0
      ? `<p style="color:var(--ink-muted);margin:0;">${bn ? 'এখনো কোনো ফিডব্যাক পাঠাননি।' : 'No feedback sent yet.'}</p>`
      : state.myFeedbacks.map((f) => `<div class="list-row">
        <div class="list-row-meta">
          <div style="font-weight:700;font-size:0.86rem;">${esc(f.category)} · <span class="status-${f.status === 'resolved' ? 'approved' : 'pending'}">${esc(f.status)}</span></div>
          <div style="font-size:0.88rem;margin-top:4px;">${esc(f.message)}</div>
          ${f.adminReply ? `<div class="dev-reply-box"><strong>Admin:</strong> ${esc(f.adminReply)}</div>` : ''}
        </div>
      </div>`).join('')}
  </div>`;

  document.getElementById('dev-fb-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('dev-fb-send');
    btn.disabled = true;
    try {
      await withBusy(
        bn ? 'ফিডব্যাক পাঠানো হচ্ছে...' : 'Sending feedback...',
        bn ? 'একটু অপেক্ষা করুন' : 'Please wait a moment',
        async () => {
          const fbId = await submitFeedback({
            user: state.user,
            profile: state.profile,
            category: document.getElementById('dev-fb-cat').value,
            message: document.getElementById('dev-fb-msg').value.trim(),
          });
          notifyWorker(state.storeConfig?.workerBaseUrl, { type: 'feedback', feedbackId: fbId });
          state.myFeedbacks = await listMyFeedback(state.user.uid);
        }
      );
      showToast(L.feedbackSent, 3400);
      render();
    } catch (err) {
      btn.disabled = false;
      showToast(err.message || 'Could not send feedback.');
    }
  });
}

function renderDevSubmitTab(body) {
  const bn = state.lang === 'bn';
  if (!state.profile) {
    body.innerHTML = `<div class="notice notice-warn">
      ${bn ? 'প্রথমে Profile ট্যাব থেকে আপনার ডেভেলপার প্রোফাইল তৈরি করুন।' : 'Please create your Developer Profile first in the Profile tab.'}
      <button type="button" class="btn btn-primary btn-sm" id="goto-prof" style="margin-left:8px;">${bn ? 'প্রোফাইলে যান' : 'Go to Profile'}</button>
    </div>`;
    document.getElementById('goto-prof')?.addEventListener('click', () => { state.tab = 'profile'; render(); });
    return;
  }

  const draft = loadSubmitDraft();
  if (state.pendingUpdatePkg) {
    state.subType = 'update';
  } else if (draft) {
    if (draft.subType === 'update' || draft.subType === 'new') state.subType = draft.subType;
    if (!state.subIcon && draft.subIcon?.dataUrl) state.subIcon = draft.subIcon;
    if (!state.subOg && draft.subOg?.dataUrl) state.subOg = draft.subOg;
    if (!state.subShots.length && Array.isArray(draft.subShots) && draft.subShots.length) state.subShots = draft.subShots;
  }
  const hasDraft = Boolean(draft && (
    draft.pkg || draft.title || draft.short || draft.full || draft.url || draft.changelog ||
    draft.iconUrl || draft.ogUrl || draft.subIcon || draft.subOg || (draft.subShots && draft.subShots.length)
  ));

  const isUpdate = state.subType === 'update';
  const showInfo = !isUpdate || Boolean(state.subUpdateShowInfo);
  const cats = getCategories();
  body.innerHTML = `<div class="panel">
    <h2 style="margin:0 0 8px;font-size:1.15rem;">${bn ? 'নতুন অ্যাপ বা আপডেট সাবমিট করুন' : 'Submit New App or Update'}</h2>
    <p class="form-hint" style="margin:0 0 14px;">${bn ? 'প্রতিটি সাবমিশন রিভিউয়ের পর (সাধারণত ৫–৭ মিনিট) প্রকাশিত হয়।' : 'Every submission goes through review (typically 5–7 minutes) before going live.'}</p>

    ${hasDraft ? `<div class="notice notice-ok" id="draft-banner" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:14px;">
      <span style="font-size:0.84rem;">${bn ? 'আগের অসম্পূর্ণ ড্রাফ্ট এই ব্রাউজার থেকে ফিরিয়ে আনা হয়েছে।' : 'Your unfinished draft was restored from this browser.'}${draft.apkName ? (bn ? ` (APK: ${esc(draft.apkName)} — ফাইলটি আবার সিলেক্ট করুন)` : ` (Please re-select APK: ${esc(draft.apkName)})`) : ''}</span>
      <button type="button" class="btn btn-outline btn-sm" id="discard-draft-btn">${bn ? 'ড্রাফ্ট মুছুন' : 'Discard Draft'}</button>
    </div>` : ''}

    <div style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap;">
      <button type="button" class="btn btn-sm ${state.subType === 'new' ? 'btn-primary' : 'btn-outline'}" id="mode-new">${bn ? 'নতুন অ্যাপ' : 'New App'}</button>
      <button type="button" class="btn btn-sm ${state.subType === 'update' ? 'btn-primary' : 'btn-outline'}" id="mode-upd">${bn ? 'আপডেট' : 'Update Existing'}</button>
    </div>

    ${isUpdate && state.myApps.length ? `
      <div class="form-group" style="margin-bottom:12px;">
        <label>${bn ? 'আপনার কোন অ্যাপটি আপডেট করবেন?' : 'Select your app to update'}</label>
        <select class="select" id="pick-my-app">
          <option value="">— Select —</option>
          ${state.myApps.map((a) => `<option value="${esc(a.packageName)}">${esc(a.title)} (${esc(a.packageName)} · v${esc(a.version)})</option>`).join('')}
        </select>
      </div>
    ` : ''}

    <form id="sub-form">
      <div class="form-grid">
        <div class="form-group">
          <label>Package Name * (unique)</label>
          <input class="input mono" id="sf-pkg" required placeholder="com.author.appname" />
        </div>
        <div class="form-group">
          <label>${isUpdate ? (bn ? 'নতুন Version *' : 'New Version *') : 'Version *'}</label>
          <input class="input" id="sf-ver" required maxlength="32" value="${isUpdate ? '' : '1.0.0'}" placeholder="${isUpdate ? (bn ? 'যেমন: 1.0.1' : 'e.g. 1.0.1') : '1.0.0'}" />
        </div>

        ${isUpdate ? `
          <div class="form-group full">
            <label>${bn ? 'নতুন APK ফাইল আপলোড করুন (.apk)' : 'Upload New APK File (.apk)'}</label>
            <input class="input" id="sf-apk-file" type="file" accept=".apk,application/vnd.android.package-archive" />
            <span class="form-hint" id="sf-apk-hint">${state.storeConfig?.workerBaseUrl
              ? (bn ? 'সর্বোচ্চ ৫০০ MB পর্যন্ত সরাসরি রিজিউমেবল আপলোড (ব্যাকগ্রাউন্ডে আপলোড হয়)। এর বড় APK হলে নিচে সরাসরি https:// লিংক দিন।' : 'Direct resumable upload up to 500 MB (runs in background). For >500 MB, paste a direct https:// link below.')
              : (bn ? 'ফাইল সিলেক্ট করলে সাইজ ও SHA-256 স্বয়ংক্রিয়ভাবে পূরণ হবে; আপলোড সার্ভিস চালু না থাকা পর্যন্ত নিচে ডাইরেক্ট https:// APK লিংক দিন।' : 'Selecting an APK auto-fills size & SHA-256; paste a direct https:// link below until direct upload is enabled.')}</span>
            <div id="sf-apk-progress"></div>
          </div>
          <div class="form-group full">
            <label>${bn ? (state.storeConfig?.workerBaseUrl ? 'অথবা APK ডাউনলোড লিংক (ঐচ্ছিক)' : 'APK ডাউনলোড লিংক (https://...) *') : (state.storeConfig?.workerBaseUrl ? 'Or APK Download URL (optional)' : 'APK Download URL (https://...) *')}</label>
            <input class="input" id="sf-url" type="url" ${state.storeConfig?.workerBaseUrl ? '' : 'required'} maxlength="600" placeholder="https://example.com/app-release.apk" />
          </div>
          <div class="form-group">
            <label>Size (e.g. 12 MB)</label>
            <input class="input" id="sf-size" maxlength="32" />
          </div>
          <div class="form-group">
            <label>SHA-256 Checksum (optional)</label>
            <input class="input mono" id="sf-sha" maxlength="128" />
          </div>
          <div class="form-group full">
            <label>${bn ? 'নতুন ভার্সনে কী বদলেছে (Changelog)' : "What's New / Changelog"}</label>
            <textarea class="textarea" id="sf-changelog" maxlength="1500" style="min-height:70px;"></textarea>
          </div>
          <div class="form-group full" style="margin-top:4px;">
            <button type="button" class="btn btn-outline btn-sm" id="toggle-update-info" aria-expanded="${showInfo ? 'true' : 'false'}" style="width:100%;justify-content:space-between;">
              <span>${bn
                ? (showInfo ? 'তথ্য আপডেট বক্স লুকান' : 'অন্যান্য তথ্য আপডেট করতে চান? (নাম, বিবরণ, আইকন, স্ক্রিনশট...)')
                : (showInfo ? 'Hide app info fields' : 'Want to update app info too? (name, description, icon, screenshots...)')}</span>
              <span>${showInfo ? '▴' : '▾'}</span>
            </button>
          </div>
        ` : ''}

        <div id="sf-info-section" class="form-grid" style="${showInfo ? 'grid-column:1 / -1;' : 'display:none;grid-column:1 / -1;'}">
          <div class="form-group">
            <label>App Name *</label>
            <input class="input" id="sf-title" ${showInfo ? 'required' : ''} maxlength="80" />
          </div>
          <div class="form-group">
            <label>Category *</label>
            <select class="select" id="sf-cat">${cats.map((c) => `<option value="${esc(c)}">${esc(catLabel(c, state.lang))}</option>`).join('')}</select>
          </div>
          <div class="form-group full">
            <label>Short Description * (10–160 chars)</label>
            <input class="input" id="sf-short" ${showInfo && !isUpdate ? 'required minlength="10"' : ''} maxlength="160" />
          </div>
          <div class="form-group full">
            <label>Full Description</label>
            <textarea class="textarea" id="sf-full" maxlength="4000"></textarea>
          </div>
          <div class="form-group">
            <label>Min Android</label>
            <input class="input" id="sf-min" maxlength="40" value="Android 7.0+" />
          </div>
          <div class="form-group" style="display:flex;align-items:center;gap:16px;flex-wrap:wrap;">
            <label style="display:flex;align-items:center;gap:8px;margin:0;"><input type="checkbox" id="sf-offline" /> Works offline</label>
            <label style="display:flex;align-items:center;gap:8px;margin:0;"><input type="checkbox" id="sf-noads" /> No ads</label>
          </div>

          <div class="form-group">
            <label>App Icon (auto-compressed JPEG)</label>
            <input type="file" class="input" id="sf-icon-file" accept="image/*" />
            <span class="form-hint" id="sf-icon-hint">${state.subIcon ? `Ready: ${kbLabel(state.subIcon.byteSize)}` : 'Optional (or paste Icon URL below)'}</span>
            <input class="input" id="sf-icon-url" type="url" placeholder="Or Icon URL https://..." />
          </div>
          <div class="form-group">
            <label>WhatsApp / FB Banner (1200×630 JPEG)</label>
            <input type="file" class="input" id="sf-og-file" accept="image/*" />
            <span class="form-hint" id="sf-og-hint">${state.subOg ? `Ready: ${kbLabel(state.subOg.byteSize)}` : 'Auto-compressed low KB'}</span>
            <input class="input" id="sf-og-url" type="url" placeholder="Or Banner URL https://..." />
          </div>
          <div class="form-group full">
            <label>Screenshots (up to 6, auto-compressed low-KB JPEG)</label>
            <input type="file" class="input" id="sf-shots-file" accept="image/*" multiple />
            <div class="shot-admin-grid" id="sf-shots-grid"></div>
          </div>

          <div class="form-group full">
            <label style="font-size:0.82rem;color:var(--ink-muted);">WhatsApp / Facebook Share Preview</label>
            <div class="og-preview">
              <img class="og-preview-img" id="og-prev-img" src="${esc(state.subOg?.dataUrl || '/appstore/assets/default-og.jpg')}" alt="Preview" />
              <div class="og-preview-body">
                <div class="og-preview-domain">omor.is-a.dev</div>
                <div class="og-preview-title" id="og-prev-title">App Name — App Store</div>
                <div class="og-preview-desc" id="og-prev-desc">Short description appears here...</div>
              </div>
            </div>
          </div>
        </div>

        ${!isUpdate ? `
          <div class="form-group full">
            <label>${bn ? 'সরাসরি APK ফাইল আপলোড করুন (.apk)' : 'Upload APK File Directly (.apk)'}</label>
            <input class="input" id="sf-apk-file" type="file" accept=".apk,application/vnd.android.package-archive" />
            <span class="form-hint" id="sf-apk-hint">${state.storeConfig?.workerBaseUrl
              ? (bn ? 'সর্বোচ্চ ৫০০ MB পর্যন্ত সরাসরি রিজিউমেবল আপলোড (ব্যাকগ্রাউন্ডে আপলোড হয়)। এর বড় APK হলে নিচে সরাসরি https:// লিংক দিন।' : 'Direct resumable upload up to 500 MB (runs in background). For >500 MB, paste a direct https:// link below.')
              : (bn ? 'ফাইল সিলেক্ট করলে সাইজ ও SHA-256 স্বয়ংক্রিয়ভাবে পূরণ হবে; আপলোড সার্ভিস চালু না থাকা পর্যন্ত নিচে ডাইরেক্ট https:// APK লিংক দিন।' : 'Selecting an APK auto-fills size & SHA-256; paste a direct https:// link below until direct upload is enabled.')}</span>
            <div id="sf-apk-progress"></div>
          </div>
          <div class="form-group full">
            <label>${bn ? (state.storeConfig?.workerBaseUrl ? 'অথবা APK ডাউনলোড লিংক (ঐচ্ছিক)' : 'APK ডাউনলোড লিংক (https://...) *') : (state.storeConfig?.workerBaseUrl ? 'Or APK Download URL (optional)' : 'APK Download URL (https://...) *')}</label>
            <input class="input" id="sf-url" type="url" ${state.storeConfig?.workerBaseUrl ? '' : 'required'} maxlength="600" placeholder="https://example.com/app-release.apk" />
          </div>
          <div class="form-group">
            <label>Size (e.g. 12 MB)</label>
            <input class="input" id="sf-size" maxlength="32" />
          </div>
          <div class="form-group">
            <label>SHA-256 Checksum (optional)</label>
            <input class="input mono" id="sf-sha" maxlength="128" />
          </div>
          <div class="form-group full">
            <label>What's New / Changelog</label>
            <textarea class="textarea" id="sf-changelog" maxlength="1500" style="min-height:70px;"></textarea>
          </div>
        ` : ''}

        <div class="form-group full">
          <label style="display:flex;align-items:flex-start;gap:8px;font-weight:500;">
            <input type="checkbox" id="sf-terms" required />
            <span>${bn ? 'আমি <a href="/appstore/publish/" target="_blank" style="text-decoration:underline;">টার্মস অ্যান্ড কন্ডিশনস</a> মেনে নিচ্ছি। কোনো জুয়া, বেটিং, পর্ন বা ম্যালওয়্যার নেই।' : 'I accept the <a href="/appstore/publish/" target="_blank" style="text-decoration:underline;">Terms & Conditions</a>. No gambling, betting, adult content, or malware.'}</span>
          </label>
        </div>
      </div>

      <div style="margin-top:16px;display:flex;flex-wrap:wrap;align-items:center;gap:10px;">
        <button type="submit" class="btn btn-primary" id="sub-submit-btn">${isUpdate ? (bn ? 'আপডেট সাবমিট করুন' : 'Submit Update') : (bn ? 'রিভিউয়ের জন্য সাবমিট করুন' : 'Submit for Review')}</button>
        <span class="form-hint" id="draft-saved-hint" style="margin:0;"></span>
      </div>
    </form>
  </div>`;

  const collectAndSaveDraft = () => {
    const form = document.getElementById('sub-form');
    if (!form) return;
    const payload = {
      subType: state.subType,
      pkg: document.getElementById('sf-pkg')?.value || '',
      title: document.getElementById('sf-title')?.value || '',
      ver: document.getElementById('sf-ver')?.value || '1.0.0',
      cat: document.getElementById('sf-cat')?.value || '',
      short: document.getElementById('sf-short')?.value || '',
      full: document.getElementById('sf-full')?.value || '',
      url: document.getElementById('sf-url')?.value || '',
      size: document.getElementById('sf-size')?.value || '',
      min: document.getElementById('sf-min')?.value || 'Android 7.0+',
      sha: document.getElementById('sf-sha')?.value || '',
      changelog: document.getElementById('sf-changelog')?.value || '',
      iconUrl: document.getElementById('sf-icon-url')?.value || '',
      ogUrl: document.getElementById('sf-og-url')?.value || '',
      offline: Boolean(document.getElementById('sf-offline')?.checked),
      noAds: Boolean(document.getElementById('sf-noads')?.checked),
      apkName: state.subApkFile?.name || draft?.apkName || '',
      subIcon: state.subIcon || null,
      subOg: state.subOg || null,
      subShots: state.subShots || [],
      updatedAt: Date.now(),
    };
    const isEmpty = !payload.pkg && !payload.title && !payload.short && !payload.full && !payload.url &&
      !payload.changelog && !payload.iconUrl && !payload.ogUrl && !payload.subIcon && !payload.subOg && !payload.subShots.length;
    if (isEmpty) { clearSubmitDraft(); return; }
    if (writeSubmitDraft(payload)) {
      const dh = document.getElementById('draft-saved-hint');
      if (dh) dh.textContent = bn ? '✓ ড্রাফ্ট অটো-সেভ হয়েছে' : '✓ Draft auto-saved';
    }
  };
  let draftTimer = null;
  const scheduleDraftSave = () => {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(collectAndSaveDraft, 250);
  };

  // Restore saved field values into form
  if (draft) {
    const setVal = (id, v) => { const el = document.getElementById(id); if (el && v !== undefined && v !== null && v !== '') el.value = v; };
    setVal('sf-pkg', draft.pkg);
    setVal('sf-title', draft.title);
    setVal('sf-ver', draft.ver);
    setVal('sf-cat', draft.cat);
    setVal('sf-short', draft.short);
    setVal('sf-full', draft.full);
    setVal('sf-url', draft.url);
    setVal('sf-size', draft.size);
    setVal('sf-min', draft.min);
    setVal('sf-sha', draft.sha);
    setVal('sf-changelog', draft.changelog);
    setVal('sf-icon-url', draft.iconUrl);
    setVal('sf-og-url', draft.ogUrl);
    const offEl = document.getElementById('sf-offline');
    if (offEl) offEl.checked = Boolean(draft.offline);
    const naEl = document.getElementById('sf-noads');
    if (naEl) naEl.checked = Boolean(draft.noAds);
    if (draft.title) { const pt = document.getElementById('og-prev-title'); if (pt) pt.textContent = `${draft.title} — App Store`; }
    if (draft.short) { const pd = document.getElementById('og-prev-desc'); if (pd) pd.textContent = draft.short; }
  }

  document.getElementById('discard-draft-btn')?.addEventListener('click', () => {
    clearSubmitDraft();
    state.subIcon = null; state.subOg = null; state.subShots = []; state.subApkFile = null;
    showToast(bn ? 'ড্রাফ্ট মুছে ফেলা হয়েছে।' : 'Draft discarded.');
    render();
  });

  const renderShots = () => {
    const grid = document.getElementById('sf-shots-grid');
    if (!grid) return;
    grid.innerHTML = state.subShots.map((m, i) => `<div class="shot-admin-item">
      <img src="${esc(safeImgSrc(m.dataUrl))}" alt="" />
      <div class="shot-admin-foot"><span>${kbLabel(m.byteSize)}</span><button type="button" data-rm-subshot="${i}" style="border:none;background:none;color:var(--danger);cursor:pointer;font-weight:700;">×</button></div>
    </div>`).join('');
    grid.querySelectorAll('[data-rm-subshot]').forEach((b) => {
      b.addEventListener('click', () => { state.subShots.splice(Number(b.dataset.rmSubshot), 1); renderShots(); collectAndSaveDraft(); });
    });
  };
  renderShots();

  document.getElementById('sub-form')?.addEventListener('input', scheduleDraftSave);
  document.getElementById('sub-form')?.addEventListener('change', scheduleDraftSave);
  if (window.__masDraftPagehide) window.removeEventListener('pagehide', window.__masDraftPagehide);
  window.__masDraftPagehide = collectAndSaveDraft;
  window.addEventListener('pagehide', window.__masDraftPagehide);

  document.getElementById('mode-new')?.addEventListener('click', () => { state.subType = 'new'; state.subUpdateShowInfo = false; collectAndSaveDraft(); render(); });
  document.getElementById('mode-upd')?.addEventListener('click', () => { state.subType = 'update'; state.subUpdateShowInfo = false; collectAndSaveDraft(); render(); });
  document.getElementById('toggle-update-info')?.addEventListener('click', (e) => {
    state.subUpdateShowInfo = !state.subUpdateShowInfo;
    const section = document.getElementById('sf-info-section');
    const btn = e.currentTarget;
    if (section) section.style.display = state.subUpdateShowInfo ? '' : 'none';
    const titleInp = document.getElementById('sf-title');
    if (titleInp) titleInp.required = Boolean(state.subUpdateShowInfo);
    btn.setAttribute('aria-expanded', state.subUpdateShowInfo ? 'true' : 'false');
    btn.innerHTML = `<span>${bn
      ? (state.subUpdateShowInfo ? 'তথ্য আপডেট বক্স লুকান' : 'অন্যান্য তথ্য আপডেট করতে চান? (নাম, বিবরণ, আইকন, স্ক্রিনশট...)')
      : (state.subUpdateShowInfo ? 'Hide app info fields' : 'Want to update app info too? (name, description, icon, screenshots...)')}</span><span>${state.subUpdateShowInfo ? '▴' : '▾'}</span>`;
  });
  document.getElementById('pick-my-app')?.addEventListener('change', (e) => {
    const app = state.myApps.find((a) => a.packageName === e.target.value);
    if (!app) return;
    document.getElementById('sf-pkg').value = app.packageName;
    const verEl = document.getElementById('sf-ver');
    if (verEl && !verEl.value.trim()) verEl.placeholder = bn ? `বর্তমান: v${app.version} — নতুন ভার্সন লিখুন` : `Current: v${app.version} — enter new version`;
    document.getElementById('sf-title').value = app.title || '';
    document.getElementById('sf-cat').value = app.category || 'Utilities';
    document.getElementById('sf-short').value = app.shortDesc || '';
    document.getElementById('sf-full').value = app.fullDesc || '';
    document.getElementById('sf-min').value = app.minAndroid || 'Android 7.0+';
    document.getElementById('sf-icon-url').value = app.iconUrl || '';
    document.getElementById('sf-og-url').value = app.ogImageUrl || '';
    document.getElementById('sf-offline').checked = Boolean(app.offline);
    document.getElementById('sf-noads').checked = Boolean(app.noAds);
    document.getElementById('og-prev-title').textContent = `${app.title} — App Store`;
    document.getElementById('og-prev-desc').textContent = app.shortDesc || '';
    collectAndSaveDraft();
  });

  if (state.pendingUpdatePkg) {
    const targetPkg = state.pendingUpdatePkg;
    state.pendingUpdatePkg = '';
    const sel = document.getElementById('pick-my-app');
    if (sel) {
      sel.value = targetPkg;
      sel.dispatchEvent(new Event('change'));
    }
  }

  document.getElementById('sf-title')?.addEventListener('input', (e) => {
    document.getElementById('og-prev-title').textContent = `${e.target.value || 'App Name'} — App Store`;
  });
  document.getElementById('sf-short')?.addEventListener('input', (e) => {
    document.getElementById('og-prev-desc').textContent = e.target.value || 'Short description appears here...';
  });
  document.getElementById('sf-icon-file')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      state.subIcon = await compressImageToDataUrl(f, { maxW: 320, maxH: 320, maxBytes: 55000, quality: 0.78 });
      document.getElementById('sf-icon-hint').textContent = `Compressed: ${kbLabel(state.subIcon.byteSize)}`;
      collectAndSaveDraft();
    } catch (err) { showToast(err.message); }
  });
  document.getElementById('sf-og-file')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      state.subOg = await compressCover1200x630(f, 88000);
      document.getElementById('sf-og-hint').textContent = `Compressed: ${kbLabel(state.subOg.byteSize)}`;
      document.getElementById('og-prev-img').src = state.subOg.dataUrl;
      collectAndSaveDraft();
    } catch (err) { showToast(err.message); }
  });
  document.getElementById('sf-shots-file')?.addEventListener('change', async (e) => {
    for (const f of [...(e.target.files || [])]) {
      if (state.subShots.length >= 6) break;
      try {
        const comp = await compressImageToDataUrl(f, { maxW: 720, maxH: 1280, maxBytes: 75000, quality: 0.72 });
        state.subShots.push(comp);
      } catch (err) { showToast(err.message); }
    }
    renderShots();
    collectAndSaveDraft();
  });

  document.getElementById('sf-apk-file')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0] || null;
    state.subApkFile = f;
    const hint = document.getElementById('sf-apk-hint');
    if (!f) return;
    if (!/\.apk$/i.test(f.name)) {
      state.subApkFile = null;
      e.target.value = '';
      return showToast(bn ? 'শুধুমাত্র .apk ফাইল সিলেক্ট করুন।' : 'Please select an .apk file.');
    }
    const mbNum = f.size / (1024 * 1024);
    const mb = `${mbNum.toFixed(2)} MB`;
    const sizeInp = document.getElementById('sf-size');
    if (sizeInp) sizeInp.value = mb;
    if (f.size > MAX_DIRECT_APK_BYTES) {
      if (hint) {
        hint.innerHTML = `<span style="color:var(--danger);font-weight:600;">${
          bn
            ? `এই APK টি ${mb} (ডাইরেক্ট আপলোড লিমিট ৫০০ MB)। বড় APK এর জন্য নিচে সরাসরি https:// লিংক দিন।`
            : `This APK is ${mb} (direct upload limit is 500 MB). For larger APKs, paste a direct https:// link below.`
        }</span>`;
      }
      showToast(
        bn
          ? 'APK টি ৫০০ MB এর বেশি — ডাইরেক্ট https:// লিংক ব্যবহার করুন।'
          : 'APK exceeds 500 MB — please use a direct https:// APK URL.',
        5000
      );
      collectAndSaveDraft();
      return;
    }
    // Avoid reading huge >50 MB files into mobile RAM just for SHA-256
    if (f.size > 50 * 1024 * 1024) {
      if (hint) {
        hint.textContent = bn
          ? `প্রস্তুত: ${f.name} (${mb}) · ব্যাকগ্রাউন্ডে আপলোড হবে`
          : `Ready: ${f.name} (${mb}) · Will upload in background`;
      }
      collectAndSaveDraft();
      return;
    }
    if (hint) hint.textContent = `${f.name} (${mb}) — calculating SHA-256...`;
    try {
      const sha = await computeSha256(f);
      const shaInp = document.getElementById('sf-sha');
      if (shaInp) shaInp.value = sha;
      if (hint) hint.textContent = `Ready: ${f.name} (${mb}) · SHA-256 verified`;
    } catch {
      if (hint) hint.textContent = `Ready: ${f.name} (${mb})`;
    }
    collectAndSaveDraft();
  });

  document.getElementById('sub-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pkg = document.getElementById('sf-pkg').value.trim().toLowerCase();
    const ver = document.getElementById('sf-ver').value.trim();
    if (!PKG_REGEX.test(pkg)) return showToast('Invalid package name (e.g. com.author.app).');

    let downloadUrl = document.getElementById('sf-url').value.trim();
    const workerBase = state.storeConfig?.workerBaseUrl || '';
    const progSlot = document.getElementById('sf-apk-progress');

    if (!state.subApkFile && !/^https:\/\//i.test(downloadUrl)) {
      return showToast(bn ? 'একটি .apk ফাইল আপলোড করুন অথবা সঠিক https:// লিংক দিন।' : 'Please choose an .apk file or enter a valid https:// URL.');
    }

    // Check direct-upload 500 MB+ cap upfront before sending any data
    if (state.subApkFile && workerBase && state.subApkFile.size > MAX_DIRECT_APK_BYTES) {
      const mb = (state.subApkFile.size / 1048576).toFixed(1);
      const msg = bn
        ? `এই APK টি ${mb} MB। ডাইরেক্ট আপলোডে সর্বোচ্চ ৫০০ MB সাপোর্ট করে — বড় APK এর জন্য নিচে সরাসরি https:// লিংক পেস্ট করুন।`
        : `This APK is ${mb} MB. Direct upload supports up to 500 MB — for larger APKs, paste a direct https:// APK link below.`;
      if (progSlot) {
        progSlot.innerHTML = `<div class="notice notice-warn" style="margin-top:8px;">${esc(msg)}</div>`;
      }
      showToast(msg, 6000);
      document.getElementById('sf-url')?.focus();
      return;
    }

    const mediaItems = [];
    if (state.subIcon) mediaItems.push({ kind: 'icon', ...state.subIcon });
    if (state.subOg) mediaItems.push({ kind: 'og', ...state.subOg });
    state.subShots.forEach((s) => mediaItems.push({ kind: 'screenshot', ...s }));

    const existingApp = isUpdate ? state.myApps.find((a) => a.packageName === pkg) : null;
    const rawTitle = document.getElementById('sf-title').value.trim();
    const rawShort = document.getElementById('sf-short').value.trim();
    const finalTitle = rawTitle || existingApp?.title || '';
    const finalShort = rawShort || existingApp?.shortDesc || '';
    if (!finalTitle) {
      return showToast(bn ? 'অ্যাপের নাম দিন অথবা তালিকা থেকে আপনার অ্যাপ সিলেক্ট করুন।' : 'Please select your app or enter an app name.');
    }
    if (!isUpdate && finalShort.length < 10) {
      return showToast(bn ? 'সংক্ষিপ্ত বিবরণ কমপক্ষে ১০ অক্ষরের দিন।' : 'Short description must be at least 10 characters.');
    }

    const basePayload = {
      user: state.user,
      profile: state.profile,
      submissionType: state.subType,
      packageName: pkg,
      title: finalTitle,
      shortDesc: finalShort,
      fullDesc: document.getElementById('sf-full').value.trim() || (isUpdate ? (existingApp?.fullDesc || '') : ''),
      category: document.getElementById('sf-cat').value || existingApp?.category || 'Utilities',
      version: ver,
      minAndroid: document.getElementById('sf-min').value.trim() || existingApp?.minAndroid || 'Android 7.0+',
      size: document.getElementById('sf-size').value.trim(),
      sha256: document.getElementById('sf-sha').value.trim(),
      downloadUrl,
      releaseTag: '',
      releaseId: 0,
      changelog: document.getElementById('sf-changelog').value.trim(),
      iconUrl: document.getElementById('sf-icon-url').value.trim() || (isUpdate ? (existingApp?.iconUrl || '') : ''),
      ogImageUrl: document.getElementById('sf-og-url').value.trim() || (isUpdate ? (existingApp?.ogImageUrl || '') : ''),
      screenshotUrls: isUpdate && Array.isArray(existingApp?.screenshotUrls) ? existingApp.screenshotUrls : [],
      offline: isUpdate && !state.subUpdateShowInfo ? Boolean(existingApp?.offline) : document.getElementById('sf-offline').checked,
      noAds: isUpdate && !state.subUpdateShowInfo ? Boolean(existingApp?.noAds) : document.getElementById('sf-noads').checked,
      storeConfig: state.storeConfig,
    };

    // Non-blocking background upload for APK files (user can leave this screen freely)
    if (state.subApkFile && workerBase) {
      collectAndSaveDraft();
      const apkFile = state.subApkFile;
      state.subIcon = null; state.subOg = null; state.subShots = []; state.subApkFile = null;
      startBackgroundAppSubmit({
        file: apkFile,
        payload: basePayload,
        mediaItems,
        workerBase,
        bn,
      });
      switchTab('my');
      return;
    }

    if (state.subApkFile && !downloadUrl) {
      return showToast(bn ? 'ডাইরেক্ট আপলোড চালু হয়নি। আপাতত নিচে ডাইরেক্ট https:// APK লিংক দিন।' : 'Direct APK upload is not enabled yet. Please paste a direct https:// APK URL.');
    }

    const btn = document.getElementById('sub-submit-btn');
    btn.disabled = true;
    showBusy(
      bn ? 'অ্যাপ রিভিউতে পাঠানো হচ্ছে...' : 'Submitting for review...',
      bn ? 'ছবি ও তথ্য সংরক্ষণ করা হচ্ছে, একটু অপেক্ষা করুন' : 'Saving images and app details, please wait',
      null
    );

    try {
      const res = await createSubmission({ ...basePayload, mediaItems });
      notifyWorker(workerBase, { type: 'submission', submissionId: res.submissionId });
      clearSubmitDraft();
      state.subIcon = null; state.subOg = null; state.subShots = []; state.subApkFile = null;
      state.mySubs = await listMySubmissions(state.user.uid);
      hideBusy();
      state.tab = 'my';
      showToast(t(state.lang).underReviewNotice, 4000);
      render();
    } catch (err) {
      hideBusy();
      btn.disabled = false;
      showToast(err.message || 'Submission failed.', 4500);
    }
  });
}

// ============================================================
// SUPER ADMIN CONSOLE (muhammedomor.dev@gmail.com ONLY)
// ============================================================
function renderAdminConsole(root) {
  const pendingCount = state.allSubs.filter((s) => s.status === 'pending' || s.status === 'flagged').length;
  const openRepCount = state.allReports.filter((r) => r.status === 'open').length;
  const openFbCount = state.allFeedbacks.filter((f) => f.status === 'open').length;
  const tabs = [
    { key: 'analytics', label: 'Analytics' },
    { key: 'queue', label: `Queue (${pendingCount})` },
    { key: 'apps', label: `Live Apps (${state.allApps.length})` },
    { key: 'feedback', label: `Feedback (${openFbCount})` },
    { key: 'reports', label: `Reports (${openRepCount})` },
    { key: 'devs', label: `Developers (${state.allDevs.length})` },
    { key: 'reviews', label: `Reviews (${state.allReviews.length})` },
    { key: 'bans', label: `Banned (${state.bannedPkgs.length})` },
    { key: 'settings', label: 'Settings & OG' },
  ];
  root.innerHTML = `
    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
      <span class="notice notice-ok" style="padding:6px 12px;font-size:0.8rem;">Admin: <strong>${esc(ADMIN_EMAIL)}</strong></span>
      <a class="btn btn-outline btn-sm" href="${BASE}/" target="_blank">Open Public Store ↗</a>
    </div>
    <div class="tabs-bar">
      ${tabs.map((tb) => `<button type="button" class="tab-btn ${state.tab === tb.key ? 'active' : ''}" data-adm-tab="${tb.key}">${esc(tb.label)}</button>`).join('')}
    </div>
    <div id="adm-body"></div>
  `;
  root.querySelectorAll('[data-adm-tab]').forEach((b) => {
    b.addEventListener('click', () => switchTab(b.dataset.admTab));
  });
  const body = document.getElementById('adm-body');
  if (state.tab === 'analytics') renderAdmAnalytics(body);
  else if (state.tab === 'queue') renderAdmQueue(body);
  else if (state.tab === 'apps') renderAdmApps(body);
  else if (state.tab === 'feedback') renderAdmFeedback(body);
  else if (state.tab === 'reports') renderAdmReports(body);
  else if (state.tab === 'devs') renderAdmDevs(body);
  else if (state.tab === 'reviews') renderAdmReviews(body);
  else if (state.tab === 'bans') renderAdmBans(body);
  else if (state.tab === 'settings') renderAdmSettings(body);
}

function renderAdmAnalytics(body) {
  const liveCount = state.allApps.filter((a) => a.status === 'published').length;
  const totalDl = state.allApps.reduce((s, a) => s + Number(a.downloadCount || 0), 0);
  const flaggedCount = state.allSubs.filter((s) => s.status === 'flagged').length;
  const pendingCount = state.allSubs.filter((s) => s.status === 'pending').length;
  const verifiedDevs = state.allDevs.filter((d) => d.verified).length;
  const openReports = state.allReports.filter((r) => r.status === 'open').length;
  const topApps = [...state.allApps].sort((a, b) => (b.downloadCount || 0) - (a.downloadCount || 0)).slice(0, 8);

  body.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card"><div class="kpi-val">${liveCount}</div><div class="kpi-lbl">Published Apps</div></div>
      <div class="kpi-card"><div class="kpi-val">${totalDl}</div><div class="kpi-lbl">Completed Downloads</div></div>
      <div class="kpi-card"><div class="kpi-val">${pendingCount} / ${flaggedCount}</div><div class="kpi-lbl">Pending / Flagged</div></div>
      <div class="kpi-card"><div class="kpi-val">${openReports}</div><div class="kpi-lbl">Open Reports</div></div>
      <div class="kpi-card"><div class="kpi-val">${state.allReviews.length}</div><div class="kpi-lbl">Total Reviews</div></div>
      <div class="kpi-card"><div class="kpi-val">${state.allDevs.length}</div><div class="kpi-lbl">Developers (${verifiedDevs} ✓)</div></div>
      <div class="kpi-card"><div class="kpi-val">${state.bannedPkgs.length}</div><div class="kpi-lbl">Banned Packages</div></div>
      <div class="kpi-card"><div class="kpi-val">${state.storeConfig?.autoApproveEnabled === true ? 'ON' : 'OFF'}</div><div class="kpi-lbl">Auto-Approve (${state.storeConfig?.minDelayMin ?? 5}–${state.storeConfig?.maxDelayMin ?? 7}m)</div></div>
    </div>
    <div class="panel">
      <h2 style="margin:0 0 10px;font-size:1.1rem;">Top Apps</h2>
      ${topApps.length === 0 ? `<p style="color:var(--ink-muted);margin:0;">No live apps yet.</p>` : topApps.map((a, i) => `
        <div class="list-row" style="align-items:center;">
          <strong style="width:28px;">#${i + 1}</strong>
          <div class="list-row-meta">
            <strong>${esc(a.title)}</strong> <span class="mono" style="font-size:0.74rem;color:var(--ink-muted);">(${esc(a.packageName)})</span>
            <div style="font-size:0.8rem;color:var(--ink-muted);">${a.downloadCount || 0} downloads · v${esc(a.version)} · ${esc(a.status)}</div>
          </div>
          <a class="btn btn-outline btn-sm" href="${BASE}/apk/${encodeURIComponent(a.packageName)}" target="_blank">Open</a>
        </div>
      `).join('')}
    </div>
  `;
}

function renderAdmQueue(body) {
  const filters = ['all', 'pending', 'flagged', 'approved', 'rejected'];
  const list = state.allSubs.filter((s) => state.queueFilter === 'all' || s.status === state.queueFilter);
  body.innerHTML = `
    <div class="sort-pills">
      ${filters.map((f) => `<button type="button" class="sort-btn ${state.queueFilter === f ? 'active' : ''}" data-qf="${f}">${f.toUpperCase()} (${f === 'all' ? state.allSubs.length : state.allSubs.filter((x) => x.status === f).length})</button>`).join('')}
    </div>
    <div class="panel">
      ${list.length === 0 ? `<p style="color:var(--ink-muted);margin:0;">No submissions in this queue.</p>` : list.map((s) => {
        return `<div class="list-row">
          <div class="list-row-meta">
            <div style="font-weight:700;">${esc(s.title)} <span class="mono" style="font-weight:400;">v${esc(s.version)}</span></div>
            <div class="mono" style="font-size:0.75rem;color:var(--ink-muted);">${esc(s.packageName)} · by @${esc(s.developerId)} (${esc(s.submissionType || 'new')})</div>
            <div style="font-size:0.8rem;margin-top:4px;">
              <span class="status-${esc(s.status)}">${esc(s.status.toUpperCase())}</span>
              ${s.status === 'pending' ? ` · <span style="color:var(--ink-muted);">${state.storeConfig?.autoApproveEnabled === true ? 'Pending server review' : 'Manual approval required'}</span>` : ''}
            </div>
            ${s.flaggedReason ? `<div class="notice notice-error" style="margin-top:6px;padding:6px 10px;font-size:0.78rem;">⚠️ ${esc(s.flaggedReason)}</div>` : ''}
            <div style="font-size:0.8rem;color:var(--ink-secondary);margin-top:4px;">${esc(s.shortDesc)}</div>
            ${s.downloadUrl ? `<div class="mono" style="font-size:0.72rem;margin-top:4px;"><a href="${esc(s.downloadUrl)}" target="_blank" style="text-decoration:underline;">APK Link ↗</a></div>` : ''}
            <div id="sub-media-${esc(s.submissionId)}"></div>
          </div>
          <div class="list-row-actions">
            ${s.hasPendingMedia ? `<button type="button" class="btn btn-outline btn-sm" data-view-media="${esc(s.submissionId)}">Media (${s.mediaCount || 0})</button>` : ''}
            ${s.status !== 'approved' ? `<button type="button" class="btn btn-primary btn-sm" data-approve-sub="${esc(s.submissionId)}">Approve Now</button>` : ''}
            ${s.status === 'pending' ? `<button type="button" class="btn btn-outline btn-sm" data-hold-sub="${esc(s.submissionId)}">Hold</button>` : ''}
            ${s.status !== 'rejected' ? `<button type="button" class="btn btn-danger-outline btn-sm" data-reject-sub="${esc(s.submissionId)}">Reject</button>` : ''}
            <button type="button" class="btn btn-danger btn-sm" data-ban-sub="${esc(s.submissionId)}">Ban & Del</button>
          </div>
        </div>`;
      }).join('')}
    </div>
  `;

  body.querySelectorAll('[data-qf]').forEach((b) => b.addEventListener('click', () => { state.queueFilter = b.dataset.qf; render(); }));
  body.querySelectorAll('[data-view-media]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.viewMedia;
      const slot = document.getElementById(`sub-media-${id}`);
      const items = await listSubmissionMedia(id);
      slot.innerHTML = `<div class="shot-admin-grid">${items.map((m) => `<div class="shot-admin-item"><img src="${esc(safeImgSrc(m.dataUrl))}" alt="" /><div class="shot-admin-foot"><span>${esc(m.kind)}</span><span>${kbLabel(m.byteSize)}</span></div></div>`).join('')}</div>`;
    });
  });
  body.querySelectorAll('[data-approve-sub]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sub = state.allSubs.find((x) => x.submissionId === btn.dataset.approveSub);
      if (!sub) return;
      btn.disabled = true;
      try {
        await withBusy('Approving & publishing...', sub.packageName, async () => {
          await adminApproveAndPublishSubmission(sub);
          notifyWorker(state.storeConfig?.workerBaseUrl, { type: 'publish_release', packageName: sub.packageName, submissionId: sub.submissionId });
          await loadWorkspace();
        });
        showToast(`Approved & published ${sub.packageName}!`);
        render();
      } catch (err) {
        btn.disabled = false;
        showToast(err.message || 'Approve failed.');
      }
    });
  });
  body.querySelectorAll('[data-hold-sub]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await withBusy('Holding submission...', 'Updating status', async () => {
        await updateSubmissionStatus(btn.dataset.holdSub, 'flagged', 'Held for manual review');
        await loadWorkspace();
      });
      render();
    });
  });
  body.querySelectorAll('[data-reject-sub]').forEach((btn) => {
    btn.addEventListener('click', () => openRejectModal(btn.dataset.rejectSub));
  });
  body.querySelectorAll('[data-ban-sub]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sub = state.allSubs.find((x) => x.submissionId === btn.dataset.banSub);
      if (!sub || !confirm(`Ban package "${sub.packageName}" permanently and delete submission?`)) return;
      await withBusy('Banning package...', sub.packageName, async () => {
        await banPackage(sub.packageName, 'Violates store guidelines');
        await deleteSubmission(sub.submissionId);
        await loadWorkspace();
      });
      showToast(`Banned ${sub.packageName}`);
      render();
    });
  });
}

function openRejectModal(submissionId) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `<div class="modal-box">
    <h3>Reject Submission</h3>
    <div class="form-group" style="margin-bottom:10px;">
      <label>Preset reason</label>
      <select class="select" id="rej-preset">
        ${VIOLATION_PRESETS.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}
      </select>
    </div>
    <div class="form-group">
      <label>Additional note (visible to developer)</label>
      <textarea class="textarea" id="rej-note" style="min-height:70px;"></textarea>
    </div>
    <div class="modal-actions">
      <button type="button" class="btn btn-outline btn-sm" id="rej-cancel">Cancel</button>
      <button type="button" class="btn btn-danger btn-sm" id="rej-confirm">Reject</button>
    </div>
  </div>`;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  wrap.querySelector('#rej-cancel').addEventListener('click', close);
  wrap.querySelector('#rej-confirm').addEventListener('click', async () => {
    const note = [wrap.querySelector('#rej-preset').value, wrap.querySelector('#rej-note').value.trim()].filter(Boolean).join(' — ');
    await withBusy('Rejecting submission...', 'Updating status', async () => {
      await updateSubmissionStatus(submissionId, 'rejected', note);
      await loadWorkspace();
    });
    close();
    showToast('Submission rejected.');
    render();
  });
}

function renderAdmApps(body) {
  if (state.editingPkg !== null) return renderAdmAppEditor(body);
  body.innerHTML = `
    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px;">
      <h2 style="margin:0;font-size:1.15rem;">Live Catalog Control</h2>
      <button type="button" class="btn btn-primary btn-sm" id="new-live-app">+ Add / Publish App</button>
    </div>
    <div class="panel">
      ${state.allApps.length === 0 ? `<p style="color:var(--ink-muted);margin:0;">No published apps yet.</p>` : state.allApps.map((a) => `
        <div class="list-row">
          <div class="list-row-meta">
            <div style="font-weight:700;">${esc(a.title)} <span class="mono" style="font-weight:400;">v${esc(a.version)}</span> ${a.editorsPick ? '🏅' : ''}</div>
            <div class="mono" style="font-size:0.74rem;color:var(--ink-muted);">${esc(a.packageName)} · ${esc(a.developerName)}</div>
            <div style="font-size:0.8rem;"><span class="status-${esc(a.status)}">${esc(a.status.toUpperCase())}</span> · ${a.downloadCount || 0} completed downloads</div>
          </div>
          <div class="list-row-actions">
            ${a.previousVersion && a.previousDownloadUrl ? `<button type="button" class="btn btn-outline btn-sm" data-rollback-app="${esc(a.packageName)}">↩ v${esc(a.previousVersion)}</button>` : ''}
            <button type="button" class="btn btn-outline btn-sm" data-edit-app="${esc(a.packageName)}">Edit</button>
            <a class="btn btn-outline btn-sm" href="${BASE}/apk/${encodeURIComponent(a.packageName)}" target="_blank">View</a>
            <button type="button" class="btn btn-outline btn-sm" data-toggle-hide="${esc(a.packageName)}">${a.status === 'published' ? 'Hide' : 'Publish'}</button>
            <button type="button" class="btn btn-danger btn-sm" data-del-app="${esc(a.packageName)}">Delete</button>
          </div>
        </div>
      `).join('')}
    </div>
  `;
  document.getElementById('new-live-app')?.addEventListener('click', () => {
    state.editingPkg = ''; state.editIcon = null; state.editOg = null; state.editShots = []; state.editExistingMedia = []; render();
  });
  body.querySelectorAll('[data-rollback-app]').forEach((b) => {
    b.addEventListener('click', async () => {
      const app = state.allApps.find((x) => x.packageName === b.dataset.rollbackApp);
      if (!app || !confirm(`Roll back "${app.title}" to v${app.previousVersion}?`)) return;
      try {
        await adminRollbackApp(app);
        showToast(`Rolled back to v${app.previousVersion}!`);
        await loadWorkspace();
        render();
      } catch (err) { showToast(err.message); }
    });
  });
  body.querySelectorAll('[data-edit-app]').forEach((b) => {
    b.addEventListener('click', async () => {
      state.editingPkg = b.dataset.editApp;
      state.editIcon = null; state.editOg = null; state.editShots = [];
      state.editExistingMedia = await listAppMedia(state.editingPkg);
      render();
    });
  });
  body.querySelectorAll('[data-toggle-hide]').forEach((b) => {
    b.addEventListener('click', async () => {
      const app = state.allApps.find((x) => x.packageName === b.dataset.toggleHide);
      if (!app) return;
      await adminSaveApp({ ...app, status: app.status === 'published' ? 'hidden' : 'published' });
      await loadWorkspace();
      render();
    });
  });
  body.querySelectorAll('[data-del-app]').forEach((b) => {
    b.addEventListener('click', async () => {
      const pkg = b.dataset.delApp;
      if (!confirm(`Delete "${pkg}" permanently?`)) return;
      await adminDeleteApp(pkg, state.storeConfig?.workerBaseUrl || '');
      showToast(`Deleted ${pkg}`);
      await loadWorkspace();
      render();
    });
  });
}

function renderAdmFeedback(body) {
  body.innerHTML = `<div class="panel">
    <h2 style="margin:0 0 10px;font-size:1.15rem;">Developer Feedback</h2>
    ${state.allFeedbacks.length === 0 ? `<p style="color:var(--ink-muted);margin:0;">No feedback yet.</p>` : state.allFeedbacks.map((f) => `
      <div class="list-row">
        <div class="list-row-meta">
          <div style="font-weight:700;">${esc(f.developerName)} <span class="mono" style="font-weight:400;font-size:0.74rem;color:var(--ink-muted);">@${esc(f.developerId)} · ${esc(f.category)} · ${esc(f.source || 'web')}</span></div>
          <div style="font-size:0.88rem;margin:4px 0;">${esc(f.message)}</div>
          <div style="font-size:0.78rem;color:var(--ink-muted);">Status: <strong>${esc(f.status)}</strong></div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;">
            <input class="input" data-fbreply="${esc(f.feedbackId)}" value="${esc(f.adminReply || '')}" placeholder="Write reply to developer..." style="flex:1;min-width:180px;padding:6px 10px;font-size:0.82rem;" />
            <select class="select" data-fbstatus="${esc(f.feedbackId)}" style="width:auto;padding:6px 10px;font-size:0.82rem;">
              <option value="open" ${f.status === 'open' ? 'selected' : ''}>open</option>
              <option value="planned" ${f.status === 'planned' ? 'selected' : ''}>planned</option>
              <option value="resolved" ${f.status === 'resolved' ? 'selected' : ''}>resolved</option>
            </select>
            <button type="button" class="btn btn-primary btn-sm" data-fbsave="${esc(f.feedbackId)}">Save</button>
            <button type="button" class="btn btn-danger-outline btn-sm" data-fbdel="${esc(f.feedbackId)}">Delete</button>
          </div>
        </div>
      </div>
    `).join('')}
  </div>`;
  body.querySelectorAll('[data-fbsave]').forEach((b) => {
    b.addEventListener('click', async () => {
      const id = b.dataset.fbsave;
      const fb = state.allFeedbacks.find((x) => x.feedbackId === id);
      if (!fb) return;
      const adminReply = body.querySelector(`[data-fbreply="${id}"]`).value.trim();
      const status = body.querySelector(`[data-fbstatus="${id}"]`).value;
      await withBusy('Updating feedback...', '', async () => {
        await updateFeedbackAdmin(fb, { status, adminReply });
        await loadWorkspace();
      });
      showToast('Feedback updated.');
      render();
    });
  });
  body.querySelectorAll('[data-fbdel]').forEach((b) => {
    b.addEventListener('click', async () => {
      await withBusy('Deleting feedback...', '', async () => {
        await deleteFeedback(b.dataset.fbdel);
        await loadWorkspace();
      });
      render();
    });
  });
}

function renderAdmAppEditor(body) {
  const existing = state.editingPkg ? state.allApps.find((a) => a.packageName === state.editingPkg) : null;
  const cats = getCategories();
  body.innerHTML = `<div class="panel">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
      <h2 style="margin:0;font-size:1.15rem;">${existing ? `Edit ${esc(existing.packageName)}` : 'Publish New Live App'}</h2>
      <button type="button" class="btn btn-outline btn-sm" id="cancel-edit-app">← Back</button>
    </div>
    <form id="adm-app-form">
      <div class="form-grid">
        <div class="form-group">
          <label>Package Name *</label>
          <input class="input mono" id="af-pkg" required value="${esc(existing?.packageName || '')}" ${existing ? 'readonly' : ''} placeholder="com.miniappstorebd.app" />
        </div>
        <div class="form-group">
          <label>Title *</label>
          <input class="input" id="af-title" required maxlength="80" value="${esc(existing?.title || '')}" />
        </div>
        <div class="form-group">
          <label>Developer Name</label>
          <input class="input" id="af-devname" maxlength="60" value="${esc(existing?.developerName || 'MiniAppStoreBD')}" />
        </div>
        <div class="form-group">
          <label>Developer ID (@handle)</label>
          <input class="input mono" id="af-devid" maxlength="40" value="${esc(existing?.developerId || 'miniappstorebd')}" />
        </div>
        <div class="form-group">
          <label>Category</label>
          <select class="select" id="af-cat">${cats.map((c) => `<option value="${esc(c)}" ${existing?.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
        </div>
        <div class="form-group">
          <label>Version *</label>
          <input class="input" id="af-ver" required maxlength="32" value="${esc(existing?.version || '1.0.0')}" />
        </div>
        <div class="form-group">
          <label>Size</label>
          <input class="input" id="af-size" maxlength="32" value="${esc(existing?.size || '')}" placeholder="12 MB" />
        </div>
        <div class="form-group">
          <label>Status</label>
          <select class="select" id="af-status">
            <option value="published" ${existing?.status === 'published' ? 'selected' : ''}>published</option>
            <option value="hidden" ${existing?.status === 'hidden' ? 'selected' : ''}>hidden</option>
            <option value="banned" ${existing?.status === 'banned' ? 'selected' : ''}>banned</option>
          </select>
        </div>
        <div class="form-group full">
          <label>Short Description * (max 160)</label>
          <input class="input" id="af-short" required maxlength="160" value="${esc(existing?.shortDesc || '')}" />
        </div>
        <div class="form-group full">
          <label>Full Description</label>
          <textarea class="textarea" id="af-full" maxlength="4000">${esc(existing?.fullDesc || '')}</textarea>
        </div>
        <div class="form-group full">
          <label>APK Download URL (https://...)</label>
          <input class="input" id="af-url" type="url" maxlength="600" value="${esc(existing?.downloadUrl || '')}" />
        </div>
        <div class="form-group full">
          <label>What's New / Changelog</label>
          <textarea class="textarea" id="af-change" maxlength="1500" style="min-height:70px;">${esc(existing?.changelog || '')}</textarea>
        </div>
        <div class="form-group">
          <label>SHA-256</label>
          <input class="input mono" id="af-sha" maxlength="128" value="${esc(existing?.sha256 || '')}" />
        </div>
        <div class="form-group">
          <label>Min Android</label>
          <input class="input" id="af-min" maxlength="40" value="${esc(existing?.minAndroid || 'Android 7.0+')}" />
        </div>
        <div class="form-group full" style="display:flex;flex-wrap:wrap;flex-direction:row;gap:14px;">
          <label style="display:flex;align-items:center;gap:6px;"><input type="checkbox" id="af-offline" ${existing?.offline ? 'checked' : ''} /> Offline</label>
          <label style="display:flex;align-items:center;gap:6px;"><input type="checkbox" id="af-noads" ${existing?.noAds ? 'checked' : ''} /> No ads</label>
          <label style="display:flex;align-items:center;gap:6px;"><input type="checkbox" id="af-editors" ${existing?.editorsPick ? 'checked' : ''} /> Editor's Pick</label>
          <span class="form-hint" style="margin:0;align-self:center;">(Featured automatically shows the 3 most recently published apps)</span>
        </div>
        <div class="form-group">
          <label>Upload Compressed Icon</label>
          <input type="file" class="input" id="af-icon-file" accept="image/*" />
          <span class="form-hint" id="af-icon-hint"></span>
        </div>
        <div class="form-group">
          <label>Upload Compressed OG Banner (1200×630)</label>
          <input type="file" class="input" id="af-og-file" accept="image/*" />
          <span class="form-hint" id="af-og-hint"></span>
        </div>
        <div class="form-group full">
          <label>Add Compressed Screenshots</label>
          <input type="file" class="input" id="af-shots-file" accept="image/*" multiple />
        </div>
      </div>

      ${state.editExistingMedia.length ? `
        <div style="margin-top:12px;">
          <div style="font-size:0.82rem;font-weight:600;">Stored Media (${state.editExistingMedia.length})</div>
          <div class="shot-admin-grid">
            ${state.editExistingMedia.map((m) => `<div class="shot-admin-item"><img src="${esc(safeImgSrc(m.dataUrl))}" alt="" /><div class="shot-admin-foot"><span>${esc(m.kind)}</span><button type="button" data-del-media="${esc(m.id)}" style="border:none;background:none;color:var(--danger);cursor:pointer;font-weight:700;">×</button></div></div>`).join('')}
          </div>
        </div>
      ` : ''}

      <div style="margin-top:16px;">
        <button type="submit" class="btn btn-primary">Save App Live</button>
      </div>
    </form>
  </div>`;

  document.getElementById('cancel-edit-app')?.addEventListener('click', () => { state.editingPkg = null; render(); });
  document.getElementById('af-icon-file')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (f) { state.editIcon = await compressImageToDataUrl(f, { maxW: 320, maxH: 320, maxBytes: 55000 }); document.getElementById('af-icon-hint').textContent = kbLabel(state.editIcon.byteSize); }
  });
  document.getElementById('af-og-file')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (f) { state.editOg = await compressCover1200x630(f, 88000); document.getElementById('af-og-hint').textContent = kbLabel(state.editOg.byteSize); }
  });
  document.getElementById('af-shots-file')?.addEventListener('change', async (e) => {
    for (const f of [...(e.target.files || [])]) {
      if (state.editShots.length >= 6) break;
      state.editShots.push(await compressImageToDataUrl(f, { maxW: 720, maxH: 1280, maxBytes: 75000, quality: 0.72 }));
    }
    showToast(`${state.editShots.length} screenshot(s) ready to save.`);
  });
  body.querySelectorAll('[data-del-media]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await adminDeleteAppMedia(state.editingPkg, btn.dataset.delMedia);
      state.editExistingMedia = await listAppMedia(state.editingPkg);
      render();
    });
  });

  document.getElementById('adm-app-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pkg = document.getElementById('af-pkg').value.trim().toLowerCase();
    try {
      await withBusy('Saving app...', pkg, async () => {
        await adminSaveApp({
          packageName: pkg,
          ownerId: existing?.ownerId || state.user.uid,
          developerId: document.getElementById('af-devid').value.trim().toLowerCase() || 'miniappstorebd',
          developerName: document.getElementById('af-devname').value.trim() || 'MiniAppStoreBD',
          title: document.getElementById('af-title').value.trim(),
          shortDesc: document.getElementById('af-short').value.trim(),
          fullDesc: document.getElementById('af-full').value.trim(),
          category: document.getElementById('af-cat').value,
          version: document.getElementById('af-ver').value.trim(),
          minAndroid: document.getElementById('af-min').value.trim(),
          size: document.getElementById('af-size').value.trim(),
          sha256: document.getElementById('af-sha').value.trim(),
          downloadUrl: document.getElementById('af-url').value.trim(),
          changelog: document.getElementById('af-change').value.trim(),
          iconUrl: existing?.iconUrl || '',
          ogImageUrl: existing?.ogImageUrl || '',
          screenshotUrls: existing?.screenshotUrls || [],
          offline: document.getElementById('af-offline').checked,
          noAds: document.getElementById('af-noads').checked,
          editorsPick: document.getElementById('af-editors').checked,
          status: document.getElementById('af-status').value,
        });
        if (state.editIcon) await adminSaveAppMediaItem(pkg, 'icon_0', { kind: 'icon', order: 0, ...state.editIcon });
        if (state.editOg) await adminSaveAppMediaItem(pkg, 'og_0', { kind: 'og', order: 0, ...state.editOg });
        for (let i = 0; i < state.editShots.length; i++) {
          await adminSaveAppMediaItem(pkg, `shot_${Date.now().toString(36)}_${i}`, { kind: 'screenshot', order: i + 1, ...state.editShots[i] });
        }
        state.editingPkg = null;
        await loadWorkspace();
        notifyWorker(state.storeConfig?.workerBaseUrl, { type: 'seo_rebuild' });
      });
      showToast('App saved live!');
      render();
    } catch (err) { showToast(err.message); }
  });
}

function renderAdmReports(body) {
  body.innerHTML = `<div class="panel">
    <h2 style="margin:0 0 10px;font-size:1.15rem;">Abuse & Violation Reports</h2>
    ${state.allReports.length === 0 ? `<p style="color:var(--ink-muted);margin:0;">No reports submitted.</p>` : state.allReports.map((r) => `
      <div class="list-row">
        <div class="list-row-meta">
          <div style="font-weight:700;">${esc(reportLabel(r.reason, state.lang))} · <span class="mono">${esc(r.packageName)}</span></div>
          <div style="font-size:0.82rem;color:var(--ink-secondary);">${esc(r.details || '(no details)')}</div>
          <div style="font-size:0.76rem;color:var(--ink-muted);margin-top:2px;">Status: <strong>${esc(r.status)}</strong></div>
        </div>
        <div class="list-row-actions">
          <button type="button" class="btn btn-outline btn-sm" data-toggle-rep="${esc(r.id)}">${r.status === 'open' ? 'Resolve' : 'Reopen'}</button>
          <button type="button" class="btn btn-danger btn-sm" data-ban-rep="${esc(r.packageName)}">Ban App</button>
          <button type="button" class="btn btn-danger-outline btn-sm" data-del-rep="${esc(r.id)}">Delete</button>
        </div>
      </div>
    `).join('')}
  </div>`;
  body.querySelectorAll('[data-toggle-rep]').forEach((b) => b.addEventListener('click', async () => {
    const r = state.allReports.find((x) => x.id === b.dataset.toggleRep);
    await updateReportStatus(r.id, r.status === 'open' ? 'resolved' : 'open');
    await loadWorkspace(); render();
  }));
  body.querySelectorAll('[data-ban-rep]').forEach((b) => b.addEventListener('click', async () => {
    const pkg = b.dataset.banRep;
    if (!confirm(`Ban "${pkg}" and delete from live catalog?`)) return;
    await banPackage(pkg, 'Removed via abuse report');
    await adminDeleteApp(pkg).catch(() => {});
    await loadWorkspace(); render();
  }));
  body.querySelectorAll('[data-del-rep]').forEach((b) => b.addEventListener('click', async () => {
    await deleteReport(b.dataset.delRep);
    await loadWorkspace(); render();
  }));
}

function renderAdmDevs(body) {
  body.innerHTML = `<div class="panel" style="margin-bottom:16px;">
    <h2 style="margin:0 0 6px;font-size:1.15rem;">Email-Based Developer Invites</h2>
    <p class="form-hint" style="margin:0 0 12px;">Invite a developer by their Google email and assign their unique @Developer ID. No passwords — they simply sign in with Google.</p>
    <form id="adm-invite-form" class="form-grid" style="margin-bottom:14px;">
      <div class="form-group">
        <label>Google Email *</label>
        <input class="input" id="inv-email" type="email" required maxlength="160" placeholder="developer@gmail.com" />
      </div>
      <div class="form-group">
        <label>Assigned @Developer ID *</label>
        <input class="input mono" id="inv-devid" required maxlength="40" placeholder="theirhandle" />
      </div>
      <div class="form-group">
        <label>Display Name (optional)</label>
        <input class="input" id="inv-name" maxlength="60" placeholder="Optional display name" />
      </div>
      <div class="form-group" style="justify-content:flex-end;">
        <button type="submit" class="btn btn-primary btn-sm" style="width:fit-content;">+ Create Invite</button>
      </div>
    </form>
    ${state.allInvites.length === 0 ? `<p style="color:var(--ink-muted);margin:0;font-size:0.86rem;">No invites created yet.</p>` : state.allInvites.map((inv) => `
      <div class="list-row">
        <div class="list-row-meta">
          <div style="font-weight:700;">@${esc(inv.developerId)} ${inv.displayName ? `· ${esc(inv.displayName)}` : ''} ${inv.used ? '<span class="status-approved">(USED)</span>' : '<span class="status-pending">(PENDING)</span>'}</div>
          <div class="mono" style="font-size:0.74rem;color:var(--ink-muted);">${esc(inv.emailLower || inv.emailHash)}</div>
        </div>
        <div class="list-row-actions">
          <button type="button" class="btn btn-danger-outline btn-sm" data-del-invite="${esc(inv.id)}">Delete</button>
        </div>
      </div>
    `).join('')}
  </div>
  <div class="panel">
    <h2 style="margin:0 0 10px;font-size:1.15rem;">Developers</h2>
    ${state.allDevs.length === 0 ? `<p style="color:var(--ink-muted);margin:0;">No registered developers yet.</p>` : state.allDevs.map((d) => `
      <div class="list-row">
        <div class="list-row-meta">
          <div style="font-weight:700;">${esc(d.displayName)} ${d.verified ? verifiedBadgeHtml('Verified') : ''} ${d.banned ? '<span class="status-banned">(BANNED)</span>' : ''}</div>
          <div class="mono" style="font-size:0.74rem;color:var(--ink-muted);">@${esc(d.developerId)}</div>
        </div>
        <div class="list-row-actions">
          <a class="btn btn-outline btn-sm" href="${BASE}/dev/${encodeURIComponent(d.developerId)}" target="_blank">Profile</a>
          <button type="button" class="btn btn-outline btn-sm" data-verify-dev="${esc(d.uid)}">${d.verified ? 'Remove ✓' : 'Verify ✓'}</button>
          <button type="button" class="btn ${d.banned ? 'btn-primary' : 'btn-danger'} btn-sm" data-ban-dev="${esc(d.uid)}">${d.banned ? 'Unban' : 'Ban'}</button>
        </div>
      </div>
    `).join('')}
  </div>`;

  document.getElementById('adm-invite-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('inv-email').value.trim().toLowerCase();
    const developerId = document.getElementById('inv-devid').value.trim().replace(/^@+/, '').toLowerCase();
    const displayName = document.getElementById('inv-name').value.trim();
    try {
      await withBusy('Creating invite...', email, async () => {
        await adminCreateDeveloperInvite({ email, developerId, displayName, adminUid: state.user.uid });
        state.allInvites = await adminListDeveloperInvites().catch(() => []);
      });
      showToast(`Invite created for ${email} (@${developerId}).`);
      render();
    } catch (err) {
      showToast(err.message || 'Could not create invite.');
    }
  });
  body.querySelectorAll('[data-del-invite]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Delete this invite?')) return;
    try {
      await adminDeleteDeveloperInvite(b.dataset.delInvite);
      state.allInvites = await adminListDeveloperInvites().catch(() => []);
      render();
    } catch (err) {
      showToast(err.message || 'Delete failed.');
    }
  }));
  body.querySelectorAll('[data-verify-dev]').forEach((b) => b.addEventListener('click', async () => {
    const d = state.allDevs.find((x) => x.uid === b.dataset.verifyDev);
    await adminUpdateDeveloperFlags(d.uid, { verified: !d.verified });
    await loadWorkspace(); render();
  }));
  body.querySelectorAll('[data-ban-dev]').forEach((b) => b.addEventListener('click', async () => {
    const d = state.allDevs.find((x) => x.uid === b.dataset.banDev);
    await adminUpdateDeveloperFlags(d.uid, { banned: !d.banned });
    await loadWorkspace(); render();
  }));
}

function renderAdmReviews(body) {
  body.innerHTML = `<div class="panel">
    <h2 style="margin:0 0 10px;font-size:1.15rem;">Reviews Moderation</h2>
    ${state.allReviews.length === 0 ? `<p style="color:var(--ink-muted);margin:0;">No reviews yet.</p>` : state.allReviews.map((r) => `
      <div class="list-row">
        <div class="list-row-meta">
          <div style="font-weight:700;">${esc(r.userName)} · <span class="stars">${'★'.repeat(r.rating || 0)}</span></div>
          <div class="mono" style="font-size:0.74rem;color:var(--ink-muted);">${esc(r.packageName)}</div>
          <div style="font-size:0.86rem;margin-top:2px;">${esc(r.comment || '(star only)')}</div>
        </div>
        <div class="list-row-actions">
          <button type="button" class="btn btn-danger-outline btn-sm" data-adm-del-rev="${esc(r.id)}">Delete</button>
        </div>
      </div>
    `).join('')}
  </div>`;
  body.querySelectorAll('[data-adm-del-rev]').forEach((b) => b.addEventListener('click', async () => {
    await deleteReview(b.dataset.admDelRev);
    await loadWorkspace(); render();
  }));
}

function renderAdmBans(body) {
  body.innerHTML = `<div class="panel">
    <h2 style="margin:0 0 10px;font-size:1.15rem;">Banned Package Names</h2>
    <form id="ban-pkg-form" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px;">
      <input class="input mono" id="bp-pkg" required placeholder="com.bad.app" style="flex:1;min-width:180px;" />
      <input class="input" id="bp-reason" placeholder="Reason" style="flex:1;min-width:180px;" />
      <button type="submit" class="btn btn-danger btn-sm">Ban Package</button>
    </form>
    ${state.bannedPkgs.length === 0 ? `<p style="color:var(--ink-muted);margin:0;">No banned packages.</p>` : state.bannedPkgs.map((b) => `
      <div class="list-row">
        <div class="list-row-meta">
          <div class="mono" style="font-weight:700;">${esc(b.packageName)}</div>
          <div style="font-size:0.8rem;color:var(--ink-muted);">${esc(b.reason)}</div>
        </div>
        <button type="button" class="btn btn-outline btn-sm" data-unban="${esc(b.packageName)}">Unban</button>
      </div>
    `).join('')}
  </div>`;
  document.getElementById('ban-pkg-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pkg = document.getElementById('bp-pkg').value.trim().toLowerCase();
    if (!PKG_REGEX.test(pkg)) return showToast('Invalid package name.');
    await banPackage(pkg, document.getElementById('bp-reason').value.trim() || 'Violates store guidelines');
    await loadWorkspace(); render();
  });
  body.querySelectorAll('[data-unban]').forEach((b) => b.addEventListener('click', async () => {
    await unbanPackage(b.dataset.unban);
    await loadWorkspace(); render();
  }));
}

function renderAdmSettings(body) {
  const c = state.storeConfig || {};
  body.innerHTML = `<div class="panel">
    <h2 style="margin:0 0 12px;font-size:1.15rem;">Store Branding, OG Image & Rules</h2>
    <form id="settings-form">
      <div class="form-grid">
        <div class="form-group">
          <label>Store Name</label>
          <input class="input" id="st-name" value="${esc(c.name || 'App Store')}" required maxlength="60" />
        </div>
        <div class="form-group">
          <label>Account Name</label>
          <input class="input" id="st-acc" value="${esc(c.accountName || 'MiniAppStoreBD')}" required maxlength="60" />
        </div>
        <div class="form-group">
          <label>Tagline (English)</label>
          <input class="input" id="st-tag-en" value="${esc(c.taglineEn || '')}" maxlength="240" />
        </div>
        <div class="form-group">
          <label>Tagline (বাংলা)</label>
          <input class="input" id="st-tag-bn" value="${esc(c.taglineBn || '')}" maxlength="240" />
        </div>
        <div class="form-group">
          <label>GH Builder URL</label>
          <input class="input" id="st-ghb" type="url" value="${esc(c.ghBuilderUrl || 'https://ghbuilder.web.app/')}" />
        </div>
        <div class="form-group">
          <label>Backend Worker Base URL (Admin only)</label>
          <input class="input" id="st-worker-url" type="url" value="${esc(c.workerBaseUrl || '')}" placeholder="https://miniappstorebd-worker.yourname.workers.dev" />
          <span class="form-hint">Enables direct APK uploads, exact download counting & Telegram alerts.</span>
        </div>
        <div class="form-group">
          <label>Telegram Bot Username</label>
          <input class="input mono" id="st-tg-bot" value="${esc(c.telegramBotUsername || '')}" placeholder="MiniAppStoreBDBot" />
        </div>
        <div class="form-group">
          <label>Telegram Broadcast Channel ID</label>
          <input class="input mono" id="st-tg-chan" value="${esc(c.telegramChannelId || '')}" placeholder="@MiniAppStoreBD" />
        </div>
        <div class="form-group">
          <label>Owner WhatsApp</label>
          <input class="input" id="st-wa" value="${esc(c.whatsapp || '8801949437370')}" />
        </div>
        <div class="form-group">
          <label>Editor's Picks (comma-separated packages)</label>
          <input class="input mono" id="st-editors" value="${esc((c.editorsPicks || []).join(', '))}" />
          <span class="form-hint">Featured automatically displays the 3 most recently published apps.</span>
        </div>
        <div class="form-group full">
          <label>Categories (comma-separated)</label>
          <input class="input" id="st-cats" value="${esc((c.categories || ['All', 'Productivity', 'Media', 'Tools', 'Utilities', 'Education', 'Islamic', 'Games']).join(', '))}" />
        </div>
        <div class="form-group">
          <label style="display:flex;align-items:center;gap:8px;"><input type="checkbox" id="st-reg-open" ${c.registrationOpen !== false ? 'checked' : ''} /> New Developer Registration Open (uncheck for Invite-Only)</label>
        </div>
        <div class="form-group">
          <label style="display:flex;align-items:center;gap:8px;"><input type="checkbox" id="st-auto" ${c.autoApproveEnabled === true ? 'checked' : ''} /> Auto-Approve Enabled (OFF by default)</label>
        </div>
        <div class="form-group">
          <label style="display:flex;align-items:center;gap:8px;"><input type="checkbox" id="st-maint" ${c.maintenanceMode ? 'checked' : ''} /> Maintenance Mode</label>
        </div>
        <div class="form-group">
          <label style="display:flex;align-items:center;gap:8px;"><input type="checkbox" id="st-beta" ${c.betaLabel !== false ? 'checked' : ''} /> Show "Beta" badge next to App Store name</label>
        </div>
        <div class="form-group">
          <label style="display:flex;align-items:center;gap:8px;"><input type="checkbox" id="st-broadcast" ${c.autoBroadcastEnabled !== false ? 'checked' : ''} /> Auto-broadcast approved apps to Telegram Channel</label>
        </div>
        <div class="form-group">
          <label>Min Review Delay (minutes)</label>
          <input class="input" id="st-min" type="number" min="1" max="60" value="${c.minDelayMin ?? 5}" />
        </div>
        <div class="form-group">
          <label>Max Review Delay (minutes)</label>
          <input class="input" id="st-max" type="number" min="5" max="240" value="${c.maxDelayMin ?? 7}" />
        </div>
        <div class="form-group full">
          <label>Blocked Keywords (auto-hold gambling/porn/scam — comma or newline separated)</label>
          <textarea class="textarea" id="st-kw" style="min-height:80px;">${esc((c.blockedKeywords || ['gambling', 'betting', 'casino', '1xbet', 'melbet', 'mostbet', 'teen patti', 'porn', 'xxx', 'hentai', 'nsfw', 'adult video', '18+', 'জুয়া', 'বেটিং', 'ক্যাসিনো', 'পর্ন', 'অ্যাডাল্ট']).join(', '))}</textarea>
        </div>
        <div class="form-group full">
          <label>Terms & Conditions (English — one rule per line)</label>
          <textarea class="textarea" id="st-terms-en">${esc(c.termsEn || DEFAULT_TERMS.en)}</textarea>
        </div>
        <div class="form-group full">
          <label>Terms & Conditions (বাংলা — এক লাইনে একটি নিয়ম)</label>
          <textarea class="textarea" id="st-terms-bn">${esc(c.termsBn || DEFAULT_TERMS.bn)}</textarea>
        </div>
        <div class="form-group full">
          <label>Privacy Policy (English)</label>
          <textarea class="textarea" id="st-priv-en">${esc(c.privacyEn || DEFAULT_PRIVACY.en)}</textarea>
        </div>
        <div class="form-group full">
          <label>Privacy Policy (বাংলা)</label>
          <textarea class="textarea" id="st-priv-bn">${esc(c.privacyBn || DEFAULT_PRIVACY.bn)}</textarea>
        </div>
      </div>

      <div style="margin-top:16px;padding-top:16px;border-top:1px solid var(--border);display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px;">
        <div>
          <label style="font-size:0.84rem;font-weight:600;display:block;margin-bottom:6px;">Store Logo (auto-compressed)</label>
          <img id="st-logo-prev" src="${esc(state.logoAsset?.dataUrl || '/appstore/assets/logo.png')}" alt="Logo" style="width:64px;height:64px;border-radius:14px;background:#000;margin-bottom:8px;" />
          <input type="file" class="input" id="st-logo-file" accept="image/*" />
        </div>
        <div>
          <label style="font-size:0.84rem;font-weight:600;display:block;margin-bottom:6px;">Default WhatsApp / FB OG Banner (1200×630)</label>
          <div class="og-preview" style="margin-bottom:8px;">
            <img class="og-preview-img" id="st-og-prev" src="${esc(state.ogAsset?.dataUrl || '/appstore/assets/default-og.jpg')}" alt="OG" />
          </div>
          <input type="file" class="input" id="st-og-file" accept="image/*" />
        </div>
      </div>

      <div style="margin-top:18px;">
        <button type="submit" class="btn btn-primary">Save Settings Live</button>
      </div>
    </form>
  </div>`;

  document.getElementById('st-logo-file')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const comp = await compressImageToDataUrl(f, { maxW: 256, maxH: 256, maxBytes: 45000, quality: 0.85 });
      await saveStoreAsset('logo', comp);
      state.logoAsset = comp;
      document.getElementById('st-logo-prev').src = comp.dataUrl;
      showToast(`Logo updated (${kbLabel(comp.byteSize)})!`);
    } catch (err) { showToast(err.message); }
  });
  document.getElementById('st-og-file')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const comp = await compressCover1200x630(f, 95000);
      await saveStoreAsset('default_og', comp);
      state.ogAsset = comp;
      document.getElementById('st-og-prev').src = comp.dataUrl;
      notifyWorker(state.storeConfig?.workerBaseUrl, { type: 'seo_rebuild' });
      showToast(`Default OG banner updated (${kbLabel(comp.byteSize)})!`);
    } catch (err) { showToast(err.message); }
  });

  document.getElementById('settings-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await withBusy('Saving settings...', 'Updating store configuration', async () => {
        await saveStoreConfig({
          name: document.getElementById('st-name').value.trim(),
          accountName: document.getElementById('st-acc').value.trim(),
          taglineEn: document.getElementById('st-tag-en').value.trim(),
          taglineBn: document.getElementById('st-tag-bn').value.trim(),
          ghBuilderUrl: document.getElementById('st-ghb').value.trim(),
          workerBaseUrl: document.getElementById('st-worker-url').value.trim(),
          telegramBotUsername: document.getElementById('st-tg-bot').value.trim(),
          telegramChannelId: document.getElementById('st-tg-chan').value.trim(),
          betaLabel: document.getElementById('st-beta').checked,
          autoBroadcastEnabled: document.getElementById('st-broadcast').checked,
          whatsapp: document.getElementById('st-wa').value.trim(),
          editorsPicks: document.getElementById('st-editors').value,
          categories: document.getElementById('st-cats').value,
          registrationOpen: document.getElementById('st-reg-open').checked,
          autoApproveEnabled: document.getElementById('st-auto').checked,
          maintenanceMode: document.getElementById('st-maint').checked,
          minDelayMin: document.getElementById('st-min').value,
          maxDelayMin: document.getElementById('st-max').value,
          blockedKeywords: document.getElementById('st-kw').value,
          termsEn: document.getElementById('st-terms-en').value,
          termsBn: document.getElementById('st-terms-bn').value,
          privacyEn: document.getElementById('st-priv-en').value,
          privacyBn: document.getElementById('st-priv-bn').value,
        });
        state.storeConfig = await getStoreConfig();
      });
      showToast('Settings saved live!');
    } catch (err) { showToast(err.message); }
  });
}

function bindChromeEvents() {
  document.addEventListener('click', (e) => {
    const langBtn = e.target.closest('[data-lang]');
    if (langBtn) { state.lang = setLang(langBtn.dataset.lang); render(); }
  });
  document.getElementById('theme-toggle')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const next = state.theme === 'dark' ? 'light' : 'dark';
    btn.classList.remove('spin');
    void btn.offsetWidth;
    btn.classList.add('spin');
    state.theme = toggleThemeAnimated(next, e, btn, () => {
      state.theme = next;
      syncChrome();
    });
  });
  document.getElementById('console-back-btn')?.addEventListener('click', () => {
    if (state.editingPkg !== null) { state.editingPkg = null; render(); return; }
    if (location.hash && location.hash !== '#my' && location.hash !== '#analytics') {
      history.back();
    } else if (document.referrer && document.referrer.startsWith(location.origin + BASE) && !document.referrer.includes('/console')) {
      history.back();
    } else {
      location.href = `${BASE}/`;
    }
  });
  window.addEventListener('hashchange', () => {
    const h = getHashTab();
    if (h) { state.tab = h; state.editingPkg = null; render(); }
  });
  window.addEventListener('resize', () => syncChrome());
}

async function init() {
  bindChromeEvents();
  syncChrome();

  // Safety timeout: never leave the user stuck on "Opening Console..." forever
  const fallbackTimer = setTimeout(() => {
    if (!state.authReady) {
      state.authReady = true;
      state.authError = state.lang === 'bn'
        ? 'সংযোগে কিছুটা দেরি হচ্ছে। নিচে Google দিয়ে লগইন চেষ্টা করুন।'
        : 'Connection is slow. You can still sign in with Google below.';
      render();
    }
  }, 3500);

  try {
    await watchAuth(
      async (u) => {
        clearTimeout(fallbackTimer);
        state.user = u || null;
        state.authReady = true;
        if (state.user) {
          state.authError = '';
          try {
            await loadWorkspace();
          } catch (err) {
            console.error('Workspace load error:', err);
          }
        } else {
          state.isAdmin = false;
        }
        render();
      },
      (redirectErr) => {
        clearTimeout(fallbackTimer);
        state.authReady = true;
        state.authError = formatAuthError(redirectErr, state.lang);
        render();
      }
    );
  } catch (err) {
    clearTimeout(fallbackTimer);
    state.authReady = true;
    state.authError = formatAuthError(err, state.lang);
    render();
  }
}

init();
