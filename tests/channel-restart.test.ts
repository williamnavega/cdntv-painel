import assert from "node:assert/strict";
import test from "node:test";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-12345678901234567890";
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || "12345678901234567890123456789012";
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://test:test@localhost:5432/test";

const { scheduledRestartDecision } = await import("../src/services/cdn-channel-restart.service.js");

test("agenda reinicio dentro da janela da madrugada", () => {
  const decision = scheduledRestartDecision(new Date("2026-06-09T07:15:00.000Z"), {
    enabled: true,
    time: "04:00",
    timezone: "America/Bahia",
    windowMinutes: 90
  });
  assert.equal(decision.shouldRun, true);
  assert.equal(decision.scheduledDate, "2026-06-09");
  assert.equal(decision.localTime, "04:15");
});

test("nao agenda reinicio fora da janela configurada", () => {
  const decision = scheduledRestartDecision(new Date("2026-06-09T10:00:00.000Z"), {
    enabled: true,
    time: "04:00",
    timezone: "America/Bahia",
    windowMinutes: 90
  });
  assert.equal(decision.shouldRun, false);
  assert.equal(decision.reason, "fora da janela configurada");
});

test("nao agenda reinicio quando automacao esta desativada", () => {
  const decision = scheduledRestartDecision(new Date("2026-06-09T07:15:00.000Z"), {
    enabled: false,
    time: "04:00",
    timezone: "America/Bahia",
    windowMinutes: 90
  });
  assert.equal(decision.shouldRun, false);
  assert.equal(decision.reason, "automação desativada");
});

test("nao agenda reinicio quando start de canais esta bloqueado", () => {
  const decision = scheduledRestartDecision(new Date("2026-06-09T07:15:00.000Z"), {
    enabled: true,
    startDisabled: true,
    time: "04:00",
    timezone: "America/Bahia",
    windowMinutes: 90
  });
  assert.equal(decision.shouldRun, false);
  assert.equal(decision.reason, "start de canais desabilitado");
});
