# AGENTS.md — One-Tap COD Orders

Mobile-first PWA (`public/`) + Express & Playwright COD backend (`server.js`, `automation/checkout.js`) for BigBasket and Netmeds.

## Safety Rules
- Never hardcode credentials, cookies, real PINs, or private API keys in tracked files.
- Keep `DRY_RUN=true` (the default) unless explicitly performing an approved live COD order.
- Runtime state lives in gitignored `data/locks.json` and `browser-profile/`.

## Commands
- **Install dependencies**: `npm install`
- **Install Chromium for Playwright**: `npx playwright install chromium`
- **Create local env**: copy `.env.example` to `.env` and set `FAMILY_PIN` (4 digits)
- **One-time store login setup**: `npm run login` (opens headed Chromium on `PLAYWRIGHT_PROFILE_DIR`; sign into BigBasket and Netmeds manually, save default delivery addresses, then close the window)
- **Run server (DRY_RUN default)**: `npm start`
- **Run server with auto-reload**: `npm run dev`
- **Lint / syntax & JSON check**: `npm run lint`
- **Run automated tests**: `npm test`

## Key Endpoints
- `GET /api/health` — runtime flags (`dryRun`, `cooldownHours`, `pinConfigured`)
- `GET /api/bundles` — bundle list from `config/bundles.json` enriched with `cooldown` state
- `GET /api/order/status` — latest/in-flight order progress (`x-family-pin` header required)
- `POST /api/order/:bundleId` — triggers COD automation (`x-family-pin` header required, 12h lock persisted to `data/locks.json`)
- `DELETE /api/locks/:bundleId` — clears a bundle lock (`x-family-pin` required; only enabled when `DRY_RUN=true`)

## Verifying Live DOM Selectors
1. Update placeholder URLs in `config/bundles.json` with real product URLs and backup `fallbackUrl`s.
2. Inspect and verify every `TODO(verify-selector)` entry in `automation/checkout.js` (`SELECTORS.bigbasket` and `SELECTORS.netmeds`) against live logged-in pages.
3. Run with `DRY_RUN=true` first and confirm Playwright stops right before clicking the final Place Order button.
4. Keep working selector notes updated in `automation/checkout.js` and summarize any store-UI changes here.
