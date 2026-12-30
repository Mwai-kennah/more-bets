const $ = id => document.getElementById(id);
let mode="login", currentUser=null, currentView="sports";
let platformConfig={realWageringEnabled:false,bclbLicenseNumber:"",operatorName:"MORE BETS",limits:{minStakeKes:10,maxStakeKes:100000,maxPayoutKes:500000},taxes:{exciseDutyPercent:12.5,withholdingTaxPercent:20}};
const authListeners=new Set(), viewListeners=new Set(), configListeners=new Set();
const fmt=n=>Number(n).toLocaleString("en-KE",{minimumFractionDigits:2,maximumFractionDigits:2});
async function api(url,options={}) {
  const response=await fetch(url,{...options,headers:{"Content-Type":"application/json",...(options.headers||{})},credentials:"same-origin"});
  const data=await response.json().catch(()=>({}));
  if(!response.ok) throw new Error(data.error||"Something went wrong.");
  return data;
}
function switchView(nextView, { updateHash = true } = {}) {
  const valid=["sports","live","jackpot","games","aviator","my-bets","wallet","support"];
  const target=valid.includes(nextView)?nextView:"sports";
  currentView=target;
  const domTarget=target==="live"?"sports":target;
  document.querySelectorAll(".app-view").forEach(el=>{
    el.classList.toggle("hidden",el.id!==`view-${domTarget}`);
  });
  document.querySelectorAll("[data-view]").forEach(btn=>{
    if(btn.classList.contains("nav-tab")||btn.classList.contains("mobile-nav-tab")){
      btn.classList.toggle("active",btn.dataset.view===target);
    }
  });
  if(updateHash && window.location.hash!==`#${target}`){
    history.replaceState(null,"",`#${target}`);
  }
  window.scrollTo({top:0,behavior:"instant"});
  if(target==="wallet" && currentUser) loadDeposits();
  if(target==="support") loadSupportView();
  viewListeners.forEach(fn=>{try{fn(target);}catch{}});
}
document.addEventListener("click",e=>{
  const trigger=e.target.closest("[data-view],[data-view-link]");
  if(!trigger)return;
  const view=trigger.dataset.view||trigger.dataset.viewLink;
  if(!view)return;
  if(trigger.tagName==="A")e.preventDefault();
  switchView(view);
});
function syncWalletDisplays(credits, demoPts){
  const formatted=fmt(credits);
  $("credits").textContent=formatted;
  $("wallet-balance").textContent=formatted;
  const aviatorBal=$("aviator-wallet-balance");
  if(aviatorBal)aviatorBal.textContent=formatted;
  if(demoPts!==undefined && demoPts!==null){
    const dpEl=$("demo-pts-val");
    if(dpEl)dpEl.textContent=Number(demoPts).toLocaleString("en-KE");
  }
}
function notifyAuth(){authListeners.forEach(fn=>{try{fn(currentUser);}catch{}});}
function syncAviatorLaunchButton(){
  const btn=$("launch");
  if(!btn)return;
  if(!currentUser){btn.disabled=true;btn.textContent="Sign in to fly";return;}
  if(!platformConfig.realWageringEnabled){
    btn.disabled=true;btn.textContent="Wagering setup pending";
    return;
  }
  btn.disabled=false;
  btn.textContent=activeRound?"Cash Out Now":"Place Bet & Fly ↗";
}
function applyPlatformConfig(cfg){
  platformConfig=cfg||platformConfig;
  const isReal=Boolean(platformConfig.realWageringEnabled);
  const footer=$("footer-compliance-text");
  if(footer){
    footer.textContent=isReal
      ? `${platformConfig.operatorName} is licensed and regulated by the Betting Control and Licensing Board of Kenya (BCLB) under License No. ${platformConfig.bclbLicenseNumber}. 18+ Bet Responsibly.`
      : "18+ Play Responsibly. Practice Demo PTS mode is active until REAL_WAGERING_ENABLED=true and BCLB_LICENSE_NUMBER are set in .env.";
  }
  const wp=$("wallet-mode-pill");
  if(wp){
    wp.textContent=isReal
      ? `LIVE KSh · BCLB ${platformConfig.bclbLicenseNumber}`
      : "REAL WAGERING: LOCKED";
    if(isReal){
      wp.style.borderColor="rgba(107,183,43,.6)";
      wp.style.background="rgba(107,183,43,.16)";
      wp.style.color="#8cf055";
    }
  }
  if(currentUser){
    $("demo-pts-pill")?.classList.toggle("hidden",isReal);
  }
  const slipPill=$("slip-mode-pill");
  if(slipPill){
    slipPill.textContent=isReal?"REAL KSh · OFFICIAL SETTLEMENT":"Demo PTS · Real KSh 🔒";
  }
  const gamesSub=$("games-subtitle");
  if(gamesSub){
    gamesSub.textContent=isReal
      ?"Tap any game below to play instantly in KSh from your wallet balance."
      :"Tap any game below to play immediately using your free Demo PTS.";
  }
  const gmStakeLabel=$("gm-stake-label");
  if(gmStakeLabel)gmStakeLabel.textContent=isReal?"BET AMOUNT (KSh)":"BET AMOUNT (PTS)";
  const gmStakeUnit=$("gm-stake-unit");
  if(gmStakeUnit)gmStakeUnit.textContent=isReal?"KSh":"PTS";
  const avMode=$("aviator-mode-label");
  if(avMode)avMode.textContent=isReal?"LIVE KSh":"PRE-LAUNCH";
  const myBetsSub=$("mybets-subtitle");
  if(myBetsSub){
    myBetsSub.textContent=isReal
      ?"View your open and settled tickets. Real KSh bets settle automatically from official full-time results."
      :"View your open and settled bets. Tap Simulate Result or Cash Out on any open demo ticket.";
  }
  const netLbl=$("sb-stat-net-label");
  if(netLbl)netLbl.textContent=isReal?"NET (KSh)":"NET (PTS)";
  const walletSub=$("wallet-subtitle");
  if(walletSub){
    walletSub.textContent=isReal
      ?"Deposit instantly via M-Pesa. All sports bets, Jackpots, Aviator & Games settle in Kenyan Shillings (KSh)."
      :"Deposit real KSh via M-Pesa anytime. Demo PTS practice bets stay separate until Real KSh mode is turned on.";
  }
  syncAviatorLaunchButton();
  configListeners.forEach(fn=>{try{fn(platformConfig);}catch{}});
}
function setUser(user){
  currentUser=user;
  syncWalletDisplays(user.credits, user.demoPts ?? 10000);
  $("credit-pill").classList.remove("hidden");
  $("demo-pts-pill")?.classList.toggle("hidden",Boolean(platformConfig.realWageringEnabled));
  $("account-btn").textContent=user.role==="admin"?"Admin":"Sign out";$("settings-btn").classList.remove("hidden");
  syncAviatorLaunchButton();
  $("notice").textContent=platformConfig.realWageringEnabled
    ? "Real KSh mode active. Choose your stake and take off."
    : "Deposits are configured separately; real-money wagering remains disabled.";
  loadHistory();
  loadDeposits();
  notifyAuth();
}
function clearUser(){
  currentUser=null;$("settings-btn").classList.add("hidden");$("credit-pill").classList.add("hidden");
  $("demo-pts-pill")?.classList.add("hidden");
  syncWalletDisplays(0, 0);
  $("account-btn").textContent="Sign in";$("launch").disabled=true;
  $("launch").textContent="Sign in to fly";
  $("history-summary").classList.add("hidden");
  $("deposit-submit").disabled=false;
  $("deposit-availability").textContent="Sign in to deposit instantly via M-Pesa.";
  $("deposit-history").replaceChildren();
  $("withdrawal-history").replaceChildren();
  $("refund-history").replaceChildren();
  $("withdrawal-status").textContent="";
  $("withdrawal-availability").textContent="Sign in to request an M-Pesa withdrawal.";
  $("withdrawal-submit").disabled=false;
  if(withdrawalPollTimer)clearTimeout(withdrawalPollTimer);
  $("history").innerHTML='<tr><td colspan="6" class="empty">Sign in to view your flight log.</td></tr>';
  notifyAuth();
}
function showModal(){ $("modal").classList.remove("hidden");$("auth-error").textContent=""; }
function closeModal(){ $("modal").classList.add("hidden"); }
function setMode(next){
  mode=next;
  document.querySelectorAll(".tab").forEach(t=>t.classList.toggle("active",t.dataset.tab===mode));
  $("name-field").classList.toggle("hidden",mode!=="register");
  $("phone-field").classList.toggle("hidden",mode!=="register");
  $("auth-submit").textContent=mode==="login"?"Sign in":"Create account";
  $("password").autocomplete=mode==="login"?"current-password":"new-password";
  $("auth-form").classList.remove("hidden");
  $("auth-tabs").classList.remove("hidden");
  $("recovery-view").classList.add("hidden");
  $("forgot-password").classList.toggle("hidden",mode!=="login");
  $("modal-title").textContent=mode==="login"?"Welcome aboard.":"Create your account.";
}
$("account-btn").addEventListener("click",async()=>{
  if(!currentUser){showModal();return;}
  if(currentUser.role==="admin"){
    $("admin-panel").classList.remove("hidden");
    loadAdmin();
    return;
  }
  await api("/api/auth/logout",{method:"POST"}).catch(()=>{});
  clearUser();
});
$("close-modal").onclick=closeModal;
$("modal").addEventListener("click",e=>{if(e.target===$("modal"))closeModal();});
document.querySelectorAll(".tab").forEach(t=>t.onclick=()=>setMode(t.dataset.tab));
$("auth-form").addEventListener("submit",async e=>{
  e.preventDefault();$("auth-error").textContent="";
  const body={email:$("email").value,password:$("password").value};
  if(mode==="register"){body.name=$("name").value;body.phone=$("phone").value.trim();}
  try{
    const data=await api("/api/auth/"+mode,{method:"POST",body:JSON.stringify(body)});
    setUser(data.user);closeModal();
  }
  catch(err){$("auth-error").textContent=err.message;}
});
$("forgot-password").addEventListener("click",()=>{
  $("auth-form").classList.add("hidden");
  $("auth-tabs").classList.add("hidden");
  $("recovery-view").classList.remove("hidden");
  $("recovery-request-form").classList.remove("hidden");
  $("recovery-reset-form").classList.add("hidden");
  $("recovery-request-notice").textContent="";
  $("recovery-error").textContent="";
  $("modal-title").textContent="Reset your password.";
});
$("recovery-channel").addEventListener("change",()=>{
  const isEmail=$("recovery-channel").value==="email";
  $("recovery-identifier").type=isEmail?"email":"tel";
  $("recovery-identifier").autocomplete=isEmail?"email":"tel";
  $("recovery-identifier").placeholder=isEmail?"you@example.com":"+254712345678";
});
let recoveryChannel="",recoveryIdentifier="";
$("recovery-request-form").addEventListener("submit",async e=>{
  e.preventDefault();
  const channel=$("recovery-channel").value;
  const identifier=$("recovery-identifier").value.trim();
  $("recovery-request-notice").textContent="";
  try{
    const data=await api("/api/auth/forgot-password",{method:"POST",body:JSON.stringify({channel,identifier})});
    recoveryChannel=channel;recoveryIdentifier=identifier;
    $("recovery-request-form").classList.add("hidden");
    $("recovery-reset-form").classList.remove("hidden");
    $("recovery-reset-notice").textContent=data.message;
    $("recovery-error").textContent="";
  }catch(err){$("recovery-request-notice").textContent=err.message;}
});
$("recovery-reset-form").addEventListener("submit",async e=>{
  e.preventDefault();
  $("recovery-error").textContent="";
  if($("recovery-new-password").value!==$("recovery-confirm-password").value){
    $("recovery-error").textContent="New passwords do not match.";
    return;
  }
  try{
    const data=await api("/api/auth/reset-password",{method:"POST",body:JSON.stringify({
      channel:recoveryChannel,identifier:recoveryIdentifier,code:$("recovery-code").value,
      newPassword:$("recovery-new-password").value
    })});
    $("recovery-reset-form").reset();
    $("recovery-identifier").value="";
    $("auth-error").textContent=data.message;
    setMode("login");
  }catch(err){$("recovery-error").textContent=err.message;}
});
$("recovery-back").addEventListener("click",()=>{
  $("recovery-reset-form").classList.add("hidden");
  $("recovery-request-form").classList.remove("hidden");
  $("recovery-request-notice").textContent="";
  $("recovery-error").textContent="";
});
let depositAvailable=false,depositIdempotencyKey="",depositPollTimer=null;
let withdrawalAvailable=false,withdrawalIdempotencyKey="",withdrawalPollTimer=null;
function renderPayments(payments){
  const container=$("deposit-history");
  container.replaceChildren();
  if(!payments.length)return;
  const heading=document.createElement("strong");
  heading.textContent="RECENT DEPOSITS";
  container.appendChild(heading);
  for(const payment of payments){
    const row=document.createElement("div");
    row.className="deposit-row";
    const summary=document.createElement("span");
    summary.textContent=`KSh ${fmt(payment.amount)} · ${payment.status.toUpperCase()}`;
    row.appendChild(summary);
    if(payment.receipt){
      const receipt=document.createElement("small");
      receipt.textContent=`Receipt ${payment.receipt}`;
      row.appendChild(receipt);
    }
    container.appendChild(row);
  }
}
let nexerPayAvailable=false;
let nxpPollTimer=null;

function renderNexerDeposits(deposits){
  const container=$("nxp-deposit-history");
  if(!container)return;
  container.replaceChildren();
  if(!deposits||!deposits.length)return;
  const heading=document.createElement("strong");
  heading.textContent="RECENT NEXER PAY DEPOSITS";
  container.appendChild(heading);
  for(const dep of deposits){
    const row=document.createElement("div");
    row.className="deposit-row";
    const summary=document.createElement("span");
    summary.textContent=`KSh ${fmt(dep.amount)} · ${dep.status.toUpperCase()} (${dep.id})`;
    row.appendChild(summary);
    if(dep.mpesaReceipt||dep.nexerReference){
      const rec=document.createElement("small");
      rec.textContent=`Receipt: ${dep.mpesaReceipt||dep.nexerReference}${dep.method?` via ${dep.method}`:""}`;
      row.appendChild(rec);
    }
    if(dep.status==="pending"){
      const actions=document.createElement("div");
      actions.style.display="flex";
      actions.style.gap="8px";
      actions.style.marginTop="4px";
      if(dep.checkoutUrl){
        const link=document.createElement("a");
        link.href=dep.checkoutUrl;
        link.target="_blank";
        link.rel="noopener noreferrer";
        link.className="text-button";
        link.textContent="Open Checkout ↗";
        actions.appendChild(link);
      }
      const verifyBtn=document.createElement("button");
      verifyBtn.type="button";
      verifyBtn.className="text-button";
      verifyBtn.textContent="Verify Payment";
      verifyBtn.dataset.nxpVerify=dep.id;
      actions.appendChild(verifyBtn);
      row.appendChild(actions);
    }
    container.appendChild(row);
  }
}

async function verifyNexerDeposit(depositId, silent=false){
  if(!currentUser||!depositId)return null;
  try{
    const res=await api(`/api/payments/nexerpay/${encodeURIComponent(depositId)}/verify`,{method:"POST",body:"{}"});
    if(res.credits!==undefined&&res.credits!==null){
      currentUser.credits=res.credits;
      syncWalletDisplays(res.credits,currentUser.demoPts);
    }
    const list=await api("/api/payments/nexerpay");
    renderNexerDeposits(list.deposits);
    if(res.deposit?.status==="succeeded"){
      clearTimeout(nxpPollTimer);
      if($("nxp-deposit-status"))$("nxp-deposit-status").textContent=`Deposit of KSh ${fmt(res.deposit.amount)} confirmed and credited to your wallet!`;
    }else if(!silent&&$("nxp-deposit-status")){
      $("nxp-deposit-status").textContent=`Deposit ${depositId} is currently ${res.deposit?.status||"pending"}. Complete payment on Nexer Pay, then click Verify.`;
    }
    return res.deposit;
  }catch(err){
    if(!silent&&$("nxp-deposit-status"))$("nxp-deposit-status").textContent=err.message;
    return null;
  }
}

function watchNexerDeposit(depositId, attempts=0){
  clearTimeout(nxpPollTimer);
  if(!currentUser||attempts>30)return;
  nxpPollTimer=setTimeout(async()=>{
    const dep=await verifyNexerDeposit(depositId,true);
    if(dep&&dep.status==="pending")watchNexerDeposit(depositId,attempts+1);
  },4000);
}

async function loadDeposits(){
  if(!currentUser)return;
  try{
    const config=await api("/api/payments/config");
    const nxp=config.nexerPay||{};
    nexerPayAvailable=Boolean(nxp.enabled);
    if($("nxp-deposit-amount")){
      $("nxp-deposit-amount").min=String(nxp.minimum||10);
      $("nxp-deposit-amount").max=String(nxp.maximum||500000);
    }
    if($("nxp-deposit-submit"))$("nxp-deposit-submit").disabled=!nexerPayAvailable;
    if($("nxp-availability")){
      $("nxp-availability").textContent=nexerPayAvailable
        ?`Pay via M-Pesa, Card, Airtel Money, or Nexer Wallet. Funds settle to @${nxp.merchantTag||"morebets"} on Nexer Pay and credit your KSh wallet instantly.`
        :"Nexer Pay gateway is not enabled in server configuration.";
    }
    try{
      const nxpList=await api("/api/payments/nexerpay");
      renderNexerDeposits(nxpList.deposits);
    }catch{}

    const returnDepId=new URLSearchParams(window.location.search).get("nxp_deposit");
    if(returnDepId){
      const cleanUrl=new URL(window.location.href);
      cleanUrl.searchParams.delete("nxp_deposit");
      history.replaceState(null,"",cleanUrl.pathname+cleanUrl.hash);
      verifyNexerDeposit(returnDepId,false);
    }

    const amount=$("deposit-amount");
    amount.min=String(config.minimum);amount.max=String(config.maximum);
    if(config.phoneNumber&&$("deposit-phone")&&!$("deposit-phone").value)$("deposit-phone").value=config.phoneNumber;
    if(config.phoneNumber&&$("withdrawal-phone")&&!$("withdrawal-phone").value)$("withdrawal-phone").value=config.phoneNumber;
    depositAvailable=Boolean(config.enabled);
    $("deposit-availability").textContent=!config.enabled
      ?"M-Pesa deposits are currently disabled."
      :`Enter your M-Pesa number and amount (KSh ${config.minimum}–${config.maximum.toLocaleString()}). A PIN prompt will pop up on your phone.`;
    const result=await api("/api/payments");
    renderPayments(result.payments);
    const active=result.payments.some(p=>["initiating","pending","review"].includes(p.status));
    $("deposit-submit").disabled=!depositAvailable||active;
    if(active){
      const payment=result.payments.find(p=>["initiating","pending","review"].includes(p.status));
      $("deposit-status").textContent=payment.message;
      watchPayment(payment.id);
    }
    const withdrawalAmount=$("withdrawal-amount");
    withdrawalAmount.min=String(config.withdrawalMinimum);
    withdrawalAmount.max=String(config.withdrawalMaximum);
    withdrawalAvailable=Boolean(config.withdrawalEnabled);
    $("withdrawal-availability").textContent=!config.withdrawalEnabled
      ?"M-Pesa withdrawals are currently disabled."
      :`Enter your M-Pesa number and amount (KSh ${config.withdrawalMinimum}–${config.withdrawalMaximum.toLocaleString()} per request; KSh ${config.withdrawalDailyMaximum.toLocaleString()} daily cap).`;
    await loadWithdrawals();
    await loadRefunds();
  }catch(err){
    depositAvailable=false;
    $("deposit-submit").disabled=true;
    $("deposit-availability").textContent=err.message;
    withdrawalAvailable=false;
    $("withdrawal-submit").disabled=true;
    $("withdrawal-availability").textContent=err.message;
  }
}
document.querySelectorAll("[data-nxp-amount]").forEach(btn=>{
  btn.addEventListener("click",()=>{
    if($("nxp-deposit-amount"))$("nxp-deposit-amount").value=btn.dataset.nxpAmount;
  });
});
$("nxp-deposit-form")?.addEventListener("submit",async e=>{
  e.preventDefault();
  if(!currentUser||!nexerPayAvailable)return;
  const btn=$("nxp-deposit-submit");
  const statusEl=$("nxp-deposit-status");
  statusEl.textContent="Creating Nexer Pay checkout session…";
  btn.disabled=true;
  try{
    const res=await api("/api/payments/nexerpay/initiate",{
      method:"POST",
      body:JSON.stringify({amount:Number($("nxp-deposit-amount").value)})
    });
    const list=await api("/api/payments/nexerpay");
    renderNexerDeposits(list.deposits);
    statusEl.textContent=`Checkout ready (${res.deposit.id}). Complete payment on Nexer Pay — your balance updates automatically.`;
    const popup=window.open(res.checkoutUrl,"_blank","noopener,noreferrer");
    if(!popup)window.location.href=res.checkoutUrl;
    watchNexerDeposit(res.deposit.id,0);
  }catch(err){
    statusEl.textContent=err.message;
  }finally{
    btn.disabled=!nexerPayAvailable;
  }
});
$("nxp-deposit-history")?.addEventListener("click",e=>{
  const btn=e.target.closest("[data-nxp-verify]");
  if(btn)verifyNexerDeposit(btn.dataset.nxpVerify,false);
});
document.querySelectorAll("[data-dep-amount]").forEach(btn=>{
  btn.addEventListener("click",()=>{
    if($("deposit-amount"))$("deposit-amount").value=btn.dataset.depAmount;
  });
});
$("deposit-form").addEventListener("submit",async e=>{
  e.preventDefault();
  if(!currentUser){
    $("deposit-status").textContent="Please sign in first to deposit via M-Pesa.";
    showModal();
    return;
  }
  if(!depositAvailable) await loadDeposits();
  if(!depositAvailable){
    $("deposit-status").textContent=$("deposit-availability").textContent||"M-Pesa deposits are currently unavailable.";
    return;
  }
  $("deposit-status").textContent="Sending M-Pesa PIN prompt to your phone…";
  $("deposit-submit").disabled=true;
  depositIdempotencyKey ||=crypto.randomUUID();
  try{
    const result=await api("/api/payments/stk-push",{
      method:"POST",
      headers:{"Idempotency-Key":depositIdempotencyKey},
      body:JSON.stringify({amount:Number($("deposit-amount").value),phone:$("deposit-phone")?.value||""})
    });
    depositIdempotencyKey="";
    $("deposit-status").textContent=result.payment.message;
    watchPayment(result.payment.id);
    await loadDeposits();
  }catch(err){
    $("deposit-status").textContent=err.message;
    $("deposit-submit").disabled=false;
    await loadDeposits();
  }
});
function watchPayment(paymentId){
  if(depositPollTimer)clearTimeout(depositPollTimer);
  depositPollTimer=setTimeout(async()=>{
    if(!currentUser)return;
    try{
      const result=await api(`/api/payments/${encodeURIComponent(paymentId)}`);
      $("deposit-status").textContent=result.payment.message;
      const list=await api("/api/payments");
      renderPayments(list.payments);
      if(result.payment.status==="succeeded"){
        const account=await api("/api/auth/me");
        setUser(account.user);
      }else if(["initiating","pending"].includes(result.payment.status)){
        watchPayment(paymentId);
      }else{
        $("deposit-submit").disabled=!depositAvailable;
      }
    }catch(err){
      $("deposit-status").textContent=err.message;
      watchPayment(paymentId);
    }
  },10000);
}
function renderWithdrawals(withdrawals){
  const container=$("withdrawal-history");
  container.replaceChildren();
  if(!withdrawals.length)return;
  const heading=document.createElement("strong");
  heading.textContent="RECENT WITHDRAWALS";
  container.appendChild(heading);
  for(const withdrawal of withdrawals){
    const row=document.createElement("div");
    row.className="deposit-row";
    const summary=document.createElement("span");
    summary.textContent=`KSh ${fmt(withdrawal.amount)} · ${withdrawal.status.replace(/_/g," ").toUpperCase()}`;
    row.appendChild(summary);
    const message=document.createElement("small");
    message.textContent=withdrawal.message;
    row.appendChild(message);
    if(withdrawal.receipt){
      const receipt=document.createElement("small");
      receipt.textContent=`M-Pesa receipt ${withdrawal.receipt}`;
      row.appendChild(receipt);
    }
    if(withdrawal.status==="pending_admin"){
      const cancel=document.createElement("button");
      cancel.type="button";cancel.className="text-button";
      cancel.textContent="Cancel request";
      cancel.dataset.cancelWithdrawal=withdrawal.id;
      row.appendChild(cancel);
    }
    container.appendChild(row);
  }
}
async function loadWithdrawals(){
  if(!currentUser)return;
  try{
    const result=await api("/api/wallet/withdrawals");
    renderWithdrawals(result.withdrawals);
    const active=result.withdrawals.find(w=>["pending_admin","initiating","processing","review"].includes(w.status));
    $("withdrawal-submit").disabled=!withdrawalAvailable||Boolean(active);
    if(active){
      $("withdrawal-status").textContent=active.message;
      if(["initiating","processing"].includes(active.status))watchWithdrawal(active.id);
    }
  }catch(err){
    $("withdrawal-submit").disabled=true;
    $("withdrawal-availability").textContent=err.message;
  }
}
async function loadRefunds(){
  if(!currentUser)return;
  const container=$("refund-history");
  try{
    const result=await api("/api/wallet/refunds");
    container.replaceChildren();
    if(!result.refunds.length)return;
    const heading=document.createElement("strong");
    heading.textContent="DEPOSIT REVERSALS";
    container.appendChild(heading);
    for(const refund of result.refunds){
      const row=document.createElement("div");row.className="deposit-row";
      const summary=document.createElement("span");
      summary.textContent=`KSh ${fmt(refund.amount_kes)} · ${refund.status.replace(/_/g," ").toUpperCase()}`;
      const message=document.createElement("small");
      message.textContent=refund.status==="succeeded"?"Reversal confirmed to the original payer."
        :refund.status==="failed"?"Reversal did not complete; reserved wallet funds were returned."
        :refund.status==="review"?"Reversal status is being checked; funds remain reserved."
        :"Reversal is processing; funds remain reserved.";
      row.append(summary,message);
      if(refund.receipt){
        const receipt=document.createElement("small");receipt.textContent=`Reversal receipt ${refund.receipt}`;row.appendChild(receipt);
      }
      container.appendChild(row);
    }
  }catch(err){
    container.textContent=err.message;
  }
}
function watchWithdrawal(id){
  if(withdrawalPollTimer)clearTimeout(withdrawalPollTimer);
  withdrawalPollTimer=setTimeout(async()=>{
    if(!currentUser)return;
    await loadWithdrawals();
    await loadRefunds();
    const account=await api("/api/auth/me").catch(()=>null);
    if(account)setUserBalance(account.user);
  },15000);
}
function setUserBalance(user){
  currentUser=user;
  syncWalletDisplays(user.credits);
}
$("withdrawal-form").addEventListener("submit",async e=>{
  e.preventDefault();
  if(!currentUser){
    $("withdrawal-status").textContent="Please sign in first to request a withdrawal.";
    showModal();
    return;
  }
  if(!withdrawalAvailable) await loadDeposits();
  if(!withdrawalAvailable){
    $("withdrawal-status").textContent=$("withdrawal-availability").textContent||"M-Pesa withdrawals are currently unavailable.";
    return;
  }
  $("withdrawal-status").textContent="";
  $("withdrawal-submit").disabled=true;
  withdrawalIdempotencyKey ||=crypto.randomUUID();
  try{
    const result=await api("/api/wallet/withdrawals",{
      method:"POST",
      headers:{"Idempotency-Key":withdrawalIdempotencyKey},
      body:JSON.stringify({amount:Number($("withdrawal-amount").value),phone:$("withdrawal-phone")?.value||""})
    });
    withdrawalIdempotencyKey="";
    $("withdrawal-status").textContent=result.withdrawal.message;
    await loadWithdrawals();
    const account=await api("/api/auth/me");
    setUserBalance(account.user);
  }catch(err){
    $("withdrawal-status").textContent=err.message;
    await loadWithdrawals();
  }
});
$("withdrawal-history").addEventListener("click",async e=>{
  const button=e.target.closest("[data-cancel-withdrawal]");
  if(!button||!window.confirm("Cancel this withdrawal request and return the reserved funds to your wallet?"))return;
  try{
    await api(`/api/wallet/withdrawals/${encodeURIComponent(button.dataset.cancelWithdrawal)}/cancel`,{method:"POST",body:JSON.stringify({})});
    $("withdrawal-status").textContent="Request cancelled and reserved funds returned.";
    await loadWithdrawals();
    const account=await api("/api/auth/me");
    setUserBalance(account.user);
  }catch(err){$("withdrawal-status").textContent=err.message;}
});
function setStake(n){$("stake").value=Math.max(1,Math.floor(Number(n)||1));}
$("minus").onclick=()=>setStake(Number($("stake").value)-5);
$("plus").onclick=()=>setStake(Number($("stake").value)+5);
document.querySelectorAll("[data-stake]").forEach(b=>b.onclick=()=>setStake(b.dataset.stake));
$("stake").addEventListener("change",()=>setStake($("stake").value));

let cashoutMode="auto";
function setCashoutMode(next){
  cashoutMode=next;
  const isAuto=next==="auto";
  $("auto-mode").classList.toggle("active",isAuto);
  $("manual-mode").classList.toggle("active",!isAuto);
  $("auto-mode").setAttribute("aria-pressed",String(isAuto));
  $("manual-mode").setAttribute("aria-pressed",String(!isAuto));
  $("auto-cashout-control").classList.toggle("hidden",!isAuto);
  $("manual-cashout-note").classList.toggle("hidden",isAuto);
  $("auto-cashout").disabled=!isAuto;
}
$("auto-mode").addEventListener("click",()=>setCashoutMode("auto"));
$("manual-mode").addEventListener("click",()=>setCashoutMode("manual"));

let activeRound=null, animationFrame=null, lastMultiplier=1;
let soundEnabled=false,audioContext=null,engineNodes=[];
function stopEngine(){engineNodes.forEach(n=>{try{n.stop?.();n.disconnect?.();}catch{}});engineNodes=[];}
function startEngine(){
  if(!soundEnabled)return;
  try{
    const Ctx=window.AudioContext||window.webkitAudioContext;if(!Ctx)return;
    audioContext ||= new Ctx();if(audioContext.state==='suspended')audioContext.resume();
    stopEngine();
    const master=audioContext.createGain();master.gain.value=.025;master.connect(audioContext.destination);
    const low=audioContext.createOscillator(),high=audioContext.createOscillator(),lfo=audioContext.createOscillator(),mod=audioContext.createGain();
    low.type='sawtooth';low.frequency.value=78;high.type='triangle';high.frequency.value=116;lfo.frequency.value=7;mod.gain.value=5;
    lfo.connect(mod);mod.connect(low.frequency);low.connect(master);high.connect(master);
    low.start();high.start();lfo.start();engineNodes=[low,high,lfo,master,mod];
  }catch{}
}
const soundButton=$('sound-toggle');
if(soundButton)soundButton.addEventListener('click',()=>{soundEnabled=!soundEnabled;soundButton.textContent=soundEnabled?'SOUND ON':'SOUND OFF';soundButton.setAttribute('aria-pressed',String(soundEnabled));if(soundEnabled&&activeRound)startEngine();else stopEngine();});
function showFlyAway(){const label=$('flyaway-label'),plane=$('plane');if(label){label.classList.remove('show');void label.offsetWidth;label.classList.add('show');}if(plane){plane.classList.remove('fly-away');void plane.offsetWidth;plane.classList.add('fly-away');}}
function resetFlightVisual(){const plane=$('plane'),label=$('flyaway-label'),line=$('flight-line');if(plane){plane.classList.remove('fly-away');plane.classList.add('idle-plane');}if(label)label.classList.remove('show');if(line)line.setAttribute('d','M80 440');}

const multiplierNow=()=>Math.max(1,Math.floor(Math.exp((Date.now()-activeRound.startedAt)/9000)*100)/100);
function animateFlight(){
  if(!activeRound)return;
  const m=multiplierNow();
  lastMultiplier=m;
  $("multiplier").innerHTML=`${m.toFixed(2)}<span>×</span>`;
  $("flight-status").textContent="AIRCRAFT IN FLIGHT · CASH OUT WHEN READY";
  const progress=Math.min(1,Math.log(Math.max(1,m))/Math.log(70));
  const graph=$("flight-line");if(graph){const x=80+progress*760,y=440-progress*365;graph.setAttribute("d",`M80 440 Q${Math.max(80,x-180)} ${Math.max(75,y+110)} ${x} ${y}`);}
  const target=Number($("auto-cashout")?.value||0);
  if(cashoutMode==="auto"&&target>=1.01&&m>=target&&$("launch")&&!$("launch").disabled){$("launch").click();return;}
  const plane=$("plane");
  if(plane){
    plane.classList.remove("idle-plane");
    const x=8+progress*76;
    const y=68-progress*52;
    plane.style.left=`${x}%`;
    plane.style.right="auto";
    plane.style.top=`${y}%`;
    plane.style.transform=`translate(-50%,-50%) rotate(-17deg) scale(${1+progress*.18})`;
  }
  const altitude=$("altitude-value");
  if(altitude) altitude.textContent=`${Math.round(progress*12000).toLocaleString()} FT`;
  if(m>=70){finishAsCrash();return;}
  animationFrame=requestAnimationFrame(animateFlight);
  scheduleRoundCheck();
}
let roundCheckTimer=null;
function stopRoundCheck(){
  if(roundCheckTimer){clearTimeout(roundCheckTimer);roundCheckTimer=null;}
}
function scheduleRoundCheck(){
  if(roundCheckTimer||!activeRound)return;
  roundCheckTimer=setTimeout(async()=>{
    roundCheckTimer=null;
    if(!activeRound)return;
    try{
      const state=await api("/api/rounds/resolve",{method:"POST",body:JSON.stringify({})});
      if(state.ended){
        activeRound=null;cancelAnimationFrame(animationFrame);stopRoundCheck();stopEngine();showFlyAway();
        if(state.user)setUser(state.user);
        const cp=Number(state.crashPoint||lastMultiplier);
        $("multiplier").innerHTML=`${cp.toFixed(2)}<span>×</span>`;
        $("flight-status").textContent=`FLEW AWAY AT ${cp.toFixed(2)}×`;
        $("notice").textContent=`Plane flew away at ${cp.toFixed(2)}×! Place your next bet to fly again.`;
        syncAviatorLaunchButton();
        await loadHistory();
      } else if(activeRound){scheduleRoundCheck();}
    }catch{
      if(activeRound)scheduleRoundCheck();
    }
  },250);
}
async function finishAsCrash(){
  if(!activeRound)return;
  activeRound=null;
  cancelAnimationFrame(animationFrame);stopRoundCheck();stopEngine();showFlyAway();
  try{
    const data=await api("/api/rounds/resolve",{method:"POST",body:JSON.stringify({})});
    if(data.user)setUser(data.user);
    const cp=Number(data.crashPoint||lastMultiplier);
    $("multiplier").innerHTML=`${cp.toFixed(2)}<span>×</span>`;
    $("flight-status").textContent=`FLEW AWAY AT ${cp.toFixed(2)}×`;
    $("notice").textContent=`Plane flew away at ${cp.toFixed(2)}×! Place your next bet to fly again.`;
    syncAviatorLaunchButton();
    await loadHistory();
  }catch(err){$("notice").textContent=err.message;}
}
$("launch").addEventListener("click",async()=>{
  if(!platformConfig.realWageringEnabled){
    $("notice").textContent="Real-money wagering is locked. Set REAL_WAGERING_ENABLED=true and BCLB_LICENSE_NUMBER in .env to enable.";
    return;
  }
  if(!currentUser){showModal();return;}
  $("notice").textContent="";
  if(activeRound){
    const id=activeRound.id;
    try{
      const data=await api(`/api/rounds/${encodeURIComponent(id)}/cashout`,{method:"POST",body:"{}"});
      activeRound=null;cancelAnimationFrame(animationFrame);stopRoundCheck();stopEngine();
      if(data.user)setUser(data.user);
      $("flight-status").textContent=`CASHED OUT AT ${data.cashout.toFixed(2)}× · WON KSh ${fmt(data.payout)}`;
      $("notice").textContent=`Cashed out at ${data.cashout.toFixed(2)}×! Won KSh ${fmt(data.payout)}.`;
      syncAviatorLaunchButton();
      await loadHistory();
    }catch(err){
      activeRound=null;cancelAnimationFrame(animationFrame);stopRoundCheck();stopEngine();showFlyAway();
      $("notice").textContent=err.message;
      syncAviatorLaunchButton();
      await loadHistory();
    }
    return;
  }
  try{
    resetFlightVisual();
    const stake=Math.floor(Number($("stake").value)||0);
    const data=await api("/api/rounds/start",{method:"POST",body:JSON.stringify({stake})});
    activeRound=data.round;
    if(data.user)setUserBalance(data.user);
    startEngine();
    syncAviatorLaunchButton();
    animateFlight();
  }catch(err){
    $("notice").textContent=err.message;
  }
});
async function loadHistory(){
  if(!currentUser)return;
  try{
    const {rounds,summary}=await api("/api/rounds");
    $("history-summary").classList.remove("hidden");
    $("history-rounds").textContent=fmt(summary.rounds);
    $("history-wins").textContent=fmt(summary.wins);
    $("history-losses").textContent=fmt(summary.losses);
    $("history-net").textContent=(summary.net>=0?"+":"")+fmt(summary.net);
    $("history-net").className=summary.net>=0?"result-good":"result-low";
    $("history").innerHTML=rounds.length?rounds.map(r=>{
      const won=r.payout>0;
      const net=r.payout-r.stake;
      return `<tr><td>FL-${String(r.id).padStart(5,"0")}</td><td>KSh ${fmt(r.stake)}</td><td class="${won?"result-good":"result-low"}">${won?"WIN":"LOSS"}</td><td>${r.crashPoint.toFixed(2)}×</td><td class="${net>=0?"result-good":"result-low"}">${net>=0?"+":""}${fmt(net)}</td><td>${new Date(r.createdAt+"Z").toLocaleString()}</td></tr>`;
    }).join(""):'<tr><td colspan="6" class="empty">No completed flights yet.</td></tr>';
  }catch{}
}
$("close-admin").onclick=()=>$("admin-panel").classList.add("hidden");
$("admin-signout").addEventListener("click",async()=>{
  await api("/api/auth/logout",{method:"POST"}).catch(()=>{});
  $("admin-panel").classList.add("hidden");
  clearUser();
});
async function loadAdmin(){
  try{
    const d=await api("/api/admin/summary");
    if($("admin-users"))$("admin-users").textContent=fmt(d.users);
    if($("admin-rounds"))$("admin-rounds").textContent=fmt(d.rounds);
    if($("admin-open-tickets"))$("admin-open-tickets").textContent=String(d.openTickets||0);
    if($("admin-credits"))$("admin-credits").textContent=fmt(d.credits);
    const sbEl=$("admin-sports-bets");if(sbEl)sbEl.textContent=Number(d.sportsBets||0).toLocaleString("en-KE");
    const emailEl=$("admin-email-status");
    if(emailEl){
      const es=d.emailStatus||{};
      emailEl.textContent=es.configured?`Email API: ${es.provider} ACTIVE (${es.from})`:"Email API: NOT SET (add BREVO_API_KEY or RESEND_API_KEY)";
    }
    const oddsEl=$("admin-odds-status");
    if(oddsEl){
      const of=d.oddsFeed||{};
      const quota=of.requestsRemaining!==null&&of.requestsRemaining!==undefined?` · Quota left: ${of.requestsRemaining}`:"";
      oddsEl.textContent=`Odds Feed: ${String(of.provider||"espn").toUpperCase()} · Odds API Key: ${of.hasOddsApiKey?"SET":"NOT SET"}${quota}`;
    }
    $("admin-list").innerHTML=d.latest.map(u=>`<div class="admin-row"><span>${escapeHtml(u.name)} · ${escapeHtml(u.email)}</span><span>${u.role.toUpperCase()} / KSh ${fmt(u.credits)}${u.role!=="admin"?` <button type="button" class="text-button" data-admin-reset-user="${u.id}" data-admin-reset-email="${escapeHtml(u.email)}">Reset Password</button>`:""}</span></div>`).join("");
    await loadAdminSupportTickets();
    await loadFinanceOps();
    if(window.MoreBets?.loadAdminSports)await window.MoreBets.loadAdminSports();
  }catch{$("admin-list").textContent="Administrator access is required.";}
}
async function loadAdminSupportTickets(){
  const box=$("admin-support-tickets");
  if(!box)return;
  try{
    const {tickets}=await api("/api/admin/support/tickets");
    box.replaceChildren();
    if(!tickets.length){box.textContent="No customer help desk tickets yet.";return;}
    for(const t of tickets){
      const row=document.createElement("div");
      row.className="admin-row";
      row.style.flexDirection="column";
      row.style.alignItems="stretch";
      row.style.gap="6px";
      row.innerHTML=`
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <strong>[${escapeHtml(t.id)}] ${escapeHtml(t.subject)} · <span style="color:var(--gold)">${escapeHtml(t.status.toUpperCase())}</span></strong>
          <small>${escapeHtml(t.category)} · ${new Date(t.createdAt).toLocaleString()}</small>
        </div>
        <small>${escapeHtml(t.customerName)} (${escapeHtml(t.customerEmail)}${t.customerPhone?` · ${escapeHtml(t.customerPhone)}`:""})</small>
        <div style="font-size:13px">${escapeHtml(t.message)}</div>
        ${t.adminReply?`<div class="ticket-reply-box"><b>Your Reply:</b> ${escapeHtml(t.adminReply)}</div>`:""}
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="button button-outline" data-reply-ticket="${escapeHtml(t.id)}" data-reply-status="answered">${t.adminReply?"Edit Reply":"Reply"}</button>
          ${t.status!=="resolved"?`<button type="button" class="button button-outline" data-reply-ticket="${escapeHtml(t.id)}" data-reply-status="resolved">Reply &amp; Resolve</button>`:""}
        </div>
      `;
      box.appendChild(row);
    }
  }catch(err){box.textContent=err.message;}
}
$("admin-support-tickets")?.addEventListener("click",async e=>{
  const btn=e.target.closest("[data-reply-ticket]");
  if(!btn)return;
  const id=btn.dataset.replyTicket;
  const status=btn.dataset.replyStatus||"answered";
  const reply=window.prompt(`Enter your Help Desk reply for ticket ${id}:`);
  if(!reply)return;
  if($("admin-support-notice"))$("admin-support-notice").textContent="Sending reply…";
  try{
    const res=await api(`/api/admin/support/tickets/${encodeURIComponent(id)}/reply`,{
      method:"POST",body:JSON.stringify({reply,status})
    });
    if($("admin-support-notice"))$("admin-support-notice").textContent=`Ticket ${id} updated (${status})${res.emailed?" and emailed to customer!":"."}`;
    await loadAdminSupportTickets();
    const sum=await api("/api/admin/summary");
    if($("admin-open-tickets"))$("admin-open-tickets").textContent=String(sum.openTickets||0);
  }catch(err){if($("admin-support-notice"))$("admin-support-notice").textContent=err.message;}
});
$("admin-test-email-btn")?.addEventListener("click",async()=>{
  const to=window.prompt("Send test email to:",currentUser?.email||"");
  if(!to)return;
  const notice=$("admin-email-notice");
  if(notice)notice.textContent="Sending test email…";
  try{
    const res=await api("/api/admin/test-email",{method:"POST",body:JSON.stringify({to})});
    if(notice)notice.textContent=res.message||"Test email sent!";
  }catch(err){if(notice)notice.textContent=err.message;}
});
$("admin-list")?.addEventListener("click",async e=>{
  const btn=e.target.closest("[data-admin-reset-user]");
  if(!btn)return;
  const userId=btn.dataset.adminResetUser;
  const email=btn.dataset.adminResetEmail||"this user";
  const newPassword=window.prompt(`Enter a new temporary password (10+ characters) for ${email}:`);
  if(!newPassword)return;
  const currentPassword=window.prompt("Enter your current Administrator password to confirm:");
  if(!currentPassword)return;
  try{
    const res=await api(`/api/admin/users/${encodeURIComponent(userId)}/reset-password`,{
      method:"POST",
      body:JSON.stringify({newPassword,currentPassword})
    });
    window.alert(res.message||"Password reset complete.");
  }catch(err){window.alert(err.message);}
});
async function loadFinanceOps(){
  const [withdrawals,refundable,refunds,config]=await Promise.all([
    api("/api/admin/withdrawals"),api("/api/admin/refundable-deposits"),
    api("/api/admin/refunds"),api("/api/payments/config")
  ]);
  const withdrawalBox=$("admin-withdrawals");
  withdrawalBox.replaceChildren();
  for(const item of withdrawals.withdrawals){
    const row=document.createElement("div");row.className="admin-row";
    const detail=document.createElement("span");
    detail.textContent=`${item.name} (${item.email}) · ${item.phone_number} · KSh ${fmt(item.amount_kes)} · ${item.status.toUpperCase()}`;
    row.appendChild(detail);
    if(item.status==="pending_admin"){
      row.appendChild(adminActionButton("Approve B2C","approve-withdrawal",item.id));
      row.appendChild(adminActionButton("Decline","decline-withdrawal",item.id));
    }else if(item.status==="review"){
      row.appendChild(adminActionButton("Release hold (verify unpaid)","release-withdrawal",item.id));
      row.appendChild(adminActionButton("Confirm paid (verify receipt)","confirm-withdrawal",item.id));
    }else if(item.receipt){
      const receipt=document.createElement("small");receipt.textContent=`Receipt ${item.receipt}`;row.appendChild(receipt);
    }
    withdrawalBox.appendChild(row);
  }
  if(!withdrawals.withdrawals.length)withdrawalBox.textContent="No withdrawal requests.";

  const refundBox=$("admin-refunds");
  refundBox.replaceChildren();
  for(const item of refundable.deposits){
    const row=document.createElement("div");row.className="admin-row";
    const detail=document.createElement("span");
    detail.textContent=`${item.name} (${item.email}) · ${item.phone_number} · KSh ${fmt(item.amount_kes)} · M-Pesa ${item.callback_receipt}`;
    row.appendChild(detail);
    if(config.refundEnabled)row.appendChild(adminActionButton("Initiate full reversal","refund-deposit",item.id));
    refundBox.appendChild(row);
  }
  if(!refundable.deposits.length)refundBox.textContent="No confirmed deposits are currently eligible for reversal.";

  const operationBox=$("admin-refund-operations");
  operationBox.replaceChildren();
  for(const item of refunds.refunds){
    const row=document.createElement("div");row.className="admin-row";
    const detail=document.createElement("span");
    detail.textContent=`${item.name} (${item.email}) · KSh ${fmt(item.amount_kes)} · ${item.status.toUpperCase()} · original ${item.deposit_receipt}`;
    row.appendChild(detail);
    if(item.status==="review"){
      row.appendChild(adminActionButton("Release hold (verify not reversed)","release-refund",item.id));
      row.appendChild(adminActionButton("Confirm reversed","confirm-refund",item.id));
    }
    if(item.receipt){
      const receipt=document.createElement("small");receipt.textContent=`Reversal receipt ${item.receipt}`;row.appendChild(receipt);
    }
    operationBox.appendChild(row);
  }
  if(!refunds.refunds.length)operationBox.textContent="No refund operations.";
}
function adminActionButton(label,action,id){
  const button=document.createElement("button");
  button.type="button";button.className="button button-outline";
  button.textContent=label;button.dataset.adminAction=action;button.dataset.operationId=id;
  return button;
}
async function runAdminFinancialAction(button){
  const action=button.dataset.adminAction,id=button.dataset.operationId;
  let url,body={},question;
  if(action==="approve-withdrawal"){
    url=`/api/admin/withdrawals/${encodeURIComponent(id)}/approve`;
    question="Submit this verified-phone B2C payout? The wallet funds are already reserved.";
  }else if(action==="decline-withdrawal"){
    url=`/api/admin/withdrawals/${encodeURIComponent(id)}/decline`;
    question="Decline this request and return the reserved funds?";
  }else if(action==="refund-deposit"){
    url=`/api/admin/refunds/${encodeURIComponent(id)}`;
    question="Request a full refund for this deposit?";
  }else{
    const refund=action==="release-refund";
    const confirmPaid=action==="confirm-withdrawal"||action==="confirm-refund";
    url=refund
      ?`/api/admin/refunds/${encodeURIComponent(id)}/${confirmPaid?"confirm-reversed":"release-hold"}`
      :`/api/admin/withdrawals/${encodeURIComponent(id)}/${confirmPaid?"confirm-paid":"release-hold"}`;
    question=confirmPaid
      ?"Confirm in your Makamesco Nexus Pay dashboard that this payout completed before recording it as successful?"
      :refund
        ?"Confirm in your Makamesco Nexus Pay dashboard that this refund did not occur before returning wallet funds?"
        :"Confirm in your Makamesco Nexus Pay dashboard that this payout did not occur before returning wallet funds?";
    if(!window.confirm(question))return;
    if(!confirmPaid)body.confirmedNotPaid=true;
    if(action==="confirm-withdrawal")body.receipt=window.prompt("Enter the confirmed M-Pesa payout receipt:")||"";
    body.reason=window.prompt("Enter the reconciliation note (at least 10 characters):")||"";
  }
  if(action!=="release-refund"&&action!=="release-withdrawal"&&!window.confirm(question))return;
  body.currentPassword=window.prompt("Enter your current administrator password:");
  if(!body.currentPassword)return;
  $("admin-finance-notice").textContent="";
  try{
    const result=await api(url,{method:"POST",body:JSON.stringify(body)});
    $("admin-finance-notice").textContent=result.withdrawal?.message||`Request submitted (${result.status||"complete"}).`;
    await loadFinanceOps();
    const summary=await api("/api/admin/summary");
    $("admin-credits").textContent=fmt(summary.credits);
    if(currentUser){
      const account=await api("/api/auth/me");
      setUserBalance(account.user);
      await loadWithdrawals();
      await loadRefunds();
    }
  }catch(err){$("admin-finance-notice").textContent=err.message;}
}
$("admin-withdrawals").addEventListener("click",e=>{
  const button=e.target.closest("[data-admin-action]");
  if(button)runAdminFinancialAction(button);
});
$("admin-refunds").addEventListener("click",e=>{
  const button=e.target.closest("[data-admin-action]");
  if(button)runAdminFinancialAction(button);
});
$("admin-refund-operations").addEventListener("click",e=>{
  const button=e.target.closest("[data-admin-action]");
  if(button)runAdminFinancialAction(button);
});
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}

$("settings-btn").addEventListener("click",()=>{
  $("settings-panel").classList.remove("hidden");
  $("password-notice").textContent="";
  $("phone-request-form").classList.remove("hidden");
  $("phone-verify-form").classList.add("hidden");
  $("phone-request-notice").textContent="";
  $("phone-verify-error").textContent="";
  $("phone-status").textContent=currentUser.phoneVerified
    ?"A verified phone number is enabled for SMS password recovery. Enter a new number to replace it."
    :"Verify a phone number before it can be used for password recovery.";
});
$("close-settings").addEventListener("click",()=>$("settings-panel").classList.add("hidden"));
$("phone-request-form").addEventListener("submit",async e=>{
  e.preventDefault();
  await beginPhoneVerification($("settings-phone").value.trim(),$("phone-current-password").value);
});
let pendingPhone="";
async function beginPhoneVerification(phone,currentPassword){
  $("settings-panel").classList.remove("hidden");
  $("phone-request-notice").textContent="";
  try{
    const data=await api("/api/auth/phone-verification/request",{
      method:"POST",body:JSON.stringify({phone,currentPassword})
    });
    pendingPhone=phone;
    $("settings-phone").value=phone;
    $("phone-current-password").value="";
    $("phone-request-form").classList.add("hidden");
    $("phone-verify-form").classList.remove("hidden");
    $("phone-verify-notice").textContent=data.message;
    $("phone-verify-error").textContent="";
  }catch(err){
    $("phone-request-form").classList.remove("hidden");
    $("phone-verify-form").classList.add("hidden");
    $("phone-request-notice").textContent=err.message;
  }
}
$("phone-verify-form").addEventListener("submit",async e=>{
  e.preventDefault();
  $("phone-verify-error").textContent="";
  try{
    const data=await api("/api/auth/phone-verification/complete",{
      method:"POST",body:JSON.stringify({phone:pendingPhone,code:$("phone-code").value})
    });
    currentUser.phoneVerified=true;
    $("phone-status").textContent="A verified phone number is enabled for SMS password recovery.";
    $("phone-verify-form").reset();
    $("phone-verify-form").classList.add("hidden");
    $("phone-request-form").classList.remove("hidden");
    $("phone-current-password").value="";
    $("phone-request-notice").textContent=data.message;
  }catch(err){$("phone-verify-error").textContent=err.message;}
});
$("phone-change").addEventListener("click",()=>{
  $("phone-verify-form").classList.add("hidden");
  $("phone-request-form").classList.remove("hidden");
  $("phone-request-notice").textContent="";
  $("phone-verify-error").textContent="";
});
$("password-form").addEventListener("submit",async e=>{
 e.preventDefault();const a=$("new-password").value,b=$("confirm-password").value;
 if(a!==b){$("password-notice").textContent="New passwords do not match.";return;}
 try{const d=await api("/api/auth/change-password",{method:"POST",body:JSON.stringify({currentPassword:$("current-password").value,newPassword:a})});$("password-notice").textContent=d.message;$("password-form").reset();}
 catch(err){$("password-notice").textContent=err.message;}
});

window.MoreBets={
  api,fmt,escapeHtml,
  getUser:()=>currentUser,
  getView:()=>currentView,
  getPlatformConfig:()=>platformConfig,
  setDemoPts:(pts)=>{
    if(currentUser && pts!==undefined && pts!==null){
      currentUser.demoPts=pts;
      syncWalletDisplays(currentUser.credits, pts);
    }
  },
  setCredits:(credits)=>{
    if(currentUser && credits!==undefined && credits!==null){
      currentUser.credits=credits;
      syncWalletDisplays(credits, currentUser.demoPts);
    }
  },
  openAuthModal:(tab="login")=>{setMode(tab);showModal();},
  switchView,
  onAuthChange:(fn)=>{authListeners.add(fn);return()=>authListeners.delete(fn);},
  onViewChange:(fn)=>{viewListeners.add(fn);return()=>viewListeners.delete(fn);},
  onConfigChange:(fn)=>{configListeners.add(fn);return()=>configListeners.delete(fn);}
};

$("demo-pts-pill")?.addEventListener("click",async()=>{
  if(!currentUser)return;
  if(!window.confirm("Reset your practice Demo PTS balance back to 10,000 PTS? (Demo PTS have zero cash value and never affect real KSh.)"))return;
  try{
    const d=await api("/api/demo-wallet/reset",{method:"POST",body:"{}"});
    if(d.user)setUser(d.user);
  }catch(err){window.alert(err.message);}
});

const initialHash=window.location.hash.replace(/^#/,"");
switchView(["sports","live","jackpot","games","aviator","my-bets","wallet","support"].includes(initialHash)?initialHash:"sports",{updateHash:false});

// Show/Hide Password toggle for all password fields
document.addEventListener("click",e=>{
  const btn=e.target.closest("[data-toggle-pw]");
  if(!btn)return;
  const input=$(btn.dataset.togglePw);
  if(!input)return;
  const showing=input.type==="text";
  input.type=showing?"password":"text";
  btn.textContent=showing?"Show":"Hide";
  btn.setAttribute("aria-label",showing?"Show password":"Hide password");
});

// Customer Help Desk view logic
async function loadSupportView(){
  if(currentUser){
    if($("sup-name")&&!$("sup-name").value)$("sup-name").value=currentUser.name||"";
    if($("sup-email")&&!$("sup-email").value)$("sup-email").value=currentUser.email||"";
    if($("sup-phone")&&!$("sup-phone").value&&currentUser.phoneNumber)$("sup-phone").value=currentUser.phoneNumber;
  }
  const box=$("support-my-tickets");
  if(!box)return;
  if(!currentUser){
    box.innerHTML='<p class="fine-print">Sign in to view your support ticket history and Admin replies.</p>';
    return;
  }
  try{
    const {tickets}=await api("/api/support/tickets");
    box.replaceChildren();
    if(!tickets.length){
      box.innerHTML='<p class="fine-print">No support tickets yet. Submit the form if you need assistance.</p>';
      return;
    }
    for(const t of tickets){
      const row=document.createElement("div");
      row.className="deposit-row";
      row.innerHTML=`
        <span><strong>${escapeHtml(t.id)}</strong> · ${escapeHtml(t.subject)} · <b>${escapeHtml(t.status.toUpperCase())}</b></span>
        <small>${escapeHtml(t.category)} · ${new Date(t.createdAt).toLocaleString()}</small>
        <small>${escapeHtml(t.message)}</small>
        ${t.adminReply?`<div class="ticket-reply-box"><b>Support Reply:</b> ${escapeHtml(t.adminReply)}</div>`:""}
      `;
      box.appendChild(row);
    }
  }catch(err){box.textContent=err.message;}
}
$("support-form")?.addEventListener("submit",async e=>{
  e.preventDefault();
  const notice=$("sup-notice");
  const btn=$("sup-submit");
  if(notice)notice.textContent="Submitting your ticket…";
  if(btn)btn.disabled=true;
  try{
    const res=await api("/api/support/tickets",{
      method:"POST",
      body:JSON.stringify({
        name:$("sup-name").value,
        email:$("sup-email").value,
        phone:$("sup-phone").value,
        category:$("sup-category").value,
        subject:$("sup-subject").value,
        message:$("sup-message").value
      })
    });
    if(notice)notice.textContent=res.message||"Ticket submitted!";
    $("sup-subject").value="";
    $("sup-message").value="";
    await loadSupportView();
  }catch(err){
    if(notice)notice.textContent=err.message;
  }finally{
    if(btn)btn.disabled=false;
  }
});

function applyTheme(theme){
  const isLight=theme==="light";
  document.body.classList.toggle("theme-light",isLight);
  const btn=$("theme-toggle");
  if(btn){
    btn.textContent=isLight?"🌙":"☀";
    btn.setAttribute("aria-pressed",String(isLight));
  }
  try{localStorage.setItem("morebets_theme",isLight?"light":"dark");}catch{}
}
$("theme-toggle")?.addEventListener("click",()=>{
  applyTheme(document.body.classList.contains("theme-light")?"dark":"light");
});
try{
  const savedTheme=localStorage.getItem("morebets_theme");
  if(savedTheme==="light")applyTheme("light");
}catch{}

(async()=>{
  try{const cfg=await api("/api/platform/config");applyPlatformConfig(cfg);}catch{}
  try{const d=await api("/api/auth/me");setUser(d.user);}catch{clearUser();}
})();

function openLegalModal(docKey){
  const cfg=platformConfig||{};
  const op=escapeHtml(cfg.operatorName||"MORE BETS");
  const lic=cfg.bclbLicenseNumber?`BCLB License No. ${escapeHtml(cfg.bclbLicenseNumber)}`:"Demo Mode (BCLB license configured via .env before real-money launch)";
  const minS=fmt(cfg.limits?.minStakeKes||10);
  const maxS=fmt(cfg.limits?.maxStakeKes||100000);
  const maxP=fmt(cfg.limits?.maxPayoutKes||500000);
  const excise=Number(cfg.taxes?.exciseDutyPercent??12.5);
  const wht=Number(cfg.taxes?.withholdingTaxPercent??20);

  const docs={
    terms:{
      eyebrow:"LEGAL & LICENSING",
      title:"Terms & Conditions",
      html:`
        <p><strong>Operator:</strong> ${op} · <strong>Regulation:</strong> ${lic}.</p>
        <h4>1. Eligibility (18+ Only)</h4>
        <p>Only persons aged 18 years and above residing in permitted jurisdictions may register and place wagers. Underage gambling is strictly prohibited under Kenyan law.</p>
        <h4>2. Stake Limits &amp; Maximum Payout</h4>
        <ul>
          <li>Minimum stake: <strong>KSh ${minS}</strong> · Maximum stake per ticket: <strong>KSh ${maxS}</strong>.</li>
          <li>Maximum net payout per ticket or round: <strong>KSh ${maxP}</strong>.</li>
        </ul>
        <h4>3. Kenyan Statutory Taxes (KRA)</h4>
        <p>When live real-money KSh wagering is active, stakes are subject to <strong>${excise}% Excise Duty</strong> on stake and winnings are subject to <strong>${wht}% Withholding Tax</strong> on net winnings in accordance with Kenya Revenue Authority regulations.</p>
        <h4>4. Official Settlement</h4>
        <p>Sportsbook wagers settle strictly from official full-time match results. Voided or abandoned fixtures settle at odds of 1.00 (stake refunded for single bets).</p>
      `
    },
    privacy:{
      eyebrow:"DATA PROTECTION",
      title:"Privacy Policy",
      html:`
        <p><strong>${op}</strong> handles your personal information in accordance with the Kenya Data Protection Act, 2019.</p>
        <h4>1. Information We Collect</h4>
        <ul>
          <li>Account details (name, email address, and verified Kenyan mobile number).</li>
          <li>Wallet deposits, withdrawals, betting history, and security audit logs required by regulators.</li>
        </ul>
        <h4>2. Security Controls</h4>
        <p>Passwords are stored using salted bcrypt hashes, sessions use HTTP-only signed cookies, and payment callbacks are verified via cryptographic signatures and provider reconciliation before funds are credited.</p>
        <h4>3. Your Rights</h4>
        <p>You may request access to, correction of, or account closure/data retention details by contacting our support team.</p>
      `
    },
    responsible:{
      eyebrow:"18+ PLAY RESPONSIBLY",
      title:"Responsible Gaming",
      html:`
        <p>Betting is entertainment — never a way to earn guaranteed income. Only wager money you can afford to lose.</p>
        <h4>Player Protection Rules</h4>
        <ul>
          <li><strong>Strictly 18+:</strong> Minors are prohibited from registering or wagering.</li>
          <li><strong>Set Personal Limits:</strong> Decide your daily budget before depositing via M-Pesa or Nexer Pay and never chase losses.</li>
          <li><strong>Self-Exclusion &amp; Cool-Off:</strong> If you feel gambling is affecting your wellbeing, stop playing immediately and contact support to request temporary cool-off or permanent self-exclusion.</li>
        </ul>
        <h4>Kenya Support Resources</h4>
        <p>Licensed and regulated under the Betting Control and Licensing Board of Kenya (BCLB). For confidential gambling support in Kenya, reach out to Gamblers Anonymous Kenya or a licensed local counselor.</p>
      `
    }
  };

  const doc=docs[docKey]||docs.terms;
  if($("legal-modal-eyebrow"))$("legal-modal-eyebrow").textContent=doc.eyebrow;
  if($("legal-modal-title"))$("legal-modal-title").textContent=doc.title;
  if($("legal-modal-body"))$("legal-modal-body").innerHTML=doc.html;
  $("legal-modal")?.classList.remove("hidden");
}
document.querySelectorAll("[data-legal-doc]").forEach(btn=>{
  btn.addEventListener("click",()=>openLegalModal(btn.dataset.legalDoc));
});
$("close-legal-modal")?.addEventListener("click",()=>$("legal-modal")?.classList.add("hidden"));
$("legal-modal")?.addEventListener("click",e=>{if(e.target===$("legal-modal"))$("legal-modal").classList.add("hidden");});
