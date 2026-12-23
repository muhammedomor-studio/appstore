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
  <script>
    try {
      var _t = localStorage.getItem('miniappstorebd_theme');
      if (_t === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
      var _l = localStorage.getItem('miniappstorebd_lang');
      if (_l === 'bn') document.documentElement.lang = 'bn';
    } catch (e) {}
  </script>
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
        <img class="brand-logo" id="store-logo-img" src="/appstore/assets/logo.png" alt="App Store logo" width="30" height="30" />
        <span id="store-brand-name">${esc(store.name)}</span>
        <span class="beta-badge" id="store-beta-badge">Beta</span>
      </a>
      <nav class="topbar-nav" aria-label="Primary">
        <a class="top-nav-btn" href="/appstore/" data-nav="/appstore/" id="desk-tab-discover">For you</a>
        <a class="top-nav-btn" href="/appstore/charts/" data-nav="/appstore/charts/" id="desk-tab-charts">Top charts</a>
        <a class="top-nav-btn" href="/appstore/saved/" data-nav="/appstore/saved/" id="desk-tab-saved">Saved</a>
        <a class="top-nav-btn" href="/appstore/publish/" data-nav="/appstore/publish/" id="desk-tab-publish">Publish</a>
      </nav>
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
      <div class="footer-links">
        <div class="footer-social" aria-label="Community">
          <a class="footer-social-link" id="footer-tg-link" href="${esc(store.telegramChannelUrl || 'https://t.me/MiniAppStoreBD')}" target="_blank" rel="noopener noreferrer" aria-label="Telegram channel" title="Telegram channel">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M21.9 4.6a1.1 1.1 0 0 0-1.5-1.1L2.6 10.6a1 1 0 0 0 .1 1.9l4.5 1.4 1.7 5.4a.9.9 0 0 0 1.6.3l2.6-2.8 4.6 3.4a1.1 1.1 0 0 0 1.7-.7l2.5-14.9ZM8.5 13.3l9.2-5.7-7.1 7.3-.3 3.2-1.8-4.8Z"/></svg>
          </a>
          <a class="footer-social-link" id="footer-wa-link" href="${esc(store.whatsappGroupUrl || 'https://chat.whatsapp.com/CVGu7DMyBsy2gBKYfUwzpy?s=cl&p=a&iam=2')}" target="_blank" rel="noopener noreferrer" aria-label="WhatsApp group" title="WhatsApp group">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5.1-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.1l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.3 0-.4.1-.6l.5-.5c.1-.1.2-.3.2-.5v-.4l-.8-1.9c-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.5.1-.7.3-.3.3-1 1-1 2.4s1 2.8 1.2 3c.1.2 2 3.1 4.9 4.3 1.8.8 2.5.8 3.4.7.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3Z"/></svg>
          </a>
        </div>
        <button type="button" class="footer-feedback-btn" id="footer-feedback-btn">Feedback</button>
        <a class="footer-publish-link" href="/appstore/publish/" data-nav="/appstore/publish/" id="footer-publish-link">Publish your app</a>
      </div>
    </div>
  </footer>
  <nav class="bottom-nav" aria-label="Mobile navigation">
    <a class="bottom-nav-item" href="/appstore/" data-nav="/appstore/" id="mob-tab-discover">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9.5L12 3l9 6.5V20a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/></svg>
      <span>For you</span>
    </a>
    <a class="bottom-nav-item" href="/appstore/charts/" data-nav="/appstore/charts/" id="mob-tab-charts">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 3v18h18"/><path d="M7 16v-5M12 16V8M17 16v-3"/></svg>
      <span>Top charts</span>
    </a>
    <a class="bottom-nav-item" href="/appstore/saved/" data-nav="/appstore/saved/" id="mob-tab-saved">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
      <span>Saved</span>
    </a>
    <a class="bottom-nav-item" href="/appstore/publish/" data-nav="/appstore/publish/" id="mob-tab-publish">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>
      <span>Publish</span>
    </a>
  </nav>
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

  // Static /charts/, /saved/, /publish/ pages with OG preview
  for (const page of [
    { dir: 'charts', title: `Top Charts — ${store.name}`, desc: 'Most downloaded, top rated, and popular Android APK apps on App Store.', body: 'Loading top charts...' },
    { dir: 'saved', title: `Saved Apps — ${store.name}`, desc: 'Your saved Android apps and update alerts on App Store.', body: 'Loading saved apps...' },
    { dir: 'publish', title: `Publish Your App — ${store.name} (${store.accountName || 'MiniAppStoreBD'})`, desc: 'Create a Developer ID, read Terms & Privacy Policy, and submit your Android APK for review. Build without a computer using GH Builder.', body: 'Loading publishing guide...' },
  ]) {
    fs.mkdirSync(path.join(DIST, page.dir), { recursive: true });
    fs.writeFileSync(
      path.join(DIST, page.dir, 'index.html'),
      ogShell({
        title: page.title,
        desc: page.desc,
        pageUrl: `${siteUrl}/${page.dir}/`,
        ogImg: defaultOg,
        store,
        bodyHtml: `<div class="empty-state">${esc(page.body)}</div>`,
      }),
      'utf8'
    );
  }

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
