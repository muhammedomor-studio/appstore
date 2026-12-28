// Firestore Security Rules test suite for App Store (miniappstorebd).
// Run with Firebase Emulator + @firebase/rules-unit-testing installed:
//   firebase emulators:exec --only firestore "node --test appstore/tests/firestore.rules.test.mjs"

import { test, before, after, beforeEach } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RULES_PATH = path.resolve(__dirname, '..', '..', 'firestore.rules');

let initializeTestEnvironment;
let assertSucceeds;
let assertFails;
let testEnv;

const ADMIN_EMAIL = 'muhammedomor.dev@gmail.com';
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex').toLowerCase();

before(async () => {
  try {
    const mod = await import('@firebase/rules-unit-testing');
    initializeTestEnvironment = mod.initializeTestEnvironment;
    assertSucceeds = mod.assertSucceeds;
    assertFails = mod.assertFails;
  } catch {
    console.warn('SKIP: @firebase/rules-unit-testing is not installed in this environment.');
    return;
  }
  const rules = fs.readFileSync(RULES_PATH, 'utf8');
  testEnv = await initializeTestEnvironment({
    projectId: 'miniappstorebd-rules-test',
    firestore: { rules },
  });
});

after(async () => {
  if (testEnv) await testEnv.cleanup();
});

beforeEach(async () => {
  if (testEnv) await testEnv.clearFirestore();
});

function skipIfUnavailable(t) {
  if (!testEnv) {
    t.skip('Firebase Emulator / @firebase/rules-unit-testing unavailable');
    return true;
  }
  return false;
}

test('blocks app takeover when another developer creates a submission for an existing packageName', async (t) => {
  if (skipIfUnavailable(t)) return;
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.doc('apps/com.alice.app').set({
      packageName: 'com.alice.app',
      ownerId: 'uid_alice',
      developerId: 'alice',
      developerName: 'Alice',
      title: 'Alice App',
      shortDesc: 'Original app by Alice',
      category: 'Tools',
      version: '1.0.0',
      downloadUrl: 'https://example.com/alice.apk',
      status: 'published',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.doc('developers/uid_bob').set({
      uid: 'uid_bob',
      developerId: 'bobdev',
      displayName: 'Bob',
      verified: false,
      banned: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  const bobDb = testEnv.authenticatedContext('uid_bob', { email: 'bob@example.com', email_verified: true }).firestore();
  await assertFails(
    bobDb.doc('submissions/sub_takeover').set({
      submissionId: 'sub_takeover',
      ownerId: 'uid_bob',
      developerId: 'bobdev',
      developerName: 'Bob',
      submissionType: 'update',
      packageName: 'com.alice.app',
      title: 'Hijacked',
      shortDesc: 'Trying to overwrite Alice app',
      category: 'Tools',
      version: '2.0.0',
      downloadUrl: 'https://evil.example/app.apk',
      status: 'pending',
      flaggedReason: '',
      publishAfterMs: 0,
      createdAt: new Date(),
    })
  );
});

test('blocks client-controlled status, flaggedReason, or publishAfterMs on submission create', async (t) => {
  if (skipIfUnavailable(t)) return;
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().doc('developers/uid_dev').set({
      uid: 'uid_dev',
      developerId: 'devone',
      displayName: 'Dev One',
      verified: false,
      banned: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  const db = testEnv.authenticatedContext('uid_dev', { email: 'dev@example.com', email_verified: true }).firestore();
  const base = {
    submissionId: 'sub_1',
    ownerId: 'uid_dev',
    developerId: 'devone',
    developerName: 'Dev One',
    submissionType: 'new',
    packageName: 'com.devone.sample',
    title: 'Sample',
    shortDesc: 'A clean sample Android app.',
    category: 'Tools',
    version: '1.0.0',
    downloadUrl: 'https://example.com/sample.apk',
    status: 'pending',
    flaggedReason: '',
    publishAfterMs: 0,
    createdAt: new Date(),
  };

  await assertFails(db.doc('submissions/sub_flagged').set({ ...base, submissionId: 'sub_flagged', status: 'flagged' }));
  await assertFails(db.doc('submissions/sub_reason').set({ ...base, submissionId: 'sub_reason', flaggedReason: 'fake reason' }));
  await assertFails(db.doc('submissions/sub_delay').set({ ...base, submissionId: 'sub_delay', publishAfterMs: 1000 }));
});

test('blocks binding a foreign releaseId on submission create', async (t) => {
  if (skipIfUnavailable(t)) return;
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.doc('developers/uid_bob').set({
      uid: 'uid_bob',
      developerId: 'bobdev',
      displayName: 'Bob',
      verified: false,
      banned: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.doc('upload_releases/99901').set({
      releaseId: 99901,
      releaseTag: 'apk-com.alice.app-v1',
      packageName: 'com.alice.app',
      ownerId: 'uid_alice',
      createdAt: new Date(),
    });
  });

  const bobDb = testEnv.authenticatedContext('uid_bob', { email: 'bob@example.com', email_verified: true }).firestore();
  await assertFails(
    bobDb.doc('submissions/sub_rel').set({
      submissionId: 'sub_rel',
      ownerId: 'uid_bob',
      developerId: 'bobdev',
      developerName: 'Bob',
      submissionType: 'new',
      packageName: 'com.bobdev.app',
      title: 'Bob App',
      shortDesc: 'Trying to bind Alice release.',
      category: 'Tools',
      version: '1.0.0',
      downloadUrl: 'https://example.com/bob.apk',
      releaseId: 99901,
      releaseTag: 'apk-com.alice.app-v1',
      status: 'pending',
      flaggedReason: '',
      publishAfterMs: 0,
      createdAt: new Date(),
    })
  );
});

test('blocks self-verification, self-unban, and duplicate developerId handle', async (t) => {
  if (skipIfUnavailable(t)) return;
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.doc('store_config/main').set({ name: 'App Store', registrationOpen: true });
    await db.doc('developer_handles/takenid').set({ uid: 'uid_alice', developerId: 'takenid', createdAt: new Date() });
  });

  const bobDb = testEnv.authenticatedContext('uid_bob', { email: 'bob@example.com', email_verified: true }).firestore();
  await assertFails(
    bobDb.doc('developers/uid_bob').set({
      uid: 'uid_bob',
      developerId: 'uniqueid',
      displayName: 'Bob',
      verified: true,
      banned: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  );
  await assertFails(
    bobDb.doc('developer_handles/takenid').set({
      uid: 'uid_bob',
      developerId: 'takenid',
      createdAt: new Date(),
    })
  );
});

test('blocks uninvited signup when registrationOpen is false, allows matching email invite', async (t) => {
  if (skipIfUnavailable(t)) return;
  const invitedEmail = 'invited@example.com';
  const inviteHash = sha256(invitedEmail);

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.doc('store_config/main').set({ name: 'App Store', registrationOpen: false });
    await db.doc(`developer_invites/${inviteHash}`).set({
      emailHash: inviteHash,
      emailLower: invitedEmail,
      developerId: 'inviteddev',
      displayName: 'Invited Dev',
      createdBy: 'uid_admin',
      used: false,
      createdAt: new Date(),
    });
  });

  const strangerDb = testEnv.authenticatedContext('uid_stranger', { email: 'stranger@example.com', email_verified: true }).firestore();
  await assertFails(
    strangerDb.doc('developer_handles/stranger').set({
      uid: 'uid_stranger',
      developerId: 'stranger',
      createdAt: new Date(),
    })
  );

  const invDb = testEnv.authenticatedContext('uid_invited', { email: invitedEmail, email_verified: true }).firestore();
  const batch = invDb.batch();
  batch.set(invDb.doc('developer_handles/inviteddev'), {
    uid: 'uid_invited',
    developerId: 'inviteddev',
    createdAt: new Date(),
  });
  batch.set(invDb.doc('developers/uid_invited'), {
    uid: 'uid_invited',
    developerId: 'inviteddev',
    displayName: 'Invited Dev',
    verified: false,
    banned: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  batch.update(invDb.doc(`developer_invites/${inviteHash}`), {
    used: true,
    usedByUid: 'uid_invited',
    usedAt: new Date(),
  });
  await assertSucceeds(batch.commit());
});

test('blocks non-JPEG or XSS dataUrl on submission media', async (t) => {
  if (skipIfUnavailable(t)) return;
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().doc('submissions/sub_media').set({
      submissionId: 'sub_media',
      ownerId: 'uid_dev',
      developerId: 'devone',
      status: 'pending',
      packageName: 'com.devone.media',
    });
  });

  const db = testEnv.authenticatedContext('uid_dev', { email: 'dev@example.com', email_verified: true }).firestore();
  await assertFails(
    db.doc('submissions/sub_media/media/icon_0').set({
      kind: 'icon',
      order: 0,
      mimeType: 'image/jpeg',
      byteSize: 100,
      dataUrl: 'data:image/jpeg;base64,"><script>alert(1)</script>',
      createdAt: new Date(),
    })
  );
  await assertFails(
    db.doc('submissions/sub_media/media/icon_svg').set({
      kind: 'icon',
      order: 0,
      mimeType: 'image/svg+xml',
      byteSize: 100,
      dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      createdAt: new Date(),
    })
  );
});

test('enforces review rating bounds and download event schema', async (t) => {
  if (skipIfUnavailable(t)) return;
  const userDb = testEnv.authenticatedContext('uid_user', { email: 'user@example.com', email_verified: true }).firestore();
  await assertFails(
    userDb.doc('reviews/com.test.app__uid_user').set({
      packageName: 'com.test.app',
      userId: 'uid_user',
      userName: 'Tester',
      rating: 6,
      comment: 'Invalid star count',
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  );
  await assertSucceeds(
    userDb.doc('download_events/evt_1').set({
      packageName: 'com.test.app',
      version: '1.0.0',
      clientId: 'client_123456',
      createdAt: new Date(),
    })
  );
});

test('allows owner to hide/unhide/delete own non-banned app, blocks others and banned apps', async (t) => {
  if (skipIfUnavailable(t)) return;
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.doc('apps/com.alice.live').set({
      packageName: 'com.alice.live',
      ownerId: 'uid_alice',
      developerId: 'alice',
      developerName: 'Alice',
      title: 'Alice Live',
      shortDesc: 'Live app owned by Alice',
      category: 'Tools',
      version: '1.0.0',
      status: 'published',
      downloadCount: 5,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.doc('apps/com.alice.banned').set({
      packageName: 'com.alice.banned',
      ownerId: 'uid_alice',
      developerId: 'alice',
      developerName: 'Alice',
      title: 'Alice Banned',
      shortDesc: 'Banned app owned by Alice',
      category: 'Tools',
      version: '1.0.0',
      status: 'banned',
      downloadCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  const aliceDb = testEnv.authenticatedContext('uid_alice', { email: 'alice@example.com', email_verified: true }).firestore();
  const bobDb = testEnv.authenticatedContext('uid_bob', { email: 'bob@example.com', email_verified: true }).firestore();

  // Owner can hide & unhide non-banned app (status + updatedAt only)
  await assertSucceeds(aliceDb.doc('apps/com.alice.live').update({ status: 'hidden', updatedAt: new Date() }));
  await assertSucceeds(aliceDb.doc('apps/com.alice.live').update({ status: 'published', updatedAt: new Date() }));
  // Owner can edit safe metadata fields
  await assertSucceeds(aliceDb.doc('apps/com.alice.live').update({
    title: 'Alice Live Updated',
    shortDesc: 'Updated short description',
    changelog: 'Fixed UI layout',
    offline: true,
    updatedAt: new Date(),
  }));
  // Owner cannot tamper with protected fields (downloadCount, version, downloadUrl)
  await assertFails(aliceDb.doc('apps/com.alice.live').update({ status: 'hidden', downloadCount: 999, updatedAt: new Date() }));
  await assertFails(aliceDb.doc('apps/com.alice.live').update({ version: '9.9.9', updatedAt: new Date() }));
  await assertFails(aliceDb.doc('apps/com.alice.live').update({ downloadUrl: 'https://evil.example/a.apk', updatedAt: new Date() }));
  // Owner cannot unhide or delete banned app
  await assertFails(aliceDb.doc('apps/com.alice.banned').update({ status: 'published', updatedAt: new Date() }));
  await assertFails(aliceDb.doc('apps/com.alice.banned').delete());
  // Non-owner cannot hide, edit, or delete Alice app
  await assertFails(bobDb.doc('apps/com.alice.live').update({ status: 'hidden', updatedAt: new Date() }));
  await assertFails(bobDb.doc('apps/com.alice.live').update({ title: 'Hijack', updatedAt: new Date() }));
  await assertFails(bobDb.doc('apps/com.alice.live').delete());
  // Owner can delete own non-banned app
  await assertSucceeds(aliceDb.doc('apps/com.alice.live').delete());
});

test('allows developer to follow and unfollow another developer even when followerCount is missing', async (t) => {
  if (skipIfUnavailable(t)) return;
  const now = new Date();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.doc('developers/uid_alice').set({
      uid: 'uid_alice',
      developerId: 'alice',
      displayName: 'Alice',
      verified: false,
      banned: false,
      createdAt: now,
      updatedAt: now,
    });
  });

  const bobDb = testEnv.authenticatedContext('uid_bob', { email: 'bob@example.com', email_verified: true }).firestore();

  // Updating followerCount without creating follower doc must fail
  await assertFails(
    bobDb.doc('developers/uid_alice').update({ followerCount: 1, updatedAt: new Date() })
  );

  // Atomic follow batch succeeds even though alice doc had no followerCount field
  const followBatch = bobDb.batch();
  followBatch.set(bobDb.doc('developers/uid_alice/followers/uid_bob'), {
    followerUid: 'uid_bob',
    devUid: 'uid_alice',
    createdAt: new Date(),
  });
  followBatch.update(bobDb.doc('developers/uid_alice'), {
    followerCount: 1,
    updatedAt: new Date(),
  });
  await assertSucceeds(followBatch.commit());

  // Atomic unfollow batch succeeds and decrements followerCount back to 0
  const unfollowBatch = bobDb.batch();
  unfollowBatch.delete(bobDb.doc('developers/uid_alice/followers/uid_bob'));
  unfollowBatch.update(bobDb.doc('developers/uid_alice'), {
    followerCount: 0,
    updatedAt: new Date(),
  });
  await assertSucceeds(unfollowBatch.commit());
});

test('allows developer without banned field to submit new app and update own app with short description', async (t) => {
  if (skipIfUnavailable(t)) return;
  const now = new Date();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.doc('developers/uid_alice').set({
      uid: 'uid_alice',
      developerId: 'alice',
      displayName: 'Alice',
      createdAt: now,
      updatedAt: now,
    });
    await db.doc('apps/com.alice.legacy').set({
      packageName: 'com.alice.legacy',
      ownerId: 'uid_alice',
      developerId: 'alice',
      developerName: 'Alice',
      title: 'A',
      shortDesc: 'Short',
      category: 'Tools',
      version: '1.0.0',
      downloadUrl: 'https://example.com/a.apk',
      status: 'published',
      createdAt: now,
      updatedAt: now,
    });
  });

  const aliceDb = testEnv.authenticatedContext('uid_alice', { email: 'alice@example.com', email_verified: true }).firestore();

  // New app submission succeeds even without banned field on developer doc
  await assertSucceeds(
    aliceDb.doc('submissions/sub_new_1').set({
      submissionId: 'sub_new_1',
      ownerId: 'uid_alice',
      developerId: 'alice',
      developerName: 'Alice',
      submissionType: 'new',
      packageName: 'com.alice.brandnew',
      title: 'Brand New',
      shortDesc: 'A clean brand new Android app.',
      category: 'Tools',
      version: '1.0.0',
      downloadUrl: 'https://example.com/new.apk',
      releaseId: 0,
      releaseTag: '',
      status: 'pending',
      flaggedReason: '',
      adminNote: '',
      termsAccepted: true,
      publishAfterMs: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  );

  // Update submission succeeds even if legacy app has 1-char title and <10-char shortDesc
  await assertSucceeds(
    aliceDb.doc('submissions/sub_upd_1').set({
      submissionId: 'sub_upd_1',
      ownerId: 'uid_alice',
      developerId: 'alice',
      developerName: 'Alice',
      submissionType: 'update',
      packageName: 'com.alice.legacy',
      title: 'A',
      shortDesc: 'Short',
      category: 'Tools',
      version: '1.0.1',
      downloadUrl: 'https://example.com/a-v101.apk',
      releaseId: 0,
      releaseTag: '',
      status: 'pending',
      flaggedReason: '',
      adminNote: '',
      termsAccepted: true,
      publishAfterMs: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  );
});
