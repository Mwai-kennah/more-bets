require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const rateLimit = require("express-rate-limit");
const bcrypt = require("bcryptjs");
const Database = require("better-sqlite3");
const crypto = require("crypto");
const path = require("path");
const {RedisStore} = require("rate-limit-redis");
const {createClient} = require("redis");
const nexuspay = require("./nexuspay");
const {createSportsbookEngine} = require("./src/sportsbook/engine");
const {createSportsbookRouter} = require("./src/sportsbook/routes");
const {createGamesEngine} = require("./src/games/engine");
const {createGamesRouter} = require("./src/games/routes");
const {createRealWallet} = require("./src/wallet/realWallet");
const {createNexerPayBridge} = require("./src/wallet/nexerPayClient");

const app = express();
const PORT = Number(process.env.PORT || 3000);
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
const SECRET = process.env.SESSION_SECRET;
if (!SECRET || SECRET.length < 32) {
  console.error("Set SESSION_SECRET to a random value of at least 32 characters in .env");
  process.exit(1);
}
let MFA_ENCRYPTION_KEY = process.env.MFA_ENCRYPTION_KEY || "";
if (MFA_ENCRYPTION_KEY && !/^[a-f0-9]{64}$/i.test(MFA_ENCRYPTION_KEY)) {
  console.error("MFA_ENCRYPTION_KEY must be 64 hexadecimal characters.");
  process.exit(1);
}
if (!MFA_ENCRYPTION_KEY) {
  MFA_ENCRYPTION_KEY = crypto.createHash("sha256").update(`morebets-mfa:${SECRET}`).digest("hex");
}
const redisUrl = process.env.REDIS_URL || "";
if (NODE_ENV === "production" && !redisUrl) {
  console.warn("REDIS_URL is not set; using in-memory rate limiting (fine for a single hosted instance).");
}
try {
  nexuspay.getSettings();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const autoHostOrigin = process.env.RENDER_EXTERNAL_URL
  || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : "")
  || process.env.PUBLIC_URL
  || "";
const configuredOrigin = process.env.APP_ORIGIN || autoHostOrigin || (NODE_ENV === "production" ? "" : `http://localhost:${PORT}`);
let APP_ORIGIN;
const ALLOWED_ORIGINS = new Set();
function registerOrigin(raw, label) {
  const parsedOrigin = new URL(raw);
  if (parsedOrigin.pathname !== "/" || parsedOrigin.search || parsedOrigin.hash || parsedOrigin.username || parsedOrigin.password) {
    throw new Error(`${label} must contain only an origin, without a path or credentials.`);
  }
  if (NODE_ENV === "production" && parsedOrigin.protocol !== "https:") {
    throw new Error(`${label} must use HTTPS in production.`);
  }
  ALLOWED_ORIGINS.add(parsedOrigin.origin);
  return parsedOrigin.origin;
}
try {
  APP_ORIGIN = registerOrigin(configuredOrigin, "APP_ORIGIN");
  if (autoHostOrigin) {
    try { registerOrigin(autoHostOrigin, "RENDER_EXTERNAL_URL"); } catch {}
  }
  const extraOrigins = String(process.env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
  for (const o of extraOrigins) registerOrigin(o, "ALLOWED_ORIGINS");
} catch (error) {
  console.error(error.message || "Set APP_ORIGIN to the site's origin.");
  process.exit(1);
}

const dataDir = path.join(__dirname, "data");
require("fs").mkdirSync(dataDir, { recursive: true });
const db = new Database(path.join(dataDir, "skyline.sqlite"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.exec(`
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 name TEXT NOT NULL,
 email TEXT NOT NULL UNIQUE COLLATE NOCASE,
 email_verified_at INTEGER,
 phone_number TEXT,
 phone_verified_at INTEGER,
 password_hash TEXT NOT NULL,
 session_version INTEGER NOT NULL DEFAULT 0,
 mfa_enabled INTEGER NOT NULL DEFAULT 0,
 mfa_secret_encrypted TEXT,
 mfa_pending_secret_encrypted TEXT,
 role TEXT NOT NULL DEFAULT 'user',
 credits INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS rounds (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL REFERENCES users(id),
 stake INTEGER NOT NULL,
 crash_point REAL NOT NULL,
 cashout REAL,
 payout INTEGER NOT NULL DEFAULT 0,
 result TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS active_rounds (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL REFERENCES users(id),
 stake INTEGER NOT NULL,
 crash_point REAL NOT NULL,
 started_at INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'running'
);
`);
const userColumns = new Set(db.prepare("PRAGMA table_info(users)").all().map(column => column.name));
if (!userColumns.has("email_verified_at")) {
  db.exec("ALTER TABLE users ADD COLUMN email_verified_at INTEGER");
  db.exec("UPDATE users SET email_verified_at=CAST(strftime('%s','now') AS INTEGER)*1000 WHERE email_verified_at IS NULL");
}
if (!userColumns.has("phone_number")) db.exec("ALTER TABLE users ADD COLUMN phone_number TEXT");
if (!userColumns.has("phone_verified_at")) {
  db.exec("ALTER TABLE users ADD COLUMN phone_verified_at INTEGER");
  db.exec("UPDATE users SET phone_number=NULL");
}
if (!userColumns.has("session_version")) db.exec("ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0");
if (!userColumns.has("mfa_enabled")) db.exec("ALTER TABLE users ADD COLUMN mfa_enabled INTEGER NOT NULL DEFAULT 0");
if (!userColumns.has("mfa_secret_encrypted")) db.exec("ALTER TABLE users ADD COLUMN mfa_secret_encrypted TEXT");
if (!userColumns.has("mfa_pending_secret_encrypted")) db.exec("ALTER TABLE users ADD COLUMN mfa_pending_secret_encrypted TEXT");
if (!userColumns.has("demo_pts")) db.exec("ALTER TABLE users ADD COLUMN demo_pts INTEGER NOT NULL DEFAULT 10000");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS users_phone_number_unique ON users(phone_number) WHERE phone_number IS NOT NULL");
db.exec(`
CREATE TABLE IF NOT EXISTS sessions (
 id TEXT PRIMARY KEY,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 session_version INTEGER NOT NULL,
 created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 last_seen_at INTEGER NOT NULL,
 ip_address TEXT NOT NULL,
 user_agent TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_created ON sessions(user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS audit_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
 event_type TEXT NOT NULL,
 ip_address TEXT NOT NULL,
 user_agent TEXT NOT NULL,
 created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_events_created ON audit_events(created_at DESC);
CREATE TABLE IF NOT EXISTS email_verification_codes (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 code_hash TEXT NOT NULL,
 expires_at INTEGER NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS email_verification_codes_user_created ON email_verification_codes(user_id,created_at);
CREATE TABLE IF NOT EXISTS password_reset_codes (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 channel TEXT NOT NULL,
 code_hash TEXT NOT NULL,
 expires_at INTEGER NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS password_reset_codes_user_created ON password_reset_codes(user_id, channel, created_at);
CREATE TABLE IF NOT EXISTS phone_verification_codes (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 phone_number TEXT NOT NULL,
 code_hash TEXT NOT NULL,
 expires_at INTEGER NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS phone_verification_codes_user_created ON phone_verification_codes(user_id, created_at);
CREATE TABLE IF NOT EXISTS sms_delivery_limits (
 phone_number TEXT PRIMARY KEY,
 window_started_at INTEGER NOT NULL,
 request_count INTEGER NOT NULL,
 last_requested_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mpesa_payments (
 id TEXT PRIMARY KEY,
 user_id INTEGER NOT NULL REFERENCES users(id),
 idempotency_key TEXT NOT NULL,
 amount_kes INTEGER NOT NULL,
 phone_number TEXT NOT NULL,
 account_reference TEXT NOT NULL,
 merchant_request_id TEXT,
 checkout_request_id TEXT UNIQUE,
 status TEXT NOT NULL,
 callback_received_at INTEGER,
 callback_merchant_request_id TEXT,
 callback_result_code INTEGER,
 callback_result_desc TEXT,
 callback_amount INTEGER,
 callback_receipt TEXT,
 callback_phone_number TEXT,
 query_result_code INTEGER,
 query_result_desc TEXT,
 last_query_at INTEGER,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 UNIQUE(user_id,idempotency_key)
);
CREATE INDEX IF NOT EXISTS mpesa_payments_user_created ON mpesa_payments(user_id,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS mpesa_one_active_payment_per_user
 ON mpesa_payments(user_id) WHERE status IN ('initiating','pending','review');
CREATE TABLE IF NOT EXISTS mpesa_callbacks (
 checkout_request_id TEXT PRIMARY KEY,
 merchant_request_id TEXT NOT NULL,
 result_code INTEGER,
 result_desc TEXT NOT NULL,
 amount_kes INTEGER,
 receipt TEXT NOT NULL,
 phone_number TEXT NOT NULL,
 received_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS wallet_ledger (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL REFERENCES users(id),
 payment_id TEXT NOT NULL UNIQUE REFERENCES mpesa_payments(id),
 amount_kes INTEGER NOT NULL CHECK(amount_kes>0),
 created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS wallet_adjustments (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL REFERENCES users(id),
 reference_type TEXT NOT NULL CHECK(reference_type IN ('withdrawal','refund')),
 reference_id TEXT NOT NULL,
 entry_type TEXT NOT NULL CHECK(entry_type IN ('hold','release')),
 amount_delta INTEGER NOT NULL CHECK(amount_delta<>0),
 created_at INTEGER NOT NULL,
 UNIQUE(reference_type,reference_id,entry_type)
);
CREATE TABLE IF NOT EXISTS withdrawal_requests (
 id TEXT PRIMARY KEY,
 user_id INTEGER NOT NULL REFERENCES users(id),
 idempotency_key TEXT NOT NULL,
 amount_kes INTEGER NOT NULL CHECK(amount_kes>0),
 phone_number TEXT NOT NULL,
 status TEXT NOT NULL,
 conversation_id TEXT,
 originator_conversation_id TEXT,
 result_code INTEGER,
 result_desc TEXT,
 receipt TEXT,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 UNIQUE(user_id,idempotency_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS withdrawal_originator_unique
 ON withdrawal_requests(originator_conversation_id) WHERE originator_conversation_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS withdrawal_one_active_per_user
 ON withdrawal_requests(user_id) WHERE status IN ('pending_admin','initiating','processing','review');
CREATE INDEX IF NOT EXISTS withdrawal_requests_user_created
 ON withdrawal_requests(user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS refund_requests (
 id TEXT PRIMARY KEY,
 payment_id TEXT NOT NULL REFERENCES mpesa_payments(id),
 user_id INTEGER NOT NULL REFERENCES users(id),
 amount_kes INTEGER NOT NULL CHECK(amount_kes>0),
 phone_number TEXT NOT NULL,
 original_receipt TEXT NOT NULL,
 status TEXT NOT NULL,
 conversation_id TEXT,
 originator_conversation_id TEXT,
 result_code INTEGER,
 result_desc TEXT,
 receipt TEXT,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS refund_originator_unique
 ON refund_requests(originator_conversation_id) WHERE originator_conversation_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS refund_one_active_per_payment
 ON refund_requests(payment_id) WHERE status IN ('initiating','processing','review');
CREATE INDEX IF NOT EXISTS refund_requests_payment_created
 ON refund_requests(payment_id,created_at DESC);
CREATE TABLE IF NOT EXISTS mpesa_operation_callbacks (
 operation_type TEXT NOT NULL CHECK(operation_type IN ('withdrawal','refund')),
 callback_kind TEXT NOT NULL CHECK(callback_kind IN ('result','timeout')),
 originator_conversation_id TEXT NOT NULL,
 conversation_id TEXT NOT NULL,
 result_code INTEGER,
 result_desc TEXT NOT NULL,
 amount_kes INTEGER,
 receipt TEXT NOT NULL,
 receiver_name TEXT NOT NULL,
 received_at INTEGER NOT NULL,
 PRIMARY KEY(operation_type,callback_kind,originator_conversation_id)
);
CREATE TABLE IF NOT EXISTS support_tickets (
 id TEXT PRIMARY KEY,
 user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
 customer_name TEXT NOT NULL,
 customer_email TEXT NOT NULL,
 customer_phone TEXT NOT NULL DEFAULT '',
 category TEXT NOT NULL,
 subject TEXT NOT NULL,
 message TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','answered','resolved')),
 admin_reply TEXT,
 replied_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
 replied_at INTEGER,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS support_tickets_user_idx ON support_tickets(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS support_tickets_status_idx ON support_tickets(status, created_at DESC);
`);
// One-time conversion from the old virtual-credit build: discard all simulated
// balances and round history. No practice credits are represented as cash.
db.exec(`CREATE TABLE IF NOT EXISTS app_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);`);
const walletMigration = db.prepare("SELECT name FROM app_migrations WHERE name='zero-legacy-practice-wallets'").get();
if (!walletMigration) {
  const migrate = db.transaction(() => {
    db.prepare("UPDATE users SET credits=0").run();
    db.prepare("DELETE FROM active_rounds").run();
    db.prepare("DELETE FROM rounds").run();
    db.prepare("INSERT INTO app_migrations(name) VALUES('zero-legacy-practice-wallets')").run();
  });
  migrate();
}
const findUser = db.prepare("SELECT id,name,email,email_verified_at,password_hash,phone_verified_at,session_version,mfa_enabled,role,credits,demo_pts,created_at FROM users WHERE email=?");
const publicUser = u => ({ id:u.id, name:u.name, email:u.email, emailVerified:Boolean(u.email_verified_at), role:u.role, credits:u.credits, demoPts:u.demo_pts ?? 10000, phoneVerified:Boolean(u.phone_verified_at), createdAt:u.created_at });

function signToken(user) {
  return crypto.randomBytes(32).toString("base64url");
}
function sessionTokenHash(token) {
  return crypto.createHmac("sha256",SECRET).update("session:"+token).digest("hex");
}
function verifyToken(token) {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const hash=sessionTokenHash(token);
  const row=db.prepare(`SELECT s.id AS session_id,s.expires_at,s.last_seen_at,
    u.id,u.name,u.email,u.phone_number,u.phone_verified_at,u.email_verified_at,
    u.session_version,u.mfa_enabled,u.role,u.credits,u.demo_pts,u.created_at
    FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.id=? AND s.session_version=u.session_version`).get(hash);
  if (!row || row.expires_at<Date.now()) {
    if(row) db.prepare("DELETE FROM sessions WHERE id=?").run(hash);
    return null;
  }
  if(Date.now()-row.last_seen_at>5*60*1000) {
    db.prepare("UPDATE sessions SET last_seen_at=? WHERE id=?").run(Date.now(),hash);
  }
  return row;
}
function auth(req,res,next) {
  const user = verifyToken(req.cookies.skyline_session);
  if (!user) return res.status(401).json({ error:"Please sign in to continue." });
  req.user = user;
  req.sessionId = user.session_id;
  next();
}
function admin(req,res,next) {
  if (req.user.role !== "admin") return res.status(403).json({error:"Administrator access required."});
  audit(req,"admin.access");
  next();
}
function setSession(res,user,req) {
  const token=signToken(user);
  const now=Date.now();
  const expiresAt=now+(user.role==="admin"?8:24)*60*60*1000;
  db.prepare(`INSERT INTO sessions(id,user_id,session_version,created_at,expires_at,last_seen_at,ip_address,user_agent)
    VALUES(?,?,?,?,?,?,?,?)`).run(
    sessionTokenHash(token),user.id,user.session_version,now,expiresAt,now,
    String(req.ip||"").slice(0,64),String(req.get("user-agent")||"").slice(0,512)
  );
  res.cookie("skyline_session", token, {
    httpOnly:true, sameSite:"lax", secure:NODE_ENV==="production",
    maxAge:expiresAt-now, path:"/"
  });
  return token;
}
function audit(req,eventType,userId=req.user?.id) {
  db.prepare("INSERT INTO audit_events(user_id,event_type,ip_address,user_agent,created_at) VALUES(?,?,?,?,?)")
    .run(userId||null,eventType,String(req.ip||"").slice(0,64),String(req.get("user-agent")||"").slice(0,512),Date.now());
}
function encryptMfaSecret(secret) {
  if(!MFA_ENCRYPTION_KEY) throw new Error("MFA_ENCRYPTION_KEY is not configured.");
  const iv=crypto.randomBytes(12);
  const cipher=crypto.createCipheriv("aes-256-gcm",Buffer.from(MFA_ENCRYPTION_KEY,"hex"),iv);
  const encrypted=Buffer.concat([cipher.update(secret,"utf8"),cipher.final()]);
  return [iv.toString("hex"),cipher.getAuthTag().toString("hex"),encrypted.toString("hex")].join(".");
}
function decryptMfaSecret(value) {
  if(!MFA_ENCRYPTION_KEY) throw new Error("MFA_ENCRYPTION_KEY is not configured.");
  const [iv,tag,encrypted]=String(value||"").split(".");
  const decipher=crypto.createDecipheriv("aes-256-gcm",Buffer.from(MFA_ENCRYPTION_KEY,"hex"),Buffer.from(iv,"hex"));
  decipher.setAuthTag(Buffer.from(tag,"hex"));
  return Buffer.concat([decipher.update(Buffer.from(encrypted,"hex")),decipher.final()]).toString("utf8");
}
const BASE32="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Encode(buffer) {
  let bits=0,value=0,result="";
  for(const byte  of buffer){
    value=(value<<8)|byte;bits+=8;
    while(bits>=5){result+=BASE32[(value>>>(bits-5))&31];bits-=5;}
  }
  if(bits)result+=BASE32[(value<<(5-bits))&31];
  return result;
}
function base32Decode(text) {
  let bits=0,value=0;
  const result=[];
  for(const char of text){
    const index=BASE32.indexOf(char);
    if(index<0)throw new Error("Invalid authenticator secret.");
    value=(value<<5)|index;bits+=5;
    if(bits>=8){result.push((value>>>(bits-8))&255);bits-=8;}
  }
  return Buffer.from(result);
}
function verifyTotp(secret,token,now=Date.now()) {
  if(!/^\d{6}$/.test(String(token||"")))return false;
  const key=base32Decode(secret);
  const provided=Buffer.from(String(token));
  for(let offset=-1;offset<=1;offset++){
    const counter=BigInt(Math.floor(now/30000)+offset);
    const message=Buffer.alloc(8);
    message.writeBigUInt64BE(counter);
    const digest=crypto.createHmac("sha1",key).update(message).digest();
    const index=digest[digest.length-1]&15;
    const value=(digest.readUInt32BE(index)&0x7fffffff)%1000000;
    if(crypto.timingSafeEqual(provided,Buffer.from(String(value).padStart(6,"0"))))return true;
  }
  return false;
}
function setAdminChallenge(res,userId,purpose) {
  const payload=Buffer.from(JSON.stringify({id:userId,purpose,exp:Date.now()+5*60*1000})).toString("base64url");
  const signature=crypto.createHmac("sha256",SECRET).update("admin-challenge:"+payload).digest("base64url");
  res.cookie("skyline_admin_challenge",`${payload}.${signature}`,{
    httpOnly:true,sameSite:"strict",secure:NODE_ENV==="production",maxAge:5*60*1000,path:"/"
  });
}
function readAdminChallenge(req,purpose) {
  const token=String(req.cookies.skyline_admin_challenge||"");
  const [payload,signature,...extra]=token.split(".");
  if(!payload||!signature||extra.length)return null;
  const expected=crypto.createHmac("sha256",SECRET).update("admin-challenge:"+payload).digest();
  const actual=Buffer.from(signature,"base64url");
  if(actual.length!==expected.length||!crypto.timingSafeEqual(expected,actual))return null;
  try{
    const challenge=JSON.parse(Buffer.from(payload,"base64url").toString());
    if(challenge.purpose!==purpose||challenge.exp<Date.now())return null;
    return db.prepare("SELECT id,name,email,role,mfa_enabled,mfa_secret_encrypted,mfa_pending_secret_encrypted,session_version FROM users WHERE id=? AND role='admin'").get(challenge.id)||null;
  }catch{return null;}
}
function clearAdminChallenge(res) {
  res.clearCookie("skyline_admin_challenge",{path:"/",sameSite:"strict",secure:NODE_ENV==="production",httpOnly:true});
}
const redisClient=redisUrl?createClient({url:redisUrl}):null;
if(redisClient)redisClient.on("error",error=>console.error("Redis rate-limit store error:",error.message));
function createLimiter(name,limit) {
  return rateLimit({
    windowMs:15*60*1000,limit,standardHeaders:true,legacyHeaders:false,
    ...(redisClient?{store:new RedisStore({
      prefix:`morebets:${name}:`,
      sendCommand:(...args)=>redisClient.sendCommand(args)
    })}:{})
  });
}
const authLimiter = createLimiter("auth",12);
const recoveryLimiter = createLimiter("recovery",5);
const phoneVerificationLimiter = createLimiter("phone-verification",5);
const emailVerificationLimiter = createLimiter("email-verification",5);
const mfaLimiter = createLimiter("admin-mfa",5);
const paymentLimiter = createLimiter("nexuspay-payments",10);
const paymentStatusLimiter = createLimiter("nexuspay-status",40);
const financialActionLimiter = createLimiter("financial-actions",10);
app.use(helmet({ contentSecurityPolicy: { directives: {
  defaultSrc:["'self'"], scriptSrc:["'self'"], styleSrc:["'self'","'unsafe-inline'"],
  imgSrc:["'self'","data:"], connectSrc:["'self'"], objectSrc:["'none'"], upgradeInsecureRequests:null
}}}));
app.use(express.json({limit:"20kb",verify:(req,_res,buf)=>{req.rawBody=buf.toString("utf8");}}));
app.use(cookieParser());
app.use((req,res,next)=>{
  if (!req.path.startsWith("/api/") || !["POST","PUT","PATCH","DELETE"].includes(req.method)) return next();
  if([
    "/api/payments/nexuspay/webhook",
    "/api/payments/nexuspay/b2c-webhook",
    "/api/payments/nexerpay/webhook"
  ].includes(req.path))return next();
  if (!ALLOWED_ORIGINS.has(req.get("Origin"))) return res.status(403).json({error:"Request origin is not allowed."});
  next();
});
app.use(express.static(path.join(__dirname,"public")));

app.post("/api/auth/register",authLimiter,async(req,res)=>{
  const name=String(req.body.name||"").trim();
  const email=String(req.body.email||"").trim().toLowerCase();
  const password=String(req.body.password||"");
  const rawPhone=String(req.body.phone||"").trim();
  let savedPhone=null;
  if(rawPhone){
    try{ savedPhone=`+${nexuspay.normalizeKenyanMpesaPhone(rawPhone)}`; }
    catch{ return res.status(400).json({error:"Enter a valid Kenyan M-Pesa number (e.g. 0712345678 or +254712345678)."}); }
  }
  if(name.length<2 || name.length>48) return res.status(400).json({error:"Name must be 2–48 characters."});
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length>120) return res.status(400).json({error:"Enter a valid email address."});
  if(password.length<10 || password.length>72) return res.status(400).json({error:"Password must be 10–72 characters."});
  if(findUser.get(email)) return res.status(409).json({error:"An account with that email already exists."});
  const hash=await bcrypt.hash(password,12);
  const info=db.prepare("INSERT INTO users(name,email,phone_number,password_hash,credits,demo_pts) VALUES(?,?,?,?,0,10000)").run(name,email,savedPhone,hash);
  const user=db.prepare("SELECT id,name,email,phone_number,phone_verified_at,session_version,role,credits,demo_pts,created_at FROM users WHERE id=?").get(info.lastInsertRowid);
  setSession(res,user,req); res.status(201).json({user:publicUser(user)});
});
app.post("/api/auth/login",authLimiter,async(req,res)=>{
  const email=String(req.body.email||"").trim().toLowerCase();
  const password=String(req.body.password||"");
  const user=findUser.get(email);
  if(!user || password.length>72 || !(await bcrypt.compare(password,user.password_hash))) return res.status(401).json({error:"Email or password is incorrect."});
  audit(req,"auth.login",user.id);
  setSession(res,user,req); res.json({user:publicUser(user)});
});
app.post("/api/auth/logout",(req,res)=>{
  const token=String(req.cookies.skyline_session||"");
  if(token) db.prepare("DELETE FROM sessions WHERE id=?").run(sessionTokenHash(token));
  res.clearCookie("skyline_session",{path:"/",sameSite:"lax",secure:NODE_ENV==="production",httpOnly:true});
  audit(req,"auth.logout");
  res.json({ok:true});
});
app.get("/api/auth/me",auth,(req,res)=>res.json({user:publicUser(req.user)}));
app.post("/api/auth/change-password",authLimiter,auth,async(req,res)=>{
 const current=String(req.body.currentPassword||"");
 const next=String(req.body.newPassword||"");
 if(next.length<10||next.length>72)return res.status(400).json({error:"New password must be 10–72 characters."});
 const row=db.prepare("SELECT password_hash FROM users WHERE id=?").get(req.user.id);
 if(!row||!(await bcrypt.compare(current,row.password_hash)))return res.status(400).json({error:"Current password is incorrect."});
 const hash=await bcrypt.hash(next,12);
 const changed=db.prepare("UPDATE users SET password_hash=?,session_version=session_version+1 WHERE id=? AND password_hash=?").run(hash,req.user.id,row.password_hash);
 if(!changed.changes)return res.status(409).json({error:"Password changed during this request. Please sign in again."});
 const user=db.prepare("SELECT id,name,email,phone_verified_at,session_version,role,credits,created_at FROM users WHERE id=?").get(req.user.id);
 setSession(res,user,req);
 audit(req,"auth.password_change");
 res.json({ok:true,message:"Password updated successfully."});
});

function normalizeRecoveryIdentifier(channel, identifier) {
  const value=String(identifier||"").trim();
  if(channel==="email") {
    const email=value.toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length<=120 ? email : null;
  }
  if(channel==="phone") {
    const compact=value.replace(/[\s-]/g,"");
    if(/^0(7|1)\d{8}$/.test(compact)) return `+254${compact.slice(1)}`;
    if(/^254(7|1)\d{8}$/.test(compact)) return `+${compact}`;
    return /^\+[1-9]\d{7,14}$/.test(compact) ? compact : null;
  }
  return null;
}
function recoveryCodeHash(code) {
  return crypto.createHmac("sha256",SECRET).update("password-reset:"+code).digest("hex");
}
function phoneVerificationCodeHash(code) {
  return crypto.createHmac("sha256",SECRET).update("phone-verification:"+code).digest("hex");
}
async function deliverSmsCode(destination, message) {
  // Option 1: Africa's Talking (popular in Kenya)
  const atKey=String(process.env.AFRICASTALKING_API_KEY||"").trim();
  const atUser=String(process.env.AFRICASTALKING_USERNAME||"").trim();
  if(atKey&&atUser) {
    const atBase=atUser.toLowerCase()==="sandbox"
      ?"https://api.sandbox.africastalking.com/version1/messaging"
      :"https://api.africastalking.com/version1/messaging";
    const params=new URLSearchParams({username:atUser,to:destination,message});
    const senderId=String(process.env.AFRICASTALKING_FROM||"").trim();
    if(senderId) params.set("from",senderId);
    const response=await fetch(atBase,{
      method:"POST",
      headers:{"apiKey":atKey,"Accept":"application/json","Content-Type":"application/x-www-form-urlencoded"},
      body:params,
      signal:AbortSignal.timeout(10000)
    });
    if(!response.ok) throw new Error(`Africa's Talking SMS returned HTTP ${response.status}.`);
    return;
  }
  // Option 2: Twilio
  const accountSid=process.env.TWILIO_ACCOUNT_SID;
  const authToken=process.env.TWILIO_AUTH_TOKEN;
  const from=process.env.TWILIO_FROM_NUMBER;
  if(!accountSid||!authToken||!from) throw new Error("SMS delivery is not configured.");
  const body=new URLSearchParams({To:destination,From:from,Body:message});
  const response=await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`,{
    method:"POST",
    headers:{"Authorization":"Basic "+Buffer.from(`${accountSid}:${authToken}`).toString("base64"),"Content-Type":"application/x-www-form-urlencoded"},
    body,
    signal:AbortSignal.timeout(10000)
  });
  if(!response.ok) throw new Error(`SMS provider returned HTTP ${response.status}.`);
}
function reserveSmsDelivery(phone, now=Date.now()) {
  const reserve=db.transaction(()=>{
    db.prepare("DELETE FROM sms_delivery_limits WHERE window_started_at<?").run(now-30*24*60*60*1000);
    const limit=db.prepare("SELECT window_started_at,request_count,last_requested_at FROM sms_delivery_limits WHERE phone_number=?").get(phone);
    if(limit&&now-limit.last_requested_at<60000) return false;
    if(limit&&now-limit.window_started_at<24*60*60*1000&&limit.request_count>=5) return false;
    if(!limit||now-limit.window_started_at>=24*60*60*1000){
      db.prepare(`INSERT INTO sms_delivery_limits(phone_number,window_started_at,request_count,last_requested_at)
        VALUES(?,?,1,?) ON CONFLICT(phone_number) DO UPDATE SET window_started_at=excluded.window_started_at,request_count=1,last_requested_at=excluded.last_requested_at`)
        .run(phone,now,now);
    }else{
      db.prepare("UPDATE sms_delivery_limits SET request_count=request_count+1,last_requested_at=? WHERE phone_number=?")
        .run(now,phone);
    }
    return true;
  });
  return reserve.immediate();
}
function parseEmailFrom(raw) {
  const s = String(raw || "").trim();
  const match = s.match(/^(.+?)\s*<([^>]+)>$/);
  if (match) return { name: match[1].trim(), email: match[2].trim() };
  return { name: String(process.env.OPERATOR_LEGAL_NAME || "MORE BETS"), email: s || String(process.env.ADMIN_EMAIL || "support@morebets.co.ke") };
}
function getEmailProviderStatus() {
  const brevoKey = String(process.env.BREVO_API_KEY || "").trim();
  const resendKey = String(process.env.RESEND_API_KEY || "").trim();
  const fromRaw = String(process.env.EMAIL_FROM || process.env.PASSWORD_RESET_FROM_EMAIL || "").trim();
  if (brevoKey) {
    const parsed = parseEmailFrom(fromRaw || process.env.ADMIN_EMAIL || "support@morebets.co.ke");
    return { configured: true, provider: "Brevo", from: `${parsed.name} <${parsed.email}>`, senderName: parsed.name, senderEmail: parsed.email };
  }
  if (resendKey) {
    const from = fromRaw || "MORE BETS <onboarding@resend.dev>";
    return { configured: true, provider: "Resend", from };
  }
  return { configured: false, provider: "None", from: "" };
}
async function sendTransactionalEmail({ to, subject, text }) {
  const brevoKey = String(process.env.BREVO_API_KEY || "").trim();
  if (brevoKey) {
    const info = getEmailProviderStatus();
    const response = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": brevoKey, "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({
        sender: { name: info.senderName, email: info.senderEmail },
        to: [{ email: to }],
        subject,
        textContent: text
      }),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      const errBody = await response.text().catch(() => "");
      throw new Error(`Brevo email API returned HTTP ${response.status}${errBody ? `: ${errBody.slice(0, 140)}` : ""}`);
    }
    return { provider: "Brevo" };
  }
  const resendKey = String(process.env.RESEND_API_KEY || "").trim();
  if (resendKey) {
    const from = String(process.env.EMAIL_FROM || process.env.PASSWORD_RESET_FROM_EMAIL || "MORE BETS <onboarding@resend.dev>").trim();
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": "Bearer " + resendKey, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject, text }),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      const errBody = await response.text().catch(() => "");
      throw new Error(`Resend email API returned HTTP ${response.status}${errBody ? `: ${errBody.slice(0, 140)}` : ""}`);
    }
    return { provider: "Resend" };
  }
  throw new Error("Email API is not configured. Add BREVO_API_KEY (free 300/day, no domain needed) or RESEND_API_KEY in .env.");
}
async function deliverRecoveryCode(channel, destination, code) {
  if(channel==="email") {
    const emailStatus = getEmailProviderStatus();
    if(!emailStatus.configured) {
      if(NODE_ENV!=="production") {
        console.log(`[DEV PASSWORD RESET] Email code for ${destination}: ${code}`);
        return;
      }
      throw new Error("Email recovery delivery is not configured (set BREVO_API_KEY or RESEND_API_KEY).");
    }
    await sendTransactionalEmail({
      to: destination,
      subject: "Your MORE BETS password reset code",
      text: `Your MORE BETS password reset code is ${code}. It expires in 10 minutes. If you did not request this, you can ignore this message.`
    });
    return;
  }
  const hasSms=Boolean((process.env.AFRICASTALKING_API_KEY&&process.env.AFRICASTALKING_USERNAME)||(process.env.TWILIO_ACCOUNT_SID&&process.env.TWILIO_AUTH_TOKEN&&process.env.TWILIO_FROM_NUMBER));
  if(!hasSms&&NODE_ENV!=="production") {
    console.log(`[DEV PASSWORD RESET] SMS code for ${destination}: ${code}`);
    return;
  }
  await deliverSmsCode(destination,`Your MORE BETS password reset code is ${code}. It expires in 10 minutes.`);
}
app.post("/api/auth/phone-verification/request",phoneVerificationLimiter,auth,async(req,res)=>{
  const phone=String(req.body.phone||"").trim();
  const currentPassword=String(req.body.currentPassword||"");
  if(!/^\+[1-9]\d{7,14}$/.test(phone)) return res.status(400).json({error:"Enter a phone number in international format, such as +254712345678."});
  const account=db.prepare("SELECT password_hash FROM users WHERE id=?").get(req.user.id);
  if(currentPassword.length>72||!account||!(await bcrypt.compare(currentPassword,account.password_hash))) {
    return res.status(401).json({error:"Enter your current password to verify a recovery phone."});
  }
  const taken=db.prepare("SELECT id FROM users WHERE phone_number=? AND id<>?").get(phone,req.user.id);
  if(taken) return res.status(409).json({error:"That phone number is already linked to another account."});
  if(req.user.phone_number===phone&&req.user.phone_verified_at) return res.status(409).json({error:"That phone number is already verified."});
  const now=Date.now();
  const recent=db.prepare("SELECT created_at FROM phone_verification_codes WHERE user_id=? ORDER BY created_at DESC LIMIT 1").get(req.user.id);
  if(recent&&now-recent.created_at<60000) return res.status(429).json({error:"Wait a minute before requesting another verification code."});
  if(!reserveSmsDelivery(phone,now)) return res.status(429).json({error:"SMS to this number is temporarily limited. Try again later."});
  const code=String(crypto.randomInt(0,1000000)).padStart(6,"0");
  const createdAt=now;
  db.prepare("DELETE FROM phone_verification_codes WHERE user_id=?").run(req.user.id);
  const info=db.prepare("INSERT INTO phone_verification_codes(user_id,phone_number,code_hash,expires_at,created_at) VALUES(?,?,?,?,?)")
    .run(req.user.id,phone,phoneVerificationCodeHash(code),createdAt+10*60*1000,createdAt);
  try{
    await deliverSmsCode(phone,`Your MORE BETS phone verification code is ${code}. It expires in 10 minutes.`);
  }catch(error){
    db.prepare("DELETE FROM phone_verification_codes WHERE id=?").run(info.lastInsertRowid);
    console.error("Phone verification code delivery failed:",error.message);
    return res.status(503).json({error:"Phone verification delivery is unavailable. Try again later."});
  }
  res.json({ok:true,message:"Verification code sent. It expires in 10 minutes."});
});
app.post("/api/auth/phone-verification/complete",phoneVerificationLimiter,auth,(req,res)=>{
  const phone=String(req.body.phone||"").trim();
  const code=String(req.body.code||"").trim();
  if(!/^\+[1-9]\d{7,14}$/.test(phone)) return res.status(400).json({error:"Enter a valid international phone number."});
  if(!/^\d{6}$/.test(code)) return res.status(400).json({error:"Enter the 6-digit verification code."});
  const challenge=db.prepare("SELECT id,code_hash,expires_at,attempts FROM phone_verification_codes WHERE user_id=? AND phone_number=?")
    .get(req.user.id,phone);
  const invalid=()=>res.status(400).json({error:"That verification code is invalid or expired. Request a new code and try again."});
  if(!challenge||challenge.expires_at<Date.now()||challenge.attempts>=5){
    if(challenge) db.prepare("DELETE FROM phone_verification_codes WHERE id=?").run(challenge.id);
    return invalid();
  }
  const expected=Buffer.from(challenge.code_hash,"hex");
  const actual=Buffer.from(phoneVerificationCodeHash(code),"hex");
  if(expected.length!==actual.length||!crypto.timingSafeEqual(expected,actual)){
    const update=db.prepare("UPDATE phone_verification_codes SET attempts=attempts+1 WHERE id=? AND attempts<5").run(challenge.id);
    if(!update.changes||challenge.attempts+1>=5) db.prepare("DELETE FROM phone_verification_codes WHERE id=?").run(challenge.id);
    return invalid();
  }
  const verifiedAt=Date.now();
  const finalize=db.transaction(()=>{
    const current=db.prepare("SELECT id FROM phone_verification_codes WHERE id=? AND user_id=? AND phone_number=? AND expires_at>=? AND attempts<5 AND code_hash=?")
      .get(challenge.id,req.user.id,phone,verifiedAt,challenge.code_hash);
    if(!current) return "invalid";
    const taken=db.prepare("SELECT id FROM users WHERE phone_number=? AND id<>?").get(phone,req.user.id);
    if(taken){
      db.prepare("DELETE FROM phone_verification_codes WHERE id=?").run(challenge.id);
      return "taken";
    }
    db.prepare("UPDATE users SET phone_number=?,phone_verified_at=? WHERE id=?").run(phone,verifiedAt,req.user.id);
    db.prepare("DELETE FROM phone_verification_codes WHERE user_id=?").run(req.user.id);
    return "verified";
  });
  let complete;
  try{
    complete=finalize();
  }catch(error){
    if(error.code==="SQLITE_CONSTRAINT_UNIQUE") return res.status(409).json({error:"That phone number is already linked to another account."});
    throw error;
  }
  if(complete==="taken") return res.status(409).json({error:"That phone number is already linked to another account."});
  if(complete!=="verified") return invalid();
  res.json({ok:true,message:"Phone number verified and enabled for SMS password recovery."});
});
app.post("/api/auth/forgot-password",recoveryLimiter,async(req,res)=>{
  const channel=String(req.body.channel||"");
  const identifier=normalizeRecoveryIdentifier(channel,req.body.identifier);
  if(!identifier) return res.status(400).json({error:"Enter a valid email address or international phone number."});
  const user=channel==="email"
    ? db.prepare("SELECT id,email FROM users WHERE email=?").get(identifier)
    : db.prepare("SELECT id,phone_number FROM users WHERE phone_number=?").get(identifier);
  const genericMessage="If an account matches those details and delivery is configured, a reset code will be sent.";
  if(!user) return res.json({ok:true,message:genericMessage});
  const recent=db.prepare("SELECT created_at FROM password_reset_codes WHERE user_id=? AND channel=? ORDER BY created_at DESC LIMIT 1").get(user.id,channel);
  if(recent && Date.now()-recent.created_at<60000) return res.json({ok:true,message:genericMessage});
  if(channel==="phone"&&!reserveSmsDelivery(identifier)) return res.json({ok:true,message:genericMessage});
  const code=String(crypto.randomInt(0,1000000)).padStart(6,"0");
  const createdAt=Date.now();
  db.prepare("DELETE FROM password_reset_codes WHERE user_id=? AND channel=?").run(user.id,channel);
  const insertCode=db.prepare("INSERT INTO password_reset_codes(user_id,channel,code_hash,expires_at,created_at) VALUES(?,?,?,?,?)");
  const info=insertCode.run(user.id,channel,recoveryCodeHash(code),createdAt+10*60*1000,createdAt);
  try {
    await deliverRecoveryCode(channel,channel==="email"?user.email:user.phone_number,code);
  } catch(error) {
    db.prepare("DELETE FROM password_reset_codes WHERE id=?").run(info.lastInsertRowid);
    console.error("Password recovery code delivery failed:",error.message);
  }
  res.json({ok:true,message:genericMessage});
});
app.post("/api/auth/reset-password",recoveryLimiter,async(req,res)=>{
  const channel=String(req.body.channel||"");
  const identifier=normalizeRecoveryIdentifier(channel,req.body.identifier);
  const code=String(req.body.code||"").trim();
  const password=String(req.body.newPassword||"");
  if(!identifier) return res.status(400).json({error:"Enter a valid email address or international phone number."});
  if(!/^\d{6}$/.test(code)) return res.status(400).json({error:"Enter the 6-digit reset code."});
  if(password.length<10||password.length>72) return res.status(400).json({error:"New password must be 10–72 characters."});
  const user=channel==="email"
    ? db.prepare("SELECT id FROM users WHERE email=?").get(identifier)
    : db.prepare("SELECT id FROM users WHERE phone_number=?").get(identifier);
  const reset=user && db.prepare("SELECT id,code_hash,expires_at,attempts FROM password_reset_codes WHERE user_id=? AND channel=?").get(user.id,channel);
  const invalid=()=>res.status(400).json({error:"That reset code is invalid or expired. Request a new code and try again."});
  if(!reset||reset.expires_at<Date.now()||reset.attempts>=5) {
    if(reset) db.prepare("DELETE FROM password_reset_codes WHERE id=?").run(reset.id);
    return invalid();
  } 
  const expected=Buffer.from(reset.code_hash,"hex");
  const actual=Buffer.from(recoveryCodeHash(code),"hex");
  if(expected.length!==actual.length||!crypto.timingSafeEqual(expected,actual)) {
    const update=db.prepare("UPDATE password_reset_codes SET attempts=attempts+1 WHERE id=? AND attempts<5").run(reset.id);
    if(!update.changes||reset.attempts+1>=5) db.prepare("DELETE FROM password_reset_codes WHERE id=?").run(reset.id);
    return invalid();
  }
  const hash=await bcrypt.hash(password,12);
  const complete=db.transaction(()=>{
    const current=db.prepare("SELECT id FROM password_reset_codes WHERE id=? AND user_id=? AND expires_at>=? AND attempts<5 AND code_hash=?")
      .get(reset.id,user.id,Date.now(),reset.code_hash);
    if(!current) return false;
    db.prepare("UPDATE users SET password_hash=?,session_version=session_version+1 WHERE id=?").run(hash,user.id);
    db.prepare("DELETE FROM password_reset_codes WHERE user_id=?").run(user.id);
    return true;
  })();
  if(!complete) return invalid();
  res.json({ok:true,message:"Password updated. You can now sign in with your new password."});
});

function paymentPublic(row) {
  return {
    id:row.id,
    amount:row.amount_kes,
    status:row.status,
    createdAt:row.created_at,
    updatedAt:row.updated_at,
    receipt:row.status==="succeeded"?row.callback_receipt:null,
    message:row.status==="succeeded"?"Deposit confirmed and added to your wallet."
      :row.status==="failed"?"M-Pesa did not complete this payment."
      :row.status==="review"?"Payment status is being checked. Do not retry until this request is resolved."
      :row.status==="initiating"?"Sending STK Push request."
      :"STK Push sent. Approve the prompt on your phone."
  };
}
function applyNexusPayUpdate(payment, parsed) {
  if (!payment || !parsed || !["initiating", "pending", "review"].includes(payment.status)) {
    return payment;
  }
  const now = Date.now();
  let nextStatus = payment.status === "initiating" ? "pending" : payment.status;
  let reason = parsed.resultDesc || payment.query_result_desc || "Waiting for M-Pesa confirmation.";

  if (parsed.status === "completed") {
    if (parsed.amountKes !== null && parsed.amountKes < payment.amount_kes) {
      nextStatus = "review";
      reason = "Nexus Pay confirmation amount did not match the requested deposit.";
    } else {
      nextStatus = "succeeded";
      reason = parsed.resultDesc || "Nexus Pay confirmed the M-Pesa deposit.";
    }
  } else if (parsed.status === "failed") {
    nextStatus = "failed";
    reason = parsed.resultDesc || "M-Pesa payment was cancelled or failed.";
  }

  const finalize = db.transaction(() => {
    const current = db.prepare("SELECT status FROM mpesa_payments WHERE id=?").get(payment.id);
    if (!current || ["succeeded", "failed"].includes(current.status)) return;
    if (nextStatus === "succeeded") {
      const inserted = db.prepare("INSERT OR IGNORE INTO wallet_ledger(user_id,payment_id,amount_kes,created_at) VALUES(?,?,?,?)")
        .run(payment.user_id, payment.id, payment.amount_kes, now);
      if (inserted.changes) {
        db.prepare("UPDATE users SET credits=credits+? WHERE id=?").run(payment.amount_kes, payment.user_id);
      }
    }
    db.prepare(`UPDATE mpesa_payments SET status=?,callback_received_at=COALESCE(callback_received_at,?),
      callback_result_code=COALESCE(?,callback_result_code),callback_result_desc=?,
      callback_amount=COALESCE(?,callback_amount),callback_receipt=COALESCE(NULLIF(?,''),callback_receipt),
      query_result_desc=?,last_query_at=?,updated_at=? WHERE id=?`).run(
      nextStatus, now, parsed.resultCode, reason.slice(0, 256),
      parsed.amountKes, parsed.receipt || "", reason.slice(0, 256), now, now, payment.id
    );
  });
  finalize();
  if (nextStatus === "succeeded" || nextStatus === "failed") {
    audit({ ip: "", get: () => "" }, `payment.${nextStatus}`, payment.user_id);
  }
  return db.prepare("SELECT * FROM mpesa_payments WHERE id=?").get(payment.id);
}

async function queryNexusPayPayment(paymentId) {
  const payment = db.prepare("SELECT * FROM mpesa_payments WHERE id=?").get(paymentId);
  if (!payment || payment.status !== "pending" || !payment.checkout_request_id) return payment;
  const settings = nexuspay.getSettings();
  if (!settings.enabled) return payment;
  const parsed = await nexuspay.queryPaymentStatus(settings, payment.checkout_request_id);
  db.prepare("UPDATE mpesa_payments SET last_query_at=?,updated_at=? WHERE id=?").run(Date.now(), Date.now(), payment.id);
  if (!parsed || parsed.status === "pending") {
    return db.prepare("SELECT * FROM mpesa_payments WHERE id=?").get(payment.id);
  }
  return applyNexusPayUpdate(payment, parsed);
}
let nexerPayBridge;
try {
  nexerPayBridge = createNexerPayBridge(db, { appOrigin: APP_ORIGIN });
} catch (error) {
  console.error("Nexer Pay bridge configuration error:", error.message);
  process.exit(1);
}

app.get("/api/payments/config",auth,(req,res)=>{
  const settings=nexuspay.getSettings();
  res.json({
    provider:"nexuspay",
    enabled:settings.enabled,
    minimum:settings.minimum,
    maximum:settings.maximum,
    withdrawalEnabled:settings.b2cEnabled,
    refundEnabled:false,
    withdrawalMinimum:settings.withdrawalMinimum,
    withdrawalMaximum:settings.withdrawalMaximum,
    withdrawalDailyMaximum:settings.withdrawalDailyMaximum,
    phoneVerified:Boolean(req.user.phone_verified_at),
    phoneNumber:req.user.phone_number||null,
    environment:settings.environment,
    nexerPay:nexerPayBridge.getPublicConfig()
  });
});
app.get("/api/payments/nexerpay",auth,(req,res)=>{
  res.json({deposits:nexerPayBridge.listUserDeposits(req.user.id)});
});
app.post("/api/payments/nexerpay/initiate",paymentLimiter,auth,async(req,res)=>{
  const result=await nexerPayBridge.initiateDeposit(req.user,{amount:req.body?.amount});
  if(result.error)return res.status(400).json({error:result.error});
  audit(req,"payment.nexerpay_initiated");
  res.status(201).json(result);
});
app.post("/api/payments/nexerpay/:id/verify",paymentStatusLimiter,auth,async(req,res)=>{
  const result=await nexerPayBridge.verifyDeposit(req.user.id,req.params.id);
  if(result.error)return res.status(400).json({error:result.error});
  if(result.credited)audit(req,"payment.nexerpay_credited");
  res.json(result);
});
app.post("/api/payments/nexerpay/webhook",(req,res)=>{
  const result=nexerPayBridge.handleWebhook({
    rawBody:req.rawBody||JSON.stringify(req.body||{}),
    signatureHeader:req.get("X-NexerPay-Signature")||"",
    payload:req.body
  });
  if(result.error)return res.status(result.status||400).json({error:result.error});
  if(result.credited)audit(req,"payment.nexerpay_webhook_credited",result.deposit?.userId||null);
  res.json({ok:true,credited:Boolean(result.credited)});
});
function expireStalePayments(userId) {
  const cutoff = Date.now() - 3 * 60 * 1000;
  db.prepare(`UPDATE mpesa_payments SET status='failed',query_result_desc='M-Pesa request timed out. You can try again.',updated_at=?
    WHERE user_id=? AND status IN ('initiating','pending') AND created_at<?`).run(Date.now(), userId, cutoff);
}
app.get("/api/payments",auth,(req,res)=>{
  expireStalePayments(req.user.id);
  const payments=db.prepare("SELECT * FROM mpesa_payments WHERE user_id=? ORDER BY created_at DESC LIMIT 10").all(req.user.id);
  res.json({payments:payments.map(paymentPublic)});
});
app.post("/api/payments/stk-push",paymentLimiter,auth,async(req,res)=>{
  expireStalePayments(req.user.id);
  const settings=nexuspay.getSettings();
  if(!settings.enabled)return res.status(503).json({error:"Makamesco Nexus Pay deposits are disabled. Add NEXUSPAY_SECRET_KEY and set NEXUSPAY_ENABLED=true in .env."});
  const amount=Number(req.body.amount);
  if(!Number.isSafeInteger(amount)||amount<settings.minimum||amount>settings.maximum) {
    return res.status(400).json({error:`Enter a whole KSh amount from ${settings.minimum} to ${settings.maximum}.`});
  }
  const rawPhone=String(req.body.phone||req.user.phone_number||"").trim();
  let phone;
  try{phone=nexuspay.normalizeKenyanMpesaPhone(rawPhone);}
  catch(error){return res.status(400).json({error:error.message});}
  const idempotencyKey=String(req.get("Idempotency-Key")||"");
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
    return res.status(400).json({error:"A valid Idempotency-Key is required."});
  }
  const previous=db.prepare("SELECT * FROM mpesa_payments WHERE user_id=? AND idempotency_key=?").get(req.user.id,idempotencyKey);
  if(previous)return res.status(200).json({payment:paymentPublic(previous)});
  const paymentId=crypto.randomUUID();
  const accountReference=`MB${paymentId.replace(/-/g,"").slice(0,10).toUpperCase()}`;
  const now=Date.now();
  try{
    db.prepare(`INSERT INTO mpesa_payments(id,user_id,idempotency_key,amount_kes,phone_number,account_reference,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,'initiating',?,?)`).run(
      paymentId,req.user.id,idempotencyKey,amount,`+${phone}`,accountReference,now,now
    );
  }catch(error){
    if(error.code==="SQLITE_CONSTRAINT_UNIQUE"){
      const active=db.prepare("SELECT * FROM mpesa_payments WHERE user_id=? AND status IN ('initiating','pending','review') ORDER BY created_at DESC LIMIT 1").get(req.user.id);
      if(active)return res.status(409).json({error:"You already have a deposit request in progress.",payment:paymentPublic(active)});
    }
    throw error;
  }
  audit(req,"payment.nexuspay_stk_requested");
  try{
    const webhookUrl=settings.callbackUrl||(APP_ORIGIN.startsWith("https://")
      ?`${APP_ORIGIN}/api/payments/nexuspay/webhook${settings.webhookToken?`?token=${encodeURIComponent(settings.webhookToken)}`:""}`
      :"");
    const response=await nexuspay.initiateStkPush(settings,{
      amount,phone,accountReference,transactionDesc:"MORE BETS Deposit",callbackUrl:webhookUrl||undefined
    });
    if(!response.ok||!response.checkoutRequestId){
      db.prepare("UPDATE mpesa_payments SET status='failed',query_result_desc=?,updated_at=? WHERE id=?")
        .run(String(response.description||"Nexus Pay rejected the STK request.").slice(0,256),Date.now(),paymentId);
      audit(req,"payment.nexuspay_stk_rejected");
      return res.status(502).json({error:response.description||"Nexus Pay could not start the M-Pesa prompt. Check your secret key and phone number."});
    }
    db.prepare(`UPDATE mpesa_payments SET status='pending',checkout_request_id=?,merchant_request_id=?,
      query_result_desc=?,updated_at=? WHERE id=?`).run(
      response.checkoutRequestId,response.merchantRequestId||null,String(response.description||"STK Push sent via Nexus Pay.").slice(0,256),Date.now(),paymentId
    );
    const saved=db.prepare("SELECT * FROM mpesa_payments WHERE id=?").get(paymentId);
    res.status(202).json({payment:paymentPublic(saved)});
  }catch(error){
    console.error("Nexus Pay STK request failed:",error.message);
    if(error.safeToRetry){
      db.prepare("UPDATE mpesa_payments SET status='failed',query_result_desc=?,updated_at=? WHERE id=?")
        .run(String(error.message||"Nexus Pay rejected the request.").slice(0,256),Date.now(),paymentId);
      audit(req,"payment.nexuspay_stk_rejected");
      return res.status(502).json({error:error.message||"Nexus Pay could not start the M-Pesa prompt."});
    }
    db.prepare("UPDATE mpesa_payments SET status='review',query_result_desc=?,updated_at=? WHERE id=?")
      .run("Payment request outcome is uncertain; check status before retrying.",Date.now(),paymentId);
    audit(req,"payment.nexuspay_stk_uncertain");
    return res.status(202).json({payment:paymentPublic(db.prepare("SELECT * FROM mpesa_payments WHERE id=?").get(paymentId))});
  }
});
app.get("/api/payments/:id",auth,paymentStatusLimiter,async(req,res)=>{
  const payment=db.prepare("SELECT * FROM mpesa_payments WHERE id=? AND user_id=?").get(req.params.id,req.user.id);
  if(!payment)return res.status(404).json({error:"Payment not found."});
  let current=payment;
  if(payment.status==="pending"&&payment.checkout_request_id&&
     (!payment.last_query_at||Date.now()-payment.last_query_at>8000)){
    try{current=await queryNexusPayPayment(payment.id);}
    catch(error){console.error("Nexus Pay status check failed:",error.message);}
  }
  res.json({payment:paymentPublic(current)});
});
app.post("/api/payments/nexuspay/webhook",(req,res)=>{
  let settings;
  try{settings=nexuspay.getSettings();}
  catch{return res.status(503).json({error:"Nexus Pay webhook is not configured."});}
  const okSig=nexuspay.verifyWebhookRequest({
    rawBody:req.rawBody||JSON.stringify(req.body||{}),
    headers:req.headers,
    queryToken:String(req.query.token||""),
    settings
  });
  if(!okSig)return res.status(403).json({error:"Invalid Nexus Pay webhook signature."});
  const parsed=nexuspay.parseWebhookPayload(req.body);
  if(!parsed)return res.status(400).json({error:"Invalid Nexus Pay webhook payload."});
  let payment=null;
  if(parsed.checkoutRequestId){
    payment=db.prepare("SELECT * FROM mpesa_payments WHERE checkout_request_id=?").get(parsed.checkoutRequestId);
  }
  if(!payment&&parsed.accountReference){
    payment=db.prepare("SELECT * FROM mpesa_payments WHERE account_reference=? ORDER BY created_at DESC LIMIT 1").get(parsed.accountReference);
  }
  if(payment){
    applyNexusPayUpdate(payment,parsed);
  }
  res.status(200).json({ok:true});
});

function withdrawalPublic(row) {
  return {
    id:row.id,
    amount:row.amount_kes,
    status:row.status,
    createdAt:row.created_at,
    updatedAt:row.updated_at,
    receipt:row.status==="succeeded"?row.receipt:null,
    message:row.status==="pending_admin"?"Request received and funds reserved, waiting for administrator approval."
      :row.status==="processing"?"M-Pesa payout is processing."
      :row.status==="review"?"Payout status needs manual checking. Your funds remain reserved."
      :row.status==="succeeded"?"M-Pesa payout completed."
      :row.status==="rejected"||row.status==="cancelled"||row.status==="failed"?"Payout was not completed; reserved funds were returned."
      :"Payout request is being submitted."
  };
}
function adjustment(tx,userId,referenceType,referenceId,entryType,amount,now) {
  const delta=entryType==="hold"?-amount:amount;
  const inserted=tx.prepare(`INSERT OR IGNORE INTO wallet_adjustments
    (user_id,reference_type,reference_id,entry_type,amount_delta,created_at) VALUES(?,?,?,?,?,?)`)
    .run(userId,referenceType,referenceId,entryType,delta,now);
  if(inserted.changes)tx.prepare("UPDATE users SET credits=credits+? WHERE id=?").run(delta,userId);
  return inserted.changes>0;
}
function releaseOperationHold(type,rowId,status,description,now=Date.now()) {
  const table=type==="withdrawal"?"withdrawal_requests":"refund_requests";
  const row=db.prepare(`SELECT id,user_id,amount_kes,status FROM ${table} WHERE id=?`).get(rowId);
  if(!row||["succeeded","failed","rejected","cancelled"].includes(row.status))return false;
  return db.transaction(()=>{
    const updated=db.prepare(`UPDATE ${table} SET status=?,result_desc=?,updated_at=? WHERE id=? AND status NOT IN ('succeeded','failed','rejected','cancelled')`)
      .run(status,description.slice(0,256),now,rowId);
    if(!updated.changes)return false;
    adjustment(db,row.user_id,type,row.id,"release",row.amount_kes,now);
    return true;
  })();
}
function confirmOperationSuccess(type,rowId,receipt,description) {
  const table=type==="withdrawal"?"withdrawal_requests":"refund_requests";
  return db.prepare(`UPDATE ${table} SET status='succeeded',receipt=?,result_desc=?,updated_at=?
    WHERE id=? AND status='review'`).run(receipt||null,description.slice(0,256),Date.now(),rowId).changes>0;
}
function operationRow(type,originatorId) {
  const table=type==="withdrawal"?"withdrawal_requests":"refund_requests";
  return db.prepare(`SELECT * FROM ${table} WHERE originator_conversation_id=?`).get(originatorId);
}
function applyOperationCallback(type,originatorId) {
  const table=type==="withdrawal"?"withdrawal_requests":"refund_requests";
  const callback=db.prepare(`SELECT * FROM mpesa_operation_callbacks
    WHERE operation_type=? AND originator_conversation_id=?
    ORDER BY CASE callback_kind WHEN 'result' THEN 0 ELSE 1 END LIMIT 1`).get(type,originatorId);
  const row=operationRow(type,originatorId);
  if(!callback||!row||["succeeded","failed","rejected","cancelled"].includes(row.status))return;
  const now=Date.now();
  if(callback.conversation_id!==row.conversation_id){
    db.prepare(`UPDATE ${table} SET status='review',result_desc=?,updated_at=? WHERE id=?`)
      .run("Provider callback conversation did not match the request.",now,row.id);
    return;
  }
  if(callback.callback_kind==="timeout"){
    db.prepare(`UPDATE ${table} SET status='review',result_desc=?,updated_at=?
      WHERE id=? AND status IN ('initiating','processing','review')`)
      .run("Provider callback timed out. Check your Nexus Pay dashboard before releasing or retrying.",now,row.id);
    return;
  }
  if(!Number.isInteger(callback.result_code)){
    db.prepare(`UPDATE ${table} SET status='review',result_desc=?,updated_at=? WHERE id=?`)
      .run("Provider returned an invalid transaction result.",now,row.id);
    return;
  }
  if(callback.result_code===0){
    const validReceipt=type!=="withdrawal"||/^[A-Z0-9]{8,12}$/.test(callback.receipt);
    const amountMatches=type!=="withdrawal"||callback.amount_kes===row.amount_kes;
    const expectedPhone=String(row.phone_number).replace(/\D/g,"");
    const receivedDigits=String(callback.receiver_name).replace(/\D/g,"");
    const receiverMatches=type!=="withdrawal"||receivedDigits.includes(expectedPhone);
    if(!validReceipt||!amountMatches||!receiverMatches){
      db.prepare(`UPDATE ${table} SET status='review',result_code=?,result_desc=?,updated_at=? WHERE id=?`)
        .run(callback.result_code,"Provider success callback details did not match the reserved payout.",now,row.id);
      return;
    }
    db.prepare(`UPDATE ${table} SET status='succeeded',result_code=?,result_desc=?,receipt=?,updated_at=?
      WHERE id=? AND status IN ('initiating','processing','review')`)
      .run(callback.result_code,callback.result_desc.slice(0,256),callback.receipt,now,row.id);
    audit({ip:"",get:()=>""},`${type}.succeeded`,row.user_id);
    return;
  }
  const result=db.transaction(()=>{
    const current=db.prepare(`SELECT status FROM ${table} WHERE id=?`).get(row.id);
    if(!current||["succeeded","failed","rejected","cancelled"].includes(current.status))return false;
    db.prepare(`UPDATE ${table} SET status='failed',result_code=?,result_desc=?,updated_at=? WHERE id=?`)
      .run(callback.result_code,callback.result_desc.slice(0,256),now,row.id);
    adjustment(db,row.user_id,type,row.id,"release",row.amount_kes,now);
    return true;
  })();
  if(result)audit({ip:"",get:()=>""},`${type}.failed`,row.user_id);
}
app.post("/api/payments/nexuspay/b2c-webhook",(req,res)=>{
  let settings;
  try{settings=nexuspay.getSettings();}
  catch{return res.status(503).json({error:"Nexus Pay B2C webhook is not configured."});}
  const okSig=nexuspay.verifyWebhookRequest({
    rawBody:req.rawBody||JSON.stringify(req.body||{}),
    headers:req.headers,
    queryToken:String(req.query.token||""),
    settings
  });
  if(!okSig)return res.status(403).json({error:"Invalid Nexus Pay webhook signature."});
  const parsed=nexuspay.parseB2CWebhookPayload(req.body);
  if(!parsed)return res.status(400).json({error:"Invalid Nexus Pay B2C webhook payload."});
  const row=db.prepare("SELECT * FROM withdrawal_requests WHERE originator_conversation_id=? OR conversation_id=? OR id=?")
    .get(parsed.reference,parsed.transactionId||parsed.reference,parsed.reference);
  if(row&&!["succeeded","failed","rejected","cancelled"].includes(row.status)){
    const now=Date.now();
    if(parsed.status==="succeeded"){
      db.prepare("UPDATE withdrawal_requests SET status='succeeded',result_code=?,result_desc=?,receipt=?,updated_at=? WHERE id=?")
        .run(parsed.resultCode,String(parsed.resultDesc||"Nexus Pay payout completed.").slice(0,256),parsed.receipt,now,row.id);
      audit(req,"withdrawal.succeeded",row.user_id);
    }else if(parsed.status==="failed"){
      releaseOperationHold("withdrawal",row.id,"failed",parsed.resultDesc||"Nexus Pay B2C payout failed.");
      audit(req,"withdrawal.failed",row.user_id);
    }
  }
  res.status(200).json({ok:true});
});

async function adminReauthenticate(req,res) {
  const password=String(req.body.currentPassword||"");
  const user=db.prepare("SELECT password_hash FROM users WHERE id=? AND role='admin'").get(req.user.id);
  if(!user||!password||password.length>72||!await bcrypt.compare(password,user.password_hash)){
    res.status(401).json({error:"Enter your current administrator password to authorize this financial action."});
    return false;
  }
  return true;
}
function validIdempotencyKey(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
app.get("/api/wallet/withdrawals",auth,(req,res)=>{
  const requests=db.prepare("SELECT * FROM withdrawal_requests WHERE user_id=? ORDER BY created_at DESC LIMIT 10").all(req.user.id);
  res.json({withdrawals:requests.map(withdrawalPublic)});
});
app.get("/api/wallet/refunds",auth,(req,res)=>{
  const refunds=db.prepare(`SELECT id,amount_kes,status,result_desc,created_at,updated_at,receipt
    FROM refund_requests WHERE user_id=? ORDER BY created_at DESC LIMIT 10`).all(req.user.id);
  res.json({refunds});
});
app.post("/api/wallet/withdrawals",paymentLimiter,auth,(req,res)=>{
  const settings=nexuspay.getSettings();
  if(!settings.b2cEnabled)return res.status(503).json({error:"M-Pesa withdrawals are not enabled yet. Set NEXUSPAY_B2C_ENABLED=true in .env when ready."});
  const rawPhone=String(req.body.phone||req.user.phone_number||"").trim();
  let mpesaPhone;
  try{mpesaPhone=nexuspay.normalizeKenyanMpesaPhone(rawPhone);}
  catch(error){return res.status(400).json({error:error.message});}
  const amount=Number(req.body.amount);
  if(!Number.isSafeInteger(amount)||amount<settings.withdrawalMinimum||amount>settings.withdrawalMaximum){
    return res.status(400).json({error:`Enter a whole KSh amount from ${settings.withdrawalMinimum} to ${settings.withdrawalMaximum}.`});
  }
  const key=String(req.get("Idempotency-Key")||"");
  if(!validIdempotencyKey(key))return res.status(400).json({error:"A valid Idempotency-Key is required."});
  const prior=db.prepare("SELECT * FROM withdrawal_requests WHERE user_id=? AND idempotency_key=?").get(req.user.id,key);
  if(prior)return res.status(200).json({withdrawal:withdrawalPublic(prior)});
  const id=crypto.randomUUID(),now=Date.now();
  try{
    const created=db.transaction(()=>{
      const active=db.prepare("SELECT id FROM withdrawal_requests WHERE user_id=? AND status IN ('pending_admin','initiating','processing','review')").get(req.user.id);
      if(active)return {error:"You already have an unresolved withdrawal request."};
      const daily=db.prepare(`SELECT COALESCE(SUM(amount_kes),0) AS total FROM withdrawal_requests
        WHERE user_id=? AND created_at>=? AND status NOT IN ('rejected','cancelled')`).get(req.user.id,now-24*60*60*1000);
      if(daily.total+amount>settings.withdrawalDailyMaximum)return {error:`Your KSh ${settings.withdrawalDailyMaximum} daily withdrawal limit would be exceeded.`};
      const user=db.prepare("SELECT credits FROM users WHERE id=?").get(req.user.id);
      if(!user||user.credits<amount)return {error:"Your available wallet balance is not enough for this withdrawal."};
      db.prepare(`INSERT INTO withdrawal_requests(id,user_id,idempotency_key,amount_kes,phone_number,status,created_at,updated_at)
        VALUES(?,?,?,?,?,'pending_admin',?,?)`).run(id,req.user.id,key,amount,`+${mpesaPhone}`,now,now);
      adjustment(db,req.user.id,"withdrawal",id,"hold",amount,now);
      return {id};
    })();
    if(created.error)return res.status(409).json({error:created.error});
  }catch(error){
    if(error.code==="SQLITE_CONSTRAINT_UNIQUE"){
      const previous=db.prepare("SELECT * FROM withdrawal_requests WHERE user_id=? AND idempotency_key=?").get(req.user.id,key);
      if(previous)return res.status(200).json({withdrawal:withdrawalPublic(previous)});
      return res.status(409).json({error:"A withdrawal request is already being processed."});
    }
    throw error;
  }
  audit(req,"withdrawal.requested");
  res.status(201).json({withdrawal:withdrawalPublic(db.prepare("SELECT * FROM withdrawal_requests WHERE id=?").get(id))});
});
app.post("/api/wallet/withdrawals/:id/cancel",auth,(req,res)=>{
  const row=db.prepare("SELECT * FROM withdrawal_requests WHERE id=? AND user_id=?").get(req.params.id,req.user.id);
  if(!row)return res.status(404).json({error:"Withdrawal request not found."});
  const cancelled=db.transaction(()=>{
    const update=db.prepare("UPDATE withdrawal_requests SET status='cancelled',updated_at=? WHERE id=? AND user_id=? AND status='pending_admin'")
      .run(Date.now(),row.id,req.user.id);
    if(!update.changes)return false;
    adjustment(db,req.user.id,"withdrawal",row.id,"release",row.amount_kes,Date.now());
    return true;
  })();
  if(!cancelled)return res.status(409).json({error:"Only a request awaiting approval can be cancelled."});
  audit(req,"withdrawal.cancelled");
  res.json({ok:true});
});
app.get("/api/admin/withdrawals",auth,admin,(req,res)=>{
  const rows=db.prepare(`SELECT w.*,u.name,u.email FROM withdrawal_requests w JOIN users u ON u.id=w.user_id
    ORDER BY CASE w.status WHEN 'pending_admin' THEN 0 WHEN 'review' THEN 1 ELSE 2 END,w.created_at DESC LIMIT 100`).all();
  res.json({withdrawals:rows});
});
app.get("/api/admin/refundable-deposits",auth,admin,(req,res)=>{
  const rows=db.prepare(`SELECT p.id,p.user_id,p.amount_kes,p.phone_number,p.callback_receipt,p.created_at,u.name,u.email
    FROM mpesa_payments p JOIN users u ON u.id=p.user_id
    WHERE p.status='succeeded'
      AND NOT EXISTS(SELECT 1 FROM refund_requests r WHERE r.payment_id=p.id AND r.status IN ('initiating','processing','review','succeeded'))
    ORDER BY p.created_at DESC LIMIT 100`).all();
  res.json({deposits:rows});
});
app.get("/api/admin/refunds",auth,admin,(req,res)=>{
  const rows=db.prepare(`SELECT r.*,u.name,u.email,p.callback_receipt AS deposit_receipt
    FROM refund_requests r JOIN users u ON u.id=r.user_id JOIN mpesa_payments p ON p.id=r.payment_id
    ORDER BY r.created_at DESC LIMIT 100`).all();
  res.json({refunds:rows});
});
app.post("/api/admin/withdrawals/:id/approve",financialActionLimiter,auth,admin,async(req,res)=>{
  if(!await adminReauthenticate(req,res))return;
  const settings=nexuspay.getSettings();
  if(!settings.b2cEnabled)return res.status(503).json({error:"Nexus Pay B2C payouts are disabled in server configuration (set NEXUSPAY_B2C_ENABLED=true)."});
  const row=db.prepare("SELECT * FROM withdrawal_requests WHERE id=?").get(req.params.id);
  if(!row)return res.status(404).json({error:"Withdrawal request not found."});
  const started=db.prepare("UPDATE withdrawal_requests SET status='initiating',updated_at=? WHERE id=? AND status='pending_admin'")
    .run(Date.now(),row.id);
  if(!started.changes)return res.status(409).json({error:"This withdrawal is no longer awaiting approval."});
  audit(req,"withdrawal.approved",row.user_id);
  try{
    const b2cWebhook=APP_ORIGIN.startsWith("https://")
      ?`${APP_ORIGIN}/api/payments/nexuspay/b2c-webhook${settings.webhookToken?`?token=${encodeURIComponent(settings.webhookToken)}`:""}`
      :undefined;
    const response=await nexuspay.initiateB2CPayout(settings,{
      amount:row.amount_kes,phone:nexuspay.normalizeKenyanMpesaPhone(row.phone_number),
      reference:row.id,remarks:`MORE BETS withdrawal ${row.id.slice(0,8)}`,callbackUrl:b2cWebhook
    });
    if(!response.ok){
      releaseOperationHold("withdrawal",row.id,"failed",
        String(response.description||"Nexus Pay rejected the B2C payout request."));
      audit(req,"withdrawal.rejected",row.user_id);
      return res.status(502).json({error:response.description||"Nexus Pay rejected the payout request. Reserved funds were returned."});
    }
    const nextStatus=response.status==="succeeded"?"succeeded":"processing";
    db.prepare(`UPDATE withdrawal_requests SET status=?,conversation_id=?,originator_conversation_id=?,receipt=?,result_desc=?,updated_at=?
      WHERE id=? AND status='initiating'`).run(
      nextStatus,response.transactionId||row.id,response.originatorId||row.id,response.receipt,
      String(response.description||"Nexus Pay B2C payout accepted.").slice(0,256),Date.now(),row.id
    );
    return res.status(nextStatus==="succeeded"?200:202).json({withdrawal:withdrawalPublic(db.prepare("SELECT * FROM withdrawal_requests WHERE id=?").get(row.id))});
  }catch(error){
    if(error.safeToRetry){
      releaseOperationHold("withdrawal",row.id,"failed",error.message||"Nexus Pay rejected the payout before processing.");
      return res.status(502).json({error:error.message||"Nexus Pay could not start the payout. Reserved funds were returned."});
    }
    db.prepare("UPDATE withdrawal_requests SET status='review',result_desc=?,updated_at=? WHERE id=?")
      .run("Nexus Pay B2C outcome is uncertain; verify in your Makamesco Nexus Pay dashboard before retrying.",Date.now(),row.id);
    console.error("Nexus Pay B2C outcome uncertain:",error.message);
    return res.status(202).json({withdrawal:withdrawalPublic(db.prepare("SELECT * FROM withdrawal_requests WHERE id=?").get(row.id))});
  }
});
app.post("/api/admin/withdrawals/:id/decline",financialActionLimiter,auth,admin,async(req,res)=>{
  if(!await adminReauthenticate(req,res))return;
  const row=db.prepare("SELECT * FROM withdrawal_requests WHERE id=?").get(req.params.id);
  if(!row)return res.status(404).json({error:"Withdrawal request not found."});
  const declined=db.transaction(()=>{
    const update=db.prepare("UPDATE withdrawal_requests SET status='rejected',result_desc=?,updated_at=? WHERE id=? AND status='pending_admin'")
      .run("Declined by administrator.",Date.now(),row.id);
    if(!update.changes)return false;
    adjustment(db,row.user_id,"withdrawal",row.id,"release",row.amount_kes,Date.now());
    return true;
  })();
  if(!declined)return res.status(409).json({error:"Only a request awaiting approval can be declined."});
  audit(req,"withdrawal.declined",row.user_id);
  res.json({ok:true});
});
app.post("/api/admin/withdrawals/:id/release-hold",financialActionLimiter,auth,admin,async(req,res)=>{
  if(!await adminReauthenticate(req,res))return;
  if(req.body.confirmedNotPaid!==true||String(req.body.reason||"").trim().length<10){
    return res.status(400).json({error:"Confirm in your Nexus Pay dashboard that the payout did not go through and provide a note of at least 10 characters."});
  }
  const row=db.prepare("SELECT * FROM withdrawal_requests WHERE id=?").get(req.params.id);
  if(!row)return res.status(404).json({error:"Withdrawal request not found."});
  if(row.status!=="review")return res.status(409).json({error:"Only a payout in review can have its hold released."});
  const released=releaseOperationHold("withdrawal",row.id,"failed",`Admin confirmed unpaid: ${String(req.body.reason).trim()}`);
  if(!released)return res.status(409).json({error:"The payout has already been resolved."});
  audit(req,"withdrawal.review_released",row.user_id);
  res.json({ok:true});
});
app.post("/api/admin/withdrawals/:id/confirm-paid",financialActionLimiter,auth,admin,async(req,res)=>{
  if(!await adminReauthenticate(req,res))return;
  const receipt=String(req.body.receipt||"").trim().toUpperCase();
  const reason=String(req.body.reason||"").trim();
  if(!/^[A-Z0-9]{8,12}$/.test(receipt)||reason.length<10){
    return res.status(400).json({error:"Enter the verified M-Pesa payout receipt and a reconciliation note of at least 10 characters."});
  }
  const row=db.prepare("SELECT user_id FROM withdrawal_requests WHERE id=? AND status='review'").get(req.params.id);
  if(!row)return res.status(409).json({error:"Only a payout in review can be manually confirmed."});
  if(!confirmOperationSuccess("withdrawal",req.params.id,receipt,`Admin confirmed paid: ${reason}`)){
    return res.status(409).json({error:"The payout has already been resolved."});
  }
  audit(req,"withdrawal.review_confirmed_paid",row.user_id);
  res.json({ok:true});
});
app.post("/api/admin/refunds/:paymentId",financialActionLimiter,auth,admin,async(req,res)=>{
  if(!await adminReauthenticate(req,res))return;
  return res.status(501).json({error:"Direct automated reversals are disabled; process customer refunds via your Makamesco Nexus Pay dashboard or approve a B2C withdrawal."});
});
app.post("/api/admin/refunds/:id/release-hold",financialActionLimiter,auth,admin,async(req,res)=>{
  if(!await adminReauthenticate(req,res))return;
  if(req.body.confirmedNotPaid!==true||String(req.body.reason||"").trim().length<10){
    return res.status(400).json({error:"Confirm that Nexus Pay did not reverse the payment and provide a reconciliation note of at least 10 characters."});
  }
  const row=db.prepare("SELECT * FROM refund_requests WHERE id=?").get(req.params.id);
  if(!row)return res.status(404).json({error:"Refund request not found."});
  if(row.status!=="review")return res.status(409).json({error:"Only a reversal in review can have its hold released."});
  const released=releaseOperationHold("refund",row.id,"failed",`Admin confirmed not reversed: ${String(req.body.reason).trim()}`);
  if(!released)return res.status(409).json({error:"The refund has already been resolved."});
  audit(req,"refund.review_released",row.user_id);
  res.json({ok:true});
});
app.post("/api/admin/refunds/:id/confirm-reversed",financialActionLimiter,auth,admin,async(req,res)=>{
  if(!await adminReauthenticate(req,res))return;
  const reason=String(req.body.reason||"").trim();
  if(reason.length<10)return res.status(400).json({error:"Provide a reconciliation note of at least 10 characters."});
  const row=db.prepare("SELECT user_id FROM refund_requests WHERE id=? AND status='review'").get(req.params.id);
  if(!row)return res.status(409).json({error:"Only a reversal in review can be manually confirmed."});
  if(!confirmOperationSuccess("refund",req.params.id,"",`Admin confirmed reversed: ${reason}`)){
    return res.status(409).json({error:"The refund has already been resolved."});
  }
  audit(req,"refund.review_confirmed",row.user_id);
  res.json({ok:true});
});

function generateCrashPoint() {
  const r = crypto.randomInt(1, 999999) / 1000000;
  return Math.min(70, Math.max(1, Math.floor((0.99 / (1-r)) * 100) / 100));
}
function multiplierAt(elapsedMs) {
  return Math.max(1, Math.floor(Math.exp(elapsedMs / 9000) * 100) / 100);
}
// Real-money wagering is controlled cleanly by REAL_WAGERING_ENABLED & BCLB_LICENSE_NUMBER in .env.
let realWallet;
try {
  realWallet = createRealWallet(db);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const wageringUnavailable = (req,res) => res.status(503).json({
  error:"Real-money wagering is locked. Set REAL_WAGERING_ENABLED=true and BCLB_LICENSE_NUMBER in .env once Nexus Pay and licensed feeds are configured."
});

app.get("/api/platform/config", (req, res) => {
  res.json(realWallet.getPublicConfig());
});

app.get("/api/admin/real-ledger", auth, admin, (req, res) => {
  res.json({ entries: realWallet.getRecentLedger(100) });
});

app.post("/api/rounds/start", auth, (req, res) => {
  if (!realWallet.config.realWageringEnabled) return wageringUnavailable(req, res);
  const check = realWallet.validateStake(req.body?.stake);
  if (check.error) return res.status(400).json({ error: check.error });
  const existing = db.prepare("SELECT * FROM active_rounds WHERE user_id=? AND status='running'").get(req.user.id);
  if (existing) return res.status(409).json({ error: "You already have a flight in progress." });

  const crashPoint = generateCrashPoint();
  const startedAt = Date.now();
  let roundId = null;
  let debitErr = null;
  db.transaction(() => {
    const info = db.prepare("INSERT INTO active_rounds(user_id,stake,crash_point,started_at,status) VALUES(?,?,?,?,'running')")
      .run(req.user.id, check.value, crashPoint, startedAt);
    roundId = info.lastInsertRowid;
    const deb = realWallet.debitStake({ userId: req.user.id, category: "aviator", sourceId: `AV-${roundId}`, amountKes: check.value, now: startedAt });
    if (deb.error) {
      db.prepare("DELETE FROM active_rounds WHERE id=?").run(roundId);
      debitErr = deb.error;
    }
  })();
  if (debitErr) return res.status(400).json({ error: debitErr });
  audit(req, "aviator.real_round_started");
  const user = db.prepare("SELECT id,name,email,email_verified_at,phone_verified_at,role,credits,demo_pts,created_at FROM users WHERE id=?").get(req.user.id);
  res.status(201).json({ round: { id: roundId, stake: check.value, startedAt }, user: publicUser(user) });
});

app.post("/api/rounds/:id/cashout", auth, (req, res) => {
  if (!realWallet.config.realWageringEnabled) return wageringUnavailable(req, res);
  const active = db.prepare("SELECT * FROM active_rounds WHERE id=? AND user_id=? AND status='running'").get(Number(req.params.id), req.user.id);
  if (!active) return res.status(404).json({ error: "No active flight round found." });
  const now = Date.now();
  const currentMult = multiplierAt(now - active.started_at);

  if (currentMult >= active.crash_point) {
    db.transaction(() => {
      db.prepare("UPDATE active_rounds SET status='crashed' WHERE id=?").run(active.id);
      db.prepare("INSERT INTO rounds(user_id,stake,crash_point,cashout,payout,result) VALUES(?,?,?,NULL,0,'loss')")
        .run(req.user.id, active.stake, active.crash_point);
    })();
    const user = db.prepare("SELECT id,name,email,email_verified_at,phone_verified_at,role,credits,demo_pts,created_at FROM users WHERE id=?").get(req.user.id);
    return res.status(409).json({ error: `Plane flew away at ${active.crash_point.toFixed(2)}×!`, crashed: true, crashPoint: active.crash_point, user: publicUser(user) });
  }

  const gross = Math.round(active.stake * currentMult);
  const whtRate = (realWallet.config.taxes.withholdingTaxPercent || 0) / 100;
  const wht = Math.round(Math.max(0, gross - active.stake) * whtRate);
  const netPayout = Math.min(realWallet.config.limits.maxPayoutKes, Math.max(0, gross - wht));

  db.transaction(() => {
    const upd = db.prepare("UPDATE active_rounds SET status='cashed_out' WHERE id=? AND status='running'").run(active.id);
    if (!upd.changes) return;
    realWallet.creditFunds({ userId: req.user.id, category: "aviator", sourceId: `AV-${active.id}`, entryType: "payout_credit", amountKes: netPayout, withholdingTaxKes: wht, now });
    db.prepare("INSERT INTO rounds(user_id,stake,crash_point,cashout,payout,result) VALUES(?,?,?,?,?,'win')")
      .run(req.user.id, active.stake, active.crash_point, currentMult, netPayout);
  })();
  audit(req, "aviator.real_round_cashed_out");
  const user = db.prepare("SELECT id,name,email,email_verified_at,phone_verified_at,role,credits,demo_pts,created_at FROM users WHERE id=?").get(req.user.id);
  res.json({ cashout: currentMult, payout: netPayout, crashPoint: active.crash_point, user: publicUser(user) });
});

app.post("/api/rounds/resolve", auth, (req, res) => {
  if (!realWallet.config.realWageringEnabled) return wageringUnavailable(req, res);
  const active = db.prepare("SELECT * FROM active_rounds WHERE user_id=? AND status='running' ORDER BY id DESC LIMIT 1").get(req.user.id);
  if (!active) return res.json({ ended: false });
  const currentMult = multiplierAt(Date.now() - active.started_at);
  if (currentMult < active.crash_point) return res.json({ ended: false, multiplier: currentMult });

  db.transaction(() => {
    const upd = db.prepare("UPDATE active_rounds SET status='crashed' WHERE id=? AND status='running'").run(active.id);
    if (!upd.changes) return;
    db.prepare("INSERT INTO rounds(user_id,stake,crash_point,cashout,payout,result) VALUES(?,?,?,NULL,0,'loss')")
      .run(req.user.id, active.stake, active.crash_point);
  })();
  const user = db.prepare("SELECT id,name,email,email_verified_at,phone_verified_at,role,credits,demo_pts,created_at FROM users WHERE id=?").get(req.user.id);
  res.json({ ended: true, crashPoint: active.crash_point, user: publicUser(user) });
});
app.get("/api/rounds",auth,(req,res)=>{
  const rows=db.prepare("SELECT id,stake,crash_point,cashout,payout,result,created_at FROM rounds WHERE user_id=? ORDER BY id DESC LIMIT 20").all(req.user.id);
  const summary=db.prepare(`
    SELECT
      COUNT(*) AS rounds,
      SUM(CASE WHEN payout > 0 THEN 1 ELSE 0 END) AS wins,
      SUM(CASE WHEN payout <= 0 THEN 1 ELSE 0 END) AS losses,
      COALESCE(SUM(payout - stake),0) AS net
    FROM rounds
    WHERE user_id=?
  `).get(req.user.id);
  res.json({
    rounds:rows.map(x=>({id:x.id,stake:x.stake,crashPoint:x.crash_point,cashout:x.cashout,payout:x.payout,result:x.result,createdAt:x.created_at})),
    summary:{rounds:summary.rounds,wins:summary.wins||0,losses:summary.losses||0,net:summary.net||0}
  });
});
const sportsEngine = createSportsbookEngine(db, { realWallet });
app.use("/api/sports", createSportsbookRouter({ auth, admin, audit, createLimiter, sportsEngine, realWallet }));
const gamesEngine = createGamesEngine(db, { realWallet });
app.use("/api/games", createGamesRouter({ auth, createLimiter, gamesEngine, realWallet }));

app.get("/api/health", (req, res) => {
  let payMode = "disabled";
  try {
    const np = nexuspay.getSettings();
    if (np.enabled) payMode = `nexuspay:${np.environment}`;
  } catch {}
  res.json({
    status: "ok",
    service: "MORE BETS",
    mode: realWallet.config.realWageringEnabled ? "real" : "demo",
    payments: payMode,
    fixturesLoaded: sportsEngine.listFixtures({ status: "all" }).length
  });
});

app.post("/api/demo-wallet/reset", auth, (req, res) => {
  db.prepare("UPDATE users SET demo_pts=10000 WHERE id=?").run(req.user.id);
  const fresh = db.prepare("SELECT id,name,email,email_verified_at,phone_verified_at,role,credits,demo_pts,created_at FROM users WHERE id=?").get(req.user.id);
  res.json({ user: publicUser(fresh), message: "Demo balance reset to 10,000 PTS (zero cash value)." });
});

const supportLimiter = createLimiter("support-tickets", 10);
function serializeTicket(row) {
  return {
    id: row.id,
    userId: row.user_id,
    customerName: row.customer_name,
    customerEmail: row.customer_email,
    customerPhone: row.customer_phone,
    category: row.category,
    subject: row.subject,
    message: row.message,
    status: row.status,
    adminReply: row.admin_reply || null,
    repliedAt: row.replied_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}
app.post("/api/support/tickets", supportLimiter, (req, res) => {
  const signedIn = verifyToken(req.cookies.skyline_session);
  const name = String(req.body?.name || signedIn?.name || "").trim();
  const email = String(req.body?.email || signedIn?.email || "").trim().toLowerCase();
  const phone = String(req.body?.phone || signedIn?.phone_number || "").trim().slice(0, 24);
  const category = String(req.body?.category || "General").trim().slice(0, 48);
  const subject = String(req.body?.subject || "").trim();
  const message = String(req.body?.message || "").trim();

  if (name.length < 2 || name.length > 60) return res.status(400).json({ error: "Enter your name (2–60 characters)." });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "Enter a valid email address so support can reply." });
  if (subject.length < 3 || subject.length > 120) return res.status(400).json({ error: "Enter a short subject (3–120 characters)." });
  if (message.length < 8 || message.length > 2000) return res.status(400).json({ error: "Describe your issue (8–2,000 characters)." });

  const id = `SUP-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const now = Date.now();
  db.prepare(`
    INSERT INTO support_tickets(id,user_id,customer_name,customer_email,customer_phone,category,subject,message,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,'open',?,?)
  `).run(id, signedIn ? signedIn.id : null, name, email, phone, category, subject, message, now, now);
  audit(req, "support.ticket_created", signedIn ? signedIn.id : null);
  const row = db.prepare("SELECT * FROM support_tickets WHERE id=?").get(id);
  res.status(201).json({ ticket: serializeTicket(row), message: `Ticket ${id} received! Our Help Desk team will reply shortly.` });
});
app.get("/api/support/tickets", auth, (req, res) => {
  const rows = db.prepare("SELECT * FROM support_tickets WHERE user_id=? OR customer_email=? ORDER BY created_at DESC LIMIT 30")
    .all(req.user.id, req.user.email);
  res.json({ tickets: rows.map(serializeTicket) });
});
app.get("/api/admin/support/tickets", auth, admin, (req, res) => {
  const rows = db.prepare(`
    SELECT * FROM support_tickets
    ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'answered' THEN 1 ELSE 2 END, created_at DESC
    LIMIT 100
  `).all();
  res.json({ tickets: rows.map(serializeTicket) });
});
app.post("/api/admin/support/tickets/:id/reply", financialActionLimiter, auth, admin, async (req, res) => {
  const reply = String(req.body?.reply || "").trim();
  const nextStatus = req.body?.status === "resolved" ? "resolved" : "answered";
  if (reply.length < 3 || reply.length > 2000) return res.status(400).json({ error: "Enter a reply of 3–2,000 characters." });
  const row = db.prepare("SELECT * FROM support_tickets WHERE id=?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Support ticket not found." });
  const now = Date.now();
  db.prepare("UPDATE support_tickets SET admin_reply=?,status=?,replied_by=?,replied_at=?,updated_at=? WHERE id=?")
    .run(reply, nextStatus, req.user.id, now, now, row.id);
  audit(req, "admin.support_replied", row.user_id || req.user.id);
  let emailed = false;
  if (getEmailProviderStatus().configured && row.customer_email) {
    try {
      await sendTransactionalEmail({
        to: row.customer_email,
        subject: `Re: [${row.id}] ${row.subject} — MORE BETS Help Desk`,
        text: `Hi ${row.customer_name},\n\nOur Help Desk replied to your ticket (${row.id}):\n\n${reply}\n\n— MORE BETS Support`
      });
      emailed = true;
    } catch (err) {
      console.error("Support reply email failed:", err.message);
    }
  }
  const updated = db.prepare("SELECT * FROM support_tickets WHERE id=?").get(row.id);
  res.json({ ticket: serializeTicket(updated), emailed });
});
app.post("/api/admin/test-email", financialActionLimiter, auth, admin, async (req, res) => {
  const to = String(req.body?.to || req.user.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return res.status(400).json({ error: "Enter a valid destination email." });
  try {
    const out = await sendTransactionalEmail({
      to,
      subject: "MORE BETS Email API Test — Working!",
      text: `Hello! Your MORE BETS transactional email integration is live and working properly via ${getEmailProviderStatus().provider}.`
    });
    res.json({ ok: true, message: `Test email sent to ${to} via ${out.provider}!` });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.get("/api/admin/summary",auth,admin,(req,res)=>{
  const users=db.prepare("SELECT COUNT(*) n FROM users").get().n;
  const rounds=db.prepare("SELECT COUNT(*) n FROM rounds").get().n;
  const sportsBets=db.prepare("SELECT COUNT(*) n FROM sports_bets").get().n;
  const openTickets=db.prepare("SELECT COUNT(*) n FROM support_tickets WHERE status='open'").get().n;
  const credits=db.prepare("SELECT COALESCE(SUM(credits),0) n FROM users").get().n;
  const latest=db.prepare("SELECT id,name,email,role,credits,created_at FROM users ORDER BY id DESC LIMIT 12").all();
  const sportsMeta=sportsEngine.getMeta();
  res.json({
    users,rounds,sportsBets,openTickets,credits,latest,
    emailStatus:getEmailProviderStatus(),
    oddsFeed:{
      provider:sportsMeta.provider||"espn",
      configuredProviders:sportsMeta.configuredProviders||[],
      requestsRemaining:sportsMeta.requestsRemaining??null,
      hasOddsApiKey:Boolean(String(process.env.ODDS_API_KEY||"").trim()),
      hasApiFootballKey:Boolean(String(process.env.API_FOOTBALL_KEY||"").trim())
    }
  });
});
app.post("/api/admin/users/:id/reset-password",financialActionLimiter,auth,admin,async(req,res)=>{
  if(!await adminReauthenticate(req,res))return;
  const targetId=Number(req.params.id);
  const newPassword=String(req.body.newPassword||"");
  if(!Number.isInteger(targetId)||targetId<1)return res.status(400).json({error:"Invalid user ID."});
  if(newPassword.length<10||newPassword.length>72)return res.status(400).json({error:"Temporary password must be 10–72 characters."});
  const target=db.prepare("SELECT id,email,role FROM users WHERE id=?").get(targetId);
  if(!target)return res.status(404).json({error:"User account not found."});
  if(target.role==="admin")return res.status(403).json({error:"Administrator passwords must be changed from Account Settings."});
  const hash=await bcrypt.hash(newPassword,12);
  db.prepare("UPDATE users SET password_hash=?,session_version=session_version+1 WHERE id=?").run(hash,target.id);
  db.prepare("DELETE FROM password_reset_codes WHERE user_id=?").run(target.id);
  audit(req,"admin.user_password_reset",target.id);
  res.json({ok:true,message:`Password updated for ${target.email}. Their old sessions have been signed out.`});
});
app.get("/api/admin/users",auth,admin,(req,res)=>{
  const users=db.prepare("SELECT id,name,email,role,credits,created_at FROM users ORDER BY id DESC LIMIT 100").all();
  res.json({users:users.map(publicUser)});
});

// Create an initial administrator once, using values in .env.
(async()=>{
  try{
    if(redisClient&&!redisClient.isOpen)await redisClient.connect();
    const email=String(process.env.ADMIN_EMAIL||"").trim().toLowerCase();
    const password=String(process.env.ADMIN_PASSWORD||"");
    if(email && password.length>=14 && !findUser.get(email)){
      const hash=await bcrypt.hash(password,12);
      db.prepare("INSERT INTO users(name,email,password_hash,role,credits) VALUES(?,?,?,?,?)")
        .run("More Bets Administrator",email,hash,"admin",0);
      console.log("Initial administrator account created from environment settings.");
    }
    sportsEngine.startLiveSync();
    app.listen(PORT,()=>console.log(`More Bets running at http://localhost:${PORT}`));
  }catch(error){
    console.error("Application startup failed:",error.message);
    db.close();
    process.exitCode=1;
  }
})();
