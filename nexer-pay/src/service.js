"use strict";

const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const {
  generateReference,
  generateWalletNumber,
  normalizePhone,
  normalizeTag,
  generateKplcToken
} = require("./db");
const nexuspay = require("./nexuspay");

const BILLERS = [
  { key: "kplc_prepaid", name: "KPLC Prepaid (Tokens)", paybill: "888880", category: "Electricity", accountLabel: "Meter Number", feeKes: 0, generatesToken: true },
  { key: "kplc_postpaid", name: "KPLC Postpaid", paybill: "888888", category: "Electricity", accountLabel: "Account Number", feeKes: 0 },
  { key: "nairobi_water", name: "Nairobi Water", paybill: "444400", category: "Water", accountLabel: "Account Number", feeKes: 0 },
  { key: "safaricom_fibre", name: "Safaricom Home Fibre", paybill: "150501", category: "Internet", accountLabel: "Account Number", feeKes: 0 },
  { key: "zuku", name: "Zuku Fibre / TV", paybill: "320320", category: "Internet & TV", accountLabel: "Account Number", feeKes: 0 },
  { key: "dstv", name: "DStv Kenya", paybill: "444900", category: "TV", accountLabel: "Smartcard Number", feeKes: 0 },
  { key: "gotv", name: "GOtv Kenya", paybill: "423655", category: "TV", accountLabel: "IUC Number", feeKes: 0 },
  { key: "sha", name: "SHA / NHIF", paybill: "200222", category: "Health", accountLabel: "ID / Member Number", feeKes: 0 },
  { key: "custom_paybill", name: "Any Paybill / Till", paybill: "CUSTOM", category: "Business", accountLabel: "Paybill or Till + Account", feeKes: 15 }
];

const TELCOS = [
  { key: "safaricom", name: "Safaricom" },
  { key: "airtel", name: "Airtel Kenya" },
  { key: "telkom", name: "Telkom Kenya" }
];

function computeWithdrawFee(amount) {
  if (amount <= 500) return 15;
  if (amount <= 2500) return 28;
  if (amount <= 10000) return 55;
  return 105;
}

function computeCheckoutFee(amount, method) {
  if (method === "nexer_wallet") return 0;
  if (method === "card") return Math.max(10, Math.round(amount * 0.029));
  return Math.max(5, Math.round(amount * 0.015));
}

function publicUser(u) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    phone: u.phone,
    nexerTag: u.nexer_tag,
    walletNumber: u.wallet_number,
    balanceKes: u.balance_kes,
    createdAt: u.created_at
  };
}

function signWebhookPayload(rawBody, secret) {
  const sig = crypto.createHmac("sha256", String(secret || "")).update(String(rawBody)).digest("hex");
  return `sha256=${sig}`;
}

function createNexerPayService(db, { sandbox = true, nexusPaySettings = null, fetcher = global.fetch, webhookSecret = "" } = {}) {
  const getNexusPay = () => nexusPaySettings || nexuspay.getSettings();

  async function dispatchCheckoutWebhook(linkRow, paymentInfo) {
    if (!linkRow || !linkRow.webhook_url) return { skipped: true };
    const merchant = getUserById(linkRow.user_id);
    const bodyObj = {
      event: "checkout.completed",
      externalRef: linkRow.external_ref || null,
      slug: linkRow.slug,
      nexerReference: paymentInfo.reference,
      mpesaReceipt: paymentInfo.mpesaReceipt || null,
      amountKes: paymentInfo.amountKes,
      feeKes: paymentInfo.feeKes || 0,
      netKes: paymentInfo.netKes ?? (paymentInfo.amountKes - (paymentInfo.feeKes || 0)),
      method: paymentInfo.method,
      merchantTag: merchant ? merchant.nexer_tag : null,
      payerName: paymentInfo.payerName || "Customer",
      payerContact: paymentInfo.payerContact || "",
      paidAt: paymentInfo.paidAt || Date.now()
    };
    const rawBody = JSON.stringify(bodyObj);
    const headers = {
      "Content-Type": "application/json",
      "X-NexerPay-Event": "checkout.completed"
    };
    if (webhookSecret) {
      headers["X-NexerPay-Signature"] = signWebhookPayload(rawBody, webhookSecret);
    }
    try {
      const res = await fetcher(linkRow.webhook_url, {
        method: "POST",
        headers,
        body: rawBody
      });
      if (res && res.ok) {
        db.prepare("UPDATE payment_links SET webhook_sent_at=? WHERE id=?").run(Date.now(), linkRow.id);
        return { ok: true, status: res.status };
      }
      return { ok: false, status: res ? res.status : 0 };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  function ensureMerchantAccount({ merchantTag = "morebets", merchantName = "MORE BETS Treasury", merchantEmail = "treasury@morebets.local" } = {}) {
    const cleanTag = normalizeTag(merchantTag || "morebets") || "morebets";
    let existing = db.prepare("SELECT * FROM users WHERE nexer_tag=?").get(cleanTag);
    if (existing) return existing;

    const byEmail = db.prepare("SELECT * FROM users WHERE email=?").get(String(merchantEmail).toLowerCase());
    if (byEmail) return byEmail;

    const passHash = bcrypt.hashSync(crypto.randomBytes(24).toString("hex"), 10);
    const pinHash = bcrypt.hashSync("0000", 10);
    const walletNumber = generateWalletNumber();
    const phone = `+2547${String(crypto.randomInt(10000000, 99999999))}`;
    const now = Date.now();
    const info = db.prepare(`
      INSERT INTO users(name, email, phone, nexer_tag, wallet_number, password_hash, pin_hash, balance_kes, created_at)
      VALUES(?, ?, ?, ?, ?, ?, ?, 0, ?)
    `).run(merchantName, String(merchantEmail).toLowerCase(), phone, cleanTag, walletNumber, passHash, pinHash, now);
    return getUserById(info.lastInsertRowid);
  }

  function getUserById(id) {
    return db.prepare("SELECT * FROM users WHERE id=?").get(id);
  }

  function findRecipient(identifier) {
    const raw = String(identifier || "").trim();
    if (!raw) return null;
    const tag = normalizeTag(raw);
    if (raw.startsWith("@") && tag) {
      return db.prepare("SELECT * FROM users WHERE nexer_tag=?").get(tag);
    }
    const phone = normalizePhone(raw);
    if (phone) {
      const byPhone = db.prepare("SELECT * FROM users WHERE phone=?").get(phone);
      if (byPhone) return byPhone;
    }
    if (raw.includes("@")) {
      const byEmail = db.prepare("SELECT * FROM users WHERE email=?").get(raw.toLowerCase());
      if (byEmail) return byEmail;
    }
    if (tag) {
      return db.prepare("SELECT * FROM users WHERE nexer_tag=?").get(tag);
    }
    return null;
  }

  async function registerUser({ name, email, phone, nexerTag, password, pin }) {
    const cleanName = String(name || "").trim();
    const cleanEmail = String(email || "").trim().toLowerCase();
    const cleanPhone = normalizePhone(phone);
    const cleanTag = normalizeTag(nexerTag || cleanName.replace(/[^a-zA-Z0-9]/g, "").slice(0, 14) + crypto.randomInt(10, 99));
    const cleanPass = String(password || "");
    const cleanPin = String(pin || "").trim();

    if (cleanName.length < 2 || cleanName.length > 60) return { error: "Full name must be 2–60 characters." };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) return { error: "Enter a valid email address." };
    if (!cleanPhone) return { error: "Enter a valid Kenyan phone number (e.g. 0712345678 or +254712345678)." };
    if (!cleanTag) return { error: "NexerTag must be 3–24 letters, numbers, or underscores." };
    if (cleanPass.length < 8 || cleanPass.length > 72) return { error: "Password must be 8–72 characters." };
    if (!/^\d{4}$/.test(cleanPin)) return { error: "Wallet PIN must be exactly 4 digits." };

    if (db.prepare("SELECT id FROM users WHERE email=?").get(cleanEmail)) return { error: "An account with this email already exists." };
    if (db.prepare("SELECT id FROM users WHERE phone=?").get(cleanPhone)) return { error: "An account with this phone number already exists." };
    if (db.prepare("SELECT id FROM users WHERE nexer_tag=?").get(cleanTag)) return { error: `NexerTag @${cleanTag} is already taken.` };

    const passwordHash = await bcrypt.hash(cleanPass, 10);
    const pinHash = await bcrypt.hash(cleanPin, 10);
    const walletNumber = generateWalletNumber();
    const now = Date.now();

    const info = db.prepare(`
      INSERT INTO users(name, email, phone, nexer_tag, wallet_number, password_hash, pin_hash, balance_kes, created_at)
      VALUES(?, ?, ?, ?, ?, ?, ?, 0, ?)
    `).run(cleanName, cleanEmail, cleanPhone, cleanTag, walletNumber, passwordHash, pinHash, now);

    return { user: getUserById(info.lastInsertRowid) };
  }

  async function authenticate({ identifier, password }) {
    const raw = String(identifier || "").trim();
    const pass = String(password || "");
    if (!raw || !pass) return { error: "Enter your email/phone and password." };

    const phone = normalizePhone(raw);
    const user = raw.includes("@")
      ? db.prepare("SELECT * FROM users WHERE email=?").get(raw.toLowerCase())
      : phone
        ? db.prepare("SELECT * FROM users WHERE phone=?").get(phone)
        : db.prepare("SELECT * FROM users WHERE nexer_tag=?").get(normalizeTag(raw) || "");

    if (!user || !(await bcrypt.compare(pass, user.password_hash))) {
      return { error: "Invalid login credentials." };
    }
    return { user };
  }

  async function verifyPin(userId, pin) {
    const user = getUserById(userId);
    if (!user) return false;
    if (!/^\d{4}$/.test(String(pin || "").trim())) return false;
    return bcrypt.compare(String(pin).trim(), user.pin_hash);
  }

  function recordTx({ userId, type, direction, amountKes, feeKes = 0, balanceAfter, channel, counterparty, description, metadata = null, reference = generateReference(), now = Date.now() }) {
    db.prepare(`
      INSERT INTO transactions(reference, user_id, type, direction, amount_kes, fee_kes, balance_after, channel, counterparty, description, metadata_json, status, created_at)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?)
    `).run(
      reference, userId, type, direction, amountKes, feeKes, balanceAfter,
      channel, counterparty, description, metadata ? JSON.stringify(metadata) : null, now
    );
    return db.prepare("SELECT * FROM transactions WHERE reference=?").get(reference);
  }

  function getMpesaConfigPublic() {
    const cfg = getNexusPay();
    return {
      nexusPayEnabled: cfg.enabled,
      environment: cfg.environment,
      minimum: cfg.minimum,
      maximum: cfg.maximum,
      sandboxFallback: sandbox
    };
  }

  async function initiateRealMpesaStk({ purpose, userId, linkId = null, payerName = "", phone, amount, accountReference, description }) {
    const cfg = getNexusPay();
    if (!cfg.enabled) return { error: "Makamesco Nexus Pay STK Push is not enabled in server configuration." };
    const amt = Number(amount);
    if (!Number.isInteger(amt) || amt < cfg.minimum || amt > cfg.maximum) {
      return { error: `M-Pesa amount must be a whole number between KSh ${cfg.minimum} and KSh ${cfg.maximum.toLocaleString()}.` };
    }
    let normalizedPhone;
    try {
      normalizedPhone = nexuspay.normalizeKenyanMpesaPhone(phone);
    } catch (err) {
      return { error: err.message };
    }

    const paymentId = generateReference("STK");
    const now = Date.now();
    db.prepare(`
      INSERT INTO mpesa_stk_requests(id, purpose, user_id, link_id, payer_name, phone, amount_kes, account_reference, status, result_desc, created_at, updated_at)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, 'initiating', 'Sending M-Pesa STK prompt via Nexus Pay…', ?, ?)
    `).run(paymentId, purpose, userId, linkId, payerName, `+${normalizedPhone}`, amt, accountReference, now, now);

    try {
      const resp = await nexuspay.initiateStkPush(cfg, {
        amount: amt,
        phone: normalizedPhone,
        accountReference,
        transactionDesc: description
      }, fetcher);

      if (!resp.ok || !resp.checkoutRequestId) {
        const desc = String(resp.description || "Nexus Pay rejected the STK Push request.");
        db.prepare("UPDATE mpesa_stk_requests SET status='failed', result_desc=?, updated_at=? WHERE id=?")
          .run(desc, Date.now(), paymentId);
        return { error: desc };
      }

      const customerMessage = String(resp.description || "M-Pesa prompt sent to your phone via Nexus Pay. Enter your PIN to complete.");
      db.prepare(`
        UPDATE mpesa_stk_requests
        SET status='pending', merchant_request_id=?, checkout_request_id=?, result_desc=?, updated_at=?
        WHERE id=?
      `).run(resp.merchantRequestId || null, resp.checkoutRequestId, customerMessage, Date.now(), paymentId);

      return {
        pending: true,
        paymentId,
        checkoutRequestId: resp.checkoutRequestId,
        status: "pending",
        message: customerMessage
      };
    } catch (err) {
      const desc = err.message || "Could not initiate M-Pesa STK Push via Nexus Pay.";
      db.prepare("UPDATE mpesa_stk_requests SET status='failed', result_desc=?, updated_at=? WHERE id=?")
        .run(desc, Date.now(), paymentId);
      return { error: desc };
    }
  }

  function finalizeCompletedStkPayment(stkRow, { receipt, resultCode = 0, resultDesc = "Confirmed by M-Pesa" }) {
    const now = Date.now();
    return db.transaction(() => {
      const fresh = db.prepare("SELECT * FROM mpesa_stk_requests WHERE id=?").get(stkRow.id);
      if (!fresh || !["initiating", "pending", "review"].includes(fresh.status)) {
        return { alreadyFinalized: true, row: fresh };
      }

      let txReference = "";
      let receiptPayload = null;

      if (fresh.purpose === "topup") {
        const user = getUserById(fresh.user_id);
        const nextBalance = user.balance_kes + fresh.amount_kes;
        txReference = generateReference("NXP");
        db.prepare("UPDATE users SET balance_kes=? WHERE id=?").run(nextBalance, user.id);
        recordTx({
          reference: txReference,
          userId: user.id,
          type: "topup",
          direction: "credit",
          amountKes: fresh.amount_kes,
          feeKes: 0,
          balanceAfter: nextBalance,
          channel: "M-Pesa STK Push",
          counterparty: fresh.phone,
          description: `M-Pesa Top-Up · Receipt ${receipt}`,
          metadata: { mpesaReceipt: receipt, checkoutRequestId: fresh.checkout_request_id, live: true },
          now
        });
      } else if (fresh.purpose === "checkout" && fresh.link_id) {
        const link = db.prepare("SELECT * FROM payment_links WHERE id=?").get(fresh.link_id);
        const merchant = getUserById(fresh.user_id);
        const fee = computeCheckoutFee(fresh.amount_kes, "mpesa");
        const net = fresh.amount_kes - fee;
        const merchantNext = merchant.balance_kes + net;
        txReference = generateReference("CHK");
        const cpId = generateReference("PAY");

        db.prepare("UPDATE users SET balance_kes=? WHERE id=?").run(merchantNext, merchant.id);
        if (link) {
          db.prepare("UPDATE payment_links SET payments_count=payments_count+1, total_collected_kes=total_collected_kes+?, active=CASE WHEN single_use=1 THEN 0 ELSE active END WHERE id=?")
            .run(fresh.amount_kes, link.id);
        }
        db.prepare(`
          INSERT INTO checkout_payments(id, reference, link_id, merchant_user_id, payer_name, payer_contact, method, amount_kes, fee_kes, net_kes, status, created_at)
          VALUES(?, ?, ?, ?, ?, ?, 'mpesa', ?, ?, ?, 'completed', ?)
        `).run(cpId, txReference, fresh.link_id, merchant.id, fresh.payer_name || "Customer", fresh.phone, fresh.amount_kes, fee, net, now);

        recordTx({
          reference: txReference,
          userId: merchant.id,
          type: "checkout_in",
          direction: "credit",
          amountKes: net,
          feeKes: fee,
          balanceAfter: merchantNext,
          channel: "Hosted Checkout · M-Pesa STK",
          counterparty: `${fresh.payer_name || "Customer"} (${fresh.phone})`,
          description: `Checkout: ${link ? link.title : "Payment Link"} · M-Pesa ${receipt}`,
          metadata: { mpesaReceipt: receipt, linkSlug: link?.slug, grossKes: fresh.amount_kes, feeKes: fee, live: true },
          now
        });

        receiptPayload = {
          reference: txReference,
          mpesaReceipt: receipt,
          status: "completed",
          title: link ? link.title : "Payment Link",
          merchantName: merchant.name,
          merchantTag: merchant.nexer_tag,
          payerName: fresh.payer_name || "Customer",
          payerContact: fresh.phone,
          method: "M-Pesa STK Push",
          amountKes: fresh.amount_kes,
          feeKes: fee,
          createdAt: now
        };
      }

      db.prepare(`
        UPDATE mpesa_stk_requests
        SET status='completed', result_code=?, result_desc=?, mpesa_receipt=?, tx_reference=?, updated_at=?
        WHERE id=? AND status IN ('initiating','pending','review')
      `).run(resultCode, resultDesc, receipt, txReference, now, fresh.id);

      return {
        alreadyFinalized: false,
        row: db.prepare("SELECT * FROM mpesa_stk_requests WHERE id=?").get(fresh.id),
        receiptPayload
      };
    })();
  }

  async function handleMpesaStkCallback(body) {
    const parsed = nexuspay.parseWebhookPayload(body);
    if (!parsed) return { ignored: true, reason: "Invalid Nexus Pay webhook payload." };

    let stkRow = parsed.checkoutRequestId
      ? db.prepare("SELECT * FROM mpesa_stk_requests WHERE checkout_request_id=?").get(parsed.checkoutRequestId)
      : null;
    if (!stkRow && parsed.accountReference) {
      stkRow = db.prepare("SELECT * FROM mpesa_stk_requests WHERE account_reference=? ORDER BY created_at DESC LIMIT 1").get(parsed.accountReference);
    }
    if (!stkRow) return { ignored: true, reason: "Unknown Nexus Pay transaction reference." };
    if (stkRow.status === "completed" || stkRow.status === "failed") {
      return { ok: true, alreadyFinalized: true, status: stkRow.status };
    }

    if (parsed.status === "failed") {
      db.prepare("UPDATE mpesa_stk_requests SET status='failed', result_code=?, result_desc=?, updated_at=? WHERE id=? AND status IN ('initiating','pending')")
        .run(parsed.resultCode, parsed.resultDesc || "M-Pesa payment was not completed.", Date.now(), stkRow.id);
      return { ok: true, status: "failed" };
    }

    if (parsed.status !== "completed") {
      return { ok: true, status: stkRow.status };
    }

    if (parsed.amountKes !== null && parsed.amountKes < stkRow.amount_kes) {
      db.prepare("UPDATE mpesa_stk_requests SET status='review', result_code=?, result_desc=?, updated_at=? WHERE id=?")
        .run(parsed.resultCode, "Webhook amount mismatch; held for review.", Date.now(), stkRow.id);
      return { ok: true, status: "review" };
    }

    const done = finalizeCompletedStkPayment(stkRow, {
      receipt: parsed.receipt || `NXP${stkRow.id.slice(-8)}`,
      resultCode: parsed.resultCode ?? 0,
      resultDesc: parsed.resultDesc || "Confirmed by Makamesco Nexus Pay."
    });
    if (!done.alreadyFinalized && stkRow.purpose === "checkout" && stkRow.link_id) {
      const link = db.prepare("SELECT * FROM payment_links WHERE id=?").get(stkRow.link_id);
      if (link && link.webhook_url) {
        const fee = computeCheckoutFee(stkRow.amount_kes, "mpesa");
        await dispatchCheckoutWebhook(link, {
          reference: done.row.tx_reference,
          mpesaReceipt: done.row.mpesa_receipt,
          amountKes: stkRow.amount_kes,
          feeKes: fee,
          netKes: stkRow.amount_kes - fee,
          method: "mpesa",
          payerName: stkRow.payer_name || "Customer",
          payerContact: stkRow.phone,
          paidAt: done.row.updated_at
        });
      }
    }
    return { ok: true, status: done.row.status, mpesaReceipt: done.row.mpesa_receipt };
  }

  async function getMpesaPaymentStatus(paymentId) {
    let row = db.prepare("SELECT * FROM mpesa_stk_requests WHERE id=?").get(String(paymentId || ""));
    if (!row) return { error: "M-Pesa payment request not found." };

    const cfg = getNexusPay();
    if (cfg.enabled && row.checkout_request_id && ["pending", "review"].includes(row.status) && Date.now() - row.updated_at > 8000) {
      try {
        const parsed = await nexuspay.queryPaymentStatus(cfg, row.checkout_request_id, fetcher);
        if (parsed && parsed.status === "completed") {
          await handleMpesaStkCallback({
            checkoutRequestID: row.checkout_request_id,
            status: "completed",
            amount: parsed.amountKes ?? row.amount_kes,
            mpesaReceiptNumber: parsed.receipt,
            resultCode: 0,
            resultDesc: parsed.resultDesc || "Confirmed by Nexus Pay."
          });
        } else if (parsed && parsed.status === "failed") {
          db.prepare("UPDATE mpesa_stk_requests SET status='failed', result_code=?, result_desc=?, updated_at=? WHERE id=? AND status='pending'")
            .run(parsed.resultCode, String(parsed.resultDesc || "M-Pesa payment did not complete."), Date.now(), row.id);
        }
        row = db.prepare("SELECT * FROM mpesa_stk_requests WHERE id=?").get(row.id);
      } catch {
        // Still waiting on Nexus Pay
      }
    }

    let receipt = null;
    if (row.status === "completed" && row.purpose === "checkout") {
      const link = row.link_id ? db.prepare("SELECT * FROM payment_links WHERE id=?").get(row.link_id) : null;
      const merchant = getUserById(row.user_id);
      receipt = {
        reference: row.tx_reference,
        mpesaReceipt: row.mpesa_receipt,
        status: "completed",
        title: link ? link.title : "Payment Link",
        merchantName: merchant?.name || "Merchant",
        merchantTag: merchant?.nexer_tag || "",
        payerName: row.payer_name || "Customer",
        payerContact: row.phone,
        method: "M-Pesa STK Push",
        amountKes: row.amount_kes,
        feeKes: computeCheckoutFee(row.amount_kes, "mpesa"),
        returnUrl: link ? link.return_url || null : null,
        createdAt: row.updated_at
      };
    }

    return {
      payment: {
        id: row.id,
        purpose: row.purpose,
        status: row.status,
        amountKes: row.amount_kes,
        phone: row.phone,
        message: row.result_desc,
        mpesaReceipt: row.mpesa_receipt,
        txReference: row.tx_reference,
        receipt
      }
    };
  }

  async function topUpWallet(userId, { amount, channel = "mpesa", phone = "", sourceLabel = "" }) {
    const cfg = getNexusPay();
    if (channel === "mpesa" && cfg.enabled) {
      const user = getUserById(userId);
      if (!user) return { error: "Account not found." };
      return initiateRealMpesaStk({
        purpose: "topup",
        userId,
        phone: phone || user.phone,
        amount,
        accountReference: user.wallet_number,
        description: "Nexer TopUp"
      });
    }

    if (!sandbox) {
      return { error: "Live payment gateway processing is not configured yet. Add NEXUSPAY_SECRET_KEY and set NEXUSPAY_ENABLED=true for real M-Pesa, or NEXER_SANDBOX=true for testing." };
    }
    const amt = Number(amount);
    if (!Number.isInteger(amt) || amt < 10 || amt > 300000) {
      return { error: "Top-up amount must be a whole number between KSh 10 and KSh 300,000." };
    }
    const validChannels = { mpesa: "M-Pesa STK Push", card: "Debit / Credit Card", airtel: "Airtel Money" };
    if (!validChannels[channel]) return { error: "Unsupported top-up channel." };

    const now = Date.now();
    const tx = db.transaction(() => {
      const user = getUserById(userId);
      if (!user) throw new Error("Account not found.");
      const nextBalance = user.balance_kes + amt;
      db.prepare("UPDATE users SET balance_kes=? WHERE id=?").run(nextBalance, userId);
      return recordTx({
        userId,
        type: "topup",
        direction: "credit",
        amountKes: amt,
        feeKes: 0,
        balanceAfter: nextBalance,
        channel: validChannels[channel],
        counterparty: sourceLabel || phone || user.phone,
        description: `Wallet top-up via ${validChannels[channel]} (Sandbox)`,
        metadata: { sandbox: true, method: channel },
        now
      });
    })();

    return { transaction: serializeTx(tx), user: publicUser(getUserById(userId)) };
  }

  async function withdrawWallet(userId, { amount, channel = "mpesa", destination, pin }) {
    const amt = Number(amount);
    if (!Number.isInteger(amt) || amt < 50 || amt > 150000) {
      return { error: "Withdrawal amount must be between KSh 50 and KSh 150,000." };
    }
    if (!["mpesa", "airtel", "bank"].includes(channel)) {
      return { error: "Choose M-Pesa, Airtel Money, or Bank withdrawal." };
    }
    const dest = String(destination || "").trim();
    if (channel !== "bank") {
      const normalized = normalizePhone(dest);
      if (!normalized) return { error: "Enter a valid mobile money number (e.g. 0712345678)." };
    } else if (dest.length < 6) {
      return { error: "Enter a valid bank name and account number." };
    }
    if (!(await verifyPin(userId, pin))) return { error: "Incorrect 4-digit wallet PIN." };

    const fee = computeWithdrawFee(amt);
    const totalDebit = amt + fee;
    const channelLabel = channel === "mpesa" ? "M-Pesa B2C" : channel === "airtel" ? "Airtel Money" : "Bank Transfer";

    try {
      const tx = db.transaction(() => {
        const user = getUserById(userId);
        if (user.balance_kes < totalDebit) {
          throw new Error(`Insufficient balance. Need KSh ${totalDebit.toLocaleString()} (incl. KSh ${fee} fee).`);
        }
        const nextBalance = user.balance_kes - totalDebit;
        db.prepare("UPDATE users SET balance_kes=? WHERE id=?").run(nextBalance, userId);
        return recordTx({
          userId,
          type: "withdraw",
          direction: "debit",
          amountKes: amt,
          feeKes: fee,
          balanceAfter: nextBalance,
          channel: channelLabel,
          counterparty: dest,
          description: `Withdrawal to ${channelLabel} (${dest})`,
          metadata: { sandbox, destination: dest }
        });
      })();
      return { transaction: serializeTx(tx), user: publicUser(getUserById(userId)) };
    } catch (err) {
      return { error: err.message };
    }
  }

  async function sendMoney(senderId, { recipientIdentifier, amount, note = "", pin }) {
    const amt = Number(amount);
    if (!Number.isInteger(amt) || amt < 10 || amt > 250000) {
      return { error: "Transfer amount must be between KSh 10 and KSh 250,000." };
    }
    const recipient = findRecipient(recipientIdentifier);
    if (!recipient) return { error: "Recipient not found on Nexer Pay. Check their @nexertag, phone, or email." };
    if (recipient.id === senderId) return { error: "You cannot send money to yourself." };
    if (!(await verifyPin(senderId, pin))) return { error: "Incorrect 4-digit wallet PIN." };

    const cleanNote = String(note || "").trim().slice(0, 120);
    const now = Date.now();
    const baseRef = generateReference("NXP");

    try {
      const result = db.transaction(() => {
        const sender = getUserById(senderId);
        const receiver = getUserById(recipient.id);
        if (sender.balance_kes < amt) {
          throw new Error(`Insufficient balance. Available: KSh ${sender.balance_kes.toLocaleString()}.`);
        }
        const senderBal = sender.balance_kes - amt;
        const receiverBal = receiver.balance_kes + amt;
        db.prepare("UPDATE users SET balance_kes=? WHERE id=?").run(senderBal, sender.id);
        db.prepare("UPDATE users SET balance_kes=? WHERE id=?").run(receiverBal, receiver.id);

        const outTx = recordTx({
          reference: `${baseRef}-S`,
          userId: sender.id,
          type: "send",
          direction: "debit",
          amountKes: amt,
          feeKes: 0,
          balanceAfter: senderBal,
          channel: "Nexer P2P (Free)",
          counterparty: `${receiver.name} (@${receiver.nexer_tag})`,
          description: cleanNote || `Sent to @${receiver.nexer_tag}`,
          metadata: { peerTag: receiver.nexer_tag, peerPhone: receiver.phone },
          now
        });

        recordTx({
          reference: `${baseRef}-R`,
          userId: receiver.id,
          type: "receive",
          direction: "credit",
          amountKes: amt,
          feeKes: 0,
          balanceAfter: receiverBal,
          channel: "Nexer P2P (Free)",
          counterparty: `${sender.name} (@${sender.nexer_tag})`,
          description: cleanNote || `Received from @${sender.nexer_tag}`,
          metadata: { peerTag: sender.nexer_tag, peerPhone: sender.phone },
          now
        });

        return outTx;
      })();

      return { transaction: serializeTx(result), user: publicUser(getUserById(senderId)) };
    } catch (err) {
      return { error: err.message };
    }
  }

  function createMoneyRequest(requesterId, { payerIdentifier, amount, note = "" }) {
    const amt = Number(amount);
    if (!Number.isInteger(amt) || amt < 10 || amt > 250000) {
      return { error: "Request amount must be between KSh 10 and KSh 250,000." };
    }
    const payer = findRecipient(payerIdentifier);
    if (!payer) return { error: "User not found on Nexer Pay." };
    if (payer.id === requesterId) return { error: "You cannot request money from yourself." };

    const id = generateReference("REQ");
    const now = Date.now();
    db.prepare(`
      INSERT INTO money_requests(id, requester_id, payer_id, amount_kes, note, status, created_at, updated_at)
      VALUES(?, ?, ?, ?, ?, 'pending', ?, ?)
    `).run(id, requesterId, payer.id, amt, String(note || "").trim().slice(0, 120), now, now);

    return { requestId: id };
  }

  function listMoneyRequests(userId) {
    const incoming = db.prepare(`
      SELECT r.*, u.name AS requester_name, u.nexer_tag AS requester_tag
      FROM money_requests r JOIN users u ON u.id = r.requester_id
      WHERE r.payer_id=? ORDER BY r.created_at DESC LIMIT 20
    `).all(userId);
    const outgoing = db.prepare(`
      SELECT r.*, u.name AS payer_name, u.nexer_tag AS payer_tag
      FROM money_requests r JOIN users u ON u.id = r.payer_id
      WHERE r.requester_id=? ORDER BY r.created_at DESC LIMIT 20
    `).all(userId);
    return { incoming, outgoing };
  }

  async function payMoneyRequest(payerId, requestId, pin) {
    const reqRow = db.prepare("SELECT * FROM money_requests WHERE id=? AND payer_id=?").get(requestId, payerId);
    if (!reqRow) return { error: "Money request not found." };
    if (reqRow.status !== "pending") return { error: "This money request is no longer pending." };
    const requester = getUserById(reqRow.requester_id);
    if (!requester) return { error: "Requester account not found." };

    const sendRes = await sendMoney(payerId, {
      recipientIdentifier: `@${requester.nexer_tag}`,
      amount: reqRow.amount_kes,
      note: reqRow.note ? `Request paid: ${reqRow.note}` : `Paid money request ${reqRow.id}`,
      pin
    });
    if (sendRes.error) return sendRes;

    db.prepare("UPDATE money_requests SET status='paid', tx_reference=?, updated_at=? WHERE id=?")
      .run(sendRes.transaction.reference, Date.now(), reqRow.id);
    return sendRes;
  }

  function declineMoneyRequest(payerId, requestId) {
    const updated = db.prepare("UPDATE money_requests SET status='declined', updated_at=? WHERE id=? AND payer_id=? AND status='pending'")
      .run(Date.now(), requestId, payerId);
    if (!updated.changes) return { error: "Pending request not found." };
    return { ok: true };
  }

  async function payBill(userId, { billerKey, accountNumber, amount, customPaybill = "", pin }) {
    const biller = BILLERS.find(b => b.key === billerKey);
    if (!biller) return { error: "Select a valid biller." };
    const acc = String(accountNumber || "").trim();
    if (acc.length < 3 || acc.length > 40) return { error: `Enter a valid ${biller.accountLabel}.` };
    if (biller.key === "custom_paybill" && !/^\d{5,8}$/.test(String(customPaybill || "").trim())) {
      return { error: "Enter a valid 5–8 digit Paybill or Till number." };
    }
    const amt = Number(amount);
    if (!Number.isInteger(amt) || amt < 10 || amt > 150000) {
      return { error: "Bill amount must be between KSh 10 and KSh 150,000." };
    }
    if (!(await verifyPin(userId, pin))) return { error: "Incorrect 4-digit wallet PIN." };

    const fee = biller.feeKes || 0;
    const totalDebit = amt + fee;
    const paybillNum = biller.key === "custom_paybill" ? String(customPaybill).trim() : biller.paybill;
    const token = biller.generatesToken ? generateKplcToken() : null;
    const units = biller.generatesToken ? Number((amt / 24.5).toFixed(1)) : null;

    try {
      const tx = db.transaction(() => {
        const user = getUserById(userId);
        if (user.balance_kes < totalDebit) {
          throw new Error(`Insufficient balance. Need KSh ${totalDebit.toLocaleString()}.`);
        }
        const nextBalance = user.balance_kes - totalDebit;
        db.prepare("UPDATE users SET balance_kes=? WHERE id=?").run(nextBalance, userId);
        return recordTx({
          userId,
          type: "bill",
          direction: "debit",
          amountKes: amt,
          feeKes: fee,
          balanceAfter: nextBalance,
          channel: `Paybill ${paybillNum}`,
          counterparty: biller.name,
          description: token
            ? `${biller.name} · Meter ${acc} · Token ${token} (${units} kWh)`
            : `${biller.name} · Acc ${acc}`,
          metadata: { billerKey: biller.key, paybill: paybillNum, accountNumber: acc, token, units, sandbox }
        });
      })();
      return { transaction: serializeTx(tx), token, units, user: publicUser(getUserById(userId)) };
    } catch (err) {
      return { error: err.message };
    }
  }

  async function buyAirtime(userId, { telcoKey, phone, amount, pin }) {
    const telco = TELCOS.find(t => t.key === telcoKey);
    if (!telco) return { error: "Select Safaricom, Airtel, or Telkom." };
    const normalizedPhone = normalizePhone(phone);
    if (!normalizedPhone) return { error: "Enter a valid Kenyan phone number (e.g. 0712345678)." };
    const amt = Number(amount);
    if (!Number.isInteger(amt) || amt < 10 || amt > 10000) {
      return { error: "Airtime amount must be between KSh 10 and KSh 10,000." };
    }
    if (!(await verifyPin(userId, pin))) return { error: "Incorrect 4-digit wallet PIN." };

    try {
      const tx = db.transaction(() => {
        const user = getUserById(userId);
        if (user.balance_kes < amt) {
          throw new Error(`Insufficient balance. Available: KSh ${user.balance_kes.toLocaleString()}.`);
        }
        const nextBalance = user.balance_kes - amt;
        db.prepare("UPDATE users SET balance_kes=? WHERE id=?").run(nextBalance, userId);
        return recordTx({
          userId,
          type: "airtime",
          direction: "debit",
          amountKes: amt,
          feeKes: 0,
          balanceAfter: nextBalance,
          channel: `${telco.name} Airtime`,
          counterparty: normalizedPhone,
          description: `${telco.name} Airtime for ${normalizedPhone}`,
          metadata: { telco: telco.key, phone: normalizedPhone, sandbox }
        });
      })();
      return { transaction: serializeTx(tx), user: publicUser(getUserById(userId)) };
    } catch (err) {
      return { error: err.message };
    }
  }

  function createPaymentLink(userId, { title, description = "", amount = null, allowCustomAmount = false, methods = ["mpesa", "card", "airtel", "nexer_wallet"] }) {
    const cleanTitle = String(title || "").trim();
    const cleanDesc = String(description || "").trim().slice(0, 240);
    if (cleanTitle.length < 3 || cleanTitle.length > 80) {
      return { error: "Payment link title must be 3–80 characters." };
    }
    const custom = Boolean(allowCustomAmount);
    let fixedAmt = null;
    if (!custom) {
      fixedAmt = Number(amount);
      if (!Number.isInteger(fixedAmt) || fixedAmt < 10 || fixedAmt > 500000) {
        return { error: "Fixed amount must be between KSh 10 and KSh 500,000 (or allow customer amount)." };
      }
    }
    const allowed = ["mpesa", "card", "airtel", "nexer_wallet"];
    const validMethods = Array.isArray(methods) ? methods.filter(m => allowed.includes(m)) : [];
    if (!validMethods.length) return { error: "Select at least one accepted payment method." };

    const slugBase = cleanTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 22) || "pay";
    const slug = `${slugBase}-${crypto.randomBytes(3).toString("hex")}`;
    const id = generateReference("LNK");
    const now = Date.now();

    db.prepare(`
      INSERT INTO payment_links(id, slug, user_id, title, description, amount_kes, allow_custom_amount, methods_json, active, created_at)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `).run(id, slug, userId, cleanTitle, cleanDesc, fixedAmt, custom ? 1 : 0, JSON.stringify(validMethods), now);

    return { link: serializeLink(db.prepare("SELECT * FROM payment_links WHERE id=?").get(id)) };
  }

  function listUserLinks(userId) {
    const rows = db.prepare("SELECT * FROM payment_links WHERE user_id=? ORDER BY created_at DESC LIMIT 30").all(userId);
    return rows.map(serializeLink);
  }

  function togglePaymentLink(userId, linkId) {
    const row = db.prepare("SELECT * FROM payment_links WHERE id=? AND user_id=?").get(linkId, userId);
    if (!row) return { error: "Payment link not found." };
    const next = row.active ? 0 : 1;
    db.prepare("UPDATE payment_links SET active=? WHERE id=?").run(next, linkId);
    return { link: serializeLink(db.prepare("SELECT * FROM payment_links WHERE id=?").get(linkId)) };
  }

  function createMerchantCheckoutSession({
    merchantTag = "morebets",
    amountKes,
    externalRef,
    title = "MORE BETS Wallet Deposit",
    description = "Instant KSh wallet deposit powered by Nexer Pay",
    methods = ["mpesa", "card", "airtel", "nexer_wallet"],
    payerName = "",
    payerPhone = "",
    webhookUrl = "",
    returnUrl = "",
    metadata = {}
  }) {
    const amt = Number(amountKes);
    if (!Number.isInteger(amt) || amt < 10 || amt > 500000) {
      return { error: "Deposit amount must be a whole number between KSh 10 and KSh 500,000." };
    }
    const extRef = String(externalRef || "").trim();
    if (!extRef || extRef.length > 96) {
      return { error: "A valid externalRef is required." };
    }

    const existing = db.prepare("SELECT * FROM payment_links WHERE external_ref=?").get(extRef);
    if (existing) {
      const merchant = getUserById(existing.user_id);
      return {
        session: {
          sessionId: existing.id,
          slug: existing.slug,
          externalRef: existing.external_ref,
          amountKes: existing.amount_kes,
          merchantTag: merchant ? merchant.nexer_tag : merchantTag,
          merchantName: merchant ? merchant.name : "Merchant",
          active: Boolean(existing.active)
        }
      };
    }

    const merchant = ensureMerchantAccount({ merchantTag });
    const allowed = ["mpesa", "card", "airtel", "nexer_wallet"];
    const validMethods = Array.isArray(methods) ? methods.filter(m => allowed.includes(m)) : ["mpesa"];
    if (!validMethods.length) validMethods.push("mpesa");

    const id = generateReference("LNK");
    const slug = `mb-${crypto.randomBytes(5).toString("hex")}`;
    const now = Date.now();
    const metaObj = {
      ...(metadata && typeof metadata === "object" ? metadata : {}),
      payerName: String(payerName || "").trim().slice(0, 60),
      payerPhone: String(payerPhone || "").trim().slice(0, 24)
    };

    db.prepare(`
      INSERT INTO payment_links(
        id, slug, user_id, title, description, amount_kes, allow_custom_amount,
        methods_json, active, external_ref, webhook_url, return_url, single_use, metadata_json, created_at
      )
      VALUES(?, ?, ?, ?, ?, ?, 0, ?, 1, ?, ?, ?, 1, ?, ?)
    `).run(
      id,
      slug,
      merchant.id,
      String(title || "Wallet Deposit").slice(0, 80),
      String(description || "").slice(0, 240),
      amt,
      JSON.stringify(validMethods),
      extRef,
      String(webhookUrl || "").trim() || null,
      String(returnUrl || "").trim() || null,
      JSON.stringify(metaObj),
      now
    );

    return {
      session: {
        sessionId: id,
        slug,
        externalRef: extRef,
        amountKes: amt,
        merchantTag: merchant.nexer_tag,
        merchantName: merchant.name,
        active: true
      }
    };
  }

  function getMerchantCheckoutSession(externalRef) {
    const link = db.prepare("SELECT * FROM payment_links WHERE external_ref=?").get(String(externalRef || "").trim());
    if (!link) return null;
    const merchant = getUserById(link.user_id);
    const paid = db.prepare(`
      SELECT * FROM checkout_payments
      WHERE link_id=? AND status='completed'
      ORDER BY created_at DESC LIMIT 1
    `).get(link.id);
    const stk = db.prepare(`
      SELECT * FROM mpesa_stk_requests
      WHERE link_id=?
      ORDER BY created_at DESC LIMIT 1
    `).get(link.id);

    return {
      sessionId: link.id,
      externalRef: link.external_ref,
      slug: link.slug,
      amountKes: link.amount_kes,
      merchantTag: merchant ? merchant.nexer_tag : null,
      status: paid ? "completed" : (stk && stk.status === "failed" ? "failed" : "pending"),
      nexerReference: paid ? paid.reference : null,
      mpesaReceipt: stk ? stk.mpesa_receipt : null,
      method: paid ? paid.method : null,
      feeKes: paid ? paid.fee_kes : 0,
      netKes: paid ? paid.net_kes : 0,
      payerName: paid ? paid.payer_name : null,
      payerContact: paid ? paid.payer_contact : null,
      paidAt: paid ? paid.created_at : null
    };
  }

  function getCheckoutLinkBySlug(slug) {
    const row = db.prepare(`
      SELECT l.*, u.name AS merchant_name, u.nexer_tag AS merchant_tag, u.wallet_number AS merchant_wallet
      FROM payment_links l JOIN users u ON u.id = l.user_id
      WHERE l.slug=?
    `).get(String(slug || "").trim());
    if (!row) return null;
    const meta = row.metadata_json ? JSON.parse(row.metadata_json) : {};
    return {
      ...serializeLink(row),
      merchantName: row.merchant_name,
      merchantTag: row.merchant_tag,
      merchantWallet: row.merchant_wallet,
      returnUrl: row.return_url || null,
      singleUse: Boolean(row.single_use),
      prefill: {
        payerName: meta.payerName || "",
        payerPhone: meta.payerPhone || ""
      },
      sandbox,
      mpesa: getMpesaConfigPublic()
    };
  }

  async function processHostedCheckout(slug, payload, signedInUserId = null) {
    const link = db.prepare("SELECT * FROM payment_links WHERE slug=?").get(String(slug || "").trim());
    if (!link) return { error: "Payment link not found." };
    if (!link.active) return { error: "This payment link is currently paused by the merchant." };

    const methods = JSON.parse(link.methods_json || "[]");
    const method = String(payload.method || "").toLowerCase();
    if (!methods.includes(method)) return { error: "That payment method is not enabled on this checkout link." };

    const amount = link.allow_custom_amount ? Number(payload.amount) : link.amount_kes;
    if (!Number.isInteger(amount) || amount < 10 || amount > 500000) {
      return { error: "Payment amount must be a whole number between KSh 10 and KSh 500,000." };
    }

    const payerName = String(payload.payerName || "").trim() || "Customer";
    const cfg = getNexusPay();

    // Real Makamesco Nexus Pay M-Pesa STK Push when NEXUSPAY_ENABLED=true
    if (method === "mpesa" && cfg.enabled) {
      const merchant = getUserById(link.user_id);
      return initiateRealMpesaStk({
        purpose: "checkout",
        userId: link.user_id,
        linkId: link.id,
        payerName,
        phone: payload.phone,
        amount,
        accountReference: merchant ? merchant.wallet_number : "NEXERPAY",
        description: link.title.slice(0, 13)
      });
    }

    let payerContact = "";

    if (method === "mpesa" || method === "airtel") {
      const normalized = normalizePhone(payload.phone);
      if (!normalized) return { error: "Enter a valid Kenyan mobile number (e.g. 0712345678)." };
      payerContact = normalized;
    } else if (method === "card") {
      const digits = String(payload.cardNumber || "").replace(/\D/g, "");
      if (digits.length < 13 || digits.length > 19) return { error: "Enter a valid 16-digit card number." };
      if (!/^\d{2}\/\d{2}$/.test(String(payload.expiry || "").trim())) return { error: "Enter card expiry in MM/YY format." };
      if (!/^\d{3,4}$/.test(String(payload.cvc || "").trim())) return { error: "Enter a valid 3–4 digit CVC." };
      payerContact = `Card •••• ${digits.slice(-4)}`;
    } else if (method === "nexer_wallet") {
      if (!signedInUserId) return { error: "Sign in to your Nexer Pay account first to pay with your wallet." };
      if (signedInUserId === link.user_id) return { error: "You cannot pay your own payment link with your Nexer Wallet." };
      if (!(await verifyPin(signedInUserId, payload.pin))) return { error: "Incorrect 4-digit Nexer Wallet PIN." };
      const payer = getUserById(signedInUserId);
      payerContact = `@${payer.nexer_tag}`;
    }

    if (!sandbox && method !== "nexer_wallet") {
      return { error: "Live card and mobile money checkout requires gateway credentials. Keep NEXER_SANDBOX=true for testing." };
    }

    const fee = computeCheckoutFee(amount, method);
    const net = amount - fee;
    const ref = generateReference("CHK");
    const cpId = generateReference("PAY");
    const now = Date.now();
    const channelNames = {
      mpesa: "Hosted Checkout · M-Pesa STK",
      card: "Hosted Checkout · Card",
      airtel: "Hosted Checkout · Airtel Money",
      nexer_wallet: "Hosted Checkout · Nexer Wallet"
    };

    try {
      const receipt = db.transaction(() => {
        const merchant = getUserById(link.user_id);
        if (method === "nexer_wallet") {
          const payer = getUserById(signedInUserId);
          if (payer.balance_kes < amount) {
            throw new Error(`Insufficient Nexer Wallet balance (Available: KSh ${payer.balance_kes.toLocaleString()}).`);
          }
          const payerNext = payer.balance_kes - amount;
          db.prepare("UPDATE users SET balance_kes=? WHERE id=?").run(payerNext, payer.id);
          recordTx({
            reference: `${ref}-OUT`,
            userId: payer.id,
            type: "checkout_out",
            direction: "debit",
            amountKes: amount,
            feeKes: 0,
            balanceAfter: payerNext,
            channel: channelNames[method],
            counterparty: `${merchant.name} (@${merchant.nexer_tag})`,
            description: `Paid "${link.title}"`,
            metadata: { linkSlug: link.slug, checkoutRef: ref },
            now
          });
        }

        const merchantNext = merchant.balance_kes + net;
        db.prepare("UPDATE users SET balance_kes=? WHERE id=?").run(merchantNext, merchant.id);
        db.prepare("UPDATE payment_links SET payments_count=payments_count+1, total_collected_kes=total_collected_kes+?, active=CASE WHEN single_use=1 THEN 0 ELSE active END WHERE id=?")
          .run(amount, link.id);

        db.prepare(`
          INSERT INTO checkout_payments(id, reference, link_id, merchant_user_id, payer_name, payer_contact, method, amount_kes, fee_kes, net_kes, status, created_at)
          VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?)
        `).run(cpId, ref, link.id, merchant.id, payerName, payerContact, method, amount, fee, net, now);

        recordTx({
          reference: ref,
          userId: merchant.id,
          type: "checkout_in",
          direction: "credit",
          amountKes: net,
          feeKes: fee,
          balanceAfter: merchantNext,
          channel: channelNames[method],
          counterparty: `${payerName} (${payerContact})`,
          description: `Checkout: ${link.title}`,
          metadata: { linkSlug: link.slug, grossKes: amount, feeKes: fee, method, sandbox },
          now
        });

        return {
          reference: ref,
          status: "completed",
          title: link.title,
          merchantName: merchant.name,
          merchantTag: merchant.nexer_tag,
          payerName,
          payerContact,
          method: channelNames[method],
          amountKes: amount,
          feeKes: fee,
          returnUrl: link.return_url || null,
          createdAt: now
        };
      })();

      if (link.webhook_url) {
        await dispatchCheckoutWebhook(link, {
          reference: ref,
          mpesaReceipt: null,
          amountKes: amount,
          feeKes: fee,
          netKes: net,
          method,
          payerName,
          payerContact,
          paidAt: now
        });
      }

      return { receipt };
    } catch (err) {
      return { error: err.message };
    }
  }

  function serializeTx(row) {
    return {
      reference: row.reference,
      type: row.type,
      direction: row.direction,
      amountKes: row.amount_kes,
      feeKes: row.fee_kes,
      balanceAfter: row.balance_after,
      channel: row.channel,
      counterparty: row.counterparty,
      description: row.description,
      metadata: row.metadata_json ? JSON.parse(row.metadata_json) : null,
      status: row.status,
      createdAt: row.created_at
    };
  }

  function serializeLink(row) {
    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      description: row.description,
      amountKes: row.amount_kes,
      allowCustomAmount: Boolean(row.allow_custom_amount),
      methods: JSON.parse(row.methods_json || "[]"),
      active: Boolean(row.active),
      paymentsCount: row.payments_count,
      totalCollectedKes: row.total_collected_kes,
      createdAt: row.created_at
    };
  }

  function getOverview(userId) {
    const user = getUserById(userId);
    const thirtyDaysAgo = Date.now() - 30 * 86400000;
    const stats = db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN direction='credit' THEN amount_kes ELSE 0 END), 0) AS moneyIn,
        COALESCE(SUM(CASE WHEN direction='debit' THEN amount_kes + fee_kes ELSE 0 END), 0) AS moneyOut,
        COUNT(*) AS txCount
      FROM transactions
      WHERE user_id=? AND created_at>=?
    `).get(userId, thirtyDaysAgo);

    const recent = db.prepare("SELECT * FROM transactions WHERE user_id=? ORDER BY created_at DESC LIMIT 25").all(userId);
    const requests = listMoneyRequests(userId);
    const links = listUserLinks(userId);

    return {
      user: publicUser(user),
      sandbox,
      mpesa: getMpesaConfigPublic(),
      stats: {
        moneyIn: stats.moneyIn || 0,
        moneyOut: stats.moneyOut || 0,
        txCount: stats.txCount || 0
      },
      transactions: recent.map(serializeTx),
      requests,
      links
    };
  }

  function listTransactions(userId, filter = "all") {
    let where = "WHERE user_id=?";
    const params = [userId];
    if (filter === "in") where += " AND direction='credit'";
    else if (filter === "out") where += " AND direction='debit'";
    else if (["topup", "withdraw", "send", "receive", "bill", "airtime", "checkout_in"].includes(filter)) {
      where += " AND type=?";
      params.push(filter);
    }
    const rows = db.prepare(`SELECT * FROM transactions ${where} ORDER BY created_at DESC LIMIT 60`).all(...params);
    return rows.map(serializeTx);
  }

  return {
    BILLERS,
    TELCOS,
    publicUser,
    getUserById,
    findRecipient,
    registerUser,
    authenticate,
    topUpWallet,
    withdrawWallet,
    sendMoney,
    createMoneyRequest,
    listMoneyRequests,
    payMoneyRequest,
    declineMoneyRequest,
    payBill,
    buyAirtime,
    createPaymentLink,
    createMerchantCheckoutSession,
    getMerchantCheckoutSession,
    ensureMerchantAccount,
    listUserLinks,
    togglePaymentLink,
    getCheckoutLinkBySlug,
    processHostedCheckout,
    getOverview,
    listTransactions,
    getMpesaConfigPublic,
    handleMpesaStkCallback,
    getMpesaPaymentStatus
  };
}

module.exports = {
  BILLERS,
  TELCOS,
  computeWithdrawFee,
  computeCheckoutFee,
  signWebhookPayload,
  createNexerPayService
};
