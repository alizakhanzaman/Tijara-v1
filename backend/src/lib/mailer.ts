import nodemailer from "nodemailer";
import { env } from "../config/env.ts";
import { AppError } from "../utils/AppError.ts";

const SENDGRID_URL = "https://api.sendgrid.com/v3/mail/send";

interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

function gmailTransport() {
  if (!env.GMAIL_USER || !env.GMAIL_APP_PASSWORD) {
    throw new AppError(
      "Email service is not configured (missing GMAIL_USER or GMAIL_APP_PASSWORD)",
      500,
    );
  }
  return nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user: env.GMAIL_USER, pass: env.GMAIL_APP_PASSWORD },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
}

async function sendViaGmail(message: EmailMessage): Promise<void> {
  const transport = gmailTransport();
  try {
    await transport.sendMail({
      from: { name: "Tijara", address: env.GMAIL_USER },
      to: message.to,
      subject: message.subject,
      text: message.text,
    });
    console.info("[mailer:gmail] accepted by Gmail");
  } catch (err) {
    // `code` + SMTP status only (EAUTH/535 = wrong app password), never the message.
    const e = err as { code?: string; responseCode?: number };
    console.error(`[mailer:gmail] SEND FAILED code=${e.code} status=${e.responseCode}`);
    throw new AppError("Failed to send email", 502);
  }
}

/** Signs in to Gmail without sending anything (used by scripts/check-email.ts). */
export async function verifyGmailLogin(): Promise<void> {
  await gmailTransport().verify();
}

async function sendViaSendGrid(message: EmailMessage): Promise<void> {
  if (!env.SENDGRID_API_KEY || !env.SENDGRID_FROM_EMAIL) {
    console.error(
      "[mailer:sendgrid] NOT CONFIGURED — " +
        `SENDGRID_API_KEY present=${Boolean(env.SENDGRID_API_KEY)}, ` +
        `SENDGRID_FROM_EMAIL="${env.SENDGRID_FROM_EMAIL}"`,
    );
    throw new AppError(
      "Email service is not configured (missing SENDGRID_API_KEY or SENDGRID_FROM_EMAIL)",
      500,
    );
  }

  console.info(
    `[mailer:sendgrid] POST ${SENDGRID_URL} — from="${env.SENDGRID_FROM_EMAIL}" ` +
      `to="${message.to}" apiKeyPrefix="${env.SENDGRID_API_KEY.slice(0, 7)}…"`,
  );

  let res: Response;
  try {
    res = await fetch(SENDGRID_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.SENDGRID_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: message.to }] }],
        from: { email: env.SENDGRID_FROM_EMAIL },
        subject: message.subject,
        content: [{ type: "text/plain", value: message.text }],
      }),
    });
  } catch (err) {
    // Network-level failure — request never reached SendGrid (DNS, TLS, offline).
    console.error("[mailer:sendgrid] fetch threw (request not sent):", err);
    throw new AppError("Failed to send email", 502);
  }

  const body = await res.text().catch(() => "");
  const messageId = res.headers.get("x-message-id") ?? "(none)";
  console.info(
    `[mailer:sendgrid] response status=${res.status} ${res.statusText} ` +
      `x-message-id=${messageId} body=${body ? JSON.stringify(body) : "(empty)"}`,
  );

  if (!res.ok) {
    console.error(
      `[mailer:sendgrid] SEND FAILED status=${res.status} body=${body}`,
    );
    throw new AppError("Failed to send email", 502);
  }

  console.info(
    `[mailer:sendgrid] accepted by SendGrid (status ${res.status}) for ${message.to}`,
  );
}

function sendViaConsole(message: EmailMessage): void {
  console.info(
    `[mailer:console] To: ${message.to} | Subject: ${message.subject}\n${message.text}`,
  );
}

async function sendEmail(message: EmailMessage): Promise<void> {
  if (env.EMAIL_TRANSPORT === "console") {
    sendViaConsole(message);
    return;
  }
  if (env.EMAIL_TRANSPORT === "gmail") {
    await sendViaGmail(message);
    return;
  }
  await sendViaSendGrid(message);
}

// Reserved names that can never receive mail (RFC 2606/6761): demo and test accounts.
const UNDELIVERABLE = /[@.](example\.(com|net|org)|test|example|invalid|localhost|local)$/i;

/**
 * Tells a retailer their account is usable (UC-08 step 7). Best-effort: returns false
 * instead of throwing, because a mail problem must not undo the admin's decision.
 */
export async function sendAccountActivated(
  to: string,
  fullName: string,
  kind: "approved" | "reinstated",
): Promise<boolean> {
  if (UNDELIVERABLE.test(to)) return false;
  try {
    await sendEmail({
      to,
      subject: `Your Tijara account has been ${kind}`,
      text:
        `Hello ${fullName},\n\n` +
        `Your Tijara account has been ${kind}. ` +
        `You can now log in to the Tijara app with this email address.\n\n` +
        `The Tijara team`,
    });
    return true;
  } catch (err) {
    console.error(`[mailer] account-${kind} email failed:`, (err as Error).message);
    return false;
  }
}

export async function sendPasswordResetOtp(
  to: string,
  otp: string,
): Promise<void> {
  await sendEmail({
    to,
    subject: "Your Tijara password reset code",
    text:
      `Your Tijara password reset code is ${otp}.\n\n` +
      `It expires in ${env.OTP_EXPIRY_MINUTES} minutes. ` +
      `If you did not request this, you can safely ignore this email.`,
  });
}
