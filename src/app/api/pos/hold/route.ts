import { NextRequest, NextResponse } from "next/server";
import { TenantService } from "@/services/tenant.service";
import { POSService } from "@/services/pos.service";
import { prisma } from "@/lib/db";

export async function POST(req: NextRequest) {
  try {
    const { businessId, branchId, userId } = await TenantService.requireTenantContext("canAccessPOS");
    const body = await req.json();
    const { items, customerId, holdNote } = body;

    if (!items || items.length === 0) {
      return NextResponse.json({ error: "Cart is empty." }, { status: 400 });
    }

    let targetBranchId = branchId;
    if (!targetBranchId) {
      const defaultBranch = await prisma.branch.findFirst({
        where: { businessId, isDefault: true },
      });
      targetBranchId = defaultBranch?.id ?? undefined;
    }
    if (!targetBranchId) {
      return NextResponse.json({ error: "No active branch selected." }, { status: 400 });
    }

    const heldSale = await POSService.holdSale({
      businessId,
      branchId: targetBranchId!,
      cashierId: userId,
      customerId,
      items,
      holdNote,
    });

    return NextResponse.json({
      success: true,
      message: "Cart held successfully.",
      heldSale,
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || "Failed to hold sale." }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  try {
    const { businessId, branchId } = await TenantService.requireTenantContext("canAccessPOS");
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");

    if (id) {
      const sale = await prisma.sale.findFirst({
        where: {
          id,
          businessId,
          ...(branchId ? { branchId } : {}),
          status: "HELD",
        },
        include: {
          items: {
            include: {
              product: {
                include: {
                  inventory: {
                    where: branchId ? { branchId } : undefined,
                  },
                },
              },
            },
          },
          customer: true,
        },
      });

      if (!sale) {
        return NextResponse.json({ error: "Held order not found." }, { status: 404 });
      }

      return NextResponse.json({ success: true, sale });
    }

    const heldSales = await prisma.sale.findMany({
      where: {
        businessId,
        ...(branchId ? { branchId } : {}),
        status: "HELD",
      },
      include: {
        items: true,
        customer: true,
      },
      orderBy: { createdAt: "desc" },
    });

    return NextResponse.json({ success: true, heldSales });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || "Failed to fetch held sales." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { businessId, branchId } = await TenantService.requireTenantContext("canAccessPOS");
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");

    if (!id) {
      return NextResponse.json({ error: "Held sale ID is required." }, { status: 400 });
    }

    const existing = await prisma.sale.findFirst({
      where: {
        id,
        businessId,
        ...(branchId ? { branchId } : {}),
        status: "HELD",
      },
    });

    if (!existing) {
      return NextResponse.json({ error: "Held order not found." }, { status: 404 });
    }

    await prisma.sale.delete({ where: { id: existing.id } });
    return NextResponse.json({ success: true });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || "Failed to delete held sale." }, { status: 500 });
  }
}
