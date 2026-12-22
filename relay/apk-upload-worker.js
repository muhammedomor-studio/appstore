// Zero-Storage Streaming APK Upload Relay (Cloudflare Worker / Edge Runtime)
// Streams an Android .apk straight from the logged-in developer's browser into
// muhammedomor-studio/appstore GitHub Releases as a DRAFT release — NO temporary storage!
//
// Required Environment Variables (Secrets):
// - GH_TOKEN: GitHub Classic PAT with 'repo' scope (kept 100% server-side, NEVER sent to browser)
// - FIREBASE_WEB_API_KEY: From appstore/data/firebase-config.json (used to verify Google Sign-In ID token)
// - TARGET_REPO: e.g. "muhammedomor-studio/appstore"
// - ALLOWED_ORIGIN: e.g. "https://omor.is-a.dev"

const PKG_REGEX = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
const VER_REGEX = /^[0-9a-zA-Z._-]{1,32}$/;
const MAX_APK_BYTES = 100 * 1024 * 1024; // 100 MB stream limit

function corsHeaders(origin, allowed) {
  const okOrigin = (!allowed || origin === allowed || allowed === '*') ? (origin || '*') : allowed;
  return {
    'Access-Control-Allow-Origin': okOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Pkg, X-Version, X-File-Size',
  };
}

function jsonResp(obj, status, cors) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', ...cors },
  });
}

async function verifyIdToken(idToken, apiKey) {
  if (!idToken || !apiKey) return null;
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  const user = data?.users?.[0];
  if (!user || !user.localId || user.emailVerified === false) return null;
  return user;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin, env.ALLOWED_ORIGIN || 'https://omor.is-a.dev');

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'POST') {
      return jsonResp({ error: 'Method not allowed' }, 405, cors);
    }

    const authHeader = request.headers.get('Authorization') || '';
    const idToken = authHeader.replace(/^Bearer\s+/i, '').trim();
    const user = await verifyIdToken(idToken, env.FIREBASE_WEB_API_KEY);
    if (!user) {
      return jsonResp({ error: 'Please sign in with Google before uploading.' }, 401, cors);
    }

    const pkg = String(request.headers.get('X-Pkg') || '').trim().toLowerCase();
    const version = String(request.headers.get('X-Version') || '').trim();
    const fileSize = Number(request.headers.get('X-File-Size') || request.headers.get('Content-Length') || 0);

    if (!PKG_REGEX.test(pkg)) {
      return jsonResp({ error: 'Invalid Android package name.' }, 400, cors);
    }
    if (!VER_REGEX.test(version)) {
      return jsonResp({ error: 'Invalid version string.' }, 400, cors);
    }
    if (!fileSize || fileSize <= 0 || fileSize > MAX_APK_BYTES) {
      return jsonResp({ error: 'APK size must be between 1 byte and 100 MB.' }, 400, cors);
    }

    const repo = env.TARGET_REPO || 'muhammedomor-studio/appstore';
    const ghHeaders = {
      Authorization: `Bearer ${env.GH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'MiniAppStoreBD-Relay',
    };

    const tag = `${pkg}-v${version}`;
    const assetName = `${pkg}-v${version}.apk`;

    try {
      // 1) Look up existing release or create a new DRAFT release (hidden until approved!)
      let rel = null;
      const existingRes = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, {
        headers: ghHeaders,
      });
      if (existingRes.ok) {
        rel = await existingRes.json();
        // If already published by another developer, block overwrite
        if (!rel.draft) {
          return jsonResp({ error: 'This version already exists. Bump version number.' }, 409, cors);
        }
      } else {
        const createRes = await fetch(`https://api.github.com/repos/${repo}/releases`, {
          method: 'POST',
          headers: { ...ghHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tag_name: tag,
            name: `${pkg} v${version}`,
            body: `Submitted by ${user.displayName || user.email || user.localId} (pending review)`,
            draft: true,
            prerelease: false,
          }),
        });
        if (!createRes.ok) {
          const msg = await createRes.text();
          return jsonResp({ error: `Could not create release: ${msg.slice(0, 180)}` }, 502, cors);
        }
        rel = await createRes.json();
      }

      // 2) Stream APK directly to GitHub Releases with ZERO temporary storage!
      const uploadUrl = rel.upload_url.replace('{?name,label}', `?name=${encodeURIComponent(assetName)}`);
      const upRes = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          ...ghHeaders,
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Length': String(fileSize),
        },
        body: request.body,
      });

      if (!upRes.ok) {
        const errTxt = await upRes.text();
        return jsonResp({ error: `Upload failed: ${errTxt.slice(0, 180)}` }, 502, cors);
      }
      const asset = await upRes.json();
      const publicUrl = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`;

      return jsonResp({
        ok: true,
        releaseId: rel.id,
        releaseTag: tag,
        assetName,
        sizeBytes: asset.size || fileSize,
        downloadUrl: publicUrl,
      }, 200, cors);
    } catch (err) {
      return jsonResp({ error: err?.message || 'Relay upload error' }, 500, cors);
    }
  },
};
