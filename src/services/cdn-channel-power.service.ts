import { createCdnSession, fetchCdnPathWithSession, type CdnSession } from "./cdn-client.service.js";

export type CdnChannelPowerAction = "turn-on" | "turn-off";

const endpointByAction: Record<CdnChannelPowerAction, string> = {
  "turn-on": "/origin/channel/turn-on",
  "turn-off": "/origin/channel/turn-off"
};

const labelByAction: Record<CdnChannelPowerAction, string> = {
  "turn-on": "ativacao",
  "turn-off": "desativacao"
};

export async function setCdnChannelPower(externalId: string, action: CdnChannelPowerAction) {
  const session = await createCdnSession();
  return setCdnChannelPowerWithSession(session, externalId, action);
}

export async function setCdnChannelPowerWithSession(session: CdnSession, externalId: string, action: CdnChannelPowerAction) {
  const id = String(externalId || "").trim();
  if (!/^\d+$/.test(id)) throw new Error("ID do canal CDN invalido para acao de ligar/desligar");

  const endpoint = endpointByAction[action];
  if (!endpoint) throw new Error("Acao de canal CDN invalida");

  const response = await fetchCdnPathWithSession(session, `${endpoint}?id=${encodeURIComponent(id)}`, {
    method: "POST",
    headers: {
      "X-Requested-With": "XMLHttpRequest",
      Accept: "application/json,text/javascript,text/html,*/*;q=0.01"
    },
    okStatuses: [200, 204, 302, 303]
  });

  if (/Faça login|Nome de Usuário|login-form|LoginForm\[(username|password)\]/i.test(response.html)) {
    throw new Error(`Sessao CDN nao autenticada durante ${labelByAction[action]} do canal`);
  }
  if (/has-error|error-summary|não pode|nao pode|inválid|invalid|required|not found|não encontrado|nao encontrado/i.test(response.html)) {
    throw new Error(`CDN rejeitou ${labelByAction[action]} do canal`);
  }

  return {
    ok: true,
    externalId: id,
    action,
    status: response.status
  };
}
