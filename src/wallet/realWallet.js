"use strict";

const crypto = require("crypto");

function getPlatformConfig(env = process.env) {
  const realWageringEnabled = String(env.REAL_WAGERING_ENABLED || "false").trim().toLowerCase() === "true";
  const bclbLicenseNumber = String(env.BCLB_LICENSE_NUMBER || "").trim();
  const operatorName = String(env.OPERATOR_LEGAL_NAME || "MORE BETS").trim();
  const minStakeKes = Math.max(1, Number(env.MIN_STAKE_KES || 10));
  const maxStakeKes = Math.max(minStakeKes, Number(env.MAX_STAKE_KES || 100000));
  const maxPayoutKes = Math.max(maxStakeKes, Number(env.MAX_PAYOUT_KES || 500000));
  const exciseDutyPercent = Math.max(0, Math.min(50, Number(env.EXCISE_DUTY_PERCENT ?? 12.5)));
  const withholdingTaxPercent = Math.max(0, Math.min(50, Number(env.WITHHOLDING_TAX_PERCENT ?? 20)));

  if (realWageringEnabled && !bclbLicenseNumber) {
    throw new Error("REAL_WAGERING_ENABLED=true requires BCLB_LICENSE_NUMBER to be set in .env.");
  }

  return {
    realWageringEnabled,
    bclbLicenseNumber,
    operatorName,
    limits: {
      minStakeKes,
      maxStakeKes,
      maxPayoutKes
    },
    taxes: {
      exciseDutyPercent,
      withholdingTaxPercent
    }
  };
}

function calculateRealBetQuote({ stake, totalOdds, boostPercent = 0, config }) {
  const s = Number(stake);
  const exciseRate = (config.taxes.exciseDutyPercent || 0) / 100;
  const whtRate = (config.taxes.withholdingTaxPercent || 0) / 100;

  // Kenyan sportsbook excise structure: stake includes excise on stakeAfterExcise
  const stakeAfterExcise = exciseRate > 0 ? s / (1 + exciseRate) : s;
  const exciseKes = Math.round(s - stakeAfterExcise);
  const grossWin = stakeAfterExcise * Number(totalOdds) * (1 + Number(boostPercent || 0) / 100);
  const netProfit = Math.max(0, grossWin - stakeAfterExcise);
  const withholdingTaxKes = Math.round(netProfit * whtRate);
  const uncappedPayout = Math.max(0, Math.round(grossWin - withholdingTaxKes));
  const maxPayoutKes = config.limits.maxPayoutKes;
  const netPayoutKes = Math.min(maxPayoutKes, uncappedPayout);

  return {
    stakeKes: s,
    stakeAfterExcise: Math.round(stakeAfterExcise * 100) / 100,
    exciseKes,
    grossWinKes: Math.round(grossWin),
    withholdingTaxKes,
    netPayoutKes,
    cappedByMaxPayout: uncappedPayout > maxPayoutKes
  };
}

function initRealWalletSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS real_wallet_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reference TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      category TEXT NOT NULL CHECK(category IN ('sports_bet','jackpot','aviator','casino_game')),
      entry_type TEXT NOT NULL CHECK(entry_type IN ('stake_debit','payout_credit','cashout_credit','void_credit')),
      amount_kes INTEGER NOT NULL CHECK(amount_kes > 0),
      excise_kes INTEGER NOT NULL DEFAULT 0,
      withholding_tax_kes INTEGER NOT NULL DEFAULT 0,
      balance_after INTEGER NOT NULL CHECK(balance_after >= 0),
      source_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE(source_id, entry_type)
    );
    CREATE INDEX IF NOT EXISTS real_ledger_user_created ON real_wallet_ledger(user_id, created_at DESC);
  `);
}

function createRealWallet(db, { env = process.env, configOverride = null } = {}) {
  initRealWalletSchema(db);
  const config = configOverride || getPlatformConfig(env);

  function getCredits(userId) {
    const row = db.prepare("SELECT credits FROM users WHERE id=?").get(userId);
    return row ? row.credits : 0;
  }

  function validateStake(stake) {
    const n = Number(stake);
    if (!Number.isInteger(n) || n < config.limits.minStakeKes || n > config.limits.maxStakeKes) {
      return {
        error: `Stake must be a whole number between KSh ${config.limits.minStakeKes.toLocaleString()} and KSh ${config.limits.maxStakeKes.toLocaleString()}.`
      };
    }
    return { value: n };
  }

  function debitStake({ userId, category, sourceId, amountKes, exciseKes = 0, now = Date.now() }) {
    if (!config.realWageringEnabled) {
      return { error: "Real-money wagering is currently disabled in server configuration." };
    }
    const amt = Math.round(Number(amountKes));
    if (!Number.isInteger(amt) || amt <= 0) return { error: "Invalid stake amount." };

    const update = db.prepare("UPDATE users SET credits = credits - ? WHERE id = ? AND credits >= ?")
      .run(amt, userId, amt);
    if (!update.changes) {
      const avail = getCredits(userId);
      return { error: `Insufficient wallet balance (Available: KSh ${avail.toLocaleString()}). Deposit via M-Pesa first.` };
    }

    const balanceAfter = getCredits(userId);
    const ref = `RWL-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    db.prepare(`
      INSERT INTO real_wallet_ledger(reference, user_id, category, entry_type, amount_kes, excise_kes, withholding_tax_kes, balance_after, source_id, created_at)
      VALUES(?, ?, ?, 'stake_debit', ?, ?, 0, ?, ?, ?)
    `).run(ref, userId, category, amt, Math.max(0, Math.round(exciseKes)), balanceAfter, String(sourceId), now);

    return { ok: true, reference: ref, balanceAfter };
  }

  function creditFunds({ userId, category, sourceId, entryType = "payout_credit", amountKes, withholdingTaxKes = 0, now = Date.now() }) {
    const capped = Math.min(config.limits.maxPayoutKes, Math.round(Number(amountKes)));
    if (!Number.isInteger(capped) || capped <= 0) return { ok: true, skipped: true, balanceAfter: getCredits(userId) };

    const existing = db.prepare("SELECT id, balance_after FROM real_wallet_ledger WHERE source_id=? AND entry_type=?")
      .get(String(sourceId), entryType);
    if (existing) {
      return { ok: true, duplicate: true, balanceAfter: getCredits(userId) };
    }

    db.prepare("UPDATE users SET credits = credits + ? WHERE id = ?").run(capped, userId);
    const balanceAfter = getCredits(userId);
    const ref = `RWL-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    db.prepare(`
      INSERT INTO real_wallet_ledger(reference, user_id, category, entry_type, amount_kes, excise_kes, withholding_tax_kes, balance_after, source_id, created_at)
      VALUES(?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
    `).run(ref, userId, category, entryType, capped, Math.max(0, Math.round(withholdingTaxKes)), balanceAfter, String(sourceId), now);

    return { ok: true, reference: ref, creditedKes: capped, balanceAfter };
  }

  function getRecentLedger(limit = 50) {
    return db.prepare(`
      SELECT l.*, u.name, u.email
      FROM real_wallet_ledger l
      JOIN users u ON u.id = l.user_id
      ORDER BY l.created_at DESC
      LIMIT ?
    `).all(limit);
  }

  function getPublicConfig() {
    return {
      realWageringEnabled: config.realWageringEnabled,
      bclbLicenseNumber: config.bclbLicenseNumber,
      operatorName: config.operatorName,
      limits: { ...config.limits },
      taxes: { ...config.taxes }
    };
  }

  return {
    config,
    getPublicConfig,
    getCredits,
    validateStake,
    calculateBetQuote: (args) => calculateRealBetQuote({ ...args, config }),
    debitStake,
    creditFunds,
    getRecentLedger
  };
}

module.exports = {
  getPlatformConfig,
  calculateRealBetQuote,
  initRealWalletSchema,
  createRealWallet
};
