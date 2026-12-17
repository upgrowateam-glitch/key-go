import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Camera, CheckCircle2, ChevronDown, ChevronUp, Eraser, PenLine, Signature as SignIcon, Undo2, Upload, X } from 'lucide-react-native';
import { cutOutSignature, loadImage, wholePhoto } from './signatureCutout';
import { boxShadow, useThemeColors, useThemedStyles, type ThemeColors } from '../../theme';

/**
 * The customer's e-signature on the booking form: drawn with a finger, pen or mouse, or a picture of their signature
 * they upload. A drawn one is kept as an SVG path in a box of width × height (the server checks both kinds).
 */
export type FormSignature = { kind: 'drawn'; path: string; width: number; height: number } | { kind: 'image'; image: string };
export interface FormTerms {
  version: number;
  clauses: { title: string; body: string }[];
}

type Pt = { x: number; y: number };
type Stroke = Pt[];

/** A thin pen (in screen pixels) and the size of the eraser. */
const PEN = 2.2;
const ERASER = 11;
/** How far each new point follows the finger: below 1 smooths out the shake of a hand. */
const FOLLOW = 0.55;

const r1 = (n: number) => Math.round(n * 10) / 10;

/** Adds a point, smoothed, and skipping tiny moves. */
function follow(s: Stroke, raw: Pt) {
  const last = s[s.length - 1];
  if (!last) return void s.push(raw);
  const p = { x: last.x + (raw.x - last.x) * FOLLOW, y: last.y + (raw.y - last.y) * FOLLOW };
  if (Math.hypot(p.x - last.x, p.y - last.y) >= 0.7) s.push(p);
}

/** The finger lifted: the line ends exactly where it was. */
function finishStroke(s: Stroke, raw: Pt) {
  const last = s[s.length - 1];
  if (last && Math.hypot(raw.x - last.x, raw.y - last.y) >= 0.7) s.push(raw);
}

/** A stroke as a smooth SVG path: a curve through the middle of each pair of points. */
function strokePath(s: Stroke, dx = 0, dy = 0) {
  const p = (q: Pt) => `${r1(q.x - dx)} ${r1(q.y - dy)}`;
  if (!s.length) return '';
  if (s.length === 1) return `M${p(s[0])} l0.1 0`;
  if (s.length === 2) return `M${p(s[0])} L${p(s[1])}`;
  let d = `M${p(s[0])}`;
  for (let i = 1; i < s.length - 1; i++) d += ` Q${p(s[i])} ${p({ x: (s[i].x + s[i + 1].x) / 2, y: (s[i].y + s[i + 1].y) / 2 })}`;
  return `${d} L${p(s[s.length - 1])}`;
}

/** Distance from c to the line a–b. */
function segDist(a: Pt, b: Pt, c: Pt) {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len = vx * vx + vy * vy;
  const t = len ? Math.max(0, Math.min(1, ((c.x - a.x) * vx + (c.y - a.y) * vy) / len)) : 0;
  return Math.hypot(a.x + vx * t - c.x, a.y + vy * t - c.y);
}

/** Rubs out only the part of each line under the eraser (a line is split where it is cut). */
function erase(strokes: Stroke[], c: Pt, r: number): Stroke[] {
  let changed = false;
  const out: Stroke[] = [];
  for (const s of strokes) {
    let cur: Stroke = [];
    const flush = () => {
      if (cur.length > 1 || (cur.length === 1 && s.length === 1)) out.push(cur);
      cur = [];
    };
    for (const q of s) {
      if (Math.hypot(q.x - c.x, q.y - c.y) < r) {
        changed = true;
        flush();
        continue;
      }
      if (cur.length && segDist(cur[cur.length - 1], q, c) < r) {
        changed = true;
        flush();
      }
      cur.push(q);
    }
    flush();
  }
  return changed ? out : strokes;
}

/** How long all the lines are, in pixels (a single tap is not a signature). */
const inkLength = (strokes: Stroke[]) => strokes.reduce((t, s) => t + s.slice(1).reduce((u, q, i) => u + Math.hypot(q.x - s[i].x, q.y - s[i].y), 0), 0);

/** The drawing, cut to its own size, as the signature sent to KeyGo. */
function toSignature(strokes: Stroke[]): FormSignature | null {
  const pts = strokes.flat();
  if (!pts.length) return null;
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const pad = 8;
  const dx = Math.min(...xs) - pad;
  const dy = Math.min(...ys) - pad;
  return {
    kind: 'drawn',
    path: strokes.map((s) => strokePath(s, dx, dy)).join(' '),
    width: Math.max(20, Math.ceil(Math.max(...xs) - dx + pad)),
    height: Math.max(10, Math.ceil(Math.max(...ys) - dy + pad)),
  };
}

// ---------------------------------------------------------------- the drawing pad

interface PadProps {
  strokes: Stroke[];
  mode: 'pen' | 'eraser';
  ink: string;
  guide: string;
  /** A finished line or rub-out: the new drawing (the one before is kept for Undo). */
  onCommit: (next: Stroke[]) => void;
}

/** In the browser: a canvas, so lines follow the finger without delay (every point the screen reports is used). */
function CanvasPad({ strokes, mode, ink, guide, onCommit }: PadProps) {
  const holder = useRef<View>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  // the drawing while a finger is down (committed when it lifts)
  const live = useRef<{ strokes: Stroke[]; current: Stroke | null; cursor: Pt | null; down: boolean }>({ strokes, current: null, cursor: null, down: false });
  const frame = useRef(0);
  const props = useRef({ mode, ink, guide, onCommit });
  useLayoutEffect(() => {
    props.current = { mode, ink, guide, onCommit };
  });

  const paint = useCallback(() => {
    frame.current = 0;
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = el.width / dpr;
    const h = el.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    // the line to sign on
    ctx.strokeStyle = props.current.guide;
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 6]);
    ctx.beginPath();
    ctx.moveTo(20, h * 0.74);
    ctx.lineTo(w - 20, h * 0.74);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = props.current.ink;
    ctx.fillStyle = props.current.ink;
    ctx.lineWidth = PEN;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const all = live.current.current ? [...live.current.strokes, live.current.current] : live.current.strokes;
    for (const s of all) {
      if (s.length === 1) {
        ctx.beginPath();
        ctx.arc(s[0].x, s[0].y, PEN / 2, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      ctx.beginPath();
      ctx.moveTo(s[0].x, s[0].y);
      for (let i = 1; i < s.length - 1; i++) ctx.quadraticCurveTo(s[i].x, s[i].y, (s[i].x + s[i + 1].x) / 2, (s[i].y + s[i + 1].y) / 2);
      ctx.lineTo(s[s.length - 1].x, s[s.length - 1].y);
      ctx.stroke();
    }
    const c = live.current.cursor;
    if (c && props.current.mode === 'eraser') {
      ctx.strokeStyle = props.current.guide;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(c.x, c.y, ERASER, 0, Math.PI * 2);
      ctx.stroke();
    }
  }, []);
  const repaint = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(paint);
  }, [paint]);

  // a new drawing from outside (Undo, Clear) or a new colour (light/dark)
  useEffect(() => {
    if (!live.current.down) live.current.strokes = strokes;
    repaint();
  }, [strokes, ink, guide, mode, repaint]);

  // sharp on every screen: the canvas has as many pixels as the screen shows
  useEffect(() => {
    const el = canvas.current;
    if (!el || !size.w) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = Math.round(size.w * dpr);
    el.height = Math.round(size.h * dpr);
    paint();
  }, [size, paint]);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const at = (e: PointerEvent): Pt => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const down = (e: PointerEvent) => {
      if (e.button > 0) return;
      e.preventDefault();
      el.setPointerCapture?.(e.pointerId);
      const p = at(e);
      live.current.down = true;
      live.current.cursor = p;
      if (props.current.mode === 'pen') live.current.current = [p];
      else live.current.strokes = erase(live.current.strokes, p, ERASER);
      repaint();
    };
    const move = (e: PointerEvent) => {
      const l = live.current;
      l.cursor = at(e);
      if (l.down) {
        e.preventDefault();
        // all the points the screen saw since the last frame (smoother fast strokes)
        const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
        for (const ev of events.length ? events : [e]) {
          const p = at(ev);
          if (l.current) follow(l.current, p);
          else l.strokes = erase(l.strokes, p, ERASER);
        }
      }
      if (l.down || props.current.mode === 'eraser') repaint();
    };
    const up = (e: PointerEvent) => {
      const l = live.current;
      if (!l.down) return;
      l.down = false;
      if (l.current) {
        finishStroke(l.current, at(e));
        l.strokes = [...l.strokes, l.current];
        l.current = null;
      }
      if (e.pointerType !== 'mouse') l.cursor = null;
      props.current.onCommit(l.strokes);
      repaint();
    };
    const leave = () => {
      if (!live.current.down) {
        live.current.cursor = null;
        repaint();
      }
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointerleave', leave);
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('pointerleave', leave);
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [repaint]);

  const onLayout = (e: LayoutChangeEvent) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height });
  return (
    <View ref={holder} style={StyleSheet.absoluteFill} onLayout={onLayout}>
      {React.createElement('canvas', {
        ref: canvas,
        'aria-label': 'Signature pad. Draw your signature.',
        style: { width: '100%', height: '100%', display: 'block', touchAction: 'none', cursor: mode === 'eraser' ? 'none' : 'crosshair', userSelect: 'none' },
      })}
    </View>
  );
}

/** In the phone app: touch handling of React Native, drawn with SVG. */
function TouchPad({ strokes, mode, ink, guide, onCommit }: PadProps) {
  const [h, setH] = useState(0);
  // the line being drawn, or the drawing while the eraser moves (committed when the finger lifts)
  const [current, setCurrent] = useState<Stroke | null>(null);
  const [erased, setErased] = useState<Stroke[] | null>(null);
  const at = (e: GestureResponderEvent): Pt => ({ x: e.nativeEvent.locationX, y: e.nativeEvent.locationY });
  const base = erased ?? strokes;
  const all = current ? [...base, current] : base;
  return (
    <View
      style={StyleSheet.absoluteFill}
      accessibilityLabel="Signature pad. Draw your signature."
      onLayout={(e) => setH(e.nativeEvent.layout.height)}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(e) => {
        const p = at(e);
        if (mode === 'pen') setCurrent([p]);
        else setErased(erase(strokes, p, ERASER));
      }}
      onResponderMove={(e) => {
        const p = at(e);
        if (mode === 'pen') {
          setCurrent((c) => {
            if (!c) return c;
            const next = [...c];
            follow(next, p);
            return next;
          });
        } else setErased((x) => erase(x ?? strokes, p, ERASER));
      }}
      onResponderRelease={(e) => {
        if (current) {
          const line = [...current];
          finishStroke(line, at(e));
          setCurrent(null);
          onCommit([...strokes, line]);
        } else if (erased) {
          setErased(null);
          onCommit(erased);
        }
      }}>
      <Svg width="100%" height="100%" style={{ pointerEvents: 'none' }}>
        {h ? <Path d={`M20 ${h * 0.74} H2000`} stroke={guide} strokeDasharray="5 6" strokeWidth={1} /> : null}
        {all.map((s, i) => (
          <Path key={i} d={strokePath(s)} stroke={ink} strokeWidth={PEN} strokeLinecap="round" strokeLinejoin="round" fill="none" />
        ))}
      </Svg>
    </View>
  );
}

// ---------------------------------------------------------------- uploading a picture of the signature

/**
 * Lets the customer take a photo with the camera (on phones the camera opens straight away) or choose a picture
 * (browser only).
 */
function chooseImage(camera: boolean): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = camera ? 'image/*' : 'image/png,image/jpeg,image/webp';
    if (camera) input.setAttribute('capture', 'environment');
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}

// ---------------------------------------------------------------- the full-screen signing sheet

/** Full screen: draw (pen, eraser, undo, clear) or upload a picture, then "Use this signature". */
export function SignatureSheet({ visible, name, onClose, onDone }: { visible: boolean; name: string; onClose: () => void; onDone: (s: FormSignature) => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const web = Platform.OS === 'web';
  const [tab, setTab] = useState<'draw' | 'upload'>('draw');
  const [mode, setMode] = useState<'pen' | 'eraser'>('pen');
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [history, setHistory] = useState<Stroke[][]>([]);
  // the signature cut out of the photo, and the whole photo (used when it cannot be cut out, or when chosen)
  const [photo, setPhoto] = useState<{ cutout: string | null; whole: string } | null>(null);
  const [useWhole, setUseWhole] = useState(false);
  const image = photo ? (useWhole || !photo.cutout ? photo.whole : photo.cutout) : '';
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  const commit = (next: Stroke[]) => {
    if (next === strokes) return;
    setHistory((h) => [...h.slice(-40), strokes]);
    setStrokes(next);
    setProblem('');
  };
  const undo = () => {
    if (!history.length) return;
    setStrokes(history[history.length - 1]);
    setHistory((h) => h.slice(0, -1));
  };
  const clear = () => {
    if (!strokes.length) return;
    setHistory((h) => [...h.slice(-40), strokes]);
    setStrokes([]);
    setMode('pen');
  };
  const upload = async (camera: boolean) => {
    setProblem('');
    const file = await chooseImage(camera);
    if (!file) return;
    setBusy(true);
    try {
      const img = await loadImage(file);
      // let the "Finding your signature…" note show before the work starts
      await new Promise((r) => setTimeout(r, 30));
      let cutout: string | null = null;
      try {
        cutout = cutOutSignature(img);
      } catch {
        cutout = null;
      }
      setPhoto({ cutout, whole: wholePhoto(img, file.type === 'image/png') });
      setUseWhole(false);
      if (!cutout) setProblem("We couldn't find the signature on its own, so the whole photo is shown. For a better result, sign with a dark pen on plain white paper and take the photo again.");
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const use = () => {
    if (tab === 'upload') {
      if (!image) return setProblem('Take a photo of your signature, or choose a picture of it, first.');
      return onDone({ kind: 'image', image });
    }
    if (!strokes.length) return setProblem('Draw your signature in the box first.');
    if (inkLength(strokes) < 40) return setProblem('That looks too short. Please sign your full signature.');
    const s = toSignature(strokes);
    if (!s || s.kind !== 'drawn' || s.path.length > 150_000) return setProblem('Please sign again a little more simply.');
    onDone(s);
  };
  const ready = tab === 'draw' ? strokes.length > 0 : !!image;
  const Pad = web ? CanvasPad : TouchPad;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} presentationStyle="fullScreen">
      <View style={[styles.sheet, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 12 }]}>
        <View style={styles.top}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={8} style={styles.iconBtn}>
            <X size={22} color={colors.txt} />
          </Pressable>
          <Text style={styles.title}>Your signature</Text>
          <View style={{ width: 40 }} />
        </View>

        {web ? (
          <View style={styles.tabs} accessibilityRole="tablist">
            {(['draw', 'upload'] as const).map((t) => (
              <Pressable key={t} accessibilityRole="tab" accessibilityState={{ selected: tab === t }} onPress={() => (setTab(t), setProblem(''))} style={[styles.tab, tab === t && styles.tabOn]}>
                {t === 'draw' ? <PenLine size={16} color={tab === t ? colors.onPrimary : colors.muted} /> : <Camera size={16} color={tab === t ? colors.onPrimary : colors.muted} />}
                <Text style={[styles.tabText, tab === t && { color: colors.onPrimary }]}>{t === 'draw' ? 'Draw' : 'Photo'}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}

        <Text style={styles.statement}>
          By signing, I{name ? `, ${name},` : ''} confirm my details are correct and I agree to KeyGo&apos;s rental terms.
        </Text>

        {tab === 'draw' ? (
          <>
            <View style={styles.pad}>
              <Pad strokes={strokes} mode={mode} ink={colors.txt} guide={colors.lineStrong} onCommit={commit} />
              {!strokes.length ? (
                <View style={[StyleSheet.absoluteFill, styles.placeholderWrap]}>
                  <Text style={styles.placeholder}>Sign here with your finger</Text>
                  <Text style={styles.placeholderSub}>Tip: turn your phone sideways for more room</Text>
                </View>
              ) : null}
            </View>
            <View style={styles.tools}>
              <Tool label="Pen" on={mode === 'pen'} onPress={() => setMode('pen')} icon={(c) => <PenLine size={17} color={c} />} />
              <Tool label="Eraser" on={mode === 'eraser'} onPress={() => setMode('eraser')} disabled={!strokes.length} icon={(c) => <Eraser size={17} color={c} />} />
              <View style={{ flex: 1 }} />
              <Tool label="Undo" onPress={undo} disabled={!history.length} icon={(c) => <Undo2 size={17} color={c} />} />
              <Tool label="Clear" onPress={clear} disabled={!strokes.length} icon={(c) => <X size={17} color={c} />} />
            </View>
          </>
        ) : (
          <View style={styles.uploadBox}>
            {busy ? (
              <View style={{ alignItems: 'center', gap: 10 }}>
                <ActivityIndicator color={colors.primaryText} />
                <Text style={styles.uploadText}>Finding your signature…</Text>
              </View>
            ) : image ? (
              <>
                <View style={styles.paper}>
                  <Image source={{ uri: image }} style={{ width: '100%', height: '100%' }} resizeMode="contain" accessibilityLabel="Your signature picture" />
                </View>
                {photo?.cutout ? (
                  <View style={{ alignItems: 'center', gap: 4 }}>
                    <Text style={styles.uploadText}>{useWhole ? 'The whole photo is used.' : 'Your signature, cut out from the photo.'}</Text>
                    <Pressable accessibilityRole="button" onPress={() => setUseWhole((v) => !v)} hitSlop={6}>
                      <Text style={styles.link}>{useWhole ? 'Use the cut-out signature' : 'Use the whole photo instead'}</Text>
                    </Pressable>
                  </View>
                ) : null}
              </>
            ) : (
              <View style={{ alignItems: 'center', gap: 8, paddingHorizontal: 10 }}>
                <SignIcon size={38} color={colors.muted} />
                <Text style={styles.uploadTitle}>Take a photo of your signature</Text>
                <Text style={styles.uploadText}>Sign with a dark pen on plain white paper, then take a clear photo of it. KeyGo cuts out just the signature.</Text>
              </View>
            )}
            <View style={styles.photoBtns}>
              <Pressable accessibilityRole="button" onPress={() => void upload(true)} disabled={busy} style={({ pressed }) => [styles.signBtn, styles.photoBtn, (busy || pressed) && { opacity: 0.75 }]}>
                <Camera size={17} color={colors.onPrimary} />
                <Text style={styles.signBtnText}>{image ? 'Take again' : 'Take photo'}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => void upload(false)} disabled={busy} style={({ pressed }) => [styles.softBtn, styles.photoBtn, (busy || pressed) && { opacity: 0.75 }]}>
                <Upload size={17} color={colors.primaryText} />
                <Text style={styles.softBtnText}>{image ? 'Choose another' : 'Choose picture'}</Text>
              </Pressable>
            </View>
          </View>
        )}

        {problem ? <Text style={styles.problem}>{problem}</Text> : null}
        <Pressable accessibilityRole="button" onPress={use} style={({ pressed }) => [styles.useBtn, !ready && styles.useBtnOff, pressed && { opacity: 0.8 }]}>
          <CheckCircle2 size={19} color={ready ? colors.onHighlight : colors.muted} />
          <Text style={[styles.useText, !ready && { color: colors.muted }]}>Use this signature</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

function Tool({ label, on, disabled, onPress, icon }: { label: string; on?: boolean; disabled?: boolean; onPress: () => void; icon: (c: string) => React.ReactNode }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const c = disabled ? colors.lineStrong : on ? colors.onPrimary : colors.txt;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: !!on, disabled: !!disabled }} onPress={onPress} disabled={disabled} style={({ pressed }) => [styles.tool, on && styles.toolOn, pressed && { opacity: 0.75 }]}>
      {icon(c)}
      <Text style={[styles.toolText, { color: c }]}>{label}</Text>
    </Pressable>
  );
}

// ---------------------------------------------------------------- showing a signature, and the card in the chat

/** A signature as it was signed (drawn lines, or the uploaded picture on white). */
export function SignatureView({ value, height = 90 }: { value: FormSignature; height?: number }) {
  const colors = useThemeColors();
  if (value.kind === 'image') {
    return (
      <View style={{ height, backgroundColor: '#FFFFFF', borderRadius: 10, padding: 6 }}>
        <Image source={{ uri: value.image }} style={{ width: '100%', height: '100%' }} resizeMode="contain" accessibilityLabel="Your signature" />
      </View>
    );
  }
  return (
    <View style={{ height }} accessibilityLabel="Your signature">
      <Svg width="100%" height="100%" viewBox={`0 0 ${value.width} ${value.height}`}>
        <Path d={value.path} stroke={colors.txt} strokeWidth={PEN} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      </Svg>
    </View>
  );
}

/**
 * The last step in the chat, after the documents: the Sign button (opens the signing sheet), the signature once
 * signed, and KeyGo's rental terms to read.
 */
export function SignCard({ name, terms, value, onChange, open, onOpenChange }: { name: string; terms?: FormTerms; value: FormSignature | null; onChange: (s: FormSignature) => void; open: boolean; onOpenChange: (v: boolean) => void }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const [showTerms, setShowTerms] = useState(false);
  const clauses = terms?.clauses ?? [];
  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>Your e-signature</Text>
      {value ? (
        <>
          <View style={styles.signedBox}>
            <SignatureView value={value} />
          </View>
          <View style={styles.row}>
            <CheckCircle2 size={16} color={colors.success} />
            <Text style={styles.signedText}>Signed{name ? ` by ${name}` : ''}</Text>
          </View>
        </>
      ) : (
        <Text style={styles.cardText}>Sign to confirm your details are correct and that you agree to KeyGo&apos;s rental terms. Draw it with your finger, or upload a picture of your signature.</Text>
      )}
      <Pressable accessibilityRole="button" onPress={() => onOpenChange(true)} style={({ pressed }) => [value ? styles.softBtn : styles.signBtn, pressed && { opacity: 0.8 }]}>
        <PenLine size={17} color={value ? colors.primaryText : colors.onPrimary} />
        <Text style={value ? styles.softBtnText : styles.signBtnText}>{value ? 'Sign again' : 'Sign here'}</Text>
      </Pressable>
      {clauses.length ? (
        <>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: showTerms }} onPress={() => setShowTerms((v) => !v)} style={styles.row} hitSlop={6}>
            <Text style={styles.link}>{showTerms ? 'Hide the rental terms' : 'Read the rental terms'}</Text>
            {showTerms ? <ChevronUp size={16} color={colors.primaryText} /> : <ChevronDown size={16} color={colors.primaryText} />}
          </Pressable>
          {showTerms ? (
            <ScrollView style={styles.terms} nestedScrollEnabled>
              {clauses.map((c, i) => (
                <View key={i} style={{ marginBottom: 10 }}>
                  {c.title ? <Text style={styles.termTitle}>{`${i + 1}. ${c.title}`}</Text> : null}
                  <Text style={styles.termBody}>{c.body}</Text>
                </View>
              ))}
            </ScrollView>
          ) : null}
        </>
      ) : null}
      <SignatureSheet
        visible={open}
        name={name}
        onClose={() => onOpenChange(false)}
        onDone={(s) => {
          onChange(s);
          onOpenChange(false);
        }}
      />
    </View>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    sheet: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: 16, gap: 12 },
    top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', width: '100%', maxWidth: 900, alignSelf: 'center' },
    iconBtn: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
    title: { color: colors.txt, fontSize: 18, fontWeight: '800' },
    tabs: { flexDirection: 'row', alignSelf: 'center', backgroundColor: colors.bg2, borderRadius: 22, padding: 4, gap: 4 },
    tab: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 18, height: 36, borderRadius: 18 },
    tabOn: { backgroundColor: colors.primary },
    tabText: { color: colors.muted, fontSize: 14, fontWeight: '800' },
    statement: { color: colors.muted, fontSize: 13, lineHeight: 18, textAlign: 'center', width: '100%', maxWidth: 900, alignSelf: 'center' },
    pad: {
      flex: 1,
      minHeight: 200,
      width: '100%',
      maxWidth: 900,
      alignSelf: 'center',
      borderRadius: 18,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.card,
      overflow: 'hidden',
    },
    placeholderWrap: { alignItems: 'center', justifyContent: 'center', gap: 6, pointerEvents: 'none' },
    placeholder: { color: colors.muted, fontSize: 16, fontWeight: '700' },
    placeholderSub: { color: colors.muted, fontSize: 12.5, opacity: 0.8 },
    tools: { flexDirection: 'row', alignItems: 'center', gap: 6, width: '100%', maxWidth: 900, alignSelf: 'center' },
    tool: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 40, paddingHorizontal: 10, borderRadius: 20, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card },
    toolOn: { backgroundColor: colors.primary, borderColor: colors.primary },
    toolText: { fontSize: 14, fontWeight: '700' },
    uploadBox: {
      flex: 1,
      minHeight: 200,
      width: '100%',
      maxWidth: 900,
      alignSelf: 'center',
      borderRadius: 18,
      borderWidth: 1.5,
      borderStyle: 'dashed',
      borderColor: colors.lineStrong,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 16,
      padding: 16,
    },
    paper: { width: '100%', flex: 1, maxHeight: 260, backgroundColor: '#FFFFFF', borderRadius: 12, padding: 8 },
    uploadTitle: { color: colors.txt, fontSize: 16, fontWeight: '800', textAlign: 'center' },
    uploadText: { color: colors.muted, fontSize: 13.5, lineHeight: 19, textAlign: 'center', maxWidth: 360 },
    problem: { color: colors.danger, fontSize: 13.5, textAlign: 'center' },
    useBtn: { flexDirection: 'row', gap: 8, height: 52, borderRadius: 26, backgroundColor: colors.highlight, alignItems: 'center', justifyContent: 'center', width: '100%', maxWidth: 900, alignSelf: 'center' },
    useBtnOff: { backgroundColor: colors.bg2 },
    useText: { color: colors.onHighlight, fontSize: 16, fontWeight: '800' },
    card: {
      backgroundColor: colors.card,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.line,
      padding: 14,
      gap: 12,
      ...boxShadow(colors.shadow, { y: 2, blur: 8, opacity: 0.07 }),
    },
    cardTitle: { color: colors.txt, fontSize: 15.5, fontWeight: '800' },
    cardText: { color: colors.muted, fontSize: 13.5, lineHeight: 19 },
    signedBox: { borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.bg, padding: 8 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    signedText: { color: colors.txt, fontSize: 13.5, fontWeight: '700' },
    signBtn: { flexDirection: 'row', gap: 8, height: 48, borderRadius: 24, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
    signBtnText: { color: colors.onPrimary, fontSize: 15, fontWeight: '800' },
    softBtn: { flexDirection: 'row', gap: 8, height: 44, paddingHorizontal: 18, borderRadius: 22, borderWidth: 1, borderColor: colors.primaryBorder, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
    photoBtns: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'center' },
    photoBtn: { paddingHorizontal: 18, minWidth: 150 },
    softBtnText: { color: colors.primaryText, fontSize: 14, fontWeight: '800' },
    link: { color: colors.primaryText, fontSize: 13.5, fontWeight: '700' },
    terms: { maxHeight: 260, borderRadius: 12, borderWidth: 1, borderColor: colors.line, padding: 12, backgroundColor: colors.bg },
    termTitle: { color: colors.txt, fontSize: 13, fontWeight: '800', marginBottom: 2 },
    termBody: { color: colors.muted, fontSize: 12.5, lineHeight: 18 },
  });
