import pino from "pino";

export const logger = pino({
  level: process.env.LOG_LEVEL || "info",
  redact: {
    paths: [
      "password",
      "*.password",
      "token",
      "*.token",
      "authorization",
      "headers.authorization",
      "req.headers.authorization",
      "req.headers.cookie",
      "req.body.password",
      "req.body.code",
      "req.body.token",
      "req.body.whatsappInstanceToken",
      "req.body.emailSmtpPass",
      "req.body.apiKey",
      "req.body.secret",
      "req.body.key"
    ],
    censor: "[redacted]"
  }
});
