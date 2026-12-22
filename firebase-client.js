// Shared Firebase client (zero-build CDN ESM) for MiniAppStoreBD App Store
import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  where,
  limit,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

let initPromise = null;
let authRef = null;
let dbRef = null;
let providerRef = null;
let configRef = null;

function detectBasePath() {
  const path = window.location.pathname;
  if (path === '/appstore' || path.startsWith('/appstore/')) return '/appstore';
  return '';
}

export function handleFirestoreError(error, operationType, path) {
  const user = authRef?.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: user?.uid || null,
      email: user?.email || null,
      emailVerified: user?.emailVerified ?? null,
      isAnonymous: user?.isAnonymous ?? null,
      tenantId: user?.tenantId || null,
      providerInfo: (user?.providerData || []).map((p) => ({
        providerId: p.providerId || null,
        email: p.email || null,
      })),
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(db) {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

export async function initFirebase() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const base = detectBasePath();
    const res = await fetch(`${base}/data/firebase-config.json`);
    if (!res.ok) throw new Error('Could not load firebase-config.json');
    configRef = await res.json();
    const app = getApps().length ? getApp() : initializeApp(configRef);
    dbRef = getFirestore(app, configRef.firestoreDatabaseId);
    authRef = getAuth(app);
    providerRef = new GoogleAuthProvider();
    providerRef.setCustomParameters({ prompt: 'select_account' });
    testConnection(dbRef);
    return { app, db: dbRef, auth: authRef, googleProvider: providerRef, config: configRef };
  })();
  return initPromise;
}

export function watchAuth(cb) {
  return initFirebase().then(({ auth }) => onAuthStateChanged(auth, cb));
}

export async function signInWithGoogle() {
  const { auth, googleProvider } = await initFirebase();
  return signInWithPopup(auth, googleProvider);
}

export async function logOut() {
  const { auth } = await initFirebase();
  return signOut(auth);
}

export function isVerifiedAdminEmail(user) {
  return Boolean(user && user.emailVerified && user.email === 'muhammedomor.dev@gmail.com');
}

// ---- Reviews (public read; Google login required to write) ----
export async function fetchReviewsForApp(packageName) {
  const { db } = await initFirebase();
  const path = 'reviews';
  try {
    const q = query(
      collection(db, path),
      where('packageName', '==', String(packageName).toLowerCase()),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.updatedAt?.seconds || 0) - (a.updatedAt?.seconds || 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveReview({ packageName, rating, comment }) {
  const { db, auth } = await initFirebase();
  const user = auth.currentUser;
  if (!user || !user.emailVerified) throw new Error('Google sign-in is required to post a review.');
  const pkg = String(packageName).trim().toLowerCase();
  const reviewId = `${pkg}__${user.uid}`;
  const ref = doc(db, 'reviews', reviewId);
  try {
    const existing = await getDoc(ref);
    const cleanComment = String(comment || '').trim().slice(0, 1000);
    const cleanRating = Math.min(5, Math.max(1, Math.round(Number(rating))));
    const userName = (user.displayName || 'User').slice(0, 80);
    const userPhoto = (user.photoURL && /^https?:\/\//.test(user.photoURL)) ? user.photoURL.slice(0, 500) : '';
    if (existing.exists()) {
      await updateDoc(ref, {
        userName,
        userPhoto,
        rating: cleanRating,
        comment: cleanComment,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        packageName: pkg,
        userId: user.uid,
        userName,
        userPhoto,
        rating: cleanRating,
        comment: cleanComment,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return reviewId;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `reviews/${reviewId}`);
  }
}

export async function deleteReview(packageName) {
  const { db, auth } = await initFirebase();
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in required.');
  const pkg = String(packageName).trim().toLowerCase();
  const reviewId = `${pkg}__${user.uid}`;
  try {
    await deleteDoc(doc(db, 'reviews', reviewId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `reviews/${reviewId}`);
  }
}

// ---- Developer Profile (public + private PII split) ----
export async function fetchDeveloperProfile(uid) {
  const { db, auth } = await initFirebase();
  if (!uid) return { publicProfile: null, privateProfile: null };
  try {
    const pubSnap = await getDoc(doc(db, 'developers', uid));
    const publicProfile = pubSnap.exists() ? pubSnap.data() : null;
    let privateProfile = null;
    if (auth.currentUser && (auth.currentUser.uid === uid || isVerifiedAdminEmail(auth.currentUser))) {
      try {
        const privSnap = await getDoc(doc(db, 'developers_private', uid));
        privateProfile = privSnap.exists() ? privSnap.data() : null;
      } catch {}
    }
    return { publicProfile, privateProfile };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `developers/${uid}`);
  }
}

export async function isDeveloperIdTaken(devId, myUid) {
  const { db } = await initFirebase();
  try {
    const q = query(
      collection(db, 'developers'),
      where('developerId', '==', devId),
      limit(5)
    );
    const snap = await getDocs(q);
    return snap.docs.some((d) => d.id !== myUid);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'developers');
  }
}

export async function saveDeveloperProfile({ developerId, displayName, bio, website, whatsapp }) {
  const { db, auth } = await initFirebase();
  const user = auth.currentUser;
  if (!user || !user.emailVerified) throw new Error('Verified Google sign-in required.');
  const uid = user.uid;
  const pubRef = doc(db, 'developers', uid);
  const privRef = doc(db, 'developers_private', uid);
  const cleanDevId = String(developerId || '').trim().toLowerCase();
  const cleanWebsite = String(website || '').trim();
  const photoUrl = (user.photoURL && /^https?:\/\//.test(user.photoURL)) ? user.photoURL.slice(0, 500) : '';

  try {
    const existingPub = await getDoc(pubRef);
    if (existingPub.exists()) {
      await updateDoc(pubRef, {
        displayName: String(displayName || '').trim().slice(0, 60),
        bio: String(bio || '').trim().slice(0, 300),
        website: /^https?:\/\//.test(cleanWebsite) ? cleanWebsite.slice(0, 250) : '',
        photoUrl,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(pubRef, {
        uid,
        developerId: cleanDevId,
        displayName: String(displayName || '').trim().slice(0, 60),
        bio: String(bio || '').trim().slice(0, 300),
        website: /^https?:\/\//.test(cleanWebsite) ? cleanWebsite.slice(0, 250) : '',
        photoUrl,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const existingPriv = await getDoc(privRef);
    if (existingPriv.exists()) {
      await updateDoc(privRef, {
        email: String(user.email || '').slice(0, 160),
        whatsapp: String(whatsapp || '').replace(/[^\d+]/g, '').slice(0, 32),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(privRef, {
        uid,
        email: String(user.email || '').slice(0, 160),
        whatsapp: String(whatsapp || '').replace(/[^\d+]/g, '').slice(0, 32),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `developers/${uid}`);
  }
}

// ---- App Submissions & Media Subcollection ----
export async function fetchMySubmissions() {
  const { db, auth } = await initFirebase();
  const uid = auth.currentUser?.uid;
  if (!uid) return [];
  try {
    const q = query(
      collection(db, 'submissions'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.updatedAt?.seconds || 0) - (a.updatedAt?.seconds || 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'submissions');
  }
}

export async function fetchAllSubmissionsForAdmin() {
  const { db } = await initFirebase();
  try {
    const q = query(collection(db, 'submissions'), limit(100));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => {
        const order = { pending: 0, rejected: 1, approved: 2 };
        const diff = (order[a.status] ?? 9) - (order[b.status] ?? 9);
        if (diff !== 0) return diff;
        return (b.updatedAt?.seconds || 0) - (a.updatedAt?.seconds || 0);
      });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'submissions');
  }
}

export async function fetchSubmissionMedia(submissionId, ownerIdFilter = null) {
  const { db, auth } = await initFirebase();
  const path = `submissions/${submissionId}/media`;
  try {
    const colRef = collection(db, 'submissions', submissionId, 'media');
    const q = ownerIdFilter
      ? query(colRef, where('ownerId', '==', ownerIdFilter), limit(12))
      : query(colRef, where('ownerId', '==', auth.currentUser?.uid || ''), limit(12));
    // Admin can list without owner filter
    const finalQ = isVerifiedAdminEmail(auth.currentUser) && !ownerIdFilter
      ? query(colRef, limit(12))
      : q;
    const snap = await getDocs(finalQ);
    return snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.order || 0) - (b.order || 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createSubmission(payload, mediaItems = []) {
  const { db, auth } = await initFirebase();
  const user = auth.currentUser;
  if (!user || !user.emailVerified) throw new Error('Verified Google sign-in required.');
  const submissionId = `sub_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const subRef = doc(db, 'submissions', submissionId);

  try {
    await setDoc(subRef, {
      submissionId,
      ownerId: user.uid,
      developerId: payload.developerId,
      developerName: payload.developerName.slice(0, 60),
      packageName: String(payload.packageName).trim().toLowerCase(),
      title: String(payload.title).trim().slice(0, 80),
      shortDesc: String(payload.shortDesc).trim().slice(0, 160),
      fullDesc: String(payload.fullDesc || '').trim().slice(0, 4000),
      category: String(payload.category || 'Tools').slice(0, 40),
      version: String(payload.version || '1.0.0').trim().slice(0, 32),
      minAndroid: String(payload.minAndroid || 'Android 8.0+').trim().slice(0, 40),
      size: String(payload.size || '').trim().slice(0, 32),
      sha256: String(payload.sha256 || '').trim().slice(0, 128),
      downloadUrl: String(payload.downloadUrl || '').trim().slice(0, 600),
      changelog: String(payload.changelog || '').trim().slice(0, 1500),
      iconUrl: String(payload.iconUrl || '').trim().slice(0, 600),
      ogImageUrl: String(payload.ogImageUrl || '').trim().slice(0, 600),
      screenshotUrls: (payload.screenshotUrls || []).filter((u) => /^https?:\/\//.test(u)).slice(0, 8),
      hasPendingMedia: mediaItems.length > 0,
      mediaCount: mediaItems.length,
      status: 'pending',
      adminNote: '',
      termsAccepted: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    for (let i = 0; i < mediaItems.length; i++) {
      const m = mediaItems[i];
      const mediaId = `${m.kind}_${i}_${Date.now().toString(36)}`;
      await setDoc(doc(db, 'submissions', submissionId, 'media', mediaId), {
        submissionId,
        ownerId: user.uid,
        kind: m.kind,
        order: i,
        dataUrl: m.dataUrl,
        mimeType: 'image/jpeg',
        byteSize: m.byteSize,
        createdAt: serverTimestamp(),
      });
    }
    return submissionId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `submissions/${submissionId}`);
  }
}

export async function deletePendingSubmission(submissionId) {
  const { db, auth } = await initFirebase();
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Sign in required.');
  try {
    const media = await fetchSubmissionMedia(submissionId, isVerifiedAdminEmail(auth.currentUser) ? null : uid);
    for (const m of media || []) {
      await deleteDoc(doc(db, 'submissions', submissionId, 'media', m.id));
    }
    await deleteDoc(doc(db, 'submissions', submissionId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `submissions/${submissionId}`);
  }
}

export async function updateSubmissionStatusByAdmin(submissionId, updates) {
  const { db } = await initFirebase();
  try {
    await updateDoc(doc(db, 'submissions', submissionId), {
      ...updates,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `submissions/${submissionId}`);
  }
}
