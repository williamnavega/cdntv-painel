import assert from "node:assert/strict";
import test from "node:test";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-12345678901234567890";
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || "12345678901234567890123456789012";
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://test:test@localhost:5432/test";

const whatsapp = await import("../src/services/evolution-whatsapp.provider.js");
const templates = await import("../src/services/notification-template.service.js");

test("normaliza telefone brasileiro para DDI 55", () => {
  assert.equal(whatsapp.normalizePhone("(75) 98309-2517"), "5575983092517");
  assert.equal(whatsapp.normalizePhone("5575983092517@s.whatsapp.net"), "5575983092517");
});

test("monta payload Evolution API no formato sendText", () => {
  assert.deepEqual(whatsapp.buildEvolutionPayload("75983092517", "teste"), {
    number: "5575983092517",
    textMessage: { text: "teste" },
    linkPreview: false
  });
});

test("renderiza template de codigo sem alterar variaveis dinamicas", () => {
  const rendered = templates.renderEmail("two_factor_code", {
    nome_usuario: "Administrador",
    nome_projeto: "Monitor CDN TV",
    codigo_validacao: "123456",
    tempo_expiracao: 10
  });
  assert.match(rendered.subject, /Código de acesso/);
  assert.match(rendered.text, /123456/);
  assert.match(rendered.html, /Monitor CDN TV/);
});
