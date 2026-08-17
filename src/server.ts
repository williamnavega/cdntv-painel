import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import pinoHttp from "pino-http";
import { env } from "./env.js";
import { logger } from "./utils/logger.js";
import { authRouter } from "./routes/auth.routes.js";
import { apiRouter } from "./routes/api.routes.js";
import { cdnAuthRouter } from "./routes/cdn-auth.routes.js";
import { cdntvAdminRouter, cdntvProxyRouter } from "./routes/cdntv-proxy.routes.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../");
const publicDir = path.join(root, "public");
const app = express();

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: env.APP_BASE_URL || true, credentials: false }));
app.use(express.json({ limit: "512kb" }));
app.use((pinoHttp as unknown as (options: Record<string, unknown>) => express.RequestHandler)({ logger }));

app.get("/health", (_req, res) => res.json({ status: "ok", service: "cdn-tv-monitor", time: new Date().toISOString() }));
app.use("/cdn-auth", cdnAuthRouter);
app.use("/api/cdntv", cdntvProxyRouter);
app.use("/api/auth", authRouter);
app.use("/api/admin/cdntv", cdntvAdminRouter);
app.use("/api", apiRouter);
app.use((req, res, next) => {
  if (req.path === "/" || req.path.endsWith(".html") || req.path.endsWith(".js") || req.path.endsWith(".css")) {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("Surrogate-Control", "no-store");
  }
  next();
});
app.use(express.static(publicDir, {
  etag: false,
  maxAge: 0,
  setHeaders: (res, filePath) => {
    if (filePath.endsWith(".html") || filePath.endsWith(".js") || filePath.endsWith(".css")) {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.setHeader("Surrogate-Control", "no-store");
    }
  }
}));
app.get("*", (_req, res) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.sendFile(path.join(publicDir, "index.html"));
});

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = err instanceof Error ? err.message : "erro interno";
  logger.error({ err: message }, "request failed");
  res.status(400).json({ error: message });
});

app.listen(env.APP_PORT, () => logger.info({ port: env.APP_PORT }, "cdn-tv-monitor iniciado"));
