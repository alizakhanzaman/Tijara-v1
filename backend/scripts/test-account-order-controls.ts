/**
 * Account and order controls (UC-02, UC-08, UC-31, FR-05, FR-53), over real HTTP
 * against an in-process server. Fully OFFLINE: no ai-service, no email, no messages.
 *   [A] approval records the administrator and reports whether an email was sent
 *   [B] suspend signs the retailer out; reinstate; every other transition refused
 *   [C] "Remember me" lengthens the session
 *   [D] failed logins are limited, also for unknown emails and parallel guesses
 *   [E] order search and filters, tenant-scoped
 *   [F] cancelling orders and drafts from the app, including races
 *   [G] password-reset codes allow a limited number of guesses
 *
 * Run from backend/:  npx tsx scripts/test-account-order-controls.ts
 */
import type { AddressInfo } from "node:net";

process.env.OUTBOUND_SEND_MODE = "stub";
process.env.EMAIL_TRANSPORT = "console";

async function main() {
  const { env } = await import("../src/config/env.ts");
  const { createApp } = await import("../src/app.ts");
  const { hashPassword } = await import("../src/lib/password.ts");
  const { prisma } = await import("../src/lib/prisma.ts");
  const { cancelConfirmedOrder, finalizeDraft } = await import(
    "../src/modules/agent/order.service.ts"
  );
  const { createManualOrder } = await import("../src/modules/order/order.write.service.ts");
  console.log(`Database: ${new URL(env.DATABASE_URL).pathname.slice(1)}`);

  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const stamp = Date.now();
  const PASSWORD = "Secret123!";
  let failures = 0;
  const check = (name: string, cond: boolean, detail?: unknown) => {
    console.log(`  ${cond ? "PASS" : "FAIL"}: ${name}${cond ? "" : ` -> ${JSON.stringify(detail)}`}`);
    if (!cond) failures += 1;
  };
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  const login = (email: string, password = PASSWORD, remember_me?: boolean) =>
    call("POST", "/auth/login", undefined, { email, password, remember_me });

  const password_hash = await hashPassword(PASSWORD);
  const userIds: string[] = [];
  const retailerIds: string[] = [];
  const emails: string[] = [];
  const mkRetailer = async (tag: string, status: "PENDING" | "APPROVED", domain = "tijara.test") => {
    const email = `aoc-${tag}-${stamp}@${domain}`;
    const u = await prisma.user.create({
      data: {
        email,
        password_hash,
        full_name: `Owner ${tag}`,
        role: "RETAILER",
        retailer: { create: { account_status: status } },
      },
      include: { retailer: true },
    });
    userIds.push(u.user_id);
    retailerIds.push(u.retailer!.retailer_id);
    emails.push(email);
    return { email, userId: u.user_id, id: u.retailer!.retailer_id };
  };

  try {
    const adminEmail = `aoc-admin-${stamp}@tijara.test`;
    emails.push(adminEmail);
    const adminUser = await prisma.user.create({
      data: {
        email: adminEmail,
        password_hash,
        full_name: "Audit Admin",
        role: "ADMIN",
        admin: { create: {} },
      },
      include: { admin: true },
    });
    userIds.push(adminUser.user_id);
    const admin = (await login(adminEmail)).body.token as string;

    // ---- [A] approval ---------------------------------------------------------
    const a = await mkRetailer("a", "PENDING");
    const mailable = await mkRetailer("mail", "PENDING", "tijara-shop-demo.pk");
    const act = (id: string, action: string, token = admin) =>
      call("PATCH", `/admin/retailers/${id}/${action}`, token);

    let r = await act(a.id, "approve");
    check("[A] approve -> 200 APPROVED", r.status === 200 && r.body.retailer.account_status === "APPROVED", r);
    check("[A] approving admin recorded", r.body.retailer.approved_by?.admin_id === adminUser.admin!.admin_id, r.body);
    check("[A] approving admin's name returned", r.body.retailer.approved_by?.user.full_name === "Audit Admin");
    check("[A] test address gets no email", r.body.email_sent === false);
    r = await act(mailable.id, "approve");
    check("[A] real address is emailed", r.body.email_sent === true, r.body);
    check("[A] approving twice -> 409", (await act(a.id, "approve")).status === 409);
    const listed = await call("GET", "/admin/retailers?account_status=APPROVED", admin);
    check(
      "[A] list shows who approved",
      listed.body.retailers.find((x: any) => x.retailer_id === a.id)?.approved_by?.user.email === adminEmail,
    );
    check("[A] no password hash in the response", !JSON.stringify(listed.body).includes("password_hash"));

    // ---- [B] suspend / reinstate ----------------------------------------------
    const aToken = (await login(a.email, PASSWORD, true)).body.token as string;
    check("[B] retailer can use the API", (await call("GET", "/orders", aToken)).status === 200);
    check("[B] reinstate an APPROVED account -> 409", (await act(a.id, "reinstate")).status === 409);
    check("[B] suspend -> 200", (await act(a.id, "suspend")).status === 200);
    check("[B] suspended retailer is signed out", (await call("GET", "/orders", aToken)).status === 401);
    check("[B] suspended retailer can't log in", (await login(a.email)).status === 403);
    check("[B] approve a SUSPENDED account -> 409", (await act(a.id, "approve")).status === 409);
    const two = await Promise.all([act(a.id, "reinstate"), act(a.id, "reinstate")]);
    check("[B] two admins at once: one 200, one 409", two.map((x) => x.status).sort().join() === "200,409", two);
    const again = await login(a.email);
    check("[B] reinstated retailer can log in", again.status === 200, again);
    const row = await prisma.retailer.findUniqueOrThrow({ where: { retailer_id: a.id } });
    check("[B] original approver kept", row.approved_by_admin_id === adminUser.admin!.admin_id);
    check("[B] retailer can't reinstate -> 403", (await act(a.id, "reinstate", again.body.token)).status === 403);
    const p = await mkRetailer("p", "PENDING");
    check("[B] reinstate a PENDING account -> 409", (await act(p.id, "reinstate")).status === 409);
    await act(p.id, "reject");
    check("[B] reinstate a REJECTED account -> 409", (await act(p.id, "reinstate")).status === 409);
    check("[B] unknown retailer -> 404", (await act("nope", "reinstate")).status === 404);

    // ---- [C] remember me ------------------------------------------------------
    const secs = (res: any) => (new Date(res.body.expires_at).getTime() - Date.now()) / 1000;
    const near = (v: number, want: number) => Math.abs(v - want) < 60;
    const short = await login(a.email);
    const long = await login(a.email, PASSWORD, true);
    check("[C] normal session length", near(secs(short), env.JWT_EXPIRES_IN_SECONDS), secs(short));
    check("[C] remembered session length", near(secs(long), env.REMEMBER_ME_EXPIRES_IN_SECONDS), secs(long));
    const exp = JSON.parse(Buffer.from(long.body.token.split(".")[1], "base64url").toString()).exp;
    check("[C] token itself lasts as long", near(exp - Date.now() / 1000, env.REMEMBER_ME_EXPIRES_IN_SECONDS));
    check("[C] remember_me must be true/false", (await call("POST", "/auth/login", undefined, { email: a.email, password: PASSWORD, remember_me: "yes" })).status === 400);
    check("[C] logout ends that session", (await call("POST", "/auth/logout", long.body.token)).status === 200 && (await call("GET", "/orders", long.body.token)).status === 401);
    check("[C] the other session still works", (await call("GET", "/orders", short.body.token)).status === 200);

    // ---- [D] login limit ------------------------------------------------------
    const MAX = env.LOGIN_MAX_ATTEMPTS;
    const l = await mkRetailer("lock", "APPROVED");
    for (let i = 0; i < MAX - 1; i++) await login(l.email, "wrong");
    check("[D] still fine below the limit", (await login(l.email)).status === 200);
    const codes: number[] = [];
    for (let i = 0; i < MAX; i++) codes.push((await login(l.email, "wrong")).status);
    check("[D] success reset the count", codes.every((c) => c === 401), codes);
    const locked = await login(l.email);
    check("[D] then locked, even with the right password", locked.status === 429, locked);
    check("[D] message says how long", /minute/.test(locked.body.error), locked.body);
    check("[D] other letter case is the same account", (await login(l.email.toUpperCase())).status === 429);
    check("[D] other accounts unaffected", (await login(a.email)).status === 200);
    await prisma.loginThrottle.update({
      where: { email: l.email },
      data: { locked_until: new Date(Date.now() - 1000) },
    });
    check("[D] lock ends by itself", (await login(l.email)).status === 200);

    const ghost = `aoc-ghost-${stamp}@tijara.test`;
    emails.push(ghost);
    const ghostCodes: number[] = [];
    for (let i = 0; i <= MAX; i++) ghostCodes.push((await login(ghost, "wrong")).status);
    check("[D] unknown email behaves the same", ghostCodes.join() === [...Array(MAX).fill(401), 429].join(), ghostCodes);

    const par = await mkRetailer("par", "APPROVED");
    const burst = await Promise.all(Array.from({ length: 15 }, () => login(par.email, "wrong")));
    const tried = burst.filter((x) => x.status === 401).length;
    check("[D] 15 parallel guesses: at most the limit are tried", tried <= MAX, burst.map((x) => x.status));
    check("[D] parallel guesses cause no server error", burst.every((x) => x.status < 500), burst.map((x) => x.status));

    // ---- [G] reset-code limit -------------------------------------------------
    const { hashOtp } = await import("../src/lib/otp.ts");
    const OTP_MAX = env.OTP_MAX_ATTEMPTS;
    const NEW_PASSWORD = "Changed123!";
    const g = await mkRetailer("otp", "APPROVED");
    const gUser = (await prisma.user.findUniqueOrThrow({ where: { email: g.email } })).user_id;
    const reset = (email: string, otp: string) =>
      call("POST", "/auth/reset-password", undefined, { email, otp, new_password: NEW_PASSWORD });
    // Stored directly: the emailed code is never readable from the API.
    const issue = async (otp: string, expiresInMs = 600_000) => {
      await prisma.otpVerification.deleteMany({ where: { user_id: gUser } });
      await prisma.otpVerification.create({
        data: { user_id: gUser, otp_hash: await hashOtp(otp), expires_at: new Date(Date.now() + expiresInMs) },
      });
    };
    await issue("111111");
    const wrong: any[] = [];
    for (let i = 0; i < OTP_MAX; i++) wrong.push(await reset(g.email, "999999"));
    check("[G] wrong codes -> 400", wrong.every((x) => x.status === 400), wrong);
    const spent = await reset(g.email, "111111");
    check("[G] right code refused after the limit", spent.status === 400, spent);
    check("[G] password unchanged", (await login(g.email)).status === 200);
    const ghostReset = await reset(ghost, "111111");
    check("[G] same answer for an unknown email", ghostReset.status === 400 && ghostReset.body.error === spent.body.error, ghostReset);
    check("[G] requesting a code again -> 200", (await call("POST", "/auth/forgot-password", undefined, { email: g.email })).status === 200);
    const fresh = await prisma.otpVerification.findFirstOrThrow({ where: { user_id: gUser, is_used: false } });
    check("[G] new code starts with no guesses used", fresh.attempts === 0, fresh.attempts);

    await issue("222222");
    const otpBurst = await Promise.all(Array.from({ length: 15 }, () => reset(g.email, "999999")));
    const row2 = await prisma.otpVerification.findFirstOrThrow({ where: { user_id: gUser } });
    check("[G] parallel guesses: all 400, count stops at the limit", otpBurst.every((x) => x.status === 400) && row2.attempts === OTP_MAX, row2.attempts);
    check("[G] parallel guesses also use up the code", (await reset(g.email, "222222")).status === 400);

    await issue("333333", -1000);
    check("[G] expired code refused", (await reset(g.email, "333333")).status === 400);

    await issue("444444");
    for (let i = 0; i < OTP_MAX - 1; i++) await reset(g.email, "999999");
    check("[G] last allowed try still works", (await reset(g.email, "444444")).status === 200);
    check("[G] new password works", (await login(g.email, NEW_PASSWORD)).status === 200);
    check("[G] used code refused", (await reset(g.email, "444444")).status === 400);

    await issue("555555");
    const pair = await Promise.all([reset(g.email, "555555"), reset(g.email, "555555")]);
    check("[G] same code sent twice at once works only once", pair.map((x) => x.status).sort().join() === "200,400", pair);

    // ---- [E] search and filters -----------------------------------------------
    const s = await mkRetailer("shop", "APPROVED");
    const o = await mkRetailer("other", "APPROVED");
    const sTok = (await login(s.email)).body.token as string;
    const oTok = (await login(o.email)).body.token as string;
    const mkProduct = (retailer_id: string, name: string, stock: number) =>
      prisma.product.create({
        data: {
          retailer_id,
          product_name: name,
          category: "test",
          description: name,
          sku: `AOC-${name}-${retailer_id.slice(0, 6)}`,
          price: 100,
          stock_quantity: stock,
          low_stock_threshold: 0,
        },
      });
    const kurti = await mkProduct(s.id, "Kurti", 50);
    const shawl = await mkProduct(s.id, "Shawl", 50);
    const mkDraft = async (
      platform: "WHATSAPP" | "INSTAGRAM",
      who: string,
      product: typeof kurti,
      quantity: number,
    ) => {
      const c = await prisma.customer.create({
        data: { retailer_id: s.id, platform, platform_identifier: `${who}-${stamp}`, display_name: who },
      });
      const session = await prisma.agentSession.create({
        data: {
          retailer_id: s.id,
          customer_id: c.customer_id,
          session_status: "ACTIVE",
          context_prompt: "",
          session_context: {},
          expires_at: new Date(Date.now() + 1_800_000),
        },
      });
      const line_total = (100 * quantity).toFixed(2);
      return prisma.draftOrder.create({
        data: {
          retailer_id: s.id,
          customer_id: c.customer_id,
          session_id: session.session_id,
          draft_status: "PENDING",
          expires_at: new Date(Date.now() + 1_800_000),
          draft_content: {
            items: [{ product_id: product.product_id, product_name: product.product_name, quantity, unit_price: "100.00", line_total }],
            total: line_total,
          },
        },
      });
    };
    const d1 = await mkDraft("WHATSAPP", "Ayesha", kurti, 3);
    const f1 = await finalizeDraft(s.id, d1.draft_id);
    const waOrder = f1.status === "finalized" ? f1.orderId : "";
    check("[E] setup: WhatsApp order placed", waOrder !== "", f1);
    const manual = await createManualOrder(s.id, { items: [{ product_id: shawl.product_id, quantity: 2 }] });
    const d2 = await mkDraft("INSTAGRAM", "Bilal", shawl, 1);

    const list = async (q: string, token = sTok) => {
      const res = await call("GET", `/orders${q}`, token);
      return { status: res.status, o: (res.body?.orders ?? []).map((x: any) => x.order_id) as string[], d: (res.body?.drafts ?? []).map((x: any) => x.draft_id) as string[] };
    };
    const is = (x: { o: string[]; d: string[] }, orders: string[], drafts: string[]) =>
      [...x.o].sort().join() === [...orders].sort().join() && x.d.join() === drafts.join();
    const ref = `%23${d1.draft_id.slice(0, 8).toUpperCase()}`;
    const cases: [string, string, string[], string[]][] = [
      ["no filter = everything", "", [waOrder, manual.order_id], [d2.draft_id]],
      ["status=DRAFT", "?status=DRAFT", [], [d2.draft_id]],
      ["status=CONFIRMED", "?status=CONFIRMED", [waOrder, manual.order_id], []],
      ["status=CANCELLED", "?status=CANCELLED", [], []],
      ["channel=WHATSAPP", "?channel=WHATSAPP", [waOrder], []],
      ["channel=DIRECT", "?channel=DIRECT", [manual.order_id], []],
      ["channel=INSTAGRAM", "?channel=INSTAGRAM", [], [d2.draft_id]],
      ["search customer name", "?search=ayesha", [waOrder], []],
      ["search product (order + draft)", "?search=SHAWL", [manual.order_id], [d2.draft_id]],
      ["search the chat's order number", `?search=${ref}`, [waOrder], []],
      ["search the app's order number", `?search=${waOrder.slice(0, 8)}`, [waOrder], []],
      ["search walk-in", "?search=walk-in", [manual.order_id], []],
      ["search + status together", "?search=shawl&status=CONFIRMED", [manual.order_id], []],
      ["search with no match", "?search=zzz", [], []],
      ["a lone # matches nothing", "?search=%23", [], []],
    ];
    for (const [name, q, eo, ed] of cases) {
      const res = await list(q);
      check(`[E] ${name}`, res.status === 200 && is(res, eo, ed), res);
    }
    check("[E] unknown status -> 400", (await list("?status=NOPE")).status === 400);
    check("[E] another shop finds nothing", is(await list("?search=shawl", oTok), [], []));

    // ---- [F] cancelling -------------------------------------------------------
    const stock = async (id: string) =>
      (await prisma.product.findUniqueOrThrow({ where: { product_id: id } })).stock_quantity;
    const cancel = (path: string, token = sTok) => call("POST", `/orders/${path}/cancel`, token);

    check("[F] another shop's order -> 404", (await cancel(waOrder, oTok)).status === 404);
    check("[F] another shop's draft -> 404", (await cancel(`drafts/${d2.draft_id}`, oTok)).status === 404);
    check("[F] without login -> 401", (await call("POST", `/orders/${waOrder}/cancel`)).status === 401);
    check("[F] stock is down before cancelling", (await stock(kurti.product_id)) === 47);
    const c1 = await cancel(waOrder);
    check("[F] cancel order -> 200, customer told", c1.status === 200 && c1.body.customer_notified === true, c1);
    check("[F] stock restored", (await stock(kurti.product_id)) === 50);
    const returns = await prisma.stockLedger.count({ where: { product_id: kurti.product_id, change_type: "RETURN" } });
    check("[F] restore is in the stock history", returns === 1, returns);
    const told = await prisma.conversationLog.findFirst({ where: { session_id: d1.session_id }, orderBy: { timestamp: "desc" } });
    check("[F] message kept in the chat", /cancelled by the shop/.test(told?.message_content ?? ""), told);
    const c2 = await cancel(waOrder);
    check("[F] cancelling twice -> 409", c2.status === 409 && /already cancelled/.test(c2.body.error), c2);
    check("[F] stock not restored twice", (await stock(kurti.product_id)) === 50);
    const c3 = await cancel(manual.order_id);
    check("[F] walk-in order: cancelled, nobody to tell", c3.status === 200 && c3.body.customer_notified === false, c3);
    check("[F] cancelled orders filter", is(await list("?status=CANCELLED"), [waOrder, manual.order_id], []));
    const c4 = await cancel(`drafts/${d2.draft_id}`);
    check("[F] cancel draft -> 200", c4.status === 200, c4);
    check("[F] a cancelled draft can't be confirmed", (await finalizeDraft(s.id, d2.draft_id)).status === "noop");
    const sess = await prisma.agentSession.findUniqueOrThrow({ where: { session_id: d2.session_id } });
    check("[F] its chat session is closed", sess.session_status === "COMPLETED", sess.session_status);
    check("[F] cancelling a draft twice -> 409", (await cancel(`drafts/${d2.draft_id}`)).status === 409);

    // Races: chat and app at the same moment.
    let clean = true;
    for (let i = 0; i < 8; i++) {
      const ord = await createManualOrder(s.id, {
        items: [
          { product_id: kurti.product_id, quantity: 2 },
          { product_id: shawl.product_id, quantity: 1 },
        ],
      });
      const res = await Promise.allSettled([
        cancel(ord.order_id),
        cancelConfirmedOrder(s.id, ord.order_id),
      ]);
      const app = res[0].status === "fulfilled" ? res[0].value.status : 0;
      const chat = res[1].status === "fulfilled" ? res[1].value.status : "threw";
      if (!((app === 200 && chat === "noop") || (app === 409 && chat === "cancelled"))) {
        clean = false;
        console.log("    race", i, app, chat);
      }
    }
    check("[F] both cancel at once: exactly one wins", clean);
    check("[F] stock exact after the races", (await stock(kurti.product_id)) === 50 && (await stock(shawl.product_id)) === 50);

    let draftClean = true;
    for (let i = 0; i < 8; i++) {
      const d = await mkDraft("WHATSAPP", `Race${i}`, kurti, 1);
      const [app, chat] = await Promise.all([cancel(`drafts/${d.draft_id}`), finalizeDraft(s.id, d.draft_id)]);
      const fin = await prisma.draftOrder.findUniqueOrThrow({ where: { draft_id: d.draft_id } });
      const placed = await prisma.order.count({ where: { draft_id: d.draft_id } });
      const good =
        (app.status === 200 && chat.status === "noop" && fin.draft_status === "CANCELLED" && placed === 0) ||
        (app.status === 409 && chat.status === "finalized" && fin.draft_status === "CONFIRMED" && placed === 1);
      if (!good) {
        draftClean = false;
        console.log("    draft race", i, app.status, chat.status, fin.draft_status, placed);
      }
    }
    check("[F] cancel vs customer's YES: exactly one wins", draftClean);
  } finally {
    const mine = { retailer_id: { in: retailerIds } };
    await prisma.notification.deleteMany({ where: mine });
    await prisma.stockLedger.deleteMany({ where: mine });
    await prisma.orderItem.deleteMany({ where: { order: mine } });
    await prisma.order.deleteMany({ where: mine });
    await prisma.draftOrder.deleteMany({ where: mine });
    await prisma.conversationLog.deleteMany({ where: mine });
    await prisma.agentSession.deleteMany({ where: mine });
    await prisma.customer.deleteMany({ where: mine });
    await prisma.product.deleteMany({ where: mine });
    await prisma.authSession.deleteMany({ where: { user_id: { in: userIds } } });
    await prisma.otpVerification.deleteMany({ where: { user_id: { in: userIds } } });
    await prisma.retailer.deleteMany({ where: mine });
    await prisma.admin.deleteMany({ where: { user_id: { in: userIds } } });
    await prisma.user.deleteMany({ where: { user_id: { in: userIds } } });
    await prisma.loginThrottle.deleteMany({ where: { email: { in: emails } } });
    server.close();
    await prisma.$disconnect();
  }

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
