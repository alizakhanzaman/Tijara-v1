import { OrderStatus } from "../../../generated/prisma/enums.ts";
import { prisma } from "../../lib/prisma.ts";
import { normalizeText } from "../knowledge/knowledge.matching.ts";
import type { ExtractIntentResult } from "./agent.aiClient.ts";
import { dropContractions } from "./intent.fallback.ts";
import { variantFollowUp } from "./matching.service.ts";
import { type AddToOrder, orderRef } from "./order.service.ts";

/**
 * Module 5 — messages that lean on an order the customer has just confirmed:
 * "add a blue one also" (which product?) and "add it in the previous order"
 * (which order?). Rules only, no AI call.
 */

const ADD_WORDS = /\b(also|too|add|include|another|bhi|sath|saath)\b/;
const SEPARATE =
  /\b(separate|new|alag|naya|nayi|naye|different)\b(\s+\w+)?\s+(order|se)\b|\b(separate|separately)\b/;
const PLACED_ORDER =
  /\b(previous|last|earlier|old|first|confirmed|same|pichl\w+|pichhl\w+|pehl\w+|puran\w+)\s+(wal\w+\s+)?(order|wale|wali|wala)\b/;
const PUT_VERB =
  /\b(add|include|put|merge|combine|daal|dal|daalo|dalo|shamil|mila|laga|jor|jod|kardo|krdo|kardein|kar do|kar dein|kr do)\b/;
const NOT_ADDING = /\b(cancel|remove|delete|status|where|kahan|kab|when)\b/;

const plain = (text: string) => normalizeText(dropContractions(text));

/** "…also", "add …", "… bhi": the customer is adding to what they already ordered. */
export function wantsToAdd(text: string): boolean {
  return ADD_WORDS.test(plain(text));
}
/** "make it a separate order" / "alag order". */
export function wantsSeparateOrder(text: string): boolean {
  return SEPARATE.test(plain(text));
}
/** "add it in the previous order" / "pichle order mein daal do". */
export function wantsInPlacedOrder(text: string): boolean {
  const t = plain(text);
  return PLACED_ORDER.test(t) && PUT_VERB.test(t) && !NOT_ADDING.test(t);
}

export interface RecentOrder extends AddToOrder {
  product: { product_id: string; product_name: string } | null;
}

/** The customer's newest CONFIRMED order, if placed within `windowMs`. */
export async function findRecentOrder(
  retailerId: string,
  customerId: string,
  windowMs: number,
): Promise<RecentOrder | null> {
  const order = await prisma.order.findFirst({
    where: {
      retailer_id: retailerId,
      customer_id: customerId,
      order_status: OrderStatus.CONFIRMED,
      created_at: { gte: new Date(Date.now() - windowMs) },
    },
    orderBy: { created_at: "desc" },
    select: {
      order_id: true,
      draft_id: true,
      order_items: {
        select: { product: { select: { product_id: true, product_name: true } } },
      },
    },
  });
  if (!order) return null;
  return {
    order_id: order.order_id,
    ref: orderRef(order.draft_id ?? order.order_id),
    // With several products "a blue one" could mean any of them, so only a single
    // product counts as "the one just ordered".
    product: order.order_items.length === 1 ? order.order_items[0]!.product : null,
  };
}

/**
 * "a blue one also in small" → the T-shirt just discussed, in blue / small. Rewrites
 * items whose mention is only a colour/size plus "one", so the matcher looks for the
 * base product instead of a product called "one". When the AI returned no item at all
 * for such a message, adds it. Everything else is left untouched.
 */
export async function bindVariantFollowUps(
  retailerId: string,
  intent: ExtractIntentResult | null,
  remembered: { product_id: string } | null,
  rawText: string,
  whenMissing: "ORDER" | "MODIFY",
): Promise<ExtractIntentResult | null> {
  if (!remembered) return intent;
  const text = dropContractions(rawText);
  if (intent && intent.items.length > 0) {
    const single = intent.items.length === 1;
    for (const it of intent.items) {
      const terms = it.attribute_terms ?? [];
      const hit = await variantFollowUp(
        retailerId,
        remembered.product_id,
        it.product_mention,
        `${it.product_mention} ${terms.join(" ")} ${single ? text : ""}`,
        terms.length > 0,
      );
      if (hit) {
        it.product_mention = hit.parent_name;
        it.attribute_terms = hit.values;
      }
    }
    return intent;
  }
  if (!wantsToAdd(rawText)) return intent;
  if (intent && !["ORDER", "MODIFY", "OTHER"].includes(intent.intent)) return intent;
  const hit = await variantFollowUp(retailerId, remembered.product_id, "one", text, false);
  if (!hit) return intent;
  return {
    intent: whenMissing,
    items: [
      { product_mention: hit.parent_name, quantity: 1, unit: "", attribute_terms: hit.values },
    ],
  };
}
