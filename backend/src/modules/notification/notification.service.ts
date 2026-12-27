import { NotificationType } from "../../../generated/prisma/enums.ts";
import { prisma } from "../../lib/prisma.ts";
import { AppError } from "../../utils/AppError.ts";
import type { ListNotificationsQuery } from "./notification.validators.ts";

const IN_APP_CHANNEL = "IN_APP";

export interface UnavailableDemandItem {
  product_id: string;
  product_name: string;
  requested: number;
  available: number;
}

/**
 * Module 4 (FE-10) — notify the retailer that a customer tried to order an item
 * the shop carries but that is out of / short on stock during automated (agent)
 * ordering. Called from the agent draft-building path for each matched-but-
 * unavailable line (unmatched "we don't stock that" lines have no product to key
 * a notification on, so they're skipped).
 *
 * De-duplicated (edge-triggered, like low-stock): a new OUT_OF_STOCK notification
 * for a product is only created when there isn't already an UNREAD one — so
 * repeated attempts while the item stays out don't spam the retailer, but a fresh
 * demand signal fires again once they've read (and presumably actioned) the last.
 * Best-effort: never throws into the caller (a notification failure must not break
 * order processing).
 */
export async function notifyUnavailableDemand(
  retailerId: string,
  items: UnavailableDemandItem[],
): Promise<void> {
  for (const item of items) {
    try {
      const existingUnread = await prisma.notification.findFirst({
        where: {
          retailer_id: retailerId,
          product_id: item.product_id,
          notification_type: NotificationType.OUT_OF_STOCK,
          is_read: false,
        },
        select: { notification_id: true },
      });
      if (existingUnread) continue;

      const message =
        item.available <= 0
          ? `Out of stock: a customer tried to order "${item.product_name}", ` +
            `but it's out of stock.`
          : `Short on stock: a customer tried to order ${item.requested} × ` +
            `"${item.product_name}", but only ${item.available} in stock.`;

      await prisma.notification.create({
        data: {
          retailer_id: retailerId,
          product_id: item.product_id,
          notification_type: NotificationType.OUT_OF_STOCK,
          message,
          delivery_channel: IN_APP_CHANNEL,
        },
      });
    } catch (err) {
      console.error(
        `[NOTIFY] failed to create OUT_OF_STOCK notification for product ${item.product_id}:`,
        err,
      );
    }
  }
}

/**
 * Module 5 (post-order cancellation) — tell the retailer a customer cancelled a
 * CONFIRMED order within the cancellation window (stock was restored). One
 * order-level notification; because the schema requires a product_id, it's keyed
 * to the order's first product (the message describes the whole order). Best-effort
 * — a notification failure must never break the cancellation itself. Skipped when
 * the order has no product to key on (e.g. every product was deleted).
 */
export async function notifyOrderCancelled(
  retailerId: string,
  params: {
    orderId: string;
    ref: string;
    total: string;
    itemCount: number;
    productId: string | null;
  },
): Promise<void> {
  if (!params.productId) return;
  try {
    await prisma.notification.create({
      data: {
        retailer_id: retailerId,
        product_id: params.productId,
        notification_type: NotificationType.ORDER,
        message:
          `Order ${params.ref} (Rs. ${params.total}, ${params.itemCount} ` +
          `item${params.itemCount === 1 ? "" : "s"}) was cancelled by the customer ` +
          `within the cancellation window. Stock has been restored.`,
        delivery_channel: IN_APP_CHANNEL,
      },
    });
  } catch (err) {
    console.error(
      `[NOTIFY] failed to create ORDER cancellation notification for order ${params.orderId}:`,
      err,
    );
  }
}

export async function listNotifications(
  retailerId: string,
  query: ListNotificationsQuery,
) {
  return prisma.notification.findMany({
    where: {
      retailer_id: retailerId,
      is_read: query.is_read,
    },
    orderBy: { created_at: "desc" },
  });
}

export async function markRead(retailerId: string, notificationId: string) {
  const notification = await prisma.notification.findFirst({
    where: { notification_id: notificationId, retailer_id: retailerId },
  });
  if (!notification) {
    throw new AppError("Notification not found", 404);
  }
  return prisma.notification.update({
    where: { notification_id: notificationId },
    data: { is_read: true },
  });
}
