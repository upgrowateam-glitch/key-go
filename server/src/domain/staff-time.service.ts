import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { isIsoDate, todayIst } from '../common/dates';
import { wallNow } from './booking-rules';
import { FINANCE_BOOK_KEY } from './finance-book';
import type { Json } from './mappers';
import { StoreService } from './store.service';

const STAFF = 'staffPunches';
const DAYS = 'staffAttendance';
export const SETTING_ATTENDANCE_RULES = 'people.attendanceRules';
const PAYOUTS_KEY = 'people.payouts';

export interface AttendanceRules {
  /** Minutes after the shift start before a punch-in counts as late. */
  lateGraceMinutes: number;
  /** A day with fewer hours than this is a half day. */
  halfDayHours: number;
  /** Overtime pay per hour when the staff member has no rate of their own. */
  defaultOvertimeRate: number;
}
export const DEFAULT_ATTENDANCE_RULES: AttendanceRules = { lateGraceMinutes: 10, halfDayHours: 4.5, defaultOvertimeRate: 150 };

/** P present, H half day, A absent, L leave, W weekly off (the marks the portal shows). */
type Mark = 'P' | 'H' | 'A' | 'L' | 'W';
const MARKS: Mark[] = ['P', 'H', 'A', 'L', 'W'];

const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const num = (v: unknown, fallback: number, max = 1_000_000) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= max ? n : fallback;
};
const round1 = (n: number) => Math.round(n * 10) / 10;
const MONTH = /^\d{4}-\d{2}$/;
/** Wall-clock India time → "9:05 AM" */
const clock = (d: Date) => {
  const h = d.getUTCHours();
  return `${h % 12 === 0 ? 12 : h % 12}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
/** "09:00 – 18:00" → [540, 1080] minutes, or null */
export const parseShift = (shift: unknown) => {
  const m = /^\s*(\d{1,2}):(\d{2})\s*[–—-]\s*(\d{1,2}):(\d{2})\s*$/.exec(String(shift ?? ''));
  if (!m) return null;
  const [a, b, c, d] = m.slice(1).map(Number);
  const start = a * 60 + b;
  const end = c * 60 + d;
  return end > start ? { start, end, hours: (end - start) / 60 } : null;
};
const daysIn = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();

/**
 * Level 11 staff time on the server: duty punch-in and punch-out with the server's clock (pressed by an admin, as the
 * owner decided), one attendance record per person per day (late arrival against their shift, early leave, half day),
 * hours and overtime beyond the person's own shift, manual corrections with a reason, and monthly payroll paid once.
 * The staff record keeps a summary for the current month so the existing screens show it.
 */
@Injectable()
export class StaffTimeService {
  constructor(private readonly store: StoreService) {}

  async rules(): Promise<AttendanceRules> {
    const r = obj(await this.store.setting<Json>(SETTING_ATTENDANCE_RULES, {}));
    const d = DEFAULT_ATTENDANCE_RULES;
    return { lateGraceMinutes: num(r.lateGraceMinutes, d.lateGraceMinutes, 600), halfDayHours: num(r.halfDayHours, d.halfDayHours, 24), defaultOvertimeRate: num(r.defaultOvertimeRate, d.defaultOvertimeRate, 100_000) };
  }

  private async staff(id: string) {
    const s = await this.store.get(STAFF, id);
    if (!s) throw new NotFoundException('Staff member not found.');
    return s;
  }

  private dayId = (staffId: string, date: string) => `${staffId}--${date}`;

  /** Duty punch: in when out, out when in. The time is the server's (India time), not the device's. */
  async punch(staffId: string, by: string) {
    return this.store.withLock(`punch:${staffId}`, async () => {
      const s = await this.staff(staffId);
      const rules = await this.rules();
      const now = wallNow();
      const today = now.toISOString().slice(0, 10);
      const shift = parseShift(s.shift);
      const open = s.status === 'Punched In' && s.openDay ? await this.store.get(DAYS, String(s.openDay)) : null;

      if (!open) {
        const existing = await this.store.get(DAYS, this.dayId(staffId, today));
        if (existing?.outAt) throw new BadRequestException(`${s.staffName} already punched out today. Correct the day in Attendance if needed.`);
        const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
        const lateMinutes = shift ? Math.max(0, minutes - shift.start) : 0;
        const day = {
          staffId,
          staffName: s.staffName,
          date: today,
          inAt: now.toISOString(),
          inLabel: clock(now),
          mark: 'P',
          lateMinutes,
          late: lateMinutes > rules.lateGraceMinutes,
          punchedInBy: by,
        };
        await this.store.put(DAYS, this.dayId(staffId, today), day);
        await this.store.put(STAFF, staffId, { ...s, status: 'Punched In', punchIn: day.inLabel, punchOut: undefined, openDay: this.dayId(staffId, today) });
        await this.refresh(staffId);
        return { staff: await this.staff(staffId), day, action: 'in' as const };
      }

      const inAt = new Date(String(open.inAt));
      const hours = round1(Math.max(0, (now.getTime() - inAt.getTime()) / 3_600_000));
      const shiftHours = shift?.hours ?? 8;
      const overtime = round1(Math.max(0, hours - shiftHours));
      const outMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
      const sameDay = now.toISOString().slice(0, 10) === open.date;
      const earlyMinutes = shift && sameDay ? Math.max(0, shift.end - outMinutes) : 0;
      const day = {
        ...open,
        outAt: now.toISOString(),
        outLabel: clock(now),
        hours,
        overtime,
        earlyLeaveMinutes: earlyMinutes,
        earlyLeave: earlyMinutes > rules.lateGraceMinutes,
        mark: hours < rules.halfDayHours ? 'H' : 'P',
        punchedOutBy: by,
      };
      await this.store.put(DAYS, String(open.id), day);
      await this.store.put(STAFF, staffId, { ...s, status: 'Punched Out', punchOut: day.outLabel, hoursWorked: hours, openDay: undefined });
      await this.refresh(staffId);
      return { staff: await this.staff(staffId), day, action: 'out' as const };
    });
  }

  /** Corrects or marks a day (present, half day, absent, leave, weekly off), with a reason kept in the day's history. */
  async correct(staffId: string, body: Json, by: string) {
    const s = await this.staff(staffId);
    const date = String(body.date ?? '');
    const mark = String(body.mark ?? '') as Mark;
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
    if (!isIsoDate(date)) throw new BadRequestException('Choose the day.');
    if (!MARKS.includes(mark)) throw new BadRequestException('Choose present, half day, absent, leave or weekly off.');
    const today = todayIst();
    if (date > today && (mark === 'P' || mark === 'H')) throw new BadRequestException('Only leave or a weekly off can be marked ahead.');
    if (reason.length < 3) throw new BadRequestException('Give a reason for the change.');
    const id = this.dayId(staffId, date);
    const before = await this.store.get(DAYS, id);
    if (before && before.inAt && !before.outAt && (mark === 'A' || mark === 'L' || mark === 'W')) {
      throw new BadRequestException(`${s.staffName} is punched in on that day. Punch out first.`);
    }
    const history = [...(((before?.history as Json[]) ?? []).slice(-9)), { from: before?.mark ?? null, to: mark, reason, by, at: new Date().toISOString() }];
    const day = {
      ...(before ?? { staffId, staffName: s.staffName, date }),
      mark,
      // Absent, leave and weekly off carry no hours
      ...(mark === 'A' || mark === 'L' || mark === 'W' ? { hours: 0, overtime: 0 } : {}),
      corrected: true,
      history,
    };
    await this.store.put(DAYS, id, day);
    await this.refresh(staffId);
    return { staff: await this.staff(staffId), day };
  }

  /** Rebuilds the staff record's summary for the current month (marks, hours, overtime). */
  async refresh(staffId: string) {
    const s = await this.store.get(STAFF, staffId);
    if (!s) return;
    const month = todayIst().slice(0, 7);
    const sum = await this.summary(staffId, month);
    await this.store.put(STAFF, staffId, { ...s, attendance: sum.marks.map((m) => m ?? ''), hoursThisMonth: sum.hours, overtimeHours: sum.overtime, lateDaysThisMonth: sum.late, summaryMonth: month });
  }

  private async summary(staffId: string, month: string) {
    const days = (await this.store.listWhere(DAYS, (d) => d.staffId === staffId && String(d.date).startsWith(month))) as Json[];
    const marks: (Mark | null)[] = Array.from({ length: daysIn(month) }, () => null);
    for (const d of days) marks[Number(String(d.date).slice(8, 10)) - 1] = (d.mark as Mark) ?? null;
    const count = (m: Mark) => marks.filter((x) => x === m).length;
    return {
      marks,
      present: count('P'),
      half: count('H'),
      absent: count('A'),
      leave: count('L'),
      off: count('W'),
      late: days.filter((d) => d.late).length,
      earlyLeave: days.filter((d) => d.earlyLeave).length,
      hours: round1(days.reduce((t, d) => t + (Number(d.hours) || 0), 0)),
      overtime: round1(days.reduce((t, d) => t + (Number(d.overtime) || 0), 0)),
      days: days.sort((a, b) => String(a.date).localeCompare(String(b.date))),
    };
  }

  /** Every staff member's attendance for a month. */
  async month(monthIn: unknown) {
    const month = MONTH.test(String(monthIn ?? '')) ? String(monthIn) : todayIst().slice(0, 7);
    const staff = await this.store.list(STAFF);
    if (month === todayIst().slice(0, 7)) for (const s of staff) if (s.summaryMonth !== month) await this.refresh(String(s.id));
    const rows = [];
    for (const s of staff) rows.push({ staffId: s.id, staffName: s.staffName, role: s.role, shift: s.shift, ...(await this.summary(String(s.id), month)) });
    return { month, days: daysIn(month), rules: await this.rules(), rows };
  }

  // ---------------------------------------------------------------- payroll

  /** Pay for a month: base + allowance + overtime hours × rate − deductions (overtime from the attendance records). */
  async payroll(monthIn: unknown) {
    const month = MONTH.test(String(monthIn ?? '')) ? String(monthIn) : todayIst().slice(0, 7);
    const rules = await this.rules();
    const payouts = ((await this.store.setting<Json[]>(PAYOUTS_KEY, [])) ?? []) as Json[];
    const staff = await this.store.list(STAFF);
    const rows = [];
    for (const s of staff) {
      const sum = await this.summary(String(s.id), month);
      const base = num(s.baseSalary, 0);
      const allowance = num(s.tripAllowance, 0);
      const deductions = num(s.deductions, 0);
      const rate = s.otRatePerHour !== undefined && s.otRatePerHour !== null && s.otRatePerHour !== '' ? num(s.otRatePerHour, rules.defaultOvertimeRate) : rules.defaultOvertimeRate;
      const overtimePay = Math.round(sum.overtime * rate);
      const paid = payouts.find((p) => p.personId === s.id && p.month === month);
      rows.push({
        staffId: s.id,
        staffName: s.staffName,
        role: s.role,
        base,
        allowance,
        overtimeHours: sum.overtime,
        overtimeRate: rate,
        overtimePay,
        deductions,
        net: Math.max(0, base + allowance + overtimePay - deductions),
        present: sum.present,
        half: sum.half,
        absent: sum.absent,
        leave: sum.leave,
        late: sum.late,
        hours: sum.hours,
        paid: paid ? { amount: paid.amount, txnRef: paid.txnRef, paidOn: paid.paidOn } : null,
      });
    }
    return { month, rows };
  }

  /** Records a month's salary as paid, once, and posts it to Billing as Salary. */
  async pay(staffId: string, monthIn: unknown, by: string) {
    const month = String(monthIn ?? '');
    if (!MONTH.test(month)) throw new BadRequestException('Choose the month.');
    if (month > todayIst().slice(0, 7)) throw new BadRequestException('A future month cannot be paid.');
    const row = (await this.payroll(month)).rows.find((r) => r.staffId === staffId);
    if (!row) throw new NotFoundException('Staff member not found.');
    if (row.paid) throw new BadRequestException(`${row.staffName}'s salary for ${month} is already paid (${row.paid.txnRef}).`);
    if (row.net <= 0) throw new BadRequestException('Nothing to pay: set the salary first.');
    const txnRef = `SAL/${month.replace('-', '')}/${String(staffId).slice(-5).toUpperCase()}`;
    const date = todayIst();
    await this.store.withLock(PAYOUTS_KEY, async () => {
      const payouts = ((await this.store.setting<Json[]>(PAYOUTS_KEY, [])) ?? []) as Json[];
      if (payouts.some((p) => p.personId === staffId && p.month === month)) throw new BadRequestException('Already paid.');
      await this.store.saveSetting(PAYOUTS_KEY, [{ personId: staffId, month, amount: row.net, txnRef, paidOn: date, by, breakdown: row }, ...payouts], by);
    });
    await this.store.withLock(FINANCE_BOOK_KEY, async () => {
      const book = obj(await this.store.setting<Json>(FINANCE_BOOK_KEY, {}));
      const entry = { id: `LED-${txnRef.replace(/\//g, '')}`, date, category: 'Salary', direction: 'out', amount: row.net, reference: `${row.staffName} · ${txnRef}`, session: true };
      await this.store.saveSetting(FINANCE_BOOK_KEY, { ...book, ledgerExtras: [entry, ...(((book.ledgerExtras as Json[]) ?? []).filter((e) => e.id !== entry.id))] }, by);
    });
    return { paid: { amount: row.net, txnRef, paidOn: date }, row };
  }

  /** Keeps the punch and summary fields the server owns when the portal saves a staff record (profile, shift and pay can change). */
  async protect(id: string, body: Json): Promise<Json> {
    const before = await this.store.get(STAFF, id);
    if (!before) return body;
    const keep = ['status', 'punchIn', 'punchOut', 'hoursWorked', 'hoursThisMonth', 'overtimeHours', 'attendance', 'openDay', 'lateDaysThisMonth', 'summaryMonth'];
    return { ...body, ...Object.fromEntries(keep.filter((k) => k in before).map((k) => [k, before[k]])) };
  }
}
