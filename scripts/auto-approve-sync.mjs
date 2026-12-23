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

async function publishDraftRelease(releaseId, releaseTag) {
  if (!GH_TOKEN) return;
  let id = releaseId || null;
  if (!id && releaseTag) {
    const list = await ghApi('/releases?per_page=100');
    const found = Array.isArray(list?.data) ? list.data.find((r) => r.tag_name === releaseTag) : null;
    id = found?.id || null;
  }
  if (!id) return;
  await ghApi(`/releases/${id}`, 'PATCH', { draft: false, prerelease: false });
  console.log(`Published release ${releaseTag || id}.`);
}

async function deleteReleaseAndTag(releaseId, releaseTag) {
  if (!GH_TOKEN) return false;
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
  const autoApprove = storeCfg.autoApproveEnabled !== false;

  // 1) Auto-approve clean pending submissions past publishAfterMs (5-7 min) & mirror APK to GitHub Releases
  let approvedCount = 0;
  if (autoApprove) {
    const subsSnap = await db.collection('submissions').where('status', '==', 'pending').get();
    for (const docSnap of subsSnap.docs) {
      const sub = docSnap.data();
      if (!sub.publishAfterMs || sub.publishAfterMs > now) continue;
      const pkg = String(sub.packageName || '').toLowerCase();
      if (!pkg) continue;

      const bannedSnap = await db.doc(`banned_packages/${pkg}`).get();
      if (bannedSnap.exists) {
        if (sub.releaseId || sub.releaseTag) await deleteReleaseAndTag(sub.releaseId, sub.releaseTag);
        await docSnap.ref.update({
          status: 'rejected',
          releaseDeleted: true,
          adminNote: 'Package is banned',
          updatedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp(),
        });
        continue;
      }

      let downloadUrl = sub.downloadUrl || '';
      let releaseTag = sub.releaseTag || '';
      let releaseId = Number.isInteger(sub.releaseId) ? sub.releaseId : 0;
      let size = sub.size || '';

      if (releaseId || releaseTag) {
        await publishDraftRelease(releaseId, releaseTag);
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

      const existingSnap = await db.doc(`apps/${pkg}`).get();
      const existing = existingSnap.exists ? existingSnap.data() : {};
      await db.doc(`apps/${pkg}`).set({
        packageName: pkg,
        ownerId: sub.ownerId || '',
        developerId: sub.developerId || '',
        developerName: sub.developerName || 'MiniAppStoreBD',
        title: sub.title,
        shortDesc: sub.shortDesc,
        fullDesc: sub.fullDesc || '',
        category: sub.category || 'Utilities',
        tags: existing.tags || [],
        version: sub.version,
        minAndroid: sub.minAndroid || 'Android 7.0+',
        size,
        sha256: sub.sha256 || '',
        downloadUrl,
        releaseTag,
        releaseId,
        changelog: sub.changelog || '',
        iconUrl: sub.iconUrl || existing.iconUrl || '',
        ogImageUrl: sub.ogImageUrl || existing.ogImageUrl || '',
        screenshotUrls: Array.isArray(sub.screenshotUrls) ? sub.screenshotUrls : (existing.screenshotUrls || []),
        offline: Boolean(sub.offline),
        noAds: Boolean(sub.noAds),
        featured: Boolean(existing.featured),
        editorsPick: Boolean(existing.editorsPick),
        status: 'published',
        downloadCount: existing.downloadCount || 0,
        ratingAvg: existing.ratingAvg || 0,
        ratingCount: existing.ratingCount || 0,
        createdAt: existing.createdAt || firebaseAdmin.firestore.FieldValue.serverTimestamp(),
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
      await publishDraftRelease(sub.releaseId, sub.releaseTag);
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
    const removed = await deleteReleaseAndTag(sub.releaseId, sub.releaseTag);
    if (removed) {
      await docSnap.ref.update({
        releaseDeleted: true,
        updatedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp(),
      });
      deletedCount++;
    }
  }

  // 4) Export published apps & accurate download counts to static data/apps.json
  const appsSnap = await db.collection('apps').where('status', '==', 'published').get();
  const apps = [];
  for (const d of appsSnap.docs) {
    const data = d.data();
    let dlCount = Number(data.downloadCount || 0);
    try {
      const cntSnap = await db.collection('download_events').where('packageName', '==', d.id).count().get();
      dlCount = Math.max(dlCount, cntSnap.data().count || 0);
    } catch {}
    apps.push({
      packageName: d.id,
      ownerId: data.ownerId || '',
      developerId: data.developerId || '',
      developerName: data.developerName || 'MiniAppStoreBD',
      title: data.title,
      shortDesc: data.shortDesc,
      fullDesc: data.fullDesc || '',
      category: data.category || 'Utilities',
      tags: data.tags || [],
      version: data.version,
      minAndroid: data.minAndroid || 'Android 7.0+',
      size: data.size || '',
      sha256: data.sha256 || '',
      downloadUrl: data.downloadUrl || '',
      changelog: data.changelog || '',
      iconUrl: data.iconUrl || '',
      ogImageUrl: data.ogImageUrl || '',
      screenshotUrls: data.screenshotUrls || [],
      offline: Boolean(data.offline),
      noAds: Boolean(data.noAds),
      featured: Boolean(data.featured),
      editorsPick: Boolean(data.editorsPick),
      status: 'published',
      downloadCount: dlCount,
      ratingAvg: Number(data.ratingAvg || 0),
      ratingCount: Number(data.ratingCount || 0),
      updatedAt: data.updatedAt?.toDate ? data.updatedAt.toDate().toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
    });
  }

  // 5) Export public developer profiles to static data/developers.json
  const devsSnap = await db.collection('developers').get();
  const developers = devsSnap.docs
    .map((d) => d.data())
    .filter((d) => d && !d.banned && d.developerId)
    .map((d) => ({
      uid: d.uid,
      developerId: d.developerId,
      displayName: d.displayName,
      bio: d.bio || '',
      website: d.website || '',
      photoUrl: d.photoUrl || '',
      avatarDataUrl: d.avatarDataUrl || '',
      socialLinks: d.socialLinks || {},
      verified: Boolean(d.verified),
    }));

  fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'data', 'apps.json'), JSON.stringify(apps, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(ROOT, 'data', 'developers.json'), JSON.stringify(developers, null, 2) + '\n', 'utf8');

  console.log(`Synced: approved ${approvedCount}, deleted ${deletedCount} rejected release(s), exported ${apps.length} app(s) & ${developers.length} dev(s).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
