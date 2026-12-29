"use strict";

require("dotenv").config({ path: require("path").join(__dirname, ".env") });
const express = require("express");
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const rateLimit = require("express-rate-limit");
const crypto = require("crypto");
const path = require("path");
const { createDatabase } = require("./src/db");
const { createNexerPayService } = require("./src/service");
const nexuspay = require("./src/nexuspay");

const app = express();
const PORT = Number(process.env.PORT || 4000);
const NODE_ENV = process.env.NODE_ENV || "development";
const trustProxyHops = process.env.TRUST_PROXY_HOPS;
if (trustProxyHops) {
  const hops = Number(trustProxyHops);
  if (!Number.isInteger(hops) || hops < 1) {
    console.error("TRUST_PROXY_HOPS must be a positive integer when set.");
    process.exit(1);
  }
  app.set("trust proxy", hops);
}
const SANDBOX = String(process.env.NEXER_SANDBOX || "true").toLowerCase() !== "false";
const APP_ORIGIN = process.env.APP_ORIGIN || `http://localhost:${PORT}`;
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const MERCHANT_API_KEY = String(
  process.env.NEXER_MERCHANT_API_KEY || (NODE_ENV !== "production" && SANDBOX ? "nxp-local-dev-merchant-key" : "")
).trim();
const WEBHOOK_SECRET = String(
  process.env.NEXER_WEBHOOK_SECRET || (NODE_ENV !== "production" && SANDBOX ? "nxp-local-dev-webhook-secret" : "")
).trim();
const DEFAULT_MERCHANT_TAG = String(process.env.NEXER_MERCHANT_TAG || "morebets").trim();

// Validate Makamesco Nexus Pay configuration on startup if NEXUSPAY_ENABLED=true
try {
  nexuspay.getSettings();
} catch (err) {
  console.error("Nexer Pay Nexus Pay configuration error:", err.message);
  process.exit(1);
}

const db = createDatabase(path.join(__dirname, "data", "nexerpay.sqlite"));
const service = createNexerPayService(db, { sandbox: SANDBOX, webhookSecret: WEBHOOK_SECRET });

function requireMerchantAuth(req, res, next) {
  if (!MERCHANT_API_KEY) {
    return res.status(503).json({ error: "Merchant API is not configured (set NEXER_MERCHANT_API_KEY)." });
  }
  const authHeader = String(req.get("Authorization") || "");
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const a = Buffer.from(token);
  const b = Buffer.from(MERCHANT_API_KEY);
  if (!token || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: "Invalid merchant API key." });
  }
  next();
}

function hashSession(token) {
  return crypto.createHmac("sha256", SESSION_SECRET).update(`nexer:${token}`).digest("hex");
}

function setSessionCookie(res, userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  const expiresAt = now + 7 * 24 * 60 * 60 * 1000;
  db.prepare("INSERT INTO sessions(id, user_id, created_at, expires_at) VALUES(?, ?, ?, ?)")
    .run(hashSession(token), userId, now, expiresAt);
  res.cookie("nexer_session", token, {
    httpOnly: true,
    sameSite: "lax",
    secure: NODE_ENV === "production",
    maxAge: expiresAt - now,
    path: "/"
  });
}

function getSessionUser(req) {
  const token = String(req.cookies?.nexer_session || "");
  if (!token) return null;
  const row = db.prepare(`
    SELECT s.id AS sid, s.expires_at, u.*
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id=?
  `).get(hashSession(token));
  if (!row || row.expires_at < Date.now()) {
    if (row) db.prepare("DELETE FROM sessions WHERE id=?").run(row.sid);
    return null;
  }
  return row;
}

function requireAuth(req, res, next) {
  const user = getSessionUser(req);
  if (!user) return res.status(401).json({ error: "Please sign in to Nexer Pay." });
  req.user = user;
  next();
}

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
const apiLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 150, standardHeaders: true, legacyHeaders: false });

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      upgradeInsecureRequests: null
    }
  }
}));
app.use(express.json({ limit: "25kb", verify: (req, _res, buf) => { req.rawBody = buf.toString("utf8"); } }));
app.use(cookieParser());
app.use((req, res, next) => {
  if (!req.path.startsWith("/api/") || !["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  if (req.path === "/api/mpesa/webhook" || req.path === "/api/mpesa/callback" || req.path.startsWith("/api/merchant/")) return next();
  const origin = req.get("Origin");
  if (origin && origin !== APP_ORIGIN) return res.status(403).json({ error: "Origin not allowed." });
  next();
});
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (req, res) => {
  res.json({ status: "ok", service: "Nexer Pay API", sandbox: SANDBOX });
});

// Auth routes
app.post("/api/auth/register", authLimiter, async (req, res) => {
  const result = await service.registerUser(req.body || {});
  if (result.error) return res.status(400).json({ error: result.error });
  setSessionCookie(res, result.user.id);
  res.status(201).json({ user: service.publicUser(result.user) });
});

app.post("/api/auth/login", authLimiter, async (req, res) => {
  const result = await service.authenticate(req.body || {});
  if (result.error) return res.status(401).json({ error: result.error });
  setSessionCookie(res, result.user.id);
  res.json({ user: service.publicUser(result.user) });
});

app.post("/api/auth/logout", (req, res) => {
  const token = String(req.cookies?.nexer_session || "");
  if (token) db.prepare("DELETE FROM sessions WHERE id=?").run(hashSession(token));
  res.clearCookie("nexer_session", { path: "/", httpOnly: true, sameSite: "lax", secure: NODE_ENV === "production" });
  res.json({ ok: true });
});

app.get("/api/auth/me", requireAuth, (req, res) => {
  res.json({ user: service.publicUser(req.user), sandbox: SANDBOX });
});

// Wallet & Transfers
app.get("/api/wallet/overview", apiLimiter, requireAuth, (req, res) => {
  res.json(service.getOverview(req.user.id));
});

app.get("/api/wallet/transactions", apiLimiter, requireAuth, (req, res) => {
  const filter = String(req.query.filter || "all").toLowerCase();
  res.json({ transactions: service.listTransactions(req.user.id, filter) });
});

app.get("/api/wallet/lookup", apiLimiter, requireAuth, (req, res) => {
  const peer = service.findRecipient(req.query.q);
  if (!peer || peer.id === req.user.id) return res.json({ found: false });
  res.json({ found: true, recipient: { name: peer.name, nexerTag: peer.nexer_tag, phone: peer.phone } });
});

app.post("/api/wallet/topup", apiLimiter, requireAuth, async (req, res) => {
  const result = await service.topUpWallet(req.user.id, req.body || {});
  if (result.error) return res.status(400).json({ error: result.error });
  res.status(result.pending ? 202 : 201).json(result);
});

app.get("/api/mpesa/config", (req, res) => {
  res.json(service.getMpesaConfigPublic());
});

app.get("/api/mpesa/status/:paymentId", apiLimiter, async (req, res) => {
  const result = await service.getMpesaPaymentStatus(req.params.paymentId);
  if (result.error) return res.status(404).json({ error: result.error });
  res.json(result);
});

async function handleNexusWebhook(req, res) {
  const cfg = nexuspay.getSettings();
  if (!cfg.enabled) return res.status(503).json({ error: "Nexus Pay webhook disabled." });
  const ok = nexuspay.verifyWebhookRequest({
    rawBody: req.rawBody || JSON.stringify(req.body || {}),
    headers: req.headers,
    queryToken: String(req.query.token || ""),
    settings: cfg
  });
  if (!ok) return res.status(403).json({ error: "Invalid webhook signature." });
  try {
    await service.handleMpesaStkCallback(req.body || {});
  } catch (err) {
    console.error("Nexer Pay M-Pesa webhook processing error:", err.message);
  }
  res.json({ ok: true });
}
app.post("/api/mpesa/webhook", handleNexusWebhook);
app.post("/api/mpesa/callback", handleNexusWebhook);

app.post("/api/wallet/withdraw", apiLimiter, requireAuth, async (req, res) => {
  const result = await service.withdrawWallet(req.user.id, req.body || {});
  if (result.error) return res.status(400).json({ error: result.error });
  res.status(201).json(result);
});

app.post("/api/wallet/send", apiLimiter, requireAuth, async (req, res) => {
  const result = await service.sendMoney(req.user.id, req.body || {});
  if (result.error) return res.status(400).json({ error: result.error });
  res.status(201).json(result);
});

app.post("/api/wallet/requests", apiLimiter, requireAuth, (req, res) => {
  const result = service.createMoneyRequest(req.user.id, req.body || {});
  if (result.error) return res.status(400).json({ error: result.error });
  res.status(201).json(result);
});

app.post("/api/wallet/requests/:id/pay", apiLimiter, requireAuth, async (req, res) => {
  const result = await service.payMoneyRequest(req.user.id, req.params.id, req.body?.pin);
  if (result.error) return res.status(400).json({ error: result.error });
  res.json(result);
});

app.post("/api/wallet/requests/:id/decline", apiLimiter, requireAuth, (req, res) => {
  const result = service.declineMoneyRequest(req.user.id, req.params.id);
  if (result.error) return res.status(400).json({ error: result.error });
  res.json(result);
});

// Bills & Airtime
app.get("/api/services/catalog", (req, res) => {
  res.json({ billers: service.BILLERS, telcos: service.TELCOS });
});

app.post("/api/services/pay-bill", apiLimiter, requireAuth, async (req, res) => {
  const result = await service.payBill(req.user.id, req.body || {});
  if (result.error) return res.status(400).json({ error: result.error });
  res.status(201).json(result);
});

app.post("/api/services/buy-airtime", apiLimiter, requireAuth, async (req, res) => {
  const result = await service.buyAirtime(req.user.id, req.body || {});
  if (result.error) return res.status(400).json({ error: result.error });
  res.status(201).json(result);
});

// Payment Links & Hosted Checkout
app.get("/api/links", apiLimiter, requireAuth, (req, res) => {
  res.json({ links: service.listUserLinks(req.user.id) });
});

app.post("/api/links", apiLimiter, requireAuth, (req, res) => {
  const result = service.createPaymentLink(req.user.id, req.body || {});
  if (result.error) return res.status(400).json({ error: result.error });
  res.status(201).json(result);
});

app.patch("/api/links/:id/toggle", apiLimiter, requireAuth, (req, res) => {
  const result = service.togglePaymentLink(req.user.id, req.params.id);
  if (result.error) return res.status(404).json({ error: result.error });
  res.json(result);
});

app.get("/api/checkout/:slug", apiLimiter, (req, res) => {
  const link = service.getCheckoutLinkBySlug(req.params.slug);
  if (!link) return res.status(404).json({ error: "Payment link not found." });
  const viewer = getSessionUser(req);
  res.json({ link, viewer: viewer ? service.publicUser(viewer) : null });
});

app.post("/api/checkout/:slug/pay", apiLimiter, async (req, res) => {
  const viewer = getSessionUser(req);
  const result = await service.processHostedCheckout(req.params.slug, req.body || {}, viewer?.id || null);
  if (result.error) return res.status(400).json({ error: result.error });
  res.status(result.pending ? 202 : 201).json(result);
});

// Merchant Server-to-Server Checkout API (used by MORE BETS and external merchants)
app.post("/api/merchant/checkout-sessions", apiLimiter, requireMerchantAuth, (req, res) => {
  const payload = req.body || {};
  const result = service.createMerchantCheckoutSession({
    ...payload,
    merchantTag: payload.merchantTag || DEFAULT_MERCHANT_TAG
  });
  if (result.error) return res.status(400).json({ error: result.error });
  const base = APP_ORIGIN.replace(/\/+$/, "");
  res.status(201).json({
    session: {
      ...result.session,
      checkoutUrl: `${base}/pay/${encodeURIComponent(result.session.slug)}`
    }
  });
});

app.get("/api/merchant/checkout-sessions/:externalRef", apiLimiter, requireMerchantAuth, (req, res) => {
  const session = service.getMerchantCheckoutSession(req.params.externalRef);
  if (!session) return res.status(404).json({ error: "Checkout session not found." });
  res.json({ session });
});

// Hosted Checkout Page
app.get("/pay/:slug", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "pay.html"));
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`Nexer Pay running at http://localhost:${PORT}`));
}

module.exports = { app, db, service };
