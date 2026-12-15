import type { ChargeRow, InvoiceRow, PaymentRow } from '@/db/types';
import { HOSPITAL } from '@/lib/branding';
import { formatMoney } from './write';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

interface PrintFacility {
  name?: string | null;
  address?: string | null;
  phone?: string | null;
}

function facilityHeader(facility?: PrintFacility): string {
  const name = facility?.name?.trim() || HOSPITAL.name;
  const contact = [facility?.address?.trim(), facility?.phone?.trim()].filter(Boolean).join(' · ');
  return `<h1>${escapeHtml(name)}</h1>
    <div class="muted">${escapeHtml(HOSPITAL.tagline)}${contact ? ` · ${escapeHtml(contact)}` : ''}</div>`;
}

function openDocument(title: string, header: string, body: string): void {
  const popup = window.open('', '_blank', 'width=480,height=720');
  if (!popup) return;
  popup.document.write(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: ui-sans-serif, system-ui, sans-serif; color: #111827; margin: 0; padding: 24px; font-size: 13px; }
  h1 { margin: 0; font-size: 18px; }
  .muted { color: #6b7280; }
  .header { border-bottom: 2px solid #111827; padding-bottom: 10px; margin-bottom: 14px; }
  .row { display: flex; justify-content: space-between; gap: 12px; margin: 4px 0; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0; }
  th, td { text-align: left; padding: 5px 0; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
  th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: #6b7280; }
  .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .total { font-size: 16px; font-weight: 700; }
  .footer { margin-top: 24px; padding-top: 10px; border-top: 1px dashed #9ca3af; font-size: 11px; color: #6b7280; }
  @media print { body { padding: 12px; } }
</style>
</head>
<body>
  <div class="header">
    ${header}
  </div>
  ${body}
  <div class="footer">${escapeHtml(HOSPITAL.systemName)} · printed ${escapeHtml(new Date().toLocaleString())}</div>
  <script>window.addEventListener('load', () => { window.focus(); window.print(); });</script>
</body>
</html>`);
  popup.document.close();
}

export function printInvoiceDocument(input: {
  invoice: InvoiceRow;
  patientName: string;
  charges: ChargeRow[];
  paidMinor: number;
  balanceMinor: number;
  facility?: PrintFacility;
}): void {
  const rows = input.charges
    .map(
      (charge) => `<tr>
        <td>${escapeHtml(charge.description)}${charge.status === 'void' ? ' <span class="muted">(void)</span>' : ''}</td>
        <td class="num">${charge.quantity}</td>
        <td class="num">${escapeHtml(formatMoney(charge.unitPriceMinor))}</td>
        <td class="num">${escapeHtml(formatMoney(charge.amountMinor))}</td>
      </tr>`,
    )
    .join('');

  openDocument(
    `Invoice ${input.invoice.invoiceNumber}`,
    facilityHeader(input.facility),
    `<div class="row"><strong>INVOICE</strong><span>${escapeHtml(input.invoice.invoiceNumber)}</span></div>
     <div class="row"><span>Patient</span><span>${escapeHtml(input.patientName)}</span></div>
     <div class="row"><span>Issued</span><span>${escapeHtml(new Date(input.invoice.issuedAt).toLocaleString())}</span></div>
     <div class="row"><span>Status</span><span>${escapeHtml(input.invoice.status)}</span></div>
     ${input.invoice.voidedAt ? `<div class="row"><span>Voided</span><span>${escapeHtml(new Date(input.invoice.voidedAt).toLocaleString())} — ${escapeHtml(input.invoice.voidReason ?? '')}</span></div>` : ''}
     <table>
       <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Unit</th><th class="num">Amount</th></tr></thead>
       <tbody>${rows}</tbody>
     </table>
     <div class="row"><span>Total</span><span class="num">${escapeHtml(formatMoney(input.invoice.totalMinor))}</span></div>
     <div class="row"><span>Paid</span><span class="num">${escapeHtml(formatMoney(input.paidMinor))}</span></div>
     <div class="row total"><span>Balance</span><span class="num">${escapeHtml(formatMoney(input.balanceMinor))}</span></div>`,
  );
}

export function printReceiptDocument(input: {
  payment: PaymentRow;
  patientName: string;
  applied: Array<{ description: string; amountMinor: number }>;
  facility?: PrintFacility;
}): void {
  const rows = input.applied
    .map(
      (line) =>
        `<tr><td>${escapeHtml(line.description)}</td><td class="num">${escapeHtml(formatMoney(line.amountMinor))}</td></tr>`,
    )
    .join('');

  openDocument(
    `Receipt ${input.payment.receiptNumber}`,
    facilityHeader(input.facility),
    `<div class="row"><strong>PAYMENT RECEIPT</strong><span>${escapeHtml(input.payment.receiptNumber)}</span></div>
     <div class="row"><span>Patient</span><span>${escapeHtml(input.patientName)}</span></div>
     <div class="row"><span>Paid</span><span>${escapeHtml(new Date(input.payment.paidAt).toLocaleString())}</span></div>
     <div class="row"><span>Method</span><span>${escapeHtml(input.payment.paymentMethod.replaceAll('_', ' '))}</span></div>
     ${input.payment.reversalOfPaymentId ? `<div class="row"><span>Reversal of</span><span>${escapeHtml(input.payment.reversalOfPaymentId)}</span></div>` : ''}
     ${rows ? `<table><thead><tr><th>Applied to</th><th class="num">Amount</th></tr></thead><tbody>${rows}</tbody></table>` : ''}
     <div class="row total"><span>Amount received</span><span class="num">${escapeHtml(formatMoney(input.payment.amountMinor))}</span></div>
     ${input.payment.reversalReason || input.payment.notes ? `<p class="muted">${escapeHtml(input.payment.reversalReason ?? input.payment.notes ?? '')}</p>` : ''}`,
  );
}
