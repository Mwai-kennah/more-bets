"use strict";

(() => {
  const $ = id => document.getElementById(id);
  const fmt = n => `KSh ${Number(n || 0).toLocaleString("en-KE")}`;
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const slug = decodeURIComponent(window.location.pathname.replace(/^\/pay\//, "").replace(/\/+$/, ""));
  const METHOD_LABELS = {
    mpesa: "M-Pesa STK Push",
    card: "Visa / Mastercard",
    airtel: "Airtel Money",
    nexer_wallet: "Nexer Wallet"
  };

  let linkData = null;
  let viewer = null;
  let selectedMethod = "mpesa";

  function updateMethodFields() {
    document.querySelectorAll(".method-tab").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.method === selectedMethod);
    });
    const isMobile = selectedMethod === "mpesa" || selectedMethod === "airtel";
    $("co-mobile-fields").classList.toggle("hidden", !isMobile);
    $("co-card-fields").classList.toggle("hidden", selectedMethod !== "card");
    $("co-wallet-fields").classList.toggle("hidden", selectedMethod !== "nexer_wallet");

    if (selectedMethod === "mpesa") $("co-phone-label").textContent = "M-PESA PHONE NUMBER";
    if (selectedMethod === "airtel") $("co-phone-label").textContent = "AIRTEL MONEY NUMBER";

    if (selectedMethod === "nexer_wallet") {
      if (viewer) {
        $("co-wallet-status").textContent = `Signed in as ${viewer.name} (@${viewer.nexerTag}) · Available balance: ${fmt(viewer.balanceKes)}`;
        $("co-wallet-status").className = "lookup-note ok";
        $("co-wallet-pin-wrap").classList.remove("hidden");
      } else {
        $("co-wallet-status").innerHTML = 'Sign in to <a href="/" style="color:var(--mint);text-decoration:underline">Nexer Pay</a> first to pay from your wallet balance.';
        $("co-wallet-status").className = "lookup-note";
        $("co-wallet-pin-wrap").classList.add("hidden");
      }
    }
    updateAmountDisplay();
  }

  function updateAmountDisplay() {
    if (!linkData) return;
    const amt = linkData.allowCustomAmount
      ? Number($("co-custom-amount").value || 0)
      : linkData.amountKes;
    $("co-amount-display").textContent = amt > 0 ? fmt(amt) : "Enter amount";
    $("co-submit").textContent = amt > 0 ? `Pay ${fmt(amt)} via ${METHOD_LABELS[selectedMethod]}` : "Pay Now";
  }

  async function init() {
    try {
      const res = await fetch(`/api/checkout/${encodeURIComponent(slug)}`, { credentials: "same-origin" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Payment link not found.");

      linkData = data.link;
      viewer = data.viewer;
      $("checkout-loading").classList.add("hidden");

      if (!linkData.active) {
        $("checkout-error-msg").textContent = "This payment link is currently paused by the merchant.";
        $("checkout-error-card").classList.remove("hidden");
        return;
      }

      $("checkout-shell").classList.remove("hidden");
      const mpesa = linkData.mpesa || {};
      $("co-env").textContent = mpesa.nexusPayEnabled
        ? (mpesa.environment === "live" ? "LIVE M-PESA · NEXUS PAY" : "TEST M-PESA · NEXUS PAY")
        : (linkData.sandbox ? "SANDBOX HOSTED CHECKOUT" : "HOSTED CHECKOUT");
      $("co-merchant-name").textContent = linkData.merchantName;
      $("co-merchant-tag").textContent = `@${linkData.merchantTag} · ${linkData.merchantWallet}`;
      $("co-title").textContent = linkData.title;
      $("co-desc").textContent = linkData.description || "Secure instant checkout powered by Nexer Pay.";

      if (linkData.allowCustomAmount) {
        $("co-custom-amount-field").classList.remove("hidden");
        $("co-custom-amount").required = true;
      }
      if (viewer) {
        $("co-payer-name").value = viewer.name;
        $("co-phone").value = viewer.phone;
      }
      if (linkData.prefill) {
        if (linkData.prefill.payerName && !$("co-payer-name").value) {
          $("co-payer-name").value = linkData.prefill.payerName;
        }
        if (linkData.prefill.payerPhone && !$("co-phone").value) {
          $("co-phone").value = linkData.prefill.payerPhone;
        }
      }

      const tabs = $("co-method-tabs");
      tabs.replaceChildren();
      const methods = linkData.methods.length ? linkData.methods : ["mpesa"];
      selectedMethod = methods[0];
      for (const m of methods) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "method-tab";
        btn.dataset.method = m;
        btn.textContent = METHOD_LABELS[m] || m;
        btn.addEventListener("click", () => {
          selectedMethod = m;
          $("co-notice").textContent = "";
          updateMethodFields();
        });
        tabs.appendChild(btn);
      }

      updateMethodFields();
    } catch (err) {
      $("checkout-loading").classList.add("hidden");
      $("checkout-error-msg").textContent = err.message;
      $("checkout-error-card").classList.remove("hidden");
    }
  }

  $("co-custom-amount").addEventListener("input", updateAmountDisplay);

  let pollTimer = null;

  function showReceipt(r) {
    clearTimeout(pollTimer);
    $("co-form-card").classList.add("hidden");
    $("co-pending-card").classList.add("hidden");
    $("co-success-card").classList.remove("hidden");
    const rows = [
      ["Receipt Ref", r.reference],
      ...(r.mpesaReceipt ? [["M-Pesa Receipt", r.mpesaReceipt]] : []),
      ["Status", r.status.toUpperCase()],
      ["Paid To", `${r.merchantName} (@${r.merchantTag})`],
      ["For", r.title],
      ["Method", r.method],
      ["Payer", `${r.payerName} (${r.payerContact})`],
      ["Amount Paid", fmt(r.amountKes)],
      ["Date", new Date(r.createdAt).toLocaleString()]
    ];
    $("co-receipt-rows").innerHTML = rows.map(([k, v]) => `<div class="receipt-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("");
    const returnUrl = r.returnUrl || linkData?.returnUrl;
    const returnBtn = $("co-return-btn");
    if (returnBtn && returnUrl) {
      returnBtn.href = returnUrl;
      returnBtn.classList.remove("hidden");
    }
    if (linkData?.singleUse) {
      $("co-pay-again")?.classList.add("hidden");
    }
  }

  function pollCheckoutMpesa(paymentId, attempt = 0) {
    clearTimeout(pollTimer);
    if (attempt > 25) {
      $("co-pending-msg").textContent = "Still waiting for M-Pesa confirmation. If you already entered your PIN, your receipt will arrive shortly.";
      return;
    }
    pollTimer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/mpesa/status/${encodeURIComponent(paymentId)}`, { credentials: "same-origin" });
        const data = await res.json();
        const p = data.payment;
        if (!p) throw new Error("Missing payment status.");
        if (p.status === "completed" && p.receipt) {
          showReceipt(p.receipt);
        } else if (p.status === "failed") {
          $("co-pending-card").classList.add("hidden");
          $("co-form-card").classList.remove("hidden");
          $("co-submit").disabled = false;
          $("co-notice").textContent = p.message || "M-Pesa payment was cancelled or failed.";
        } else {
          if (p.message) $("co-pending-msg").textContent = p.message;
          pollCheckoutMpesa(paymentId, attempt + 1);
        }
      } catch {
        pollCheckoutMpesa(paymentId, attempt + 1);
      }
    }, 4000);
  }

  $("co-cancel-wait").addEventListener("click", () => {
    clearTimeout(pollTimer);
    $("co-pending-card").classList.add("hidden");
    $("co-form-card").classList.remove("hidden");
    $("co-submit").disabled = false;
  });

  $("co-form").addEventListener("submit", async e => {
    e.preventDefault();
    const notice = $("co-notice");
    notice.textContent = "";
    const btn = $("co-submit");
    btn.disabled = true;

    const payload = {
      method: selectedMethod,
      payerName: $("co-payer-name").value,
      amount: linkData.allowCustomAmount ? Number($("co-custom-amount").value) : linkData.amountKes
    };
    if (selectedMethod === "mpesa" || selectedMethod === "airtel") {
      payload.phone = $("co-phone").value;
    } else if (selectedMethod === "card") {
      payload.cardNumber = $("co-card-number").value;
      payload.expiry = $("co-card-expiry").value;
      payload.cvc = $("co-card-cvc").value;
    } else if (selectedMethod === "nexer_wallet") {
      payload.pin = $("co-wallet-pin").value;
    }

    try {
      const res = await fetch(`/api/checkout/${encodeURIComponent(slug)}/pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Payment failed.");

      if (data.pending && data.paymentId) {
        $("co-form-card").classList.add("hidden");
        $("co-pending-card").classList.remove("hidden");
        $("co-pending-msg").textContent = data.message || "M-Pesa PIN prompt sent to your phone. Waiting for confirmation…";
        pollCheckoutMpesa(data.paymentId, 0);
      } else {
        showReceipt(data.receipt);
      }
    } catch (err) {
      notice.textContent = err.message;
      btn.disabled = false;
    }
  });

  $("co-print-receipt")?.addEventListener("click", () => window.print());

  $("co-pay-again").addEventListener("click", () => {
    $("co-success-card").classList.add("hidden");
    $("co-form-card").classList.remove("hidden");
    $("co-submit").disabled = false;
    $("co-notice").textContent = "";
    updateAmountDisplay();
  });

  init();
})();
