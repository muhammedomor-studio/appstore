#!/usr/bin/env node
// Zero-dependency static build & OpenGraph generator for App Store (MiniAppStoreBD).
// Generates static HTML pages with WhatsApp & Facebook preview meta tags for
// /, /publish/, /console/, /developer/, /admin/, /apk/<packageName>/, and /dev/<developerId>/.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const PKG_REGEX = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
const DEV_ID_REGEX = /^[a-z0-9][a-z0-9_-]{2,39}$/;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function absoluteUrl(base, rel) {
  if (!rel) return '';
  if (/^https?:\/\//i.test(rel)) return rel;
  return `${base.replace(/\/+$/, '')}/${rel.replace(/^\/+/, '')}`;
}

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const sp = path.join(src, entry.name);
    const dp = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(sp, dp);
    else fs.copyFileSync(sp, dp);
  }
}

function copyFileRel(relPath) {
  const src = path.join(ROOT, relPath);
  const dest = path.join(DIST, relPath);
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function validateApps(apps) {
  if (!Array.isArray(apps)) throw new Error('data/apps.json must be a JSON array.');
  const seen = new Map();
  return apps.map((raw, i) => {
    const pkg = String(raw?.packageName || '').trim().toLowerCase();
    if (!pkg || !PKG_REGEX.test(pkg)) {
      throw new Error(`Invalid packageName at index ${i}: "${raw?.packageName}"`);
    }
    if (seen.has(pkg)) {
      throw new Error(`Duplicate packageName detected: "${pkg}"`);
    }
    seen.set(pkg, raw?.title || `#${i}`);
    return { ...raw, packageName: pkg };
  });
}

function ogShell({ title, desc, pageUrl, ogImg, store, jsonLd = null, bodyHtml = '' }) {
  const ogType = /\.png$/i.test(ogImg) ? 'image/png' : 'image/jpeg';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(desc)}" />
  <meta name="robots" content="index, follow" />
  <link rel="canonical" href="${esc(pageUrl)}" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="${esc(store.name)} — ${esc(store.accountName || 'MiniAppStoreBD')}" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(desc)}" />
  <meta property="og:url" content="${esc(pageUrl)}" />
  <meta property="og:image" content="${esc(ogImg)}" />
  <meta property="og:image:secure_url" content="${esc(ogImg)}" />
  <meta property="og:image:type" content="${ogType}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(desc)}" />
  <meta name="twitter:image" content="${esc(ogImg)}" />
  <meta name="theme-color" content="#01875f" />
  <link rel="manifest" href="/appstore/manifest.webmanifest" />
  <link rel="icon" type="image/png" href="/appstore/assets/favicon.png" />
  <link rel="apple-touch-icon" href="/appstore/assets/logo.png" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Noto+Sans+Bengali:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/appstore/styles.css" />
  ${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>` : ''}
</head>
<body>
  <header class="topbar">
    <div class="container topbar-inner">
      <a class="brand" href="/appstore/" data-nav="/appstore/">
        <img class="brand-logo" src="/appstore/assets/logo.png" alt="App Store logo" width="34" height="34" />
        <span>${esc(store.name)}</span>
      </a>
      <div class="topbar-right">
        <button type="button" class="icon-btn" id="theme-toggle" aria-label="Toggle dark mode">🌙</button>
        <div class="lang-toggle" role="group" aria-label="Language">
          <button type="button" class="lang-btn active" data-lang="en">EN</button>
          <button type="button" class="lang-btn" data-lang="bn">বাংলা</button>
        </div>
        <div id="auth-slot"></div>
      </div>
    </div>
  </header>
  <main>
    <div class="container" id="app-root">${bodyHtml}</div>
  </main>
  <footer class="footer">
    <div class="container footer-inner">
      <span id="footer-copy">© ${new Date().getFullYear()} ${esc(store.accountName || 'MiniAppStoreBD')} · ${esc(store.name)}</span>
      <a class="footer-publish-link" href="/appstore/publish/" data-nav="/appstore/publish/" id="footer-publish-link">Publish your app</a>
    </div>
  </footer>
  <script type="module" src="/appstore/app.js"></script>
</body>
</html>
`;
}

function buildSitemap(published, devs, siteUrl) {
  const today = new Date().toISOString().slice(0, 10);
  const urls = [
    { loc: `${siteUrl}/`, lastmod: today, priority: '1.0' },
    { loc: `${siteUrl}/publish/`, lastmod: today, priority: '0.7' },
    ...published.map((app) => ({
      loc: `${siteUrl}/apk/${encodeURIComponent(app.packageName)}`,
      lastmod: (app.updatedAt || today).slice(0, 10),
      priority: '0.8',
    })),
    ...devs.map((d) => ({
      loc: `${siteUrl}/dev/${encodeURIComponent(d.developerId)}`,
      lastmod: today,
      priority: '0.6',
    })),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url>\n    <loc>${esc(u.loc)}</loc>\n    <lastmod>${esc(u.lastmod)}</lastmod>\n    <priority>${u.priority}</priority>\n  </url>`).join('\n')}
</urlset>
`;
}

function main() {
  const store = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'store.json'), 'utf8'));
  const rawApps = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'apps.json'), 'utf8'));
  const apps = validateApps(rawApps);
  const published = apps.filter((a) => a.status !== 'draft' && a.status !== 'hidden' && a.status !== 'banned');

  let devs = [];
  const devPath = path.join(ROOT, 'data', 'developers.json');
  if (fs.existsSync(devPath)) {
    const rawDevs = JSON.parse(fs.readFileSync(devPath, 'utf8'));
    if (Array.isArray(rawDevs)) {
      devs = rawDevs.filter((d) => d?.developerId && DEV_ID_REGEX.test(String(d.developerId).toLowerCase()));
    }
  }

  const siteUrl = (store.siteUrl || 'https://omor.is-a.dev/appstore').replace(/\/+$/, '');
  const defaultOg = absoluteUrl(siteUrl, store.defaultOgImage || 'assets/default-og.jpg');

  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });

  for (const file of ['index.html', 'app.js', 'console.js', 'i18n.js', 'firebase-client.js', 'styles.css', 'manifest.webmanifest', 'sw.js']) {
    copyFileRel(file);
  }
  copyFileRel('console/index.html');
  copyFileRel('developer/index.html');
  copyFileRel('admin/index.html');
  copyDir(path.join(ROOT, 'assets'), path.join(DIST, 'assets'));
  copyDir(path.join(ROOT, 'data'), path.join(DIST, 'data'));

  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  fs.writeFileSync(path.join(DIST, 'index.html'), indexHtml, 'utf8');
  fs.writeFileSync(path.join(DIST, '404.html'), indexHtml, 'utf8');

  // Static /publish/ page with OG preview
  fs.mkdirSync(path.join(DIST, 'publish'), { recursive: true });
  fs.writeFileSync(
    path.join(DIST, 'publish', 'index.html'),
    ogShell({
      title: `Publish Your App — ${store.name} (${store.accountName || 'MiniAppStoreBD'})`,
      desc: 'Create a Developer ID, read Terms & Privacy Policy, and submit your Android APK for review. Build without a computer using GH Builder.',
      pageUrl: `${siteUrl}/publish/`,
      ogImg: defaultOg,
      store,
      bodyHtml: `<div class="empty-state">Loading publishing guide...</div>`,
    }),
    'utf8'
  );

  // Static /apk/<packageName>/ pages with full WhatsApp & Facebook OG preview
  for (const app of published) {
    const appDir = path.join(DIST, 'apk', app.packageName);
    fs.mkdirSync(appDir, { recursive: true });
    const pageUrl = `${siteUrl}/apk/${encodeURIComponent(app.packageName)}`;
    const ogImg = absoluteUrl(siteUrl, app.ogImageUrl || app.ogImage || store.defaultOgImage || 'assets/default-og.jpg');
    const title = `${app.title} APK v${app.version || '1.0.0'} — ${store.name}`;
    const desc = (app.shortDesc || '').slice(0, 180);
    const jsonLd = {
      '@context': 'https://schema.org',
      '@type': 'MobileApplication',
      name: app.title,
      operatingSystem: 'ANDROID',
      applicationCategory: app.category || 'UtilitiesApplication',
      softwareVersion: app.version || '1.0.0',
      url: pageUrl,
      image: ogImg,
      description: desc,
      author: { '@type': 'Person', name: app.developerName || app.developer || store.accountName || 'MiniAppStoreBD' },
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    };
    fs.writeFileSync(
      path.join(appDir, 'index.html'),
      ogShell({
        title, desc, pageUrl, ogImg, store, jsonLd,
        bodyHtml: `<article class="detail-card"><h1>${esc(app.title)}</h1><p>${esc(desc)}</p></article>`,
      }),
      'utf8'
    );
  }

  // Static /dev/<developerId>/ pages with OG preview
  for (const dev of devs) {
    const devId = String(dev.developerId).toLowerCase();
    const devDir = path.join(DIST, 'dev', devId);
    fs.mkdirSync(devDir, { recursive: true });
    const pageUrl = `${siteUrl}/dev/${encodeURIComponent(devId)}`;
    const title = `${dev.displayName || devId} (@${devId}) — ${store.name}`;
    const desc = (dev.bio || `Android apps published by ${dev.displayName || devId} on App Store.`).slice(0, 180);
    fs.writeFileSync(
      path.join(devDir, 'index.html'),
      ogShell({
        title, desc, pageUrl, ogImg: defaultOg, store,
        bodyHtml: `<article class="dev-hero-card"><h1>${esc(dev.displayName || devId)}</h1><p>${esc(desc)}</p></article>`,
      }),
      'utf8'
    );
  }

  fs.writeFileSync(path.join(DIST, 'sitemap.xml'), buildSitemap(published, devs, siteUrl), 'utf8');
  fs.writeFileSync(
    path.join(DIST, 'robots.txt'),
    `User-agent: *\nAllow: /\nDisallow: /appstore/console/\nDisallow: /appstore/admin/\nDisallow: /appstore/developer/\nSitemap: ${siteUrl}/sitemap.xml\n`,
    'utf8'
  );
  fs.writeFileSync(path.join(DIST, '.nojekyll'), '', 'utf8');

  console.log(`Built App Store cleanly: ${published.length} app page(s), ${devs.length} dev page(s), /publish/, /console/, /developer/, /admin/.`);
}

main();
