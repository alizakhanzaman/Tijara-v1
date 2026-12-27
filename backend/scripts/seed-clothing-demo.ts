/**
 * Demo seed: a small clothing catalog for the SECOND store in the multi-tenant
 * messaging demo (see "Multi-tenant messaging demo" in CLAUDE.md).
 *
 * Only adds products: a SKU that already exists for the retailer is skipped, so
 * re-running is safe and nothing the retailer entered is changed or removed.
 * No orders or customers are created.
 *
 * Run from backend/ (with the ai-service up, so search keywords are generated):
 *   npx tsx scripts/seed-clothing-demo.ts <retailer-email>
 */
import { prisma } from "../src/lib/prisma.ts";
import { createProduct } from "../src/modules/product/product.service.ts";
import { createProductSchema } from "../src/modules/product/product.validators.ts";
import { generateAndStoreKeywords } from "../src/modules/product/keyword.service.ts";

const SIZES = ["S", "M", "L"];

function withVariants(
  p: { name: string; sku: string; description: string; price: number },
  colors: string[],
  stock: number[],
) {
  return {
    product_name: p.name,
    category: "Clothing",
    description: p.description,
    sku: p.sku,
    price: 0,
    stock_quantity: 0,
    low_stock_threshold: 0,
    variant_attributes: [
      { name: "Color", values: colors },
      { name: "Size", values: SIZES },
    ],
    variants: colors.flatMap((color, c) =>
      SIZES.map((size, s) => ({
        sku: `${p.sku}-${color.slice(0, 3).toUpperCase()}-${size}`,
        price: p.price,
        stock_quantity: stock[c * SIZES.length + s]!,
        low_stock_threshold: 3,
        variant_values: { Color: color, Size: size },
      })),
    ),
  };
}

function simple(name: string, sku: string, description: string, price: number, stock: number) {
  return {
    product_name: name,
    category: "Clothing",
    description,
    sku,
    price,
    stock_quantity: stock,
    low_stock_threshold: 3,
  };
}

const CATALOG = [
  withVariants(
    { name: "T-Shirt", sku: "HW-TSHIRT", description: "Soft cotton crew-neck t-shirt.", price: 1200 },
    ["Blue", "Black", "White"],
    [8, 14, 9, 12, 15, 10, 7, 11, 0], // White / L is out of stock on purpose
  ),
  withVariants(
    { name: "Kurti", sku: "HW-KURTI", description: "Printed lawn kurti for everyday wear.", price: 2200 },
    ["Maroon", "Green"],
    [6, 10, 8, 9, 12, 5],
  ),
  simple("Lawn Suit 3-Piece", "HW-LAWN3", "Unstitched 3-piece printed lawn suit.", 4500, 20),
  simple("Chiffon Dupatta", "HW-DUPATTA", "Lightweight chiffon dupatta.", 950, 25),
  simple("Black Abaya", "HW-ABAYA", "Plain black abaya, free size.", 3800, 12),
  simple("Winter Shawl", "HW-SHAWL", "Warm woollen winter shawl.", 2800, 15),
];

const email = process.argv[2];
if (!email) {
  console.error("Usage: npx tsx scripts/seed-clothing-demo.ts <retailer-email>");
  process.exit(1);
}
const retailer = await prisma.retailer.findFirst({ where: { user: { email } } });
if (!retailer) {
  console.error(`No retailer found for ${email}`);
  process.exit(1);
}

for (const item of CATALOG) {
  const exists = await prisma.product.findFirst({
    where: { retailer_id: retailer.retailer_id, sku: item.sku },
    select: { product_id: true },
  });
  if (exists) {
    console.log(`skip   ${item.product_name} (already there)`);
    continue;
  }
  await createProduct(retailer.retailer_id, createProductSchema.parse(item));
  console.log(`added  ${item.product_name}`);
}

// createProduct also generates keywords in the background; this waits for them and
// retries any that failed. Variants are skipped because only the base product is matched.
await new Promise((r) => setTimeout(r, 8000));
const missing = await prisma.product.findMany({
  where: {
    retailer_id: retailer.retailer_id,
    parent_product_id: null,
    keyword_mapping: { is: null },
  },
  select: { product_id: true, product_name: true },
});
for (const p of missing) {
  try {
    await generateAndStoreKeywords(retailer.retailer_id, p.product_id);
    console.log(`keywords ok      ${p.product_name}`);
  } catch (e) {
    console.log(`keywords FAILED  ${p.product_name}: ${(e as Error).message.slice(0, 120)}`);
  }
}
await prisma.$disconnect();
