import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Can, CurrentUser, CustomerOnly, type AuthPayload } from '../auth/auth.decorators';
import { AgreementsService, type SignInput } from '../domain/agreements.service';

const originOf = (req: Request) => {
  const proto = String(req.headers['x-forwarded-proto'] ?? req.protocol ?? 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] ?? req.get('host') ?? 'localhost:4000').split(',')[0].trim();
  return `${proto}://${host}`;
};
const ipOf = (req: Request) => String(req.headers['x-forwarded-for'] ?? req.ip ?? '').split(',')[0].trim() || undefined;
const deviceOf = (req: Request) => String(req.headers['user-agent'] ?? '').slice(0, 200) || undefined;

const sendPdf = (res: Response, pdf: { file: Buffer; name: string }, inline = false) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${pdf.name}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(pdf.file);
};

/** Level 6 in the admin portal: sign an agreement at the counter, and download agreement and receipt PDFs. */
@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin')
export class AgreementsController {
  constructor(private readonly agreements: AgreementsService) {}

  @Post('bookings/:id/agreement')
  @Can('agreements', 'edit')
  @ApiOperation({ summary: 'Sign the rental agreement at the counter (AGR-<booking ID>); documents must be verified as the booking policies require' })
  sign(@Param('id') id: string, @Body() body: SignInput, @CurrentUser() me: AuthPayload, @Req() req: Request) {
    return this.agreements.sign(id, body ?? ({} as SignInput), { via: 'staff', staffName: me.name, ip: ipOf(req), device: deviceOf(req) });
  }

  @Post('bookings/:id/agreement/ask')
  @HttpCode(200)
  @Can('agreements', 'edit')
  @ApiOperation({ summary: 'Ask the customer to sign the agreement in the app (notification, and WhatsApp when linked)' })
  ask(@Param('id') id: string) {
    return this.agreements.askToSign(id);
  }

  @Get('agreements/:id/pdf')
  @Can('agreements', 'view')
  @ApiOperation({ summary: 'The signed agreement as a PDF (with signature, terms and fingerprint)' })
  async pdf(@Param('id') id: string, @Res() res: Response) {
    sendPdf(res, await this.agreements.agreementPdf(id));
  }

  @Get('payments/:id/receipt')
  @Can('finance', 'view')
  @ApiOperation({ summary: 'A payment receipt as a PDF' })
  async receipt(@Param('id') id: string, @Res() res: Response) {
    sendPdf(res, await this.agreements.receiptPdf(id));
  }
}

/** Level 6 in the customer app: sign the agreement, and open agreement and receipt PDFs on the phone. */
@ApiTags('customer')
@ApiBearerAuth()
@CustomerOnly()
@Controller('me')
export class CustomerAgreementsController {
  constructor(private readonly agreements: AgreementsService) {}

  @Post('bookings/:id/agreement')
  @ApiOperation({ summary: 'Sign the rental agreement for a confirmed booking in the app' })
  sign(@CurrentUser() me: AuthPayload, @Param('id') id: string, @Body() body: SignInput, @Req() req: Request) {
    return this.agreements.sign(id, { signedBy: body?.signedBy, signaturePath: body?.signaturePath }, { via: 'app', customerId: me.sub, ip: ipOf(req), device: deviceOf(req) });
  }

  @Get('agreement-terms')
  @ApiOperation({ summary: 'The terms and conditions and fines in force (shown before signing)' })
  async terms() {
    return { terms: await this.agreements.currentTerms(), fines: await this.agreements.currentFines() };
  }

  @Post('agreements/:id/pdf-link')
  @HttpCode(200)
  @ApiOperation({ summary: 'A 15-minute link to the agreement PDF, for opening on the phone' })
  agreementLink(@CurrentUser() me: AuthPayload, @Param('id') id: string, @Req() req: Request) {
    return this.agreements.pdfLink('agreement', id, me.sub, originOf(req));
  }

  @Post('payments/:id/pdf-link')
  @HttpCode(200)
  @ApiOperation({ summary: 'A 15-minute link to a payment receipt PDF, for opening on the phone' })
  receiptLink(@CurrentUser() me: AuthPayload, @Param('id') id: string, @Req() req: Request) {
    return this.agreements.pdfLink('receipt', id, me.sub, originOf(req));
  }
}

/** Opens a PDF from a short-lived link made for the app (no sign-in needed; the link itself is the permission). */
@ApiTags('public')
@Controller('public')
export class PublicPdfController {
  constructor(private readonly agreements: AgreementsService) {}

  @Get('pdf/:token')
  @ApiOperation({ summary: 'An agreement or receipt PDF from a 15-minute link' })
  async pdf(@Param('token') token: string, @Res() res: Response) {
    sendPdf(res, await this.agreements.pdfFromToken(token), true);
  }
}
