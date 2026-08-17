import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { query } from "../db/pool.js";

export const cdnAuthRouter = Router();

const authSchema = z.object({
  username: z.string().min(1),
  password: z.string().optional(),
  ip: z.string().optional()
});

cdnAuthRouter.post("/auth", async (req, res) => {
  const parsed = authSchema.safeParse(req.body);
  if (!parsed.success) {
    await logAuth(String(req.body?.username || "-"), req.ip, "POST", 400, null);
    return res.sendStatus(400);
  }
  const body = parsed.data;
  const user = await findCdnUser(body.username);
  const ok = Boolean(user && user.active && body.password && await bcrypt.compare(body.password, user.password_hash));
  await logAuth(body.username, body.ip, "POST", ok ? 200 : 401, ok ? user?.package_name : null);
  if (!ok) return res.sendStatus(401);
  return res.sendStatus(200);
});

cdnAuthRouter.get("/auth", async (req, res) => {
  const parsed = authSchema.omit({ password: true }).safeParse(req.query);
  if (!parsed.success) {
    await logAuth(String(req.query?.username || "-"), String(req.query?.ip || req.ip), "GET", 400, null);
    return res.sendStatus(400);
  }
  const queryData = parsed.data;
  const user = await findCdnUser(queryData.username);
  if (!user) {
    await logAuth(queryData.username, queryData.ip, "GET", 404, null);
    return res.sendStatus(404);
  }
  if (!user.active) {
    await logAuth(queryData.username, queryData.ip, "GET", 401, null);
    return res.sendStatus(401);
  }
  await logAuth(queryData.username, queryData.ip, "GET", 200, user.package_name);
  return res.status(200).type("text/plain").send(user.package_name || "Total");
});

async function findCdnUser(username: string) {
  const result = await query<{ id: string; username: string; password_hash: string; package_name: string; active: boolean }>(
    "SELECT id, username, password_hash, package_name, active FROM cdn_auth_users WHERE username=$1",
    [username]
  );
  return result.rows[0] || null;
}

async function logAuth(username: string, ip: string | undefined, method: string, status: number, packageName: string | null | undefined) {
  await query(
    "INSERT INTO cdn_auth_logs(username, ip, method, result_status, package_name) VALUES ($1,$2,$3,$4,$5)",
    [username, ip || null, method, status, packageName || null]
  );
}
