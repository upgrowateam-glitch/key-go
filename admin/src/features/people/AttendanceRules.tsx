import React, { useState } from 'react';
import { Card, Field, FormRow, FormScope, Section } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { createStore, WithStore } from '../notifications/listControls';
import { FormActions, isWholeNumber } from '../settings/formParts';

/** Level 11: how the server treats punches (stored as people.attendanceRules). */
export interface AttendanceRulesSetting {
  lateGraceMinutes: number;
  halfDayHours: number;
  defaultOvertimeRate: number;
}
export const DEFAULT_ATTENDANCE_RULES: AttendanceRulesSetting = { lateGraceMinutes: 10, halfDayHours: 4.5, defaultOvertimeRate: 150 };
export const attendanceRulesStore = createStore<AttendanceRulesSetting>('people.attendanceRules', DEFAULT_ATTENDANCE_RULES);

export function AttendanceRulesSection() {
  return <WithStore store={attendanceRulesStore}>{(value, save) => <RulesForm value={value} save={save} />}</WithStore>;
}

function RulesForm({ value, save }: { value: AttendanceRulesSetting; save: (v: AttendanceRulesSetting) => void }) {
  const { showToast } = useApp();
  const start = { ...DEFAULT_ATTENDANCE_RULES, ...(value ?? {}) };
  const toText = (v: AttendanceRulesSetting) => ({ grace: String(v.lateGraceMinutes), half: String(v.halfDayHours), rate: String(v.defaultOvertimeRate) });
  const [form, setForm] = useState(toText(start));
  const [tried, setTried] = useState(false);
  const dirty = JSON.stringify(form) !== JSON.stringify(toText(start));
  const half = Number(form.half);
  const errors = {
    grace: isWholeNumber(form.grace) ? undefined : 'Enter minutes',
    half: Number.isFinite(half) && half > 0 && half < 24 ? undefined : 'Enter hours, e.g. 4.5',
    rate: isWholeNumber(form.rate) ? undefined : 'Enter rupees per hour',
  };
  const onSave = () => {
    setTried(true);
    if (Object.values(errors).some(Boolean)) return;
    save({ lateGraceMinutes: Number(form.grace), halfDayHours: half, defaultOvertimeRate: Number(form.rate) });
    showToast('Attendance rules saved');
  };
  return (
    <Section title="Attendance rules" subtitle="Used by the server for every punch and every payroll">
      <Card>
        <FormScope onSubmit={onSave}>
          <FormRow>
            <Field label="Late after (minutes past shift start)" value={form.grace} keyboardType="number-pad" onChangeText={(grace) => setForm((f) => ({ ...f, grace }))} error={tried ? errors.grace : undefined} />
            <Field label="Half day below (hours)" value={form.half} keyboardType="decimal-pad" onChangeText={(h) => setForm((f) => ({ ...f, half: h }))} error={tried ? errors.half : undefined} />
            <Field label="Default overtime rate (₹ per hour)" value={form.rate} keyboardType="number-pad" onChangeText={(rate) => setForm((f) => ({ ...f, rate }))} error={tried ? errors.rate : undefined} hint="For staff without their own rate" />
          </FormRow>
          <FormActions dirty={dirty} onSave={onSave} onReset={() => setForm(toText(start))} />
        </FormScope>
      </Card>
    </Section>
  );
}
