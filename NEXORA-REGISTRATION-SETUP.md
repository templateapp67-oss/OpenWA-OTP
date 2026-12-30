# Nexora registration-only gateway (Baileys)

This is a separate service. It must be used solely for new customer registration
and WhatsApp-number verification. It does NOT change Google login/signup,
existing-user login, booking, payment or the existing Meta WhatsApp integration.

## Start the service safely

Node.js 20+ and pnpm. Test locally before deploying.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test
cp .env.example .env
# Set ADMIN_PASSWORD to a strong random value locally.
# WHATSAPP_PROVIDER=baileys
# DEV_MODE=false only when explicitly testing an authorized linked number.
pnpm start
```

For a live deployment provide:

- `NODE_ENV=production`, `DEV_MODE=false`, `WHATSAPP_PROVIDER=baileys`.
- Private persistent `OPENWA_STATE_DIR` containing both `data/` and `auth_info/`; keep it out of version control and public HTTP paths. Exactly one running instance (never share this JSON database across replicas).
- Strong, random `ADMIN_PASSWORD` (at least 16 characters), `PUBLIC_BASE_URL` set to the TLS URL. Set `ALLOWED_ORIGINS` only if necessary. Never expose admin panel or API keys publicly; use access restrictions and retain durable backups under the owner's control.
- For an existing service, stop it and copy its `data/` and `auth_info/` into the new private state directory preserving file ownership; don't delete original files. This new OTP ledger intentionally contains no previous in-memory OTPs. New codes and cooldowns survive normal process restarts; OTPs are HMAC-protected, not plaintext.
- Free Render's ephemeral filesystem is not suitable for persistent WhatsApp credentials or OTP state. Cloudflare Workers alone cannot run this unmodified full Node service; existing authorized always-on Node host with private writable storage is suitable. Cloudflare Containers require paid usage; do not purchase without owner approval.
- Baileys is an unofficial WhatsApp Web connection, and account/service restrictions can disrupt delivery. No guarantee of unlimited messages. Use a dedicated, authorized sender only and send requested OTPs only.
- Pair the sender through Auth on the protected dashboard. In Apps create a dedicated new-user-registration app (six digits, 300 seconds). Store its key in Nexora server environment only. Never paste its key / pairing code into chat. Do not modify the existing Meta sender. For initial legitimate test, request a code to an authorized test mobile; confirm receipt, verify, confirm replay rejected.
- Keep the per-recipient resend cooldown at least 60 seconds. Do not raise provider limits or send unsolicited messages.

## Nexora integration boundary

Current Nexora customer signup has a WhatsApp field in AuthPage. Reuse it. An
additive signup verification flow must call this gateway only through a
server-side endpoint. Never trust a browser flag, the caller's phone alone, or a
bare client-side "verified" response as evidence of account ownership.

1. Start registration challenge in the Nexora backend tied to the pending
   signup and normalized number (unique opaque challenge ID; rate limit by
   recipient, IP and session). Send via the app's server-only gateway credential.
2. Verify against the exact same pending challenge/phone; reject expiry,
   wrong code, replay, multiple submissions and identity collisions.
   A change to the phone invalidates the registration proof.
3. Consume the proof atomically when the server-authorized registration is
   confirmed, using the existing Supabase authentication/account creation
   contracts. Never mint a session based on a client-side flag; ensure no
   duplicate account or overwrite of an existing user's phone.
4. Preserve Google OAuth and existing signup/login rules; no OTP on booking,
   payment, existing-user sign-in, recovery or existing Meta messaging.
5. Verify new registration end-to-end with synthetic users in a separate
   staging environment: invalid numbers, concurrent sends, resend, expiry,
   collision, replay, wrong code, restart, correct registration, Google and
   existing login unaffected. Clean test records only with appropriate
   authorization. Do not deploy before real authorized WhatsApp sender and
   recipient acceptance and reviewed release.

This patch hardens the standalone gateway only. The separate Nexora registration
integration, production host, real sender pairing and delivery are not yet
verified. The developer must not claim that the simulator proves delivery.
