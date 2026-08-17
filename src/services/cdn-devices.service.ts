import { createCdnSession, fetchCdnPath, fetchCdnPathWithSession, type CdnSession } from "./cdn-client.service.js";

export type CdnActiveSession = {
  id: string;
  user: string;
  agent: string;
  createdAt: string;
  lastAccess: string;
  active: string;
  source?: "active-session" | "account";
};

export type CdnAccountMatch = {
  id: string;
  name: string;
  username: string;
  email: string;
  source: "account";
};

type CdnSessionOptions = {
  settings: ReturnType<typeof parseSessionSettings>;
  activeSessions: CdnActiveSession[];
  source: {
    settingsPath: string;
    activePath: string;
    deletePath: string;
  };
  cached?: boolean;
};

let sessionOptionsCache: { expiresAt: number; data: CdnSessionOptions } | null = null;

export async function fetchCdnSessionOptions(input: { refresh?: boolean } = {}) {
  if (!input.refresh && sessionOptionsCache && sessionOptionsCache.expiresAt > Date.now()) {
    return { ...sessionOptionsCache.data, cached: true };
  }
  const data = await loadCdnSessionOptions();
  sessionOptionsCache = { data, expiresAt: Date.now() + 60_000 };
  return { ...data, cached: false };
}

function clearSessionOptionsCache() {
  sessionOptionsCache = null;
}

async function loadCdnSessionOptions(): Promise<CdnSessionOptions> {
  const session = await createCdnSession();
  const [{ html: sessionHtml }, activeSessions] = await Promise.all([
    fetchCdnPathWithSession(session, "/origin/account/session"),
    fetchAllActiveSessions(session)
  ]);
  return {
    settings: parseSessionSettings(sessionHtml),
    activeSessions,
    source: {
      settingsPath: "/origin/account/session",
      activePath: "/origin/account/active?_pjax=%23active-grid",
      deletePath: "/origin/account/clear-devices?acc_id=:id"
    }
  };
}

export async function updateCdnSessionSettings(input: { lifetime: number; economic: boolean }) {
  clearSessionOptionsCache();
  const body = new URLSearchParams();
  body.set("lifetime", String(input.lifetime));
  body.set("economic", input.economic ? "1" : "0");
  await fetchCdnPath("/origin/account/load-session", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });
  return fetchCdnSessionOptions({ refresh: true });
}

export async function clearCdnDevices(ids: string[]) {
  const session = await createCdnSession();
  const selected = uniqueIds(ids);
  if (!selected.length) return { cleared: 0, activeSessions: await fetchAllActiveSessions(session) };

  for (const id of selected) await clearAccountDevices(session, id);
  clearSessionOptionsCache();
  return { cleared: selected.length, activeSessions: await fetchAllActiveSessions(session) };
}

export async function searchCdnDeviceAccounts(term: string) {
  const session = await createCdnSession();
  return findAccountsByTerm(session, term);
}

export async function clearCdnDevicesByLogin(login: string) {
  const session = await createCdnSession();
  const accounts = await findAccountsByTerm(session, login);
  const ids = uniqueIds(accounts.map((account) => account.id));
  for (const id of ids) await clearAccountDevices(session, id);
  clearSessionOptionsCache();
  return { cleared: ids.length, matchedAccounts: accounts, activeSessions: await fetchAllActiveSessions(session) };
}

async function clearAccountDevices(session: CdnSession, accountId: string) {
  await fetchCdnPathWithSession(session, `/origin/account/clear-devices?acc_id=${encodeURIComponent(accountId)}`, {
    okStatuses: [302, 303]
  });
}

async function fetchAllActiveSessions(session: CdnSession) {
  const first = await fetchActiveSessionsPage(session, 1);
  const pages = activePaginationPages(first.html);
  const rows = [...parseActiveSessions(first.html)];
  for (const page of pages.filter((item) => item > 1).slice(0, 20)) {
    const current = await fetchActiveSessionsPage(session, page);
    rows.push(...parseActiveSessions(current.html));
  }
  return dedupeActiveSessions(rows);
}

function fetchActiveSessionsPage(session: CdnSession, page: number) {
  return fetchCdnPathWithSession(session, `/origin/account/active?_pjax=%23active-grid&page=${page}`, {
    headers: pjaxHeaders("#active-grid", "/origin/account/active")
  });
}

async function findAccountsByTerm(session: CdnSession, term: string): Promise<CdnAccountMatch[]> {
  const variants = loginVariants(term);
  const fields = ["username", "name", "email"];
  const matches = new Map<string, CdnAccountMatch>();
  for (const variant of variants) {
    for (const field of fields) {
      const { html } = await fetchCdnPathWithSession(session, `/origin/account/index?_pjax=%23account-pjax&Account%5B${field}%5D=${encodeURIComponent(variant)}`, {
        headers: pjaxHeaders("#account-pjax", "/origin/account/index")
      });
      for (const account of parseAccounts(html)) matches.set(account.id, account);
    }
  }
  return [...matches.values()];
}

function pjaxHeaders(container: string, refererPath: string) {
  return {
    Referer: refererPath,
    "X-Requested-With": "XMLHttpRequest",
    "X-PJAX": "true",
    "X-PJAX-Container": container
  };
}

function activePaginationPages(html: string) {
  const pages = new Set<number>([1]);
  for (const match of html.matchAll(/account\/active\?[^"']*page=(\d+)/gi)) {
    const page = Number(match[1]);
    if (Number.isInteger(page) && page > 0) pages.add(page);
  }
  return [...pages].sort((a, b) => a - b);
}

function parseAccounts(html: string): CdnAccountMatch[] {
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((match) => match[1]);
  return rows.map((row) => {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) => text(cell[1]));
    const id = accountViewId(row);
    return { id, name: cells[0] || "-", username: cells[1] || "-", email: cells[2] || "-", source: "account" as const };
  }).filter((row) => row.id && !/Nenhum resultado/i.test(`${row.name} ${row.username} ${row.email}`));
}

function parseSessionSettings(html: string) {
  return {
    lifetime: Number(attrByName(html, "lifetime") || 0),
    economic: /<option[^>]+value=["']1["'][^>]*selected/i.test(html),
    minLifetime: Number(html.match(/name=["']lifetime["'][^>]*min=["']?(\d+)/i)?.[1] || 30),
    maxLifetime: Number(html.match(/name=["']lifetime["'][^>]*max=["']?(\d+)/i)?.[1] || 864000)
  };
}

function parseActiveSessions(html: string): CdnActiveSession[] {
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((match) => match[1]);
  return rows.map((row) => {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) => text(cell[1]));
    const id = accountViewId(row) || cells.join("|");
    return { id, user: cells[0] || "-", agent: cells[1] || "-", createdAt: cells[2] || "-", lastAccess: cells[3] || "-", active: cells[4] || "-", source: "active-session" as const };
  }).filter((row) => row.id && row.user !== "Nenhum resultado foi encontrado.");
}

function attrByName(html: string, name: string) {
  const input = html.match(new RegExp(`<input[^>]+name=["']${name}["'][^>]*>`, "i"))?.[0] || "";
  return input.match(/value=["']([^"']*)["']/i)?.[1] || "";
}

function accountViewId(html: string) {
  return html.match(/\/origin\/account\/view\?id=(\d+)/i)?.[1] || "";
}

function dedupeActiveSessions(rows: CdnActiveSession[]) {
  const map = new Map<string, CdnActiveSession>();
  for (const row of rows) map.set(`${row.id}:${row.user}:${row.agent}`, row);
  return [...map.values()];
}

function uniqueIds(ids: string[]) {
  return [...new Set(ids.map((id) => String(id || "").trim()).filter((id) => /^\d+$/.test(id)))];
}

function loginVariants(term: string) {
  const raw = term.trim();
  const digits = raw.replace(/\D/g, "");
  return [...new Set([
    raw,
    digits,
    digits.replace(/^0+/, ""),
    digits ? `55${digits.replace(/^0+/, "")}` : ""
  ].filter(Boolean))];
}

function text(html: string) {
  return html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}
