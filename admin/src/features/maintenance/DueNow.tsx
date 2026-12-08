import { BellRing } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { Badge, Button, Card, EmptyState, Section, type Tone } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { api } from '../../lib/api';
import { useCommonStyles } from '../agreements/listTools';

export interface DueItem {
  vehicleId: string;
  vehicleName: string;
  vehicleNumber: string;
  kind: 'Oil change' | 'Brake pad' | 'Service' | 'Insurance' | 'PUC';
  stage: 'ok' | 'soon' | 'overdue' | 'unknown';
  label: string;
  dueKm?: number;
  kmLeft?: number;
  dueDate?: string;
  daysLeft?: number;
}

const STAGE: Record<DueItem['stage'], { label: string; tone: Tone }> = {
  overdue: { label: 'Overdue', tone: 'danger' },
  soon: { label: 'Due soon', tone: 'warning' },
  ok: { label: 'OK', tone: 'success' },
  unknown: { label: 'No record', tone: 'neutral' },
};

/** What each car needs, as KeyGo's server checks it (every 6 hours it also alerts staff and KeyGo's WhatsApp). */
export function useDueList(version?: unknown) {
  const [items, setItems] = useState<DueItem[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    api<{ items: DueItem[] }>('/admin/maintenance/due').then(
      (r) => {
        setItems(r.items);
        setError('');
      },
      (e: Error) => setError(e.message)
    );
  }, []);
  useEffect(() => {
    load();
  }, [load, version]);
  return { items, error, reload: load };
}

export function DueNowSection() {
  const styles = useCommonStyles();
  const { maintenanceLogs, vehicles, showToast } = useApp();
  const { items, error, reload } = useDueList(`${maintenanceLogs.length}|${vehicles.map((v) => `${v.odometerKm}${v.insuranceExpiry}${v.pucExpiry}`).join()}`);
  const [checking, setChecking] = useState(false);

  const due = (items ?? []).filter((i) => i.stage === 'overdue' || i.stage === 'soon').sort((a, b) => (a.stage === b.stage ? 0 : a.stage === 'overdue' ? -1 : 1));
  const noRecord = new Set((items ?? []).filter((i) => i.stage === 'unknown' && (i.kind === 'Oil change' || i.kind === 'Service')).map((i) => i.vehicleId)).size;

  const checkNow = async () => {
    setChecking(true);
    try {
      const r = await api<{ alerted: number; whatsapp: boolean }>('/admin/maintenance/check', { method: 'POST' });
      showToast(r.alerted ? `${r.alerted} new reminder(s) sent${r.whatsapp ? ' · also to KeyGo’s WhatsApp' : ''}` : 'No new reminders: everything due was already notified');
      reload();
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setChecking(false);
    }
  };

  return (
    <Section
      title="Due now"
      subtitle="Oil change, brake pads, service, insurance and PUC · KeyGo checks every 6 hours and alerts staff"
      action={<Button label={checking ? 'Checking…' : 'Check now'} size="sm" variant="outline" disabled={checking} icon={(c) => <BellRing size={14} color={c} />} onPress={() => void checkNow()} />}>
      <Card padded={false} style={{ paddingHorizontal: 16 }}>
        {error ? (
          <EmptyState compact title="Could not load" message={error} action={<Button label="Try again" size="sm" variant="outline" onPress={reload} />} />
        ) : !items ? (
          <EmptyState compact title="Loading…" />
        ) : due.length === 0 ? (
          <EmptyState compact title="Nothing due" message="Every car is within its service intervals and renewal dates." />
        ) : (
          due.map((i) => (
            <View key={`${i.vehicleId}-${i.kind}`} style={styles.row}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.strong}>
                  {i.kind} · {i.vehicleName}
                </Text>
                <Text style={styles.sub} numberOfLines={2}>
                  {i.vehicleNumber} · {i.label}
                </Text>
              </View>
              <Badge label={STAGE[i.stage].label} tone={STAGE[i.stage].tone} />
            </View>
          ))
        )}
      </Card>
      {noRecord ? (
        <Text style={[styles.sub, { marginTop: 8 }]}>
          {noRecord} car(s) have no oil change or service logged yet. Log the last one (with its odometer) so KeyGo can remind you of the next.
        </Text>
      ) : null}
    </Section>
  );
}
