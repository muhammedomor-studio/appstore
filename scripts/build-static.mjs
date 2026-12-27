#!/usr/bin/env node
// Zero-dependency static build, OpenGraph & Schema.org JSON-LD generator for App Store (MiniAppStoreBD).
// Generates static HTML pages with rich WhatsApp/Facebook/Telegram preview meta tags & Google SEO markup for
// /, /charts/, /saved/, /settings/, /publish/, /apk/<packageName>/, and /dev/<developerId>/.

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

function isSafeHttpsUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url.trim());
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

function schemaCategory(cat) {
  const c = String(cat || '').toLowerCase();
  if (c.includes('game')) return 'GameApplication';
  if (c.includes('media') || c.includes('video') || c.includes('music')) return 'MultimediaApplication';
  if (c.includes('educat') || c.includes('islamic')) return 'EducationalApplication';
  if (c.includes('product')) return 'ProductivityApplication';
  return 'UtilitiesApplication';
}

function ogVer(raw) {
  if (!raw) return '';
  const ms = Date.parse(String(raw));
  if (Number.isFinite(ms)) return String(Math.floor(ms / 1000));
  return String(raw).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
}

function resolveAppOgImage(app, siteUrl, workerBase, defaultOg) {
  if (workerBase && app.hasOgImage !== false) {
    const v = ogVer(app.updatedAt || app.version);
    return `${workerBase}/media/app/${encodeURIComponent(app.packageName)}/og.jpg${v ? `?v=${encodeURIComponent(v)}` : ''}`;
  }
  const direct = app.ogImageUrl || app.ogImage || '';
  if (isSafeHttpsUrl(direct)) return direct.trim();
  if (direct && !direct.startsWith('data:')) return absoluteUrl(siteUrl, direct);
  return defaultOg;
}

function resolveDevOgImage(dev, siteUrl, workerBase, defaultOg) {
  const devId = String(dev.developerId || '').toLowerCase();
  if (workerBase) {
    const v = ogVer(dev.updatedAt);
    return `${workerBase}/media/dev/${encodeURIComponent(devId)}/cover.jpg${v ? `?v=${encodeURIComponent(v)}` : ''}`;
  }
  const direct = dev.avatarUrl || dev.photoUrl || '';
  if (isSafeHttpsUrl(direct)) return direct.trim();
  if (direct && !direct.startsWith('data:')) return absoluteUrl(siteUrl, direct);
  return defaultOg;
}

function ogShell({ title, desc, pageUrl, ogImg, ogWidth = 1200, ogHeight = 630, store, activeNav = '', jsonLd = null, bodyHtml = '' }) {
  const ogType = /\.png(\?|$)/i.test(ogImg) ? 'image/png' : 'image/jpeg';
  const navCls = (k) => (activeNav === k ? ' active' : '');
  const jsonLdScript = jsonLd
    ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>`
    : '';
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
  <meta property="og:image:width" content="${ogWidth}" />
  <meta property="og:image:height" content="${ogHeight}" />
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
  <link rel="stylesheet" href="/appstore/styles.css?v=15" />
  ${jsonLdScript}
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
        <a class="top-nav-btn${navCls('discover')}" href="/appstore/" data-nav="/appstore/" id="desk-tab-discover">Home</a>
        <a class="top-nav-btn${navCls('charts')}" href="/appstore/charts/" data-nav="/appstore/charts/" id="desk-tab-charts">Top charts</a>
        <a class="top-nav-btn${navCls('saved')}" href="/appstore/saved/" data-nav="/appstore/saved/" id="desk-tab-saved">Saved</a>
        <a class="top-nav-btn${navCls('settings')}" href="/appstore/settings/" data-nav="/appstore/settings/" id="desk-tab-settings">Settings</a>
      </nav>
      <div class="topbar-right">
        <button type="button" class="icon-btn theme-btn" id="theme-toggle" aria-label="Toggle dark mode" title="Toggle theme">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
        </button>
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
      <nav class="footer-links" aria-label="Footer">
        <a class="footer-nav-link" href="/appstore/publish/" data-nav="/appstore/publish/" id="foot-terms">Terms</a>
        <a class="footer-nav-link" href="/appstore/publish/" data-nav="/appstore/publish/" id="foot-privacy">Privacy</a>
        <a class="footer-nav-link" href="/appstore/settings/" data-nav="/appstore/settings/" id="foot-contact">Contact</a>
        <a class="footer-nav-link" href="/appstore/settings/" data-nav="/appstore/settings/" id="foot-report">Report</a>
      </nav>
    </div>
  </footer>
  <nav class="bottom-nav" aria-label="Mobile navigation">
    <a class="bottom-nav-item${navCls('discover')}" href="/appstore/" data-nav="/appstore/" id="mob-tab-discover">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9.5L12 3l9 6.5V20a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/></svg>
      <span>Home</span>
    </a>
    <a class="bottom-nav-item${navCls('charts')}" href="/appstore/charts/" data-nav="/appstore/charts/" id="mob-tab-charts">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 3v18h18"/><path d="M7 16v-5M12 16V8M17 16v-3"/></svg>
      <span>Top charts</span>
    </a>
    <a class="bottom-nav-item${navCls('saved')}" href="/appstore/saved/" data-nav="/appstore/saved/" id="mob-tab-saved">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
      <span>Saved</span>
    </a>
    <a class="bottom-nav-item${navCls('settings')}" href="/appstore/settings/" data-nav="/appstore/settings/" id="mob-tab-settings">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
      <span>Settings</span>
    </a>
  </nav>
  <script type="module" src="/appstore/app.js?v=17"></script>
</body>
</html>
`;
}

function injectHomeJsonLd(indexHtml, store, siteUrl, logoUrl, defaultOg) {
  const ld = [
    {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: `${store.name} (${store.accountName || 'MiniAppStoreBD'})`,
      url: `${siteUrl}/`,
      logo: logoUrl,
      sameAs: [store.telegramChannelUrl, store.portfolioUrl].filter(isSafeHttpsUrl),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: `${store.name} — ${store.accountName || 'MiniAppStoreBD'}`,
      url: `${siteUrl}/`,
      image: defaultOg,
      description: store.description?.en || 'Download reviewed Android APK apps directly with no login required.',
      potentialAction: {
        '@type': 'SearchAction',
        target: `${siteUrl}/?q={search_term_string}`,
        'query-input': 'required name=search_term_string',
      },
    },
  ];
  const tag = `  <script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>\n</head>`;
  return indexHtml.includes('application/ld+json') ? indexHtml : indexHtml.replace('</head>', tag);
}

function buildHomePrerenderHtml(published, store) {
  const headline = store.name || 'App Store';
  const sub = store.description?.en || 'Download reviewed Android APK apps directly with no account required.';
  if (!published.length) {
    return `<section class="store-hero"><h1>${esc(headline)}</h1><p>${esc(sub)}</p></section>`;
  }
  const items = published.slice(0, 30).map((app) => {
    const href = `/appstore/apk/${encodeURIComponent(app.packageName)}/`;
    const desc = String(app.shortDesc || app.fullDesc || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    return `<article class="app-card">
      <h2 class="app-card-title"><a href="${esc(href)}">${esc(app.title)}</a></h2>
      <p class="app-card-dev">${esc(app.developerName || store.accountName || 'MiniAppStoreBD')} · v${esc(app.version || '1.0.0')}</p>
      ${desc ? `<p class="app-card-desc">${esc(desc)}</p>` : ''}
      <div class="app-card-meta"><span>${esc(app.size || app.category || 'APK')}</span><a class="app-card-cta" href="${esc(href)}">Details</a></div>
    </article>`;
  }).join('\n');
  return `<section class="store-hero"><h1>${esc(headline)}</h1><p>${esc(sub)}</p></section>
    <section><div class="app-grid">${items}</div></section>`;
}

function buildSitemap(published, devs, siteUrl) {
  const today = new Date().toISOString().slice(0, 10);
  const urls = [
    { loc: `${siteUrl}/`, lastmod: today, priority: '1.0' },
    { loc: `${siteUrl}/charts/`, lastmod: today, priority: '0.9' },
    { loc: `${siteUrl}/settings/`, lastmod: today, priority: '0.5' },
    { loc: `${siteUrl}/publish/`, lastmod: today, priority: '0.7' },
    ...published.map((app) => ({
      loc: `${siteUrl}/apk/${encodeURIComponent(app.packageName)}/`,
      lastmod: String(app.updatedAt || today).slice(0, 10),
      priority: '0.8',
    })),
    ...devs.map((d) => ({
      loc: `${siteUrl}/dev/${encodeURIComponent(String(d.developerId).toLowerCase())}/`,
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
  const published = apps.filter((a) => !['draft', 'hidden', 'banned', 'pending', 'rejected'].includes(String(a.status || 'published').toLowerCase()));

  let devs = [];
  const devPath = path.join(ROOT, 'data', 'developers.json');
  if (fs.existsSync(devPath)) {
    const rawDevs = JSON.parse(fs.readFileSync(devPath, 'utf8'));
    if (Array.isArray(rawDevs)) {
      devs = rawDevs.filter((d) => d?.developerId && DEV_ID_REGEX.test(String(d.developerId).toLowerCase()));
    }
  }

  const siteUrl = (store.siteUrl || 'https://omor.is-a.dev/appstore').replace(/\/+$/, '');
  const workerBase = String(store.workerBaseUrl || '').trim().replace(/\/+$/, '');
  const logoUrl = workerBase ? `${workerBase}/media/store/logo.png` : absoluteUrl(siteUrl, store.logo || 'assets/logo.png');
  const ogVerSuffix = store.ogVersion ? `?v=${encodeURIComponent(String(store.ogVersion))}` : '';
  const defaultOg = workerBase
    ? `${workerBase}/media/store/og.jpg${ogVerSuffix}`
    : absoluteUrl(siteUrl, store.defaultOgImage || 'assets/default-og.jpg');

  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });

  for (const file of ['index.html', 'app.js', 'console.js', 'i18n.js', 'firebase-client.js', 'styles.css', 'manifest.webmanifest', 'sw.js']) {
    copyFileRel(file);
  }
  for (const entry of fs.readdirSync(ROOT)) {
    if (/^google[a-z0-9_-]*\.html$/i.test(entry)) copyFileRel(entry);
  }
  copyFileRel('console/index.html');
  copyFileRel('developer/index.html');
  copyFileRel('admin/index.html');
  copyDir(path.join(ROOT, 'assets'), path.join(DIST, 'assets'));
  copyDir(path.join(ROOT, 'data'), path.join(DIST, 'data'));

  const rawIndexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
    .replace(/(property="og:image(?::secure_url)?"\s+content=")[^"]+(")/g, `$1${esc(defaultOg)}$2`)
    .replace(/(name="twitter:image"\s+content=")[^"]+(")/g, `$1${esc(defaultOg)}$2`);
  const homeHtmlWithLd = injectHomeJsonLd(rawIndexHtml, store, siteUrl, logoUrl, defaultOg);
  const homePrerender = buildHomePrerenderHtml(published, store);
  const homeIndexHtml = homeHtmlWithLd.replace(
    /<div class="container" id="app-root">[\s\S]*?<\/div>\s*<\/main>/,
    `<div class="container" id="app-root">${homePrerender}</div>\n  </main>`
  );
  fs.writeFileSync(path.join(DIST, 'index.html'), homeIndexHtml, 'utf8');
  fs.writeFileSync(path.join(DIST, '404.html'), homeHtmlWithLd, 'utf8');

  const skelHtml = `<div class="skel-hero"><div class="skel skel-title"></div><div class="skel skel-sub"></div></div><div class="app-grid"><div class="skel-card"><div class="skel skel-icon"></div><div class="skel-lines"><div class="skel skel-line"></div><div class="skel skel-line short"></div></div></div></div>`;

  // Static /charts/, /saved/, /settings/, /publish/ pages with OG preview
  for (const page of [
    { dir: 'charts', nav: 'charts', title: `Top Charts — ${store.name}`, desc: 'Most downloaded, top rated, and popular Android APK apps on App Store.', body: skelHtml },
    { dir: 'saved', nav: 'saved', title: `Saved Apps — ${store.name}`, desc: 'Your saved Android apps and update alerts on App Store.', body: skelHtml },
    { dir: 'settings', nav: 'settings', title: `Settings — ${store.name}`, desc: 'Manage your account, appearance, language, community links, Terms, Privacy Policy, and publish options on App Store.', body: skelHtml },
    { dir: 'publish', nav: 'settings', title: `Publish Your App — ${store.name} (${store.accountName || 'MiniAppStoreBD'})`, desc: 'Create a Developer ID, read Terms & Privacy Policy, and submit your Android APK for review. Build without a computer using GH Builder.', body: skelHtml },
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
        activeNav: page.nav,
        bodyHtml: page.body,
      }),
      'utf8'
    );
  }

  // Static /apk/<packageName>/ pages with full WhatsApp/Facebook/Telegram OG preview & Google Rich Results JSON-LD
  for (const app of published) {
    const appDir = path.join(DIST, 'apk', app.packageName);
    fs.mkdirSync(appDir, { recursive: true });
    const pageUrl = `${siteUrl}/apk/${encodeURIComponent(app.packageName)}/`;
    const ogImg = resolveAppOgImage(app, siteUrl, workerBase, defaultOg);
    const title = `${app.title} APK v${app.version || '1.0.0'} — ${store.name}`;
    const desc = String(app.shortDesc || app.fullDesc || `Download ${app.title} reviewed Android APK on App Store.`).replace(/\s+/g, ' ').trim().slice(0, 180);
    const devId = String(app.developerId || '').toLowerCase();
    const devUrl = devId && DEV_ID_REGEX.test(devId) ? `${siteUrl}/dev/${encodeURIComponent(devId)}/` : `${siteUrl}/`;
    const fallbackUrl = app.downloadUrl || app.apkUrl || '';
    const downloadUrl = workerBase
      ? `${workerBase}/download/${encodeURIComponent(app.packageName)}`
      : (isSafeHttpsUrl(fallbackUrl) ? fallbackUrl : pageUrl);
    const fileSize = app.size || app.sizeLabel || '';
    const ratingCount = Number(app.ratingCount || 0);
    const ratingAvg = Number(app.ratingAvg || 0);

    const softwareLd = {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: app.title,
      operatingSystem: 'ANDROID',
      applicationCategory: schemaCategory(app.category),
      softwareVersion: String(app.version || '1.0.0'),
      url: pageUrl,
      downloadUrl,
      image: ogImg,
      description: desc,
      ...(fileSize ? { fileSize: String(fileSize) } : {}),
      ...(ratingCount > 0 && ratingAvg > 0
        ? {
            aggregateRating: {
              '@type': 'AggregateRating',
              ratingValue: ratingAvg.toFixed(1),
              ratingCount,
              bestRating: '5',
              worstRating: '1',
            },
          }
        : {}),
      author: {
        '@type': 'Person',
        name: app.developerName || app.developer || store.accountName || 'MiniAppStoreBD',
        url: devUrl,
      },
      publisher: {
        '@type': 'Organization',
        name: `${store.name} (${store.accountName || 'MiniAppStoreBD'})`,
        logo: { '@type': 'ImageObject', url: logoUrl },
      },
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    };

    const breadcrumbLd = {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: store.name, item: `${siteUrl}/` },
        { '@type': 'ListItem', position: 2, name: app.category || 'Apps', item: `${siteUrl}/charts/` },
        { '@type': 'ListItem', position: 3, name: app.title, item: pageUrl },
      ],
    };

    fs.writeFileSync(
      path.join(appDir, 'index.html'),
      ogShell({
        title,
        desc,
        pageUrl,
        ogImg,
        store,
        jsonLd: [softwareLd, breadcrumbLd],
        bodyHtml: `<article class="detail-card"><h1>${esc(app.title)}</h1><p>${esc(desc)}</p></article>`,
      }),
      'utf8'
    );
  }

  // Static /dev/<developerId>/ pages with OG preview & ProfilePage JSON-LD
  for (const dev of devs) {
    const devId = String(dev.developerId).toLowerCase();
    const devDir = path.join(DIST, 'dev', devId);
    fs.mkdirSync(devDir, { recursive: true });
    const pageUrl = `${siteUrl}/dev/${encodeURIComponent(devId)}/`;
    const displayName = dev.displayName || devId;
    const ogImg = resolveDevOgImage(dev, siteUrl, workerBase, defaultOg);
    const title = `${displayName} (@${devId}) — ${store.name}`;
    const desc = String(dev.bio || `Android apps published by ${displayName} on App Store.`).replace(/\s+/g, ' ').trim().slice(0, 180);
    const isAvatar = ogImg.includes('/avatar.jpg');

    const profileLd = {
      '@context': 'https://schema.org',
      '@type': 'ProfilePage',
      url: pageUrl,
      name: title,
      mainEntity: {
        '@type': 'Person',
        name: displayName,
        alternateName: `@${devId}`,
        description: desc,
        image: ogImg,
        url: pageUrl,
        sameAs: [
          dev.website,
          dev.github,
          dev.youtube,
          dev.facebook,
          dev.x,
          dev.telegram,
          dev.instagram,
          dev.linkedin,
        ].filter(isSafeHttpsUrl),
      },
    };

    fs.writeFileSync(
      path.join(devDir, 'index.html'),
      ogShell({
        title,
        desc,
        pageUrl,
        ogImg,
        ogWidth: 1200,
        ogHeight: 630,
        store,
        jsonLd: profileLd,
        bodyHtml: `<article class="dev-hero-card"><h1>${esc(displayName)}</h1><p>${esc(desc)}</p></article>`,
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

  console.log(`Built App Store cleanly: ${published.length} app page(s), ${devs.length} dev page(s), /charts/, /saved/, /settings/, /publish/, /console/.`);
}

main();
