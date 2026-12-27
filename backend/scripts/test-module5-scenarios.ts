/**
 * Module 5 end-to-end scenarios: every message goes through the real pipeline
 * (`processMessageEvent`) and both the reply and the database rows are checked.
 *
 * Needs the ai-service at AI_SERVICE_URL with real Gemini (the image scenario
 * can't run in stub mode). Uses about 15 Gemini calls. Creates and removes its
 * own two retailers. Refuses to run unless OUTBOUND_SEND_MODE=stub.
 *
 *   OUTBOUND_SEND_MODE=stub STORAGE_DRIVER=local AI_SERVICE_URL=http://127.0.0.1:8001 \
 *     npx tsx scripts/test-module5-scenarios.ts
 */
import crypto from "node:crypto";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";

if (process.env.OUTBOUND_SEND_MODE !== "stub") {
  console.error("Set OUTBOUND_SEND_MODE=stub first: this test must not message real customers.");
  process.exit(1);
}
process.env.WEBHOOK_SIGNATURE_MODE = "enforce";
process.env.STORAGE_DRIVER = "local";

const { prisma } = await import("../src/lib/prisma.ts");
const { env } = await import("../src/config/env.ts");
const { createApp } = await import("../src/app.ts");
const { processMessageEvent } = await import("../src/modules/agent/agent.service.ts");

const stamp = Date.now();
let failures = 0;
const check = (name: string, cond: boolean, detail?: string) => {
  console.log(`  ${cond ? "PASS" : "FAIL"}: ${name}${!cond && detail ? ` -> ${detail}` : ""}`);
  if (!cond) failures += 1;
};

const retailers: { id: string; userId: string }[] = [];
async function seedRetailer(tag: string, name: string, type: string) {
  const u = await prisma.user.create({
    data: {
      email: `m5s-${tag}-${stamp}@tijara.test`,
      password_hash: "x",
      full_name: name,
      role: "RETAILER",
      retailer: {
        create: {
          account_status: "APPROVED",
          profile: {
            create: {
              business_name: name,
              business_type: type,
              operating_hours: "9am-9pm",
              city: "Lahore",
              phone_number: "0300-0000000",
            },
          },
        },
      },
    },
    include: { retailer: true },
  });
  retailers.push({ id: u.retailer!.retailer_id, userId: u.user_id });
  return u.retailer!.retailer_id;
}
async function mkProduct(
  retailerId: string,
  name: string,
  price: number,
  stock: number,
  keywords: string[],
  extra: Record<string, unknown> = {},
) {
  const p = await prisma.product.create({
    data: {
      retailer_id: retailerId,
      product_name: name,
      category: "general",
      description: name,
      sku: `M5S-${name}-${retailerId.slice(0, 6)}-${stamp}`,
      price,
      stock_quantity: stock,
      low_stock_threshold: 2,
      ...extra,
    },
  });
  // Seeded so the keyword self-heal has nothing to generate (saves Gemini quota).
  await prisma.productKeywordMapping.create({
    data: { product_id: p.product_id, retailer_id: retailerId, keywords, language: "multi" },
  });
  return p;
}

type Media = { message_type: string; media_url: string; media_mime: string };
/** Send one customer message through the pipeline; returns the outcome + reply text. */
async function say(retailerId: string, who: string, text: string, media?: Media) {
  const ident = `${who}-${stamp}`;
  const ev = await prisma.messageEvent.create({
    data: {
      retailer_id: retailerId,
      platform: media ? "INSTAGRAM" : "WHATSAPP",
      platform_identifier: ident,
      raw_content: text,
      ...media,
    },
  });
  const out = await processMessageEvent(ev.event_id);
  const log = await prisma.conversationLog.findFirst({
    where: {
      retailer_id: retailerId,
      sender_type: "AGENT",
      session: { customer: { platform_identifier: ident } },
    },
    orderBy: { timestamp: "desc" },
  });
  const reply = log?.message_content ?? "";
  console.log(`    ${who}: "${text}" -> ${reply.replace(/\s+/g, " ").slice(0, 170)}`);
  return { ...out, reply, source: log?.source };
}
const stockOf = async (id: string) =>
  (await prisma.product.findUnique({ where: { product_id: id } }))!.stock_quantity;
async function draftLines(retailerId: string, who: string) {
  const d = await prisma.draftOrder.findFirst({
    where: {
      retailer_id: retailerId,
      draft_status: "PENDING",
      customer: { platform_identifier: `${who}-${stamp}` },
    },
    orderBy: { created_at: "desc" },
  });
  const items =
    (d?.draft_content as { items: { product_id: string; quantity: number }[] } | undefined)?.items ?? [];
  return { id: d?.draft_id, items, qty: (pid: string) => items.find((i) => i.product_id === pid)?.quantity };
}
const ledgerRows = (pid: string, change_type: "SALE" | "RETURN") =>
  prisma.stockLedger.count({ where: { product_id: pid, change_type } });
const latestOrder = (retailerId: string, who: string) =>
  prisma.order.findFirst({
    where: { retailer_id: retailerId, customer: { platform_identifier: `${who}-${stamp}` } },
  });
const OFFERS = /🎁|% OFF|combo|bundle|deal/i;

try {
  const K = await seedRetailer("kiryana", "Scenario Kiryana", "Grocery");
  const C = await seedRetailer("clothes", "Scenario Boutique", "Clothing");
  const sugar = await mkProduct(K, "Sugar", 150, 50, ["sugar", "cheeni", "chini", "چینی"]);
  const milk = await mkProduct(K, "Milk", 200, 40, ["milk", "doodh", "دودھ"]);
  const eggs = await mkProduct(K, "Eggs", 30, 100, ["eggs", "egg", "anday", "ande", "انڈے"]);
  const honey = await mkProduct(K, "Honey", 900, 0, ["honey", "shehad", "شہد"]);
  await mkProduct(K, "Basmati Rice", 1500, 20, ["rice", "chawal", "basmati", "چاول"], {
    unit: "kg",
    pack_size: 5,
  });
  const kurti = await mkProduct(C, "Kurti", 0, 0, ["kurti", "kurtis", "کرتی"], {
    is_variant_parent: true,
    variant_attributes: [
      { name: "Color", values: ["Maroon", "Blue"] },
      { name: "Size", values: ["S", "M"] },
    ],
  });
  const kids: Record<string, string> = {};
  for (const Color of ["Maroon", "Blue"]) {
    for (const Size of ["S", "M"]) {
      const v = await prisma.product.create({
        data: {
          retailer_id: C,
          product_name: `Kurti (${Color} / ${Size})`,
          category: "general",
          description: "Kurti",
          sku: `M5S-K-${Color}-${Size}-${stamp}`,
          price: 2500,
          stock_quantity: 5,
          low_stock_threshold: 1,
          parent_product_id: kurti.product_id,
          variant_values: { Color, Size },
        },
      });
      kids[`${Color}/${Size}`] = v.product_id;
    }
  }

  console.log("\n[1] Greeting, then a knowledge-base question");
  const g1 = await say(K, "greet", "hello");
  const sess = await prisma.agentSession.findFirst({
    where: { retailer_id: K, customer: { platform_identifier: `greet-${stamp}` } },
  });
  const g2 = await say(K, "greet", "hello");
  const kb = await say(K, "greet", "my packet came damaged");
  const kbEntry = await prisma.knowledgeBaseEntry.findFirst({
    where: { trigger_pattern: "damaged", is_active: true },
  });
  check("greets with the stored greeting", g1.source === "KNOWLEDGE_BASE" && /welcome/i.test(g1.reply), g1.reply);
  check("session stamped as greeted", !!sess?.greeted_at);
  check("second hello is not welcomed again", !/welcome/i.test(g2.reply), g2.reply);
  check(
    "knowledge-base answer returned word for word",
    kb.source === "KNOWLEDGE_BASE" && kb.reply === kbEntry?.agent_response,
    kb.reply,
  );

  console.log("\n[2] Orders in English, Urdu and Roman Urdu");
  await say(K, "en", "I want to order 2 milk please");
  await say(K, "ur", "مجھے 3 چینی چاہیے");
  await say(K, "ru", "mujhe 6 anday chahiye");
  check("English → 2 × Milk", (await draftLines(K, "en")).qty(milk.product_id) === 2);
  check("Urdu → 3 × Sugar", (await draftLines(K, "ur")).qty(sugar.product_id) === 3);
  check("Roman Urdu → 6 × Eggs", (await draftLines(K, "ru")).qty(eggs.product_id) === 6);

  console.log("\n[3] 'yes' confirms the draft once");
  const yes = await say(K, "en", "yes");
  check(
    "order CONFIRMED",
    yes.draftAction === "confirmed" && (await latestOrder(K, "en"))?.order_status === "CONFIRMED",
    String(yes.draftAction),
  );
  check(
    "stock 40 → 38 with one ledger row",
    (await stockOf(milk.product_id)) === 38 && (await ledgerRows(milk.product_id, "SALE")) === 1,
  );

  console.log("\n[4] Reject; add an item; change a quantity");
  await say(K, "ru", "nahi cancel karo");
  check(
    "rejected draft is gone, no order, stock unchanged",
    !(await draftLines(K, "ru")).id && !(await latestOrder(K, "ru")) && (await stockOf(eggs.product_id)) === 100,
  );
  const before = await draftLines(K, "ur");
  await say(K, "ur", "aur 2 milk bhi add karo");
  const added = await draftLines(K, "ur");
  check(
    "item added to the same draft",
    !!added.id && added.id === before.id && added.qty(milk.product_id) === 2 && added.qty(sugar.product_id) === 3,
    JSON.stringify(added.items),
  );
  await say(K, "ur", "make it 5 sugar");
  const changed = await draftLines(K, "ur");
  check(
    "quantity set to 5 on the same draft",
    !!changed.id && changed.id === before.id && changed.qty(sugar.product_id) === 5 && changed.qty(milk.product_id) === 2,
    JSON.stringify(changed.items),
  );

  console.log("\n[5] Out-of-stock item");
  const oos = await say(K, "oos", "I want to buy 1 honey");
  check("customer told it is out of stock", /out of stock/i.test(oos.reply), oos.reply);
  check("no draft created", !(await draftLines(K, "oos")).id);
  check(
    "retailer notified once",
    (await prisma.notification.count({
      where: { retailer_id: K, product_id: honey.product_id, notification_type: "OUT_OF_STOCK" },
    })) === 1,
  );

  console.log("\n[6] Variant product over several messages");
  const v1 = await say(C, "variant", "I want to order a kurti");
  check("asks which variant", /colou?r|size/i.test(v1.reply), v1.reply);
  await say(C, "variant", "maroon");
  await say(C, "variant", "medium");
  const vd = await draftLines(C, "variant");
  check("only Maroon / M is drafted", vd.items.length === 1 && vd.qty(kids["Maroon/M"]) === 1, JSON.stringify(vd.items));

  console.log("\n[7] '2 kg' when only 5 kg packs exist");
  const pack = await say(K, "pack", "I want 2 kg rice");
  check("explains the 5kg pack", /5 ?kg/i.test(pack.reply) && /2 ?kg/i.test(pack.reply), pack.reply);
  check("nothing drafted", !(await draftLines(K, "pack")).id);

  console.log("\n[8] Image order");
  const png = fs
    .readFileSync(path.join(import.meta.dirname, "eval-data/scenario-shopping-list.png"))
    .toString("base64");
  await say(K, "image", "", {
    message_type: "image",
    media_url: `data:image/png;base64,${png}`,
    media_mime: "image/png",
  });
  check("draft of 2 × Sugar from the picture", (await draftLines(K, "image")).qty(sugar.product_id) === 2);

  console.log("\n[9] Cancel inside and outside the window");
  const c1 = await say(K, "en", "cancel my order");
  check(
    "inside: order CANCELLED, stock restored to 40",
    c1.draftAction === "order_cancelled" &&
      (await latestOrder(K, "en"))?.order_status === "CANCELLED" &&
      (await stockOf(milk.product_id)) === 40,
    c1.reply,
  );
  await say(K, "en", "cancel my order");
  check(
    "asking again restores nothing more",
    (await stockOf(milk.product_id)) === 40 && (await ledgerRows(milk.product_id, "RETURN")) === 1,
  );
  await say(K, "ur", "yes");
  await prisma.order.updateMany({
    where: { retailer_id: K, customer: { platform_identifier: `ur-${stamp}` } },
    data: { created_at: new Date(Date.now() - 25 * 3600_000) },
  });
  const stockBefore = await stockOf(sugar.product_id);
  const c2 = await say(K, "ur", "cancel my order");
  check(
    "outside: declined, order and stock unchanged",
    /window has passed/i.test(c2.reply) &&
      (await latestOrder(K, "ur"))?.order_status === "CONFIRMED" &&
      (await stockOf(sugar.product_id)) === stockBefore,
    c2.reply,
  );

  console.log("\n[10] Catalogue");
  const cat = await say(K, "cat", "catalog bhejo");
  check("lists this shop's products", /Sugar/.test(cat.reply) && /Milk/.test(cat.reply), cat.reply);
  check("no bundles or discounts", !OFFERS.test(cat.reply), cat.reply);

  console.log("\n[11] Same question to two retailers");
  const qk = await say(K, "same", "do you have kurti?");
  const qc = await say(C, "same", "do you have kurti?");
  check("clothing shop has it", /kurti/i.test(qc.reply) && /colou?r|size|maroon/i.test(qc.reply), qc.reply);
  check(
    "kiryana does not offer it",
    !/maroon|2,?500/i.test(qk.reply) && /don't|sorry|not|couldn't|nahi/i.test(qk.reply),
    qk.reply,
  );

  console.log("\n[12] AI service stopped");
  const url = env.AI_SERVICE_URL;
  env.AI_SERVICE_URL = "http://127.0.0.1:1"; // nothing listens here
  const phone = `scenario-${stamp}`;
  await prisma.channelConnector.create({
    data: {
      retailer_id: K,
      platform: "WHATSAPP",
      external_id: phone,
      is_connected: true,
      api_credentials: JSON.stringify({
        phone_number_id: phone,
        access_token: "x",
        verify_token: "x",
        app_secret: "scenario-secret",
      }),
    },
  });
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const post = async (text: string, secret: string) => {
    const message = {
      from: `down-${stamp}`,
      id: `wamid.${crypto.randomUUID()}`,
      timestamp: "1",
      type: "text",
      text: { body: text },
    };
    const value = {
      messaging_product: "whatsapp",
      metadata: { display_phone_number: "1", phone_number_id: phone },
      messages: [message],
    };
    const body = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ id: "1", changes: [{ field: "messages", value }] }],
    });
    const sig = crypto.createHmac("sha256", secret).update(body).digest("hex");
    const res = await fetch(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/webhooks/whatsapp`,
      {
        method: "POST",
        body,
        headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${sig}` },
      },
    );
    return res.status;
  };
  check("webhook rejects a wrong signature", (await post("2 sugar", "wrong")) === 401);
  check("webhook still returns 200", (await post("I want 2 sugar", "scenario-secret")) === 200);
  let downDraft = await draftLines(K, "down");
  for (let i = 0; i < 60 && !downDraft.id; i++) {
    await new Promise((r) => setTimeout(r, 500));
    downDraft = await draftLines(K, "down");
  }
  check("rule-based fallback drafts 2 × Sugar", downDraft.qty(sugar.product_id) === 2, JSON.stringify(downDraft.items));
  const chat = await say(K, "down2", "tell me something nice about the weather");
  check("other messages get a fallback reply", chat.source === "SYSTEM" && chat.reply.length > 0, `${chat.source}: ${chat.reply}`);
  await new Promise((r) => setTimeout(r, 1500)); // let the webhook event finish its last writes
  server.close();
  env.AI_SERVICE_URL = url;

  console.log(`\n${failures === 0 ? "ALL PASSED ✅" : `${failures} CHECK(S) FAILED ❌`}`);
} catch (err) {
  failures += 1;
  console.error("  FAIL: scenario run stopped ->", err);
} finally {
  for (const r of retailers) {
    const where = { retailer_id: r.id };
    await prisma.orderItem.deleteMany({ where: { order: where } });
    await prisma.stockLedger.deleteMany({ where });
    await prisma.order.deleteMany({ where });
    await prisma.draftOrder.deleteMany({ where });
    await prisma.notification.deleteMany({ where });
    await prisma.conversationLog.deleteMany({ where });
    await prisma.agentSession.deleteMany({ where });
    await prisma.messageEvent.deleteMany({ where });
    await prisma.customer.deleteMany({ where });
    await prisma.channelConnector.deleteMany({ where });
    await prisma.productKeywordMapping.deleteMany({ where });
    await prisma.productVectorIndex.deleteMany({ where });
    await prisma.product.deleteMany({ where: { ...where, parent_product_id: { not: null } } });
    await prisma.product.deleteMany({ where });
    await prisma.retailerProfile.deleteMany({ where });
    await prisma.retailer.deleteMany({ where });
    await prisma.user.deleteMany({ where: { user_id: r.userId } });
  }
}
process.exit(failures === 0 ? 0 : 1);
