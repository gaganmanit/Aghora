import { createTransport } from 'nodemailer';
import type { Config } from './config.js';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Sends one email; rejects when the mail server does not accept it. */
export type Mailer = (mail: Mail) => Promise<void>;

/** The mailer for the SMTP_* settings, or null when they are not set (every email feature is then off). */
export function createMailer(config: Config): Mailer | null {
  const { SMTP_HOST: host, SMTP_PORT: port, SMTP_USER: user, SMTP_PASSWORD: pass } = config;
  if (!host || !user || !pass) return null;
  const transport = createTransport({
    host,
    port: port ?? 465,
    // 465 is TLS from the start; any other port must upgrade with STARTTLS or the send fails.
    secure: (port ?? 465) === 465,
    requireTLS: true,
    auth: { user, pass },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  return async (mail) => {
    await transport.sendMail({ from: { name: 'Aghora Buildcon ERP', address: user }, ...mail });
  };
}
