"use strict";

(() => {
  const $ = id => document.getElementById(id);
  const fmt = n => `KSh ${Number(n || 0).toLocaleString("en-KE")}`;
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const state = {
    user: null,
    overview: null,
    hideBalance: false,
    txFilter: "all",
    billers: [],
    telcos: []
  };

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      ...opts,
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
      credentials: "same-origin"
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Request failed.");
    return data;
  }

  function showSection(name) {
    document.querySelectorAll(".app-section").forEach(el => el.classList.toggle("hidden", el.id !== `sec-${name}`));
    document.querySelectorAll(".side-link, .mob-tab").forEach(btn => btn.classList.toggle("active", btn.dataset.section === name));
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function renderBalance() {
    if (!state.user) return;
    $("balance-amount").textContent = state.hideBalance ? "KSh ••••••" : fmt(state.user.balanceKes);
    $("toggle-balance").textContent = state.hideBalance ? "Show" : "Hide";
    $("wallet-tag-pill").textContent = `@${state.user.nexerTag}`;
    $("wallet-acct-num").textContent = `ACCT ${state.user.walletNumber}`;
    $("sidebar-name").textContent = state.user.name;
    $("sidebar-tag").textContent = `@${state.user.nexerTag}`;
  }

  function renderTransactions(list) {
    const box = $("tx-list");
    if (!list.length) {
      box.innerHTML = '<div class="empty-state">No transactions in this filter yet. Top up your wallet or share a payment link to get started.</div>';
      return;
    }
    box.replaceChildren();
    for (const tx of list) {
      const row = document.createElement("div");
      row.className = "tx-row";
      const isCredit = tx.direction === "credit";
      const sign = isCredit ? "+" : "-";
      row.innerHTML = `
        <div class="tx-left">
          <strong>${esc(tx.description)}</strong>
          <small>${esc(tx.channel)} · ${esc(tx.counterparty)} · ${new Date(tx.createdAt).toLocaleString()}</small>
        </div>
        <div class="tx-right">
          <strong class="${isCredit ? "text-mint" : ""}">${sign}${fmt(tx.amountKes)}</strong>
          <small>${tx.feeKes > 0 ? `Fee ${fmt(tx.feeKes)} · ` : ""}${esc(tx.reference)}</small>
        </div>
      `;
      row.addEventListener("click", () => openReceiptModal(tx));
      box.appendChild(row);
    }
  }

  function openReceiptModal(tx) {
    const rows = [
      ["Reference", tx.reference],
      ["Status", tx.status.toUpperCase()],
      ["Type", tx.type.replace("_", " ").toUpperCase()],
      ["Channel", tx.channel],
      ["Counterparty", tx.counterparty],
      ["Amount", fmt(tx.amountKes)],
      ["Fee", fmt(tx.feeKes)],
      ["Balance After", fmt(tx.balanceAfter)],
      ["Date", new Date(tx.createdAt).toLocaleString()]
    ];
    if (tx.metadata?.token) {
      rows.splice(5, 0, ["KPLC Token", tx.metadata.token], ["Units", `${tx.metadata.units} kWh`]);
    }
    $("receipt-body").innerHTML = rows.map(([k, v]) => `<div class="receipt-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("");
    $("receipt-modal").classList.remove("hidden");
  }

  function renderRequests(requests) {
    const incomingPending = (requests?.incoming || []).filter(r => r.status === "pending");
    const badge = $("nav-req-badge");
    badge.textContent = String(incomingPending.length);
    badge.classList.toggle("hidden", incomingPending.length === 0);

    const banner = $("pending-requests-banner");
    const bannerList = $("pending-requests-list");
    banner.classList.toggle("hidden", incomingPending.length === 0);
    bannerList.replaceChildren();
    for (const r of incomingPending) {
      const card = document.createElement("div");
      card.className = "item-card";
      card.innerHTML = `
        <div class="item-top">
          <div>
            <strong>${esc(r.requester_name)} (@${esc(r.requester_tag)}) requested ${fmt(r.amount_kes)}</strong>
            <div class="lookup-note">${esc(r.note || "No note")}</div>
          </div>
          <span class="badge badge-pending">PENDING</span>
        </div>
        <div class="item-actions">
          <button type="button" class="btn btn-primary btn-sm" data-pay-req="${esc(r.id)}">Pay ${fmt(r.amount_kes)}</button>
          <button type="button" class="btn btn-ghost btn-sm" data-decline-req="${esc(r.id)}">Decline</button>
        </div>
      `;
      bannerList.appendChild(card);
    }

    const hist = $("requests-history");
    const all = [
      ...(requests?.incoming || []).map(r => ({ ...r, dir: "From", who: `${r.requester_name} (@${r.requester_tag})` })),
      ...(requests?.outgoing || []).map(r => ({ ...r, dir: "To", who: `${r.payer_name} (@${r.payer_tag})` }))
    ].sort((a, b) => b.created_at - a.created_at).slice(0, 12);

    if (!all.length) {
      hist.innerHTML = '<div class="empty-state">No money requests yet.</div>';
      return;
    }
    hist.replaceChildren();
    for (const r of all) {
      const el = document.createElement("div");
      el.className = "item-card";
      el.innerHTML = `
        <div class="item-top">
          <div>
            <strong>${r.dir} ${esc(r.who)} · ${fmt(r.amount_kes)}</strong>
            <div class="lookup-note">${esc(r.note || "No note")} · ${new Date(r.created_at).toLocaleDateString()}</div>
          </div>
          <span class="badge ${r.status === "paid" ? "badge-active" : r.status === "pending" ? "badge-pending" : "badge-paused"}">${esc(r.status)}</span>
        </div>
      `;
      hist.appendChild(el);
    }
  }

  function renderLinks(links) {
    const totalCollected = links.reduce((sum, l) => sum + (l.totalCollectedKes || 0), 0);
    $("stat-links").textContent = fmt(totalCollected);

    const box = $("links-list");
    if (!links.length) {
      box.innerHTML = '<div class="empty-state">No payment links yet. Create one to accept M-Pesa, Card, Airtel Money, or Nexer Wallet payments.</div>';
      return;
    }
    box.replaceChildren();
    for (const link of links) {
      const checkoutUrl = `${window.location.origin}/pay/${link.slug}`;
      const waText = encodeURIComponent(`Pay "${link.title}"${link.allowCustomAmount ? "" : ` (${fmt(link.amountKes)})`} via M-Pesa, Card, or Airtel Money on Nexer Pay: ${checkoutUrl}`);
      const card = document.createElement("div");
      card.className = "item-card";
      card.innerHTML = `
        <div class="item-top">
          <div>
            <strong>${esc(link.title)}</strong>
            <div class="lookup-note">${link.allowCustomAmount ? "Customer chooses amount" : fmt(link.amountKes)} · ${link.paymentsCount} payments · Collected ${fmt(link.totalCollectedKes)}</div>
          </div>
          <span class="badge ${link.active ? "badge-active" : "badge-paused"}">${link.active ? "ACTIVE" : "PAUSED"}</span>
        </div>
        <div class="lookup-note">${esc(checkoutUrl)}</div>
        <div class="item-actions">
          <a class="btn btn-primary btn-sm" href="/pay/${encodeURIComponent(link.slug)}" target="_blank" rel="noopener">Open Checkout ↗</a>
          <button type="button" class="btn btn-secondary btn-sm" data-copy-url="${esc(checkoutUrl)}">Copy Link</button>
          <a class="btn btn-whatsapp btn-sm" href="https://wa.me/?text=${waText}" target="_blank" rel="noopener">WhatsApp</a>
          <button type="button" class="btn btn-ghost btn-sm" data-toggle-link="${esc(link.id)}">${link.active ? "Pause" : "Activate"}</button>
        </div>
      `;
      box.appendChild(card);
    }
  }

  async function refreshOverview() {
    const data = await api("/api/wallet/overview");
    state.user = data.user;
    state.overview = data;
    $("auth-screen").classList.add("hidden");
    $("app-shell").classList.remove("hidden");
    const mpesa = data.mpesa || {};
    $("env-badge").textContent = mpesa.nexusPayEnabled
      ? (mpesa.environment === "live" ? "NEXUS PAY LIVE" : "NEXUS PAY TEST")
      : (data.sandbox ? "SANDBOX WALLET" : "WALLET");
    const mpesaHint = $("mpesa-mode-hint");
    if (mpesaHint) {
      mpesaHint.textContent = mpesa.nexusPayEnabled
        ? `Makamesco Nexus Pay M-Pesa STK Push active (${mpesa.environment.toUpperCase()}).`
        : "Local sandbox mode active. Add NEXUSPAY_SECRET_KEY in nexer-pay/.env to send real M-Pesa PIN prompts.";
    }
    renderBalance();
    $("stat-in").textContent = fmt(data.stats.moneyIn);
    $("stat-out").textContent = fmt(data.stats.moneyOut);
    renderRequests(data.requests);
    renderLinks(data.links);
    if (state.txFilter === "all") renderTransactions(data.transactions);
    else await loadFilteredTx(state.txFilter);
    if (!$("airtime-phone").value) $("airtime-phone").value = data.user.phone;
    if (!$("withdraw-dest").value) $("withdraw-dest").value = data.user.phone;
    if ($("topup-phone") && !$("topup-phone").value) $("topup-phone").value = data.user.phone;
  }

  async function loadFilteredTx(filter) {
    state.txFilter = filter;
    const data = await api(`/api/wallet/transactions?filter=${encodeURIComponent(filter)}`);
    renderTransactions(data.transactions);
  }

  async function loadCatalog() {
    const data = await api("/api/services/catalog");
    state.billers = data.billers;
    state.telcos = data.telcos;
    const bSel = $("bill-biller");
    bSel.innerHTML = state.billers.map(b => `<option value="${esc(b.key)}">${esc(b.name)} (${esc(b.category)})</option>`).join("");
    const tSel = $("airtime-telco");
    tSel.innerHTML = state.telcos.map(t => `<option value="${esc(t.key)}">${esc(t.name)}</option>`).join("");
    updateBillerFields();
  }

  function updateBillerFields() {
    const selected = state.billers.find(b => b.key === $("bill-biller").value);
    if (!selected) return;
    $("bill-account-label").textContent = selected.accountLabel.toUpperCase();
    $("custom-paybill-field").classList.toggle("hidden", selected.key !== "custom_paybill");
  }

  function updateWithdrawFee() {
    const amt = Number($("withdraw-amount").value) || 0;
    const fee = amt <= 500 ? 15 : amt <= 2500 ? 28 : amt <= 10000 ? 55 : 105;
    $("withdraw-fee-hint").textContent = `Estimated fee: ${fmt(fee)} · Total debit: ${fmt(amt + fee)}`;
  }

  // Event listeners
  document.addEventListener("click", async e => {
    const authTab = e.target.closest("[data-auth-tab]");
    if (authTab) {
      const isLogin = authTab.dataset.authTab === "login";
      $("tab-login").classList.toggle("active", isLogin);
      $("tab-register").classList.toggle("active", !isLogin);
      $("login-form").classList.toggle("hidden", !isLogin);
      $("register-form").classList.toggle("hidden", isLogin);
      return;
    }

    const secBtn = e.target.closest("[data-section]");
    if (secBtn) {
      showSection(secBtn.dataset.section);
      return;
    }

    const filterBtn = e.target.closest("[data-tx-filter]");
    if (filterBtn) {
      document.querySelectorAll("[data-tx-filter]").forEach(b => b.classList.toggle("active", b === filterBtn));
      await loadFilteredTx(filterBtn.dataset.txFilter);
      return;
    }

    const chip = e.target.closest("[data-fill-input]");
    if (chip) {
      const input = $(chip.dataset.fillInput);
      if (input) input.value = chip.dataset.val;
      return;
    }

    const copyBtn = e.target.closest("[data-copy-url]");
    if (copyBtn) {
      await navigator.clipboard?.writeText(copyBtn.dataset.copyUrl).catch(() => {});
      copyBtn.textContent = "Copied!";
      setTimeout(() => { copyBtn.textContent = "Copy Link"; }, 1400);
      return;
    }

    const toggleBtn = e.target.closest("[data-toggle-link]");
    if (toggleBtn) {
      await api(`/api/links/${encodeURIComponent(toggleBtn.dataset.toggleLink)}/toggle`, { method: "PATCH", body: "{}" });
      await refreshOverview();
      return;
    }

    const payReqBtn = e.target.closest("[data-pay-req]");
    if (payReqBtn) {
      const pin = window.prompt("Enter your 4-digit Nexer Wallet PIN to pay this request:");
      if (!pin) return;
      try {
        await api(`/api/wallet/requests/${encodeURIComponent(payReqBtn.dataset.payReq)}/pay`, {
          method: "POST",
          body: JSON.stringify({ pin })
        });
        await refreshOverview();
      } catch (err) {
        window.alert(err.message);
      }
      return;
    }

    const decReqBtn = e.target.closest("[data-decline-req]");
    if (decReqBtn) {
      await api(`/api/wallet/requests/${encodeURIComponent(decReqBtn.dataset.declineReq)}/decline`, { method: "POST", body: "{}" });
      await refreshOverview();
    }
  });

  $("login-form").addEventListener("submit", async e => {
    e.preventDefault();
    $("login-error").textContent = "";
    try {
      await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ identifier: $("login-identifier").value, password: $("login-password").value })
      });
      $("login-form").reset();
      await refreshOverview();
    } catch (err) {
      $("login-error").textContent = err.message;
    }
  });

  $("register-form").addEventListener("submit", async e => {
    e.preventDefault();
    $("register-error").textContent = "";
    try {
      await api("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({
          name: $("reg-name").value,
          phone: $("reg-phone").value,
          nexerTag: $("reg-tag").value,
          email: $("reg-email").value,
          password: $("reg-password").value,
          pin: $("reg-pin").value
        })
      });
      $("register-form").reset();
      await refreshOverview();
    } catch (err) {
      $("register-error").textContent = err.message;
    }
  });

  async function doLogout() {
    await api("/api/auth/logout", { method: "POST", body: "{}" }).catch(() => {});
    state.user = null;
    $("app-shell").classList.add("hidden");
    $("auth-screen").classList.remove("hidden");
  }
  $("logout-btn").addEventListener("click", doLogout);
  $("mobile-logout-btn").addEventListener("click", doLogout);

  $("toggle-balance").addEventListener("click", () => {
    state.hideBalance = !state.hideBalance;
    renderBalance();
  });

  let lookupTimer = null;
  $("send-recipient").addEventListener("input", e => {
    clearTimeout(lookupTimer);
    const val = e.target.value.trim();
    const out = $("send-lookup-result");
    if (val.length < 3) { out.textContent = ""; out.className = "lookup-note"; return; }
    lookupTimer = setTimeout(async () => {
      try {
        const res = await api(`/api/wallet/lookup?q=${encodeURIComponent(val)}`);
        if (res.found) {
          out.textContent = `Verified: ${res.recipient.name} (@${res.recipient.nexerTag})`;
          out.className = "lookup-note ok";
        } else {
          out.textContent = "No matching Nexer Pay user found yet.";
          out.className = "lookup-note";
        }
      } catch {}
    }, 250);
  });

  $("send-form").addEventListener("submit", async e => {
    e.preventDefault();
    const notice = $("send-notice");
    notice.textContent = "";
    notice.className = "notice";
    try {
      const res = await api("/api/wallet/send", {
        method: "POST",
        body: JSON.stringify({
          recipientIdentifier: $("send-recipient").value,
          amount: Number($("send-amount").value),
          note: $("send-note").value,
          pin: $("send-pin").value
        })
      });
      $("send-pin").value = "";
      notice.textContent = `Sent ${fmt(res.transaction.amountKes)} · Ref ${res.transaction.reference}`;
      await refreshOverview();
    } catch (err) {
      notice.textContent = err.message;
      notice.className = "notice error";
    }
  });

  $("request-form").addEventListener("submit", async e => {
    e.preventDefault();
    const notice = $("req-notice");
    notice.textContent = "";
    notice.className = "notice";
    try {
      const res = await api("/api/wallet/requests", {
        method: "POST",
        body: JSON.stringify({
          payerIdentifier: $("req-payer").value,
          amount: Number($("req-amount").value),
          note: $("req-note").value
        })
      });
      $("request-form").reset();
      notice.textContent = `Request ${res.requestId} sent!`;
      await refreshOverview();
    } catch (err) {
      notice.textContent = err.message;
      notice.className = "notice error";
    }
  });

  let topupPollTimer = null;
  function pollTopupStatus(paymentId, attempt = 0) {
    clearTimeout(topupPollTimer);
    if (attempt > 25) {
      $("topup-notice").textContent = "Still waiting for M-Pesa confirmation. Check Recent Activity shortly.";
      return;
    }
    topupPollTimer = setTimeout(async () => {
      try {
        const res = await api(`/api/mpesa/status/${encodeURIComponent(paymentId)}`);
        const p = res.payment;
        if (p.status === "completed") {
          $("topup-notice").className = "notice";
          $("topup-notice").textContent = `M-Pesa confirmed (${fmt(p.amountKes)}) · Receipt ${p.mpesaReceipt || p.txReference}`;
          await refreshOverview();
        } else if (p.status === "failed") {
          $("topup-notice").className = "notice error";
          $("topup-notice").textContent = p.message || "M-Pesa payment was cancelled or failed.";
        } else {
          $("topup-notice").textContent = p.message || "Waiting for M-Pesa PIN confirmation on your phone…";
          pollTopupStatus(paymentId, attempt + 1);
        }
      } catch {
        pollTopupStatus(paymentId, attempt + 1);
      }
    }, 4000);
  }

  $("topup-channel").addEventListener("change", () => {
    $("topup-phone-field")?.classList.toggle("hidden", $("topup-channel").value === "card");
  });

  $("topup-form").addEventListener("submit", async e => {
    e.preventDefault();
    const notice = $("topup-notice");
    notice.textContent = "";
    notice.className = "notice";
    try {
      const res = await api("/api/wallet/topup", {
        method: "POST",
        body: JSON.stringify({
          channel: $("topup-channel").value,
          phone: $("topup-phone")?.value || "",
          amount: Number($("topup-amount").value)
        })
      });
      if (res.pending && res.paymentId) {
        notice.textContent = res.message || "M-Pesa PIN prompt sent to your phone. Waiting for confirmation…";
        pollTopupStatus(res.paymentId, 0);
      } else {
        notice.textContent = `Credited ${fmt(res.transaction.amountKes)} · Ref ${res.transaction.reference}`;
        await refreshOverview();
      }
    } catch (err) {
      notice.textContent = err.message;
      notice.className = "notice error";
    }
  });

  $("withdraw-amount").addEventListener("input", updateWithdrawFee);
  $("withdraw-form").addEventListener("submit", async e => {
    e.preventDefault();
    const notice = $("withdraw-notice");
    notice.textContent = "";
    notice.className = "notice";
    try {
      const res = await api("/api/wallet/withdraw", {
        method: "POST",
        body: JSON.stringify({
          channel: $("withdraw-channel").value,
          destination: $("withdraw-dest").value,
          amount: Number($("withdraw-amount").value),
          pin: $("withdraw-pin").value
        })
      });
      $("withdraw-pin").value = "";
      notice.textContent = `Withdrew ${fmt(res.transaction.amountKes)} · Ref ${res.transaction.reference}`;
      await refreshOverview();
    } catch (err) {
      notice.textContent = err.message;
      notice.className = "notice error";
    }
  });

  $("bill-biller").addEventListener("change", updateBillerFields);
  $("bill-form").addEventListener("submit", async e => {
    e.preventDefault();
    const notice = $("bill-notice");
    const tokenBox = $("kplc-token-box");
    notice.textContent = "";
    notice.className = "notice";
    tokenBox.classList.add("hidden");
    try {
      const res = await api("/api/services/pay-bill", {
        method: "POST",
        body: JSON.stringify({
          billerKey: $("bill-biller").value,
          customPaybill: $("bill-custom-paybill").value,
          accountNumber: $("bill-account").value,
          amount: Number($("bill-amount").value),
          pin: $("bill-pin").value
        })
      });
      $("bill-pin").value = "";
      notice.textContent = `Bill paid (${fmt(res.transaction.amountKes)}) · Ref ${res.transaction.reference}`;
      if (res.token) {
        tokenBox.textContent = `KPLC TOKEN: ${res.token} (${res.units} kWh)`;
        tokenBox.classList.remove("hidden");
      }
      await refreshOverview();
    } catch (err) {
      notice.textContent = err.message;
      notice.className = "notice error";
    }
  });

  $("airtime-form").addEventListener("submit", async e => {
    e.preventDefault();
    const notice = $("airtime-notice");
    notice.textContent = "";
    notice.className = "notice";
    try {
      const res = await api("/api/services/buy-airtime", {
        method: "POST",
        body: JSON.stringify({
          telcoKey: $("airtime-telco").value,
          phone: $("airtime-phone").value,
          amount: Number($("airtime-amount").value),
          pin: $("airtime-pin").value
        })
      });
      $("airtime-pin").value = "";
      notice.textContent = `Airtime sent (${fmt(res.transaction.amountKes)}) · Ref ${res.transaction.reference}`;
      await refreshOverview();
    } catch (err) {
      notice.textContent = err.message;
      notice.className = "notice error";
    }
  });

  $("link-custom-amount").addEventListener("change", e => {
    $("link-amount-field").classList.toggle("hidden", e.target.checked);
  });

  $("link-form").addEventListener("submit", async e => {
    e.preventDefault();
    const notice = $("link-notice");
    notice.textContent = "";
    notice.className = "notice";
    const methods = Array.from(document.querySelectorAll('input[name="link-method"]:checked')).map(el => el.value);
    try {
      const allowCustomAmount = $("link-custom-amount").checked;
      const res = await api("/api/links", {
        method: "POST",
        body: JSON.stringify({
          title: $("link-title").value,
          description: $("link-desc").value,
          allowCustomAmount,
          amount: allowCustomAmount ? null : Number($("link-amount").value),
          methods
        })
      });
      $("link-form").reset();
      $("link-amount-field").classList.remove("hidden");
      notice.textContent = `Payment link ready: /pay/${res.link.slug}`;
      await refreshOverview();
    } catch (err) {
      notice.textContent = err.message;
      notice.className = "notice error";
    }
  });

  $("print-receipt-btn")?.addEventListener("click", () => window.print());
  $("close-receipt").addEventListener("click", () => $("receipt-modal").classList.add("hidden"));
  $("receipt-modal").addEventListener("click", e => {
    if (e.target === $("receipt-modal")) $("receipt-modal").classList.add("hidden");
  });

  // Boot
  (async () => {
    await loadCatalog().catch(() => {});
    updateWithdrawFee();
    try {
      await refreshOverview();
    } catch {
      $("auth-screen").classList.remove("hidden");
      $("app-shell").classList.add("hidden");
    }
  })();
})();
