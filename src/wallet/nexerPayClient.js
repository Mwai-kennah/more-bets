"use strict";

const crypto = require("crypto");

function getNexerPayConfig(env = process.env) {
  const isProd = String(env.NODE_ENV || "development").toLowerCase() === "production";
  const enabledRaw = env.NEXERPAY_ENABLED;
  // Enabled by default in local dev so localhost:3000 <-> localhost:4000 works immediately;
  // in production requires explicit NEXERPAY_ENABLED=true and real secrets.
  const enabled = enabledRaw === undefined || enabledRaw === ""
    ? !isProd
    : String(enabledRaw).trim().toLowerCase() === "true";

  const apiUrl = String(env.NEXERPAY_API_URL || (!isProd ? "http://localhost:4000" : "")).trim().replace(/\/+$/, "");
  const publicUrl = String(env.NEXERPAY_PUBLIC_URL || apiUrl).trim().replace(/\/+$/, "");
  const apiKey = String(env.NEXERPAY_API_KEY || (!isProd ? "nxp-local-dev-merchant-key" : "")).trim();
  const webhookSecret = String(env.NEXERPAY_WEBHOOK_SECRET || (!isProd ? "nxp-local-dev-webhook-secret" : "")).trim();
  const merchantTag = String(env.NEXERPAY_MERCHANT_TAG || "morebets").trim().replace(/^@+/, "");
  const minAmount = Math.max(10, Number(env.NEXERPAY_MIN_AMOUNT || 10));
  const maxAmount = Math.max(minAmount, Number(env.NEXERPAY_MAX_AMOUNT || 500000));

  if (enabled && isProd) {
    if (!apiUrl.startsWith("https://")) {
      throw new Error("NEXERPAY_ENABLED=true in production requires an HTTPS NEXERPAY_API_URL.");
    }
    if (!apiKey || apiKey.length < 16) {
      throw new Error("NEXERPAY_ENABLED=true in production requires a strong NEXERPAY_API_KEY (16+ chars).");
    }
    if (!webhookSecret || webhookSecret.length < 16) {
      throw new Error("NEXERPAY_ENABLED=true in production requires a strong NEXERPAY_WEBHOOK_SECRET (16+ chars).");
    }
  }

  return {
    enabled: Boolean(enabled && apiUrl && apiKey),
    apiUrl,
    publicUrl,
    apiKey,
    webhookSecret,
    merchantTag,
    minAmount,
    maxAmount
  };
}

function verifyWebhookSignature(rawBody, signatureHeader, secret) {
  if (!secret || !signatureHeader) return false;
  const expected = `sha256=${crypto.createHmac("sha256", String(secret)).update(String(rawBody || "")).digest("hex")}`;
  const a = Buffer.from(String(signatureHeader).trim());
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function initNexerPaySchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS nexerpay_deposits (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      amount_kes INTEGER NOT NULL CHECK(amount_kes > 0),
      slug TEXT,
      checkout_url TEXT,
      merchant_tag TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','succeeded','failed')),
      nexer_reference TEXT UNIQUE,
      mpesa_receipt TEXT,
      method TEXT,
      credited_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS nxp_deposits_user_created ON nexerpay_deposits(user_id, created_at DESC);
  `);
}

function serializeDeposit(row) {
  return {
    id: row.id,
    amount: row.amount_kes,
    slug: row.slug,
    checkoutUrl: row.checkout_url,
    merchantTag: row.merchant_tag,
    status: row.status,
    nexerReference: row.nexer_reference,
    mpesaReceipt: row.mpesa_receipt,
    method: row.method,
    creditedAt: row.credited_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function createNexerPayBridge(db, { env = process.env, appOrigin = "http://localhost:3000", fetcher = global.fetch, configOverride = null } = {}) {
  initNexerPaySchema(db);
  const config = configOverride || getNexerPayConfig(env);

  function getPublicConfig() {
    return {
      enabled: config.enabled,
      minimum: config.minAmount,
      maximum: config.maxAmount,
      merchantTag: config.merchantTag,
      publicUrl: config.publicUrl
    };
  }

  function creditDepositAtomic({ externalRef, amountKes, nexerReference, mpesaReceipt = null, method = "mpesa", now = Date.now() }) {
    const dep = db.prepare("SELECT * FROM nexerpay_deposits WHERE id=?").get(String(externalRef || "").trim());
    if (!dep) return { error: "Unknown deposit reference.", notFound: true };
    if (dep.status === "succeeded") {
      const user = db.prepare("SELECT credits FROM users WHERE id=?").get(dep.user_id);
      return { ok: true, alreadyCredited: true, deposit: serializeDeposit(dep), credits: user ? user.credits : 0 };
    }
    if (Number(amountKes) < dep.amount_kes) {
      return { error: "Paid amount is less than the requested deposit amount." };
    }

    const result = db.transaction(() => {
      const updated = db.prepare(`
        UPDATE nexerpay_deposits
        SET status='succeeded', nexer_reference=?, mpesa_receipt=?, method=?, credited_at=?, updated_at=?
        WHERE id=? AND status='pending'
      `).run(
        nexerReference ? String(nexerReference).slice(0, 64) : null,
        mpesaReceipt ? String(mpesaReceipt).slice(0, 64) : null,
        method ? String(method).slice(0, 32) : null,
        now,
        now,
        dep.id
      );

      if (updated.changes) {
        db.prepare("UPDATE users SET credits = credits + ? WHERE id = ?").run(dep.amount_kes, dep.user_id);
      }
      const freshDep = db.prepare("SELECT * FROM nexerpay_deposits WHERE id=?").get(dep.id);
      const user = db.prepare("SELECT credits FROM users WHERE id=?").get(dep.user_id);
      return {
        ok: true,
        credited: updated.changes > 0,
        deposit: serializeDeposit(freshDep),
        credits: user ? user.credits : 0
      };
    })();

    return result;
  }

  async function initiateDeposit(user, { amount }) {
    if (!config.enabled) {
      return { error: "Nexer Pay deposits are not enabled on this server." };
    }
    const amt = Number(amount);
    if (!Number.isInteger(amt) || amt < config.minAmount || amt > config.maxAmount) {
      return { error: `Enter a whole KSh amount between KSh ${config.minAmount.toLocaleString()} and KSh ${config.maxAmount.toLocaleString()}.` };
    }

    const depositId = `NXPDEP-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;
    const now = Date.now();
    const webhookUrl = `${appOrigin.replace(/\/+$/, "")}/api/payments/nexerpay/webhook`;
    const returnUrl = `${appOrigin.replace(/\/+$/, "")}/?nxp_deposit=${encodeURIComponent(depositId)}#wallet`;

    db.prepare(`
      INSERT INTO nexerpay_deposits(id, user_id, amount_kes, merchant_tag, status, created_at, updated_at)
      VALUES(?, ?, ?, ?, 'pending', ?, ?)
    `).run(depositId, user.id, amt, config.merchantTag, now, now);

    try {
      const resp = await fetcher(`${config.apiUrl}/api/merchant/checkout-sessions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${config.apiKey}`
        },
        body: JSON.stringify({
          merchantTag: config.merchantTag,
          amountKes: amt,
          externalRef: depositId,
          title: `MORE BETS Deposit · ${user.name}`,
          description: `Wallet top-up for ${user.email} (Ref ${depositId})`,
          payerName: user.name,
          payerPhone: user.phone_number || "",
          webhookUrl,
          returnUrl,
          metadata: { moreBetsUserId: user.id, depositId }
        }),
        signal: AbortSignal.timeout(10000)
      });

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.session) {
        db.prepare("UPDATE nexerpay_deposits SET status='failed', updated_at=? WHERE id=?").run(Date.now(), depositId);
        return { error: data.error || "Could not create Nexer Pay checkout session. Is Nexer Pay running?" };
      }

      const session = data.session;
      const checkoutUrl = `${config.publicUrl}/pay/${encodeURIComponent(session.slug)}`;
      db.prepare(`
        UPDATE nexerpay_deposits
        SET slug=?, checkout_url=?, merchant_tag=?, updated_at=?
        WHERE id=?
      `).run(session.slug, checkoutUrl, session.merchantTag || config.merchantTag, Date.now(), depositId);

      const saved = db.prepare("SELECT * FROM nexerpay_deposits WHERE id=?").get(depositId);
      return {
        deposit: serializeDeposit(saved),
        checkoutUrl
      };
    } catch (err) {
      db.prepare("UPDATE nexerpay_deposits SET status='failed', updated_at=? WHERE id=?").run(Date.now(), depositId);
      return { error: `Nexer Pay gateway unreachable (${err.message}). Make sure Nexer Pay is running.` };
    }
  }

  function listUserDeposits(userId) {
    const rows = db.prepare(`
      SELECT * FROM nexerpay_deposits
      WHERE user_id=?
      ORDER BY created_at DESC
      LIMIT 15
    `).all(userId);
    return rows.map(serializeDeposit);
  }

  async function verifyDeposit(userId, depositId) {
    const dep = db.prepare("SELECT * FROM nexerpay_deposits WHERE id=? AND user_id=?").get(String(depositId || ""), userId);
    if (!dep) return { error: "Deposit not found." };
    if (dep.status === "succeeded") {
      const user = db.prepare("SELECT credits FROM users WHERE id=?").get(userId);
      return { ok: true, deposit: serializeDeposit(dep), credits: user ? user.credits : 0 };
    }
    if (!config.enabled) return { error: "Nexer Pay gateway is not enabled." };

    try {
      const resp = await fetcher(`${config.apiUrl}/api/merchant/checkout-sessions/${encodeURIComponent(dep.id)}`, {
        headers: { "Authorization": `Bearer ${config.apiKey}` },
        signal: AbortSignal.timeout(10000)
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.session) {
        return { error: data.error || "Could not verify deposit with Nexer Pay." };
      }
      const s = data.session;
      if (s.status === "completed") {
        return creditDepositAtomic({
          externalRef: dep.id,
          amountKes: s.amountKes,
          nexerReference: s.nexerReference,
          mpesaReceipt: s.mpesaReceipt,
          method: s.method
        });
      }
      if (s.status === "failed") {
        db.prepare("UPDATE nexerpay_deposits SET status='failed', updated_at=? WHERE id=? AND status='pending'")
          .run(Date.now(), dep.id);
      }
      const updated = db.prepare("SELECT * FROM nexerpay_deposits WHERE id=?").get(dep.id);
      const user = db.prepare("SELECT credits FROM users WHERE id=?").get(userId);
      return { ok: true, deposit: serializeDeposit(updated), credits: user ? user.credits : 0 };
    } catch (err) {
      return { error: `Verification failed: ${err.message}` };
    }
  }

  function handleWebhook({ rawBody, signatureHeader, payload }) {
    if (config.webhookSecret) {
      const valid = verifyWebhookSignature(rawBody, signatureHeader, config.webhookSecret);
      if (!valid) return { error: "Invalid webhook signature.", status: 403 };
    }
    if (!payload || payload.event !== "checkout.completed" || !payload.externalRef) {
      return { error: "Unsupported webhook event.", status: 400 };
    }
    const res = creditDepositAtomic({
      externalRef: payload.externalRef,
      amountKes: payload.amountKes,
      nexerReference: payload.nexerReference,
      mpesaReceipt: payload.mpesaReceipt,
      method: payload.method
    });
    if (res.error) return { error: res.error, status: res.notFound ? 404 : 400 };
    return { ok: true, ...res };
  }

  return {
    config,
    getPublicConfig,
    initiateDeposit,
    listUserDeposits,
    verifyDeposit,
    handleWebhook,
    creditDepositAtomic
  };
}

module.exports = {
  getNexerPayConfig,
  verifyWebhookSignature,
  initNexerPaySchema,
  createNexerPayBridge
};
