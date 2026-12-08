import { BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CurrentUser, StaffOnly, type AuthPayload } from '../auth/auth.decorators';
import { can } from '../auth/permissions';
import { PrismaService } from '../prisma/prisma.service';
import { InspectionsService } from '../domain/inspections.service';

const ALLOWED = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
const MAX_BYTES = 10 * 1024 * 1024;

/**
 * Uploaded vehicle papers and car photos, kept on disk under FILE_STORAGE_DIR. For people who manage the fleet.
 * Identity documents (ID cards, licences, face photos) are never served here: they are encrypted and opened only
 * through /admin/identity, which checks access and records every opening.
 */
@ApiTags('admin')
@ApiBearerAuth()
@StaffOnly()
@Controller('admin/files')
export class FilesController {
  private readonly root: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly inspections: InspectionsService,
    config: ConfigService,
  ) {
    this.root = resolve(config.get<string>('FILE_STORAGE_DIR') || './storage');
  }

  @Post()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload one file (PDF, JPG, PNG or WebP, up to 10 MB) in the "file" field' })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_BYTES } }))
  async upload(@UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() me: AuthPayload) {
    if (!can(me.role, 'fleet', 'edit') && !can(me.role, 'inspections', 'edit')) {
      throw new ForbiddenException('You do not have permission to upload vehicle or inspection photos.');
    }
    if (!file) throw new BadRequestException('Attach a file in the "file" field.');
    if (!ALLOWED.includes(file.mimetype)) throw new BadRequestException('Only PDF, JPG, PNG or WebP files are accepted.');
    const id = randomUUID();
    const folder = new Date().toISOString().slice(0, 7);
    mkdirSync(join(this.root, folder), { recursive: true });
    const path = join(folder, id);
    writeFileSync(join(this.root, path), file.buffer);
    const saved = await this.prisma.storedFile.create({
      data: { id, name: file.originalname.slice(0, 200), mimeType: file.mimetype, size: file.size, path, uploadedBy: me.name },
    });
    return { id: saved.id, name: saved.name, type: saved.mimeType, size: saved.size };
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a stored file' })
  async remove(@Param('id') id: string, @CurrentUser() me: AuthPayload) {
    if (!can(me.role, 'fleet', 'edit') && !can(me.role, 'inspections', 'edit')) {
      throw new ForbiddenException('You do not have permission to delete stored files.');
    }
    const file = await this.prisma.storedFile.findUnique({ where: { id } });
    if (!file) return;
    if (file.category === 'identity') throw new ForbiddenException('Identity documents are removed from the customer or driver page.');
    if (await this.inspections.photoInUse(id)) throw new ForbiddenException('This photo belongs to a saved inspection report and is kept.');
    await this.prisma.storedFile.delete({ where: { id } });
    rmSync(join(this.root, file.path), { force: true });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Download a stored file' })
  async download(@Param('id') id: string, @Res() res: Response, @CurrentUser() me: AuthPayload) {
    if (!can(me.role, 'fleet', 'view') && !can(me.role, 'inspections', 'view') && !can(me.role, 'bookings', 'view')) {
      throw new ForbiddenException('You do not have permission to open stored files.');
    }
    const file = await this.prisma.storedFile.findUnique({ where: { id } });
    const full = file && join(this.root, file.path);
    if (!file || !full || !existsSync(full)) throw new NotFoundException('File not found.');
    if (file.category === 'identity' || file.encrypted) throw new ForbiddenException('Open identity documents from the customer or driver page.');
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(file.name)}"`);
    createReadStream(full).pipe(res);
  }
}
