/**
 * P-8 — Gemini chooses among the closest products (NF-10 / FR-42). Fully OFFLINE:
 * the chooser is replaced by a fake, so no ai-service and no Gemini call.
 *   npx tsx scripts/test-module5-ai-choice.ts
 */
import { prisma } from "../src/lib/prisma.ts";
import {
  decideByChoice,
  decideByScore,
  setProductChooser,
  type SemanticSearchResult,
} from "../src/modules/agent/matching.service.ts";

let passed = 0, failed = 0;
const check = (name: string, ok: boolean) => {
  ok ? passed++ : failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}`);
};

const stamp = Date.now();
const makeRetailer = async (n: number) => {
  const u = await prisma.user.create({
    data: { email: `ai-choice-${n}-${stamp}@tijara.test`, password_hash: "x", full_name: "AI Choice Test", role: "RETAILER", retailer: { create: { account_status: "APPROVED" } } },
    include: { retailer: true },
  });
  return { user_id: u.user_id, id: u.retailer!.retailer_id };
};
const A = await makeRetailer(1), B = await makeRetailer(2);
try {
  const add = (retailer_id: string, product_name: string, is_active = true) =>
    prisma.product.create({ data: { retailer_id, product_name, category: "Grocery", description: `${product_name} description`, sku: `${product_name}-${stamp}`, price: 100, stock_quantity: 5, low_stock_threshold: 1, is_active } });
  const atta = await add(A.id, "Atta"), besan = await add(A.id, "Besan");
  const old = await add(A.id, "Old Flour", false), other = await add(B.id, "Other Shop Flour");

  const candidates = [
    { product_id: other.product_id, score: 0.9 },
    { product_id: old.product_id, score: 0.8 },
    { product_id: besan.product_id, score: 0.7 },
    { product_id: atta.product_id, score: 0.5 },
  ];
  const found: SemanticSearchResult = { top: candidates[2]!, matches: candidates, english: null, via: "original", candidates };

  let seen: string[] = [];
  const choose = (choice: number, confidence: "high" | "low") =>
    setProductChooser(async (_m, list) => { seen = list.map((c) => c.product_name); return { choice, confidence }; });
  const decide = () => decideByChoice(A.id, "roti flour", found);

  choose(2, "high");
  let d = await decide();
  check("sure choice is accepted, even over a higher score", d.status === "matched" && d.product_id === atta.product_id && d.decided_by === "ai");
  check("another shop's product and an inactive one are never offered", seen.join() === "Besan,Atta");
  choose(2, "low");
  d = await decide();
  check("unsure choice becomes 'did you mean'", d.status === "clarify" && d.product_id === atta.product_id);
  choose(0, "high");
  d = await decide();
  check("'none of these' is respected", d.status === "none" && d.product_id === null);

  const byScore = JSON.stringify(decideByScore(found));
  choose(9, "high");
  check("a number not in the list falls back to the score", JSON.stringify(await decide()) === byScore);
  setProductChooser(async () => { throw new Error("503"); });
  check("Gemini failing falls back to the score", JSON.stringify(await decide()) === byScore);
  check("score rule unchanged: 0.55 accept, 0.40 did-you-mean",
    [0.55, 0.54, 0.4, 0.39].map((score) => decideByScore({ ...found, top: { product_id: "x", score } }).status).join() === "matched,clarify,clarify,none");
  const none: SemanticSearchResult = { top: null, matches: [], english: null, via: "original", candidates: [] };
  let called = false;
  setProductChooser(async () => { called = true; return { choice: 1, confidence: "high" }; });
  check("empty catalogue: no match and no Gemini call", (await decideByChoice(A.id, "x", none)).status === "none" && !called);
} finally {
  setProductChooser(null);
  for (const r of [A, B]) {
    await prisma.product.deleteMany({ where: { retailer_id: r.id } });
    await prisma.retailer.delete({ where: { retailer_id: r.id } });
    await prisma.user.delete({ where: { user_id: r.user_id } });
  }
  await prisma.$disconnect();
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
