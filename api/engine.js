// Server side of the discovery engine. Two fixed tasks only, so it cannot be used as a general model proxy:
//   mode "code": tag a small batch of reviews with a fixed schema
//   mode "ask":  answer a question using only the evidence the page sends
const MODEL = process.env.FOC_MODEL || "claude-haiku-5-5";
const ALLOWED = ["https://jaytech3.github.io", "https://fix-or-call.vercel.app"];
const hits = new Map();

const THEMES = ["Support and refunds","Slots, cancellations, no-shows","Visit fee and small-job cost","Diagnosis and estimate doubt","Local alternative named","Price level","Long-time user who stopped","Same professional wanted","Professional skill or quality","Reminder or service history","Habit and convenience (positive)","Trust and safety","App or payment problem"];
const CATS = ["Salon and spa","Cleaning","AC","Appliance repair","Plumber","Electrician","Carpenter","Pest control","Painting","InstaHelp","Native product","Unclear"];

const CODE_SYSTEM = `You code public app reviews of an Indian home-services app for product research. For each review return one JSON object with:
"id" (copied), "scope": "core" | "instahelp" | "native" (InstaHelp = quick housekeeping or maids by the hour; Native = the company's water purifiers or smart locks),
"category": one of ${JSON.stringify(CATS)},
"themes": zero to three of ${JSON.stringify(THEMES)} (only themes the text clearly supports),
"alternative": "local person" | "society or building" | "family or friends" | "another app" | "none" (only if the review says they used or will use it instead),
"intent": "stopping" | "continuing" | "unclear" (whether the reviewer says they will keep using the app).
Return only a JSON array, no prose. Do not invent details not in the text.`;

const ASK_SYSTEM = `You answer product questions about why Urban Company customers do or do not book again, using ONLY the evidence given: theme counts and review excerpts from public Play Store reviews. Rules: cite counts exactly as given; quote at most two short excerpts and give their ids; say plainly when the evidence is thin or does not answer the question; note that public reviews over-represent unhappy customers and say nothing about silent customers who never return. Under 180 words, plain English, no headings.`;

module.exports = async (req, res) => {
  const origin = req.headers.origin || "";
  if (ALLOWED.includes(origin)) { res.setHeader("Access-Control-Allow-Origin", origin); res.setHeader("Vary", "Origin"); }
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS"); res.setHeader("Access-Control-Allow-Headers", "content-type");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  if (origin && !ALLOWED.includes(origin)) return res.status(403).json({ error: "forbidden" });
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return res.status(503).json({ error: "not configured" });

  const ip = (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
  const now = Date.now(); const list = (hits.get(ip) || []).filter((t) => now - t < 600000);
  if (list.length >= Number(process.env.ENGINE_RATE_LIMIT || 30)) return res.status(429).json({ error: "slow down" });
  list.push(now); hits.set(ip, list);

  const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  let system, user, maxTokens;
  if (body.mode === "code") {
    const r = Array.isArray(body.reviews) ? body.reviews.slice(0, 25) : [];
    if (!r.length) return res.status(400).json({ error: "no reviews" });
    system = CODE_SYSTEM; maxTokens = 2500;
    user = JSON.stringify(r.map((x) => ({ id: String(x.id).slice(0, 20), text: String(x.text || "").slice(0, 600) })));
  } else if (body.mode === "ask") {
    const q = String(body.question || "").slice(0, 300); const ev = String(body.evidence || "").slice(0, 12000);
    if (!q) return res.status(400).json({ error: "no question" });
    system = ASK_SYSTEM; maxTokens = 1500; user = "Question: " + q + "\n\nEvidence:\n" + ev;
  } else return res.status(400).json({ error: "bad mode" });

  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01",
        "anthropic-workspace-id": process.env.ANTHROPIC_WORKSPACE_ID || "wrkspc_0183yAV5Vgt8e4EhJFAdU52r" },
      body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }),
    });
    const j = await r.json();
    if (!r.ok) return res.status(r.status === 429 ? 429 : 502).json({ error: "upstream", message: j && j.error && String(j.error.message || "").slice(0, 160) });
    const text = (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    if (body.mode === "code") {
      const m = text.match(/\[[\s\S]*\]/); let out = [];
      try { out = m ? JSON.parse(m[0]) : []; } catch (e) { out = []; }
      return res.status(200).json({ codes: out });
    }
    return res.status(200).json({ answer: text, stop: j.stop_reason });
  } catch (e) { return res.status(502).json({ error: "upstream" }); }
};
