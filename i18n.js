// Complete bilingual UI strings (English default, Bengali toggleable) for App Store (MiniAppStoreBD)
const LANG_KEY = 'miniappstorebd_lang';
const THEME_KEY = 'miniappstorebd_theme';

export function getLang() {
  try { return localStorage.getItem(LANG_KEY) === 'bn' ? 'bn' : 'en'; } catch { return 'en'; }
}
export function setLang(lang) {
  const clean = lang === 'bn' ? 'bn' : 'en';
  try { localStorage.setItem(LANG_KEY, clean); } catch {}
  document.documentElement.lang = clean;
  return clean;
}
export function getTheme() {
  try { return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
}
export function setTheme(theme) {
  const clean = theme === 'dark' ? 'dark' : 'light';
  try { localStorage.setItem(THEME_KEY, clean); } catch {}
  document.documentElement.setAttribute('data-theme', clean);
  return clean;
}
export function themeIconSvg(theme) {
  if (theme === 'dark') {
    return '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2v2.2M12 19.8V22M4.93 4.93l1.56 1.56M17.51 17.51l1.56 1.56M2 12h2.2M19.8 12H22M4.93 19.07l1.56-1.56M17.51 6.49l1.56-1.56"/></svg>';
  }
  return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
}
export function verifiedBadgeHtml(title = 'Verified') {
  const safe = String(title || 'Verified').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<span class="verified-mark" title="${safe}" aria-label="${safe}"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M22.5 12.5c0-1.58-.875-2.95-2.148-3.6.152-.435.248-.9.248-1.4 0-2.21-1.79-4-4-4-.5 0-.965.1-1.4.248C14.55 2.475 13.18 1.6 11.6 1.6c-1.58 0-2.95.875-3.6 2.148-.435-.152-.9-.248-1.4-.248-2.21 0-4 1.79-4 4 0 .5.1.965.248 1.4C1.475 9.55.6 10.92.6 12.5c0 1.58.875 2.95 2.148 3.6-.152.435-.248.9-.248 1.4 0 2.21 1.79 4 4 4 .5 0 .965-.1 1.4-.248.65 1.273 2.02 2.148 3.6 2.148 1.58 0 2.95-.875 3.6-2.148.435.152.9.248 1.4.248 2.21 0 4-1.79 4-4 0-.5-.1-.965-.248-1.4 1.273-.65 2.148-2.02 2.148-3.6z" fill="#26A5E4"/><path fill-rule="evenodd" clip-rule="evenodd" d="M9.86 15.17L6.69 12c-0.39-0.39-1.02-0.39-1.41 0c-0.39 0.39-0.39 1.02 0 1.41l3.88 3.88c0.39 0.39 1.02 0.39 1.41 0l7.78-7.78c0.39-0.39 0.39-1.02 0-1.41c-0.39-0.39-1.02-0.39-1.41 0L9.86 15.17z" fill="#ffffff"/></svg></span>`;
}
export function toggleThemeAnimated(nextTheme, event = null, originEl = null, onApplied = null) {
  const target = nextTheme === 'dark' ? 'dark' : 'light';
  const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  const toDark = target === 'dark';

  const reduceMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const rect = originEl?.getBoundingClientRect?.();
  const x = rect ? (rect.left + rect.width / 2) : (event?.clientX ?? window.innerWidth - 40);
  const y = rect ? (rect.top + rect.height / 2) : (event?.clientY ?? 28);
  const endRadius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));

  const applyNow = () => {
    setTheme(target);
    if (onApplied) onApplied(target);
  };

  if (current === target || reduceMotion) {
    applyNow();
    return target;
  }

  // Native View Transitions API — crisp Telegram-style circular expand (to dark) & shrink (to light)
  if (typeof document.startViewTransition === 'function') {
    const root = document.documentElement;
    root.classList.add('theme-vt', toDark ? 'theme-vt-dark' : 'theme-vt-light');
    try {
      const transition = document.startViewTransition(() => {
        applyNow();
      });
      transition.ready.then(() => {
        const clip = [`circle(0px at ${x}px ${y}px)`, `circle(${endRadius}px at ${x}px ${y}px)`];
        document.documentElement.animate(
          { clipPath: toDark ? clip : [...clip].reverse() },
          {
            duration: 480,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            pseudoElement: toDark ? '::view-transition-new(root)' : '::view-transition-old(root)',
            fill: 'both',
          }
        );
      }).catch(() => {});
      transition.finished.finally(() => {
        root.classList.remove('theme-vt', 'theme-vt-dark', 'theme-vt-light');
      });
      return target;
    } catch {
      root.classList.remove('theme-vt', 'theme-vt-dark', 'theme-vt-light');
    }
  }

  // Fallback circular ripple overlay for older browsers without View Transitions API
  const wave = document.createElement('div');
  wave.className = 'theme-wave-fallback';
  wave.style.background = toDark ? '#0f1115' : '#f6f8fa';
  wave.style.left = `${x}px`;
  wave.style.top = `${y}px`;
  wave.style.width = `${endRadius * 2}px`;
  wave.style.height = `${endRadius * 2}px`;
  document.body.appendChild(wave);
  requestAnimationFrame(() => {
    wave.classList.add('expand');
    setTimeout(() => applyNow(), 180);
    setTimeout(() => wave.remove(), 460);
  });
  return target;
}

export const CATEGORY_LABELS = {
  All: { en: 'All', bn: 'সব' },
  Productivity: { en: 'Productivity', bn: 'প্রোডাক্টিভিটি' },
  Media: { en: 'Media', bn: 'মিডিয়া' },
  Tools: { en: 'Tools', bn: 'টুলস' },
  Utilities: { en: 'Utilities', bn: 'ইউটিলিটি' },
  Education: { en: 'Education', bn: 'শিক্ষা' },
  Islamic: { en: 'Islamic', bn: 'ইসলামিক' },
  Games: { en: 'Games', bn: 'গেমস' },
};

export const REPORT_REASONS = {
  gambling: { en: 'Gambling / Betting', bn: 'জুয়া / বেটিং' },
  adult: { en: 'Adult / Pornography', bn: 'অশ্লীল / পর্নোগ্রাফি' },
  malware: { en: 'Malware / Scam', bn: 'ম্যালওয়্যার / প্রতারণা' },
  copyright: { en: 'Copyright / Impersonation', bn: 'কপিরাইট / নকল অ্যাপ' },
  broken: { en: 'Broken APK / Link', bn: 'ভাঙা APK বা লিংক' },
};

export const DEFAULT_TERMS = {
  en: [
    'Original & authorized apps only: You must own the rights or have permission to distribute every APK submitted.',
    'Unique package name: Only one app per Android package name (e.g. com.author.app) is allowed on App Store.',
    'Zero tolerance for gambling & adult content: Apps promoting gambling, betting, casino, pornography, malware, or scams are permanently removed and banned.',
    'Review process: Every submission undergoes review (typically 5–7 minutes) before going live.',
    'Enforcement: MiniAppStoreBD may remove any app or ban any developer account that violates these terms.',
  ].join('\n'),
  bn: [
    'শুধু নিজস্ব বা অনুমোদিত অ্যাপ: যে APK সাবমিট করবেন তার বৈধ মালিকানা বা বিতরণের অনুমতি আপনার থাকতে হবে।',
    'ইউনিক প্যাকেজ নাম: একই অ্যান্ড্রয়েড প্যাকেজ নামে (যেমন com.author.app) শুধুমাত্র একটি অ্যাপ থাকতে পারবে।',
    'জুয়া ও পর্ন নিষিদ্ধ: জুয়া, বেটিং, ক্যাসিনো, পর্নোগ্রাফি, ম্যালওয়্যার বা প্রতারণামূলক অ্যাপ স্থায়ীভাবে ডিলিট ও ব্যান করা হবে।',
    'রিভিউ প্রক্রিয়া: প্রতিটি অ্যাপ প্রকাশের আগে রিভিউ করা হয় (সাধারণত ৫–৭ মিনিট সময় লাগে)।',
    'নীতিমালা প্রয়োগ: নীতিমালা ভঙ্গ করলে যেকোনো অ্যাপ বা ডেভেলপার অ্যাকাউন্ট বাতিল করার অধিকার MiniAppStoreBD সংরক্ষণ করে।',
  ].join('\n'),
};

export const DEFAULT_PRIVACY = {
  en: [
    'No login to download: Anyone can browse, read reviews, and download Android APKs without an account.',
    'Google Sign-In: Developers and reviewers can sign in easily with their Google account.',
    'Private contact protection: Developer contact details remain private and are never shown publicly.',
    'User preferences: Your language, theme, and saved apps stay conveniently set on your device.',
    'Data control: You can edit or delete your reviews and developer profile details at any time.',
  ].join('\n'),
  bn: [
    'ডাউনলোডে লগইন লাগে না: যে কেউ অ্যাকাউন্ট ছাড়াই অ্যাপ দেখতে, রিভিউ পড়তে ও APK ডাউনলোড করতে পারবেন।',
    'Google লগইন: ডেভেলপার ও রিভিউদাতারা সহজেই Google অ্যাকাউন্ট দিয়ে লগইন করতে পারবেন।',
    'ব্যক্তিগত তথ্যের সুরক্ষা: ডেভেলপারের ব্যক্তিগত যোগাযোগ তথ্য গোপন রাখা হয় এবং পাবলিকলি দেখানো হয় না।',
    'পছন্দসমূহ সংরক্ষণ: ভাষা, থিম এবং সেভড অ্যাপগুলো আপনার ডিভাইসে সুবিধাজনকভাবে থাকে।',
    'তথ্য নিয়ন্ত্রণ: যেকোনো সময় আপনার রিভিউ বা প্রোফাইল তথ্য পরিবর্তন ও মুছতে পারবেন।',
  ].join('\n'),
};

export const STRINGS = {
  en: {
    storeName: 'App Store',
    accountName: 'MiniAppStoreBD',
    tabDiscover: 'Home',
    tabCharts: 'Top charts',
    tabSaved: 'Saved',
    tabSettings: 'Settings',
    tabPublish: 'Publish',
    searchPlaceholder: 'Search apps, developers, package...',
    heroTitle: 'Discover Android apps',
    heroSub: 'Reviewed community APK downloads with no login required.',
    featured: 'Featured',
    featuredSub: 'Latest 3 published apps',
    editorsPick: "Editor's pick",
    allApps: 'All apps',
    appsCount: (n) => `${n} ${n === 1 ? 'app' : 'apps'}`,
    noAppsTitle: 'No apps published yet',
    noAppsDesc: 'The catalog is clean and ready. Reviewed Android APKs will appear here once approved.',
    noSearchTitle: 'No matching apps found',
    noSavedTitle: 'No saved apps yet',
    noSavedDesc: 'Tap Save on any app page to bookmark it on this device.',
    resetSearch: 'Reset search',
    sortMostDl: 'Most downloaded',
    sortTopRated: 'Top rated',
    sortMostReviewed: 'Most reviewed',
    sortTrending: 'Popular',
    sortNewest: 'Newest',
    installBtn: 'Install APK',
    downloading: 'Downloading',
    downloadDone: 'Download complete!',
    directFallback: 'Opening direct APK download...',
    comingSoonBtn: 'APK Coming Soon',
    saveBtn: 'Save',
    savedBtn: 'Saved',
    download: 'Download',
    downloadsLabel: 'Downloads',
    details: 'Details',
    backToStore: 'Back',
    versionLabel: 'Version',
    sizeLabel: 'Size',
    requiresLabel: 'Android',
    categoryLabel: 'Category',
    ratingLabel: 'Rating',
    updatedLabel: 'Updated',
    packageLabel: 'Package',
    shareApp: 'Share',
    qrBtn: 'QR Code',
    copyLink: 'Copy link',
    linkCopied: 'Link copied!',
    shareOn: 'Share on',
    screenshots: 'Screenshots',
    tapZoom: 'Tap to zoom',
    aboutApp: 'About this app',
    dataSafety: 'App safety',
    offlineReady: 'Works offline',
    noAdsBadge: 'No ads',
    internetNeeded: 'Internet may be required',
    whatsNew: "What's new",
    similarApps: 'Similar apps',
    moreByDev: 'More from this developer',
    appInfo: 'App info',
    copySha: 'Copy SHA-256',
    shaCopied: 'SHA-256 copied!',
    updateAvail: 'New version available!',
    reportApp: 'Report app',
    reportSent: 'Report submitted for review.',
    installGuideTitle: 'How to install safely',
    installSteps: [
      'Tap Install APK to download the file.',
      'Open the APK from your browser downloads.',
      'Allow "Install unknown apps" for your browser if prompted.',
      'Check the package name matches before installing.',
    ],
    reviewsTitle: 'Ratings & reviews',
    reviewsEmpty: 'No reviews yet. Be the first to review.',
    reviewCount: (n) => `${n} ${n === 1 ? 'review' : 'reviews'}`,
    reviewSignInNote: 'Sign in with Google to write a review.',
    signInGoogle: 'Sign in with Google',
    signOut: 'Sign out',
    yourRating: 'Your rating',
    reviewPlaceholder: 'Share your experience (optional)',
    submitReview: 'Post review',
    updateReview: 'Update review',
    deleteReview: 'Delete',
    helpful: 'Helpful',
    devReplyLabel: 'Developer reply',
    replyBtn: 'Reply',
    reviewSaved: 'Review saved!',
    reviewDeleted: 'Review deleted.',
    reviewPickStar: 'Please choose 1–5 stars.',
    verifiedDev: 'Verified developer',
    devAppsTitle: 'Published apps',
    devNoApps: 'No published apps yet.',
    shareProfile: 'Share profile',
    verifiedApk: 'Reviewed APK',
    dlConsentTitle: 'Allow APK Downloads?',
    dlConsentBody: 'App Store will download reviewed Android APK files directly to your device. After allowing once, future downloads start instantly with one tap.',
    dlConsentNote: 'Tip: Android may ask once to allow "Install unknown apps" for your browser when opening the APK.',
    dlConsentAllow: 'Allow & Download',
    dlConsentCancel: 'Cancel',
    settingsTitle: 'Settings',
    settingsAccount: 'Account',
    settingsSignInSub: 'Sign in with Google to rate apps, sync reviews, or create a Developer ID. No login needed to download.',
    settingsDeveloper: 'Developer & Publishing',
    settingsPrefs: 'Preferences',
    settingsTheme: 'Dark mode',
    settingsLang: 'Language',
    settingsCommunity: 'Community',
    settingsLegal: 'Legal & Info',
    settingsAbout: 'About App Store',
    settingsAboutBody: 'App Store (MiniAppStoreBD) · Beta — Fast, clean, reviewed community Android APK downloads with no login required.',
    settingsDlReset: 'Download permission',
    settingsDlAllowed: 'Allowed (1-tap download)',
    settingsDlAsk: 'Ask before first download',
    settingsResetBtn: 'Reset',
    footerPublish: 'Publish your app',
    footerFeedback: 'Feedback',
    footerTerms: 'Terms',
    footerPrivacy: 'Privacy',
    footerContact: 'Contact',
    footerReport: 'Report',
    footerTelegram: 'Telegram channel',
    footerWhatsapp: 'WhatsApp group',
    feedbackTitle: 'Developer Feedback',
    feedbackSub: 'Share bugs, feature ideas, or improvements to help make App Store better.',
    feedbackDevOnly: 'Only registered developer accounts can send feedback.',
    feedbackOpenConsole: 'Create / Open Developer Account',
    feedbackSent: 'Thank you! Your feedback has been sent.',
    feedbackPlaceholder: 'Write your feedback or feature idea (min 5 chars)...',
    feedbackSubmit: 'Send Feedback',
    footerRights: (yr) => `© ${yr} MiniAppStoreBD · App Store`,
    maintenanceTitle: 'Store under maintenance',
    maintenanceDesc: 'We are performing quick updates. Please check back shortly.',
    pubTitle: 'Publish your app',
    pubSub: 'Submit your Android APK to App Store (MiniAppStoreBD). Every app is reviewed before going live.',
    pubOpenConsole: 'Open Developer Console',
    pubStepsTitle: 'How it works',
    pubSteps: [
      { t: '1. Sign in & create profile', d: 'Log in with Google, pick your unique username, avatar, bio, and social links.' },
      { t: '2. Submit your APK', d: 'Provide unique package name, compressed icon/screenshots, APK file or link, and version info.' },
      { t: '3. Review (5–7 minutes)', d: 'Every submission stays under review (typically 5–7 minutes) before going live with share previews.' },
    ],
    ghBuilderTitle: "No computer? Build your APK online",
    ghBuilderDesc: 'If you do not have a PC, we recommend building your Android APK directly using GH Builder.',
    ghBuilderBtn: 'Open GH Builder',
    termsTitle: 'Terms & Conditions',
    privacyTitle: 'Privacy Policy',
    underReviewNotice: 'Under review (typically 5–7 minutes)',
    consoleTitle: 'Developer Console',
    adminTitle: 'Admin Console',
    submitNewBtn: 'Submit App',
    submitUpdateBtn: 'Submit Update',
    updateBannerTitle: (n) => `${n} saved app${n > 1 ? 's have' : ' has'} an update`,
    updateBannerBtn: 'View updates',
    markUpdated: 'Mark updated',
    versionHistoryTitle: 'Version history',
    currentBadge: 'Latest',
    downloadVer: 'Download',
    followDev: 'Follow',
    followingDev: 'Following',
    followersCount: (n) => `${n} follower${n === 1 ? '' : 's'}`,
    signInToFollow: 'Sign in with Google to follow this developer.',
    tgAlertsBtn: 'Telegram alerts',
  },
  bn: {
    storeName: 'App Store',
    accountName: 'MiniAppStoreBD',
    tabDiscover: 'হোম',
    tabCharts: 'টপ চার্ট',
    tabSaved: 'সেভড',
    tabSettings: 'সেটিংস',
    tabPublish: 'পাবলিশ',
    searchPlaceholder: 'অ্যাপ, ডেভেলপার বা প্যাকেজ...',
    heroTitle: 'অ্যান্ড্রয়েড অ্যাপ খুঁজুন',
    heroSub: 'কোনো লগইন ছাড়াই রিভিউকৃত কমিউনিটি APK ডাউনলোড করুন।',
    featured: 'ফিচার্ড',
    featuredSub: 'সর্বশেষ ৩টি প্রকাশিত অ্যাপ',
    editorsPick: 'এডিটরস পিক',
    allApps: 'সব অ্যাপ',
    appsCount: (n) => `${n}টি অ্যাপ`,
    noAppsTitle: 'এখনো কোনো অ্যাপ নেই',
    noAppsDesc: 'স্টোরটি সম্পূর্ণ পরিষ্কার ও প্রস্তুত। অনুমোদিত অ্যান্ড্রয়েড APK এখানে দেখা যাবে।',
    noSearchTitle: 'কোনো অ্যাপ পাওয়া যায়নি',
    noSavedTitle: 'কোনো সেভড অ্যাপ নেই',
    noSavedDesc: 'যেকোনো অ্যাপে Save ট্যাপ করলে এখানে জমা থাকবে।',
    resetSearch: 'সার্চ রিসেট',
    sortMostDl: 'সবচেয়ে ডাউনলোড',
    sortTopRated: 'সর্বোচ্চ রেটিং',
    sortMostReviewed: 'সর্বোচ্চ রিভিউ',
    sortTrending: 'জনপ্রিয়',
    sortNewest: 'নতুন',
    installBtn: 'APK ইনস্টল করুন',
    downloading: 'ডাউনলোড হচ্ছে',
    downloadDone: 'ডাউনলোড সম্পন্ন!',
    directFallback: 'সরাসরি APK ডাউনলোড শুরু হচ্ছে...',
    comingSoonBtn: 'শীঘ্রই আসছে',
    saveBtn: 'সেভ',
    savedBtn: 'সেভড',
    download: 'ডাউনলোড',
    downloadsLabel: 'ডাউনলোড',
    details: 'বিস্তারিত',
    backToStore: 'পিছনে',
    versionLabel: 'ভার্সন',
    sizeLabel: 'সাইজ',
    requiresLabel: 'অ্যান্ড্রয়েড',
    categoryLabel: 'ক্যাটাগরি',
    ratingLabel: 'রেটিং',
    updatedLabel: 'আপডেট',
    packageLabel: 'প্যাকেজ',
    shareApp: 'শেয়ার',
    qrBtn: 'QR কোড',
    copyLink: 'লিংক কপি',
    linkCopied: 'লিংক কপি হয়েছে!',
    shareOn: 'শেয়ার করুন',
    screenshots: 'স্ক্রিনশট',
    tapZoom: 'বড় করে দেখুন',
    aboutApp: 'অ্যাপ সম্পর্কে',
    dataSafety: 'নিরাপত্তা তথ্য',
    offlineReady: 'অফলাইনে চলে',
    noAdsBadge: 'বিজ্ঞাপনমুক্ত',
    internetNeeded: 'ইন্টারনেট লাগতে পারে',
    whatsNew: 'নতুন আপডেট',
    similarApps: 'একই ধরনের অ্যাপ',
    moreByDev: 'এই ডেভেলপারের আরও অ্যাপ',
    appInfo: 'অ্যাপ তথ্য',
    copySha: 'SHA-256 কপি',
    shaCopied: 'SHA-256 কপি হয়েছে!',
    updateAvail: 'নতুন ভার্সন এসেছে!',
    reportApp: 'রিপোর্ট করুন',
    reportSent: 'রিপোর্ট পাঠানো হয়েছে।',
    installGuideTitle: 'নিরাপদে ইনস্টলের নিয়ম',
    installSteps: [
      'APK ইনস্টল বাটনে ট্যাপ করে ফাইল নামান।',
      'ডাউনলোড তালিকা থেকে APK ওপেন করুন।',
      'অনুমতি চাইলে "Install unknown apps" চালু করুন।',
      'প্যাকেজ নাম মিলিয়ে Install ট্যাপ করুন।',
    ],
    reviewsTitle: 'রেটিং ও রিভিউ',
    reviewsEmpty: 'এখনো কোনো রিভিউ নেই। প্রথম রিভিউ দিন।',
    reviewCount: (n) => `${n}টি রিভিউ`,
    reviewSignInNote: 'রিভিউ লিখতে Google দিয়ে লগইন করুন।',
    signInGoogle: 'Google দিয়ে লগইন',
    signOut: 'সাইন আউট',
    yourRating: 'আপনার রেটিং',
    reviewPlaceholder: 'আপনার অভিজ্ঞতা লিখুন (ঐচ্ছিক)',
    submitReview: 'রিভিউ দিন',
    updateReview: 'রিভিউ আপডেট',
    deleteReview: 'মুছুন',
    helpful: 'উপকারী',
    devReplyLabel: 'ডেভেলপারের উত্তর',
    replyBtn: 'উত্তর দিন',
    reviewSaved: 'রিভিউ সংরক্ষণ হয়েছে!',
    reviewDeleted: 'রিভিউ মুছে ফেলা হয়েছে।',
    reviewPickStar: '১–৫ স্টার নির্বাচন করুন।',
    verifiedDev: 'ভেরিফায়েড ডেভেলপার',
    devAppsTitle: 'প্রকাশিত অ্যাপগুলো',
    devNoApps: 'এখনো কোনো অ্যাপ প্রকাশিত হয়নি।',
    shareProfile: 'প্রোফাইল শেয়ার',
    verifiedApk: 'রিভিউকৃত APK',
    dlConsentTitle: 'APK ডাউনলোডের অনুমতি দেবেন?',
    dlConsentBody: 'App Store সরাসরি আপনার ডিভাইসে রিভিউকৃত অ্যান্ড্রয়েড APK ডাউনলোড করবে। একবার অনুমতি দিলে পরবর্তীতে এক ক্লিকেই ডাউনলোড শুরু হবে — আর পপআপ আসবে না।',
    dlConsentNote: 'টিপস: APK ওপেন করার সময় ব্রাউজার "Install unknown apps" চালু করতে বলতে পারে।',
    dlConsentAllow: 'অনুমতি দিন ও ডাউনলোড করুন',
    dlConsentCancel: 'বাতিল',
    settingsTitle: 'সেটিংস',
    settingsAccount: 'অ্যাকাউন্ট',
    settingsSignInSub: 'রিভিউ দিতে বা ডেভেলপার আইডি খুলতে Google দিয়ে লগইন করুন। লগইন ছাড়াই যেকোনো অ্যাপ ডাউনলোড করা যাবে।',
    settingsDeveloper: 'ডেভেলপার ও পাবলিশিং',
    settingsPrefs: 'পছন্দসমূহ',
    settingsTheme: 'ডার্ক মোড',
    settingsLang: 'ভাষা',
    settingsCommunity: 'কমিউনিটি',
    settingsLegal: 'নীতিমালা ও তথ্য',
    settingsAbout: 'App Store সম্পর্কে',
    settingsAboutBody: 'App Store (MiniAppStoreBD) · Beta — কোনো লগইন ছাড়াই দ্রুত ও রিভিউকৃত কমিউনিটি অ্যান্ড্রয়েড APK ডাউনলোড প্ল্যাটফর্ম।',
    settingsDlReset: 'ডাউনলোড অনুমতি',
    settingsDlAllowed: 'অনুমতি দেওয়া আছে (১ ক্লিকে ডাউনলোড)',
    settingsDlAsk: 'প্রথমবার জিজ্ঞেস করবে',
    settingsResetBtn: 'রিসেট',
    footerPublish: 'আপনার অ্যাপ পাবলিশ করুন',
    footerFeedback: 'ফিডব্যাক',
    footerTerms: 'টার্মস',
    footerPrivacy: 'প্রাইভেসি',
    footerContact: 'যোগাযোগ',
    footerReport: 'রিপোর্ট',
    footerTelegram: 'টেলিগ্রাম চ্যানেল',
    footerWhatsapp: 'হোয়াটসঅ্যাপ গ্রুপ',
    feedbackTitle: 'ডেভেলপার ফিডব্যাক',
    feedbackSub: 'কোনো সমস্যা, নতুন ফিচারের আইডিয়া বা মতামত আমাদের জানান।',
    feedbackDevOnly: 'শুধুমাত্র ডেভেলপার অ্যাকাউন্ট খোলার পরেই ফিডব্যাক দেওয়া যাবে।',
    feedbackOpenConsole: 'ডেভেলপার অ্যাকাউন্ট খুলুন',
    feedbackSent: 'ধন্যবাদ! আপনার ফিডব্যাক পাঠানো হয়েছে।',
    feedbackPlaceholder: 'আপনার মতামত বা পরামর্শ লিখুন (কমপক্ষে ৫ অক্ষর)...',
    feedbackSubmit: 'ফিডব্যাক পাঠান',
    footerRights: (yr) => `© ${yr} MiniAppStoreBD · App Store`,
    maintenanceTitle: 'সাইট আপডেট চলছে',
    maintenanceDesc: 'আমরা ছোট রক্ষণাবেক্ষণ করছি। একটু পর আবার চেষ্টা করুন।',
    pubTitle: 'আপনার অ্যাপ পাবলিশ করুন',
    pubSub: 'MiniAppStoreBD App Store-এ আপনার অ্যান্ড্রয়েড APK সাবমিট করুন। প্রতিটি অ্যাপ রিভিউয়ের পর প্রকাশিত হয়।',
    pubOpenConsole: 'ডেভেলপার কনসোল খুলুন',
    pubStepsTitle: 'কীভাবে কাজ করে',
    pubSteps: [
      { t: '১. লগইন ও প্রোফাইল তৈরি', d: 'Google দিয়ে লগইন করে ইউনিক ইউজারনেম, ছবি, বায়ো ও সোশ্যাল লিংক দিন।' },
      { t: '২. অ্যাপ সাবমিট করুন', d: 'ইউনিক প্যাকেজ নাম, কম KB আইকন/স্ক্রিনশট, APK ফাইল বা লিংক ও ভার্সন দিন।' },
      { t: '৩. রিভিউ (৫–৭ মিনিট)', d: 'প্রতিটি সাবমিশন রিভিউতে থাকে (সাধারণত ৫–৭ মিনিট), তারপর প্রিভিউসহ লাইভ হয়।' },
    ],
    ghBuilderTitle: 'কম্পিউটার নেই? অনলাইনে APK বিল্ড করুন',
    ghBuilderDesc: 'পিসি না থাকলে আমরা GH Builder ব্যবহার করে APK বিল্ড করার পরামর্শ দিই।',
    ghBuilderBtn: 'GH Builder খুলুন',
    termsTitle: 'টার্মস অ্যান্ড কন্ডিশনস',
    privacyTitle: 'প্রাইভেসি পলিসি',
    underReviewNotice: 'রিভিউ চলছে (সাধারণত ৫–৭ মিনিট)',
    consoleTitle: 'ডেভেলপার কনসোল',
    adminTitle: 'অ্যাডমিন কনসোল',
    submitNewBtn: 'নতুন অ্যাপ',
    submitUpdateBtn: 'আপডেট দিন',
    updateBannerTitle: (n) => `আপনার ${n}টি সেভড অ্যাপের নতুন আপডেট এসেছে`,
    updateBannerBtn: 'আপডেট দেখুন',
    markUpdated: 'আপডেটেড',
    versionHistoryTitle: 'ভার্সন হিস্ট্রি',
    currentBadge: 'সর্বশেষ',
    downloadVer: 'ডাউনলোড',
    followDev: 'ফলো করুন',
    followingDev: 'ফলো করছেন',
    followersCount: (n) => `${n} ফলোয়ার`,
    signInToFollow: 'ফলো করতে Google দিয়ে লগইন করুন।',
    tgAlertsBtn: 'Telegram অ্যালার্ট',
  },
};

export function t(lang) { return STRINGS[lang === 'bn' ? 'bn' : 'en']; }
export function catLabel(cat, lang) { return CATEGORY_LABELS[cat]?.[lang === 'bn' ? 'bn' : 'en'] || cat; }
export function reportLabel(key, lang) { return REPORT_REASONS[key]?.[lang === 'bn' ? 'bn' : 'en'] || key; }
