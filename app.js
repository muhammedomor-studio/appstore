// App Store (MiniAppStoreBD) — Public Play Storefront, Detail, Google Login Reviews & Publish Page
import { getLang, setLang, t, catLabel } from './i18n.js';
import {
  watchAuth,
  signInWithGoogle,
  logOut,
  fetchReviewsForApp,
  saveReview,
  deleteReview,
} from './firebase-client.js';

const BASE_PATH = detectBasePath();
const ROOT = document.getElementById('app-root');

const state = {
  lang: getLang(),
  store: null,
  apps: [],
  user: null,
  query: '',
  category: 'All',
  lightboxIndex: -1,
  lightboxShots: [],
  reviews: [],
  reviewsPkg: '',
  reviewLoading: false,
  selectedStars: 0,
  reviewComment: '',
};

function detectBasePath() {
  const path = window.location.pathname;
  if (path === '/appstore' || path.startsWith('/appstore/')) return '/appstore';
  return '';
}

function withBase(rel) {
  if (!rel) return '';
  if (/^https?:\/\//i.test(rel) || rel.startsWith('data:')) return rel;
  return `${BASE_PATH}/${rel.replace(/^\/+/, '')}`;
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
  document.getElementById('toast-msg')?.remove();
  const el = document.createElement('div');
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
  if (p === '/publish') return { view: 'publish' };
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

function appShareUrl(pkg) {
  const base = (state.store?.siteUrl || `${window.location.origin}${BASE_PATH}`).replace(/\/+$/, '');
  return `${base}/apk/${encodeURIComponent(pkg)}`;
}

function renderStarsText(rating) {
  const r = Math.round(Math.max(0, Math.min(5, Number(rating) || 0)));
  return '★'.repeat(r) + '☆'.repeat(5 - r);
}

function formatDate(ts) {
  if (!ts) return '';
  const d = ts.seconds ? new Date(ts.seconds * 1000) : new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function syncChrome() {
  const L = t(state.lang);
  document.documentElement.lang = state.lang;
  document.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.lang === state.lang);
  });
  const copy = document.getElementById('footer-copy');
  if (copy) copy.textContent = L.footerRights(new Date().getFullYear());
  const pubLink = document.getElementById('footer-publish-link');
  if (pubLink) pubLink.textContent = L.footerPublish;

  const slot = document.getElementById('auth-slot');
  if (!slot) return;
  if (state.user) {
    slot.innerHTML = `
      <button type="button" class="avatar-btn" id="hdr-signout" title="${escapeHtml(L.signOut)}">
        ${state.user.photoURL ? `<img src="${escapeHtml(state.user.photoURL)}" alt="" referrerpolicy="no-referrer" />` : ''}
        <span>${escapeHtml(L.signOut)}</span>
      </button>
    `;
    document.getElementById('hdr-signout')?.addEventListener('click', async () => {
      await logOut();
      showToast(L.signOut);
    });
  } else {
    slot.innerHTML = '';
  }
}

function renderHome() {
  const L = t(state.lang);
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

  document.title = `${L.storeName} — ${L.accountName}`;

  ROOT.innerHTML = `
    <section class="store-hero">
      <div class="store-hero-row">
        <div>
          <h1>${escapeHtml(L.heroTitle)}</h1>
          <p>${escapeHtml(L.heroSub)}</p>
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
            placeholder="${escapeHtml(L.searchPlaceholder)}"
            value="${escapeHtml(state.query)}"
            aria-label="${escapeHtml(L.searchPlaceholder)}"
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
          >${escapeHtml(catLabel(cat, state.lang))}</button>
        `).join('')}
      </div>
    </section>

    ${published.length === 0 ? `
      <section class="empty-store">
        <img src="${escapeHtml(withBase('assets/logo.png'))}" alt="MiniAppStoreBD" />
        <h2>${escapeHtml(L.noAppsTitle)}</h2>
        <p>${escapeHtml(L.noAppsDesc)}</p>
      </section>
    ` : `
      ${featured ? `
        <section class="spotlight" data-open-pkg="${escapeHtml(featured.packageName)}" tabindex="0" role="button" aria-label="${escapeHtml(featured.title)}">
          <div>
            <p class="spotlight-kicker">${escapeHtml(L.featured)}</p>
            <h2>${escapeHtml(featured.title)}</h2>
            <p>${escapeHtml(featured.shortDesc)}</p>
            <div class="spotlight-meta">
              ${escapeHtml(catLabel(featured.category || 'Tools', state.lang))} · v${escapeHtml(featured.version || '1.0.0')} · ${escapeHtml(featured.size || 'APK')} · ${escapeHtml(featured.minAndroid || 'Android 8.0+')}
            </div>
            <a class="btn btn-light" href="${escapeHtml(withBase(`apk/${featured.packageName}`))}" data-open-pkg="${escapeHtml(featured.packageName)}">
              ${escapeHtml(featured.downloadUrl ? L.installBtn : L.details)}
            </a>
          </div>
          <img class="spotlight-icon" src="${escapeHtml(withBase(featured.icon || 'assets/logo.png'))}" alt="${escapeHtml(featured.title)}" />
        </section>
      ` : ''}

      <section>
        <div class="section-head">
          <h2>${state.category === 'All' ? escapeHtml(L.allApps) : escapeHtml(catLabel(state.category, state.lang))}</h2>
          <span>${escapeHtml(L.appsCount(filtered.length))}</span>
        </div>

        ${(featured ? listApps : filtered).length === 0 && !featured ? `
          <div class="empty-state">
            <p style="margin:0 0 12px;font-weight:600;color:var(--ink)">${escapeHtml(L.noSearchTitle)}</p>
            <button class="btn btn-outline btn-sm" id="clear-filters" type="button">${escapeHtml(L.resetSearch)}</button>
          </div>
        ` : `
          <div class="app-grid">
            ${(featured ? listApps : filtered).map((app) => `
              <article class="app-card" data-open-pkg="${escapeHtml(app.packageName)}" tabindex="0" role="button" aria-label="${escapeHtml(app.title)}">
                <div class="app-card-top">
                  <img class="app-icon" src="${escapeHtml(withBase(app.icon || 'assets/logo.png'))}" alt="${escapeHtml(app.title)}" loading="lazy" />
                  <div class="app-card-info">
                    <h3 class="app-card-title">${escapeHtml(app.title)}</h3>
                    <p class="app-card-dev">${escapeHtml(app.developer || L.accountName)}</p>
                  </div>
                </div>
                <p class="app-card-desc">${escapeHtml(app.shortDesc)}</p>
                <div class="app-card-meta">
                  <span>${escapeHtml(catLabel(app.category || 'Tools', state.lang))} · v${escapeHtml(app.version || '1.0.0')} · ${escapeHtml(app.size || 'APK')}</span>
                  <span class="app-card-cta">${escapeHtml(app.downloadUrl ? L.download : L.details)}</span>
                </div>
              </article>
            `).join('')}
          </div>
        `}
      </section>
    `}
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

  document.getElementById('clear-filters')?.addEventListener('click', () => {
    state.query = '';
    state.category = 'All';
    renderHome();
  });
}

function renderReviewsSectionHtml(pkg) {
  const L = t(state.lang);
  const reviews = state.reviewsPkg === pkg ? state.reviews : [];
  const count = reviews.length;
  const avg = count ? (reviews.reduce((sum, r) => sum + (Number(r.rating) || 0), 0) / count) : 0;
  const myReview = state.user ? reviews.find((r) => r.userId === state.user.uid) : null;

  return `
    <section class="detail-card" id="reviews-section">
      <div class="section-head">
        <h2>${escapeHtml(L.reviewsTitle)}</h2>
        <span>${escapeHtml(L.reviewCount(count))}</span>
      </div>

      ${count > 0 ? `
        <div class="rating-summary">
          <div class="rating-big">${avg.toFixed(1)}</div>
          <div>
            <div class="stars" aria-label="${avg.toFixed(1)} out of 5">${renderStarsText(avg)}</div>
            <div style="font-size:0.82rem;color:var(--ink-muted)">${escapeHtml(L.reviewCount(count))}</div>
          </div>
        </div>
      ` : ''}

      <div style="margin-bottom:18px;padding-bottom:18px;border-bottom:1px solid var(--surface-muted)">
        ${state.user ? `
          <form id="review-form">
            <label style="font-size:0.86rem;font-weight:600;color:var(--ink)">${escapeHtml(L.yourRating)}</label>
            <div class="star-picker" role="radiogroup" aria-label="${escapeHtml(L.yourRating)}">
              ${[1, 2, 3, 4, 5].map((n) => `
                <button type="button" class="star-btn ${n <= state.selectedStars ? 'filled' : ''}" data-star="${n}" aria-label="${n} stars">★</button>
              `).join('')}
            </div>
            <textarea id="review-comment" class="textarea" style="min-height:84px;margin-bottom:10px" maxlength="1000" placeholder="${escapeHtml(L.reviewPlaceholder)}">${escapeHtml(state.reviewComment)}</textarea>
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
              <button class="btn btn-primary btn-sm" type="submit" id="btn-save-review">${escapeHtml(myReview ? L.updateReview : L.submitReview)}</button>
              ${myReview ? `<button class="btn btn-danger-outline btn-sm" type="button" id="btn-del-review">${escapeHtml(L.deleteReview)}</button>` : ''}
            </div>
          </form>
        ` : `
          <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px">
            <span style="font-size:0.9rem;color:var(--ink-secondary)">${escapeHtml(L.reviewSignInNote)}</span>
            <button class="btn btn-outline btn-sm" type="button" id="btn-review-google">
              ${escapeHtml(L.signInGoogle)}
            </button>
          </div>
        `}
      </div>

      ${state.reviewLoading ? `
        <div class="form-hint">Loading reviews...</div>
      ` : count === 0 ? `
        <div style="font-size:0.9rem;color:var(--ink-muted)">${escapeHtml(L.reviewsEmpty)}</div>
      ` : reviews.map((r) => `
        <div class="review-item">
          <div class="review-head">
            ${r.userPhoto
              ? `<img class="review-avatar" src="${escapeHtml(r.userPhoto)}" alt="" referrerpolicy="no-referrer" />`
              : `<div class="review-avatar"></div>`}
            <div style="min-width:0;flex:1">
              <div style="font-size:0.9rem;font-weight:600;color:var(--ink)">${escapeHtml(r.userName || 'User')}</div>
              <div style="font-size:0.78rem;color:var(--ink-muted)">
                <span class="stars" style="font-size:0.84rem">${renderStarsText(r.rating)}</span>
                · ${escapeHtml(formatDate(r.updatedAt || r.createdAt))}
              </div>
            </div>
          </div>
          ${r.comment ? `<p class="prose-block" style="font-size:0.9rem">${escapeHtml(r.comment)}</p>` : ''}
        </div>
      `).join('')}
    </section>
  `;
}

async function loadReviewsAndBind(pkg) {
  state.reviewLoading = true;
  state.reviewsPkg = pkg;
  try {
    const list = await fetchReviewsForApp(pkg);
    state.reviews = list;
    const mine = state.user ? list.find((r) => r.userId === state.user.uid) : null;
    if (mine) {
      state.selectedStars = Number(mine.rating) || 0;
      state.reviewComment = mine.comment || '';
    } else {
      state.selectedStars = 0;
      state.reviewComment = '';
    }
  } catch {
    state.reviews = [];
  } finally {
    state.reviewLoading = false;
    const container = document.getElementById('reviews-section');
    if (container && state.reviewsPkg === pkg) {
      const tmp = document.createElement('div');
      tmp.innerHTML = renderReviewsSectionHtml(pkg);
      container.replaceWith(tmp.firstElementChild);
      bindReviewEvents(pkg);
    }
  }
}

function bindReviewEvents(pkg) {
  const L = t(state.lang);
  document.getElementById('btn-review-google')?.addEventListener('click', async () => {
    try {
      await signInWithGoogle();
    } catch (err) {
      showToast(err.message);
    }
  });

  document.querySelectorAll('#reviews-section [data-star]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedStars = Number(btn.dataset.star);
      document.querySelectorAll('#reviews-section [data-star]').forEach((b) => {
        b.classList.toggle('filled', Number(b.dataset.star) <= state.selectedStars);
      });
    });
  });

  document.getElementById('review-comment')?.addEventListener('input', (e) => {
    state.reviewComment = e.target.value;
  });

  document.getElementById('review-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.selectedStars < 1 || state.selectedStars > 5) {
      showToast(L.reviewPickStar);
      return;
    }
    const btn = document.getElementById('btn-save-review');
    if (btn) btn.disabled = true;
    try {
      await saveReview({
        packageName: pkg,
        rating: state.selectedStars,
        comment: state.reviewComment,
      });
      showToast(L.reviewSaved);
      await loadReviewsAndBind(pkg);
    } catch (err) {
      showToast(`Error: ${err.message}`);
      if (btn) btn.disabled = false;
    }
  });

  document.getElementById('btn-del-review')?.addEventListener('click', async () => {
    try {
      await deleteReview(pkg);
      state.selectedStars = 0;
      state.reviewComment = '';
      showToast(L.reviewDeleted);
      await loadReviewsAndBind(pkg);
    } catch (err) {
      showToast(`Error: ${err.message}`);
    }
  });
}

function renderDetail(pkg) {
  const L = t(state.lang);
  const app = state.apps.find((a) => (a.packageName || '').toLowerCase() === pkg.toLowerCase());

  if (!app) {
    document.title = `${L.storeName} — ${L.accountName}`;
    ROOT.innerHTML = `
      <a class="back-link" href="${withBase('')}" data-back="home">← ${escapeHtml(L.backToStore)}</a>
      <div class="empty-state">
        <h1 style="margin:0 0 8px;font-size:1.35rem;color:var(--ink)">${escapeHtml(L.noSearchTitle)}</h1>
        <p style="margin:0 0 18px"><code class="mono">${escapeHtml(pkg)}</code></p>
        <a class="btn btn-primary" href="${withBase('')}" data-back="home">${escapeHtml(L.backToStore)}</a>
      </div>
    `;
    ROOT.querySelectorAll('[data-back="home"]').forEach((el) => {
      el.addEventListener('click', (e) => { e.preventDefault(); navigate(withBase('')); });
    });
    return;
  }

  const shareUrl = appShareUrl(app.packageName);
  const shareText = `${app.title} — ${app.shortDesc}\n${shareUrl}`;
  const shots = Array.isArray(app.screenshots) ? app.screenshots.filter(Boolean) : [];
  const releases = Array.isArray(app.releases) ? app.releases : [];

  document.title = `${app.title} APK v${app.version || '1.0.0'} — ${L.storeName}`;

  ROOT.innerHTML = `
    <a class="back-link" href="${withBase('')}" data-back="home">← ${escapeHtml(L.backToStore)}</a>

    <article class="detail-card">
      <div class="detail-header">
        <img class="detail-icon" src="${escapeHtml(withBase(app.icon || 'assets/logo.png'))}" alt="${escapeHtml(app.title)}" />
        <div class="detail-title-block">
          <h1>${escapeHtml(app.title)}</h1>
          <p class="detail-dev">${escapeHtml(app.developer || L.accountName)}</p>
          <p class="detail-pkg">${escapeHtml(app.packageName)}</p>
        </div>
      </div>

      <div class="detail-stats">
        <div class="stat-cell">
          <span class="stat-val">v${escapeHtml(app.version || '1.0.0')}</span>
          <span class="stat-lbl">${escapeHtml(L.versionLabel)}</span>
        </div>
        <div class="stat-cell">
          <span class="stat-val">${escapeHtml(app.size || 'APK')}</span>
          <span class="stat-lbl">${escapeHtml(L.sizeLabel)}</span>
        </div>
        <div class="stat-cell">
          <span class="stat-val">${escapeHtml(app.minAndroid || 'Android 8.0+')}</span>
          <span class="stat-lbl">${escapeHtml(L.requiresLabel)}</span>
        </div>
        <div class="stat-cell">
          <span class="stat-val">${escapeHtml(catLabel(app.category || 'Tools', state.lang))}</span>
          <span class="stat-lbl">${escapeHtml(L.categoryLabel)}</span>
        </div>
      </div>

      <div class="detail-actions">
        ${app.downloadUrl ? `
          <a class="btn btn-primary" href="${escapeHtml(app.downloadUrl)}" target="_blank" rel="noopener">
            ${escapeHtml(L.installBtn)} (${escapeHtml(app.size || 'APK')})
          </a>
        ` : `
          <button class="btn btn-outline" type="button" disabled>${escapeHtml(L.comingSoonBtn)}</button>
        `}
        <button class="btn btn-outline" id="btn-share" type="button">${escapeHtml(L.shareApp)}</button>
        <button class="btn btn-outline" id="btn-copy-link" type="button">${escapeHtml(L.copyLink)}</button>
      </div>

      <div class="share-row">
        <span>${escapeHtml(L.shareOn)}:</span>
        <a class="btn btn-wa btn-sm" href="https://wa.me/?text=${encodeURIComponent(shareText)}" target="_blank" rel="noopener">WhatsApp</a>
        <a class="btn btn-fb btn-sm" href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}" target="_blank" rel="noopener">Facebook</a>
        <span style="margin-left:auto" class="mono">${escapeHtml(app.updatedAt || '')}</span>
      </div>
    </article>

    ${shots.length > 0 ? `
      <section class="detail-card">
        <div class="section-head">
          <h2>${escapeHtml(L.screenshots)}</h2>
          <span>${shots.length} · ${escapeHtml(L.tapZoom)}</span>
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
          <div class="section-head"><h2>${escapeHtml(L.aboutApp)}</h2></div>
          <p class="prose-block">${escapeHtml(app.fullDesc || app.shortDesc)}</p>
        </section>

        ${app.changelog ? `
          <section class="detail-card">
            <div class="section-head">
              <h2>${escapeHtml(L.whatsNew)}</h2>
              <span>v${escapeHtml(app.version || '1.0.0')}</span>
            </div>
            <p class="prose-block">${escapeHtml(app.changelog)}</p>
          </section>
        ` : ''}

        ${renderReviewsSectionHtml(app.packageName)}

        ${releases.length > 1 ? `
          <section class="detail-card">
            <div class="section-head"><h2>${escapeHtml(L.previousReleases)}</h2></div>
            ${releases.map((r) => `
              <div class="release-row">
                <div>
                  <strong>v${escapeHtml(r.version)}</strong>
                  <div style="font-size:0.8rem;color:var(--ink-muted)">${escapeHtml(r.date || '')} · ${escapeHtml(r.size || 'APK')}</div>
                </div>
                ${r.downloadUrl ? `<a class="btn btn-outline btn-sm" href="${escapeHtml(r.downloadUrl)}" target="_blank" rel="noopener">${escapeHtml(L.download)}</a>` : ''}
              </div>
            `).join('')}
          </section>
        ` : ''}
      </div>

      <aside>
        <section class="detail-card">
          <div class="section-head"><h2>${escapeHtml(L.appInfo)}</h2></div>
          <dl class="info-list">
            <div class="info-row"><dt>${escapeHtml(L.packageLabel)}</dt><dd class="mono">${escapeHtml(app.packageName)}</dd></div>
            <div class="info-row"><dt>${escapeHtml(L.versionLabel)}</dt><dd>v${escapeHtml(app.version || '1.0.0')}</dd></div>
            <div class="info-row"><dt>${escapeHtml(L.sizeLabel)}</dt><dd>${escapeHtml(app.size || '—')}</dd></div>
            <div class="info-row"><dt>${escapeHtml(L.requiresLabel)}</dt><dd>${escapeHtml(app.minAndroid || 'Android 8.0+')}</dd></div>
            <div class="info-row"><dt>${escapeHtml(L.updatedLabel)}</dt><dd>${escapeHtml(app.updatedAt || '—')}</dd></div>
            ${app.releaseTag ? `<div class="info-row"><dt>${escapeHtml(L.releaseTagLabel)}</dt><dd class="mono">${escapeHtml(app.releaseTag)}</dd></div>` : ''}
            ${app.sha256 ? `
              <div class="info-row">
                <dt>SHA-256</dt>
                <dd>
                  <div class="mono" style="font-size:0.72rem;margin-bottom:6px">${escapeHtml(app.sha256.slice(0, 14))}…${escapeHtml(app.sha256.slice(-10))}</div>
                  <button class="btn btn-outline btn-sm" id="btn-copy-sha" type="button">${escapeHtml(L.copySha)}</button>
                </dd>
              </div>
            ` : ''}
          </dl>
        </section>

        <section class="detail-card install-guide">
          <details open>
            <summary>${escapeHtml(L.installGuideTitle)}</summary>
            <ol>${L.installSteps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ol>
          </details>
        </section>
      </aside>
    </div>
  `;

  ROOT.querySelectorAll('[data-back="home"]').forEach((el) => {
    el.addEventListener('click', (e) => { e.preventDefault(); navigate(withBase('')); });
  });

  document.getElementById('btn-copy-link')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(shareUrl); showToast(L.linkCopied); } catch { showToast(shareUrl); }
  });

  document.getElementById('btn-share')?.addEventListener('click', async () => {
    if (navigator.share) {
      try { await navigator.share({ title: `${app.title} APK`, text: app.shortDesc, url: shareUrl }); return; } catch {}
    }
    try { await navigator.clipboard.writeText(shareUrl); showToast(L.linkCopied); } catch { showToast(shareUrl); }
  });

  document.getElementById('btn-copy-sha')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(app.sha256); showToast(L.shaCopied); } catch {}
  });

  ROOT.querySelectorAll('[data-shot-idx]').forEach((img) => {
    img.addEventListener('click', () => openLightbox(shots, Number(img.dataset.shotIdx)));
  });

  bindReviewEvents(app.packageName);
  loadReviewsAndBind(app.packageName);
}

function renderPublish() {
  const L = t(state.lang);
  document.title = `${L.footerPublish} — ${L.storeName}`;
  ROOT.innerHTML = `
    <a class="back-link" href="${withBase('')}" data-back="home">← ${escapeHtml(L.backToStore)}</a>

    <section class="publish-hero">
      <h1>${escapeHtml(L.pubTitle)}</h1>
      <p style="margin:0 0 20px;color:var(--ink-secondary);max-width:65ch">${escapeHtml(L.pubSub)}</p>
      <a class="btn btn-primary" href="${withBase('developer/')}">${escapeHtml(L.pubOpenConsole)}</a>
    </section>

    <section>
      <div class="section-head"><h2>${escapeHtml(L.pubStepsTitle)}</h2></div>
      <div class="steps-grid">
        ${L.pubSteps.map((s) => `
          <div class="step-card">
            <h3>${escapeHtml(s.t)}</h3>
            <p>${escapeHtml(s.d)}</p>
          </div>
        `).join('')}
      </div>
    </section>

    <section class="ghbuilder-card">
      <div>
        <h3>${escapeHtml(L.ghBuilderTitle)}</h3>
        <p>${escapeHtml(L.ghBuilderDesc)}</p>
      </div>
      <a class="btn btn-light" href="https://ghbuilder.web.app/" target="_blank" rel="noopener">
        ${escapeHtml(L.ghBuilderBtn)} →
      </a>
    </section>

    <section class="detail-card">
      <div class="section-head"><h2>${escapeHtml(L.termsTitle)}</h2></div>
      <ul class="policy-list">
        ${L.termsItems.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}
      </ul>
    </section>

    <section class="detail-card">
      <div class="section-head"><h2>${escapeHtml(L.privacyTitle)}</h2></div>
      <ul class="policy-list">
        ${L.privacyItems.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}
      </ul>
    </section>
  `;

  ROOT.querySelectorAll('[data-back="home"]').forEach((el) => {
    el.addEventListener('click', (e) => { e.preventDefault(); navigate(withBase('')); });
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
  const el = document.createElement('div');
  el.id = 'shot-lightbox';
  el.className = 'lightbox';
  el.innerHTML = `
    <button class="lightbox-btn lightbox-close" type="button" aria-label="Close">×</button>
    ${state.lightboxShots.length > 1 ? `<button class="lightbox-btn lightbox-prev" type="button" aria-label="Previous">‹</button>` : ''}
    <img src="${escapeHtml(withBase(state.lightboxShots[state.lightboxIndex]))}" alt="Screenshot" />
    ${state.lightboxShots.length > 1 ? `<button class="lightbox-btn lightbox-next" type="button" aria-label="Next">›</button>` : ''}
  `;
  el.addEventListener('click', (e) => { if (e.target === el) closeLightbox(); });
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

function render() {
  syncChrome();
  if (!state.store) return;
  const route = parseRoute();
  if (route.view === 'detail') renderDetail(route.packageName);
  else if (route.view === 'publish') renderPublish();
  else renderHome();
}

async function init() {
  document.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.lang = setLang(btn.dataset.lang);
      render();
    });
  });

  document.addEventListener('click', (e) => {
    const link = e.target.closest('a[data-nav]');
    if (!link) return;
    e.preventDefault();
    navigate(link.getAttribute('data-nav'));
  });

  window.addEventListener('popstate', render);

  try {
    const cb = `?v=${Date.now()}`;
    const [storeRes, appsRes] = await Promise.all([
      fetch(withBase(`data/store.json${cb}`)),
      fetch(withBase(`data/apps.json${cb}`)),
    ]);
    if (!storeRes.ok || !appsRes.ok) throw new Error('Failed to load catalog');
    state.store = await storeRes.json();
    const rawApps = await appsRes.json();
    state.apps = Array.isArray(rawApps) ? rawApps : [];
    render();
  } catch (err) {
    ROOT.innerHTML = `<div class="notice notice-error">Could not load App Store catalog. Please refresh.</div>`;
    console.error(err);
  }

  watchAuth((user) => {
    state.user = user || null;
    syncChrome();
    const route = parseRoute();
    if (route.view === 'detail' && state.apps.length > 0) {
      loadReviewsAndBind(route.packageName);
    }
  }).catch(() => {});
}

init();
