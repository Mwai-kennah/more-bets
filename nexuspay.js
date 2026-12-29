"use strict";

const crypto = require("crypto");

function normalizeKenyanMpesaPhone(input) {
  const raw = String(input || "").trim().replace(/[\s-]/g, "");
  if (/^\+254(7|1)\d{8}$/.test(raw)) return raw.slice(1);
  if (/^254(7|1)\d{8}$/.test(raw)) return raw;
  if (/^0(7|1)\d{8}$/.test(raw)) return `254${raw.slice(1)}`;
  throw new Error("Enter a valid Kenyan Safaricom M-Pesa number (e.g. 0712345678 or +254712345678).");
}

function getSettings(env = process.env) {
  const enabled = String(env.NEXUSPAY_ENABLED || "false").trim().toLowerCase() === "true";
  const b2cEnabled = String(env.NEXUSPAY_B2C_ENABLED || "false").trim().toLowerCase() === "true";
  const baseUrl = String(env.NEXUSPAY_BASE_URL || "https://mpesa.makamescopay.com").trim().replace(/\/+$/, "");
  const stkPath = String(env.NEXUSPAY_STK_PATH || "/api/payments/stkpush").trim();
  const statusPath = String(env.NEXUSPAY_STATUS_PATH || "/api/payments/status/{id}").trim();
  const b2cPath = String(env.NEXUSPAY_B2C_PATH || "/api/payments/b2c").trim();
  const secretKey = String(env.NEXUSPAY_SECRET_KEY || env.NEXUSPAY_API_KEY || "").trim();
  const publicKey = String(env.NEXUSPAY_PUBLIC_KEY || "").trim();
  const webhookSecret = String(env.NEXUSPAY_WEBHOOK_SECRET || "").trim();
  const webhookToken = String(env.NEXUSPAY_WEBHOOK_TOKEN || "").trim();
  const callbackUrl = String(env.NEXUSPAY_CALLBACK_URL || "").trim();
  const minimum = Math.max(1, Number(env.NEXUSPAY_MIN_AMOUNT || 10));
  const maximum = Math.max(minimum, Number(env.NEXUSPAY_MAX_AMOUNT || 150000));
  const withdrawalMinimum = Math.max(10, Number(env.NEXUSPAY_WITHDRAWAL_MIN_AMOUNT || 100));
  const withdrawalMaximum = Math.max(withdrawalMinimum, Number(env.NEXUSPAY_WITHDRAWAL_MAX_AMOUNT || 10000));
  const withdrawalDailyMaximum = Math.max(withdrawalMaximum, Number(env.NEXUSPAY_WITHDRAWAL_DAILY_MAX_AMOUNT || 20000));

  if ((enabled || b2cEnabled) && !secretKey) {
    throw new Error("NEXUSPAY_ENABLED=true requires NEXUSPAY_SECRET_KEY (your sk_... key from makamescopay.com) in .env.");
  }
  if ((enabled || b2cEnabled) && !/^https?:\/\//i.test(baseUrl)) {
    throw new Error("NEXUSPAY_BASE_URL must be a valid HTTP(S) URL (default: https://mpesa.makamescopay.com).");
  }

  return {
    enabled,
    b2cEnabled,
    baseUrl,
    stkPath,
    statusPath,
    b2cPath,
    secretKey,
    publicKey,
    webhookSecret,
    webhookToken,
    requireWebhookAuth: String(env.NODE_ENV || "development").trim().toLowerCase() === "production",
    callbackUrl,
    environment: secretKey.startsWith("sk_test_") ? "sandbox" : "live",
    minimum,
    maximum,
    withdrawalMinimum,
    withdrawalMaximum,
    withdrawalDailyMaximum
  };
}

function timingSafeCompare(a, b) {
  const bufA = Buffer.from(String(a || ""));
  const bufB = Buffer.from(String(b || ""));
  return bufA.length > 0 && bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function signPayload(rawBody, secret) {
  return crypto.createHmac("sha256", String(secret || "")).update(String(rawBody || "")).digest("hex");
}

function verifyWebhookRequest({ rawBody = "", headers = {}, queryToken = "", settings }) {
  const headerLower = {};
  for (const [k, v] of Object.entries(headers || {})) {
    headerLower[k.toLowerCase()] = String(v || "");
  }

  if (settings.requireWebhookAuth && !settings.webhookSecret && !settings.webhookToken) {
    return false;
  }

  if (settings.webhookToken) {
    if (!timingSafeCompare(queryToken, settings.webhookToken)) return false;
  }

  if (settings.webhookSecret) {
    const provided = (
      headerLower["x-nexus-signature"] ||
      headerLower["x-makamesco-signature"] ||
      headerLower["x-webhook-signature"] ||
      headerLower["x-signature"] ||
      ""
    ).replace(/^sha256=/i, "").trim();
    if (!provided) return false;
    const expected = signPayload(rawBody, settings.webhookSecret);
    return timingSafeCompare(provided.toLowerCase(), expected.toLowerCase());
  }

  return true;
}

async function initiateStkPush(settings, { amount, phone, accountReference, transactionDesc, callbackUrl }, fetcher = global.fetch) {
  const normalizedPhone = normalizeKenyanMpesaPhone(phone);
  const url = `${settings.baseUrl}${settings.stkPath.startsWith("/") ? "" : "/"}${settings.stkPath}`;
  const payload = {
    phoneNumber: normalizedPhone,
    amount: Math.round(Number(amount)),
    accountReference: String(accountReference || "MOREBETS").slice(0, 32),
    transactionDesc: String(transactionDesc || "WalletDeposit").slice(0, 64)
  };
  const cb = callbackUrl || settings.callbackUrl;
  if (cb) payload.callbackUrl = cb;

  const resp = await fetcher(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": settings.secretKey
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000)
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data.message || data.error || data.errorMessage || `Nexus Pay STK request failed (${resp.status}).`);
    err.status = resp.status;
    err.safeToRetry = resp.status >= 400 && resp.status < 500;
    throw err;
  }

  const root = data.data && typeof data.data === "object" ? data.data : data;
  const checkoutRequestId = String(
    root.checkoutRequestID || root.CheckoutRequestID || root.checkoutRequestId || root.transactionId || root.id || root.reference || ""
  ).trim();
  const merchantRequestId = String(
    root.merchantRequestID || root.MerchantRequestID || root.merchantRequestId || root.requestId || ""
  ).trim();
  const description = String(
    root.customerMessage || root.CustomerMessage || root.responseDescription || root.ResponseDescription || data.message || "M-Pesa PIN prompt sent via Nexus Pay."
  ).trim();
  const okFlag = data.success === false || String(root.ResponseCode || "0") !== "0" && root.ResponseCode !== undefined && root.ResponseCode !== 0;

  return {
    ok: !okFlag && Boolean(checkoutRequestId),
    checkoutRequestId,
    merchantRequestId,
    description,
    raw: data
  };
}

async function queryPaymentStatus(settings, checkoutRequestId, fetcher = global.fetch) {
  const pathPart = settings.statusPath.includes("{id}")
    ? settings.statusPath.replace("{id}", encodeURIComponent(String(checkoutRequestId)))
    : `${settings.statusPath.replace(/\/+$/, "")}/${encodeURIComponent(String(checkoutRequestId))}`;
  const url = `${settings.baseUrl}${pathPart.startsWith("/") ? "" : "/"}${pathPart}`;

  const resp = await fetcher(url, {
    method: "GET",
    headers: {
      "Accept": "application/json",
      "X-API-Key": settings.secretKey
    },
    signal: AbortSignal.timeout(15000)
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.message || data.error || `Nexus Pay status query failed (${resp.status}).`);
  }
  return parseWebhookPayload(data);
}

async function initiateB2CPayout(settings, { amount, phone, reference, remarks, callbackUrl }, fetcher = global.fetch) {
  const normalizedPhone = normalizeKenyanMpesaPhone(phone);
  const url = `${settings.baseUrl}${settings.b2cPath.startsWith("/") ? "" : "/"}${settings.b2cPath}`;
  const payload = {
    phoneNumber: normalizedPhone,
    amount: Math.round(Number(amount)),
    reference: String(reference || "").slice(0, 48),
    remarks: String(remarks || "Wallet Withdrawal").slice(0, 100)
  };
  const cb = callbackUrl || settings.callbackUrl;
  if (cb) payload.callbackUrl = cb;

  const resp = await fetcher(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": settings.secretKey
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000)
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data.message || data.error || `Nexus Pay B2C payout failed (${resp.status}).`);
    err.status = resp.status;
    err.safeToRetry = resp.status >= 400 && resp.status < 500;
    throw err;
  }

  const root = data.data && typeof data.data === "object" ? data.data : data;
  const transactionId = String(
    root.conversationID || root.ConversationID || root.transactionId || root.payoutId || root.id || root.reference || ""
  ).trim();
  const originatorId = String(
    root.originatorConversationID || root.OriginatorConversationID || root.reference || reference || transactionId
  ).trim();
  const statusRaw = String(root.status || data.status || "processing").toLowerCase();
  const receipt = String(root.mpesaReceiptNumber || root.receipt || root.TransactionReceipt || "").trim().toUpperCase();

  return {
    ok: data.success !== false && Boolean(transactionId || originatorId),
    transactionId,
    originatorId,
    status: ["completed", "success", "succeeded", "paid"].includes(statusRaw) ? "succeeded" : "processing",
    receipt: receipt || null,
    description: String(root.message || data.message || root.ResponseDescription || "Nexus Pay payout accepted.").trim(),
    raw: data
  };
}

function parseWebhookPayload(body) {
  if (!body || typeof body !== "object") return null;

  // Support raw forwarded M-Pesa STK structure just in case Nexus Pay passes it through
  if (body.Body && body.Body.stkCallback) {
    const stk = body.Body.stkCallback;
    const checkoutRequestId = String(stk.CheckoutRequestID || "").trim();
    if (!checkoutRequestId) return null;
    const items = Array.isArray(stk.CallbackMetadata?.Item) ? stk.CallbackMetadata.Item : [];
    const meta = {};
    for (const item of items) {
      if (item && typeof item.Name === "string") meta[item.Name] = item.Value;
    }
    const resultCode = Number(stk.ResultCode);
    return {
      checkoutRequestId,
      merchantRequestId: String(stk.MerchantRequestID || "").trim(),
      accountReference: "",
      status: resultCode === 0 ? "completed" : "failed",
      resultCode: Number.isInteger(resultCode) ? resultCode : null,
      resultDesc: String(stk.ResultDesc || "").trim(),
      amountKes: Number.isFinite(Number(meta.Amount)) ? Math.round(Number(meta.Amount)) : null,
      receipt: String(meta.MpesaReceiptNumber || "").trim().toUpperCase(),
      phone: meta.PhoneNumber ? String(meta.PhoneNumber) : ""
    };
  }

  // Standard Makamesco Nexus Pay JSON payload (flat or nested in .data / .transaction)
  const root = (body.data && typeof body.data === "object")
    ? body.data
    : (body.transaction && typeof body.transaction === "object")
      ? body.transaction
      : body;

  const checkoutRequestId = String(
    root.checkoutRequestID || root.CheckoutRequestID || root.checkoutRequestId || root.transactionId || root.id || ""
  ).trim();
  const accountReference = String(
    root.accountReference || root.AccountReference || root.reference || ""
  ).trim();

  if (!checkoutRequestId && !accountReference) return null;

  const rawStatus = String(root.status || body.status || body.event || "").toLowerCase();
  const rawCode = root.resultCode ?? root.ResultCode;
  const hasCode = rawCode !== undefined && rawCode !== null && rawCode !== "" && Number.isInteger(Number(rawCode));
  const resultCode = hasCode ? Number(rawCode) : null;

  let status = "pending";
  if (
    ["completed", "success", "succeeded", "paid", "payment.completed", "payment.success", "stk.completed"].includes(rawStatus) ||
    (resultCode === 0 && !rawStatus.includes("fail") && !rawStatus.includes("cancel"))
  ) {
    status = "completed";
  } else if (
    ["failed", "cancelled", "canceled", "rejected", "expired", "timeout", "payment.failed", "stk.failed"].includes(rawStatus) ||
    (resultCode !== null && resultCode !== 0)
  ) {
    status = "failed";
  }

  const rawAmt = root.amount ?? root.Amount ?? root.amountKes;
  const amountKes = rawAmt !== undefined && rawAmt !== null && Number.isFinite(Number(rawAmt))
    ? Math.round(Number(rawAmt))
    : null;
  const receipt = String(
    root.mpesaReceiptNumber || root.MpesaReceiptNumber || root.receipt || root.receiptNumber || ""
  ).trim().toUpperCase();
  const phone = String(root.phoneNumber || root.PhoneNumber || root.phone || root.msisdn || "").trim();
  const resultDesc = String(
    root.resultDesc || root.ResultDesc || root.message || body.message || root.description || ""
  ).trim();

  return {
    checkoutRequestId,
    merchantRequestId: String(root.merchantRequestID || root.MerchantRequestID || root.merchantRequestId || "").trim(),
    accountReference,
    status,
    resultCode,
    resultDesc,
    amountKes,
    receipt,
    phone
  };
}

function parseB2CWebhookPayload(body) {
  if (!body || typeof body !== "object") return null;
  const root = (body.data && typeof body.data === "object") ? body.data : body;
  const reference = String(
    root.reference || root.originatorConversationID || root.OriginatorConversationID || root.payoutId || root.transactionId || root.id || ""
  ).trim();
  if (!reference) return null;
  const rawStatus = String(root.status || body.status || body.event || "").toLowerCase();
  const rawCode = root.resultCode ?? root.ResultCode;
  const code = rawCode !== undefined && rawCode !== null && rawCode !== "" && Number.isInteger(Number(rawCode)) ? Number(rawCode) : null;

  let status = "processing";
  if (["completed", "success", "succeeded", "paid", "payout.completed", "b2c.completed"].includes(rawStatus) || code === 0) {
    status = "succeeded";
  } else if (["failed", "rejected", "cancelled", "timeout", "payout.failed", "b2c.failed"].includes(rawStatus) || (code !== null && code !== 0)) {
    status = "failed";
  }

  return {
    reference,
    transactionId: String(root.conversationID || root.ConversationID || root.transactionId || "").trim(),
    status,
    resultCode: code,
    resultDesc: String(root.resultDesc || root.ResultDesc || root.message || body.message || "").trim(),
    receipt: String(root.mpesaReceiptNumber || root.TransactionReceipt || root.receipt || "").trim().toUpperCase() || null,
    amountKes: Number.isFinite(Number(root.amount ?? root.TransactionAmount)) ? Math.round(Number(root.amount ?? root.TransactionAmount)) : null
  };
}

module.exports = {
  normalizeKenyanMpesaPhone,
  getSettings,
  signPayload,
  verifyWebhookRequest,
  initiateStkPush,
  queryPaymentStatus,
  initiateB2CPayout,
  parseWebhookPayload,
  parseB2CWebhookPayload
};
