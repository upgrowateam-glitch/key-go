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
      pendingIntegration="Upload the statement from your bank's FASTag fleet portal under Toll Transactions (CSV or Excel): tolls are matched to the car and rental, recharges go on the balance, and rows already recorded are skipped. Single tolls can still be added by hand."
      tabs={{
        'fastag-overview': FastagOverviewTab,
        'toll-transactions': TollTransactionsTab,
        'customer-toll-billing': CustomerTollBillingTab,
        'toll-reports': TollReportsTab,
      }}
    />
  );
}
