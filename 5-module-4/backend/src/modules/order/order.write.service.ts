import {
  DraftStatus,
  MessagePlatform,
  MessageSource,
  OrderStatus,
  SenderType,
  AgentSessionStatus,
} from "../../../generated/prisma/enums.ts";
import { prisma } from "../../lib/prisma.ts";
import { AppError } from "../../utils/AppError.ts";
import { sendReplyToCustomer } from "../agent/agent.outbound.ts";
import {
  cancelConfirmedOrder,
  createConfirmedOrderTx,
  isInsufficientStockError,
  lineTotal,
  type OrderLineInput,
  orderRef,
  sumTotal,
} from "../agent/order.service.ts";
import { getOwnedProductOr404 } from "../product/product.service.ts";
import type { CreateManualOrderInput } from "./order.validators.ts";

/**
 * Module 4 (FE-6) — manually create an Order for a walk-in / phone sale the
 * retailer logs directly, with no customer conversation behind it.
 *
 * Goes through the SAME atomic + ledgered path as Module 5 Phase D's order
 * finalization (createConfirmedOrderTx): validate stock, create the CONFIRMED
 * Order + OrderItems, and deduct each line via applyStockChangeTx (so the stock
 * ledger and low-stock notifications stay consistent) — all in one transaction.
 * origin_channel = DIRECT and customer/session/draft are null (a manual order
 * isn't tied to a messaging channel, agent session, or draft).
 *
 * Prices are snapshotted from the catalog at creation time (the retailer picks
 * products + quantities; the server owns the price so the total can't be spoofed).
 * Duplicate lines for the same product are merged. Stock is pre-validated here for
 * a clean 400; the transaction re-checks as the authoritative race guard.
 */
export async function createManualOrder(
  retailerId: string,
  input: CreateManualOrderInput,
) {
  // Merge duplicate product lines (sum their quantities).
  const merged = new Map<string, number>();
  for (const it of input.items) {
    merged.set(it.product_id, (merged.get(it.product_id) ?? 0) + it.quantity);
  }

  const lines: OrderLineInput[] = [];
  for (const [productId, quantity] of merged) {
    // getOwnedProductOr404 is is_active-filtered + tenant-scoped (404 otherwise).
    const product = await getOwnedProductOr404(retailerId, productId);
    if (product.stock_quantity < quantity) {
      throw new AppError(
        `Not enough stock for "${product.product_name}" — only ` +
          `${product.stock_quantity} in stock (requested ${quantity}).`,
        400,
      );
    }
    const unit = product.price.toString();
    lines.push({
      product_id: product.product_id,
      quantity,
      unit_price: unit,
      line_total: lineTotal(unit, quantity),
    });
  }

  const total = sumTotal(lines);

  let orderId: string;
  try {
    orderId = await prisma.$transaction((tx) =>
      createConfirmedOrderTx(tx, retailerId, {
        originChannel: MessagePlatform.DIRECT,
        total,
        items: lines,
        customerId: null,
        sessionId: null,
        draftId: null,
      }),
    );
  } catch (err) {
    // Lost a stock race between the pre-check and the transaction.
    if (isInsufficientStockError(err)) {
      throw new AppError(
        "Stock changed while creating the order — please review quantities and try again.",
        409,
      );
    }
    throw err;
  }

  return {
    order_id: orderId,
    total_amount: total,
    item_count: lines.length,
    origin_channel: MessagePlatform.DIRECT,
  };
}

/**
 * UC-31: the retailer cancels a CONFIRMED order from the app. Stock goes back through
 * the same ledgered path as a chat cancellation. The customer's cancellation window
 * doesn't apply: that limits customers, not the shop.
 */
export async function cancelOrder(retailerId: string, orderId: string) {
  const order = await prisma.order.findFirst({
    where: { order_id: orderId, retailer_id: retailerId },
    include: { customer: true },
  });
  if (!order) throw new AppError("Order not found", 404);

  const result = await cancelConfirmedOrder(retailerId, orderId);
  if (result.status !== "cancelled") {
    const { order_status } = await prisma.order.findUniqueOrThrow({
      where: { order_id: orderId },
    });
    throw new AppError(
      order_status === OrderStatus.CANCELLED
        ? "This order is already cancelled"
        : `An order with status ${order_status} can't be cancelled`,
      409,
    );
  }

  const customer_notified = order.customer
    ? await tellCustomer(retailerId, order.customer, order.session_id, result.order.ref)
    : false;
  return { order_id: orderId, status: OrderStatus.CANCELLED, customer_notified };
}

/** UC-31: the retailer cancels a draft the customer hasn't confirmed (no stock moved yet). */
export async function cancelDraft(retailerId: string, draftId: string) {
  const draft = await prisma.draftOrder.findFirst({
    where: { draft_id: draftId, retailer_id: retailerId },
    include: { customer: true },
  });
  if (!draft) throw new AppError("Draft not found", 404);

  // Conditional, so a customer confirming at the same moment can't end up with both.
  const { count } = await prisma.draftOrder.updateMany({
    where: { draft_id: draftId, draft_status: DraftStatus.PENDING },
    data: { draft_status: DraftStatus.CANCELLED },
  });
  if (count === 0) {
    throw new AppError("This draft has already been confirmed, cancelled or expired", 409);
  }
  // Same as when the customer rejects a draft: the conversation is closed.
  await prisma.agentSession.updateMany({
    where: { session_id: draft.session_id, session_status: AgentSessionStatus.ACTIVE },
    data: { session_status: AgentSessionStatus.COMPLETED },
  });

  const customer_notified = await tellCustomer(
    retailerId,
    draft.customer,
    draft.session_id,
    orderRef(draftId),
  );
  return { draft_id: draftId, status: DraftStatus.CANCELLED, customer_notified };
}

/** Best-effort message on the customer's own channel, also kept in the chat log. */
async function tellCustomer(
  retailerId: string,
  customer: { platform: MessagePlatform; platform_identifier: string },
  sessionId: string | null,
  ref: string,
): Promise<boolean> {
  const text =
    `Your order ${ref} has been cancelled by the shop. ` +
    `Please message us here if you'd like to order again.`;
  const { delivered } = await sendReplyToCustomer({
    retailerId,
    platform: customer.platform,
    recipient: customer.platform_identifier,
    text,
  });
  if (delivered && sessionId) {
    await prisma.conversationLog.create({
      data: {
        session_id: sessionId,
        retailer_id: retailerId,
        sender_type: SenderType.AGENT,
        message_content: text,
        source: MessageSource.SYSTEM,
      },
    });
  }
  return delivered;
}
