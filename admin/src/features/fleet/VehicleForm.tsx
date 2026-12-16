import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Button, Card, ChipGroup, Field, PhoneField, FormRow, FormScope, FormSheet, PageHeader, Screen, SegmentedControl, SimulatedNote } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { saveVehicleCategory, VehicleCategory } from '../../services/fleet';
import { activeNames, masterLists } from '../../lib/catalog';
import { branchesStore } from '../../services/settings';
import { useResource } from '../../services/mockClient';
import { useThemedStyles, type ThemeColors } from '../../theme';
import { CarKind, Vehicle, VehicleType } from '../../types';
import { ISO_DATE, num } from './shared';
import { SelectField } from '../../components/portal/SelectField';
import { normaliseRegistration } from '../../lib/registration';

type FuelType = string;
const NO_BRANCH = 'No branch';
const TRANSMISSIONS = ['Auto', 'Manual'] as const;

/** Drawing used for the car when it has no photo; new types look like a sedan. */
const KIND_BY_TYPE: Record<string, CarKind> = { Hatchback: 'sedan', SUV: 'suv', MUV: 'suv', Sedan: 'sedan', Electric: 'ev', Luxury: 'sport' };
const kindFor = (type: VehicleType): CarKind => KIND_BY_TYPE[type] ?? 'sedan';
/** Paint colour is vehicle content (not theme); new vehicles start with a neutral graphite until edited. */
const DEFAULT_PAINT = '#5B6770';
/** New vehicles are parked at the main hub until the GPS device reports (simulated). */
const DEFAULT_HUB_GPS = { lat: 12.9784, lng: 77.6408, area: 'KeyGo Hub, Indiranagar', speedKmh: 0, ignitionOn: false, updatedAt: 'Awaiting first fix' };
const NOT_RECORDED = 'Not recorded';

interface FormState {
  name: string;
  brand: string;
  number: string;
  type: VehicleType;
  category: VehicleCategory;
  fuel: FuelType;
  branch: string;
  transmission: (typeof TRANSMISSIONS)[number];
  seats: string;
  pricePerDay: string;
  gpsDeviceId: string;
  gpsProvider: string;
  gpsSim: string;
  fastagId: string;
  fastagProvider: string;
  fastagWalletId: string;
  insuranceProvider: string;
  insurancePolicyNo: string;
  insuranceExpiry: string;
  pucNo: string;
  pucExpiry: string;
  odometer: string;
}

const recorded = (s: string) => (s === NOT_RECORDED ? '' : s);

const initialForm = (today: string, v?: Vehicle, category?: VehicleCategory): FormState => ({
  name: v?.name ?? '',
  brand: v?.brand ?? '',
  number: v?.vehicleNumber ?? '',
  type: v?.type ?? activeNames(masterLists().vehicleTypes)[0] ?? 'SUV',
  category: category ?? (activeNames(masterLists().categories).includes('Standard') ? 'Standard' : activeNames(masterLists().categories)[0] ?? 'Standard'),
  fuel: v?.fuel ?? activeNames(masterLists().fuelTypes)[0] ?? 'Petrol',
  branch: v?.branch ?? NO_BRANCH,
  transmission: v?.transmission ?? 'Auto',
  seats: String(v?.seats ?? 5),
  pricePerDay: v ? String(v.pricePerDay) : '',
  gpsDeviceId: v?.gpsDeviceId ?? '',
  gpsProvider: v?.gpsProvider ?? '',
  gpsSim: v?.gpsSim ?? '',
  fastagId: v?.fastagId ?? '',
  fastagProvider: v?.fastagProvider ?? '',
  fastagWalletId: v?.fastagWalletId ?? '',
  insuranceProvider: recorded(v?.insuranceProvider ?? ''),
  insurancePolicyNo: recorded(v?.insurancePolicyNo ?? ''),
  insuranceExpiry: recorded(v?.insuranceExpiry ?? ''),
  pucNo: recorded(v?.pucCertificateNo ?? ''),
  pucExpiry: recorded(v?.pucExpiry ?? ''),
  odometer: String(v?.odometerKm ?? 0),
});

/** Create or edit a vehicle. Mount it only while open, so each opening starts from the current record. */
export function VehicleForm({
  vehicle,
  category,
  onClose,
  onSaved,
  asPage,
}: {
  vehicle?: Vehicle;
  category?: VehicleCategory;
  onClose: () => void;
  onSaved: () => void;
  /** Show as a full page instead of a pop-up. */
  asPage?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const { vehicles, addVehicle, updateVehicle, today, showToast } = useApp();
  const [form, setForm] = useState<FormState>(() => initialForm(today, vehicle, category));
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({});
  // Offices from Settings → Branches (active ones), plus the car's current branch
  const branches = useResource(branchesStore.load);
  const branchOptions = Array.from(new Set([NO_BRANCH, ...(branches.data ?? []).filter((b) => b.active).map((b) => b.name), ...(vehicle?.branch ? [vehicle.branch] : [])]));

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const submit = () => {
    const plate = (s: string) => s.replace(/\s+/g, '').toLowerCase();
    const e: Partial<Record<keyof FormState, string>> = {};
    if (!form.name.trim()) e.name = 'Enter the vehicle model name';
    if (!form.number.trim()) e.number = 'Enter the registration number';
    else if (!normaliseRegistration(form.number) && plate(form.number) !== plate(vehicle?.vehicleNumber ?? '')) e.number = 'Use the format KL 13 AB 1234 (or 22 BH 1234 AB)';
    else if (vehicles.some((v) => v.id !== vehicle?.id && plate(v.vehicleNumber) === plate(form.number))) e.number = 'A vehicle with this number already exists';
    if (!(num(form.pricePerDay) > 0)) e.pricePerDay = 'Enter the daily rental price';
    // A slip of the keyboard (extra digits) would otherwise reach the server and fail there
    else if (num(form.pricePerDay) > 100000) e.pricePerDay = 'That looks too high. Enter the price for one day (up to ₹1,00,000)';
    if (!(num(form.seats) > 0)) e.seats = 'Enter seats';
    if (form.odometer && !(num(form.odometer) >= 0)) e.odometer = 'Enter a number';
    else if (num(form.odometer || '0') > 2000000) e.odometer = 'That looks too high. Enter the km shown on the dashboard';
    if (form.insuranceExpiry && !ISO_DATE.test(form.insuranceExpiry)) e.insuranceExpiry = 'Use YYYY-MM-DD';
    if (form.pucExpiry && !ISO_DATE.test(form.pucExpiry)) e.pucExpiry = 'Use YYYY-MM-DD';
    setErrors(e);
    if (Object.keys(e).length) {
      showToast('Please fix the highlighted fields');
      return;
    }

    const isEV = form.fuel === 'Electric';
    const fields = {
      name: form.name.trim(),
      brand: form.brand.trim() || undefined,
      type: form.type,
      kind: kindFor(form.type),
      branch: form.branch === NO_BRANCH ? undefined : form.branch,
      pricePerDay: Math.round(num(form.pricePerDay)),
      seats: Math.round(num(form.seats)),
      transmission: form.transmission,
      fuel: form.fuel,
      vehicleNumber: normaliseRegistration(form.number) ?? form.number.trim().toUpperCase(),
      // Purchase cost and date are no longer asked; a car that already has them keeps them
      purchaseCost: vehicle?.purchaseCost ?? 0,
      purchaseDate: vehicle?.purchaseDate ?? '',
      // The loan is no longer asked here; a car that already has loan details keeps them
      loanDetails: vehicle?.loanDetails,
      // Left empty until the real device / tag is known (a made-up id would never match the GPS server)
      gpsDeviceId: form.gpsDeviceId.trim(),
      gpsProvider: form.gpsProvider.trim() || undefined,
      gpsSim: form.gpsSim.trim() || undefined,
      fastagId: form.fastagId.trim().toUpperCase(),
      fastagProvider: form.fastagProvider.trim() || undefined,
      fastagWalletId: form.fastagWalletId.trim() || undefined,
      insuranceProvider: form.insuranceProvider.trim() || NOT_RECORDED,
      insurancePolicyNo: form.insurancePolicyNo.trim() || NOT_RECORDED,
      insuranceExpiry: form.insuranceExpiry || NOT_RECORDED,
      pucCertificateNo: form.pucNo.trim() || (isEV ? 'Exempt (EV)' : NOT_RECORDED),
      pucExpiry: form.pucExpiry || NOT_RECORDED,
      odometerKm: Math.round(num(form.odometer || '0')) || 0,
    };
    if (vehicle) {
      updateVehicle(vehicle.id, fields);
      saveVehicleCategory(vehicle.id, form.category);
      showToast(`${fields.name} updated`);
    } else {
      const id = `car-${Date.now().toString(36)}`;
      addVehicle({
        ...fields,
        id,
        color: DEFAULT_PAINT,
        status: 'Available',
        gps: { ...DEFAULT_HUB_GPS },
        fastagBalance: 0,
        fuelLevelPercent: 100,
        fuelHistory: [],
        photoLabels: [],
      });
      saveVehicleCategory(id, form.category);
    }
    onSaved();
    onClose();
  };

  return (
    <PageFrame
      asPage={asPage}
      title={vehicle ? `Edit ${vehicle.name}` : 'Add vehicle'}
      subtitle={vehicle ? vehicle.vehicleNumber : 'A new car for the fleet'}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <Button label="Cancel" variant="outline" onPress={onClose} />
          <Button label={vehicle ? 'Save changes' : 'Add to fleet'} onPress={submit} />
        </>
      }>
      <Text style={[styles.formSection, { marginTop: 0, paddingTop: 0, borderTopWidth: 0 }]}>Vehicle</Text>
      <FormRow>
        <Field label="Model name" required value={form.name} onChangeText={(t) => set('name', t)} placeholder="e.g. Executive Sedan" error={errors.name} />
        <Field label="Brand" value={form.brand} onChangeText={(t) => set('brand', t)} placeholder="Optional" />
      </FormRow>
      <Field label="Registration number" required value={form.number} onChangeText={(t) => set('number', t)} placeholder="e.g. KA 01 AB 1234" error={errors.number} />
      {/* Same choices as before, as tidy dropdowns two per row */}
      <FormRow>
        <SelectField label="Type" options={activeNames(masterLists().vehicleTypes, vehicle?.type)} value={form.type} onChange={(t) => set('type', t)} />
        <SelectField label="Category" options={activeNames(masterLists().categories, category)} value={form.category} onChange={(t) => set('category', t)} />
      </FormRow>
      <FormRow>
        <SelectField label="Fuel type" options={activeNames(masterLists().fuelTypes, vehicle?.fuel)} value={form.fuel} onChange={(t) => set('fuel', t)} />
        <SelectField label="Transmission" options={TRANSMISSIONS} value={form.transmission} onChange={(t) => set('transmission', t)} />
      </FormRow>
      <FormRow>
        <SelectField label="Branch" options={branchOptions} value={form.branch} onChange={(t) => set('branch', t)} />
        <Field label="Seats" required value={form.seats} onChangeText={(t) => set('seats', t)} keyboardType="number-pad" error={errors.seats} />
      </FormRow>
      <FormRow>
        <Field label="Current odometer (km)" value={form.odometer} onChangeText={(t) => set('odometer', t)} keyboardType="number-pad" error={errors.odometer} />
        <Field
          label="Daily rental price (₹)"
          required
          value={form.pricePerDay}
          onChangeText={(t) => set('pricePerDay', t)}
          keyboardType="number-pad"
          placeholder="e.g. 3200"
          error={errors.pricePerDay}
        />
      </FormRow>

      <Text style={styles.formSection}>GPS & FASTag</Text>
      <FormRow>
        <Field label="GPS device ID" value={form.gpsDeviceId} onChangeText={(t) => set('gpsDeviceId', t)} placeholder="IMEI or Traccar Client ID" hint="Must match the device in the GPS server. Leave empty if not fitted yet." />
        <Field label="GPS company" value={form.gpsProvider} onChangeText={(t) => set('gpsProvider', t)} placeholder="e.g. Traccar (test phone)" />
      </FormRow>
      <FormRow>
        <PhoneField label="GPS SIM number" value={form.gpsSim} onChangeText={(t) => set('gpsSim', t)} placeholder="Optional" />
        <Field label="FASTag ID" value={form.fastagId} onChangeText={(t) => set('fastagId', t)} placeholder="Tag number on the windscreen" />
      </FormRow>
      <FormRow>
        <Field label="FASTag issuing bank" value={form.fastagProvider} onChangeText={(t) => set('fastagProvider', t)} placeholder="e.g. HDFC Bank, ICICI, IDFC" />
        <Field label="FASTag wallet / account ID" value={form.fastagWalletId} onChangeText={(t) => set('fastagWalletId', t)} placeholder="Customer / wallet reference" />
      </FormRow>

      <Text style={styles.formSection}>Insurance</Text>
      <FormRow cols={3}>
        <Field label="Provider" value={form.insuranceProvider} onChangeText={(t) => set('insuranceProvider', t)} placeholder="e.g. HDFC ERGO" />
        <Field label="Policy no." value={form.insurancePolicyNo} onChangeText={(t) => set('insurancePolicyNo', t)} />
        <Field label="Expiry" value={form.insuranceExpiry} onChangeText={(t) => set('insuranceExpiry', t)} placeholder="YYYY-MM-DD" error={errors.insuranceExpiry} />
      </FormRow>

      <Text style={styles.formSection}>Pollution (PUC)</Text>
      <FormRow>
        <Field label="PUC certificate no." value={form.pucNo} onChangeText={(t) => set('pucNo', t)} placeholder={form.fuel === 'Electric' ? 'Exempt (EV)' : 'Optional'} />
        <Field label="PUC expiry" value={form.pucExpiry} onChangeText={(t) => set('pucExpiry', t)} placeholder="YYYY-MM-DD" error={errors.pucExpiry} />
      </FormRow>
      {vehicle ? null : (
        <SimulatedNote>GPS and FASTag provider integrations are pending. A new vehicle starts at the Indiranagar hub with a ₹0 FASTag balance.</SimulatedNote>
      )}
    </PageFrame>
  );
}

/** The form as a full page (Fleet → Add vehicle, Edit vehicle) or, where still used, as a pop-up sheet. */
function PageFrame({
  asPage,
  title,
  subtitle,
  onClose,
  onSubmit,
  footer,
  children,
}: {
  asPage?: boolean;
  title: string;
  subtitle: string;
  onClose: () => void;
  onSubmit: () => void;
  footer: React.ReactNode;
  children: React.ReactNode;
}) {
  const styles = useThemedStyles(makeStyles);
  if (!asPage) {
    return (
      <FormSheet visible title={title} onClose={onClose} onSubmit={onSubmit} footer={footer}>
        {children}
      </FormSheet>
    );
  }
  return (
    <Screen>
      <PageHeader eyebrow="Fleet" title={title} subtitle={subtitle} back={onClose} />
      <Card style={{ marginTop: 16, maxWidth: 980, width: '100%' }}>
        <FormScope onSubmit={onSubmit}>{children}</FormScope>
        <View style={styles.pageFooter}>{footer}</View>
      </Card>
    </Screen>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    pageFooter: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 20, paddingTop: 16, borderTopWidth: 1, borderTopColor: colors.line, flexWrap: 'wrap' },
    // Each group of fields starts with a clear heading on a divider line
    formSection: {
      color: colors.primaryText,
      fontSize: 12,
      fontWeight: '800',
      letterSpacing: 0.8,
      textTransform: 'uppercase',
      marginTop: 18,
      marginBottom: 12,
      paddingTop: 14,
      borderTopWidth: 1,
      borderTopColor: colors.line,
    },
    fieldLabel: { color: colors.txt, fontSize: 12, fontWeight: '700', marginBottom: 6 },
  });
