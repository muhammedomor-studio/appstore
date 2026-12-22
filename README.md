# App Store — MiniAppStoreBD

Standalone Play Store–style Android APK catalog served at **https://omor.is-a.dev/appstore/**.

## Routes
- Public store: `https://omor.is-a.dev/appstore/` (English default, Bengali toggleable, zero login needed to browse/download)
- App share page (WhatsApp/Facebook OG preview): `https://omor.is-a.dev/appstore/apk/<packageName>`
- Publish Your App (Terms, Privacy Policy, GH Builder recommendation): `https://omor.is-a.dev/appstore/publish/`
- Developer Console (Google Login, Developer ID, submit apps for approval): `https://omor.is-a.dev/appstore/developer/`
- Private Admin Panel (not linked in public UI): `https://omor.is-a.dev/appstore/admin/`

## Local Verification
```bash
node scripts/build-static.mjs
```
