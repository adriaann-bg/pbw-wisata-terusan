export async function sendBrevoEmail({
  toEmail,
  toName,
  subject,
  htmlContent,
  attachmentBase64 = null,
  attachmentName = null,
  scheduledAt = null
}) {
  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey || apiKey.includes('xxxx')) {
    console.log(`[BREVO MOCK] To: ${toEmail} | Subject: ${subject} | Scheduled: ${scheduledAt || 'immediate'}`);
    return { mocked: true, messageId: `mock-${Date.now()}` };
  }

  const payload = {
    sender: {
      name: process.env.BREVO_SENDER_NAME || 'Wisata Terusan Terpadu',
      email: process.env.BREVO_SENDER_EMAIL || 'tiket@wisataterusan.id'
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
      'accept': 'application/json',
      'content-type': 'application/json',
      'api-key': apiKey
    },
    body: JSON.stringify(payload)
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Brevo API error (${resp.status}): ${errText}`);
  }
  return resp.json();
}
