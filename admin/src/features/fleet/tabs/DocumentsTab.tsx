import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { CheckCircle2, Eye, FileText, FileBadge, Pencil, Plus, ShieldCheck, Trash2, XCircle } from 'lucide-react-native';
import { Badge, Button, Card, ConfirmDialog, Field, FormSheet, Grid, KeyValueGrid } from '../../../components/kit';
import { useApp } from '../../../context/AppContext';
import { useResponsive } from '../../../hooks/useResponsive';
import { deleteFile, openFile, uploadFile } from '../../../lib/api';
import { DOCUMENT_ACCEPT, documentFileProblem, formatBytes, pickFile } from '../../../lib/filePicker';
import { formatDate } from '../../../lib/format';
import {
  addDocumentFile,
  DOC_SHORT,
  documentsOf,
  FleetExtras,
  removeDocumentFile,
  saveVehicleDocument,
  type DocKind,
  type StoredFile,
  type VehicleDocument,
} from '../../../services/fleet';
import { useThemeColors, useThemedStyles } from '../../../theme';
import { Vehicle, VerificationStatus } from '../../../types';
import { makeStyles } from '../detailStyles';
import { expiryFlag, ISO_DATE } from '../shared';
import { ExpiryMeter } from '../ui';

const ICONS: Record<DocKind, (c: string) => React.ReactNode> = {
  rc: (c) => <FileBadge size={18} color={c} />,
  insurance: (c) => <ShieldCheck size={18} color={c} />,
  puc: (c) => <FileText size={18} color={c} />,
};
const STATUS_TONE = { Verified: 'success', Pending: 'warning', Rejected: 'danger', 'Not uploaded': 'neutral' } as const;
const blank = (s: string | undefined) => (!s || s === 'Not recorded' ? '' : s);

/** The car's three papers (RC, Insurance, PUC), each with one or more files, like the old RentDocs site. */
export function DocumentsTab({ v, extras, onChanged }: { v: Vehicle; extras: FleetExtras; onChanged: () => void }) {
  const { today, showToast } = useApp();
  const { cols } = useResponsive();
  const [review, setReview] = useState<{ doc: VehicleDocument; status: VerificationStatus } | null>(null);
  const [editing, setEditing] = useState<VehicleDocument | null>(null);
  const [removing, setRemoving] = useState<{ doc: VehicleDocument; file: StoredFile } | null>(null);
  const [busy, setBusy] = useState<DocKind | null>(null);
  const isSold = v.status === 'Sold';
  const docs = documentsOf(extras, v.id);

  /** For insurance and PUC the number and expiry are kept on the vehicle (they drive the expiry alerts). */
  const facts = (doc: VehicleDocument) => {
    if (doc.kind === 'insurance') return { expiry: blank(v.insuranceExpiry), items: [{ label: 'Provider', value: blank(v.insuranceProvider) || '—' }, { label: 'Policy no.', value: blank(v.insurancePolicyNo) || '—' }] };
    if (doc.kind === 'puc') return { expiry: blank(v.pucExpiry), items: [{ label: 'Certificate no.', value: blank(v.pucCertificateNo) || '—' }] };
    return { expiry: doc.expiry ?? '', items: [{ label: 'RC number', value: blank(doc.reference) || '—' }] };
  };

  const upload = async (doc: VehicleDocument) => {
    const file = await pickFile(DOCUMENT_ACCEPT);
    if (!file) return;
    const problem = documentFileProblem(file);
    if (problem) return showToast(problem);
    setBusy(doc.kind);
    try {
      const stored = await uploadFile(file);
      addDocumentFile(v.id, doc.kind, { key: stored.id, name: stored.name, type: stored.type, size: stored.size }, today);
      onChanged();
      showToast(`${DOC_SHORT[doc.kind]} file added · pending verification`);
    } catch (e) {
      showToast(`The file could not be uploaded: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const view = async (file: StoredFile) => {
    try {
      if (!(await openFile(file.key))) showToast('The stored file was not found on the server. Upload it again.');
    } catch {
      showToast('The stored file could not be opened');
    }
  };

  const confirmRemove = async () => {
    const r = removing;
    setRemoving(null);
    if (!r) return;
    setBusy(r.doc.kind);
    try {
      await deleteFile(r.file.key);
      removeDocumentFile(v.id, r.doc.kind, r.file.key);
      onChanged();
      showToast(`${DOC_SHORT[r.doc.kind]} file removed`);
    } catch {
      showToast('The file could not be removed');
    } finally {
      setBusy(null);
    }
  };

  return (
    <View>
      <Grid cols={cols(1, 1, 3)}>
        {docs.map((doc) => {
          const f = facts(doc);
          return (
            <DocCard
              key={doc.kind}
              doc={doc}
              icon={ICONS[doc.kind]}
              items={[...f.items, { label: doc.kind === 'rc' ? 'Valid till' : 'Expiry', value: f.expiry ? formatDate(f.expiry) : '—' }]}
              expiry={f.expiry}
              today={today}
              isSold={isSold}
              busy={busy === doc.kind}
              onView={view}
              onUpload={() => upload(doc)}
              onRemove={(file) => setRemoving({ doc, file })}
              onEdit={() => setEditing(doc)}
              onReview={(status) => setReview({ doc, status })}
            />
          );
        })}
      </Grid>

      {editing ? (
        <DetailsSheet
          v={v}
          doc={editing}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            onChanged();
            showToast(message);
          }}
        />
      ) : null}
      <ConfirmDialog
        visible={review !== null}
        title={review?.status === 'Verified' ? 'Verify this document?' : 'Reject this document?'}
        message={review ? `${review.doc.name} will be marked as ${review.status.toLowerCase()}.${review.status === 'Rejected' ? ' Its files are no longer shown on the QR document page.' : ''}` : undefined}
        confirmLabel={review?.status === 'Verified' ? 'Verify' : 'Reject'}
        danger={review?.status === 'Rejected'}
        onConfirm={() => {
          if (review) {
            saveVehicleDocument(v.id, review.doc.kind, { status: review.status });
            onChanged();
            showToast(`${DOC_SHORT[review.doc.kind]} ${review.status.toLowerCase()}`);
          }
          setReview(null);
        }}
        onCancel={() => setReview(null)}
      />
      <ConfirmDialog
        visible={removing !== null}
        title="Remove this file?"
        message={removing ? `${removing.file.name} will be deleted from ${removing.doc.name}.` : undefined}
        confirmLabel="Remove"
        danger
        onConfirm={confirmRemove}
        onCancel={() => setRemoving(null)}
      />
    </View>
  );
}

function DocCard({
  doc,
  icon,
  items,
  expiry,
  today,
  isSold,
  busy,
  onView,
  onUpload,
  onRemove,
  onEdit,
  onReview,
}: {
  doc: VehicleDocument;
  icon: (c: string) => React.ReactNode;
  items: { label: string; value: string }[];
  expiry: string;
  today: string;
  isSold: boolean;
  busy: boolean;
  onView: (f: StoredFile) => void;
  onUpload: () => void;
  onRemove: (f: StoredFile) => void;
  onEdit: () => void;
  onReview: (status: VerificationStatus) => void;
}) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const flag = expiry && !isSold ? expiryFlag(expiry, today) : null;
  const n = doc.files.length;
  // flex: 1 fills the grid cell, so the three cards are as tall as the tallest one
  return (
    <Card style={{ flex: 1 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 }}>
        <View style={styles.iconBox}>{icon(colors.primaryText)}</View>
        <Text style={[styles.cardTitle, { marginBottom: 0, flex: 1 }]}>{doc.name}</Text>
        <Badge label={doc.status} tone={STATUS_TONE[doc.status]} />
      </View>
      <KeyValueGrid items={items} cols={2} />
      {expiry && !isSold ? (
        <View style={{ marginBottom: 10, gap: 6 }}>
          {flag ? <Badge label={flag.label} tone={flag.tone} /> : null}
          <ExpiryMeter expiry={expiry} today={today} />
        </View>
      ) : null}

      <Text style={[{ color: colors.muted, fontSize: 12 }, { marginBottom: 6 }]}>
        {n ? `${n} file${n > 1 ? 's' : ''}${doc.uploadedAt ? ` · last added ${formatDate(doc.uploadedAt)}` : ''}` : 'No file uploaded yet'}
      </Text>
      <View style={{ gap: 6, marginBottom: 12 }}>
        {doc.files.map((f, i) => (
          <View key={f.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: colors.line, borderRadius: 10, paddingVertical: 8, paddingHorizontal: 10 }}>
            <Pressable accessibilityRole="button" accessibilityLabel={`View ${f.name}`} onPress={() => onView(f)} style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ color: colors.txt, fontWeight: '600', fontSize: 13 }} numberOfLines={1}>
                {n > 1 ? `Page ${i + 1} · ` : ''}
                {f.name}
              </Text>
              <Text style={{ color: colors.muted, fontSize: 12 }}>
                {f.type === 'application/pdf' ? 'PDF' : 'Photo'} · {formatBytes(f.size)}
              </Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={`View ${f.name}`} onPress={() => onView(f)} hitSlop={6}>
              <Eye size={17} color={colors.primaryText} />
            </Pressable>
            {!isSold ? (
              <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${f.name}`} onPress={() => onRemove(f)} hitSlop={6} disabled={busy}>
                <Trash2 size={17} color={colors.danger} />
              </Pressable>
            ) : null}
          </View>
        ))}
      </View>

      {!isSold ? (
        // marginTop auto keeps the buttons at the bottom of every card, in line across the row
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 'auto' }}>
          <Button label={n ? 'Add page' : 'Upload'} size="sm" variant={n ? 'outline' : 'primary'} disabled={busy} icon={(c) => <Plus size={14} color={c} />} onPress={onUpload} />
          <Button label={doc.kind === 'rc' ? 'Edit details' : 'Edit / renew'} size="sm" variant="ghost" icon={(c) => <Pencil size={14} color={c} />} onPress={onEdit} />
          {n && doc.status !== 'Verified' ? <Button label="Verify" size="sm" variant="ghost" icon={(c) => <CheckCircle2 size={14} color={c} />} onPress={() => onReview('Verified')} /> : null}
          {n && doc.status !== 'Rejected' ? <Button label="Reject" size="sm" variant="ghost" icon={(c) => <XCircle size={14} color={c} />} onPress={() => onReview('Rejected')} /> : null}
        </View>
      ) : null}
    </Card>
  );
}

/** RC: number and valid-till date. Insurance and PUC: number and expiry, saved on the vehicle (renewals included). */
function DetailsSheet({ v, doc, onClose, onSaved }: { v: Vehicle; doc: VehicleDocument; onClose: () => void; onSaved: (message: string) => void }) {
  const { updateVehicle } = useApp();
  const kind = doc.kind;
  const [provider, setProvider] = useState(blank(v.insuranceProvider));
  const [reference, setReference] = useState(kind === 'insurance' ? blank(v.insurancePolicyNo) : kind === 'puc' ? blank(v.pucCertificateNo) : blank(doc.reference));
  const [expiry, setExpiry] = useState(kind === 'insurance' ? blank(v.insuranceExpiry) : kind === 'puc' ? blank(v.pucExpiry) : doc.expiry ?? '');
  const [error, setError] = useState<string>();

  const submit = () => {
    const e = expiry.trim();
    if (e && !ISO_DATE.test(e)) return setError('Use YYYY-MM-DD, or leave empty');
    const ref = reference.trim();
    if (kind === 'rc') saveVehicleDocument(v.id, 'rc', { reference: ref || 'Not recorded', expiry: e || undefined });
    else if (kind === 'insurance') updateVehicle(v.id, { insuranceProvider: provider.trim() || 'Not recorded', insurancePolicyNo: ref || 'Not recorded', insuranceExpiry: e || 'Not recorded' });
    else updateVehicle(v.id, { pucCertificateNo: ref || 'Not recorded', pucExpiry: e || 'Not recorded' });
    onSaved(`${DOC_SHORT[kind]} details saved`);
    onClose();
  };

  return (
    <FormSheet
      visible
      title={`${DOC_SHORT[kind]} details`}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <Button label="Cancel" variant="outline" onPress={onClose} />
          <Button label="Save" onPress={submit} />
        </>
      }>
      {kind === 'insurance' ? <Field label="Insurance company" value={provider} onChangeText={setProvider} /> : null}
      <Field label={kind === 'insurance' ? 'Policy no.' : kind === 'puc' ? 'Certificate no.' : 'RC number'} value={reference} onChangeText={setReference} />
      <Field
        label={kind === 'rc' ? 'Valid till' : 'Expiry date'}
        value={expiry}
        onChangeText={(t) => {
          setExpiry(t);
          setError(undefined);
        }}
        placeholder="YYYY-MM-DD"
        error={error}
        hint={kind === 'rc' ? undefined : 'When you renew, enter the new expiry date and add the new file with Add page.'}
      />
    </FormSheet>
  );
}
