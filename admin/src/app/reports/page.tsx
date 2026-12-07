'use client';

import { SectionPage } from '../../components/portal/SectionPage';
import CustomerTab from '../../features/reports/CustomerTab';
import FastagTab from '../../features/reports/FastagTab';
import IncomeExpenseTab from '../../features/reports/IncomeExpenseTab';
import MaintenanceTab from '../../features/reports/MaintenanceTab';
import PeriodReportsTab from '../../features/reports/PeriodReportsTab';
import { ReportsProvider } from '../../features/reports/reportsShared';
import SalaryCommissionReportTab from '../../features/reports/SalaryCommissionReportTab';
import StaffAttendanceReportTab from '../../features/reports/StaffAttendanceReportTab';
import SummaryTab from '../../features/reports/SummaryTab';
import UtilizationTab from '../../features/reports/UtilizationTab';
import VehicleTab from '../../features/reports/VehicleTab';

export default function ReportsPage() {
  return (
    <ReportsProvider>
      <SectionPage
        section="reports"
        pendingIntegration="Figures are calculated live from KeyGo database records. Both CSV and PDF downloads generate real files."
        tabs={{
          summary: SummaryTab,
          'vehicle-wise': VehicleTab,
          'customer-wise': CustomerTab,
          'income-and-expense': IncomeExpenseTab,
          maintenance: MaintenanceTab,
          fastag: FastagTab,
          'period-reports': PeriodReportsTab,
          'vehicle-utilization': UtilizationTab,
          'staff-attendance': StaffAttendanceReportTab,
          'salary-and-commission': SalaryCommissionReportTab,
        }}
      />
    </ReportsProvider>
  );
}
