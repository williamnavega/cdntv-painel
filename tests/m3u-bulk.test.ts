import assert from "node:assert/strict";
import test from "node:test";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-12345678901234567890";
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || "12345678901234567890123456789012";
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://test:test@localhost:5432/test";

const { findDuplicateStreams, inferStreamType, parseCdnStreams } = await import("../src/services/cdn-streams.service.js");
const { assertGroupIsAvailable, nextAvailableGroup, normalizeChannelKey, normalizeStreamType, parseM3uAttributes, scoreChannelName } = await import("../src/services/m3u-bulk.service.js");

test("detecta tipo de grupo de entrada pela URL", () => {
  assert.equal(inferStreamType("https://cdn.example.com/live/canal.m3u8"), "pulledhls");
  assert.equal(inferStreamType("https://cdn.example.com/live/manifest.mpd"), "pulleddash");
  assert.equal(inferStreamType("rtmp://origin/live/tv"), "pulledrtmp");
  assert.equal(inferStreamType("rtsp://origin/live/tv"), "pulledrtsp");
  assert.equal(inferStreamType("srt://origin:9000"), "pulledsrt");
  assert.equal(inferStreamType("http://origin/live/tv.ts"), "pulledmpts");
});

test("parseia grupos de entrada da tela do canal CDN", () => {
  const html = `<section>
    <h3>Grupos de Entrada</h3>
    <table><tbody>
      <tr>
        <td>6874</td><td>2</td><td>Pulled MPTS over HTTP</td><td><button>Desligar</button></td>
        <td>http://hubby.cx:80/unirtv/fDbfTWUoKc/18183</td><td>-</td><td>(0,0,0)</td><td>720p</td><td>720p</td>
        <td><a href="/origin/channel/update-stream?id=6874"><i class="fa fa-pencil"></i></a></td>
        <td><a href="/origin/channel/delete-stream?id=6874"><i class="fa fa-trash"></i></a></td>
      </tr>
    </tbody></table>
  </section>`;
  const streams = parseCdnStreams(html);
  assert.equal(streams.length, 1);
  assert.equal(streams[0].id, "6874");
  assert.equal(streams[0].group, "2");
  assert.equal(streams[0].enabled, true);
  assert.equal(streams[0].uri, "http://hubby.cx:80/unirtv/fDbfTWUoKc/18183");
  assert.equal(streams[0].deleteHref, "/origin/channel/delete-stream?id=6874");
});

test("extrai atributos M3U e normaliza nomes", () => {
  const attrs = parseM3uAttributes(`#EXTINF:-1 tvg-id="espn-hd" tvg-name="ESPN HD" group-title="Esportes",ESPN HD`);
  assert.equal(attrs["tvg-id"], "espn-hd");
  assert.equal(attrs["tvg-name"], "ESPN HD");
  assert.equal(normalizeChannelKey("TV Suabé"), "tv suabe");
});

test("normaliza tipo manual de fluxo para o formato aceito pela CDN", () => {
  assert.equal(normalizeStreamType("hls"), "pulledhls");
  assert.equal(normalizeStreamType("http"), "pulledmpts");
  assert.equal(normalizeStreamType("rtmp"), "pulledrtmp");
  assert.equal(normalizeStreamType("pulledsrt"), "pulledsrt");
  assert.equal(normalizeStreamType("invalido"), "");
});

test("casa nomes de canais mesmo com variacoes comuns da lista M3U", () => {
  assert.ok(scoreChannelName("BAND BAHIA", "Band - BA") >= 82);
  assert.ok(scoreChannelName("RECORD TV BAHIA", "RecordTV - BA") >= 82);
  assert.ok(scoreChannelName("SBT BAHIA HD", "SBT - BA") >= 82);
  assert.ok(scoreChannelName("ESPN 1 HD", "Espn 1 HD") >= 95);
  assert.ok(scoreChannelName("[XXX] Filme 38", "TV Bahia") < 82);
});

test("seleciona primeiro grupo de entrada livre no canal", () => {
  assert.equal(nextAvailableGroup([{ group: "1" }, { group: "2" }, { group: "4" }]), "3");
  assert.equal(nextAvailableGroup([{ group: "1" }, { group: "3" }]), "2");
  assert.equal(nextAvailableGroup([{ group: "0" }, { group: "1" }, { group: "3" }]), "2");
  assert.equal(nextAvailableGroup([], "5"), "1");
});

test("bloqueia aplicacao quando o grupo escolhido ja esta ocupado", () => {
  assert.doesNotThrow(() => assertGroupIsAvailable([{ group: "0" }, { group: "1" }, { group: "3" }], "2"));
  assert.throws(
    () => assertGroupIsAvailable([{ group: "0" }, { group: "1" }, { group: "3" }], "3"),
    /Grupo 3 ja esta em uso/
  );
});

test("marca apenas entradas duplicadas de grupo ou URL para limpeza", () => {
  const duplicates = findDuplicateStreams([
    { id: "1", group: "1", typeLabel: "Pulled MPTS over HTTP", enabled: true, uri: "http://a/1", multicast: "", pids: "", video: "", audio: "", deleteHref: "/origin/channel/delete-stream?id=1" },
    { id: "2", group: "1", typeLabel: "Pulled MPTS over HTTP", enabled: true, uri: "http://a/2", multicast: "", pids: "", video: "", audio: "", deleteHref: "/origin/channel/delete-stream?id=2" },
    { id: "3", group: "2", typeLabel: "Pulled MPTS over HTTP", enabled: true, uri: "http://a/1", multicast: "", pids: "", video: "", audio: "", deleteHref: "/origin/channel/delete-stream?id=3" }
  ]);
  assert.equal(duplicates[0].keep, true);
  assert.equal(duplicates[1].keep, false);
  assert.match(duplicates[1].duplicateReason, /grupo 1/);
  assert.equal(duplicates[2].keep, false);
  assert.match(duplicates[2].duplicateReason, /URL repetida/);
});
