import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Text, View } from 'react-native';
import { CarFront, Copy, ExternalLink, QrCode, RefreshCw, ScanFace } from 'lucide-react-native';
import { Badge, Button, Card, type Tone } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { formatDate } from '../../lib/format';
import { rerunChecks, type DocumentChecks } from '../../services/identity';
import { useThemeColors } from '../../theme';
import type { IdentityState } from './useIdentity';

type Look = { tone: Tone; label: string; help?: string };

const AADHAAR: Record<string, Look> = {
  genuine: {
    tone: 'success',
    label: 'Genuine – signed by UIDAI',
    help: "The QR code carries UIDAI's digital signature and nothing in it was changed. Still compare the printed card with these details.",
  },
  failed: {
    tone: 'danger',
    label: 'Signature failed – likely edited or fake',
    help: 'The QR code is not signed by UIDAI. Do not accept this Aadhaar. Ask for the original card or the e-Aadhaar PDF, and scan it with the mAadhaar app.',
  },
  unverified: {
    tone: 'warning',
    label: 'Could not verify',
    help: "The QR was read but UIDAI's certificates are missing on the server. Scan the card with the mAadhaar app.",
  },
  not_found: {
    tone: 'warning',
    label: 'No Aadhaar QR found',
    help: 'The QR code could not be read from the photos. Ask for a close photo of the big QR code cropped around it, or the e-Aadhaar PDF (best). Photos uploaded before 13 Dec 2026 were saved smaller: upload them again. Not an Aadhaar (passport, voter ID)? Check it by hand.',
  },
  other_qr: {
    tone: 'warning',
    label: 'Not an Aadhaar QR',
    help: 'A QR code was found, but it is not the Aadhaar Secure QR. Ask for the side of the Aadhaar with the big QR code, or the e-Aadhaar PDF.',
  },
  old_qr: {
    tone: 'warning',
    label: 'Old Aadhaar QR (no signature)',
    help: 'Cards printed before 2019 have a QR without a signature. Scan it with the mAadhaar app, or ask for a new e-Aadhaar PDF.',
  },
  locked: {
    tone: 'warning',
    label: 'e-Aadhaar PDF is locked',
    help: 'The PDF password did not match the name and year of birth given to KeyGo. Ask for a photo of the card, or check the name and date of birth.',
  },
  unreadable: {
    tone: 'warning',
    label: 'QR found but could not be read',
    help: 'Ask for a clearer photo or the e-Aadhaar PDF.',
  },
};

const LICENCE: Record<string, Look> = {
  ok: { tone: 'success', label: 'Number and expiry look right' },
  problems: { tone: 'danger', label: 'Needs attention' },
  unread: {
    tone: 'warning',
    label: 'Number could not be read',
    help: 'Type the licence number on the customer profile, or ask for a clearer photo of the front.',
  },
};

const FACE: Record<string, Look> = {
  same: { tone: 'success', label: 'Likely the same person' },
  unsure: { tone: 'warning', label: 'Not sure – look carefully' },
  different: {
    tone: 'danger',
    label: 'Likely a different person',
    help: 'Compare the photos yourself. If they do not match, ask the customer to come to the counter.',
  },
  no_face: {
    tone: 'warning',
    label: 'No face found in the selfie',
    help: 'Ask for a new selfie: face the camera, good light, no cap or sunglasses.',
  },
  not_compared: {
    tone: 'warning',
    label: 'No face found on the documents',
    help: 'The photos on the ID or licence were too small or unclear. Compare them yourself.',
  },
  off: { tone: 'neutral', label: 'Face matching is off on this server' },
};

const AGAINST: Record<string, string> = {
  aadhaar_qr: 'photo in the Aadhaar QR',
  id_front: 'Aadhaar photo',
  dl_front: 'licence photo',
};

const MATCH: Record<string, { text: string; tone: Tone }> = {
  same: { text: 'matches', tone: 'success' },
  partly: { text: 'partly matches', tone: 'warning' },
  different: { text: 'does not match', tone: 'danger' },
  unknown: { text: 'not given to KeyGo', tone: 'neutral' },
};

/**
 * What KeyGo's server found when it checked the customer's documents on its own: the Aadhaar QR signature, the
 * licence number and expiry, and the face match. Staff still look at each document and press Verify.
 */
export function AutoChecksPanel({ customerId, state, onChanged }: { customerId: string; state: IdentityState; onChanged: () => void }) {
  const colors = useThemeColors();
  const { showToast } = useApp();
  const [busy, setBusy] = useState(false);
  const checks = state.data?.checks;
  const canReview = !!state.data?.canReview;
  const reload = useRef(state.reload);
  reload.current = state.reload;

  // while the server is still checking, look again every few seconds
  const running = !!checks?.running;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => reload.current().catch(() => undefined), 4000);
    return () => clearInterval(t);
  }, [running]);

  // when the checks finish, reload the customer: empty profile fields may have been filled in from the documents
  const changed = useRef(onChanged);
  useEffect(() => {
    changed.current = onChanged;
  });
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running) changed.current();
    wasRunning.current = running;
  }, [running]);

  if (!checks) return null;
  const { aadhaar, licence, face } = checks;

  const again = async () => {
    setBusy(true);
    try {
      await rerunChecks(customerId);
      await state.reload();
      onChanged();
      showToast('Checks done');
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const copy = async (what: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      showToast(`${what} copied`);
    } catch {
      showToast(`${what}: ${value}`);
    }
  };

  const line = (text: string, tone: Tone = 'neutral') => (
    <Text
      style={{
        color: tone === 'danger' ? colors.danger : tone === 'success' ? colors.success : tone === 'warning' ? colors.warmText : colors.txt,
        fontSize: 13,
      }}>
      • {text}
    </Text>
  );

  const block = (icon: React.ReactNode, title: string, look: Look | undefined, body: React.ReactNode, action?: React.ReactNode) => (
    <View
      style={{
        gap: 6,
        borderTopWidth: 1,
        borderTopColor: colors.line,
        paddingTop: 10,
      }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
        }}>
        {icon}
        <Text style={{ color: colors.txt, fontSize: 14, fontWeight: '800' }}>{title}</Text>
        {look ? <Badge label={look.label} tone={look.tone} /> : <Badge label="Nothing to check yet" tone="neutral" />}
        {action ? <View style={{ marginLeft: 'auto' }}>{action}</View> : null}
      </View>
      {body}
      {look?.help ? <Text style={{ color: colors.muted, fontSize: 12, lineHeight: 17 }}>{look.help}</Text> : null}
    </View>
  );

  return (
    <Card style={{ gap: 10 }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
        }}>
        <Text style={{ color: colors.muted, fontSize: 12, flex: 1, minWidth: 220 }}>
          KeyGo checks every upload on its own server, for free. These results help you decide: you still open each document and press Verify.
        </Text>
        {running || busy ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <ActivityIndicator size="small" color={colors.primary} />
            <Text style={{ color: colors.muted, fontSize: 12 }}>Checking…</Text>
          </View>
        ) : canReview ? (
          <Button label="Check again" size="sm" variant="outline" icon={(c) => <RefreshCw size={13} color={c} />} onPress={again} />
        ) : null}
      </View>

      {block(
        <QrCode size={18} color={colors.primaryText} />,
        'Aadhaar QR code',
        aadhaar ? AADHAAR[aadhaar.status] : undefined,
        aadhaar && (aadhaar.status === 'genuine' || aadhaar.status === 'failed' || aadhaar.status === 'unverified') ? (
          <View style={{ gap: 3 }}>
            {aadhaar.nameOnCard ? line(`Name on Aadhaar: ${aadhaar.nameOnCard} – ${MATCH[aadhaar.nameMatch ?? 'unknown'].text}`, MATCH[aadhaar.nameMatch ?? 'unknown'].tone) : null}
            {line(`${aadhaar.yearOnly ? 'Year' : 'Date'} of birth ${MATCH[aadhaar.dobMatch ?? 'unknown'].text}`, MATCH[aadhaar.dobMatch ?? 'unknown'].tone)}
            {aadhaar.mobileMatch === true ? line("The customer's phone number is the one linked to this Aadhaar", 'success') : null}
            {aadhaar.mobileMatch === false ? line("The customer's phone number is not the one linked to this Aadhaar (fine if they changed numbers; ask)", 'warning') : null}
            {aadhaar.mobileMatch === undefined ? line(aadhaar.mobileLinked ? 'Phone number could not be compared' : 'No phone number linked to this Aadhaar') : null}
            {aadhaar.last4 ? line(`Aadhaar ends in ${aadhaar.last4}${aadhaar.last4Match === false ? ' – different from the number on the profile' : ''}`, aadhaar.last4Match === false ? 'danger' : 'neutral') : null}
            {aadhaar.place ? line(`Address: ${aadhaar.place}`) : null}
          </View>
        ) : null
      )}

      {block(
        <CarFront size={18} color={colors.primaryText} />,
        'Driving licence',
        licence ? LICENCE[licence.status] : undefined,
        licence ? (
          <View style={{ gap: 6 }}>
            <View style={{ gap: 3 }}>
              {licence.number ? line(`Number: ${licence.number}${licence.numberFrom === 'photo' ? ' (read from the photo – compare with the card)' : ' (from the profile)'}`) : null}
              {licence.state ? line(`Issued in ${licence.state}${licence.rto ? `, RTO ${licence.rto}` : ''}${licence.issueYear ? `, ${licence.issueYear}` : ''}`) : null}
              {licence.expiry ? line(`Valid till ${formatDate(licence.expiry)}${licence.expiryFrom === 'photo' ? ' (read from the photo – compare with the card)' : ' (from the profile)'}`) : line('Valid-till date not found: read it on the card and type it on the profile', 'warning')}
              {licence.expiryOnPhoto ? line(`The photo seems to say valid till ${formatDate(licence.expiryOnPhoto)}: check which is right`, 'warning') : null}
              {licence.returnDay ? line(`Car due back ${formatDate(licence.returnDay)}${licence.bookingNo ? ` (${licence.bookingNo})` : ''}`) : null}
              {licence.problems.map((p) => (
                <React.Fragment key={p}>{line(p, 'danger')}</React.Fragment>
              ))}
            </View>
            <View
              style={{
                backgroundColor: colors.bg2,
                borderRadius: 8,
                padding: 10,
                gap: 6,
              }}>
              <Text style={{ color: colors.txt, fontSize: 13, fontWeight: '800' }}>Check it on the government Sarathi site (free, 2 minutes)</Text>
              <Text style={{ color: colors.muted, fontSize: 12, lineHeight: 17 }}>
                1. Press &quot;Open Sarathi&quot; ({licence.state ? `the ${licence.state} page opens` : 'choose the state'}).
                {'\n'}2. In the top menu choose Others → DL Search.{'\n'}3. Paste the licence number and date of birth, type the captcha and search.{'\n'}4. Status must be ACTIVE, valid till (non-transport) after the return date, class includes LMV (car), and the name must match.
              </Text>
              <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                <Button label="Open Sarathi" size="sm" icon={(c) => <ExternalLink size={13} color={c} />} onPress={() => Linking.openURL(checks.parivahanUrl)} />
                {licence.number ? <Button label="Copy number" size="sm" variant="outline" icon={(c) => <Copy size={13} color={c} />} onPress={() => copy('Licence number', licence.number!.replace(/\s/g, ''))} /> : null}
                {licence.dob ? (
                  <Button label="Copy date of birth" size="sm" variant="outline" icon={(c) => <Copy size={13} color={c} />} onPress={() => copy('Date of birth', licence.dob!.split('-').reverse().join('-'))} />
                ) : null}
              </View>
              <Text style={{ color: colors.muted, fontSize: 11.5 }}>At the counter: ask the customer to open their licence in the mParivahan or DigiLocker app. That copy comes straight from the government.</Text>
            </View>
          </View>
        ) : null
      )}

      {block(
        <ScanFace size={18} color={colors.primaryText} />,
        'Face match',
        face ? FACE[face.status] : undefined,
        face?.compared?.length ? (
          <View style={{ gap: 3 }}>
            {face.compared.map((c) => {
              const t: Tone = c.verdict === 'same' ? 'success' : c.verdict === 'different' ? 'danger' : c.verdict === 'unsure' ? 'warning' : 'neutral';
              const what =
                c.verdict === 'same' ? 'likely same person' : c.verdict === 'different' ? 'likely different person' : c.verdict === 'unsure' ? 'not sure' : c.verdict === 'pdf' ? 'a PDF, not compared' : 'no face found';
              return (
                <React.Fragment key={c.against}>
                  {line(`${face.faceKind === 'photo' ? 'Counter photo' : 'Selfie'} vs ${AGAINST[c.against] ?? c.label}: ${what}${c.score !== undefined ? ` (${Math.round(c.score * 100)}%)` : ''}`, t)}
                </React.Fragment>
              );
            })}
            <Text style={{ color: colors.muted, fontSize: 11.5 }}>Above 40% is usually the same person. Old or tiny ID photos score lower. Use the face check below to decide.</Text>
          </View>
        ) : null,
        running || busy ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 }}>
            <ActivityIndicator size="small" color={colors.primary} />
            <Text style={{ color: colors.muted, fontSize: 12 }}>Matching faces…</Text>
          </View>
        ) : canReview ? (
          <Button label="Match faces again" size="sm" variant="outline" icon={(c) => <ScanFace size={13} color={c} />} onPress={again} />
        ) : null
      )}
    </Card>
  );
}
