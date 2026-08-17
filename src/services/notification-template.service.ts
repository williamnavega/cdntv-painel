export type TemplateRender = {
  subject: string;
  text: string;
  html: string;
};

const templates: Record<string, { subject: string; text: string; html?: string }> = {
  user_registration_code: {
    subject: "Confirmação de cadastro - {nome_projeto}",
    text: "Olá, {nome_usuario}.\n\nSeu cadastro em {nome_projeto} foi criado.\n\nPara confirmar seu acesso, use o código abaixo:\n\n{codigo_validacao}\n\nEste código expira em {tempo_expiracao} minutos.\n\nSe você não reconhece esse cadastro, ignore esta mensagem.\n\nMensagem automática {nome_projeto}."
  },
  password_reset_code: {
    subject: "Código de validação para troca de senha - {nome_projeto}",
    text: "Olá, {nome_usuario}.\n\nSeu código de validação para troca de senha em {nome_projeto} é:\n\n{codigo_validacao}\n\nEste código expira em {tempo_expiracao} minutos.\n\nSe você não solicitou essa alteração, ignore esta mensagem ou comunique o administrador.\n\nMensagem automática {nome_projeto}."
  },
  phone_confirmation_code: {
    subject: "Confirmação de telefone - {nome_projeto}",
    text: "Olá, {nome_usuario}.\n\nSeu código de confirmação de telefone em {nome_projeto} é:\n\n{codigo_validacao}\n\nValidade: {tempo_expiracao} minutos.\n\nMensagem automática {nome_projeto}."
  },
  email_confirmation_code: {
    subject: "Confirmação de e-mail - {nome_projeto}",
    text: "Olá, {nome_usuario}.\n\nSeu código de confirmação de e-mail em {nome_projeto} é:\n\n{codigo_validacao}\n\nValidade: {tempo_expiracao} minutos.\n\nMensagem automática {nome_projeto}."
  },
  two_factor_code: {
    subject: "Código de acesso - {nome_projeto}",
    text: "Olá, {nome_usuario}.\n\nSeu código de acesso ao {nome_projeto} é:\n\n{codigo_validacao}\n\nEste código expira em {tempo_expiracao} minutos.\n\nMensagem automática {nome_projeto}."
  },
  generic_alert: {
    subject: "Alerta - {nome_projeto}",
    text: "Olá, {nome_destinatario}.\n\nFoi identificado um alerta em {nome_projeto}.\n\nTipo: {tipo_alerta}\nReferência: {referencia}\nDescrição: {descricao}\nData: {data_alerta}\n\nAcesse a plataforma para verificar os detalhes.\n\nMensagem automática {nome_projeto}."
  }
};

export function renderTemplate(templateKey: string, variables: Record<string, string | number | null | undefined>): TemplateRender {
  const template = templates[templateKey] || templates.generic_alert;
  const subject = replaceVariables(template.subject, variables);
  const text = replaceVariables(template.text, variables);
  return {
    subject,
    text,
    html: template.html ? replaceVariables(template.html, variables) : textToHtml(text)
  };
}

export function renderWhatsApp(templateKey: string, variables: Record<string, string | number | null | undefined>) {
  return renderTemplate(templateKey, variables).text;
}

export function renderEmail(templateKey: string, variables: Record<string, string | number | null | undefined>) {
  return renderTemplate(templateKey, variables);
}

function replaceVariables(value: string, variables: Record<string, string | number | null | undefined>) {
  return value.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key) => String(variables[key] ?? ""));
}

function textToHtml(text: string) {
  return `<p>${escapeHtml(text).replace(/\n{2,}/g, "</p><p>").replace(/\n/g, "<br>")}</p>`;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char] || char));
}
