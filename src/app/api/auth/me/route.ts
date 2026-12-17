import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { SubscriptionService } from "@/services/subscription.service";

export async function GET() {
  const session = await getSession();

  if (!session) {
    return NextResponse.json({ authenticated: false }, { status: 401 });
  }

  let entitlements = null;
  let branches: any[] = [];
  let businessDetails: { defaultTaxRate?: number; phone?: string | null; address?: string | null } | null = null;

  if (session.businessId) {
    try {
      const [ent, br, biz] = await Promise.all([
        SubscriptionService.getBusinessEntitlements(session.businessId),
        prisma.branch.findMany({
          where: { businessId: session.businessId, isActive: true },
          select: { id: true, name: true, code: true, isDefault: true },
        }),
        prisma.business.findUnique({
          where: { id: session.businessId },
          select: { defaultTaxRate: true, phone: true, address: true },
        }),
      ]);
      entitlements = ent;
      branches = br;
      businessDetails = biz;
    } catch (e) {
      console.error("Error fetching business entitlements:", e);
    }
  }

  return NextResponse.json({
    authenticated: true,
    user: {
      userId: session.userId,
      loginId: session.loginId,
      name: session.name,
      platformRole: session.platformRole,
      businessId: session.businessId,
      branchId: session.branchId,
      businessRole: session.businessRole,
      businessName: session.businessName,
      businessType: session.businessType,
      isTemporaryPassword: session.isTemporaryPassword,
      business: session.businessId
        ? {
            id: session.businessId,
            name: session.businessName,
            businessType: session.businessType,
            defaultTaxRate: businessDetails?.defaultTaxRate ?? 0,
            phone: businessDetails?.phone ?? "",
            address: businessDetails?.address ?? "",
          }
        : null,
    },
    branches,
    entitlements,
  });
}
