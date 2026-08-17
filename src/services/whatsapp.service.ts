import { normalizePhone } from "./evolution-whatsapp.provider.js";
import { sendWhatsAppNotification } from "./notification.service.js";

export { normalizePhone };

export async function sendWhatsappMessage(destination: string, message: string) {
  const result = await sendWhatsAppNotification({
    to: destination,
    message,
    metadata: { legacyWrapper: "whatsapp.service" }
  });
  if (!result.success) throw new Error(result.error || "Falha ao enviar WhatsApp");
  return result.response;
}
