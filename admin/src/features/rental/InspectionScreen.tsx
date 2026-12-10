import { useLocalSearchParams, useRouter } from '@/shims/expo-router';
import { Download, Trash2 } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import {
    Badge,
    Button,
    Card,
    CarDamageDiagram,
    Checkbox,
    ChipGroup,
    Divider,
    EmptyState,
    Field,
    FormRow,
    FormScope,
    FormSheet,
    FuelLevelPicker,
    KeyValueGrid,
    PageHeader,
    PhotoCaptureGrid,
    ProgressBar,
    Screen,
    Section,
    SegmentedControl,
    SplitView,
    StoredPhotoThumb,
    Tone,
} from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { api, deleteFile, downloadFromServer, uploadFile } from '../../lib/api';
import { downloadInspectionPdf } from '../../lib/documentsPdf';
import { compressPhotoFile, PHOTO_ACCEPT, PHOTO_MAX_INPUT_BYTES, pickFile } from '../../lib/filePicker';
import { formatINR, formatKm } from '../../lib/format';
import { CHECKLIST_ITEMS, getChecklist, SUGGESTED_COST } from '../../services/inspections';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import { CarZone, DamageMark, InspectionRecord } from '../../types';
import { readSession } from '../../services/auth';

const PHOTO_SLOTS = ['Front', 'Rear', 'Left side', 'Right side', 'Fuel gauge', 'Interior', 'Odometer', 'Boot', 'Tyres'];
/** The fuel gauge photo is the evidence for the fuel level (fuel shortage charges). */
const REQUIRED_PHOTOS = ['Front', 'Rear', 'Left side', 'Right side', 'Fuel gauge'];
const KINDS = ['Scratch', 'Dent', 'Crack', 'Paint chip'] as const;
const SEVERITIES = ['Minor', 'Moderate', 'Major'] as const;
const severityTone = (s: DamageMark['severity']): Tone => (s === 'Major' ? 'danger' : s === 'Moderate' ? 'warning' : 'highlight');

/** Settings → Inspection rates (the server's defaults until the owner changes them). */
interface InspectionRates {
  fuelPer10Percent: number;
  damage: Record<DamageMark['severity'], number>;
}
const DEFAULT_RATES: InspectionRates = { fuelPer10Percent: 300, damage: SUGGESTED_COST };

/** Marks the return damage that was already recorded at pickup (one pickup mark covers one return mark of the same type on the same panel). */
export function flagExisting(marks: DamageMark[], pickupMarks: DamageMark[] | undefined): DamageMark[] {
  const earlier = (pickupMarks ?? []).map((m) => `${m.zone}|${m.kind}`);
  return marks.map((m) => {
    const at = earlier.indexOf(`${m.zone}|${m.kind}`);
    if (at < 0) return { ...m, existing: false };
    earlier.splice(at, 1);
    return { ...m, existing: true };
  });
}

export default function InspectionScreen() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const { cols } = useResponsive();
  const params = useLocalSearchParams<{ id: string; type?: string }>();
  const bookingId = decodeURIComponent(params.id ?? '');
  const type: InspectionRecord['type'] = params.type === 'Return' ? 'Return' : 'Pickup';
  const { bookings, vehicles, inspections, recordInspection, showToast } = useApp();

  const booking = bookings.find((b) => b.id === bookingId);
  const vehicle = vehicles.find((v) => v.id === booking?.vehicleId);
  const existing = inspections.find((i) => i.bookingId === bookingId && i.type === type);
  const pickupRecord = inspections.find((i) => i.bookingId === bookingId && i.type === 'Pickup');

  const [inspector, setInspector] = useState(() => readSession()?.name ?? '');
  const [odometer, setOdometer] = useState(String(vehicle?.odometerKm ?? ''));
  const [fuel, setFuel] = useState(vehicle?.fuelLevelPercent ?? 100);
  const [photos, setPhotos] = useState<string[]>([]);
  const [photoFileIds, setPhotoFileIds] = useState<Record<string, string>>({});
  const [busySlot, setBusySlot] = useState<string | null>(null);
  const [marks, setMarks] = useState<DamageMark[]>([]);
  const [fuelCharge, setFuelCharge] = useState('0');
  const [fuelChargeEdited, setFuelChargeEdited] = useState(false);
  const [notes, setNotes] = useState('');
  const [checklist, setChecklist] = useState<Record<string, boolean>>({});
  const [editingZone, setEditingZone] = useState<CarZone | null>(null);
  const [kind, setKind] = useState<DamageMark['kind']>('Scratch');
  const [severity, setSeverity] = useState<DamageMark['severity']>('Minor');
  const [cost, setCost] = useState(String(SUGGESTED_COST.Minor));
  const [triedSave, setTriedSave] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rates, setRates] = useState<InspectionRates>(DEFAULT_RATES);

  useEffect(() => {
    let live = true;
    api<InspectionRates>('/admin/inspection-rates')
      .then((r) => {
        if (live && r?.damage) setRates(r);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  if (!booking || !vehicle) {
    return (
      <Screen>
        <PageHeader title="Inspection" back />
        <EmptyState title="Booking not found" message={`No booking with id ${bookingId}.`} />
      </Screen>
    );
  }

  const odoNum = parseInt(odometer.replace(/[^0-9]/g, ''), 10) || 0;
  const startOdo = booking.startOdometerKm ?? pickupRecord?.odometerKm;
  const odoError =
    !odoNum ? 'Enter the odometer reading' : type === 'Return' && startOdo && odoNum < startOdo ? `Must be at least ${formatKm(startOdo)} (pickup reading)` : undefined;
  const missingPhotos = REQUIRED_PHOTOS.filter((p) => !photoFileIds[p]);
  // At return, damage already recorded at pickup is shown but not charged
  const flagged = type === 'Return' ? flagExisting(marks, pickupRecord?.damageMarks) : marks;
  const totalCost = flagged.filter((m) => !m.existing).reduce((s, m) => s + m.estimatedCost, 0);
  const fuelDrop = type === 'Return' && pickupRecord ? Math.max(0, pickupRecord.fuelPercent - fuel) : 0;
  const suggestedFuel = fuelDrop > 0 ? Math.round((fuelDrop / 10) * rates.fuelPer10Percent) : 0;
  const fuelChargeText = fuelChargeEdited ? fuelCharge : String(suggestedFuel);
  const fuelShortfallNum = Math.max(0, parseInt(fuelChargeText.replace(/[^0-9]/g, ''), 10) || 0);
  const needsAgreement = type === 'Pickup' && !booking.agreementId;
  const notReady =
    type === 'Pickup'
      ? booking.status !== 'Confirmed'
        ? 'Only a confirmed booking can be handed over.'
        : needsAgreement
          ? 'Sign the rental agreement before handing over the car.'
          : undefined
      : booking.status !== 'Active'
        ? 'The car has not been handed over yet.'
        : undefined;
  const canSave = !odoError && missingPhotos.length === 0 && inspector.trim().length > 1 && !notReady;

  const capturePhoto = async (slot: string) => {
    const picked = await pickFile(PHOTO_ACCEPT, 'environment');
    if (!picked) return;
    if (!picked.type.startsWith('image/')) {
      showToast('Select an image photo (JPG, PNG or WebP)');
      return;
    }
    if (picked.size > PHOTO_MAX_INPUT_BYTES) {
      showToast('Photo is larger than 40 MB');
      return;
    }
    setBusySlot(slot);
    try {
      const compressed = await compressPhotoFile(picked);
      const uploaded = await uploadFile(compressed);
      const previousId = photoFileIds[slot];
      setPhotoFileIds((prev) => ({ ...prev, [slot]: uploaded.id }));
      setPhotos((prev) => (prev.includes(slot) ? prev : [...prev, slot]));
      if (previousId) deleteFile(previousId).catch(() => undefined);
    } catch (e) {
      showToast(`Could not upload ${slot} photo: ${(e as Error).message}`);
    } finally {
      setBusySlot(null);
    }
  };

  const removePhoto = (slot: string) => {
    const id = photoFileIds[slot];
    setPhotoFileIds((prev) => {
      const next = { ...prev };
      delete next[slot];
      return next;
    });
    setPhotos((prev) => prev.filter((p) => p !== slot));
    if (id) deleteFile(id).catch(() => undefined);
  };

  const openZone = (zone: CarZone) => {
    setEditingZone(zone);
    setKind('Scratch');
    setSeverity('Minor');
    setCost(String(rates.damage.Minor));
  };

  const addMark = () => {
    if (!editingZone) return;
    setMarks((prev) => [
      ...prev,
      { id: `dm-${Date.now()}`, zone: editingZone, kind, severity, estimatedCost: parseInt(cost.replace(/[^0-9]/g, ''), 10) || 0 },
    ]);
    setEditingZone(null);
  };

  const save = async () => {
    setTriedSave(true);
    if (!canSave || saving || busySlot) return;
    setSaving(true);
    const saved = await recordInspection(booking.id, type, {
      inspectorName: inspector.trim(),
      fuelPercent: fuel,
      odometerKm: odoNum,
      damageMarks: marks.map(({ existing: _e, ...m }) => m),
      photoFileIds,
      checklist,
      // The server works out the suggested fuel charge from the same rate; a changed amount is sent as typed
      fuelShortfallCharge: type === 'Return' ? fuelShortfallNum : undefined,
      notes: notes.trim() || undefined,
    });
    setSaving(false);
    if (!saved) return;
    router.replace(`/bookings/${encodeURIComponent(booking.id)}` as any);
  };

  // ---------------- Read-only view of a saved inspection
  if (existing) {
    const savedChecklist = existing.checklist ?? getChecklist(existing.id);
    const pickupChecklist = pickupRecord ? (pickupRecord.checklist ?? getChecklist(pickupRecord.id)) : undefined;
    const newMarks = existing.damageMarks.filter((m) => !m.existing);
    const olderMarks = existing.damageMarks.filter((m) => m.existing);
    const checklistRegressions =
      type === 'Return' && savedChecklist && pickupChecklist
        ? CHECKLIST_ITEMS.filter((item) => pickupChecklist[item] && !savedChecklist[item])
        : [];
    const comparisonSlots =
      type === 'Return' && pickupRecord
        ? Array.from(new Set([...Object.keys(pickupRecord.photoFileIds ?? {}), ...Object.keys(existing.photoFileIds ?? {})]))
        : [];
    const savedFileEntries = PHOTO_SLOTS.filter((s) => existing.photoFileIds?.[s]);

    return (
      <Screen>
        <PageHeader
          eyebrow={`${type} inspection`}
          title={`${existing.id} · ${vehicle.name}`}
          subtitle={`${booking.id} · ${booking.customerName} · ${existing.date}`}
          back
          actions={
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
              <Badge label={`${type} · saved`} tone={type === 'Pickup' ? 'violet' : 'warning'} />
              <Button
                label="Download PDF"
                size="sm"
                icon={(c) => <Download size={14} color={c} />}
                onPress={() =>
                  existing.locked
                    ? downloadFromServer(`/admin/inspections/${encodeURIComponent(existing.id)}/pdf`, `${existing.id}.pdf`).catch((e) => showToast((e as Error).message))
                    : downloadInspectionPdf({
                        inspection: existing,
                        booking,
                        vehicle,
                        pickupRecord: type === 'Return' ? pickupRecord : undefined,
                        checklist: savedChecklist,
                        checklistItems: CHECKLIST_ITEMS,
                      })
                }
              />
            </View>
          }
        />

      <SplitView
          sideWidth={300}
          main={
            <View>
              <Section title="Readings" style={{ marginTop: 16 }}>
                <Card>
                  <KeyValueGrid
                    cols={cols(2, 4, 4)}
                    items={[
                      { label: 'Inspector', value: existing.inspectorName },
                      { label: 'Odometer', value: formatKm(existing.odometerKm) },
                      { label: 'Fuel level', value: `${existing.fuelPercent}%` },
                      { label: type === 'Return' ? 'New damage charge' : 'Pre-existing damage', value: type === 'Return' ? formatINR(existing.estimatedDamageCost) : `${existing.damageMarks.length} mark(s)` },
                    ]}
                  />
                  <ProgressBar value={existing.fuelPercent / 100} tone="primary" />
                  {type === 'Return' && existing.fuelShortfallCharge ? (
                    <Text style={[styles.muted, { marginTop: 10, fontWeight: '700' }]}>
                      Fuel charge proposed: {formatINR(existing.fuelShortfallCharge)} (confirmed by the Owner on the rental page)
                      {existing.suggestedFuelCharge !== undefined && existing.suggestedFuelCharge !== existing.fuelShortfallCharge ? ` (suggested ${formatINR(existing.suggestedFuelCharge)})` : ''}
                    </Text>
                  ) : null}
                  {existing.locked ? <Text style={[styles.muted, { marginTop: 8 }]}>Saved by {existing.recordedBy ?? existing.inspectorName} · locked, cannot be changed</Text> : null}
                </Card>
              </Section>

              {type === 'Return' && pickupRecord ? (
                <Section title="Pickup vs return comparison">
                  <Card style={{ gap: 10 }}>
                    <KeyValueGrid
                      cols={cols(2, 4, 4)}
                      items={[
                        { label: 'Pickup odometer', value: formatKm(pickupRecord.odometerKm) },
                        { label: 'Distance driven', value: formatKm(Math.max(0, existing.odometerKm - pickupRecord.odometerKm)) },
                        { label: 'Pickup fuel', value: `${pickupRecord.fuelPercent}%` },
                        {
                          label: 'Fuel change',
                          value: existing.fuelPercent >= pickupRecord.fuelPercent ? 'Matched pickup' : `−${pickupRecord.fuelPercent - existing.fuelPercent}%`,
                        },
                      ]}
                    />
                    {checklistRegressions.length > 0 ? (
                      <View style={{ gap: 4 }}>
                        <Text style={[styles.label, { marginBottom: 2 }]}>New checklist issues since pickup</Text>
                        {checklistRegressions.map((item) => (
                          <Text key={item} style={[styles.muted, { color: '#B42318' }]}>
                            • {item} (was OK at pickup)
                          </Text>
                        ))}
                      </View>
                    ) : null}
                    {comparisonSlots.length > 0 ? (
                      <View style={{ gap: 8 }}>
                        <Text style={[styles.label, { marginBottom: 2 }]}>Photo comparison (Pickup vs Return)</Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                          {comparisonSlots.map((slot) => (
                            <View key={slot} style={{ width: '48%', minWidth: 210, gap: 4 }}>
                              <Text style={styles.muted}>{slot}</Text>
                              <View style={{ flexDirection: 'row', gap: 6 }}>
                                <View style={{ flex: 1 }}>
                                  <StoredPhotoThumb fileId={pickupRecord.photoFileIds?.[slot]} label="Pickup" height={72} />
                                </View>
                                <View style={{ flex: 1 }}>
                                  <StoredPhotoThumb fileId={existing.photoFileIds?.[slot]} label="Return" height={72} />
                                </View>
                              </View>
                            </View>
                          ))}
                        </View>
                      </View>
                    ) : null}
                  </Card>
                </Section>
              ) : null}

              <Section title="Condition checklist">
                <Card>
                  {savedChecklist ? (
                    CHECKLIST_ITEMS.map((item) => (
                      <View key={item} style={styles.checkRow}>
                        <Text style={[styles.muted, { flex: 1 }]}>{item}</Text>
                        <Badge label={savedChecklist[item] ? 'OK' : 'Issue'} tone={savedChecklist[item] ? 'success' : 'danger'} />
                      </View>
                    ))
                  ) : (
                    <Text style={styles.muted}>No checklist was recorded with this report.</Text>
                  )}
                </Card>
              </Section>
              <Section title="Damage report">
                <Card padded={false}>
                  {existing.damageMarks.length === 0 ? (
                    <EmptyState title="No damage recorded" compact />
                  ) : (
                    [...newMarks, ...olderMarks].map((m) => <MarkRow key={m.id} mark={m} />)
                  )}
                </Card>
              </Section>
              <Section title={`Photos (${existing.photosCaptured.length})`}>
                {savedFileEntries.length > 0 ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                    {savedFileEntries.map((slot) => (
                      <View key={slot} style={{ width: 132, gap: 4 }}>
                        <StoredPhotoThumb fileId={existing.photoFileIds?.[slot]} label={slot} height={92} />
                        <Text style={[styles.muted, { textAlign: 'center' }]}>{slot}</Text>
                      </View>
                    ))}
                  </View>
                ) : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: savedFileEntries.length ? 10 : 0 }}>
                  {existing.photosCaptured.map((p) => (
                    <Badge key={p} label={p} tone="success" />
                  ))}
                </View>
                {existing.notes ? <Text style={[styles.muted, { marginTop: 12 }]}>Notes: {existing.notes}</Text> : null}
              </Section>
            </View>
          }
          side={
            <Section title="Damage map" style={{ marginTop: 16 }}>
              <Card>
                <CarDamageDiagram marks={newMarks} earlierMarks={type === 'Return' ? olderMarks : undefined} readOnly width={200} />
                {type === 'Return' && olderMarks.length ? <Text style={[styles.muted, { marginTop: 10, textAlign: 'center' }]}>Grey: already there at pickup, not charged</Text> : null}
              </Card>
            </Section>
          }
        />
      </Screen>
    );
  }

  // ---------------- New inspection form
  return (
    <Screen>
      <PageHeader
        eyebrow={`${type} inspection`}
        title={vehicle.name}
        subtitle={`${vehicle.vehicleNumber} · ${booking.id} · ${booking.customerName}`}
        back
        actions={<Badge label={type === 'Pickup' ? 'Before handover' : 'At return'} tone={type === 'Pickup' ? 'violet' : 'warning'} />}
      />

      <FormScope onSubmit={save}>
      <SplitView
        sideWidth={340}
        main={
          <View>
            <Section title="Readings" style={{ marginTop: 16 }}>
              <Card>
                <FormRow>
                  <Field label="Inspector" value={inspector} onChangeText={setInspector} required />
                  <Field
                    label="Odometer (km)"
                    value={odometer}
                    onChangeText={setOdometer}
                    keyboardType="numeric"
                    required
                    error={triedSave ? odoError : undefined}
                    hint={type === 'Return' && startOdo ? `Pickup reading ${formatKm(startOdo)}${odoNum > startOdo ? ` · ${formatKm(odoNum - startOdo)} driven` : ''}` : undefined}
                  />
                </FormRow>
                <Text style={styles.label}>Fuel level</Text>
                <FuelLevelPicker value={fuel} onChange={setFuel} />
                {type === 'Return' && pickupRecord ? (
                  <Text style={[styles.muted, { marginTop: 8 }]}>
                    Pickup fuel {pickupRecord.fuelPercent}%
                    {pickupRecord.fuelPercent > fuel ? ` · returned ${pickupRecord.fuelPercent - fuel}% lower` : ' · matches or exceeds pickup'}
                  </Text>
                ) : null}
              </Card>
            </Section>

            <Section title="Condition checklist" subtitle={`Tick each item in good condition · ${CHECKLIST_ITEMS.filter((i) => checklist[i]).length}/${CHECKLIST_ITEMS.length} OK. Unticked items are saved as issues.`}>
              <Card>
                {CHECKLIST_ITEMS.map((item) => (
                  <Checkbox key={item} label={item} checked={!!checklist[item]} onChange={(v) => setChecklist((prev) => ({ ...prev, [item]: v }))} />
                ))}
              </Card>
            </Section>

            <Section title="Photos" subtitle={`Front, rear, both sides and the fuel gauge are required ·${Object.keys(photoFileIds).length}/${PHOTO_SLOTS.length} taken`}>
              <PhotoCaptureGrid
                slots={PHOTO_SLOTS}
                captured={photos.filter((p) => photoFileIds[p])}
                photoFileIds={photoFileIds}
                busySlot={busySlot}
                onPickPhoto={(s) => void capturePhoto(s)}
                onRemovePhoto={removePhoto}
                columns={cols(2, 4, 4)}
                onToggle={(s) => void capturePhoto(s)}
              />
              {triedSave && missingPhotos.length ? <Text style={styles.error}>Missing photos: {missingPhotos.join(', ')}</Text> : null}
            </Section>

            {type === 'Return' && pickupRecord ? (
              <Section title="Pickup vs return comparison" subtitle="Review condition, odometer, fuel and photos side-by-side">
                <Card style={{ gap: 12 }}>
                  <KeyValueGrid
                    cols={cols(2, 4, 4)}
                    items={[
                      { label: 'Pickup odometer', value: formatKm(pickupRecord.odometerKm) },
                      { label: 'Driven', value: odoNum >= pickupRecord.odometerKm ? formatKm(odoNum - pickupRecord.odometerKm) : '—' },
                      { label: 'Pickup fuel', value: `${pickupRecord.fuelPercent}%` },
                      { label: 'Return fuel', value: `${fuel}%` },
                    ]}
                  />
                  {(() => {
                    const pickupChecklist = getChecklist(pickupRecord.id);
                    const changed = pickupChecklist ? CHECKLIST_ITEMS.filter((it) => pickupChecklist[it] && !checklist[it]) : [];
                    if (!changed.length) return null;
                    return (
                      <View style={{ gap: 4 }}>
                        <Text style={[styles.label, { marginBottom: 2 }]}>Checklist changes (OK at pickup → Issue now)</Text>
                        {changed.map((it) => (
                          <Text key={it} style={[styles.muted, { color: '#B42318' }]}>
                            • {it}
                          </Text>
                        ))}
                      </View>
                    );
                  })()}
                  {Object.keys(pickupRecord.photoFileIds ?? {}).length > 0 ? (
                    <View style={{ gap: 8 }}>
                      <Text style={[styles.label, { marginBottom: 2 }]}>Pickup photos vs Return photos</Text>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                        {PHOTO_SLOTS.filter((s) => pickupRecord.photoFileIds?.[s] || photoFileIds[s]).map((slot) => (
                          <View key={slot} style={{ width: '48%', minWidth: 200, gap: 4 }}>
                            <Text style={styles.muted}>{slot}</Text>
                            <View style={{ flexDirection: 'row', gap: 6 }}>
                              <View style={{ flex: 1 }}>
                                <StoredPhotoThumb fileId={pickupRecord.photoFileIds?.[slot]} label="Pickup" height={72} />
                              </View>
                              <View style={{ flex: 1 }}>
                                <StoredPhotoThumb fileId={photoFileIds[slot]} label="Return" height={72} />
                              </View>
                            </View>
                          </View>
                        ))}
                      </View>
                    </View>
                  ) : null}
                </Card>
              </Section>
            ) : null}

            <Section
              title="Damage report"
              subtitle={
                type === 'Pickup'
                  ? 'Record existing damage. It will not be charged to this customer.'
                  : 'Mark the damage you see now. Damage already recorded at pickup is shown as "already there" and not charged.'
              }>
              <Card padded={false}>
                {marks.length === 0 ? (
                  <EmptyState title="No damage marked" message="Tap a panel on the car diagram to add a scratch, dent or crack." compact />
                ) : (
                  flagged.map((m) => <MarkRow key={m.id} mark={m} onRemove={() => setMarks((prev) => prev.filter((x) => x.id !== m.id))} />)
                )}
                {marks.length ? (
                  <View style={styles.totalRow}>
                    <Text style={styles.totalLabel}>{type === 'Return' ? 'New damage cost' : 'Existing damage (not charged)'}</Text>
                    <Text style={styles.totalValue}>{type === 'Return' ? formatINR(totalCost) : `${marks.length} mark(s)`}</Text>
                  </View>
                ) : null}
              </Card>
              {type === 'Return' ? (
                <Card style={{ marginTop: 14, gap: 8 }}>
                  <Text style={styles.label}>Additional return charges (carried into rental settlement)</Text>
                  <Field
                    label="Proposed fuel shortage charge (₹)"
                    value={fuelChargeText}
                    onChangeText={(v) => {
                      setFuelChargeEdited(true);
                      setFuelCharge(v);
                    }}
                    keyboardType="numeric"
                    hint={
                      fuelDrop > 0
                        ? `Suggested ${formatINR(suggestedFuel)}: ${fuelDrop}% lower than pickup × ${formatINR(rates.fuelPer10Percent)} per 10% (Settings → Inspection rates)`
                        : 'No fuel drop recorded'
                    }
                  />
                  {fuelShortfallNum > 0 ? (
                    <Text style={styles.muted}>Not final yet: the Owner confirms, changes or waives the fuel charge on the rental page before the rental can be closed.</Text>
                  ) : null}
                  <Divider />
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={styles.totalLabel}>Total inspection charges</Text>
                    <Text style={styles.totalValue}>{formatINR(totalCost + fuelShortfallNum)}</Text>
                  </View>
                </Card>
              ) : null}
              <Field label="Notes" value={notes} onChangeText={setNotes} multiline placeholder="Anything else to note (cleanliness, accessories, spare tyre…)" style={{ marginTop: 14 }} />
            </Section>

            {notReady ? <Text style={[styles.error, { marginTop: 16 }]}>{notReady}</Text> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 20 }}>
              <Button
                label={saving ? 'Saving…' : type === 'Pickup' ? 'Save & hand over the car' : 'Save return inspection'}
                size="lg"
                disabled={saving || !!busySlot || !!notReady}
                onPress={() => void save()}
              />
              <Button label="Cancel" size="lg" variant="ghost" onPress={() => router.back()} />
            </View>
            <Text style={[styles.muted, { marginTop: 8 }]}>Once saved, the report is locked and cannot be changed.</Text>
            {triedSave && !canSave && !notReady ? <Text style={styles.error}>Complete the highlighted fields to save.</Text> : null}
          </View>
        }
        side={
          <Section title="Mark damage" subtitle="Tap a panel · front is at the top" style={{ marginTop: 16 }}>
            <Card>
              <CarDamageDiagram marks={flagged.filter((m) => !m.existing)} earlierMarks={type === 'Return' ? pickupRecord?.damageMarks : undefined} onZonePress={openZone} width={230} />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 12, justifyContent: 'center' }}>
                <Badge label="Minor" tone="highlight" />
                <Badge label="Moderate" tone="warning" />
                <Badge label="Major" tone="danger" />
              </View>
              {type === 'Return' && pickupRecord?.damageMarks.length ? (
                <View style={{ marginTop: 14 }}>
                  <Text style={styles.label}>Already present at pickup (grey, not charged)</Text>
                  {pickupRecord.damageMarks.map((m) => (
                    <Text key={m.id} style={styles.muted}>
                      • {m.zone} — {m.kind} ({m.severity})
                    </Text>
                  ))}
                </View>
              ) : null}
            </Card>
          </Section>
        }
      />

      </FormScope>
      <FormSheet
        visible={!!editingZone}
        title={`Add damage · ${editingZone ?? ''}`}
        onClose={() => setEditingZone(null)}
        onSubmit={addMark}
        footer={
          <>
            <Button label="Cancel" variant="ghost" onPress={() => setEditingZone(null)} />
            <Button label="Add mark" onPress={addMark} />
          </>
        }>
        <Text style={styles.label}>Type</Text>
        <ChipGroup options={KINDS} value={kind} onChange={setKind} />
        <Text style={[styles.label, { marginTop: 14 }]}>Severity</Text>
        <SegmentedControl
          options={SEVERITIES}
          value={severity}
          onChange={(s) => {
            setSeverity(s);
            setCost(String(rates.damage[s]));
          }}
        />
        <Field
          style={{ marginTop: 14 }}
          label="Estimated repair cost (₹)"
          value={cost}
          onChangeText={setCost}
          keyboardType="numeric"
          hint={
            type === 'Return' && editingZone && flagExisting([...marks, { id: 'x', zone: editingZone, kind, severity, estimatedCost: 0 }], pickupRecord?.damageMarks)[marks.length].existing
              ? 'This looks like damage already recorded at pickup: it will not be charged.'
              : 'Suggested amount from Settings → Inspection rates. Adjust to the workshop estimate.'
          }
        />
      </FormSheet>
    </Screen>
  );
}

function MarkRow({ mark, onRemove }: { mark: DamageMark; onRemove?: () => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.markRow}>
      <View style={{ flex: 1 }}>
        <Text style={styles.markTitle}>{mark.zone}</Text>
        <Text style={styles.muted}>{mark.kind}</Text>
      </View>
      {mark.existing ? <Badge label="Already at pickup" tone="neutral" /> : null}
      <Badge label={mark.severity} tone={severityTone(mark.severity)} />
      <Text style={[styles.markCost, mark.existing ? { color: colors.muted, textDecorationLine: 'line-through' } : null]}>{formatINR(mark.estimatedCost)}</Text>
      {onRemove ? (
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Remove ${mark.zone} damage`} onPress={onRemove} style={{ padding: 6 }}>
          <Trash2 size={16} color={colors.danger} />
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    label: {
      color: colors.txt,
      fontSize: 12,
      fontWeight: '700',
      marginBottom: 8,
    },
    muted: {
      color: colors.muted,
      fontSize: 12,
      lineHeight: 18,
    },
    error: {
      color: colors.danger,
      fontSize: 12,
      fontWeight: '600',
      marginTop: 8,
    },
    checkRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingVertical: 6,
    },
    markRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 16,
      paddingVertical: 12,
      borderBottomWidth: 1,
      borderBottomColor: colors.line,
    },
    markTitle: {
      color: colors.txt,
      fontSize: 14,
      fontWeight: '700',
    },
    markCost: {
      color: colors.txt,
      fontSize: 13,
      fontWeight: '700',
      minWidth: 70,
      textAlign: 'right',
    },
    totalRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      padding: 16,
      backgroundColor: colors.secondarySoft,
    },
    totalLabel: {
      color: colors.txt,
      fontSize: 13,
      fontWeight: '700',
    },
    totalValue: {
      color: colors.txt,
      fontSize: 15,
      fontWeight: '800',
    },
  });
