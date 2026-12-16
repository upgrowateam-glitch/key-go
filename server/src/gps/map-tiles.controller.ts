import { Controller, Get, NotFoundException, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { statSync } from 'fs';
import { resolve } from 'path';

/**
 * KeyGo's own map of Kerala (a single PMTiles file made from OpenStreetMap, kept on KeyGo's server), so the admin maps
 * do not load pictures from the public OpenStreetMap servers. The browser reads only the parts it needs (HTTP Range).
 * Setting: MAP_TILES_FILE. Without the file the admin falls back to the standard OpenStreetMap map.
 */
@ApiTags('public')
@Controller('public/map')
export class MapTilesController {
  private readonly file: string;

  constructor(config: ConfigService) {
    const f = config.get<string>('MAP_TILES_FILE') ?? '';
    this.file = f ? resolve(f) : '';
  }

  private present() {
    if (!this.file) return null;
    try {
      const s = statSync(this.file);
      return s.isFile() && s.size > 0 ? s : null;
    } catch {
      return null;
    }
  }

  @Get('status')
  @ApiOperation({ summary: 'Whether KeyGo has its own map file' })
  status() {
    const s = this.present();
    return { selfHosted: !!s, updatedAt: s ? s.mtime.toISOString() : null, attribution: '© OpenStreetMap contributors' };
  }

  @Get('tiles.pmtiles')
  @ApiOperation({ summary: 'The map file (read in parts with HTTP Range)' })
  tiles(@Res() res: Response) {
    if (!this.present()) throw new NotFoundException('No map file');
    // Express answers Range requests with 206 Partial Content
    res.sendFile(this.file, { acceptRanges: true, cacheControl: true, maxAge: '1d', lastModified: true, etag: true, headers: { 'Content-Type': 'application/octet-stream' } });
  }
}
