// Standalone client services for App Store (MiniAppStoreBD).
// Supports Google Sign-In (popup with mobile redirect fallback), live catalog sync,
// developer profiles, app submissions with review window & safety checks,
// compressed JPEG uploads, 100%-completed download tracking, reviews, and reports.

import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
  onAuthStateChanged,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  writeBatch,
  getCountFromServer,
  serverTimestamp,
  increment,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';

export const ADMIN_EMAIL = 'muhammedomor.dev@gmail.com';
export const PKG_REGEX = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
export const DEV_ID_REGEX = /^[a-z0-9][a-z0-9_-]{2,39}$/;
export const SOCIAL_KEYS = ['github', 'youtube', 'facebook', 'x', 'telegram', 'instagram', 'linkedin'];

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

let cachedCtx = null;
let redirectChecked = false;

export function getDeviceId() {
  const key = 'miniappstorebd_device_id';
  try {
    let id = localStorage.getItem(key);
    if (!id || !/^[a-zA-Z0-9_-]{12,64}$/.test(id)) {
      id = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
      localStorage.setItem(key, id);
    }
    return id;
  } catch {
    return `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function isAdminUser(user) {
  if (!user || !user.emailVerified) return false;
  return String(user.email || '').toLowerCase() === ADMIN_EMAIL.toLowerCase();
}

export function formatAuthError(err, lang = 'en') {
  const code = err?.code || '';
  const host = typeof location !== 'undefined' ? location.hostname : 'omor.is-a.dev';
  const bn = lang === 'bn';
  if (code === 'auth/unauthorized-domain') {
    return bn
      ? `এই ডোমেইন (${host}) থেকে Google লগইন অনুমোদিত নয়। অ্যাডমিনকে Authorized domains-এ "${host}" যোগ করতে হবে।`
      : `Google Sign-In is not yet enabled for "${host}". Please add "${host}" to Authorized domains.`;
  }
  if (code === 'auth/popup-blocked') {
    return bn
      ? 'ব্রাউজার লগইন পপআপ ব্লক করেছে। পপআপ অনুমতি দিয়ে আবার চেষ্টা করুন।'
      : 'Sign-in popup was blocked by your browser. Please allow popups and try again.';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return bn ? 'লগইন বাতিল করা হয়েছে।' : 'Sign-in cancelled.';
  }
  if (code === 'auth/network-request-failed') {
    return bn ? 'ইন্টারনেট সংযোগ সমস্যা। আবার চেষ্টা করুন।' : 'Network error. Please check your internet connection and retry.';
  }
  if (code === 'auth/internal-error' || code === 'auth/web-storage-unsupported') {
    return bn ? 'ব্রাউজার কুকি বা স্টোরেজ ব্লক আছে। অন্য ব্রাউজারে চেষ্টা করুন।' : 'Please allow cookies in your browser settings and try again.';
  }
  return err?.message || (bn ? 'Google লগইন ব্যর্থ হয়েছে।' : 'Google Sign-In failed. Please try again.');
}

export function handleFirestoreError(error, operationType, path, auth) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: auth?.currentUser?.uid || null,
      email: auth?.currentUser?.email || null,
      emailVerified: Boolean(auth?.currentUser?.emailVerified),
    },
  };
  console.error('Data Error:', JSON.stringify(errInfo));
  throw error;
}

export async function getFirebase() {
  if (cachedCtx) return cachedCtx;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  let res;
  try {
    res = await fetch('/appstore/data/firebase-config.json', { cache: 'no-store', signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error('Unable to load app configuration.');
  const cfg = await res.json();
  const app = initializeApp(cfg);
  const auth = getAuth(app);
  const dbId = cfg.firestoreDatabaseId && cfg.firestoreDatabaseId !== '(default)' ? cfg.firestoreDatabaseId : undefined;
  const db = dbId ? getFirestore(app, dbId) : getFirestore(app);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  cachedCtx = { app, auth, db, provider, cfg };
  return cachedCtx;
}

export async function testConnection() {
  try {
    const { db } = await getFirebase();
    await getDocFromServer(doc(db, 'store_config', 'main'));
  } catch {
    // Non-fatal offline check
  }
}

export async function signInWithGoogle() {
  const { auth, provider } = await getFirebase();
  try {
    const cred = await signInWithPopup(auth, provider);
    return cred.user;
  } catch (err) {
    const code = err?.code || '';
    // On mobile browsers where popups are blocked or unsupported, fall back smoothly to redirect login
    if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
      await signInWithRedirect(auth, provider);
      return null;
    }
    throw err;
  }
}

export async function signOutUser() {
  const { auth } = await getFirebase();
  await signOut(auth);
}

export async function watchAuth(cb, onRedirectError = null) {
  const { auth } = await getFirebase();
  if (!redirectChecked) {
    redirectChecked = true;
    getRedirectResult(auth).catch((err) => {
      if (onRedirectError) onRedirectError(err);
    });
  }
  return onAuthStateChanged(auth, cb);
}

// ---- Low-KB Client Image Compressor (JPEG Data URL) ----
export async function compressImageToDataUrl(file, { maxW = 720, maxH = 1280, maxBytes = 90000, quality = 0.78, fillBg = '#000000' } = {}) {
  if (!file || !file.type.startsWith('image/')) {
    throw new Error('Please choose a valid image file.');
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image.'));
      el.src = url;
    });
    let w = img.naturalWidth || img.width;
    let h = img.naturalHeight || img.height;
    const scale = Math.min(1, maxW / w, maxH / h);
    w = Math.max(1, Math.round(w * scale));
    h = Math.max(1, Math.round(h * scale));

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    let q = quality;
    let dataUrl = '';
    for (let attempt = 0; attempt < 8; attempt++) {
      canvas.width = w;
      canvas.height = h;
      ctx.fillStyle = fillBg;
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      dataUrl = canvas.toDataURL('image/jpeg', q);
      const byteSize = Math.round(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4);
      if (byteSize <= maxBytes) {
        return { dataUrl, mimeType: 'image/jpeg', byteSize, width: w, height: h };
      }
      if (q > 0.42) {
        q = Math.max(0.38, q - 0.1);
      } else {
        w = Math.max(120, Math.round(w * 0.8));
        h = Math.max(120, Math.round(h * 0.8));
      }
    }
    const byteSize = Math.round(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4);
    if (byteSize > 118000) throw new Error('Image is too large even after compression. Try a simpler image.');
    return { dataUrl, mimeType: 'image/jpeg', byteSize, width: w, height: h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function compressCover1200x630(file, maxBytes = 95000) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image.'));
      el.src = url;
    });
    const tw = 1200;
    const th = 630;
    const canvas = document.createElement('canvas');
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext('2d');
    const ratio = Math.max(tw / img.naturalWidth, th / img.naturalHeight);
    const sw = img.naturalWidth * ratio;
    const sh = img.naturalHeight * ratio;
    const sx = (tw - sw) / 2;
    const sy = (th - sh) / 2;
    let q = 0.78;
    let dataUrl = '';
    for (let i = 0; i < 8; i++) {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, tw, th);
      ctx.drawImage(img, sx, sy, sw, sh);
      dataUrl = canvas.toDataURL('image/jpeg', q);
      const byteSize = Math.round(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4);
      if (byteSize <= maxBytes) return { dataUrl, mimeType: 'image/jpeg', byteSize, width: tw, height: th };
      q -= 0.1;
      if (q < 0.25) break;
    }
    const byteSize = Math.round(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4);
    return { dataUrl, mimeType: 'image/jpeg', byteSize, width: tw, height: th };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---- Safety keyword check ----
export function detectBlockedKeyword(fields, blockedKeywords = []) {
  const haystack = fields
    .map((f) => String(f || '').toLowerCase())
    .join(' ');
  for (const raw of blockedKeywords || []) {
    const kw = String(raw || '').trim().toLowerCase();
    if (kw.length >= 2 && haystack.includes(kw)) {
      return kw;
    }
  }
  return null;
}

// ---- Store Config & Brand Assets ----
export async function getStoreConfig() {
  const { db } = await getFirebase();
  try {
    const snap = await getDoc(doc(db, 'store_config', 'main'));
    return snap.exists() ? snap.data() : null;
  } catch {
    return null;
  }
}

export async function saveStoreConfig(payload) {
  const { db, auth } = await getFirebase();
  const clean = {
    name: String(payload.name || 'App Store').trim().slice(0, 60),
    accountName: String(payload.accountName || 'MiniAppStoreBD').trim().slice(0, 60),
    taglineEn: String(payload.taglineEn || '').trim().slice(0, 240),
    taglineBn: String(payload.taglineBn || '').trim().slice(0, 240),
    descEn: String(payload.descEn || '').trim().slice(0, 300),
    descBn: String(payload.descBn || '').trim().slice(0, 300),
    logoUrl: String(payload.logoUrl || '').trim().slice(0, 600),
    ogImageUrl: String(payload.ogImageUrl || '').trim().slice(0, 600),
    ghBuilderUrl: cleanOptionalUrl(payload.ghBuilderUrl, 300),
    workerBaseUrl: cleanOptionalUrl(payload.workerBaseUrl, 300).replace(/\/+$/, ''),
    telegramBotUsername: String(payload.telegramBotUsername || '').replace(/^@/, '').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 64),
    telegramChannelId: String(payload.telegramChannelId || '').trim().slice(0, 80),
    autoBroadcastEnabled: payload.autoBroadcastEnabled !== false,
    betaLabel: payload.betaLabel !== false,
    whatsapp: String(payload.whatsapp || '').replace(/[^\d+]/g, '').slice(0, 32),
    categories: cleanStringList(payload.categories, 24, 40),
    editorsPicks: cleanStringList(payload.editorsPicks, 20, 120).map((s) => s.toLowerCase()),
    autoApproveEnabled: payload.autoApproveEnabled === true,
    minDelayMin: clampInt(payload.minDelayMin, 1, 60, 5),
    maxDelayMin: clampInt(payload.maxDelayMin, 5, 240, 7),
    blockedKeywords: cleanStringList(payload.blockedKeywords, 100, 60),
    maintenanceMode: Boolean(payload.maintenanceMode),
    registrationOpen: payload.registrationOpen !== false,
    termsEn: String(payload.termsEn || '').trim().slice(0, 4000),
    termsBn: String(payload.termsBn || '').trim().slice(0, 4000),
    privacyEn: String(payload.privacyEn || '').trim().slice(0, 4000),
    privacyBn: String(payload.privacyBn || '').trim().slice(0, 4000),
    updatedAt: serverTimestamp(),
  };
  if (clean.maxDelayMin < clean.minDelayMin) clean.maxDelayMin = Math.max(5, clean.minDelayMin);
  try {
    await setDoc(doc(db, 'store_config', 'main'), clean);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'store_config/main', auth);
  }
}

export async function getStoreAsset(assetId) {
  const { db } = await getFirebase();
  try {
    const snap = await getDoc(doc(db, 'store_assets', assetId));
    return snap.exists() ? snap.data() : null;
  } catch {
    return null;
  }
}

export async function saveStoreAsset(assetId, { dataUrl, mimeType, byteSize }) {
  const { db, auth } = await getFirebase();
  try {
    await setDoc(doc(db, 'store_assets', assetId), {
      assetId,
      dataUrl,
      mimeType,
      byteSize: Math.round(byteSize),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `store_assets/${assetId}`, auth);
  }
}

// ---- Published Apps Catalog ----
export async function listPublishedApps() {
  const { db } = await getFirebase();
  try {
    const snap = await getDocs(query(collection(db, 'apps'), where('status', '==', 'published')));
    return snap.docs.map((d) => ({ ...d.data(), packageName: d.id }));
  } catch {
    return [];
  }
}

export async function fetchPublishedAppsLive() {
  const { db } = await getFirebase();
  try {
    const snap = await getDocs(query(collection(db, 'apps'), where('status', '==', 'published')));
    return snap.docs.map((d) => ({ ...d.data(), packageName: d.id }));
  } catch {
    return null;
  }
}

export async function listMyApps(uid) {
  if (!uid) return [];
  const { db } = await getFirebase();
  try {
    const snap = await getDocs(query(collection(db, 'apps'), where('ownerId', '==', uid)));
    return snap.docs.map((d) => ({ ...d.data(), packageName: d.id }));
  } catch {
    return [];
  }
}

export async function setMyAppVisibility(pkg, status) {
  const { db, auth } = await getFirebase();
  const cleanPkg = String(pkg || '').trim().toLowerCase();
  if (!PKG_REGEX.test(cleanPkg)) throw new Error('Invalid Android package name.');
  if (status !== 'published' && status !== 'hidden') throw new Error('Invalid visibility status.');
  try {
    await updateDoc(doc(db, 'apps', cleanPkg), {
      status,
      updatedAt: serverTimestamp(),
    });
    return status;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `apps/${cleanPkg}`, auth);
  }
}

export async function ownerUpdateApp(pkg, fields) {
  const { db, auth } = await getFirebase();
  const cleanPkg = String(pkg || '').trim().toLowerCase();
  if (!PKG_REGEX.test(cleanPkg)) throw new Error('Invalid Android package name.');
  const title = String(fields?.title || '').trim().slice(0, 80);
  if (!title) throw new Error('App title is required.');
  const category = String(fields?.category || 'Utilities').trim().slice(0, 40) || 'Utilities';
  const payload = {
    title,
    shortDesc: String(fields?.shortDesc || '').trim().slice(0, 160),
    fullDesc: String(fields?.fullDesc || '').trim().slice(0, 4000),
    category,
    tags: cleanStringList(fields?.tags, 12, 30),
    minAndroid: String(fields?.minAndroid || 'Android 7.0+').trim().slice(0, 40),
    changelog: String(fields?.changelog || '').trim().slice(0, 1500),
    offline: Boolean(fields?.offline),
    noAds: Boolean(fields?.noAds),
    updatedAt: serverTimestamp(),
  };
  if (fields?.status === 'published' || fields?.status === 'hidden') {
    payload.status = fields.status;
  }
  if (typeof fields?.iconUrl === 'string') payload.iconUrl = fields.iconUrl.trim().slice(0, 600);
  if (typeof fields?.ogImageUrl === 'string') payload.ogImageUrl = fields.ogImageUrl.trim().slice(0, 600);
  if (Array.isArray(fields?.screenshotUrls)) payload.screenshotUrls = cleanStringList(fields.screenshotUrls, 10, 600);
  try {
    await updateDoc(doc(db, 'apps', cleanPkg), payload);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `apps/${cleanPkg}`, auth);
  }
}

export async function listAllAppsAdmin() {
  const { db, auth } = await getFirebase();
  try {
    const snap = await getDocs(collection(db, 'apps'));
    return snap.docs.map((d) => ({ ...d.data(), packageName: d.id }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'apps', auth);
  }
}

export async function getAppDoc(pkg) {
  const cleanPkg = String(pkg || '').trim().toLowerCase();
  if (!PKG_REGEX.test(cleanPkg)) return null;
  const { db } = await getFirebase();
  try {
    const snap = await getDoc(doc(db, 'apps', cleanPkg));
    return snap.exists() ? { ...snap.data(), packageName: snap.id } : null;
  } catch {
    return null;
  }
}

export async function listAppMedia(pkg) {
  const cleanPkg = String(pkg || '').trim().toLowerCase();
  if (!PKG_REGEX.test(cleanPkg)) return [];
  const { db } = await getFirebase();
  try {
    const snap = await getDocs(query(collection(db, 'apps', cleanPkg, 'media'), where('packageName', '==', cleanPkg)));
    return snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  } catch {
    return [];
  }
}

export async function adminSaveApp(appData) {
  const { db, auth } = await getFirebase();
  const pkg = String(appData.packageName || '').trim().toLowerCase();
  if (!PKG_REGEX.test(pkg)) throw new Error('Invalid Android package name (e.g. com.author.app).');
  const ref = doc(db, 'apps', pkg);
  const existing = await getDoc(ref);
  const payload = {
    packageName: pkg,
    ownerId: String(appData.ownerId || auth.currentUser?.uid || '').slice(0, 128),
    developerId: String(appData.developerId || 'miniappstorebd').trim().toLowerCase().slice(0, 40),
    developerName: String(appData.developerName || 'MiniAppStoreBD').trim().slice(0, 60),
    title: String(appData.title || '').trim().slice(0, 80),
    shortDesc: String(appData.shortDesc || '').trim().slice(0, 160),
    fullDesc: String(appData.fullDesc || '').trim().slice(0, 4000),
    category: String(appData.category || 'Utilities').trim().slice(0, 40),
    tags: cleanStringList(appData.tags, 12, 30),
    version: String(appData.version || '1.0.0').trim().slice(0, 32),
    minAndroid: String(appData.minAndroid || 'Android 7.0+').trim().slice(0, 40),
    size: String(appData.size || '').trim().slice(0, 32),
    sha256: String(appData.sha256 || '').trim().slice(0, 128),
    downloadUrl: cleanOptionalUrl(appData.downloadUrl, 600),
    releaseTag: String(appData.releaseTag || '').trim().slice(0, 160),
    releaseId: Number.isInteger(appData.releaseId) && appData.releaseId >= 0 ? appData.releaseId : 0,
    changelog: String(appData.changelog || '').trim().slice(0, 1500),
    iconUrl: String(appData.iconUrl || '').trim().slice(0, 600),
    ogImageUrl: String(appData.ogImageUrl || '').trim().slice(0, 600),
    screenshotUrls: cleanStringList(appData.screenshotUrls, 10, 600),
    offline: Boolean(appData.offline),
    noAds: Boolean(appData.noAds),
    editorsPick: Boolean(appData.editorsPick),
    status: ['published', 'hidden', 'banned'].includes(appData.status) ? appData.status : 'published',
    downloadCount: Number.isInteger(appData.downloadCount) ? appData.downloadCount : (existing.exists() ? (existing.data().downloadCount || 0) : 0),
    ratingAvg: typeof appData.ratingAvg === 'number' ? appData.ratingAvg : (existing.exists() ? (existing.data().ratingAvg || 0) : 0),
    ratingCount: Number.isInteger(appData.ratingCount) ? appData.ratingCount : (existing.exists() ? (existing.data().ratingCount || 0) : 0),
    publishedAt: existing.exists() && existing.data().publishedAt
      ? existing.data().publishedAt
      : (existing.exists() && existing.data().createdAt ? existing.data().createdAt : serverTimestamp()),
    createdAt: existing.exists() && existing.data().createdAt ? existing.data().createdAt : serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  try {
    if (existing.exists()) {
      const prev = existing.data();
      if (prev.version && prev.version !== payload.version) {
        const verId = String(prev.version).trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'v_old';
        await setDoc(doc(db, 'apps', pkg, 'versions', verId), {
          packageName: pkg,
          version: String(prev.version).slice(0, 32),
          changelog: String(prev.changelog || '').slice(0, 1500),
          size: String(prev.size || '').slice(0, 32),
          sha256: String(prev.sha256 || '').slice(0, 128),
          downloadUrl: cleanOptionalUrl(prev.downloadUrl || '', 600),
          releaseTag: String(prev.releaseTag || '').slice(0, 160),
          publishedAt: prev.updatedAt || serverTimestamp(),
          createdAt: serverTimestamp(),
        }).catch(() => {});
      }
    }
    await setDoc(ref, payload);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `apps/${pkg}`, auth);
  }
}

export async function adminSaveAppMediaItem(pkg, mediaId, { kind, order, dataUrl, byteSize }) {
  const { db, auth } = await getFirebase();
  const cleanPkg = String(pkg).trim().toLowerCase();
  try {
    await setDoc(doc(db, 'apps', cleanPkg, 'media', mediaId), {
      packageName: cleanPkg,
      kind,
      order: Math.max(0, Math.min(12, Math.round(order || 0))),
      dataUrl,
      mimeType: 'image/jpeg',
      byteSize: Math.round(byteSize),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `apps/${cleanPkg}/media/${mediaId}`, auth);
  }
}

export async function adminDeleteAppMedia(pkg, mediaId) {
  const { db, auth } = await getFirebase();
  try {
    await deleteDoc(doc(db, 'apps', pkg.toLowerCase(), 'media', mediaId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `apps/${pkg}/media/${mediaId}`, auth);
  }
}

export async function deleteMyApp(pkg, workerBaseUrl = '') {
  const { db, auth } = await getFirebase();
  const cleanPkg = String(pkg || '').trim().toLowerCase();
  if (!PKG_REGEX.test(cleanPkg)) throw new Error('Invalid Android package name.');

  // Prefer server cleanup so release binaries, media, versions, and app doc are removed together.
  const base = cleanOptionalUrl(workerBaseUrl, 300).replace(/\/+$/, '');
  if (base && auth.currentUser) {
    try {
      const token = await auth.currentUser.getIdToken();
      const res = await fetch(`${base}/apps/delete`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ packageName: cleanPkg }),
      });
      if (res.ok) return true;
      if (res.status === 403 || res.status === 400) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Permission denied.');
      }
    } catch (err) {
      if (/forbidden|banned|permission denied|own this app/i.test(String(err?.message || ''))) {
        throw err;
      }
      // Fall through to direct Firestore delete if server endpoint is temporarily unreachable.
    }
  }

  try {
    const media = await listAppMedia(cleanPkg);
    for (const m of media) {
      await deleteDoc(doc(db, 'apps', cleanPkg, 'media', m.id));
    }
    const versions = await listAppVersions(cleanPkg);
    for (const v of versions) {
      await deleteDoc(doc(db, 'apps', cleanPkg, 'versions', v.id));
    }
    await deleteDoc(doc(db, 'apps', cleanPkg));
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `apps/${cleanPkg}`, auth);
  }
}

export async function adminDeleteApp(pkg, workerBaseUrl = '') {
  return deleteMyApp(pkg, workerBaseUrl);
}

// ---- Banned Packages ----
export async function isPackageBanned(pkg) {
  const cleanPkg = String(pkg || '').trim().toLowerCase();
  if (!PKG_REGEX.test(cleanPkg)) return null;
  const { db } = await getFirebase();
  try {
    const snap = await getDoc(doc(db, 'banned_packages', cleanPkg));
    return snap.exists() ? snap.data() : null;
  } catch {
    return null;
  }
}

export async function listBannedPackages() {
  const { db, auth } = await getFirebase();
  try {
    const snap = await getDocs(collection(db, 'banned_packages'));
    return snap.docs.map((d) => ({ ...d.data(), packageName: d.id }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'banned_packages', auth);
  }
}

export async function banPackage(pkg, reason = 'Violates store guidelines') {
  const { db, auth } = await getFirebase();
  const cleanPkg = String(pkg || '').trim().toLowerCase();
  try {
    await setDoc(doc(db, 'banned_packages', cleanPkg), {
      packageName: cleanPkg,
      reason: String(reason || '').slice(0, 300),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `banned_packages/${cleanPkg}`, auth);
  }
}

export async function unbanPackage(pkg) {
  const { db, auth } = await getFirebase();
  try {
    await deleteDoc(doc(db, 'banned_packages', String(pkg).toLowerCase()));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `banned_packages/${pkg}`, auth);
  }
}

// ---- Developers ----
export async function getDeveloperProfile(uid) {
  const { db } = await getFirebase();
  try {
    const snap = await getDoc(doc(db, 'developers', uid));
    return snap.exists() ? snap.data() : null;
  } catch {
    return null;
  }
}

export async function getDeveloperByHandle(developerId) {
  const clean = String(developerId || '').trim().toLowerCase();
  if (!DEV_ID_REGEX.test(clean)) return null;
  const { db } = await getFirebase();
  try {
    const snap = await getDocs(query(collection(db, 'developers'), where('developerId', '==', clean)));
    return snap.empty ? null : snap.docs[0].data();
  } catch {
    return null;
  }
}

export async function listAllDevelopers() {
  const { db } = await getFirebase();
  try {
    const snap = await getDocs(collection(db, 'developers'));
    return snap.docs.map((d) => d.data());
  } catch {
    return [];
  }
}

export async function getDeveloperPrivate(uid) {
  const { db } = await getFirebase();
  try {
    const snap = await getDoc(doc(db, 'developers_private', uid));
    return snap.exists() ? snap.data() : null;
  } catch {
    return null;
  }
}

export async function sha256Text(str) {
  const bytes = new TextEncoder().encode(String(str || ''));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function getMyDeveloperInvite(email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return null;
  const { db } = await getFirebase();
  try {
    const emailHash = await sha256Text(clean);
    const snap = await getDoc(doc(db, 'developer_invites', emailHash));
    if (!snap.exists()) return null;
    const data = snap.data();
    return data && data.used === false ? { id: snap.id, ...data } : null;
  } catch {
    return null;
  }
}

export async function adminListDeveloperInvites() {
  const { db, auth } = await getFirebase();
  try {
    const snap = await getDocs(collection(db, 'developer_invites'));
    return snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'developer_invites', auth);
  }
}

export async function adminCreateDeveloperInvite({ email, developerId, displayName = '', adminUid }) {
  const { db, auth } = await getFirebase();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('Please enter a valid Google email address.');
  }
  const cleanId = String(developerId || '').trim().replace(/^@+/, '').toLowerCase().replace(/\s+/g, '');
  if (!DEV_ID_REGEX.test(cleanId)) {
    throw new Error('Developer ID must be 3–40 chars (lowercase letters, numbers, - or _).');
  }
  const handleSnap = await getDoc(doc(db, 'developer_handles', cleanId)).catch(() => null);
  if (handleSnap?.exists()) {
    throw new Error(`Developer ID "@${cleanId}" is already registered.`);
  }
  const emailHash = await sha256Text(cleanEmail);
  try {
    const payload = {
      emailHash,
      emailLower: cleanEmail,
      developerId: cleanId,
      displayName: String(displayName || '').trim().slice(0, 60),
      createdBy: adminUid,
      used: false,
      createdAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'developer_invites', emailHash), payload);
    return { id: emailHash, ...payload };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `developer_invites/${emailHash}`, auth);
  }
}

export async function adminDeleteDeveloperInvite(emailHash) {
  const { db, auth } = await getFirebase();
  try {
    await deleteDoc(doc(db, 'developer_invites', emailHash));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `developer_invites/${emailHash}`, auth);
  }
}

export async function checkHandleAvailable(developerId) {
  const cleanId = String(developerId || '').trim().replace(/^@+/, '').toLowerCase().replace(/\s+/g, '');
  if (!DEV_ID_REGEX.test(cleanId)) return false;
  const { db } = await getFirebase();
  try {
    const snap = await getDoc(doc(db, 'developer_handles', cleanId));
    return !snap.exists();
  } catch {
    return true;
  }
}

export async function saveDeveloperProfile({ user, developerId, displayName, bio, website, avatarDataUrl, coverDataUrl, socialLinks, whatsapp, telegramUsername }) {
  const { db, auth } = await getFirebase();
  const cleanId = String(developerId || '').trim().replace(/^@+/, '').toLowerCase().replace(/\s+/g, '');
  if (!DEV_ID_REGEX.test(cleanId)) {
    throw new Error('Developer ID must be 3–40 chars (lowercase letters, numbers, - or _ — no @ or spaces).');
  }
  const cleanSocial = {};
  for (const key of SOCIAL_KEYS) {
    const val = cleanOptionalUrl(socialLinks?.[key] || '', 260);
    if (val) cleanSocial[key] = val;
  }
  const cleanTg = String(telegramUsername || '').trim().replace(/^@/, '').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 60);
  const tgFormatted = cleanTg ? `@${cleanTg}` : '';

  const ref = doc(db, 'developers', user.uid);
  const existing = await getDoc(ref);
  try {
    if (!existing.exists()) {
      const handleRef = doc(db, 'developer_handles', cleanId);
      const handleSnap = await getDoc(handleRef);
      if (handleSnap.exists() && handleSnap.data().uid !== user.uid) {
        throw new Error(`Developer ID "@${cleanId}" is already taken.`);
      }
      const invite = await getMyDeveloperInvite(user.email);
      if (invite && invite.developerId !== cleanId) {
        throw new Error(`Your invite reserves Developer ID "@${invite.developerId}".`);
      }

      const batch = writeBatch(db);
      const createPayload = {
        uid: user.uid,
        developerId: cleanId,
        displayName: String(displayName || invite?.displayName || user.displayName || cleanId).trim().slice(0, 60) || cleanId,
        bio: String(bio || '').trim().slice(0, 400),
        website: cleanOptionalUrl(website, 250),
        photoUrl: cleanOptionalUrl(user.photoURL || '', 500),
        avatarDataUrl: avatarDataUrl || '',
        socialLinks: cleanSocial,
        telegramUsername: tgFormatted,
        telegramLinked: false,
        followerCount: 0,
        verified: false,
        banned: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (coverDataUrl !== undefined) createPayload.coverDataUrl = coverDataUrl || '';
      batch.set(handleRef, {
        uid: user.uid,
        developerId: cleanId,
        createdAt: serverTimestamp(),
      });
      batch.set(ref, createPayload);
      if (invite?.id) {
        batch.update(doc(db, 'developer_invites', invite.id), {
          used: true,
          usedByUid: user.uid,
          usedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    } else {
      const updatePayload = {
        displayName: String(displayName || existing.data().displayName || cleanId).trim().slice(0, 60) || cleanId,
        bio: String(bio || '').trim().slice(0, 400),
        website: cleanOptionalUrl(website, 250),
        photoUrl: cleanOptionalUrl(user.photoURL || existing.data().photoUrl || '', 500),
        avatarDataUrl: avatarDataUrl !== undefined ? avatarDataUrl : (existing.data().avatarDataUrl || ''),
        socialLinks: cleanSocial,
        telegramUsername: tgFormatted,
        updatedAt: serverTimestamp(),
      };
      if (coverDataUrl !== undefined) updatePayload.coverDataUrl = coverDataUrl || '';
      await updateDoc(ref, updatePayload);
    }

    const privRef = doc(db, 'developers_private', user.uid);
    const privSnap = await getDoc(privRef);
    if (!privSnap.exists()) {
      await setDoc(privRef, {
        uid: user.uid,
        email: String(user.email || '').slice(0, 160),
        whatsapp: String(whatsapp || '').replace(/[^\d+]/g, '').slice(0, 32),
        telegramUsername: tgFormatted,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(privRef, {
        email: String(user.email || '').slice(0, 160),
        whatsapp: String(whatsapp || '').replace(/[^\d+]/g, '').slice(0, 32),
        telegramUsername: tgFormatted,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `developers/${user.uid}`, auth);
  }
}

export async function adminUpdateDeveloperFlags(uid, { verified, banned }) {
  const { db, auth } = await getFirebase();
  const ref = doc(db, 'developers', uid);
  const patch = { updatedAt: serverTimestamp() };
  if (typeof verified === 'boolean') patch.verified = verified;
  if (typeof banned === 'boolean') patch.banned = banned;
  try {
    await updateDoc(ref, patch);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `developers/${uid}`, auth);
  }
}

export async function computeSha256(file) {
  const buf = await file.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function uploadApkToWorker({
  workerBaseUrl,
  file,
  packageName,
  version,
  sha256 = '',
  maxRetries = 2,
  signal = null,
  onProgress,
  onRetry,
}) {
  const { auth } = await getFirebase();
  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in with Google first.');
  const base = cleanOptionalUrl(workerBaseUrl, 300).replace(/\/+$/, '');
  if (!base) throw new Error('Direct APK upload service is not enabled yet.');
  const MAX_TOTAL_BYTES = 520 * 1024 * 1024;
  const SINGLE_STREAM_LIMIT = 90 * 1024 * 1024;
  const CHUNK_BYTES = 45 * 1024 * 1024;
  if (file.size > MAX_TOTAL_BYTES) {
    throw new Error('APK is over 500 MB. Direct upload supports up to 500 MB — for bigger APKs, please paste a direct https:// APK URL.');
  }
  // Fast 4-byte ZIP/APK magic check before sending anything over mobile data
  try {
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    if (head.length < 4 || head[0] !== 0x50 || head[1] !== 0x4b || head[2] !== 0x03 || head[3] !== 0x04) {
      throw new Error('Selected file is not a valid Android APK.');
    }
  } catch (err) {
    if (err.message?.includes('not a valid Android APK')) throw err;
  }

  const xhrSend = async ({ url, body, headers, onXhrProgress }) => {
    if (signal?.aborted) {
      const e = new Error('Upload cancelled.');
      e.cancelled = true;
      throw e;
    }
    const idToken = await user.getIdToken(true).catch(() => user.getIdToken());
    return await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const onAbort = () => { try { xhr.abort(); } catch {} };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      const cleanup = () => { if (signal) signal.removeEventListener('abort', onAbort); };

      xhr.open('POST', url, true);
      xhr.timeout = 10 * 60 * 1000;
      xhr.setRequestHeader('Authorization', `Bearer ${idToken}`);
      for (const [k, v] of Object.entries(headers || {})) {
        if (v !== undefined && v !== null && v !== '') xhr.setRequestHeader(k, String(v));
      }
      if (onXhrProgress) xhr.upload.onprogress = onXhrProgress;
      xhr.onload = () => {
        cleanup();
        let data = {};
        try { data = JSON.parse(xhr.responseText || '{}'); } catch {}
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(data);
        } else {
          const err = new Error(data.error || `Upload failed (HTTP ${xhr.status}).`);
          err.status = xhr.status;
          err.retryable = xhr.status === 429 || xhr.status >= 500 || xhr.status === 408;
          reject(err);
        }
      };
      xhr.onerror = () => {
        cleanup();
        const err = new Error('Network error during APK upload.');
        err.retryable = true;
        reject(err);
      };
      xhr.ontimeout = () => {
        cleanup();
        const err = new Error('Upload timed out on slow connection.');
        err.retryable = true;
        reject(err);
      };
      xhr.onabort = () => {
        cleanup();
        const err = new Error('Upload cancelled.');
        err.cancelled = true;
        reject(err);
      };
      xhr.send(body);
    });
  };

  const withRetry = async (fn) => {
    let lastErr = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastErr = err;
        if (err.cancelled || signal?.aborted || !err.retryable || attempt >= maxRetries) {
          throw err;
        }
        const waitMs = (attempt + 1) * 3000;
        if (onRetry) onRetry(attempt + 2, maxRetries + 1, err);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
    throw lastErr || new Error('Upload failed.');
  };

  const cleanPkg = String(packageName).trim().toLowerCase();
  const cleanVer = String(version).trim();
  const validSha = sha256 && /^[a-f0-9]{64}$/i.test(sha256) ? sha256.toLowerCase() : '';
  const startAllMs = Date.now();

  // Fast single-stream upload for APKs <= 90 MB
  if (file.size <= SINGLE_STREAM_LIMIT) {
    return await withRetry(async () => {
      const startMs = Date.now();
      const data = await xhrSend({
        url: `${base}/upload-apk`,
        body: file,
        headers: {
          'Content-Type': 'application/vnd.android.package-archive',
          'X-Pkg': cleanPkg,
          'X-Version': cleanVer,
          'X-File-Size': String(file.size),
          'X-Sha256': validSha,
        },
        onXhrProgress: (ev) => {
          if (ev.lengthComputable && onProgress) {
            const pct = Math.min(99, Math.round((ev.loaded / ev.total) * 100));
            const elapsed = Math.max(0.2, (Date.now() - startMs) / 1000);
            const bps = ev.loaded / elapsed;
            const etaSec = bps > 0 ? Math.max(0, Math.round((ev.total - ev.loaded) / bps)) : 0;
            onProgress(pct, ev.loaded, ev.total, bps, etaSec);
          }
        },
      });
      if (!data.downloadUrl) throw new Error('Upload response missing download URL.');
      if (onProgress) onProgress(100, file.size, file.size, 0, 0);
      return data;
    });
  }

  // Seamless RESUMABLE chunked split-part upload for large APKs (90 MB to 500 MB+)
  const partCount = Math.ceil(file.size / CHUNK_BYTES);
  const resumeKey = `miniappstorebd_apk_resume_${cleanPkg}_${cleanVer}_${file.size}_${file.lastModified || 0}`;
  const saveSession = (sess) => { try { localStorage.setItem(resumeKey, JSON.stringify(sess)); } catch {} };
  const loadSession = () => { try { return JSON.parse(localStorage.getItem(resumeKey) || 'null'); } catch { return null; } };
  const clearSession = () => { try { localStorage.removeItem(resumeKey); } catch {} };

  let releaseId = 0;
  let releaseTag = '';
  let assetPrefix = '';
  const doneParts = new Set();

  const saved = loadSession();
  if (saved?.releaseId > 0 && saved.assetPrefix) {
    try {
      const idToken = await user.getIdToken().catch(() => '');
      const sr = await fetch(`${base}/upload-apk/status?pkg=${encodeURIComponent(cleanPkg)}&releaseId=${encodeURIComponent(String(saved.releaseId))}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (sr.ok) {
        const sd = await sr.json();
        if (sd?.exists && sd.assetPrefix) {
          releaseId = Number(sd.releaseId);
          releaseTag = sd.releaseTag || saved.releaseTag || '';
          assetPrefix = sd.assetPrefix;
          for (const p of sd.uploadedParts || []) {
            const expectedSize = Math.min(CHUNK_BYTES, file.size - p.index * CHUNK_BYTES);
            if (p.size === expectedSize) doneParts.add(Number(p.index));
          }
        } else {
          clearSession();
        }
      }
    } catch {}
  }

  if (!releaseId) {
    const initData = await withRetry(() => xhrSend({
      url: `${base}/upload-apk/init`,
      body: JSON.stringify({ packageName: cleanPkg, version: cleanVer, totalSize: file.size, partCount }),
      headers: { 'Content-Type': 'application/json' },
    }));
    releaseId = initData.releaseId;
    releaseTag = initData.releaseTag;
    assetPrefix = initData.assetPrefix;
    saveSession({ releaseId, releaseTag, assetPrefix, partCount, done: [] });
  }

  const cleanupDraft = async () => {
    clearSession();
    try {
      const idToken = await user.getIdToken().catch(() => '');
      await fetch(`${base}/upload-apk/abort`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ packageName: cleanPkg, releaseId, releaseTag }),
      });
    } catch {}
  };

  try {
    let completedBytes = 0;
    for (let i = 0; i < partCount; i++) {
      const start = i * CHUNK_BYTES;
      const end = Math.min(file.size, start + CHUNK_BYTES);
      const blob = file.slice(start, end);
      if (doneParts.has(i)) {
        completedBytes += blob.size;
        if (onProgress) {
          const pct = Math.min(98, Math.round((completedBytes / file.size) * 100));
          onProgress(pct, completedBytes, file.size, 0, 0, i + 1, partCount);
        }
        continue;
      }
      await withRetry(() => xhrSend({
        url: `${base}/upload-apk/chunk`,
        body: blob,
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Pkg': cleanPkg,
          'X-Release-Id': String(releaseId),
          'X-Part-Index': String(i),
          'X-Asset-Prefix': assetPrefix,
          'X-File-Size': String(blob.size),
        },
        onXhrProgress: (ev) => {
          if (ev.lengthComputable && onProgress) {
            const loadedTotal = completedBytes + ev.loaded;
            const pct = Math.min(98, Math.round((loadedTotal / file.size) * 100));
            const elapsed = Math.max(0.2, (Date.now() - startAllMs) / 1000);
            const bps = loadedTotal / elapsed;
            const etaSec = bps > 0 ? Math.max(0, Math.round((file.size - loadedTotal) / bps)) : 0;
            onProgress(pct, loadedTotal, file.size, bps, etaSec, i + 1, partCount);
          }
        },
      }));
      completedBytes += blob.size;
      doneParts.add(i);
      saveSession({ releaseId, releaseTag, assetPrefix, partCount, done: [...doneParts] });
    }

    const done = await withRetry(() => xhrSend({
      url: `${base}/upload-apk/complete`,
      body: JSON.stringify({ packageName: cleanPkg, releaseId, releaseTag, assetPrefix, partCount, sha256: validSha }),
      headers: { 'Content-Type': 'application/json' },
    }));
    if (!done.downloadUrl) throw new Error('Chunked upload completion missing download URL.');
    clearSession();
    if (onProgress) onProgress(100, file.size, file.size, 0, 0, partCount, partCount);
    return done;
  } catch (err) {
    // Only delete the draft release on explicit user cancel — keep completed chunks for resume on network errors!
    if (err?.cancelled || signal?.aborted) {
      await cleanupDraft();
    }
    throw err;
  }
}

export async function notifyWorker(workerBaseUrl, payload) {
  try {
    const base = cleanOptionalUrl(workerBaseUrl, 300).replace(/\/+$/, '');
    if (!base) return;
    const { auth } = await getFirebase();
    const user = auth.currentUser;
    if (!user) return;
    const idToken = await user.getIdToken();
    fetch(`${base}/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
      body: JSON.stringify(payload),
    }).catch(() => {});
  } catch {}
}

// ---- Telegram One-Time Safe Linking ----
export async function createTelegramLinkCode({ user, profile, expectedUsername = '' }) {
  const { db, auth } = await getFirebase();
  const code = `tg_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`.replace(/[^a-zA-Z0-9_]/g, '');
  const expiresAtMs = Date.now() + 15 * 60 * 1000;
  try {
    await setDoc(doc(db, 'telegram_links', code), {
      code,
      uid: user.uid,
      developerId: profile.developerId,
      expectedUsername: String(expectedUsername || '').trim().replace(/^@/, '').slice(0, 60),
      expiresAtMs,
      used: false,
      createdAt: serverTimestamp(),
    });
    return { code, expiresAtMs };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `telegram_links/${code}`, auth);
  }
}

// ---- Developer-Only Feedback ----
export async function submitFeedback({ user, profile, category = 'improvement', message }) {
  const { db, auth } = await getFirebase();
  if (!user) throw new Error('Please sign in first.');
  if (!profile) throw new Error('Please create your Developer Account first.');
  const cleanMsg = String(message || '').trim();
  if (cleanMsg.length < 5) throw new Error('Please write at least 5 characters.');
  const feedbackId = `fb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const validCat = ['bug', 'feature', 'improvement', 'other'].includes(category) ? category : 'improvement';
  try {
    await setDoc(doc(db, 'feedback', feedbackId), {
      feedbackId,
      ownerId: user.uid,
      developerId: profile.developerId,
      developerName: profile.displayName,
      category: validCat,
      message: cleanMsg.slice(0, 1500),
      adminReply: '',
      status: 'open',
      source: 'web',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return feedbackId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `feedback/${feedbackId}`, auth);
  }
}

export async function listMyFeedback(uid) {
  const { db } = await getFirebase();
  try {
    const snap = await getDocs(query(collection(db, 'feedback'), where('ownerId', '==', uid)));
    return snap.docs.map((d) => d.data()).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  } catch {
    return [];
  }
}

export async function listAllFeedbackAdmin() {
  const { db, auth } = await getFirebase();
  try {
    const snap = await getDocs(collection(db, 'feedback'));
    return snap.docs.map((d) => d.data()).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'feedback', auth);
  }
}

export async function updateFeedbackAdmin(fb, { status, adminReply }) {
  const { db, auth } = await getFirebase();
  try {
    await updateDoc(doc(db, 'feedback', fb.feedbackId), {
      status: ['open', 'planned', 'resolved'].includes(status) ? status : fb.status,
      adminReply: String(adminReply ?? fb.adminReply ?? '').trim().slice(0, 1000),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `feedback/${fb.feedbackId}`, auth);
  }
}

export async function deleteFeedback(feedbackId) {
  const { db, auth } = await getFirebase();
  try {
    await deleteDoc(doc(db, 'feedback', feedbackId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `feedback/${feedbackId}`, auth);
  }
}

// ---- 1-Tap Rollback (Admin Console) ----
export async function adminRollbackApp(app) {
  if (!app?.previousVersion || !app?.previousDownloadUrl) {
    throw new Error('No previous version available for rollback.');
  }
  const { db, auth } = await getFirebase();
  try {
    await updateDoc(doc(db, 'apps', app.packageName), {
      version: app.previousVersion,
      downloadUrl: app.previousDownloadUrl,
      releaseTag: app.previousReleaseTag || '',
      size: app.previousSize || app.size || '',
      sha256: app.previousSha256 || app.sha256 || '',
      previousVersion: '',
      previousDownloadUrl: '',
      previousReleaseTag: '',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `apps/${app.packageName}`, auth);
  }
}

// ---- Submissions ----
export async function createSubmission({
  user, profile, submissionType = 'new', packageName, title, shortDesc, fullDesc,
  category, version, minAndroid, size, sha256, downloadUrl, releaseTag = '', releaseId = 0, changelog,
  iconUrl, ogImageUrl, screenshotUrls, offline, noAds, mediaItems = [], storeConfig = null,
}) {
  const { db, auth } = await getFirebase();
  const pkg = String(packageName || '').trim().toLowerCase();
  if (!PKG_REGEX.test(pkg)) throw new Error('Invalid Android package name (e.g. com.author.app).');

  const banned = await isPackageBanned(pkg);
  if (banned) throw new Error('This package name is permanently banned from App Store.');

  if (submissionType === 'new') {
    const existingApp = await getAppDoc(pkg);
    if (existingApp && existingApp.ownerId && existingApp.ownerId !== user.uid) {
      throw new Error('This package name already belongs to another developer.');
    }
    if (existingApp && existingApp.ownerId === user.uid) {
      submissionType = 'update';
    }
  }

  const keywords = storeConfig?.blockedKeywords || [
    'gambling', 'betting', 'casino', '1xbet', 'melbet', 'mostbet', 'teen patti',
    'porn', 'xxx', 'hentai', 'nsfw', 'adult video', '18+', 'জুয়া', 'বেটিং', 'ক্যাসিনো', 'পর্ন',
  ];
  const matchedKw = detectBlockedKeyword([pkg, title, shortDesc, fullDesc, changelog, category], keywords);

  const minDelay = clampInt(storeConfig?.minDelayMin ?? 5, 1, 60, 5);
  const maxDelay = clampInt(storeConfig?.maxDelayMin ?? 7, Math.max(5, minDelay), 240, 7);
  const randomDelayMin = minDelay + Math.random() * (maxDelay - minDelay);
  const publishAfterMs = Math.round(Date.now() + randomDelayMin * 60 * 1000);

  const submissionId = `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    // P0: Always submit as 'pending' with empty flaggedReason & publishAfterMs: 0; server performs review checks.
    await setDoc(doc(db, 'submissions', submissionId), {
      submissionId,
      ownerId: user.uid,
      developerId: profile.developerId,
      developerName: profile.displayName,
      submissionType,
      packageName: pkg,
      title: String(title || '').trim().slice(0, 80),
      shortDesc: String(shortDesc || '').trim().slice(0, 160),
      fullDesc: String(fullDesc || '').trim().slice(0, 4000),
      category: String(category || 'Utilities').trim().slice(0, 40),
      version: String(version || '1.0.0').trim().slice(0, 32),
      minAndroid: String(minAndroid || 'Android 7.0+').trim().slice(0, 40),
      size: String(size || '').trim().slice(0, 32),
      sha256: String(sha256 || '').trim().slice(0, 128),
      downloadUrl: cleanOptionalUrl(downloadUrl, 600),
      releaseTag: String(releaseTag || '').trim().slice(0, 160),
      releaseId: Number.isInteger(releaseId) && releaseId >= 0 ? releaseId : 0,
      releaseDeleted: false,
      changelog: String(changelog || '').trim().slice(0, 1500),
      iconUrl: cleanOptionalUrl(iconUrl, 600),
      ogImageUrl: cleanOptionalUrl(ogImageUrl, 600),
      screenshotUrls: cleanStringList(screenshotUrls, 8, 600),
      offline: Boolean(offline),
      noAds: Boolean(noAds),
      hasPendingMedia: mediaItems.length > 0,
      mediaCount: mediaItems.length,
      status: 'pending',
      flaggedReason: '',
      adminNote: '',
      termsAccepted: true,
      publishAfterMs: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    for (let i = 0; i < mediaItems.length; i++) {
      const m = mediaItems[i];
      const mediaId = `${m.kind}_${i}`;
      await setDoc(doc(db, 'submissions', submissionId, 'media', mediaId), {
        submissionId,
        ownerId: user.uid,
        kind: m.kind,
        order: i,
        dataUrl: m.dataUrl,
        mimeType: 'image/jpeg',
        byteSize: Math.round(m.byteSize),
        createdAt: serverTimestamp(),
      });
    }
    return { submissionId, flagged: Boolean(matchedKw) };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `submissions/${submissionId}`, auth);
  }
}

export async function listMySubmissions(uid) {
  const { db, auth } = await getFirebase();
  try {
    const snap = await getDocs(query(collection(db, 'submissions'), where('ownerId', '==', uid)));
    return snap.docs.map((d) => d.data()).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'submissions', auth);
  }
}

export async function listAllSubmissions() {
  const { db, auth } = await getFirebase();
  try {
    const snap = await getDocs(collection(db, 'submissions'));
    return snap.docs.map((d) => d.data()).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'submissions', auth);
  }
}

export async function listSubmissionMedia(submissionId) {
  const { db, auth } = await getFirebase();
  try {
    const snap = await getDocs(collection(db, 'submissions', submissionId, 'media'));
    return snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `submissions/${submissionId}/media`, auth);
  }
}

export async function updateSubmissionStatus(submissionId, status, adminNote = '') {
  const { db, auth } = await getFirebase();
  try {
    await updateDoc(doc(db, 'submissions', submissionId), {
      status,
      adminNote: String(adminNote || '').slice(0, 600),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `submissions/${submissionId}`, auth);
  }
}

export async function adminApproveAndPublishSubmission(sub, adminNote = '') {
  const { db, auth } = await getFirebase();
  const pkg = sub.packageName.toLowerCase();
  try {
    const media = await listSubmissionMedia(sub.submissionId);
    for (const m of media) {
      await adminSaveAppMediaItem(pkg, m.id, {
        kind: m.kind,
        order: m.order ?? 0,
        dataUrl: m.dataUrl,
        byteSize: m.byteSize,
      });
    }
    const existing = await getAppDoc(pkg);
    // P0: Prevent app takeover — refuse approving an update owned by a different developer
    if (existing && existing.ownerId && sub.ownerId && existing.ownerId !== sub.ownerId) {
      throw new Error('Ownership mismatch: this package name already belongs to another developer.');
    }
    await adminSaveApp({
      packageName: pkg,
      ownerId: sub.ownerId,
      developerId: sub.developerId,
      developerName: sub.developerName,
      title: sub.title,
      shortDesc: sub.shortDesc,
      fullDesc: sub.fullDesc || '',
      category: sub.category || 'Utilities',
      tags: existing?.tags || [],
      version: sub.version,
      minAndroid: sub.minAndroid || 'Android 7.0+',
      size: sub.size || '',
      sha256: sub.sha256 || '',
      downloadUrl: sub.downloadUrl || '',
      releaseTag: sub.releaseTag || '',
      releaseId: Number.isInteger(sub.releaseId) ? sub.releaseId : 0,
      changelog: sub.changelog || '',
      iconUrl: sub.iconUrl || existing?.iconUrl || '',
      ogImageUrl: sub.ogImageUrl || existing?.ogImageUrl || '',
      screenshotUrls: Array.isArray(sub.screenshotUrls) ? sub.screenshotUrls : (existing?.screenshotUrls || []),
      offline: Boolean(sub.offline),
      noAds: Boolean(sub.noAds),
      editorsPick: existing?.editorsPick || false,
      status: 'published',
      downloadCount: existing?.downloadCount || 0,
      ratingAvg: existing?.ratingAvg || 0,
      ratingCount: existing?.ratingCount || 0,
    });
    await updateDoc(doc(db, 'submissions', sub.submissionId), {
      status: 'approved',
      adminNote: String(adminNote || 'Approved & published live').slice(0, 600),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `submissions/${sub.submissionId}`, auth);
  }
}

export async function deleteSubmission(submissionId) {
  const { db, auth } = await getFirebase();
  try {
    const snap = await getDocs(collection(db, 'submissions', submissionId, 'media'));
    for (const d of snap.docs) {
      await deleteDoc(doc(db, 'submissions', submissionId, 'media', d.id));
    }
    await deleteDoc(doc(db, 'submissions', submissionId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `submissions/${submissionId}`, auth);
  }
}

// ---- 100%-Completed Download Counter ----
export async function getCompletedDownloadCount(pkg) {
  const cleanPkg = String(pkg || '').trim().toLowerCase();
  if (!PKG_REGEX.test(cleanPkg)) return 0;
  const { db } = await getFirebase();
  try {
    const q = query(collection(db, 'download_events'), where('packageName', '==', cleanPkg));
    const snap = await getCountFromServer(q);
    return snap.data().count || 0;
  } catch {
    return 0;
  }
}

export async function recordCompletedDownload(pkg, version = '1.0.0') {
  const cleanPkg = String(pkg || '').trim().toLowerCase();
  if (!PKG_REGEX.test(cleanPkg)) return false;
  const { db } = await getFirebase();
  const deviceId = getDeviceId();
  const eventId = `${cleanPkg}__${deviceId}`;
  try {
    const ref = doc(db, 'download_events', eventId);
    const existing = await getDoc(ref);
    if (existing.exists()) return true;
    await setDoc(ref, {
      packageName: cleanPkg,
      deviceId,
      version: String(version || '1.0.0').slice(0, 32),
      completed: true,
      createdAt: serverTimestamp(),
    });
    return true;
  } catch {
    return false;
  }
}

export async function downloadApkWithTracking({ url, filename, packageName, version, onProgress, skipClientCount = false, nativeOnly = false }) {
  const triggerNative = () => {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || `${packageName}.apk`;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  if (nativeOnly) {
    triggerNative();
    return { mode: 'native', counted: false, bytes: 0 };
  }
  try {
    const res = await fetch(url, { mode: 'cors' });
    if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`);
    const total = Number(res.headers.get('content-length') || 0);
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      if (onProgress) onProgress({ received, total, pct: total ? Math.min(100, Math.round((received / total) * 100)) : null });
    }
    if (received <= 0) throw new Error('Empty APK file received (0 bytes).');
    if (total > 0 && received < total) throw new Error('Download incomplete');
    const blob = new Blob(chunks, { type: 'application/vnd.android.package-archive' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename || `${packageName}.apk`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    const counted = skipClientCount ? true : await recordCompletedDownload(packageName, version);
    return { mode: 'tracked', counted, bytes: received };
  } catch (err) {
    if (String(err?.message || '').includes('0 bytes') || String(err?.message || '').includes('HTTP 5')) {
      return { mode: 'error', error: err.message, counted: false, bytes: 0 };
    }
    triggerNative();
    return { mode: 'fallback', counted: false, bytes: 0 };
  }
}

// ---- Reviews, Developer Replies & Atomic Helpful Votes ----
export async function listReviews(pkg) {
  const { db } = await getFirebase();
  const cleanPkg = String(pkg || '').trim().toLowerCase();
  if (!PKG_REGEX.test(cleanPkg)) return [];
  try {
    const snap = await getDocs(query(collection(db, 'reviews'), where('packageName', '==', cleanPkg)));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => {
      const ta = a.updatedAt?.seconds || a.createdAt?.seconds || 0;
      const tb = b.updatedAt?.seconds || b.createdAt?.seconds || 0;
      return tb - ta;
    });
  } catch {
    return [];
  }
}

export async function listReviewsForPackages(pkgs = []) {
  const unique = [...new Set((pkgs || []).map((p) => String(p || '').trim().toLowerCase()).filter((p) => PKG_REGEX.test(p)))];
  if (!unique.length) return [];
  const lists = await Promise.all(unique.map((pkg) => listReviews(pkg).catch(() => [])));
  return lists.flat().sort((a, b) => {
    const ta = a.updatedAt?.seconds || a.createdAt?.seconds || 0;
    const tb = b.updatedAt?.seconds || b.createdAt?.seconds || 0;
    return tb - ta;
  });
}

export async function listAllReviewsAdmin() {
  const { db, auth } = await getFirebase();
  try {
    const snap = await getDocs(collection(db, 'reviews'));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.updatedAt?.seconds || 0) - (a.updatedAt?.seconds || 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'reviews', auth);
  }
}

export async function saveReview({ packageName, user, rating, comment }) {
  const { db, auth } = await getFirebase();
  const cleanPkg = String(packageName).trim().toLowerCase();
  const reviewId = `${cleanPkg}__${user.uid}`;
  const ref = doc(db, 'reviews', reviewId);
  const existing = await getDoc(ref);
  try {
    if (existing.exists()) {
      await updateDoc(ref, {
        userName: String(user.displayName || 'User').slice(0, 80),
        userPhoto: cleanOptionalUrl(user.photoURL || '', 500),
        rating: clampInt(rating, 1, 5, 5),
        comment: String(comment || '').trim().slice(0, 1000),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        packageName: cleanPkg,
        userId: user.uid,
        userName: String(user.displayName || 'User').slice(0, 80),
        userPhoto: cleanOptionalUrl(user.photoURL || '', 500),
        rating: clampInt(rating, 1, 5, 5),
        comment: String(comment || '').trim().slice(0, 1000),
        developerReply: '',
        helpfulCount: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `reviews/${reviewId}`, auth);
  }
}

export async function replyToReview(reviewId, replyText) {
  const { db, auth } = await getFirebase();
  try {
    await updateDoc(doc(db, 'reviews', reviewId), {
      developerReply: String(replyText || '').trim().slice(0, 600),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `reviews/${reviewId}`, auth);
  }
}

export async function voteReviewHelpful(reviewId, user) {
  const { db, auth } = await getFirebase();
  const voteId = `${reviewId}__${user.uid}`;
  const voteRef = doc(db, 'review_votes', voteId);
  const reviewRef = doc(db, 'reviews', reviewId);
  try {
    const existing = await getDoc(voteRef);
    if (existing.exists()) return false;
    const batch = writeBatch(db);
    batch.set(voteRef, { reviewId, userId: user.uid, createdAt: serverTimestamp() });
    batch.update(reviewRef, { helpfulCount: increment(1), updatedAt: serverTimestamp() });
    await batch.commit();
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `review_votes/${voteId}`, auth);
  }
}

export async function deleteReview(reviewId) {
  const { db, auth } = await getFirebase();
  try {
    await deleteDoc(doc(db, 'reviews', reviewId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `reviews/${reviewId}`, auth);
  }
}

// ---- Abuse / Violation Reports ----
export async function submitReport({ packageName, reason, details }) {
  const { db } = await getFirebase();
  const cleanPkg = String(packageName || '').trim().toLowerCase();
  if (!PKG_REGEX.test(cleanPkg)) throw new Error('Invalid package name.');
  const reportId = `rep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  await setDoc(doc(db, 'reports', reportId), {
    packageName: cleanPkg,
    reason: String(reason || 'broken').slice(0, 60),
    details: String(details || '').trim().slice(0, 600),
    status: 'open',
    createdAt: serverTimestamp(),
  });
  return reportId;
}

export async function listReportsAdmin() {
  const { db, auth } = await getFirebase();
  try {
    const snap = await getDocs(collection(db, 'reports'));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'reports', auth);
  }
}

export async function updateReportStatus(reportId, status) {
  const { db, auth } = await getFirebase();
  try {
    await updateDoc(doc(db, 'reports', reportId), { status: status === 'resolved' ? 'resolved' : 'open' });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `reports/${reportId}`, auth);
  }
}

export async function deleteReport(reportId) {
  const { db, auth } = await getFirebase();
  try {
    await deleteDoc(doc(db, 'reports', reportId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `reports/${reportId}`, auth);
  }
}

// ---- Version History, Developer Analytics & Follow ----
export async function listAppVersions(pkg) {
  const cleanPkg = String(pkg || '').trim().toLowerCase();
  if (!PKG_REGEX.test(cleanPkg)) return [];
  const { db } = await getFirebase();
  try {
    const snap = await getDocs(collection(db, 'apps', cleanPkg, 'versions'));
    const toMs = (t) => (t?.seconds ? t.seconds * 1000 : (typeof t === 'number' ? t : Date.parse(String(t || '')) || 0));
    return snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => toMs(b.publishedAt || b.createdAt) - toMs(a.publishedAt || a.createdAt));
  } catch {
    return [];
  }
}

export async function fetchDevAnalytics(workerBaseUrl) {
  const base = cleanOptionalUrl(workerBaseUrl, 300).replace(/\/+$/, '');
  if (!base) return null;
  const { auth } = await getFirebase();
  const user = auth.currentUser;
  if (!user) return null;
  const token = await user.getIdToken();
  const res = await fetch(`${base}/stats/dev`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  return res.json();
}

export async function isFollowingDeveloper(devUid, followerUid) {
  if (!devUid || !followerUid) return false;
  const { db } = await getFirebase();
  try {
    const snap = await getDoc(doc(db, 'developers', devUid, 'followers', followerUid));
    return snap.exists();
  } catch {
    return false;
  }
}

export async function toggleFollowDeveloper({ devUid, followerUid, follow }) {
  const { db, auth } = await getFirebase();
  if (!devUid || !followerUid) throw new Error('Sign in required.');
  const followRef = doc(db, 'developers', devUid, 'followers', followerUid);
  const devRef = doc(db, 'developers', devUid);
  const batch = writeBatch(db);
  try {
    if (follow) {
      batch.set(followRef, { followerUid, devUid, createdAt: serverTimestamp() });
      batch.update(devRef, { followerCount: increment(1), updatedAt: serverTimestamp() });
    } else {
      batch.delete(followRef);
      batch.update(devRef, { followerCount: increment(-1), updatedAt: serverTimestamp() });
    }
    await batch.commit();
    return Boolean(follow);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `developers/${devUid}/followers/${followerUid}`, auth);
  }
}

// ---- Helpers ----
function cleanOptionalUrl(val, maxLen) {
  const s = String(val || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) return '';
  return s.slice(0, maxLen);
}

function cleanStringList(input, maxCount, maxLen) {
  const arr = Array.isArray(input)
    ? input
    : String(input || '').split(/[\n,]+/);
  return arr
    .map((x) => String(x || '').trim())
    .filter(Boolean)
    .slice(0, maxCount)
    .map((x) => x.slice(0, maxLen));
}

function clampInt(val, min, max, fallback) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}
