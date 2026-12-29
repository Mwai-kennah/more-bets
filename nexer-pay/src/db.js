"use strict";

const Database = require("better-sqlite3");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

function createDatabase(dbPath) {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      phone TEXT NOT NULL UNIQUE,
      nexer_tag TEXT NOT NULL UNIQUE COLLATE NOCASE,
      wallet_number TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      balance_kes INTEGER NOT NULL DEFAULT 0 CHECK(balance_kes >= 0),
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reference TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK(type IN (
        'topup','withdraw','send','receive','bill','airtime','checkout_in','checkout_out'
      )),
      direction TEXT NOT NULL CHECK(direction IN ('credit','debit')),
      amount_kes INTEGER NOT NULL CHECK(amount_kes > 0),
      fee_kes INTEGER NOT NULL DEFAULT 0 CHECK(fee_kes >= 0),
      balance_after INTEGER NOT NULL,
      channel TEXT NOT NULL,
      counterparty TEXT NOT NULL,
      description TEXT NOT NULL,
      metadata_json TEXT,
      status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('pending','completed','failed')),
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tx_user_created ON transactions(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS money_requests (
      id TEXT PRIMARY KEY,
      requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      payer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      amount_kes INTEGER NOT NULL CHECK(amount_kes > 0),
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','declined','cancelled')),
      tx_reference TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS req_payer_idx ON money_requests(payer_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS req_requester_idx ON money_requests(requester_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS payment_links (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      amount_kes INTEGER,
      allow_custom_amount INTEGER NOT NULL DEFAULT 0,
      methods_json TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      payments_count INTEGER NOT NULL DEFAULT 0,
      total_collected_kes INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS links_user_created ON payment_links(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS checkout_payments (
      id TEXT PRIMARY KEY,
      reference TEXT NOT NULL UNIQUE,
      link_id TEXT NOT NULL REFERENCES payment_links(id) ON DELETE CASCADE,
      merchant_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      payer_name TEXT NOT NULL,
      payer_contact TEXT NOT NULL,
      method TEXT NOT NULL CHECK(method IN ('mpesa','card','airtel','nexer_wallet')),
      amount_kes INTEGER NOT NULL CHECK(amount_kes > 0),
      fee_kes INTEGER NOT NULL DEFAULT 0,
      net_kes INTEGER NOT NULL CHECK(net_kes > 0),
      status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('pending','completed','failed')),
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cp_link_created ON checkout_payments(link_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS mpesa_stk_requests (
      id TEXT PRIMARY KEY,
      purpose TEXT NOT NULL CHECK(purpose IN ('topup','checkout')),
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      link_id TEXT REFERENCES payment_links(id) ON DELETE SET NULL,
      payer_name TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL,
      amount_kes INTEGER NOT NULL CHECK(amount_kes > 0),
      account_reference TEXT NOT NULL,
      merchant_request_id TEXT,
      checkout_request_id TEXT UNIQUE,
      status TEXT NOT NULL DEFAULT 'initiating' CHECK(status IN ('initiating','pending','completed','failed','review')),
      result_code INTEGER,
      result_desc TEXT NOT NULL DEFAULT '',
      mpesa_receipt TEXT,
      tx_reference TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS stk_checkout_idx ON mpesa_stk_requests(checkout_request_id);
    CREATE INDEX IF NOT EXISTS stk_user_created ON mpesa_stk_requests(user_id, created_at DESC);
  `);

  const linkCols = new Set(db.prepare("PRAGMA table_info(payment_links)").all().map(c => c.name));
  if (!linkCols.has("external_ref")) db.exec("ALTER TABLE payment_links ADD COLUMN external_ref TEXT");
  if (!linkCols.has("webhook_url")) db.exec("ALTER TABLE payment_links ADD COLUMN webhook_url TEXT");
  if (!linkCols.has("return_url")) db.exec("ALTER TABLE payment_links ADD COLUMN return_url TEXT");
  if (!linkCols.has("single_use")) db.exec("ALTER TABLE payment_links ADD COLUMN single_use INTEGER NOT NULL DEFAULT 0");
  if (!linkCols.has("webhook_sent_at")) db.exec("ALTER TABLE payment_links ADD COLUMN webhook_sent_at INTEGER");
  if (!linkCols.has("metadata_json")) db.exec("ALTER TABLE payment_links ADD COLUMN metadata_json TEXT");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS links_external_ref_idx ON payment_links(external_ref) WHERE external_ref IS NOT NULL");

  return db;
}

function generateReference(prefix = "NXP") {
  return `${prefix}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

function generateWalletNumber() {
  return `NX${crypto.randomInt(10000000, 99999999)}`;
}

function normalizePhone(input) {
  const raw = String(input || "").trim().replace(/[\s-]/g, "");
  if (/^\+254(7|1)\d{8}$/.test(raw)) return raw;
  if (/^254(7|1)\d{8}$/.test(raw)) return `+${raw}`;
  if (/^0(7|1)\d{8}$/.test(raw)) return `+254${raw.slice(1)}`;
  if (/^\+[1-9]\d{8,14}$/.test(raw)) return raw;
  return null;
}

function normalizeTag(input) {
  const clean = String(input || "").trim().replace(/^@+/, "").toLowerCase();
  if (!/^[a-z0-9_]{3,24}$/.test(clean)) return null;
  return clean;
}

function generateKplcToken() {
  const groups = [];
  for (let i = 0; i < 5; i += 1) {
    groups.push(String(crypto.randomInt(0, 10000)).padStart(4, "0"));
  }
  return groups.join("-");
}

module.exports = {
  createDatabase,
  generateReference,
  generateWalletNumber,
  normalizePhone,
  normalizeTag,
  generateKplcToken
};
