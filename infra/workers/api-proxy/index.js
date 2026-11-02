// api.on-set.app -> the Cloud Run service. Cloud Run domain mappings are not offered in
// europe-west3 and a Google load balancer costs ~$18/month, so this Worker is the front door.
//
// It forwards the request unchanged except for two headers the API trusts only together:
//   x-onset-client-ip      the caller's address (CF-Connecting-IP), for rate limits and audit
//   x-onset-proxy-secret   PROXY_SECRET, the same value as the API's proxy-shared-secret
// Incoming copies of both are dropped first, so a client cannot forge them.
// /v1/internal/* (Cloud Scheduler targets) is not reachable through this host.

const CLIENT_IP_HEADER = "x-onset-client-ip";
const PROXY_SECRET_HEADER = "x-onset-proxy-secret";
const INTERNAL_PREFIX = "/v1/internal/";

export default {
  async fetch(request, env) {
    const incoming = new URL(request.url);
    if (incoming.pathname.startsWith(INTERNAL_PREFIX)) {
      return new Response("Not found", { status: 404 });
    }
    if (!env.ORIGIN || !env.PROXY_SECRET) {
      return new Response("Proxy not configured", { status: 503 });
    }

    const target = new URL(incoming.pathname + incoming.search, env.ORIGIN);
    const headers = new Headers(request.headers);
    headers.delete(CLIENT_IP_HEADER);
    headers.delete(PROXY_SECRET_HEADER);
    headers.set(CLIENT_IP_HEADER, request.headers.get("cf-connecting-ip") ?? "");
    headers.set(PROXY_SECRET_HEADER, env.PROXY_SECRET);

    return fetch(target, {
      method: request.method,
      headers,
      body: request.body,
      redirect: "manual",
    });
  },
};
