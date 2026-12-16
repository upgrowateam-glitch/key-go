import { Module } from '@nestjs/common';
import { AdminController } from './admin/admin.controller';
import { FilesController } from './admin/files.controller';
import { AuditService } from './identity/audit.service';
import { CustomerDocumentsController, IdentityController, PublicIdentityLinksController } from './identity/identity.controller';
import { DocumentChecksService } from './identity/checks/document-checks.service';
import { IdentityLinksService } from './identity/identity-links.service';
import { IdentityService } from './identity/identity.service';
import { DriverPayController } from './payroll/driver-pay.controller';
import { ExtensionsController } from './admin/extensions.controller';
import { ExtensionsService } from './domain/extensions.service';
import { StorageCleanupService } from './domain/storage-cleanup.service';
import { StorageController } from './admin/storage.controller';
import { DriverPayService } from './payroll/driver-pay.service';
import { PhotoLinksService, PublicPhotoLinksController, VehiclePhotoLinksController } from './admin/vehicle-photo-links';
import { CarDocsController, CarDocsService, PublicCarDocsController } from './admin/car-docs.controller';
import { UsersController } from './admin/users.controller';
import { DriverController } from './admin/driver.controller';
import { WhatsAppController } from './whatsapp/whatsapp.controller';
import { GpsController } from './gps/gps.controller';
import { TraccarService } from './gps/traccar.service';
import { OsrmService } from './gps/osrm.service';
import { RouteHistoryService } from './gps/route-history.service';
import { RouteHistoryController } from './gps/route-history.controller';
import { MapTilesController } from './gps/map-tiles.controller';
import { VehiclePhotosController } from './customer/vehicle-photos.controller';
import { WhatsAppService } from './whatsapp/whatsapp.service';
import { MeController } from './customer/me.controller';
import { BookingFormsController, PublicBookingFormsController } from './admin/booking-forms.controller';
import { BookingFormsService } from './domain/booking-forms.service';
import { PublicController } from './customer/public.controller';
import { BookingsService } from './domain/bookings.service';
import { IntegrationsController } from './admin/integrations.controller';
import { PaymentsService } from './domain/payments.service';
import { StoreService } from './domain/store.service';
import { PaymentsController } from './customer/payments.controller';
import { PublicPaymentsController } from './customer/public-payments.controller';
import { StaffSyncService } from './domain/staff-sync.service';
import { RemindersService } from './domain/reminders.service';
import { AgreementsService } from './domain/agreements.service';
import { AgreementsController, CustomerAgreementsController, PublicPdfController } from './admin/agreements.controller';
import { BookingFlowController } from './admin/booking-flow.controller';
import { HoldsController } from './customer/holds.controller';
import { HoldsService } from './domain/holds.service';
import { CustomerInspectionsController, InspectionsController, PublicInspectionPhotoController } from './admin/inspections.controller';
import { InspectionsService } from './domain/inspections.service';
import { CustomerTrackingController, TrackingController } from './admin/tracking.controller';
import { TrackingService } from './domain/tracking.service';
import { FleetCareController } from './admin/fleet-care.controller';
import { FleetCareService } from './domain/fleet-care.service';
import { CustomerCodesController, PublicCodesController, StaffCommissionController } from './admin/staff-commission.controller';
import { StaffTimeService } from './domain/staff-time.service';
import { CommissionService } from './domain/commission.service';
import { CustomerRewardsController, MarketingController } from './admin/marketing.controller';
import { MarketingService } from './domain/marketing.service';
import { SmsService } from './messaging/sms.service';
import { MessagesService } from './messaging/messages.service';
import { MessagesController } from './messaging/messages.controller';

/** The REST API used by the admin portal (/admin) and the customer app (/me, /public). */
@Module({
  controllers: [AdminController, UsersController, FilesController, DriverController, WhatsAppController, GpsController, MeController, PublicController, PaymentsController, PublicPaymentsController, VehiclePhotosController, VehiclePhotoLinksController, PublicPhotoLinksController, IdentityController, PublicIdentityLinksController, CustomerDocumentsController, DriverPayController, ExtensionsController, StorageController, BookingFlowController, IntegrationsController, AgreementsController, CustomerAgreementsController, PublicPdfController, InspectionsController, CustomerInspectionsController, PublicInspectionPhotoController, TrackingController, CustomerTrackingController, FleetCareController, StaffCommissionController, PublicCodesController, CustomerCodesController, MarketingController, CustomerRewardsController, MessagesController, BookingFormsController, PublicBookingFormsController, HoldsController, RouteHistoryController, MapTilesController, CarDocsController, PublicCarDocsController],
  providers: [StoreService, BookingsService, PaymentsService, WhatsAppService, StaffSyncService, TraccarService, PhotoLinksService, AuditService, IdentityService, DocumentChecksService, IdentityLinksService, DriverPayService, ExtensionsService, StorageCleanupService, RemindersService, AgreementsService, InspectionsService, TrackingService, FleetCareService, StaffTimeService, CommissionService, MarketingService, SmsService, MessagesService, BookingFormsService, HoldsService, OsrmService, RouteHistoryService, CarDocsService],
})
export class ApiModule {}
