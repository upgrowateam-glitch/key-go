import { useRouter } from '@/shims/expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { CreditCard, Database, Globe, MapPin, MessageCircle, RefreshCw, Server, Smartphone, Wallet } from 'lucide-react-native';
import { Badge, Button, Card, Grid, Section, type Tone } from '../../components/kit';
import { ResourceState } from '../../components/portal/ResourceState';
import { useResponsive } from '../../hooks/useResponsive';
import { api } from '../../lib/api';
import { useThemeColors } from '../../theme';

interface IntegrationHealth {
  checkedAt: string;
  api: { status: 'connected'; uptimeSec: number; env: string };
  database: { status: 'connected' | 'error'; vehicles: number; bookings: number; customers: number };
  apps: {
    adminPortal: { status: 'connected'; transport: string };
    customerApp: { status: 'connected'; transport: string };
  };
  paymentGateway: { gateway: string; mode: 'razorpay' | 'test'; status: 'connected' | 'test_mode' };
  gpsProvider: { status: 'connected' | 'unconfigured' | 'error'; activeDevices: number; message: string };
  fastagProvider: { status: 'manual_ready'; taggedVehicles: number; manualEntries: number; message: string };
  messaging: { whatsappStatus: string; whatsappPhone: string | null; smsStatus: 'configured' | 'unconfigured' };
}

export default function IntegrationsTab() {
  const router = useRouter();
  const colors = useThemeColors();
  const { cols } = useResponsive();
  const [data, setData] = useState<IntegrationHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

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
  }[] = [
    {
      key: 'customer-app',
      title: 'Customer mobile app',
      subtitle: 'Expo React Native (iOS / Android / Web)',
      detail: `Sync transport: ${data.apps.customerApp.transport}`,
      badge: 'Connected',
      tone: 'success',
      icon: (c) => <Smartphone size={18} color={c} />,
    },
    {
      key: 'admin-portal',
      title: 'Admin web portal',
      subtitle: 'Operations, billing, fleet & reports',
      detail: `Sync transport: ${data.apps.adminPortal.transport}`,
      badge: 'Connected',
      tone: 'success',
      icon: (c) => <Globe size={18} color={c} />,
    },
    {
      key: 'api',
      title: 'Backend API',
      subtitle: `NestJS (${data.api.env})`,
      detail: `Uptime ${Math.floor(data.api.uptimeSec / 60)} min · Checked just now`,
      badge: 'Online',
      tone: 'success',
      icon: (c) => <Server size={18} color={c} />,
    },
    {
      key: 'db',
      title: 'PostgreSQL database',
      subtitle: 'Prisma ORM live storage',
      detail: `${data.database.vehicles} active cars · ${data.database.customers} customers · ${data.database.bookings} bookings`,
      badge: data.database.status === 'connected' ? 'Healthy' : 'Error',
      tone: data.database.status === 'connected' ? 'success' : 'danger',
      icon: (c) => <Database size={18} color={c} />,
    },
    {
      key: 'payment',
      title: 'Payment gateway',
      subtitle: `${data.paymentGateway.gateway} online checkout`,
      detail: data.paymentGateway.mode === 'razorpay' ? 'Live Razorpay Keys active with HMAC verification.' : 'Running in server Test Order mode until Razorpay keys are saved.',
      badge: data.paymentGateway.mode === 'razorpay' ? 'Live keys' : 'Test mode',
      tone: data.paymentGateway.mode === 'razorpay' ? 'success' : 'warning',
      icon: (c) => <Wallet size={18} color={c} />,
      actionLabel: 'Payment settings',
      actionPath: '/settings?tab=payment-settings',
    },
    {
      key: 'gps',
      title: 'GPS provider',
      subtitle: 'Traccar live telematics',
      detail: data.gpsProvider.message,
      badge: data.gpsProvider.status === 'connected' ? `Live (${data.gpsProvider.activeDevices})` : data.gpsProvider.status === 'unconfigured' ? 'Not set' : 'Offline',
      tone: data.gpsProvider.status === 'connected' ? 'success' : data.gpsProvider.status === 'unconfigured' ? 'warning' : 'danger',
      icon: (c) => <MapPin size={18} color={c} />,
      actionLabel: 'GPS map',
      actionPath: '/tracking?tab=gps-map',
    },
    {
      key: 'fastag',
      title: 'FASTag data provider',
      subtitle: 'NETC / Issuing Bank Toll Feed',
      detail: `${data.fastagProvider.taggedVehicles} tagged cars · ${data.fastagProvider.manualEntries} manual toll entries. ${data.fastagProvider.message}`,
      badge: 'Manual / API pending',
      tone: 'warning',
      icon: (c) => <CreditCard size={18} color={c} />,
      actionLabel: 'FASTag management',
      actionPath: '/fastag',
    },
    {
      key: 'messaging',
      title: 'WhatsApp & SMS providers',
      subtitle: 'Baileys WhatsApp Web + SMS DLT gateway',
      detail: `WhatsApp: ${data.messaging.whatsappStatus}${data.messaging.whatsappPhone ? ` (+${data.messaging.whatsappPhone})` : ''} · SMS: ${data.messaging.smsStatus}`,
      badge: data.messaging.whatsappStatus === 'connected' ? 'WhatsApp live' : 'Action needed',
      tone: data.messaging.whatsappStatus === 'connected' ? 'success' : 'warning',
      icon: (c) => <MessageCircle size={18} color={c} />,
      actionLabel: 'WhatsApp & SMS',
      actionPath: '/notifications?tab=whatsapp-and-sms-settings',
    },
  ];

  return (
    <View>
      <Section
        title="System & final integrations"
        subtitle="Live health and readiness across apps, database, payment, GPS, FASTag and messaging"
        style={{ marginTop: 0 }}
        action={<Button label={loading ? 'Checking…' : 'Refresh status'} size="sm" variant="outline" disabled={loading} icon={(c) => <RefreshCw size={14} color={c} />} onPress={() => void load()} />}>
        <Grid cols={cols(1, 2, 2)} gap={14}>
          {cards.map((item) => (
            <Card key={item.key}>
              <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
                <View style={{ width: 38, height: 38, borderRadius: 10, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' }}>
                  {item.icon(colors.primaryText)}
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <Text style={{ color: colors.txt, fontSize: 15, fontWeight: '800' }}>{item.title}</Text>
                    <Badge label={item.badge} tone={item.tone} />
                  </View>
                  <Text style={{ color: colors.muted, fontSize: 12, marginTop: 2 }}>{item.subtitle}</Text>
                  <Text style={{ color: colors.txt, fontSize: 12.5, lineHeight: 18, marginTop: 8 }}>{item.detail}</Text>
                  {item.actionLabel && item.actionPath ? (
                    <View style={{ marginTop: 10, alignItems: 'flex-start' }}>
                      <Button label={item.actionLabel} size="sm" variant="outline" onPress={() => router.push(item.actionPath as any)} />
                    </View>
                  ) : null}
                </View>
              </View>
            </Card>
          ))}
        </Grid>
      </Section>
    </View>
  );
}
