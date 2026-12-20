const BASE_DEFAULT = "https://china12n-007-ai-agent-runtime.hf.space";
const MAX_BODY = 180000;

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.end(JSON.stringify(body));
}

function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") return JSON.parse(req.body || "{}");
  return {};
}

function errorPayload(code, message, recoverable = true) {
  return { error: { code, message, recoverable, action: recoverable ? "retry" : "check_config" } };
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return json(res, 405, errorPayload("METHOD_NOT_ALLOWED", "Método não permitido", false));
  }

  const base = String(process.env.HF_SPACE_URL || BASE_DEFAULT).replace(/\/$/, "");
  const controlToken = String(process.env.AGENT_CONTROL_TOKEN || "").trim();
  if (!controlToken) {
    return json(res, 503, errorPayload("PROXY_NOT_CONFIGURED", "AGENT_CONTROL_TOKEN não está configurado na Vercel"));
  }

  let body;
  try {
    body = readBody(req);
    if (JSON.stringify(body).length > MAX_BODY) {
      return json(res, 413, errorPayload("BODY_TOO_LARGE", "A mensagem excede o limite permitido", false));
    }
  } catch {
    return json(res, 400, errorPayload("INVALID_JSON", "Corpo JSON inválido", false));
  }

  const messages = Array.isArray(body.messages) ? body.messages : [];
  const lastUser = [...messages].reverse().find((item) => item?.role === "user");
  const message = String(body.message || lastUser?.content || "").trim();
  if (!message) {
    return json(res, 400, errorPayload("EMPTY_MESSAGE", "Digite uma mensagem antes de enviar", false));
  }

  const history = messages
    .slice(0, -1)
    .filter((item) => item && (item.role === "user" || item.role === "assistant") && item.content)
    .slice(-16)
    .map((item) => ({ role: item.role, content: String(item.content).slice(0, 5000) }));

  const upstreamBody = {
    message,
    session_id: String(body.session_id || "octopus-default").slice(0, 100),
    system: [
      "Você é o runtime 007 integrado ao Octopus.",
      "Responda em português do Brasil quando o usuário escrever em português.",
      body.agent ? `Perfil solicitado: ${String(body.agent).slice(0, 80)}.` : "",
      history.length ? `Histórico recente: ${JSON.stringify(history)}` : "",
    ].filter(Boolean).join("\n"),
  };

  try {
    const upstream = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Agent-Token": controlToken,
      },
      body: JSON.stringify(upstreamBody),
      signal: AbortSignal.timeout(115000),
    });
    const text = await upstream.text();
    let payload;
    try { payload = text ? JSON.parse(text) : {}; } catch { payload = { error: text || "Resposta inválida do runtime" }; }

    if (!upstream.ok) {
      const detail = payload?.detail || payload?.error?.message || payload?.error || `Runtime retornou HTTP ${upstream.status}`;
      return json(res, upstream.status >= 500 ? 502 : upstream.status, errorPayload("RUNTIME_ERROR", String(detail).slice(0, 500)));
    }

    return json(res, 200, {
      reply: String(payload.reply || payload.message || "Não consegui gerar uma resposta."),
      agent: body.agent || "orchestrator",
      model: payload.model || "007 local runtime",
      tools: payload.actions || [],
      team: [],
      provider: "Hugging Face Space 007 (modelo local)",
    });
  } catch (error) {
    const timeout = error?.name === "TimeoutError" || error?.name === "AbortError";
    return json(res, timeout ? 504 : 502, errorPayload(
      timeout ? "RUNTIME_TIMEOUT" : "RUNTIME_UNAVAILABLE",
      timeout ? "O runtime 007 demorou demais para responder" : "O runtime 007 está temporariamente indisponível",
    ));
  }
}
