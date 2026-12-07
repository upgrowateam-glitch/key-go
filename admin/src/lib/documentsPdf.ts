import { formatDate, formatINR, formatKm } from './format';
import { PdfBuilder } from './pdf';
import { companyStore } from '../services/settings';
import type { AgreementFine, Booking, Customer, InspectionRecord, Vehicle } from '../types';
import type { PaymentRecord } from '../services/finance';

const whenIst = (iso?: string) =>
  iso
    ? new Date(iso).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : '';

function companyLines() {
  const c = companyStore.get();
  return [
    c.legalName || c.name,
    c.address,
    [c.phone, c.email].filter(Boolean).join(' · '),
    c.gstin ? `GSTIN ${c.gstin}` : '',
  ].filter(Boolean) as string[];
}

/** Directly downloads a booking quotation or confirmation as `<id>.pdf`. */
export function downloadBookingPdf(b: Booking, car?: Vehicle, customer?: Customer) {
  const isQuote = b.status === 'Quoted' || b.status === 'Pending';
  const expired = isQuote && !!b.quoteValidUntil && Date.parse(b.quoteValidUntil) < Date.now();
  const rent = b.subtotal + (b.discount || 0);

  const pdf = new PdfBuilder('KeyGo Car Rentals');
  pdf.drawCompanyHeader({
    companyLines: companyLines(),
    title: isQuote ? 'Rental quotation' : 'Booking confirmation',
    docId: b.id,
    metaLines: [
      { text: `Date: ${formatDate(b.createdAt)}` },
      isQuote && b.quoteValidUntil
        ? {
            text: `${expired ? 'Expired' : 'Valid until'}: ${whenIst(b.quoteValidUntil)}`,
            color: expired ? '#B42318' : '#5B6560',
            bold: expired,
          }
        : { text: `Status: ${b.status}` },
    ],
  });

  pdf.drawBoxPair(
    {
      label: 'Customer',
      title: b.customerName,
      lines: [b.customerPhone, customer?.email ?? ''],
    },
    {
      label: 'Vehicle',
      title: car?.name ?? b.vehicleName,
      lines: [[b.vehicleNumber, car?.type ?? b.vehicleCategory, car ? `${car.seats} seats` : ''].filter(Boolean).join(' · ')],
    },
  );

  pdf.drawBoxPair(
    {
      label: 'Pickup',
      title: `${formatDate(b.pickupDate)} · ${b.pickupTime}`,
      lines: [b.pickupLocation],
    },
    {
      label: 'Return',
      title: `${formatDate(b.returnDate)} · ${b.returnTime}`,
      lines: [`${b.days} day${b.days === 1 ? '' : 's'} · ${b.term} rental · ${b.purpose}`],
    },
  );

  const summaryRows: { label: string; value: string; strong?: boolean }[] = [
    { label: `Rent (${formatINR(b.baseRatePerDay)}/day, ${b.days} day${b.days === 1 ? '' : 's'}, ${b.term.toLowerCase()})`, value: formatINR(rent) },
    ...(b.discount ? [{ label: 'Discount', value: `−${formatINR(b.discount)}` }] : []),
    { label: 'Subtotal', value: formatINR(b.subtotal) },
    { label: 'GST', value: formatINR(b.tax) },
    { label: 'Total payable', value: formatINR(b.totalAmount), strong: true },
    { label: 'Refundable security deposit', value: formatINR(b.depositAmount) },
  ];
  pdf.drawSummaryRows(summaryRows);

  pdf.drawNotes([
    `Booking classification: ${b.classification}`,
    isQuote
      ? 'This quotation holds the price until it expires. The car is reserved only once the booking is confirmed; dates and times are checked again at that point.'
      : `A pickup reminder is sent ${b.reminderScheduledFor ? `on ${formatDate(b.reminderScheduledFor)}` : 'two days before pickup'}. Please bring your driving licence and ID card.`,
    'Fuel, tolls, fines and damage are charged as per the rental agreement.',
  ]);

  return pdf.save(`${b.id}.pdf`);
}

/** Directly downloads a rental agreement (with signature & fines schedule) as a `.pdf`. */
export function downloadAgreementPdf(opts: {
  filename: string;
  agreementId?: string;
  booking: Booking;
  deposit: number;
  discount: number;
  fines: AgreementFine[];
  signer: string;
  signature: string;
  signedDate?: string;
  terms?: string[];
}) {
  const { booking: b } = opts;
  const pdf = new PdfBuilder('KeyGo Car Rentals · Agreement');
  pdf.drawCompanyHeader({
    companyLines: companyLines(),
    title: 'Vehicle Rental Agreement',
    docId: opts.agreementId ?? b.id,
    metaLines: [{ text: `Booking ${b.id} · ${formatDate(opts.signedDate ?? b.createdAt)}` }],
  });

  pdf.drawSectionTitle('Parties & vehicle');
  pdf.drawKeyValueList([
    { label: 'Customer', value: `${b.customerName} · ${b.customerPhone}` },
    { label: 'Vehicle', value: `${b.vehicleName} · ${b.vehicleNumber}` },
    { label: 'Rental period', value: `${formatDate(b.pickupDate, false)} ${b.pickupTime} → ${formatDate(b.returnDate, false)} ${b.returnTime}` },
    { label: 'Pickup location', value: b.pickupLocation },
    { label: 'Term / purpose', value: `${b.term} · ${b.purpose}` },
  ]);

  pdf.drawSectionTitle('Charges');
  pdf.drawKeyValueList([
    { label: 'Rental amount (incl. GST)', value: formatINR(b.totalAmount) },
    { label: 'Agreement discount', value: opts.discount ? `− ${formatINR(opts.discount)}` : '—' },
    { label: 'Security deposit', value: formatINR(opts.deposit) },
  ]);

  pdf.drawSectionTitle('Fines & penalties');
  if (opts.fines.length) {
    pdf.drawKeyValueList(opts.fines.map((f) => ({ label: f.label || 'Untitled fine', value: formatINR(f.amount) })));
  } else {
    pdf.drawNotes(['None']);
  }

  if (opts.terms?.length) {
    pdf.drawSectionTitle('Terms & conditions');
    pdf.drawNotes(opts.terms.map((t, i) => `${i + 1}. ${t}`));
  }

  pdf.drawSectionTitle('Signature');
  const sigCaption = `${opts.signer || '—'}${opts.signedDate ? ` · signed ${formatDate(opts.signedDate)}` : ''}`;
  pdf.drawSignature(opts.signature, sigCaption);

  return pdf.save(opts.filename);
}

/** Directly downloads any table/report (e.g. Booking Registry or Reports) as a `.pdf`. */
export function downloadTablePdf(opts: {
  filename: string;
  title: string;
  subtitle?: string;
  stats?: { label: string; value: string }[];
  headers: string[];
  rows: (string | number)[][];
  weights?: number[];
}) {
  const pdf = new PdfBuilder('KeyGo Admin Portal');
  pdf.drawCompanyHeader({
    companyLines: companyLines(),
    title: opts.title,
    metaLines: opts.subtitle ? [{ text: opts.subtitle }] : [],
  });
  if (opts.stats?.length) {
    pdf.drawSectionTitle('Summary');
    pdf.drawKeyValueList(opts.stats);
  }
  pdf.drawTable(opts.headers, opts.rows, opts.weights);
  return pdf.save(opts.filename);
}

/** Directly downloads a payment receipt as `<receiptNo>.pdf`. */
export function downloadPaymentReceiptPdf(p: PaymentRecord, booking?: Booking, customer?: Customer) {
  const pdf = new PdfBuilder('KeyGo Car Rentals');
  const receiptLabel = p.receiptNo ?? p.id;

  pdf.drawCompanyHeader({
    companyLines: companyLines(),
    title: 'Payment receipt',
    docId: receiptLabel,
    metaLines: [
      { text: `Date: ${formatDate(p.date)}` },
      { text: `Status: ${p.status}`, color: p.status === 'Received' ? '#0B3A2C' : '#B42318', bold: true },
    ],
  });

  pdf.drawBoxPair(
    {
      label: 'Received from',
      title: p.customerName,
      lines: [customer?.phone ?? booking?.customerPhone ?? '', customer?.email ?? ''].filter(Boolean),
    },
    {
      label: 'Booking',
      title: booking ? `${booking.id} · ${booking.vehicleName}` : p.bookingId,
      lines: booking ? [booking.vehicleNumber, `${formatDate(booking.pickupDate, false)} – ${formatDate(booking.returnDate, false)}`] : [],
    },
  );

  pdf.drawSummaryRows([
    { label: 'Receipt number', value: receiptLabel },
    { label: 'Transaction reference', value: p.txnRef },
    ...(p.orderId ? [{ label: 'Gateway order ID', value: p.orderId }] : []),
    { label: 'Gateway / Mode', value: p.gateway === 'Razorpay' ? `Razorpay (${p.mode === 'razorpay' ? 'Checkout' : 'Test mode'})` : 'Branch / Manual' },
    { label: 'Payment method', value: p.method },
    ...(p.stage ? [{ label: 'Payment stage', value: p.stage === 'deposit' ? 'Refundable security deposit' : 'Rental balance' }] : []),
    { label: 'Amount received', value: formatINR(p.amount), strong: true },
  ]);

  pdf.drawNotes([
    'This computer-generated receipt confirms the transaction recorded in KeyGo.',
    'Refundable security deposits are returned after vehicle return inspection less any applicable tolls, fuel or fines.',
  ]);

  return pdf.save(`${receiptLabel}.pdf`);
}

/** Directly downloads a Pickup or Return inspection report (with comparison if Return) as `<id>.pdf`. */
export function downloadInspectionPdf(opts: {
  inspection: InspectionRecord;
  booking?: Booking;
  vehicle?: Vehicle;
  pickupRecord?: InspectionRecord;
  checklist?: Record<string, boolean>;
  checklistItems?: readonly string[];
}) {
  const { inspection: r, booking: b, vehicle: v, pickupRecord, checklist, checklistItems } = opts;
  const pdf = new PdfBuilder('KeyGo Car Rentals');

  pdf.drawCompanyHeader({
    companyLines: companyLines(),
    title: `${r.type} inspection report`,
    docId: r.id,
    metaLines: [
      { text: `Date: ${r.date}` },
      { text: `Inspector: ${r.inspectorName}`, bold: true },
    ],
  });

  pdf.drawBoxPair(
    {
      label: 'Vehicle',
      title: v?.name ?? b?.vehicleName ?? r.vehicleNumber,
      lines: [r.vehicleNumber, v ? `${v.type} · ${v.transmission} · ${v.fuel}` : ''].filter(Boolean),
    },
    {
      label: 'Booking & customer',
      title: b ? `${b.id} · ${b.customerName}` : r.bookingId,
      lines: b ? [b.customerPhone, `${formatDate(b.pickupDate, false)} – ${formatDate(b.returnDate, false)}`] : [],
    },
  );

  pdf.drawSectionTitle('Vehicle readings');
  const readings: { label: string; value: string }[] = [
    { label: 'Odometer reading', value: formatKm(r.odometerKm) },
    { label: 'Fuel / charge level', value: `${r.fuelPercent}%` },
    { label: 'Photos captured', value: `${r.photosCaptured.length} (${r.photosCaptured.join(', ') || 'None'})` },
  ];
  if (r.type === 'Return' && pickupRecord) {
    readings.push(
      { label: 'Pickup odometer', value: formatKm(pickupRecord.odometerKm) },
      { label: 'Distance driven', value: formatKm(Math.max(0, r.odometerKm - pickupRecord.odometerKm)) },
      { label: 'Pickup fuel', value: `${pickupRecord.fuelPercent}%` },
      { label: 'Fuel change', value: r.fuelPercent >= pickupRecord.fuelPercent ? 'Matched or exceeded pickup' : `-${pickupRecord.fuelPercent - r.fuelPercent}% shortfall` },
    );
  }
  pdf.drawKeyValueList(readings);

  if (r.type === 'Return' && pickupRecord?.damageMarks.length) {
    pdf.drawSectionTitle('Pre-existing damage (at pickup)');
    pdf.drawTable(
      ['Panel', 'Type', 'Severity'],
      pickupRecord.damageMarks.map((m) => [m.zone, m.kind, m.severity]),
      [2, 1, 1],
    );
  }

  pdf.drawSectionTitle(r.type === 'Return' ? 'New damage recorded at return' : 'Existing damage recorded');
  if (r.damageMarks.length) {
    pdf.drawTable(
      ['Panel', 'Type', 'Severity', 'Est. cost'],
      r.damageMarks.map((m) => [m.zone, m.kind, m.severity, formatINR(m.estimatedCost)]),
      [2, 1, 1, 1],
    );
  } else {
    pdf.drawNotes(['No scratches, dents or damage recorded.']);
  }

  if (r.type === 'Return') {
    const fuelCharge = r.fuelShortfallCharge ?? 0;
    const totalInsp = r.estimatedDamageCost + fuelCharge;
    pdf.drawSummaryRows([
      { label: 'Estimated damage repair cost', value: formatINR(r.estimatedDamageCost) },
      ...(fuelCharge > 0 ? [{ label: 'Suggested fuel shortfall charge', value: formatINR(fuelCharge) }] : []),
      { label: 'Total inspection charges', value: formatINR(totalInsp), strong: true },
    ]);
  }

  if (checklist && checklistItems?.length) {
    pdf.drawSectionTitle('Condition checklist');
    pdf.drawKeyValueList(checklistItems.map((item) => ({ label: item, value: checklist[item] ? 'OK' : 'Issue' })));
  }

  if (r.notes) {
    pdf.drawNotes([`Inspector notes: ${r.notes}`]);
  }

  return pdf.save(`${r.id}-${r.type.toLowerCase()}.pdf`);
}
