"use strict";

// Re-use the shared Makamesco Nexus Pay client so both MORE BETS and Nexer Pay
// stay 100% consistent (or work standalone if nexer-pay is deployed separately).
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
  const baseUrl = String(env.NEXUSPAY_BASE_URL || "https://mpesa.makamescopay.com").trim().replace(/\/+$/, "");
  const stkPath = String(env.NEXUSPAY_STK_PATH || "/api/payments/stkpush").trim();
  const statusPath = String(env.NEXUSPAY_STATUS_PATH || "/api/payments/status/{id}").trim();
  const secretKey = String(env.NEXUSPAY_SECRET_KEY || env.NEXUSPAY_API_KEY || "").trim();
  const webhookSecret = String(env.NEXUSPAY_WEBHOOK_SECRET || "").trim();
  const webhookToken = String(env.NEXUSPAY_WEBHOOK_TOKEN || "").trim();
  const callbackUrl = String(env.NEXUSPAY_CALLBACK_URL || "").trim();
  const minimum = Math.max(1, Number(env.NEXUSPAY_MIN_AMOUNT || 10));
  const maximum = Math.max(minimum, Number(env.NEXUSPAY_MAX_AMOUNT || 150000));

  if (enabled && !secretKey) {
    throw new Error("NEXUSPAY_ENABLED=true requires NEXUSPAY_SECRET_KEY (your sk_... key from makamescopay.com) in nexer-pay/.env.");
  }

  return {
    enabled,
    baseUrl,
    stkPath,
    statusPath,
    secretKey,
    webhookSecret,
    webhookToken,
    callbackUrl,
    environment: secretKey.startsWith("sk_test_") ? "sandbox" : "live",
    minimum,
    maximum
  };
}

function timingSafeCompare(a, b) {
  const bufA = Buffer.from(String(a || ""));
  const bufB = Buffer.from(String(b || ""));
  return bufA.length > 0 && bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function verifyWebhookRequest({ rawBody = "", headers = {}, queryToken = "", settings }) {
  const headerLower = {};
  for (const [k, v] of Object.entries(headers || {})) {
    headerLower[k.toLowerCase()] = String(v || "");
  }
  if (settings.webhookToken && !timingSafeCompare(queryToken, settings.webhookToken)) return false;
  if (settings.webhookSecret) {
    const provided = (
      headerLower["x-nexus-signature"] ||
      headerLower["x-makamesco-signature"] ||
      headerLower["x-webhook-signature"] ||
      headerLower["x-signature"] ||
      ""
    ).replace(/^sha256=/i, "").trim();
    if (!provided) return false;
    const expected = crypto.createHmac("sha256", settings.webhookSecret).update(String(rawBody || "")).digest("hex");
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
    accountReference: String(accountReference || "NEXERPAY").slice(0, 32),
    transactionDesc: String(transactionDesc || "NexerPay").slice(0, 64)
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
    throw new Error(data.message || data.error || data.errorMessage || `Nexus Pay STK request failed (${resp.status}).`);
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
  return {
    ok: data.success !== false && Boolean(checkoutRequestId),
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
  if (!resp.ok) throw new Error(data.message || data.error || `Nexus Pay status query failed (${resp.status}).`);
  return parseWebhookPayload(data);
}

function parseWebhookPayload(body) {
  if (!body || typeof body !== "object") return null;
  if (body.Body && body.Body.stkCallback) {
    const stk = body.Body.stkCallback;
    const checkoutRequestId = String(stk.CheckoutRequestID || "").trim();
    if (!checkoutRequestId) return null;
    const items = Array.isArray(stk.CallbackMetadata?.Item) ? stk.CallbackMetadata.Item : [];
    const meta = {};
    for (const item of items) if (item && typeof item.Name === "string") meta[item.Name] = item.Value;
    const resultCode = Number(stk.ResultCode);
    return {
      checkoutRequestId,
      accountReference: "",
      status: resultCode === 0 ? "completed" : "failed",
      resultCode: Number.isInteger(resultCode) ? resultCode : null,
      resultDesc: String(stk.ResultDesc || "").trim(),
      amountKes: Number.isFinite(Number(meta.Amount)) ? Math.round(Number(meta.Amount)) : null,
      receipt: String(meta.MpesaReceiptNumber || "").trim().toUpperCase(),
      phone: meta.PhoneNumber ? String(meta.PhoneNumber) : ""
    };
  }
  const root = (body.data && typeof body.data === "object")
    ? body.data
    : (body.transaction && typeof body.transaction === "object")
      ? body.transaction
      : body;
  const checkoutRequestId = String(
    root.checkoutRequestID || root.CheckoutRequestID || root.checkoutRequestId || root.transactionId || root.id || ""
  ).trim();
  const accountReference = String(root.accountReference || root.AccountReference || root.reference || "").trim();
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
  return {
    checkoutRequestId,
    accountReference,
    status,
    resultCode,
    resultDesc: String(root.resultDesc || root.ResultDesc || root.message || body.message || "").trim(),
    amountKes: rawAmt !== undefined && rawAmt !== null && Number.isFinite(Number(rawAmt)) ? Math.round(Number(rawAmt)) : null,
    receipt: String(root.mpesaReceiptNumber || root.MpesaReceiptNumber || root.receipt || root.receiptNumber || "").trim().toUpperCase(),
    phone: String(root.phoneNumber || root.PhoneNumber || root.phone || root.msisdn || "").trim()
  };
}

module.exports = {
  normalizeKenyanMpesaPhone,
  getSettings,
  verifyWebhookRequest,
  initiateStkPush,
  queryPaymentStatus,
  parseWebhookPayload
};
