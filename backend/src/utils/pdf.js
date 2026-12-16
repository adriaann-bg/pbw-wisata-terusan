import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import fs from 'fs';
import path from 'path';

export async function generateEticketPdfBuffer({
  ticketCode,
  customerName,
  visitDate,
  qrPayload,
  attractions = [],
  tokenizedUrl
}) {
  const qrBuffer = await QRCode.toBuffer(qrPayload, { width: 220, margin: 1 });

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(20).fillColor('#0F4C5C').text('E-TIKET WISATA TERUSAN TERINTEGRASI', { align: 'center' });
    doc.moveDown(0.3);
    doc.fontSize(11).fillColor('#475569').text(`Kode Tiket: ${ticketCode}`, { align: 'center' });
    doc.moveDown(1.2);

    const left = doc.page.margins.left;
    const right = doc.page.width - doc.page.margins.right;
    doc.moveTo(left, doc.y).lineTo(right, doc.y).strokeColor('#CBD5E1').stroke();
    doc.moveDown(0.8);

    doc.fontSize(11).fillColor('#0F172A');
    doc.text(`Nama Pengunjung   : ${customerName}`);
    doc.moveDown(0.25);
    doc.text(`Tanggal Kunjungan : ${visitDate}`);
    doc.moveDown(0.25);
    doc.text(`Tautan E-Tiket    : ${tokenizedUrl}`, { width: right - left });
    doc.moveDown(1.2);

    const qrSize = 170;
    const qrX = (doc.page.width - qrSize) / 2;
    const qrY = doc.y;
    doc.image(qrBuffer, qrX, qrY, { width: qrSize, height: qrSize });

    doc.x = left;
    doc.y = qrY + qrSize + 20;

    doc.fontSize(13).fillColor('#0F4C5C').text('Daftar Kuota Wahana:', { underline: true });
    doc.moveDown(0.5);
    attractions.forEach((item, idx) => {
      doc.fontSize(11).fillColor('#1E293B').text(
        `${idx + 1}. ${item.attraction_name} (${item.location_name}) — ${item.total_pax} pax`
      );
      doc.moveDown(0.2);
    });

    doc.moveDown(1.5);
    doc.fontSize(9).fillColor('#64748B').text(
      'Tunjukkan QR Code ini kepada petugas scanner di setiap gerbang wahana. Status pemakaian diperbarui secara real-time.',
      { align: 'center', width: right - left }
    );

    doc.end();
  });
}

export async function generateEticketPdf(params) {
  const pdfBuffer = await generateEticketPdfBuffer(params);
  const isServerless = Boolean(process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME);
  const baseDir = isServerless ? '/tmp' : path.resolve(process.cwd(), 'storage');
  const ticketsDir = path.join(baseDir, 'tickets');
  fs.mkdirSync(ticketsDir, { recursive: true });
  const filePath = path.join(ticketsDir, `${params.ticketCode}.pdf`);
  fs.writeFileSync(filePath, pdfBuffer);

  return {
    filePath,
    storageUrl: `/api/tickets/pdf/${encodeURIComponent(params.qrPayload)}`,
    base64: pdfBuffer.toString('base64')
  };
}
