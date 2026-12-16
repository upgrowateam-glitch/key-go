import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { Can } from '../auth/auth.decorators';
import { WhatsAppService } from './whatsapp.service';

class TestMessageDto {
  @IsString()
  @Matches(/^\+?[0-9\s-]{10,16}$/, { message: 'Enter a valid WhatsApp number.' })
  phone: string;
}

class SendMessageDto {
  @IsString()
  @Matches(/^\+?[0-9\s-]{10,16}$/, { message: 'Enter a valid WhatsApp number.' })
  phone: string;

  @IsString()
  @MinLength(2)
  @MaxLength(1500)
  message: string;
}

/** Linking KeyGo's WhatsApp number (System → Reminders & Notifications → WhatsApp & SMS Settings) and sending live WhatsApp reminders. */
@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin/whatsapp')
export class WhatsAppController {
  constructor(private readonly whatsapp: WhatsAppService) {}

  @Get()
  @Can('notifications', 'view')
  @ApiOperation({ summary: 'Connection status, linked number and the QR code to scan while linking' })
  status() {
    return this.whatsapp.state();
  }

  @Post('connect')
  @Can('settings', 'edit')
  @HttpCode(200)
  @ApiOperation({ summary: 'Start linking (shows a QR code) or reconnect' })
  connect() {
    return this.whatsapp.connect();
  }

  @Post('disconnect')
  @Can('settings', 'edit')
  @HttpCode(200)
  @ApiOperation({ summary: 'Unlink KeyGo’s WhatsApp number' })
  disconnect() {
    return this.whatsapp.disconnect();
  }

  @Post('test')
  @Can('settings', 'edit')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send a test message' })
  test(@Body() body: TestMessageDto) {
    return this.whatsapp.sendText(body.phone, 'This is a test message from KeyGo. WhatsApp is connected.');
  }

  @Post('send')
  @Can('notifications', 'edit')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send a live WhatsApp message via KeyGo’s linked WhatsApp number' })
  send(@Body() body: SendMessageDto) {
    return this.whatsapp.sendText(body.phone, body.message);
  }
}
