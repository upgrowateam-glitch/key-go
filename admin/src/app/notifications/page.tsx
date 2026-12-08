'use client';

import { SectionPage } from '../../components/portal/SectionPage';
import NotificationCenterTab from '../../features/notifications/NotificationCenterTab';
import RemindersTab from '../../features/notifications/RemindersTab';
import TemplatesTab from '../../features/notifications/TemplatesTab';
import AutomationTab from '../../features/notifications/AutomationTab';
import DeliveryHistoryTab from '../../features/notifications/DeliveryHistoryTab';
import WhatsAppSmsSettingsTab from '../../features/notifications/WhatsAppSmsSettingsTab';

export default function NotificationsPage() {
  return (
    <SectionPage
      section="notifications"
      pendingIntegration="Messages are sent by KeyGo's server: in the app, on WhatsApp from KeyGo's linked number, and by SMS once MSG91 is set up. Every WhatsApp and SMS attempt is in Delivery history."
      tabs={{
        'notification-center': NotificationCenterTab,
        reminders: RemindersTab,
        templates: TemplatesTab,
        automation: AutomationTab,
        'delivery-history': DeliveryHistoryTab,
        'whatsapp-and-sms-settings': WhatsAppSmsSettingsTab,
      }}
    />
  );
}
