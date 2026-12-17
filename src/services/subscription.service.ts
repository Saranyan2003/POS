import { prisma } from "@/lib/db";

export interface PlanLimits {
  maxProducts: number;
  maxEmployees: number;
  maxBranches: number;
  maxMonthlyInvoices: number;
  hasAdvancedReports: boolean;
  hasBarcodePrinting: boolean;
  hasMultiBranch: boolean;
  hasWhatsAppAlerts: boolean;
}

export class SubscriptionService {
  /**
   * Retrieves the active plan limits and usage status for a business
   */
  static async getBusinessEntitlements(businessId: string): Promise<{
    status: string;
    isTrial: boolean;
    trialDaysRemaining: number;
    planName: string;
    limits: PlanLimits;
    currentUsage: {
      productsCount: number;
      employeesCount: number;
      branchesCount: number;
      monthlyInvoicesCount: number;
    };
  }> {
    const business = await prisma.business.findUnique({
      where: { id: businessId },
      include: {
        subscriptions: {
          include: {
            plan: true,
          },
          orderBy: { createdAt: "desc" },
          take: 1,
        },
        _count: {
          select: {
            products: { where: { isActive: true } },
            userBusinesses: true,
            branches: { where: { isActive: true } },
          },
        },
      },
    });

    if (!business) {
      throw new Error("Business not found");
    }

    const currentSubscription = business.subscriptions[0];
    const plan = currentSubscription?.plan;

    const safeInt = (value: number | undefined | null): number =>
      value === undefined || value === null ? 999999 : value;

    // Real plan limits from the subscribed plan (or unlimited if no plan)
    const limits: PlanLimits = {
      maxProducts: safeInt(plan?.maxProducts),
      maxEmployees: safeInt(plan?.maxEmployees),
      maxBranches: safeInt(plan?.maxBranches),
      maxMonthlyInvoices: safeInt(plan?.maxMonthlyInvoices),
      hasAdvancedReports: plan?.hasAdvancedReports ?? true,
      hasBarcodePrinting: plan?.hasBarcodePrinting ?? true,
      hasMultiBranch: plan?.hasMultiBranch ?? true,
      hasWhatsAppAlerts: plan?.hasWhatsAppAlerts ?? true,
    };

    // Calculate monthly invoices in the current calendar month
    const startOfMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const monthlyInvoicesCount = await prisma.sale.count({
      where: {
        businessId,
        createdAt: { gte: startOfMonth },
      },
    });

    let trialDaysRemaining = 0;
    const isTrial = currentSubscription?.status === "TRIAL" || business.status === "TRIAL";
    if (isTrial && currentSubscription?.trialEndDate) {
      const now = new Date();
      const end = new Date(currentSubscription.trialEndDate);
      const diffMs = end.getTime() - now.getTime();
      trialDaysRemaining = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
    }

    return {
      status: currentSubscription?.status || business.status,
      isTrial,
      trialDaysRemaining,
      planName: plan?.name || "All-in-One Unlimited",
      limits,
      currentUsage: {
        productsCount: business._count.products,
        employeesCount: business._count.userBusinesses,
        branchesCount: business._count.branches,
        monthlyInvoicesCount,
      },
    };
  }

  /**
   * Checks if adding a product is allowed under the current plan
   */
  static async checkCanAddProduct(businessId: string): Promise<{ allowed: boolean; reason?: string }> {
    const entitlements = await SubscriptionService.getBusinessEntitlements(businessId);
    if (entitlements.currentUsage.productsCount >= entitlements.limits.maxProducts) {
      return {
        allowed: false,
        reason: `Product limit reached (${entitlements.limits.maxProducts}). Upgrade your plan to add more products.`,
      };
    }
    return { allowed: true };
  }

  /**
   * Checks if adding staff is allowed under the current plan
   */
  static async checkCanAddEmployee(businessId: string): Promise<{ allowed: boolean; reason?: string }> {
    const entitlements = await SubscriptionService.getBusinessEntitlements(businessId);
    if (entitlements.currentUsage.employeesCount >= entitlements.limits.maxEmployees) {
      return {
        allowed: false,
        reason: `Employee limit reached (${entitlements.limits.maxEmployees}). Upgrade your plan to add more staff.`,
      };
    }
    return { allowed: true };
  }

  /**
   * Checks if adding a branch is allowed under the current plan
   */
  static async checkCanAddBranch(businessId: string): Promise<{ allowed: boolean; reason?: string }> {
    const entitlements = await SubscriptionService.getBusinessEntitlements(businessId);
    if (entitlements.currentUsage.branchesCount >= entitlements.limits.maxBranches) {
      return {
        allowed: false,
        reason: `Branch limit reached (${entitlements.limits.maxBranches}). Upgrade your plan to add more branches.`,
      };
    }
    if (!entitlements.limits.hasMultiBranch && entitlements.currentUsage.branchesCount >= 1) {
      return {
        allowed: false,
        reason: "Your plan does not support multiple branches.",
      };
    }
    return { allowed: true };
  }
}
