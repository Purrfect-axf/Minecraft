export class DiscordService {
  public webhookUrl: string;
  private readonly getServerIpPort: (serverName: string) => Promise<string> | string;
  private readonly messageIds = new Map<string, string>();

  constructor({
    webhookUrl = '',
    getServerIpPort,
  }: {
    webhookUrl?: string;
    getServerIpPort?: (serverName: string) => Promise<string> | string;
  } = {}) {
    this.webhookUrl = String(webhookUrl || '').trim();
    this.getServerIpPort = getServerIpPort || (() => 'ไม่ทราบ');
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

      const res = await fetch(url, {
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
}
