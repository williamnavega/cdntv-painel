import { query } from "../db/pool.js";
import { fetchChannelViewers, recordChannelAudienceSnapshot } from "./cdn-viewers.service.js";
import { getSettings, setSetting } from "./settings.service.js";

export type SmartOrderSettings = {
  enabled: boolean;
  useCdnAudience: boolean;
  audiencePeriod: "24h" | "7d" | "30d";
  prioritizeBahia: boolean;
  prioritizeSports: boolean;
  groupRadios: boolean;
  groupOpenBroadcasters: boolean;
  sortRestAz: boolean;
};

export type SmartOrderChannel = {
  externalId?: string | null;
  name: string;
  number?: number | null;
  normalizedStatus?: string | null;
};

export type SmartOrderItem<T extends SmartOrderChannel = SmartOrderChannel> = T & {
  smartGroup: string;
  audienceScore: number;
  currentConnections: number;
  fallbackScore: number;
  audienceSource: "cdn" | "fallback" | "none";
  targetNumber: number;
};

type AudienceStats = {
  normalized_name: string;
  current_connections: number;
  views_24h: number;
  views_7d: number;
  views_30d: number;
  samples_24h: number;
  samples_7d: number;
  samples_30d: number;
};

const defaultSettings: SmartOrderSettings = {
  enabled: true,
  useCdnAudience: true,
  audiencePeriod: "7d",
  prioritizeBahia: true,
  prioritizeSports: true,
  groupRadios: true,
  groupOpenBroadcasters: true,
  sortRestAz: true
};

export async function getSmartOrderSettings(): Promise<SmartOrderSettings> {
  const settings = await getSettings([
    "organizer.smart.enabled",
    "organizer.smart.useCdnAudience",
    "organizer.smart.audiencePeriod",
    "organizer.smart.prioritizeBahia",
    "organizer.smart.prioritizeSports",
    "organizer.smart.groupRadios",
    "organizer.smart.groupOpenBroadcasters",
    "organizer.smart.sortRestAz"
  ]);
  return {
    enabled: parseBool(settings["organizer.smart.enabled"], defaultSettings.enabled),
    useCdnAudience: parseBool(settings["organizer.smart.useCdnAudience"], defaultSettings.useCdnAudience),
    audiencePeriod: ["24h", "7d", "30d"].includes(settings["organizer.smart.audiencePeriod"]) ? settings["organizer.smart.audiencePeriod"] as SmartOrderSettings["audiencePeriod"] : defaultSettings.audiencePeriod,
    prioritizeBahia: parseBool(settings["organizer.smart.prioritizeBahia"], defaultSettings.prioritizeBahia),
    prioritizeSports: parseBool(settings["organizer.smart.prioritizeSports"], defaultSettings.prioritizeSports),
    groupRadios: parseBool(settings["organizer.smart.groupRadios"], defaultSettings.groupRadios),
    groupOpenBroadcasters: parseBool(settings["organizer.smart.groupOpenBroadcasters"], defaultSettings.groupOpenBroadcasters),
    sortRestAz: parseBool(settings["organizer.smart.sortRestAz"], defaultSettings.sortRestAz)
  };
}

export async function saveSmartOrderSettings(input: Partial<SmartOrderSettings>) {
  const current = await getSmartOrderSettings();
  const next: SmartOrderSettings = { ...current, ...input };
  await Promise.all([
    setSetting("organizer.smart.enabled", String(next.enabled)),
    setSetting("organizer.smart.useCdnAudience", String(next.useCdnAudience)),
    setSetting("organizer.smart.audiencePeriod", next.audiencePeriod),
    setSetting("organizer.smart.prioritizeBahia", String(next.prioritizeBahia)),
    setSetting("organizer.smart.prioritizeSports", String(next.prioritizeSports)),
    setSetting("organizer.smart.groupRadios", String(next.groupRadios)),
    setSetting("organizer.smart.groupOpenBroadcasters", String(next.groupOpenBroadcasters)),
    setSetting("organizer.smart.sortRestAz", String(next.sortRestAz))
  ]);
  return next;
}

export async function buildSmartChannelOrder<T extends SmartOrderChannel>(channels: T[], input: { settings?: SmartOrderSettings; sampleNow?: boolean } = {}) {
  const settings = input.settings || await getSmartOrderSettings();
  if (settings.useCdnAudience && input.sampleNow !== false) {
    await recordChannelAudienceSnapshot().catch(() => null);
  }
  const audience = settings.useCdnAudience ? await audienceStatsByName() : new Map<string, AudienceStats>();
  const decorated = channels.map((channel) => decorateChannel(channel, audience, settings));
  const picked = new Set<string>();
  const groups: Array<SmartOrderItem<T>[]> = [];
  const pick = (predicate: (item: SmartOrderItem<T>) => boolean, sorter: (a: SmartOrderItem<T>, b: SmartOrderItem<T>) => number, limit = 0) => {
    const rows = decorated.filter((item) => !picked.has(itemKey(item)) && predicate(item)).sort(sorter);
    const selected = limit > 0 ? rows.slice(0, limit) : rows;
    for (const item of selected) picked.add(itemKey(item));
    groups.push(selected);
  };

  const hasCdnAudience = decorated.some((item) => item.audienceSource === "cdn");
  pick(
    (item) => item.smartGroup === "abertos" && topOpenCandidate(item.name) && (hasCdnAudience ? item.audienceSource === "cdn" || item.fallbackScore > 0 : item.fallbackScore > 0),
    topOpenSort,
    16
  );
  pick((item) => item.smartGroup === "esportes", sportSort);
  pick((item) => item.smartGroup === "abertos", openBroadcasterSort(settings));
  pick((item) => item.smartGroup === "filmes_series", networkAudienceSort(movieNetworkRank));
  pick((item) => item.smartGroup === "infantil", networkAudienceSort(kidsNetworkRank));
  pick((item) => item.smartGroup === "documentarios", networkAudienceSort(documentaryNetworkRank));
  pick((item) => item.smartGroup === "noticias", networkAudienceSort(newsNetworkRank));
  pick((item) => item.smartGroup === "radios", (a, b) => audienceSort(a, b) || nameSort(a, b));
  pick(() => true, settings.sortRestAz ? nameSort : audienceSort);

  const ordered = groups.flat().map((item, index) => ({ ...item, targetNumber: index + 1 }));
  const moved = ordered.filter((item) => Number(item.number || 0) !== item.targetNumber).length;
  return {
    settings,
    total: ordered.length,
    moved,
    audienceUsed: hasCdnAudience ? "cdn" : "fallback",
    items: ordered,
    summary: summarize(ordered)
  };
}

export async function smartOrderRankMap() {
  const rows = await query<{ external_id: string | null; name: string; number: number | null; normalized_status: string }>(
    "SELECT external_id, name, number, normalized_status FROM channels WHERE normalized_status <> 'disabled'"
  );
  const ordered = await buildSmartChannelOrder(rows.rows.map((row) => ({
    externalId: row.external_id,
    name: row.name,
    number: row.number,
    normalizedStatus: row.normalized_status
  })), { sampleNow: false });
  return new Map(ordered.items.map((item, index) => [normalizeName(item.name), index]));
}

async function audienceStatsByName() {
  const current = await fetchChannelViewers({ limit: 2000 }).catch(() => ({ channels: [] as Array<{ name: string; connections: number }> }));
  const currentByName = new Map(current.channels.map((item) => [normalizeName(item.name), Number(item.connections || 0)]));
  const historical = await query<AudienceStats>(
    `SELECT normalized_name,
      0::int current_connections,
      COALESCE(sum(connections) FILTER (WHERE collected_at > now() - interval '24 hours'),0)::int views_24h,
      COALESCE(sum(connections) FILTER (WHERE collected_at > now() - interval '7 days'),0)::int views_7d,
      COALESCE(sum(connections) FILTER (WHERE collected_at > now() - interval '30 days'),0)::int views_30d,
      count(*) FILTER (WHERE collected_at > now() - interval '24 hours')::int samples_24h,
      count(*) FILTER (WHERE collected_at > now() - interval '7 days')::int samples_7d,
      count(*) FILTER (WHERE collected_at > now() - interval '30 days')::int samples_30d
     FROM channel_audience_samples
     WHERE collected_at > now() - interval '30 days'
     GROUP BY normalized_name`
  );
  const map = new Map<string, AudienceStats>();
  for (const row of historical.rows) map.set(row.normalized_name, { ...row, current_connections: currentByName.get(row.normalized_name) || 0 });
  for (const [name, connections] of currentByName) {
    if (!map.has(name)) map.set(name, { normalized_name: name, current_connections: connections, views_24h: 0, views_7d: 0, views_30d: 0, samples_24h: 0, samples_7d: 0, samples_30d: 0 });
  }
  return map;
}

function decorateChannel<T extends SmartOrderChannel>(channel: T, audience: Map<string, AudienceStats>, settings: SmartOrderSettings): SmartOrderItem<T> {
  const name = normalizeName(channel.name);
  const stats = audience.get(name) || fuzzyAudience(name, audience);
  const fallbackScore = marketFallbackScore(name);
  const views = settings.audiencePeriod === "24h" ? stats?.views_24h || 0 : settings.audiencePeriod === "30d" ? stats?.views_30d || 0 : stats?.views_7d || 0;
  const current = stats?.current_connections || 0;
  const audienceScore = current * 1000 + views + fallbackScore;
  return {
    ...channel,
    smartGroup: classifySmartGroup(name, settings),
    audienceScore,
    currentConnections: current,
    fallbackScore,
    audienceSource: current > 0 || views > 0 ? "cdn" : fallbackScore > 0 ? "fallback" : "none",
    targetNumber: 0
  };
}

function fuzzyAudience(name: string, audience: Map<string, AudienceStats>) {
  for (const [key, stats] of audience) {
    if (key.length > 4 && (name.includes(key) || key.includes(name))) return stats;
  }
  return null;
}

function classifySmartGroup(name: string, settings: SmartOrderSettings) {
  if (settings.groupRadios && /(radio|rádio|\bfm\b|\bam\b|web\s*radio|web\s*rádio|ipirai\s*web|ipiraí\s*web)/.test(name)) return "radios";
  if (/(sportv|espn|premiere|nosso futebol|bandsports|band sport|tnt sports|combate|canal goat|goat|caze|cazé|conmebol|futebol|ufc|wwe|nba|nfl|mlb)/.test(name)) return "esportes";
  if (/(globonews|globo news|cnn brasil|bandnews|jovem pan news|record news|\bnews\b|noticias|notícias)/.test(name)) return "noticias";
  if (settings.groupOpenBroadcasters && /(globo|sbt|record|band|tv bahia|rede tv|tv brasil|cultura|gazeta|cnt|rbi)/.test(name)) return "abertos";
  if (/(telecine|hbo|cinemax|paramount|universal|warner|megapix|space|tnt|sony|axn|studio universal|canal brasil|fx|a&e|filme|series|séries)/.test(name)) return "filmes_series";
  if (/(discovery kids|cartoon|disney|nickelodeon|nick jr|gloob|tooncast|baby|infantil|kids)/.test(name)) return "infantil";
  if (/(discovery|national geographic|nat geo|history|animal planet|curiosity|documentario|documentário)/.test(name)) return "documentarios";
  return "demais";
}

function audienceSort<T extends SmartOrderChannel>(a: SmartOrderItem<T>, b: SmartOrderItem<T>) {
  return b.audienceScore - a.audienceScore || nameSort(a, b);
}

function sportSort<T extends SmartOrderChannel>(a: SmartOrderItem<T>, b: SmartOrderItem<T>) {
  return sportBrandRank(a.name) - sportBrandRank(b.name)
    || sportVariantRank(a.name) - sportVariantRank(b.name)
    || b.audienceScore - a.audienceScore
    || nameSort(a, b);
}

function topOpenSort<T extends SmartOrderChannel>(a: SmartOrderItem<T>, b: SmartOrderItem<T>) {
  return topOpenRank(a.name) - topOpenRank(b.name)
    || b.audienceScore - a.audienceScore
    || nameSort(a, b);
}

function nameSort<T extends SmartOrderChannel>(a: SmartOrderItem<T>, b: SmartOrderItem<T>) {
  return normalizeName(a.name).localeCompare(normalizeName(b.name), "pt-BR") || Number(a.externalId || 0) - Number(b.externalId || 0);
}

function openBroadcasterSort(settings: SmartOrderSettings) {
  return <T extends SmartOrderChannel>(a: SmartOrderItem<T>, b: SmartOrderItem<T>) =>
    broadcasterRank(a.name) - broadcasterRank(b.name)
    || (settings.prioritizeBahia ? regionRank(a.name) - regionRank(b.name) : 0)
    || b.audienceScore - a.audienceScore
    || nameSort(a, b);
}

function networkAudienceSort(rank: (name: string) => number) {
  return <T extends SmartOrderChannel>(a: SmartOrderItem<T>, b: SmartOrderItem<T>) =>
    rank(a.name) - rank(b.name) || b.audienceScore - a.audienceScore || nameSort(a, b);
}

function broadcasterRank(value: string) {
  const name = normalizeName(value);
  if (/tv bahia|globo/.test(name)) return 1;
  if (/sbt/.test(name)) return 2;
  if (/record/.test(name)) return 3;
  if (/\bband\b|bandnews|bandsports/.test(name)) return 4;
  return 9;
}

function topOpenCandidate(value: string) {
  return topOpenRank(value) < 99;
}

function topOpenRank(value: string) {
  const name = normalizeName(value);
  if (/^tv bahia$/.test(name)) return 1;
  if (/globo.*(\bsp\b|sao paulo|são paulo)/.test(name)) return 2;
  if (/globo.*(\brj\b|rio de janeiro)/.test(name)) return 3;
  if (/^globo$|^tv globo$/.test(name)) return 4;
  if (/sbt.*(\bba\b|bahia)/.test(name)) return 5;
  if (/sbt.*(\bsp\b|sao paulo|são paulo)/.test(name)) return 6;
  if (/sbt.*(\brj\b|rio de janeiro)/.test(name)) return 7;
  if (/^sbt$/.test(name)) return 8;
  if (/record.*(\bba\b|bahia)/.test(name)) return 9;
  if (/record.*(\bsp\b|sao paulo|são paulo)/.test(name)) return 10;
  if (/record.*(\brj\b|rio de janeiro)/.test(name)) return 11;
  if (/^record/.test(name)) return 12;
  if (/band.*(\bba\b|bahia)/.test(name)) return 13;
  if (/band.*(\bsp\b|sao paulo|são paulo)/.test(name)) return 14;
  if (/band.*(\brj\b|rio de janeiro)/.test(name)) return 15;
  if (/^band$/.test(name)) return 16;
  return 99;
}

function sportBrandRank(value: string) {
  const name = normalizeName(value);
  if (/sportv/.test(name)) return 1;
  if (/espn/.test(name)) return 2;
  if (/premiere/.test(name)) return 3;
  if (/nosso futebol/.test(name)) return 4;
  if (/bandsports/.test(name)) return 5;
  if (/tnt sports/.test(name)) return 6;
  if (/combate/.test(name)) return 7;
  if (/goat/.test(name)) return 8;
  if (/caze|cazé/.test(name)) return 9;
  return 99;
}

function sportVariantRank(value: string) {
  const name = normalizeName(value);
  if (/extra/.test(name)) return 90;
  const number = Number(name.match(/\b(?:hd\s*)?(\d+)\b/)?.[1] || name.match(/\b(\d+)\s*hd\b/)?.[1] || 1);
  if (/premiere clube/.test(name)) return 1;
  if (/premiere\s+\d+/.test(name)) return number + 1;
  return Number.isFinite(number) ? number : 1;
}

function regionRank(value: string) {
  const name = normalizeName(value);
  if (/(bahia|\bba\b|salvador|itapoan|aratu|cangaco|cangaço)/.test(name)) return 1;
  if (/(sao paulo|são paulo|\bsp\b)/.test(name)) return 2;
  if (/(rio de janeiro|\brj\b)/.test(name)) return 3;
  return 9;
}

function movieNetworkRank(value: string) {
  return firstPatternRank(value, ["telecine", "hbo", "cinemax", "paramount", "universal", "warner", "megapix", "space", "tnt"]);
}

function kidsNetworkRank(value: string) {
  return firstPatternRank(value, ["discovery kids", "cartoon", "disney", "nickelodeon", "gloob", "nick jr"]);
}

function documentaryNetworkRank(value: string) {
  return firstPatternRank(value, ["discovery", "national geographic", "nat geo", "history", "animal planet", "curiosity"]);
}

function newsNetworkRank(value: string) {
  return firstPatternRank(value, ["globonews", "globo news", "cnn brasil", "bandnews", "jovem pan news", "record news"]);
}

function firstPatternRank(value: string, patterns: string[]) {
  const name = normalizeName(value);
  const index = patterns.findIndex((pattern) => name.includes(normalizeName(pattern)));
  return index >= 0 ? index + 1 : 99;
}

function marketFallbackScore(name: string) {
  const ranks: Array<[RegExp, number]> = [
    [/tv bahia|globo/, 900], [/sbt.*ba|sbt/, 820], [/record.*ba|record/, 780], [/band.*ba|band/, 740],
    [/sportv\b/, 700], [/espn\b/, 680], [/premiere/, 660], [/sportv 2/, 640], [/espn 2/, 620],
    [/globonews|globo news/, 520], [/cnn brasil/, 500], [/telecine/, 460], [/hbo/, 440],
    [/discovery kids/, 420], [/cartoon/, 400], [/disney/, 380], [/discovery/, 360], [/history/, 340]
  ];
  return ranks.find(([pattern]) => pattern.test(name))?.[1] || 0;
}

function summarize<T extends SmartOrderChannel>(items: SmartOrderItem<T>[]) {
  const byGroup = new Map<string, number>();
  for (const item of items) byGroup.set(item.smartGroup, (byGroup.get(item.smartGroup) || 0) + 1);
  return {
    byGroup: Object.fromEntries(byGroup),
    top: items.slice(0, 20).map((item) => ({
      name: item.name,
      group: item.smartGroup,
      currentConnections: item.currentConnections,
      audienceScore: item.audienceScore,
      audienceSource: item.audienceSource,
      targetNumber: item.targetNumber
    }))
  };
}

function itemKey(item: SmartOrderChannel) {
  return String(item.externalId || normalizeName(item.name));
}

function parseBool(value: string | undefined, fallback: boolean) {
  if (value === undefined) return fallback;
  return value === "true" || value === "1";
}

export function normalizeName(value: string) {
  return String(value || "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
