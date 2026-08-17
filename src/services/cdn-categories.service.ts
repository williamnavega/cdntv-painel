import { fetchCdnPathWithSession, type CdnSession } from "./cdn-client.service.js";

export type CdnCategory = {
  id: string;
  name: string;
  rating: number;
};

export type CdnChannelCategoryEntry = {
  externalId: string;
  name: string;
  categories: Array<{ name: string; rating: number }>;
};

export async function listCdnCategoriesWithSession(session: CdnSession) {
  const { html } = await fetchCdnPathWithSession(session, "/origin/category/index?_pjax=%23channel-pjax", {
    headers: {
      "X-PJAX": "true",
      "X-PJAX-Container": "#channel-pjax",
      "X-Requested-With": "XMLHttpRequest"
    }
  });
  return parseCategoryRows(html);
}

export async function createCdnCategoryWithSession(session: CdnSession, input: { name: string; rating?: number }) {
  const name = input.name.trim();
  if (!name) throw new Error("Nome da categoria obrigatorio");
  const rating = Number.isFinite(input.rating) ? Number(input.rating) : 0;
  const page = await fetchCdnPathWithSession(session, "/origin/category/create");
  const form = page.html.match(/<form\b[\s\S]*?<\/form>/i)?.[0] || page.html;
  const params = formParams(form);
  params.set("Category[name]", name);
  params.set("Category[rating]", String(rating));
  params.set("Category[favicon]", params.get("Category[favicon]") || "");
  params.set("Category[faviconPath]", "");
  const response = await fetchCdnPathWithSession(session, "/origin/category/create", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params,
    okStatuses: [200, 302, 303]
  });
  if (/has-error|error-summary|não pode|nao pode|inválid|invalid|required/i.test(response.html)) {
    throw new Error(`CDN rejeitou categoria ${name}`);
  }
  const categories = await listCdnCategoriesWithSession(session);
  const created = categories.find((category) => normalizeCategoryName(category.name) === normalizeCategoryName(name));
  if (!created) throw new Error(`Categoria ${name} nao apareceu na CDN destino apos criacao`);
  return created;
}

export async function fetchCdnChannelCategoryCatalog(session: CdnSession) {
  const { html } = await fetchCdnPathWithSession(session, "/origin/category/add-channel");
  const raw = extractJsArray(html, "ementsAll");
  const rows = JSON.parse(raw) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    externalId: String(row.id || ""),
    name: String(row.name || ""),
    categories: Array.isArray(row.categories_names)
      ? (row.categories_names as Array<Record<string, unknown>>).map((category) => ({
        name: String(category.name || "").trim(),
        rating: Number(category.rating || 0)
      })).filter((category) => category.name)
      : []
  })).filter((row) => row.externalId) satisfies CdnChannelCategoryEntry[];
}

export async function updateCdnChannelCategoriesWithSession(session: CdnSession, channelExternalId: string, categoryIds: string[]) {
  const page = await fetchCdnPathWithSession(session, `/origin/channel/update?id=${encodeURIComponent(channelExternalId)}`);
  const form = page.html.match(/<form\b[\s\S]*?<\/form>/i)?.[0];
  if (!form) throw new Error(`Formulario do canal ${channelExternalId} nao encontrado`);
  const params = formParams(form);
  params.delete("Channel[categories]");
  params.delete("Channel[categories][]");
  params.append("Channel[categories]", "");
  for (const id of [...new Set(categoryIds.map(String).filter(Boolean))]) {
    params.append("Channel[categories][]", id);
  }
  const response = await fetchCdnPathWithSession(session, `/origin/channel/update?id=${encodeURIComponent(channelExternalId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params,
    okStatuses: [200, 302, 303]
  });
  if (/has-error|error-summary|não pode|nao pode|inválid|invalid|required/i.test(response.html)) {
    throw new Error(`CDN rejeitou atualizacao de categorias do canal ${channelExternalId}`);
  }
  const after = await fetchCdnPathWithSession(session, `/origin/channel/update?id=${encodeURIComponent(channelExternalId)}`);
  const selected = selectedCategoryIds(after.html);
  const expected = [...new Set(categoryIds.map(String).filter(Boolean))].sort();
  if (selected.sort().join(",") !== expected.join(",")) {
    throw new Error(`Categorias do canal ${channelExternalId} nao conferem apos atualizacao`);
  }
  return { categoryIds: expected };
}

export function normalizeCategoryName(value: string) {
  return String(value || "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function parseCategoryRows(html: string) {
  const rows = html.match(/<tr\b[^>]*data-key=["'][^"']+["'][\s\S]*?<\/tr>/gi) || [];
  return rows.map((row) => {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((match) => match[1] || "");
    const id = attr(row, "data-key") || text(cells[0] || "");
    const name = text(cells[1] || "");
    const rating = Number(text(cells[2] || "0")) || 0;
    return id && name ? { id, name, rating } : null;
  }).filter((row): row is CdnCategory => Boolean(row));
}

function selectedCategoryIds(html: string) {
  const select = html.match(/<select\b[^>]*name=["']Channel\[categories\]\[\]["'][\s\S]*?<\/select>/i)?.[0] || "";
  return (select.match(/<option\b[^>]*>/gi) || [])
    .filter((option) => /\bselected\b/i.test(option))
    .map((option) => attr(option, "value"))
    .filter(Boolean);
}

function formParams(form: string) {
  const params = new URLSearchParams();
  for (const input of form.match(/<input\b[^>]*>/gi) || []) {
    const name = attr(input, "name");
    const type = (attr(input, "type") || "text").toLowerCase();
    if (!name || type === "file") continue;
    if ((type === "checkbox" || type === "radio") && !/\bchecked\b/i.test(input)) continue;
    params.append(name, attr(input, "value") || "");
  }
  for (const select of form.match(/<select\b[\s\S]*?<\/select>/gi) || []) {
    const name = attr(select, "name");
    if (!name) continue;
    const options = select.match(/<option\b[^>]*>/gi) || [];
    const selected = options.filter((option) => /\bselected\b/i.test(option)).map((option) => attr(option, "value"));
    const values = selected.length ? selected : [options[0] ? attr(options[0], "value") : ""];
    for (const value of values) params.append(name, value);
  }
  for (const textarea of form.match(/<textarea\b[\s\S]*?<\/textarea>/gi) || []) {
    const name = attr(textarea, "name");
    if (name) params.append(name, text(textarea));
  }
  return params;
}

function extractJsArray(html: string, variableName: string) {
  const marker = new RegExp(`const\\s+${variableName}\\s*=\\s*\\[`, "m");
  const match = marker.exec(html);
  if (!match) throw new Error(`Catalogo ${variableName} nao encontrado na CDN`);
  const start = match.index + match[0].lastIndexOf("[");
  let depth = 0;
  let inString: string | null = null;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const char = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === inString) inString = null;
      continue;
    }
    if (char === "\"" || char === "'") inString = char;
    else if (char === "[") depth++;
    else if (char === "]") {
      depth--;
      if (depth === 0) return html.slice(start, i + 1);
    }
  }
  throw new Error(`Catalogo ${variableName} incompleto na CDN`);
}

function attr(html: string, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return html.match(new RegExp(`${escaped}=["']([^"']*)["']`, "i"))?.[1] || "";
}

function text(html: string) {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}
