"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

async function loadProxy() {
  const fileUrl = pathToFileURL(path.join(__dirname, "..", "functions", "api", "[[path]].js")).href;
  return import(fileUrl);
}

test("Cloudflare Pages proxy returns 503 with guidance when BACKEND_URL is not configured", async () => {
  const { onRequest } = await loadProxy();
  const req = new Request("https://more-bets.pages.dev/api/health");
  const res = await onRequest({ request: req, env: {} });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.match(body.error, /BACKEND_URL/);
});

test("Cloudflare Pages proxy forwards REST calls, cookies, and strips upstream Domain from Set-Cookie", async () => {
  const { onRequest } = await loadProxy();
  const originalFetch = global.fetch;
  let captured = null;

  global.fetch = async (url, opts) => {
    captured = { url, method: opts.method, headers: new Headers(opts.headers) };
    const headers = new Headers({ "Content-Type": "application/json" });
    headers.append("Set-Cookie", "skyline_session=abc123; Path=/; HttpOnly; SameSite=Lax; Domain=more-bets.onrender.com");
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
  };

  try {
    const req = new Request("https://more-bets.pages.dev/api/auth/login?next=wallet", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Origin": "https://more-bets.pages.dev",
        "Cookie": "existing=1"
      },
      body: JSON.stringify({ email: "a@b.com", password: "secretpassword" })
    });
    const res = await onRequest({ request: req, env: { BACKEND_URL: "https://more-bets.onrender.com/" } });
    assert.equal(res.status, 200);
    assert.equal(captured.url, "https://more-bets.onrender.com/api/auth/login?next=wallet");
    assert.equal(captured.method, "POST");
    assert.equal(captured.headers.get("origin"), "https://more-bets.pages.dev");
    assert.equal(captured.headers.get("cookie"), "existing=1");
    assert.equal(captured.headers.get("x-forwarded-host"), "more-bets.pages.dev");

    const cookies = res.headers.getSetCookie();
    assert.equal(cookies.length, 1);
    assert.ok(!/Domain=/i.test(cookies[0]), `Expected Domain stripped, got: ${cookies[0]}`);
    assert.match(cookies[0], /skyline_session=abc123/);
  } finally {
    global.fetch = originalFetch;
  }
});
