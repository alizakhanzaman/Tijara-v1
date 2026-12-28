/**
 * Module 5 — adding to an order right after confirming it ("a blue one also",
 * "add it in the previous order") and colour/size questions while a draft is open.
 *
 * Offline: every message goes through processMessageEvent, with the AI service
 * replaced by fixed answers (AI) or switched off (messages not listed there).
 * Creates and removes its own retailers. Run from backend/:
 *   OUTBOUND_SEND_MODE=stub npx tsx scripts/test-module5-add-to-order.ts
 */
if (process.env.OUTBOUND_SEND_MODE !== "stub") {
  console.error("Set OUTBOUND_SEND_MODE=stub first: this test must not message real customers.");
  process.exit(1);
}
const { prisma } = await import("../src/lib/prisma.ts");
const { processMessageEvent } = await import("../src/modules/agent/agent.service.ts");
const { cancelConfirmedOrder, finalizeDraft } = await import(
  "../src/modules/agent/order.service.ts"
);
const { wantsInPlacedOrder, wantsSeparateOrder, wantsToAdd } = await import(
  "../src/modules/agent/order.followup.ts"
);

const stamp = Date.now();
let failures = 0;
const check = (name: string, cond: boolean, detail?: unknown) => {
  console.log(`  ${cond ? "PASS" : "FAIL"}: ${name}${!cond && detail !== undefined ? ` -> ${detail}` : ""}`);
  if (!cond) failures += 1;
};

type Item = { product_mention: string; quantity: number; unit: string; attribute_terms: string[] };
const item = (product_mention: string, attribute_terms: string[] = [], quantity = 1): Item => ({
  product_mention, quantity, unit: "", attribute_terms,
});
/** What Gemini answers for each message (the first two as in the real chat). */
const AI: Record<string, { intent: string; items: Item[] }> = {
  "Oh i need to add a blue one also in size small": { intent: "ORDER", items: [item("one", ["blue", "small"])] },
  "Oh i need to add a blue shirt also in size small": { intent: "ORDER", items: [item("shirt", ["blue", "small"])] },
  "I want a black tshirt in small": { intent: "ORDER", items: [item("tshirt", ["black", "small"])] },
  "blue one bhi add kar do": { intent: "ORDER", items: [item("blue one")] },
  "add a purple one also": { intent: "ORDER", items: [item("one", ["purple"])] },
  "add one more": { intent: "ORDER", items: [item("one")] },
  "I also want a blue tshirt": { intent: "MODIFY", items: [item("tshirt", ["blue"])] },
  "I also want a shawl": { intent: "MODIFY", items: [item("shawl")] },
  "add a shawl also": { intent: "ORDER", items: [item("shawl")] },
  "2 shawl": { intent: "ORDER", items: [item("shawl", [], 2)] },
  "remove the blue one": { intent: "MODIFY", items: [item("one", ["blue"])] },
  "Yes": { intent: "CONFIRM", items: [] },
  "No": { intent: "REJECT", items: [] },
};
const realFetch = globalThis.fetch;
const realError = console.error;
globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
  const hit = AI[JSON.parse(String(init?.body ?? "{}")).message];
  if (!String(url).endsWith("/extract-order-intent") || !hit) throw new Error("offline (test)");
  return new Response(JSON.stringify(hit), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;
console.error = () => {}; // "AI is off" is expected here

const user = await prisma.user.create({
  data: {
    email: `addon-${stamp}@tijara.test`, password_hash: "x", full_name: "addon", role: "RETAILER",
    retailer: { create: { account_status: "APPROVED" } },
  },
  include: { retailer: true },
});
const R = user.retailer!.retailer_id;
const mk = (name: string, price: number, stock: number, extra: object = {}) =>
  prisma.product.create({
    data: {
      retailer_id: R, product_name: name, category: "apparel", description: name,
      sku: `AO-${name}-${stamp}`, price, stock_quantity: stock, low_stock_threshold: 0, ...extra,
    },
  });

try {
  const tee = await mk("T-Shirt", 0, 0, {
    is_variant_parent: true,
    variant_attributes: [{ name: "Color", values: ["Black", "Blue"] }, { name: "Size", values: ["S", "M"] }],
  });
  const kid: Record<string, string> = {};
  for (const Color of ["Black", "Blue"]) for (const Size of ["S", "M"]) {
    const p = await mk(`T-Shirt (${Color} / ${Size})`, 1200, 50, {
      parent_product_id: tee.product_id, variant_values: { Color, Size },
    });
    kid[`${Color}${Size}`] = p.product_id;
  }
  const shawl = await mk("Winter Shawl", 2800, 50);
  for (const [id, keywords] of [[tee.product_id, ["shirt", "tshirt"]], [shawl.product_id, ["shawl"]]] as const) {
    await prisma.productKeywordMapping.create({
      data: { product_id: id, retailer_id: R, keywords: [...keywords], language: "en" },
    });
  }
  const stock = async (id: string) =>
    (await prisma.product.findUniqueOrThrow({ where: { product_id: id } })).stock_quantity;
  const say = async (who: string, text: string) => {
    const e = await prisma.messageEvent.create({
      data: { retailer_id: R, platform: "WHATSAPP", platform_identifier: `${who}-${stamp}`, raw_content: text },
    });
    await processMessageEvent(e.event_id);
    const last = await prisma.conversationLog.findFirst({
      where: { retailer_id: R, sender_type: "AGENT", session: { customer: { platform_identifier: `${who}-${stamp}` } } },
      orderBy: [{ timestamp: "desc" }],
    });
    return last?.message_content ?? "(no reply)";
  };
  const orders = (who: string) =>
    prisma.order.findMany({
      where: { retailer_id: R, customer: { platform_identifier: `${who}-${stamp}` } },
      include: { order_items: true }, orderBy: { created_at: "asc" },
    });
  const start = async (who: string) => {
    await say(who, "I want a black tshirt in small");
    const r = await say(who, "Yes");
    const ref = /#[0-9A-F]{8}/.exec(r)?.[0] ?? "?";
    if (!/Order confirmed/.test(r)) check(`${who}: first order confirmed`, false, r);
    return ref;
  };

  console.log("\n[A] The reported chat: 'a blue one also in size small' after confirming black");
  const refA = await start("a");
  const blueBefore = await stock(kid.BlueS!);
  const a1 = await say("a", "Oh i need to add a blue one also in size small");
  check("understood as the blue / small T-shirt", /1 × T-Shirt \(Blue \/ S\)/.test(a1) && !/don't stock/.test(a1), a1);
  check("says it goes on the confirmed order, same ref", a1.includes(`To add to your confirmed order ${refA}`), a1);
  check("nothing is taken before YES", (await stock(kid.BlueS!)) === blueBefore);
  const a2 = await say("a", "Yes");
  check("YES → added; the reply lists the whole order", /Added to your order/.test(a2) && /Black \/ S/.test(a2) && /Blue \/ S/.test(a2) && a2.includes(refA) && /Total: Rs\. 2400\.00/.test(a2), a2);
  const oa = await orders("a");
  check("still ONE order, two items, total 2400", oa.length === 1 && oa[0]!.order_items.length === 2 && Number(oa[0]!.total_amount) === 2400, JSON.stringify(oa));
  check("blue stock down by 1", (await stock(kid.BlueS!)) === blueBefore - 1);
  const led = await prisma.stockLedger.count({ where: { product_id: kid.BlueS!, reference_id: oa[0]!.order_id, quantity_changed: -1 } });
  check("stock history row points at that order", led === 1);
  const c = await cancelConfirmedOrder(R, oa[0]!.order_id);
  check("cancelling the order returns BOTH items", c.status === "cancelled" && (await stock(kid.BlueS!)) === blueBefore);

  console.log("\n[B] Product named / size missing / other wordings");
  const refB = await start("b");
  const b1 = await say("b", "Oh i need to add a blue shirt also in size small");
  check("'a blue shirt also' → same confirmed order", b1.includes(`To add to your confirmed order ${refB}`) && /Blue \/ S/.test(b1), b1);
  const b2 = await say("b", "No");
  check("NO → the confirmed order stands", b2.includes(refB) && /still confirmed/.test(b2) && (await orders("b"))[0]!.order_status === "CONFIRMED", b2);
  const b3 = await say("b", "blue one bhi add kar do");
  check("size not said → asks which size", /Which size/.test(b3) && /S/.test(b3), b3);
  const b4 = await say("b", "medium");
  check("'medium' → blue / M for the same order", b4.includes(refB) && /To add to/.test(b4) && /Blue \/ M/.test(b4), b4);
  await say("b", "Yes");
  check("one order with two items", (await orders("b")).length === 1 && (await orders("b"))[0]!.order_items.length === 2);

  console.log("\n[C] 'Add in the previous order' / separate order");
  const refC = await start("c");
  const c1 = await say("c", "2 shawl");
  check("no 'add/also' → an order of its own", /^Your order:/.test(c1) && !c1.includes(refC), c1);
  const c2 = await say("c", "Add in the previous order");
  check("'Add in the previous order' → moved there", c2.includes(`To add to your confirmed order ${refC}`) && /2 × Winter Shawl/.test(c2), c2);
  const c3 = await say("c", "make it a separate order");
  check("'make it a separate order' → moved back", /^Your order:/.test(c3) && !c3.includes(refC), c3);
  await say("c", "pichle order mein add kar do");
  const c5 = await say("c", "Yes");
  check("confirmed into the first order (6800)", /Added to your order/.test(c5) && /6800\.00/.test(c5) && (await orders("c")).length === 1, c5);

  console.log("\n[D] Colour that doesn't exist, same again, AI switched off");
  await start("d");
  const d1 = await say("d", "add a purple one also");
  check("purple → offers the real options, never drafts black", /Black/.test(d1) && /Blue/.test(d1) && !/Reply YES/.test(d1), d1);
  await start("e");
  const e1 = await say("e", "add one more");
  check("'add one more' → same shirt again", /1 × T-Shirt \(Black \/ S\)/.test(e1) && /To add to/.test(e1), e1);
  await say("e", "Yes");
  const oe = await orders("e");
  check("quantity becomes 2 on one line", oe.length === 1 && oe[0]!.order_items.length === 1 && oe[0]!.order_items[0]!.quantity === 2 && Number(oe[0]!.total_amount) === 2400);
  await start("f");
  const f1 = await say("f", "mujhe blue wali bhi chahiye medium mein");
  check("Gemini off: 'blue wali bhi … medium' still understood", /Blue \/ M/.test(f1) && /To add to/.test(f1), f1);

  console.log("\n[E] While a draft is still open");
  await say("g", "I want a black tshirt in small");
  const g1 = await say("g", "I also want a blue tshirt");
  check("size missing → asks, doesn't say 'we don't stock that'", /Which size/.test(g1) && !/don't stock/.test(g1), g1);
  const g2 = await say("g", "S");
  check("'S' → both shirts on one draft", /Black \/ S/.test(g2) && /Blue \/ S/.test(g2) && /2400\.00/.test(g2), g2);
  const g3 = await say("g", "remove the blue one");
  check("'remove the blue one' → only black left", /Black \/ S/.test(g3) && !/× T-Shirt \(Blue/.test(g3), g3);
  await say("g", "I also want a blue tshirt");
  const g5 = await say("g", "Yes");
  check("YES instead of a size confirms what's on the draft", /Order confirmed/.test(g5) && /Black \/ S/.test(g5) && !/Blue/.test(g5), g5);
  await say("h", "I want a black tshirt in small");
  await say("h", "I also want a blue tshirt");
  const h3 = await say("h", "I also want a shawl");
  check("another product instead of a size → added normally", /Winter Shawl/.test(h3) && /Black \/ S/.test(h3), h3);
  await say("i", "I want a black tshirt in small");
  const i2 = await say("i", "Oh i need to add a blue one also in size small");
  check("'a blue one also' on an open draft adds blue, not another black", /1 × T-Shirt \(Black \/ S\)/.test(i2) && /1 × T-Shirt \(Blue \/ S\)/.test(i2), i2);

  console.log("\n[F] Safety");
  await start("j");
  await say("j", "add a shawl also");
  const [oj] = await orders("j");
  await cancelConfirmedOrder(R, oj!.order_id);
  const j3 = await say("j", "Yes");
  const ojs = await orders("j");
  check("first order cancelled meanwhile → becomes a new order", /Order confirmed/.test(j3) && ojs.length === 2 && ojs[1]!.order_items.length === 1 && Number(ojs[0]!.total_amount) === 1200, j3);
  await start("k");
  await say("k", "add a shawl also");
  const dk = await prisma.draftOrder.findFirstOrThrow({ where: { retailer_id: R, draft_status: "PENDING", customer: { platform_identifier: `k-${stamp}` } } });
  const s0 = await stock(shawl.product_id);
  const two = await Promise.all([finalizeDraft(R, dk.draft_id), finalizeDraft(R, dk.draft_id)]);
  check("two YES at once add it only once", two.filter((r) => r.status === "finalized").length === 1 && (await stock(shawl.product_id)) === s0 - 1 && Number((await orders("k"))[0]!.total_amount) === 4000, JSON.stringify(two.map((r) => r.status)));
  await start("l");
  await say("l", "add a shawl also");
  await prisma.product.update({ where: { product_id: shawl.product_id }, data: { stock_quantity: 0 } });
  await say("l", "Yes");
  check("sold out before YES → the first order is untouched", Number((await orders("l"))[0]!.total_amount) === 1200 && (await stock(shawl.product_id)) === 0);
  await prisma.product.update({ where: { product_id: shawl.product_id }, data: { stock_quantity: 50 } });
  await start("m");
  await prisma.order.updateMany({ where: { retailer_id: R, customer: { platform_identifier: `m-${stamp}` } }, data: { created_at: new Date(Date.now() - 31 * 60_000) } });
  const m1 = await say("m", "add a shawl also");
  check("older than the 30-minute window → a new order", /^Your order:/.test(m1), m1);
  const n1 = await say("n", "add a shawl also");
  check("another customer never touches these orders", /^Your order:/.test(n1), n1);

  const yes = ["add in the previous order", "please add it to my last order", "pichle order mein daal do", "pehle wale order mein add kar dein"];
  const no = ["cancel my last order", "where is my previous order", "what was my last order", "add 2 sugar", "same order"];
  check("'previous order' wordings", yes.every(wantsInPlacedOrder) && !no.some(wantsInPlacedOrder), [...yes.filter((t) => !wantsInPlacedOrder(t)), ...no.filter(wantsInPlacedOrder)].join(" | "));
  check("'separate order' / 'add' wordings", wantsSeparateOrder("alag order bana dein") && wantsSeparateOrder("a new order please") && !wantsSeparateOrder("add in the previous order") && wantsToAdd("blue bhi chahiye") && !wantsToAdd("2 shawl"));
  console.log(`\n${failures === 0 ? "ALL PASSED ✅" : `${failures} CHECK(S) FAILED ❌`}`);
} catch (err) {
  failures += 1;
  console.log("CRASHED", err);
} finally {
  globalThis.fetch = realFetch;
  console.error = realError;
  const where = { retailer_id: R };
  await prisma.orderItem.deleteMany({ where: { order: where } });
  await prisma.order.deleteMany({ where });
  await prisma.stockLedger.deleteMany({ where });
  await prisma.conversationLog.deleteMany({ where });
  await prisma.messageEvent.deleteMany({ where });
  await prisma.draftOrder.deleteMany({ where });
  await prisma.agentSession.deleteMany({ where });
  await prisma.customer.deleteMany({ where });
  await prisma.notification.deleteMany({ where });
  await prisma.productKeywordMapping.deleteMany({ where });
  await prisma.productVectorIndex.deleteMany({ where });
  await prisma.product.deleteMany({ where: { ...where, parent_product_id: { not: null } } });
  await prisma.product.deleteMany({ where });
  await prisma.retailer.deleteMany({ where });
  await prisma.user.deleteMany({ where: { user_id: user.user_id } });
}
process.exit(failures === 0 ? 0 : 1);
