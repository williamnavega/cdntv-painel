import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const functionMatch = source.match(/function channelPowerButton\(channel\) \{[\s\S]*?\n\}\n\nfunction channelPowerPayload/);

assert.ok(functionMatch, "channelPowerButton deve existir em public/app.js");

const functionSource = functionMatch[0].replace(/\n\nfunction channelPowerPayload$/, "");

function renderPowerButton(
  channel: { external_id: string; name: string; normalized_status: string },
  canOperate = true
) {
  const context = {
    canOperateStreams: () => canOperate,
    channelPowerPayload: (_channel: unknown, action: string) => action,
    escapeAttr: (value: unknown) => String(value)
  };

  vm.runInNewContext(`${functionSource}; globalThis.renderPowerButton = channelPowerButton;`, context);
  return (context as typeof context & { renderPowerButton: (input: typeof channel) => string }).renderPowerButton(channel);
}

test("canal disabled exibe somente Habilitar com acao turn-on", () => {
  const html = renderPowerButton({ external_id: "160", name: "Amazon Prime 1", normalized_status: "disabled" });

  assert.equal((html.match(/<button/g) || []).length, 1);
  assert.match(html, /channel-action-enable/);
  assert.match(html, /data-channel-power="turn-on"/);
  assert.match(html, />Habilitar<\/button>/);
  assert.doesNotMatch(html, /Desabilitar/);
});

test("canal ativo exibe somente Desabilitar com acao turn-off", () => {
  for (const status of ["stable", "unstable", "offline", "unknown"]) {
    const html = renderPowerButton({ external_id: "1", name: "TV Bahia", normalized_status: status });

    assert.equal((html.match(/<button/g) || []).length, 1);
    assert.match(html, /channel-action-disable/);
    assert.match(html, /data-channel-power="turn-off"/);
    assert.match(html, />Desabilitar<\/button>/);
    assert.doesNotMatch(html, />Habilitar<\/button>/);
  }
});

test("controle contextual preserva bloqueio por permissao e ID externo", () => {
  const withoutPermission = renderPowerButton({ external_id: "1", name: "TV Bahia", normalized_status: "stable" }, false);
  const withoutExternalId = renderPowerButton({ external_id: "", name: "TV Bahia", normalized_status: "disabled" });

  assert.match(withoutPermission, / disabled /);
  assert.match(withoutPermission, /Permissao de operador obrigatoria/);
  assert.match(withoutExternalId, / disabled /);
  assert.match(withoutExternalId, /Canal sem ID externo da CDN/);
});
