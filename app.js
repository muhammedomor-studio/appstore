// Omor App Store — Public Storefront & Play Store Detail Router
const BASE_PATH = detectBasePath();
const ROOT = document.getElementById('app-root');

const state = {
  store: null,
  apps: [],
  query: '',
  category: 'All',
  lightboxIndex: -1,
  lightboxShots: [],
};

function detectBasePath() {
  const path = window.location.pathname;
  if (path === '/appstore' || path.startsWith('/appstore/')) return '/appstore';
  return '';
}

function withBase(rel) {
  if (!rel) return '';
  if (/^https?:\/\//i.test(rel) || rel.startsWith('data:')) return rel;
  const clean = rel.replace(/^\/+/, '');
  return `${BASE_PATH}/${clean}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(msg) {
  let el = document.getElementById('toast-msg');
  if (el) el.remove();
  el = document.createElement('div');
  el.id = 'toast-msg';
  el.className = 'toast';
  el.setAttribute('role', 'status');
  el.textContent = msg;
  document.body.appendChild(el);
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.remove(), 2600);
}

function parseRoute() {
  let p = window.location.pathname;
  if (BASE_PATH && p.startsWith(BASE_PATH)) p = p.slice(BASE_PATH.length);
  p = p.replace(/\/+$/, '') || '/';
  const apkMatch = p.match(/^\/apk\/([^/]+)$/i);
  if (apkMatch) {
    return { view: 'detail', packageName: decodeURIComponent(apkMatch[1]).toLowerCase() };
  }
  return { view: 'home' };
}

function navigate(url) {
  window.history.pushState({}, '', url);
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function waUrl(text) {
  const phone = (state.store?.whatsapp || '8801949437370').replace(/\D/g, '');
  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
}

function appShareUrl(pkg) {
  const base = (state.store?.siteUrl || `${window.location.origin}${BASE_PATH}`).replace(/\/+$/, '');
  return `${base}/apk/${encodeURIComponent(pkg)}`;
}

function setPageTitle(title) {
  document.title = title;
}

function updateMeta(selector, content) {
  const el = document.querySelector(selector);
  if (el && content) el.setAttribute('content', content);
}

function renderHome() {
  const store = state.store;
  const published = state.apps.filter((a) => a.status !== 'draft');
  const categories = store.categories?.length
    ? store.categories
    : ['All', ...Array.from(new Set(published.map((a) => a.category).filter(Boolean)))];

  const q = state.query.trim().toLowerCase();
  const filtered = published.filter((app) => {
    const catOk = state.category === 'All' || (app.category || '').toLowerCase() === state.category.toLowerCase();
    if (!catOk) return false;
    if (!q) return true;
    return (
      (app.title || '').toLowerCase().includes(q) ||
      (app.packageName || '').toLowerCase().includes(q) ||
      (app.shortDesc || '').toLowerCase().includes(q) ||
      (app.developer || '').toLowerCase().includes(q) ||
      (app.category || '').toLowerCase().includes(q)
    );
  });

  const featured = !q && state.category === 'All'
    ? published.find((a) => a.featured) || null
    : null;

  const listApps = featured
    ? filtered.filter((a) => a.packageName !== featured.packageName)
    : filtered;

  setPageTitle(`${store.name} — Verified Android APK Downloads`);
  updateMeta('meta[name="description"]', store.description);

  ROOT.innerHTML = `
    <section class="store-hero">
      <div class="store-hero-row">
        <div>
          <h1>${escapeHtml(store.name)}</h1>
          <p>${escapeHtml(store.tagline)}</p>
        </div>
        <div class="search-wrap">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="8"></circle>
            <path d="m21 21-4.3-4.3"></path>
          </svg>
          <input
            id="store-search"
            class="search-input"
            type="search"
            placeholder="Search apps or package name..."
            value="${escapeHtml(state.query)}"
            aria-label="Search apps"
          />
        </div>
      </div>
      <div class="filter-bar" role="tablist" aria-label="Categories">
        ${categories.map((cat) => `
          <button
            type="button"
            role="tab"
            aria-selected="${state.category === cat ? 'true' : 'false'}"
            class="filter-tab ${state.category === cat ? 'active' : ''}"
            data-cat="${escapeHtml(cat)}"
          >${escapeHtml(cat)}</button>
        `).join('')}
      </div>
    </section>

    ${featured ? `
      <section class="spotlight" data-open-pkg="${escapeHtml(featured.packageName)}" tabindex="0" role="button" aria-label="Open ${escapeHtml(featured.title)}">
        <div>
          <p class="spotlight-kicker">Featured Release</p>
          <h2>${escapeHtml(featured.title)}</h2>
          <p>${escapeHtml(featured.shortDesc)}</p>
          <div class="spotlight-meta">
            ${escapeHtml(featured.category || 'Android')} · v${escapeHtml(featured.version || '1.0.0')} · ${escapeHtml(featured.size || 'APK')} · ${escapeHtml(featured.minAndroid || 'Android 8.0+')}
          </div>
          <a class="btn btn-light" href="${escapeHtml(withBase(`apk/${featured.packageName}`))}" data-open-pkg="${escapeHtml(featured.packageName)}">
            View &amp; Download
          </a>
        </div>
        <img class="spotlight-icon" src="${escapeHtml(withBase(featured.icon || 'assets/brand-mark.svg'))}" alt="${escapeHtml(featured.title)} icon" />
      </section>
    ` : ''}

    <section>
      <div class="section-head">
        <h2>${state.category === 'All' ? (q ? 'Search Results' : 'All Apps') : escapeHtml(state.category)}</h2>
        <span>${filtered.length} ${filtered.length === 1 ? 'app' : 'apps'}</span>
      </div>

      ${(featured ? listApps : filtered).length === 0 && !featured ? `
        <div class="empty-state">
          <p style="margin:0 0 12px;font-weight:600;color:var(--navy)">No matching apps found.</p>
          <button class="btn btn-outline btn-sm" id="clear-filters" type="button">Reset search</button>
        </div>
      ` : `
        <div class="app-grid">
          ${(featured ? listApps : filtered).map((app) => `
            <article class="app-card" data-open-pkg="${escapeHtml(app.packageName)}" tabindex="0" role="button" aria-label="Open ${escapeHtml(app.title)}">
              <div class="app-card-top">
                <img class="app-icon" src="${escapeHtml(withBase(app.icon || 'assets/brand-mark.svg'))}" alt="${escapeHtml(app.title)} icon" loading="lazy" />
                <div class="app-card-info">
                  <h3 class="app-card-title">${escapeHtml(app.title)}</h3>
                  <p class="app-card-dev">${escapeHtml(app.developer || store.ownerName)}</p>
                </div>
              </div>
              <p class="app-card-desc">${escapeHtml(app.shortDesc)}</p>
              <div class="app-card-meta">
                <span>${escapeHtml(app.category || 'Android')} · v${escapeHtml(app.version || '1.0.0')} · ${escapeHtml(app.size || 'APK')}</span>
                <span class="app-card-cta">${app.downloadUrl ? 'Download' : 'Details'}</span>
              </div>
            </article>
          `).join('')}
        </div>
      `}
    </section>

    <section class="submit-strip">
      <div>
        <h3>Want to publish your Android app here?</h3>
        <p>No account needed to download apps. If you are an independent developer and want your APK listed, message on WhatsApp to get reviewed and published.</p>
      </div>
      <a class="btn btn-wa" href="${escapeHtml(waUrl(store.whatsappSubmissionText || 'Assalamu Alaikum! I would like to list my Android app on Omor App Store.'))}" target="_blank" rel="noopener">
        Contact on WhatsApp
      </a>
    </section>
  `;

  const searchEl = document.getElementById('store-search');
  if (searchEl) {
    searchEl.addEventListener('input', (e) => {
      state.query = e.target.value;
      const pos = e.target.selectionStart;
      renderHome();
      const next = document.getElementById('store-search');
      if (next) {
        next.focus();
        try { next.setSelectionRange(pos, pos); } catch {}
      }
    });
  }

  ROOT.querySelectorAll('[data-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.category = btn.dataset.cat;
      renderHome();
    });
  });

  ROOT.querySelectorAll('[data-open-pkg]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      navigate(withBase(`apk/${el.dataset.openPkg}`));
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        navigate(withBase(`apk/${el.dataset.openPkg}`));
      }
    });
  });

  const clearBtn = document.getElementById('clear-filters');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      state.query = '';
      state.category = 'All';
      renderHome();
    });
  }
}

function renderDetail(pkg) {
  const store = state.store;
  const app = state.apps.find((a) => (a.packageName || '').toLowerCase() === pkg.toLowerCase());

  if (!app) {
    setPageTitle(`App Not Found — ${store.name}`);
    ROOT.innerHTML = `
      <a class="back-link" href="${withBase('')}" data-back="home">← Back to App Store</a>
      <div class="empty-state">
        <h1 style="margin:0 0 8px;font-size:1.4rem;color:var(--navy)">App not found</h1>
        <p style="margin:0 0 20px">No app is registered under package <code class="mono">${escapeHtml(pkg)}</code>.</p>
        <a class="btn btn-primary" href="${withBase('')}" data-back="home">Browse all apps</a>
      </div>
    `;
    ROOT.querySelectorAll('[data-back="home"]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        navigate(withBase(''));
      });
    });
    return;
  }

  const shareUrl = appShareUrl(app.packageName);
  const shareText = `${app.title} — ${app.shortDesc}\nDownload APK: ${shareUrl}`;
  const shots = Array.isArray(app.screenshots) ? app.screenshots.filter(Boolean) : [];
  const releases = Array.isArray(app.releases) ? app.releases : [];

  setPageTitle(`${app.title} APK v${app.version || '1.0.0'} — ${store.name}`);
  updateMeta('meta[name="description"]', app.shortDesc);

  ROOT.innerHTML = `
    <a class="back-link" href="${withBase('')}" data-back="home">← All Apps</a>

    <article class="detail-card">
      <div class="detail-header">
        <img class="detail-icon" src="${escapeHtml(withBase(app.icon || 'assets/brand-mark.svg'))}" alt="${escapeHtml(app.title)} icon" />
        <div class="detail-title-block">
          <h1>${escapeHtml(app.title)}</h1>
          <p class="detail-dev">${escapeHtml(app.developer || store.ownerName)}</p>
          <p class="detail-pkg">${escapeHtml(app.packageName)}</p>
        </div>
      </div>

      <div class="detail-stats">
        <div class="stat-cell">
          <span class="stat-val">v${escapeHtml(app.version || '1.0.0')}</span>
          <span class="stat-lbl">Latest version</span>
        </div>
        <div class="stat-cell">
          <span class="stat-val">${escapeHtml(app.size || 'APK')}</span>
          <span class="stat-lbl">Download size</span>
        </div>
        <div class="stat-cell">
          <span class="stat-val">${escapeHtml(app.minAndroid || 'Android 8.0+')}</span>
          <span class="stat-lbl">Compatibility</span>
        </div>
        <div class="stat-cell">
          <span class="stat-val">${escapeHtml(app.category || 'Android')}</span>
          <span class="stat-lbl">Category</span>
        </div>
      </div>

      <div class="detail-actions">
        ${app.downloadUrl ? `
          <a class="btn btn-primary" href="${escapeHtml(app.downloadUrl)}" target="_blank" rel="noopener">
            Download APK (${escapeHtml(app.size || 'Latest')})
          </a>
        ` : `
          <a class="btn btn-wa" href="${escapeHtml(waUrl(`Assalamu Alaikum! Please share the APK for ${app.title} (${app.packageName}).`))}" target="_blank" rel="noopener">
            APK Coming Soon · Request on WhatsApp
          </a>
        `}
        <button class="btn btn-outline" id="btn-share" type="button">Share App</button>
        <button class="btn btn-outline" id="btn-copy-link" type="button">Copy Link</button>
      </div>

      <div class="share-row">
        <span>Share on:</span>
        <a class="btn btn-wa btn-sm" href="https://wa.me/?text=${encodeURIComponent(shareText)}" target="_blank" rel="noopener">WhatsApp</a>
        <a class="btn btn-fb btn-sm" href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}" target="_blank" rel="noopener">Facebook</a>
        <span style="margin-left:auto" class="mono">${escapeHtml(app.updatedAt || '')}</span>
      </div>
    </article>

    ${shots.length > 0 ? `
      <section class="detail-card">
        <div class="section-head">
          <h2>Screenshots</h2>
          <span>${shots.length} ${shots.length === 1 ? 'image' : 'images'} · Tap to zoom</span>
        </div>
        <div class="shots-strip">
          ${shots.map((src, idx) => `
            <img class="shot-thumb" src="${escapeHtml(withBase(src))}" alt="${escapeHtml(app.title)} screenshot ${idx + 1}" data-shot-idx="${idx}" loading="lazy" />
          `).join('')}
        </div>
      </section>
    ` : ''}

    <div class="detail-grid">
      <div>
        <section class="detail-card">
          <div class="section-head">
            <h2>About this app</h2>
          </div>
          <p class="prose-block">${escapeHtml(app.fullDesc || app.shortDesc)}</p>
        </section>

        ${app.changelog ? `
          <section class="detail-card">
            <div class="section-head">
              <h2>What's new</h2>
              <span>v${escapeHtml(app.version || '1.0.0')}</span>
            </div>
            <p class="prose-block">${escapeHtml(app.changelog)}</p>
          </section>
        ` : ''}

        ${releases.length > 1 ? `
          <section class="detail-card">
            <div class="section-head">
              <h2>Previous Releases</h2>
              <span>${releases.length} builds</span>
            </div>
            ${releases.map((r) => `
              <div class="release-row">
                <div>
                  <strong>v${escapeHtml(r.version)}</strong>
                  <div style="font-size:0.8rem;color:var(--ink-muted)">
                    ${escapeHtml(r.date || '')} · ${escapeHtml(r.size || 'APK')}
                  </div>
                </div>
                ${r.downloadUrl ? `<a class="btn btn-outline btn-sm" href="${escapeHtml(r.downloadUrl)}" target="_blank" rel="noopener">Download</a>` : ''}
              </div>
            `).join('')}
          </section>
        ` : ''}
      </div>

      <aside>
        <section class="detail-card">
          <div class="section-head">
            <h2>App Info</h2>
          </div>
          <dl class="info-list">
            <div class="info-row">
              <dt>Package</dt>
              <dd class="mono">${escapeHtml(app.packageName)}</dd>
            </div>
            <div class="info-row">
              <dt>Version</dt>
              <dd>v${escapeHtml(app.version || '1.0.0')}</dd>
            </div>
            <div class="info-row">
              <dt>Size</dt>
              <dd>${escapeHtml(app.size || 'Pending')}</dd>
            </div>
            <div class="info-row">
              <dt>Requires</dt>
              <dd>${escapeHtml(app.minAndroid || 'Android 8.0+')}</dd>
            </div>
            <div class="info-row">
              <dt>Updated</dt>
              <dd>${escapeHtml(app.updatedAt || '—')}</dd>
            </div>
            ${app.releaseTag ? `
              <div class="info-row">
                <dt>Release tag</dt>
                <dd class="mono">${escapeHtml(app.releaseTag)}</dd>
              </div>
            ` : ''}
            ${app.sha256 ? `
              <div class="info-row">
                <dt>SHA-256</dt>
                <dd>
                  <div class="mono" style="font-size:0.72rem;margin-bottom:6px">${escapeHtml(app.sha256.slice(0, 16))}…${escapeHtml(app.sha256.slice(-12))}</div>
                  <button class="btn btn-outline btn-sm" id="btn-copy-sha" type="button">Copy SHA-256</button>
                </dd>
              </div>
            ` : ''}
          </dl>
        </section>

        <section class="detail-card install-guide">
          <details open>
            <summary>How to install safely</summary>
            <ol>
              <li>Tap <strong>Download APK</strong> to fetch directly from GitHub Releases.</li>
              <li>Open the downloaded file from your browser Downloads list.</li>
              <li>If Android prompts, allow <em>Install unknown apps</em> for your browser.</li>
              <li>Verify the package name matches <code class="mono">${escapeHtml(app.packageName)}</code> and tap Install.</li>
            </ol>
          </details>
        </section>
      </aside>
    </div>
  `;

  ROOT.querySelectorAll('[data-back="home"]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      navigate(withBase(''));
    });
  });

  document.getElementById('btn-copy-link')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast('Share link copied!');
    } catch {
      showToast(shareUrl);
    }
  });

  document.getElementById('btn-share')?.addEventListener('click', async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: `${app.title} APK`, text: app.shortDesc, url: shareUrl });
        return;
      } catch {}
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast('Share link copied!');
    } catch {
      showToast(shareUrl);
    }
  });

  document.getElementById('btn-copy-sha')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(app.sha256);
      showToast('SHA-256 checksum copied!');
    } catch {
      showToast('Could not copy checksum.');
    }
  });

  ROOT.querySelectorAll('[data-shot-idx]').forEach((img) => {
    img.addEventListener('click', () => {
      openLightbox(shots, Number(img.dataset.shotIdx));
    });
  });
}

function openLightbox(shots, startIndex) {
  state.lightboxShots = shots;
  state.lightboxIndex = startIndex;
  renderLightbox();
}

function closeLightbox() {
  document.getElementById('shot-lightbox')?.remove();
  state.lightboxIndex = -1;
}

function renderLightbox() {
  document.getElementById('shot-lightbox')?.remove();
  if (state.lightboxIndex < 0 || !state.lightboxShots.length) return;
  const src = withBase(state.lightboxShots[state.lightboxIndex]);
  const el = document.createElement('div');
  el.id = 'shot-lightbox';
  el.className = 'lightbox';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.innerHTML = `
    <button class="lightbox-btn lightbox-close" type="button" aria-label="Close">×</button>
    ${state.lightboxShots.length > 1 ? `<button class="lightbox-btn lightbox-prev" type="button" aria-label="Previous">‹</button>` : ''}
    <img src="${escapeHtml(src)}" alt="App screenshot ${state.lightboxIndex + 1}" />
    ${state.lightboxShots.length > 1 ? `<button class="lightbox-btn lightbox-next" type="button" aria-label="Next">›</button>` : ''}
  `;
  el.addEventListener('click', (e) => {
    if (e.target === el) closeLightbox();
  });
  el.querySelector('.lightbox-close').addEventListener('click', closeLightbox);
  el.querySelector('.lightbox-prev')?.addEventListener('click', () => {
    state.lightboxIndex = (state.lightboxIndex - 1 + state.lightboxShots.length) % state.lightboxShots.length;
    renderLightbox();
  });
  el.querySelector('.lightbox-next')?.addEventListener('click', () => {
    state.lightboxIndex = (state.lightboxIndex + 1) % state.lightboxShots.length;
    renderLightbox();
  });
  document.body.appendChild(el);
}

window.addEventListener('keydown', (e) => {
  if (state.lightboxIndex < 0) return;
  if (e.key === 'Escape') closeLightbox();
  if (e.key === 'ArrowLeft') {
    state.lightboxIndex = (state.lightboxIndex - 1 + state.lightboxShots.length) % state.lightboxShots.length;
    renderLightbox();
  }
  if (e.key === 'ArrowRight') {
    state.lightboxIndex = (state.lightboxIndex + 1) % state.lightboxShots.length;
    renderLightbox();
  }
});

function render() {
  if (!state.store) return;
  const route = parseRoute();
  if (route.view === 'detail') renderDetail(route.packageName);
  else renderHome();
}

async function init() {
  try {
    const cacheBust = `?v=${Date.now()}`;
    const [storeRes, appsRes] = await Promise.all([
      fetch(withBase(`data/store.json${cacheBust}`)),
      fetch(withBase(`data/apps.json${cacheBust}`)),
    ]);
    if (!storeRes.ok || !appsRes.ok) throw new Error('Failed to load store data');
    state.store = await storeRes.json();
    const rawApps = await appsRes.json();
    state.apps = Array.isArray(rawApps) ? rawApps : [];

    const copy = document.getElementById('footer-copy');
    if (copy) copy.textContent = `© ${new Date().getFullYear()} ${state.store.name} · Direct Android APK Releases`;

    render();
  } catch (err) {
    ROOT.innerHTML = `<div class="notice notice-error">Could not load app catalog. Please refresh the page.</div>`;
    console.error(err);
  }
}

document.addEventListener('click', (e) => {
  const link = e.target.closest('a[data-nav]');
  if (!link) return;
  e.preventDefault();
  navigate(link.getAttribute('data-nav'));
});

window.addEventListener('popstate', render);
init();
