import { parse as parseCookie } from "cookie";
import { env } from "../env.js";
import { getSettings } from "./settings.service.js";

class CookieJar {
  private values = new Map<string, string>();

  add(setCookie?: string[] | string | null) {
    const list = Array.isArray(setCookie) ? setCookie : setCookie ? splitSetCookie(setCookie) : [];
    for (const item of list) {
      const parsed = parseCookie(item.split(";")[0]);
      for (const [key, value] of Object.entries(parsed)) this.values.set(key, value);
    }
  }

  header() {
    return [...this.values.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
  }
}

function splitSetCookie(value: string) {
  return value.split(/,(?=\s*[^;, ]+=)/g).map((item) => item.trim()).filter(Boolean);
}

async function request(url: string, init: RequestInit & { timeoutMs: number }, jar: CookieJar) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), init.timeoutMs);
  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        "User-Agent": "HubISP-CDN-Monitor/1.0",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Cookie: jar.header(),
        ...(init.headers || {})
      },
      redirect: "manual"
    });
    const headersWithCookies = response.headers as Headers & { getSetCookie?: () => string[] };
    jar.add(headersWithCookies.getSetCookie?.() || response.headers.get("set-cookie"));
    return response;
  } finally {
    clearTimeout(timeout);
  }
}

export type CdnSessionConfig = {
  baseUrl: string;
  username: string;
  password: string;
  originHost?: string;
  organizationName?: string;
  timeoutMs?: number;
};

export type CdnSession = {
  baseUrl: string;
  jar: CookieJar;
  loginUrl: string;
  timeoutMs: number;
};

async function authenticatedSession() {
  const settings = await getSettings();
  const baseUrl = settings["cdn.baseUrl"] || env.CDN_BASE_URL;
  const username = settings["cdn.username"] || env.CDN_USERNAME;
  const password = settings["cdn.password"] || env.CDN_PASSWORD;
  const originHost = settings["cdn.originHost"] || env.CDN_ORIGIN_HOST;
  if (!username || !password) throw new Error("Credenciais CDN ausentes");

  return createCdnSessionFromConfig({
    baseUrl,
    username,
    password,
    originHost,
    organizationName: settings["cdn.organizationName"] || "Main Org.",
    timeoutMs: env.COLLECT_TIMEOUT_MS
  });
}

export async function createCdnSessionFromConfig(config: CdnSessionConfig) {
  const baseUrl = config.baseUrl;
  const username = config.username;
  const password = config.password;
  const originHost = config.originHost || "127.0.0.1";
  if (!baseUrl || !username || !password) throw new Error("Credenciais CDN ausentes");

  const jar = new CookieJar();
  const timeoutMs = config.timeoutMs || env.COLLECT_TIMEOUT_MS;
  const loginUrl = new URL("/aaa/auth/login", baseUrl).toString();
  const loginPage = await request(loginUrl, { method: "GET", timeoutMs }, jar);
  if (!loginPage.ok) throw new Error(`Login CDN indisponivel: HTTP ${loginPage.status}`);
  const loginHtml = await loginPage.text();
  const form = loginHtml.match(/<form\b[\s\S]*?<\/form>/i)?.[0];
  if (!form) throw new Error("Login CDN indisponivel: formulario nao encontrado");

  const params = new URLSearchParams();
  for (const input of form.match(/<input\b[^>]*>/gi) || []) {
    const name = attr(input, "name");
    if (name) params.set(name, attr(input, "value") || "");
  }
  params.set("LoginForm[url]", originHost);
  params.set("LoginForm[username]", username);
  params.set("LoginForm[password]", password);

  const loginResponse = await request(loginUrl, {
    method: "POST",
    timeoutMs,
    headers: { "Content-Type": "application/x-www-form-urlencoded", Referer: loginUrl },
    body: params
  }, jar);
  if (![200, 302, 303].includes(loginResponse.status)) throw new Error(`Login CDN falhou: HTTP ${loginResponse.status}`);
  const session = { baseUrl, jar, loginUrl, timeoutMs };
  await switchOrganization(session, config.organizationName || "Main Org.");
  return session;
}

export async function createCdnSession() {
  return authenticatedSession();
}

export async function fetchCdnPath(path: string, init?: Partial<RequestInit>) {
  return fetchCdnPathWithSession(await authenticatedSession(), path, init);
}

export async function fetchCdnPathWithSession(session: CdnSession, path: string, init?: Partial<RequestInit> & { okStatuses?: number[] }) {
  const { baseUrl, jar, timeoutMs, loginUrl } = session;
  const url = new URL(path, baseUrl).toString();
  const response = await request(url, { method: init?.method || "GET", timeoutMs, headers: { Referer: loginUrl, ...(init?.headers || {}) }, body: init?.body }, jar);
  const html = await response.text();
  const okStatuses = new Set([...(init?.okStatuses || []), 200]);
  if (!response.ok && !okStatuses.has(response.status)) {
    const location = response.headers.get("location");
    throw new Error(`CDN indisponivel em ${path}: HTTP ${response.status}${location ? ` -> ${location}` : ""}`);
  }
  if (isLoginPage(html)) throw new Error("Sessao CDN nao autenticada");
  return { html, status: response.status, baseUrl };
}

export async function fetchChannelPage() {
  const settings = await getSettings();
  const channelPath = settings["cdn.channelPath"] || env.CDN_CHANNEL_PATH;
  const { baseUrl, jar, loginUrl, timeoutMs } = await authenticatedSession();

  const pageUrl = new URL(channelPath, baseUrl).toString();
  const pageResponse = await request(pageUrl, { method: "GET", timeoutMs, headers: { Referer: loginUrl } }, jar);
  const html = await pageResponse.text();
  if (!pageResponse.ok) throw new Error(`Pagina de canais indisponivel: HTTP ${pageResponse.status}`);
  if (isLoginPage(html)) throw new Error("Sessao CDN nao autenticada apos login");

  let metrics: unknown = null;
  const metricsResponse = await request(new URL("/origin/channel/metrics", baseUrl).toString(), {
    method: "GET",
    timeoutMs,
    headers: { Referer: pageUrl, "X-Requested-With": "XMLHttpRequest", Accept: "application/json,text/plain,*/*" }
  }, jar);
  if (metricsResponse.ok && metricsResponse.headers.get("content-type")?.includes("application/json")) {
    metrics = await metricsResponse.json().catch(() => null);
  }
  return { html, baseUrl, channelPath, metrics };
}

async function switchOrganization(session: CdnSession, organizationName: string) {
  const name = organizationName.trim();
  if (!name) return;
  const switchUrl = new URL(`/aaa/auth/switch?name=${encodeURIComponent(name)}`, session.baseUrl).toString();
  const response = await request(switchUrl, {
    method: "POST",
    timeoutMs: session.timeoutMs,
    headers: {
      Referer: new URL("/origin/channel/index", session.baseUrl).toString(),
      "X-Requested-With": "XMLHttpRequest",
      Accept: "application/json,text/javascript,*/*;q=0.01"
    }
  }, session.jar);
  if (![200, 204, 302, 303].includes(response.status)) {
    throw new Error(`Troca de organização CDN falhou (${name}): HTTP ${response.status}`);
  }
}

function attr(html: string, name: string) {
  const match = html.match(new RegExp(`${name}=["']([^"']*)["']`, "i"));
  return match?.[1] || null;
}

function isLoginPage(html: string) {
  return /Faça login|login-form|LoginForm\[(username|password)\]/i.test(html);
}
