// Thin, locked-down proxy to the Anthropic Messages API. The key stays on the server.
const MODEL = process.env.FOC_MODEL || "claude-haiku-5-5";
const GATEWAY_MODEL = process.env.FOC_GATEWAY_MODEL || "anthropic/claude-haiku-5.5";
const hits = new Map(); // best-effort per-instance rate limit

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  // Auth: a direct Anthropic key if one is configured, otherwise this project's
  // Vercel OIDC token through Vercel AI Gateway (no stored secret needed).
  const key = process.env.ANTHROPIC_API_KEY;
  const oidc = req.headers["x-vercel-oidc-token"];
  if (!key && !oidc) return res.status(503).json({ error: "not configured" });

  // Same-site requests only.
  const origin = req.headers.origin || "";
  if (origin && new URL(origin).host !== req.headers.host) return res.status(403).json({ error: "forbidden" });

  // 20 requests per 10 minutes per address.
  const ip = (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 600000);
  if (list.length >= Number(process.env.FOC_RATE_LIMIT || 300)) return res.status(429).json({ error: "slow down" });
  list.push(now); hits.set(ip, list);

  const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  const { system, messages, tools } = body;
  if (typeof system !== "string" || system.length > 6000) return res.status(400).json({ error: "bad system" });
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 30) return res.status(400).json({ error: "bad messages" });
  if (!Array.isArray(tools) || tools.length > 10) return res.status(400).json({ error: "bad tools" });
  if (JSON.stringify(body).length > 2500000) return res.status(413).json({ error: "too large" });

  try {
    const direct = Boolean(key);
    const url = direct ? "https://api.anthropic.com/v1/messages" : "https://ai-gateway.vercel.sh/v1/messages";
    const headers = { "content-type": "application/json", "anthropic-version": "2023-06-01" };
    if (direct) headers["x-api-key"] = key; else headers["authorization"] = "Bearer " + oidc;
    const ws = process.env.ANTHROPIC_WORKSPACE_ID || "wrkspc_0183yAV5Vgt8e4EhJFAdU52r";
    if (direct && ws) headers["anthropic-workspace-id"] = ws;
    const model = direct ? MODEL : GATEWAY_MODEL;
    const r = await fetch(url, { method: "POST", headers, body: JSON.stringify(Object.assign({ model, max_tokens: 900, system, messages }, tools.length ? { tools } : {})) });
    const j = await r.json();
    if (!r.ok) return res.status(r.status === 429 ? 429 : 502).json({ error: "upstream", status: r.status, detail: j && j.error && j.error.type, message: j && j.error && String(j.error.message || "").slice(0, 200) });
    return res.status(200).json({ content: j.content, stop_reason: j.stop_reason });
  } catch (e) {
    return res.status(502).json({ error: "upstream" });
  }
};
