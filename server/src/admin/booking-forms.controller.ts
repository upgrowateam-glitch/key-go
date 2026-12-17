import { Body, Controller, Get, Param, Post, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import type { Request } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { MAX_IDENTITY_BYTES } from '../identity/identity.service';
import { Can, CurrentUser, type AuthPayload } from '../auth/auth.decorators';
import { customerSiteBase, portalBase } from '../common/portal-url';
import { BookingFormsService } from '../domain/booking-forms.service';
import type { Json } from '../domain/mappers';

/** Where the customer signed from: their address and browser (kept with the signature, as for rental agreements). */
const signerOf = (req: Request) => ({
  ip: String(req.headers['x-forwarded-for'] ?? req.ip ?? '').split(',')[0].trim() || undefined,
  device: String(req.headers['user-agent'] ?? '').slice(0, 200) || undefined,
});

/** Booking form links staff send to customers, and the requests that come back (Bookings → Booking Forms). */
@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin/booking-forms')
export class BookingFormsController {
  constructor(
    private readonly forms: BookingFormsService,
    private readonly config: ConfigService,
  ) {}

  @Get()
  @Can('bookings', 'view')
  @ApiOperation({ summary: 'Booking form links and the requests customers sent, newest first' })
  list() {
    return this.forms.list();
  }

  @Post()
  @Can('bookings', 'edit')
  @ApiOperation({ summary: 'A new 7-day booking form link for one customer (name and phone optional)' })
  create(@Body() body: { name?: string; phone?: string; siteUrl?: string; adminUrl?: string }, @CurrentUser() me: AuthPayload) {
    const site = customerSiteBase(this.config.get('CORS_ORIGINS'), body?.siteUrl);
    // the admin site the customer's document upload page opens on (an allowed site only)
    let portal: string | undefined;
    try {
      portal = body?.adminUrl ? portalBase(this.config.get('CORS_ORIGINS'), body.adminUrl) : undefined;
    } catch {
      portal = undefined;
    }
    return this.forms.create({ name: body?.name, phone: body?.phone }, me.name, site, portal);
  }

  @Post(':id/whatsapp')
  @Can('bookings', 'edit')
  @ApiOperation({ summary: 'Send the link to the customer from KeyGo’s WhatsApp number' })
  sendWhatsApp(@Param('id') id: string, @Body() body: { phone?: string }, @CurrentUser() me: AuthPayload) {
    return this.forms.sendOnWhatsApp(id, body ?? {}, me.name);
  }

  @Post(':id/cancel')
  @Can('bookings', 'edit')
  @ApiOperation({ summary: 'Cancel a link the customer has not used yet' })
  cancel(@Param('id') id: string, @CurrentUser() me: AuthPayload) {
    return this.forms.cancel(id, me.name);
  }

  @Get(':id/cars')
  @Can('bookings', 'view')
  @ApiOperation({ summary: 'Cars free on the dates of a request' })
  cars(@Param('id') id: string) {
    return this.forms.carsForRequest(id);
  }

  @Get(':id/signature')
  @Can('bookings', 'view')
  @ApiOperation({ summary: 'The customer’s e-signature on a request (drawn or uploaded) with its signing record' })
  signature(@Param('id') id: string) {
    return this.forms.signatureOf(id);
  }

  @Post(':id/accept')
  @Can('bookings', 'edit')
  @ApiOperation({ summary: 'Accept a request: add the customer if new and make a quotation for the chosen car' })
  accept(@Param('id') id: string, @Body() body: { vehicleId?: string }, @CurrentUser() me: AuthPayload) {
    return this.forms.accept(id, body ?? {}, me.name);
  }

  @Post(':id/decline')
  @Can('bookings', 'edit')
  @ApiOperation({ summary: 'Decline a request, with a reason for the customer' })
  decline(@Param('id') id: string, @Body() body: { reason?: string }, @CurrentUser() me: AuthPayload) {
    return this.forms.decline(id, body?.reason, me.name);
  }
}

/** The booking form a customer opens from the link. The token in the address is the only permission. */
@ApiTags('public')
@Controller('public/booking-forms/:token')
export class PublicBookingFormsController {
  constructor(
    private readonly forms: BookingFormsService,
    private readonly config: ConfigService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'What the form needs: branches, pre-filled name and phone, minimum age' })
  describe(@Param('token') token: string) {
    return this.forms.describe(token);
  }

  @Post('cars')
  @ApiOperation({ summary: 'Cars free on the chosen dates, with an estimated total' })
  cars(@Param('token') token: string, @Body() body: Json) {
    return this.forms.carsForCustomer(token, body ?? {});
  }

  @Post()
  @ApiOperation({ summary: 'Send the answers (once); the customer then adds their documents' })
  submit(@Param('token') token: string, @Body() body: Json, @Req() req: Request) {
    return this.forms.submit(token, body ?? {}, signerOf(req));
  }

  @Post('documents-link')
  @ApiOperation({ summary: 'Save the answers, add the customer and open a 30-minute KeyGo page for uploading their documents' })
  documentsLink(@Param('token') token: string, @Body() body: Json) {
    return this.forms.documentsLink(token, body ?? {}, this.config.get('CORS_ORIGINS'));
  }

  @Get('documents')
  @ApiOperation({ summary: 'Which documents the customer has uploaded (the checklist in the chat)' })
  documents(@Param('token') token: string) {
    return this.forms.documentStatus(token);
  }

  @Post('upload-link')
  @ApiOperation({ summary: 'After sending: a 30-minute KeyGo page for uploading the ID, licence and selfie' })
  uploadLink(@Param('token') token: string) {
    return this.forms.uploadLink(token, this.config.get('CORS_ORIGINS'));
  }

  @Post('photos/:kind')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Add a document photo during the chat; the front of a licence or Aadhaar card is read to fill in the details' })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IDENTITY_BYTES } }))
  photo(@Param('token') token: string, @Param('kind') kind: string, @UploadedFile() file: Express.Multer.File | undefined) {
    return this.forms.addPhoto(token, kind, file);
  }

  @Post('documents/:kind')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Add one document (live photo, licence, ID card, address proof) after the answers are sent' })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IDENTITY_BYTES } }))
  upload(@Param('token') token: string, @Param('kind') kind: string, @UploadedFile() file: Express.Multer.File | undefined) {
    return this.forms.uploadDocument(token, kind, file);
  }

  @Post('finish')
  @ApiOperation({ summary: 'Send the request to KeyGo once the required documents are added and the customer has signed' })
  finish(@Param('token') token: string, @Body() body: Json, @Req() req: Request) {
    return this.forms.finish(token, body ?? {}, signerOf(req));
  }
}
