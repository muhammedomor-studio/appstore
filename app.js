// Public Play Store–style SPA for App Store (MiniAppStoreBD).
// Zero Admin button anywhere. Live Firestore + static JSON hybrid catalog.
// Includes: For You, Top Charts, Saved Wishlist + Update badge, App Detail with
// 100%-completed ReadableStream download counter, QR Code share, Lightbox,
// Reviews + Developer Reply + Helpful Votes, Report App modal, Developer Profile (/dev/:id),
// Publish guide (/publish/), Bilingual EN/BN, Dark/Light mode, PWA service worker.

import {
  getLang, setLang, getTheme, themeIconSvg, toggleThemeAnimated, verifiedBadgeHtml,
  t, catLabel, reportLabel, REPORT_REASONS,
  DEFAULT_TERMS, DEFAULT_PRIVACY,
} from '/appstore/i18n.js?v=10';
import {
  watchAuth, signInWithGoogle, signOutUser, formatAuthError, isAdminUser,
  getStoreConfig, getStoreAsset, fetchPublishedAppsLive, getAppDoc, listAppMedia, listAppVersions,
  listAllDevelopers, getDeveloperByHandle, getDeveloperProfile,
  isFollowingDeveloper, toggleFollowDeveloper,
  getCompletedDownloadCount, downloadApkWithTracking,
  listReviews, saveReview, replyToReview, voteReviewHelpful, deleteReview,
  submitReport, submitFeedback, notifyWorker,
} from '/appstore/firebase-client.js?v=16';

const SAVED_KEY = 'miniappstorebd_saved';
const VOTED_KEY = 'miniappstorebd_voted_reviews';
const DL_CONSENT_KEY = 'miniappstorebd_dl_consent';
const CACHE_KEY = 'miniappstorebd_cache_v1';
const BASE = '/appstore';

const SOCIAL_LABELS = {
  github: 'GitHub',
  youtube: 'YouTube',
  facebook: 'Facebook',
  x: 'X',
  telegram: 'Telegram',
  instagram: 'Instagram',
  linkedin: 'LinkedIn',
};

const state = {
  lang: getLang(),
  theme: getTheme(),
  store: {
    name: 'App Store',
    accountName: 'MiniAppStoreBD',
    siteUrl: 'https://omor.is-a.dev/appstore',
    ghBuilderUrl: 'https://ghbuilder.web.app/',
    telegramChannelUrl: 'https://t.me/MiniAppStoreBD',
    whatsappGroupUrl: 'https://chat.whatsapp.com/CVGu7DMyBsy2gBKYfUwzpy?s=cl&p=a&iam=2',
    logo: 'assets/logo.png',
    defaultOgImage: 'assets/default-og.jpg',
    categories: ['All', 'Productivity', 'Media', 'Tools', 'Utilities', 'Education', 'Islamic', 'Games'],
    editorsPicks: [],
    registrationOpen: true,
    maintenanceMode: false,
    termsEn: DEFAULT_TERMS.en,
    termsBn: DEFAULT_TERMS.bn,
    privacyEn: DEFAULT_PRIVACY.en,
    privacyBn: DEFAULT_PRIVACY.bn,
  },
  logoSrc: '/appstore/assets/logo.png',
  defaultOgSrc: '/appstore/assets/default-og.jpg',
  apps: [],
  appsByPkg: new Map(),
  shuffleOrder: new Map(),
  developersById: new Map(),
  developersByUid: new Map(),
  mediaCache: new Map(),
  dlCountCache: new Map(),
  activeTab: 'discover',
  category: 'All',
  chartSort: 'downloads',
  search: '',
  user: null,
  myDevProfile: null,
  myRating: 0,
  lightbox: null,
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(val) {
  const s = String(val || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s) || /^data:image\/(jpeg|png);base64,/i.test(s) || s.startsWith('/appstore/')) return s;
  return '';
}

function assetUrl(rel) {
  if (!rel) return '';
  if (/^https?:\/\//i.test(rel) || /^data:image\//i.test(rel) || rel.startsWith('/appstore/')) return rel;
  return `${BASE}/${rel.replace(/^\/+/, '')}`;
}

function getSavedMap() {
  try {
    const raw = JSON.parse(localStorage.getItem(SAVED_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}
function saveToWishlist(pkg, version) {
  const map = getSavedMap();
  if (map[pkg]) { delete map[pkg]; } else { map[pkg] = { version: version || '1.0.0', savedAt: Date.now() }; }
  try { localStorage.setItem(SAVED_KEY, JSON.stringify(map)); } catch {}
  return Boolean(map[pkg]);
}
function markSavedAppUpdated(pkg, version) {
  const map = getSavedMap();
  if (!map[pkg]) return;
  map[pkg] = { ...map[pkg], version: version || map[pkg].version, savedAt: Date.now() };
  try { localStorage.setItem(SAVED_KEY, JSON.stringify(map)); } catch {}
}
function getSavedUpdates() {
  const map = getSavedMap();
  const list = [];
  for (const [pkg, info] of Object.entries(map)) {
    const app = state.appsByPkg.get(pkg);
    if (app && info?.version && info.version !== app.version) {
      list.push({ app, savedVersion: info.version });
    }
  }
  return list;
}
function getVotedSet() {
  try { return new Set(JSON.parse(localStorage.getItem(VOTED_KEY) || '[]')); } catch { return new Set(); }
}
function markVoted(reviewId) {
  const set = getVotedSet();
  set.add(reviewId);
  try { localStorage.setItem(VOTED_KEY, JSON.stringify([...set].slice(-200))); } catch {}
}

function showToast(msg, ms = 2600) {
  const old = document.querySelector('.toast');
  if (old) old.remove();
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

function formatNum(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num) || num <= 0) return '0';
  if (num >= 1000000) return `${(num / 1000000).toFixed(1).replace(/\.0$/, '')}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(Math.round(num));
}

function formatBytes(b) {
  if (!b || b <= 0) return '0 MB';
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(val) {
  if (!val) return '';
  let d = null;
  if (typeof val === 'string' || typeof val === 'number') d = new Date(val);
  else if (val?.seconds) d = new Date(val.seconds * 1000);
  if (!d || Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function starsStr(rating) {
  const r = Math.max(0, Math.min(5, Math.round(Number(rating || 0))));
  return '★'.repeat(r) + '☆'.repeat(5 - r);
}

let navDepth = 0;

function parseRoute() {
  let p = location.pathname.replace(/\/+$/, '');
  if (!p.startsWith(BASE)) return { view: 'home', tab: 'discover' };
  const sub = p.slice(BASE.length) || '/';
  if (sub === '/' || sub === '') return { view: 'home', tab: 'discover' };
  if (sub === '/charts' || sub.startsWith('/charts/')) return { view: 'home', tab: 'charts' };
  if (sub === '/saved' || sub.startsWith('/saved/')) return { view: 'home', tab: 'saved' };
  if (sub === '/settings' || sub.startsWith('/settings/')) return { view: 'settings', tab: 'settings' };
  if (sub === '/publish' || sub.startsWith('/publish/')) return { view: 'publish', tab: 'settings' };
  const apkMatch = sub.match(/^\/apk\/([^/]+)$/);
  if (apkMatch) return { view: 'apk', packageName: decodeURIComponent(apkMatch[1]).toLowerCase() };
  const devMatch = sub.match(/^\/dev\/([^/]+)$/);
  if (devMatch) return { view: 'dev', developerId: decodeURIComponent(devMatch[1]).toLowerCase() };
  return { view: 'home', tab: 'discover' };
}

function navigate(url, replace = false) {
  const target = new URL(url, location.origin).pathname;
  if (target === location.pathname && !replace) {
    renderRoute();
    return;
  }
  if (replace) history.replaceState({}, '', url);
  else {
    navDepth++;
    history.pushState({}, '', url);
  }
  window.scrollTo({ top: 0, behavior: 'auto' });
  renderRoute();
}

function goBack(fallback = `${BASE}/`) {
  if (navDepth > 0) {
    navDepth--;
    history.back();
  } else if (document.referrer && document.referrer.startsWith(location.origin + BASE)) {
    history.back();
  } else {
    navigate(fallback);
  }
}

function syncChrome() {
  const L = t(state.lang);
  document.documentElement.lang = state.lang;
  document.documentElement.setAttribute('data-theme', state.theme);

  const logoEl = document.getElementById('store-logo-img');
  if (logoEl && state.logoSrc) logoEl.src = state.logoSrc;
  const brandEl = document.getElementById('store-brand-name');
  if (brandEl) brandEl.textContent = state.store.name || L.storeName;
  const betaEl = document.getElementById('store-beta-badge');
  if (betaEl) betaEl.style.display = state.store.betaLabel === false ? 'none' : 'inline-flex';

  document.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.lang === state.lang);
  });
  const themeBtn = document.getElementById('theme-toggle');
  if (themeBtn) {
    themeBtn.innerHTML = themeIconSvg(state.theme);
    themeBtn.setAttribute('aria-label', state.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
    themeBtn.setAttribute('title', state.theme === 'dark' ? 'Light mode' : 'Dark mode');
  }

  const route = parseRoute();
  const curTab = (route.view === 'settings' || route.view === 'publish') ? 'settings' : (route.view === 'home' ? (route.tab || 'discover') : '');
  state.activeTab = route.tab || 'discover';
  const mapLabels = {
    discover: L.tabDiscover,
    charts: L.tabCharts,
    saved: L.tabSaved,
    settings: L.tabSettings,
  };
  for (const key of ['discover', 'charts', 'saved', 'settings']) {
    const desk = document.getElementById(`desk-tab-${key}`);
    if (desk) {
      desk.textContent = mapLabels[key];
      desk.classList.toggle('active', curTab === key);
    }
    const mob = document.getElementById(`mob-tab-${key}`);
    if (mob) {
      const sp = mob.querySelector('span');
      if (sp) sp.textContent = mapLabels[key];
      mob.classList.toggle('active', curTab === key);
    }
  }

  const copyEl = document.getElementById('footer-copy');
  if (copyEl) copyEl.textContent = `© ${new Date().getFullYear()} ${state.store.accountName || L.accountName} · ${state.store.name || L.storeName}`;
  const fTerms = document.getElementById('foot-terms');
  if (fTerms) fTerms.textContent = L.footerTerms;
  const fPrivacy = document.getElementById('foot-privacy');
  if (fPrivacy) fPrivacy.textContent = L.footerPrivacy;
  const fContact = document.getElementById('foot-contact');
  if (fContact) fContact.textContent = L.footerContact;
  const fReport = document.getElementById('foot-report');
  if (fReport) fReport.textContent = L.footerReport;

  renderAuthSlot();
}

function renderAuthSlot() {
  const slot = document.getElementById('auth-slot');
  if (!slot) return;
  const L = t(state.lang);
  if (state.user) {
    const photo = safeUrl(state.user.photoURL);
    const name = (state.user.displayName || 'User').split(' ')[0];
    slot.innerHTML = `<button type="button" class="avatar-btn" id="hdr-signout" title="${esc(L.signOut)}">
      ${photo ? `<img src="${esc(photo)}" alt="" referrerpolicy="no-referrer" />` : ''}
      <span>${esc(name)}</span>
    </button>`;
    document.getElementById('hdr-signout')?.addEventListener('click', async () => {
      await signOutUser();
      showToast(L.signOut);
    });
  } else {
    slot.innerHTML = '';
  }
}

function setDocumentTitle(title, desc) {
  document.title = title;
  if (desc) {
    const m = document.querySelector('meta[name="description"]');
    if (m) m.setAttribute('content', desc);
  }
}

function resolveAppIcon(app) {
  const media = state.mediaCache.get(app.packageName);
  const iconMedia = media?.find((m) => m.kind === 'icon');
  if (iconMedia?.dataUrl) return iconMedia.dataUrl;
  return assetUrl(app.iconUrl || app.icon) || state.logoSrc;
}

function resolveAppOg(app) {
  const media = state.mediaCache.get(app.packageName);
  const ogMedia = media?.find((m) => m.kind === 'og');
  if (ogMedia?.dataUrl) return ogMedia.dataUrl;
  return assetUrl(app.ogImageUrl || app.ogImage) || state.defaultOgSrc;
}

function resolveFeaturedBg(app) {
  const media = state.mediaCache.get(app.packageName);
  const ogMedia = media?.find((m) => m.kind === 'og');
  if (ogMedia?.dataUrl) return ogMedia.dataUrl;
  const direct = assetUrl(app.ogImageUrl || app.ogImage);
  if (direct) return direct;
  const workerBase = String(state.store.workerBaseUrl || '').trim().replace(/\/+$/, '');
  if (workerBase && app?.packageName) {
    return `${workerBase}/media/app/${encodeURIComponent(app.packageName)}/og`;
  }
  return '';
}

function resolveDevAvatar(dev) {
  if (dev?.avatarDataUrl) return dev.avatarDataUrl;
  if (dev?.photoUrl) return safeUrl(dev.photoUrl);
  return state.logoSrc;
}

function resolveDevCover(dev) {
  if (dev?.coverDataUrl && /^data:image\//i.test(dev.coverDataUrl)) return dev.coverDataUrl;
  return '';
}

function buildShareUrl(kind, id) {
  const siteUrl = (state.store.siteUrl || 'https://omor.is-a.dev/appstore').replace(/\/+$/, '');
  if (kind === 'app') {
    return `${siteUrl}/apk/${encodeURIComponent(id)}/`;
  }
  if (kind === 'dev') {
    return `${siteUrl}/dev/${encodeURIComponent(id)}/`;
  }
  return `${siteUrl}/`;
}

async function ensureAppMedia(pkg) {
  if (state.mediaCache.has(pkg)) return state.mediaCache.get(pkg);
  try {
    const items = await listAppMedia(pkg);
    state.mediaCache.set(pkg, items);
    return items;
  } catch {
    state.mediaCache.set(pkg, []);
    return [];
  }
}

async function ensureDlCount(pkg, fallback = 0) {
  if (state.dlCountCache.has(pkg)) return state.dlCountCache.get(pkg);
  const count = await getCompletedDownloadCount(pkg);
  const final = Math.max(count, Number(fallback || 0));
  state.dlCountCache.set(pkg, final);
  return final;
}

function normalizeApp(raw) {
  const pkg = String(raw?.packageName || '').trim().toLowerCase();
  if (!pkg) return null;
  const dl = Number(raw.downloadCount ?? raw.downloads ?? 0);
  const rc = Number(raw.ratingCount ?? 0);
  const ra = Number(raw.ratingAvg ?? 0);
  const toSec = (v) => {
    if (!v) return 0;
    if (typeof v === 'number') return v > 1e12 ? Math.floor(v / 1000) : Math.floor(v);
    if (v?.seconds) return Number(v.seconds) || 0;
    const ms = Date.parse(String(v));
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
  };
  const createdSec = toSec(raw.createdAt);
  const updatedSec = toSec(raw.updatedAt) || createdSec;
  const publishedSec = toSec(raw.publishedAt) || createdSec || updatedSec;
  return {
    packageName: pkg,
    ownerId: raw.ownerId || '',
    developerId: String(raw.developerId || '').toLowerCase(),
    developerName: raw.developerName || raw.developer || state.store.accountName || 'MiniAppStoreBD',
    title: raw.title || pkg,
    shortDesc: raw.shortDesc || '',
    fullDesc: raw.fullDesc || '',
    category: raw.category || 'Utilities',
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    version: raw.version || '1.0.0',
    minAndroid: raw.minAndroid || 'Android 7.0+',
    size: raw.size || '',
    sha256: raw.sha256 || '',
    downloadUrl: raw.downloadUrl || raw.apkUrl || '',
    changelog: raw.changelog || '',
    iconUrl: raw.iconUrl || raw.icon || '',
    ogImageUrl: raw.ogImageUrl || raw.ogImage || '',
    screenshotUrls: Array.isArray(raw.screenshotUrls) ? raw.screenshotUrls : (Array.isArray(raw.screenshots) ? raw.screenshots : []),
    offline: Boolean(raw.offline),
    noAds: Boolean(raw.noAds),
    editorsPick: Boolean(raw.editorsPick),
    status: raw.status || 'published',
    downloadCount: Number.isFinite(dl) ? dl : 0,
    ratingAvg: Number.isFinite(ra) ? ra : 0,
    ratingCount: Number.isFinite(rc) ? rc : 0,
    publishedSec: publishedSec || 0,
    createdSec: createdSec || 0,
    updatedSec: updatedSec || 0,
    updatedDate: formatDate(raw.updatedAt || raw.publishedAt || raw.createdAt),
  };
}

function appScorePopular(app) {
  return (app.downloadCount || 0) * 1.5 + (app.ratingAvg || 0) * 8 + (app.ratingCount || 0) * 4 + (app.editorsPick ? 20 : 0);
}

function sortApps(list, sortKey) {
  const arr = [...list];
  if (sortKey === 'downloads') return arr.sort((a, b) => (b.downloadCount - a.downloadCount) || (b.ratingAvg - a.ratingAvg));
  if (sortKey === 'rating') return arr.sort((a, b) => (b.ratingAvg - a.ratingAvg) || (b.ratingCount - a.ratingCount));
  if (sortKey === 'reviews') return arr.sort((a, b) => (b.ratingCount - a.ratingCount) || (b.ratingAvg - a.ratingAvg));
  if (sortKey === 'trending') return arr.sort((a, b) => appScorePopular(b) - appScorePopular(a));
  return arr.sort((a, b) => (b.updatedSec - a.updatedSec) || (b.createdSec - a.createdSec));
}

function seedShuffleOrder(apps) {
  for (const app of apps) {
    if (!state.shuffleOrder.has(app.packageName)) {
      state.shuffleOrder.set(app.packageName, Math.random());
    }
  }
}

function hydrateCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return false;
    if (raw.store && typeof raw.store === 'object') {
      state.store = { ...state.store, ...raw.store };
    }
    if (raw.logoSrc) state.logoSrc = raw.logoSrc;
    if (Array.isArray(raw.apps)) {
      const m = new Map();
      for (const a of raw.apps) {
        if (a?.packageName) m.set(a.packageName, a);
      }
      state.appsByPkg = m;
      state.apps = [...m.values()];
      seedShuffleOrder(state.apps);
    }
    if (Array.isArray(raw.devs)) {
      for (const d of raw.devs) {
        if (d?.developerId) state.developersById.set(d.developerId.toLowerCase(), d);
        if (d?.uid) state.developersByUid.set(d.uid, d);
      }
    }
    return state.apps.length > 0 || Boolean(raw.store);
  } catch {
    return false;
  }
}

function persistCache() {
  try {
    const slimApps = state.apps.map((a) => ({
      ...a,
      iconUrl: /^data:/i.test(a.iconUrl || '') ? '' : a.iconUrl,
      ogImageUrl: /^data:/i.test(a.ogImageUrl || '') ? '' : a.ogImageUrl,
    }));
    const slimDevs = [...state.developersByUid.values()].map((d) => ({
      ...d,
      avatarDataUrl: '',
    }));
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      ts: Date.now(),
      store: {
        name: state.store.name,
        accountName: state.store.accountName,
        taglineEn: state.store.taglineEn || '',
        taglineBn: state.store.taglineBn || '',
        ghBuilderUrl: state.store.ghBuilderUrl,
        workerBaseUrl: state.store.workerBaseUrl || '',
        telegramChannelUrl: state.store.telegramChannelUrl,
        whatsappGroupUrl: state.store.whatsappGroupUrl,
        betaLabel: state.store.betaLabel !== false,
        categories: state.store.categories,
        editorsPicks: state.store.editorsPicks,
        registrationOpen: state.store.registrationOpen !== false,
        maintenanceMode: state.store.maintenanceMode,
      },
      logoSrc: /^data:/i.test(state.logoSrc || '') && state.logoSrc.length > 40000 ? '/appstore/assets/logo.png' : state.logoSrc,
      apps: slimApps,
      devs: slimDevs,
    }));
  } catch {}
}

async function loadData() {
  const isLegacyDummy = (r) => {
    const icon = String(r?.icon || r?.iconUrl || '');
    const title = String(r?.title || '').trim();
    const dev = String(r?.developer || r?.developerName || '');
    if (/deepfocus\.svg|vplayer\.svg|tv-remote\.svg/i.test(icon)) return true;
    if (/^(deepfocus|vplayer|tv remote)$/i.test(title) && /muhammed omor/i.test(dev)) return true;
    return false;
  };

  // Run static baselines AND live Firestore reads in PARALLEL (no serial waterfalls, skip unused default_og on Home!)
  const [sRes, aRes, dRes, cfgRes, logoRes, liveAppsRes, liveDevsRes] = await Promise.allSettled([
    fetch(`${BASE}/data/store.json`).then((r) => (r.ok ? r.json() : null)),
    fetch(`${BASE}/data/apps.json`).then((r) => (r.ok ? r.json() : null)),
    fetch(`${BASE}/data/developers.json`).then((r) => (r.ok ? r.json() : null)),
    getStoreConfig(),
    getStoreAsset('logo'),
    fetchPublishedAppsLive(),
    listAllDevelopers(),
  ]);

  const s = sRes.status === 'fulfilled' ? sRes.value : null;
  if (s) {
    state.store = {
      ...state.store,
      name: (s.name && !/omor app store/i.test(s.name)) ? s.name : 'App Store',
      accountName: s.accountName || state.store.accountName,
      siteUrl: s.siteUrl || state.store.siteUrl,
      ghBuilderUrl: s.ghBuilderUrl || state.store.ghBuilderUrl,
      telegramChannelUrl: s.telegramChannelUrl || state.store.telegramChannelUrl,
      whatsappGroupUrl: s.whatsappGroupUrl || state.store.whatsappGroupUrl,
      categories: Array.isArray(s.categories) && s.categories.length ? s.categories : state.store.categories,
      logo: s.logo || state.store.logo,
      defaultOgImage: s.defaultOgImage || state.store.defaultOgImage,
    };
    state.logoSrc = assetUrl(state.store.logo) || '/appstore/assets/logo.png';
    state.defaultOgSrc = assetUrl(state.store.defaultOgImage) || '/appstore/assets/default-og.jpg';
  }

  const merged = new Map();
  const staticApps = aRes.status === 'fulfilled' ? aRes.value : null;
  if (Array.isArray(staticApps)) {
    for (const r of staticApps) {
      if (isLegacyDummy(r)) continue;
      const norm = normalizeApp(r);
      if (norm && norm.status !== 'hidden' && norm.status !== 'banned' && norm.status !== 'draft') {
        merged.set(norm.packageName, norm);
      }
    }
  }
  const staticDevs = dRes.status === 'fulfilled' ? dRes.value : null;
  if (Array.isArray(staticDevs)) {
    for (const d of staticDevs) {
      if (d?.developerId) state.developersById.set(d.developerId.toLowerCase(), d);
      if (d?.uid) state.developersByUid.set(d.uid, d);
    }
  }

  const cfg = cfgRes.status === 'fulfilled' ? cfgRes.value : null;
  if (cfg) {
    state.store = {
      ...state.store,
      name: cfg.name || state.store.name,
      accountName: cfg.accountName || state.store.accountName,
      taglineEn: cfg.taglineEn || '',
      taglineBn: cfg.taglineBn || '',
      descEn: cfg.descEn || '',
      descBn: cfg.descBn || '',
      ghBuilderUrl: cfg.ghBuilderUrl || state.store.ghBuilderUrl,
      workerBaseUrl: cfg.workerBaseUrl || '',
      betaLabel: cfg.betaLabel !== false,
      categories: Array.isArray(cfg.categories) && cfg.categories.length ? (cfg.categories[0] === 'All' ? cfg.categories : ['All', ...cfg.categories]) : state.store.categories,
      editorsPicks: Array.isArray(cfg.editorsPicks) ? cfg.editorsPicks : [],
      registrationOpen: cfg.registrationOpen !== false,
      maintenanceMode: Boolean(cfg.maintenanceMode),
      termsEn: cfg.termsEn || DEFAULT_TERMS.en,
      termsBn: cfg.termsBn || DEFAULT_TERMS.bn,
      privacyEn: cfg.privacyEn || DEFAULT_PRIVACY.en,
      privacyBn: cfg.privacyBn || DEFAULT_PRIVACY.bn,
    };
    if (cfg.logoUrl) state.logoSrc = assetUrl(cfg.logoUrl);
    if (cfg.ogImageUrl) state.defaultOgSrc = assetUrl(cfg.ogImageUrl);
  }
  const logoAsset = logoRes.status === 'fulfilled' ? logoRes.value : null;
  if (logoAsset?.dataUrl) state.logoSrc = logoAsset.dataUrl;

  const liveApps = liveAppsRes.status === 'fulfilled' ? liveAppsRes.value : null;
  if (Array.isArray(liveApps)) {
    // Firestore returned the authoritative published list: drop deleted/hidden apps immediately!
    const liveMap = new Map();
    for (const r of liveApps) {
      const norm = normalizeApp(r);
      if (norm && norm.status === 'published') liveMap.set(norm.packageName, norm);
    }
    merged.clear();
    for (const [k, v] of liveMap.entries()) merged.set(k, v);
  }
  const liveDevs = liveDevsRes.status === 'fulfilled' ? liveDevsRes.value : [];
  for (const d of liveDevs || []) {
    if (d?.developerId) state.developersById.set(d.developerId.toLowerCase(), d);
    if (d?.uid) state.developersByUid.set(d.uid, d);
  }

  state.appsByPkg = merged;
  state.apps = [...merged.values()];
  seedShuffleOrder(state.apps);
  persistCache();

  // Preload icons & OG banners for the latest 3 Featured apps + first grid batch
  const latestFeatured = [...state.apps]
    .sort((a, b) => (b.publishedSec - a.publishedSec) || (b.createdSec - a.createdSec) || (b.updatedSec - a.updatedSec))
    .slice(0, 3);
  const preloadMap = new Map();
  for (const a of [...latestFeatured, ...state.apps.slice(0, 12)]) preloadMap.set(a.packageName, a);
  Promise.all([...preloadMap.values()].map((a) => ensureAppMedia(a.packageName))).then(() => {
    const route = parseRoute();
    if (route.view === 'home') refreshCardIcons();
  });
}

function refreshCardIcons() {
  document.querySelectorAll('img[data-app-icon]').forEach((img) => {
    const pkg = img.getAttribute('data-app-icon');
    const app = state.appsByPkg.get(pkg);
    if (app) {
      const src = resolveAppIcon(app);
      if (src && img.src !== src) img.src = src;
    }
  });
  document.querySelectorAll('.featured-card[data-open-pkg]').forEach((card) => {
    const pkg = card.getAttribute('data-open-pkg');
    const app = state.appsByPkg.get(pkg);
    if (!app) return;
    const src = resolveFeaturedBg(app);
    if (!src) return;
    let img = card.querySelector('img.featured-card-bg');
    if (!img) {
      img = document.createElement('img');
      img.className = 'featured-card-bg';
      img.setAttribute('data-app-og', pkg);
      img.alt = '';
      img.setAttribute('aria-hidden', 'true');
      img.loading = 'lazy';
      img.addEventListener('error', () => { img.hidden = true; });
      card.prepend(img);
    }
    if (img.src !== src) {
      img.hidden = false;
      img.src = src;
    }
  });
}

function isDevVerified(app) {
  const dev = (app.developerId && state.developersById.get(app.developerId)) || (app.ownerId && state.developersByUid.get(app.ownerId));
  return Boolean(dev?.verified);
}

function renderAppCard(app) {
  const L = t(state.lang);
  const icon = resolveAppIcon(app);
  const verified = isDevVerified(app);
  const ratingText = app.ratingCount > 0 ? `★ ${Number(app.ratingAvg || 0).toFixed(1)}` : '';
  const dlText = app.downloadCount > 0 ? `${formatNum(app.downloadCount)} ${L.downloadsLabel.toLowerCase()}` : `v${app.version}`;
  return `<article class="app-card" data-open-pkg="${esc(app.packageName)}" tabindex="0" role="button">
    <div class="app-card-top">
      <img class="app-icon" data-app-icon="${esc(app.packageName)}" src="${esc(icon)}" alt="${esc(app.title)}" loading="lazy" />
      <div class="app-card-info">
        <h3 class="app-card-title">${esc(app.title)}</h3>
        <p class="app-card-dev">${esc(app.developerName)} ${verified ? verifiedBadgeHtml('Verified') : ''}</p>
      </div>
    </div>
    <p class="app-card-desc">${esc(app.shortDesc)}</p>
    <div class="app-card-meta">
      <span>${esc([ratingText, dlText, catLabel(app.category, state.lang)].filter(Boolean).join(' · '))}</span>
      <span class="app-card-cta">${esc(L.details)}</span>
    </div>
  </article>`;
}

function bindAppCards(root) {
  root.querySelectorAll('[data-open-pkg]').forEach((el) => {
    const go = () => navigate(`${BASE}/apk/${encodeURIComponent(el.dataset.openPkg)}`);
    el.addEventListener('click', go);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
  });
}

function renderHome() {
  const L = t(state.lang);
  const root = document.getElementById('app-root');
  setDocumentTitle(`${state.store.name} — ${state.store.accountName}`);

  if (state.activeTab === 'charts') return renderCharts(root, L);
  if (state.activeTab === 'saved') return renderSaved(root, L);

  const cats = state.store.categories || ['All'];
  const q = state.search.trim().toLowerCase();
  let filtered = state.apps.filter((app) => {
    if (state.category !== 'All' && app.category !== state.category) return false;
    if (!q) return true;
    return [app.title, app.shortDesc, app.packageName, app.developerName, app.category, ...(app.tags || [])]
      .join(' ').toLowerCase().includes(q);
  });
  // Home shows all apps in a fresh per-session random order (stable within the current visit)
  seedShuffleOrder(filtered);
  filtered = [...filtered].sort((a, b) => (state.shuffleOrder.get(a.packageName) || 0) - (state.shuffleOrder.get(b.packageName) || 0));

  const showHeroSections = !q && state.category === 'All' && state.apps.length > 0;
  // Automatic Featured: always shows the 3 most recently published apps (newest first)
  const featuredList = showHeroSections
    ? [...state.apps]
        .sort((a, b) => (b.publishedSec - a.publishedSec) || (b.createdSec - a.createdSec) || (b.updatedSec - a.updatedSec))
        .slice(0, 3)
    : [];
  const editorsSet = new Set((state.store.editorsPicks || []).map((p) => p.toLowerCase()));
  const editorsList = showHeroSections
    ? state.apps.filter((a) => a.editorsPick || editorsSet.has(a.packageName)).slice(0, 6)
    : [];

  const heroSub = state.lang === 'bn'
    ? (state.store.taglineBn || L.heroSub)
    : (state.store.taglineEn || L.heroSub);

  const savedUpdates = showHeroSections ? getSavedUpdates() : [];

  root.innerHTML = `
    <section class="store-hero">
      <div class="store-hero-row">
        <div>
          <h1>${esc(L.heroTitle)}</h1>
          <p>${esc(heroSub)}</p>
        </div>
        <div class="search-wrap">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          <input type="search" class="search-input" id="store-search" placeholder="${esc(L.searchPlaceholder)}" value="${esc(state.search)}" aria-label="${esc(L.searchPlaceholder)}" />
        </div>
      </div>
      <div class="filter-bar" role="tablist">
        ${cats.map((c) => `<button type="button" role="tab" class="filter-tab ${state.category === c ? 'active' : ''}" data-cat="${esc(c)}">${esc(catLabel(c, state.lang))}</button>`).join('')}
      </div>
    </section>

    ${savedUpdates.length ? `
      <div class="update-banner">
        <div class="update-banner-text">
          <span class="update-dot" aria-hidden="true"></span>
          <span>${esc(L.updateBannerTitle(savedUpdates.length))}</span>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="view-updates-btn">${esc(L.updateBannerBtn)}</button>
      </div>
    ` : ''}

    ${featuredList.length ? `
      <section style="margin-bottom:22px;">
        <div class="section-head">
          <h2>${esc(L.featured)}</h2>
          <span>${esc(L.featuredSub || '')}</span>
        </div>
        <div class="featured-grid">
          ${featuredList.map((fa) => {
            const bgSrc = resolveFeaturedBg(fa);
            return `<article class="featured-card" data-open-pkg="${esc(fa.packageName)}" tabindex="0" role="button">
              ${bgSrc ? `<img class="featured-card-bg" data-app-og="${esc(fa.packageName)}" src="${esc(bgSrc)}" alt="" aria-hidden="true" loading="lazy" onerror="this.hidden=true;" />` : ''}
              <div class="featured-card-top">
                <img class="featured-card-icon" data-app-icon="${esc(fa.packageName)}" src="${esc(resolveAppIcon(fa))}" alt="${esc(fa.title)}" />
                <div style="min-width:0;flex:1;">
                  <p class="featured-card-kicker">${esc(L.featured)}</p>
                  <h3>${esc(fa.title)}</h3>
                </div>
              </div>
              <p class="featured-card-desc">${esc(fa.shortDesc)}</p>
              <div class="featured-card-foot">
                <span>${esc([fa.developerName, `v${fa.version}`, fa.size].filter(Boolean).join(' · '))}</span>
                <span class="btn btn-light btn-sm" style="min-height:30px;padding:0 10px;font-size:0.74rem;">${esc(L.details)}</span>
              </div>
            </article>`;
          }).join('')}
        </div>
      </section>
    ` : ''}

    ${editorsList.length ? `
      <section style="margin-bottom:24px;">
        <div class="section-head">
          <h2>${esc(L.editorsPick)}</h2>
          <span>${esc(L.appsCount(editorsList.length))}</span>
        </div>
        <div class="app-grid">${editorsList.map(renderAppCard).join('')}</div>
      </section>
    ` : ''}

    <section>
      <div class="section-head">
        <h2>${esc(state.category === 'All' ? L.allApps : catLabel(state.category, state.lang))}</h2>
        <span>${esc(L.appsCount(filtered.length))}</span>
      </div>
      ${state.apps.length === 0 ? `
        <div class="empty-store">
          <img src="${esc(state.logoSrc)}" alt="${esc(state.store.name)}" />
          <h3 style="margin:0 0 6px;">${esc(L.noAppsTitle)}</h3>
          <p style="margin:0;color:var(--ink-muted);max-width:44ch;margin-inline:auto;">${esc(L.noAppsDesc)}</p>
        </div>
      ` : filtered.length === 0 ? `
        <div class="empty-state">
          <p style="margin:0 0 12px;font-weight:600;">${esc(L.noSearchTitle)}</p>
          <button type="button" class="btn btn-outline btn-sm" id="reset-search-btn">${esc(L.resetSearch)}</button>
        </div>
      ` : `<div class="app-grid">${filtered.map(renderAppCard).join('')}</div>`}
    </section>
  `;

  const searchInput = document.getElementById('store-search');
  searchInput?.addEventListener('input', () => {
    state.search = searchInput.value;
    const pos = searchInput.selectionStart;
    renderHome();
    const next = document.getElementById('store-search');
    if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch {} }
  });
  root.querySelectorAll('[data-cat]').forEach((btn) => {
    btn.addEventListener('click', () => { state.category = btn.dataset.cat; renderHome(); });
  });
  document.getElementById('view-updates-btn')?.addEventListener('click', () => navigate(`${BASE}/saved/`));
  document.getElementById('reset-search-btn')?.addEventListener('click', () => {
    state.search = '';
    state.category = 'All';
    renderHome();
  });
  bindAppCards(root);
}

function renderCharts(root, L) {
  const cats = state.store.categories || ['All'];
  const sortOptions = [
    { key: 'downloads', label: L.sortMostDl },
    { key: 'rating', label: L.sortTopRated },
    { key: 'reviews', label: L.sortMostReviewed },
    { key: 'trending', label: L.sortTrending },
    { key: 'newest', label: L.sortNewest },
  ];
  const list = sortApps(
    state.apps.filter((a) => state.category === 'All' || a.category === state.category),
    state.chartSort
  );

  root.innerHTML = `
    <section class="store-hero" style="margin-bottom:16px;">
      <h1>${esc(L.tabCharts)}</h1>
      <div class="filter-bar" role="tablist">
        ${cats.map((c) => `<button type="button" role="tab" class="filter-tab ${state.category === c ? 'active' : ''}" data-cat="${esc(c)}">${esc(catLabel(c, state.lang))}</button>`).join('')}
      </div>
    </section>
    <div class="sort-pills">
      ${sortOptions.map((o) => `<button type="button" class="sort-btn ${state.chartSort === o.key ? 'active' : ''}" data-sort="${o.key}">${esc(o.label)}</button>`).join('')}
    </div>
    ${list.length === 0 ? `
      <div class="empty-store">
        <img src="${esc(state.logoSrc)}" alt="${esc(state.store.name)}" />
        <h3 style="margin:0 0 6px;">${esc(L.noAppsTitle)}</h3>
        <p style="margin:0;color:var(--ink-muted);">${esc(L.noAppsDesc)}</p>
      </div>
    ` : `
      <div class="chart-list">
        ${list.map((app, i) => `
          <div class="chart-row" data-open-pkg="${esc(app.packageName)}" tabindex="0" role="button">
            <div class="chart-rank ${i < 3 ? 'top' : ''}">#${i + 1}</div>
            <img class="chart-icon" data-app-icon="${esc(app.packageName)}" src="${esc(resolveAppIcon(app))}" alt="${esc(app.title)}" loading="lazy" />
            <div class="chart-info">
              <div class="chart-title">${esc(app.title)}</div>
              <div class="chart-sub">${esc([
                app.developerName,
                catLabel(app.category, state.lang),
                app.ratingCount > 0 ? `★ ${Number(app.ratingAvg || 0).toFixed(1)} (${app.ratingCount})` : '',
                app.downloadCount > 0 ? `${formatNum(app.downloadCount)} ${L.downloadsLabel.toLowerCase()}` : '',
              ].filter(Boolean).join(' · '))}</div>
            </div>
            <span class="app-card-cta">${esc(L.details)}</span>
          </div>
        `).join('')}
      </div>
    `}
  `;
  root.querySelectorAll('[data-cat]').forEach((btn) => {
    btn.addEventListener('click', () => { state.category = btn.dataset.cat; renderHome(); });
  });
  root.querySelectorAll('[data-sort]').forEach((btn) => {
    btn.addEventListener('click', () => { state.chartSort = btn.dataset.sort; renderHome(); });
  });
  bindAppCards(root);
}

function renderSaved(root, L) {
  const saved = getSavedMap();
  const pkgs = Object.keys(saved);
  const apps = pkgs.map((p) => state.appsByPkg.get(p)).filter(Boolean);
  const updateCount = apps.filter((a) => saved[a.packageName]?.version && saved[a.packageName].version !== a.version).length;
  root.innerHTML = `
    <section class="store-hero" style="margin-bottom:16px;">
      <h1>${esc(L.tabSaved)}</h1>
      <p>${esc(L.appsCount(apps.length))}</p>
    </section>
    ${updateCount ? `
      <div class="update-banner">
        <div class="update-banner-text">
          <span class="update-dot" aria-hidden="true"></span>
          <span>${esc(L.updateBannerTitle(updateCount))}</span>
        </div>
      </div>
    ` : ''}
    ${apps.length === 0 ? `
      <div class="empty-state">
        <h3 style="margin:0 0 6px;">${esc(L.noSavedTitle)}</h3>
        <p style="margin:0;color:var(--ink-muted);">${esc(L.noSavedDesc)}</p>
      </div>
    ` : `
      <div class="app-grid">
        ${apps.map((app) => {
          const hasUpdate = saved[app.packageName]?.version && saved[app.packageName].version !== app.version;
          return `<div>
            ${hasUpdate ? `<div class="notice notice-ok saved-update-bar">
              <span>${esc(L.updateAvail)} (v${esc(saved[app.packageName].version)} → v${esc(app.version)})</span>
              <button type="button" class="btn btn-outline btn-sm" style="padding:2px 8px;min-height:24px;font-size:0.72rem;" data-mark-updated="${esc(app.packageName)}" data-new-ver="${esc(app.version)}">${esc(L.markUpdated)}</button>
            </div>` : ''}
            ${renderAppCard(app)}
          </div>`;
        }).join('')}
      </div>
    `}
  `;
  root.querySelectorAll('[data-mark-updated]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      markSavedAppUpdated(btn.dataset.markUpdated, btn.dataset.newVer);
      renderSaved(root, L);
    });
  });
  bindAppCards(root);
}

async function renderAppDetail(pkg) {
  const L = t(state.lang);
  const root = document.getElementById('app-root');
  let app = state.appsByPkg.get(pkg);
  if (!app) {
    root.innerHTML = `<div class="empty-state">Loading app...</div>`;
    const remote = await getAppDoc(pkg);
    if (remote && remote.status === 'published') {
      app = normalizeApp(remote);
      state.appsByPkg.set(pkg, app);
    }
  }
  if (!app) {
    root.innerHTML = `<div class="empty-state">
      <h2>App not found</h2>
      <p class="mono">${esc(pkg)}</p>
      <a class="btn btn-primary btn-sm" href="${BASE}/" data-nav="${BASE}/">${esc(L.backToStore)}</a>
    </div>`;
    return;
  }

  setDocumentTitle(`${app.title} APK v${app.version} — ${state.store.name}`, app.shortDesc);
  const workerBaseInit = String(state.store.workerBaseUrl || '').trim().replace(/\/+$/, '');
  const fetchLiveWorkerCount = async () => {
    if (!workerBaseInit) return Number(app.downloadCount || 0);
    try {
      const sr = await fetch(`${workerBaseInit}/stats/app/${encodeURIComponent(app.packageName)}`, { cache: 'no-store' });
      if (sr.ok) {
        const sd = await sr.json();
        return Math.max(Number(app.downloadCount || 0), Number(sd.downloadCount || 0));
      }
    } catch {}
    return Number(app.downloadCount || 0);
  };
  const [media, dlCount, reviews, oldVersions] = await Promise.all([
    ensureAppMedia(app.packageName),
    workerBaseInit ? fetchLiveWorkerCount() : ensureDlCount(app.packageName, app.downloadCount),
    listReviews(app.packageName),
    listAppVersions(app.packageName),
  ]);
  app.downloadCount = Math.max(Number(app.downloadCount || 0), Number(dlCount || 0));

  const versionItems = Array.isArray(oldVersions) ? [...oldVersions] : [];
  if (app.previousVersion && !versionItems.some((v) => v.version === app.previousVersion)) {
    versionItems.push({
      version: app.previousVersion,
      size: app.previousSize || '',
      downloadUrl: app.previousDownloadUrl || '',
      changelog: '',
      publishedAt: null,
    });
  }
  const workerBaseForVer = String(state.store.workerBaseUrl || '').trim().replace(/\/+$/, '');
  const formatVerDate = (raw) => {
    const ms = raw?.seconds ? raw.seconds * 1000 : (typeof raw === 'number' ? raw : Date.parse(String(raw || '')));
    if (!Number.isFinite(ms) || ms <= 0) return '';
    try { return new Date(ms).toLocaleDateString(state.lang === 'bn' ? 'bn-BD' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric' }); }
    catch { return ''; }
  };

  const icon = resolveAppIcon(app);
  const ogImg = resolveAppOg(app);
  const shots = [
    ...media.filter((m) => m.kind === 'screenshot').map((m) => safeUrl(m.dataUrl)).filter(Boolean),
    ...(app.screenshotUrls || []).map(assetUrl).filter(Boolean),
  ];

  const shareUrl = buildShareUrl('app', app.packageName);
  const shareText = `${app.title} (v${app.version}) — ${app.shortDesc}`;
  const waHref = `https://wa.me/?text=${encodeURIComponent(`${shareText}\n${shareUrl}`)}`;
  const fbHref = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}`;

  const savedMap = getSavedMap();
  const isSaved = Boolean(savedMap[app.packageName]);
  const savedOldVer = savedMap[app.packageName]?.version;
  const hasUpdate = isSaved && savedOldVer && savedOldVer !== app.version;
  const verified = isDevVerified(app);

  const avgRating = reviews.length ? (reviews.reduce((s, r) => s + Number(r.rating || 0), 0) / reviews.length) : 0;
  const moreByDev = state.apps.filter((a) => a.packageName !== app.packageName && ((app.developerId && a.developerId === app.developerId) || (app.ownerId && a.ownerId === app.ownerId))).slice(0, 3);
  const similar = state.apps.filter((a) => a.packageName !== app.packageName && a.category === app.category && !moreByDev.some((m) => m.packageName === a.packageName)).slice(0, 3);

  const devHref = app.developerId ? `${BASE}/dev/${encodeURIComponent(app.developerId)}` : '';
  const hasApk = Boolean(safeUrl(app.downloadUrl));

  root.innerHTML = `
    <a class="back-link" href="${BASE}/" data-back="1">← ${esc(L.backToStore)}</a>
    ${hasUpdate ? `<div class="notice notice-ok" style="margin-bottom:12px;">${esc(L.updateAvail)} (${esc(savedOldVer)} → v${esc(app.version)})</div>` : ''}

    <article class="detail-card">
      <div class="detail-header">
        <img class="detail-icon" src="${esc(icon)}" alt="${esc(app.title)}" />
        <div class="detail-title-block" style="flex:1;">
          <h1>${esc(app.title)}</h1>
          ${devHref
            ? `<a class="detail-dev" href="${devHref}" data-nav="${devHref}">${esc(app.developerName)} ${verified ? verifiedBadgeHtml('Verified') : ''}</a>`
            : `<span class="detail-dev">${esc(app.developerName)}</span>`}
          <p class="detail-pkg">${esc(app.packageName)}</p>
        </div>
      </div>

      <div class="detail-stats">
        <div class="stat-cell">
          <span class="stat-val">${reviews.length ? `★ ${avgRating.toFixed(1)}` : '—'}</span>
          <span class="stat-lbl">${esc(L.reviewCount(reviews.length))}</span>
        </div>
        <div class="stat-cell">
          <span class="stat-val" id="live-dl-count">${esc(formatNum(dlCount))}</span>
          <span class="stat-lbl">${esc(L.downloadsLabel)}</span>
        </div>
        <div class="stat-cell">
          <span class="stat-val">v${esc(app.version)}</span>
          <span class="stat-lbl">${esc(L.versionLabel)}</span>
        </div>
        <div class="stat-cell">
          <span class="stat-val">${esc(app.size || 'APK')}</span>
          <span class="stat-lbl">${esc(L.sizeLabel)}</span>
        </div>
      </div>

      <div class="detail-actions">
        ${hasApk
          ? `<button type="button" class="btn btn-primary" id="install-apk-btn">${esc(L.installBtn)}</button>`
          : `<button type="button" class="btn btn-outline" disabled>${esc(L.comingSoonBtn)}</button>`}
        <button type="button" class="btn btn-outline" id="wishlist-btn">${isSaved ? `✓ ${esc(L.savedBtn)}` : `+ ${esc(L.saveBtn)}`}</button>
        <button type="button" class="btn btn-outline btn-sm" id="report-app-btn">${esc(L.reportApp)}</button>
      </div>
      <div id="dl-progress-slot"></div>

      <div class="share-row">
        <span>${esc(L.shareOn)}:</span>
        <a class="btn btn-wa btn-sm" href="${esc(waHref)}" target="_blank" rel="noopener">WhatsApp</a>
        <a class="btn btn-fb btn-sm" href="${esc(fbHref)}" target="_blank" rel="noopener">Facebook</a>
        <button type="button" class="btn btn-outline btn-sm" id="copy-link-btn">${esc(L.copyLink)}</button>
        <button type="button" class="btn btn-outline btn-sm" id="qr-btn">${esc(L.qrBtn)}</button>
      </div>
    </article>

    ${shots.length ? `
      <section class="panel">
        <div class="section-head">
          <h2>${esc(L.screenshots)}</h2>
          <span>${esc(L.tapZoom)}</span>
        </div>
        <div class="shots-strip">
          ${shots.map((src, idx) => `<img class="shot-thumb" src="${esc(src)}" alt="Screenshot ${idx + 1}" data-shot-idx="${idx}" loading="lazy" />`).join('')}
        </div>
      </section>
    ` : ''}

    <div class="detail-grid">
      <div>
        <section class="panel">
          <h2 style="margin:0 0 10px;font-size:1.1rem;">${esc(L.aboutApp)}</h2>
          <p class="prose-block">${esc(app.fullDesc || app.shortDesc)}</p>
        </section>

        ${app.changelog ? `
          <section class="panel">
            <h2 style="margin:0 0 10px;font-size:1.1rem;">${esc(L.whatsNew)} · v${esc(app.version)}</h2>
            <p class="prose-block">${esc(app.changelog)}</p>
          </section>
        ` : ''}

        ${versionItems.length ? `
          <section class="panel">
            <h2 style="margin:0 0 10px;font-size:1.05rem;">${esc(L.versionHistoryTitle)}</h2>
            <div class="version-list">
              <div class="version-row">
                <div>
                  <div class="version-head">
                    <span class="version-tag">v${esc(app.version)}</span>
                    <span class="version-latest-badge">${esc(L.currentBadge)}</span>
                  </div>
                  <div class="version-meta">${esc([app.size, app.updatedDate].filter(Boolean).join(' · '))}</div>
                </div>
              </div>
              ${versionItems.slice(0, 8).map((v) => {
                const verDl = workerBaseForVer
                  ? `${workerBaseForVer}/download/${encodeURIComponent(app.packageName)}?ver=${encodeURIComponent(v.version)}`
                  : safeUrl(v.downloadUrl);
                const dStr = formatVerDate(v.publishedAt || v.createdAt);
                return `<div class="version-row">
                  <div style="flex:1;min-width:160px;">
                    <div class="version-head"><span class="version-tag">v${esc(v.version)}</span></div>
                    <div class="version-meta">${esc([v.size, dStr].filter(Boolean).join(' · '))}</div>
                    ${v.changelog ? `<p class="version-note">${esc(v.changelog)}</p>` : ''}
                  </div>
                  ${verDl ? `<a class="btn btn-outline btn-sm" href="${esc(verDl)}" target="_blank" rel="noopener">${esc(L.downloadVer)}</a>` : ''}
                </div>`;
              }).join('')}
            </div>
          </section>
        ` : ''}

        <section class="panel" id="reviews-panel"></section>
      </div>

      <div>
        <section class="panel">
          <h2 style="margin:0 0 8px;font-size:1.05rem;">${esc(L.dataSafety)}</h2>
          <dl class="info-list">
            <div class="info-row"><dt>${esc(L.categoryLabel)}</dt><dd>${esc(catLabel(app.category, state.lang))}</dd></div>
            <div class="info-row"><dt>Offline</dt><dd>${app.offline ? esc(L.offlineReady) : esc(L.internetNeeded)}</dd></div>
            <div class="info-row"><dt>Ads</dt><dd>${app.noAds ? esc(L.noAdsBadge) : 'May contain ads'}</dd></div>
          </dl>
        </section>

        <section class="panel">
          <h2 style="margin:0 0 8px;font-size:1.05rem;">${esc(L.appInfo)}</h2>
          <dl class="info-list">
            <div class="info-row"><dt>${esc(L.packageLabel)}</dt><dd class="mono">${esc(app.packageName)}</dd></div>
            <div class="info-row"><dt>${esc(L.versionLabel)}</dt><dd>${esc(app.version)}</dd></div>
            <div class="info-row"><dt>${esc(L.requiresLabel)}</dt><dd>${esc(app.minAndroid)}</dd></div>
            ${app.updatedDate ? `<div class="info-row"><dt>${esc(L.updatedLabel)}</dt><dd>${esc(app.updatedDate)}</dd></div>` : ''}
            <div class="info-row"><dt>Security</dt><dd><span class="verified-apk-pill">✓ ${esc(L.verifiedApk)}</span></dd></div>
          </dl>
        </section>

        <section class="panel">
          <h2 style="margin:0 0 8px;font-size:1.05rem;">${esc(L.installGuideTitle)}</h2>
          <ol class="policy-list">${L.installSteps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
        </section>
      </div>
    </div>

    ${moreByDev.length ? `
      <section style="margin-top:16px;">
        <div class="section-head"><h2>${esc(L.moreByDev)}</h2></div>
        <div class="app-grid">${moreByDev.map(renderAppCard).join('')}</div>
      </section>
    ` : ''}

    ${similar.length ? `
      <section style="margin-top:20px;">
        <div class="section-head"><h2>${esc(L.similarApps)}</h2></div>
        <div class="app-grid">${similar.map(renderAppCard).join('')}</div>
      </section>
    ` : ''}
  `;

  // Bind Download with 1-time Download Consent & single-source Worker counting
  document.getElementById('install-apk-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const startDownload = async () => {
      const slot = document.getElementById('dl-progress-slot');
      btn.disabled = true;
      slot.innerHTML = `<div class="notice" style="margin-top:10px;">
        <div id="dl-status-txt">${esc(L.downloading)}...</div>
        <div class="progress-track"><div class="progress-fill" id="dl-fill" style="width:2%;"></div></div>
      </div>`;
      const workerBase = String(state.store.workerBaseUrl || '').trim().replace(/\/+$/, '');
      const dlUrl = workerBase ? `${workerBase}/download/${encodeURIComponent(app.packageName)}` : app.downloadUrl;
      const sizeMatch = String(app.size || '').trim().match(/([\d.]+)\s*(b|kb|mb|gb)\b/i);
      const isLargeApk = (() => {
        if (!sizeMatch) return true; // Default to native browser download if size is missing/unknown
        const num = Number(sizeMatch[1]);
        const unit = sizeMatch[2].toLowerCase();
        if (!Number.isFinite(num) || num <= 0) return true;
        if (unit === 'gb') return true;
        if (unit === 'mb') return num > 60;
        return false;
      })();
      const res = await downloadApkWithTracking({
        url: dlUrl,
        filename: `${app.packageName}-v${app.version}.apk`,
        packageName: app.packageName,
        version: app.version,
        skipClientCount: Boolean(workerBase),
        nativeOnly: isLargeApk,
        onProgress: ({ received, total, pct }) => {
          const txt = document.getElementById('dl-status-txt');
          const fill = document.getElementById('dl-fill');
          if (txt) txt.textContent = total ? `${L.downloading}: ${pct}% (${formatBytes(received)} / ${formatBytes(total)})` : `${L.downloading}: ${formatBytes(received)}`;
          if (fill && pct !== null) fill.style.width = `${pct}%`;
        },
      });
      btn.disabled = false;
      const prevCount = Number(app.downloadCount || 0);
      const pollLiveCount = (delays) => {
        if (!workerBase) return;
        delays.forEach((ms) => {
          setTimeout(async () => {
            try {
              const sr = await fetch(`${workerBase}/stats/app/${encodeURIComponent(app.packageName)}`, { cache: 'no-store' });
              if (sr.ok) {
                const sd = await sr.json();
                const cnt = Number(sd.downloadCount || 0);
                if (cnt >= prevCount && cnt > 0) {
                  app.downloadCount = cnt;
                  state.dlCountCache.set(app.packageName, cnt);
                  const cntEl = document.getElementById('live-dl-count');
                  if (cntEl) cntEl.textContent = formatNum(cnt);
                }
              }
            } catch {}
          }, ms);
        });
      };

      if (res.mode === 'error') {
        slot.innerHTML = `<div class="notice notice-warn" style="margin-top:10px;">${
          state.lang === 'bn'
            ? 'ডাউনলোড শুরু করা যায়নি। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।'
            : `Download failed: ${esc(res.error || 'Please try again.')}`
        }</div>`;
      } else if (res.mode === 'native') {
        slot.innerHTML = `<div class="notice notice-ok" style="margin-top:10px;">${
          state.lang === 'bn'
            ? `ডাউনলোড ব্রাউজারে শুরু হয়েছে (${esc(app.size || 'বড় APK')}) — নোটিফিকেশন বারে অগ্রগতি দেখুন।`
            : `Download started in your browser (${esc(app.size || 'Large APK')}) — check your notifications.`
        }</div>`;
        // Refresh download count once the native download completes (and when user returns to tab)
        pollLiveCount([4000, 12000, 30000]);
        const onVis = () => {
          if (document.visibilityState === 'visible') {
            pollLiveCount([600, 2500]);
            document.removeEventListener('visibilitychange', onVis);
          }
        };
        document.addEventListener('visibilitychange', onVis);
      } else if (res.mode === 'tracked' && res.bytes > 0) {
        markSavedAppUpdated(app.packageName, app.version);
        slot.innerHTML = `<div class="notice notice-ok" style="margin-top:10px;">${esc(L.downloadDone)} (${formatBytes(res.bytes)})</div>`;
        if (workerBase) {
          pollLiveCount([1200, 3200, 6500]);
        } else {
          const newCount = await getCompletedDownloadCount(app.packageName);
          state.dlCountCache.set(app.packageName, Math.max(newCount, app.downloadCount));
          const cntEl = document.getElementById('live-dl-count');
          if (cntEl) cntEl.textContent = formatNum(state.dlCountCache.get(app.packageName));
        }
      } else {
        slot.innerHTML = `<div class="notice" style="margin-top:10px;">${esc(L.directFallback)}</div>`;
      }
    };

    const allowed = (() => { try { return localStorage.getItem(DL_CONSENT_KEY) === '1'; } catch { return true; } })();
    if (!allowed) {
      openDownloadConsentModal(() => {
        try { localStorage.setItem(DL_CONSENT_KEY, '1'); } catch {}
        startDownload();
      });
      return;
    }
    startDownload();
  });

  // Wishlist toggle
  document.getElementById('wishlist-btn')?.addEventListener('click', (e) => {
    const nowSaved = saveToWishlist(app.packageName, app.version);
    e.currentTarget.textContent = nowSaved ? `✓ ${L.savedBtn}` : `+ ${L.saveBtn}`;
  });

  // Copy link / QR / Report
  document.getElementById('copy-link-btn')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(shareUrl); showToast(L.linkCopied); } catch { showToast(shareUrl); }
  });
  document.getElementById('qr-btn')?.addEventListener('click', () => openQrModal(app.title, shareUrl, ogImg));
  document.getElementById('report-app-btn')?.addEventListener('click', () => openReportModal(app.packageName, app.title));

  // Screenshots lightbox
  root.querySelectorAll('[data-shot-idx]').forEach((img) => {
    img.addEventListener('click', () => openLightbox(shots, Number(img.dataset.shotIdx)));
  });

  bindAppCards(root);
  renderReviewsPanel(app, reviews);
}

function renderReviewsPanel(app, reviews) {
  const L = t(state.lang);
  const panel = document.getElementById('reviews-panel');
  if (!panel) return;
  const user = state.user;
  const isDevOwner = user && app.ownerId && user.uid === app.ownerId;
  const isAdmin = isAdminUser(user);
  const mine = user ? reviews.find((r) => r.userId === user.uid) : null;
  if (mine && !state.myRating) state.myRating = mine.rating;
  const avg = reviews.length ? reviews.reduce((s, r) => s + Number(r.rating || 0), 0) / reviews.length : 0;
  const votedSet = getVotedSet();

  panel.innerHTML = `
    <h2 style="margin:0 0 12px;font-size:1.1rem;">${esc(L.reviewsTitle)}</h2>
    <div class="rating-summary">
      <div class="rating-big">${reviews.length ? avg.toFixed(1) : '—'}</div>
      <div>
        <div class="stars">${starsStr(avg)}</div>
        <div style="font-size:0.8rem;color:var(--ink-muted);">${esc(L.reviewCount(reviews.length))}</div>
      </div>
    </div>

    ${user ? `
      <form id="review-form" style="margin-bottom:16px;padding-bottom:16px;border-bottom:1px solid var(--surface-muted);">
        <div style="font-size:0.82rem;font-weight:600;">${esc(L.yourRating)}</div>
        <div class="star-picker" id="star-picker">
          ${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="star-btn ${state.myRating >= n ? 'filled' : ''}" data-star="${n}" aria-label="${n} stars">★</button>`).join('')}
        </div>
        <textarea class="textarea" id="review-comment" maxlength="1000" placeholder="${esc(L.reviewPlaceholder)}">${esc(mine?.comment || '')}</textarea>
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;">
          <button type="submit" class="btn btn-primary btn-sm">${esc(mine ? L.updateReview : L.submitReview)}</button>
          ${mine ? `<button type="button" class="btn btn-danger-outline btn-sm" id="del-my-review">${esc(L.deleteReview)}</button>` : ''}
        </div>
      </form>
    ` : `
      <div class="notice" style="margin-bottom:14px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">
        <span>${esc(L.reviewSignInNote)}</span>
        <button type="button" class="btn btn-outline btn-sm" id="review-signin-btn">${esc(L.signInGoogle)}</button>
      </div>
    `}

    ${reviews.length === 0 ? `<p style="color:var(--ink-muted);font-size:0.88rem;margin:0;">${esc(L.reviewsEmpty)}</p>` : reviews.map((r) => {
      const canDel = (user && r.userId === user.uid) || isAdmin;
      const voted = votedSet.has(r.id);
      return `<div class="review-item">
        <div class="review-head">
          ${safeUrl(r.userPhoto) ? `<img class="review-avatar" src="${esc(r.userPhoto)}" alt="" referrerpolicy="no-referrer" />` : `<div class="review-avatar"></div>`}
          <div style="flex:1;">
            <div style="font-weight:700;font-size:0.88rem;">${esc(r.userName)}</div>
            <div style="font-size:0.76rem;color:var(--ink-muted);"><span class="stars">${starsStr(r.rating)}</span> · ${esc(formatDate(r.updatedAt || r.createdAt))}</div>
          </div>
        </div>
        ${r.comment ? `<p style="margin:4px 0 8px;font-size:0.9rem;color:var(--ink-secondary);">${esc(r.comment)}</p>` : ''}
        <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
          <button type="button" class="btn btn-outline btn-sm" data-vote-review="${esc(r.id)}" ${voted ? 'disabled' : ''}>👍 ${esc(L.helpful)} (${Number(r.helpfulCount || 0)})</button>
          ${isDevOwner ? `<button type="button" class="btn btn-outline btn-sm" data-reply-review="${esc(r.id)}">${esc(L.replyBtn)}</button>` : ''}
          ${canDel ? `<button type="button" class="btn btn-danger-outline btn-sm" data-del-review="${esc(r.id)}">${esc(L.deleteReview)}</button>` : ''}
        </div>
        ${r.developerReply ? `<div class="dev-reply-box"><strong>${esc(L.devReplyLabel)}:</strong> ${esc(r.developerReply)}</div>` : ''}
        <div id="reply-box-${esc(r.id)}"></div>
      </div>`;
    }).join('')}
  `;

  document.getElementById('review-signin-btn')?.addEventListener('click', async () => {
    try {
      await signInWithGoogle();
    } catch (err) {
      showToast(formatAuthError(err, state.lang), 4500);
    }
  });
  panel.querySelectorAll('[data-star]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.myRating = Number(btn.dataset.star);
      panel.querySelectorAll('[data-star]').forEach((b) => b.classList.toggle('filled', Number(b.dataset.star) <= state.myRating));
    });
  });
  document.getElementById('review-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.myRating) return showToast(L.reviewPickStar);
    try {
      const reviewComment = document.getElementById('review-comment').value;
      await saveReview({
        packageName: app.packageName,
        user: state.user,
        rating: state.myRating,
        comment: reviewComment,
      });
      notifyWorker(state.store.workerBaseUrl, { type: 'review', packageName: app.packageName, rating: state.myRating, comment: reviewComment });
      showToast(L.reviewSaved);
      const next = await listReviews(app.packageName);
      renderReviewsPanel(app, next);
    } catch (err) { showToast(err.message || 'Error'); }
  });
  document.getElementById('del-my-review')?.addEventListener('click', async () => {
    if (!mine) return;
    await deleteReview(mine.id);
    state.myRating = 0;
    showToast(L.reviewDeleted);
    renderReviewsPanel(app, await listReviews(app.packageName));
  });
  panel.querySelectorAll('[data-del-review]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await deleteReview(btn.dataset.delReview);
      showToast(L.reviewDeleted);
      renderReviewsPanel(app, await listReviews(app.packageName));
    });
  });
  panel.querySelectorAll('[data-vote-review]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!state.user) return showToast(L.reviewSignInNote);
      const ok = await voteReviewHelpful(btn.dataset.voteReview, state.user);
      if (ok) markVoted(btn.dataset.voteReview);
      renderReviewsPanel(app, await listReviews(app.packageName));
    });
  });
  panel.querySelectorAll('[data-reply-review]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.replyReview;
      const box = document.getElementById(`reply-box-${id}`);
      const existing = reviews.find((x) => x.id === id)?.developerReply || '';
      if (!box) return;
      box.innerHTML = `<div style="margin-top:8px;display:flex;flex-direction:column;gap:6px;">
        <textarea class="textarea" id="reply-txt-${esc(id)}" style="min-height:64px;" maxlength="600">${esc(existing)}</textarea>
        <div><button type="button" class="btn btn-primary btn-sm" id="reply-save-${esc(id)}">${esc(L.replyBtn)}</button></div>
      </div>`;
      document.getElementById(`reply-save-${id}`)?.addEventListener('click', async () => {
        await replyToReview(id, document.getElementById(`reply-txt-${id}`).value);
        renderReviewsPanel(app, await listReviews(app.packageName));
      });
    });
  });
}

async function renderDeveloperProfile(devId) {
  const L = t(state.lang);
  const root = document.getElementById('app-root');
  let dev = state.developersById.get(devId);
  if (!dev) {
    root.innerHTML = `<div class="empty-state">Loading developer profile...</div>`;
    dev = await getDeveloperByHandle(devId);
    if (dev) {
      state.developersById.set(devId, dev);
      if (dev.uid) state.developersByUid.set(dev.uid, dev);
    }
  }
  if (!dev) {
    root.innerHTML = `<div class="empty-state">
      <h2>Developer not found</h2>
      <p class="mono">@${esc(devId)}</p>
      <a class="btn btn-primary btn-sm" href="${BASE}/" data-nav="${BASE}/">${esc(L.backToStore)}</a>
    </div>`;
    return;
  }

  const devApps = state.apps.filter((a) => a.developerId === devId || (dev.uid && a.ownerId === dev.uid));
  const shareUrl = buildShareUrl('dev', dev.developerId);
  const shareText = `${dev.displayName} (@${dev.developerId}) — ${dev.bio || state.store.name}`;
  const waHref = `https://wa.me/?text=${encodeURIComponent(`${shareText}\n${shareUrl}`)}`;
  const fbHref = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}`;
  const coverSrc = resolveDevCover(dev);
  setDocumentTitle(`${dev.displayName} (@${dev.developerId}) — ${state.store.name}`);
  const socialLinks = dev.socialLinks || {};
  const tgChanUrl = safeUrl(state.store.telegramChannelUrl) || 'https://t.me/MiniAppStoreBD';
  let followerCount = Math.max(0, Number(dev.followerCount || 0));
  let isFollowing = (state.user && dev.uid) ? await isFollowingDeveloper(dev.uid, state.user.uid) : false;

  root.innerHTML = `
    <a class="back-link" href="${BASE}/" data-back="1">← ${esc(L.backToStore)}</a>
    <section class="dev-hero-card">
      <div class="dev-cover">
        ${coverSrc ? `<img src="${esc(coverSrc)}" alt="${esc(dev.displayName)} banner" />` : ''}
      </div>
      <div class="dev-hero-body">
        <img class="dev-avatar-lg" src="${esc(resolveDevAvatar(dev))}" alt="${esc(dev.displayName)}" />
        <div class="dev-hero-info">
          <h1 style="margin:0;display:flex;align-items:center;gap:6px;font-size:clamp(1.3rem,4vw,1.8rem);">
            ${esc(dev.displayName)}
            ${dev.verified ? verifiedBadgeHtml(L.verifiedDev) : ''}
          </h1>
          <p class="mono" style="margin:2px 0 8px;color:var(--ink-muted);">@${esc(dev.developerId)}</p>
          ${dev.bio ? `<p style="margin:0 0 8px;color:var(--ink-secondary);max-width:60ch;">${esc(dev.bio)}</p>` : ''}
          <div class="dev-follow-row">
            ${dev.uid && (!state.user || state.user.uid !== dev.uid) ? `<button type="button" class="btn ${isFollowing ? 'btn-outline' : 'btn-primary'} btn-sm" id="follow-dev-btn">${isFollowing ? `✓ ${esc(L.followingDev)}` : `+ ${esc(L.followDev)}`}</button>` : ''}
            <span class="follower-pill" id="dev-follower-pill">${esc(L.followersCount(followerCount))}</span>
            <a class="btn btn-outline btn-sm" href="${esc(tgChanUrl)}" target="_blank" rel="noopener">✈ ${esc(L.tgAlertsBtn)}</a>
          </div>
          <div class="social-links-row">
            ${safeUrl(dev.website) ? `<a class="btn btn-outline btn-sm" href="${esc(dev.website)}" target="_blank" rel="noopener">🌐 Website</a>` : ''}
            ${Object.entries(socialLinks).filter(([k, v]) => SOCIAL_LABELS[k] && safeUrl(v)).map(([k, v]) => `<a class="btn btn-outline btn-sm" href="${esc(v)}" target="_blank" rel="noopener">${esc(SOCIAL_LABELS[k])}</a>`).join('')}
          </div>
        </div>
        <div class="dev-hero-share share-row" style="margin:0;">
          <span>${esc(L.shareOn)}:</span>
          <a class="btn btn-wa btn-sm" href="${esc(waHref)}" target="_blank" rel="noopener">WhatsApp</a>
          <a class="btn btn-fb btn-sm" href="${esc(fbHref)}" target="_blank" rel="noopener">Facebook</a>
          <button type="button" class="btn btn-outline btn-sm" id="copy-dev-link">${esc(L.copyLink)}</button>
          <button type="button" class="btn btn-outline btn-sm" id="qr-dev-btn">${esc(L.qrBtn)}</button>
        </div>
      </div>
    </section>

    <section>
      <div class="section-head">
        <h2>${esc(L.devAppsTitle)}</h2>
        <span>${esc(L.appsCount(devApps.length))}</span>
      </div>
      ${devApps.length === 0 ? `<div class="empty-state">${esc(L.devNoApps)}</div>` : `<div class="app-grid">${devApps.map(renderAppCard).join('')}</div>`}
    </section>
  `;

  document.getElementById('follow-dev-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (!state.user) {
      showToast(L.signInToFollow);
      try { await signInWithGoogle(); } catch {}
      return;
    }
    btn.disabled = true;
    try {
      const next = !isFollowing;
      await toggleFollowDeveloper({ devUid: dev.uid, followerUid: state.user.uid, follow: next });
      isFollowing = next;
      followerCount = Math.max(0, followerCount + (next ? 1 : -1));
      dev.followerCount = followerCount;
      btn.className = `btn ${isFollowing ? 'btn-outline' : 'btn-primary'} btn-sm`;
      btn.textContent = isFollowing ? `✓ ${L.followingDev}` : `+ ${L.followDev}`;
      const pill = document.getElementById('dev-follower-pill');
      if (pill) pill.textContent = L.followersCount(followerCount);
    } catch (err) {
      showToast(err.message || 'Follow failed.');
    } finally {
      btn.disabled = false;
    }
  });
  document.getElementById('copy-dev-link')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(shareUrl); showToast(L.linkCopied); } catch { showToast(shareUrl); }
  });
  document.getElementById('qr-dev-btn')?.addEventListener('click', () => openQrModal(dev.displayName, shareUrl, coverSrc || resolveDevAvatar(dev)));
  bindAppCards(root);
}

function renderPublishPage() {
  const L = t(state.lang);
  const root = document.getElementById('app-root');
  setDocumentTitle(`${L.pubTitle} — ${state.store.name}`);
  const termsText = state.lang === 'bn' ? (state.store.termsBn || DEFAULT_TERMS.bn) : (state.store.termsEn || DEFAULT_TERMS.en);
  const privacyText = state.lang === 'bn' ? (state.store.privacyBn || DEFAULT_PRIVACY.bn) : (state.store.privacyEn || DEFAULT_PRIVACY.en);
  const termsLines = termsText.split('\n').map((s) => s.trim()).filter(Boolean);
  const privacyLines = privacyText.split('\n').map((s) => s.trim()).filter(Boolean);

  root.innerHTML = `
    <a class="back-link" href="${BASE}/" data-back="1">← ${esc(L.backToStore)}</a>
    <section class="panel">
      <h1 style="margin:0 0 8px;font-size:clamp(1.4rem,4.5vw,2rem);">${esc(L.pubTitle)}</h1>
      <p style="margin:0 0 16px;color:var(--ink-secondary);max-width:65ch;">${esc(L.pubSub)}</p>
      <a class="btn btn-primary" href="${BASE}/console/">${esc(L.pubOpenConsole)}</a>
    </section>

    <section class="ghbuilder-card">
      <div>
        <h3>${esc(L.ghBuilderTitle)}</h3>
        <p>${esc(L.ghBuilderDesc)}</p>
      </div>
      <a class="btn btn-light" href="${esc(safeUrl(state.store.ghBuilderUrl) || 'https://ghbuilder.web.app/')}" target="_blank" rel="noopener">${esc(L.ghBuilderBtn)}</a>
    </section>

    <h2 style="margin:0 0 12px;font-size:1.15rem;">${esc(L.pubStepsTitle)}</h2>
    <div class="steps-grid">
      ${L.pubSteps.map((s) => `<div class="step-card"><h3>${esc(s.t)}</h3><p>${esc(s.d)}</p></div>`).join('')}
    </div>

    <div class="detail-grid">
      <section class="panel">
        <h2 style="margin:0 0 8px;font-size:1.08rem;">${esc(L.termsTitle)}</h2>
        <ul class="policy-list">${termsLines.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>
      </section>
      <section class="panel">
        <h2 style="margin:0 0 8px;font-size:1.08rem;">${esc(L.privacyTitle)}</h2>
        <ul class="policy-list">${privacyLines.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>
      </section>
    </div>
  `;
}

async function openQrModal(title, url, thumbSrc = '') {
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `<div class="modal-box" style="text-align:center;">
    <h3>${esc(title)}</h3>
    <p class="mono" style="font-size:0.74rem;color:var(--ink-muted);margin:0 0 14px;">${esc(url)}</p>
    <div id="qr-canvas-slot" style="display:flex;justify-content:center;padding:12px;background:#fff;border-radius:12px;border:1px solid var(--border);margin-bottom:12px;">
      ${thumbSrc ? `<img src="${esc(thumbSrc)}" alt="" style="width:160px;height:160px;object-fit:contain;" />` : 'Generating QR...'}
    </div>
    <div class="modal-actions" style="justify-content:center;">
      <button type="button" class="btn btn-primary btn-sm" id="qr-copy">Copy link</button>
      <button type="button" class="btn btn-outline btn-sm" id="qr-close">Close</button>
    </div>
  </div>`;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  wrap.querySelector('#qr-close')?.addEventListener('click', close);
  wrap.querySelector('#qr-copy')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(url); showToast(t(state.lang).linkCopied); } catch {}
  });
  try {
    const QR = await import('https://cdn.jsdelivr.net/npm/qrcode@1.5.4/+esm');
    const dataUrl = await QR.toDataURL(url, { width: 220, margin: 1 });
    const slot = wrap.querySelector('#qr-canvas-slot');
    if (slot) slot.innerHTML = `<img src="${dataUrl}" alt="QR Code" style="width:200px;height:200px;" />`;
  } catch {
    const slot = wrap.querySelector('#qr-canvas-slot');
    if (slot) slot.innerHTML = `<p style="font-size:0.84rem;color:#333;">${esc(url)}</p>`;
  }
}

function openReportModal(pkg, title) {
  const L = t(state.lang);
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `<div class="modal-box">
    <h3>${esc(L.reportApp)}: ${esc(title)}</h3>
    <form id="report-form">
      <div class="form-group" style="margin-bottom:10px;">
        <label>Reason</label>
        <select class="select" id="rep-reason">
          ${Object.keys(REPORT_REASONS).map((k) => `<option value="${k}">${esc(reportLabel(k, state.lang))}</option>`).join('')}
        </select>
      </div>
      <div class="form-group">
        <label>Details (optional)</label>
        <textarea class="textarea" id="rep-details" maxlength="600" style="min-height:80px;"></textarea>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline btn-sm" id="rep-cancel">Cancel</button>
        <button type="submit" class="btn btn-danger btn-sm">${esc(L.reportApp)}</button>
      </div>
    </form>
  </div>`;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  wrap.querySelector('#rep-cancel')?.addEventListener('click', close);
  wrap.querySelector('#report-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await submitReport({
        packageName: pkg,
        reason: wrap.querySelector('#rep-reason').value,
        details: wrap.querySelector('#rep-details').value,
      });
      showToast(L.reportSent);
      close();
    } catch (err) { showToast(err.message || 'Failed to submit report.'); }
  });
}

function openLightbox(images, startIndex = 0) {
  if (!images.length) return;
  let idx = startIndex;
  const el = document.createElement('div');
  el.className = 'lightbox';
  const render = () => {
    el.innerHTML = `
      <button type="button" class="lightbox-btn lightbox-close" aria-label="Close">×</button>
      ${images.length > 1 ? `<button type="button" class="lightbox-btn lightbox-prev" aria-label="Previous">‹</button>` : ''}
      <img src="${esc(images[idx])}" alt="Screenshot ${idx + 1}" />
      ${images.length > 1 ? `<button type="button" class="lightbox-btn lightbox-next" aria-label="Next">›</button>` : ''}
    `;
    el.querySelector('.lightbox-close')?.addEventListener('click', close);
    el.querySelector('.lightbox-prev')?.addEventListener('click', () => { idx = (idx - 1 + images.length) % images.length; render(); });
    el.querySelector('.lightbox-next')?.addEventListener('click', () => { idx = (idx + 1) % images.length; render(); });
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
    if (e.key === 'ArrowLeft') { idx = (idx - 1 + images.length) % images.length; render(); }
    if (e.key === 'ArrowRight') { idx = (idx + 1) % images.length; render(); }
  };
  const close = () => { document.removeEventListener('keydown', onKey); el.remove(); };
  el.addEventListener('click', (e) => { if (e.target === el) close(); });
  document.addEventListener('keydown', onKey);
  render();
  document.body.appendChild(el);
}

function openDownloadConsentModal(onAllow) {
  const L = t(state.lang);
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  const close = () => wrap.remove();
  wrap.innerHTML = `<div class="modal-box" style="text-align:center;">
    <div class="consent-hero">
      <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 3v12m0 0-4-4m4 4 4-4"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>
    </div>
    <h3>${esc(L.dlConsentTitle)}</h3>
    <p style="margin:0 0 10px;color:var(--ink-secondary);font-size:0.9rem;line-height:1.55;">${esc(L.dlConsentBody)}</p>
    <p style="margin:0 0 14px;color:var(--ink-muted);font-size:0.8rem;">${esc(L.dlConsentNote)}</p>
    <div class="modal-actions" style="justify-content:center;">
      <button type="button" class="btn btn-outline btn-sm" id="dlc-cancel">${esc(L.dlConsentCancel)}</button>
      <button type="button" class="btn btn-primary btn-sm" id="dlc-allow">${esc(L.dlConsentAllow)}</button>
    </div>
  </div>`;
  wrap.querySelector('#dlc-cancel').addEventListener('click', close);
  wrap.querySelector('#dlc-allow').addEventListener('click', () => { close(); onAllow(); });
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  document.body.appendChild(wrap);
}

function openInfoModal(title, contentLines) {
  const bn = state.lang === 'bn';
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  const close = () => wrap.remove();
  const body = Array.isArray(contentLines)
    ? `<ul class="policy-list" style="margin:8px 0 0;">${contentLines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`
    : `<p style="margin:8px 0 0;color:var(--ink-secondary);font-size:0.9rem;line-height:1.6;">${esc(contentLines)}</p>`;
  wrap.innerHTML = `<div class="modal-box">
    <h3>${esc(title)}</h3>
    ${body}
    <div class="modal-actions">
      <button type="button" class="btn btn-primary btn-sm" id="info-ok">${bn ? 'ঠিক আছে' : 'Close'}</button>
    </div>
  </div>`;
  wrap.querySelector('#info-ok').addEventListener('click', close);
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  document.body.appendChild(wrap);
}

function renderSettingsPage() {
  const L = t(state.lang);
  const bn = state.lang === 'bn';
  const root = document.getElementById('app-root');
  setDocumentTitle(`${L.settingsTitle} — ${state.store.name}`);
  const dlAllowed = (() => { try { return localStorage.getItem(DL_CONSENT_KEY) === '1'; } catch { return false; } })();
  const terms = String(bn ? (state.store.termsBn || DEFAULT_TERMS.bn) : (state.store.termsEn || DEFAULT_TERMS.en)).split('\n').filter(Boolean);
  const privacy = String(bn ? (state.store.privacyBn || DEFAULT_PRIVACY.bn) : (state.store.privacyEn || DEFAULT_PRIVACY.en)).split('\n').filter(Boolean);
  const tgUrl = safeUrl(state.store.telegramChannelUrl || 'https://t.me/MiniAppStoreBD');
  const waUrl = safeUrl(state.store.whatsappGroupUrl || 'https://chat.whatsapp.com/CVGu7DMyBsy2gBKYfUwzpy?s=cl&p=a&iam=2');
  const ghbUrl = safeUrl(state.store.ghBuilderUrl || 'https://ghbuilder.web.app/');

  const userPhoto = state.user ? safeUrl(state.user.photoURL) : '';
  root.innerHTML = `<div class="settings-wrap">
    <div class="settings-header"><h1>${esc(L.settingsTitle)}</h1></div>

    <div class="settings-card">
      <div class="settings-account-card">
        ${userPhoto
          ? `<img class="settings-account-avatar" src="${esc(userPhoto)}" alt="" referrerpolicy="no-referrer" />`
          : `<div class="settings-account-avatar">👤</div>`}
        <div class="settings-account-info">
          <p class="settings-account-name">${esc(state.user ? (state.user.displayName || state.user.email || 'Account') : L.settingsAccount)}</p>
          <p class="settings-account-sub">${esc(state.user ? (state.user.email || '') : L.settingsSignInSub)}</p>
        </div>
        ${state.user
          ? `<button type="button" class="btn btn-outline btn-sm" id="set-signout-btn">${esc(L.signOut)}</button>`
          : `<button type="button" class="btn btn-primary btn-sm" id="set-signin-btn">${esc(L.signInGoogle)}</button>`}
      </div>
    </div>

    <div>
      <div class="settings-section-title">${esc(L.settingsDeveloper)}</div>
      <div class="settings-card">
        ${(state.user && (state.myDevProfile?.developerId || isAdminUser(state.user)))
          ? `<a class="settings-row" href="${BASE}/console/">
              <span class="settings-row-icon accent">🛠️</span>
              <span class="settings-row-body">
                <span>${esc(L.consoleTitle)}</span>
                <span class="settings-row-sub">${bn ? 'অ্যাপ, প্রোফাইল ও বট ম্যানেজ করুন' : 'Manage apps, profile & bot link'}</span>
              </span>
              <span class="settings-row-chev">›</span>
            </a>`
          : `<a class="settings-row" href="${BASE}/publish/" data-nav="${BASE}/publish/">
              <span class="settings-row-icon accent">🚀</span>
              <span class="settings-row-body">
                <span>${esc(L.footerPublish)}</span>
                <span class="settings-row-sub">${
                  state.user
                    ? (bn ? 'ডেভেলপার আইডি তৈরি করে অ্যাপ সাবমিট করুন' : 'Create Developer ID & submit your APK')
                    : (bn ? 'আইডি খুলে আপনার অ্যাপ পাবলিশ করুন' : 'Sign in & create a Developer ID to publish')
                }</span>
              </span>
              <span class="settings-row-chev">›</span>
            </a>`}
        <button type="button" class="settings-row" id="set-feedback-btn">
          <span class="settings-row-icon">💬</span>
          <span class="settings-row-body">
            <span>${esc(L.footerFeedback)}</span>
            <span class="settings-row-sub">${bn ? 'শুধুমাত্র ডেভেলপার অ্যাকাউন্টের জন্য' : 'Developer accounts only'}</span>
          </span>
          <span class="settings-row-chev">›</span>
        </button>
      </div>
    </div>

    <div>
      <div class="settings-section-title">${esc(L.settingsPrefs)}</div>
      <div class="settings-card">
        <div class="settings-row" id="set-theme-row" role="button" tabindex="0">
          <span class="settings-row-icon">${state.theme === 'dark' ? '🌙' : '☀️'}</span>
          <span class="settings-row-body">
            <span>${esc(L.settingsTheme)}</span>
            <span class="settings-row-sub">${state.theme === 'dark' ? 'Dark' : 'Light'}</span>
          </span>
          <button type="button" class="switch-btn ${state.theme === 'dark' ? 'on' : ''}" id="set-theme-switch" aria-label="Toggle dark mode"></button>
        </div>
        <div class="settings-row">
          <span class="settings-row-icon">🌐</span>
          <span class="settings-row-body"><span>${esc(L.settingsLang)}</span></span>
          <div class="lang-toggle" role="group" aria-label="Language">
            <button type="button" class="lang-btn ${state.lang === 'en' ? 'active' : ''}" data-lang="en">EN</button>
            <button type="button" class="lang-btn ${state.lang === 'bn' ? 'active' : ''}" data-lang="bn">বাংলা</button>
          </div>
        </div>
        <div class="settings-row">
          <span class="settings-row-icon">⬇️</span>
          <span class="settings-row-body">
            <span>${esc(L.settingsDlReset)}</span>
            <span class="settings-row-sub">${esc(dlAllowed ? L.settingsDlAllowed : L.settingsDlAsk)}</span>
          </span>
          ${dlAllowed ? `<button type="button" class="btn btn-outline btn-sm" id="set-reset-dl">${esc(L.settingsResetBtn)}</button>` : ''}
        </div>
      </div>
    </div>

    <div>
      <div class="settings-section-title">${esc(L.settingsCommunity)}</div>
      <div class="settings-card">
        <a class="settings-row" href="${esc(tgUrl)}" target="_blank" rel="noopener noreferrer">
          <span class="settings-row-icon tg">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M21.9 4.6a1.1 1.1 0 0 0-1.5-1.1L2.6 10.6a1 1 0 0 0 .1 1.9l4.5 1.4 1.7 5.4a.9.9 0 0 0 1.6.3l2.6-2.8 4.6 3.4a1.1 1.1 0 0 0 1.7-.7l2.5-14.9ZM8.5 13.3l9.2-5.7-7.1 7.3-.3 3.2-1.8-4.8Z"/></svg>
          </span>
          <span class="settings-row-body">
            <span>${esc(L.footerTelegram)}</span>
            <span class="settings-row-sub">@MiniAppStoreBD</span>
          </span>
          <span class="settings-row-chev">↗</span>
        </a>
        <a class="settings-row" href="${esc(waUrl)}" target="_blank" rel="noopener noreferrer">
          <span class="settings-row-icon wa">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5.1-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.1l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.3 0-.4.1-.6l.5-.5c.1-.1.2-.3.2-.5v-.4l-.8-1.9c-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.5.1-.7.3-.3.3-1 1-1 2.4s1 2.8 1.2 3c.1.2 2 3.1 4.9 4.3 1.8.8 2.5.8 3.4.7.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3Z"/></svg>
          </span>
          <span class="settings-row-body">
            <span>${esc(L.footerWhatsapp)}</span>
            <span class="settings-row-sub">${bn ? 'আলোচনা ও সাপোর্ট গ্রুপ' : 'Community & support group'}</span>
          </span>
          <span class="settings-row-chev">↗</span>
        </a>
      </div>
    </div>

    <div>
      <div class="settings-section-title">${esc(L.settingsLegal)}</div>
      <div class="settings-card">
        <button type="button" class="settings-row" id="set-terms-btn">
          <span class="settings-row-icon">📜</span>
          <span class="settings-row-body"><span>${esc(L.termsTitle)}</span></span>
          <span class="settings-row-chev">›</span>
        </button>
        <button type="button" class="settings-row" id="set-privacy-btn">
          <span class="settings-row-icon">🔒</span>
          <span class="settings-row-body"><span>${esc(L.privacyTitle)}</span></span>
          <span class="settings-row-chev">›</span>
        </button>
        <a class="settings-row" href="${esc(ghbUrl)}" target="_blank" rel="noopener noreferrer">
          <span class="settings-row-icon">⚡</span>
          <span class="settings-row-body">
            <span>GH Builder</span>
            <span class="settings-row-sub">${bn ? 'কম্পিউটার ছাড়াই APK বিল্ড করুন' : 'Build Android APKs online'}</span>
          </span>
          <span class="settings-row-chev">↗</span>
        </a>
        <button type="button" class="settings-row" id="set-about-btn">
          <span class="settings-row-icon">ℹ️</span>
          <span class="settings-row-body">
            <span>${esc(L.settingsAbout)}</span>
            <span class="settings-row-sub">MiniAppStoreBD · Beta</span>
          </span>
          <span class="settings-row-chev">›</span>
        </button>
      </div>
    </div>
  </div>`;

  document.getElementById('set-signin-btn')?.addEventListener('click', async () => {
    try { await signInWithGoogle(); } catch (err) { showToast(formatAuthError(err)); }
  });
  document.getElementById('set-signout-btn')?.addEventListener('click', async () => {
    await signOutUser();
    state.user = null;
    renderSettingsPage();
  });
  document.getElementById('set-feedback-btn')?.addEventListener('click', () => openFeedbackModal());
  const toggleDark = (e) => {
    const next = state.theme === 'dark' ? 'light' : 'dark';
    const origin = document.getElementById('set-theme-switch') || e.currentTarget;
    state.theme = toggleThemeAnimated(next, e, origin, () => {
      state.theme = next;
      syncChrome();
      renderSettingsPage();
    });
  };
  document.getElementById('set-theme-switch')?.addEventListener('click', (e) => { e.stopPropagation(); toggleDark(e); });
  document.getElementById('set-theme-row')?.addEventListener('click', (e) => toggleDark(e));
  document.getElementById('set-reset-dl')?.addEventListener('click', () => {
    try { localStorage.removeItem(DL_CONSENT_KEY); } catch {}
    showToast(bn ? 'ডাউনলোড অনুমতি রিসেট হয়েছে।' : 'Download permission reset.');
    renderSettingsPage();
  });
  document.getElementById('set-terms-btn')?.addEventListener('click', () => openInfoModal(L.termsTitle, terms));
  document.getElementById('set-privacy-btn')?.addEventListener('click', () => openInfoModal(L.privacyTitle, privacy));
  document.getElementById('set-about-btn')?.addEventListener('click', () => openInfoModal(L.settingsAbout, L.settingsAboutBody));
}

function renderRoute() {
  syncChrome();
  const L = t(state.lang);
  if (state.store.maintenanceMode && !isAdminUser(state.user)) {
    const root = document.getElementById('app-root');
    root.innerHTML = `<div class="empty-store">
      <img src="${esc(state.logoSrc)}" alt="${esc(state.store.name)}" />
      <h2>${esc(L.maintenanceTitle)}</h2>
      <p style="color:var(--ink-muted);max-width:44ch;margin:0 auto;">${esc(L.maintenanceDesc)}</p>
    </div>`;
    return;
  }
  const route = parseRoute();
  if (route.view === 'settings') renderSettingsPage();
  else if (route.view === 'publish') renderPublishPage();
  else if (route.view === 'apk') renderAppDetail(route.packageName);
  else if (route.view === 'dev') renderDeveloperProfile(route.developerId);
  else {
    if (route.tab) state.activeTab = route.tab;
    renderHome();
  }
}

function bindGlobalEvents() {
  document.addEventListener('click', (e) => {
    const backBtn = e.target.closest('[data-back]');
    if (backBtn) {
      e.preventDefault();
      goBack(`${BASE}/`);
      return;
    }
    const nav = e.target.closest('[data-nav]');
    if (nav) {
      e.preventDefault();
      navigate(nav.getAttribute('data-nav'));
      return;
    }
    const tabBtn = e.target.closest('[data-tab]');
    if (tabBtn) {
      e.preventDefault();
      const map = { discover: `${BASE}/`, charts: `${BASE}/charts/`, saved: `${BASE}/saved/`, settings: `${BASE}/settings/`, publish: `${BASE}/publish/` };
      navigate(map[tabBtn.dataset.tab] || `${BASE}/`);
      return;
    }
    const langBtn = e.target.closest('[data-lang]');
    if (langBtn) {
      state.lang = setLang(langBtn.dataset.lang);
      renderRoute();
      return;
    }
    const themeBtn = e.target.closest('#theme-toggle');
    if (themeBtn) {
      const next = state.theme === 'dark' ? 'light' : 'dark';
      themeBtn.classList.remove('spin');
      void themeBtn.offsetWidth;
      themeBtn.classList.add('spin');
      state.theme = toggleThemeAnimated(next, e, themeBtn, () => {
        state.theme = next;
        syncChrome();
        if (parseRoute().view === 'settings') renderSettingsPage();
      });
    }
  });

  window.addEventListener('popstate', () => {
    if (navDepth > 0) navDepth--;
    renderRoute();
  });
}

async function init() {
  bindGlobalEvents();
  syncChrome();

  // Register PWA Service Worker silently
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register(`${BASE}/sw.js`).catch(() => {});
  }

  // Instant 0ms render from local cache if available (otherwise skeleton shimmer already visible!)
  const hadCache = hydrateCache();
  if (hadCache) {
    syncChrome();
    renderRoute();
  }

  // Watch Firebase auth state for reviews, developer status & Settings account card
  watchAuth(async (u) => {
    state.user = u || null;
    state.myDevProfile = null;
    state.myRating = 0;
    renderAuthSlot();
    const route = parseRoute();
    if (route.view === 'apk' || route.view === 'dev' || route.view === 'settings' || state.store.maintenanceMode) renderRoute();
    if (u?.uid) {
      try {
        const dp = await getDeveloperProfile(u.uid);
        if (state.user?.uid === u.uid) {
          state.myDevProfile = dp || null;
          if (parseRoute().view === 'settings') renderSettingsPage();
        }
      } catch {}
    }
  }).catch(() => {});

  // Background fresh sync -> update DOM silently once ready
  await loadData();
  renderRoute();
}

async function openFeedbackModal() {
  const L = t(state.lang);
  const bn = state.lang === 'bn';
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  const close = () => wrap.remove();

  if (!state.user) {
    wrap.innerHTML = `<div class="modal-box">
      <h3>${esc(L.feedbackTitle)}</h3>
      <p style="color:var(--ink-secondary);font-size:0.9rem;margin:0 0 14px;">${esc(L.feedbackDevOnly)}</p>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline btn-sm" id="fb-close">${bn ? 'বন্ধ' : 'Close'}</button>
        <a class="btn btn-primary btn-sm" href="${BASE}/console/">${esc(L.feedbackOpenConsole)}</a>
      </div>
    </div>`;
    wrap.querySelector('#fb-close').addEventListener('click', close);
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
    document.body.appendChild(wrap);
    return;
  }

  const profile = await getDeveloperProfile(state.user.uid).catch(() => null);
  if (!profile) {
    wrap.innerHTML = `<div class="modal-box">
      <h3>${esc(L.feedbackTitle)}</h3>
      <p style="color:var(--ink-secondary);font-size:0.9rem;margin:0 0 14px;">${esc(L.feedbackDevOnly)}</p>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline btn-sm" id="fb-close">${bn ? 'বন্ধ' : 'Close'}</button>
        <a class="btn btn-primary btn-sm" href="${BASE}/console/#profile">${esc(L.feedbackOpenConsole)}</a>
      </div>
    </div>`;
    wrap.querySelector('#fb-close').addEventListener('click', close);
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
    document.body.appendChild(wrap);
    return;
  }

  wrap.innerHTML = `<div class="modal-box">
    <h3>${esc(L.feedbackTitle)}</h3>
    <p style="color:var(--ink-muted);font-size:0.86rem;margin:0 0 12px;">${esc(L.feedbackSub)}</p>
    <form id="pub-fb-form">
      <div class="form-group" style="margin-bottom:10px;">
        <label>${bn ? 'ধরন' : 'Category'}</label>
        <select class="select" id="pub-fb-cat">
          <option value="improvement">${bn ? 'উন্নয়ন' : 'Improvement'}</option>
          <option value="feature">${bn ? 'নতুন ফিচার' : 'Feature request'}</option>
          <option value="bug">${bn ? 'বাগ রিপোর্ট' : 'Bug report'}</option>
          <option value="other">${bn ? 'অন্যান্য' : 'Other'}</option>
        </select>
      </div>
      <div class="form-group">
        <label>${bn ? 'বার্তা *' : 'Message *'}</label>
        <textarea class="textarea" id="pub-fb-msg" required minlength="5" maxlength="1500" placeholder="${esc(L.feedbackPlaceholder)}"></textarea>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline btn-sm" id="fb-cancel">${bn ? 'বাতিল' : 'Cancel'}</button>
        <button type="submit" class="btn btn-primary btn-sm" id="fb-send">${esc(L.feedbackSubmit)}</button>
      </div>
    </form>
  </div>`;
  wrap.querySelector('#fb-cancel').addEventListener('click', close);
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  wrap.querySelector('#pub-fb-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = wrap.querySelector('#fb-send');
    btn.disabled = true;
    try {
      const fbId = await submitFeedback({
        user: state.user,
        profile,
        category: wrap.querySelector('#pub-fb-cat').value,
        message: wrap.querySelector('#pub-fb-msg').value.trim(),
      });
      notifyWorker(state.store.workerBaseUrl, { type: 'feedback', feedbackId: fbId });
      close();
      showToast(L.feedbackSent, 3400);
    } catch (err) {
      btn.disabled = false;
      showToast(err.message || 'Could not send feedback.');
    }
  });
  document.body.appendChild(wrap);
}

init();
