/**
 * Minimal Telegram Bot API sender with a queue.
 * Telegram allows about 20 messages per minute into one group, so we space sends
 * by ~3.1s and honour retry_after on HTTP 429.
 */
export class TelegramSender {
  private queue: string[] = [];
  private running = false;
  private readonly token: string;
  private readonly chatId: string;
  private readonly dryRun: boolean;

  constructor(token: string, chatId: string, dryRun: boolean) {
    this.token = token;
    this.chatId = chatId;
    this.dryRun = dryRun;
  }

  enqueue(html: string) {
    if (this.queue.length > 500) this.queue.shift(); // never grow without bound
    this.queue.push(html);
    if (!this.running) void this.drain();
  }

  private async drain() {
    this.running = true;
    while (this.queue.length) {
      const text = this.queue[0];
      const wait = await this.send(text);
      if (wait === 0) this.queue.shift();
      await new Promise((r) => setTimeout(r, Math.max(wait, 3100)));
    }
    this.running = false;
  }

  /** Returns 0 on success (or permanent failure), or ms to wait before retrying. */
  private async send(text: string): Promise<number> {
    if (this.dryRun) {
      console.log(`--- Telegram (dry run) ---\n${text}\n--------------------------`);
      return 0;
    }
    try {
      const res = await fetch(`https://api.telegram.org/bot${this.token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: this.chatId,
          text,
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
        }),
      });
      if (res.ok) return 0;
      const body = (await res.json().catch(() => ({}))) as { description?: string; parameters?: { retry_after?: number } };
      if (res.status === 429) return (body.parameters?.retry_after ?? 5) * 1000;
      if (res.status >= 500) return 10_000;
      console.error(`Telegram refused the message (${res.status}): ${body.description ?? "unknown error"}`);
      return 0;
    } catch (e) {
      console.error("Telegram request failed, retrying:", e instanceof Error ? e.message : e);
      return 10_000;
    }
  }
}
