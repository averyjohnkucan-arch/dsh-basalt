import { randomBytes, timingSafeEqual } from "node:crypto";
/** DSH's Connection registry authenticates the owner and checks Host/Origin before this route runs. */
export const actionPath = "/api/dsh-basalt";

export function handler(service) {
  return async (request) => {
    const respond = (status, body) =>
      Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
    if (
      request.method !== "POST" ||
      !/^application\/json(?:;|$)/i.test(
        request.headers.get("content-type") || "",
      )
    )
      return respond(405, { error: "POST JSON required" });
    try {
      const body = await request.text();
      if (new TextEncoder().encode(body).length > 4 * 1024 * 1024)
        return respond(413, { error: "Request exceeds 4 MiB" });
      const { action, payload } = JSON.parse(body);
      return respond(200, { result: await service.action(action, payload) });
    } catch (error) {
      return respond(400, { error: error.message });
    }
  };
}

/** Older Harness web servers authenticate owner-only plugin actions with a per-boot capability. */
export function attachWebRoute(scope, service) {
  const web = scope.get("webServer");
  const path = "/plugins/dsh-basalt/action";
  const token = randomBytes(32).toString("hex");
  const secret = Buffer.from("Bearer " + token);
  const action = handler(service);
  scope.on("webserver/index-inject", (table, peer) => {
    if (peer?.principal?.kind !== "owner") return;
    table.push({
      kind: "global",
      name: "__DSH_BASALT__",
      value: { path, token },
    });
  });
  scope.effect(() =>
    web.register({
      kind: "exact",
      path,
      async handler(req, res) {
        function send(code, data) {
          res.writeHead(code, {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          });
          res.end(data);
        }
        const auth = Buffer.from(req.headers.authorization || "");
        if (secret.length !== auth.length || !timingSafeEqual(secret, auth))
          return send(401, '{"error":"Owner access required"}');
        if (req.headers.origin && req.headers.origin !== web.getOrigin())
          return send(403, '{"error":"Origin refused"}');
        if (req.method !== "POST")
          return send(405, '{"error":"POST JSON required"}');
        try {
          const parts = [];
          let size = 0;
          for await (const piece of req) {
            size += piece.length;
            if (size > 4 * 1024 * 1024)
              return send(413, '{"error":"Request exceeds 4 MiB"}');
            parts.push(piece);
          }
          const out = await action(
            new Request("http://localhost" + path, {
              method: "POST",
              headers: { "Content-Type": req.headers["content-type"] || "" },
              body: Buffer.concat(parts),
            }),
          );
          send(out.status, await out.text());
        } catch (error) {
          send(400, JSON.stringify({ error: error.message }));
        }
      },
    }),
  );
}
