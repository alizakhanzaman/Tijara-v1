import type { Prisma } from "../../../generated/prisma/client.ts";
import { AccountStatus } from "../../../generated/prisma/enums.ts";
import { sendAccountActivated } from "../../lib/mailer.ts";
import { prisma } from "../../lib/prisma.ts";
import { AppError } from "../../utils/AppError.ts";

const userSummarySelect = {
  user_id: true,
  email: true,
  full_name: true,
  is_active: true,
  created_at: true,
} as const;

const profileSummarySelect = {
  business_name: true,
  city: true,
  phone_number: true,
} as const;

const retailerListInclude = {
  profile: { select: profileSummarySelect },
  user: { select: userSummarySelect },
  approved_by: {
    select: { admin_id: true, user: { select: { full_name: true, email: true } } },
  },
} as const;

export async function listRetailers(accountStatus?: AccountStatus) {
  return prisma.retailer.findMany({
    where: accountStatus ? { account_status: accountStatus } : undefined,
    include: retailerListInclude,
    orderBy: { user: { created_at: "desc" } },
  });
}

export interface PlatformStats {
  retailers: {
    total: number;
    by_status: Record<AccountStatus, number>;
    // APPROVED retailers who logged in within the active window (see active_days).
    active: number;
    active_days: number;
  };
  catalog: { active_products: number; active_vendors: number };
  orders: { total: number; confirmed: number; in_active_window: number };
  ai_activity: { agent_sessions: number; messages_received: number };
  generated_at: string;
}

/**
 * Module 1 (FE-6) — platform-wide activity monitoring for the admin console.
 * Admin operates without tenant scoping (the User -> Admin split is the root of
 * the tenant model), so these are genuine cross-retailer aggregates, unlike every
 * retailer-facing metric which is scoped by retailer_id.
 *
 * "Active retailer" = an APPROVED account that has logged in within the last
 * `activeDays` days (last_login_at is stamped by the auth login flow). This is a
 * judgment call — approval alone doesn't prove a shop is still using the platform,
 * whereas a recent login does — and the window is caller-tunable so the definition
 * stays honest rather than hard-coded.
 */
export async function getPlatformStats(
  activeDays: number,
): Promise<PlatformStats> {
  const since = new Date(Date.now() - activeDays * 24 * 60 * 60 * 1000);

  const [
    byStatusRaw,
    activeRetailers,
    activeProducts,
    activeVendors,
    totalOrders,
    confirmedOrders,
    recentOrders,
    agentSessions,
    messageEvents,
  ] = await Promise.all([
    prisma.retailer.groupBy({ by: ["account_status"], _count: { _all: true } }),
    prisma.retailer.count({
      where: {
        account_status: AccountStatus.APPROVED,
        last_login_at: { gte: since },
      },
    }),
    prisma.product.count({ where: { is_active: true } }),
    prisma.vendor.count({ where: { is_active: true } }),
    prisma.order.count(),
    prisma.order.count({ where: { order_status: "CONFIRMED" } }),
    prisma.order.count({ where: { created_at: { gte: since } } }),
    prisma.agentSession.count(),
    prisma.messageEvent.count(),
  ]);

  // Seed every status at 0 so the shape is stable even when a status has no rows.
  const byStatus = Object.values(AccountStatus).reduce(
    (acc, status) => {
      acc[status] = 0;
      return acc;
    },
    {} as Record<AccountStatus, number>,
  );
  let total = 0;
  for (const row of byStatusRaw) {
    byStatus[row.account_status] = row._count._all;
    total += row._count._all;
  }

  return {
    retailers: {
      total,
      by_status: byStatus,
      active: activeRetailers,
      active_days: activeDays,
    },
    catalog: { active_products: activeProducts, active_vendors: activeVendors },
    orders: {
      total: totalOrders,
      confirmed: confirmedOrders,
      in_active_window: recentOrders,
    },
    ai_activity: {
      agent_sessions: agentSessions,
      messages_received: messageEvents,
    },
    generated_at: new Date().toISOString(),
  };
}

async function getRetailerOr404(id: string) {
  const retailer = await prisma.retailer.findUnique({
    where: { retailer_id: id },
  });
  if (!retailer) {
    throw new AppError("Retailer not found", 404);
  }
  return retailer;
}

/** Applies a transition only if the status is still `from` (two admins may act at once). */
async function changeStatus(
  id: string,
  from: AccountStatus,
  data: Prisma.RetailerUncheckedUpdateManyInput,
) {
  const { count } = await prisma.retailer.updateMany({
    where: { retailer_id: id, account_status: from },
    data,
  });
  if (count === 0) {
    throw new AppError("This retailer's status has already changed. Refresh the list.", 409);
  }
  return prisma.retailer.findUniqueOrThrow({
    where: { retailer_id: id },
    include: retailerListInclude,
  });
}

/**
 * Approves a PENDING account, records who did it (UC-08 BR-2) and emails the retailer.
 * `email_sent` is false when the message couldn't be sent; the approval still stands.
 */
export async function approveRetailer(id: string, adminUserId: string) {
  const retailer = await getRetailerOr404(id);

  if (retailer.account_status !== AccountStatus.PENDING) {
    throw new AppError(
      `Retailer cannot be approved from status ${retailer.account_status} (must be PENDING)`,
      409,
    );
  }

  const admin = await prisma.admin.findUnique({ where: { user_id: adminUserId } });

  const updated = await changeStatus(id, AccountStatus.PENDING, {
    account_status: AccountStatus.APPROVED,
    approved_at: new Date(),
    approved_by_admin_id: admin?.admin_id ?? null,
  });
  const email_sent = await sendAccountActivated(
    updated.user.email,
    updated.user.full_name,
    "approved",
  );
  return { retailer: updated, email_sent };
}

/** SUSPENDED -> APPROVED (BR-02). The original approval date and approver are kept. */
export async function reinstateRetailer(id: string) {
  const retailer = await getRetailerOr404(id);

  if (retailer.account_status !== AccountStatus.SUSPENDED) {
    throw new AppError(
      `Retailer cannot be reinstated from status ${retailer.account_status} (must be SUSPENDED)`,
      409,
    );
  }

  const updated = await changeStatus(id, AccountStatus.SUSPENDED, {
    account_status: AccountStatus.APPROVED,
  });
  const email_sent = await sendAccountActivated(
    updated.user.email,
    updated.user.full_name,
    "reinstated",
  );
  return { retailer: updated, email_sent };
}

export async function rejectRetailer(id: string) {
  const retailer = await getRetailerOr404(id);

  if (retailer.account_status !== AccountStatus.PENDING) {
    throw new AppError(
      `Retailer cannot be rejected from status ${retailer.account_status} (must be PENDING)`,
      409,
    );
  }

  return changeStatus(id, AccountStatus.PENDING, {
    account_status: AccountStatus.REJECTED,
  });
}

export async function suspendRetailer(id: string) {
  const retailer = await getRetailerOr404(id);

  if (retailer.account_status !== AccountStatus.APPROVED) {
    throw new AppError(
      `Retailer cannot be suspended from status ${retailer.account_status} (must be APPROVED)`,
      409,
    );
  }

  const updated = await changeStatus(id, AccountStatus.APPROVED, {
    account_status: AccountStatus.SUSPENDED,
  });
  // Sign them out everywhere: a "Remember me" session would otherwise outlive this.
  await prisma.authSession.updateMany({
    where: { user_id: updated.user.user_id, is_revoked: false },
    data: { is_revoked: true },
  });
  return updated;
}
