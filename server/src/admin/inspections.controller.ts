import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { createReadStream } from 'node:fs';
import { Can, CurrentUser, CustomerOnly, type AuthPayload } from '../auth/auth.decorators';
import { AgreementsService } from '../domain/agreements.service';
import { InspectionsService } from '../domain/inspections.service';
import type { Json } from '../domain/mappers';

const originOf = (req: Request) => {
  const proto = String(req.headers['x-forwarded-proto'] ?? req.protocol ?? 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] ?? req.get('host') ?? 'localhost:4000').split(',')[0].trim();
  return `${proto}://${host}`;
};

/** Level 7 in the admin portal: pickup and return inspections, closing the rental, and the inspection PDF. */
@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin')
export class InspectionsController {
  constructor(
    private readonly inspections: InspectionsService,
    private readonly agreements: AgreementsService,
  ) {}

  @Get('inspection-rates')
  @Can('inspections', 'view')
  @ApiOperation({ summary: 'Fuel charge per 10% of tank and suggested damage costs (Settings → Inspection rates)' })
  rates() {
    return this.inspections.rates();
  }

  @Post('bookings/:id/inspection')
  @Can('inspections', 'edit')
  @ApiOperation({ summary: 'Save the pickup (hands the car over) or return inspection; saved reports are locked' })
  record(@Param('id') id: string, @Body() body: Json, @CurrentUser() me: AuthPayload) {
    return this.inspections.record(id, body?.type, body ?? {}, { name: me.name });
  }

  @Post('bookings/:id/complete')
  @HttpCode(200)
  @Can('bookings', 'edit')
  @ApiOperation({ summary: 'Close a returned rental: charges from the deposit first, the rest refunded, anything more recorded as balance due' })
  complete(@Param('id') id: string, @Body() body: Json, @CurrentUser() me: AuthPayload) {
    return this.inspections.complete(id, body ?? {}, { name: me.name });
  }

  @Post('bookings/:id/fuel-review')
  @HttpCode(200)
  @Can('fuelApproval', 'edit')
  @ApiOperation({ summary: 'Confirm, change or waive the fuel shortage charge found at return (Owner, or whoever has Fuel charge approval)' })
  reviewFuel(@Param('id') id: string, @Body() body: Json, @CurrentUser() me: AuthPayload) {
    return this.inspections.reviewFuel(id, body ?? {}, { name: me.name });
  }

  @Get('inspections/:id/pdf')
  @Can('inspections', 'view')
  @ApiOperation({ summary: 'An inspection report as a PDF, with photos' })
  async pdf(@Param('id') id: string, @Res() res: Response) {
    const pdf = await this.agreements.inspectionPdf(id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${pdf.name}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(pdf.file);
  }
}

/** Level 7 in the customer app: the photos and PDF of the customer's own inspection reports. */
@ApiTags('customer')
@ApiBearerAuth()
@CustomerOnly()
@Controller('me')
export class CustomerInspectionsController {
  constructor(
    private readonly inspections: InspectionsService,
    private readonly agreements: AgreementsService,
  ) {}

  @Post('inspections/:id/photo-links')
  @HttpCode(200)
  @ApiOperation({ summary: '15-minute links to the photos of an inspection report' })
  photos(@CurrentUser() me: AuthPayload, @Param('id') id: string, @Req() req: Request) {
    return this.inspections.photoLinks(id, me.sub, originOf(req));
  }

  @Post('inspections/:id/pdf-link')
  @HttpCode(200)
  @ApiOperation({ summary: 'A 15-minute link to an inspection report PDF' })
  pdfLink(@CurrentUser() me: AuthPayload, @Param('id') id: string, @Req() req: Request) {
    return this.agreements.pdfLink('inspection', id, me.sub, originOf(req));
  }
}

/** Opens an inspection photo from a short-lived link made for the app. */
@ApiTags('public')
@Controller('public')
export class PublicInspectionPhotoController {
  constructor(private readonly inspections: InspectionsService) {}

  @Get('inspection-photo/:token')
  @ApiOperation({ summary: 'An inspection photo from a 15-minute link' })
  async photo(@Param('token') token: string, @Res() res: Response) {
    const f = await this.inspections.photoFromToken(token);
    res.setHeader('Content-Type', f.mimeType);
    res.setHeader('Cache-Control', 'private, max-age=600');
    createReadStream(f.path).pipe(res);
  }
}
