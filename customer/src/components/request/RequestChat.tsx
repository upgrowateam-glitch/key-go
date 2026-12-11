import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { CarFront, CheckCircle2, Fuel, Settings2, Sparkles, Users } from 'lucide-react-native';
import { api, API_URL } from '../../lib/api';
import { formatDate, formatINR } from '../../lib/format';
import { joinPhone, phoneProblem, splitPhone, storedPhone } from '../../lib/phone';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import { addDaysYmd, textToYmd, todayYmd, ymdToText } from '../ui/DateCalendar';
import { DateField } from '../ui/DateField';
import { CountryCodeButton, usePhoneValue } from '../kit';
import { AnswerBox, Bot, Chips, Me, Typing } from './chatParts';

/** "+91 9847527321" for reading (the answer is kept as "+919847527321"). */
const showPhone = (p: string) => {
  const s = splitPhone(p);
  return joinPhone(s.country, s.national) || p;
};

export interface FormInfo {
  status: string;
  expiresAt: string;
  prefill: { name?: string; phone?: string };
  company: { name: string; address: string };
  branches: { name: string; city: string; address: string; label: string }[];
  minDriverAge: number;
  today: string;
}

interface Car {
  id: string;
  name: string;
  type: string;
  seats: number;
  transmission: string;
  fuel: string;
  photo?: string;
  pricePerDay: number;
  driverPerDay: number;
  estimate: number;
  term: string;
}

interface Answers {
  name?: string;
  phone?: string;
  /** '' = skipped */
  email?: string;
  dob?: string;
  pickupDate?: string;
  pickupTime?: string;
  returnDate?: string;
  returnTime?: string;
  branch?: string;
  withDriver?: boolean;
  /** id '' = any car, KeyGo to suggest */
  car?: { id: string; name: string; estimate?: number };
  purpose?: string;
  trip?: string;
  licence?: 'Yes' | 'No';
  /** '' = nothing else */
  notes?: string;
}

const STEPS = ['name', 'phone', 'email', 'dob', 'pickupDate', 'pickupTime', 'returnDate', 'returnTime', 'branch', 'driver', 'car', 'purpose', 'trip', 'licence', 'notes'] as const;
type Step = (typeof STEPS)[number];
const TIMES = ['08:00 AM', '10:00 AM', '12:00 PM', '03:00 PM', '06:00 PM'];
const PURPOSES = ['Personal', 'Business', 'Outstation', 'Vacation'];

const answered = (a: Answers, s: Step) => {
  const key = s === 'driver' ? 'withDriver' : s;
  return (a as Record<string, unknown>)[key] !== undefined;
};

/** "9:30 am" → "09:30 AM"; '' when it is not a time. */
function clockText(v: string) {
  const m = /^\s*(\d{1,2})(?:[:.](\d{2}))?\s*([AaPp])\.?\s*[Mm]?\.?\s*$/.exec(v) ?? /^\s*(\d{1,2})[:.](\d{2})\s*$/.exec(v);
  if (!m) return '';
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (min > 59 || h > 23) return '';
  const ap = m[3]?.toUpperCase();
  if (ap === 'P' && h < 12) h += 12;
  if (ap === 'A' && h === 12) h = 0;
  return `${String(h % 12 || 12).padStart(2, '0')}:${String(min).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

const plusDays = (iso: string, n: number) => ymdToText(addDaysYmd(textToYmd(iso)!, n));
const dayCount = (a: Answers) => (a.pickupDate && a.returnDate ? Math.max(1, Math.round((Date.parse(a.returnDate) - Date.parse(a.pickupDate)) / 86_400_000)) : 0);

/**
 * The booking form a customer opens from a link KeyGo sent them: a chat that asks one thing at a time (tap a ready
 * answer or type your own), shows only the cars free on their dates, and sends the request to KeyGo.
 */
export function RequestChat({ token, info }: { token: string; info: FormInfo }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const [a, setA] = useState<Answers>({});
  const [editing, setEditing] = useState<Step | null>(null);
  const [shown, setShown] = useState<Step | 'review' | null>(null);
  const [text, setText] = useState('');
  const [problem, setProblem] = useState('');
  const [phone, setPhone] = useState(info.prefill.phone ?? '');
  const [cars, setCars] = useState<{ key: string; list?: Car[]; error?: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [sendError, setSendError] = useState('');
  const scroll = useRef<ScrollView>(null);
  const input = useRef<TextInput>(null);
  const phoneValue = usePhoneValue(phone, setPhone);

  const current: Step | 'review' = editing ?? STEPS.find((s) => !answered(a, s)) ?? 'review';
  const typing = shown !== current;
  const first = (a.name ?? '').split(/\s+/)[0];
  const days = dayCount(a);
  const latestDob = ymdToText(addDaysYmd(todayYmd(), -365 * 18 - 5));
  const carsKey = `${a.pickupDate}|${a.pickupTime}|${a.returnDate}|${a.returnTime}|${a.withDriver}`;

  // KeyGo "types" for a moment before each question, then the answer box is ready
  useEffect(() => {
    const t = setTimeout(() => {
      setShown(current);
      setTimeout(() => {
        input.current?.focus();
        scroll.current?.scrollToEnd({ animated: true });
      }, 50);
    }, 550);
    return () => clearTimeout(t);
  }, [current]);

  // the cars free on the chosen dates (asked again when the dates or the driver choice change)
  useEffect(() => {
    if (current !== 'car' || cars?.key === carsKey) return;
    let live = true;
    api<Car[]>(`/public/booking-forms/${encodeURIComponent(token)}/cars`, {
      method: 'POST',
      auth: false,
      body: { pickupDate: a.pickupDate, pickupTime: a.pickupTime, returnDate: a.returnDate, returnTime: a.returnTime, withDriver: !!a.withDriver },
    }).then(
      (list) => live && setCars({ key: carsKey, list }),
      (e: Error) => live && setCars({ key: carsKey, error: e.message })
    );
    return () => {
      live = false;
    };
  }, [current, carsKey, cars?.key, token, a.pickupDate, a.pickupTime, a.returnDate, a.returnTime, a.withDriver]);

  const answer = (patch: Partial<Answers>) => {
    setA((prev) => {
      const next = { ...prev, ...patch };
      // new dates or driver choice: the car must be chosen again from the cars free then
      const datesChanged = ['pickupDate', 'pickupTime', 'returnDate', 'returnTime', 'withDriver'].some((k) => k in patch && (patch as Record<string, unknown>)[k] !== (prev as Record<string, unknown>)[k]);
      if (datesChanged && !('car' in patch)) delete next.car;
      if ('pickupDate' in patch && next.returnDate && next.pickupDate && next.returnDate < next.pickupDate) {
        delete next.returnDate;
        delete next.returnTime;
      }
      return next;
    });
    setEditing(null);
    setText('');
    setProblem('');
  };

  const sendText = () => {
    const v = text.trim();
    if (!v) return;
    switch (current) {
      case 'name':
        if (v.length < 2) return setProblem('Please type your full name.');
        return answer({ name: v.slice(0, 80) });
      case 'email':
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return setProblem('That email does not look right. Check it, or tap Skip.');
        return answer({ email: v.slice(0, 120) });
      case 'pickupTime':
      case 'returnTime': {
        const c = clockText(v);
        if (!c) return setProblem('Type a time like 09:30 AM.');
        return answer(current === 'pickupTime' ? { pickupTime: c } : { returnTime: c });
      }
      case 'purpose':
        return answer({ purpose: v.slice(0, 80) });
      case 'trip':
        if (v.length < 2) return setProblem('Tell us a little more about the trip.');
        return answer({ trip: v.slice(0, 200) });
      case 'notes':
        return answer({ notes: v.slice(0, 500) });
    }
  };

  const sendPhone = () => {
    const p = phoneProblem(phone, true);
    if (p) return setProblem(p);
    answer({ phone: storedPhone(phone) ?? phone });
  };

  const submit = async () => {
    setSending(true);
    setSendError('');
    try {
      await api(`/public/booking-forms/${encodeURIComponent(token)}`, {
        method: 'POST',
        auth: false,
        body: {
          name: a.name,
          phone: a.phone,
          email: a.email || undefined,
          dob: a.dob,
          pickupDate: a.pickupDate,
          pickupTime: a.pickupTime,
          returnDate: a.returnDate,
          returnTime: a.returnTime,
          branch: a.branch,
          vehicleId: a.car?.id || undefined,
          withDriver: !!a.withDriver,
          purpose: a.purpose,
          tripReason: a.trip,
          hasLicence: a.licence,
          notes: a.notes || undefined,
        },
      });
      setSent(true);
    } catch (e) {
      setSendError((e as Error).message);
      // the chosen car was just taken: choose again
      if (/just booked/.test((e as Error).message)) setA((p) => ({ ...p, car: undefined }));
    } finally {
      setSending(false);
    }
  };

  const branchOptions = info.branches.length ? info.branches.map((b) => ({ label: b.label })) : [{ label: `${info.company.name} office` }];
  const when = (d?: string, t?: string) => (d ? `${formatDate(d)}${t ? `, ${t}` : ''}` : '');

  /** Each question, the customer's answer as shown in the chat, and how it is answered. */
  const question = (s: Step): string => {
    switch (s) {
      case 'name':
        return `Hi! I am KeyGo's booking assistant. I will ask a few quick questions to book your car. What is your full name?`;
      case 'phone':
        return `Thanks${first ? `, ${first}` : ''}! What is your WhatsApp number? KeyGo will contact you on it.`;
      case 'email':
        return 'Your email address? (optional)';
      case 'dob':
        return `Your date of birth? You must be 18 or older to book${info.minDriverAge > 18 ? ` (${info.minDriverAge}+ to drive yourself)` : ''}.`;
      case 'pickupDate':
        return 'When do you want to pick up the car?';
      case 'pickupTime':
        return 'At what time?';
      case 'returnDate':
        return 'When will you return the car?';
      case 'returnTime':
        return 'And the return time?';
      case 'branch':
        return 'Where will you collect the car?';
      case 'driver':
        return 'Will you drive yourself, or do you want a KeyGo driver?';
      case 'car':
        return `These cars are free from ${when(a.pickupDate, a.pickupTime)} to ${when(a.returnDate, a.returnTime)}. Which one would you like?`;
      case 'purpose':
        return 'What is the rental for? Tap one, or type your own.';
      case 'trip':
        return 'Where are you going, and what is the trip for?';
      case 'licence':
        return 'Do you have a valid driving licence?';
      case 'notes':
        return 'Anything else we should know? (child seat, a question, a special request)';
    }
  };
  const shownAnswer = (s: Step): string => {
    switch (s) {
      case 'name':
        return a.name!;
      case 'phone':
        return showPhone(a.phone!);
      case 'email':
        return a.email || 'Skip';
      case 'dob':
        return formatDate(a.dob!);
      case 'pickupDate':
        return formatDate(a.pickupDate!);
      case 'pickupTime':
        return a.pickupTime!;
      case 'returnDate':
        return formatDate(a.returnDate!);
      case 'returnTime':
        return a.returnTime!;
      case 'branch':
        return a.branch!;
      case 'driver':
        return a.withDriver ? 'With a driver' : 'Self-drive';
      case 'car':
        return a.car!.id ? a.car!.name : 'Any car (suggest one for me)';
      case 'purpose':
        return a.purpose!;
      case 'trip':
        return a.trip!;
      case 'licence':
        return a.licence!;
      case 'notes':
        return a.notes || "No, that's all";
    }
  };

  const widget = (s: Step) => {
    switch (s) {
      case 'name':
        return (
          <>
            {info.prefill.name ? <Chips options={[{ label: info.prefill.name }]} onPick={(v) => answer({ name: v })} /> : null}
            <AnswerBox inputRef={input} value={text} onChangeText={setText} onSend={sendText} placeholder="Your full name" label="Your full name" />
          </>
        );
      case 'phone':
        return (
          <View style={styles.phoneRow}>
            <View style={styles.phoneBox}>
              <CountryCodeButton country={phoneValue.country} onChange={phoneValue.setCountry} />
              <TextInput
                ref={input}
                value={phoneValue.national}
                onChangeText={(t) => {
                  phoneValue.setNational(t);
                  setProblem('');
                }}
                onSubmitEditing={sendPhone}
                keyboardType="phone-pad"
                placeholder={phoneValue.country.iso === 'IN' ? '98765 43210' : 'Phone number'}
                placeholderTextColor={colors.muted}
                accessibilityLabel="WhatsApp number"
                style={styles.phoneInput}
              />
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Send answer" onPress={sendPhone} style={styles.sendBtn}>
              <Text style={styles.sendBtnText}>Send</Text>
            </Pressable>
          </View>
        );
      case 'email':
        return (
          <>
            <Chips options={[{ label: 'Skip' }]} onPick={() => answer({ email: '' })} />
            <AnswerBox inputRef={input} value={text} onChangeText={setText} onSend={sendText} placeholder="name@example.com" label="Email address" keyboardType="email-address" />
          </>
        );
      case 'dob':
        return (
          <View style={styles.indent}>
            <DateField birthday label="Date of birth" value={a.dob ?? ''} onChange={(v) => answer({ dob: v })} max={textToYmd(latestDob)!} placeholder="Choose your date of birth" />
          </View>
        );
      case 'pickupDate': {
        const today = info.today || ymdToText(todayYmd());
        return (
          <>
            <Chips
              options={[
                { label: 'Today', value: today },
                { label: 'Tomorrow', value: plusDays(today, 1) },
                { label: formatDate(plusDays(today, 2)), value: plusDays(today, 2) },
              ]}
              onPick={(v) => answer({ pickupDate: v })}
            />
            <View style={styles.indent}>
              <DateField label="Or choose a date" value="" onChange={(v) => answer({ pickupDate: v })} min={textToYmd(today)!} />
            </View>
          </>
        );
      }
      case 'returnDate':
        return (
          <>
            <Chips
              options={[1, 2, 3, 7].map((n) => ({ label: n === 7 ? '1 week' : `${n} day${n === 1 ? '' : 's'}`, value: plusDays(a.pickupDate!, n) }))}
              onPick={(v) => answer({ returnDate: v })}
            />
            <View style={styles.indent}>
              <DateField label="Or choose a date" value="" onChange={(v) => answer({ returnDate: v })} min={textToYmd(a.pickupDate!)!} rangeFrom={textToYmd(a.pickupDate!)} />
            </View>
          </>
        );
      case 'pickupTime':
      case 'returnTime':
        return (
          <>
            <Chips options={TIMES.map((t) => ({ label: t }))} onPick={(v) => answer(s === 'pickupTime' ? { pickupTime: v } : { returnTime: v })} />
            <AnswerBox inputRef={input} value={text} onChangeText={setText} onSend={sendText} placeholder="Or type a time, e.g. 09:30 AM" label="Time" />
          </>
        );
      case 'branch':
        return <Chips options={branchOptions} onPick={(v) => answer({ branch: v })} />;
      case 'driver':
        return (
          <Chips
            options={[
              { label: 'Self-drive', value: 'no' },
              { label: 'With a driver', value: 'yes' },
            ]}
            onPick={(v) => answer({ withDriver: v === 'yes' })}
          />
        );
      case 'car':
        return <CarList cars={cars?.key === carsKey ? cars : null} days={days} withDriver={!!a.withDriver} onPick={(car) => answer({ car })} onChangeDates={() => setEditing('pickupDate')} />;
      case 'purpose':
        return (
          <>
            <Chips options={PURPOSES.map((p) => ({ label: p }))} onPick={(v) => answer({ purpose: v })} />
            <AnswerBox inputRef={input} value={text} onChangeText={setText} onSend={sendText} placeholder="Or type your own" label="Purpose of the rental" />
          </>
        );
      case 'trip':
        return <AnswerBox inputRef={input} value={text} onChangeText={setText} onSend={sendText} placeholder="e.g. Trip to Hyderabad with family" label="Where are you going" />;
      case 'licence':
        return (
          <Chips
            options={[{ label: 'Yes' }, { label: 'No' }]}
            onPick={(v) => answer({ licence: v as 'Yes' | 'No' })}
          />
        );
      case 'notes':
        return (
          <>
            <Chips options={[{ label: "No, that's all" }]} onPick={() => answer({ notes: '' })} />
            <AnswerBox inputRef={input} value={text} onChangeText={setText} onSend={sendText} placeholder="Type here" label="Anything else" />
          </>
        );
    }
  };

  const done = STEPS.filter((s) => answered(a, s)).length;
  const showUntil = STEPS.indexOf(current as Step);

  if (sent) {
    return (
      <View style={styles.sent}>
        <CheckCircle2 size={44} color={colors.success} />
        <Text style={styles.sentTitle}>Request sent</Text>
        <Text style={styles.sentText}>
          Thank you{first ? `, ${first}` : ''}! KeyGo will check your request and contact you on WhatsApp ({a.phone}). Your booking is confirmed only after KeyGo confirms it.
        </Text>
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.progressTrack} accessibilityLabel={`${done} of ${STEPS.length} answered`}>
        <View style={[styles.progressFill, { width: `${Math.round((done / STEPS.length) * 100)}%` }]} />
      </View>
      <ScrollView ref={scroll} style={{ flex: 1 }} contentContainerStyle={styles.chat} keyboardShouldPersistTaps="handled" onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}>
        {STEPS.map((s, i) => {
          if (current !== 'review' && i > showUntil) return null;
          if (s === current) {
            return (
              <View key={s} style={styles.turn}>
                {typing ? <Typing /> : <Bot>{question(s)}</Bot>}
                {!typing ? widget(s) : null}
                {problem && !typing ? <Text style={styles.problem}>{problem}</Text> : null}
                {editing ? (
                  <Pressable onPress={() => setEditing(null)} style={styles.indent}>
                    <Text style={styles.link}>Keep my earlier answer</Text>
                  </Pressable>
                ) : null}
              </View>
            );
          }
          if (!answered(a, s) || (editing && i > showUntil)) return null;
          return (
            <View key={s} style={styles.turn}>
              <Bot>{question(s)}</Bot>
              <Me text={shownAnswer(s)} onEdit={() => setEditing(s)} />
              {s === 'licence' && a.licence === 'No' && !a.withDriver ? (
                <Bot>You need a valid driving licence to drive yourself. KeyGo can talk to you about a car with a driver.</Bot>
              ) : null}
            </View>
          );
        })}

        {current === 'review' ? (
          <View style={styles.turn}>
            {typing ? (
              <Typing />
            ) : (
              <>
                <Bot>Here is your request. Tap any answer above to change it, then send it to KeyGo.</Bot>
                <View style={[styles.summary, styles.indent]}>
                  <Line label="Name" value={a.name!} />
                  <Line label="WhatsApp" value={showPhone(a.phone!)} />
                  <Line label="Pickup" value={`${when(a.pickupDate, a.pickupTime)} · ${a.branch}`} />
                  <Line label="Return" value={when(a.returnDate, a.returnTime)} />
                  <Line label="Car" value={`${shownAnswer('car')}${a.withDriver ? ' · with driver' : ''}`} />
                  <Line label="Trip" value={`${a.trip} · ${a.purpose}`} />
                  {a.car?.estimate ? (
                    <View style={styles.estimate}>
                      <Text style={styles.estimateLabel}>Estimated total ({days} day{days === 1 ? '' : 's'}, incl. GST)</Text>
                      <Text style={styles.estimateValue}>{formatINR(a.car.estimate)}</Text>
                      <Text style={styles.estimateNote}>KeyGo confirms the final price. A refundable deposit is collected at pickup.</Text>
                    </View>
                  ) : null}
                </View>
                {sendError ? <Text style={styles.problem}>{sendError}</Text> : null}
                <Pressable accessibilityRole="button" onPress={() => void submit()} disabled={sending} style={[styles.submit, sending && { opacity: 0.6 }]}>
                  {sending ? <ActivityIndicator color={colors.onPrimary} /> : <Text style={styles.submitText}>Send request</Text>}
                </Pressable>
              </>
            )}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.line}>
      <Text style={styles.lineLabel}>{label}</Text>
      <Text style={styles.lineValue}>{value}</Text>
    </View>
  );
}

function CarList({
  cars,
  days,
  withDriver,
  onPick,
  onChangeDates,
}: {
  cars: { list?: Car[]; error?: string } | null;
  days: number;
  withDriver: boolean;
  onPick: (car: { id: string; name: string; estimate?: number }) => void;
  onChangeDates: () => void;
}) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const list = cars?.list;
  const any = (
    <Pressable accessibilityRole="button" onPress={() => onPick({ id: '', name: 'Any car' })} style={[styles.car, { alignItems: 'center' }]}>
      <View style={[styles.carPhoto, { alignItems: 'center', justifyContent: 'center' }]}>
        <Sparkles size={26} color={colors.primaryText} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.carName}>Any car</Text>
        <Text style={styles.carMeta}>Suggest one for me. KeyGo will choose a good car for your trip.</Text>
      </View>
    </Pressable>
  );
  if (!cars) return <ActivityIndicator color={colors.primary} style={{ marginLeft: 36, alignSelf: 'flex-start' }} />;
  if (cars.error) {
    return (
      <View style={styles.indent}>
        <Text style={styles.problem}>{cars.error}</Text>
        <Pressable onPress={onChangeDates}>
          <Text style={styles.link}>Change the dates</Text>
        </Pressable>
      </View>
    );
  }
  return (
    <View style={[styles.indent, { gap: 10 }]}>
      {!list?.length ? (
        <View style={{ gap: 6 }}>
          <Text style={styles.carMeta}>Sorry, no cars are free on these dates.</Text>
          <Pressable onPress={onChangeDates}>
            <Text style={styles.link}>Change the dates</Text>
          </Pressable>
        </View>
      ) : null}
      {list?.map((c) => (
        <Pressable key={c.id} accessibilityRole="button" accessibilityLabel={`${c.name}, ${formatINR(c.pricePerDay)} per day`} onPress={() => onPick({ id: c.id, name: c.name, estimate: c.estimate })} style={styles.car}>
          {c.photo ? (
            <Image source={{ uri: c.photo.startsWith('/') ? `${API_URL}${c.photo}` : c.photo }} style={styles.carPhoto} resizeMode="cover" />
          ) : (
            <View style={[styles.carPhoto, { alignItems: 'center', justifyContent: 'center' }]}>
              <CarFront size={28} color={colors.muted} />
            </View>
          )}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.carName} numberOfLines={1}>
              {c.name}
            </Text>
            <View style={styles.specs}>
              <Spec icon={<Users size={12} color={colors.muted} />} text={`${c.seats} seats`} />
              <Spec icon={<Settings2 size={12} color={colors.muted} />} text={c.transmission} />
              <Spec icon={<Fuel size={12} color={colors.muted} />} text={c.fuel} />
            </View>
            <Text style={styles.carPrice}>
              {formatINR(c.pricePerDay)}/day{withDriver ? ` + driver ${formatINR(c.driverPerDay)}/day` : ''}
            </Text>
            <Text style={styles.carMeta}>
              About {formatINR(c.estimate)} for {days} day{days === 1 ? '' : 's'}, incl. GST
            </Text>
          </View>
        </Pressable>
      ))}
      {any}
    </View>
  );
}

function Spec({ icon, text }: { icon: React.ReactNode; text: string }) {
  const styles = useThemedStyles(makeStyles);
  if (!text) return null;
  return (
    <View style={styles.spec}>
      {icon}
      <Text style={styles.specText}>{text}</Text>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    progressTrack: { height: 4, backgroundColor: colors.line, borderRadius: 2, marginHorizontal: 16, overflow: 'hidden' },
    progressFill: { height: 4, backgroundColor: colors.primary, borderRadius: 2 },
    chat: { padding: 16, paddingBottom: 120, gap: 14 },
    turn: { gap: 8 },
    indent: { marginLeft: 36 },
    phoneRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginLeft: 36 },
    phoneBox: { flex: 1, flexDirection: 'row', alignItems: 'center', minHeight: 46, borderWidth: 1, borderColor: colors.line, borderRadius: 23, paddingLeft: 12, backgroundColor: colors.card },
    phoneInput: { flex: 1, minWidth: 0, paddingHorizontal: 8, color: colors.txt, fontSize: 15, minHeight: 44 },
    sendBtn: { height: 46, paddingHorizontal: 18, borderRadius: 23, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
    sendBtnText: { color: colors.onPrimary, fontWeight: '800', fontSize: 14 },
    problem: { color: colors.danger, fontSize: 13, marginLeft: 36 },
    link: { color: colors.primaryText, fontSize: 13.5, fontWeight: '700', marginTop: 2 },
    car: { flexDirection: 'row', gap: 12, padding: 10, borderRadius: 16, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card },
    carPhoto: { width: 92, height: 68, borderRadius: 12, backgroundColor: colors.bg },
    carName: { color: colors.txt, fontSize: 15, fontWeight: '800' },
    specs: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 3 },
    spec: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    specText: { color: colors.muted, fontSize: 12 },
    carPrice: { color: colors.primaryText, fontSize: 13.5, fontWeight: '800', marginTop: 5 },
    carMeta: { color: colors.muted, fontSize: 12.5, marginTop: 1 },
    summary: { backgroundColor: colors.card, borderRadius: 16, borderWidth: 1, borderColor: colors.line, padding: 14, gap: 8 },
    line: { flexDirection: 'row', gap: 10 },
    lineLabel: { width: 78, color: colors.muted, fontSize: 13 },
    lineValue: { flex: 1, color: colors.txt, fontSize: 13.5, fontWeight: '600' },
    estimate: { marginTop: 6, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.line },
    estimateLabel: { color: colors.muted, fontSize: 12.5 },
    estimateValue: { color: colors.txt, fontSize: 24, fontWeight: '800', marginTop: 2 },
    estimateNote: { color: colors.muted, fontSize: 12, marginTop: 4 },
    submit: { marginLeft: 36, height: 50, borderRadius: 25, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
    submitText: { color: colors.onPrimary, fontSize: 16, fontWeight: '800' },
    sent: { alignItems: 'center', gap: 10, padding: 28 },
    sentTitle: { color: colors.txt, fontSize: 22, fontWeight: '800' },
    sentText: { color: colors.muted, fontSize: 15, lineHeight: 22, textAlign: 'center' },
  });
