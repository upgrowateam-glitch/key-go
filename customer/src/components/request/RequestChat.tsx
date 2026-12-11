import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { CarFront, CheckCircle2, Fuel, Settings2, Sparkles, Users } from 'lucide-react-native';
import { api, API_URL } from '../../lib/api';
import { formatDate, formatINR } from '../../lib/format';
import { joinPhone, phoneProblem, splitPhone, storedPhone } from '../../lib/phone';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';
import { addDaysYmd, textToYmd, todayYmd, ymdToText } from '../ui/DateCalendar';
import { DateField } from '../ui/DateField';
import { CountryCodeButton, usePhoneValue } from '../kit';
import { AnswerBox, Bot, ChatBackdrop, Chips, InDock, Me, Typing } from './chatParts';
import { DocumentsStep, type DocSlot } from './DocumentsStep';
import { MorePapers, PhotoAsk, type ReadDetails } from './PhotoAsk';
import { aadhaarValid } from '../../lib/aadhaar';
import { FLEET_PHOTOS } from '../../data/fleetPhotos';

/** The uploaded photo, else the stock picture of the model (as the app shows it). */
const photoOf = (c: { photo?: string; photoKey?: string }) =>
  c.photo ? { uri: c.photo.startsWith('/') ? `${API_URL}${c.photo}` : c.photo } : c.photoKey ? FLEET_PHOTOS[c.photoKey] : undefined;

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
  /** Set when the answers were already sent and the customer is adding documents. */
  name?: string;
  documents?: DocSlot[];
}

interface Car {
  id: string;
  name: string;
  type: string;
  seats: number;
  transmission: string;
  fuel: string;
  photo?: string;
  /** Stock picture of the model shipped with the app, used when no photo was uploaded. */
  photoKey?: string;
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
  /** '' = skipped */
  altPhone?: string;
  /** '' = skipped */
  fatherName?: string;
  bloodGroup?: string;
  category?: 'Regional' | 'Abroad';
  address?: string;
  presentAddress?: string;
  pinCode?: string;
  dlNumber?: string;
  dlExpiry?: string;
  /** '' = skipped (then no relation or phone is asked) */
  careOfName?: string;
  careOfRelation?: string;
  /** '' = skipped */
  careOfPhone?: string;
  /** 'added' once the photo is sent */
  idPhoto?: string;
  /** '' = skipped (another ID was used) */
  aadhaarNo?: string;
  dlPhoto?: string;
  selfie?: string;
  /** Optional papers added at the end (kinds); [] = none */
  morePapers?: string[];
}

const STEPS = [
  'name',
  'phone',
  'altPhone',
  'email',
  'idPhoto',
  'aadhaarNo',
  'dob',
  'fatherName',
  'bloodGroup',
  'category',
  'address',
  'presentAddress',
  'pinCode',
  'pickupDate',
  'pickupTime',
  'returnDate',
  'returnTime',
  'branch',
  'driver',
  'car',
  'purpose',
  'trip',
  'licence',
  'dlPhoto',
  'dlNumber',
  'dlExpiry',
  'careOfName',
  'careOfRelation',
  'careOfPhone',
  'notes',
  'selfie',
  'morePapers',
] as const;
type Step = (typeof STEPS)[number];
const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-', "I don't know"];
const RELATIONS = ['Father', 'Mother', 'Spouse', 'Brother', 'Sister', 'Friend'];
const SAME_ADDRESS = 'Same as address';

/** Questions that are only asked after some answers (licence details, care-of relation and phone). */
const applies = (a: Answers, s: Step) => {
  if (s === 'dlPhoto' || s === 'dlNumber' || s === 'dlExpiry') return a.licence === 'Yes';
  if (s === 'careOfRelation' || s === 'careOfPhone') return !!a.careOfName;
  return true;
};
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
  const insets = useSafeAreaInsets();
  const input = useRef<TextInput>(null);
  const phoneValue = usePhoneValue(phone, setPhone);

  const [read, setRead] = useState<ReadDetails>({});
  const [docs] = useState<DocSlot[] | null>(info.status === 'Documents' ? (info.documents ?? []) : null);
  const steps = STEPS.filter((s) => applies(a, s));
  const current: Step | 'review' = editing ?? steps.find((s) => !answered(a, s)) ?? 'review';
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
      // answers that no longer apply are dropped
      if (next.licence !== 'Yes') {
        delete next.dlPhoto;
        delete next.dlNumber;
        delete next.dlExpiry;
      }
      if (!next.careOfName) {
        delete next.careOfRelation;
        delete next.careOfPhone;
      }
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
      case 'fatherName':
        if (v.length < 2) return setProblem("Please type your father's name, or tap Skip.");
        return answer({ fatherName: v.slice(0, 80) });
      case 'bloodGroup':
        return answer({ bloodGroup: v.toUpperCase().replace(/\s/g, '').replace('VE', '').slice(0, 20) });
      case 'address':
        if (v.length < 5) return setProblem('Please type your full address.');
        return answer({ address: v.slice(0, 300) });
      case 'presentAddress':
        if (v.length < 5) return setProblem('Please type the full address, or tap "Same as above".');
        return answer({ presentAddress: v.slice(0, 300) });
      case 'pinCode': {
        const pin = v.toUpperCase();
        if (a.category === 'Abroad' ? !/^[A-Z0-9 -]{3,10}$/.test(pin) : !/^\d{6}$/.test(pin)) return setProblem(a.category === 'Abroad' ? 'Type your postal code.' : 'Type the 6-digit PIN code.');
        return answer({ pinCode: pin });
      }
      case 'dlNumber': {
        const dl = v.toUpperCase();
        if (!/^[A-Z0-9][A-Z0-9 /-]{4,29}$/.test(dl)) return setProblem('Type the licence number as printed on your licence.');
        return answer({ dlNumber: dl });
      }
      case 'careOfName':
        if (v.length < 2) return setProblem('Type their name, or tap Skip.');
        return answer({ careOfName: v.slice(0, 80) });
      case 'careOfRelation':
        return answer({ careOfRelation: v.slice(0, 40) });
      case 'branch':
        if (v.length < 3) return setProblem('Type the place where you want to collect the car.');
        return answer({ branch: v.slice(0, 160) });
      case 'aadhaarNo': {
        const digits = v.replace(/\D/g, '');
        if (!aadhaarValid(digits)) return setProblem('That is not a valid 12-digit Aadhaar number. Check it, or tap Skip.');
        return answer({ aadhaarNo: `${digits.slice(0, 4)} ${digits.slice(4, 8)} ${digits.slice(8)}` });
      }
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
          altPhone: a.altPhone || undefined,
          fatherName: a.fatherName || undefined,
          bloodGroup: a.bloodGroup,
          category: a.category,
          address: a.address,
          presentAddress: a.presentAddress,
          pinCode: a.pinCode,
          dlNumber: a.dlNumber,
          dlExpiry: a.dlExpiry,
          careOfName: a.careOfName || undefined,
          careOfRelation: a.careOfRelation,
          careOfPhone: a.careOfPhone || undefined,
          aadhaarNo: a.aadhaarNo || undefined,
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
        return read.dob && read.dob <= latestDob ? `Your date of birth? I read ${formatDate(read.dob)} from your ID: tap it if it is correct.` : `Your date of birth? You must be 18 or older to book${info.minDriverAge > 18 ? ` (${info.minDriverAge}+ to drive yourself)` : ''}.`;
      case 'pickupDate':
        return 'When do you want to pick up the car?';
      case 'pickupTime':
        return 'At what time?';
      case 'returnDate':
        return 'When will you return the car?';
      case 'returnTime':
        return 'And the return time?';
      case 'branch':
        return 'Where will you collect the car? Tap a KeyGo branch, or type another place.';
      case 'idPhoto':
        return 'Please take a photo of the front of your Aadhaar card (or another government ID). I will read the details from it.';
      case 'aadhaarNo':
        return read.aadhaarNo ? 'I read this Aadhaar number from your photo. Tap it if it is correct, or type the right number.' : 'Your Aadhaar number? (tap Skip if you sent another ID)';
      case 'dlPhoto':
        return 'Please take a photo of the front of your driving licence. I will read the number and expiry date from it.';
      case 'selfie':
        return 'Last thing: take a selfie, so KeyGo can match you with your ID. Face the camera in good light, no cap or sunglasses.';
      case 'morePapers':
        return 'Do you want to add the back of your ID or licence, or an address proof? (optional)';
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
      case 'altPhone':
        return 'Another phone number we can call if WhatsApp does not reach you? (optional)';
      case 'fatherName':
        return "Your father's name? (optional)";
      case 'bloodGroup':
        return 'Your blood group? (kept only for emergencies)';
      case 'category':
        return 'Which category are you in?';
      case 'address':
        return 'Your permanent address? (house, street, place, district)';
      case 'presentAddress':
        return 'Where are you staying now?';
      case 'pinCode':
        return a.category === 'Abroad' ? 'The postal code of your address?' : 'The PIN code of your address?';
      case 'dlNumber':
        return read.dlNumber ? 'I read this licence number from your photo. Tap it if it is correct, or type the right number.' : 'Your driving licence number?';
      case 'dlExpiry':
        return read.dlExpiry ? `Your licence is valid till ${formatDate(read.dlExpiry)}? Tap it if correct, or choose the right date.` : 'When does your licence expire? (the "Valid till" date)';
      case 'careOfName':
        return 'Someone we can contact in an emergency (care of)? Type their name, or tap Skip.';
      case 'careOfRelation':
        return `How is ${a.careOfName} related to you?`;
      case 'careOfPhone':
        return `${a.careOfName}'s phone number?`;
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
      case 'altPhone':
        return a.altPhone ? showPhone(a.altPhone) : 'Skip';
      case 'fatherName':
        return a.fatherName || 'Skip';
      case 'bloodGroup':
        return a.bloodGroup!;
      case 'category':
        return a.category!;
      case 'address':
        return a.address!;
      case 'presentAddress':
        return a.presentAddress === SAME_ADDRESS ? 'Same as above' : a.presentAddress!;
      case 'pinCode':
        return a.pinCode!;
      case 'dlNumber':
        return a.dlNumber!;
      case 'dlExpiry':
        return formatDate(a.dlExpiry!);
      case 'careOfName':
        return a.careOfName || 'Skip';
      case 'careOfRelation':
        return a.careOfRelation!;
      case 'careOfPhone':
        return a.careOfPhone ? showPhone(a.careOfPhone) : 'Skip';
      case 'idPhoto':
        return 'ID photo sent';
      case 'aadhaarNo':
        return a.aadhaarNo ? `XXXX XXXX ${a.aadhaarNo.slice(-4)}` : 'Skip';
      case 'dlPhoto':
        return 'Licence photo sent';
      case 'selfie':
        return 'Selfie sent';
      case 'morePapers':
        return a.morePapers?.length ? `${a.morePapers.length} more paper${a.morePapers.length === 1 ? '' : 's'} sent` : 'No, that is all';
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
          <>
            {read.dob && read.dob <= latestDob ? <Chips options={[{ label: formatDate(read.dob), value: read.dob }]} onPick={(v) => answer({ dob: v })} /> : null}
          <View>
            <DateField birthday label="Date of birth" value={a.dob ?? ''} onChange={(v) => answer({ dob: v })} max={textToYmd(latestDob)!} placeholder="Choose your date of birth" />
          </View>
          </>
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
            <View>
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
            <View>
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
        return (
          <>
            <Chips options={branchOptions} onPick={(v) => answer({ branch: v })} />
            <AnswerBox inputRef={input} value={text} onChangeText={setText} onSend={sendText} placeholder="Or type a place, e.g. Kannur railway station" label="Pickup place" />
          </>
        );
      case 'idPhoto':
        return <PhotoAsk token={token} kind="id_front" reading onDone={(r) => { setRead((p) => ({ ...p, ...r })); answer({ idPhoto: 'added' }); }} />;
      case 'aadhaarNo':
        return (
          <>
            <Chips options={[...(read.aadhaarNo ? [{ label: read.aadhaarNo }] : []), { label: 'Skip', value: '' }]} onPick={(v) => answer({ aadhaarNo: v })} />
            <AnswerBox inputRef={input} value={text} onChangeText={setText} onSend={sendText} placeholder="12-digit Aadhaar number" label="Aadhaar number" keyboardType="number-pad" />
          </>
        );
      case 'dlPhoto':
        return <PhotoAsk token={token} kind="dl_front" reading onDone={(r) => { setRead((p) => ({ ...p, ...r })); answer({ dlPhoto: 'added' }); }} />;
      case 'selfie':
        return <PhotoAsk token={token} kind="selfie" selfie onDone={() => answer({ selfie: 'added' })} />;
      case 'morePapers':
        return <MorePapers token={token} kinds={[...(a.licence === 'Yes' ? ['dl_back'] : []), 'id_back', 'address_proof']} onDone={(kinds) => answer({ morePapers: kinds })} />;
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
      case 'altPhone':
        return <PhoneAsk inputRef={input} label="Alternate phone" mustDiffer={a.phone} onAnswer={(v) => answer({ altPhone: v })} />;
      case 'fatherName':
        return (
          <>
            <Chips options={[{ label: 'Skip' }]} onPick={() => answer({ fatherName: '' })} />
            <AnswerBox inputRef={input} value={text} onChangeText={setText} onSend={sendText} placeholder="Father's full name" label="Father's name" />
          </>
        );
      case 'bloodGroup':
        return <Chips options={BLOOD_GROUPS.map((g) => ({ label: g }))} onPick={(v) => answer({ bloodGroup: v })} />;
      case 'category':
        return <Chips options={[{ label: 'Regional' }, { label: 'Abroad' }]} onPick={(v) => answer({ category: v as 'Regional' | 'Abroad' })} />;
      case 'address':
        return <AnswerBox inputRef={input} value={text} onChangeText={setText} onSend={sendText} placeholder="House name, street, place, district" label="Permanent address" />;
      case 'presentAddress':
        return (
          <>
            <Chips options={[{ label: 'Same as above', value: SAME_ADDRESS }]} onPick={(v) => answer({ presentAddress: v })} />
            <AnswerBox inputRef={input} value={text} onChangeText={setText} onSend={sendText} placeholder="Or type where you stay now" label="Present address" />
          </>
        );
      case 'pinCode':
        return (
          <AnswerBox
            inputRef={input}
            value={text}
            onChangeText={setText}
            onSend={sendText}
            placeholder={a.category === 'Abroad' ? 'Postal code' : '6-digit PIN code'}
            label="PIN code"
            keyboardType={a.category === 'Abroad' ? 'default' : 'number-pad'}
          />
        );
      case 'dlNumber':
        return (
          <>
            {read.dlNumber ? <Chips options={[{ label: read.dlNumber }]} onPick={(v) => answer({ dlNumber: v })} /> : null}
            <AnswerBox inputRef={input} value={text} onChangeText={setText} onSend={sendText} placeholder="e.g. KL13 20190012345" label="Licence number" autoCapitalize="characters" />
          </>
        );
      case 'dlExpiry':
        return (
          <>
            {read.dlExpiry && read.dlExpiry >= ymdToText(todayYmd()) ? <Chips options={[{ label: formatDate(read.dlExpiry), value: read.dlExpiry }]} onPick={(v) => answer({ dlExpiry: v })} /> : null}
          <View>
            <DateField label="Licence valid till" value={a.dlExpiry ?? ''} onChange={(v) => answer({ dlExpiry: v })} min={todayYmd()} placeholder="Choose the expiry date" />
          </View>
          </>
        );
      case 'careOfName':
        return (
          <>
            <Chips options={[{ label: 'Skip' }]} onPick={() => answer({ careOfName: '' })} />
            <AnswerBox inputRef={input} value={text} onChangeText={setText} onSend={sendText} placeholder="Their full name" label="Care of name" />
          </>
        );
      case 'careOfRelation':
        return (
          <>
            <Chips options={RELATIONS.map((r) => ({ label: r }))} onPick={(v) => answer({ careOfRelation: v })} />
            <AnswerBox inputRef={input} value={text} onChangeText={setText} onSend={sendText} placeholder="Or type the relation" label="Relation" />
          </>
        );
      case 'careOfPhone':
        return <PhoneAsk inputRef={input} label="Care of phone" mustDiffer={a.phone} onAnswer={(v) => answer({ careOfPhone: v })} />;
    }
  };

  const done = steps.filter((s) => answered(a, s)).length;
  // the car list and the extra papers are too big for the answer bar, so they show in the chat
  const inChat = current === 'car' || current === 'morePapers';
  const showUntil = STEPS.indexOf(current as Step);

  if (docs && !sent) {
    return (
      <View style={{ flex: 1 }}>
        <View style={styles.progressTrack} accessibilityLabel="Last step: documents">
          <View style={[styles.progressFill, { width: '92%' }]} />
        </View>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.chat} keyboardShouldPersistTaps="handled">
          <DocumentsStep token={token} name={a.name ?? info.name ?? ''} slots={docs} onDone={() => setSent(true)} />
        </ScrollView>
      </View>
    );
  }

  if (sent) {
    return (
      <View style={styles.sent}>
        <CheckCircle2 size={44} color={colors.success} />
        <Text style={styles.sentTitle}>Request sent</Text>
        <Text style={styles.sentText}>
          Thank you{first ? `, ${first}` : ''}! KeyGo will check your request and documents and contact you on WhatsApp{a.phone ? ` (${showPhone(a.phone)})` : ''}. Your booking is confirmed only after KeyGo confirms it.
        </Text>
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.progressWrap}>
        <Text style={styles.progressText}>{current === 'review' ? 'All answered: check and send' : `Step ${Math.min(done + 1, steps.length)} of ${steps.length}`}</Text>
        <View style={styles.progressTrack} accessibilityLabel={`${done} of ${steps.length} answered`}>
          <View style={[styles.progressFill, { width: `${current === 'review' ? 100 : Math.round((done / steps.length) * 96)}%` }]} />
        </View>
      </View>
      <View style={{ flex: 1 }}>
      <ChatBackdrop />
      <ScrollView
        ref={scroll}
        style={{ flex: 1 }}
        contentContainerStyle={styles.chat}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}
        onLayout={() => scroll.current?.scrollToEnd({ animated: false })}>
        {STEPS.map((s, i) => {
          if (!applies(a, s)) return null;
          if (current !== 'review' && i > showUntil) return null;
          if (s === current) {
            return (
              <View key={s} style={styles.turn}>
                {typing ? <Typing /> : <Bot>{question(s)}</Bot>}
                {!typing && inChat ? widget(s) : null}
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
                  <Line label="Address" value={`${a.address}, ${a.pinCode} · ${a.category}`} />
                  {a.licence === 'Yes' ? <Line label="Licence" value={`${a.dlNumber} · valid till ${formatDate(a.dlExpiry!)}`} /> : null}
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
              </>
            )}
          </View>
        ) : null}
      </ScrollView>
      </View>
      <View style={[styles.dock, { paddingBottom: 10 + insets.bottom }]}>
        <InDock.Provider value>
          {typing ? (
            <View style={styles.dockWait}>
              <Text style={styles.dockHint}>KeyGo is typing…</Text>
            </View>
          ) : current === 'review' ? (
            <>
              {sendError ? <Text style={styles.problem}>{sendError}</Text> : null}
              <Pressable accessibilityRole="button" onPress={() => void submit()} disabled={sending} style={({ pressed }) => [styles.submit, (sending || pressed) && { opacity: 0.75 }]}>
                {sending ? <ActivityIndicator color={colors.onHighlight} /> : <Text style={styles.submitText}>Send request</Text>}
              </Pressable>
            </>
          ) : (
            <>
              {editing ? (
                <Pressable accessibilityRole="button" onPress={() => setEditing(null)} style={styles.cancel}>
                  <Text style={styles.link}>Cancel – don&apos;t change</Text>
                </Pressable>
              ) : null}
              {inChat ? <Text style={styles.dockHint}>{current === 'car' ? 'Tap a car above to choose it.' : 'Add a paper above, or tap “No, that is all”.'}</Text> : widget(current)}
              {problem ? <Text style={styles.problem}>{problem}</Text> : null}
            </>
          )}
        </InDock.Provider>
      </View>
    </View>
  );
}

/** A phone number answer with a country code, or Skip. Answers the stored form ("+919847527321"), or '' when skipped. */
function PhoneAsk({ label, mustDiffer, onAnswer, inputRef }: { label: string; mustDiffer?: string; onAnswer: (v: string) => void; inputRef: React.RefObject<TextInput | null> }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const [value, setValue] = useState('');
  const [problem, setProblem] = useState('');
  const pv = usePhoneValue(value, setValue);
  const send = () => {
    const p = phoneProblem(value, true);
    if (p) return setProblem(p);
    const stored = storedPhone(value) ?? value;
    if (mustDiffer && stored === mustDiffer) return setProblem('Type a different number from your WhatsApp number, or tap Skip.');
    onAnswer(stored);
  };
  return (
    <>
      <Chips options={[{ label: 'Skip' }]} onPick={() => onAnswer('')} />
      <View style={styles.phoneRow}>
        <View style={styles.phoneBox}>
          <CountryCodeButton country={pv.country} onChange={pv.setCountry} />
          <TextInput
            ref={inputRef}
            value={pv.national}
            onChangeText={(t) => {
              pv.setNational(t);
              setProblem('');
            }}
            onSubmitEditing={send}
            keyboardType="phone-pad"
            placeholder={pv.country.iso === 'IN' ? '98765 43210' : 'Phone number'}
            placeholderTextColor={colors.muted}
            accessibilityLabel={label}
            style={styles.phoneInput}
          />
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Send answer" onPress={send} style={styles.sendBtn}>
          <Text style={styles.sendBtnText}>Send</Text>
        </Pressable>
      </View>
      {problem ? <Text style={styles.problem}>{problem}</Text> : null}
    </>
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
        <Pressable key={c.id} accessibilityRole="button" accessibilityLabel={`${c.name}, ${formatINR(c.pricePerDay)} per day`} onPress={() => onPick({ id: c.id, name: c.name, estimate: c.estimate })} style={styles.carTall}>
          {photoOf(c) ? (
            <View style={styles.carHero}>
              <Image source={photoOf(c)!} style={{ width: '100%', height: '100%' }} resizeMode={c.photo ? 'cover' : 'contain'} accessibilityLabel={`Photo of ${c.name}`} />
            </View>
          ) : (
            <View style={[styles.carHero, { alignItems: 'center', justifyContent: 'center' }]}>
              <CarFront size={40} color={colors.muted} />
            </View>
          )}
          <View style={{ paddingHorizontal: 12, paddingTop: 10, paddingBottom: 12 }}>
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
    progressWrap: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8, gap: 5, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.line },
    progressText: { color: colors.muted, fontSize: 12, fontWeight: '700', letterSpacing: 0.2 },
    progressTrack: { height: 4, backgroundColor: colors.line, borderRadius: 2, overflow: 'hidden' },
    progressFill: { height: 4, backgroundColor: colors.highlight, borderRadius: 2 },
    chat: { padding: 16, paddingBottom: 20, gap: 14 },
    dock: { paddingHorizontal: 12, paddingTop: 10, gap: 8, backgroundColor: colors.card, borderTopWidth: 1, borderTopColor: colors.line },
    dockWait: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 4 },
    dockHint: { color: colors.muted, fontSize: 13.5, paddingHorizontal: 4, paddingVertical: 6 },
    cancel: { alignSelf: 'flex-start', paddingHorizontal: 4 },
    turn: { gap: 8 },
    indent: { marginLeft: 36 },
    phoneRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    phoneBox: { flex: 1, flexDirection: 'row', alignItems: 'center', minHeight: 48, borderWidth: 1, borderColor: colors.lineStrong, borderRadius: 24, paddingLeft: 12, backgroundColor: colors.bg },
    phoneInput: { flex: 1, minWidth: 0, paddingHorizontal: 8, color: colors.txt, fontSize: 15, minHeight: 44 },
    sendBtn: { height: 48, paddingHorizontal: 20, borderRadius: 24, backgroundColor: colors.highlight, alignItems: 'center', justifyContent: 'center' },
    sendBtnText: { color: colors.onHighlight, fontWeight: '800', fontSize: 14 },
    problem: { color: colors.danger, fontSize: 13, paddingHorizontal: 4 },
    link: { color: colors.primaryText, fontSize: 13.5, fontWeight: '700', marginTop: 2 },
    carTall: { borderRadius: 16, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card, overflow: 'hidden' },
    // white, like the stock pictures' own background
    carHero: { width: '100%', height: 170, backgroundColor: '#FFFFFF' },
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
    submit: { height: 52, borderRadius: 26, backgroundColor: colors.highlight, alignItems: 'center', justifyContent: 'center' },
    submitText: { color: colors.onHighlight, fontSize: 16, fontWeight: '800' },
    sent: { alignItems: 'center', gap: 10, padding: 28 },
    sentTitle: { color: colors.txt, fontSize: 22, fontWeight: '800' },
    sentText: { color: colors.muted, fontSize: 15, lineHeight: 22, textAlign: 'center' },
  });
