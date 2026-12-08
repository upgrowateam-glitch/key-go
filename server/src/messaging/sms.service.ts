import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** "98765 43210" -> "919876543210" (India's 91 in front of a 10-digit number). */
export function smsDigits(phone: string) {
  const d = phone.replace(/\D/g, '').replace(/^0+/, '');
  return d.length === 10 ? `91${d}` : d;
}

/**
 * SMS through MSG91 (an Indian SMS company), Level 12.
 *
 * Indian SMS rules (DLT) need a registered sender name and every message wording approved as a template. In MSG91 each
 * approved template gets a template ID; KeyGo sends that ID with the values for its blanks (##name##, ##booking##,
 * ##car##, ##pickup##, ##return##, ##amount##, ##date##, ##message##…). The ID for each message type is set in
 * Notifications → Message settings. Without MSG91_AUTH_KEY on the server, SMS stays "not set up" and nothing is sent.
 */
@Injectable()
export class SmsService {
  private readonly log = new Logger('SMS');
  private readonly authKey: string;
  private readonly apiUrl: string;

  constructor(config: ConfigService) {
    this.authKey = (config.get<string>('MSG91_AUTH_KEY') ?? '').trim();
    this.apiUrl = (config.get<string>('MSG91_API_URL') ?? '').trim() || 'https://control.msg91.com/api/v5/flow';
  }

  get configured() {
    return !!this.authKey;
  }

  status() {
    return { provider: 'MSG91', configured: this.configured };
  }

  /** Sends one SMS with an approved MSG91 template. Throws with a plain reason when it cannot be sent. */
  async send(phone: string, templateId: string, vars: Record<string, string>) {
    if (!this.configured) throw new ServiceUnavailableException('SMS is not set up (MSG91 key missing on the server).');
    if (!templateId.trim()) throw new ServiceUnavailableException('No approved SMS template ID for this message (Message settings).');
    const mobiles = smsDigits(phone);
    if (mobiles.length < 12) throw new ServiceUnavailableException('Enter a valid mobile number.');
    const res = await fetch(this.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', accept: 'application/json', authkey: this.authKey },
      body: JSON.stringify({ template_id: templateId.trim(), short_url: '0', recipients: [{ mobiles, ...vars }] }),
      signal: AbortSignal.timeout(15_000),
    }).catch((e: Error) => {
      throw new ServiceUnavailableException(`MSG91 could not be reached: ${e.message}`);
    });
    const body = (await res.json().catch(() => ({}))) as { type?: string; message?: string };
    if (!res.ok || body.type === 'error') {
      this.log.warn(`MSG91 refused: ${body.message ?? res.status}`);
      throw new ServiceUnavailableException(`MSG91: ${body.message ?? `error ${res.status}`}`);
    }
    return { to: `+${mobiles}`, ref: body.message };
  }
}
