import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const publicRoot = join(projectRoot, "public");
const port = Number(process.env.CDNTV_UI_TEST_PORT || 4173);
const requestCounts = {
  login: 0,
  channels: 0,
  sessionFailures: 0,
  dashboard: 0,
  history: 0,
  streams: 0,
  power: 0
};
let expireNextChannelRequest = false;

const baseChannels = [
  channel("channel-1", "cdn-1001", 1, "TV Bahia", "stable", 6831, 139, 0),
  channel("channel-2", "cdn-1002", 2, "Amazon Prime 1", "disabled", 0, 5, 0),
  channel("channel-3", "cdn-1003", 3, "Globo News", "unstable", 3280, 12, 742),
  channel("channel-4", "cdn-1004", 4, "Canal Esporte", "offline", 0, 21, 1860),
  ...Array.from({ length: 23 }, (_, index) => channel(
    `channel-${index + 5}`,
    `cdn-${index + 1005}`,
    index + 5,
    `Canal Demonstração ${String(index + 1).padStart(2, "0")}`,
    "stable",
    4100 + index,
    index + 1,
    0
  ))
];

function channel(id, externalId, number, name, normalizedStatus, bitrateKbps, falls, unstableSeconds) {
  return {
    id,
    external_id: externalId,
    number,
    name,
    normalized_status: normalizedStatus,
    bitrate_kbps: bitrateKbps,
    runtime: "18:25:49",
    last_changed_at: "2026-07-30T13:50:48.000Z",
    falls,
    unstable_seconds: unstableSeconds
  };
}

function json(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(payload));
}

function channelSummary() {
  const count = (status) => baseChannels.filter((item) => item.normalized_status === status).length;
  return {
    total: baseChannels.length,
    stable: count("stable"),
    unstable: count("unstable"),
    offline: count("offline"),
    disabled: count("disabled"),
    attention: count("unstable") + count("offline"),
    last_collection_at: new Date(Date.UTC(2026, 6, 30, 20, 0, requestCounts.channels)).toISOString(),
    last_collection_status: "success"
  };
}

async function serveStatic(requestPath, response) {
  const decoded = decodeURIComponent(requestPath === "/" ? "/index.html" : requestPath);
  const safePath = normalize(decoded).replace(/^([/\\])+/, "");
  const absolutePath = resolve(publicRoot, safePath);
  if (!absolutePath.startsWith(`${publicRoot}\\`) && absolutePath !== publicRoot) {
    json(response, 403, { error: "Caminho inválido." });
    return;
  }
  try {
    const fileStats = await stat(absolutePath);
    if (!fileStats.isFile()) throw new Error("not-file");
    const type = {
      ".css": "text/css; charset=utf-8",
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".md": "text/markdown; charset=utf-8",
      ".png": "image/png",
      ".svg": "image/svg+xml"
    }[extname(absolutePath).toLowerCase()] || "application/octet-stream";
    response.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
    createReadStream(absolutePath).pipe(response);
  } catch {
    json(response, 404, { error: "Arquivo não encontrado." });
  }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url || "/", `http://${request.headers.host || `127.0.0.1:${port}`}`);
  const pathname = url.pathname;

  if (pathname === "/__fixture-state") {
    json(response, 200, requestCounts);
    return;
  }

  if (pathname === "/__fixture/expire-next-channel-request" && request.method === "POST") {
    expireNextChannelRequest = true;
    json(response, 200, { ok: true });
    return;
  }

  if (pathname === "/api/dashboard") {
    requestCounts.dashboard += 1;
    json(response, 200, {
      kpi: { stable: 24, unstable: 1, offline: 1, fallen_today: 4 },
      lastRun: { finished_at: "2026-07-30T20:00:00.000Z" },
      channelConnections: { total: 1268 }
    });
    return;
  }

  if (pathname === "/api/auth/login" && request.method === "POST") {
    requestCounts.login += 1;
    json(response, 200, {
      token: "fixture-token",
      user: {
        id: "fixture-admin",
        name: "Operador de teste",
        email: "operador.fixture@local.invalid",
        role: "admin"
      }
    });
    return;
  }

  if (pathname === "/api/channels" && request.method === "GET") {
    requestCounts.channels += 1;
    if (expireNextChannelRequest) {
      expireNextChannelRequest = false;
      requestCounts.sessionFailures += 1;
      json(response, 401, { error: "Sessao invalida" });
      return;
    }
    const page = Math.max(Number(url.searchParams.get("page") || 1), 1);
    const limit = Math.max(Number(url.searchParams.get("limit") || 25), 1);
    const search = String(url.searchParams.get("search") || "").trim().toLocaleLowerCase("pt-BR");
    const status = String(url.searchParams.get("status") || "").trim();
    const filtered = baseChannels.filter((item) => {
      const matchesSearch = !search || item.name.toLocaleLowerCase("pt-BR").includes(search);
      const matchesStatus = !status || item.normalized_status === status;
      return matchesSearch && matchesStatus;
    });
    const offset = (page - 1) * limit;
    json(response, 200, {
      data: filtered.slice(offset, offset + limit),
      total: filtered.length,
      page,
      limit,
      summary: channelSummary()
    });
    return;
  }

  if (/^\/api\/channels\/[^/]+\/history$/.test(pathname) && request.method === "GET") {
    requestCounts.history += 1;
    json(response, 200, {
      events: [
        {
          occurred_at: "2026-07-30T19:58:00.000Z",
          from_status: "unstable",
          to_status: "stable"
        }
      ],
      samples: [
        {
          collected_at: "2026-07-30T20:00:00.000Z",
          normalized_status: "stable",
          bitrate_kbps: 6831
        }
      ]
    });
    return;
  }

  if (/^\/api\/cdn-streams\/[^/]+$/.test(pathname) && request.method === "GET") {
    requestCounts.streams += 1;
    json(response, 200, {
      streams: [
        {
          id: "stream-1",
          group: "1",
          uri: "https://fixture.local/tv-bahia/index.m3u8",
          enabled: true,
          typeLabel: "Pulled HLS",
          video: "H.264",
          audio: "AAC"
        }
      ]
    });
    return;
  }

  if (/^\/api\/cdn-channels\/[^/]+\/power$/.test(pathname) && request.method === "POST") {
    requestCounts.power += 1;
    json(response, 409, { error: "Ação de energia bloqueada pelo fixture de validação." });
    return;
  }

  if (pathname.startsWith("/api/")) {
    json(response, 200, {});
    return;
  }

  await serveStatic(pathname, response);
});

server.listen(port, "127.0.0.1", () => {
  process.stdout.write(`CdnTV UI fixture disponível em http://127.0.0.1:${port}\n`);
});
