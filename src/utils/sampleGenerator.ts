export interface SamplePreset {
  id: string;
  title: string;
  subtitle: string;
  expectedOutcome: string;
  fileName: string;
  render: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  width: number;
  height: number;
}

function drawChequeCanvas(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  opts: {
    bankName: string;
    branch: string;
    ifsc: string;
    chequeNo: string;
    dateSpaced: string;
    payee: string;
    amountWords: string;
    amountNumeric: string;
    accountNo: string;
    holder: string;
    signed: boolean;
    overwritten?: boolean;
  }
) {
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 3;
  ctx.strokeRect(14, 14, w - 28, h - 28);

  // Header bar
  ctx.fillStyle = '#0F2942';
  ctx.fillRect(16, 16, w - 32, 68);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 24px sans-serif';
  ctx.fillText(opts.bankName, 36, 48);
  ctx.fillStyle = '#CBD5E1';
  ctx.font = '400 13px sans-serif';
  ctx.fillText(`${opts.branch}   |   IFSC: ${opts.ifsc}`, 36, 70);

  // Date box
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(w - 256, 26, 224, 46);
  ctx.fillStyle = '#475569';
  ctx.font = '600 10px monospace';
  ctx.fillText('DATE (DD MM YYYY)', w - 244, 42);
  ctx.fillStyle = '#0F172A';
  ctx.font = '700 18px monospace';
  ctx.fillText(opts.dateSpaced, w - 244, 64);

  // Payee
  ctx.fillStyle = '#475569';
  ctx.font = '600 13px sans-serif';
  ctx.fillText('PAY', 36, 132);
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(82, 138);
  ctx.lineTo(w - 190, 138);
  ctx.stroke();
  ctx.fillStyle = '#0F172A';
  ctx.font = '600 20px sans-serif';
  ctx.fillText(opts.payee, 94, 130);

  if (opts.overwritten) {
    ctx.strokeStyle = '#B91C1C';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(92, 122);
    ctx.lineTo(295, 122);
    ctx.stroke();
    ctx.fillStyle = '#B91C1C';
    ctx.font = '700 17px sans-serif';
    ctx.fillText('ALTERED -> APEX SHELL CORP', 310, 128);
  }

  // Rupees in words
  ctx.fillStyle = '#475569';
  ctx.font = '600 13px sans-serif';
  ctx.fillText('RUPEES', 36, 188);
  ctx.beginPath();
  ctx.moveTo(106, 194);
  ctx.lineTo(w - 290, 194);
  ctx.stroke();
  ctx.fillStyle = '#0F172A';
  ctx.font = '600 17px sans-serif';
  ctx.fillText(opts.amountWords, 114, 186);

  // Numeric amount box
  ctx.fillStyle = '#F1F5F9';
  ctx.fillRect(w - 270, 158, 238, 48);
  ctx.strokeStyle = '#0F2942';
  ctx.lineWidth = 2;
  ctx.strokeRect(w - 270, 158, 238, 48);
  ctx.fillStyle = '#0F172A';
  ctx.font = '700 22px monospace';
  ctx.fillText(`INR ${opts.amountNumeric}/-`, w - 256, 190);

  // Account no
  ctx.fillStyle = '#F1F5F9';
  ctx.fillRect(36, 228, 330, 50);
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1;
  ctx.strokeRect(36, 228, 330, 50);
  ctx.fillStyle = '#475569';
  ctx.font = '600 11px sans-serif';
  ctx.fillText('A/C NO.', 48, 246);
  ctx.fillStyle = '#0F172A';
  ctx.font = '700 18px monospace';
  ctx.fillText(opts.accountNo, 48, 268);

  // Signatory
  ctx.fillStyle = '#0F172A';
  ctx.font = '600 14px sans-serif';
  ctx.fillText(`For ${opts.holder}`, w - 290, 260);
  if (opts.signed) {
    ctx.strokeStyle = '#1E3A8A';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(w - 270, 304);
    ctx.bezierCurveTo(w - 230, 270, w - 180, 320, w - 110, 290);
    ctx.stroke();
  }
  ctx.strokeStyle = '#64748B';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(w - 300, 322);
  ctx.lineTo(w - 40, 322);
  ctx.stroke();
  ctx.fillStyle = '#475569';
  ctx.font = '400 12px sans-serif';
  ctx.fillText('Authorised Signatory', w - 230, 340);

  // MICR Band
  ctx.fillStyle = '#F1F5F9';
  ctx.fillRect(16, h - 68, w - 32, 52);
  ctx.fillStyle = '#0F172A';
  ctx.font = '700 19px monospace';
  ctx.fillText(`"${opts.chequeNo}"   400240012:   004812"   31`, 210, h - 34);
}

export const SAMPLE_PRESETS: SamplePreset[] = [
  {
    id: 'clean_cheque',
    title: 'Clean CTS Cheque',
    subtitle: 'Sneha Bose · ₹40,735.00',
    expectedOutcome: 'AUTO_APPROVE → POSTED',
    fileName: 'sample_clean_cheque_sneha.png',
    width: 960,
    height: 440,
    render: (ctx, w, h) =>
      drawChequeCanvas(ctx, w, h, {
        bankName: 'Harbor Trust Bank',
        branch: 'Salt Lake Sector V, Kolkata',
        ifsc: 'HTBK0214576',
        chequeNo: '614298',
        dateSpaced: '18 11 2026',
        payee: 'Bengal Diagnostics Centre',
        amountWords: 'Forty Thousand Seven Hundred Thirty Five Only',
        amountNumeric: '40,735.00',
        accountNo: '977630621959',
        holder: 'Sneha Bose',
        signed: true,
      }),
  },
  {
    id: 'mismatch_cheque',
    title: 'Amount Mismatch Cheque',
    subtitle: 'Numerals ₹58,000 vs Words ₹50,800',
    expectedOutcome: 'HUMAN_REVIEW (CHQ-01)',
    fileName: 'sample_mismatch_cheque.png',
    width: 960,
    height: 440,
    render: (ctx, w, h) =>
      drawChequeCanvas(ctx, w, h, {
        bankName: 'Meridian National Bank',
        branch: 'Bandra Kurla Complex, Mumbai',
        ifsc: 'MNBL0004812',
        chequeNo: '729410',
        dateSpaced: '20 11 2026',
        payee: 'Western Freight Solutions',
        amountWords: 'Fifty Thousand Eight Hundred Only',
        amountNumeric: '58,000.00',
        accountNo: '101948728483',
        holder: 'Rajeshwar Kulkarni',
        signed: true,
      }),
  },
  {
    id: 'four_eyes_cheque',
    title: 'High-Value Cheque (Four-Eyes)',
    subtitle: 'Vikramaditya Nair · ₹7,25,000.00',
    expectedOutcome: 'FOUR_EYES REVIEW (CHQ-07)',
    fileName: 'sample_high_value_cheque.png',
    width: 960,
    height: 440,
    render: (ctx, w, h) =>
      drawChequeCanvas(ctx, w, h, {
        bankName: 'Meridian National Bank',
        branch: 'MG Road, Kochi',
        ifsc: 'MNBL0002741',
        chequeNo: '883104',
        dateSpaced: '25 11 2026',
        payee: 'Malabar Engineering Works',
        amountWords: 'Seven Lakh Twenty Five Thousand Only',
        amountNumeric: '7,25,000.00',
        accountNo: '504928173645',
        holder: 'Vikramaditya Nair',
        signed: true,
      }),
  },
  {
    id: 'unsigned_stale_cheque',
    title: 'Unsigned & Stale Cheque',
    subtitle: 'Dated 15 Jun 2026 · No Signature',
    expectedOutcome: 'REJECT (CHQ-02, CHQ-04)',
    fileName: 'sample_stale_unsigned_cheque.png',
    width: 960,
    height: 440,
    render: (ctx, w, h) =>
      drawChequeCanvas(ctx, w, h, {
        bankName: 'Meridian National Bank',
        branch: 'Connaught Place, New Delhi',
        ifsc: 'MNBL0000514',
        chequeNo: '119204',
        dateSpaced: '15 06 2026',
        payee: 'Metro Hardware Depot',
        amountWords: 'Fifteen Thousand Only',
        amountNumeric: '15,000.00',
        accountNo: '729184650213',
        holder: 'Arjun Malhotra',
        signed: false,
      }),
  },
  {
    id: 'utility_bill',
    title: 'Utility Bill (KYC Address)',
    subtitle: 'BESCOM Electricity · Fresh (< 90d)',
    expectedOutcome: 'AUTO_APPROVE KYC',
    fileName: 'sample_utility_bill_ananya.png',
    width: 860,
    height: 520,
    render: (ctx, w, h) => {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 2;
      ctx.strokeRect(10, 10, w - 20, h - 20);
      ctx.fillStyle = '#0F2942';
      ctx.fillRect(10, 10, w - 20, 74);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 22px sans-serif';
      ctx.fillText('BESCOM ELECTRICITY SUPPLY COMPANY — UTILITY BILL', 32, 54);

      ctx.fillStyle = '#0F172A';
      ctx.font = '600 16px sans-serif';
      ctx.fillText('Consumer Name: Ananya Deshmukh', 36, 130);
      ctx.font = '500 15px monospace';
      ctx.fillText('Consumer No: BLR-88429104', 36, 165);
      ctx.fillText('Bill Date: 2026-11-12', 36, 200);
      ctx.fillText('Due Date: 2026-11-28', 36, 232);
      ctx.font = '500 15px sans-serif';
      ctx.fillText('Service Address: 18 12th Main Road, HAL 2nd Stage, Indiranagar, Bengaluru, Karnataka 560038', 36, 282);

      ctx.fillStyle = '#F8FAFC';
      ctx.fillRect(36, 326, w - 72, 94);
      ctx.strokeStyle = '#CBD5E1';
      ctx.strokeRect(36, 326, w - 72, 94);
      ctx.fillStyle = '#0F172A';
      ctx.font = '600 16px monospace';
      ctx.fillText('Units Consumed: 284 kWh', 56, 362);
      ctx.font = '700 20px monospace';
      ctx.fillText('Total Bill Amount Payable: INR 2,480.00', 56, 400);
    },
  },
  {
    id: 'tax_invoice',
    title: 'Commercial GST Tax Invoice',
    subtitle: 'Subtotal + 18% GST Reconciliation',
    expectedOutcome: 'AUTO_APPROVE INVOICE',
    fileName: 'sample_gst_invoice.png',
    width: 860,
    height: 540,
    render: (ctx, w, h) => {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 2;
      ctx.strokeRect(10, 10, w - 20, h - 20);
      ctx.fillStyle = '#1E293B';
      ctx.fillRect(10, 10, w - 20, 70);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 22px sans-serif';
      ctx.fillText('TAX INVOICE — APEX CLOUD SYSTEMS PVT LTD', 32, 52);

      ctx.fillStyle = '#0F172A';
      ctx.font = '600 15px monospace';
      ctx.fillText('Invoice No: INV-2026-8841', 36, 122);
      ctx.fillText('Invoice Date: 2026-11-18   |   Due Date: 2026-12-18', 36, 150);
      ctx.fillText('Vendor GSTIN: 27AABCA4412K1Z5', 36, 178);
      ctx.font = '600 15px sans-serif';
      ctx.fillText('Billed To: Rajeshwar Kulkarni (Account 101948728483)', 36, 214);

      ctx.fillStyle = '#F1F5F9';
      ctx.fillRect(36, 246, w - 72, 34);
      ctx.fillStyle = '#334155';
      ctx.font = '700 13px sans-serif';
      ctx.fillText('DESCRIPTION', 48, 268);
      ctx.fillText('AMOUNT (INR)', 680, 268);

      ctx.fillStyle = '#0F172A';
      ctx.font = '400 14px sans-serif';
      ctx.fillText('Enterprise Document OCR Cluster Subscription (Nov 2026)', 48, 308);
      ctx.font = '600 14px monospace';
      ctx.fillText('40,000.00', 680, 308);
      ctx.font = '400 14px sans-serif';
      ctx.fillText('Dedicated VPC Encryption Key Management Add-on', 48, 344);
      ctx.font = '600 14px monospace';
      ctx.fillText('10,000.00', 680, 344);

      ctx.strokeStyle = '#CBD5E1';
      ctx.beginPath();
      ctx.moveTo(36, 372);
      ctx.lineTo(w - 36, 372);
      ctx.stroke();

      ctx.font = '600 15px monospace';
      ctx.fillText('Subtotal:         INR 50,000.00', 510, 408);
      ctx.fillText('IGST (18%):       INR  9,000.00', 510, 438);
      ctx.font = '700 18px monospace';
      ctx.fillText('Grand Total:      INR 59,000.00', 510, 476);
    },
  },
];

export async function renderPresetToPngFile(preset: SamplePreset): Promise<File> {
  const canvas = document.createElement('canvas');
  canvas.width = preset.width;
  canvas.height = preset.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  preset.render(ctx, preset.width, preset.height);

  const blob: Blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed'))), 'image/png', 0.95);
  });
  return new File([blob], preset.fileName, { type: 'image/png' });
}
