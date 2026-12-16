import { useRouter } from '@/shims/expo-router';
import { Settings2 } from 'lucide-react-native';
import { View } from 'react-native';
import { ThemedText as Text } from '../../components/kit';
import { Button, Card, Section } from '../../components/kit';
import { MessageTemplatesSection } from '../notifications/ServerMessages';

/**
 * Level 12: notification settings live on KeyGo's server — each message's wording and channels (here and in
 * Notifications → Templates), and what is sent by itself (Notifications → Automation). Staff alerts go to the phone
 * number in Settings → Company profile.
 */
export default function NotificationSettingsTab() {
  const router = useRouter();
  return (
    <View>
      <Section
        title="Where messages go"
        subtitle="Customers get messages in the app, on WhatsApp and by SMS as set for each message"
        action={<Button label="Automatic messages" size="sm" variant="outline" icon={(c) => <Settings2 size={14} color={c} />} onPress={() => router.push('/notifications?tab=automation')} />}
        style={{ marginTop: 0 }}>
        <Card>
          <Text style={{ fontSize: 13, lineHeight: 20 }}>
            Staff alerts (loan EMIs, insurance, PUC and service) go to the admin portal and to KeyGo&apos;s phone number in Company profile. WhatsApp is sent from KeyGo&apos;s linked number,
            and SMS through MSG91 once it is set up (Notifications → WhatsApp & SMS).
          </Text>
        </Card>
      </Section>
      <MessageTemplatesSection />
    </View>
  );
}
