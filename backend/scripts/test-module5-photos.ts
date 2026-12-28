/**
 * Module 5 — the agent sends a product's photo when asked. Offline: the AI service is
 * switched off, and the "live" sending block replaces fetch, so nothing leaves here.
 *   OUTBOUND_SEND_MODE=stub npx tsx scripts/test-module5-photos.ts
 */
if (process.env.OUTBOUND_SEND_MODE !== "stub") {
  console.error("Set OUTBOUND_SEND_MODE=stub first: this test must not message real customers.");
  process.exit(1);
}
const { prisma } = await import("../src/lib/prisma.ts");
const { env } = await import("../src/config/env.ts");
const { processMessageEvent } = await import("../src/modules/agent/agent.service.ts");
const { sendImageToCustomer } = await import("../src/modules/agent/agent.outbound.ts");
const { isPhotoRequest } = await import("../src/modules/agent/photo.service.ts");

const stamp = Date.now();
let failures = 0;
const check = (name: string, cond: boolean, detail?: unknown) => {
  print(`  ${cond ? "PASS" : "FAIL"}: ${name}${!cond && detail !== undefined ? ` -> ${detail}` : ""}`);
  if (!cond) failures += 1;
};
const print = console.log.bind(console);
const photos: string[] = [];
console.log = (...a: unknown[]) => {
  const m = /^\[AGENT SEND IMAGE stub\].*? :: (.*)$/.exec(String(a[0]));
  if (m) photos.push(m[1]!);
};
const realError = console.error;
console.error = () => {}; // "AI is off" is expected here
const realFetch = globalThis.fetch;
globalThis.fetch = (async () => {
  throw new Error("offline (test)");
}) as typeof fetch;

const users: string[] = [];
const ids: string[] = [];
async function shop(tag: string) {
  const u = await prisma.user.create({
    data: {
      email: `photo-${tag}-${stamp}@tijara.test`, password_hash: "x", full_name: tag, role: "RETAILER",
      retailer: { create: { account_status: "APPROVED" } },
    },
    include: { retailer: true },
  });
  users.push(u.user_id);
  ids.push(u.retailer!.retailer_id);
  return u.retailer!.retailer_id;
}

try {
  const R = await shop("a");
  const other = await shop("b");
  const C = "https://res.cloudinary.com/demo/image/upload/v1/tijara/";
  const mk = async (rid: string, name: string, extra: object = {}, keywords?: string[]) => {
    const p = await prisma.product.create({
      data: {
        retailer_id: rid, product_name: name, category: "apparel", description: name,
        sku: `PH-${name}-${rid.slice(0, 4)}-${stamp}`, price: 1200, stock_quantity: 5,
        low_stock_threshold: 0, ...extra,
      },
    });
    if (keywords) {
      await prisma.productKeywordMapping.create({
        data: { product_id: p.product_id, retailer_id: rid, keywords, language: "en" },
      });
    }
    return p;
  };
  const tee = await mk(R, "T-Shirt", {
    price: 0, stock_quantity: 0, is_variant_parent: true, image_url: `${C}tee.webp`,
    variant_attributes: [
      { name: "Color", values: ["Black", "Blue", "Red"] }, { name: "Size", values: ["S", "M"] },
    ],
  }, ["shirt", "tshirt"]);
  for (const Color of ["Black", "Blue", "Red"]) for (const Size of ["S", "M"]) {
    await mk(R, `T-Shirt (${Color} / ${Size})`, {
      parent_product_id: tee.product_id, variant_values: { Color, Size },
      image_url: Color === "Red" ? null : Color === "Black" && Size === "M" ? null : `${C}${Color}.webp`,
      stock_quantity: Color === "Blue" ? 0 : 5,
    });
  }
  await mk(R, "Winter Shawl", { image_url: `${C}shawl.png` }, ["shawl"]);
  await mk(R, "Lawn Suit", {}, ["suit"]);
  await mk(other, "Black Abaya", { image_url: `${C}abaya.png` }, ["abaya"]);

  const say = async (who: string, text: string) => {
    photos.length = 0;
    const e = await prisma.messageEvent.create({
      data: { retailer_id: R, platform: "WHATSAPP", platform_identifier: `${who}-${stamp}`, raw_content: text },
    });
    await processMessageEvent(e.event_id);
    const last = await prisma.conversationLog.findFirst({
      where: { retailer_id: R, sender_type: "AGENT", session: { customer: { platform_identifier: `${who}-${stamp}` } } },
      orderBy: { timestamp: "desc" },
    });
    return last?.message_content ?? "(no reply)";
  };
  const sent = () => photos.join(" | ");

  print("\n[A] Which photo is sent");
  const a1 = await say("a", "Can you share picture of black t shirt?");
  check("the reported message sends the black T-shirt's photo", photos.length === 1 && sent().startsWith("T-Shirt (Black) @") && sent().includes("Black.webp"), `${sent()} / ${a1}`);
  check("reply gives price and stock", /T-Shirt \(Black\): Rs\. 1200, in stock/.test(a1), a1);
  check("asks Cloudinary for a JPEG (WhatsApp refuses WebP)", sent().includes("/upload/f_jpg,"));
  const a2 = await say("a", "small one, i want 2");
  check("then 'small one, i want 2' → drafts 2 black small", /2 × T-Shirt \(Black \/ S\)/.test(a2), a2);
  const a3 = await say("a", "shawl ki tasveer bhej dein");
  check("photo while an order waits: sent, order kept", sent().startsWith("Winter Shawl @") && /still waiting/.test(a3), `${sent()} / ${a3}`);
  const a4 = await say("a", "yes");
  check("YES still confirms that order", /Order confirmed/.test(a4) && /Black \/ S/.test(a4), a4);
  const a5 = await say("a", "send its picture please");
  check("'its picture' after ordering → the shirt just ordered", photos.length === 1 && sent().includes("(Black)"), `${sent()} / ${a5}`);

  await say("b", "pic of medium black shirt");
  check("size without its own photo uses the same colour's", sent().includes("Black.webp"), sent());
  const b2 = await say("b", "show me blue one");
  check("'show me blue one' → blue, says it's out of stock", sent().includes("(Blue)") && /out of stock/.test(b2), `${sent()} / ${b2}`);
  const c1 = await say("c", "tshirt pictures?");
  check("no colour named → one photo per colour that has one", photos.length === 2 && sent().includes("(Black)") && sent().includes("(Blue)"), `${sent()} / ${c1}`);
  const c2 = await say("c", "red t-shirt ki pic");
  check("red has no photo → says so, sends the general one", /don't have a picture of T-Shirt \(Red\)/.test(c2) && photos.length === 1 && sent().startsWith("T-Shirt @"), `${sent()} / ${c2}`);
  const c3 = await say("c", "photo of shawl and black t-shirt");
  check("two products → one photo each", photos.length === 2 && sent().includes("Winter Shawl") && sent().includes("(Black)"), `${sent()} / ${c3}`);

  print("\n[B] No photo to send");
  const d1 = await say("d", "lawn suit ki picture dikhao");
  check("no photo uploaded → honest reply with price", photos.length === 0 && /don't have a picture of Lawn Suit/.test(d1) && /Rs\. 1200/.test(d1), d1);
  const d2 = await say("d", "picture of black abaya");
  check("another shop's product is never shown", photos.length === 0 && !/Abaya:/.test(d2), `${sent()} / ${d2}`);
  const e1 = await say("e", "can you send me pictures?");
  check("nothing named → asks which product", photos.length === 0 && /Which product/.test(e1), e1);
  const e2 = await say("e", "shawl");
  void e2;
  const e3 = await say("e", "picture please");
  check("follow-up after a product was discussed", sent().startsWith("Winter Shawl"), `${sent()} / ${e3}`);

  print("\n[C] Wording");
  const yes = ["share pic", "kurti dikhao", "can i have a photo of it", "tasveer bhejo", "Can you share picture of black t shirt?", "تصویر بھیجیں"];
  const no = ["i want to order the shirt in the picture", "show me your products", "catalog with pictures", "i sent you a picture", "2 shawl", "price of shawl"];
  check("requests recognised", yes.every(isPhotoRequest), yes.filter((t) => !isPhotoRequest(t)).join(" | "));
  check("others left alone", !no.some(isPhotoRequest), no.filter(isPhotoRequest).join(" | "));

  print("\n[D] What is sent to Meta (fetch replaced, nothing leaves)");
  for (const [platform, creds] of [
    ["WHATSAPP", { access_token: "t", phone_number_id: "111" }],
    ["INSTAGRAM", { access_token: "t", page_id: "222" }],
  ] as const) {
    await prisma.channelConnector.create({
      data: { retailer_id: R, platform, api_credentials: JSON.stringify(creds), is_connected: true, external_id: `ph-${platform}-${stamp}` },
    });
  }
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  let ok = true;
  globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Response("{}", { status: ok ? 200 : 400 });
  }) as typeof fetch;
  (env as { OUTBOUND_SEND_MODE: string }).OUTBOUND_SEND_MODE = "live";
  const send = (platform: "WHATSAPP" | "INSTAGRAM") =>
    sendImageToCustomer({ retailerId: R, platform, recipient: "999", url: "https://x/y.jpg", caption: "Shawl" });
  const w = await send("WHATSAPP");
  const i = await send("INSTAGRAM");
  ok = false;
  const f = await send("WHATSAPP");
  (env as { OUTBOUND_SEND_MODE: string }).OUTBOUND_SEND_MODE = "stub";
  check("WhatsApp: image by link with caption", w.delivered && calls[0]!.url.endsWith("/111/messages") && calls[0]!.body.type === "image" && JSON.stringify(calls[0]!.body.image) === '{"link":"https://x/y.jpg","caption":"Shawl"}', JSON.stringify(calls[0]));
  check("Instagram: image attachment", i.delivered && calls[1]!.url.endsWith("/222/messages") && JSON.stringify(calls[1]!.body.message) === '{"attachment":{"type":"image","payload":{"url":"https://x/y.jpg"}}}', JSON.stringify(calls[1]));
  check("a refused send is reported, not thrown", f.delivered === false);
  print(`\n${failures === 0 ? "ALL PASSED ✅" : `${failures} CHECK(S) FAILED ❌`}`);
} catch (err) {
  failures += 1;
  print("CRASHED", err);
} finally {
  globalThis.fetch = realFetch;
  console.error = realError;
  const where = { retailer_id: { in: ids } };
  await prisma.orderItem.deleteMany({ where: { order: where } });
  await prisma.order.deleteMany({ where });
  await prisma.stockLedger.deleteMany({ where });
  await prisma.conversationLog.deleteMany({ where });
  await prisma.messageEvent.deleteMany({ where });
  await prisma.draftOrder.deleteMany({ where });
  await prisma.agentSession.deleteMany({ where });
  await prisma.customer.deleteMany({ where });
  await prisma.notification.deleteMany({ where });
  await prisma.channelConnector.deleteMany({ where });
  await prisma.productKeywordMapping.deleteMany({ where });
  await prisma.productVectorIndex.deleteMany({ where });
  await prisma.product.deleteMany({ where: { ...where, parent_product_id: { not: null } } });
  await prisma.product.deleteMany({ where });
  await prisma.retailer.deleteMany({ where });
  await prisma.user.deleteMany({ where: { user_id: { in: users } } });
}
process.exit(failures === 0 ? 0 : 1);
