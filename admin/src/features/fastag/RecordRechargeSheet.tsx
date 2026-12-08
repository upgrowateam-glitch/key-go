import { useState } from 'react';
import { Text, View } from 'react-native';
import { Button, ChipGroup, Field, FormRow, FormSheet } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { formatINR } from '../../lib/format';
import { useThemeColors } from '../../theme';
import type { Vehicle } from '../../types';

const QUICK = ['500', '1000', '2000', '5000'] as const;
type Quick = (typeof QUICK)[number];
const QUICK_LABELS: Record<Quick, string> = { '500': '₹500', '1000': '₹1,000', '2000': '₹2,000', '5000': '₹5,000' };
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Records a FASTag recharge that was paid in the bank's FASTag app or website. KeyGo does not move the money: the
 * server adds it to the car's balance and logs the Toll expense, with the bank's reference so it is not entered twice.
 */
export function RecordRechargeSheet({ vehicle, onClose }: { vehicle: Vehicle | null; onClose: () => void }) {
  const colors = useThemeColors();
  const { rechargeFastag, today } = useApp();
  const [amount, setAmount] = useState('1000');
  const [reference, setReference] = useState('');
  const [date, setDate] = useState(today);
  const [errors, setErrors] = useState<{ amount?: string; reference?: string; date?: string }>({});
  const [saving, setSaving] = useState(false);

  const close = () => {
    setAmount('1000');
    setReference('');
    setDate(today);
    setErrors({});
    onClose();
  };
  const submit = async () => {
    if (!vehicle || saving) return;
    const a = Math.round(parseFloat(amount.replace(/[^\d.]/g, '')));
    const e: typeof errors = {};
    if (!(a >= 100)) e.amount = 'Minimum recharge is ₹100';
    else if (a > 100000) e.amount = 'Maximum recharge is ₹1,00,000';
    if (reference.trim().length < 4) e.reference = "Enter the bank's reference number";
    if (!ISO_DATE.test(date.trim()) || date.trim() > today) e.date = 'Use YYYY-MM-DD, not in the future';
    setErrors(e);
    if (Object.keys(e).length) return;
    setSaving(true);
    const ok = await rechargeFastag(vehicle.id, a, reference.trim(), date.trim());
    setSaving(false);
    if (ok) close();
  };

  return (
    <FormSheet
      visible={!!vehicle}
      title="Record a FASTag recharge"
      onClose={close}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button label="Cancel" variant="outline" onPress={close} />
          <Button label={saving ? 'Saving…' : 'Record recharge'} disabled={saving} onPress={() => void submit()} />
        </>
      }>
      {vehicle ? (
        <>
          <Text style={{ color: colors.txt, fontSize: 14, fontWeight: '700' }}>
            {vehicle.name} · {vehicle.vehicleNumber}
          </Text>
          <Text style={{ color: colors.muted, fontSize: 12, marginTop: 2 }}>
            Tag {vehicle.fastagId || 'not set'}
            {vehicle.fastagProvider ? ` · ${vehicle.fastagProvider}` : ''} · balance {formatINR(vehicle.fastagBalance)}
          </Text>
          <Text style={{ color: colors.muted, fontSize: 12, marginTop: 10 }}>
            First recharge the tag in your bank&apos;s FASTag app or website. Then record it here with the bank&apos;s reference number.
          </Text>
          <View style={{ marginVertical: 12 }}>
            <ChipGroup
              options={QUICK}
              value={amount as Quick}
              onChange={(a) => {
                setAmount(a);
                setErrors((x) => ({ ...x, amount: undefined }));
              }}
              labels={QUICK_LABELS}
            />
          </View>
          <Field label="Amount (₹)" required value={amount} onChangeText={setAmount} keyboardType="number-pad" error={errors.amount} />
          <FormRow>
            <Field label="Bank reference no." required value={reference} onChangeText={setReference} placeholder="From the bank's receipt" error={errors.reference} />
            <Field label="Recharge date" required value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" error={errors.date} />
          </FormRow>
          <Text style={{ color: colors.muted, fontSize: 12 }}>Adds to the car&apos;s balance and records a Toll expense in Billing.</Text>
        </>
      ) : null}
    </FormSheet>
  );
}
