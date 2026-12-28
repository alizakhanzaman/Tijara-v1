import { prisma } from "../../lib/prisma.ts";
import { normalizeText } from "../knowledge/knowledge.matching.ts";
import { effectivePrice } from "../product/pricing.ts";
import { isCatalogRequest } from "./catalog.service.ts";
import { dropContractions } from "./intent.fallback.ts";
import { matchMention, productsNamedIn, variantFollowUp, variantValuesIn } from "./matching.service.ts";

/**
 * Module 5 — "can you share a picture of the black t-shirt?". Sends the photo the
 * retailer uploaded for the product (Product.image_url); never an invented one.
 */

const PHOTO_WORDS =
  /\b(pics?|pictures?|photos?|images?|foto|tasveer\w*|tasweer\w*|tasver\w*|taswir\w*)\b|تصویر|تصاویر|فوٹو/g;
// "kurti dikhao" also asks to see it, but only counts when a product is named.
const SHOW_WORDS = /\b(show me|dikhao|dikha|dikhado|dikhayen|dikhaein|dikhain|dikhaen)\b|دکھا/g;
// Talking about a photo of theirs, or ordering: not a request to see one.
const OTHER_MEANING =
  /\b(order|buy|purchase|add|confirm|cancel|remove|i sent|i have sent|maine|meine|mene)\b/;
const FILLER = new Set(
  (
    "can could you u may i we me us my your ur the a an of for please plz pls share send give want " +
    "wanna to see look looks like how does do is are have has any more some one ones it its this that " +
    "these those them with in and or also real original actual clear full product item color colour size " +
    "mujhe mujhy muje mujhay hamein ki ka ke kay ko mein main me bhi or aur wala wali wale is us iski " +
    "uski inki yeh ye wo woh bhej bhejo bhejen bhejein bhejdo bhejdein bhejain do den dein dain dedo " +
    "kar kardo karo karen karein kr krdo chahiye chahiyay chahye hai hain ho dekhna dekhni dekhne " +
    "dekhao dikhao dikha dikhado dikhayen dikhaein dikhain dikhaen show kya sakte sakti hi hello ok okay yes no " +
    "first thanks jee ji g sir bhai کی کا کے کو میں مجھے بھیج دیں دو بھیجیں دکھا دکھائیں"
  ).split(" "),
);

const plain = (text: string) => normalizeText(dropContractions(text));

export function isPhotoRequest(text: string): boolean {
  const t = plain(text);
  if (OTHER_MEANING.test(t) || isCatalogRequest(text)) return false;
  return t.search(PHOTO_WORDS) >= 0 || t.search(SHOW_WORDS) >= 0;
}

export interface ProductPhoto {
  url: string;
  label: string; // "T-Shirt (Black)"
}
export interface PhotoAnswer {
  photos: ProductPhoto[];
  replyText: string;
  productIds: string[];
  /** The one product shown, to remember for "2 of these" / "small one". */
  shown: {
    product_id: string;
    product_name: string;
    isParent: boolean;
    detected_values: Record<string, string>;
  } | null;
}

const MAX_PHOTOS = 3;

/** Meta fetches the photo by link and WhatsApp refuses WebP and very large files, so
 *  Cloudinary is asked for a JPEG of at most 1080px. */
function sendableUrl(url: string | null): string | null {
  if (!url || !/^https:\/\//i.test(url)) return null;
  return /^https:\/\/res\.cloudinary\.com\//.test(url)
    ? url.replace("/image/upload/", "/image/upload/f_jpg,q_auto,c_limit,w_1080/")
    : url;
}

/** Photos + a one-line price/stock note for one base product. */
async function photosOf(retailerId: string, productId: string, text: string) {
  const p = await prisma.product.findFirst({
    where: { product_id: productId, retailer_id: retailerId, is_active: true },
    include: { variants: { where: { is_active: true }, orderBy: { created_at: "asc" } } },
  });
  if (!p) return null;
  type Row = Parameters<typeof effectivePrice>[0] & { stock_quantity: number };
  const describe = (label: string, rows: Row[]) => {
    const prices = rows.map((r) => effectivePrice(r));
    const low = prices.reduce((a, b) => (b.lessThan(a) ? b : a), prices[0]!);
    const from = prices.some((x) => !x.equals(low)) ? "from " : "";
    const stock = rows.some((r) => r.stock_quantity > 0) ? "in stock" : "out of stock right now";
    return `${label}: ${from}Rs. ${low}, ${stock}`;
  };

  if (!p.is_variant_parent || p.variants.length === 0) {
    const url = sendableUrl(p.image_url);
    return {
      product: p, detected: {} as Record<string, string>, missing: url ? null : p.product_name,
      photos: url ? [{ url, label: p.product_name }] : [],
      lines: p.is_variant_parent ? [] : [describe(p.product_name, [p])],
    };
  }

  // The photo shows the colour/design, not the size, so one photo per colour is
  // enough and "black, small" may use the photo saved on "black, large".
  const detected = variantValuesIn(p.variant_attributes, text);
  const looks = Object.entries(detected).filter(([axis]) => !/size/i.test(axis));
  const groups = new Map<string, typeof p.variants>();
  for (const v of p.variants) {
    const values = (v.variant_values ?? {}) as Record<string, string>;
    if (!looks.every(([axis, want]) => values[axis] === want)) continue;
    const key = Object.entries(values)
      .filter(([axis]) => !/size/i.test(axis))
      .map(([, value]) => value)
      .join(" / ");
    groups.set(key, [...(groups.get(key) ?? []), v]);
  }
  const photos: ProductPhoto[] = [];
  const lines: string[] = [];
  for (const [key, kids] of groups) {
    const label = key ? `${p.product_name} (${key})` : p.product_name;
    const url = kids.map((k) => sendableUrl(k.image_url)).find(Boolean);
    if (url) photos.push({ url, label });
    if (url || looks.length > 0) lines.push(describe(label, kids));
  }
  let missing: string | null = null;
  if (photos.length === 0) {
    if (looks.length > 0) missing = `${p.product_name} (${looks.map(([, v]) => v).join(" / ")})`;
    const general = sendableUrl(p.image_url);
    if (general) {
      photos.push({ url: general, label: p.product_name });
      if (!missing) lines.push(describe(p.product_name, p.variants));
    } else if (!missing) {
      missing = p.product_name;
    }
  }
  return { product: p, detected, missing, photos, lines };
}

/**
 * Answer a photo request, or null when it isn't really one ("show me" with no product
 * we know). `remembered` = the product being discussed, for "send its picture".
 */
export async function answerPhotoRequest(
  retailerId: string,
  rawText: string,
  remembered: { product_id: string; product_name: string } | null,
): Promise<PhotoAnswer | null> {
  const t = plain(rawText);
  const explicit = t.search(PHOTO_WORDS) >= 0;
  const text = normalizeText(t.replace(PHOTO_WORDS, " ").replace(SHOW_WORDS, " "));

  const byName = async (name: string) =>
    (
      await prisma.product.findFirst({
        where: { retailer_id: retailerId, product_name: name, is_active: true, parent_product_id: null },
        select: { product_id: true },
      })
    )?.product_id;

  let ids: string[] = [];
  for (const n of await productsNamedIn(retailerId, text)) {
    const id = await byName(n.product_name);
    if (id) ids.push(id);
  }
  if (ids.length === 0) {
    const rest = text.split(" ").filter((w) => w && !FILLER.has(w) && !/^\d+$/.test(w));
    if (remembered) {
      // Only a colour/size (or nothing) is left → they mean the product being discussed.
      const follow = await variantFollowUp(retailerId, remembered.product_id, rest.join(" "), text, false);
      const base = follow ? await byName(follow.parent_name) : null;
      if (base) ids = [base];
      else if (rest.length === 0) ids = [remembered.product_id];
    }
    if (ids.length === 0 && rest.length > 0) {
      const m = await matchMention(retailerId, rest.join(" "), 1).catch(() => null);
      if (m?.status === "needs_variant" && m.variant_context) ids = [m.variant_context.parent_product_id];
      else if (m?.status === "matched" && m.product) {
        const row = await prisma.product.findFirst({
          where: { product_id: m.product.product_id, retailer_id: retailerId },
          select: { product_id: true, parent_product_id: true },
        });
        if (row) ids = [row.parent_product_id ?? row.product_id];
      }
    }
    if (ids.length === 0) {
      if (!explicit) return null;
      return {
        photos: [], productIds: [], shown: null,
        replyText: rest.length
          ? `Sorry, I couldn't find "${rest.join(" ")}" in our shop. Which product's picture would you like?`
          : "Sure! Which product's picture would you like?",
      };
    }
  }

  // "Its picture" about one variant: show that variant's colour.
  let look = text;
  if (ids.length === 1 && remembered && ids[0] === remembered.product_id) {
    const row = await prisma.product.findFirst({
      where: { product_id: ids[0], retailer_id: retailerId },
      select: { parent_product_id: true, variant_values: true },
    });
    if (row?.parent_product_id) {
      ids = [row.parent_product_id];
      look = `${text} ${Object.values((row.variant_values ?? {}) as Record<string, string>).join(" ")}`;
    }
  }

  const found = (await Promise.all(ids.slice(0, MAX_PHOTOS).map((id) => photosOf(retailerId, id, look))))
    .filter((r) => r !== null);
  if (found.length === 0) return null;
  // Several products named → one photo each; one product → one per colour.
  const photos = found
    .flatMap((r) => (found.length > 1 ? r.photos.slice(0, 1) : r.photos))
    .slice(0, MAX_PHOTOS);
  const lines = found.flatMap((r) => (found.length > 1 ? r.lines.slice(0, 1) : r.lines));
  const missing = found.map((r) => r.missing).filter((m) => m !== null);

  const parts: string[] = [];
  if (missing.length > 0) {
    const general = photos.length > 0 && found.length === 1;
    parts.push(
      `Sorry, we don't have a picture of ${missing.join(" or ")} yet.` +
        (general ? ` Here is our general ${found[0]!.product.product_name} picture.` : ""),
    );
  } else {
    parts.push(photos.length > 1 ? "Here are the pictures:" : "Here is the picture:");
  }
  if (lines.length > 0) parts.push(lines.map((l) => `• ${l}`).join("\n"));

  const only = found.length === 1 ? found[0]! : null;
  return {
    photos,
    replyText: parts.join("\n"),
    productIds: found.map((r) => r.product.product_id),
    shown: only && {
      product_id: only.product.product_id,
      product_name: only.product.product_name,
      isParent: only.product.is_variant_parent,
      detected_values: only.detected,
    },
  };
}
