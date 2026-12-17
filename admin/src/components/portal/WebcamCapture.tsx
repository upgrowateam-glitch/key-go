'use client';

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { facePosition, type FacePosition } from '../../services/identity';
import { useModalLayer } from '../kit';

/** Seconds the face must stay in the right place before the photo is taken by itself. */
const HOLD_SECONDS = 3;
/** Width of the small frame sent to the server to find the face. */
const FRAME_WIDTH = 480;

type Verdict = { text: string; good: boolean };

/**
 * Is the face where it should be? Compares the face the server found with the oval on the screen (both measured
 * where they are shown, so it works at any window size). The preview is mirrored for selfies, so left and right
 * are said as the customer sees them, like in a mirror.
 */
function judge(pos: FacePosition, v: HTMLVideoElement, oval: HTMLElement | null, mirrored: boolean): Verdict {
  const vr = v.getBoundingClientRect();
  const or = oval?.getBoundingClientRect();
  if (!or || !vr.width || !pos.width) return { text: '', good: false };
  const faces = pos.faces.filter((f) => f.score >= 0.7);
  if (!faces.length) return { text: 'No face found – look at the camera', good: false };
  const face = faces[0];
  // a small face far behind (a poster, someone walking past) is fine; a second person next to the customer is not
  if (faces.length > 1 && faces[1].w * faces[1].h > 0.3 * face.w * face.h) return { text: 'Only one person in the photo', good: false };
  if (pos.brightness < 55) return { text: 'Too dark – add more light', good: false };
  const k = vr.width / pos.width;
  const fcx = face.x + face.w / 2;
  const cx = vr.left + k * (mirrored ? pos.width - fcx : fcx);
  const cy = vr.top + k * (face.y + face.h / 2);
  const size = (face.w * k) / or.width;
  if (size < 0.42) return { text: 'Move closer to the camera', good: false };
  if (size > 0.92) return { text: 'Move back a little', good: false };
  const dx = (cx - (or.left + or.width / 2)) / or.width;
  // the oval holds the whole head with the hair; the face itself sits a little below its middle
  const dy = (cy - (or.top + or.height / 2)) / or.height;
  if (dx < -0.14) return { text: 'Move a little to the right', good: false };
  if (dx > 0.14) return { text: 'Move a little to the left', good: false };
  if (dy < -0.12) return { text: 'Move down a little', good: false };
  if (dy > 0.22) return { text: 'Move up a little', good: false };
  const [re, le, nose, rm, lm] = face.points;
  if (re && le && nose && rm && lm) {
    const eyes = Math.hypot(le[0] - re[0], le[1] - re[1]) || 1;
    const roll = (Math.atan2(le[1] - re[1], le[0] - re[0]) * 180) / Math.PI;
    if (Math.abs(roll) > 10) return { text: 'Keep your head straight', good: false };
    const midX = (re[0] + le[0]) / 2;
    const midY = (re[1] + le[1]) / 2;
    const mouthY = (rm[1] + lm[1]) / 2;
    const turn = (nose[0] - midX) / eyes;
    const nod = (nose[1] - midY) / (mouthY - midY || 1);
    if (Math.abs(turn) > 0.22 || nod < 0.25 || nod > 0.85) return { text: 'Look straight at the camera', good: false };
  }
  return { text: 'Hold still…', good: true };
}

/**
 * Takes a photo with the computer's camera (or a phone's, in a browser): live preview, then Capture. Used for the
 * customer photo at the counter and for scanning ID cards and licences. The picture goes on to the crop step.
 */
export function WebcamCapture({
  title,
  facing = 'user',
  guide,
  onCancel,
  onCapture,
}: {
  title: string;
  facing?: 'user' | 'environment';
  /** "card" shows an ID-card shaped frame to line the card up with; "face" an oval. */
  guide?: 'card' | 'face';
  onCancel: () => void;
  onCapture: (file: File) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const oval = useRef<HTMLDivElement>(null);
  // auto-capture: only for the face oval
  const [auto, setAuto] = useState(guide === 'face');
  const [autoOff, setAutoOff] = useState('');
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    let stopped = false;
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('This browser cannot use the camera here. Choose a photo instead, or use "Phone (QR)".');
      return;
    }
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
      .then((s) => {
        if (stopped) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream.current = s;
        if (video.current) {
          video.current.srcObject = s;
          video.current.play().catch(() => undefined);
        }
      })
      .catch((e: Error) =>
        setError(e.name === 'NotAllowedError' ? 'Camera access was blocked. Allow the camera for this site in the browser, or use "Phone (QR)".' : 'No camera found on this computer. Choose a photo instead, or use "Phone (QR)".')
      );
    return () => {
      stopped = true;
      stream.current?.getTracks().forEach((t) => t.stop());
    };
  }, [facing]);

  const capture = () => {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    const g = c.getContext('2d');
    if (!g) return;
    // The preview is mirrored for selfies; the saved picture is not
    g.drawImage(v, 0, 0);
    c.toBlob(
      (blob) => {
        if (!blob) return;
        stream.current?.getTracks().forEach((t) => t.stop());
        onCapture(new File([blob], 'camera.jpg', { type: 'image/jpeg' }));
      },
      'image/jpeg',
      0.92
    );
  };

  const captureRef = useRef(capture);
  useLayoutEffect(() => {
    captureRef.current = capture;
  });

  // Auto-capture: a few times a second a small frame goes to KeyGo's server, which says where the face is (nothing is
  // stored). When the face sits right in the oval for HOLD_SECONDS, the photo is taken. Capture still works by hand.
  const autoOn = guide === 'face' && auto && !autoOff && ready && !error;
  useEffect(() => {
    if (!autoOn) return;
    let stop = false;
    let timer: number | undefined;
    let goodSince = 0;
    let fails = 0;
    const canvas = document.createElement('canvas');
    const next = () => {
      if (!stop) timer = window.setTimeout(tick, 200);
    };
    const tick = async () => {
      const v = video.current;
      if (stop || !v?.videoWidth) return next();
      canvas.width = FRAME_WIDTH;
      canvas.height = Math.round((v.videoHeight * FRAME_WIDTH) / v.videoWidth);
      canvas.getContext('2d')?.drawImage(v, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.75));
      if (stop || !blob) return next();
      let pos: FacePosition;
      try {
        pos = await facePosition(blob);
        fails = 0;
      } catch {
        if (++fails >= 3) {
          setCount(null);
          setAutoOff('Auto-capture stopped: the KeyGo server did not answer. Press Capture.');
          return;
        }
        return next();
      }
      if (stop) return;
      if (!pos.available) {
        setAutoOff('Auto-capture is not set up on this server. Press Capture.');
        return;
      }
      const v2 = video.current;
      const now = v2 ? judge(pos, v2, oval.current, facing === 'user') : { text: '', good: false };
      setVerdict(now);
      goodSince = now.good ? goodSince || performance.now() : 0;
      const left = goodSince ? HOLD_SECONDS - (performance.now() - goodSince) / 1000 : null;
      if (left !== null && left <= 0) {
        stop = true;
        setCount(null);
        captureRef.current();
        return;
      }
      setCount(left === null ? null : Math.ceil(left));
      next();
    };
    next();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [autoOn, facing]);

  const showAuto = guide === 'face' && auto && !autoOff && ready && !error;
  const good = showAuto && !!verdict?.good;

  useModalLayer(true, {
    onEnter: () => {
      if (ready && !error) capture();
    },
    onEscape: onCancel,
    ignoreInputs: false,
    containerRef: dialogRef,
  });

  const btn = (primary = false): React.CSSProperties => ({
    border: primary ? 'none' : '1px solid rgba(255,255,255,0.35)',
    background: primary ? '#FFBA00' : 'transparent',
    color: primary ? '#1B1B1B' : '#FFFFFF',
    borderRadius: 10,
    padding: '10px 18px',
    fontSize: 15,
    fontWeight: 700,
    cursor: 'pointer',
    minHeight: 44,
  });

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} style={{ position: 'fixed', inset: 0, zIndex: 10000, background: '#111', display: 'flex', flexDirection: 'column', color: '#fff', outline: 'none' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', gap: 8 }}>
        <button type="button" onClick={onCancel} style={btn()}>
          Cancel
        </button>
        <div style={{ fontWeight: 700, fontSize: 16 }}>{title}</div>
        <button type="button" onClick={capture} disabled={!ready || !!error} style={{ ...btn(true), opacity: ready && !error ? 1 : 0.5 }} aria-label="Capture">
          Capture
        </button>
      </div>
      <div style={{ position: 'relative', flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
        {error ? (
          <div style={{ padding: 24, textAlign: 'center', color: '#FFB4A8', maxWidth: 420 }}>{error}</div>
        ) : (
          <>
            <video
              ref={video}
              playsInline
              muted
              onLoadedMetadata={() => setReady(true)}
              style={{ maxWidth: '100%', maxHeight: '100%', transform: facing === 'user' ? 'scaleX(-1)' : undefined }}
            />
            {guide ? (
              <div
                ref={oval}
                aria-hidden
                style={{
                  position: 'absolute',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  border: good ? '4px solid #22C55E' : '3px dashed rgba(255,186,0,0.9)',
                  transition: 'border-color 0.2s',
                  borderRadius: guide === 'face' ? '50%' : 14,
                  width: guide === 'face' ? 'min(46vh, 60vw)' : 'min(80vw, 88vh)',
                  aspectRatio: guide === 'face' ? '3 / 4' : '1.586',
                  maxHeight: '80%',
                  pointerEvents: 'none',
                }}>
                {good && count ? <div style={{ fontSize: 96, fontWeight: 800, color: '#FFFFFF', textShadow: '0 2px 12px rgba(0,0,0,0.6)' }}>{count}</div> : null}
              </div>
            ) : null}
            {showAuto && verdict?.text ? (
              <div
                role="status"
                aria-live="polite"
                style={{
                  position: 'absolute',
                  bottom: 16,
                  left: '50%',
                  transform: 'translateX(-50%)',
                  background: good ? '#15803D' : 'rgba(0,0,0,0.72)',
                  color: '#FFFFFF',
                  borderRadius: 999,
                  padding: '8px 16px',
                  fontSize: 15,
                  fontWeight: 700,
                  whiteSpace: 'nowrap',
                }}>
                {verdict.text}
              </div>
            ) : null}
          </>
        )}
      </div>
      <div style={{ padding: '10px 16px 18px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, flexWrap: 'wrap', fontSize: 13 }}>
        <span style={{ opacity: 0.8 }}>
          {guide === 'card'
            ? 'Hold the card flat inside the frame, in good light, without glare.'
            : guide === 'face'
              ? autoOff || (auto ? 'Face the camera, no cap or sunglasses, in good light. The photo is taken by itself when the face fits the oval.' : 'Face the camera, no cap or sunglasses, in good light.')
              : 'Line up and press Capture.'}
        </span>
        {guide === 'face' && !autoOff && !error ? (
          <button
            type="button"
            onClick={() => {
              setAuto((a) => !a);
              setVerdict(null);
              setCount(null);
            }}
            aria-pressed={auto}
            style={{ ...btn(), padding: '6px 12px', minHeight: 32, fontSize: 13 }}>
            Auto-capture: {auto ? 'On' : 'Off'}
          </button>
        ) : null}
      </div>
    </div>,
    document.body
  );
}
