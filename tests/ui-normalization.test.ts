import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const normalizedCss = readFileSync(new URL("../public/ui-normalization.css", import.meta.url), "utf8");
const apiRoutes = readFileSync(new URL("../src/routes/api.routes.ts", import.meta.url), "utf8");

test("camada visual normalizada e carregada depois do CSS legado", () => {
  const legacyIndex = html.indexOf("/styles.css?v=");
  const normalizedIndex = html.indexOf("/ui-normalization.css?v=20260730-ui-normalization");

  assert.ok(legacyIndex >= 0);
  assert.ok(normalizedIndex > legacyIndex);
  assert.match(normalizedCss, /--ui-sidebar-width:\s*248px/);
  assert.match(normalizedCss, /\.top-modules\s*\{\s*display:\s*none/);
  assert.match(normalizedCss, /@media \(max-width:\s*700px\)/);
  assert.match(normalizedCss, /\.channel-table-wrap td\[data-label\]::before/);
});

test("atalhos removidos da topbar continuam acessiveis pela sidebar", () => {
  const topRoutes = [...html.matchAll(/<button data-route="([^"]+)"/g)].map((match) => match[1]);

  assert.ok(topRoutes.length >= 7);
  for (const route of topRoutes) {
    assert.match(html, new RegExp(`href="#${route}"`), `rota ${route} deve existir na sidebar`);
  }
});

test("menu mobile, filtros, paginacao e atualizacao possuem handlers reais", () => {
  for (const id of ["mobileSidebarToggle", "mobileSidebarBackdrop", "refreshChannels", "channelSearch", "statusFilter", "prevPage", "nextPage"]) {
    assert.match(html, new RegExp(`id="${id}"`));
  }

  assert.match(app, /mobileSidebarToggleButton\?\.addEventListener\("click"/);
  assert.match(app, /mobileSidebarBackdropButton\?\.addEventListener\("click"/);
  assert.match(app, /channelSearch\.oninput\s*=/);
  assert.match(app, /statusFilter\.onchange\s*=/);
  assert.match(app, /prevPage\.onclick\s*=/);
  assert.match(app, /nextPage\.onclick\s*=/);
  assert.match(app, /getElementById\("refreshChannels"\)\?\.addEventListener\("click"/);
  assert.match(html, /id="refreshChannels"[^>]+aria-label="Atualizar dados"[^>]+title="Atualizar dados"/);
});

test("tema claro preserva contraste nos status e nas acoes operacionais", () => {
  assert.match(normalizedCss, /body\.theme-light \.status\.stable\s*\{[^}]+color:\s*#087a55/s);
  assert.match(normalizedCss, /body\.theme-light \.status\.offline\s*\{[^}]+color:\s*#b42332/s);
  assert.match(normalizedCss, /body\.theme-light #channelsPage #channelsBody \.channel-action-streams\s*\{[^}]+color:\s*#155fa8/s);
  assert.match(normalizedCss, /body\.theme-light #channelsPage #channelsBody \.channel-action-enable\s*\{[^}]+color:\s*#087a55/s);
  assert.match(normalizedCss, /body\.theme-light #channelsPage #channelsBody \.channel-action-disable\s*\{[^}]+color:\s*#b42332/s);
});

test("resumo de canais usa dados reais do backend autenticado", () => {
  assert.match(apiRoutes, /apiRouter\.get\("\/channels"/);
  assert.match(apiRoutes, /count\(\*\) FILTER \(WHERE normalized_status='stable'\)/);
  assert.match(apiRoutes, /last_collection_at:/);
  assert.match(app, /const summary = data\.summary \|\| \{\}/);
  assert.match(app, /setText\("channelSummaryTotal"/);
  assert.match(app, /setText\("channelSummaryAttention"/);
});

test("controles operacionais de canal mantem confirmacao e RBAC backend", () => {
  assert.match(app, /data-channel-streams=/);
  assert.match(app, /data-channel-power=/);
  assert.match(app, /confirm\(`Confirmar \$\{verb\} o canal/);
  assert.match(apiRoutes, /apiRouter\.post\("\/cdn-channels\/:externalId\/power", requireOperator/);
});

test("erro antigo de sessao nao permanece depois de recarregar com autenticacao valida", () => {
  assert.match(app, /function clearRouteError\(target\)/);
  assert.match(app, /page\?\.querySelector\("\.route-error"\)\?\.remove\(\)/);
  assert.match(app, /pageTitle\.textContent = titles\[target\] \|\| "Dashboard";\s+clearRouteError\(target\);\s+try/);
  assert.match(app, /const data = await api\(`\/api\/channels\?\$\{params\}`\);\s+clearRouteError\("channels"\)/);
  assert.match(app, /catch \(error\) \{\s+if \(token && currentUser\) showRouteError\(target, error\);/);
  assert.match(app, /function showRouteError\(target, error\) \{\s+if \(!token \|\| !currentUser\) return;/);
});
