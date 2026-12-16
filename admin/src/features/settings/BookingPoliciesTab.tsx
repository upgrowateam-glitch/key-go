import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { Card, ChipGroup, Field, FormRow, FormScope, Section, ToggleRow } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { useThemedStyles } from '../../theme';
import {
  bookingRulesStore,
  DEFAULT_BOOKING_RULES,
  DEFAULT_INSPECTION_RATES,
  DEFAULT_MAINTENANCE_INTERVALS,
  maintenanceIntervalsStore,
  type MaintenanceIntervalsSetting,
  DEFAULT_POLICIES,
  inspectionRatesStore,
  policiesStore,
  type BookingPolicies,
  type BookingRulesSetting,
  type InspectionRatesSetting,
} from '../../services/settings';
import { SelectField } from '../../components/portal/SelectField';
import { WithStore } from '../notifications/listControls';
import { FormActions, isWholeNumber, makeSettingsStyles } from './formParts';

const FUEL_POLICIES = ['Same to same', 'Full to full', 'Prepaid'] as const;
type NumberKey = 'minDriverAge' | 'minAdvanceHours' | 'freeCancelHours' | 'cancellationFeePercent' | 'lateGraceMinutes' | 'lateFeePerHour' | 'kmLimitPerDay' | 'extraKmCharge';

export default function BookingPoliciesTab() {
  return (
    <View>
      <WithStore store={bookingRulesStore}>{(rules, save) => <BookingRulesForm rules={rules} save={save} />}</WithStore>
      <WithStore store={policiesStore}>{(policies, save) => <PoliciesForm policies={policies} save={save} />}</WithStore>
      <WithStore store={inspectionRatesStore}>{(rates, save) => <InspectionRatesForm rates={rates} save={save} />}</WithStore>
      <WithStore store={maintenanceIntervalsStore}>{(value, save) => <MaintenanceIntervalsForm value={value} save={save} />}</WithStore>
    </View>
  );
}

type IntervalKey = keyof MaintenanceIntervalsSetting;
const INTERVAL_FIELDS: { key: IntervalKey; label: string; hint?: string }[] = [
  { key: 'oilChangeKm', label: 'Oil change every (km)' },
  { key: 'oilChangeMonths', label: 'or every (months)', hint: '0 = by km only' },
  { key: 'brakePadKm', label: 'Brake pads every (km)' },
  { key: 'serviceKm', label: 'General service every (km)' },
  { key: 'serviceMonths', label: 'or every (months)', hint: '0 = by km only' },
  { key: 'warnKm', label: 'Warn this many km before', hint: 'Due soon' },
  { key: 'warnDays', label: 'Warn this many days before', hint: 'Due soon' },
];

/** When KeyGo reminds staff about oil changes, brake pads and services (the server checks every 6 hours). */
function MaintenanceIntervalsForm({ value, save }: { value: MaintenanceIntervalsSetting; save: (v: MaintenanceIntervalsSetting) => void }) {
  const { showToast } = useApp();
  const start = { ...DEFAULT_MAINTENANCE_INTERVALS, ...(value ?? {}) };
  const toText = (v: MaintenanceIntervalsSetting) => Object.fromEntries(INTERVAL_FIELDS.map((f) => [f.key, String(v[f.key])])) as Record<IntervalKey, string>;
  const [form, setForm] = useState(toText(start));
  const [tried, setTried] = useState(false);
  const dirty = JSON.stringify(form) !== JSON.stringify(toText(start));
  const errors = Object.fromEntries(INTERVAL_FIELDS.map((f) => [f.key, isWholeNumber(form[f.key]) ? undefined : 'Enter a whole number'])) as Record<IntervalKey, string | undefined>;
  const onSave = () => {
    setTried(true);
    if (Object.values(errors).some(Boolean)) return;
    save(Object.fromEntries(INTERVAL_FIELDS.map((f) => [f.key, Number(form[f.key])])) as unknown as MaintenanceIntervalsSetting);
    showToast('Maintenance intervals saved');
  };
  const field = (k: IntervalKey) => {
    const f = INTERVAL_FIELDS.find((x) => x.key === k)!;
    return (
      <Field
        label={f.label}
        value={form[k]}
        keyboardType="number-pad"
        hint={f.hint}
        onChangeText={(v) => setForm((x) => ({ ...x, [k]: v.replace(/[^0-9]/g, '') }))}
        error={tried ? errors[k] : undefined}
      />
    );
  };
  return (
    <Section title="Maintenance intervals" subtitle="KeyGo counts from the last logged service (with its odometer) and alerts staff and KeyGo's WhatsApp">
      <Card>
        <FormScope onSubmit={onSave}>
          <FormRow>
            {field('oilChangeKm')}
            {field('oilChangeMonths')}
          </FormRow>
          <FormRow>
            {field('serviceKm')}
            {field('serviceMonths')}
          </FormRow>
          <FormRow>
            {field('brakePadKm')}
            {field('warnKm')}
            {field('warnDays')}
          </FormRow>
          <FormActions dirty={dirty} onSave={onSave} onReset={() => setForm(toText(start))} />
        </FormScope>
      </Card>
    </Section>
  );
}

/** Return inspection charges: the fuel rate and the suggested repair cost for each damage severity. */
function InspectionRatesForm({ rates, save }: { rates: InspectionRatesSetting; save: (r: InspectionRatesSetting) => void }) {
  const { showToast } = useApp();
  const start = { ...DEFAULT_INSPECTION_RATES, ...rates, damage: { ...DEFAULT_INSPECTION_RATES.damage, ...(rates?.damage ?? {}) } };
  const toText = (r: InspectionRatesSetting) => ({ fuel: String(r.fuelPer10Percent), Minor: String(r.damage.Minor), Moderate: String(r.damage.Moderate), Major: String(r.damage.Major) });
  const [form, setForm] = useState(toText(start));
  const [tried, setTried] = useState(false);
  const dirty = JSON.stringify(form) !== JSON.stringify(toText(start));
  const err = (v: string) => (isWholeNumber(v) && Number(v) <= 1_000_000 ? undefined : 'Enter an amount in rupees');
  const errors = { fuel: err(form.fuel), Minor: err(form.Minor), Moderate: err(form.Moderate), Major: err(form.Major) };
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v.replace(/[^0-9]/g, '') }));
  const onSave = () => {
    setTried(true);
    if (Object.values(errors).some(Boolean)) return;
    save({ fuelPer10Percent: Number(form.fuel), damage: { Minor: Number(form.Minor), Moderate: Number(form.Moderate), Major: Number(form.Major) } });
    showToast('Inspection rates saved');
  };
  return (
    <Section title="Return inspection charges" subtitle="Suggested on the return inspection; staff can change each amount">
      <Card>
        <FormScope onSubmit={onSave}>
          <Field
            label="Fuel charge for every 10% of the tank (₹)"
            value={form.fuel}
            onChangeText={set('fuel')}
            keyboardType="numeric"
            error={tried ? errors.fuel : undefined}
            hint={`Example: returned 30% lower than at pickup = ₹${((Number(form.fuel) || 0) * 3).toLocaleString('en-IN')}`}
          />
          <FormRow>
            <Field label="Minor damage (₹)" value={form.Minor} onChangeText={set('Minor')} keyboardType="numeric" error={tried ? errors.Minor : undefined} />
            <Field label="Moderate damage (₹)" value={form.Moderate} onChangeText={set('Moderate')} keyboardType="numeric" error={tried ? errors.Moderate : undefined} />
            <Field label="Major damage (₹)" value={form.Major} onChangeText={set('Major')} keyboardType="numeric" error={tried ? errors.Major : undefined} />
          </FormRow>
          <FormActions dirty={dirty} onSave={onSave} onReset={() => setForm(toText(start))} />
        </FormScope>
      </Card>
    </Section>
  );
}

const VALIDITY = ['12 hours', '24 hours', '48 hours', '72 hours', '7 days'] as const;
const VALIDITY_HOURS: Record<(typeof VALIDITY)[number], number> = { '12 hours': 12, '24 hours': 24, '48 hours': 48, '72 hours': 72, '7 days': 168 };
const DAYS_BEFORE = ['1 day', '2 days', '3 days', '5 days', '7 days'] as const;
/** Reminder times offered, 6 AM to 9 PM on the hour and half hour (saved as 24-hour "HH:MM"). */
const REMINDER_TIMES = Array.from({ length: 31 }, (_, i) => {
  const h = 6 + Math.floor(i / 2);
  const m = i % 2 ? '30' : '00';
  return { value: `${String(h).padStart(2, '0')}:${m}`, label: `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? 'AM' : 'PM'}` };
});

/** Quotation validity and the automatic pickup reminder (the server applies these). */
function BookingRulesForm({ rules, save }: { rules: BookingRulesSetting; save: (r: BookingRulesSetting) => void }) {
  const { showToast } = useApp();
  const start = { ...DEFAULT_BOOKING_RULES, ...rules, reminder: { ...DEFAULT_BOOKING_RULES.reminder, ...(rules?.reminder ?? {}) } };
  const [form, setForm] = useState<BookingRulesSetting>(start);
  const dirty = JSON.stringify(form) !== JSON.stringify(start);
  const validity = (Object.keys(VALIDITY_HOURS) as (typeof VALIDITY)[number][]).find((k) => VALIDITY_HOURS[k] === form.quoteValidHours) ?? '48 hours';
  const before = (DAYS_BEFORE.find((d) => parseInt(d, 10) === form.reminder.daysBefore) ?? '2 days') as (typeof DAYS_BEFORE)[number];
  const timeLabel = REMINDER_TIMES.find((t) => t.value === form.reminder.time)?.label ?? '9:00 AM';
  const setReminder = (p: Partial<BookingRulesSetting['reminder']>) => setForm((f) => ({ ...f, reminder: { ...f.reminder, ...p } }));
  return (
    <Section title="Quotations and pickup reminder" subtitle="Used by the server for every booking">
      <Card>
        <SelectField
          label="A quotation can be confirmed for"
          value={validity}
          options={VALIDITY}
          onChange={(v) => setForm((f) => ({ ...f, quoteValidHours: VALIDITY_HOURS[v] }))}
          hint="After that it shows as Expired; staff can renew it."
        />
        <ToggleRow
          label="Pickup reminder"
          description="Sent to the customer before pickup: in the app, and by WhatsApp below"
          value={form.reminder.enabled}
          onValueChange={(enabled) => setReminder({ enabled })}
        />
        {form.reminder.enabled ? (
          <>
            <FormRow>
              <SelectField label="Send it" value={before} options={DAYS_BEFORE} onChange={(v) => setReminder({ daysBefore: parseInt(v, 10) })} hint="Before the pickup day" />
              <SelectField
                label="At"
                value={timeLabel}
                options={REMINDER_TIMES.map((t) => t.label)}
                onChange={(label) => setReminder({ time: REMINDER_TIMES.find((t) => t.label === label)?.value ?? '09:00' })}
                hint="India time"
              />
            </FormRow>
            <ToggleRow
              label="Also send by WhatsApp"
              description="From KeyGo's linked number (System → Reminders & Notifications → WhatsApp & SMS Settings)"
              value={form.reminder.whatsapp}
              onValueChange={(whatsapp) => setReminder({ whatsapp })}
            />
          </>
        ) : null}
        <FormActions
          dirty={dirty}
          onSave={() => {
            save(form);
            showToast('Quotation and reminder settings saved');
          }}
          onReset={() => setForm(start)}
        />
      </Card>
    </Section>
  );
}

function PoliciesForm({ policies, save }: { policies: BookingPolicies; save: (p: BookingPolicies) => void }) {
  const { showToast } = useApp();
  const styles = useThemedStyles(makeSettingsStyles);
  // Fill fields a saved copy does not have yet with the defaults, so the form never breaks
  const start = { ...DEFAULT_POLICIES, ...(policies ?? {}) };
  const [form, setForm] = useState(start);
  const [touched, setTouched] = useState(false);
  const patch = (p: Partial<BookingPolicies>) => setForm((f) => ({ ...f, ...p }));

  const errors: Partial<Record<NumberKey, string>> = {};
  (['minAdvanceHours', 'freeCancelHours', 'lateGraceMinutes', 'lateFeePerHour', 'kmLimitPerDay', 'extraKmCharge'] as NumberKey[]).forEach((k) => {
    if (!isWholeNumber(form[k])) errors[k] = 'Enter a whole number';
  });
  const age = Number(form.minDriverAge);
  if (!isWholeNumber(form.minDriverAge) || age < 18 || age > 80) errors.minDriverAge = 'Enter an age from 18 to 80';
  if (!isWholeNumber(form.cancellationFeePercent) || Number(form.cancellationFeePercent) > 100) errors.cancellationFeePercent = 'Enter a percentage from 0 to 100';

  const dirty = JSON.stringify(form) !== JSON.stringify(start);
  const number = (key: NumberKey, label: string, hint?: string) => (
    <Field label={label} required value={form[key]} keyboardType="number-pad" hint={hint} onChangeText={(v) => patch({ [key]: v })} error={touched ? errors[key] : undefined} />
  );

  const savePolicies = () => {
    setTouched(true);
    if (Object.keys(errors).length > 0) return;
    save(form);
    setTouched(false);
    showToast('Booking policies saved');
  };

  return (
    <FormScope onSubmit={savePolicies} disabled={!dirty}>
    <View>
      <Card tone="soft" style={{ marginTop: 4 }}>
        <Text style={styles.label}>Applied when booking</Text>
        <Text style={styles.meta}>
          Minimum driver age (from the date of birth) and outstation trips: for every booking. Minimum notice: for bookings made in the customer app
          (staff can still book a walk-in for right now). Driving licence and Aadhaar required: the customer must upload them before confirming in the
          app. Face check, cancellation, late return, km limit and fuel rules are used at pickup, return and settlement.
        </Text>
      </Card>
      <Section title="Eligibility and lead time" subtitle="Who can book, and how early">
        <Card>
          <FormRow>
            {number('minDriverAge', 'Minimum driver age')}
            {number('minAdvanceHours', 'Minimum notice (hours)', 'Before pickup')}
          </FormRow>
          <ToggleRow label="Driving licence required" description="Verified before the agreement is signed" value={form.requireLicence} onValueChange={(requireLicence) => patch({ requireLicence })} />
          <ToggleRow label="Aadhaar required" description="ID proof on the customer profile" value={form.requireAadhaar} onValueChange={(requireAadhaar) => patch({ requireAadhaar })} />
          <ToggleRow label="Face verification required" description="Photo check at pickup" value={form.requireFaceCheck} onValueChange={(requireFaceCheck) => patch({ requireFaceCheck })} />
          <ToggleRow label="Allow outstation trips" description="Travel outside the branch's state" value={form.allowOutstation} onValueChange={(allowOutstation) => patch({ allowOutstation })} />
        </Card>
      </Section>
      <Section title="Cancellation and late return" subtitle="Applied when a booking changes">
        <Card>
          <FormRow>
            {number('freeCancelHours', 'Free cancellation (hours)', 'Before pickup')}
            {number('cancellationFeePercent', 'Cancellation fee %')}
          </FormRow>
          <FormRow>
            {number('lateGraceMinutes', 'Grace period (minutes)', 'After the return time, before it counts as late')}
            {number('lateFeePerHour', 'Late fee per hour (₹)', 'Each hour or part of an hour after the grace period, suggested at closing')}
          </FormRow>
        </Card>
      </Section>
      <Section title="Mileage and fuel" subtitle="Included distance and fuel handling">
        <Card>
          <FormRow>
            {number('kmLimitPerDay', 'Km limit per day', '0 = no limit')}
            {number('extraKmCharge', 'Extra km charge (₹)', 'Per km over the limit, suggested at closing')}
          </FormRow>
          <Text style={styles.label}>Fuel policy</Text>
          <ChipGroup options={FUEL_POLICIES} value={form.fuelPolicy} onChange={(fuelPolicy) => patch({ fuelPolicy })} />
          <FormActions
            dirty={dirty}
            onSave={savePolicies}
            onReset={() => {
              setForm(start);
              setTouched(false);
            }}
          />
        </Card>
      </Section>
    </View>
    </FormScope>
  );
}
