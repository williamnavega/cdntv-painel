import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { query } from "../db/pool.js";
import { env } from "../env.js";
import { authenticate } from "../middleware/auth.js";
import { normalizePhone } from "../services/evolution-whatsapp.provider.js";
import { getSettings } from "../services/settings.service.js";
import { notifyAdminByEmail } from "../services/email.service.js";
import { sendEmailNotification } from "../services/notification.service.js";
import { sendValidationCode, validateCode } from "../services/validation-code.service.js";

export const authRouter = Router();

authRouter.post("/login", async (req, res) => {
  const body = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body);
  const result = await query<{ id: string; email: string; name: string; role: "admin" | "operator" | "viewer"; phone: string | null; password_hash: string; active: boolean }>(
    "SELECT id, email, name, role, phone, password_hash, active FROM users WHERE email=$1",
    [body.email]
  );
  const user = result.rows[0];
  if (!user?.active || !(await bcrypt.compare(body.password, user.password_hash))) return res.status(401).json({ error: "Credenciais invalidas" });
  await query("UPDATE users SET last_login_at=now() WHERE id=$1", [user.id]);
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [user.id, "panel.login.password", JSON.stringify({ email: user.email }), req.ip]);
  const token = signToken(user);
  res.json({ token, user: publicUser(user) });
});

authRouter.post("/forgot-password", async (req, res) => {
  const body = z.object({ email: z.string().email() }).parse(req.body);
  const result = await query<{ id: string; email: string; name: string; active: boolean }>(
    "SELECT id, email, name, active FROM users WHERE email=$1",
    [body.email]
  );
  const user = result.rows[0];
  if (!user?.active) return res.json({ ok: true, message: "Se o e-mail estiver cadastrado, enviaremos as instruções." });

  const settings = await getSettings();
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashToken(token);
  const ttl = Number(settings["email.resetTokenMinutes"] || 30);
  await query(
    `INSERT INTO user_password_reset_tokens(user_id, token_hash, expires_at, ip, user_agent)
     VALUES ($1,$2,now()+($3::text || ' minutes')::interval,$4,$5)`,
    [user.id, tokenHash, ttl, req.ip || null, req.get("user-agent") || null]
  );
  const baseUrl = env.APP_BASE_URL || `${req.protocol}://${req.get("host")}`;
  const resetUrl = `${baseUrl}/#reset-password?token=${encodeURIComponent(token)}`;
  try {
    const sent = await sendEmailNotification({
      to: user.email,
      subject: "Redefinição de senha - Monitor CDN TV",
      text: `Olá ${user.name},\n\nUse o link abaixo para redefinir sua senha. Ele expira em ${ttl} minutos.\n\n${resetUrl}\n\nSe você não solicitou, ignore este e-mail.`,
      html: `<p>Olá ${escapeHtml(user.name)},</p><p>Use o link abaixo para redefinir sua senha. Ele expira em <strong>${ttl} minutos</strong>.</p><p><a href="${resetUrl}">Redefinir senha</a></p><p>Se você não solicitou, ignore este e-mail.</p>`,
      userId: user.id,
      type: "password_reset_code",
      metadata: { source: "auth.forgot-password" },
      sensitive: true,
      allowDefaultBcc: false
    });
    if (!sent.success) throw new Error(sent.error || "Falha ao enviar e-mail");
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [user.id, "panel.password_reset.email_sent", JSON.stringify({ email: user.email }), req.ip]);
  } catch (error) {
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [user.id, "panel.password_reset.email_failed", JSON.stringify({ email: user.email, error: error instanceof Error ? error.message : "erro desconhecido" }), req.ip]);
  }
  res.json({ ok: true, message: "Se o e-mail estiver cadastrado, enviaremos as instruções." });
});

authRouter.post("/reset-password", async (req, res) => {
  const body = z.object({ token: z.string().min(32), newPassword: z.string().min(8) }).parse(req.body);
  const result = await query<{ id: number; user_id: string; expires_at: string; active: boolean }>(
    `SELECT t.id, t.user_id, t.expires_at, u.active
     FROM user_password_reset_tokens t
     JOIN users u ON u.id=t.user_id
     WHERE t.token_hash=$1 AND t.status='pending'
     ORDER BY t.created_at DESC LIMIT 1`,
    [hashToken(body.token)]
  );
  const reset = result.rows[0];
  if (!reset?.active) return res.status(401).json({ error: "Token inválido ou expirado" });
  if (new Date(reset.expires_at).getTime() < Date.now()) {
    await query("UPDATE user_password_reset_tokens SET status='expired' WHERE id=$1", [reset.id]);
    return res.status(401).json({ error: "Token expirado" });
  }
  const hash = await bcrypt.hash(body.newPassword, 12);
  await query("UPDATE users SET password_hash=$2, updated_at=now() WHERE id=$1", [reset.user_id, hash]);
  await query("UPDATE user_password_reset_tokens SET status='used', used_at=now() WHERE id=$1", [reset.id]);
  await query("UPDATE user_password_reset_tokens SET status='expired' WHERE user_id=$1 AND status='pending' AND id<>$2", [reset.user_id, reset.id]);
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [reset.user_id, "panel.password_reset.completed", "{}", req.ip]);
  res.json({ ok: true });
});

authRouter.post("/register-request", async (req, res) => {
  const body = z.object({
    name: z.string().min(2),
    email: z.string().email(),
    phone: z.string().min(8),
    password: z.string().min(8).optional(),
    requestedRole: z.enum(["operator", "viewer"]).default("viewer")
  }).parse(req.body);
  const phone = normalizePhone(body.phone);
  if (phone.length < 8) return res.status(400).json({ error: "Telefone invalido" });
  const existing = await query("SELECT id FROM users WHERE email=$1 OR phone=$2 LIMIT 1", [body.email, phone]);
  if (existing.rowCount) return res.status(409).json({ error: "Já existe usuário com este e-mail ou telefone" });
  const pending = await query("SELECT id FROM user_registration_requests WHERE (email=$1 OR phone=$2) AND status='pending' LIMIT 1", [body.email, phone]);
  if (pending.rowCount) return res.status(409).json({ error: "Já existe solicitação pendente para este acesso" });
  const passwordHash = body.password ? await bcrypt.hash(body.password, 12) : null;
  const request = await query<{ id: string }>(
    `INSERT INTO user_registration_requests(name, email, phone, password_hash, requested_role, ip, user_agent)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [body.name, body.email, phone, passwordHash, body.requestedRole, req.ip || null, req.get("user-agent") || null]
  );
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES (NULL,$1,$2,$3)", [
    "panel.registration.requested",
    JSON.stringify({ requestId: request.rows[0].id, email: body.email, phone, requestedRole: body.requestedRole }),
    req.ip
  ]);
  notifyAdminByEmail({
    subject: "Nova solicitação de acesso - Monitor CDN TV",
    text: `Nova solicitação de acesso pendente:\n\nNome: ${body.name}\nE-mail: ${body.email}\nTelefone: ${phone}\nPerfil solicitado: ${body.requestedRole}\n\nAcesse o painel em Usuários do sistema para aprovar ou rejeitar.`
  }).catch(() => null);
  res.status(201).json({ ok: true, message: "Solicitação enviada. Aguarde aprovação do administrador." });
});

authRouter.post("/request-code", async (req, res, next) => {
  try {
    const body = z.object({ phone: z.string().min(8) }).parse(req.body);
    const phone = normalizePhone(body.phone);
    if (phone.length < 8) return res.status(400).json({ error: "Telefone invalido" });

    const result = await query<{ id: string; email: string; name: string; role: "admin" | "operator" | "viewer"; phone: string; active: boolean }>(
      "SELECT id, email, name, role, phone, active FROM users WHERE phone=$1 AND active=true",
      [phone]
    );
    const user = result.rows[0];
    if (!user) return res.json({ ok: true, message: "Se o telefone estiver cadastrado, enviaremos o codigo." });

    try {
      await sendValidationCode({
        user,
        purpose: "two_factor_auth",
        channels: ["whatsapp"],
        ip: req.ip || null,
        userAgent: req.get("user-agent") || null
      });
      await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [user.id, "panel.login_code.sent", JSON.stringify({ phone }), req.ip]);
      res.json({ ok: true, message: "Codigo enviado." });
    } catch (error) {
      throw error;
    }
  } catch (error) {
    next(error);
  }
});

authRouter.post("/verify-code", async (req, res) => {
  const body = z.object({ phone: z.string().min(8), code: z.string().regex(/^\d{6}$/) }).parse(req.body);
  const phone = normalizePhone(body.phone);
  const result = await query<{
    id: string;
    email: string;
    name: string;
    role: "admin" | "operator" | "viewer";
    phone: string;
  }>(
    `SELECT id, email, name, role, phone
     FROM users
     WHERE phone=$1 AND active=true
     LIMIT 1`,
    [phone]
  );
  const loginUser = result.rows[0];
  if (!loginUser) return res.status(401).json({ error: "Codigo invalido ou expirado" });
  const validation = await validateCode({ userId: loginUser.id, purpose: "two_factor_auth", code: body.code });
  if (!validation.valid) return res.status(validation.reason === "temporariamente bloqueado" || validation.reason === "limite de tentativas atingido" ? 429 : 401).json({ error: validation.reason });

  await query("UPDATE users SET last_login_at=now() WHERE id=$1", [loginUser.id]);
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [loginUser.id, "panel.login.whatsapp", JSON.stringify({ phone }), req.ip]);
  const user = { id: loginUser.id, email: loginUser.email, name: loginUser.name, role: loginUser.role, phone: loginUser.phone };
  res.json({ token: signToken(user), user: publicUser(user) });
});

authRouter.get("/me", authenticate, async (req, res) => {
  const result = await query<{ id: string; email: string; name: string; role: "admin" | "operator" | "viewer"; phone: string | null; active: boolean; last_login_at: Date | null }>(
    "SELECT id, email, name, role, phone, active, last_login_at FROM users WHERE id=$1",
    [req.user?.id]
  );
  const user = result.rows[0];
  if (!user?.active) return res.status(401).json({ error: "Usuario inativo" });
  res.json({ user: publicUser(user), lastLoginAt: user.last_login_at });
});

authRouter.patch("/profile", authenticate, async (req, res) => {
  const body = z.object({
    name: z.string().min(2),
    email: z.string().email(),
    phone: z.string().min(8)
  }).parse(req.body);
  const phone = normalizePhone(body.phone);
  if (phone.length < 8) return res.status(400).json({ error: "Telefone invalido" });
  const existing = await query("SELECT id FROM users WHERE (email=$1 OR phone=$2) AND id<>$3 LIMIT 1", [body.email, phone, req.user?.id]);
  if (existing.rowCount) return res.status(409).json({ error: "E-mail ou telefone ja cadastrado em outro usuario" });
  const result = await query<{ id: string; email: string; name: string; role: "admin" | "operator" | "viewer"; phone: string | null }>(
    "UPDATE users SET name=$2, email=$3, phone=$4, updated_at=now() WHERE id=$1 AND active=true RETURNING id, email, name, role, phone",
    [req.user?.id, body.name, body.email, phone]
  );
  const user = result.rows[0];
  if (!user) return res.status(404).json({ error: "Usuario nao encontrado" });
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [user.id, "panel.profile.updated", JSON.stringify({ email: user.email, phone: user.phone }), req.ip]);
  res.json({ token: signToken(user), user: publicUser(user) });
});

authRouter.patch("/password", authenticate, async (req, res) => {
  const body = z.object({
    currentPassword: z.string().min(1),
    newPassword: z.string().min(8)
  }).parse(req.body);
  const result = await query<{ id: string; password_hash: string; active: boolean }>("SELECT id, password_hash, active FROM users WHERE id=$1", [req.user?.id]);
  const user = result.rows[0];
  if (!user?.active || !(await bcrypt.compare(body.currentPassword, user.password_hash))) return res.status(401).json({ error: "Senha atual invalida" });
  const hash = await bcrypt.hash(body.newPassword, 12);
  await query("UPDATE users SET password_hash=$2, updated_at=now() WHERE id=$1", [user.id, hash]);
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [user.id, "panel.password.changed", "{}", req.ip]);
  res.json({ ok: true });
});

function signToken(user: { id: string; email: string; role: "admin" | "operator" | "viewer" }) {
  return jwt.sign({ id: user.id, email: user.email, role: user.role }, env.JWT_SECRET, { expiresIn: "8h" });
}

function publicUser(user: { id: string; email: string; name: string; role: "admin" | "operator" | "viewer"; phone?: string | null }) {
  return { id: user.id, email: user.email, name: user.name, role: user.role, phone: user.phone || null };
}

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char] || char));
}
