'use client';

import { SectionPage } from '../../components/portal/SectionPage';
import CampaignsTab from '../../features/marketing/CampaignsTab';
import CustomerSegmentsTab from '../../features/marketing/CustomerSegmentsTab';
import ReferralCodesTab from '../../features/marketing/ReferralCodesTab';
import CustomerCommissionTab from '../../features/marketing/CustomerCommissionTab';
import LoyaltyPointsTab from '../../features/marketing/LoyaltyPointsTab';
import GiftsRewardsTab from '../../features/marketing/GiftsRewardsTab';
import AutomationTab from '../../features/marketing/AutomationTab';

export default function MarketingPage() {
  return (
    <SectionPage
      section="marketing"
      pendingIntegration="Campaigns, follow-ups, vouchers and rewards reach customers in the Customer App. WhatsApp goes only to customers who said yes to offers (when WhatsApp is connected), up to your daily limit. SMS, email and the website widget are not connected yet."
      tabs={{
        campaigns: CampaignsTab,
        'customer-segments': CustomerSegmentsTab,
        'referral-codes': ReferralCodesTab,
        'customer-commission': CustomerCommissionTab,
        'loyalty-points': LoyaltyPointsTab,
        'gifts-and-rewards': GiftsRewardsTab,
        automation: AutomationTab,
      }}
    />
  );
}
