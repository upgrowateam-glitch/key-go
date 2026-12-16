import { useRouter } from '@/shims/expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { CreditCard, Database, Globe, MapPin, MessageCircle, RefreshCw, Server, Smartphone, Wallet } from 'lucide-react-native';
import { Badge, Button, Card, Grid, Section, type Tone } from '../../components/kit';
import { ResourceState } from '../../components/portal/ResourceState';
import { useResponsive } from '../../hooks/useResponsive';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { useThemeColors } from '../../theme';

interface IntegrationHealth {
  checkedAt: string;
  api: { status: 'connected'; uptimeSec: number; env: string };
  database: { status: 'connected' | 'error'; vehicles: number; bookings: number; customers: number; sizeMb: number | null };
  apps: {
    adminPortal: { status: 'connected'; transport: string; online: number };
    customerApp: { status: 'connected'; transport: string; online: number };
  };
  paymentGateway: { gateway: string; mode: 'razorpay' | 'test'; status: 'connected' | 'test_mode'; lastOnlinePayment: string | null };
  gpsProvider: {
    status: 'connected' | 'unconfigured' | 'error';
    activeDevices: number;
    devices: number;
    linkedCars: number;
    reportingNow: number;
    unlinkedDevices: number;
    message: string;
    urls: { web: string | null; ingest: string | null };
  };
  /** Route history: KeyGo's own road snapping (OSRM) and map file (older servers do not send it) */
  routeHistory?: { roadSnapping: 'running' | 'not set up' | 'not answering'; ownMap: 'on server' | 'file missing' | 'not set up' };
  fastagProvider: { status: 'manual_ready'; taggedVehicles: number; manualEntries: number; tollsThisMonth: number; lastStatementImport: string | null; lowBalance: number; message: string };
  messaging: {
    whatsappStatus: string;
    whatsappPhone: string | null;
    smsStatus: 'configured' | 'unconfigured';
    smsTemplates: { on: number; withTemplateId: number };
    last24h: { sent: number; failed: number; skipped: number };
  };
}

const uptime = (sec: number) => (sec < 3600 ? `${Math.floor(sec / 60)} min` : sec < 86_400 ? `${Math.floor(sec / 3600)} h` : `${Math.floor(sec / 86_400)} days`);

export default function IntegrationsTab() {
  const router = useRouter();
  const colors = useThemeColors();
  const { cols } = useResponsive();
  const [data, setData] = useState<IntegrationHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [guide, setGuide] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await api<IntegrationHealth>('/admin/integrations/status'));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (error || (!data && loading)) {
    return <ResourceState loading={loading} error={error || undefined} onRetry={() => void load()} />;
  }
  if (!data) return null;

  const gps = data.gpsProvider;
  const fastag = data.fastagProvider;
  const msg = data.messaging;
  const waLinked = msg.whatsappStatus === 'connected';
  const smsReady = msg.smsStatus === 'configured' && msg.smsTemplates.on > 0 && msg.smsTemplates.withTemplateId === msg.smsTemplates.on;

  const cards: {
    key: string;
    title: string;
    subtitle: string;
    detail: string;
    badge: string;
    tone: Tone;
    icon: (c: string) => React.ReactNode;
    actionLabel?: string;
    actionPath?: string;
    extra?: React.ReactNode;
  }[] = [
    {
      key: 'api',
      title: 'KeyGo server (API)',
      subtitle: `Running in ${data.api.env}`,
      detail: `Up for ${uptime(data.api.uptimeSec)} · checked ${new Date(data.checkedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`,
      badge: 'Online',
      tone: 'success',
      icon: (c) => <Server size={18} color={c} />,
    },
    {
      key: 'db',
      title: 'PostgreSQL database',
      subtitle: data.database.sizeMb !== null ? `${data.database.sizeMb} MB · backed up every night (encrypted, Google Drive)` : 'Backed up every night (encrypted, Google Drive)',
      detail: `${data.database.vehicles} cars · ${data.database.customers} customers · ${data.database.bookings} bookings`,
      badge: data.database.status === 'connected' ? 'Healthy' : 'Not reachable',
      tone: data.database.status === 'connected' ? 'success' : 'danger',
      icon: (c) => <Database size={18} color={c} />,
    },
    {
      key: 'admin-portal',
      title: 'Admin portal',
      subtitle: 'Live updates over WebSocket',
      detail: `${data.apps.adminPortal.online} staff member(s) have the portal open now.`,
      badge: 'Online',
      tone: 'success',
      icon: (c) => <Globe size={18} color={c} />,
    },
    {
      key: 'customer-app',
      title: 'Customer app',
      subtitle: 'Android app and web, updated over the air',
      detail: `${data.apps.customerApp.online} customer(s) have the app open now.`,
      badge: 'Online',
      tone: 'success',
      icon: (c) => <Smartphone size={18} color={c} />,
    },
    {
      key: 'payment',
      title: 'Payment gateway',
      subtitle: `${data.paymentGateway.gateway} online payments`,
      detail: `${data.paymentGateway.mode === 'razorpay' ? 'Live Razorpay keys, every payment verified by the server.' : 'Test mode: no real money is taken until the Razorpay keys are saved.'} ${data.paymentGateway.lastOnlinePayment ? `Last online payment ${formatDate(data.paymentGateway.lastOnlinePayment)}.` : 'No online payment received yet.'}`,
      badge: data.paymentGateway.mode === 'razorpay' ? 'Live' : 'Test mode',
      tone: data.paymentGateway.mode === 'razorpay' ? 'success' : 'warning',
      icon: (c) => <Wallet size={18} color={c} />,
      actionLabel: 'Payment settings',
      actionPath: '/settings?tab=payment-settings',
    },
    {
      key: 'gps',
      title: 'GPS tracking',
      subtitle: 'Traccar GPS server (on the KeyGo VPS)',
      detail: `${gps.message}${data.routeHistory ? ` Route history: road snapping ${data.routeHistory.roadSnapping} · own map ${data.routeHistory.ownMap}.` : ''}`,
      badge:
        gps.status === 'unconfigured'
          ? 'Not set up'
          : gps.status === 'error'
            ? 'Not reachable'
            : gps.linkedCars === 0
              ? 'No cars linked'
              : gps.reportingNow === gps.linkedCars
                ? `Live (${gps.reportingNow})`
                : `${gps.reportingNow}/${gps.linkedCars} live`,
      tone: gps.status === 'error' ? 'danger' : gps.status === 'connected' && gps.linkedCars > 0 && gps.reportingNow === gps.linkedCars ? 'success' : 'warning',
      icon: (c) => <MapPin size={18} color={c} />,
      actionLabel: 'GPS map',
      actionPath: '/tracking?tab=gps-map',
      extra: <Button label={guide ? 'Hide device setup guide' : 'How to add a GPS device'} size="sm" variant="ghost" onPress={() => setGuide(!guide)} />,
    },
    {
      key: 'fastag',
      title: 'FASTag',
      subtitle: "Bank statement upload (no live bank feed)",
      detail: `${fastag.taggedVehicles} car(s) with a tag · ${fastag.tollsThisMonth} toll(s) this month · ${fastag.lastStatementImport ? `last statement uploaded ${formatDate(fastag.lastStatementImport.slice(0, 10))}` : 'no statement uploaded yet'}${fastag.lowBalance ? ` · ${fastag.lowBalance} car(s) on low balance` : ''}. ${fastag.message}`,
      badge: fastag.lowBalance ? 'Low balance' : fastag.lastStatementImport ? 'Statement upload' : 'Upload a statement',
      tone: fastag.lowBalance ? 'danger' : fastag.lastStatementImport ? 'success' : 'warning',
      icon: (c) => <CreditCard size={18} color={c} />,
      actionLabel: 'Toll transactions',
      actionPath: '/fastag?tab=toll-transactions',
    },
    {
      key: 'messaging',
      title: 'WhatsApp & SMS',
      subtitle: "WhatsApp from KeyGo's linked number · SMS through MSG91",
      detail: `WhatsApp: ${waLinked ? `linked${msg.whatsappPhone ? ` (+${msg.whatsappPhone})` : ''}` : 'not linked'} · SMS: ${
        msg.smsStatus === 'configured' ? (msg.smsTemplates.on ? `${msg.smsTemplates.withTemplateId} of ${msg.smsTemplates.on} SMS message(s) have an approved template ID` : 'set up, no message uses SMS yet') : 'not set up (needs DLT registration and the MSG91 key)'
      }. Last 24 hours: ${msg.last24h.sent} sent, ${msg.last24h.failed} failed${msg.last24h.skipped ? `, ${msg.last24h.skipped} skipped` : ''}.`,
      badge: !waLinked ? 'WhatsApp not linked' : msg.last24h.failed ? `${msg.last24h.failed} failed` : smsReady ? 'WhatsApp + SMS' : 'WhatsApp live',
      tone: !waLinked || msg.last24h.failed ? 'warning' : 'success',
      icon: (c) => <MessageCircle size={18} color={c} />,
      actionLabel: 'Delivery history',
      actionPath: '/notifications?tab=delivery-history',
    },
  ];

  const step = (n: number, title: string, body: string) => (
    <View key={n} style={{ flexDirection: 'row', gap: 10, marginTop: 10 }}>
      <Text style={{ color: colors.primaryText, fontWeight: '800', width: 18 }}>{n}.</Text>
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.txt, fontWeight: '700', fontSize: 13 }}>{title}</Text>
        <Text style={{ color: colors.muted, fontSize: 12.5, lineHeight: 18, marginTop: 2 }}>{body}</Text>
      </View>
    </View>
  );
  const ingest = gps.urls.ingest ? `https://${gps.urls.ingest}` : 'the GPS address KeyGo gave you (https://gps-in.…)';
  const web = gps.urls.web ? `https://${gps.urls.web}` : 'the GPS server website (https://gps.…)';

  return (
    <View>
      <Section
        title="System & integrations"
        subtitle="Live status of the server, database, apps, payments, GPS, FASTag and messages"
        style={{ marginTop: 0 }}
        action={<Button label={loading ? 'Checking…' : 'Refresh status'} size="sm" variant="outline" disabled={loading} icon={(c) => <RefreshCw size={14} color={c} />} onPress={() => void load()} />}>
        <Grid cols={cols(1, 2, 2)} gap={14}>
          {cards.map((item) => (
            <Card key={item.key}>
              <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
                <View style={{ width: 38, height: 38, borderRadius: 10, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' }}>{item.icon(colors.primaryText)}</View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <Text style={{ color: colors.txt, fontSize: 15, fontWeight: '800', flexShrink: 1 }}>{item.title}</Text>
                    <Badge label={item.badge} tone={item.tone} />
                  </View>
                  <Text style={{ color: colors.muted, fontSize: 12, marginTop: 2 }}>{item.subtitle}</Text>
                  <Text style={{ color: colors.txt, fontSize: 12.5, lineHeight: 18, marginTop: 8 }}>{item.detail}</Text>
                  {item.actionLabel || item.extra ? (
                    <View style={{ marginTop: 10, flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'flex-start' }}>
                      {item.actionLabel && item.actionPath ? <Button label={item.actionLabel} size="sm" variant="outline" onPress={() => router.push(item.actionPath as never)} /> : null}
                      {item.extra}
                    </View>
                  ) : null}
                </View>
              </View>
            </Card>
          ))}
        </Grid>
      </Section>

      {guide ? (
        <Section title="Add a GPS device" subtitle="A phone in the car, or a GPS tracker that can send to a web address">
          <Card>
            {step(1, 'Phone in the car (quickest)', `Install "Traccar Client" from the Play Store on a phone that stays in the car. In its settings: Server URL = ${ingest}, Device identifier = the car number without spaces (for example KA01AB1234), Frequency = 30 seconds, and turn on Service status. Allow location "all the time" and switch off battery saving for the app.`)}
            {step(2, 'Add the device in the GPS server', `Open ${web}, sign in, press + (Add device), give the car's name and use exactly the same identifier as on the phone or tracker.`)}
            {step(3, 'Link it to the car in KeyGo', 'Fleet → the car → Edit vehicle → "GPS device ID" = the same identifier. Save.')}
            {step(4, 'Check', 'Within a minute the car shows on Live Tracking → GPS map, and this page shows it as live. If not, check the identifier is the same in all three places and that the phone has internet.')}
            {step(5, 'A GPS tracker (hardware)', `Trackers that can send to a web address (OsmAnd / HTTP) work the same way: set the server to ${ingest} and use the tracker's IMEI as the identifier. Most trackers (GT06, Teltonika, H02…) use their own protocol and port instead: send the model to your developer, who switches that protocol on and opens its port on the VPS. Only then point the tracker (by SMS command or its app) to the VPS address and port.`)}
          </Card>
        </Section>
      ) : null}
    </View>
  );
}
