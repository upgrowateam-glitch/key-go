import React, { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { AlarmClock, Clock, Timer, UserCheck } from 'lucide-react-native';
import { Card, DataTable, EmptyState, Grid, StatTile, StatusBadge, type Column } from '../../components/kit';
import { ResourceState } from '../../components/portal/ResourceState';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { useThemedStyles } from '../../theme';
import type { StaffPunch } from '../../types';
import { ListToolbar, SearchField, TotalRow } from '../finance/tableTools';
import { inRange, makeReportStyles, ReportFrame, useReports } from './reportsShared';
import { useServerData } from './useServerData';

/** One day as the server keeps it (punches, the server's clock, corrections). */
interface ServerDay {
  date: string;
  mark?: 'P' | 'A' | 'L' | 'H' | 'W' | null;
  hours?: number;
  overtime?: number;
  late?: boolean;
  earlyLeave?: boolean;
}
interface MonthAttendance {
  month: string;
  rows: { staffId: string; staffName: string; role: string; shift?: string; days: ServerDay[] }[];
}

interface StaffRow {
  id: string;
  name: string;
  role: string;
  status: StaffPunch['status'] | 'Unknown';
  present: number;
  absent: number;
  leave: number;
  halfDay: number;
  off: number;
  late: number;
  earlyLeave: number;
  hours: number;
  overtime: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Every month (YYYY-MM) the window touches. */
function monthsBetween(start: string, end: string) {
  const out: string[] = [];
  let [y, m] = start.slice(0, 7).split('-').map(Number);
  const last = end.slice(0, 7);
  for (let i = 0; i < 24; i++) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    out.push(key);
    if (key >= last) break;
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

export default function StaffAttendanceReportTab() {
  const styles = useThemedStyles(makeReportStyles);
  const { cols } = useResponsive();
  const { staffPunches, today } = useApp();
  const { buckets, windowLabel } = useReports();
  const [query, setQuery] = useState('');

  const windowStart = buckets[0].start;
  // Nothing after today can have attendance yet
  const windowEnd = buckets[buckets.length - 1].end < today ? buckets[buckets.length - 1].end : today;
  const months = monthsBetween(windowStart, windowEnd);
  const res = useServerData<MonthAttendance[]>(months.map((m) => `/admin/staff/attendance?month=${m}`));

  const rows: StaffRow[] = useMemo(() => {
    const q = query.trim().toLowerCase();
    const byStaff = new Map<string, StaffRow>();
    for (const month of res.data ?? []) {
      for (const s of month.rows) {
        const live = staffPunches.find((p) => p.id === s.staffId);
        const r =
          byStaff.get(s.staffId) ??
          ({ id: s.staffId, name: s.staffName, role: s.role, status: live?.status ?? 'Unknown', present: 0, absent: 0, leave: 0, halfDay: 0, off: 0, late: 0, earlyLeave: 0, hours: 0, overtime: 0 } as StaffRow);
        for (const d of s.days) {
          if (!inRange(d.date, windowStart, windowEnd)) continue;
          if (d.mark === 'P') r.present += 1;
          else if (d.mark === 'A') r.absent += 1;
          else if (d.mark === 'L') r.leave += 1;
          else if (d.mark === 'H') r.halfDay += 1;
          else if (d.mark === 'W') r.off += 1;
          if (d.late) r.late += 1;
          if (d.earlyLeave) r.earlyLeave += 1;
          r.hours = round1(r.hours + (Number(d.hours) || 0));
          r.overtime = round1(r.overtime + (Number(d.overtime) || 0));
        }
        byStaff.set(s.staffId, r);
      }
    }
    return [...byStaff.values()].filter((r) => !q || `${r.name} ${r.role}`.toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name));
  }, [res.data, staffPunches, windowStart, windowEnd, query]);

  const totalHours = round1(rows.reduce((s, r) => s + r.hours, 0));
  const totalOt = round1(rows.reduce((s, r) => s + r.overtime, 0));
  const totalLate = rows.reduce((s, r) => s + r.late, 0);

  const columns: Column<StaffRow>[] = [
    {
      key: 'name',
      label: 'Staff',
      flex: 1.5,
      minWidth: 160,
      render: (r) => (
        <View>
          <Text style={styles.cellStrong}>{r.name}</Text>
          <Text style={styles.muted}>{r.role}</Text>
        </View>
      ),
    },
    { key: 'status', label: 'Now', minWidth: 110, render: (r) => (r.status === 'Unknown' ? <Text style={styles.muted}>—</Text> : <StatusBadge status={r.status} />) },
    { key: 'p', label: 'Present', minWidth: 70, flex: 0.6, align: 'right', value: (r) => r.present },
    { key: 'h', label: 'Half day', minWidth: 75, flex: 0.6, align: 'right', value: (r) => r.halfDay },
    { key: 'a', label: 'Absent', minWidth: 70, flex: 0.6, align: 'right', value: (r) => r.absent },
    { key: 'l', label: 'Leave', minWidth: 70, flex: 0.6, align: 'right', value: (r) => r.leave },
    { key: 'late', label: 'Late / early', minWidth: 90, flex: 0.7, align: 'right', value: (r) => `${r.late} / ${r.earlyLeave}` },
    { key: 'hours', label: 'Hours', minWidth: 80, flex: 0.7, align: 'right', value: (r) => `${r.hours} h` },
    { key: 'ot', label: 'Overtime', minWidth: 85, flex: 0.7, align: 'right', value: (r) => `${r.overtime} h` },
  ];

  if (res.error || !res.data) return <ResourceState loading={res.loading} error={res.error} onRetry={res.reload} />;

  return (
    <ReportFrame
      name="Staff Attendance"
      csv={() => ({
        filename: 'keygo-staff-attendance-report.csv',
        headers: ['Staff', 'Role', 'Present', 'Half day', 'Absent', 'Leave', 'Weekly off', 'Late days', 'Left early', 'Hours', 'Overtime hours'],
        rows: rows.map((r) => [r.name, r.role, r.present, r.halfDay, r.absent, r.leave, r.off, r.late, r.earlyLeave, r.hours, r.overtime]),
      })}>
      <Grid cols={cols(1, 2, 4)}>
        <StatTile label="Total staff" value={rows.length} hint={`${staffPunches.filter((s) => s.status === 'Punched In').length} on duty now`} tone="primary" icon={(c) => <UserCheck size={16} color={c} />} />
        <StatTile label="Hours worked" value={`${totalHours} h`} hint={windowLabel} tone="info" icon={(c) => <Timer size={16} color={c} />} />
        <StatTile label="Overtime" value={`${totalOt} h`} hint="Beyond each person's shift" tone="warning" icon={(c) => <Clock size={16} color={c} />} />
        <StatTile label="Late arrivals" value={totalLate} hint="After the grace minutes" tone="danger" icon={(c) => <AlarmClock size={16} color={c} />} />
      </Grid>

      <Card style={{ marginTop: 12 }}>
        <ListToolbar search={<SearchField value={query} onChange={setQuery} placeholder="Search staff name or role" />} />
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(r) => r.id}
          empty={<EmptyState compact title="No staff attendance" message="Add staff under People Management; their punches show here." />}
          footer={
            rows.length ? (
              <TotalRow
                columns={columns}
                cells={{
                  name: 'Total',
                  p: String(rows.reduce((s, r) => s + r.present, 0)),
                  h: String(rows.reduce((s, r) => s + r.halfDay, 0)),
                  a: String(rows.reduce((s, r) => s + r.absent, 0)),
                  l: String(rows.reduce((s, r) => s + r.leave, 0)),
                  late: `${totalLate} / ${rows.reduce((s, r) => s + r.earlyLeave, 0)}`,
                  hours: `${totalHours} h`,
                  ot: `${totalOt} h`,
                }}
              />
            ) : null
          }
        />
      </Card>
    </ReportFrame>
  );
}
