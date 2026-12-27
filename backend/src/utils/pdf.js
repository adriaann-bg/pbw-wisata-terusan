import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

// Ukuran portrait tiket/struk standar: 3.5 in × 8.5 in
const IN_TO_PT = 72;
const PAGE_W = 3.5 * IN_TO_PT; // 252 pt
const PAGE_H = 8.5 * IN_TO_PT; // 612 pt

const COLORS = {
  pageBg: '#F0F9FF',
  cardBg: '#FFFFFF',
  cardBorder: '#E2E8F0',
  green: '#58CC02',
  greenDark: '#46A302',
  sky: '#1CB0F6',
  skyDark: '#1899D6',
  amber: '#F59E0B',
  amberBg: '#FFFBEB',
  amberText: '#B45309',
  teal: '#0F766E',
  ink: '#0F172A',
  slate: '#475569',
  muted: '#64748B',
  line: '#E2E8F0',
  softBg: '#F8FAFC',
  badgeBundlingBg: '#FEF3C7',
  badgeBundlingText: '#92400E',
  badgeCustomBg: '#E0F2FE',
  badgeCustomText: '#075985'
};

function isSafeHttpUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url.trim());
}

function formatRupiah(amount) {
  const num = Number(amount || 0);
  if (!Number.isFinite(num)) return 'Rp 0';
  return `Rp ${Math.round(num).toLocaleString('id-ID')}`;
}

function formatPaymentStatusLabel(status) {
  const s = String(status || 'PAID').toUpperCase();
  if (s === 'PAID') return 'LUNAS';
  if (s === 'PENDING') return 'MENUNGGU';
  if (s === 'EXPIRED') return 'KEDALUWARSA';
  if (s === 'FAILED') return 'GAGAL';
  return s;
}

function truncateToWidth(doc, text, font, size, maxWidth) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '-';
  doc.font(font).fontSize(size);
  if (doc.widthOfString(clean) <= maxWidth) return clean;
  const ellipsis = '...';
  let end = clean.length;
  while (end > 0 && doc.widthOfString(clean.slice(0, end).trimEnd() + ellipsis) > maxWidth) {
    end -= 1;
  }
  return end > 0 ? clean.slice(0, end).trimEnd() + ellipsis : ellipsis;
}

function drawPill(doc, { x, y, text, bg, color, fontSize = 6.2, padX = 7, height = 13, border = null }) {
  doc.font('Helvetica-Bold').fontSize(fontSize);
  const tw = doc.widthOfString(text);
  const w = tw + padX * 2;
  doc.save();
  if (border) {
    doc.lineWidth(0.7).roundedRect(x, y, w, height, height / 2).fillAndStroke(bg, border);
  } else {
    doc.roundedRect(x, y, w, height, height / 2).fill(bg);
  }
  doc.restore();
  doc.font('Helvetica-Bold').fontSize(fontSize).fillColor(color);
  doc.text(text, x + padX, y + (height - fontSize) / 2 - 0.5, { lineBreak: false });
  return w;
}

function drawKeyValueRow(doc, x, y, width, label, value, { valueColor = COLORS.ink, valueBold = true, size = 6.8 } = {}) {
  doc.font('Helvetica').fontSize(size).fillColor(COLORS.muted);
  doc.text(label, x, y, { lineBreak: false });

  const font = valueBold ? 'Helvetica-Bold' : 'Helvetica';
  const maxValW = width * 0.6;
  const valStr = truncateToWidth(doc, value, font, size, maxValW);
  const vw = doc.font(font).fontSize(size).widthOfString(valStr);
  doc.font(font).fontSize(size).fillColor(valueColor);
  doc.text(valStr, x + width - vw, y, { lineBreak: false });
}

export async function generateEticketPdfBuffer({
  ticketCode,
  orderCode,
  customerName,
  customerEmail,
  visitDate,
  qrPayload,
  attractions = [],
  tokenizedUrl,
  orderType,
  totalPax,
  subtotalAmount,
  discountAmount,
  totalAmount,
  paymentStatus = 'PAID'
}) {
  const isBundling = orderType
    ? String(orderType).toUpperCase() === 'BUNDLING'
    : String(ticketCode || '').startsWith('BD-');

  const resolvedPax = Number(totalPax) > 0
    ? Number(totalPax)
    : Math.max(1, ...attractions.map((a) => Number(a.total_pax || 1)), 1);

  const qrBuffer = await QRCode.toBuffer(String(qrPayload || ticketCode || '-'), {
    width: 480,
    margin: 2,
    errorCorrectionLevel: 'M'
  });

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: [PAGE_W, PAGE_H],
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      autoFirstPage: true
    });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Latar belakang halaman
    doc.rect(0, 0, PAGE_W, PAGE_H).fill(COLORS.pageBg);

    const cardX = 11;
    const cardY = 11;
    const cardW = PAGE_W - cardX * 2;
    const cardH = PAGE_H - cardY * 2;

    // Shadow tipis kartu utama
    doc.save().roundedRect(cardX, cardY + 2, cardW, cardH, 14).fill('#DCEAF5').restore();

    // Kartu utama putih
    doc.save()
      .lineWidth(1)
      .roundedRect(cardX, cardY, cardW, cardH, 14)
      .fillAndStroke(COLORS.cardBg, COLORS.cardBorder)
      .restore();

    // Clip header di dalam kartu utama
    const headerH = 92;
    doc.save();
    doc.roundedRect(cardX, cardY, cardW, headerH + 14, 14).clip();
    doc.rect(cardX, cardY, cardW, headerH).fill(COLORS.green);
    doc.rect(cardX, cardY + headerH - 4, cardW, 4).fill(COLORS.greenDark);

    // Aksen dekoratif geometris playful (gen Z / gen Alpha vibe)
    doc.fillOpacity(0.16).fillColor('#FFFFFF');
    doc.circle(cardX + cardW - 14, cardY + 18, 30).fill();
    doc.circle(cardX + 12, cardY + headerH - 12, 22).fill();
    doc.circle(cardX + cardW - 46, cardY + headerH - 10, 12).fill();
    doc.fillOpacity(1);
    doc.restore();

    const innerX = cardX + 13;
    const innerW = cardW - 26;

    // Badge brand + jenis tiket di header
    drawPill(doc, {
      x: innerX,
      y: cardY + 12,
      text: 'WISATA TERUSAN • ZOO & PARK',
      bg: '#FFFFFF',
      color: COLORS.greenDark,
      fontSize: 5.8,
      padX: 7,
      height: 13
    });

    const typeLabel = isBundling ? 'BUNDLING PASS' : 'CUSTOM PASS';
    const typePillW = doc.font('Helvetica-Bold').fontSize(5.6).widthOfString(typeLabel) + 12;
    drawPill(doc, {
      x: cardX + cardW - 13 - typePillW,
      y: cardY + 12,
      text: typeLabel,
      bg: isBundling ? COLORS.badgeBundlingBg : COLORS.badgeCustomBg,
      color: isBundling ? COLORS.badgeBundlingText : COLORS.badgeCustomText,
      fontSize: 5.6,
      padX: 6,
      height: 13
    });

    // Judul utama header
    doc.font('Helvetica-Bold').fontSize(14.5).fillColor('#FFFFFF');
    doc.text('E-TIKET & BUKTI BAYAR', innerX, cardY + 34, { width: innerW, lineBreak: false });

    doc.font('Helvetica-Bold').fontSize(7.4).fillColor('#ECFDF5');
    doc.text('EXPLORE • PLAY • WILD ADVENTURE', innerX, cardY + 53, { width: innerW, lineBreak: false });

    // Strip status pembayaran di bawah judul
    drawPill(doc, {
      x: innerX,
      y: cardY + 67,
      text: `STATUS: ${formatPaymentStatusLabel(paymentStatus)}`,
      bg: COLORS.sky,
      color: '#FFFFFF',
      fontSize: 5.8,
      padX: 7,
      height: 13
    });

    const paxText = `${resolvedPax} PAX`;
    const paxW = doc.font('Helvetica-Bold').fontSize(5.8).widthOfString(paxText) + 14;
    drawPill(doc, {
      x: innerX + 82,
      y: cardY + 67,
      text: paxText,
      bg: COLORS.amber,
      color: '#451A03',
      fontSize: 5.8,
      padX: 7,
      height: 13
    });

    // AREA QR MASTER
    let y = cardY + headerH + 10;
    const qrBoxH = 148;
    doc.save()
      .lineWidth(1.2)
      .roundedRect(innerX, y, innerW, qrBoxH, 10)
      .fillAndStroke(COLORS.amberBg, COLORS.amber)
      .restore();

    doc.font('Helvetica-Bold').fontSize(6.8).fillColor(COLORS.amberText);
    doc.text('QR MASTER — KHUSUS LOKET GERBANG AWAL', innerX, y + 8, {
      width: innerW,
      align: 'center',
      lineBreak: false
    });

    const qrSize = 98;
    const qrX = cardX + (cardW - qrSize) / 2;
    const qrY = y + 20;
    doc.save()
      .lineWidth(0.8)
      .roundedRect(qrX - 4, qrY - 4, qrSize + 8, qrSize + 8, 8)
      .fillAndStroke('#FFFFFF', '#FCD34D')
      .restore();

    doc.image(qrBuffer, qrX, qrY, { width: qrSize, height: qrSize });
    if (isSafeHttpUrl(tokenizedUrl)) {
      doc.link(qrX, qrY, qrSize, qrSize, tokenizedUrl);
    }

    doc.font('Courier-Bold').fontSize(9.5).fillColor(COLORS.ink);
    doc.text(String(ticketCode || '-'), innerX, y + 123, {
      width: innerW,
      align: 'center',
      lineBreak: false
    });

    doc.font('Helvetica').fontSize(5.6).fillColor(COLORS.amberText);
    doc.text('Tunjukkan ke petugas loket untuk cetak tiket gelang fisik', innerX, y + 135, {
      width: innerW,
      align: 'center',
      lineBreak: false
    });

    // Garis sobek tiket (perforasi)
    y += qrBoxH + 11;
    doc.save()
      .moveTo(cardX + 10, y)
      .lineTo(cardX + cardW - 10, y)
      .dash(3, { space: 3 })
      .lineWidth(0.8)
      .strokeColor('#CBD5E1')
      .stroke()
      .restore();

    doc.save().fillColor(COLORS.pageBg);
    doc.circle(cardX, y, 5.5).fill();
    doc.circle(cardX + cardW, y, 5.5).fill();
    doc.restore();

    // RINGKASAN PESANAN & PEMBAYARAN
    y += 10;
    doc.font('Helvetica-Bold').fontSize(7.2).fillColor(COLORS.ink);
    doc.text('DETAIL PENDAFTARAN & BAYAR', innerX, y, { lineBreak: false });
    y += 12;

    const rows = [
      ['Nama Pemesan', customerName || '-', COLORS.ink],
      ['No. Pesanan', orderCode || '-', COLORS.ink],
      ['Tgl. Kunjungan', visitDate || '-', COLORS.teal],
      ['Total Peserta', `${resolvedPax} Orang (Pax)`, COLORS.ink]
    ];

    if (customerEmail) {
      rows.push(['Email', customerEmail, COLORS.slate]);
    }

    for (const [lbl, val, col] of rows) {
      drawKeyValueRow(doc, innerX, y, innerW, lbl, val, { valueColor: col, size: 6.5 });
      y += 11.2;
    }

    // Kotak nominal pembayaran (hanya tampil jika data tersedia)
    const hasPrice = Number.isFinite(Number(totalAmount)) && Number(totalAmount) > 0;
    if (hasPrice) {
      y += 2;
      const hasDiscount = Number(discountAmount || 0) > 0;
      const priceBoxH = hasDiscount ? 42 : 31;
      doc.save()
        .lineWidth(0.6)
        .roundedRect(innerX, y, innerW, priceBoxH, 8)
        .fillAndStroke(COLORS.softBg, COLORS.line)
        .restore();

      let py = y + 6;
      if (hasDiscount) {
        drawKeyValueRow(doc, innerX + 8, py, innerW - 16, 'Subtotal', formatRupiah(subtotalAmount || totalAmount), {
          valueBold: false,
          valueColor: COLORS.slate,
          size: 6.1
        });
        py += 10;
        drawKeyValueRow(doc, innerX + 8, py, innerW - 16, 'Diskon Promo', `- ${formatRupiah(discountAmount)}`, {
          valueBold: true,
          valueColor: COLORS.greenDark,
          size: 6.1
        });
        py += 11;
      }
      drawKeyValueRow(doc, innerX + 8, py, innerW - 16, 'TOTAL BAYAR', formatRupiah(totalAmount), {
        valueBold: true,
        valueColor: COLORS.ink,
        size: 7.4
      });
      y += priceBoxH + 9;
    } else {
      y += 4;
    }

    // DAFTAR WAHANA TERMASUK
    doc.font('Helvetica-Bold').fontSize(7.2).fillColor(COLORS.ink);
    doc.text('WAHANA & ZONA TERMASUK', innerX, y, { lineBreak: false });
    y += 11;

    const maxAttrsToShow = 4;
    const shownAttrs = attractions.slice(0, maxAttrsToShow);
    if (shownAttrs.length === 0) {
      doc.font('Helvetica').fontSize(6.2).fillColor(COLORS.muted);
      doc.text('Lihat daftar lengkap pada tautan E-Tiket digital.', innerX, y, { lineBreak: false });
      y += 10;
    } else {
      for (const attr of shownAttrs) {
        const line = `• ${attr.attraction_name} (${attr.location_name})`;
        const safeLine = truncateToWidth(doc, line, 'Helvetica', 6.1, innerW);
        doc.font('Helvetica').fontSize(6.1).fillColor(COLORS.slate);
        doc.text(safeLine, innerX, y, { lineBreak: false });
        y += 9.5;
      }
      if (attractions.length > maxAttrsToShow) {
        doc.font('Helvetica-Oblique').fontSize(5.7).fillColor(COLORS.muted);
        doc.text(`+ ${attractions.length - maxAttrsToShow} wahana lainnya di E-Tiket digital`, innerX, y, { lineBreak: false });
        y += 9;
      }
    }

    // PANDUAN PENGGUNAAN TIKET (3 LANGKAH)
    y += 5;
    const guideH = 74;
    doc.save()
      .lineWidth(0.8)
      .roundedRect(innerX, y, innerW, guideH, 9)
      .fillAndStroke('#EFF6FF', '#BFDBFE')
      .restore();

    doc.font('Helvetica-Bold').fontSize(6.6).fillColor('#0369A1');
    doc.text('CARA PAKAI TIKET INI', innerX + 8, y + 7, { lineBreak: false });

    const steps = [
      ['1', 'Datang ke Loket Gerbang Awal pada tanggal kunjungan.'],
      ['2', 'Tunjukkan QR Master di atas untuk cetak tiket gelang.'],
      ['3', 'Pakai gelang / QR Peserta untuk scan di tiap wahana.']
    ];

    let sy = y + 20;
    for (const [num, desc] of steps) {
      doc.save().circle(innerX + 13, sy + 4, 5.5).fill(COLORS.sky).restore();
      doc.font('Helvetica-Bold').fontSize(5.8).fillColor('#FFFFFF');
      doc.text(num, innerX + 11.3, sy + 1.5, { lineBreak: false });

      doc.font('Helvetica').fontSize(5.9).fillColor('#1E3A8A');
      doc.text(desc, innerX + 23, sy + 0.5, { width: innerW - 31, lineGap: 0.8 });
      sy += 17;
    }

    // Tombol CTA Link E-Tiket Digital
    const btnY = cardY + cardH - 54;
    if (isSafeHttpUrl(tokenizedUrl)) {
      const btnH = 22;
      doc.save().roundedRect(innerX, btnY, innerW, btnH, 8).fill(COLORS.sky).restore();
      doc.save().roundedRect(innerX, btnY + btnH - 3, innerW, 3, 2).fill(COLORS.skyDark).restore();
      doc.font('Helvetica-Bold').fontSize(7.2).fillColor('#FFFFFF');
      doc.text('BUKA E-TIKET DIGITAL & QR PESERTA', innerX, btnY + 6, {
        width: innerW,
        align: 'center',
        lineBreak: false
      });
      doc.link(innerX, btnY, innerW, btnH, tokenizedUrl);
    }

    // Footer mini
    doc.font('Helvetica').fontSize(5.3).fillColor(COLORS.muted);
    doc.text('Non-refundable • Re-schedule mandiri maks. H-1 (1x)', innerX, cardY + cardH - 25, {
      width: innerW,
      align: 'center',
      lineBreak: false
    });
    doc.font('Helvetica-Bold').fontSize(5.5).fillColor(COLORS.teal);
    doc.text('Wisata Terusan Terpadu — Have a Wild Day!', innerX, cardY + cardH - 16, {
      width: innerW,
      align: 'center',
      lineBreak: false
    });

    doc.end();
  });
}

export async function generateEticketPdf(params) {
  const pdfBuffer = await generateEticketPdfBuffer(params);
  return {
    storageUrl: `/api/tickets/pdf/${encodeURIComponent(params.qrPayload)}`,
    base64: pdfBuffer.toString('base64')
  };
}