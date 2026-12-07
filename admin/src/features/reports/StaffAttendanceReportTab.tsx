import React, { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { Clock, Timer, UserCheck } from 'lucide-react-native';
import { Card, DataTable, EmptyState, Grid, StatTile, StatusBadge, type Column } from '../../components/kit';
import { ResourceState } from '../../components/portal/ResourceState';
import { useApp } from '../../context/AppContext';
import { useResponsive } from '../../hooks/useResponsive';
import { useResource } from '../../services/mockClient';
import { fetchDutyRecords } from '../../services/people';
import { useThemedStyles } from '../../theme';
import type { AttendanceMark, StaffPunch } from '../../types';
import { ListToolbar, SearchField, TotalRow } from '../finance/tableTools';
import { inRange, makeReportStyles, ReportFrame, useReports } from './reportsShared';

interface StaffRow {
  id: string;
  name: string;
  role: string;
  status: StaffPunch['status'];
  present: number;
  absent: number;
  leave: number;
  halfDay: number;
  hoursMonth: number;
  overtimeMonth: number;
  shiftsLogged: number;
  shiftHoursInWindow: number;
}

const countMark = (list: AttendanceMark[], m: AttendanceMark) => list.filter((x) => x === m).length;

export default function StaffAttendanceReportTab() {
  const styles = useThemedStyles(makeReportStyles);
  const { cols } = useResponsive();
  const { staffPunches } = useApp();
  const res = useResource(fetchDutyRecords);
  const { buckets, windowLabel } = useReports();
  const [query, setQuery] = useState('');

  const windowStart = buckets[0].start;
  const windowEnd = buckets[buckets.length - 1].end;

  const rows: StaffRow[] = useMemo(() => {
    const q = query.trim().toLowerCase();
    const dutyList = res.data ?? [];
    return staffPunches
      .map((s) => {
        const shifts = dutyList.filter((d) => d.personId === s.id && inRange(d.date, windowStart, windowEnd));
        return {
          id: s.id,
          name: s.staffName,
          role: s.role,
          status: s.status,
          present: countMark(s.attendance, 'P'),
          absent: countMark(s.attendance, 'A'),
          leave: countMark(s.attendance, 'L'),
          halfDay: countMark(s.attendance, 'H'),
          hoursMonth: s.hoursThisMonth,
          overtimeMonth: s.overtimeHours,
          shiftsLogged: shifts.length,
          shiftHoursInWindow: Math.round(shifts.reduce((acc, d) => acc + d.hours, 0) * 10) / 10,
        };
      })
      .filter((r) => !q || `${r.name} ${r.role}`.toLowerCase().includes(q));
  }, [staffPunches, res.data, windowStart, windowEnd, query]);

  const totalHours = rows.reduce((s, r) => s + r.hoursMonth, 0);
  const totalOt = rows.reduce((s, r) => s + r.overtimeMonth, 0);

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
    { key: 'status', label: 'Duty', minWidth: 110, render: (r) => <StatusBadge status={r.status} /> },
    { key: 'p', label: 'Present', minWidth: 70, flex: 0.6, align: 'right', value: (r) => r.present },
    { key: 'a', label: 'Absent', minWidth: 70, flex: 0.6, align: 'right', value: (r) => r.absent },
    { key: 'l', label: 'Leave', minWidth: 70, flex: 0.6, align: 'right', value: (r) => r.leave },
    { key: 'h', label: 'Half day', minWidth: 75, flex: 0.6, align: 'right', value: (r) => r.halfDay },
    { key: 'shifts', label: 'Window shifts', minWidth: 95, flex: 0.7, align: 'right', value: (r) => `${r.shiftsLogged} (${r.shiftHoursInWindow}h)` },
    { key: 'hours', label: 'Month hours', minWidth: 95, flex: 0.8, align: 'right', value: (r) => `${r.hoursMonth} h` },
    { key: 'ot', label: 'Overtime', minWidth: 85, flex: 0.7, align: 'right', value: (r) => `${r.overtimeMonth} h` },
  ];

  if (res.error || (res.loading && !res.data)) {
    return <ResourceState loading={res.loading} error={res.error} onRetry={res.reload} />;
  }

  return (
    <ReportFrame
      name="Staff Attendance"
      csv={() => ({
        filename: 'keygo-staff-attendance-report.csv',
        headers: ['Staff', 'Role', 'Duty status', 'Present', 'Absent', 'Leave', 'Half day', 'Window shifts', 'Window hours', 'Month hours', 'Overtime hours'],
        rows: rows.map((r) => [r.name, r.role, r.status, r.present, r.absent, r.leave, r.halfDay, r.shiftsLogged, r.shiftHoursInWindow, r.hoursMonth, r.overtimeMonth]),
      })}>
      <Grid cols={cols(1, 3, 3)}>
        <StatTile label="Total staff" value={rows.length} hint={`${rows.filter((r) => r.status === 'Punched In').length} on duty now`} tone="primary" icon={(c) => <UserCheck size={16} color={c} />} />
        <StatTile label="Total month hours" value={`${Math.round(totalHours * 10) / 10} h`} hint={windowLabel} tone="info" icon={(c) => <Timer size={16} color={c} />} />
        <StatTile label="Overtime hours" value={`${Math.round(totalOt * 10) / 10} h`} hint="Shifts above 8h" tone="warning" icon={(c) => <Clock size={16} color={c} />} />
      </Grid>

      <Card style={{ marginTop: 12 }}>
        <ListToolbar search={<SearchField value={query} onChange={setQuery} placeholder="Search staff name or role" />} />
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(r) => r.id}
          empty={<EmptyState compact title="No staff attendance" message="Add staff members under People Management to track attendance." />}
          footer={
            rows.length ? (
              <TotalRow
                columns={columns}
                cells={{
                  name: 'Total',
                  p: String(rows.reduce((s, r) => s + r.present, 0)),
                  a: String(rows.reduce((s, r) => s + r.absent, 0)),
                  l: String(rows.reduce((s, r) => s + r.leave, 0)),
                  h: String(rows.reduce((s, r) => s + r.halfDay, 0)),
                  hours: `${Math.round(totalHours * 10) / 10} h`,
                  ot: `${Math.round(totalOt * 10) / 10} h`,
                }}
              />
            ) : null
          }
        />
      </Card>
    </ReportFrame>
  );
}
