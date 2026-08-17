import assert from "node:assert/strict";
import test from "node:test";
import { normalizeStatus, parseChannelHtml, parseChannelsFromMetrics } from "../src/services/cdn-parser.service.js";

test("normaliza status em portugues e ingles", () => {
  assert.equal(normalizeStatus("Estável"), "stable");
  assert.equal(normalizeStatus("Stable"), "stable");
  assert.equal(normalizeStatus("Unstable"), "unstable");
  assert.equal(normalizeStatus("Unstable", 0), "offline");
  assert.equal(normalizeStatus("Desligado"), "disabled");
});

test("parseia tabela de canais CDNTV", () => {
  const html = `<div id="channel-grid"><table><tbody>
    <tr data-key="1"><td>10</td><td><img src="/logo/a.png"></td><td><a href="/origin/channel/view?id=1">TV Teste</a></td><td><span>Audio</span><span>Video</span></td><td><span>Estável</span></td><td><span>1234 kbps</span></td><td><span>01:02:03</span></td><td></td><td></td></tr>
    <tr data-key="2"><td>11</td><td></td><td>Canal B</td><td>AudioVideo</td><td>Unstable</td><td>0 kbps</td><td>00:00:00</td><td></td><td></td></tr>
  </tbody></table></div>`;
  const rows = parseChannelHtml(html, "http://cdn.local");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, "TV Teste");
  assert.equal(rows[0].normalizedStatus, "stable");
  assert.equal(rows[0].bitrateKbps, 1234);
  assert.equal(rows[0].logoUrl, "http://cdn.local/logo/a.png");
  assert.equal(rows[1].normalizedStatus, "offline");
});

test("separa desligado de instavel na API de metricas", () => {
  const html = `<script>let channelsNumberName = {"10":{"number":464,"name":"GO TO MYCAM"},"11":{"number":462,"name":"SEXPRIVE"}};</script>`;
  const rows = parseChannelsFromMetrics(html, {
    channels: [
      { id: 10, live: false, health: -2, pipes: {} },
      { id: 11, live: true, health: -2, pipes: { a: { out: { bitrate: 0 } } } }
    ]
  });
  assert.equal(rows[0].name, "GO TO MYCAM");
  assert.equal(rows[0].rawStatus, "Desligado");
  assert.equal(rows[0].normalizedStatus, "disabled");
  assert.equal(rows[1].name, "SEXPRIVE");
  assert.equal(rows[1].rawStatus, "Unstable 0 kbps");
  assert.equal(rows[1].normalizedStatus, "offline");
});

test("cliente CDN troca para Main Org antes da coleta", async () => {
  const source = await import("node:fs/promises").then((fs) => fs.readFile(new URL("../src/services/cdn-client.service.ts", import.meta.url), "utf8"));
  assert.match(source, /aaa\/auth\/switch\?name=/);
  assert.match(source, /cdn\.organizationName/);
  assert.match(source, /Main Org\./);
});
