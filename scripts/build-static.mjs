#!/usr/bin/env node
// Zero-dependency static build & OpenGraph generator for Omor App Store.
// Generates static HTML pages with WhatsApp & Facebook preview meta tags
// for every published app at /apk/<packageName>/index.html.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const PKG_REGEX = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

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
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(srcPath, destPath);
    else fs.copyFileSync(srcPath, destPath);
  }
}

function ensureFileCopy(relPath) {
  const src = path.join(ROOT, relPath);
  const dest = path.join(DIST, relPath);
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function validateApps(apps) {
  if (!Array.isArray(apps)) {
    throw new Error('data/apps.json must be a JSON array.');
  }
  const seen = new Map();
  return apps.map((raw, i) => {
    const pkg = String(raw?.packageName || '').trim().toLowerCase();
    if (!pkg || !PKG_REGEX.test(pkg)) {
      throw new Error(`Invalid packageName at index ${i}: "${raw?.packageName}" (expected reverse-DNS like com.author.app)`);
    }
    if (seen.has(pkg)) {
      throw new Error(`Duplicate packageName detected: "${pkg}" (used by both "${seen.get(pkg)}" and "${raw?.title}")`);
    }
    seen.set(pkg, raw?.title || `#${i}`);
    return { ...raw, packageName: pkg };
  });
}

function buildAppHtml(app, store, siteUrl) {
  const pageUrl = `${siteUrl}/apk/${encodeURIComponent(app.packageName)}`;
  const rawOgImg = app.ogImage || store.defaultOgImage || 'assets/default-og.png';
  const ogImg = absoluteUrl(siteUrl, rawOgImg);
  const ogType = /\.jpe?g$/i.test(ogImg) ? 'image/jpeg' : /\.png$/i.test(ogImg) ? 'image/png' : 'image/png';
  const title = `${app.title} APK v${app.version || '1.0.0'} — ${store.name}`;
  const desc = (app.shortDesc || store.description || '').slice(0, 180);
  const iconAbs = absoluteUrl(siteUrl, app.icon || 'assets/brand-mark.svg');

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'MobileApplication',
    name: app.title,
    operatingSystem: 'ANDROID',
    applicationCategory: app.category || 'UtilitiesApplication',
    softwareVersion: app.version || '1.0.0',
    fileSize: app.size || undefined,
    url: pageUrl,
    image: ogImg,
    description: desc,
    author: {
      '@type': 'Person',
      name: app.developer || store.ownerName || 'Muhammed Omor',
    },
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'USD',
    },
  };

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(desc)}" />
  <meta name="robots" content="index, follow" />
  <link rel="canonical" href="${esc(pageUrl)}" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="${esc(store.name)}" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(desc)}" />
  <meta property="og:url" content="${esc(pageUrl)}" />
  <meta property="og:image" content="${esc(ogImg)}" />
  <meta property="og:image:secure_url" content="${esc(ogImg)}" />
  <meta property="og:image:type" content="${esc(ogType)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="${esc(app.title)} preview" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(desc)}" />
  <meta name="twitter:image" content="${esc(ogImg)}" />
  <meta name="theme-color" content="#0A1628" />
  <link rel="icon" type="image/svg+xml" href="/appstore/assets/brand-mark.svg" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/appstore/styles.css" />
  <script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
</head>
<body>
  <header class="topbar">
    <div class="container topbar-inner">
      <a class="brand" href="/appstore/" data-nav="/appstore/">
        <img src="/appstore/assets/brand-mark.svg" alt="" width="28" height="28" />
        <span>${esc(store.name)}</span>
      </a>
      <nav class="topbar-nav" aria-label="Primary">
        <a href="/appstore/" data-nav="/appstore/">Apps</a>
        <a href="${esc(store.portfolioUrl || 'https://omor.is-a.dev/')}" target="_blank" rel="noopener">Portfolio</a>
        <a href="https://wa.me/${esc((store.whatsapp || '8801949437370').replace(/\D/g, ''))}" target="_blank" rel="noopener">Submit App</a>
      </nav>
      <a class="topbar-action" href="/appstore/admin/">Admin</a>
    </div>
  </header>

  <main>
    <div class="container" id="app-root">
      <article class="detail-card">
        <div class="detail-header">
          <img class="detail-icon" src="${esc(iconAbs)}" alt="${esc(app.title)} icon" />
          <div class="detail-title-block">
            <h1>${esc(app.title)}</h1>
            <p class="detail-dev">${esc(app.developer || store.ownerName)}</p>
            <p class="detail-pkg">${esc(app.packageName)}</p>
          </div>
        </div>
        <p class="prose-block" style="margin-top:16px">${esc(desc)}</p>
      </article>
    </div>
  </main>

  <footer class="footer">
    <div class="container footer-inner">
      <span id="footer-copy">© ${new Date().getFullYear()} ${esc(store.name)} · Direct Android APK Releases</span>
      <div class="footer-links">
        <a href="/appstore/" data-nav="/appstore/">Browse Apps</a>
        <a href="${esc(store.portfolioUrl || 'https://omor.is-a.dev/')}" target="_blank" rel="noopener">omor.is-a.dev</a>
        <a href="https://wa.me/${esc((store.whatsapp || '8801949437370').replace(/\D/g, ''))}" target="_blank" rel="noopener">WhatsApp</a>
        <a href="/appstore/admin/">Admin</a>
      </div>
    </div>
  </footer>

  <script type="module" src="/appstore/app.js"></script>
</body>
</html>
`;
}

function buildSitemap(published, siteUrl) {
  const today = new Date().toISOString().slice(0, 10);
  const urls = [
    { loc: `${siteUrl}/`, lastmod: today, priority: '1.0' },
    ...published.map((app) => ({
      loc: `${siteUrl}/apk/${encodeURIComponent(app.packageName)}`,
      lastmod: app.updatedAt || today,
      priority: '0.8',
    })),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url>
    <loc>${esc(u.loc)}</loc>
    <lastmod>${esc(u.lastmod)}</lastmod>
    <priority>${u.priority}</priority>
  </url>`).join('\n')}
</urlset>
`;
}

function main() {
  const storePath = path.join(ROOT, 'data', 'store.json');
  const appsPath = path.join(ROOT, 'data', 'apps.json');

  const store = JSON.parse(fs.readFileSync(storePath, 'utf8'));
  const rawApps = JSON.parse(fs.readFileSync(appsPath, 'utf8'));
  const apps = validateApps(rawApps);
  const published = apps.filter((a) => a.status !== 'draft');
  const siteUrl = (store.siteUrl || 'https://omor.is-a.dev/appstore').replace(/\/+$/, '');

  // Clean dist/
  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });

  // Copy core static files
  for (const file of ['index.html', 'app.js', 'admin.js', 'styles.css']) {
    ensureFileCopy(file);
  }
  ensureFileCopy('admin/index.html');
  copyDir(path.join(ROOT, 'assets'), path.join(DIST, 'assets'));
  copyDir(path.join(ROOT, 'data'), path.join(DIST, 'data'));

  // Rewrite index.html with fresh store metadata
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  fs.writeFileSync(path.join(DIST, 'index.html'), indexHtml, 'utf8');

  // SPA fallback for newly added package routes visited before next build finishes
  fs.writeFileSync(path.join(DIST, '404.html'), indexHtml, 'utf8');

  // Generate static OG preview page per published unique packageName
  for (const app of published) {
    const appDir = path.join(DIST, 'apk', app.packageName);
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, 'index.html'), buildAppHtml(app, store, siteUrl), 'utf8');
  }

  // Generate sitemap, robots, and .nojekyll
  fs.writeFileSync(path.join(DIST, 'sitemap.xml'), buildSitemap(published, siteUrl), 'utf8');
  fs.writeFileSync(
    path.join(DIST, 'robots.txt'),
    `User-agent: *\nAllow: /\nDisallow: /appstore/admin/\nSitemap: ${siteUrl}/sitemap.xml\n`,
    'utf8'
  );
  fs.writeFileSync(path.join(DIST, '.nojekyll'), '', 'utf8');

  console.log(`Built ${published.length} app OG page(s) cleanly into dist/ (0 duplicate package names).`);
}

main();
