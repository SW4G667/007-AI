export const config = { api: { bodyParser: false } };

const BASE_DEFAULT = "https://china12n-007-ai-agent-runtime.hf.space";

async function readRaw(req) {
  if (typeof req.body === "string") return Buffer.from(req.body);
  if (Buffer.isBuffer(req.body)) return req.body;
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ received: false, error: "Method not allowed" });
    return;
  }
  const token = process.env.AGENT_CONTROL_TOKEN || "";
  if (!token) {
    res.status(503).json({ received: false, error: "Webhook bridge not configured" });
    return;
  }
  const signature = String(req.headers["x-mc-signature"] || "");
  if (!signature) {
    res.status(401).json({ received: false, error: "Missing signature" });
    return;
  }
  let raw;
  try { raw = await readRaw(req); }
  catch { res.status(400).json({ received: false, error: "Invalid body" }); return; }

  const base = String(process.env.HF_SPACE_URL || BASE_DEFAULT).replace(/\/$/, "");
  try {
    const upstream = await fetch(base + "/api/v6/payments/webhook", {
      method: "POST",
      headers: {
        "Content-Type": String(req.headers["content-type"] || "application/json"),
        "X-Agent-Token": token,
        "X-mc-Signature": signature,
        "Accept": "application/json",
      },
      body: raw,
      signal: AbortSignal.timeout(9000),
    });
    const text = await upstream.text();
    res.statusCode = upstream.status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(text || "{}");
  } catch (error) {
    res.status(502).json({ received: false, error: "Webhook runtime unavailable" });
  }
}
