import type { IntegrationTestResult } from '../../shared/types.ts';

export class DiscordService {
  public webhookUrl: string;
  private readonly getServerIpPort: (serverName: string) => Promise<string> | string;
  private readonly fetchImpl?: typeof fetch;
  private readonly messageIds = new Map<string, string>();

  constructor({
    webhookUrl = '',
    getServerIpPort,
    fetchFn,
  }: {
    webhookUrl?: string;
    getServerIpPort?: (serverName: string) => Promise<string> | string;
    fetchFn?: typeof fetch;
  } = {}) {
    this.webhookUrl = String(webhookUrl || '').trim();
    this.getServerIpPort = getServerIpPort || (() => 'ไม่ทราบ');
    this.fetchImpl = fetchFn;
  }

  setWebhookUrl(url: string): void {
    this.webhookUrl = String(url || '').trim();
  }

  renameServer(oldName: string, newName: string): void {
    const existing = this.messageIds.get(oldName);
    if (existing) {
      this.messageIds.set(newName, existing);
      this.messageIds.delete(oldName);
    }
  }

  deleteServer(serverName: string): void {
    this.messageIds.delete(serverName);
  }

  async sendStatus(
    serverName: string,
    title: string,
    description: string,
    colorHex: string,
    playerCountStr = '',
    isUpdate = false,
  ): Promise<void> {
    if (!this.webhookUrl) return;

    const colorDecimal = Number.parseInt(
      String(colorHex || '#3B82F6').replace('#', ''),
      16,
    );
    const ipPort = await Promise.resolve(this.getServerIpPort(serverName));

    const embed: Record<string, unknown> = {
      title,
      description: `**เซิร์ฟเวอร์:** ${serverName}\n**IP:** ${ipPort}\n\n${description}`,
      color: Number.isNaN(colorDecimal) ? 0x3b82f6 : colorDecimal,
      timestamp: new Date().toISOString(),
    };
    if (playerCountStr) {
      embed.footer = { text: `ผู้เล่นออนไลน์: ${playerCountStr}` };
    }

    try {
      let url = `${this.webhookUrl}?wait=true`;
      let method = 'POST';

      const existingId = this.messageIds.get(serverName);
      if (isUpdate && existingId) {
        url = `${this.webhookUrl}/messages/${existingId}?wait=true`;
        method = 'PATCH';
      }

      const fn = this.fetchImpl ?? globalThis.fetch;
      const res = await fn(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ embeds: [embed] }),
      });

      if (res.ok) {
        const data = (await res.json()) as { id?: string };
        if (
          data?.id &&
          (isUpdate ||
            title.includes('กำลังเปิด') ||
            title.includes('รีสตาร์ท'))
        ) {
          this.messageIds.set(serverName, data.id);
        }
      } else if (res.status === 404 && method === 'PATCH') {
        this.messageIds.delete(serverName);
        await this.sendStatus(
          serverName,
          title,
          description,
          colorHex,
          playerCountStr,
          false,
        );
      }
    } catch {
      // Non-fatal webhook failure
    }
  }

  async testWebhook(
    overrideUrl?: string,
    sendTestMessage = false,
  ): Promise<IntegrationTestResult> {
    const targetUrl = String(
      overrideUrl !== undefined ? overrideUrl : this.webhookUrl,
    ).trim();
    if (!targetUrl) {
      return {
        ok: false,
        provider: 'discord',
        message: 'ยังไม่ได้ระบุ Discord Webhook URL',
        detail: null,
        httpStatus: null,
      };
    }

    let parsed: URL;
    try {
      parsed = new URL(targetUrl);
    } catch {
      return {
        ok: false,
        provider: 'discord',
        message: 'รูปแบบ Discord Webhook URL ไม่ถูกต้อง',
        detail: null,
        httpStatus: null,
      };
    }
    const host = parsed.hostname.toLowerCase();
    if (
      parsed.protocol !== 'https:' ||
      (host !== 'discord.com' && host !== 'discordapp.com') ||
      !/^\/api\/webhooks\/[^/]+\/[^/]+/.test(parsed.pathname)
    ) {
      return {
        ok: false,
        provider: 'discord',
        message:
          'Discord Webhook URL ต้องเป็น https://discord.com/api/webhooks/... เท่านั้น',
        detail: null,
        httpStatus: null,
      };
    }

    const fn = this.fetchImpl ?? globalThis.fetch;
    try {
      if (sendTestMessage) {
        const res = await fn(`${targetUrl}?wait=true`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            embeds: [
              {
                title: 'ทดสอบการเชื่อมต่อ Voxelyth',
                description:
                  'Discord Webhook พร้อมรับการแจ้งเตือนสถานะเซิร์ฟเวอร์แล้ว',
                color: 0x10b981,
                timestamp: new Date().toISOString(),
              },
            ],
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          return {
            ok: true,
            provider: 'discord',
            message: 'ส่งข้อความทดสอบไปที่ห้อง Discord สำเร็จแล้ว',
            detail: null,
            httpStatus: res.status,
          };
        }
        if (res.status === 401 || res.status === 404) {
          return {
            ok: false,
            provider: 'discord',
            message:
              'ไม่พบ Webhook หรือ Token ไม่ถูกต้อง (อาจถูกลบใน Discord แล้ว)',
            detail: null,
            httpStatus: res.status,
          };
        }
        if (res.status === 429) {
          return {
            ok: false,
            provider: 'discord',
            message: 'Discord จำกัดคำขอชั่วคราว (429) กรุณารอสักครู่แล้วลองใหม่',
            detail: null,
            httpStatus: 429,
          };
        }
        return {
          ok: false,
          provider: 'discord',
          message: `ส่งข้อความทดสอบไป Discord ไม่สำเร็จ (HTTP ${res.status})`,
          detail: null,
          httpStatus: res.status,
        };
      }

      const res = await fn(targetUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        let name = '';
        let channelId = '';
        try {
          const data = (await res.json()) as {
            name?: string;
            channel_id?: string;
          };
          name = String(data?.name || '').trim();
          channelId = String(data?.channel_id || '').trim();
        } catch {
          // Ignore optional body parse error
        }
        return {
          ok: true,
          provider: 'discord',
          message: name
            ? `เชื่อมต่อ Discord Webhook สำเร็จ (ชื่อ: ${name})`
            : 'เชื่อมต่อ Discord Webhook สำเร็จ',
          detail: channelId ? `Channel ID: ${channelId}` : null,
          httpStatus: res.status,
        };
      }
      if (res.status === 401 || res.status === 404) {
        return {
          ok: false,
          provider: 'discord',
          message:
            'ไม่พบ Webhook หรือ Token ไม่ถูกต้อง (อาจถูกลบใน Discord แล้ว)',
          detail: null,
          httpStatus: res.status,
        };
      }
      if (res.status === 429) {
        return {
          ok: false,
          provider: 'discord',
          message: 'Discord จำกัดคำขอชั่วคราว (429) กรุณารอสักครู่แล้วลองใหม่',
          detail: null,
          httpStatus: 429,
        };
      }
      return {
        ok: false,
        provider: 'discord',
        message: `เชื่อมต่อ Discord Webhook ไม่สำเร็จ (HTTP ${res.status})`,
        detail: null,
        httpStatus: res.status,
      };
    } catch {
      return {
        ok: false,
        provider: 'discord',
        message: 'ไม่สามารถเชื่อมต่อ Discord ได้ กรุณาตรวจสอบอินเทอร์เน็ต',
        detail: null,
        httpStatus: null,
      };
    }
  }
}
