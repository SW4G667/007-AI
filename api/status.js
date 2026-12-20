const BASE_DEFAULT = "https://china12n-007-ai-agent-runtime.hf.space";

export default async function handler(_req, res) {
  const base = String(process.env.HF_SPACE_URL || BASE_DEFAULT).replace(/\/$/, "");
  const token = String(process.env.AGENT_CONTROL_TOKEN || "").trim();
  if (!token) {
    res.statusCode = 503;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(JSON.stringify({ modelConnected: false, provider: "007 runtime", error: "AGENT_CONTROL_TOKEN não configurado" }));
  }

  try {
    const response = await fetch(`${base}/health`, {
      headers: { Accept: "application/json", "X-Agent-Token": token },
      signal: AbortSignal.timeout(12000),
    });
    const health = await response.json().catch(() => ({}));
    res.statusCode = response.ok ? 200 : 502;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(JSON.stringify({
      modelConnected: Boolean(response.ok && health.ok),
      provider: "Hugging Face Space 007 · modelo local",
      model: health.model || "Qwen local",
      version: health.version || null,
      browserReady: Boolean(health.browser_ready),
      error: response.ok ? null : "Space 007 não respondeu corretamente",
    }));
  } catch (error) {
    res.statusCode = 502;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(JSON.stringify({
      modelConnected: false,
      provider: "Hugging Face Space 007 · modelo local",
      error: error?.name === "TimeoutError" ? "Timeout ao consultar o Space 007" : "Runtime indisponível",
    }));
  }
}
