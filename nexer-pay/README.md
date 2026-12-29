# Nexer Pay

A modern Kenyan **Consumer Digital Wallet** and **Hosted Checkout / Payment Links** platform built with Node.js, Express, SQLite, and vanilla HTML/CSS/JS.

## Features
- **Consumer Digital Wallet:** Instant account creation with `@nexertag`, wallet account number, 4-digit PIN security, and real-time KSh balance tracking.
- **Free P2P Send & Money Requests:** Look up any Nexer Pay user by `@nexertag`, phone, or email; send money instantly with zero fees or send/pay money requests.
- **Top Up & Withdraw:** Sandbox M-Pesa STK Push, Visa/Mastercard, Airtel Money top-ups, and withdrawals to M-Pesa, Airtel Money, or Kenyan Bank accounts with transparent fee previews.
- **Kenya Bills & Airtime:** Pay KPLC Prepaid (with instant 20-digit token receipt in sandbox), KPLC Postpaid, Nairobi Water, Safaricom Home Fibre, Zuku, DStv, GOtv, SHA/NHIF, or custom Paybill/Till, plus Safaricom, Airtel, and Telkom airtime.
- **Hosted Checkout & Payment Links (`/pay/:slug`):** Create shareable fixed-amount or flexible-amount checkout links accepting M-Pesa STK Push, Card, Airtel Money, and Nexer Wallet, with automatic merchant settlement and instant receipts.

## Run
```powershell
cd nexer-pay
npm run dev
```
Runs at `http://localhost:4000` by default (can run side-by-side with MORE BETS on port `3000`).

## Real Makamesco Nexus Pay M-Pesa Setup
1. Copy `nexer-pay/.env.example` to `nexer-pay/.env`.
2. Sign in to your [Makamesco Nexus Pay](https://makamescopay.com/) dashboard and copy your Secret Key (`sk_live_...` or `sk_test_...`).
3. Set these values in `nexer-pay/.env`:
   ```env
   NEXUSPAY_ENABLED=true
   NEXUSPAY_SECRET_KEY=sk_live_your_secret_key
   ```
4. Set your Nexus Pay dashboard webhook URL to `https://<your-https-host>/api/mpesa/webhook` (and optionally configure `NEXUSPAY_WEBHOOK_SECRET`).
5. Restart Nexer Pay. Both **Wallet Top-Up** and **Hosted Checkout (`/pay/:slug`)** will now send real M-Pesa STK Push PIN prompts via Makamesco Nexus Pay and credit wallets strictly once with the M-Pesa Receipt Number.

## Test
```powershell
cd nexer-pay
npm test
```
