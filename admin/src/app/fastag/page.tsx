'use client';

import { SectionPage } from '../../components/portal/SectionPage';
import FastagOverviewTab from '../../features/fastag/FastagOverviewTab';
import TollTransactionsTab from '../../features/fastag/TollTransactionsTab';
import CustomerTollBillingTab from '../../features/fastag/CustomerTollBillingTab';
import TollReportsTab from '../../features/fastag/TollReportsTab';

export default function FastagPage() {
  return (
    <SectionPage
      section="fastag"
      pendingIntegration="Tolls are entered here from the bank's FASTag statement or SMS until the bank's API is connected. Recharges are done in the bank's app and recorded here with the reference."
      tabs={{
        'fastag-overview': FastagOverviewTab,
        'toll-transactions': TollTransactionsTab,
        'customer-toll-billing': CustomerTollBillingTab,
        'toll-reports': TollReportsTab,
      }}
    />
  );
}
