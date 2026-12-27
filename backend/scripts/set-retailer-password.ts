/**
 * Dev tool: set a new password for a retailer whose email inbox you can't open
 * (so the normal "Forgot password" code can't be read). Asks for the password
 * without showing it, and signs the account out everywhere, like a normal reset.
 *
 * Run from backend/:
 *   npx tsx scripts/set-retailer-password.ts <retailer-email>
 */
import readline from "node:readline";
import { Writable } from "node:stream";
import { UserRole } from "../generated/prisma/enums.ts";
import { comparePassword, hashPassword } from "../src/lib/password.ts";
import { prisma } from "../src/lib/prisma.ts";
import { passwordSchema } from "../src/modules/auth/auth.validators.ts";

// Swallows readline's echo, so what is typed never appears on screen.
const silent = new Writable({ write: (_chunk, _enc, done) => done() });
const rl = readline.createInterface({
  input: process.stdin,
  output: silent,
  terminal: Boolean(process.stdin.isTTY),
});
rl.on("SIGINT", () => process.exit(1));
const lines = rl[Symbol.asyncIterator]();

async function ask(label: string): Promise<string> {
  process.stdout.write(label);
  const { value } = await lines.next();
  process.stdout.write("\n");
  return value ?? "";
}

async function main(): Promise<number> {
  const email = process.argv[2];
  if (!email) {
    console.log("Usage: npx tsx scripts/set-retailer-password.ts <retailer-email>");
    return 1;
  }
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || user.role !== UserRole.RETAILER) {
    console.log(`No retailer account found for ${email}`);
    return 1;
  }

  console.log(`Setting a new password for ${email}. Nothing shows while you type.`);
  console.log("At least 8 characters, with a capital letter, a small letter and a number.");
  const password = await ask("New password: ");
  const check = passwordSchema.safeParse(password);
  if (!check.success) {
    console.log(`Not changed. ${check.error.issues.map((i) => i.message).join(". ")}`);
    return 1;
  }
  if ((await ask("Type it again: ")) !== password) {
    console.log("Not changed. The two passwords don't match.");
    return 1;
  }

  const password_hash = await hashPassword(password);
  await prisma.$transaction([
    prisma.user.update({ where: { user_id: user.user_id }, data: { password_hash } }),
    prisma.authSession.updateMany({
      where: { user_id: user.user_id, is_revoked: false },
      data: { is_revoked: true },
    }),
  ]);
  const saved = await prisma.user.findUniqueOrThrow({ where: { user_id: user.user_id } });
  const ok = await comparePassword(password, saved.password_hash);
  console.log(ok ? `Done. Sign in with ${email} and your new password.` : "Something went wrong.");
  return ok ? 0 : 1;
}

main()
  .catch((e) => {
    console.error((e as Error).message);
    return 1;
  })
  .then(async (code) => {
    await prisma.$disconnect();
    process.exit(code);
  });
