#!/usr/bin/env node
// Scheduled Auto-Approve & Static OG Sync script (runs in GitHub Actions via Secret FIREBASE_SERVICE_ACCOUNT_JSON).
// Zero browser tokens needed!
// 1. Auto-approves clean 'pending' submissions whose hidden publishAfterMs <= now (never auto-approves 'flagged').
// 2. Writes static data/apps.json & data/developers.json so build-static.mjs generates WhatsApp/Facebook OG HTML pages.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

async function main() {
  const saRaw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!saRaw || !saRaw.trim()) {
    console.log('Notice: FIREBASE_SERVICE_ACCOUNT_JSON secret not configured yet. Skipping Firestore auto-approve & sync.');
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

  // 1) Auto-approve clean pending submissions past their random 5-60 min publishAfterMs
  let approvedCount = 0;
  if (autoApprove) {
    const subsSnap = await db.collection('submissions').where('status', '==', 'pending').get();
    for (const docSnap of subsSnap.docs) {
      const sub = docSnap.data();
      if (!sub.publishAfterMs || sub.publishAfterMs > now) continue;
      const pkg = String(sub.packageName || '').toLowerCase();
      if (!pkg) continue;

      const bannedSnap = await db.doc(`banned_packages/${pkg}`).get();
      if (bannedSnap.exists) continue;

      // Copy compressed media subcollection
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
        size: sub.size || '',
        sha256: sub.sha256 || '',
        downloadUrl: sub.downloadUrl || '',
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
        adminNote: 'Approved',
        updatedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp(),
      });
      approvedCount++;
    }
  }

  // 2) Export published apps & accurate download counts to static data/apps.json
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

  // 3) Export public developer profiles to static data/developers.json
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

  console.log(`Synced cleanly: auto-approved ${approvedCount} submission(s), exported ${apps.length} app(s) and ${developers.length} developer(s).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
