"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const { createNexerPayBridge, verifyWebhookSignature } = require("../src/wallet/nexerPayClient");
const { createDatabase: createNexerDb } = require("../nexer-pay/src/db");
const { createNexerPayService, signWebhookPayload } = require("../nexer-pay/src/service");

function createMoreBetsDb() {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone_number TEXT,
      password_hash TEXT NOT NULL,
      credits INTEGER NOT NULL DEFAULT 0
    );
  `);
  db.prepare(
    "INSERT INTO users(name, email, phone_number, password_hash, credits) VALUES('Kevin Player', 'kevin@example.com', '+254712345678', 'hash', 0)"
  ).run();
  return db;
}

test("end-to-end MORE BETS deposit flows into Nexer Pay merchant wallet and credits player via signed webhook strictly once", async () => {
  const mbDb = createMoreBetsDb();
  const nxpDb = createNexerDb(":memory:");
  const WEBHOOK_SECRET = "super-secret-webhook-signing-key-32chars";
  const API_KEY = "super-secret-merchant-api-key-32chars";

  let receivedWebhooks = 0;

  // In-process fetcher routing Nexer Pay webhook -> MORE BETS bridge, and MORE BETS -> Nexer Pay merchant API
  let mbBridge;
  const nxpService = createNexerPayService(nxpDb, {
    sandbox: true,
    webhookSecret: WEBHOOK_SECRET,
    fetcher: async (url, opts) => {
      if (String(url).endsWith("/api/payments/nexerpay/webhook")) {
        receivedWebhooks += 1;
        const rawBody = String(opts.body || "");
        const sig = opts.headers["X-NexerPay-Signature"];
        const res = mbBridge.handleWebhook({
          rawBody,
          signatureHeader: sig,
          payload: JSON.parse(rawBody)
        });
        return new Response(JSON.stringify(res), { status: res.error ? (res.status || 400) : 200 });
      }
      throw new Error(`Unexpected Nexer Pay outbound fetch: ${url}`);
    }
  });

  mbBridge = createNexerPayBridge(mbDb, {
    appOrigin: "https://morebets.example",
    configOverride: {
      enabled: true,
      apiUrl: "https://nexerpay.example",
      publicUrl: "https://nexerpay.example",
      apiKey: API_KEY,
      webhookSecret: WEBHOOK_SECRET,
      merchantTag: "morebets_treasury",
      minAmount: 10,
      maxAmount: 500000
    },
    fetcher: async (url, opts = {}) => {
      assert.equal(opts.headers.Authorization, `Bearer ${API_KEY}`);
      const u = String(url);
      if (u.endsWith("/api/merchant/checkout-sessions") && opts.method === "POST") {
        const created = nxpService.createMerchantCheckoutSession(JSON.parse(opts.body));
        return new Response(JSON.stringify(created), { status: 201 });
      }
      const match = u.match(/\/api\/merchant\/checkout-sessions\/([^/]+)$/);
      if (match) {
        const session = nxpService.getMerchantCheckoutSession(decodeURIComponent(match[1]));
        return new Response(JSON.stringify({ session }), { status: session ? 200 : 404 });
      }
      throw new Error(`Unexpected MORE BETS outbound fetch: ${u}`);
    }
  });

  const player = mbDb.prepare("SELECT * FROM users WHERE id=1").get();

  // 1. MORE BETS initiates deposit -> creates single-use checkout session on Nexer Pay
  const init = await mbBridge.initiateDeposit(player, { amount: 1500 });
  assert.ok(!init.error, init.error);
  assert.ok(init.deposit.slug);
  assert.equal(init.checkoutUrl, `https://nexerpay.example/pay/${init.deposit.slug}`);
  assert.equal(init.deposit.status, "pending");

  // 2. Player completes payment on Nexer Pay hosted checkout
  const payRes = await nxpService.processHostedCheckout(init.deposit.slug, {
    method: "mpesa",
    payerName: "Kevin Player",
    phone: "0712345678"
  });
  assert.ok(!payRes.error, payRes.error);
  assert.equal(payRes.receipt.amountKes, 1500);
  assert.ok(payRes.receipt.returnUrl.includes(init.deposit.id));

  // 3. Verify funds landed in @morebets_treasury wallet on Nexer Pay (net of checkout fee)
  const merchant = nxpDb.prepare("SELECT * FROM users WHERE nexer_tag='morebets_treasury'").get();
  assert.ok(merchant);
  assert.equal(merchant.balance_kes, 1500 - payRes.receipt.feeKes);

  // 4. Verify single-use checkout link is now deactivated so player can't pay twice
  const secondPay = await nxpService.processHostedCheckout(init.deposit.slug, {
    method: "mpesa",
    payerName: "Kevin Player",
    phone: "0712345678"
  });
  assert.match(secondPay.error, /paused/i);

  // 5. Verify signed webhook fired and credited MORE BETS player KSh balance atomically
  assert.equal(receivedWebhooks, 1);
  const playerAfter = mbDb.prepare("SELECT credits FROM users WHERE id=1").get();
  assert.equal(playerAfter.credits, 1500);

  // 6. Tampered webhook signature MUST be rejected with 403
  const rawFake = JSON.stringify({ event: "checkout.completed", externalRef: init.deposit.id, amountKes: 1500 });
  assert.equal(verifyWebhookSignature(rawFake, "sha256=deadbeef", WEBHOOK_SECRET), false);
  const badWebhook = mbBridge.handleWebhook({
    rawBody: rawFake,
    signatureHeader: "sha256=deadbeef",
    payload: JSON.parse(rawFake)
  });
  assert.equal(badWebhook.status, 403);

  // 7. Replaying valid webhook or calling verifyDeposit MUST NOT double-credit
  const replayBody = JSON.stringify({
    event: "checkout.completed",
    externalRef: init.deposit.id,
    nexerReference: payRes.receipt.reference,
    amountKes: 1500,
    method: "mpesa"
  });
  const replay = mbBridge.handleWebhook({
    rawBody: replayBody,
    signatureHeader: signWebhookPayload(replayBody, WEBHOOK_SECRET),
    payload: JSON.parse(replayBody)
  });
  assert.equal(replay.alreadyCredited, true);

  const verified = await mbBridge.verifyDeposit(1, init.deposit.id);
  assert.equal(verified.ok, true);
  assert.equal(verified.credits, 1500);
  assert.equal(mbDb.prepare("SELECT credits FROM users WHERE id=1").get().credits, 1500);
});

test("server-to-server verifyDeposit reconciles and credits deposit if webhook was missed", async () => {
  const mbDb = createMoreBetsDb();
  const nxpDb = createNexerDb(":memory:");
  const API_KEY = "test-merchant-key-1234567890";

  // Simulate webhook network failure on Nexer Pay side
  const nxpService = createNexerPayService(nxpDb, {
    sandbox: true,
    webhookSecret: "whsec",
    fetcher: async () => { throw new Error("Simulated webhook timeout"); }
  });

  const mbBridge = createNexerPayBridge(mbDb, {
    appOrigin: "http://localhost:3000",
    configOverride: {
      enabled: true,
      apiUrl: "http://localhost:4000",
      publicUrl: "http://localhost:4000",
      apiKey: API_KEY,
      webhookSecret: "whsec",
      merchantTag: "morebets",
      minAmount: 10,
      maxAmount: 500000
    },
    fetcher: async (url, opts = {}) => {
      const u = String(url);
      if (u.endsWith("/api/merchant/checkout-sessions") && opts.method === "POST") {
        return new Response(JSON.stringify(nxpService.createMerchantCheckoutSession(JSON.parse(opts.body))), { status: 201 });
      }
      const match = u.match(/\/api\/merchant\/checkout-sessions\/([^/]+)$/);
      if (match) {
        const session = nxpService.getMerchantCheckoutSession(decodeURIComponent(match[1]));
        return new Response(JSON.stringify({ session }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    }
  });

  const player = mbDb.prepare("SELECT * FROM users WHERE id=1").get();
  const init = await mbBridge.initiateDeposit(player, { amount: 750 });
  assert.ok(!init.error);

  // Payment completes on Nexer Pay, webhook fails due to simulated timeout
  const paid = await nxpService.processHostedCheckout(init.deposit.slug, {
    method: "mpesa",
    payerName: "Kevin Player",
    phone: "0712345678"
  });
  assert.ok(!paid.error);
  // Balance still 0 before verification because webhook timed out
  assert.equal(mbDb.prepare("SELECT credits FROM users WHERE id=1").get().credits, 0);

  // Player clicks Verify Payment (or returns via returnUrl) -> server-to-server reconciliation credits KSh 750
  const reconciled = await mbBridge.verifyDeposit(1, init.deposit.id);
  assert.equal(reconciled.ok, true);
  assert.equal(reconciled.credited, true);
  assert.equal(reconciled.credits, 750);
  assert.equal(mbDb.prepare("SELECT credits FROM users WHERE id=1").get().credits, 750);
});
