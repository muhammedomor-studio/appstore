#!/usr/bin/env node
// Zero-dependency public Firestore REST sync for SEO & OG static page builds.
// Reads publicly readable published apps, developers, and store_config/main from miniappstorebd
// with NO secrets required, and updates data/apps.json, data/developers.json, and store.workerBaseUrl.
// Falls back gracefully to existing local JSON files if network is unavailable.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PROJECT_ID = process.env.APPSTORE_FIREBASE_PROJECT_ID || 'miniappstorebd';
const FS_BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const PKG_REGEX = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
const DEV_ID_REGEX = /^[a-z0-9][a-z0-9_-]{2,39}$/;

function fromFsValue(v) {
  if (!v || typeof v !== 'object') return undefined;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFsValue);
  if ('mapValue' in v) return fromFsFields(v.mapValue.fields || {});
  return undefined;
}

function fromFsFields(fields = {}) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    const val = fromFsValue(v);
    if (val !== undefined) out[k] = val;
  }
  return out;
}

async function fetchPublishedApps() {
  // Unauthenticated GET /apps fails with HTTP 403 under Firestore rules; :runQuery filtering status=='published' succeeds.
  const url = `${FS_BASE}:runQuery`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'apps' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'status' },
            op: 'EQUAL',
            value: { stringValue: 'published' },
          },
        },
        limit: 500,
      },
    }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`Firestore apps runQuery HTTP ${res.status}`);
  const rows = await res.json();
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => r && r.document)
    .map((r) => ({ id: r.document.name.split('/').pop(), ...fromFsFields(r.document.fields) }));
}

async function fetchCollection(name) {
  const docs = [];
  let pageToken = '';
  for (let i = 0; i < 10; i++) {
    const url = `${FS_BASE}/${encodeURIComponent(name)}?pageSize=200${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
    if (!res.ok) throw new Error(`Firestore ${name} HTTP ${res.status}`);
    const data = await res.json();
    for (const d of data.documents || []) {
      docs.push({ id: d.name.split('/').pop(), ...fromFsFields(d.fields) });
    }
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }
  return docs;
}

async function fetchDoc(docPath) {
  const res = await fetch(`${FS_BASE}/${docPath}`, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) return null;
  const data = await res.json();
  return { ...fromFsFields(data.fields || {}), _updateTime: data.updateTime || '' };
}

async function main() {
  const dataDir = path.join(ROOT, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const storePath = path.join(dataDir, 'store.json');
  const appsPath = path.join(dataDir, 'apps.json');
  const devsPath = path.join(dataDir, 'developers.json');

  const store = fs.existsSync(storePath) ? JSON.parse(fs.readFileSync(storePath, 'utf8')) : {};
  let updatedStore = false;

  try {
    const cfg = await fetchDoc('store_config/main');
    if (cfg && typeof cfg.workerBaseUrl === 'string' && /^https:\/\//i.test(cfg.workerBaseUrl)) {
      const clean = cfg.workerBaseUrl.trim().replace(/\/+$/, '');
      if (store.workerBaseUrl !== clean) {
        store.workerBaseUrl = clean;
        updatedStore = true;
      }
    }
    if (cfg && typeof cfg.telegramChannelUrl === 'string' && /^https?:\/\//i.test(cfg.telegramChannelUrl)) {
      if (store.telegramChannelUrl !== cfg.telegramChannelUrl.trim()) {
        store.telegramChannelUrl = cfg.telegramChannelUrl.trim();
        updatedStore = true;
      }
    }
    if (cfg && typeof cfg.whatsappGroupUrl === 'string' && /^https?:\/\//i.test(cfg.whatsappGroupUrl)) {
      if (store.whatsappGroupUrl !== cfg.whatsappGroupUrl.trim()) {
        store.whatsappGroupUrl = cfg.whatsappGroupUrl.trim();
        updatedStore = true;
      }
    }
    const ogDoc = await fetchDoc('store_assets/default_og').catch(() => null);
    if (ogDoc) {
      const rawTs = ogDoc.updatedAt || ogDoc._updateTime || '';
      const ms = Date.parse(String(rawTs));
      const ver = Number.isFinite(ms) ? String(Math.floor(ms / 1000)) : '';
      if (ver && store.ogVersion !== ver) {
        store.ogVersion = ver;
        updatedStore = true;
      }
    }
    if (updatedStore) {
      fs.writeFileSync(storePath, JSON.stringify(store, null, 2) + '\n', 'utf8');
    }
  } catch (err) {
    console.warn('Skipping store_config sync:', err.message);
  }

  try {
    const rawApps = await fetchPublishedApps();
    const published = rawApps
      .filter((a) => String(a.status || '').toLowerCase() === 'published')
      .map((a) => {
        const updatedAt = typeof a.updatedAt === 'string' ? a.updatedAt : new Date().toISOString();
        const publishedAt = typeof a.publishedAt === 'string'
          ? a.publishedAt
          : (typeof a.createdAt === 'string' ? a.createdAt : updatedAt);
        return {
          packageName: String(a.packageName || a.id || '').trim().toLowerCase(),
          developerId: String(a.developerId || '').toLowerCase(),
          developerName: String(a.developerName || 'MiniAppStoreBD'),
          title: String(a.title || ''),
          shortDesc: String(a.shortDesc || ''),
          fullDesc: String(a.fullDesc || '').slice(0, 1200),
          category: String(a.category || 'Utilities'),
          tags: Array.isArray(a.tags) ? a.tags : [],
          version: String(a.version || '1.0.0'),
          minAndroid: String(a.minAndroid || 'Android 7.0+'),
          size: String(a.size || a.sizeLabel || ''),
          sha256: String(a.sha256 || ''),
          downloadUrl: /^https?:\/\//i.test(String(a.downloadUrl || a.apkUrl || '')) ? String(a.downloadUrl || a.apkUrl) : '',
          changelog: String(a.changelog || ''),
          iconUrl: /^https?:\/\//i.test(String(a.iconUrl || '')) ? String(a.iconUrl) : '',
          ogImageUrl: /^https?:\/\//i.test(String(a.ogImageUrl || '')) ? String(a.ogImageUrl) : '',
          screenshotUrls: Array.isArray(a.screenshotUrls) ? a.screenshotUrls.filter((u) => /^https?:\/\//i.test(String(u || ''))) : [],
          offline: Boolean(a.offline),
          noAds: Boolean(a.noAds),
          editorsPick: Boolean(a.editorsPick),
          status: 'published',
          hasOgImage: Boolean(a.hasOgImage !== false),
          downloadCount: Number(a.downloadCount || 0),
          ratingAvg: Number(a.ratingAvg || 0),
          ratingCount: Number(a.ratingCount || 0),
          publishedAt,
          updatedAt,
        };
      })
      .filter((a) => PKG_REGEX.test(a.packageName) && a.title);

    fs.writeFileSync(appsPath, JSON.stringify(published, null, 2) + '\n', 'utf8');
    console.log(`Synced ${published.length} published app(s) for static SEO & OG pages.`);
  } catch (err) {
    console.warn('Skipping live apps sync (keeping existing data/apps.json):', err.message);
  }

  try {
    const rawDevs = await fetchCollection('developers');
    const devs = rawDevs
      .filter((d) => d && !d.banned)
      .map((d) => {
        const links = (d.socialLinks && typeof d.socialLinks === 'object') ? d.socialLinks : ((d.links && typeof d.links === 'object') ? d.links : {});
        const photoUrl = typeof d.photoUrl === 'string' && /^https?:\/\//i.test(d.photoUrl) ? d.photoUrl : '';
        return {
          developerId: String(d.developerId || '').trim().toLowerCase(),
          displayName: String(d.displayName || d.developerId || '').trim(),
          bio: String(d.bio || '').slice(0, 260),
          website: /^https?:\/\//i.test(String(d.website || links.website || '')) ? String(d.website || links.website) : '',
          photoUrl,
          hasAvatar: Boolean(d.avatarDataUrl || /^https:\/\//i.test(photoUrl)),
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
          updatedAt: typeof d.updatedAt === 'string' ? d.updatedAt : '',
        };
      })
      .filter((d) => DEV_ID_REGEX.test(d.developerId));

    fs.writeFileSync(devsPath, JSON.stringify(devs, null, 2) + '\n', 'utf8');
    console.log(`Synced ${devs.length} developer profile(s) for static SEO & OG pages.`);
  } catch (err) {
    console.warn('Skipping live developers sync (keeping existing data/developers.json):', err.message);
  }
}

main().catch((err) => {
  console.warn('Live SEO sync non-fatal error:', err?.message || err);
});
