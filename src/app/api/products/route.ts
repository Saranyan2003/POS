import { NextRequest, NextResponse } from "next/server";
import { TenantService } from "@/services/tenant.service";
import { prisma } from "@/lib/db";
import { SubscriptionService } from "@/services/subscription.service";
import { AuditService } from "@/services/audit.service";

export async function GET(req: NextRequest) {
  try {
    const { businessId, branchId } = await TenantService.requireTenantContext();

    const { searchParams } = new URL(req.url);
    const search = searchParams.get("search") || "";
    const categoryId = searchParams.get("categoryId") || "";
    const barcode = searchParams.get("barcode") || "";
    const rawPage = searchParams.get("page");
    const rawLimit = searchParams.get("limit");

    const isPaginated = rawPage !== null;
    const page = Math.max(1, parseInt(rawPage || "1", 10) || 1);
    const limit = Math.max(1, Math.min(100, parseInt(rawLimit || "12", 10) || 12));
    const skip = isPaginated ? (page - 1) * limit : undefined;
    const take = isPaginated ? limit : undefined;

    const whereClause: any = {
      businessId,
      isActive: true,
      ...(barcode
        ? { barcode: { equals: barcode } }
        : search
        ? {
            OR: [
              { name: { contains: search } },
              { barcode: { contains: search } },
              { sku: { contains: search } },
            ],
          }
        : {}),
      ...(categoryId ? { categoryId } : {}),
    };

    const [totalProducts, products] = await Promise.all([
      isPaginated ? prisma.product.count({ where: whereClause }) : Promise.resolve(0),
      prisma.product.findMany({
        where: whereClause,
        include: {
          category: true,
          supplier: true,
          inventory: {
            where: { branchId: branchId || undefined },
          },
        },
        orderBy: { name: "asc" },
        skip,
        take,
      }),
    ]);

    const enrichedProducts = products.map((p) => {
      const unitLower = (p.unit || "pcs").toLowerCase().trim();
      const isService = unitLower === "service" || unitLower === "session" || unitLower === "treatment" || unitLower === "hour" || unitLower === "job";
      const isMadeToOrder = isService || unitLower === "portion" || unitLower === "plate" || unitLower === "cup" || unitLower === "glass";
      const stock = p.inventory[0]?.quantity ?? 0;

      return {
        ...p,
        isService,
        isMadeToOrder,
        currentStock: stock,
        isLowStock: isService ? false : stock <= p.minStockLevel && stock > 0,
        isOutOfStock: isService ? false : stock <= 0,
      };
    });

    if (isPaginated) {
      const totalPages = Math.max(1, Math.ceil(totalProducts / limit));
      return NextResponse.json({
        success: true,
        products: enrichedProducts,
        pagination: {
          page,
          limit,
          totalProducts,
          totalPages,
          hasNextPage: page < totalPages,
          hasPrevPage: page > 1,
          nextPage: page < totalPages ? page + 1 : null,
          prevPage: page > 1 ? page - 1 : null,
        },
      });
    }

    return NextResponse.json({ success: true, products: enrichedProducts });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || "Failed to fetch products." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const { businessId, branchId, userId } = await TenantService.requireTenantContext("canManageProducts");

    // Check Plan Entitlements
    const quotaCheck = await SubscriptionService.checkCanAddProduct(businessId);
    if (!quotaCheck.allowed) {
      return NextResponse.json({ error: quotaCheck.reason }, { status: 403 });
    }

    const body = await req.json();
    const {
      name,
      sku,
      barcode,
      categoryId,
      supplierId,
      description,
      costPrice = 0,
      sellingPrice,
      discountPrice,
      minStockLevel = 5,
      unit = "pcs",
      initialStock = 0,
    } = body;

    const parsedSellingPrice = parseFloat(sellingPrice);
    const parsedCostPrice = parseFloat(costPrice) || 0;
    const parsedDiscountPrice = discountPrice ? parseFloat(discountPrice) : null;
    const parsedMinStock = minStockLevel !== undefined && minStockLevel !== "" ? parseInt(minStockLevel, 10) : 5;
    const parsedInitialStock = parseFloat(initialStock) || 0;

    if (!name || sellingPrice === undefined || isNaN(parsedSellingPrice) || parsedSellingPrice < 0) {
      return NextResponse.json({ error: "Product name and a valid non-negative selling price are required." }, { status: 400 });
    }
    if (parsedCostPrice < 0 || (parsedDiscountPrice !== null && parsedDiscountPrice < 0) || parsedInitialStock < 0) {
      return NextResponse.json({ error: "Prices and initial stock cannot be negative." }, { status: 400 });
    }

    const cleanSku = sku?.trim() || null;
    const cleanBarcode = barcode?.trim() || null;

    // Check unique barcode / SKU within business (across all records due to unique DB constraint)
    if (cleanBarcode) {
      const existingBarcode = await prisma.product.findFirst({
        where: { businessId, barcode: cleanBarcode },
      });
      if (existingBarcode) {
        return NextResponse.json({ error: "A product with this barcode already exists." }, { status: 400 });
      }
    }
    if (cleanSku) {
      const existingSku = await prisma.product.findFirst({
        where: { businessId, sku: cleanSku },
      });
      if (existingSku) {
        return NextResponse.json({ error: "A product with this SKU already exists." }, { status: 400 });
      }
    }

    const product = await prisma.$transaction(async (tx) => {
      const prod = await tx.product.create({
        data: {
          businessId,
          categoryId: categoryId || null,
          supplierId: supplierId || null,
          name: name.trim(),
          sku: cleanSku,
          barcode: cleanBarcode,
          description: description || null,
          costPrice: parsedCostPrice,
          sellingPrice: parsedSellingPrice,
          discountPrice: parsedDiscountPrice,
          minStockLevel: isNaN(parsedMinStock) ? 5 : Math.max(0, parsedMinStock),
          unit,
        },
      });

      if (branchId && parsedInitialStock > 0) {
        const branch = await tx.branch.findUnique({ where: { id: branchId } });
        if (!branch || branch.businessId !== businessId) {
          throw new Error("Selected branch does not belong to this business.");
        }
        await tx.inventory.create({
          data: {
            branchId,
            productId: prod.id,
            quantity: parsedInitialStock,
          },
        });

        await tx.inventoryMovement.create({
          data: {
            branchId,
            productId: prod.id,
            type: "PURCHASE_INWARD",
            quantity: parsedInitialStock,
            balanceAfter: parsedInitialStock,
            notes: "Initial opening stock upon product creation",
          },
        });
      }

      return prod;
    });

    await AuditService.log({
      businessId,
      userId,
      action: "PRODUCT_CREATED",
      entity: "Product",
      entityId: product.id,
      metadata: { name: product.name, sellingPrice: product.sellingPrice },
    });

    return NextResponse.json({ success: true, message: "Product created successfully!", product });
  } catch (error: any) {
    console.error("Create product error:", error);
    return NextResponse.json({ error: error.message || "Failed to create product." }, { status: 500 });
  }
}
