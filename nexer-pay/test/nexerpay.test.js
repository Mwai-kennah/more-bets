"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createDatabase, normalizePhone, normalizeTag } = require("../src/db");
const { createNexerPayService } = require("../src/service");

test("normalizes Kenyan phone numbers and NexerTags", () => {
  assert.equal(normalizePhone("0712345678"), "+254712345678");
  assert.equal(normalizePhone("254712345678"), "+254712345678");
  assert.equal(normalizePhone("+254112345678"), "+254112345678");
  assert.equal(normalizePhone("invalid"), null);

  assert.equal(normalizeTag("@Amina_Pay"), "amina_pay");
  assert.equal(normalizeTag("ab"), null);
});

test("handles registration, top-up, PIN-protected P2P send, and money requests atomically", async () => {
  const db = createDatabase(":memory:");
  const svc = createNexerPayService(db, { sandbox: true });

  const u1 = (await svc.registerUser({
    name: "Amina Wanjiku",
    email: "amina@example.com",
    phone: "0712345678",
    nexerTag: "amina",
    password: "Password123!",
    pin: "1234"
  })).user;

  const u2 = (await svc.registerUser({
    name: "Brian Otieno",
    email: "brian@example.com",
    phone: "0722334455",
    nexerTag: "brian",
    password: "Password123!",
    pin: "4321"
  })).user;

  // Top up Amina KSh 5,000
  const topup = await svc.topUpWallet(u1.id, { amount: 5000, channel: "mpesa" });
  assert.equal(topup.user.balanceKes, 5000);

  // Wrong PIN rejected
  const badPin = await svc.sendMoney(u1.id, { recipientIdentifier: "@brian", amount: 1000, pin: "0000" });
  assert.match(badPin.error, /PIN/i);

  // Valid P2P transfer
  const sent = await svc.sendMoney(u1.id, { recipientIdentifier: "@brian", amount: 1200, note: "Dinner", pin: "1234" });
  assert.equal(sent.user.balanceKes, 3800);
  assert.equal(svc.getUserById(u2.id).balance_kes, 1200);

  // Money request from Brian to Amina -> Amina pays
  const reqRes = svc.createMoneyRequest(u2.id, { payerIdentifier: "@amina", amount: 300, note: "Uber share" });
  assert.ok(reqRes.requestId);
  const paid = await svc.payMoneyRequest(u1.id, reqRes.requestId, "1234");
  assert.equal(paid.user.balanceKes, 3500);
  assert.equal(svc.getUserById(u2.id).balance_kes, 1500);

  db.close();
});

test("pays KPLC prepaid bill with generated token, buys airtime, and processes withdrawals with fee", async () => {
  const db = createDatabase(":memory:");
  const svc = createNexerPayService(db, { sandbox: true });
  const u = (await svc.registerUser({
    name: "Faith Mwangi",
    email: "faith@example.com",
    phone: "0711223344",
    nexerTag: "faith",
    password: "Password123!",
    pin: "2468"
  })).user;

  await svc.topUpWallet(u.id, { amount: 3000, channel: "card" });

  // KPLC Prepaid token
  const bill = await svc.payBill(u.id, {
    billerKey: "kplc_prepaid",
    accountNumber: "14203948512",
    amount: 500,
    pin: "2468"
  });
  assert.match(bill.token, /^\d{4}-\d{4}-\d{4}-\d{4}-\d{4}$/);
  assert.equal(bill.user.balanceKes, 2500);

  // Airtime
  const air = await svc.buyAirtime(u.id, {
    telcoKey: "safaricom",
    phone: "0711223344",
    amount: 100,
    pin: "2468"
  });
  assert.equal(air.user.balanceKes, 2400);

  // Withdraw 500 (fee 15 -> total debit 515)
  const wd = await svc.withdrawWallet(u.id, {
    channel: "mpesa",
    destination: "0711223344",
    amount: 500,
    pin: "2468"
  });
  assert.equal(wd.transaction.feeKes, 15);
  assert.equal(wd.user.balanceKes, 1885);

  db.close();
});

test("creates payment links and processes hosted checkout via M-Pesa, Card, and Nexer Wallet", async () => {
  const db = createDatabase(":memory:");
  const svc = createNexerPayService(db, { sandbox: true });

  const merchant = (await svc.registerUser({
    name: "Nairobi Studio",
    email: "studio@example.com",
    phone: "0700111222",
    nexerTag: "nairobi_studio",
    password: "Password123!",
    pin: "1111"
  })).user;

  const customer = (await svc.registerUser({
    name: "Kevin Kamau",
    email: "kevin@example.com",
    phone: "0700333444",
    nexerTag: "kevin",
    password: "Password123!",
    pin: "9999"
  })).user;
  await svc.topUpWallet(customer.id, { amount: 4000, channel: "mpesa" });

  const created = svc.createPaymentLink(merchant.id, {
    title: "Logo Design Package",
    description: "50% deposit",
    amount: 2000,
    methods: ["mpesa", "card", "airtel", "nexer_wallet"]
  });
  assert.ok(created.link.slug);

  // M-Pesa hosted checkout (1.5% fee = 30 -> merchant receives 1970)
  const mpesaPay = await svc.processHostedCheckout(created.link.slug, {
    method: "mpesa",
    payerName: "Walk-in Client",
    phone: "0799887766"
  });
  assert.equal(mpesaPay.receipt.status, "completed");
  assert.equal(mpesaPay.receipt.feeKes, 30);
  assert.equal(svc.getUserById(merchant.id).balance_kes, 1970);

  // Nexer Wallet hosted checkout (0% fee -> merchant receives full 2000)
  const walletPay = await svc.processHostedCheckout(created.link.slug, {
    method: "nexer_wallet",
    payerName: "Kevin Kamau",
    pin: "9999"
  }, customer.id);
  assert.equal(walletPay.receipt.feeKes, 0);
  assert.equal(svc.getUserById(customer.id).balance_kes, 2000);
  assert.equal(svc.getUserById(merchant.id).balance_kes, 3970);

  // Pausing link blocks further payments
  svc.togglePaymentLink(merchant.id, created.link.id);
  const pausedAttempt = await svc.processHostedCheckout(created.link.slug, {
    method: "mpesa",
    payerName: "Late Client",
    phone: "0799887766"
  });
  assert.match(pausedAttempt.error, /paused/i);

  db.close();
});

test("processes real Makamesco Nexus Pay STK Push for hosted checkout with webhook confirmation and duplicate idempotency", async () => {
  const nexuspay = require("../src/nexuspay");

  const nexusPaySettings = nexuspay.getSettings({
    NEXUSPAY_ENABLED: "true",
    NEXUSPAY_BASE_URL: "https://mpesa.makamescopay.com",
    NEXUSPAY_SECRET_KEY: "sk_live_test_secret_key",
    NEXUSPAY_MIN_AMOUNT: "10",
    NEXUSPAY_MAX_AMOUNT: "150000"
  });

  const fetcher = async (url, opts = {}) => {
    const u = String(url);
    assert.equal(opts.headers["X-API-Key"], "sk_live_test_secret_key");
    if (u.endsWith("/api/payments/stkpush")) {
      return new Response(JSON.stringify({
        success: true,
        checkoutRequestID: "NXP_CO_999111",
        merchantRequestID: "MR-100",
        customerMessage: "Success. Request accepted for processing"
      }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };

  const db = createDatabase(":memory:");
  const svc = createNexerPayService(db, { sandbox: false, nexusPaySettings, fetcher });
  const merchant = (await svc.registerUser({
    name: "Shop Kenya",
    email: "shop@example.com",
    phone: "0712000111",
    nexerTag: "shopke",
    password: "Password123!",
    pin: "1234"
  })).user;

  const link = svc.createPaymentLink(merchant.id, {
    title: "Real M-Pesa Order",
    amount: 1000,
    methods: ["mpesa"]
  }).link;

  // Step 1: Initiate STK Push via Makamesco Nexus Pay -> pending, merchant NOT credited yet
  const init = await svc.processHostedCheckout(link.slug, {
    method: "mpesa",
    payerName: "Real Customer",
    phone: "0722111222"
  });
  assert.equal(init.pending, true);
  assert.equal(init.checkoutRequestId, "NXP_CO_999111");
  assert.equal(svc.getUserById(merchant.id).balance_kes, 0);

  // Step 2: Makamesco Nexus Pay posts confirmed webhook
  const cbPayload = {
    event: "payment.completed",
    status: "completed",
    checkoutRequestID: "NXP_CO_999111",
    amount: 1000,
    mpesaReceiptNumber: "SJL4K8M2P1",
    phoneNumber: "254722111222",
    resultCode: 0,
    resultDesc: "The service request is processed successfully."
  };
  const cb1 = await svc.handleMpesaStkCallback(cbPayload);
  assert.equal(cb1.status, "completed");
  assert.equal(cb1.mpesaReceipt, "SJL4K8M2P1");
  // Merchant receives net (1000 - 15 fee = 985)
  assert.equal(svc.getUserById(merchant.id).balance_kes, 985);

  // Step 3: Duplicate webhook must NOT double-credit
  const cb2 = await svc.handleMpesaStkCallback(cbPayload);
  assert.equal(cb2.alreadyFinalized, true);
  assert.equal(svc.getUserById(merchant.id).balance_kes, 985);

  // Step 4: Frontend status poll sees completed + real M-Pesa receipt
  const st = await svc.getMpesaPaymentStatus(init.paymentId);
  assert.equal(st.payment.status, "completed");
  assert.equal(st.payment.mpesaReceipt, "SJL4K8M2P1");
  assert.equal(st.payment.receipt.mpesaReceipt, "SJL4K8M2P1");

  db.close();
});
