/**
 * Checks that Tijara can sign in to Gmail for the password-reset emails.
 * Sends nothing and never prints the password. Run from backend/:
 *   npx tsx scripts/check-email.ts
 */
import { env } from "../src/config/env.ts";
import { verifyGmailLogin } from "../src/lib/mailer.ts";

console.log(`Email is sent with: ${env.EMAIL_TRANSPORT}`);
if (env.EMAIL_TRANSPORT !== "gmail") {
  console.log("GMAIL_APP_PASSWORD is empty in backend/.env, so Gmail is not in use yet.");
  process.exitCode = 1;
} else {
  try {
    await verifyGmailLogin();
    console.log("Gmail accepted the app password. Reset emails can be sent.");
  } catch (err) {
    const e = err as { code?: string; responseCode?: number; message: string };
    console.log(
      e.code === "EAUTH"
        ? "Gmail rejected the address or app password (check both in backend/.env)."
        : `Could not reach Gmail: ${e.code ?? e.message}`,
    );
    process.exitCode = 1;
  }
}
