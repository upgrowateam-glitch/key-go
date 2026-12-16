'use client';

import { SectionPage } from '../../components/portal/SectionPage';
import ActiveRentalsTab from '../../features/tracking/ActiveRentalsTab';
import GpsMapTab from '../../features/tracking/GpsMapTab';
import RouteHistoryTab from '../../features/tracking/RouteHistoryTab';
import OverdueRentalsTab from '../../features/tracking/OverdueRentalsTab';
import UtilizationTab from '../../features/tracking/UtilizationTab';

export default function TrackingPage() {
  return (
    <SectionPage
      section="tracking"
      tabs={{
        'active-rentals': ActiveRentalsTab,
        'gps-map': GpsMapTab,
        'route-history': RouteHistoryTab,
        'overdue-rentals': OverdueRentalsTab,
        utilization: UtilizationTab,
      }}
    />
  );
}
