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

  stateV6: { method: "GET", path: "/api/v6/state" },
  workspaceV6: { method: "GET", path: "/api/v6/workspace" },
  workspaceSetV6: { method: "POST", path: "/api/v6/workspace" },
  agentsV6: { method: "GET", path: "/api/v6/agents" },
  agentsSetV6: { method: "POST", path: "/api/v6/agents" },
  jobsV6: { method: "GET", path: "/api/v6/jobs" },
  createJobV6: { method: "POST", path: "/api/v6/jobs" },
  browserControlV6: { method: "POST", path: "/api/v6/browser/control" },
  integrationsV6: { method: "GET", path: "/api/v6/integrations" },
  githubConfigV6: { method: "POST", path: "/api/v6/github/config" },
  githubActionV6: { method: "POST", path: "/api/v6/github/action" },
  emailInboxV6: { method: "GET", path: "/api/v6/email/inbox" },
  paymentConfigV6: { method: "POST", path: "/api/v6/payments/config" },
  paymentCreateV6: { method: "POST", path: "/api/v6/payments/create" },
  paymentCheckV6: { method: "POST", path: "/api/v6/payments/check" },
  projectsV6: { method: "GET", path: "/api/v6/projects" },
  notificationsV6: { method: "GET", path: "/api/v6/notifications" },
  auditV6: { method: "GET", path: "/api/v6/audit" },
  searchV6: { method: "GET", path: "/api/v6/search" },

  bootstrapV8: { method: "GET", path: "/api/v8/bootstrap" },
  conversationsV8: { method: "GET", path: "/api/v8/conversations" },
  createConversationV8: { method: "POST", path: "/api/v8/conversations" },
  browserLiveV8: { method: "GET", path: "/api/v8/browser/live" },
  browserControlV8: { method: "POST", path: "/api/v8/browser/control" },
  activityV8: { method: "GET", path: "/api/v8/activity" },
};

const QUICK_OPS = new Set([
  "health", "metrics", "chatSessions", "createChat", "chatHistory", "stateV6", "workspaceV6",
  "agentsV6", "jobsV6", "jobV6", "createJobV6", "jobControlV6", "notificationsV6", "models",
  "bootstrapV8", "conversationsV8", "createConversationV8", "conversationMessagesV8", "sendMessageV8",
  "conversationActionV8", "jobEventsV8", "activityV8"
]);
const BROWSER_OPS = new Set(["browserOpen", "browserAction", "browserState", "browserControlV6", "browserLiveV8", "browserControlV8"]);

function timeoutForOperation(op) {
  if (QUICK_OPS.has(op)) return 15000;
  if (BROWSER_OPS.has(op)) return 40000;
  if (op === "projectBundle") return 90000;
  return 30000;
}

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.end(JSON.stringify(body));
}

function safeBody(req, limit = 160000) {
  if (req.body == null) return undefined;
  const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body;
  const encoded = JSON.stringify(body);
  if (encoded.length > limit) throw new Error("BODY_TOO_LARGE");
  return body;
}

function id(value, { allowDefault = false } = {}) {
  const out = String(value || "");
  if (allowDefault && out === "default") return out;
  if (!UUID.test(out)) throw new Error("INVALID_ID");
  return out;
}

function dynamicOperation(op, body, query) {
  if (op === "task" || op === "retryTask") {
    const resource = id(body?.id || query?.id);
    return { method: op === "task" ? "GET" : "POST", path: `/api/tasks/${resource}${op === "retryTask" ? "/retry" : ""}`, stripId: true };
  }
  if (op === "approval") {
    const resource = id(body?.id);
    return { method: "POST", path: `/api/approvals/${resource}`, stripId: true };
  }
  if (op === "updateLead") {
    const resource = id(body?.id);
    return { method: "POST", path: `/api/leads/${resource}`, stripId: true };
  }
  if (op === "updateSchedule") {
    const resource = id(body?.id);
    return { method: "POST", path: `/api/schedules/${resource}`, stripId: true };
  }
  if (op === "renameChat" || op === "deleteChat") {
    const resource = id(body?.id || query?.id, { allowDefault: true });
    return { method: "POST", path: `/api/chat/sessions/${encodeURIComponent(resource)}${op === "deleteChat" ? "/delete" : ""}`, stripId: true };
  }
  if (op === "chatHistory") {
    const session = String(query?.session_id || "default").slice(0, 100);
    return { method: "GET", path: `/api/chat/history?session_id=${encodeURIComponent(session)}&limit=300` };
  }
  if (op === "projectBundle") {
    const resource = id(body?.id || query?.id);
    return { method: "GET", path: `/api/projects/${resource}/bundle` };
  }
  if (op === "jobV6") {
    const resource = id(body?.id || query?.id);
    return { method: "GET", path: `/api/v6/jobs/${resource}` };
  }
  if (op === "jobControlV6") {
    const resource = id(body?.id || query?.id);
    return { method: "POST", path: `/api/v6/jobs/${resource}/control`, stripId: true };
  }
  if (op === "projectV6") {
    const resource = id(body?.id || query?.id);
    return { method: "GET", path: `/api/v6/projects/${resource}` };
  }
  if (op === "notificationReadV6") {
    const resource = id(body?.id || query?.id);
    return { method: "POST", path: `/api/v6/notifications/${resource}/read`, stripId: true };
  }
  if (op === "conversationMessagesV8") {
    const resource = id(query?.id || body?.id, { allowDefault: true });
    return { method: "GET", path: `/api/v8/conversations/${encodeURIComponent(resource)}/messages` };
  }
  if (op === "sendMessageV8") {
    const resource = id(body?.id || query?.id, { allowDefault: true });
    return { method: "POST", path: `/api/v8/conversations/${encodeURIComponent(resource)}/messages`, stripId: true };
  }
  if (op === "conversationActionV8") {
    const resource = id(body?.id || query?.id, { allowDefault: true });
    return { method: "POST", path: `/api/v8/conversations/${encodeURIComponent(resource)}/action`, stripId: true };
  }
  if (op === "jobEventsV8") {
    const resource = id(body?.id || query?.id);
    return { method: "GET", path: `/api/v8/jobs/${resource}/events` };
  }
  return null;
}

function appendQuery(path, req) {
  const passthrough = new URLSearchParams();
  const skip = new Set(["op", "id"]);
  for (const [key, value] of Object.entries(req.query || {})) {
    if (skip.has(key) || value == null) continue;
    if (Array.isArray(value)) value.forEach(v => passthrough.append(key, String(v)));
    else passthrough.append(key, String(value));
  }
  const text = passthrough.toString();
  if (!text || path.includes("?")) return path;
  return path + "?" + text;
}

export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return json(res, 405, { error: "Method not allowed" });
  }
  const op = String(req.query?.op || "");
  let body;
  try { body = safeBody(req, op === "createJobV6" ? 1400000 : 160000); }
  catch (error) { return json(res, error.message === "BODY_TOO_LARGE" ? 413 : 400, { error: "Invalid request body" }); }
  let spec = STATIC_OPS[op] || null;
  try { spec ||= dynamicOperation(op, body, req.query || {}); }
  catch { return json(res, 400, { error: { code: "INVALID_RESOURCE_ID", message: "Identificador de recurso inválido", recoverable: false } }); }
  if (!spec) return json(res, 400, { error: { code: "UNKNOWN_OPERATION", message: "Operação desconhecida", recoverable: false } });
  if (req.method !== spec.method) return json(res, 405, { error: { code: "WRONG_METHOD", message: "Método inválido para esta operação", recoverable: false } });

  const base = String(process.env.HF_SPACE_URL || BASE_DEFAULT).replace(/\/$/, "");
  const controlToken = process.env.AGENT_CONTROL_TOKEN || "";
  if (spec.auth !== false && !controlToken) return json(res, 503, { error: { code: "PROXY_NOT_CONFIGURED", message: "Proxy do agente não configurado", recoverable: true, action: "retry" } });
  const headers = { Accept: "application/json" };
  if (spec.auth !== false) headers["X-Agent-Token"] = controlToken;
  let upstreamBody = body;
  if (spec.stripId && upstreamBody && typeof upstreamBody === "object") { upstreamBody = { ...upstreamBody }; delete upstreamBody.id; }
  const hasBody = spec.method === "POST";
  if (hasBody) headers["Content-Type"] = "application/json";
  const path = appendQuery(spec.path, req);
  const timeoutMs = timeoutForOperation(op);
  try {
    const upstream = await fetch(base + path, {
      method: spec.method,
      headers,
      body: hasBody ? JSON.stringify(upstreamBody || {}) : undefined,
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await upstream.text();
    res.statusCode = upstream.status;
    res.setHeader("Content-Type", upstream.headers.get("content-type") || "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("X-007-Upstream-Timeout", String(timeoutMs));
    return res.end(text || "{}");
  } catch (error) {
    const timeout = error?.name === "TimeoutError" || error?.name === "AbortError";
    return json(res, timeout ? 504 : 502, {
      error: {
        code: timeout ? "RUNTIME_TIMEOUT" : "RUNTIME_UNAVAILABLE",
        message: timeout ? "O runtime demorou demais para esta operação" : "O runtime do agente está temporariamente indisponível",
        recoverable: true,
        action: "retry",
      },
    });
  }
}
