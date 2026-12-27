#!/usr/bin/env node
// Pure GitHub Actions Auto-Approve, APK Release Mirroring, Rejection Cleanup & Static OG Sync.
// ZERO Cloudflare Worker & ZERO temporary storage needed!
// Uses built-in GITHUB_TOKEN + secret FIREBASE_SERVICE_ACCOUNT_JSON.
// 1. Auto-approves clean 'pending' submissions after publishAfterMs (5-7 min).
// 2. Mirrors external APK URLs directly into muhammedomor-studio/appstore GitHub Releases (≤100 MB, https only).
// 3. Automatically DELETES GitHub Releases + tags for any REJECTED submission (or banned package).
// 4. Exports published apps & developer profiles to static data/apps.json & data/developers.json.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const REPO = process.env.GITHUB_REPOSITORY || 'muhammedomor-studio/appstore';
const GH_TOKEN = process.env.GITHUB_TOKEN || '';
const MAX_APK_BYTES = 100 * 1024 * 1024;
const DEFAULT_BLOCKED_KEYWORDS = [
  'gambling', 'betting', 'casino', '1xbet', 'melbet', 'mostbet', 'teen patti',
  'poker', 'slot machine', 'porn', 'xxx', 'hentai', 'nsfw', 'sex chat', 'adult video', '18+',
  'জুয়া', 'বেটিং', 'ক্যাসিনো', 'পর্ন', 'অ্যাডাল্ট',
];

function detectBlockedKeyword(fields, blockedKeywords = DEFAULT_BLOCKED_KEYWORDS) {
  const haystack = fields.map((f) => String(f || '').toLowerCase()).join(' ');
  const list = Array.isArray(blockedKeywords) && blockedKeywords.length ? blockedKeywords : DEFAULT_BLOCKED_KEYWORDS;
  for (const raw of list) {
    const kw = String(raw || '').trim().toLowerCase();
    if (kw.length >= 2 && haystack.includes(kw)) return kw;
  }
  return null;
}

function toIsoDate(val, fallback = '') {
  if (!val) return fallback;
  if (typeof val?.toDate === 'function') return val.toDate().toISOString();
  if (typeof val === 'string') return val;
  if (typeof val === 'number' && Number.isFinite(val)) return new Date(val).toISOString();
  return fallback;
}

function isSafeExternalHttpsUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h.endsWith('.local') || /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return false;
    return true;
  } catch {
    return false;
  }
}

async function ghApi(endpoint, method = 'GET', body = null) {
  if (!GH_TOKEN) return null;
  const res = await fetch(`https://api.github.com/repos/${REPO}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${GH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'MiniAppStoreBD-Sync',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (res.status === 204 || res.status === 404) return { ok: res.ok, status: res.status };
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

async function mirrorApkToRelease({ pkg, version, sourceUrl, title }) {
  if (!GH_TOKEN || !sourceUrl) return null;
  if (sourceUrl.includes(`github.com/${REPO}/releases/download/`)) return null;
  if (!isSafeExternalHttpsUrl(sourceUrl)) return null;

  const tag = `${pkg}-v${version}`;
  const assetName = `${pkg}-v${version}.apk`;

  const dlRes = await fetch(sourceUrl, { redirect: 'follow' });
  if (!dlRes.ok) {
    console.log(`Could not fetch APK for ${pkg} (${dlRes.status})`);
    return null;
  }
  const len = Number(dlRes.headers.get('content-length') || 0);
  if (len > MAX_APK_BYTES) {
    console.log(`Skipping mirror for ${pkg}: exceeds 100 MB`);
    return null;
  }
  const buf = Buffer.from(await dlRes.arrayBuffer());
  if (buf.byteLength === 0 || buf.byteLength > MAX_APK_BYTES) return null;

  // Create release (published only because we call this on approval!)
  let rel = null;
  const existing = await ghApi(`/releases/tags/${encodeURIComponent(tag)}`);
  if (existing?.ok && existing.data?.id) {
    rel = existing.data;
  } else {
    const created = await ghApi('/releases', 'POST', {
      tag_name: tag,
      name: `${title || pkg} v${version}`,
      body: `App Store release for ${pkg} v${version}`,
      draft: false,
      prerelease: false,
    });
    if (!created?.ok || !created.data?.upload_url) return null;
    rel = created.data;
  }

  const uploadUrl = rel.upload_url.replace('{?name,label}', `?name=${encodeURIComponent(assetName)}`);
  const upRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${GH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': String(buf.byteLength),
    },
    body: buf,
  });
  if (!upRes.ok) {
    console.log(`Release asset upload failed for ${pkg}: HTTP ${upRes.status}`);
    return null;
  }
  const asset = await upRes.json().catch(() => ({}));
  const downloadUrl = asset.browser_download_url || `https://github.com/${REPO}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`;
  const size = `${(buf.byteLength / (1024 * 1024)).toFixed(2)} MB`;
  console.log(`Mirrored APK to release ${tag} (${size})`);
  return { downloadUrl, releaseTag: tag, releaseId: rel.id, size };
}

async function verifyReleaseForSub(db, releaseId, releaseTag, pkg, ownerId = '') {
  if (releaseId > 0) {
    const snap = await db.doc(`upload_releases/${releaseId}`).get().catch(() => null);
    if (snap?.exists) {
      const rec = snap.data();
      if (pkg && rec.packageName && rec.packageName !== pkg) return false;
      if (ownerId && rec.ownerId && rec.ownerId !== ownerId) return false;
      return true;
    }
  }
  if (releaseTag && pkg) {
    return String(releaseTag).toLowerCase().startsWith(`${pkg}-`);
  }
  return false;
}

async function publishDraftRelease(db, releaseId, releaseTag, pkg, ownerId = '') {
  if (!GH_TOKEN) return;
  const allowed = await verifyReleaseForSub(db, releaseId, releaseTag, pkg, ownerId);
  if (!allowed) {
    console.log(`Skipped publishing unverified release ${releaseTag || releaseId} for ${pkg}.`);
    return;
  }
  let id = releaseId || null;
  if (!id && releaseTag) {
    const list = await ghApi('/releases?per_page=100');
    const found = Array.isArray(list?.data) ? list.data.find((r) => r.tag_name === releaseTag) : null;
    id = found?.id || null;
  }
  if (!id) return;
  await ghApi(`/releases/${id}`, 'PATCH', { draft: false, prerelease: false });
  if (releaseId > 0) {
    await db.doc(`upload_releases/${releaseId}`).update({ draft: false }).catch(() => {});
  }
  console.log(`Published release ${releaseTag || id}.`);
}

async function deleteReleaseAndTag(db, releaseId, releaseTag, pkg = '', ownerId = '') {
  if (!GH_TOKEN) return false;
  const allowed = await verifyReleaseForSub(db, releaseId, releaseTag, pkg, ownerId);
  if (!allowed) {
    console.log(`Skipped deleting unverified release ${releaseTag || releaseId} for ${pkg}.`);
    return false;
  }
  let id = releaseId || null;
  if (!id && releaseTag) {
    const list = await ghApi('/releases?per_page=100');
    const found = Array.isArray(list?.data) ? list.data.find((r) => r.tag_name === releaseTag) : null;
    id = found?.id || null;
  }
  let removed = false;
  if (id) {
    const delRel = await ghApi(`/releases/${id}`, 'DELETE');
    if (delRel?.ok || delRel?.status === 404) removed = true;
    await db.doc(`upload_releases/${id}`).delete().catch(() => {});
  }
  if (releaseTag) {
    await ghApi(`/git/refs/tags/${encodeURIComponent(releaseTag)}`, 'DELETE');
    removed = true;
  }
  if (removed) console.log(`Deleted rejected release ${releaseTag || id}.`);
  return removed;
}

async function main() {
  const saRaw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!saRaw || !saRaw.trim()) {
    console.log('Notice: FIREBASE_SERVICE_ACCOUNT_JSON secret not configured yet. Skipping Firestore sync.');
    return;
  }

  let firebaseAdmin;
  try {
    firebaseAdmin = await import('firebase-admin');
  } catch {
    console.log('firebase-admin not installed. Run npm install --no-save firebase-admin in workflow.');
    return;
  }

  const cfgPath = path.join(ROOT, 'data', 'firebase-config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const serviceAccount = JSON.parse(saRaw);

  const app = firebaseAdmin.initializeApp({
    credential: firebaseAdmin.cert(serviceAccount),
    projectId: cfg.projectId,
  });
  const db = firebaseAdmin.firestore(app);
  if (cfg.firestoreDatabaseId && cfg.firestoreDatabaseId !== '(default)') {
    db.settings({ databaseId: cfg.firestoreDatabaseId });
  }

  const now = Date.now();
  const cfgSnap = await db.doc('store_config/main').get();
  const storeCfg = cfgSnap.exists ? cfgSnap.data() : {};
  const autoApprove = storeCfg.autoApproveEnabled === true;
  const minDelayMs = Math.max(1, Number(storeCfg.minDelayMin || 5)) * 60 * 1000;
  const blockedKeywords = Array.isArray(storeCfg.blockedKeywords) && storeCfg.blockedKeywords.length
    ? storeCfg.blockedKeywords
    : DEFAULT_BLOCKED_KEYWORDS;

  // 1) Auto-approve clean pending submissions ONLY when explicitly enabled by Admin
  let approvedCount = 0;
  if (autoApprove) {
    const subsSnap = await db.collection('submissions').where('status', '==', 'pending').get();
    for (const docSnap of subsSnap.docs) {
      const sub = docSnap.data();
      const createdMs = sub.createdAt?.toMillis ? sub.createdAt.toMillis() : Date.parse(String(sub.createdAt || ''));
      if (!Number.isFinite(createdMs) || createdMs <= 0 || (now - createdMs) < minDelayMs) continue;
      const pkg = String(sub.packageName || '').toLowerCase();
      if (!pkg) continue;

      const bannedSnap = await db.doc(`banned_packages/${pkg}`).get();
      if (bannedSnap.exists) {
        if (sub.releaseId || sub.releaseTag) await deleteReleaseAndTag(db, sub.releaseId, sub.releaseTag, pkg, sub.ownerId || '');
        await docSnap.ref.update({
          status: 'rejected',
          releaseDeleted: true,
          adminNote: 'Package is banned',
          updatedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp(),
        });
        continue;
      }

      // Server-side keyword re-check (never trust client status/flaggedReason)
      const matchedKw = detectBlockedKeyword([pkg, sub.title, sub.shortDesc, sub.fullDesc, sub.changelog, sub.category], blockedKeywords);
      if (matchedKw) {
        await docSnap.ref.update({
          status: 'flagged',
          flaggedReason: `Auto-flagged keyword: "${matchedKw}"`,
          updatedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp(),
        });
        continue;
      }

      // P0: Prevent app takeover — refuse update if existing ownerId differs!
      const existingSnap = await db.doc(`apps/${pkg}`).get();
      const existing = existingSnap.exists ? existingSnap.data() : null;
      if (existing && existing.ownerId && sub.ownerId && existing.ownerId !== sub.ownerId) {
        if (sub.releaseId || sub.releaseTag) await deleteReleaseAndTag(db, sub.releaseId, sub.releaseTag, pkg, sub.ownerId || '');
        await docSnap.ref.update({
          status: 'rejected',
          releaseDeleted: true,
          flaggedReason: 'Ownership mismatch: package belongs to another developer',
          adminNote: 'Rejected: package ownership mismatch',
          updatedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp(),
        });
        continue;
      }

      let downloadUrl = sub.downloadUrl || '';
      let releaseTag = sub.releaseTag || '';
      let releaseId = Number.isInteger(sub.releaseId) ? sub.releaseId : 0;
      let size = sub.size || '';

      if (releaseId || releaseTag) {
        await publishDraftRelease(db, releaseId, releaseTag, pkg, sub.ownerId || '');
      } else if (downloadUrl) {
        const mirrored = await mirrorApkToRelease({ pkg, version: sub.version, sourceUrl: downloadUrl, title: sub.title }).catch(() => null);
        if (mirrored) {
          downloadUrl = mirrored.downloadUrl;
          releaseTag = mirrored.releaseTag;
          releaseId = mirrored.releaseId;
          size = size || mirrored.size;
        }
      }

      const mediaSnap = await db.collection(`submissions/${docSnap.id}/media`).get();
      for (const mDoc of mediaSnap.docs) {
        const m = mDoc.data();
        await db.doc(`apps/${pkg}/media/${mDoc.id}`).set({
          packageName: pkg,
          kind: m.kind,
          order: m.order ?? 0,
          dataUrl: m.dataUrl,
          mimeType: 'image/jpeg',
          byteSize: m.byteSize,
          createdAt: firebaseAdmin.firestore.FieldValue.serverTimestamp(),
        });
      }

      const baseExisting = existing || {};
      await db.doc(`apps/${pkg}`).set({
        packageName: pkg,
        ownerId: sub.ownerId || '',
        developerId: sub.developerId || '',
        developerName: sub.developerName || 'MiniAppStoreBD',
        title: sub.title,
        shortDesc: sub.shortDesc,
        fullDesc: sub.fullDesc || '',
        category: sub.category || 'Utilities',
        tags: baseExisting.tags || [],
        version: sub.version,
        minAndroid: sub.minAndroid || 'Android 7.0+',
        size,
        sha256: sub.sha256 || '',
        downloadUrl,
        releaseTag,
        releaseId,
        changelog: sub.changelog || '',
        iconUrl: sub.iconUrl || baseExisting.iconUrl || '',
        ogImageUrl: sub.ogImageUrl || baseExisting.ogImageUrl || '',
        screenshotUrls: Array.isArray(sub.screenshotUrls) ? sub.screenshotUrls : (baseExisting.screenshotUrls || []),
        offline: Boolean(sub.offline),
        noAds: Boolean(sub.noAds),
        editorsPick: Boolean(baseExisting.editorsPick),
        status: 'published',
        downloadCount: baseExisting.downloadCount || 0,
        ratingAvg: baseExisting.ratingAvg || 0,
        ratingCount: baseExisting.ratingCount || 0,
        publishedAt: baseExisting.publishedAt || baseExisting.createdAt || firebaseAdmin.firestore.FieldValue.serverTimestamp(),
        createdAt: baseExisting.createdAt || firebaseAdmin.firestore.FieldValue.serverTimestamp(),
        updatedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp(),
      });

      await docSnap.ref.update({
        status: 'approved',
        downloadUrl,
        releaseTag,
        releaseId,
        adminNote: 'Approved',
        updatedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp(),
      });
      approvedCount++;
    }
  }

  // 2) Automatically mirror manually Admin-approved apps (if not already in Releases) & publish drafts
  const approvedSubsSnap = await db.collection('submissions').where('status', '==', 'approved').get();
  for (const docSnap of approvedSubsSnap.docs) {
    const sub = docSnap.data();
    const pkg = String(sub.packageName || '').toLowerCase();
    if (sub.releaseId || sub.releaseTag) {
      await publishDraftRelease(db, sub.releaseId, sub.releaseTag, pkg, sub.ownerId || '');
    } else if (sub.downloadUrl && pkg) {
      const mirrored = await mirrorApkToRelease({ pkg, version: sub.version, sourceUrl: sub.downloadUrl, title: sub.title }).catch(() => null);
      if (mirrored) {
        await docSnap.ref.update({
          downloadUrl: mirrored.downloadUrl,
          releaseTag: mirrored.releaseTag,
          releaseId: mirrored.releaseId,
          updatedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp(),
        });
        await db.doc(`apps/${pkg}`).update({
          downloadUrl: mirrored.downloadUrl,
          releaseTag: mirrored.releaseTag,
          releaseId: mirrored.releaseId,
          size: sub.size || mirrored.size,
          updatedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp(),
        }).catch(() => {});
      }
    }
  }

  // 3) Automatically DELETE GitHub Releases + tags for REJECTED submissions!
  let deletedCount = 0;
  const rejectedSnap = await db.collection('submissions').where('status', '==', 'rejected').get();
  for (const docSnap of rejectedSnap.docs) {
    const sub = docSnap.data();
    if (sub.releaseDeleted) continue;
    if (!sub.releaseId && !sub.releaseTag) continue;
    const removed = await deleteReleaseAndTag(db, sub.releaseId, sub.releaseTag, String(sub.packageName || '').toLowerCase(), sub.ownerId || '');
    if (removed) {
      await docSnap.ref.update({
        releaseDeleted: true,
        updatedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp(),
      });
      deletedCount++;
    }
  }

  // 4) Export published apps using the canonical public schema (matches sync-live-seo.mjs)
  // Also auto-backfill missing publishedAt once so latest-3 Featured ordering is exact.
  const appsSnap = await db.collection('apps').where('status', '==', 'published').get();
  const apps = [];
  let backfilledApps = 0;
  for (const d of appsSnap.docs) {
    const data = d.data();
    if (!data.publishedAt) {
      const fallbackTs = data.createdAt || data.updatedAt || firebaseAdmin.firestore.FieldValue.serverTimestamp();
      try {
        await d.ref.update({ publishedAt: fallbackTs });
        backfilledApps++;
      } catch {}
    }
    let dlCount = Number(data.downloadCount || 0);
    try {
      const cntSnap = await db.collection('download_events').where('packageName', '==', d.id).count().get();
      dlCount = Math.max(dlCount, cntSnap.data().count || 0);
    } catch {}
    const updatedAt = toIsoDate(data.updatedAt, new Date().toISOString());
    const publishedAt = toIsoDate(data.publishedAt, toIsoDate(data.createdAt, updatedAt));
    apps.push({
      packageName: d.id,
      developerId: String(data.developerId || '').toLowerCase(),
      developerName: String(data.developerName || 'MiniAppStoreBD'),
      title: String(data.title || ''),
      shortDesc: String(data.shortDesc || ''),
      fullDesc: String(data.fullDesc || '').slice(0, 1200),
      category: String(data.category || 'Utilities'),
      tags: Array.isArray(data.tags) ? data.tags : [],
      version: String(data.version || '1.0.0'),
      minAndroid: String(data.minAndroid || 'Android 7.0+'),
      size: String(data.size || ''),
      sha256: String(data.sha256 || ''),
      downloadUrl: /^https?:\/\//i.test(String(data.downloadUrl || '')) ? String(data.downloadUrl) : '',
      changelog: String(data.changelog || ''),
      iconUrl: /^https?:\/\//i.test(String(data.iconUrl || '')) ? String(data.iconUrl) : '',
      ogImageUrl: /^https?:\/\//i.test(String(data.ogImageUrl || '')) ? String(data.ogImageUrl) : '',
      screenshotUrls: Array.isArray(data.screenshotUrls) ? data.screenshotUrls.filter((u) => /^https?:\/\//i.test(String(u || ''))) : [],
      offline: Boolean(data.offline),
      noAds: Boolean(data.noAds),
      editorsPick: Boolean(data.editorsPick),
      status: 'published',
      hasOgImage: Boolean(data.hasOgImage !== false),
      downloadCount: dlCount,
      ratingAvg: Number(data.ratingAvg || 0),
      ratingCount: Number(data.ratingCount || 0),
      publishedAt,
      updatedAt,
    });
  }

  // 5) Export STRICTLY public developer profiles (NO email, NO WhatsApp, NO private fields)
  // Also auto-backfill missing developer_handles/{developerId} lock docs once for pre-existing accounts.
  const devsSnap = await db.collection('developers').get();
  let backfilledHandles = 0;
  for (const dDoc of devsSnap.docs) {
    const dev = dDoc.data();
    const devId = String(dev?.developerId || '').trim().toLowerCase();
    const uid = String(dev?.uid || dDoc.id || '').trim();
    if (!devId || !uid || !/^[a-z0-9][a-z0-9_-]{2,39}$/.test(devId)) continue;
    const handleRef = db.doc(`developer_handles/${devId}`);
    try {
      const hSnap = await handleRef.get();
      if (!hSnap.exists) {
        await handleRef.set({
          uid,
          developerId: devId,
          createdAt: dev.createdAt || firebaseAdmin.firestore.FieldValue.serverTimestamp(),
        });
        backfilledHandles++;
      }
    } catch {}
  }

  const developers = devsSnap.docs
    .map((d) => d.data())
    .filter((d) => d && !d.banned && d.developerId)
    .map((d) => {
      const links = (d.socialLinks && typeof d.socialLinks === 'object') ? d.socialLinks : {};
      return {
        developerId: String(d.developerId || '').trim().toLowerCase(),
        displayName: String(d.displayName || d.developerId || '').trim(),
        bio: String(d.bio || '').slice(0, 260),
        website: /^https?:\/\//i.test(String(d.website || '')) ? String(d.website) : '',
        photoUrl: /^https?:\/\//i.test(String(d.photoUrl || '')) ? String(d.photoUrl) : '',
        hasAvatar: Boolean(d.avatarDataUrl || /^https:\/\//i.test(String(d.photoUrl || ''))),
        hasCover: Boolean(d.coverDataUrl),
        socialLinks: {
          github: String(links.github || ''),
          youtube: String(links.youtube || ''),
          facebook: String(links.facebook || ''),
          x: String(links.x || ''),
          telegram: String(links.telegram || ''),
          instagram: String(links.instagram || ''),
          linkedin: String(links.linkedin || ''),
        },
        verified: Boolean(d.verified),
        updatedAt: toIsoDate(d.updatedAt, ''),
      };
    });

  fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'data', 'apps.json'), JSON.stringify(apps, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(ROOT, 'data', 'developers.json'), JSON.stringify(developers, null, 2) + '\n', 'utf8');

  console.log(`Synced: approved ${approvedCount}, deleted ${deletedCount} rejected release(s), backfilled ${backfilledApps} app(s) & ${backfilledHandles} handle(s), exported ${apps.length} app(s) & ${developers.length} dev(s).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
