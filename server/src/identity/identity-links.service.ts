import { BadRequestException, GoneException, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { verificationEnum } from '../common/enums';
import { PrismaService } from '../prisma/prisma.service';
import type { Actor } from './audit.service';
import { CUSTOMER_LINK_KINDS, IMAGE_ONLY, kindLabel, OWNER_KINDS, type OwnerType } from './identity-kinds';
import { DocumentChecksService } from './checks/document-checks.service';
import { IdentityService } from './identity.service';

const LINK_MINUTES = 30;
const MAX_UPLOADS = 40;

interface Link {
  ownerType: OwnerType;
  ownerId: string;
  /** staff-phone (QR code shown by staff), customer-link (the customer's own, from the app) or booking-form (after a booking form) */
  via: 'staff-phone' | 'customer-link' | 'booking-form';
  actor: Actor;
  kinds: string[];
  expiresAt: number;
  uploads: number;
  /** A line shown on the page (e.g. to go back to the booking form). */
  hint?: string;
}

const hash = (t: string) => createHash('sha256').update(t).digest('hex');

/**
 * Short-lived upload pages for identity documents, opened on a phone: by staff scanning a QR code at the counter,
 * or by customers from the app. A link can only add documents for one person; it never shows documents already on
 * file (only whether each one is there). Only a hash of the token is kept, in memory.
 */
@Injectable()
export class IdentityLinksService {
  private readonly links = new Map<string, Link>();

  constructor(
    private readonly identity: IdentityService,
    private readonly prisma: PrismaService,
    private readonly checks: DocumentChecksService,
  ) {}

  private sweep() {
    const now = Date.now();
    for (const [k, l] of this.links) if (l.expiresAt <= now) this.links.delete(k);
  }

  async create(ownerType: OwnerType, ownerId: string, via: Link['via'], actor: Actor, hint?: string) {
    await this.identity.ownerName(ownerType, ownerId);
    this.sweep();
    for (const [k, l] of this.links) if (l.ownerType === ownerType && l.ownerId === ownerId && l.via === via) this.links.delete(k);
    const token = randomBytes(32).toString('base64url');
    const kinds = via === 'staff-phone' ? OWNER_KINDS[ownerType] : CUSTOMER_LINK_KINDS;
    const expiresAt = Date.now() + LINK_MINUTES * 60_000;
    this.links.set(hash(token), { ownerType, ownerId, via, actor, kinds, expiresAt, uploads: 0, ...(hint ? { hint } : {}) });
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }

  close(ownerType: OwnerType, ownerId: string) {
    for (const [k, l] of this.links) if (l.ownerType === ownerType && l.ownerId === ownerId && l.via === 'staff-phone') this.links.delete(k);
  }

  private link(token: string) {
    this.sweep();
    const l = this.links.get(hash(token));
    if (!l) throw new GoneException('This upload link has expired or was closed. Ask for a new one.');
    return l;
  }

  /** What the phone page shows: first name and, for each position, whether a document is on file. */
  async describe(token: string) {
    const l = this.link(token);
    const name = await this.identity.ownerName(l.ownerType, l.ownerId);
    const docs = await this.prisma.identityDocument.findMany({ where: { ownerType: l.ownerType, ownerId: l.ownerId }, select: { kind: true, status: true, rejectReason: true } });
    return {
      ownerType: l.ownerType,
      firstName: name.split(' ')[0],
      via: l.via,
      hint: l.hint,
      expiresAt: new Date(l.expiresAt).toISOString(),
      slots: l.kinds.map((kind) => {
        const d = docs.find((x) => x.kind === kind);
        return {
          kind,
          label: kindLabel(l.ownerType, kind),
          photoOnly: IMAGE_ONLY.has(kind),
          // Selfies use the front camera; papers the back camera
          camera: kind === 'selfie' ? 'user' : 'environment',
          status: d ? verificationEnum.fromDb(d.status) : 'Not uploaded',
          rejectReason: d?.rejectReason ?? undefined,
        };
      }),
    };
  }

  async upload(token: string, kind: string, file: Express.Multer.File | undefined) {
    const l = this.link(token);
    if (!l.kinds.includes(kind)) throw new BadRequestException('This document cannot be added with this link.');
    if (l.uploads >= MAX_UPLOADS) throw new BadRequestException('This link has been used many times. Ask for a new one.');
    // a booking form only knows a phone number, so its page can add documents but never replace one KeyGo has checked
    if (l.via === 'booking-form') {
      const current = await this.prisma.identityDocument.findUnique({ where: { ownerType_ownerId_kind: { ownerType: l.ownerType, ownerId: l.ownerId, kind } }, select: { status: true } });
      if (current?.status === 'VERIFIED') throw new BadRequestException(`KeyGo has already checked your ${kindLabel(l.ownerType, kind).toLowerCase()}. There is no need to send it again.`);
    }
    l.uploads++;
    const saved = await this.identity.upload(l.ownerType, l.ownerId, kind, file, l.actor, l.via);
    // an ID card side: tell the customer at once whether KeyGo could read the Aadhaar QR code
    const check = l.ownerType === 'customer' && (kind === 'id_front' || kind === 'id_back') ? await this.checks.quickQr(l.ownerId, file).catch(() => undefined) : undefined;
    // kept, so a booking form is not sent until an Aadhaar QR could be read
    if (check?.qr) await this.checks.rememberQuickQr(l.ownerId, kind, check.qr).catch(() => undefined);
    return { kind: saved.kind, label: saved.label, status: saved.status, ...(check ? { check } : {}) };
  }
}
