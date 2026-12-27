import { z } from "zod";
import { MessagePlatform, OrderStatus } from "../../../generated/prisma/enums.ts";

export const orderIdParamSchema = z.object({
  id: z.string().trim().min(1, "id is required"),
});

// GET /orders: every filter is optional; without any the full list is returned.
// DRAFT means the pending drafts, which are not orders yet.
export const listOrdersQuerySchema = z.object({
  status: z.enum(["DRAFT", ...Object.values(OrderStatus)]).optional(),
  channel: z.enum(MessagePlatform).optional(),
  search: z.string().trim().max(100).optional(),
});

export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;

// POST /orders/manual (Module 4 FE-6) — log a walk-in / phone sale directly.
export const createManualOrderSchema = z.object({
  items: z
    .array(
      z.object({
        product_id: z.string().trim().min(1, "product_id is required"),
        quantity: z.number().int().positive("quantity must be a positive integer"),
      }),
    )
    .min(1, "At least one item is required"),
});

export type CreateManualOrderInput = z.infer<typeof createManualOrderSchema>;
