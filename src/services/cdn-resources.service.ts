import { getSettings } from "./settings.service.js";
import { fetchCdnPath } from "./cdn-client.service.js";

type ResourceStatus = "integrated" | "mapped" | "pending";

const knownIntegrations: Record<string, { module: string; status: ResourceStatus; localRoute: string; note: string }> = {
  "/origin/channel/index": { module: "Canais CDN", status: "integrated", localRoute: "#channels", note: "Coleta, histórico, status e dashboard." },
  "/origin/channel/metrics": { module: "Métricas CDN", status: "integrated", localRoute: "#dashboard", note: "Usado pelo worker e M3U automático." },
  "/origin/account/index": { module: "Dispositivos", status: "mapped", localRoute: "#devices", note: "Sessões e opções quando expostas pelo painel." },
  "/origin/account/playlist": { module: "M3U / listas", status: "mapped", localRoute: "#m3u", note: "Busca leve de links extras; lista principal vem das métricas." },
  "/origin/user/index": { module: "Usuários CDN", status: "pending", localRoute: "#cdnResources", note: "Mapeado para integração futura após confirmar ações seguras." },
  "/origin/user/playlist": { module: "Playlist por usuário", status: "pending", localRoute: "#cdnResources", note: "Mapeado para integração futura." }
};

export async function fetchCdnResources() {
  const settings = await getSettings();
  const baseUrl = settings["cdn.baseUrl"] || "";
  const channelPath = settings["cdn.channelPath"] || "/origin/channel/index";
  const { html } = await fetchCdnPath(channelPath);
  const links = uniqueResources(extractLinks(html, baseUrl));
  const forms = extractForms(html);
  const buttons = extractButtons(html);
  const resources = links.map((link) => {
    const known = knownIntegrations[link.path];
    return {
      ...link,
      module: known?.module || labelFromPath(link.path),
      status: known?.status || "pending",
      localRoute: known?.localRoute || "#cdnResources",
      note: known?.note || "Recurso identificado no painel original; ainda nao integrado para escrita."
    };
  });
  for (const [path, known] of Object.entries(knownIntegrations)) {
    if (!resources.some((item) => item.path === path)) {
      resources.push({
        label: known.module,
        path,
        url: safeUrl(path, baseUrl),
        module: known.module,
        status: known.status,
        localRoute: known.localRoute,
        note: known.note
      });
    }
  }
  return {
    baseUrl,
    scannedPath: channelPath,
    scannedAt: new Date().toISOString(),
    resources: resources.sort((a, b) => statusWeight(a.status) - statusWeight(b.status) || a.module.localeCompare(b.module)),
    forms,
    buttons
  };
}

function extractLinks(html: string, baseUrl: string) {
  const links: Array<{ label: string; path: string; url: string }> = [];
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = match[1];
    if (!href || href === "#" || /^javascript:/i.test(href)) continue;
    try {
      const url = new URL(href, baseUrl);
      if (!url.pathname.startsWith("/origin/")) continue;
      links.push({ label: text(match[2]) || labelFromPath(url.pathname), path: url.pathname, url: url.toString() });
    } catch {
      // Ignore malformed links from source panel.
    }
  }
  return links;
}

function extractForms(html: string) {
  return [...html.matchAll(/<form\b([^>]*)>/gi)].slice(0, 20).map((match) => ({
    action: attr(match[1], "action") || "",
    method: (attr(match[1], "method") || "GET").toUpperCase()
  }));
}

function extractButtons(html: string) {
  const labels = new Set<string>();
  for (const match of html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>|<input\b[^>]*type=["'](?:submit|button)["'][^>]*>/gi)) {
    const label = text(match[1] || "") || attr(match[0], "value") || "";
    if (label) labels.add(label);
  }
  return [...labels].slice(0, 50).map((label) => ({ label }));
}

function uniqueResources(items: Array<{ label: string; path: string; url: string }>) {
  const map = new Map<string, { label: string; path: string; url: string }>();
  for (const item of items) if (!map.has(item.path)) map.set(item.path, item);
  return [...map.values()];
}

function safeUrl(path: string, baseUrl: string) {
  try {
    return new URL(path, baseUrl).toString();
  } catch {
    return path;
  }
}

function labelFromPath(path: string) {
  return path.split("/").filter(Boolean).slice(-2).join(" / ") || path;
}

function statusWeight(status: ResourceStatus) {
  return status === "integrated" ? 0 : status === "mapped" ? 1 : 2;
}

function attr(html: string, name: string) {
  return html.match(new RegExp(`${name}=["']([^"']*)["']`, "i"))?.[1] || null;
}

function text(html: string) {
  return html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}
