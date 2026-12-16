import QRCode from 'qrcode';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Linking, Text, View } from 'react-native';
import { Copy, Download, ExternalLink, Printer, RefreshCw } from 'lucide-react-native';
import { Button, ConfirmDialog, FormSheet } from '../../components/kit';
import { useApp } from '../../context/AppContext';
import { api, API_URL } from '../../lib/api';
import { useThemeColors } from '../../theme';
import type { Vehicle } from '../../types';

/**
 * QR document pass for each car, like the stickers of the old RentDocs site: the QR opens a public page with the
 * car's photo, RC, insurance and PUC. The link is secret and random; "Make new link" stops the old sticker working.
 */
const enc = encodeURIComponent;
export const docsUrl = (token: string) => `${API_URL}/v/${token}`;
export const fetchDocsToken = async (vehicleId: string) => (await api<{ token: string }>(`/admin/vehicles/${enc(vehicleId)}/docs-link`)).token;
const renewDocsToken = async (vehicleId: string) => (await api<{ token: string }>(`/admin/vehicles/${enc(vehicleId)}/docs-link`, { method: 'POST' })).token;
const fetchAllDocsTokens = () => api<{ vehicleId: string; token: string }[]>('/admin/vehicles/docs-links');

const GREEN = '#0C3B2E';
const YELLOW = '#FFBA00';

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new window.Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/** Printable sticker: number plate, car name, a large QR and what it shows. Returns a PNG data URL. */
export async function stickerPng(v: Pick<Vehicle, 'vehicleNumber' | 'name' | 'brand'>, url: string): Promise<string> {
  const W = 900;
  const H = 1260;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const font = (weight: number, size: number) => `${weight} ${size}px "Segoe UI", Roboto, Arial, sans-serif`;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = GREEN;
  ctx.fillRect(0, 0, W, 22);
  ctx.fillStyle = YELLOW;
  ctx.fillRect(0, 22, W, 8);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // number plate
  ctx.font = font(800, 74);
  const plate = v.vehicleNumber;
  const pw = Math.min(W - 80, ctx.measureText(plate).width + 70);
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#111111';
  ctx.beginPath();
  ctx.roundRect((W - pw) / 2, 70, pw, 118, 16);
  ctx.stroke();
  ctx.fillStyle = '#111111';
  ctx.fillText(plate, W / 2, 131, W - 120);
  ctx.font = font(600, 36);
  ctx.fillStyle = '#333333';
  ctx.fillText([v.brand, v.name].filter(Boolean).join(' '), W / 2, 238, W - 80);

  const qr = await loadImage(await QRCode.toDataURL(url, { margin: 0, width: 640, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#FFFFFF' } }));
  ctx.drawImage(qr, (W - 640) / 2, 290, 640, 640);

  ctx.fillStyle = GREEN;
  ctx.font = font(800, 42);
  ctx.fillText('Scan to view vehicle documents', W / 2, 1000, W - 60);
  ctx.font = font(600, 32);
  ctx.fillStyle = '#444444';
  ctx.fillText('Photo · RC · Insurance · PUC', W / 2, 1058);
  ctx.font = font(500, 22);
  ctx.fillStyle = '#777777';
  ctx.fillText(url.replace(/^https?:\/\//, ''), W / 2, 1110, W - 60);
  ctx.fillStyle = GREEN;
  ctx.fillRect(0, H - 90, W, 90);
  ctx.font = font(800, 40);
  ctx.fillStyle = '#FFFFFF';
  const keyW = ctx.measureText('Key').width;
  const goW = ctx.measureText('Go').width;
  ctx.textAlign = 'left';
  ctx.fillText('Key', W / 2 - (keyW + goW) / 2, H - 45);
  ctx.fillStyle = YELLOW;
  ctx.fillText('Go', W / 2 - (keyW + goW) / 2 + keyW, H - 45);
  return canvas.toDataURL('image/png');
}

const fileName = (plate: string) => `QR-${plate.replace(/[^A-Za-z0-9-]/g, '')}.png`;

function download(dataUrl: string, name: string) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Prints stickers from a hidden frame (no pop-up window), 2 per A4 page. */
function printStickers(images: { png: string; plate: string }[]) {
  const frame = document.createElement('iframe');
  frame.style.position = 'fixed';
  frame.style.right = '0';
  frame.style.bottom = '0';
  frame.style.width = '0';
  frame.style.height = '0';
  frame.style.border = '0';
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>KeyGo QR stickers</title>
<style>@page{size:A4;margin:10mm}body{margin:0;font-family:Arial,sans-serif}
.sheet{display:grid;grid-template-columns:1fr 1fr;gap:8mm}
.label{border:1.5px dashed #999;border-radius:8px;padding:4mm;break-inside:avoid;text-align:center}
img{width:100%;height:auto;display:block}</style></head><body><div class="sheet">
${images.map((i) => `<div class="label"><img src="${i.png}" alt="QR ${i.plate}"></div>`).join('')}
</div></body></html>`);
  doc.close();
  const imgs = Array.from(doc.images);
  Promise.all(imgs.map((img) => (img.complete ? Promise.resolve() : new Promise((r) => ((img.onload = r), (img.onerror = r)))))).then(() => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 60_000);
  });
}

/** The QR sheet of one car: sticker preview, download, print, open, copy and make a new link. */
export function DocsQrSheet({ vehicle, onClose }: { vehicle: Vehicle; onClose: () => void }) {
  const colors = useThemeColors();
  const { showToast } = useApp();
  const [url, setUrl] = useState('');
  const [png, setPng] = useState('');
  const [error, setError] = useState('');
  const [renewOpen, setRenewOpen] = useState(false);

  const show = async (token: string) => {
    const u = docsUrl(token);
    setUrl(u);
    setPng(await stickerPng(vehicle, u));
  };

  useEffect(() => {
    fetchDocsToken(vehicle.id)
      .then(show)
      .catch((e) => setError((e as Error).message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vehicle.id]);

  const renew = async () => {
    setRenewOpen(false);
    try {
      setPng('');
      await show(await renewDocsToken(vehicle.id));
      showToast('New link made · print the new sticker; the old one no longer works');
    } catch (e) {
      showToast((e as Error).message);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      showToast('Link copied');
    } catch {
      showToast(url);
    }
  };

  return (
    <FormSheet
      visible
      title={`QR document pass · ${vehicle.vehicleNumber}`}
      onClose={onClose}
      footer={<Button label="Close" variant="outline" onPress={onClose} />}>
      {error ? (
        <Text style={{ color: colors.danger }}>{error}</Text>
      ) : !png ? (
        <View style={{ paddingVertical: 40, alignItems: 'center' }}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : (
        <View style={{ alignItems: 'center', gap: 12 }}>
          <Image source={{ uri: png }} style={{ width: 260, height: 364, borderRadius: 8, borderWidth: 1, borderColor: colors.line }} accessibilityLabel={`QR sticker for ${vehicle.vehicleNumber}`} />
          <Text style={{ color: colors.muted, fontSize: 12.5, textAlign: 'center' }}>
            Stick this in the car. Anyone who scans it sees the car's photo, RC, insurance and PUC, without signing in. Rejected files are not shown.
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center' }}>
            <Button label="Download" size="sm" icon={(c) => <Download size={14} color={c} />} onPress={() => download(png, fileName(vehicle.vehicleNumber))} />
            <Button label="Print" size="sm" variant="outline" icon={(c) => <Printer size={14} color={c} />} onPress={() => printStickers([{ png, plate: vehicle.vehicleNumber }])} />
            <Button label="Open page" size="sm" variant="outline" icon={(c) => <ExternalLink size={14} color={c} />} onPress={() => Linking.openURL(url)} />
            <Button label="Copy link" size="sm" variant="outline" icon={(c) => <Copy size={14} color={c} />} onPress={copy} />
          </View>
          <Button label="Make new link" size="sm" variant="ghost" icon={(c) => <RefreshCw size={14} color={c} />} onPress={() => setRenewOpen(true)} />
        </View>
      )}
      <ConfirmDialog
        visible={renewOpen}
        title="Make a new link?"
        message="The QR sticker already in the car will stop working. Print and stick the new one."
        confirmLabel="Make new link"
        danger
        onConfirm={renew}
        onCancel={() => setRenewOpen(false)}
      />
    </FormSheet>
  );
}

/** Prints the stickers of every car that is not sold (2 per A4 page). */
export async function printAllStickers(vehicles: Vehicle[]) {
  const tokens = await fetchAllDocsTokens();
  const byId = new Map(vehicles.map((v) => [v.id, v]));
  const list = tokens
    .map((t) => ({ v: byId.get(t.vehicleId), token: t.token }))
    .filter((x): x is { v: Vehicle; token: string } => !!x.v)
    .sort((a, b) => a.v.vehicleNumber.localeCompare(b.v.vehicleNumber));
  const images = [];
  for (const x of list) images.push({ png: await stickerPng(x.v, docsUrl(x.token)), plate: x.v.vehicleNumber });
  printStickers(images);
  return images.length;
}
