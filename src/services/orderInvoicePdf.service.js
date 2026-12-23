/**
 * @file Order Invoice PDF Generator
 * @description Generates clean A4 GST/Commercial Tax Invoices for packed customer orders using PDFKit
 */

const http = require('http');
const https = require('https');
const PDFDocument = require('pdfkit');

const BRAND = '#4F46E5';
const INK = '#0F172A';
const MUTED = '#64748B';
const LINE = '#E2E8F0';
const SOFT = '#F8FAFC';
const TINT = '#EEF2FF';

const PAGE = { width: 595.28, height: 841.89, margin: 36 };
const CONTENT_W = PAGE.width - PAGE.margin * 2;

const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
  'Seventeen', 'Eighteen', 'Nineteen'
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

const twoDigitsToWords = (num) => {
  if (num < 20) return ONES[num];
  return `${TENS[Math.floor(num / 10)]}${num % 10 ? ` ${ONES[num % 10]}` : ''}`;
};

const numberToIndianWords = (integerAmount) => {
  const n = Math.floor(Math.max(0, Number(integerAmount) || 0));
  if (n === 0) return 'Zero';

  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const hundred = Math.floor((n % 1000) / 100);
  const remainder = n % 100;

  const parts = [];
  if (crore > 0) parts.push(`${numberToIndianWords(crore)} Crore`);
  if (lakh > 0) parts.push(`${twoDigitsToWords(lakh)} Lakh`);
  if (thousand > 0) parts.push(`${twoDigitsToWords(thousand)} Thousand`);
  if (hundred > 0) parts.push(`${ONES[hundred]} Hundred`);
  if (remainder > 0) parts.push(twoDigitsToWords(remainder));

  return parts.join(' ').trim();
};

const paiseToWords = (paise) => {
  const safe = Math.max(0, Math.round(Number(paise) || 0));
  const rupees = Math.floor(safe / 100);
  const remPaise = safe % 100;
  const rupeePart = `${numberToIndianWords(rupees)} ${rupees === 1 ? 'Rupee' : 'Rupees'}`;
  if (remPaise > 0) {
    return `${rupeePart} and ${twoDigitsToWords(remPaise)} Paise Only`;
  }
  return `${rupeePart} Only`;
};

const fmtRs = (paise) => {
  const val = (Number(paise || 0) / 100).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return `Rs. ${val}`;
};

const fmtDate = (value) => {
  if (!value) return '-';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

const formatAddress = (addr = {}) => {
  const lines = [];
  if (addr.name) lines.push(addr.name);
  if (addr.street) lines.push(addr.street);
  const cityStatePin = [addr.city, addr.state, addr.pincode].filter(Boolean).join(', ');
  if (cityStatePin) lines.push(cityStatePin);
  if (addr.country) lines.push(addr.country);
  if (addr.phone) lines.push(`Ph: ${addr.phone}`);
  return lines.join('\n') || '-';
};

const fetchImageBuffer = (url, timeoutMs = 3500) => {
  if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const client = url.startsWith('https://') ? https : http;
      const req = client.get(url, { timeout: timeoutMs }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return resolve(null);
        }
        const contentType = String(res.headers['content-type'] || '').toLowerCase();
        if (!contentType.includes('png') && !contentType.includes('jpeg') && !contentType.includes('jpg')) {
          res.resume();
          return resolve(null);
        }
        const chunks = [];
        let totalBytes = 0;
        res.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes <= 2 * 1024 * 1024) chunks.push(chunk);
        });
        res.on('end', () => resolve(totalBytes <= 2 * 1024 * 1024 ? Buffer.concat(chunks) : null));
        res.on('error', () => resolve(null));
      });
      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });
      req.on('error', () => resolve(null));
    } catch (_) {
      resolve(null);
    }
  });
};

const generateOrderInvoicePdfBuffer = async (invoice) => {
  const company = invoice.companyDetailsSnapshot || {};
  const seller = invoice.sellerDetailsSnapshot || {};
  const customer = invoice.customerDetailsSnapshot || {};
  const items = Array.isArray(invoice.itemsSnapshot) ? invoice.itemsSnapshot : [];

  const logoBuffer = await fetchImageBuffer(company.logoUrl);
  const isTaxInvoice = invoice.invoiceType === 'tax_invoice';
  const invoiceTitle = isTaxInvoice ? 'TAX INVOICE' : 'COMMERCIAL INVOICE';

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 0, size: 'A4', bufferPages: true });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => {
      const buf = Buffer.concat(chunks);
      if (!buf.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
        return reject(new Error('Generated PDF failed %PDF- signature check'));
      }
      return resolve(buf);
    });
    doc.on('error', reject);

    // ── Header Banner ─────────────────────────────────────────────
    doc.rect(0, 0, PAGE.width, 94).fill(BRAND);

    let brandTextX = PAGE.margin;
    if (logoBuffer) {
      try {
        doc.roundedRect(PAGE.margin, 18, 52, 52, 8).fill('#FFFFFF');
        doc.image(logoBuffer, PAGE.margin + 4, 22, { fit: [44, 44], align: 'center', valign: 'center' });
        brandTextX = PAGE.margin + 64;
      } catch (_) {
        brandTextX = PAGE.margin;
      }
    }

    const headerCompanyName = company.legalName || company.companyName || 'E-Commerce Marketplace';
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(16)
      .text(headerCompanyName, brandTextX, 20, { width: 290, ellipsis: true });

    const companyAddrOneLine = [
      company.address?.street,
      company.address?.city,
      company.address?.state,
      company.address?.pincode
    ].filter(Boolean).join(', ');

    doc.font('Helvetica').fontSize(8).fillColor('#E0E7FF');
    if (companyAddrOneLine) {
      doc.text(companyAddrOneLine, brandTextX, 41, { width: 295, ellipsis: true });
    }
    const contactParts = [
      company.email ? `Email: ${company.email}` : null,
      company.phone ? `Ph: ${company.phone}` : null,
      company.website || null
    ].filter(Boolean);
    if (contactParts.length) {
      doc.text(contactParts.join('  |  '), brandTextX, 53, { width: 310, ellipsis: true });
    }
    const taxIdParts = [
      company.gstin ? `GSTIN: ${company.gstin}` : null,
      company.pan ? `PAN: ${company.pan}` : null
    ].filter(Boolean);
    if (taxIdParts.length) {
      doc.text(taxIdParts.join('  |  '), brandTextX, 65, { width: 310, ellipsis: true });
    }

    doc.font('Helvetica-Bold').fontSize(15).fillColor('#FFFFFF')
      .text(invoiceTitle, PAGE.width - PAGE.margin - 190, 22, { width: 190, align: 'right' });
    doc.font('Helvetica').fontSize(9).fillColor('#E0E7FF')
      .text(invoice.invoiceNumber || '-', PAGE.width - PAGE.margin - 190, 42, { width: 190, align: 'right' })
      .text(`Date: ${fmtDate(invoice.generatedAt || invoice.createdAt)}`, PAGE.width - PAGE.margin - 190, 56, { width: 190, align: 'right' });

    let y = 108;

    // ── Metadata + Sold By Card ───────────────────────────────────
    const metaBoxW = (CONTENT_W - 12) / 2;
    doc.roundedRect(PAGE.margin, y, metaBoxW, 98, 6).fillAndStroke(SOFT, LINE);
    doc.roundedRect(PAGE.margin + metaBoxW + 12, y, metaBoxW, 98, 6).fillAndStroke(SOFT, LINE);

    // Left: Sold By (Seller Details)
    const sx = PAGE.margin + 10;
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(MUTED).text('SOLD BY (SELLER)', sx, y + 8);
    doc.font('Helvetica-Bold').fontSize(10).fillColor(INK)
      .text(seller.businessName || headerCompanyName, sx, y + 20, { width: metaBoxW - 20, ellipsis: true });
    doc.font('Helvetica').fontSize(8).fillColor('#334155');
    let sy = y + 34;
    if (seller.gstin) {
      doc.text(`GSTIN: ${seller.gstin}`, sx, sy, { width: metaBoxW - 20 });
      sy += 11;
    }
    if (seller.pan) {
      doc.text(`PAN: ${seller.pan}`, sx, sy, { width: metaBoxW - 20 });
      sy += 11;
    }
    const sellerAddr = [
      seller.address?.street,
      seller.address?.city,
      seller.address?.state,
      seller.address?.pincode
    ].filter(Boolean).join(', ');
    if (sellerAddr) {
      doc.text(sellerAddr, sx, sy, { width: metaBoxW - 20, height: 22 });
      sy += 20;
    }
    const sellerContact = [seller.email, seller.phone].filter(Boolean).join(' | ');
    if (sellerContact) {
      doc.text(sellerContact, sx, Math.min(sy, y + 83), { width: metaBoxW - 20, ellipsis: true });
    }

    // Right: Invoice & Order Details
    const mx = PAGE.margin + metaBoxW + 22;
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(MUTED).text('ORDER & INVOICE DETAILS', mx, y + 8);
    const metaRows = [
      ['Order ID:', invoice.orderNumber || '-'],
      ['Order Date:', fmtDate(invoice.orderDate || invoice.createdAt)],
      ['Order Status:', String(invoice.orderStatusAtGeneration || 'packed').toUpperCase()],
      ['Payment:', `${String(invoice.paymentMethod || 'cod').toUpperCase()} (${String(invoice.paymentStatus || 'pending').toUpperCase()})`],
      ['Txn ID:', invoice.razorpayPaymentId || '-']
    ];
    let my = y + 21;
    for (const [label, val] of metaRows) {
      doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(label, mx, my, { width: 72 });
      doc.font('Helvetica-Bold').fontSize(8).fillColor(INK).text(String(val), mx + 74, my, { width: metaBoxW - 94, align: 'right', ellipsis: true });
      my += 14;
    }

    y += 108;

    // ── Billing & Shipping Addresses ──────────────────────────────
    doc.roundedRect(PAGE.margin, y, metaBoxW, 84, 6).fillAndStroke('#FFFFFF', LINE);
    doc.roundedRect(PAGE.margin + metaBoxW + 12, y, metaBoxW, 84, 6).fillAndStroke('#FFFFFF', LINE);

    const billingStr = formatAddress(customer.billingAddress);
    const shippingStr = formatAddress(customer.shippingAddress);

    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(MUTED).text('BILL TO', PAGE.margin + 10, y + 8);
    doc.font('Helvetica-Bold').fontSize(9).fillColor(INK).text(customer.name || 'Customer', PAGE.margin + 10, y + 20, { width: metaBoxW - 20, ellipsis: true });
    doc.font('Helvetica').fontSize(7.5).fillColor('#334155')
      .text(
        [billingStr, customer.email ? `Email: ${customer.email}` : null, customer.gstin ? `GSTIN: ${customer.gstin}` : null]
          .filter(Boolean).join('\n'),
        PAGE.margin + 10,
        y + 32,
        { width: metaBoxW - 20, height: 48 }
      );

    const shx = PAGE.margin + metaBoxW + 22;
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(MUTED).text('SHIP TO', shx, y + 8);
    doc.font('Helvetica-Bold').fontSize(9).fillColor(INK)
      .text(customer.shippingAddress?.name || customer.name || 'Customer', shx, y + 20, { width: metaBoxW - 20, ellipsis: true });
    doc.font('Helvetica').fontSize(7.5).fillColor('#334155')
      .text(shippingStr, shx, y + 32, { width: metaBoxW - 20, height: 48 });

    y += 96;

    // ── Line Items Table Header ───────────────────────────────────
    const cols = [
      { label: '#', x: PAGE.margin + 4, w: 18, align: 'left' },
      { label: 'ITEM / SKU / HSN', x: PAGE.margin + 22, w: 138, align: 'left' },
      { label: 'QTY', x: PAGE.margin + 162, w: 24, align: 'right' },
      { label: 'RATE', x: PAGE.margin + 188, w: 48, align: 'right' },
      { label: 'DISC', x: PAGE.margin + 238, w: 40, align: 'right' },
      { label: 'TAXABLE', x: PAGE.margin + 280, w: 50, align: 'right' },
      { label: 'GST%', x: PAGE.margin + 332, w: 28, align: 'right' },
      { label: 'CGST', x: PAGE.margin + 362, w: 38, align: 'right' },
      { label: 'SGST', x: PAGE.margin + 402, w: 38, align: 'right' },
      { label: 'IGST', x: PAGE.margin + 442, w: 34, align: 'right' },
      { label: 'TOTAL', x: PAGE.margin + 478, w: 43, align: 'right' }
    ];

    const drawTableHeader = (topY) => {
      doc.rect(PAGE.margin, topY, CONTENT_W, 22).fill(TINT);
      doc.font('Helvetica-Bold').fontSize(6.5).fillColor('#3730A3');
      for (const c of cols) {
        doc.text(c.label, c.x, topY + 7, { width: c.w, align: c.align });
      }
      return topY + 22;
    };

    y = drawTableHeader(y);

    for (let idx = 0; idx < items.length; idx += 1) {
      const item = items[idx];
      const rowH = 30;
      if (y + rowH > PAGE.height - 170) {
        doc.addPage({ margin: 0, size: 'A4' });
        y = 40;
        y = drawTableHeader(y);
      }

      if (idx % 2 === 1) {
        doc.rect(PAGE.margin, y, CONTENT_W, rowH).fill('#FAFBFF');
      }
      doc.moveTo(PAGE.margin, y + rowH).lineTo(PAGE.margin + CONTENT_W, y + rowH).lineWidth(0.5).strokeColor(LINE).stroke();

      const itemMeta = [
        item.sku ? `SKU: ${item.sku}` : null,
        item.hsnCode ? `HSN: ${item.hsnCode}` : null
      ].filter(Boolean).join(' | ');

      doc.font('Helvetica').fontSize(7.5).fillColor(INK)
        .text(String(item.serialNumber || idx + 1), cols[0].x, y + 6, { width: cols[0].w, align: cols[0].align });

      doc.font('Helvetica-Bold').fontSize(7.5).fillColor(INK)
        .text(item.name || 'Product', cols[1].x, y + 5, { width: cols[1].w, ellipsis: true });
      if (itemMeta) {
        doc.font('Helvetica').fontSize(6.5).fillColor(MUTED)
          .text(itemMeta, cols[1].x, y + 16, { width: cols[1].w, ellipsis: true });
      }

      doc.font('Helvetica').fontSize(7.2).fillColor(INK)
        .text(String(item.quantity || 1), cols[2].x, y + 8, { width: cols[2].w, align: 'right' })
        .text((Number(item.unitPrice || 0) / 100).toFixed(2), cols[3].x, y + 8, { width: cols[3].w, align: 'right' })
        .text((Number(item.discount || 0) / 100).toFixed(2), cols[4].x, y + 8, { width: cols[4].w, align: 'right' })
        .text((Number(item.taxableAmount || 0) / 100).toFixed(2), cols[5].x, y + 8, { width: cols[5].w, align: 'right' })
        .text(`${Number(item.gstPercentage || 0)}%`, cols[6].x, y + 8, { width: cols[6].w, align: 'right' })
        .text((Number(item.cgst || 0) / 100).toFixed(2), cols[7].x, y + 8, { width: cols[7].w, align: 'right' })
        .text((Number(item.sgst || 0) / 100).toFixed(2), cols[8].x, y + 8, { width: cols[8].w, align: 'right' })
        .text((Number(item.igst || 0) / 100).toFixed(2), cols[9].x, y + 8, { width: cols[9].w, align: 'right' });

      doc.font('Helvetica-Bold').fontSize(7.5).fillColor(INK)
        .text((Number(item.lineTotal || 0) / 100).toFixed(2), cols[10].x, y + 8, { width: cols[10].w, align: 'right' });

      y += rowH;
    }

    // ── Summary + Amount in Words ─────────────────────────────────
    if (y > PAGE.height - 230) {
      doc.addPage({ margin: 0, size: 'A4' });
      y = 40;
    }
    y += 14;

    const leftSummaryW = 268;
    const rightSummaryX = PAGE.margin + leftSummaryW + 16;
    const rightSummaryW = CONTENT_W - leftSummaryW - 16;

    doc.roundedRect(PAGE.margin, y, leftSummaryW, 96, 6).fillAndStroke(SOFT, LINE);
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(MUTED).text('AMOUNT IN WORDS', PAGE.margin + 10, y + 10);
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(INK)
      .text(invoice.amountInWords || paiseToWords(invoice.grandTotal), PAGE.margin + 10, y + 24, { width: leftSummaryW - 20 });

    const taxSummaryLine = invoice.taxMode === 'intra_state'
      ? `Intra-State Supply: CGST ${fmtRs(invoice.cgstTotal)} + SGST ${fmtRs(invoice.sgstTotal)}`
      : invoice.taxMode === 'inter_state'
        ? `Inter-State Supply: IGST ${fmtRs(invoice.igstTotal)}`
        : isTaxInvoice
          ? 'Zero-rated / Nil GST items'
          : 'Commercial Invoice (non-GST / no GSTIN configured)';
    doc.font('Helvetica').fontSize(7.5).fillColor(MUTED)
      .text(taxSummaryLine, PAGE.margin + 10, y + 58, { width: leftSummaryW - 20 });
    doc.text(
      `Paid: ${fmtRs(invoice.paidAmount)}  |  Balance Due: ${fmtRs(invoice.remainingAmount)}`,
      PAGE.margin + 10,
      y + 74,
      { width: leftSummaryW - 20 }
    );

    const summaryRows = [
      ['Subtotal:', fmtRs(invoice.subtotal)],
      ['Product Discount:', `-${fmtRs(invoice.productDiscount)}`],
      ['Coupon Discount:', `-${fmtRs(invoice.couponDiscount)}`],
      ['Shipping Charges:', fmtRs(invoice.shippingCharges)],
      ['Taxable Amount:', fmtRs(invoice.taxableAmount)],
      ['GST Total:', fmtRs(invoice.gstAmount)]
    ];

    let syY = y;
    for (const [lbl, val] of summaryRows) {
      doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(lbl, rightSummaryX, syY, { width: 112 });
      doc.font('Helvetica').fontSize(8).fillColor(INK).text(val, rightSummaryX + 114, syY, { width: rightSummaryW - 114, align: 'right' });
      syY += 14;
    }

    doc.moveTo(rightSummaryX, syY + 2).lineTo(PAGE.margin + CONTENT_W, syY + 2).lineWidth(0.8).strokeColor(LINE).stroke();
    syY += 8;
    doc.roundedRect(rightSummaryX - 4, syY - 2, rightSummaryW + 4, 24, 4).fill(TINT);
    doc.font('Helvetica-Bold').fontSize(10).fillColor(BRAND)
      .text('Grand Total:', rightSummaryX + 4, syY + 5, { width: 100 })
      .text(fmtRs(invoice.grandTotal), rightSummaryX + 108, syY + 5, { width: rightSummaryW - 112, align: 'right' });

    // ── Terms, Return Policy & Signatory Footer ───────────────────
    const footerY = Math.max(syY + 38, PAGE.height - 122);
    doc.moveTo(PAGE.margin, footerY).lineTo(PAGE.margin + CONTENT_W, footerY).lineWidth(0.8).strokeColor(LINE).stroke();

    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(INK).text('Terms & Conditions:', PAGE.margin, footerY + 8);
    doc.font('Helvetica').fontSize(7).fillColor(MUTED)
      .text(
        company.termsAndConditions || 'Goods once sold will be governed by marketplace terms of sale.',
        PAGE.margin,
        footerY + 19,
        { width: 320, height: 24 }
      );
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(INK).text('Return Policy:', PAGE.margin, footerY + 46);
    doc.font('Helvetica').fontSize(7).fillColor(MUTED)
      .text(
        company.returnPolicy || 'Returns accepted as per platform return window in original condition.',
        PAGE.margin,
        footerY + 57,
        { width: 320, height: 24 }
      );

    doc.font('Helvetica').fontSize(7.5).fillColor(MUTED)
      .text(`For ${seller.businessName || headerCompanyName}`, PAGE.margin + 340, footerY + 12, { width: CONTENT_W - 340, align: 'right' });
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(INK)
      .text(company.authorizedSignatory || 'Authorized Signatory', PAGE.margin + 340, footerY + 52, { width: CONTENT_W - 340, align: 'right' });

    doc.font('Helvetica').fontSize(7).fillColor(MUTED)
      .text(
        `This is a computer-generated ${invoiceTitle.toLowerCase()} issued by ${headerCompanyName}.`,
        PAGE.margin,
        PAGE.height - 26,
        { width: CONTENT_W, align: 'center' }
      );

    doc.end();
  });
};

const generateSubscriptionInvoicePdfBuffer = async ({
  invoice,
  company = {},
  seller = {},
  subscription = null,
  plan = null,
  payment = null
}) => {
  const logoBuffer = await fetchImageBuffer(company.logoUrl);

  const NAVY = '#0F3460';
  const CRIMSON = '#C81E2B';
  const GOLD = '#F59E0B';
  const EMERALD = '#10B981';

  const companyName = company.legalName || company.companyName || 'E-Commerce Marketplace';
  const companyEmail = company.email || 'support@ecommerce.local';
  const companyPhone = company.phone || '-';
  const companyWebsite = company.website || 'www.ecommerce.local';
  const companyGstin = company.gstin || null;
  const companyAddr = [
    company.address?.street,
    company.address?.city,
    company.address?.state,
    company.address?.pincode
  ].filter(Boolean).join(', ');

  const sellerContactName = seller?.userId?.name || seller?.businessName || 'Seller';
  const sellerBizName = invoice.businessName || seller?.businessName || 'Seller Store';
  const sellerCode = seller?._id ? String(seller._id).slice(-6).toUpperCase() : '-';
  const sellerAddrObj = (invoice.address && Object.values(invoice.address).some(Boolean))
    ? invoice.address
    : (seller?.address || {});
  const sellerAddr = [
    sellerAddrObj.street,
    sellerAddrObj.city,
    sellerAddrObj.state,
    sellerAddrObj.pincode
  ].filter(Boolean).join(', ');
  const sellerEmail = seller?.businessEmail || seller?.userId?.email || '-';
  const sellerPhone = seller?.businessPhone || seller?.userId?.phone || '-';
  const sellerGstin = invoice.gstNumber || seller?.gstNumber || null;

  const subtotal = Number(invoice.amount) || 0;
  const discount = Number(invoice.discount) || 0;
  const taxable = Math.max(0, subtotal - discount);
  const taxRate = Number(invoice.taxRate) || 18;
  const totalTax = Number(invoice.tax) || 0;
  const grandTotal = Number(invoice.total) || (taxable + totalTax);

  const sellerState = String(sellerAddrObj.state || '').trim().toLowerCase();
  const compState = String(company.address?.state || '').trim().toLowerCase();
  const isIntra = Boolean(!sellerState || !compState || sellerState === compState);
  const cgst = isIntra ? Math.floor(totalTax / 2) : 0;
  const sgst = isIntra ? (totalTax - cgst) : 0;
  const igst = isIntra ? 0 : totalTax;

  const planName = invoice.planName || subscription?.planName || plan?.name || 'Subscription Plan';
  const planDesc = plan?.description || `Access to ${planName} marketplace seller tools and limits.`;
  const cycle = invoice.billingCycle || subscription?.billingCycle || 'monthly';
  const cycleLabel = cycle ? `${cycle[0].toUpperCase()}${cycle.slice(1)}` : 'Monthly';
  const periodStart = invoice.periodStart || subscription?.startDate;
  const periodEnd = invoice.periodEnd || subscription?.endDate;
  let durationLabel = cycleLabel;
  if (periodStart && periodEnd) {
    const days = Math.max(1, Math.round((new Date(periodEnd) - new Date(periodStart)) / 86400000));
    durationLabel = days >= 360 ? `${Math.round(days / 365)} Year(s)` : days >= 28 ? `${Math.round(days / 30)} Month(s)` : `${days} Days`;
  } else if (cycle === 'lifetime') {
    durationLabel = 'Lifetime';
  }
  const subStatus = String(subscription?.status || 'active').toUpperCase();
  const payStatus = String(invoice.status === 'generated' ? 'paid' : (invoice.status || 'paid')).toUpperCase();
  const payMethod = String(payment?.paymentMethod || 'Online / Razorpay').toUpperCase();
  const txnStatus = String(payment?.status || 'captured').toUpperCase();

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 0, size: 'A4', bufferPages: true });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => {
      const buf = Buffer.concat(chunks);
      if (!buf.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
        return reject(new Error('Generated Subscription PDF failed %PDF- check'));
      }
      return resolve(buf);
    });
    doc.on('error', reject);

    // ── Angled Navy / Crimson Header ──────────────────────────────
    doc.save();
    doc.rect(0, 0, PAGE.width, 134).fill('#FFFFFF');
    doc.polygon([310, 0], [PAGE.width, 0], [PAGE.width, 134], [258, 134]).fill(CRIMSON);
    doc.polygon([322, 0], [PAGE.width, 0], [PAGE.width, 134], [268, 134]).fill(NAVY);
    doc.restore();

    let leftX = PAGE.margin;
    if (logoBuffer) {
      try {
        doc.image(logoBuffer, PAGE.margin, 18, { fit: [42, 42] });
        leftX = PAGE.margin + 50;
      } catch (_) {}
    }
    doc.font('Helvetica-Bold').fontSize(17).fillColor(NAVY)
      .text(companyName, leftX, 20, { width: 220, ellipsis: true });
    doc.font('Helvetica').fontSize(8.5).fillColor(MUTED)
      .text('Seller Subscription Billing', leftX, 41, { width: 220 });

    doc.font('Helvetica').fontSize(8).fillColor('#334155');
    let ly = 64;
    if (companyAddr) {
      doc.text(companyAddr, PAGE.margin, ly, { width: 235, ellipsis: true });
      ly += 12;
    }
    doc.text(companyEmail, PAGE.margin, ly, { width: 235, ellipsis: true });
    ly += 12;
    if (companyPhone && companyPhone !== '-') {
      doc.text(companyPhone, PAGE.margin, ly, { width: 235 });
      ly += 12;
    }
    if (companyGstin) {
      doc.text(`GSTIN: ${companyGstin}`, PAGE.margin, ly, { width: 235 });
    }

    // Header Right (White on Navy)
    doc.font('Helvetica-Bold').fontSize(20).fillColor('#FFFFFF')
      .text('SUBSCRIPTION', 330, 16, { width: 230 });
    doc.font('Helvetica-Bold').fontSize(22).fillColor('#FFFFFF')
      .text('INVOICE', 330, 38, { width: 230 });

    const rMeta = (label, val, yPos) => {
      doc.font('Helvetica').fontSize(8).fillColor('#CBD5E1').text(label, 330, yPos, { width: 92 });
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#FFFFFF').text(val, 424, yPos, { width: 136, ellipsis: true });
    };
    rMeta('Invoice Number :', invoice.invoiceNumber || '-', 74);
    rMeta('Invoice Date   :', fmtDate(invoice.paidAt || invoice.createdAt), 90);
    doc.font('Helvetica').fontSize(8).fillColor('#CBD5E1').text('Payment Status :', 330, 107, { width: 92 });
    doc.roundedRect(424, 104, 62, 16, 8).fill(EMERALD);
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#FFFFFF').text(payStatus, 424, 108, { width: 62, align: 'center' });

    // ── 3 Info Cards: Billed By | Billed To | Plan Badge ───────────
    let y = 148;
    const cardW1 = 172;
    const cardW2 = 200;
    const cardW3 = CONTENT_W - cardW1 - cardW2 - 16;

    const drawCardHeader = (x, top, w, title) => {
      doc.roundedRect(x, top, w, 108, 7).fillAndStroke('#FFFFFF', LINE);
      doc.roundedRect(x, top, w, 24, 6).fill(NAVY);
      doc.rect(x, top + 16, w, 8).fill(NAVY);
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#FFFFFF').text(title, x + 10, top + 7, { width: w - 20 });
    };

    drawCardHeader(PAGE.margin, y, cardW1, 'Billed By');
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(INK).text(companyName, PAGE.margin + 10, y + 32, { width: cardW1 - 20, ellipsis: true });
    doc.font('Helvetica').fontSize(7.5).fillColor('#334155')
      .text(
        [companyAddr, companyGstin ? `GSTIN: ${companyGstin}` : null, companyEmail, companyPhone !== '-' ? companyPhone : null]
          .filter(Boolean).join('\n'),
        PAGE.margin + 10,
        y + 45,
        { width: cardW1 - 20, height: 56 }
      );

    const c2x = PAGE.margin + cardW1 + 8;
    drawCardHeader(c2x, y, cardW2, 'Billed To');
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(INK).text(sellerContactName, c2x + 10, y + 32, { width: cardW2 - 20, ellipsis: true });
    doc.font('Helvetica').fontSize(7.5).fillColor('#334155')
      .text(
        [
          sellerBizName,
          `Seller ID: ${sellerCode}`,
          sellerGstin ? `GSTIN: ${sellerGstin}` : null,
          sellerAddr || null,
          sellerEmail,
          sellerPhone
        ].filter(Boolean).join('\n'),
        c2x + 10,
        y + 44,
        { width: cardW2 - 20, height: 58 }
      );

    const c3x = c2x + cardW2 + 8;
    doc.roundedRect(c3x, y, cardW3, 108, 7).fillAndStroke(TINT, '#C7D2FE');
    doc.circle(c3x + cardW3 / 2, y + 26, 14).fill('#FEF3C7');
    doc.font('Helvetica-Bold').fontSize(11).fillColor('#D97706').text('VIP', c3x, y + 21, { width: cardW3, align: 'center' });
    doc.font('Helvetica-Bold').fontSize(11).fillColor(NAVY).text(planName, c3x + 8, y + 48, { width: cardW3 - 16, align: 'center' });
    doc.font('Helvetica').fontSize(8).fillColor(MUTED).text('Grow Your Business\nWith Us', c3x + 8, y + 76, { width: cardW3 - 16, align: 'center' });

    // ── Subscription Plan Details Bar ─────────────────────────────
    y += 120;
    doc.roundedRect(PAGE.margin, y, CONTENT_W, 96, 7).fillAndStroke('#FFFFFF', LINE);
    doc.roundedRect(PAGE.margin, y, CONTENT_W, 24, 6).fill(NAVY);
    doc.rect(PAGE.margin, y + 16, CONTENT_W, 8).fill(NAVY);
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#FFFFFF').text('Subscription Plan Details', PAGE.margin + 12, y + 7);

    const pdRow = (x, rowY, label, val) => {
      doc.font('Helvetica-Bold').fontSize(8).fillColor(INK).text(label, x, rowY, { width: 100 });
      doc.font('Helvetica').fontSize(8).fillColor('#334155').text(`:  ${val}`, x + 98, rowY, { width: 150, ellipsis: true });
    };
    pdRow(PAGE.margin + 14, y + 34, 'Plan Name', planName);
    pdRow(PAGE.margin + 14, y + 52, 'Plan Description', planDesc);
    pdRow(PAGE.margin + 14, y + 72, 'Billing Cycle', cycleLabel);

    const prX = PAGE.margin + 278;
    pdRow(prX, y + 32, 'Start Date', fmtDate(periodStart));
    pdRow(prX, y + 48, 'End Date', periodEnd ? fmtDate(periodEnd) : 'Lifetime');
    pdRow(prX, y + 64, 'Duration', durationLabel);
    doc.font('Helvetica-Bold').fontSize(8).fillColor(INK).text('Status', prX, y + 80, { width: 100 });
    doc.roundedRect(prX + 106, y + 78, 52, 13, 6).fill(EMERALD);
    doc.font('Helvetica-Bold').fontSize(7).fillColor('#FFFFFF').text(subStatus, prX + 106, y + 81, { width: 52, align: 'center' });

    // ── Description / Amount Table ────────────────────────────────
    y += 108;
    doc.roundedRect(PAGE.margin, y, CONTENT_W, 24, 5).fill(NAVY);
    const tCols = [
      { lbl: 'Description', x: PAGE.margin + 10, w: 190, align: 'left' },
      { lbl: 'Qty', x: PAGE.margin + 204, w: 32, align: 'center' },
      { lbl: 'Price (INR)', x: PAGE.margin + 240, w: 72, align: 'right' },
      { lbl: 'Discount', x: PAGE.margin + 316, w: 62, align: 'right' },
      { lbl: 'Tax', x: PAGE.margin + 382, w: 62, align: 'right' },
      { lbl: 'Total', x: PAGE.margin + 448, w: 65, align: 'right' }
    ];
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#FFFFFF');
    for (const c of tCols) doc.text(c.lbl, c.x, y + 8, { width: c.w, align: c.align });

    const drawTableRow = (topY, row) => {
      doc.rect(PAGE.margin, topY, CONTENT_W, 26).fillAndStroke('#FFFFFF', LINE);
      doc.font('Helvetica').fontSize(8).fillColor(INK);
      row.forEach((txt, i) => {
        doc.text(txt, tCols[i].x, topY + 9, { width: tCols[i].w, align: tCols[i].align, ellipsis: true });
      });
    };
    y += 24;
    drawTableRow(y, [
      planName,
      '1',
      fmtRs(subtotal),
      fmtRs(discount),
      fmtRs(totalTax),
      fmtRs(taxable)
    ]);
    y += 26;
    drawTableRow(y, [
      `Subscription Period (${durationLabel})`,
      '1',
      fmtRs(0),
      fmtRs(0),
      fmtRs(0),
      fmtRs(0)
    ]);

    // ── Payment Details & Amount Summary ──────────────────────────
    y += 40;
    const leftCardW = 266;
    const rightCardW = CONTENT_W - leftCardW - 14;
    const rightX = PAGE.margin + leftCardW + 14;

    doc.roundedRect(PAGE.margin, y, leftCardW, 170, 7).fillAndStroke(SOFT, LINE);
    doc.circle(PAGE.margin + 20, y + 20, 9).fill(EMERALD);
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(NAVY).text('Payment Details', PAGE.margin + 36, y + 15);
    const pRows = [
      ['Payment Gateway', 'Razorpay'],
      ['Razorpay Payment ID', invoice.razorpayPaymentId || payment?.razorpayPaymentId || '-'],
      ['Razorpay Order ID', invoice.razorpayOrderId || payment?.razorpayOrderId || '-'],
      ['Transaction Date', fmtDate(invoice.paidAt || invoice.createdAt)],
      ['Payment Method', payMethod],
      ['Transaction Status', txnStatus]
    ];
    let py = y + 38;
    for (const [k, v] of pRows) {
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor(INK).text(k, PAGE.margin + 12, py, { width: 102 });
      doc.font('Helvetica').fontSize(7.5).fillColor('#334155').text(`: ${v}`, PAGE.margin + 114, py, { width: leftCardW - 126, ellipsis: true });
      py += 16;
    }

    // PAID stamp
    doc.save();
    doc.rotate(-8, { origin: [PAGE.margin + 200, y + 142] });
    doc.roundedRect(PAGE.margin + 146, y + 128, 96, 26, 4).lineWidth(1.8).strokeColor(EMERALD).stroke();
    doc.font('Helvetica-Bold').fontSize(12).fillColor(EMERALD).text(payStatus, PAGE.margin + 146, y + 135, { width: 96, align: 'center' });
    doc.restore();

    // Right: Amount Summary Card
    doc.roundedRect(rightX, y, rightCardW, 170, 7).fillAndStroke('#FFFFFF', LINE);
    doc.roundedRect(rightX, y, rightCardW, 24, 6).fill(NAVY);
    doc.rect(rightX, y + 16, rightCardW, 8).fill(NAVY);
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#FFFFFF').text('Amount Summary', rightX + 12, y + 7);

    const aRow = (lbl, val, yPos, bold = false, color = INK) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).fillColor(MUTED).text(lbl, rightX + 12, yPos, { width: 112 });
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor(color).text(val, rightX + 124, yPos, { width: rightCardW - 136, align: 'right' });
    };
    aRow('Subtotal', fmtRs(subtotal), y + 33);
    aRow('Discount', fmtRs(discount), y + 48);
    aRow('Taxable Amount', fmtRs(taxable), y + 63);
    if (isIntra) {
      aRow(`CGST (${(taxRate / 2).toFixed(taxRate % 2 === 0 ? 0 : 1)}%)`, fmtRs(cgst), y + 78);
      aRow(`SGST (${(taxRate / 2).toFixed(taxRate % 2 === 0 ? 0 : 1)}%)`, fmtRs(sgst), y + 93);
    } else {
      aRow(`IGST (${taxRate}%)`, fmtRs(igst), y + 78);
    }
    aRow('Total GST', fmtRs(totalTax), y + 108, true);

    doc.rect(rightX, y + 124, rightCardW, 24).fill(NAVY);
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#FFFFFF').text('Grand Total', rightX + 12, y + 131, { width: 96 });
    doc.font('Helvetica-Bold').fontSize(11).fillColor(GOLD).text(fmtRs(grandTotal), rightX + 108, y + 130, { width: rightCardW - 120, align: 'right' });

    aRow('Amount Paid', fmtRs(grandTotal), y + 154, true, EMERALD);

    // ── Thank You & Footer Band ───────────────────────────────────
    doc.font('Helvetica-Bold').fontSize(15).fillColor(NAVY).text('Thank You!', PAGE.margin, 720, { width: 110 });
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK)
      .text(`for your business with ${companyName}`, PAGE.margin + 96, 723, { width: 320, ellipsis: true });
    doc.font('Helvetica').fontSize(8).fillColor(MUTED)
      .text(`${companyWebsite}   |   ${companyEmail}   |   ${companyPhone}`, PAGE.margin, 750, { width: CONTENT_W, align: 'center' });

    doc.rect(0, 774, PAGE.width, 68).fill(NAVY);
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#FFFFFF')
      .text('Terms & Conditions:', PAGE.margin, 788);
    doc.font('Helvetica').fontSize(7.5).fillColor('#CBD5E1')
      .text('1. This is a computer generated invoice.  2. No physical signature required.', PAGE.margin, 803);

    doc.end();
  });
};

module.exports = {
  generateOrderInvoicePdfBuffer,
  generateSubscriptionInvoicePdfBuffer,
  paiseToWords,
  fmtRs
};
