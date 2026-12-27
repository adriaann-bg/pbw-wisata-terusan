import { getBrevoConfig } from '../config/env.js';
import { maskEmail } from './security.js';

export async function sendBrevoEmail({
  toEmail,
  toName,
  subject,
  htmlContent,
  attachmentBase64 = null,
  attachmentName = null,
  scheduledAt = null
}) {
  const config = getBrevoConfig();

  if (!config.isConfigured) {
    console.log(
      `[BREVO MOCK] To: ${maskEmail(toEmail)} | Subject: ${subject} | Scheduled: ${scheduledAt || 'immediate'}`
    );
    return { mocked: true, messageId: `mock-${Date.now()}` };
  }

  const payload = {
    sender: {
      name: config.senderName,
      email: config.senderEmail
    },
    to: [{ email: toEmail, name: toName || toEmail }],
    subject,
    htmlContent
  };

  if (attachmentBase64 && attachmentName) {
    payload.attachment = [{ content: attachmentBase64, name: attachmentName }];
  }
  if (scheduledAt) {
    payload.scheduledAt = scheduledAt;
  }

  const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'api-key': config.apiKey
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000)
  });

  if (!resp.ok) {
    const errText = await resp.text();
    console.error(`[BREVO ERROR ${resp.status}]`, errText.slice(0, 300));
    throw new Error(`Gagal mengirim email melalui layanan Brevo (HTTP ${resp.status}).`);
  }

  const data = await resp.json();
  console.log(
    `[BREVO SENT] To: ${maskEmail(toEmail)} | Subject: ${subject} | MessageId: ${data?.messageId || '-'} | Scheduled: ${scheduledAt || 'immediate'}`
  );
  return data;
}