/**
 * Module 4 — product variants (base product + per-variant SKU/price/stock) and the
 * Module 5 agent variant-resolution flow ("I want a blue medium T-shirt").
 *
 * FULLY OFFLINE (no ai-service): variant resolution is deterministic (it scans the
 * customer's text against the parent's declared attribute vocabulary), so this
 * drives the real Node side directly — the product CRUD service, matchMention /
 * resolveVariant, the order path (routeOrderIntentToTurn), createDraftForMatches
 * and finalizeDraft. NER attribute_terms are a bonus signal tested via the mention
 * text itself.
 *
 * Run from backend/:  npx tsx scripts/test-module-variants.ts
 */
async function main() {
  const { prisma } = await import("../src/lib/prisma.ts");
  const productService = await import("../src/modules/product/product.service.ts");
  const stockService = await import("../src/modules/product/stock.service.ts");
  const { createProductSchema } = await import(
    "../src/modules/product/product.validators.ts"
  );
  const { matchMention, resolveVariant } = await import(
    "../src/modules/agent/matching.service.ts"
  );
  const { createDraftForMatches, finalizeDraft } = await import(
    "../src/modules/agent/order.service.ts"
  );
  const { routeOrderIntentToTurn, buildStockInquiryTurn } = await import(
    "../src/modules/agent/agent.service.ts"
  );

  const stamp = Date.now();
  let failures = 0;
  const check = (name: string, cond: boolean, detail?: string) => {
    console.log(`  ${cond ? "PASS" : "FAIL"}: ${name}${!cond && detail ? ` -> ${detail}` : ""}`);
    if (!cond) failures += 1;
  };
  const errCode = (fn: () => Promise<unknown>) =>
    fn().then(
      () => 0,
      (e: unknown) => (e as { statusCode?: number })?.statusCode ?? -1,
    );

  const retailerIds: string[] = [];
  const userIds: string[] = [];
  async function makeRetailer(tag: string) {
    const u = await prisma.user.create({
      data: {
        email: `${tag}-${stamp}@tijara.test`,
        password_hash: "x",
        full_name: tag,
        role: "RETAILER",
        retailer: { create: { account_status: "APPROVED" } },
      },
      include: { retailer: true },
    });
    retailerIds.push(u.retailer!.retailer_id);
    userIds.push(u.user_id);
    return u.retailer!.retailer_id;
  }

  let ctxN = 0;
  async function context(retailerId: string) {
    const c = await prisma.customer.create({
      data: {
        retailer_id: retailerId,
        platform_identifier: `v-${stamp}-${ctxN++}`,
        platform: "WHATSAPP",
        display_name: "v",
      },
    });
    const s = await prisma.agentSession.create({
      data: {
        retailer_id: retailerId,
        customer_id: c.customer_id,
        session_status: "ACTIVE",
        context_prompt: "t",
        expires_at: new Date(Date.now() + 3600_000),
      },
    });
    return { customerId: c.customer_id, sessionId: s.session_id };
  }
  const childId = async (retailerId: string, values: Record<string, string>) => {
    const kids = await prisma.product.findMany({
      where: { retailer_id: retailerId, parent_product_id: { not: null }, is_active: true },
      select: { product_id: true, variant_values: true },
    });
    // Compare field-by-field — MySQL JSON does not preserve object key order.
    const hit = kids.find((k) => {
      const v = (k.variant_values ?? {}) as Record<string, string>;
      return Object.entries(values).every(([key, val]) => v[key] === val);
    });
    return hit?.product_id ?? null;
  };
  const stockOf = async (productId: string) =>
    (await prisma.product.findUnique({ where: { product_id: productId } }))!.stock_quantity;

  try {
    const A = await makeRetailer("mvA");
    const B = await makeRetailer("mvB");

    // =====================================================================
    // [A] CRUD — create a variant parent + children in one call
    // =====================================================================
    console.log("\n[A] Variant parent + children CRUD");
    const parent = await productService.createProduct(A, {
      product_name: "T-Shirt",
      category: "apparel",
      description: "Cotton tee",
      sku: `TSHIRT-${stamp}`,
      price: 0,
      stock_quantity: 0,
      low_stock_threshold: 0,
      variant_attributes: [
        { name: "Color", values: ["Blue", "Red", "Green"] },
        { name: "Size", values: ["S", "M", "L"] },
      ],
      variants: [
        { sku: `TS-BL-S-${stamp}`, price: 800, stock_quantity: 5, low_stock_threshold: 1, variant_values: { Color: "Blue", Size: "S" } },
        { sku: `TS-BL-M-${stamp}`, price: 800, stock_quantity: 10, low_stock_threshold: 1, variant_values: { Color: "Blue", Size: "M" } },
        { sku: `TS-RD-S-${stamp}`, price: 850, stock_quantity: 7, low_stock_threshold: 1, variant_values: { Color: "Red", Size: "S" } },
        { sku: `TS-RD-M-${stamp}`, price: 850, stock_quantity: 8, low_stock_threshold: 1, variant_values: { Color: "Red", Size: "M" } },
      ],
    } as Parameters<typeof productService.createProduct>[1]);
    const parentId = (parent as { product_id: string }).product_id;
    check("parent is flagged is_variant_parent", (parent as { is_variant_parent: boolean }).is_variant_parent === true);
    check("parent returns its 4 variants", ((parent as { variants?: unknown[] }).variants?.length ?? 0) === 4);
    const blueM = await childId(A, { Color: "Blue", Size: "M" });
    check("Blue/M child exists with its own stock (10)", blueM != null && (await stockOf(blueM!)) === 10);
    const blueMRow = await prisma.product.findUnique({ where: { product_id: blueM! } });
    check("child name is composed 'T-Shirt (Blue / M)'", blueMRow!.product_name === "T-Shirt (Blue / M)");
    check("child carries its own SKU", blueMRow!.sku === `TS-BL-M-${stamp}`);
    const blueMLedger = await prisma.stockLedger.count({ where: { product_id: blueM! } });
    check("child got an opening-stock ledger row", blueMLedger === 1);

    // Simple product still works unchanged (backward compat).
    await productService.createProduct(A, {
      product_name: "Socks",
      category: "apparel",
      description: "Ankle socks",
      sku: `SOCKS-${stamp}`,
      price: 200,
      stock_quantity: 20,
      low_stock_threshold: 2,
    } as Parameters<typeof productService.createProduct>[1]);

    // =====================================================================
    // [B] Validation + list + getProduct + adjust-stock guard
    // =====================================================================
    console.log("\n[B] Validation, listing, guards");
    const dupCombo = createProductSchema.safeParse({
      product_name: "Cap", category: "apparel", description: "x", sku: `CAP-${stamp}`,
      price: 0, stock_quantity: 0, low_stock_threshold: 0,
      variant_attributes: [{ name: "Size", values: ["S", "M"] }],
      variants: [
        { sku: `CAP-S1-${stamp}`, price: 100, stock_quantity: 1, low_stock_threshold: 0, variant_values: { Size: "S" } },
        { sku: `CAP-S2-${stamp}`, price: 100, stock_quantity: 1, low_stock_threshold: 0, variant_values: { Size: "S" } },
      ],
    });
    check("create rejects a duplicate variant combination", dupCombo.success === false);
    const badValue = createProductSchema.safeParse({
      product_name: "Cap", category: "apparel", description: "x", sku: `CAP2-${stamp}`,
      price: 0, stock_quantity: 0, low_stock_threshold: 0,
      variant_attributes: [{ name: "Size", values: ["S", "M"] }],
      variants: [{ sku: `CAP-XL-${stamp}`, price: 100, stock_quantity: 1, low_stock_threshold: 0, variant_values: { Size: "XL" } }],
    });
    check("create rejects an out-of-vocabulary variant value", badValue.success === false);

    const list = await productService.listProducts(A, {});
    const listIds = new Set(list.map((p) => p.product_id));
    check("list includes the parent + simple product only", listIds.has(parentId) && list.length === 2, `${list.length}`);
    check("list excludes variant children", !listIds.has(blueM!));
    const parentRow = list.find((p) => p.product_id === parentId)!;
    check("parent row reports variant_count = 4", (parentRow as { variant_count?: number }).variant_count === 4);

    const gotChild = await productService.getProduct(A, blueM!);
    check("getProduct on a child includes its parent ref", (gotChild as { parent?: { product_id: string } }).parent?.product_id === parentId);

    const parentStockGuard = await errCode(() =>
      stockService.adjustStock(A, parentId, { change_type: "RESTOCK", quantity_changed: 5 }),
    );
    check("adjust-stock on a parent is rejected (400)", parentStockGuard === 400);

    // addVariant: valid, duplicate, invalid value
    const addOk = await productService.addVariant(A, parentId, {
      sku: `TS-GR-L-${stamp}`, price: 900, stock_quantity: 4, low_stock_threshold: 1, variant_values: { Color: "Green", Size: "L" },
    });
    check("addVariant creates a new Green/L child", (addOk as { product_id: string }).product_id != null);
    const addDup = await errCode(() =>
      productService.addVariant(A, parentId, {
        sku: `TS-BL-M2-${stamp}`, price: 800, stock_quantity: 1, low_stock_threshold: 0, variant_values: { Color: "Blue", Size: "M" },
      }),
    );
    check("addVariant rejects a duplicate combination (409)", addDup === 409);
    const addBad = await errCode(() =>
      productService.addVariant(A, parentId, {
        sku: `TS-PP-${stamp}`, price: 800, stock_quantity: 1, low_stock_threshold: 0, variant_values: { Color: "Purple", Size: "S" },
      }),
    );
    check("addVariant rejects an undeclared value (400)", addBad === 400);

    // =====================================================================
    // [C] Matching — base noun resolves to parent, then to the right variant
    // =====================================================================
    console.log("\n[C] matchMention variant resolution");
    const mBlueM = await matchMention(A, "blue medium t-shirt", 1);
    check("'blue medium t-shirt' → matched", mBlueM.status === "matched");
    check("... resolves to the Blue/M child", mBlueM.product?.product_id === blueM);

    const mBare = await matchMention(A, "t-shirt", 1);
    check("'t-shirt' alone → needs_variant", mBare.status === "needs_variant");
    check("... asks for both Color and Size", (mBare.variant_context?.missing_axes ?? []).length === 2);

    const mBlue = await matchMention(A, "blue t-shirt", 1);
    check("'blue t-shirt' → needs_variant (size missing)", mBlue.status === "needs_variant");
    check("... detected Color=Blue", mBlue.variant_context?.detected_values.Color === "Blue");
    check("... offers only the sizes Blue actually has (S, M)", JSON.stringify((mBlue.variant_context?.options.Size ?? []).sort()) === JSON.stringify(["M", "S"]));

    const mUnknownColor = await matchMention(A, "purple t-shirt", 1);
    check("'purple t-shirt' (undeclared color) → needs_variant", mUnknownColor.status === "needs_variant");
    check("... lists available colors", (mUnknownColor.variant_context?.options.Color ?? []).includes("Blue"));

    const mBadCombo = await matchMention(A, "blue large t-shirt", 1);
    check("'blue large t-shirt' (nonexistent combo) → needs_variant, candidate_count 0", mBadCombo.status === "needs_variant" && mBadCombo.variant_context?.candidate_count === 0);

    const mGreenL = await matchMention(A, "green large t-shirt", 1);
    check("'green large t-shirt' → matched (added variant)", mGreenL.status === "matched" && mGreenL.product?.product_id === (await childId(A, { Color: "Green", Size: "L" })));

    const mSocks = await matchMention(A, "socks", 1);
    check("simple product 'socks' still matches normally (backward compat)", mSocks.status === "matched");

    // =====================================================================
    // [D] Order path via routeOrderIntentToTurn (offline tier-1 matching)
    // =====================================================================
    console.log("\n[D] Order path — draft the resolved variant");
    const ctx1 = await context(A);
    const orderTurn = await routeOrderIntentToTurn(A, { customer_id: ctx1.customerId }, ctx1.sessionId, "ORDER", [{ product_mention: "red small t-shirt", quantity: 2 }], "ORDER");
    check("ORDER of a fully-specified variant creates a draft", orderTurn?.draftAction === "created");
    const redS = await childId(A, { Color: "Red", Size: "S" });
    const draftRow = await prisma.draftOrder.findFirst({ where: { retailer_id: A, draft_status: "PENDING" }, orderBy: { created_at: "desc" } });
    const draftItems = (draftRow!.draft_content as unknown as { items: { product_id: string; quantity: number }[] }).items;
    check("draft line is the Red/S child (qty 2)", draftItems.length === 1 && draftItems[0]!.product_id === redS && draftItems[0]!.quantity === 2);

    const ctx2 = await context(A);
    const askTurn = await routeOrderIntentToTurn(A, { customer_id: ctx2.customerId }, ctx2.sessionId, "ORDER", [{ product_mention: "t-shirt", quantity: 1 }], "ORDER");
    check("ORDER of an underspecified variant does NOT draft", askTurn?.draftAction !== "created");
    const pv = (askTurn?.sessionContext as { pending_variant_selection?: { parent_product_id: string } })?.pending_variant_selection;
    check("... stashes pending_variant_selection with the parent", pv?.parent_product_id === parentId);
    check("... reply asks which variant", /which/i.test(askTurn?.replyText ?? ""));

    // =====================================================================
    // [E] Pending resume — accumulate attributes across turns, then draft
    // =====================================================================
    console.log("\n[E] Multi-turn variant resolution + correct-variant stock deduction");
    // Turn 2: customer answers "medium" (size only) → still needs the color.
    const r2 = await resolveVariant({ retailerId: A, parentId, mention: "T-Shirt", quantity: 1, text: "medium", priorValues: {} });
    check("answering 'medium' pins Size=M but still needs Color", r2.status === "needs_variant" && r2.variant_context?.detected_values.Size === "M");
    // Turn 3: "blue" with Size already pinned → resolves to Blue/M.
    const r3 = await resolveVariant({ retailerId: A, parentId, mention: "T-Shirt", quantity: 1, text: "blue", priorValues: { Size: "M" } });
    check("then 'blue' resolves to Blue/M", r3.status === "matched" && r3.product?.product_id === blueM);

    const beforeBlueM = await stockOf(blueM!);
    const beforeRedM = await stockOf((await childId(A, { Color: "Red", Size: "M" }))!);
    const beforeBlueS = await stockOf((await childId(A, { Color: "Blue", Size: "S" }))!);
    const ctx3 = await context(A);
    const build = await createDraftForMatches({ retailerId: A, customerId: ctx3.customerId, sessionId: ctx3.sessionId, matches: [r3] });
    const fin = await finalizeDraft(A, build.draftId!);
    check("finalize succeeds", fin.status === "finalized");
    check("Blue/M stock deducted by 1", (await stockOf(blueM!)) === beforeBlueM - 1);
    check("sibling Red/M stock untouched", (await stockOf((await childId(A, { Color: "Red", Size: "M" }))!)) === beforeRedM);
    check("sibling Blue/S stock untouched", (await stockOf((await childId(A, { Color: "Blue", Size: "S" }))!)) === beforeBlueS);
    const oi = await prisma.orderItem.findFirst({ where: { order: { retailer_id: A } }, orderBy: { order: { created_at: "desc" } } });
    check("OrderItem references the Blue/M variant product_id", oi?.product_id === blueM);

    // =====================================================================
    // [F] Availability path + tenant isolation
    // =====================================================================
    console.log("\n[F] Availability + tenant isolation");
    const avail = await buildStockInquiryTurn(A, [{ product_mention: "t-shirt", quantity: 1 }]);
    check("availability on a parent lists variant options (no draft)", /comes in/i.test(avail.replyText));

    const crossTenant = await errCode(() => productService.getProduct(B, parentId));
    check("retailer B cannot read retailer A's parent (404)", crossTenant === 404);
    // B has an empty catalog, so tier-1 can't match; tier-2 (FAISS) is retailer-
    // scoped and never contains A's rows. If the ai-service is down offline the
    // tier-2 call throws — either way B must never resolve to A's variant parent.
    let bStatus = "none";
    try {
      bStatus = (await matchMention(B, "t-shirt", 1)).status;
    } catch {
      /* tier-2 unreachable offline — tier-1 already couldn't reach A's catalog */
    }
    check("retailer B's matcher never resolves A's parent", bStatus !== "matched" && bStatus !== "needs_variant");

    // =====================================================================
    // [G] Keyword backfill asks the AI once per base product, never per variant
    // =====================================================================
    console.log("\n[G] Keyword backfill skips variants");
    const { ensureKeywordsBackfilled } = await import(
      "../src/modules/product/keyword.service.ts"
    );
    const C = await makeRetailer("varC");
    const row = (name: string, extra: object = {}) => ({
      retailer_id: C,
      product_name: name,
      category: "apparel",
      description: name,
      sku: `${name}-${stamp}`,
      price: 100,
      stock_quantity: 5,
      low_stock_threshold: 1,
      ...extra,
    });
    const shirt = await prisma.product.create({ data: row("Shirt", { is_variant_parent: true }) });
    for (const size of ["S", "M", "L"]) {
      await prisma.product.create({
        data: row(`Shirt (${size})`, {
          parent_product_id: shirt.product_id,
          variant_values: { Size: size },
        }),
      });
    }
    const scarf = await prisma.product.create({ data: row("Scarf") });
    // Stand in for the ai-service so the calls can be counted without Gemini.
    const realFetch = globalThis.fetch;
    const asked: string[] = [];
    globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
      asked.push(JSON.parse(String(init?.body)).product_name);
      return new Response(JSON.stringify({ keywords: ["kw"], language: "en" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
    try {
      await ensureKeywordsBackfilled(C);
    } finally {
      globalThis.fetch = realFetch;
    }
    check(
      "one AI call per base product, none for variants",
      asked.sort().join(",") === "Scarf,Shirt",
      asked.join(","),
    );
    const mappedRows = await prisma.productKeywordMapping.findMany({ where: { retailer_id: C } });
    check(
      "both base products got their keywords",
      mappedRows.length === 2 &&
        mappedRows.every((m) => [shirt.product_id, scarf.product_id].includes(m.product_id)),
    );

    // =====================================================================
    // [H] "Do you have kurti?" → "maroon one": the follow-up is understood
    // =====================================================================
    console.log("\n[H] Availability follow-up remembers the product");
    const { resumeVariantInquiry, readPendingVariant } = await import(
      "../src/modules/agent/agent.service.ts"
    );
    const { assembleCatalog, formatCatalogText } = await import(
      "../src/modules/agent/catalog.service.ts"
    );
    const D = await makeRetailer("varD");
    const rowD = (name: string, extra: object = {}) => ({
      ...row(name, extra),
      retailer_id: D,
      sku: `D-${name}-${stamp}`,
      stock_quantity: 10,
    });
    const kurti = await prisma.product.create({
      data: rowD("Kurti", {
        is_variant_parent: true,
        stock_quantity: 0,
        variant_attributes: [
          { name: "Color", values: ["Maroon", "Green"] },
          { name: "Size", values: ["S", "M", "L"] },
        ],
      }),
    });
    for (const Color of ["Maroon", "Green"]) {
      for (const Size of ["S", "M", "L"]) {
        await prisma.product.create({
          data: rowD(`Kurti (${Color} / ${Size})`, {
            parent_product_id: kurti.product_id,
            variant_values: { Color, Size },
          }),
        });
      }
    }
    await prisma.product.create({ data: rowD("T-Shirt") });
    await prisma.product.create({ data: rowD("Black Abaya") });

    const inquiryTurn = await buildStockInquiryTurn(D, [
      { product_mention: "kurti medium", quantity: 1 },
    ]);
    const open = readPendingVariant(inquiryTurn.sessionContext)!;
    check("the question stashes the product as an inquiry", open?.inquiry === true && open.detected_values.Size === "M");
    const cx = await context(D);
    const reply = (text: string, pv = open) =>
      resumeVariantInquiry(D, cx.customerId, cx.sessionId, text, pv);
    const drafts = () => prisma.draftOrder.count({ where: { retailer_id: D } });

    const one = await reply("Maroon one");
    check("'Maroon one' → Maroon / M stock, no draft", /Maroon \/ M.*in stock.*order it\?/.test(one?.replyText ?? "") && (await drafts()) === 0, one?.replyText);
    check("'Is green available?' → Green / M stock", /Green \/ M.*in stock/.test((await reply("Is green available?"))?.replyText ?? ""));
    const fresh = readPendingVariant(
      (await buildStockInquiryTurn(D, [{ product_mention: "kurti", quantity: 1 }])).sessionContext,
    )!;
    const step = await reply("maroon", fresh);
    check("colour only → asks for the size and stays an inquiry", /size/i.test(step?.replyText ?? "") && readPendingVariant(step?.sessionContext)?.inquiry === true, step?.replyText);
    check("'yes' without a choice → asks again", /Which/.test((await reply("yes", fresh))?.replyText ?? ""));
    check("\"what's the price?\" isn't read as size S", (await reply("what's the price?", fresh)) === null);
    check("'do you have a medium t-shirt?' → treated as a new question", (await reply("do you have a medium t-shirt?", fresh)) === null);
    check("'black' isn't mistaken for Black Abaya or a choice", (await reply("black", fresh)) === null);
    check("no draft was created by any question", (await drafts()) === 0);
    const buy = await reply("Can i have one maroon kurti in small size", fresh);
    check("order wording → drafts 1 x Maroon / S", /1 × Kurti \(Maroon \/ S\)/.test(buy?.replyText ?? ""), buy?.replyText);
    const buy2 = await reply("2 green large", fresh);
    check("a quantity → drafts 2 x Green / L", /2 × Kurti \(Green \/ L\)/.test(buy2?.replyText ?? ""), buy2?.replyText);
    // After "Would you like to order it?" → yes → quantity: the remembered name resolves.
    const again = await matchMention(D, "Kurti (Maroon / M)", 2);
    check("the remembered variant name resolves back to that variant", again.product?.product_name === "Kurti (Maroon / M)", again.product?.product_name ?? again.status);

    const cat = await assembleCatalog(D);
    const kurtiEntry = cat.products.find((p) => p.name === "Kurti");
    check("catalogue counts products, not colours/sizes", cat.count === 3, String(cat.count));
    check("catalogue lists the options + a real price", kurtiEntry?.options === "Color: Maroon, Green; Size: S, M, L" && kurtiEntry.price === "100" && kurtiEntry.in_stock, JSON.stringify(kurtiEntry));
    check("options appear in the text catalogue", formatCatalogText(cat).includes("Color: Maroon, Green"));

    // =====================================================================
    // [I] Gemini down: the whole conversation still ends in the right order
    // =====================================================================
    console.log("\n[I] Full conversation with the AI service down");
    const { processMessageEvent } = await import("../src/modules/agent/agent.service.ts");
    const { fallbackIntent, plainYesNo } = await import(
      "../src/modules/agent/intent.fallback.ts"
    );
    // Every outside call fails (Gemini AND the live WhatsApp send).
    globalThis.fetch = (async () => {
      throw new Error("offline (test)");
    }) as typeof fetch;
    const realError = console.error;
    console.error = () => {}; // the failures are the point; keep the output readable
    try {
      let n = 0;
      const say = async (who: string, text: string) => {
        const e = await prisma.messageEvent.create({
          data: { retailer_id: D, platform: "WHATSAPP", platform_identifier: `${who}-${stamp}`, raw_content: text },
        });
        await processMessageEvent(e.event_id);
        const out = await prisma.conversationLog.findMany({
          where: { retailer_id: D, sender_type: "AGENT", session: { customer: { platform_identifier: `${who}-${stamp}` } } },
          orderBy: { timestamp: "asc" },
        });
        n += 1;
        return out[out.length - 1]?.message_content ?? `(no reply ${n})`;
      };
      const before = await stockOf((await childId(D, { Color: "Maroon", Size: "M" }))!);
      const r1 = await say("cust1", "Do you have kurti in medium?");
      check("'Do you have kurti in medium?' → asks the colour", /Kurti comes in different color/.test(r1), r1);
      const r2 = await say("cust1", "Maroon one");
      check("'Maroon one' → Maroon / M in stock", /Kurti \(Maroon \/ M\) — in stock/.test(r2), r2);
      const r3 = await say("cust1", "Yes");
      check("'Yes' → asks how many", /How many/.test(r3), r3);
      const r4 = await say("cust1", "2");
      check("'2' → drafts 2 × Maroon / M", /2 × Kurti \(Maroon \/ M\)/.test(r4), r4);
      const r5 = await say("cust1", "YES");
      check("'YES' → order confirmed", /Order confirmed/.test(r5), r5);
      check("stock went down by 2", (await stockOf((await childId(D, { Color: "Maroon", Size: "M" }))!)) === before - 2);

      const r6 = await say("cust2", "I want 1 maroon medium kurti");
      check("a direct order → drafts 1 × Maroon / M", /1 × Kurti \(Maroon \/ M\)/.test(r6), r6);
      const r7 = await say("cust2", "no cancel it");
      check("'no cancel it' → draft cancelled", (await prisma.draftOrder.count({ where: { retailer_id: D, draft_status: "PENDING", customer: { platform_identifier: `cust2-${stamp}` } } })) === 0, r7);

      // The customer's own wording, not just the tidy script above.
      const { offerTakeUp } = await import("../src/modules/agent/agent.service.ts");
      const withQty: [string, number][] = [
        ["Yes i want to order 2", 2], ["yes 2", 2], ["i want two of them", 2], ["Yes, 3 please", 3],
        ["ok give me 2", 2], ["I'd like to order 2", 2], ["i'll take 1", 1], ["mujhe 2 chahiye", 2],
        ["haan 2 de dein", 2], ["2 order karna hai", 2], ["jee 2 bhej dein", 2], ["2", 2],
      ];
      for (const [text, qty] of withQty) {
        check(`"${text}" → takes the offer, ${qty}`, offerTakeUp(text)?.quantity === qty, JSON.stringify(offerTakeUp(text)));
      }
      for (const text of ["yes", "yes i want to order it", "haan chahiye", "order kar dein", "can i have it"]) {
        const o = offerTakeUp(text);
        check(`"${text}" → takes the offer, asks how many`, o !== null && o.quantity === null, JSON.stringify(o));
      }
      for (const text of ["no", "i don't want it", "do you have 2 dupattas?", "what is the price", "2 dupatta", "cancel", "nahi chahiye", "thanks", "how many do you have"]) {
        check(`"${text}" → not an order for the offered product`, offerTakeUp(text) === null, JSON.stringify(offerTakeUp(text)));
      }
      await say("cust3", "Do you have kurti in medium?");
      await say("cust3", "Green one");
      const r8 = await say("cust3", "Yes i want to order 2");
      check("live wording: 'Yes i want to order 2' → drafts 2 × Green / M", /2 × Kurti \(Green \/ M\)/.test(r8), r8);
      const r9 = await say("cust3", "Yes confirm it please");
      check("then 'Yes confirm it please' → confirmed", /Order confirmed/.test(r9), r9);

      const F = (t: string, awaiting = false) => fallbackIntent(D, t, awaiting);
      const both = await F("2 kurti and 3 t-shirt chahiye");
      check("two products keep their own quantities", both?.intent === "ORDER" && JSON.stringify(both.items.map((i) => [i.product_mention, i.quantity]).sort()) === '[["Kurti",2],["T-Shirt",3]]', JSON.stringify(both));
      check("a near-miss of a name is understood (kurta → Kurti)", (await F("Kurta along with medium size"))?.items[0]?.product_mention === "Kurti");
      check("a complaint about an order never starts a new one", (await F("where is my kurti order")) === null);
      check("a product we don't sell → not guessed", (await F("do you have atta?")) === null);
      check("plain yes/no only", plainYesNo("Jee confirm kardein") === "yes" && plainYesNo("nahi") === "no" && plainYesNo("ok but make it 3") === null && plainYesNo("do it") === null);
    } finally {
      globalThis.fetch = realFetch;
      console.error = realError;
    }

    console.log(`\n${failures === 0 ? "ALL PASSED ✅" : `${failures} CHECK(S) FAILED ❌`}`);
  } finally {
    for (const rid of retailerIds) {
      await prisma.orderItem.deleteMany({ where: { order: { retailer_id: rid } } });
      await prisma.order.deleteMany({ where: { retailer_id: rid } });
      await prisma.stockLedger.deleteMany({ where: { retailer_id: rid } });
      await prisma.conversationLog.deleteMany({ where: { retailer_id: rid } });
      await prisma.messageEvent.deleteMany({ where: { retailer_id: rid } });
      await prisma.draftOrder.deleteMany({ where: { retailer_id: rid } });
      await prisma.agentSession.deleteMany({ where: { retailer_id: rid } });
      await prisma.customer.deleteMany({ where: { retailer_id: rid } });
      await prisma.notification.deleteMany({ where: { retailer_id: rid } });
      await prisma.productKeywordMapping.deleteMany({ where: { retailer_id: rid } });
      await prisma.productVectorIndex.deleteMany({ where: { retailer_id: rid } });
      // Children reference the parent (ON DELETE SET NULL), so delete children first.
      await prisma.product.deleteMany({ where: { retailer_id: rid, parent_product_id: { not: null } } });
      await prisma.product.deleteMany({ where: { retailer_id: rid } });
      await prisma.retailer.deleteMany({ where: { retailer_id: rid } });
    }
    if (userIds.length) await prisma.user.deleteMany({ where: { user_id: { in: userIds } } });
  }

  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
