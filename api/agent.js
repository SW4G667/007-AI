const BASE_DEFAULT = "https://china12n-007-ai-agent-runtime.hf.space";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const STATIC_OPS = {
  health: { method: "GET", path: "/health", auth: false },
  metrics: { method: "GET", path: "/api/metrics" },
  chat: { method: "POST", path: "/api/chat" },
  chatSessions: { method: "GET", path: "/api/chat/sessions" },
  createChat: { method: "POST", path: "/api/chat/sessions" },
  command: { method: "POST", path: "/api/agent/command" },
  tasks: { method: "GET", path: "/api/tasks" },
  discover: { method: "POST", path: "/api/leads/discover" },
  leads: { method: "GET", path: "/api/leads" },
  addLead: { method: "POST", path: "/api/leads" },
  draft: { method: "POST", path: "/api/draft" },
  approvals: { method: "GET", path: "/api/approvals" },
  memory: { method: "GET", path: "/api/memory" },
  setMemory: { method: "POST", path: "/api/memory" },
  getConfig: { method: "GET", path: "/api/config" },
  setConfig: { method: "POST", path: "/api/config" },
  schedules: { method: "GET", path: "/api/schedules" },
  createSchedule: { method: "POST", path: "/api/schedules" },
  analytics: { method: "GET", path: "/api/analytics" },
  activity: { method: "GET", path: "/api/activity" },
  integrations: { method: "GET", path: "/api/integrations/status" },
  emailSend: { method: "POST", path: "/api/email/send-approved" },
  emailStatus: { method: "GET", path: "/api/email/status" },
  emailConfig: { method: "POST", path: "/api/email/config" },
  emailTest: { method: "POST", path: "/api/email/test" },
  browserOpen: { method: "POST", path: "/api/browser/open" },
  browserAction: { method: "POST", path: "/api/browser/action" },
  browserState: { method: "GET", path: "/api/browser/state" },
  projects: { method: "GET", path: "/api/projects" },
  createProject: { method: "POST", path: "/api/projects" },
  paymentsStatus: { method: "GET", path: "/api/payments/status" },
  models: { method: "GET", path: "/api/models" },
  team: { method: "GET", path: "/api/team" },
};

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.end(JSON.stringify(body));
}

function safeBody(req) {
  if (req.body == null) return undefined;
  const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body;
  const encoded = JSON.stringify(body);
  if (encoded.length > 120000) throw new Error("BODY_TOO_LARGE");
  return body;
}

function dynamicOperation(op, body, query) {
  if (op === "task" || op === "retryTask") {
    const id = String(body?.id || query?.id || "");
    if (!UUID.test(id)) throw new Error("INVALID_ID");
    return { method: op === "task" ? "GET" : "POST", path: `/api/tasks/${id}${op === "retryTask" ? "/retry" : ""}`, stripId: true };
  }
  if (op === "approval") {
    const id = String(body?.id || "");
    if (!UUID.test(id)) throw new Error("INVALID_ID");
    return { method: "POST", path: `/api/approvals/${id}`, stripId: true };
  }
  if (op === "updateLead") {
    const id = String(body?.id || "");
    if (!UUID.test(id)) throw new Error("INVALID_ID");
    return { method: "POST", path: `/api/leads/${id}`, stripId: true };
  }
  if (op === "updateSchedule") {
    const id = String(body?.id || "");
    if (!UUID.test(id)) throw new Error("INVALID_ID");
    return { method: "POST", path: `/api/schedules/${id}`, stripId: true };
  }
  if (op === "renameChat" || op === "deleteChat") {
    const id = String(body?.id || query?.id || "");
    if (!(id === "default" || UUID.test(id))) throw new Error("INVALID_ID");
    return { method: "POST", path: `/api/chat/sessions/${encodeURIComponent(id)}${op === "deleteChat" ? "/delete" : ""}`, stripId: true };
  }
  if (op === "chatHistory") {
    const session = String(query?.session_id || "default").slice(0, 100);
    return { method: "GET", path: `/api/chat/history?session_id=${encodeURIComponent(session)}&limit=300` };
  }
  if (op === "teamPulse") {
    const session = String(query?.session_id || "default").slice(0, 100);
    return { method: "GET", path: `/api/team/pulse?session_id=${encodeURIComponent(session)}` };
  }
  if (op === "projectBundle") {
    const id = String(body?.id || query?.id || "");
    if (!UUID.test(id)) throw new Error("INVALID_ID");
    return { method: "GET", path: `/api/projects/${id}/bundle` };
  }
  return null;
}

export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return json(res, 405, { error: "Method not allowed" });
  }
  const op = String(req.query?.op || "");
  let body;
  try { body = safeBody(req); }
  catch (error) { return json(res, error.message === "BODY_TOO_LARGE" ? 413 : 400, { error: "Invalid request body" }); }
  let spec = STATIC_OPS[op] || null;
  try { spec ||= dynamicOperation(op, body, req.query || {}); }
  catch { return json(res, 400, { error: "Invalid resource id" }); }
  if (!spec) return json(res, 400, { error: "Unknown operation" });
  if (req.method !== spec.method) return json(res, 405, { error: "Wrong method for operation" });

  const base = String(process.env.HF_SPACE_URL || BASE_DEFAULT).replace(/\/$/, "");
  const controlToken = process.env.AGENT_CONTROL_TOKEN || "";
  if (spec.auth !== false && !controlToken) return json(res, 503, { error: "Dashboard proxy is not configured" });
  const headers = { Accept: "application/json" };
  if (spec.auth !== false) headers["X-Agent-Token"] = controlToken;
  let upstreamBody = body;
  if (spec.stripId && upstreamBody && typeof upstreamBody === "object") { upstreamBody = { ...upstreamBody }; delete upstreamBody.id; }
  const hasBody = spec.method === "POST";
  if (hasBody) headers["Content-Type"] = "application/json";
  try {
    const upstream = await fetch(base + spec.path, { method: spec.method, headers, body: hasBody ? JSON.stringify(upstreamBody || {}) : undefined, redirect: "follow", signal: AbortSignal.timeout(120000) });
    const text = await upstream.text();
    res.statusCode = upstream.status;
    res.setHeader("Content-Type", upstream.headers.get("content-type") || "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store, max-age=0");
    return res.end(text || "{}");
  } catch (error) {
    const timeout = error?.name === "TimeoutError" || error?.name === "AbortError";
    return json(res, timeout ? 504 : 502, { error: timeout ? "Agent runtime timed out or is waking up" : "Agent runtime is temporarily unavailable" });
  }
}
