// Cloudflare Pages Function: proxies all /api/* requests (REST, cookies, and SSE live sports stream)
// from your Cloudflare Pages frontend to your Render backend (set BACKEND_URL in Cloudflare Pages env vars).

export async function onRequest(context) {
  const { request, env } = context;
  const backendBase = String(env.BACKEND_URL || "").trim().replace(/\/+$/, "");

  if (!backendBase) {
    return new Response(
      JSON.stringify({
        error: "Cloudflare Pages BACKEND_URL environment variable is not set yet. Set BACKEND_URL to your Render service URL (e.g. https://more-bets.onrender.com)."
      }),
      {
        status: 503,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
      }
    );
  }

  const incomingUrl = new URL(request.url);
  const targetUrl = new URL(`${incomingUrl.pathname}${incomingUrl.search}`, `${backendBase}/`);

  const forwardHeaders = new Headers(request.headers);
  forwardHeaders.delete("host");
  forwardHeaders.set("x-forwarded-host", incomingUrl.host);
  forwardHeaders.set("x-forwarded-proto", incomingUrl.protocol.replace(":", ""));

  const method = request.method.toUpperCase();
  const hasBody = !["GET", "HEAD"].includes(method);

  const upstreamResponse = await fetch(targetUrl.toString(), {
    method,
    headers: forwardHeaders,
    body: hasBody ? request.body : undefined,
    redirect: "manual"
  });

  // Preserve streaming body (important for /api/sports/stream SSE) and all Set-Cookie headers
  const responseHeaders = new Headers(upstreamResponse.headers);
  responseHeaders.delete("content-encoding");
  responseHeaders.delete("content-length");

  // Rewrite any Set-Cookie Domain attribute so session cookies stay bound to the Cloudflare frontend host
  const setCookies = typeof upstreamResponse.headers.getSetCookie === "function"
    ? upstreamResponse.headers.getSetCookie()
    : [];
  if (setCookies.length > 0) {
    responseHeaders.delete("set-cookie");
    for (const cookie of setCookies) {
      responseHeaders.append("set-cookie", cookie.replace(/;\s*Domain=[^;]+/gi, ""));
    }
  }

  return new Response(upstreamResponse.body, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers: responseHeaders
  });
}
