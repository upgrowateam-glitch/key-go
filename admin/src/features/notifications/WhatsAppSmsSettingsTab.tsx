import React from 'react';
import { View } from 'react-native';
import { useStaffSession } from '../../components/portal/PortalShell';
import { canAccess } from '../../services/auth';
import { SmsSetupCard } from './ServerMessages';
import { WhatsAppLinkCard } from './WhatsAppLinkCard';

/** Level 12: KeyGo's linked WhatsApp number and the SMS (MSG91) setup. Wording and channels are in Templates. */
export default function WhatsAppSmsSettingsTab() {
  const { session } = useStaffSession();
  // Same rule as the server: linking WhatsApp needs Settings edit access
  const canLinkWhatsApp = canAccess(session, 'settings', 'edit');
  return (
    <View>
      {canLinkWhatsApp ? <WhatsAppLinkCard /> : null}
      <SmsSetupCard />
    </View>
  );
}
