const BASE_DEFAULT = "https://china12n-007-ai-agent-runtime.hf.space";
const STREAM_ROTATE_MS = 45000;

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
  let rotate = false;
  const rotateTimer = setTimeout(() => {
    rotate = true;
    controller.abort();
  }, STREAM_ROTATE_MS);
  req.on("close", () => controller.abort());

  try {
    const upstream = await fetch(base + "/api/v6/events", {
      headers: { Accept: "text/event-stream", "X-Agent-Token": token },
      signal: controller.signal,
      redirect: "follow",
    });
    if (!upstream.ok || !upstream.body) {
      res.status(upstream.status || 502).json({ error: "Realtime runtime unavailable" });
      return;
    }

    res.statusCode = 200;
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.setHeader("X-007-Stream-Rotate", String(STREAM_ROTATE_MS));
    res.write(": connected\n\n");

    const reader = upstream.body.getReader();
    while (!controller.signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
  } catch (error) {
    // A planned rotation closes before Vercel's hard function deadline. EventSource
    // reconnects and the backend event ids keep the UI idempotent.
    if (!rotate && !controller.signal.aborted) {
      if (!res.headersSent) {
        res.status(502).json({ error: "Realtime bridge unavailable" });
        return;
      }
      res.write(`event: error\ndata: ${JSON.stringify({ code: "REALTIME_BRIDGE_INTERRUPTED", message: "Reconectando realtime" })}\n\n`);
    }
  } finally {
    clearTimeout(rotateTimer);
    if (!res.writableEnded) res.end();
  }
}
