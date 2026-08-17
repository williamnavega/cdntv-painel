import { query } from "../db/pool.js";
import { createCdnSessionFromConfig, fetchCdnPathWithSession, type CdnSession } from "./cdn-client.service.js";
import { fetchCdnChannelCategoryCatalog, listCdnCategoriesWithSession, normalizeCategoryName, updateCdnChannelCategoriesWithSession } from "./cdn-categories.service.js";
import { fetchChannelViewers } from "./cdn-viewers.service.js";
import { CdntvWebProvider } from "./cdntv-web-provider.service.js";
import { getSettings } from "./settings.service.js";
import { buildSmartChannelOrder, getSmartOrderSettings, saveSmartOrderSettings, type SmartOrderSettings } from "./cdn-smart-order.service.js";

type OrganizerJobType = "sort_numbers_az" | "sort_numbers_priority" | "sort_numbers_smart" | "sync_categories";

type OrganizerJob = {
  id: string;
  type: OrganizerJobType;
  status: string;
  total_items: number;
  processed_items: number;
  failed_items: number;
  result_json: unknown;
  error_message: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
};

type ChannelSummary = {
  externalId: string;
  name: string;
  number: number | null;
  normalizedStatus: string;
};

export async function listCdnOrganizerJobs() {
  const result = await query<OrganizerJob>("SELECT * FROM cdn_organizer_jobs ORDER BY created_at DESC LIMIT 20");
  return result.rows;
}

export async function getCdnOrganizerJob(id: string) {
  const result = await query<OrganizerJob>("SELECT * FROM cdn_organizer_jobs WHERE id=$1", [id]);
  return result.rows[0] || null;
}

export async function previewCdnCategoryOrganization() {
  const channels = await listCurrentCdnChannels();
  let session = await createConfiguredCdnSession();
  const catalog = await fetchCdnChannelCategoryCatalog(session);
  const categories = await listCdnCategoriesWithSession(session);
  const categoryNames = new Set(categories.map((category) => normalizeCategoryName(category.name)));
  const catalogById = new Map(catalog.map((entry) => [entry.externalId, entry.categories.map((category) => category.name)]));
  const preview = channels.map((channel) => {
    const current = catalogById.get(channel.externalId) || [];
    const suggested = suggestedCategoryNames(channel.name, "single").filter((name) => categoryNames.has(normalizeCategoryName(name)));
    const target = suggested.length ? suggested : current.length ? current : categoryNames.has("variedades") ? ["Variedades"] : [];
    return {
      ...channel,
      currentCategories: current,
      suggestedCategories: [...new Set(target)],
      action: sameCategorySet(current, target) ? "keep" : "update"
    };
  });
  return {
    total: preview.length,
    updates: preview.filter((item) => item.action === "update").length,
    categories: categories.map((category) => category.name),
    items: preview.slice(0, 200)
  };
}

export async function startSortChannelsAzJob(input: { userId?: string | null; ip?: string }) {
  const job = await createJob("sort_numbers_az", input.userId || null);
  void runOrganizerJob(job.id, () => sortChannelsAz(job.id, input));
  return job;
}

export async function startSortChannelsPriorityJob(input: { userId?: string | null; ip?: string }) {
  const job = await createJob("sort_numbers_priority", input.userId || null);
  void runOrganizerJob(job.id, () => sortChannelsPriority(job.id, input));
  return job;
}

export async function previewSmartChannelOrganization() {
  const channels = await listCurrentCdnChannels();
  const plan = await buildSmartChannelOrder(channels);
  return {
    settings: plan.settings,
    total: plan.total,
    moved: plan.moved,
    audienceUsed: plan.audienceUsed,
    summary: plan.summary,
    items: plan.items.slice(0, 250)
  };
}

export async function getSmartChannelOrganizationSettings() {
  return getSmartOrderSettings();
}

export async function saveSmartChannelOrganizationSettings(input: Partial<SmartOrderSettings>) {
  return saveSmartOrderSettings(input);
}

export async function startSortChannelsSmartJob(input: { userId?: string | null; ip?: string }) {
  const job = await createJob("sort_numbers_smart", input.userId || null);
  void runOrganizerJob(job.id, () => sortChannelsSmart(job.id, input));
  return job;
}

export async function startSyncChannelCategoriesJob(input: { userId?: string | null; ip?: string; mode?: "merge" | "replace" }) {
  const job = await createJob("sync_categories", input.userId || null);
  void runOrganizerJob(job.id, () => syncChannelCategories(job.id, input));
  return job;
}

async function createJob(type: OrganizerJobType, userId: string | null) {
  const result = await query<OrganizerJob>(
    "INSERT INTO cdn_organizer_jobs(type, status, created_by) VALUES ($1,'pending',$2) RETURNING *",
    [type, userId]
  );
  return result.rows[0];
}

async function runOrganizerJob(jobId: string, runner: () => Promise<unknown>) {
  await query("UPDATE cdn_organizer_jobs SET status='running', started_at=now() WHERE id=$1", [jobId]);
  try {
    const result = await runner();
    await query(
      "UPDATE cdn_organizer_jobs SET status='success', result_json=$2, finished_at=now() WHERE id=$1",
      [jobId, JSON.stringify(result)]
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "erro desconhecido";
    await query(
      "UPDATE cdn_organizer_jobs SET status='failed', error_message=$2, finished_at=now() WHERE id=$1",
      [jobId, message]
    );
  }
}

async function sortChannelsAz(jobId: string, input: { userId?: string | null; ip?: string }) {
  const channels = await listCurrentCdnChannels();
  const sorted = [...channels].sort((a, b) => normalizeName(a.name).localeCompare(normalizeName(b.name), "pt-BR") || Number(a.externalId) - Number(b.externalId));
  return applyChannelNumberPlan(jobId, sorted, input, "cdn.organizer.sort_numbers_az");
}

async function sortChannelsPriority(jobId: string, input: { userId?: string | null; ip?: string }) {
  const channels = await listCurrentCdnChannels();
  const priority = await priorityChannelOrder(channels);
  return applyChannelNumberPlan(jobId, priority, input, "cdn.organizer.sort_numbers_priority");
}

async function sortChannelsSmart(jobId: string, input: { userId?: string | null; ip?: string }) {
  const channels = await listCurrentCdnChannels();
  const plan = await buildSmartChannelOrder(channels);
  const result = await applyChannelNumberPlan(jobId, plan.items, input, "cdn.organizer.sort_numbers_smart");
  return { ...result, audienceUsed: plan.audienceUsed, moved: plan.moved, summary: plan.summary, settings: plan.settings };
}

async function applyChannelNumberPlan(jobId: string, sorted: ChannelSummary[], input: { userId?: string | null; ip?: string }, auditAction: string) {
  const plan = sorted.map((channel, index) => ({ ...channel, targetNumber: index + 1, tempNumber: 900000 + index + 1 }));
  const failures: Array<{ id: string; name: string; phase: string; error: string }> = [];
  await query("UPDATE cdn_organizer_jobs SET total_items=$2 WHERE id=$1", [jobId, plan.length]);

  let session = await createConfiguredCdnSession();
  let processed = 0;
  for (const item of plan) {
    if (Number(item.number) !== item.tempNumber) {
      const result = await updateCdnChannelNumberWithRecovery(session, item.externalId, item.tempNumber);
      session = result.session;
      if (!result.ok) failures.push({ id: item.externalId, name: item.name, phase: "temp", error: result.error || "erro" });
      await wait(150);
    }
    processed += 1;
    if (processed % 20 === 0 || processed === plan.length) await updateProgress(jobId, processed, failures.length);
  }

  processed = 0;
  for (const item of plan) {
    const result = await updateCdnChannelNumberWithRecovery(session, item.externalId, item.targetNumber);
    session = result.session;
    if (!result.ok) failures.push({ id: item.externalId, name: item.name, phase: "final", error: result.error || "erro" });
    processed += 1;
    if (processed % 20 === 0 || processed === plan.length) await updateProgress(jobId, processed, failures.length);
    await wait(150);
  }

  const after = await listCurrentCdnChannels();
  const byId = new Map(after.map((channel) => [channel.externalId, channel]));
  const mismatches = plan
    .map((item) => ({ id: item.externalId, name: item.name, expected: item.targetNumber, got: byId.get(item.externalId)?.number }))
    .filter((item) => Number(item.got) !== Number(item.expected));

  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
    input.userId || null,
    auditAction,
    JSON.stringify({ total: plan.length, failures: failures.length, mismatches: mismatches.length, moved: plan.filter((item) => Number(item.number || 0) !== item.targetNumber).length }),
    input.ip || null
  ]);
  return { total: plan.length, failures, mismatches };
}

async function syncChannelCategories(jobId: string, input: { userId?: string | null; ip?: string; mode?: "merge" | "replace" }) {
  const channels = await listCurrentCdnChannels();
  const session = await createConfiguredCdnSession();
  const catalog = await fetchCdnChannelCategoryCatalog(session);
  const categories = await listCdnCategoriesWithSession(session);
  const categoryByName = new Map(categories.map((category) => [normalizeCategoryName(category.name), category]));
  const currentById = new Map(catalog.map((entry) => [entry.externalId, entry.categories.map((category) => category.name)]));
  const failures: Array<{ id: string; name: string; error: string }> = [];
  const updated: Array<{ id: string; name: string; categories: string[] }> = [];
  await query("UPDATE cdn_organizer_jobs SET total_items=$2 WHERE id=$1", [jobId, channels.length]);

  let processed = 0;
  for (const channel of channels) {
    const current = currentById.get(channel.externalId) || [];
    const suggested = suggestedCategoryNames(channel.name, input.mode === "replace" ? "single" : "merge").filter((name) => categoryByName.has(normalizeCategoryName(name)));
    const targetNames = input.mode === "merge"
      ? [...new Set([...current, ...suggested])]
      : suggested.length ? suggested : current.length ? current : categoryByName.has("variedades") ? ["Variedades"] : [];
    const targetIds = targetNames.map((name) => categoryByName.get(normalizeCategoryName(name))?.id).filter((id): id is string => Boolean(id));
    if (targetIds.length && !sameCategorySet(current, targetNames)) {
      try {
        await updateCdnChannelCategoriesWithSession(session, channel.externalId, targetIds);
        updated.push({ id: channel.externalId, name: channel.name, categories: targetNames });
      } catch (error) {
        failures.push({ id: channel.externalId, name: channel.name, error: error instanceof Error ? error.message : "erro desconhecido" });
      }
      await wait(150);
    }
    processed += 1;
    if (processed % 20 === 0 || processed === channels.length) await updateProgress(jobId, processed, failures.length);
  }

  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
    input.userId || null,
    "cdn.organizer.sync_categories",
    JSON.stringify({ total: channels.length, updated: updated.length, failures: failures.length, mode: input.mode || "merge" }),
    input.ip || null
  ]);
  return { total: channels.length, updated: updated.length, failures };
}

async function updateProgress(jobId: string, processed: number, failed: number) {
  await query("UPDATE cdn_organizer_jobs SET processed_items=$2, failed_items=$3 WHERE id=$1", [jobId, processed, failed]);
}

async function listCurrentCdnChannels() {
  const settings = await getSettings();
  const provider = new CdntvWebProvider({
    baseUrl: settings["cdn.baseUrl"],
    username: settings["cdn.username"],
    password: settings["cdn.password"],
    originHost: settings["cdn.originHost"],
    organizationName: settings["cdn.organizationName"] || "Main Org.",
    timeoutMs: 45000
  });
  await provider.login();
  return (await provider.listChannels()).map((channel) => ({
    externalId: channel.externalId,
    name: channel.name,
    number: channel.number,
    normalizedStatus: channel.normalizedStatus
  })) satisfies ChannelSummary[];
}

async function createConfiguredCdnSession() {
  const settings = await getSettings();
  return createCdnSessionFromConfig({
    baseUrl: settings["cdn.baseUrl"],
    username: settings["cdn.username"],
    password: settings["cdn.password"],
    originHost: settings["cdn.originHost"],
    organizationName: settings["cdn.organizationName"] || "Main Org.",
    timeoutMs: 15000
  });
}

async function updateCdnChannelNumberWithRecovery(session: CdnSession, channelExternalId: string, number: number) {
  const first = await updateCdnChannelNumber(session, channelExternalId, number);
  if (first.ok) return { ...first, session };
  const freshSession = await createConfiguredCdnSession().catch(() => null);
  if (!freshSession) return { ...first, session };
  const second = await updateCdnChannelNumber(freshSession, channelExternalId, number);
  return { ...second, session: freshSession, error: second.error || first.error };
}

async function updateCdnChannelNumber(session: CdnSession, channelExternalId: string, number: number) {
  let lastError = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const page = await fetchCdnPathWithSession(session, `/origin/channel/update?id=${encodeURIComponent(channelExternalId)}`);
      const form = page.html.match(/<form\b[\s\S]*?<\/form>/i)?.[0];
      if (!form) throw new Error(`Formulario do canal ${channelExternalId} nao encontrado`);
      const params = formParams(form);
      params.set("Channel[number]", String(number));
      const response = await fetchCdnPathWithSession(session, `/origin/channel/update?id=${encodeURIComponent(channelExternalId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: params,
        okStatuses: [200, 302, 303]
      });
      if (/has-error|error-summary|não pode|nao pode|inválid|invalid|required/i.test(response.html)) {
        throw new Error(`CDN rejeitou numero ${number} para canal ${channelExternalId}`);
      }
      return { ok: true };
    } catch (error) {
      lastError = error instanceof Error ? error.message : "erro desconhecido";
      await wait(attempt * 1000);
    }
  }
  return { ok: false, error: lastError };
}

function suggestedCategoryNames(channelName: string, mode: "single" | "merge" = "single") {
  const name = normalizeName(channelName);
  const rules: Array<[RegExp, string[]]> = [
    [/(sex|sexy|adult|playboy|brazzers|venus|hot |hot$)/, ["Adultos"]],
    [/(radio|rádio|\bfm\b|\bam\b|web\s*radio|web\s*rádio|ipirai\s*web|ipiraí\s*web| pampa)/, ["Rádios"]],
    [/(cartoon|disney|nick|gloob|tooncast|baby|infantil|kids|discovery kids)/, ["Infantil"]],
    [/(premiere|sportv|espn|fox sports|combate|ufc|bandsports|caze|cazé|canal goat|nosso futebol|conmebol|futebol|wwe|nba|nfl|mlb|racing|off|woohoo)/, ["Esportes"]],
    [/(news|cnn|jovem pan|bandnews|record news|noticias|notícias|metropole|metrópole)/, ["Noticias"]],
    [/(canção nova|cancao nova|aparecida|rede vida|evangelizar|religio|religião|pai eterno|rit|tv novo tempo|gospel)/, ["Religiosos"]],
    [/(agro|rural|fish tv|canal do boi)/, ["Agro Rural"]],
    [/(discovery|history|animal planet|nat geo|documentario|documentário|doc |doc$|mundo doc|curta|arte 1)/, ["Documentarios"]],
    [/(hbo|telecine|megapix|warner|sony|axn|universal|cinemax|studio universal|film|filme|movie|series|séries|runtime|paramount|canal brasil|tnt|space|fx|a&e)/, ["Filmes e Series"]],
    [/(receita|cozinha|chef|food|sabor)/, ["Cozinhas e Receitas"]],
    [/(bbb|fazenda|reality)/, ["Reality Show"]],
    [/(24h|24 h)/, ["Series 24H"]],
    [/(multishow|bis|music|clip|video clip|shows|mtv|vh1|trace|music box)/, ["Video Clips"]],
    [/(bahia|ba | ba$|salvador|sua?be|suabe|tve|aratu|itapoan|cangaco|cangaço|sisal|intertv|vanguarda|catve|brusque|ulbra|pampa)/, ["Regionais da Bahia"]],
    [/(globo|record|sbt|band|rede tv|tv brasil|cultura|gazeta|cnt|rbi|ideal tv|canal aberto|senado|camara|câmara)/, ["Canais Abertos"]]
  ];
  const matched = rules.flatMap(([pattern, categories]) => pattern.test(name) ? categories : []);
  if (!matched.length) return ["Variedades"];
  const unique = [...new Set(matched)];
  return mode === "single" ? [unique[0]] : unique;
}

async function priorityChannelOrder(channels: ChannelSummary[]) {
  const byNormalized = new Map(channels.map((channel) => [normalizeName(channel.name), channel]));
  const picked = new Set<string>();
  const ordered: ChannelSummary[] = [];
  const addMatch = (patterns: RegExp[]) => {
    const found = channels
      .filter((channel) => !picked.has(channel.externalId))
      .find((channel) => patterns.some((pattern) => pattern.test(normalizeName(channel.name))));
    if (found) {
      ordered.push(found);
      picked.add(found.externalId);
    }
  };

  addMatch([/^tv bahia$/]);
  addMatch([/^globo$/, /^tv globo/, /\bglobo\b/]);
  addMatch([/^sbt\b/, /\bsbt\s*-\s*ba\b/]);
  addMatch([/^band\s*-\s*ba\b/, /^band\b/]);
  addMatch([/^recordtv\s*-\s*ba\b/, /^record\s*tv\s*-\s*ba\b/, /^recordtv\b/, /^record\b/]);

  const audienceNames = await fetchChannelViewers()
    .then((result) => result.channels.map((channel) => channel.name))
    .catch(() => []);
  for (const name of audienceNames) {
    const normalized = normalizeName(name);
    const exact = byNormalized.get(normalized);
    const found = exact && !picked.has(exact.externalId)
      ? exact
      : channels.find((channel) => !picked.has(channel.externalId) && normalizeName(channel.name).includes(normalized));
    if (found) {
      ordered.push(found);
      picked.add(found.externalId);
    }
  }

  const rest = channels
    .filter((channel) => !picked.has(channel.externalId))
    .sort((a, b) => normalizeName(a.name).localeCompare(normalizeName(b.name), "pt-BR") || Number(a.externalId) - Number(b.externalId));
  return [...ordered, ...rest];
}

function sameCategorySet(left: string[], right: string[]) {
  const a = [...new Set(left.map(normalizeCategoryName))].sort().join(",");
  const b = [...new Set(right.map(normalizeCategoryName))].sort().join(",");
  return a === b;
}

function normalizeName(value: string) {
  return String(value || "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formParams(form: string) {
  const params = new URLSearchParams();
  for (const input of form.match(/<input\b[^>]*>/gi) || []) {
    const name = attr(input, "name");
    const type = (attr(input, "type") || "text").toLowerCase();
    if (!name || type === "file") continue;
    if ((type === "checkbox" || type === "radio") && !/\bchecked\b/i.test(input)) continue;
    params.append(name, htmlDecode(attr(input, "value") || ""));
  }
  for (const select of form.match(/<select\b[\s\S]*?<\/select>/gi) || []) {
    const name = attr(select, "name");
    if (!name) continue;
    const options = select.match(/<option\b[^>]*>/gi) || [];
    const selected = options.filter((option) => /\bselected\b/i.test(option)).map((option) => attr(option, "value"));
    const values = selected.length ? selected : [options[0] ? attr(options[0], "value") : ""];
    for (const value of values) params.append(name, value || "");
  }
  for (const textarea of form.match(/<textarea\b[\s\S]*?<\/textarea>/gi) || []) {
    const name = attr(textarea, "name");
    if (name) params.append(name, text(textarea));
  }
  return params;
}

function attr(html: string, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return html.match(new RegExp(`${escaped}=["']([^"']*)["']`, "i"))?.[1] || "";
}

function text(html: string) {
  return htmlDecode(html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim());
}

function htmlDecode(value: string) {
  return String(value || "")
    .replace(/&quot;/g, "\"")
    .replace(/&#039;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
}
