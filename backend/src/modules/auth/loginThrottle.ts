import { env } from "../../config/env.ts";
import { prisma } from "../../lib/prisma.ts";
import { AppError } from "../../utils/AppError.ts";

/**
 * Limits password guessing (UC-02 BR-2): after LOGIN_MAX_ATTEMPTS failures in a row
 * an email is locked for LOGIN_LOCK_MINUTES. A successful sign-in or password reset
 * clears it, and failures older than the lock period are forgotten.
 */
export async function registerLoginAttempt(rawEmail: string): Promise<void> {
  const email = throttleKey(rawEmail);
  const now = new Date();
  const lockMs = env.LOGIN_LOCK_MINUTES * 60_000;

  // Start afresh once a lock has ended or the last failure is old.
  await prisma.loginThrottle.deleteMany({
    where: {
      email,
      OR: [
        { locked_until: { lte: now } },
        { locked_until: null, last_attempt_at: { lt: new Date(now.getTime() - lockMs) } },
      ],
    },
  });

  if ((await countAttempt(email, now)) <= env.LOGIN_MAX_ATTEMPTS) return;

  // Only the first attempt over the limit starts the lock; later ones don't extend it.
  await prisma.loginThrottle.updateMany({
    where: { email, locked_until: null },
    data: { locked_until: new Date(now.getTime() + lockMs) },
  });
  const row = await prisma.loginThrottle.findUnique({ where: { email } });
  const until = row?.locked_until?.getTime() ?? now.getTime() + lockMs;
  const minutes = Math.max(1, Math.ceil((until - now.getTime()) / 60_000));
  throw new AppError(
    `Too many failed login attempts. Try again in ${minutes} ` +
      `minute${minutes === 1 ? "" : "s"}, or reset your password.`,
    429,
  );
}

export async function clearLoginAttempts(rawEmail: string): Promise<void> {
  await prisma.loginThrottle.deleteMany({ where: { email: throttleKey(rawEmail) } });
}

/** Adds one attempt atomically and returns the new count. */
async function countAttempt(email: string, now: Date): Promise<number> {
  const bump = () =>
    prisma.loginThrottle.upsert({
      where: { email },
      create: { email, failed_attempts: 1, last_attempt_at: now },
      update: { failed_attempts: { increment: 1 }, last_attempt_at: now },
    });
  try {
    return (await bump()).failed_attempts;
  } catch (err) {
    // Two first attempts at once: the loser retries as an update.
    if ((err as { code?: string }).code !== "P2002") throw err;
    return (await bump()).failed_attempts;
  }
}

/** Case-insensitive, and never longer than the key column. */
function throttleKey(email: string): string {
  return email.toLowerCase().slice(0, 191);
}
