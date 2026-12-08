import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import Svg, { Path } from 'react-native-svg';
import { Download, FileText } from 'lucide-react-native';
import { useApp } from '../../../context/AppContext';
import { api } from '../../../lib/api';
import { boxShadow, useThemedStyles, type ThemeColors } from '../../../theme';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Field,
  FormScope,
  FormSheet,
  PageHeader,
  Screen,
  Section,
  SignaturePad,
  SplitView,
  StatusBadge,
} from '../../../components/kit';
import { AgreementFine, Booking } from '../../../types';
import { formatDate, formatINR } from '../../../lib/format';

type Clause = { id: string; title: string; body: string };

export default function AgreementScreen() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const bookingId = decodeURIComponent(id ?? '');
  const { bookings, agreements, signAgreement, openPdf, currentCustomerId, standardFines } = useApp();
  const booking = bookings.find((b) => b.id === bookingId && b.customerId === currentCustomerId);
  const existing = agreements.find((a) => a.bookingId === bookingId);

  const [signer, setSigner] = useState(booking?.customerName ?? '');
  const [signature, setSignature] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [depositAccepted, setDepositAccepted] = useState(false);
  const [preview, setPreview] = useState(false);
  const [signing, setSigning] = useState(false);
  // The terms and fines in force, from KeyGo (the same ones staff use); a signed agreement shows the ones it was signed with
  const [current, setCurrent] = useState<{ terms: Clause[]; fines: AgreementFine[] } | null>(null);
  useEffect(() => {
    let live = true;
    api<{ terms: { clauses: Clause[] }; fines: AgreementFine[] }>('/me/agreement-terms')
      .then((r) => live && setCurrent({ terms: r.terms.clauses, fines: r.fines }))
      .catch(() => live && setCurrent({ terms: [], fines: [] }));
    return () => {
      live = false;
    };
  }, []);

  if (!booking) {
    return (
      <Screen>
        <PageHeader title="Agreement" back />
        <EmptyState title="Booking not found" message={`No booking with id ${bookingId}.`} />
      </Screen>
    );
  }

  const fines = existing?.fines ?? current?.fines ?? standardFines;
  const terms: Clause[] = existing?.terms?.clauses ?? current?.terms ?? [];
  const canSign = !existing && !signing && terms.length > 0 && signature.length > 10 && accepted && depositAccepted && signer.trim().length > 1;

  const doc = existing
    ? {
        deposit: existing.securityDeposit,
        discount: existing.discount,
        fines: existing.fines,
        signer: existing.signaturePreview.replace(' (Digitally Signed)', ''),
        signature: existing.signaturePath ?? '',
        signedDate: existing.signedDate,
      }
    : { deposit: booking.depositAmount, discount: booking.discount, fines, signer, signature, signedDate: undefined as string | undefined };

  const onSign = async () => {
    if (!canSign) return;
    setSigning(true);
    const signed = await signAgreement(booking.id, { signaturePath: signature, signedBy: signer.trim() });
    setSigning(false);
    // Refused (e.g. KeyGo still has to verify the licence): stay here, the reason is shown
    if (signed) router.replace(`/rental/${encodeURIComponent(booking.id)}` as any);
  };

  // The signed agreement as KeyGo's PDF (signature, exact terms, signing record); opens on the phone
  const downloadPdf = () => {
    if (existing) void openPdf('agreement', existing.id);
  };

  const pdfActions = (
    <>
      <Button label="Preview PDF" variant="outline" icon={(c) => <FileText size={15} color={c} />} onPress={() => setPreview(true)} />
      {existing ? <Button label="Download PDF" variant="outline" icon={(c) => <Download size={15} color={c} />} onPress={downloadPdf} /> : null}
    </>
  );

  return (
    <Screen>
      <PageHeader
        eyebrow="Rental agreement"
        title={existing ? existing.id : `New agreement · ${booking.id}`}
        subtitle={`${booking.customerName} · ${booking.vehicleName} (${booking.vehicleNumber})`}
        back
        actions={
          <>
            {existing ? <StatusBadge status={existing.status} /> : <Badge label="Draft" tone="info" />}
            {pdfActions}
          </>
        }
      />

      <SplitView
        sideWidth={520}
        main={
          existing ? (
            <Section title="Signed agreement" style={{ marginTop: 16 }}>
              <Card>
                <Text style={styles.body}>
                  Signed by {doc.signer} on {formatDate(existing.signedDate)}. The agreement is {existing.status.toLowerCase()} and can no longer be edited.
                </Text>
                <Text style={styles.hint}>Your signature is saved with the date, time and device, and the agreement can no longer be changed.</Text>
                <Button label="Back to rental" variant="ghost" onPress={() => router.replace(`/rental/${encodeURIComponent(booking.id)}` as any)} />
              </Card>
            </Section>
          ) : (
            <View>
              <Section title="Charges" subtitle="Set by KeyGo for this booking" style={{ marginTop: 16 }}>
                <Card>
                  <Text style={styles.term}>Refundable security deposit: {formatINR(booking.depositAmount)}</Text>
                  {booking.discount ? <Text style={styles.term}>Discount applied: {formatINR(booking.discount)}</Text> : null}
                  <Text style={styles.subhead}>Fines & penalties</Text>
                  {fines.map((f) => (
                    <Text key={f.id} style={styles.term}>
                      {f.label}: {formatINR(f.amount)}
                    </Text>
                  ))}
                </Card>
              </Section>

              <Section title="Terms & conditions">
                <Card>
                  {terms.length === 0 ? <Text style={styles.hint}>Loading the terms…</Text> : null}
                  {terms.map((t, i) => (
                    <Text key={t.id || i} style={styles.term}>
                      {i + 1}. {t.title ? `${t.title}: ` : ''}
                      {t.body}
                    </Text>
                  ))}
                  <View style={{ marginTop: 8 }}>
                    <Checkbox label="I have read and accept the terms & conditions." checked={accepted} onChange={setAccepted} />
                    <Checkbox label={`I accept the ${formatINR(booking.depositAmount)} security deposit and listed fines.`} checked={depositAccepted} onChange={setDepositAccepted} />
                  </View>
                </Card>
              </Section>

              <Section title="Signature">
                <FormScope onSubmit={onSign} disabled={!canSign}>
                <Card>
                  <Field label="Signer full name" value={signer} onChangeText={setSigner} required />
                  <SignaturePad value={signature} onChange={setSignature} signerName={signer} />
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 14 }}>
                    <Button label={signing ? 'Signing…' : 'Sign & activate agreement'} disabled={!canSign} onPress={onSign} />
                  </View>
                  {!canSign ? <Text style={styles.hint}>Accept both checkboxes, enter the signer name and draw a signature to continue.</Text> : null}
                </Card>
                </FormScope>
              </Section>
            </View>
          )
        }
        side={
          <Section title="Agreement preview" style={{ marginTop: 16 }}>
            <AgreementDocument booking={booking} doc={doc} printable={!preview} />
          </Section>
        }
      />

      <FormSheet visible={preview} title="Agreement preview" onClose={() => setPreview(false)} onSubmit={() => setPreview(false)} footer={existing ? <Button label="Download PDF" onPress={downloadPdf} /> : <Button label="Close" onPress={() => setPreview(false)} />}>
        <AgreementDocument booking={booking} doc={doc} printable />
      </FormSheet>
    </Screen>
  );
}

interface DocData {
  deposit: number;
  discount: number;
  fines: AgreementFine[];
  signer: string;
  signature: string;
  signedDate?: string;
}

/** Paper-style contract preview (fixed paper ink colours so dark mode still prints cleanly). */
function AgreementDocument({ booking, doc, printable }: { booking: Booking; doc: DocData; printable?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View nativeID={printable ? 'keygo-print-doc' : undefined} style={styles.paper}>
      <View style={[styles.paperHead, { borderBottomColor: '#0B3A2C' }]}>
        <Text style={[styles.paperBrand, { color: '#0B3A2C' }]}>KeyGo Car Rentals</Text>
        <Text style={styles.paperTitle}>Vehicle Rental Agreement</Text>
        <Text style={styles.docKey}>Booking {booking.id} · {formatDate(doc.signedDate ?? booking.createdAt)}</Text>
      </View>
      <Text style={styles.paperSection}>Parties & vehicle</Text>
      <DocRow k="Customer" v={`${booking.customerName} · ${booking.customerPhone}`} />
      <DocRow k="Vehicle" v={`${booking.vehicleName} · ${booking.vehicleNumber}`} />
      <DocRow k="Rental period" v={`${formatDate(booking.pickupDate, false)} ${booking.pickupTime} → ${formatDate(booking.returnDate, false)} ${booking.returnTime}`} />
      <DocRow k="Pickup location" v={booking.pickupLocation} />
      <DocRow k="Term / purpose" v={`${booking.term} · ${booking.purpose}`} />
      <Text style={styles.paperSection}>Charges</Text>
      <DocRow k="Rental amount (incl. GST)" v={formatINR(booking.totalAmount)} />
      <DocRow k="Agreement discount" v={doc.discount ? `− ${formatINR(doc.discount)}` : '—'} />
      <DocRow k="Security deposit" v={formatINR(doc.deposit)} />
      <Text style={styles.paperSection}>Fines & penalties</Text>
      {doc.fines.length ? doc.fines.map((f) => <DocRow key={f.id} k={f.label || 'Untitled fine'} v={formatINR(f.amount)} />) : <Text style={styles.docKey}>None</Text>}
      <Text style={styles.paperSection}>Signature</Text>
      <View style={styles.sigBox}>
        {doc.signature ? (
          <Svg width="100%" height={70} viewBox="0 0 520 160" preserveAspectRatio="xMinYMid meet">
            <Path d={doc.signature} stroke="#1F2421" strokeWidth={3} fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </Svg>
        ) : (
          <Text style={[styles.docKey, { paddingVertical: 24, textAlign: 'center' }]}>{doc.signedDate ? `${doc.signer} (digitally signed)` : 'Awaiting signature'}</Text>
        )}
      </View>
      <Text style={styles.docKey}>{doc.signer || '—'}{doc.signedDate ? ` · signed ${formatDate(doc.signedDate)}` : ''}</Text>
    </View>
  );
}

function DocRow({ k, v }: { k: string; v: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.docRow}>
      <Text style={styles.docKey}>{k}</Text>
      <Text style={styles.docVal}>{v}</Text>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    body: {
      color: colors.txt,
      fontSize: 14,
      lineHeight: 20,
    },
    subhead: {
      color: colors.txt,
      fontSize: 13,
      fontWeight: '800',
      marginTop: 4,
      marginBottom: 8,
    },
    fineRow: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      gap: 8,
    },
    removeBtn: {
      width: 40,
      height: 44,
      marginBottom: 8,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.dangerGlow,
    },
    term: {
      color: colors.txt,
      fontSize: 13,
      lineHeight: 19,
      marginBottom: 6,
    },
    hint: {
      color: colors.muted,
      fontSize: 12,
      marginTop: 8,
    },
    paper: {
      backgroundColor: '#FFFFFF',
      borderRadius: 6,
      borderWidth: 1,
      borderColor: '#E3E7E4',
      padding: 20,
      ...boxShadow(colors.shadow, { y: 4, blur: 12, opacity: 0.08 }),
      elevation: 2,
    },
    paperHead: {
      borderBottomWidth: 3,
      paddingBottom: 10,
      marginBottom: 6,
    },
    paperBrand: {
      fontSize: 12,
      fontWeight: '800',
      letterSpacing: 1,
      textTransform: 'uppercase',
    },
    paperTitle: {
      color: '#1F2421',
      fontSize: 18,
      fontWeight: '800',
      marginVertical: 2,
    },
    paperSection: {
      color: '#1F2421',
      fontSize: 11,
      fontWeight: '800',
      letterSpacing: 0.8,
      textTransform: 'uppercase',
      marginTop: 14,
      marginBottom: 4,
    },
    docRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: 12,
      paddingVertical: 3,
    },
    docKey: {
      color: '#5B6560',
      fontSize: 12,
      flexShrink: 1,
    },
    docVal: {
      color: '#1F2421',
      fontSize: 12,
      fontWeight: '600',
      textAlign: 'right',
      flexShrink: 1,
    },
    sigBox: {
      borderBottomWidth: 1,
      borderBottomColor: '#D0D7D2',
      marginBottom: 4,
    },
  });
