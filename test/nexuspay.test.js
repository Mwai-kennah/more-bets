"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const nexuspay = require("../nexuspay");

test("normalizes Kenyan M-Pesa phone numbers and rejects invalid formats", () => {
  assert.equal(nexuspay.normalizeKenyanMpesaPhone("0712345678"), "254712345678");
  assert.equal(nexuspay.normalizeKenyanMpesaPhone("+254712345678"), "254712345678");
  assert.equal(nexuspay.normalizeKenyanMpesaPhone("254112345678"), "254112345678");
  assert.throws(() => nexuspay.normalizeKenyanMpesaPhone("0800123456"), /valid Kenyan/i);
});

test("requires NEXUSPAY_SECRET_KEY when enabled and sends X-API-Key to Makamesco STK endpoint", async () => {
  assert.throws(
    () => nexuspay.getSettings({ NEXUSPAY_ENABLED: "true", NEXUSPAY_SECRET_KEY: "" }),
    /NEXUSPAY_SECRET_KEY/
  );

  const settings = nexuspay.getSettings({
    NEXUSPAY_ENABLED: "true",
    NEXUSPAY_SECRET_KEY: "sk_live_demo_secret_123"
  });
  assert.equal(settings.baseUrl, "https://mpesa.makamescopay.com");
  assert.equal(settings.environment, "live");

  let captured = null;
  const fetcher = async (url, opts) => {
    captured = { url, headers: opts.headers, body: JSON.parse(opts.body) };
    return new Response(JSON.stringify({
      success: true,
      checkoutRequestID: "NXP_CHK_001",
      merchantRequestID: "NXP_MR_001",
      customerMessage: "Enter your M-Pesa PIN"
    }), { status: 200 });
  };

  const res = await nexuspay.initiateStkPush(settings, {
    amount: 500,
    phone: "0712345678",
    accountReference: "MB-ORDER-1",
    transactionDesc: "MORE BETS Deposit"
  }, fetcher);

  assert.equal(res.ok, true);
  assert.equal(res.checkoutRequestId, "NXP_CHK_001");
  assert.equal(captured.url, "https://mpesa.makamescopay.com/api/payments/stkpush");
  assert.equal(captured.headers["X-API-Key"], "sk_live_demo_secret_123");
  assert.equal(captured.body.phoneNumber, "254712345678");
  assert.equal(captured.body.amount, 500);
  assert.equal(captured.body.accountReference, "MB-ORDER-1");
});

test("verifies Makamesco Nexus Pay webhook HMAC signatures and parses flat, nested, and B2C payloads", () => {
  const settings = nexuspay.getSettings({
    NEXUSPAY_ENABLED: "true",
    NEXUSPAY_SECRET_KEY: "sk_live_abc",
    NEXUSPAY_WEBHOOK_SECRET: "whsec_my_secret_123",
    NEXUSPAY_WEBHOOK_TOKEN: "tok_abc_123"
  });

  const payload = {
    event: "payment.completed",
    status: "completed",
    checkoutRequestID: "NXP_CHK_555",
    accountReference: "MB555",
    amount: 1200,
    mpesaReceiptNumber: "TKL9X8M2P1",
    phoneNumber: "254712345678"
  };
  const rawBody = JSON.stringify(payload);
  const sig = nexuspay.signPayload(rawBody, "whsec_my_secret_123");

  assert.equal(nexuspay.verifyWebhookRequest({
    rawBody,
    headers: { "x-nexus-signature": `sha256=${sig}` },
    queryToken: "tok_abc_123",
    settings
  }), true);

  assert.equal(nexuspay.verifyWebhookRequest({
    rawBody,
    headers: { "x-nexus-signature": "sha256=deadbeef" },
    queryToken: "tok_abc_123",
    settings
  }), false);

  const parsed = nexuspay.parseWebhookPayload(payload);
  assert.equal(parsed.status, "completed");
  assert.equal(parsed.checkoutRequestId, "NXP_CHK_555");
  assert.equal(parsed.amountKes, 1200);
  assert.equal(parsed.receipt, "TKL9X8M2P1");

  const b2c = nexuspay.parseB2CWebhookPayload({
    event: "payout.completed",
    data: { reference: "WD-99", status: "completed", amount: 500, mpesaReceiptNumber: "UJK7778889" }
  });
  assert.equal(b2c.reference, "WD-99");
  assert.equal(b2c.status, "succeeded");
  assert.equal(b2c.receipt, "UJK7778889");
});

test("initiates admin-approved B2C payouts via Makamesco Nexus Pay", async () => {
  const settings = nexuspay.getSettings({
    NEXUSPAY_B2C_ENABLED: "true",
    NEXUSPAY_SECRET_KEY: "sk_live_b2c_key"
  });
  let sent = null;
  const fetcher = async (url, opts) => {
    sent = { url, key: opts.headers["X-API-Key"], body: JSON.parse(opts.body) };
    return new Response(JSON.stringify({
      success: true,
      transactionId: "B2C-001",
      status: "completed",
      mpesaReceiptNumber: "UAB1234567"
    }), { status: 200 });
  };

  const out = await nexuspay.initiateB2CPayout(settings, {
    amount: 2500,
    phone: "+254712345678",
    reference: "WD-001",
    remarks: "MORE BETS withdrawal"
  }, fetcher);

  assert.equal(out.ok, true);
  assert.equal(out.status, "succeeded");
  assert.equal(out.receipt, "UAB1234567");
  assert.equal(sent.url, "https://mpesa.makamescopay.com/api/payments/b2c");
  assert.equal(sent.key, "sk_live_b2c_key");
  assert.equal(sent.body.phoneNumber, "254712345678");
  assert.equal(sent.body.amount, 2500);
});

test("production rejects unsigned webhooks when neither NEXUSPAY_WEBHOOK_SECRET nor NEXUSPAY_WEBHOOK_TOKEN is set", () => {
  const unsafeProd = nexuspay.getSettings({
    NODE_ENV: "production",
    NEXUSPAY_ENABLED: "true",
    NEXUSPAY_SECRET_KEY: "sk_live_prod_key"
  });
  assert.equal(
    nexuspay.verifyWebhookRequest({ rawBody: "{}", headers: {}, queryToken: "", settings: unsafeProd }),
    false
  );

  const safeProd = nexuspay.getSettings({
    NODE_ENV: "production",
    NEXUSPAY_ENABLED: "true",
    NEXUSPAY_SECRET_KEY: "sk_live_prod_key",
    NEXUSPAY_WEBHOOK_TOKEN: "prod-random-token-123"
  });
  assert.equal(
    nexuspay.verifyWebhookRequest({ rawBody: "{}", headers: {}, queryToken: "wrong", settings: safeProd }),
    false
  );
  assert.equal(
    nexuspay.verifyWebhookRequest({ rawBody: "{}", headers: {}, queryToken: "prod-random-token-123", settings: safeProd }),
    true
  );
});
