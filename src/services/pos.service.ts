import { prisma } from "@/lib/db";
import { calculateOrderTotals } from "@/lib/currency";
import { SubscriptionService } from "./subscription.service";
import { AuditService } from "./audit.service";

export interface CheckoutItemInput {
  productId: string;
  quantity: number;
  unitPrice: number;
  discount?: number;
}

export interface CheckoutPaymentInput {
  method: "CASH" | "CARD" | "BANK_TRANSFER" | "CREDIT" | "OTHER";
  amount: number;
  tenderedAmount?: number;
  changeAmount?: number;
  transactionRef?: string;
}

export interface ProcessSaleInput {
  businessId: string;
  branchId: string;
  cashierId: string;
  customerId?: string;
  items: CheckoutItemInput[];
  orderDiscount?: number;
  taxRatePercent?: number;
  payments: CheckoutPaymentInput[];
  notes?: string;
}

export class POSService {
  /**
   * Generates sequential, clean invoice number (e.g., INV-202609-0001)
   */
  static async generateInvoiceNumber(businessId: string): Promise<string> {
    const now = new Date();
    const yearMonth = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}`;
    const prefix = `INV-${yearMonth}-`;

    const lastSale = await prisma.sale.findFirst({
      where: {
        businessId,
        invoiceNumber: { startsWith: prefix },
      },
      orderBy: { invoiceNumber: "desc" },
      select: { invoiceNumber: true },
    });

    let seq = 1;
    if (lastSale?.invoiceNumber) {
      const parts = lastSale.invoiceNumber.split("-");
      const lastSeq = parseInt(parts[parts.length - 1], 10);
      if (!isNaN(lastSeq)) {
        seq = lastSeq + 1;
      }
    }

    return `${prefix}${String(seq).padStart(4, "0")}`;
  }

  /**
   * Executes a safe, ACID-compliant sale transaction with full credit and stock validation
   */
  static async completeSale(input: ProcessSaleInput) {
    if (!input.items || input.items.length === 0) {
      throw new Error("Cannot checkout an empty cart");
    }

    if (!input.payments || input.payments.length === 0) {
      throw new Error("Payment information is required to complete sale");
    }

    // Validate Item quantities & discounts
    for (const item of input.items) {
      if (!item.productId) {
        throw new Error("Invalid item: product ID missing");
      }
      if (typeof item.quantity !== "number" || !Number.isFinite(item.quantity) || item.quantity <= 0) {
        throw new Error("Item quantity must be greater than zero");
      }
      if (typeof item.unitPrice !== "number" || !Number.isFinite(item.unitPrice) || item.unitPrice < 0) {
        throw new Error("Item unit price cannot be negative");
      }
      if (item.discount !== undefined && (typeof item.discount !== "number" || !Number.isFinite(item.discount) || item.discount < 0)) {
        throw new Error("Item discount cannot be negative");
      }
    }

    if (input.orderDiscount !== undefined && (typeof input.orderDiscount !== "number" || !Number.isFinite(input.orderDiscount) || input.orderDiscount < 0)) {
      throw new Error("Order discount cannot be negative");
    }
    if (input.taxRatePercent !== undefined && (typeof input.taxRatePercent !== "number" || !Number.isFinite(input.taxRatePercent) || input.taxRatePercent < 0)) {
      throw new Error("Tax rate cannot be negative");
    }
    for (const p of input.payments) {
      const amt = parseFloat(p.amount as any);
      if (isNaN(amt) || !Number.isFinite(amt) || amt < 0) {
        throw new Error("Payment amount cannot be negative");
      }
    }

    // Check monthly invoice limit against the business plan
    const entitlements = await SubscriptionService.getBusinessEntitlements(input.businessId);
    if (
      entitlements.limits.maxMonthlyInvoices < 999999 &&
      entitlements.currentUsage.monthlyInvoicesCount >= entitlements.limits.maxMonthlyInvoices
    ) {
      throw new Error(
        `Monthly invoice limit reached (${entitlements.limits.maxMonthlyInvoices}). Upgrade your plan to process more sales.`
      );
    }

    // Check Credit Payment Condition:
    // If any payment method is "CREDIT", a registered customer is strictly required!
    const creditPayments = input.payments.filter((p) => p.method === "CREDIT");
    const totalCreditAmount = creditPayments.reduce((sum, p) => sum + (parseFloat(p.amount as any) || 0), 0);

    if (totalCreditAmount > 0) {
      if (!input.customerId) {
        throw new Error("A registered customer account is required to process a Credit (Khata) sale.");
      }
    }

    // Run within a Prisma transaction with retry on unique-constraint collisions
    // (e.g. two concurrent checkouts generating the same invoice number).
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await prisma.$transaction(async (tx) => {
      // 1. Verify Customer exists and belongs to this business if provided
      let customerRecord = null;
      if (input.customerId) {
        customerRecord = await tx.customer.findFirst({
          where: { id: input.customerId, businessId: input.businessId },
        });
        if (!customerRecord) {
          throw new Error("Selected customer does not exist in this business directory.");
        }
      }

      // 2. Fetch product details and check stock (deduplicate productIds in case of multiple lines for same product)
      const productIds = Array.from(new Set(input.items.map((i) => i.productId)));
      const products = await tx.product.findMany({
        where: {
          id: { in: productIds },
          businessId: input.businessId,
          isActive: true,
        },
        include: {
          inventory: {
            where: { branchId: input.branchId },
          },
        },
      });

      if (products.length !== productIds.length) {
        throw new Error("One or more items in the cart are invalid or inactive");
      }

      // Lock branch inventory rows for all cart products so concurrent checkouts
      // cannot both pass the stock check and oversell the same unit (MySQL REPEATABLE READ).
      if (productIds.length > 0) {
        await tx.$queryRawUnsafe(
          `SELECT id FROM Inventory WHERE branchId = ? AND productId IN (${productIds.map(() => "?").join(", ")}) FOR UPDATE`,
          input.branchId,
          ...productIds
        );
      }

      // Aggregate requested quantities per productId so duplicate lines cannot bypass stock limits
      const requestedQtyByProduct = new Map<string, number>();
      for (const item of input.items) {
        requestedQtyByProduct.set(item.productId, (requestedQtyByProduct.get(item.productId) || 0) + item.quantity);
      }

      // STRICT INVENTORY CHECK: Prevent selling when requested quantity exceeds available branch stock
      // Services (Haircuts, Sessions) and Made-to-Order food (Kottu, Fresh Tea) are always fulfilled on demand
      for (const [productId, totalRequestedQty] of requestedQtyByProduct.entries()) {
        const prod = products.find((p) => p.id === productId)!;
        const unitLower = (prod.unit || "pcs").toLowerCase().trim();
        const isService = unitLower === "service" || unitLower === "session" || unitLower === "treatment" || unitLower === "hour" || unitLower === "job";
        const isMadeToOrder = isService || unitLower === "portion" || unitLower === "plate" || unitLower === "cup" || unitLower === "glass";
        const availableStock = prod.inventory[0]?.quantity ?? 0;

        if (!isService && !isMadeToOrder && availableStock < totalRequestedQty) {
          throw new Error(
            `Insufficient stock for "${prod.name}". Available: ${availableStock} ${prod.unit || "pcs"}, Requested: ${totalRequestedQty} ${prod.unit || "pcs"}. Sales cannot exceed available stock.`
          );
        }
      }

      // Map products with costs
      const enrichedItems = input.items.map((item) => {
        const prod = products.find((p) => p.id === item.productId)!;
        return {
          ...item,
          productName: prod.name,
          costPrice: prod.costPrice || 0,
        };
      });

      // 3. Exact Decimal calculations
      const totals = calculateOrderTotals(
        enrichedItems.map((i) => ({
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          discount: i.discount,
          costPrice: i.costPrice,
        })),
        input.orderDiscount || 0,
        input.taxRatePercent || 0
      );

      // Validate payment totals
      const totalPaidAmount = input.payments.reduce((sum, p) => sum + (parseFloat(p.amount as any) || 0), 0);
      if (Math.abs(totalPaidAmount - totals.grandTotal) > 0.05 && totalPaidAmount < totals.grandTotal) {
        throw new Error(
          `Payment amount (Rs. ${totalPaidAmount.toFixed(2)}) does not cover the required total (Rs. ${totals.grandTotal.toFixed(2)})`
        );
      }

      // 4. Generate invoice number
      const invoiceNumber = await this.generateInvoiceNumber(input.businessId);

      // 5. Create Sale Record
      const sale = await tx.sale.create({
        data: {
          invoiceNumber,
          businessId: input.businessId,
          branchId: input.branchId,
          cashierId: input.cashierId,
          customerId: input.customerId || null,
          subtotal: totals.subtotal,
          discount: totals.totalDiscount,
          tax: totals.taxAmount,
          total: totals.grandTotal,
          totalCost: totals.totalCost,
          status: "COMPLETED",
          holdNote: input.notes,
        },
      });

      // 6. Create Sale Items & Update Branch Inventory for physical goods
      for (const item of enrichedItems) {
        const prod = products.find((p) => p.id === item.productId)!;
        const unitLower = (prod.unit || "pcs").toLowerCase().trim();
        const isService = unitLower === "service" || unitLower === "session" || unitLower === "treatment" || unitLower === "hour" || unitLower === "job";
        const isMadeToOrder = isService || unitLower === "portion" || unitLower === "plate" || unitLower === "cup" || unitLower === "glass";
        const lineTotal = item.quantity * item.unitPrice - (item.discount || 0) * item.quantity;

        await tx.saleItem.create({
          data: {
            saleId: sale.id,
            productId: item.productId,
            productName: item.productName,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            unitCost: item.costPrice,
            discount: item.discount || 0,
            total: Math.max(0, lineTotal),
          },
        });

        // Only update physical branch inventory for physical retail items, not labor services or made-to-order items
        if (!isService && !isMadeToOrder) {
          const existingInv = await tx.inventory.findUnique({
            where: {
              branchId_productId: {
                branchId: input.branchId,
                productId: item.productId,
              },
            },
          });

          const currentQty = existingInv?.quantity ?? 0;
          const newQty = Math.max(0, currentQty - item.quantity);

          if (existingInv) {
            await tx.inventory.update({
              where: { id: existingInv.id },
              data: { quantity: newQty },
            });
          } else if (currentQty > 0) {
            await tx.inventory.create({
              data: {
                branchId: input.branchId,
                productId: item.productId,
                quantity: newQty,
              },
            });
          }

          // Record stock movement
          await tx.inventoryMovement.create({
            data: {
              branchId: input.branchId,
              productId: item.productId,
              type: "SALE",
              quantity: -item.quantity,
              balanceAfter: newQty,
              referenceId: sale.id,
              notes: `POS Sale ${invoiceNumber}`,
            },
          });
        }
      }

      // 7. Create Payments records
      for (const p of input.payments) {
        await tx.payment.create({
          data: {
            saleId: sale.id,
            method: p.method,
            amount: parseFloat(p.amount as any) || 0,
            tenderedAmount: p.tenderedAmount !== undefined ? parseFloat(p.tenderedAmount as any) : null,
            changeAmount: p.changeAmount !== undefined ? parseFloat(p.changeAmount as any) : null,
            transactionRef: p.transactionRef || null,
          },
        });
      }

      // 8. Update Customer Metrics & Khata Credit Balance if customer attached
      if (input.customerId && customerRecord) {
        const creditAmount = input.payments
          .filter((p) => p.method === "CREDIT")
          .reduce((sum, p) => sum + (parseFloat(p.amount as any) || 0), 0);

        await tx.customer.update({
          where: { id: input.customerId },
          data: {
            totalSpent: { increment: totals.grandTotal },
            purchaseCount: { increment: 1 },
            ...(creditAmount > 0 ? { creditBalance: { increment: creditAmount } } : {}),
          },
        });
      }

      return {
        saleId: sale.id,
        invoiceNumber: sale.invoiceNumber,
        total: totals.grandTotal,
        subtotal: totals.subtotal,
        discount: totals.totalDiscount,
        tax: totals.taxAmount,
        createdAt: sale.createdAt,
      };
      });
    } catch (e: any) {
      lastError = e;
      if (e?.code === "P2002") continue;
      throw e;
    }
  }
  throw lastError;
}

  /**
   * Holds a pending cart for later checkout
   */
  static async holdSale(input: {
    businessId: string;
    branchId: string;
    cashierId: string;
    customerId?: string;
    items: CheckoutItemInput[];
    holdNote?: string;
  }) {
    const invoiceNumber = `HOLD-${Date.now().toString().slice(-6)}-${Math.floor(1000 + Math.random() * 9000)}`;
    const subtotal = input.items.reduce((s, i) => s + i.quantity * i.unitPrice, 0);

    const productIds = Array.from(new Set(input.items.map((i) => i.productId)));
    const products = await prisma.product.findMany({
      where: { id: { in: productIds }, businessId: input.businessId },
      select: { id: true, name: true, costPrice: true },
    });
    const productMap = new Map(products.map((p) => [p.id, p]));

    return await prisma.sale.create({
      data: {
        invoiceNumber,
        businessId: input.businessId,
        branchId: input.branchId,
        cashierId: input.cashierId,
        customerId: input.customerId || null,
        subtotal,
        total: subtotal,
        status: "HELD",
        holdNote: input.holdNote || "Held Cart",
        items: {
          create: input.items.map((i) => {
            const prod = productMap.get(i.productId);
            return {
              productId: i.productId,
              productName: prod?.name || "Held Item",
              quantity: i.quantity,
              unitPrice: i.unitPrice,
              unitCost: prod?.costPrice || 0,
              discount: i.discount || 0,
              total: Math.max(0, i.quantity * i.unitPrice - (i.discount || 0) * i.quantity),
            };
          }),
        },
      },
    });
  }

  /**
   * Processes a return/refund with automatic stock restoration and customer Khata credit balance reversal
   */
  static async processReturn(input: {
    saleId: string;
    businessId: string;
    branchId: string;
    processedById: string;
    reason: string;
    items: Array<{ productId: string; quantity: number; refundPrice: number }>;
  }) {
    return await prisma.$transaction(async (tx) => {
      const sale = await tx.sale.findUnique({
        where: { id: input.saleId },
        include: {
          items: true,
          payments: true,
          customer: true,
          returns: { include: { items: true } },
        },
      });

      if (!sale || sale.businessId !== input.businessId) {
        throw new Error("Sale record not found");
      }

      if (sale.branchId !== input.branchId) {
        throw new Error("This sale does not belong to the active branch.");
      }

      if (sale.status === "VOIDED") {
        throw new Error("This sale invoice has been voided and cannot be returned.");
      }

      if (sale.status === "HELD" || sale.status === "CANCELLED") {
        throw new Error(`Cannot process a return on a ${sale.status.toLowerCase()} order.`);
      }

      if (sale.status === "REFUNDED") {
        throw new Error("This sale invoice has already been fully refunded.");
      }

      // Validate return quantities against what was originally sold (minus already-returned)
      for (const item of input.items) {
        const saleItem = sale.items.find((i) => i.productId === item.productId);
        if (!saleItem) {
          throw new Error(`Product ${item.productId} was not part of this sale.`);
        }
        if (typeof item.refundPrice !== "number" || !Number.isFinite(item.refundPrice) || item.refundPrice < 0) {
          throw new Error("Refund price cannot be negative.");
        }
        const alreadyReturned = sale.returns
          .flatMap((r) => r.items)
          .filter((ri) => ri.productId === item.productId)
          .reduce((sum, ri) => sum + ri.quantity, 0);
        const returnable = saleItem.quantity - alreadyReturned;
        if (item.quantity <= 0) {
          throw new Error("Return quantity must be greater than zero.");
        }
        if (item.quantity > returnable) {
          throw new Error(
            `Cannot return ${item.quantity} of "${saleItem.productName}": only ${returnable} unit(s) eligible for return.`
          );
        }
      }

      const totalRefund = input.items.reduce((sum, item) => sum + item.quantity * item.refundPrice, 0);
      const returnNumber = `RET-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;

      const returnRecord = await tx.return.create({
        data: {
          saleId: sale.id,
          returnNumber,
          refundAmount: totalRefund,
          reason: input.reason,
          processedById: input.processedById,
          items: {
            create: input.items.map((i) => ({
              productId: i.productId,
              quantity: i.quantity,
              refundPrice: i.refundPrice,
            })),
          },
        },
      });

      // 1. Restore stock for each returned physical item (skip services & made-to-order)
      const returnedProducts = await tx.product.findMany({
        where: { id: { in: input.items.map((i) => i.productId) } },
        select: { id: true, unit: true },
      });
      const returnedUnitMap = new Map(returnedProducts.map((p) => [p.id, (p.unit || "pcs").toLowerCase().trim()]));

      for (const item of input.items) {
        const unitLower = returnedUnitMap.get(item.productId) || "pcs";
        const isService = unitLower === "service" || unitLower === "session" || unitLower === "treatment" || unitLower === "hour" || unitLower === "job";
        const isMadeToOrder = isService || unitLower === "portion" || unitLower === "plate" || unitLower === "cup" || unitLower === "glass";
        if (isService || isMadeToOrder) continue;

        const inv = await tx.inventory.findUnique({
          where: {
            branchId_productId: {
              branchId: input.branchId,
              productId: item.productId,
            },
          },
        });

        const currentQty = inv?.quantity ?? 0;
        const newQty = currentQty + item.quantity;

        if (inv) {
          await tx.inventory.update({
            where: { id: inv.id },
            data: { quantity: newQty },
          });
        } else {
          await tx.inventory.create({
            data: {
              branchId: input.branchId,
              productId: item.productId,
              quantity: newQty,
            },
          });
        }

        await tx.inventoryMovement.create({
          data: {
            branchId: input.branchId,
            productId: item.productId,
            type: "SALE_RETURN",
            quantity: item.quantity,
            balanceAfter: newQty,
            referenceId: returnRecord.id,
            notes: `Refund for Sale ${sale.invoiceNumber}: ${input.reason}`,
          },
        });
      }

      // 2. Adjust Customer metrics and Khata credit balance if applicable
      if (sale.customerId && sale.customer) {
        // Calculate if original sale had credit payment
        const creditPayments = sale.payments.filter((p) => p.method === "CREDIT");
        const originalCreditAmount = creditPayments.reduce((sum, p) => sum + p.amount, 0);

        // Calculate credit balance reversal (reversing up to the credit amount or refund amount)
        let creditReversal = 0;
        if (originalCreditAmount > 0) {
          creditReversal = Math.min(originalCreditAmount, totalRefund, sale.customer.creditBalance);
        }

        const newTotalSpent = Math.max(0, sale.customer.totalSpent - totalRefund);
        const newCreditBalance = Math.max(0, sale.customer.creditBalance - creditReversal);

        await tx.customer.update({
          where: { id: sale.customerId },
          data: {
            totalSpent: newTotalSpent,
            creditBalance: newCreditBalance,
          },
        });
      }

      // 3. Update sale status — full or partial refund (accounting for previous partial returns)
      const previousRefundTotal = sale.returns.reduce((sum, r) => sum + r.refundAmount, 0);
      const cumulativeRefund = previousRefundTotal + totalRefund;
      const allItemsReturned = sale.items.every((si) => {
        const prevReturned = sale.returns
          .flatMap((r) => r.items)
          .filter((ri) => ri.productId === si.productId)
          .reduce((s, ri) => s + ri.quantity, 0);
        const nowReturned = input.items
          .filter((ni) => ni.productId === si.productId)
          .reduce((s, ni) => s + ni.quantity, 0);
        return prevReturned + nowReturned >= si.quantity;
      });

      await tx.sale.update({
        where: { id: sale.id },
        data: { status: cumulativeRefund >= sale.total - 0.01 || allItemsReturned ? "REFUNDED" : "PARTIALLY_REFUNDED" },
      });

      return returnRecord;
    });
  }

  /**
   * Voids an entire mistaken sale invoice, restoring all stock and reversing customer balances
   */
  static async voidSale(input: {
    saleId: string;
    businessId: string;
    branchId: string;
    userId: string;
    reason?: string;
  }) {
    return await prisma.$transaction(async (tx) => {
      const sale = await tx.sale.findUnique({
        where: { id: input.saleId },
        include: {
          items: true,
          payments: true,
          customer: true,
        },
      });

      if (!sale || sale.businessId !== input.businessId) {
        throw new Error("Sale record not found or access denied.");
      }

      if (sale.branchId !== input.branchId) {
        throw new Error("This sale does not belong to the active branch.");
      }

      if (sale.status === "VOIDED" || sale.status === "REFUNDED" || sale.status === "PARTIALLY_REFUNDED" || sale.status === "HELD") {
        throw new Error(`This invoice cannot be voided because its status is ${sale.status.toLowerCase()}.`);
      }

      // 1. Restore stock for all sold physical items (skip services & made-to-order)
      const voidProducts = await tx.product.findMany({
        where: { id: { in: sale.items.map((i) => i.productId) } },
        select: { id: true, unit: true },
      });
      const voidUnitMap = new Map(voidProducts.map((p) => [p.id, (p.unit || "pcs").toLowerCase().trim()]));

      for (const item of sale.items) {
        const unitLower = voidUnitMap.get(item.productId) || "pcs";
        const isService = unitLower === "service" || unitLower === "session" || unitLower === "treatment" || unitLower === "hour" || unitLower === "job";
        const isMadeToOrder = isService || unitLower === "portion" || unitLower === "plate" || unitLower === "cup" || unitLower === "glass";
        if (isService || isMadeToOrder) continue;

        const inv = await tx.inventory.findUnique({
          where: {
            branchId_productId: {
              branchId: sale.branchId,
              productId: item.productId,
            },
          },
        });

        const currentQty = inv?.quantity ?? 0;
        const restoredQty = currentQty + item.quantity;

        if (inv) {
          await tx.inventory.update({
            where: { id: inv.id },
            data: { quantity: restoredQty },
          });
        } else {
          await tx.inventory.create({
            data: {
              branchId: sale.branchId,
              productId: item.productId,
              quantity: restoredQty,
            },
          });
        }

        await tx.inventoryMovement.create({
          data: {
            branchId: sale.branchId,
            productId: item.productId,
            type: "SALE_VOIDED",
            quantity: item.quantity,
            balanceAfter: restoredQty,
            referenceId: sale.id,
            notes: `Mistaken Invoice Voided (${sale.invoiceNumber}): ${input.reason || "Accidental entry removal"}`,
          },
        });
      }

      // 2. Reverse customer spend & credit balance
      if (sale.customerId && sale.customer) {
        const creditPayments = sale.payments.filter((p) => p.method === "CREDIT");
        const creditAmount = creditPayments.reduce((sum, p) => sum + p.amount, 0);

        const newTotalSpent = Math.max(0, sale.customer.totalSpent - sale.total);
        const newCreditBalance = Math.max(0, sale.customer.creditBalance - creditAmount);
        const newPurchaseCount = Math.max(0, sale.customer.purchaseCount - 1);

        await tx.customer.update({
          where: { id: sale.customerId },
          data: {
            totalSpent: newTotalSpent,
            creditBalance: newCreditBalance,
            purchaseCount: newPurchaseCount,
          },
        });
      }

      // 3. Mark sale as VOIDED
      const voidedSale = await tx.sale.update({
        where: { id: sale.id },
        data: {
          status: "VOIDED",
          holdNote: input.reason ? `VOIDED: ${input.reason}` : "VOIDED: Mistaken entry",
        },
      });

      return voidedSale;
    });
  }
}

