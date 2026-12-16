import { Controller, Get, Injectable, NotFoundException, Param, Post, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Can, CurrentUser, type AuthPayload } from '../auth/auth.decorators';
import { StoreService } from '../domain/store.service';
import { DOC_SHORT, vehicleDocs, type VehicleDoc } from '../domain/vehicle-docs';
import { actorOf, AuditService } from '../identity/audit.service';
import { PrismaService } from '../prisma/prisma.service';

type Json = Record<string, unknown>;
const asObject = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;
const newToken = () => randomBytes(18).toString('base64url');
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const niceDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

/** The car's main photo: the chosen one, else "main", else the front, else any. */
function mainPhotoId(details: Json): string | undefined {
  const photos = asObject(details.photos) as Record<string, string>;
  const chosen = typeof details.mainPhoto === 'string' ? photos[details.mainPhoto] : undefined;
  return photos.main ?? chosen ?? photos.front ?? Object.values(photos)[0];
}

/**
 * Document pass for each car (like the QR stickers of the old RentDocs site): a sticker in the car carries a QR
 * code with a secret link; anyone who scans it (e.g. at a police check) sees the car's photo, RC, insurance and
 * PUC without signing in. The link is random (not guessable from the car), only for cars that are not sold, and
 * staff can replace it, which makes the old sticker stop working.
 */
@Injectable()
export class CarDocsService {
  private readonly root: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly store: StoreService,
    config: ConfigService,
  ) {
    this.root = resolve(config.get<string>('FILE_STORAGE_DIR') || './storage');
  }

  /** The car's link code, made the first time it is asked for. */
  async tokenFor(vehicleId: string, renew = false) {
    const v = await this.prisma.vehicle.findUnique({ where: { id: vehicleId }, select: { id: true, name: true, registrationNo: true, details: true } });
    if (!v) throw new NotFoundException('Vehicle not found.');
    const details = asObject(v.details);
    if (typeof details.docsToken === 'string' && !renew) return { token: details.docsToken, vehicle: v };
    const token = newToken();
    await this.prisma.vehicle.update({ where: { id: v.id }, data: { details: { ...details, docsToken: token } as Prisma.InputJsonValue } });
    return { token, vehicle: v };
  }

  /** Link codes of every car that is not sold (made where missing), for printing all stickers at once. */
  async allTokens() {
    const cars = await this.prisma.vehicle.findMany({ where: { status: { not: 'SOLD' } }, select: { id: true } });
    const out: { vehicleId: string; token: string }[] = [];
    for (const c of cars) out.push({ vehicleId: c.id, token: (await this.tokenFor(c.id)).token });
    return out;
  }

  /** The car behind a link, with its papers, or 404. */
  async byToken(token: string) {
    if (!TOKEN.test(token)) throw new NotFoundException();
    const v = await this.prisma.vehicle.findFirst({ where: { details: { path: ['docsToken'], equals: token }, status: { not: 'SOLD' } } });
    if (!v) throw new NotFoundException();
    const extras = asObject(await this.store.setting<unknown>('fleet.extras', {}));
    const docs = vehicleDocs(v.id, asObject(extras.documents)[v.id]).map((d) => ({ ...d, files: d.status === 'Rejected' ? [] : d.files }));
    return { v, details: asObject(v.details), docs };
  }

  /** A file that belongs to the car behind the link (its main photo or one of its papers). */
  async file(token: string, fileId: string, res: Response) {
    const { details, docs } = await this.byToken(token);
    const allowed = new Set([mainPhotoId(details), ...docs.flatMap((d) => d.files.map((f) => f.key))].filter(Boolean));
    if (!allowed.has(fileId)) throw new NotFoundException();
    const f = await this.prisma.storedFile.findUnique({ where: { id: fileId } });
    const full = f && resolve(join(this.root, f.path));
    if (!f || !full || !full.startsWith(this.root) || !existsSync(full) || f.encrypted || f.category === 'identity') throw new NotFoundException();
    res.setHeader('Content-Type', f.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(f.name)}"`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    createReadStream(full).pipe(res);
  }

  async page(token: string) {
    const { v, details, docs } = await this.byToken(token);
    const company = asObject(await this.store.setting<unknown>('settings.company', {}));
    const companyName = typeof company.name === 'string' && company.name.trim() ? company.name.trim() : 'KeyGo';
    const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
    const base = `/v/${token}/f/`;
    const expiryOf = (d: VehicleDoc) => (d.kind === 'insurance' ? v.insuranceExpiry : d.kind === 'puc' ? v.pucExpiry : null)?.toISOString().slice(0, 10) ?? d.expiry;
    const photo = mainPhotoId(details);
    const title = [v.brand, v.name].filter(Boolean).join(' ');

    const sections = docs
      .map((d) => {
        const exp = expiryOf(d);
        const expiryLine = exp ? `<p class="exp ${exp < today ? 'bad' : ''}">${exp < today ? 'Expired on' : 'Valid till'} ${esc(niceDate(exp))}</p>` : '';
        const n = d.files.length;
        const badge = n ? `<span class="badge">${n > 1 ? `${n} files` : 'Available'}</span>` : '<span class="badge none">Not uploaded</span>';
        const body = n
          ? `<div class="stack">${d.files
              .map((f, i) => {
                const label = `${DOC_SHORT[d.kind]}${n > 1 ? ` – ${i + 1} of ${n}` : ''}`;
                const href = base + encodeURIComponent(f.key);
                return f.type.startsWith('image/')
                  ? `<a href="${href}" target="_blank" rel="noopener"><img src="${href}" alt="${esc(label)}" loading="lazy"></a>`
                  : `<a class="btn" href="${href}" target="_blank" rel="noopener">Open ${esc(label)} (PDF)</a>`;
              })
              .join('')}</div>`
          : '<p class="empty">This document has not been uploaded yet.</p>';
        return `<section class="card"><h2>${esc(d.name)} ${badge}</h2><div class="body">${expiryLine}${body}</div></section>`;
      })
      .join('\n');

    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
<title>${esc(v.registrationNo)} · Vehicle documents</title>
<style>
:root{--bg:#f4f7f5;--card:#fff;--text:#14201b;--muted:#5f6f68;--accent:#0C3B2E;--gold:#FFBA00;--line:#e1e8e4;--ok:#12805c;--bad:#b42318}
@media (prefers-color-scheme:dark){:root{--bg:#0d1411;--card:#15201b;--text:#e6ede9;--muted:#93a39b;--accent:#2f8a62;--line:#25332c;--ok:#3fcf8e;--bad:#f97066}}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--text)}
main{max-width:640px;margin:0 auto;padding:16px}header{padding:8px 0 14px;border-bottom:3px solid var(--gold)}
.reg{display:inline-block;font-weight:700;letter-spacing:.06em;border:2px solid var(--text);border-radius:6px;padding:4px 10px;font-size:1.05rem}
h1{font-size:1.4rem;margin:10px 0 2px}.muted{color:var(--muted);font-size:.9rem;margin:0}
.hero{margin-top:12px}.card{background:var(--card);border:1px solid var(--line);border-radius:14px;margin:12px 0;overflow:hidden}
.card h2{font-size:1rem;margin:0;padding:12px 14px;border-bottom:1px solid var(--line);display:flex;justify-content:space-between;align-items:center;gap:8px}
.badge{font-size:.75rem;font-weight:600;color:var(--ok);white-space:nowrap}.badge.none{color:var(--muted)}
.body{padding:12px 14px}img{display:block;width:100%;height:auto;border-radius:8px;background:var(--line)}
.stack{display:grid;gap:10px}.btn{display:block;text-align:center;padding:12px;border-radius:10px;background:var(--accent);color:#fff;text-decoration:none;font-weight:600}
.exp{margin:0 0 10px;font-weight:600;color:var(--ok)}.exp.bad{color:var(--bad)}.empty{color:var(--muted);font-size:.9rem;margin:0}
footer{text-align:center;color:var(--muted);font-size:.8rem;padding:20px 0}
</style></head><body><main>
<header><span class="reg">${esc(v.registrationNo)}</span><h1>${esc(title)}</h1><p class="muted">Official vehicle documents</p></header>
${photo ? `<div class="card hero"><img src="${base}${encodeURIComponent(photo)}" alt="Photo of ${esc(v.registrationNo)}"></div>` : ''}
${sections}
<footer>Documents provided by the vehicle owner, ${esc(companyName)}.</footer>
</main></body></html>`;
  }
}

@ApiTags('Admin')
@ApiBearerAuth()
@Controller('admin/vehicles')
export class CarDocsController {
  constructor(
    private readonly docs: CarDocsService,
    private readonly audit: AuditService,
  ) {}

  @Get('docs-links')
  @Can('fleet', 'view')
  @ApiOperation({ summary: 'Document pass link codes of every car that is not sold (for printing all QR stickers)' })
  all() {
    return this.docs.allTokens();
  }

  @Get(':id/docs-link')
  @Can('fleet', 'view')
  @ApiOperation({ summary: "The car's document pass link code (made the first time)" })
  async get(@Param('id') id: string) {
    return { token: (await this.docs.tokenFor(id)).token };
  }

  @Post(':id/docs-link')
  @Can('fleet', 'edit')
  @ApiOperation({ summary: 'Replace the document pass link (the old QR sticker stops working)' })
  async renew(@Param('id') id: string, @CurrentUser() me: AuthPayload) {
    const { token, vehicle } = await this.docs.tokenFor(id, true);
    await this.audit.log(actorOf(me), 'vehicle.docs_link_renewed', { type: 'vehicle', id, name: `${vehicle.name} ${vehicle.registrationNo}` });
    return { token };
  }
}

const NOT_FOUND_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Not found</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;color:#555;background:#f4f7f5;text-align:center}</style></head>
<body><p>This vehicle document link is not valid any more.<br>Please scan the QR code on the vehicle, or contact the owner.</p></body></html>`;

/** The public page behind the QR sticker. */
@Controller('v')
export class PublicCarDocsController {
  constructor(private readonly docs: CarDocsService) {}

  @Get(':token')
  async page(@Param('token') token: string, @Res() res: Response) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    try {
      res.send(await this.docs.page(token));
    } catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      // An unknown, replaced or sold car's link: a plain page, never an error message
      res.status(404).send(NOT_FOUND_PAGE);
    }
  }

  @Get(':token/f/:fileId')
  file(@Param('token') token: string, @Param('fileId') fileId: string, @Res() res: Response) {
    return this.docs.file(token, fileId, res);
  }
}
