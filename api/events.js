const BASE_DEFAULT = "https://china12n-007-ai-agent-runtime.hf.space";
const STREAM_MAX_MS = 50000;

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    res.status(405).end();
    return;
  }
  const token = process.env.AGENT_CONTROL_TOKEN || "";
  if (!token) {
    res.status(503).json({ error: "Realtime bridge not configured" });
    return;
  }

  const base = String(process.env.HF_SPACE_URL || BASE_DEFAULT).replace(/\/$/, "");
  const controller = new AbortController();
  const abortUpstream = () => {
    if (!controller.signal.aborted) controller.abort();
  };
  res.on("close", abortUpstream);

  let timer;
  let reader;
  try {
    const upstream = await fetch(base + "/api/v6/events", {
      headers: { Accept: "text/event-stream", "X-Agent-Token": token },
      signal: controller.signal,
    });
    if (!upstream.ok || !upstream.body) {
      res.status(upstream.status || 502).json({ error: "Realtime runtime unavailable" });
      return;
    }

    res.statusCode = 200;
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.write("retry: 2000\n\n");

    // Vercel caps this function at 60s. End cleanly before the platform kills it;
    // EventSource reconnects, and the client rehydrates persisted state on open.
    timer = setTimeout(abortUpstream, STREAM_MAX_MS);
    timer.unref?.();
    reader = upstream.body.getReader();
    while (!controller.signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(Buffer.from(value))) {
        await new Promise(resolve => res.once("drain", resolve));
      }
    }
  } catch (error) {
    if (!res.headersSent) res.status(502).json({ error: "Realtime bridge unavailable" });
  } finally {
    clearTimeout(timer);
    try { reader?.cancel().catch(() => {}); } catch {}
    if (!res.writableEnded && !res.destroyed) res.end();
  }
}
