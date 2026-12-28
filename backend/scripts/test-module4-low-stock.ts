/**
 * Module 4 — GET /products?low_stock=true lists exactly the items to restock:
 * simple products and variants at or below their threshold, never variant groups.
 * Offline. Run from backend/:  npx tsx scripts/test-module4-low-stock.ts
 */
const { prisma } = await import("../src/lib/prisma.ts");
const { listProducts } = await import("../src/modules/product/product.service.ts");
const { listProductsQuerySchema } = await import("../src/modules/product/product.validators.ts");

const stamp = Date.now();
let failures = 0;
const check = (name: string, cond: boolean, detail?: unknown) => {
  console.log(`  ${cond ? "PASS" : "FAIL"}: ${name}${cond ? "" : ` -> ${JSON.stringify(detail)}`}`);
  if (!cond) failures += 1;
};
const users: string[] = [];
const shops: string[] = [];
try {
  for (const tag of ["a", "b"]) {
    const u = await prisma.user.create({
      data: {
        email: `m4low-${tag}-${stamp}@tijara.test`, password_hash: "x", full_name: tag, role: "RETAILER",
        retailer: { create: { account_status: "APPROVED" } },
      },
      include: { retailer: true },
    });
    users.push(u.user_id);
    shops.push(u.retailer!.retailer_id);
  }
  const [A, B] = shops as [string, string];
  let n = 0;
  const mk = (rid: string, name: string, stock: number, threshold: number, extra: object = {}) =>
    prisma.product.create({
      data: {
        retailer_id: rid, product_name: name, category: "general", description: name,
        sku: `LOW-${n++}-${stamp}`, price: 100, stock_quantity: stock, low_stock_threshold: threshold, ...extra,
      },
    });
  await mk(A, "Plenty", 20, 5);
  await mk(A, "Just above", 6, 5);
  await mk(A, "At threshold", 5, 5);
  await mk(A, "Sold out", 0, 5);
  await mk(A, "Removed", 0, 5, { is_active: false });
  const shirt = await mk(A, "Shirt", 0, 0, { is_variant_parent: true });
  await mk(A, "Shirt (White)", 2, 3, { parent_product_id: shirt.product_id });
  await mk(A, "Shirt (Blue)", 9, 3, { parent_product_id: shirt.product_id });
  const old = await mk(A, "Old shirt", 0, 0, { is_variant_parent: true, is_active: false });
  await mk(A, "Old shirt (Red)", 0, 3, { parent_product_id: old.product_id });
  await mk(B, "Other shop", 0, 5);

  const names = async (q: object) =>
    (await listProducts(A, listProductsQuerySchema.parse(q))).map((p) => p.product_name);
  const low = await names({ low_stock: "true" });
  check("exactly the low items, lowest stock first", low.join("|") === "Sold out|Shirt (White)|At threshold", low);
  const found = await names({ low_stock: "true", search: "shirt" });
  check("search works inside the low-stock list", found.join("|") === "Shirt (White)", found);
  const all = (await names({})).sort();
  check("normal catalogue unchanged (groups shown, variants hidden)", all.join("|") === "At threshold|Just above|Plenty|Shirt|Sold out", all);
  check("low_stock=false is the normal catalogue", (await names({ low_stock: "false" })).length === all.length);
  check("a wrong value is rejected", !listProductsQuerySchema.safeParse({ low_stock: "maybe" }).success);
  console.log(failures === 0 ? "ALL PASSED ✅" : `${failures} CHECK(S) FAILED ❌`);
} finally {
  const where = { retailer_id: { in: shops } };
  await prisma.product.deleteMany({ where: { ...where, parent_product_id: { not: null } } });
  await prisma.product.deleteMany({ where });
  await prisma.retailer.deleteMany({ where });
  await prisma.user.deleteMany({ where: { user_id: { in: users } } });
}
process.exit(failures === 0 ? 0 : 1);
