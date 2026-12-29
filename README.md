# MORE BETS — Sportsbook & Flight Club

A responsive MORE BETS multi-vertical betting prototype built with Node.js, Express, and SQLite. It combines a **Sportsbook** (real live & upcoming fixtures synced from ESPN public scoreboards, real match clocks/scores, bookmaker odds where available, Singles & Multi-bet Betslip, My Bets, and automatic Full-Time settlement) with the **Aviator Flight Club** crash vertical, 7 Instant Casino Games, and **Makamesco Nexus Pay** M-Pesa wallet infrastructure. The visual identity uses forest green, midnight navy, premium gold, and Aviator red.

## Product boundary & Real KSh Wagering Mode
By default (`REAL_WAGERING_ENABLED=false`), MORE BETS runs in **Demo PTS Mode**: new accounts start at `KSh 0.00`, demo slips use non-cash `PTS` units that never touch `users.credits`, and M-Pesa deposits/withdrawals/reversals stay behind separate feature flags.

Licensed operators holding a valid **BCLB (Betting Control and Licensing Board of Kenya)** license can switch all verticals (Sportsbook, Weekly Pick-13 Jackpot, 7 Instant Casino Games, and Aviator Flight Club) into **Live Real KSh Mode** via `.env`:
- `REAL_WAGERING_ENABLED=true` (requires `BCLB_LICENSE_NUMBER` to be set or startup fails fast)
- `BCLB_LICENSE_NUMBER` and `OPERATOR_LEGAL_NAME` (rendered in the compliance footer and Wallet badge)
- Risk & KRA tax parameters: `MIN_STAKE_KES` (default `10`), `MAX_STAKE_KES` (default `100000`), `MAX_PAYOUT_KES` (default `500000`), `EXCISE_DUTY_PERCENT` (default `12.5`), `WITHHOLDING_TAX_PERCENT` (default `20`)
- All real stakes, payouts, cashouts, and void refunds flow through the atomic double-entry `real_wallet_ledger` table (`UNIQUE(source_id, entry_type)`), preventing overdrafts and duplicate credits. Demo result simulation (`/simulate`) is automatically disabled on real-money tickets.
- Before enabling live wagering for the public, ensure you have a commercial licensed odds/settlement feed (do not rely on free ESPN fallback), live Makamesco Nexus Pay M-Pesa keys & HTTPS webhooks (`NEXUSPAY_ENABLED=true`, `NEXUSPAY_SECRET_KEY=...`), Redis (`REDIS_URL`), HTTPS, and an independent security & compliance audit.

## Stack
- Node.js 20+ (Node.js 22 LTS recommended)
- Express REST API
- SQLite via better-sqlite3
- bcrypt password hashing
- Signed, HTTP-only session cookie
- Helmet security headers and rate-limited authentication routes
- Makamesco Nexus Pay M-Pesa STK Push & admin-approved B2C payout integration with idempotent wallet ledgering
- Shared Redis rate limiting for production deployments
- Responsive vanilla HTML/CSS/JavaScript frontend

## Run on Windows / VS Code
1. Extract the ZIP and open the `more-bets` folder in VS Code.
2. Open **Terminal → New Terminal**.
3. Run `npm install`.
4. Copy `.env.example` to `.env`.
   - Set `SESSION_SECRET` to a cryptographically random value of at least 32 characters.
   - Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` to a unique admin account; the password must be at least 14 characters.
   - Before deployment, set `NODE_ENV=production` and `APP_ORIGIN` to the exact public HTTPS origin (for example, `https://your-domain.example`).
   - If deployed behind a fixed number of trusted reverse proxies, set `TRUST_PROXY_HOPS` to that exact count. Leave it empty otherwise; do not trust arbitrary forwarded headers.
   - Production also requires a Redis service (`REDIS_URL`) and 32-byte hex `MFA_ENCRYPTION_KEY`.
   - To enable email recovery, configure `RESEND_API_KEY` and `PASSWORD_RESET_FROM_EMAIL`.
   - To enable SMS recovery, configure `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER`.
   - Add your Makamesco Nexus Pay Secret Key (`NEXUSPAY_SECRET_KEY=sk_...`) and set `NEXUSPAY_ENABLED=true` when ready.
5. Run `npm run dev` (or `npm start`).
6. Open `http://localhost:3000`.

## Live Sportsbook Data Providers
Configure real-time global fixtures and live bookmaker odds in `.env`:
- **API-Football (`API_FOOTBALL_KEY`)**: pulls every live football match in play worldwide (`fixtures?live=all`), today's/tomorrow's global schedule, and real live & pre-match bookmaker odds (`1X2`, `Over/Under`, `GG/NG`, `Double Chance`, `DNB`, `Odd/Even`). If calling via RapidAPI, also set `API_FOOTBALL_RAPIDAPI_HOST`.
- **The Odds API (`ODDS_API_KEY`)**: pulls real decimal bookmaker odds and live scores across Football, Basketball (NBA), Tennis, and Rugby, and reports remaining quota in `/api/sports/meta`.
- **Auto mode (`SPORTS_PROVIDER=auto`, default)**: uses both API-Football (global football) + The Odds API (basketball/tennis/rugby) when both keys are present, uses whichever single key is configured, or falls back to ESPN's public scoreboard when neither key is set.
- Adjust polling cadence with `SPORTS_SYNC_INTERVAL_MS` (defaults to `60000` ms when API keys are set to preserve free-tier quotas).

## Password recovery
The sign-in dialog provides a password-recovery flow by email or SMS. New accounts can optionally add a phone number in international E.164 format (for example, `+254712345678`); the number must be verified by SMS before it is eligible for recovery. Adding or replacing a number in account settings requires the current password and SMS verification. Phone numbers added before ownership verification was introduced are removed during migration and must be re-added and verified. Recovery and verification codes expire after 10 minutes and are single-use, with a five-guess limit. SMS delivery is capped at five messages per number per 24 hours with a 60-second resend cooldown. Configure the relevant provider settings in `.env`; unconfigured recovery delivery is logged by the server, and recovery responses do not disclose whether an account exists.

## Makamesco Nexus Pay (M-Pesa STK Push & Admin-Approved Withdrawals)
MORE BETS and Nexer Pay use **Makamesco Nexus Pay** (`https://mpesa.makamescopay.com`) for M-Pesa STK Push deposits and admin-approved B2C withdrawals:
- Paste your Nexus Pay Secret Key (`NEXUSPAY_SECRET_KEY=sk_live_...` or `sk_test_...`) into `.env` and set `NEXUSPAY_ENABLED=true`.
- Point your Makamesco Nexus Pay dashboard webhook URL to `https://your-domain.example/api/payments/nexuspay/webhook` (and optionally set `NEXUSPAY_WEBHOOK_SECRET` / `NEXUSPAY_WEBHOOK_TOKEN` for cryptographic signature verification).
- Every deposit is idempotently credited via `wallet_ledger` (`UNIQUE(payment_id)`), preventing double credits.
- For payouts, set `NEXUSPAY_B2C_ENABLED=true`. Every customer withdrawal reserves funds in `pending_admin` until an administrator explicitly approves it and re-enters their Admin password in the Admin Panel.

Run all unit tests with `npm test`. They use mocked provider responses and never charge a real phone.

## Administrator
On first startup, the server creates an administrator account from `ADMIN_EMAIL` and `ADMIN_PASSWORD` if both are configured and that email does not already exist. The example environment leaves both values blank intentionally.

## Project structure
```text
more-bets/
  public/
    app.js
    sportsbook.js
    index.html
    styles.css
  src/
    wallet/
      realWallet.js     # Real KSh atomic ledger, KRA tax & max-payout risk engine
    games/
      engine.js         # 7 provably-fair instant casino games (demo & real KSh)
      routes.js         # /api/games REST endpoints
    sportsbook/
      catalog.js        # Market builders & decimal odds rounding helpers
      liveFeed.js       # ESPN public scoreboard fallback fetcher
      providers/
        apiFootball.js  # API-Football v3 live fixtures & live/pre-match odds
        theOddsApi.js   # The Odds API v4 multi-sport decimal odds & scores
        providerManager.js # Auto-selects active provider(s) from .env
      engine.js         # Live sync, pricing, demo/real bets, jackpot & auto-settlement
      routes.js         # /api/sports REST + SSE live feed + refresh + admin settle
  test/
    games.test.js
    nexerpayBridge.test.js
    nexuspay.test.js
    realWallet.test.js
    sportsbook.test.js
  data/                 # SQLite database created automatically
  nexuspay.js
  server.js
  package.json
  .env.example
  README.md
```

## Important engineering notes
This is a local starter, not a security-audited production deployment. Do not use it for real-money wagering or represent simulated credits as cash. API writes enforce the configured same-origin `Origin`; password changes and resets invalidate prior sessions. Production rate limits use Redis and fail startup if Redis cannot connect. Before any public deployment, arrange independent security and legal review, HTTPS, secure secret management, database backups and restore tests, monitoring, configured and tested email/SMS recovery delivery, data-retention rules, CSRF protection appropriate to the final auth design, and automated tests. Nexus Pay webhooks support HMAC-SHA256 signature verification (`NEXUSPAY_WEBHOOK_SECRET`) and idempotent wallet ledgering. Keep financial switches off until your Nexus Pay keys and webhook callbacks have been verified.

## Flight visuals and sound

The flight screen includes a live red SVG flight trace, a larger animated aircraft, a fly-away end animation, and an optional original synthesized engine-style sound effect. Browsers require a user gesture to enable audio; players can toggle sound with the SOUND button. The sound is generated in the browser and is not a recording copied from another operator.

Makamesco Nexus Pay STK deposits and admin-approved B2C withdrawals are implemented and controlled via `.env`. Do not enable live public deposits until users can access their funds and the required compliance, customer-support, refund/withdrawal, security, and game-integrity controls are ready.
