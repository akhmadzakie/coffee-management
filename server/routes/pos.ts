import type express from "express";
import crypto from "crypto";
import { eq, ne, desc, and, or, gte, lte, inArray } from "drizzle-orm";
import { db } from "../../src/db/db.ts";
import * as schema from "../../src/db/schema.ts";
import {
  getLocalDateString,
  getLocalDayUtcBounds,
  isTimestampOnLocalDate,
  DEFAULT_STORE_TIMEZONE,
} from "../../src/utils/dateUtils.ts";
import {
  resolveOrderItemIngredients,
  calculateTodayOrderSummary,
  resolvePaymentAccountId,
} from "../../src/utils/posDomainLogic.ts";
import {
  resolveCappedRefundAmount,
  validatePosOrderPayload,
  validateEvenlySplitAmount,
  validateApprovalRequestInput,
  getLocalPeriodFromTimestamp,
} from "../../src/utils/syncSanitizers.ts";
import { sanitizePaymentAccountMapping } from "../../src/utils/paymentRouting.ts";
import { initialSettings } from "../seeds.ts";
import { parseJsonObjectSafe } from "../sanitizers.ts";
import type { ServerContext } from "../context.ts";

export function registerPosRoutes(app: express.Express, ctx: ServerContext) {
  const {
    isDbConnected,
    offlineState,
    bumpDataVersion,
    pinVerifyLimiter,
    resolveAuthUser,
    requireAuth,
    verifyPosPin,
    getActiveClosedPeriodSet,
  } = ctx;

  // ─── POS & Kasir Tablet API ────────────────────────────────────────────────

  // Helper routing akun kas berdasarkan metode pembayaran (CASH -> Laci Kasir, QRIS/DEBIT/CREDIT -> Rekening Bank/E-Wallet)
  const resolveOfflinePaymentAccount = (
    paymentMethod: string,
    requestedAccountId?: string | null,
    shiftId?: string | null
  ): string => {
    offlineState.cash_accounts = offlineState.cash_accounts || [];
    const shift = shiftId ? (offlineState.shifts || []).find((s: any) => s.id === shiftId) : null;
    const rawOffSt = Array.isArray(offlineState?.settings)
      ? offlineState.settings[0]
      : offlineState?.settings;
    const rawOffDiv = parseJsonObjectSafe(rawOffSt?.divisionKpiBonusTarget);
    const offPaymentMapping = sanitizePaymentAccountMapping(
      rawOffDiv.__paymentAccountMapping || rawOffSt?.paymentAccountMapping
    );
    const resolved = resolvePaymentAccountId(
      paymentMethod,
      requestedAccountId,
      offlineState.cash_accounts,
      shift?.cashAccountId,
      offPaymentMapping
    );
    if (resolved) return resolved;

    const method = String(paymentMethod || "CASH").toUpperCase();
    if (method === "CASH") {
      if (!offlineState.cash_accounts.some((a: any) => a.type === "CASH")) {
        offlineState.cash_accounts.push({
          id: "cash-drawer-main",
          name: "Laci Kasir Utama",
          type: "CASH",
          isDefault: true,
        });
      }
      return offlineState.cash_accounts.find((a: any) => a.type === "CASH")?.id || "cash-drawer-main";
    } else {
      if (!offlineState.cash_accounts.some((a: any) => a.type === "BANK" || a.type === "E_WALLET")) {
        offlineState.cash_accounts.push({
          id: "bank-bca-main",
          name: "Rekening Bank / QRIS Utama",
          type: "BANK",
          isDefault: false,
        });
      }
      return (
        offlineState.cash_accounts.find((a: any) => a.type === "BANK" || a.type === "E_WALLET")?.id ||
        "bank-bca-main"
      );
    }
  };

  const resolveDbPaymentAccount = async (
    tx: any,
    paymentMethod: string,
    requestedAccountId?: string | null,
    shiftId?: string | null
  ): Promise<string> => {
    const accounts = await tx.select().from(schema.cashAccounts);
    let shiftCashAccId: string | null = null;
    if (shiftId) {
      const shRows = await tx.select().from(schema.shifts).where(eq(schema.shifts.id, shiftId)).limit(1);
      shiftCashAccId = shRows[0]?.cashAccountId || null;
    }
    const stRows = await tx.select().from(schema.settings).limit(1);
    const rawDbDiv = parseJsonObjectSafe(stRows[0]?.divisionKpiBonusTarget);
    const dbPaymentMapping = sanitizePaymentAccountMapping(rawDbDiv.__paymentAccountMapping);
    const resolved = resolvePaymentAccountId(
      paymentMethod,
      requestedAccountId,
      accounts,
      shiftCashAccId,
      dbPaymentMapping
    );
    if (resolved) return resolved;

    const method = String(paymentMethod || "CASH").toUpperCase();
    if (method === "CASH") {
      const fallbackId = "cash-drawer-main";
      if (!accounts.some((a: any) => a.id === fallbackId)) {
        await tx.insert(schema.cashAccounts).values({
          id: fallbackId,
          name: "Laci Kasir Utama",
          type: "CASH",
          isDefault: true,
        });
      }
      return fallbackId;
    } else {
      const fallbackBankId = "bank-bca-main";
      if (!accounts.some((a: any) => a.id === fallbackBankId)) {
        await tx.insert(schema.cashAccounts).values({
          id: fallbackBankId,
          name: "Rekening Bank / QRIS Utama",
          type: "BANK",
          isDefault: false,
        });
      }
      return fallbackBankId;
    }
  };

  // Helper pemotongan/pengembalian stok yang mendukung resep spesifik Varian (Hot/Iced/1L), Modifier (Extra Shot), & Substitusi Susu Oat/Soy
  const applyOfflineOrderStock = (
    items: any[],
    mode: "USAGE" | "RETURN" | "WASTE",
    notePrefix: string,
    actorName: string,
    orderId: string,
    nowIso: string
  ) => {
    offlineState.stock_movements = offlineState.stock_movements || [];
    offlineState.ingredients = offlineState.ingredients || [];
    const allRecipes = offlineState.recipes || [];
    const allProducts = offlineState.products || [];
    const allIngredients = offlineState.ingredients || [];

    for (const item of items) {
      const resolvedIngs = resolveOrderItemIngredients(item, allRecipes, allProducts, allIngredients);
      const variantLabel = item.variantName ? ` (${item.variantName})` : "";
      for (const rIng of resolvedIngs) {
        if (rIng.totalQuantity <= 0) continue;
        if (mode === "USAGE") {
          offlineState.stock_movements.push({
            id: crypto.randomUUID(),
            ingredientId: rIng.ingredientId,
            type: "USAGE",
            quantity: rIng.totalQuantity,
            date: nowIso,
            note: `${notePrefix} - ${item.menuName}${variantLabel} x${item.quantity || 1}`,
            createdBy: actorName,
            referenceId: orderId,
          });
          const ing = allIngredients.find((i: any) => i.id === rIng.ingredientId);
          if (ing) {
            ing.currentStock = Number(((Number(ing.currentStock) || 0) - rIng.totalQuantity).toFixed(4));
          }
        } else if (mode === "RETURN") {
          offlineState.stock_movements.push({
            id: crypto.randomUUID(),
            ingredientId: rIng.ingredientId,
            type: "RETURN",
            quantity: rIng.totalQuantity,
            date: nowIso,
            note: `${notePrefix} - ${item.menuName}${variantLabel} x${item.quantity || 1}`,
            createdBy: actorName,
            referenceId: orderId,
          });
          const ing = allIngredients.find((i: any) => i.id === rIng.ingredientId);
          if (ing) {
            ing.currentStock = Number(((Number(ing.currentStock) || 0) + rIng.totalQuantity).toFixed(4));
          }
        } else if (mode === "WASTE") {
          offlineState.stock_movements.push({
            id: crypto.randomUUID(),
            ingredientId: rIng.ingredientId,
            type: "WASTE",
            quantity: -rIng.totalQuantity,
            date: nowIso,
            note: `${notePrefix} - ${item.menuName}${variantLabel} x${item.quantity || 1}`,
            createdBy: actorName,
            referenceId: orderId,
          });
        }
      }
    }
  };

  const applyDbOrderStock = async (
    tx: any,
    items: any[],
    mode: "USAGE" | "RETURN" | "WASTE",
    notePrefix: string,
    actorName: string,
    orderId: string,
    nowIso: string
  ) => {
    if (!items || items.length === 0) return;
    const [allRecipes, allProducts, allIngredients] = await Promise.all([
      tx.select().from(schema.recipes),
      tx.select().from(schema.products),
      tx.select().from(schema.ingredients),
    ]);
    const ingStockMap = new Map<string, number>();
    for (const ing of allIngredients) {
      ingStockMap.set(String(ing.id), Number(ing.currentStock) || 0);
    }

    for (const item of items) {
      const resolvedIngs = resolveOrderItemIngredients(item, allRecipes, allProducts, allIngredients);
      const variantLabel = item.variantName ? ` (${item.variantName})` : "";
      for (const rIng of resolvedIngs) {
        if (rIng.totalQuantity <= 0) continue;
        if (mode === "USAGE") {
          await tx.insert(schema.stockMovements).values({
            id: crypto.randomUUID(),
            ingredientId: rIng.ingredientId,
            type: "USAGE",
            quantity: rIng.totalQuantity,
            date: nowIso,
            note: `${notePrefix} - ${item.menuName}${variantLabel} x${item.quantity || 1}`,
            createdBy: actorName,
            referenceId: orderId,
          });
          if (ingStockMap.has(rIng.ingredientId)) {
            const nextStock = Number(((ingStockMap.get(rIng.ingredientId) || 0) - rIng.totalQuantity).toFixed(4));
            ingStockMap.set(rIng.ingredientId, nextStock);
            await tx
              .update(schema.ingredients)
              .set({ currentStock: nextStock })
              .where(eq(schema.ingredients.id, rIng.ingredientId));
          }
        } else if (mode === "RETURN") {
          await tx.insert(schema.stockMovements).values({
            id: crypto.randomUUID(),
            ingredientId: rIng.ingredientId,
            type: "RETURN",
            quantity: rIng.totalQuantity,
            date: nowIso,
            note: `${notePrefix} - ${item.menuName}${variantLabel} x${item.quantity || 1}`,
            createdBy: actorName,
            referenceId: orderId,
          });
          if (ingStockMap.has(rIng.ingredientId)) {
            const nextStock = Number(((ingStockMap.get(rIng.ingredientId) || 0) + rIng.totalQuantity).toFixed(4));
            ingStockMap.set(rIng.ingredientId, nextStock);
            await tx
              .update(schema.ingredients)
              .set({ currentStock: nextStock })
              .where(eq(schema.ingredients.id, rIng.ingredientId));
          }
        } else if (mode === "WASTE") {
          await tx.insert(schema.stockMovements).values({
            id: crypto.randomUUID(),
            ingredientId: rIng.ingredientId,
            type: "WASTE",
            quantity: -rIng.totalQuantity,
            date: nowIso,
            note: `${notePrefix} - ${item.menuName}${variantLabel} x${item.quantity || 1}`,
            createdBy: actorName,
            referenceId: orderId,
          });
        }
      }
    }
  };

  // 1. Get POS Menu & Live Stock Availability
  app.get("/api/pos/menu", async (req, res) => {
    try {
      if (!(await requireAuth(req, res))) return;
      let allRecipes: any[] = [];
      let allIngredients: any[] = [];
      let allProducts: any[] = [];
      let settings: any = null;

      if (isDbConnected) {
        try {
          allRecipes = await db.select().from(schema.recipes);
          allIngredients = await db.select().from(schema.ingredients);
          allProducts = await db.select().from(schema.products);
          settings = (await db.select().from(schema.settings).limit(1))[0];
        } catch (dbErr) {
          console.warn("DB query failed in /api/pos/menu, using fallback state");
        }
      }

      if (allRecipes.length === 0 && offlineState) {
        allRecipes = offlineState.recipes || [];
        allIngredients = offlineState.ingredients || [];
        allProducts = offlineState.products || [];
        settings = (offlineState.settings && offlineState.settings.length > 0 ? (Array.isArray(offlineState.settings) ? offlineState.settings[0] : offlineState.settings) : initialSettings);
      }

      const ingredientMap = new Map(allIngredients.map((ing) => [ing.id, ing]));
      const productMap = new Map<string, { price?: number; variants: any[]; modifierGroups: any[]; category?: string; division?: string }>();

      for (const p of allProducts) {
        if (p.isActive === false) continue;
        let vars: any[] = [];
        let modGroups: any[] = [];
        try {
          vars = typeof p.variants === "string" ? JSON.parse(p.variants) : (Array.isArray(p.variants) ? p.variants : []);
        } catch {
          vars = [];
        }
        try {
          modGroups = typeof p.modifierGroups === "string" ? JSON.parse(p.modifierGroups) : (Array.isArray(p.modifierGroups) ? p.modifierGroups : []);
        } catch {
          modGroups = [];
        }
        const defaultPrice = vars.length > 0 && vars[0].price ? Number(vars[0].price) : undefined;
        productMap.set(String(p.name || "").toLowerCase().trim(), {
          price: defaultPrice,
          variants: vars.filter((v: any) => v.isAvailable !== false),
          modifierGroups: modGroups,
          category: p.category,
          division: p.division,
        });
      }

      const menuList = allRecipes.map((r) => {
        let recipeItems: { ingredientId: string; quantity: number }[] = [];
        try {
          recipeItems = typeof r.ingredients === "string" ? JSON.parse(r.ingredients) : r.ingredients;
        } catch {
          recipeItems = [];
        }

        let maxPortions = 9999;
        let hppCost = 0;

        for (const item of recipeItems) {
          const ing = ingredientMap.get(item.ingredientId);
          if (ing) {
            hppCost += (ing.costPerUnit || 0) * item.quantity;
            if (item.quantity > 0) {
              const possible = Math.floor((ing.currentStock || 0) / item.quantity);
              if (possible < maxPortions) {
                maxPortions = Math.max(0, possible);
              }
            }
          }
        }

        if (recipeItems.length === 0) {
          maxPortions = 999;
        }

        const lowerName = r.menuName.toLowerCase();
        let guessedCategory = "COFFEE";
        let defaultStation = "BAR";

        if (lowerName.includes("croissant") || lowerName.includes("pastry") || lowerName.includes("bread") || lowerName.includes("roti") || lowerName.includes("cake")) {
          guessedCategory = "BAKERY";
          defaultStation = "BAKERY";
        } else if (lowerName.includes("rice") || lowerName.includes("nasi") || lowerName.includes("pasta") || lowerName.includes("spaghetti") || lowerName.includes("burger") || lowerName.includes("fries") || lowerName.includes("snack")) {
          guessedCategory = "FOOD";
          defaultStation = "KITCHEN";
        } else if (lowerName.includes("tea") || lowerName.includes("juice") || lowerName.includes("matcha") || lowerName.includes("chocolate") || lowerName.includes("mocktail") || lowerName.includes("soda")) {
          guessedCategory = "NON-COFFEE";
          defaultStation = "BAR";
        }

        const matchedProduct = productMap.get(lowerName.trim());

        return {
          id: r.id,
          name: r.menuName,
          category: matchedProduct?.category || guessedCategory,
          defaultStation: matchedProduct?.division === "BAKER" ? "BAKERY" : (matchedProduct?.division || defaultStation),
          recipe: recipeItems,
          estimatedHpp: Math.round(hppCost),
          maxPortions,
          isAvailable: maxPortions > 0,
          price: matchedProduct?.price || undefined,
          variants: matchedProduct?.variants || [],
          modifierGroups: matchedProduct?.modifierGroups || [],
        };
      });

      res.json({
        menu: menuList,
        tax: {
          enabled: settings?.taxEnabled ?? false,
          rate: settings?.taxRate ?? 10,
          mode: settings?.taxMode ?? "EXCLUSIVE",
        },
        maxCashierDiscount: settings?.maxCashierDiscount ?? 10,
      });
    } catch (e: any) {
      console.error("POS menu fetch error:", e);
      res.status(500).json({ error: e?.message || "Failed to fetch POS menu" });
    }
  });

  // 2. Create Order (Open Bill or Paid Pay-First)
  app.post("/api/pos/orders", async (req, res) => {
    try {
      if (!(await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "KASIR", "LEADER"]))) return;
      const {
        idempotencyKey,
        orderType = "DINE_IN",
        tableNumber,
        customerName,
        items = [],
        subtotal = 0,
        discountPercent = 0,
        discountAmount = 0,
        discountReason,
        taxPercent = 0,
        taxAmount = 0,
        taxMode = "EXCLUSIVE",
        totalAmount = 0,
        notes,
        cashierId,
        cashierName,
        shiftId,
        status = "OPEN",
        payment,
        appliedPromotionId,
        appliedPromotionName,
      } = req.body;

      const orderValidation = validatePosOrderPayload({
        items,
        status,
        subtotal,
        discountAmount,
        taxAmount,
        totalAmount,
      });
      if ("error" in orderValidation) {
        return res.status(400).json({ error: orderValidation.error });
      }

      // Idempotency check: prevent duplicate orders
      if (idempotencyKey) {
        if (isDbConnected) {
          try {
            const existing = await db
              .select()
              .from(schema.orders)
              .where(eq(schema.orders.idempotencyKey, idempotencyKey))
              .limit(1);
            if (existing.length > 0) {
              const existingItems = await db
                .select()
                .from(schema.orderItems)
                .where(eq(schema.orderItems.orderId, existing[0].id));
              const existingPayments = await db
                .select()
                .from(schema.payments)
                .where(eq(schema.payments.orderId, existing[0].id));
              return res.json({
                order: existing[0],
                items: existingItems,
                payments: existingPayments,
                isDuplicate: true,
              });
            }
          } catch { }
        } else if (offlineState) {
          const existing = (offlineState.orders || []).find((o: any) => o.idempotencyKey === idempotencyKey);
          if (existing) {
            const existingItems = (offlineState.order_items || []).filter((it: any) => it.orderId === existing.id);
            const existingPayments = (offlineState.payments || []).filter((p: any) => p.orderId === existing.id);
            return res.json({
              order: existing,
              items: existingItems,
              payments: existingPayments,
              isDuplicate: true,
            });
          }
        }
      }

      // Generate receipt number: ORD-YYYYMMDD-XXXX (menggunakan tanggal lokal WITA toko, bukan UTC)
      const dateStr = getLocalDateString().replace(/-/g, "");
      const randomSuffix = Math.floor(1000 + Math.random() * 9000);
      const receiptNo = `ORD-${dateStr}-${randomSuffix}`;
      const orderId = crypto.randomUUID();
      const nowIso = new Date().toISOString();

      if (!isDbConnected && offlineState) {
        offlineState.orders = offlineState.orders || [];
        offlineState.order_items = offlineState.order_items || [];
        offlineState.payments = offlineState.payments || [];
        offlineState.cash_transactions = offlineState.cash_transactions || [];
        offlineState.sales_transactions = offlineState.sales_transactions || [];
        offlineState.stock_movements = offlineState.stock_movements || [];

        const newOrder = {
          id: orderId,
          receiptNo,
          shiftId: shiftId || null,
          outletId: "OUTLET-MAIN",
          orderType,
          tableNumber: tableNumber || null,
          customerName: customerName || null,
          status,
          kitchenStatus: "QUEUED",
          subtotal: Math.round(Number(subtotal) || 0),
          discountPercent: Number(discountPercent) || 0,
          discountAmount: Math.round(Number(discountAmount) || 0),
          discountReason: discountReason || null,
          taxPercent: Number(taxPercent) || 0,
          taxAmount: Math.round(Number(taxAmount) || 0),
          taxMode: taxMode || "EXCLUSIVE",
          totalAmount: Math.round(Number(totalAmount) || 0),
          notes: notes || null,
          idempotencyKey: idempotencyKey || null,
          cashierId: cashierId || null,
          cashierName: cashierName || null,
          createdAt: nowIso,
          updatedAt: nowIso,
          paidAt: status === "PAID" ? nowIso : null,
          appliedPromotionId: appliedPromotionId || null,
          appliedPromotionName: appliedPromotionName || null,
        };
        offlineState.orders.push(newOrder);

        const insertedItems = [];
        for (const item of items) {
          const newItem = {
            id: crypto.randomUUID(),
            orderId,
            menuName: item.menuName,
            recipeId: item.recipeId || null,
            variantName: item.variantName || null,
            quantity: Number(item.quantity) || 1,
            unitPrice: Math.round(Number(item.unitPrice) || 0),
            subtotal: Math.round(Number(item.subtotal) || 0),
            modifiers: item.modifiers || [],
            notes: item.notes || null,
            printDestination: item.printDestination || "BAR",
            isPrinted: false,
            itemStatus: "QUEUED",
            createdAt: nowIso,
          };
          offlineState.order_items.push(newItem);
          insertedItems.push(newItem);
        }

        const insertedPayments = [];
        if (status === "PAID" && payment) {
          const payMethod = payment.paymentMethod || "CASH";
          const targetAccId = resolveOfflinePaymentAccount(payMethod, payment.cashAccountId, shiftId);
          const newPayment = {
            id: crypto.randomUUID(),
            orderId,
            shiftId: shiftId || null,
            paymentMethod: payMethod,
            amount: Math.round(Number(payment.amount) || Number(totalAmount) || 0),
            cashReceived: payment.cashReceived != null ? Math.round(Number(payment.cashReceived)) : null,
            changeAmount: payment.changeAmount != null ? Math.round(Number(payment.changeAmount)) : null,
            referenceNo: payment.referenceNo || null,
            cashAccountId: targetAccId,
            createdAt: nowIso,
          };
          offlineState.payments.push(newPayment);
          insertedPayments.push(newPayment);

          if (targetAccId) {
            offlineState.cash_transactions.push({
              id: crypto.randomUUID(),
              accountId: targetAccId,
              type: "CASH_IN",
              date: nowIso,
              amount: Math.round(Number(totalAmount) || 0),
              description: `Penjualan POS #${receiptNo} (${payMethod})`,
              category: "PENDAPATAN",
              referenceId: orderId,
            });
          }

          const rawOffSt = Array.isArray(offlineState.settings) ? offlineState.settings[0] : offlineState.settings;
          const shouldAutoDeduct = rawOffSt?.autoDeductStockOnSale === true;
          for (const item of items) {
            offlineState.sales_transactions.push({
              id: crypto.randomUUID(),
              date: nowIso,
              menuName: item.menuName,
              quantitySold: Number(item.quantity) || 1,
              totalPrice: Math.round(Number(item.subtotal) || 0),
              importLogId: `POS-${receiptNo}`,
              paymentMethod: payMethod,
              orderId,
            });
          }

          if (shouldAutoDeduct) {
            applyOfflineOrderStock(items, "USAGE", `POS Order #${receiptNo}`, cashierName || "Kasir", orderId, nowIso);
          }
        }

        bumpDataVersion();
        return res.status(201).json({
          order: newOrder,
          items: insertedItems,
          payments: insertedPayments,
        });
      }

      await db.transaction(async (tx) => {
        // Insert order
        await tx.insert(schema.orders).values({
          id: orderId,
          receiptNo,
          shiftId: shiftId || null,
          outletId: "OUTLET-MAIN",
          orderType,
          tableNumber: tableNumber || null,
          customerName: customerName || null,
          status,
          subtotal: Math.round(Number(subtotal) || 0),
          discountPercent: Number(discountPercent) || 0,
          discountAmount: Math.round(Number(discountAmount) || 0),
          discountReason: discountReason || null,
          taxPercent: Number(taxPercent) || 0,
          taxAmount: Math.round(Number(taxAmount) || 0),
          taxMode: taxMode || "EXCLUSIVE",
          totalAmount: Math.round(Number(totalAmount) || 0),
          notes: notes || null,
          idempotencyKey: idempotencyKey || null,
          cashierId: cashierId || null,
          cashierName: cashierName || null,
          createdAt: nowIso,
          updatedAt: nowIso,
          paidAt: status === "PAID" ? nowIso : null,
          appliedPromotionId: appliedPromotionId || null,
          appliedPromotionName: appliedPromotionName || null,
        });

        // Insert items
        for (const item of items) {
          await tx.insert(schema.orderItems).values({
            id: crypto.randomUUID(),
            orderId,
            menuName: item.menuName,
            recipeId: item.recipeId || null,
            variantName: item.variantName || null,
            quantity: Number(item.quantity) || 1,
            unitPrice: Math.round(Number(item.unitPrice) || 0),
            subtotal: Math.round(Number(item.subtotal) || 0),
            modifiers: item.modifiers || [],
            notes: item.notes || null,
            printDestination: item.printDestination || "BAR",
            isPrinted: false,
            createdAt: nowIso,
          });
        }

        // If PAID immediately (Pay-first): process payment, stock, cash in, sales transaction
        if (status === "PAID" && payment) {
          const payMethod = payment.paymentMethod || "CASH";
          const targetAccId = await resolveDbPaymentAccount(tx, payMethod, payment.cashAccountId, shiftId);
          const paymentId = crypto.randomUUID();
          await tx.insert(schema.payments).values({
            id: paymentId,
            orderId,
            shiftId: shiftId || null,
            paymentMethod: payMethod,
            amount: Math.round(Number(payment.amount) || Number(totalAmount) || 0),
            cashReceived: payment.cashReceived != null ? Math.round(Number(payment.cashReceived)) : null,
            changeAmount: payment.changeAmount != null ? Math.round(Number(payment.changeAmount)) : null,
            referenceNo: payment.referenceNo || null,
            cashAccountId: targetAccId,
            createdAt: nowIso,
          });

          if (targetAccId) {
            await tx.insert(schema.cashTransactions).values({
              id: crypto.randomUUID(),
              accountId: targetAccId,
              type: "CASH_IN",
              date: nowIso,
              amount: Math.round(Number(totalAmount) || 0),
              description: `Penjualan POS #${receiptNo} (${payMethod})`,
              category: "PENDAPATAN",
              referenceId: orderId,
            });
          }

          const currentSettings = await tx.select().from(schema.settings).limit(1);
          const shouldAutoDeduct = currentSettings[0]?.autoDeductStockOnSale === true;

          for (const item of items) {
            await tx.insert(schema.salesTransactions).values({
              id: crypto.randomUUID(),
              date: nowIso,
              menuName: item.menuName,
              quantitySold: Number(item.quantity) || 1,
              totalPrice: Math.round(Number(item.subtotal) || 0),
              importLogId: `POS-${receiptNo}`,
              paymentMethod: payMethod,
              orderId,
            });
          }

          if (shouldAutoDeduct) {
            await applyDbOrderStock(tx, items, "USAGE", `POS Order #${receiptNo}`, cashierName || "Kasir", orderId, nowIso);
          }
        }
      });

      bumpDataVersion();

      const createdOrder = (
        await db.select().from(schema.orders).where(eq(schema.orders.id, orderId)).limit(1)
      )[0];
      const createdItems = await db
        .select()
        .from(schema.orderItems)
        .where(eq(schema.orderItems.orderId, orderId));
      const createdPayments = await db
        .select()
        .from(schema.payments)
        .where(eq(schema.payments.orderId, orderId));

      res.status(201).json({
        order: createdOrder,
        items: createdItems,
        payments: createdPayments,
      });
    } catch (e: any) {
      console.error("Create order error:", e);
      res.status(500).json({ error: e?.message || "Failed to create order" });
    }
  });

  // 3. Settle / Pay Open Bill
  app.post("/api/pos/orders/:id/pay", async (req, res) => {
    try {
      if (!(await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "KASIR", "LEADER"]))) return;
      const orderId = req.params.id;
      const {
        paymentMethod = "CASH",
        amount,
        cashReceived,
        changeAmount,
        referenceNo,
        cashAccountId,
        shiftId,
        cashierName,
      } = req.body;

      const nowIso = new Date().toISOString();

      if (!isDbConnected && offlineState) {
        offlineState.orders = offlineState.orders || [];
        offlineState.payments = offlineState.payments || [];
        offlineState.cash_transactions = offlineState.cash_transactions || [];
        offlineState.sales_transactions = offlineState.sales_transactions || [];
        offlineState.stock_movements = offlineState.stock_movements || [];

        const currentOrder = offlineState.orders.find((o: any) => o.id === orderId);
        if (!currentOrder) {
          return res.status(404).json({ error: "Order tidak ditemukan" });
        }
        if (currentOrder.status === "PAID") {
          return res.status(400).json({ error: "Order sudah lunas" });
        }
        if (currentOrder.status === "CANCELLED" || currentOrder.status === "VOID") {
          return res.status(400).json({ error: `Order dalam status ${currentOrder.status}` });
        }

        const finalAmount = Math.round(Number(amount) || currentOrder.totalAmount || 0);
        currentOrder.status = "PAID";
        currentOrder.paidAt = nowIso;
        currentOrder.updatedAt = nowIso;

        const effectiveShiftId = shiftId || currentOrder.shiftId || null;
        const targetAccId = resolveOfflinePaymentAccount(paymentMethod, cashAccountId, effectiveShiftId);

        const newPayment = {
          id: crypto.randomUUID(),
          orderId,
          shiftId: effectiveShiftId,
          paymentMethod,
          amount: finalAmount,
          cashReceived: cashReceived != null ? Math.round(Number(cashReceived)) : null,
          changeAmount: changeAmount != null ? Math.round(Number(changeAmount)) : null,
          referenceNo: referenceNo || null,
          cashAccountId: targetAccId,
          createdAt: nowIso,
        };
        offlineState.payments.push(newPayment);

        if (targetAccId) {
          offlineState.cash_transactions.push({
            id: crypto.randomUUID(),
            accountId: targetAccId,
            type: "CASH_IN",
            date: nowIso,
            amount: finalAmount,
            description: `Pelunasan POS #${currentOrder.receiptNo} (${paymentMethod})`,
            category: "PENDAPATAN",
            referenceId: orderId,
          });
        }

        const items = (offlineState.order_items || []).filter((it: any) => it.orderId === orderId);
        const rawOffSt = Array.isArray(offlineState.settings) ? offlineState.settings[0] : offlineState.settings;
        const shouldAutoDeduct = rawOffSt?.autoDeductStockOnSale === true;
        for (const item of items) {
          offlineState.sales_transactions.push({
            id: crypto.randomUUID(),
            date: nowIso,
            menuName: item.menuName,
            quantitySold: Number(item.quantity) || 1,
            totalPrice: Math.round(Number(item.subtotal) || 0),
            importLogId: `POS-${currentOrder.receiptNo}`,
            paymentMethod,
            orderId,
          });
        }

        if (shouldAutoDeduct) {
          applyOfflineOrderStock(items, "USAGE", `Pelunasan #${currentOrder.receiptNo}`, cashierName || "Kasir", orderId, nowIso);
        }

        bumpDataVersion();
        return res.json({ success: true, order: currentOrder, payment: newPayment });
      }

      const orderList = await db.select().from(schema.orders).where(eq(schema.orders.id, orderId)).limit(1);
      if (orderList.length === 0) {
        return res.status(404).json({ error: "Order tidak ditemukan" });
      }
      const currentOrder = orderList[0];
      if (currentOrder.status === "PAID") {
        return res.status(400).json({ error: "Order sudah lunas" });
      }
      if (currentOrder.status === "CANCELLED" || currentOrder.status === "VOID") {
        return res.status(400).json({ error: `Order dalam status ${currentOrder.status}` });
      }

      const finalAmount = Math.round(Number(amount) || currentOrder.totalAmount || 0);

      await db.transaction(async (tx) => {
        const effectiveShiftId = shiftId || currentOrder.shiftId || null;
        const targetAccId = await resolveDbPaymentAccount(tx, paymentMethod, cashAccountId, effectiveShiftId);

        // 1. Klaim order secara atomik agar pembayaran ganda konkuren ditolak
        const claimedOrders = await tx
          .update(schema.orders)
          .set({
            status: "PAID",
            paidAt: nowIso,
            updatedAt: nowIso,
          })
          .where(and(eq(schema.orders.id, orderId), eq(schema.orders.status, "OPEN")))
          .returning();
        if (claimedOrders.length === 0) {
          throw new Error("ORDER_ALREADY_SETTLED");
        }

        // 2. Insert payment
        await tx.insert(schema.payments).values({
          id: crypto.randomUUID(),
          orderId,
          shiftId: effectiveShiftId,
          paymentMethod,
          amount: finalAmount,
          cashReceived: cashReceived != null ? Math.round(Number(cashReceived)) : null,
          changeAmount: changeAmount != null ? Math.round(Number(changeAmount)) : null,
          referenceNo: referenceNo || null,
          cashAccountId: targetAccId,
          createdAt: nowIso,
        });

        // 3. Cash in transaction
        if (targetAccId) {
          await tx.insert(schema.cashTransactions).values({
            id: crypto.randomUUID(),
            accountId: targetAccId,
            type: "CASH_IN",
            date: nowIso,
            amount: finalAmount,
            description: `Pelunasan POS #${currentOrder.receiptNo} (${paymentMethod})`,
            category: "PENDAPATAN",
            referenceId: orderId,
          });
        }

        // 4. Stock deductions and sales transactions
        const currentSettings = await tx.select().from(schema.settings).limit(1);
        const shouldAutoDeduct = currentSettings[0]?.autoDeductStockOnSale === true;

        const items = await tx
          .select()
          .from(schema.orderItems)
          .where(eq(schema.orderItems.orderId, orderId));

        for (const item of items) {
          await tx.insert(schema.salesTransactions).values({
            id: crypto.randomUUID(),
            date: nowIso,
            menuName: item.menuName,
            quantitySold: Number(item.quantity) || 1,
            totalPrice: Math.round(Number(item.subtotal) || 0),
            importLogId: `POS-${currentOrder.receiptNo}`,
            paymentMethod,
            orderId,
          });
        }

        if (shouldAutoDeduct) {
          await applyDbOrderStock(tx, items, "USAGE", `POS Order #${currentOrder.receiptNo}`, cashierName || currentOrder.cashierName || "Kasir", orderId, nowIso);
        }
      });

      bumpDataVersion();

      const updatedOrder = (
        await db.select().from(schema.orders).where(eq(schema.orders.id, orderId)).limit(1)
      )[0];
      const updatedPayments = await db
        .select()
        .from(schema.payments)
        .where(eq(schema.payments.orderId, orderId));

      res.json({
        order: updatedOrder,
        payments: updatedPayments,
        message: "Order berhasil dilunasi",
      });
    } catch (e: any) {
      if (e?.message === "ORDER_ALREADY_SETTLED") {
        return res.status(400).json({ error: "Order sudah lunas atau tidak lagi aktif" });
      }
      console.error("Pay order error:", e);
      res.status(500).json({ error: e?.message || "Failed to settle order" });
    }
  });

  // 3b. Split Bill / Pecah Tagihan Meja
  app.post("/api/pos/orders/:id/split", async (req, res) => {
    try {
      if (!(await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "KASIR", "LEADER"]))) return;
      const parentOrderId = req.params.id;
      const {
        splitMode = "ITEMS",
        splitItems = [],
        splitAmount = 0,
        payment,
        customerName,
        cashierName = "Kasir",
      } = req.body;

      if (!payment) {
        return res.status(400).json({ error: "Detail pembayaran split bill wajib disertakan." });
      }

      const nowIso = new Date().toISOString();
      const randomSuffix = Math.floor(100 + Math.random() * 900);

      // --- Offline State Support ---
      if (!isDbConnected && offlineState) {
        offlineState.orders = offlineState.orders || [];
        offlineState.order_items = offlineState.order_items || [];
        offlineState.payments = offlineState.payments || [];
        offlineState.cash_transactions = offlineState.cash_transactions || [];
        offlineState.sales_transactions = offlineState.sales_transactions || [];
        offlineState.stock_movements = offlineState.stock_movements || [];

        const parentOrder = offlineState.orders.find((o: any) => o.id === parentOrderId);
        if (!parentOrder) {
          return res.status(404).json({ error: "Order utama tidak ditemukan." });
        }
        if (parentOrder.status !== "OPEN") {
          return res.status(400).json({ error: `Hanya tagihan berstatus OPEN yang dapat dipecah. Status saat ini: ${parentOrder.status}` });
        }

        const splitOrderId = crypto.randomUUID();
        const splitReceiptNo = `${parentOrder.receiptNo}-S${randomSuffix}`;
        let splitSubtotal = 0;
        let splitTax = 0;
        let splitTotal = 0;
        const insertedSplitItems: any[] = [];
        let evenlyFinalParentItems: any[] = [];

        if (splitMode === "ITEMS") {
          const parentItems = offlineState.order_items.filter((it: any) => it.orderId === parentOrderId);
          for (const sIt of splitItems) {
            const pItem = parentItems.find((it: any) => it.id === sIt.id);
            if (!pItem) continue;
            const splitQty = Math.min(Number(sIt.quantity) || 1, Number(pItem.quantity) || 1);
            if (splitQty <= 0) continue;

            const itemSubtotal = Math.round((Number(pItem.unitPrice) || 0) * splitQty);
            splitSubtotal += itemSubtotal;

            const newSplitItem = {
              id: crypto.randomUUID(),
              orderId: splitOrderId,
              menuName: pItem.menuName,
              recipeId: pItem.recipeId || null,
              variantName: pItem.variantName || null,
              quantity: splitQty,
              unitPrice: Math.round(Number(pItem.unitPrice) || 0),
              subtotal: itemSubtotal,
              modifiers: pItem.modifiers || [],
              notes: pItem.notes || null,
              printDestination: pItem.printDestination || "BAR",
              isPrinted: true,
              createdAt: nowIso,
            };
            offlineState.order_items.push(newSplitItem);
            insertedSplitItems.push(newSplitItem);

            // Deduct from parent order item
            if (pItem.quantity <= splitQty) {
              const idx = offlineState.order_items.indexOf(pItem);
              if (idx > -1) offlineState.order_items.splice(idx, 1);
            } else {
              pItem.quantity -= splitQty;
              pItem.subtotal = pItem.unitPrice * pItem.quantity;
            }
          }

          if (insertedSplitItems.length === 0) {
            return res.status(400).json({ error: "Pilih minimal 1 item valid untuk dipecah." });
          }

          const taxRate = Number(parentOrder.taxPercent) || 0;
          if (taxRate > 0) {
            splitTax = parentOrder.taxMode === "INCLUSIVE"
              ? Math.round((splitSubtotal * taxRate) / (100 + taxRate))
              : Math.round((splitSubtotal * taxRate) / 100);
          }
          splitTotal = parentOrder.taxMode === "EXCLUSIVE" ? splitSubtotal + splitTax : splitSubtotal;

          // Update parent order totals
          const remainingParentItems = offlineState.order_items.filter((it: any) => it.orderId === parentOrderId);
          if (remainingParentItems.length === 0) {
            parentOrder.status = "PAID";
            parentOrder.paidAt = nowIso;
            parentOrder.subtotal = 0;
            parentOrder.totalAmount = 0;
          } else {
            const newParentSubtotal = remainingParentItems.reduce((sum: number, it: any) => sum + (Number(it.subtotal) || 0), 0);
            let newParentTax = 0;
            if (taxRate > 0) {
              newParentTax = parentOrder.taxMode === "INCLUSIVE"
                ? Math.round((newParentSubtotal * taxRate) / (100 + taxRate))
                : Math.round((newParentSubtotal * taxRate) / 100);
            }
            parentOrder.subtotal = newParentSubtotal;
            parentOrder.taxAmount = newParentTax;
            parentOrder.totalAmount = parentOrder.taxMode === "EXCLUSIVE" ? newParentSubtotal + newParentTax : newParentSubtotal;
            parentOrder.updatedAt = nowIso;
          }
        } else {
          // EVENLY split
          const splitCheck = validateEvenlySplitAmount(
            Number(parentOrder.totalAmount) || 0,
            Number(splitAmount) || Number(payment.amount) || 0
          );
          if ("error" in splitCheck) {
            return res.status(400).json({ error: splitCheck.error });
          }
          splitTotal = splitCheck.splitTotal;
          splitSubtotal = splitTotal;
          parentOrder.totalAmount = splitCheck.newParentTotal;
          if (parentOrder.totalAmount <= 0) {
            parentOrder.status = "PAID";
            parentOrder.paidAt = nowIso;
            evenlyFinalParentItems = offlineState.order_items.filter((it: any) => it.orderId === parentOrderId);
          }
          parentOrder.updatedAt = nowIso;
        }

        const newSplitOrder = {
          id: splitOrderId,
          receiptNo: splitReceiptNo,
          shiftId: payment.shiftId || parentOrder.shiftId || null,
          outletId: "OUTLET-MAIN",
          orderType: parentOrder.orderType,
          tableNumber: parentOrder.tableNumber,
          customerName: customerName || `${parentOrder.customerName || "Tamu"} (Split)`,
          status: "PAID",
          subtotal: splitSubtotal,
          discountPercent: 0,
          discountAmount: 0,
          discountReason: null,
          taxPercent: parentOrder.taxPercent || 0,
          taxAmount: splitTax,
          taxMode: parentOrder.taxMode || "EXCLUSIVE",
          totalAmount: splitTotal,
          notes: `Split dari #${parentOrder.receiptNo}`,
          idempotencyKey: crypto.randomUUID(),
          cashierId: parentOrder.cashierId || null,
          cashierName: cashierName || parentOrder.cashierName || "Kasir",
          createdAt: nowIso,
          updatedAt: nowIso,
          paidAt: nowIso,
        };
        offlineState.orders.push(newSplitOrder);

        const splitPayMethod = payment.paymentMethod || "CASH";
        const splitShiftId = payment.shiftId || parentOrder.shiftId || null;
        const targetAccId = resolveOfflinePaymentAccount(splitPayMethod, payment.cashAccountId, splitShiftId);

        const newSplitPayment = {
          id: crypto.randomUUID(),
          orderId: splitOrderId,
          shiftId: splitShiftId,
          paymentMethod: splitPayMethod,
          amount: Math.round(splitTotal),
          cashReceived: payment.cashReceived != null ? Math.round(Number(payment.cashReceived)) : Math.round(splitTotal),
          changeAmount: payment.changeAmount != null ? Math.round(Number(payment.changeAmount)) : 0,
          referenceNo: payment.referenceNo || null,
          cashAccountId: targetAccId,
          createdAt: nowIso,
        };
        offlineState.payments.push(newSplitPayment);

        if (targetAccId) {
          offlineState.cash_transactions.push({
            id: crypto.randomUUID(),
            accountId: targetAccId,
            type: "CASH_IN",
            date: nowIso,
            amount: Math.round(splitTotal),
            description: `Split POS #${splitReceiptNo} (${splitPayMethod})`,
            category: "PENDAPATAN",
            referenceId: splitOrderId,
          });
        }

        const itemsForSalesAndStock = splitMode === "ITEMS" ? insertedSplitItems : evenlyFinalParentItems;
        for (const sItem of itemsForSalesAndStock) {
          offlineState.sales_transactions.push({
            id: crypto.randomUUID(),
            date: nowIso,
            menuName: sItem.menuName,
            quantitySold: Number(sItem.quantity) || 1,
            totalPrice: Math.round(Number(sItem.subtotal) || 0),
            importLogId: `POS-${splitReceiptNo}`,
            paymentMethod: splitPayMethod,
            orderId: splitOrderId,
          });
        }

        // Deduct inventory for split items (or final parent items on closing evenly split)
        const rawOffSt = Array.isArray(offlineState.settings) ? offlineState.settings[0] : offlineState.settings;
        const shouldAutoDeduct = rawOffSt?.autoDeductStockOnSale === true;
        if (shouldAutoDeduct && itemsForSalesAndStock.length > 0) {
          applyOfflineOrderStock(itemsForSalesAndStock, "USAGE", `Split POS #${splitReceiptNo}`, cashierName || "Kasir", splitOrderId, nowIso);
        }

        bumpDataVersion();
        return res.json({
          success: true,
          splitOrder: newSplitOrder,
          splitItems: insertedSplitItems,
          payments: [newSplitPayment],
          parentOrder,
          remainingItemsCount: offlineState.order_items.filter((it: any) => it.orderId === parentOrderId).length,
        });
      }

      // --- PostgreSQL DB Mode ---
      const splitOrderId = crypto.randomUUID();
      let splitReceiptNo = "";
      let splitSubtotal = 0;
      let splitTax = 0;
      let splitTotal = 0;
      const insertedSplitItems: any[] = [];
      let evenlyFinalParentItems: any[] = [];
      let parentOrder: any = null;

      await db.transaction(async (tx) => {
        const parentOrderList = await tx
          .select()
          .from(schema.orders)
          .where(eq(schema.orders.id, parentOrderId))
          .limit(1);
        if (parentOrderList.length === 0) {
          throw new Error("PARENT_ORDER_NOT_FOUND");
        }
        parentOrder = parentOrderList[0];
        if (parentOrder.status !== "OPEN") {
          throw new Error(`PARENT_ORDER_NOT_OPEN:${parentOrder.status}`);
        }
        splitReceiptNo = `${parentOrder.receiptNo}-S${randomSuffix}`;

        if (splitMode === "ITEMS") {
          const parentItems = await tx.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, parentOrderId));
          for (const sIt of splitItems) {
            const pItem = parentItems.find((it: any) => it.id === sIt.id);
            if (!pItem) continue;
            const splitQty = Math.min(Number(sIt.quantity) || 1, Number(pItem.quantity) || 1);
            if (splitQty <= 0) continue;

            const itemSubtotal = Math.round((Number(pItem.unitPrice) || 0) * splitQty);
            splitSubtotal += itemSubtotal;

            const splitItemRecord = {
              id: crypto.randomUUID(),
              orderId: splitOrderId,
              menuName: pItem.menuName,
              recipeId: pItem.recipeId || null,
              variantName: pItem.variantName || null,
              quantity: splitQty,
              unitPrice: Math.round((Number(pItem.unitPrice) || 0)),
              subtotal: itemSubtotal,
              modifiers: pItem.modifiers || [],
              notes: pItem.notes || null,
              printDestination: pItem.printDestination || "BAR",
              isPrinted: true,
              createdAt: nowIso,
            };
            insertedSplitItems.push(splitItemRecord);

            if (pItem.quantity <= splitQty) {
              await tx.delete(schema.orderItems).where(eq(schema.orderItems.id, pItem.id));
            } else {
              const newQty = pItem.quantity - splitQty;
              await tx.update(schema.orderItems).set({
                quantity: newQty,
                subtotal: Math.round((Number(pItem.unitPrice) || 0) * newQty),
              }).where(eq(schema.orderItems.id, pItem.id));
            }
          }

          if (insertedSplitItems.length === 0) {
            throw new Error("EMPTY_SPLIT_ITEMS");
          }

          const taxRate = Number(parentOrder.taxPercent) || 0;
          if (taxRate > 0) {
            splitTax = parentOrder.taxMode === "INCLUSIVE"
              ? Math.round((splitSubtotal * taxRate) / (100 + taxRate))
              : Math.round((splitSubtotal * taxRate) / 100);
          }
          splitTotal = parentOrder.taxMode === "EXCLUSIVE" ? splitSubtotal + splitTax : splitSubtotal;

          // Update parent totals atomically while still OPEN (prevents concurrent double-split)
          const remainingParentItems = await tx.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, parentOrderId));
          const updatedParentRows = remainingParentItems.length === 0
            ? await tx.update(schema.orders).set({
                status: "PAID",
                paidAt: nowIso,
                subtotal: 0,
                totalAmount: 0,
                updatedAt: nowIso,
              }).where(and(eq(schema.orders.id, parentOrderId), eq(schema.orders.status, "OPEN"))).returning({ id: schema.orders.id })
            : await (async () => {
                const newParentSubtotal = remainingParentItems.reduce((sum: number, it: any) => sum + (Number(it.subtotal) || 0), 0);
                let newParentTax = 0;
                if (taxRate > 0) {
                  newParentTax = parentOrder.taxMode === "INCLUSIVE"
                    ? Math.round((newParentSubtotal * taxRate) / (100 + taxRate))
                    : Math.round((newParentSubtotal * taxRate) / 100);
                }
                const newParentTotal = parentOrder.taxMode === "EXCLUSIVE" ? newParentSubtotal + newParentTax : newParentSubtotal;
                return tx.update(schema.orders).set({
                  subtotal: newParentSubtotal,
                  taxAmount: newParentTax,
                  totalAmount: newParentTotal,
                  updatedAt: nowIso,
                }).where(and(eq(schema.orders.id, parentOrderId), eq(schema.orders.status, "OPEN"))).returning({ id: schema.orders.id });
              })();
          if (updatedParentRows.length === 0) {
            throw new Error("ORDER_ALREADY_MODIFIED");
          }
        } else {
          // EVENLY split
          const splitCheck = validateEvenlySplitAmount(
            Number(parentOrder.totalAmount) || 0,
            Number(splitAmount) || Number(payment.amount) || 0
          );
          if ("error" in splitCheck) {
            throw new Error(`INVALID_SPLIT_AMOUNT:${splitCheck.error}`);
          }
          splitTotal = splitCheck.splitTotal;
          splitSubtotal = splitTotal;
          const newParentTotal = splitCheck.newParentTotal;
          const updatedParentRows = await tx.update(schema.orders).set({
            totalAmount: newParentTotal,
            status: newParentTotal <= 0 ? "PAID" : parentOrder.status,
            paidAt: newParentTotal <= 0 ? nowIso : parentOrder.paidAt,
            updatedAt: nowIso,
          }).where(and(eq(schema.orders.id, parentOrderId), eq(schema.orders.status, "OPEN"))).returning({ id: schema.orders.id });
          if (updatedParentRows.length === 0) {
            throw new Error("ORDER_ALREADY_MODIFIED");
          }
          if (newParentTotal <= 0) {
            evenlyFinalParentItems = await tx
              .select()
              .from(schema.orderItems)
              .where(eq(schema.orderItems.orderId, parentOrderId));
          }
        }

        const splitPayMethod = payment.paymentMethod || "CASH";
        const splitShiftId = payment.shiftId || parentOrder.shiftId || null;
        const targetAccId = await resolveDbPaymentAccount(tx, splitPayMethod, payment.cashAccountId, splitShiftId);

        // Insert new completed split order
        await tx.insert(schema.orders).values({
          id: splitOrderId,
          receiptNo: splitReceiptNo,
          shiftId: splitShiftId,
          outletId: "OUTLET-MAIN",
          orderType: parentOrder.orderType,
          tableNumber: parentOrder.tableNumber,
          customerName: customerName || `${parentOrder.customerName || "Tamu"} (Split)`,
          status: "PAID",
          subtotal: splitSubtotal,
          discountPercent: 0,
          discountAmount: 0,
          discountReason: null,
          taxPercent: parentOrder.taxPercent || 0,
          taxAmount: splitTax,
          taxMode: parentOrder.taxMode || "EXCLUSIVE",
          totalAmount: splitTotal,
          notes: `Split dari #${parentOrder.receiptNo}`,
          idempotencyKey: crypto.randomUUID(),
          cashierId: parentOrder.cashierId || null,
          cashierName: cashierName || parentOrder.cashierName || "Kasir",
          createdAt: nowIso,
          updatedAt: nowIso,
          paidAt: nowIso,
        });

        if (insertedSplitItems.length > 0) {
          await tx.insert(schema.orderItems).values(insertedSplitItems);
        }

        // Insert payment
        await tx.insert(schema.payments).values({
          id: crypto.randomUUID(),
          orderId: splitOrderId,
          shiftId: splitShiftId,
          paymentMethod: splitPayMethod,
          amount: splitTotal,
          cashReceived: payment.cashReceived != null ? Math.round(Number(payment.cashReceived)) : splitTotal,
          changeAmount: payment.changeAmount != null ? Math.round(Number(payment.changeAmount)) : 0,
          referenceNo: payment.referenceNo || null,
          cashAccountId: targetAccId,
          createdAt: nowIso,
        });

        // Insert cash transaction
        if (targetAccId) {
          await tx.insert(schema.cashTransactions).values({
            id: crypto.randomUUID(),
            accountId: targetAccId,
            type: "CASH_IN",
            date: nowIso,
            amount: splitTotal,
            description: `Split POS #${splitReceiptNo} (${splitPayMethod})`,
            category: "PENDAPATAN",
            referenceId: splitOrderId,
          });
        }

        const itemsForSalesAndStock = splitMode === "ITEMS" ? insertedSplitItems : evenlyFinalParentItems;
        for (const sItem of itemsForSalesAndStock) {
          await tx.insert(schema.salesTransactions).values({
            id: crypto.randomUUID(),
            date: nowIso,
            menuName: sItem.menuName,
            quantitySold: Number(sItem.quantity) || 1,
            totalPrice: Math.round(Number(sItem.subtotal) || 0),
            importLogId: `POS-${splitReceiptNo}`,
            paymentMethod: splitPayMethod,
            orderId: splitOrderId,
          });
        }

        // Deduct inventory
        const currentSettings = await tx.select().from(schema.settings).limit(1);
        const shouldAutoDeduct = currentSettings[0]?.autoDeductStockOnSale === true;
        if (shouldAutoDeduct && itemsForSalesAndStock.length > 0) {
          await applyDbOrderStock(tx, itemsForSalesAndStock, "USAGE", `Split POS #${splitReceiptNo}`, cashierName || "Kasir", splitOrderId, nowIso);
        }
      });

      bumpDataVersion();

      const updatedParent = (await db.select().from(schema.orders).where(eq(schema.orders.id, parentOrderId)).limit(1))[0];
      const remainingItems = await db.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, parentOrderId));
      const createdSplitOrder = (await db.select().from(schema.orders).where(eq(schema.orders.id, splitOrderId)).limit(1))[0];
      const createdSplitPayments = await db.select().from(schema.payments).where(eq(schema.payments.orderId, splitOrderId));

      res.json({
        success: true,
        splitOrder: createdSplitOrder,
        splitItems: insertedSplitItems,
        payments: createdSplitPayments,
        parentOrder: updatedParent,
        remainingItemsCount: remainingItems.length,
      });
    } catch (e: any) {
      if (e?.message === "PARENT_ORDER_NOT_FOUND") {
        return res.status(404).json({ error: "Order utama tidak ditemukan." });
      }
      if (typeof e?.message === "string" && e.message.startsWith("PARENT_ORDER_NOT_OPEN:")) {
        const st = e.message.slice("PARENT_ORDER_NOT_OPEN:".length);
        return res.status(400).json({ error: `Hanya tagihan berstatus OPEN yang dapat dipecah. Status saat ini: ${st}` });
      }
      if (e?.message === "ORDER_ALREADY_MODIFIED") {
        return res.status(409).json({ error: "Tagihan sedang berubah atau sudah ditutup oleh perangkat lain. Muat ulang dan coba lagi." });
      }
      if (e?.message === "EMPTY_SPLIT_ITEMS") {
        return res.status(400).json({ error: "Pilih minimal 1 item valid untuk dipecah." });
      }
      if (typeof e?.message === "string" && e.message.startsWith("INVALID_SPLIT_AMOUNT:")) {
        return res.status(400).json({ error: e.message.slice("INVALID_SPLIT_AMOUNT:".length) });
      }
      console.error("Split order error:", e);
      res.status(500).json({ error: e?.message || "Failed to split order" });
    }
  });

  // 4. Void / Cancel Order with Manager PIN Approval
  app.post("/api/pos/orders/:id/void", pinVerifyLimiter, async (req, res) => {
    try {
      if (!(await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "KASIR", "LEADER"]))) return;
      const orderId = req.params.id;
      const { managerPin, voidReason } = req.body;

      if (!managerPin) {
        return res.status(400).json({ error: "PIN Supervisor / Manager wajib diisi." });
      }

      const pinCheck = await verifyPosPin(managerPin, "SUPERVISOR");
      if (!pinCheck.ok) {
        return res.status(pinCheck.status).json({ error: pinCheck.error });
      }
      const approver = pinCheck.approver;

      if (!isDbConnected && offlineState) {
        offlineState.orders = offlineState.orders || [];
        offlineState.stock_movements = offlineState.stock_movements || [];
        offlineState.cash_transactions = offlineState.cash_transactions || [];
        offlineState.payments = offlineState.payments || [];
        offlineState.sales_transactions = offlineState.sales_transactions || [];
        offlineState.audit_logs = offlineState.audit_logs || [];

        const targetOrder = offlineState.orders.find((o: any) => o.id === orderId);
        if (!targetOrder) {
          return res.status(404).json({ error: "Order tidak ditemukan" });
        }
        const voidOrderPeriod = getLocalPeriodFromTimestamp(targetOrder.createdAt);
        const closedSetVoidOffline = await getActiveClosedPeriodSet();
        if (voidOrderPeriod && closedSetVoidOffline.has(voidOrderPeriod)) {
          return res.status(400).json({
            error: `Order berada pada periode tutup buku (${voidOrderPeriod}) dan tidak dapat di-void.`,
          });
        }
        if (targetOrder.status === "VOID" || targetOrder.status === "CANCELLED" || targetOrder.status === "REFUNDED") {
          return res.status(400).json({ error: `Order sudah dalam status ${targetOrder.status}` });
        }

        const nowIso = new Date().toISOString();

        if (targetOrder.status === "PAID") {
          const items = (offlineState.order_items || []).filter((it: any) => it.orderId === orderId);
          applyOfflineOrderStock(
            items,
            "RETURN",
            `VOID Order #${targetOrder.receiptNo} (${voidReason || "Pembatalan"})`,
            approver.name,
            orderId,
            nowIso
          );

          const existingPayments = (offlineState.payments || []).filter((p: any) => p.orderId === orderId);
          for (const pay of existingPayments) {
            const payMethod = pay.paymentMethod || pay.method || "CASH";
            const accId =
              pay.cashAccountId ||
              resolveOfflinePaymentAccount(payMethod, undefined, targetOrder.shiftId);
            offlineState.cash_transactions.push({
              id: crypto.randomUUID(),
              accountId: accId,
              type: "CASH_OUT",
              date: nowIso,
              amount: Math.round(Number(pay.amount) || 0),
              description: `VOID/Refund ${payMethod} POS #${targetOrder.receiptNo} (${voidReason || "Dibatalkan"})`,
              category: "PENGELUARAN",
              referenceId: orderId,
            });
          }

          // Batalkan entri rekap penjualan (sales_transactions) agar laporan penjualan tidak menghitung order yang di-VOID
          offlineState.sales_transactions = offlineState.sales_transactions.filter(
            (st: any) => st.orderId !== orderId && st.importLogId !== `POS-${targetOrder.receiptNo}`
          );

          targetOrder.status = "VOID";
          targetOrder.voidReason = voidReason || "Void oleh manager";
          targetOrder.voidApprovedBy = approver.name;
          targetOrder.updatedAt = nowIso;
        } else {
          targetOrder.status = "CANCELLED";
          targetOrder.voidReason = voidReason || "Dibatalkan kasir/manager";
          targetOrder.voidApprovedBy = approver.name;
          targetOrder.updatedAt = nowIso;
        }

        offlineState.audit_logs.push({
          id: crypto.randomUUID(),
          userId: approver.id,
          userName: approver.name,
          action: "VOID",
          tableName: "orders",
          recordId: orderId,
          timestamp: nowIso,
        });

        bumpDataVersion();

        return res.json({
          success: true,
          message: `Order #${targetOrder.receiptNo} berhasil ${targetOrder.status === "VOID" ? "di-VOID dan stok dikembalikan" : "dibatalkan"}`,
          approvedBy: approver.name,
        });
      }

      const orderList = await db.select().from(schema.orders).where(eq(schema.orders.id, orderId)).limit(1);
      if (orderList.length === 0) {
        return res.status(404).json({ error: "Order tidak ditemukan" });
      }
      const targetOrder = orderList[0];

      const voidOrderPeriod = getLocalPeriodFromTimestamp(targetOrder.createdAt);
      const closedSetVoidDb = await getActiveClosedPeriodSet();
      if (voidOrderPeriod && closedSetVoidDb.has(voidOrderPeriod)) {
        return res.status(400).json({
          error: `Order berada pada periode tutup buku (${voidOrderPeriod}) dan tidak dapat di-void.`,
        });
      }

      if (targetOrder.status === "VOID" || targetOrder.status === "CANCELLED" || targetOrder.status === "REFUNDED") {
        return res.status(400).json({ error: `Order sudah dalam status ${targetOrder.status}` });
      }

      const nowIso = new Date().toISOString();
      const wasPaid = targetOrder.status === "PAID";

      await db.transaction(async (tx) => {
        const nextStatus = wasPaid ? "VOID" : "CANCELLED";
        const nextReason = wasPaid
          ? voidReason || "Void oleh manager"
          : voidReason || "Dibatalkan kasir/manager";
        const claimed = await tx
          .update(schema.orders)
          .set({
            status: nextStatus,
            voidReason: nextReason,
            voidApprovedBy: approver.name,
            updatedAt: nowIso,
          })
          .where(and(eq(schema.orders.id, orderId), eq(schema.orders.status, targetOrder.status)))
          .returning();
        if (claimed.length === 0) {
          throw new Error("ORDER_ALREADY_VOIDED");
        }

        if (wasPaid) {
          const items = await tx
            .select()
            .from(schema.orderItems)
            .where(eq(schema.orderItems.orderId, orderId));

          await applyDbOrderStock(
            tx,
            items,
            "RETURN",
            `VOID Order #${targetOrder.receiptNo} (${voidReason || "Pembatalan"})`,
            approver.name,
            orderId,
            nowIso
          );

          const existingPayments = await tx
            .select()
            .from(schema.payments)
            .where(eq(schema.payments.orderId, orderId));

          for (const pay of existingPayments) {
            const payMethod = pay.paymentMethod || (pay as any).method || "CASH";
            const accId =
              pay.cashAccountId ||
              (await resolveDbPaymentAccount(tx, payMethod, undefined, targetOrder.shiftId));
            await tx.insert(schema.cashTransactions).values({
              id: crypto.randomUUID(),
              accountId: accId,
              type: "CASH_OUT",
              date: nowIso,
              amount: Math.round(Number(pay.amount) || 0),
              description: `VOID/Refund ${payMethod} POS #${targetOrder.receiptNo} (${voidReason || "Dibatalkan"})`,
              category: "PENGELUARAN",
              referenceId: orderId,
            });
          }

          await tx
            .delete(schema.salesTransactions)
            .where(
              or(
                eq(schema.salesTransactions.orderId, orderId),
                eq(schema.salesTransactions.importLogId, `POS-${targetOrder.receiptNo}`)
              )
            );
        }

        await tx.insert(schema.auditLogs).values({
          id: crypto.randomUUID(),
          userId: approver.id,
          action: "VOID",
          tableName: "orders",
          recordId: orderId,
          timestamp: nowIso,
        });
      });

      bumpDataVersion();

      res.json({
        success: true,
        message: `Order #${targetOrder.receiptNo} berhasil ${wasPaid ? "di-VOID dan stok dikembalikan" : "dibatalkan"}`,
        approvedBy: approver.name,
      });
    } catch (e: any) {
      if (e?.message === "ORDER_ALREADY_VOIDED") {
        return res.status(400).json({ error: "Order sudah dibatalkan atau diproses sebelumnya" });
      }
      console.error("Void order error:", e);
      res.status(500).json({ error: e?.message || "Failed to void order" });
    }
  });

  // 4b. Refund Paid Order with Manager PIN Approval & Inventory Strategy
  app.post("/api/pos/orders/:id/refund", pinVerifyLimiter, async (req, res) => {
    try {
      if (!(await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "KASIR", "LEADER"]))) return;
      const orderId = req.params.id;
      const {
        managerPin,
        refundReason,
        refundMethod = "CASH",
        refundRestockOption = "RETURN_TO_STOCK",
        refundAmount: customRefundAmount,
      } = req.body;

      if (!managerPin) {
        return res.status(400).json({ error: "PIN Supervisor / Manager wajib diisi untuk otorisasi refund." });
      }

      if (!refundReason || !refundReason.trim()) {
        return res.status(400).json({ error: "Alasan refund wajib diisi untuk catatan pembukuan & audit." });
      }

      const pinCheck = await verifyPosPin(managerPin, "SUPERVISOR");
      if (!pinCheck.ok) {
        return res.status(pinCheck.status).json({ error: pinCheck.error });
      }
      const approver = pinCheck.approver;

      const nowIso = new Date().toISOString();

      if (!isDbConnected && offlineState) {
        offlineState.orders = offlineState.orders || [];
        offlineState.stock_movements = offlineState.stock_movements || [];
        offlineState.cash_transactions = offlineState.cash_transactions || [];
        offlineState.audit_logs = offlineState.audit_logs || [];

        const targetOrder = offlineState.orders.find((o: any) => o.id === orderId);
        if (!targetOrder) {
          return res.status(404).json({ error: "Order tidak ditemukan" });
        }
        const refundOrderPeriod = getLocalPeriodFromTimestamp(targetOrder.createdAt);
        const closedSetRefundOffline = await getActiveClosedPeriodSet();
        if (refundOrderPeriod && closedSetRefundOffline.has(refundOrderPeriod)) {
          return res.status(400).json({
            error: `Order berada pada periode tutup buku (${refundOrderPeriod}) dan tidak dapat di-refund.`,
          });
        }
        if (targetOrder.status !== "PAID") {
          return res.status(400).json({ error: `Hanya pesanan berstatus LUNAS (PAID) yang dapat di-refund. Status order saat ini: ${targetOrder.status}` });
        }

        const finalRefundAmount = resolveCappedRefundAmount(targetOrder.totalAmount, customRefundAmount);

        const items = (offlineState.order_items || []).filter((it: any) => it.orderId === orderId);
        if (refundRestockOption === "RETURN_TO_STOCK") {
          applyOfflineOrderStock(
            items,
            "RETURN",
            `Refund Order #${targetOrder.receiptNo} (${refundReason.trim()})`,
            approver.name,
            orderId,
            nowIso
          );
        } else if (refundRestockOption === "WASTE") {
          applyOfflineOrderStock(
            items,
            "WASTE",
            `Kerusakan / Basi Refund #${targetOrder.receiptNo} (${refundReason.trim()})`,
            approver.name,
            orderId,
            nowIso
          );
        }

        const existingPayments = (offlineState.payments || []).filter((p: any) => p.orderId === orderId);
        const cashAccId = resolveOfflinePaymentAccount(
          refundMethod,
          existingPayments[0]?.cashAccountId,
          targetOrder.shiftId
        );
        offlineState.cash_transactions.push({
          id: crypto.randomUUID(),
          accountId: cashAccId,
          type: "CASH_OUT",
          date: nowIso,
          amount: finalRefundAmount,
          description: `Refund ${refundMethod} POS #${targetOrder.receiptNo}: ${refundReason.trim()}`,
          category: "PENGELUARAN",
          referenceId: orderId,
        });

        offlineState.audit_logs.push({
          id: crypto.randomUUID(),
          userId: approver.id,
          userName: approver.name,
          action: "REFUND",
          tableName: "orders",
          recordId: orderId,
          details: `Refund #${targetOrder.receiptNo} Rp ${finalRefundAmount.toLocaleString("id-ID")} via ${refundMethod}. Alasan: ${refundReason.trim()}. Restock: ${refundRestockOption}`,
          timestamp: nowIso,
        });

        targetOrder.status = "REFUNDED";
        targetOrder.refundReason = refundReason.trim();
        targetOrder.refundApprovedBy = approver.name;
        targetOrder.refundAmount = finalRefundAmount;
        targetOrder.refundMethod = refundMethod;
        targetOrder.refundAt = nowIso;
        targetOrder.refundRestockOption = refundRestockOption;
        targetOrder.updatedAt = nowIso;

        bumpDataVersion();

        return res.json({
          success: true,
          message: `Order #${targetOrder.receiptNo} berhasil di-refund sebesar Rp ${finalRefundAmount.toLocaleString("id-ID")}`,
          approvedBy: approver.name,
          order: targetOrder,
        });
      }

      const orderList = await db.select().from(schema.orders).where(eq(schema.orders.id, orderId)).limit(1);
      if (orderList.length === 0) {
        return res.status(404).json({ error: "Order tidak ditemukan" });
      }
      const targetOrder = orderList[0];

      const refundOrderPeriod = getLocalPeriodFromTimestamp(targetOrder.createdAt);
      const closedSetRefundDb = await getActiveClosedPeriodSet();
      if (refundOrderPeriod && closedSetRefundDb.has(refundOrderPeriod)) {
        return res.status(400).json({
          error: `Order berada pada periode tutup buku (${refundOrderPeriod}) dan tidak dapat di-refund.`,
        });
      }

      if (targetOrder.status !== "PAID") {
        return res.status(400).json({ error: `Hanya pesanan berstatus LUNAS (PAID) yang dapat di-refund. Status order saat ini: ${targetOrder.status}` });
      }

      const finalRefundAmount = resolveCappedRefundAmount(targetOrder.totalAmount, customRefundAmount);

      await db.transaction(async (tx) => {
        const claimed = await tx
          .update(schema.orders)
          .set({
            status: "REFUNDED",
            refundReason: refundReason.trim(),
            refundApprovedBy: approver.name,
            refundAmount: finalRefundAmount,
            refundMethod,
            refundAt: nowIso,
            refundRestockOption,
            updatedAt: nowIso,
          })
          .where(and(eq(schema.orders.id, orderId), eq(schema.orders.status, "PAID")))
          .returning();
        if (claimed.length === 0) {
          throw new Error("ORDER_ALREADY_REFUNDED");
        }

        const items = await tx
          .select()
          .from(schema.orderItems)
          .where(eq(schema.orderItems.orderId, orderId));

        if (refundRestockOption === "RETURN_TO_STOCK") {
          await applyDbOrderStock(
            tx,
            items,
            "RETURN",
            `Refund Order #${targetOrder.receiptNo} (${refundReason.trim()})`,
            approver.name,
            orderId,
            nowIso
          );
        } else if (refundRestockOption === "WASTE") {
          await applyDbOrderStock(
            tx,
            items,
            "WASTE",
            `Kerusakan / Basi Refund #${targetOrder.receiptNo} (${refundReason.trim()})`,
            approver.name,
            orderId,
            nowIso
          );
        }

        const existingPayments = await tx
          .select()
          .from(schema.payments)
          .where(eq(schema.payments.orderId, orderId));

        const cashAccId = await resolveDbPaymentAccount(
          tx,
          refundMethod,
          existingPayments[0]?.cashAccountId,
          targetOrder.shiftId
        );

        await tx.insert(schema.cashTransactions).values({
          id: crypto.randomUUID(),
          accountId: cashAccId,
          type: "CASH_OUT",
          date: nowIso,
          amount: finalRefundAmount,
          description: `Refund ${refundMethod} POS #${targetOrder.receiptNo}: ${refundReason.trim()}`,
          category: "PENGELUARAN",
          referenceId: orderId,
        });

        await tx.insert(schema.auditLogs).values({
          id: crypto.randomUUID(),
          userId: approver.id,
          action: "REFUND",
          tableName: "orders",
          recordId: orderId,
          timestamp: nowIso,
        });
      });

      bumpDataVersion();

      res.json({
        success: true,
        message: `Order #${targetOrder.receiptNo} berhasil di-refund sebesar Rp ${finalRefundAmount.toLocaleString("id-ID")}`,
        approvedBy: approver.name,
      });
    } catch (e: any) {
      if (e?.message === "ORDER_ALREADY_REFUNDED") {
        return res.status(400).json({ error: "Order sudah di-refund atau tidak lagi berstatus PAID" });
      }
      console.error("Refund order error:", e);
      res.status(500).json({ error: e?.message || "Failed to refund order" });
    }
  });

  // 4c. Remote In-App Approval: Kasir Request Otorisasi ke HP/Dashboard Manager
  app.post("/api/pos/approvals/request", async (req, res) => {
    try {
      if (!(await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "KASIR", "LEADER"]))) return;
      const {
        orderId,
        receiptNo,
        type = "REFUND",
        amount = 0,
        reason,
        cashierName = "Kasir",
        tableNumber = "-",
        customerName = "Tamu",
        refundMethod = "CASH",
        refundRestockOption = "RETURN_TO_STOCK",
      } = req.body;

      if (!orderId || !reason || !reason.trim()) {
        return res.status(400).json({ error: "Order ID dan alasan wajib disertakan." });
      }

      const targetOrder = !isDbConnected && offlineState
        ? (offlineState.orders || []).find((o: any) => o.id === orderId)
        : (await db.select().from(schema.orders).where(eq(schema.orders.id, orderId)).limit(1))[0];

      if (!targetOrder) {
        return res.status(404).json({ error: "Order tidak ditemukan." });
      }

      const reqValidation = validateApprovalRequestInput({
        type,
        orderStatus: targetOrder.status,
        orderTotalAmount: targetOrder.totalAmount,
        requestedAmount: amount,
      });
      if ("error" in reqValidation) {
        return res.status(400).json({ error: reqValidation.error });
      }

      const nowIso = new Date().toISOString();
      const requestId = crypto.randomUUID();

      const newRequest = {
        id: requestId,
        orderId,
        receiptNo: receiptNo || targetOrder.receiptNo,
        type: reqValidation.type,
        amount: reqValidation.normalizedAmount,
        reason: reason.trim(),
        cashierName,
        tableNumber,
        customerName,
        refundMethod,
        refundRestockOption,
        status: "PENDING",
        requestedAt: nowIso,
        respondedAt: null,
        respondedBy: null,
        responseNote: null,
      };

      if (!isDbConnected && offlineState) {
        offlineState.manager_approval_requests = offlineState.manager_approval_requests || [];
        offlineState.manager_approval_requests.unshift(newRequest);
        bumpDataVersion();
        return res.json({ success: true, request: newRequest });
      }

      await db.insert(schema.managerApprovalRequests).values(newRequest);
      bumpDataVersion();
      res.json({ success: true, request: newRequest });
    } catch (e: any) {
      console.error("Create approval request error:", e);
      res.status(500).json({ error: e?.message || "Failed to create approval request" });
    }
  });

  // 4d. Remote In-App Approval: Get Pending Requests (Untuk Dashboard Manager)
  app.get("/api/pos/approvals/pending", async (req, res) => {
    try {
      if (!(await requireAuth(req, res, ["SUPER_ADMIN", "OWNER", "MANAGER"]))) return;
      if (!isDbConnected && offlineState) {
        const list = (offlineState.manager_approval_requests || [])
          .filter((r: any) => r.status === "PENDING")
          .sort((a: any, b: any) => new Date(b.requestedAt).getTime() - new Date(a.requestedAt).getTime());
        return res.json(list);
      }

      const list = await db
        .select()
        .from(schema.managerApprovalRequests)
        .where(eq(schema.managerApprovalRequests.status, "PENDING"))
        .orderBy(desc(schema.managerApprovalRequests.requestedAt));

      res.json(list);
    } catch (e: any) {
      console.error("Get pending approvals error:", e);
      res.status(500).json({ error: e?.message || "Failed to get pending approvals" });
    }
  });

  // 4e. Remote In-App Approval: Get Single Request Status (Polling Kasir)
  app.get("/api/pos/approvals/:id/status", async (req, res) => {
    try {
      if (!(await requireAuth(req, res))) return;
      const { id } = req.params;

      if (!isDbConnected && offlineState) {
        const reqItem = (offlineState.manager_approval_requests || []).find((r: any) => r.id === id);
        if (!reqItem) return res.status(404).json({ error: "Permintaan otorisasi tidak ditemukan" });
        return res.json(reqItem);
      }

      const list = await db
        .select()
        .from(schema.managerApprovalRequests)
        .where(eq(schema.managerApprovalRequests.id, id))
        .limit(1);

      if (list.length === 0) {
        return res.status(404).json({ error: "Permintaan otorisasi tidak ditemukan" });
      }

      res.json(list[0]);
    } catch (e: any) {
      console.error("Get approval status error:", e);
      res.status(500).json({ error: e?.message || "Failed to get approval status" });
    }
  });

  // 4f. Remote In-App Approval: Get Approval History (Untuk Audit Log Dashboard)
  app.get("/api/pos/approvals/history", async (req, res) => {
    try {
      if (!(await requireAuth(req, res, ["SUPER_ADMIN", "OWNER", "MANAGER"]))) return;
      if (!isDbConnected && offlineState) {
        const history = (offlineState.manager_approval_requests || [])
          .filter((r: any) => r.status !== "PENDING")
          .sort((a: any, b: any) => new Date(b.respondedAt || b.requestedAt).getTime() - new Date(a.respondedAt || a.requestedAt).getTime())
          .slice(0, 30);
        return res.json(history);
      }

      const history = await db
        .select()
        .from(schema.managerApprovalRequests)
        .where(ne(schema.managerApprovalRequests.status, "PENDING"))
        .orderBy(desc(schema.managerApprovalRequests.requestedAt))
        .limit(30);

      res.json(history);
    } catch (e: any) {
      console.error("Get approval history error:", e);
      res.status(500).json({ error: e?.message || "Failed to get approval history" });
    }
  });

  // 4g. Remote In-App Approval: Manager Respond (APPROVE / REJECT)
  app.post("/api/pos/approvals/:id/respond", async (req, res) => {
    try {
      const { id } = req.params;
      let { action, responseNote = "" } = req.body;

      // Wajib memiliki sesi autentikasi aktif (tanpa token -> 401 Unauthorized)
      const authUser = await resolveAuthUser(req);
      if (!authUser) {
        return res.status(401).json({
          error: "Unauthorized: Sesi login diperlukan untuk merespons permintaan otorisasi.",
        });
      }

      if (authUser.isSuspended) {
        return res.status(403).json({
          error: "Forbidden: Akun Anda sedang ditangguhkan (suspended).",
        });
      }

      if (authUser.role === "OWNER") {
        return res.status(403).json({
          error: "Forbidden: Akun Owner berstatus Read-Only (Pengawasan). Persetujuan otorisasi operasional adalah wewenang Manager.",
        });
      }

      if (authUser.role !== "MANAGER" && authUser.role !== "SUPER_ADMIN") {
        return res.status(403).json({
          error: "Forbidden: Hanya Manager atau Super Admin yang berwenang memberikan otorisasi kasir.",
        });
      }

      const managerName = authUser.name || "Manager";

      if (action !== "APPROVE" && action !== "REJECT") {
        return res.status(400).json({ error: "Action harus APPROVE atau REJECT" });
      }

      const nowIso = new Date().toISOString();

      if (!isDbConnected && offlineState) {
        offlineState.stock_movements = offlineState.stock_movements || [];
        offlineState.cash_transactions = offlineState.cash_transactions || [];
        offlineState.sales_transactions = offlineState.sales_transactions || [];
        offlineState.audit_logs = offlineState.audit_logs || [];

        const reqItem = (offlineState.manager_approval_requests || []).find((r: any) => r.id === id);
        if (!reqItem) return res.status(404).json({ error: "Permintaan otorisasi tidak ditemukan" });
        if (reqItem.status !== "PENDING") {
          return res.status(400).json({ error: `Permintaan sudah diproses sebelumnya (${reqItem.status})` });
        }

        if (action === "REJECT") {
          reqItem.status = "REJECTED";
          reqItem.respondedAt = nowIso;
          reqItem.respondedBy = managerName;
          reqItem.responseNote = responseNote;
          bumpDataVersion();
          return res.json({ success: true, status: "REJECTED", message: "Permintaan ditolak" });
        }

        // Action is APPROVE -> Validasi order sebelum mengklaim & mengeksekusi
        const targetOrder = (offlineState.orders || []).find((o: any) => o.id === reqItem.orderId);
        if (!targetOrder) {
          return res.status(404).json({ error: "Order terkait tidak ditemukan" });
        }
        const approvalOrderPeriod = getLocalPeriodFromTimestamp(targetOrder.createdAt);
        const closedSetApprovalOffline = await getActiveClosedPeriodSet();
        if (approvalOrderPeriod && closedSetApprovalOffline.has(approvalOrderPeriod)) {
          return res.status(400).json({
            error: `Order berada pada periode tutup buku (${approvalOrderPeriod}) dan tidak dapat diproses.`,
          });
        }
        if (reqItem.type === "REFUND" && targetOrder.status !== "PAID") {
          return res.status(400).json({ error: `Order sudah tidak berstatus PAID (status saat ini: ${targetOrder.status})` });
        }
        if (
          reqItem.type === "VOID" &&
          (targetOrder.status === "VOID" || targetOrder.status === "CANCELLED" || targetOrder.status === "REFUNDED")
        ) {
          return res.status(400).json({ error: `Order sudah dalam status final (${targetOrder.status})` });
        }

        reqItem.status = "APPROVED";
        reqItem.respondedAt = nowIso;
        reqItem.respondedBy = managerName;
        reqItem.responseNote = responseNote;

        const items = (offlineState.order_items || []).filter((it: any) => it.orderId === targetOrder.id);

        if (reqItem.type === "REFUND") {
          const finalRefundAmount = resolveCappedRefundAmount(targetOrder.totalAmount, reqItem.amount);
          if (reqItem.refundRestockOption === "RETURN_TO_STOCK") {
            applyOfflineOrderStock(
              items,
              "RETURN",
              `Remote Refund #${targetOrder.receiptNo} (${reqItem.reason})`,
              managerName,
              targetOrder.id,
              nowIso
            );
          } else if (reqItem.refundRestockOption === "WASTE") {
            applyOfflineOrderStock(
              items,
              "WASTE",
              `Kerusakan Remote Refund #${targetOrder.receiptNo} (${reqItem.reason})`,
              managerName,
              targetOrder.id,
              nowIso
            );
          }

          const existingPayments = (offlineState.payments || []).filter((p: any) => p.orderId === targetOrder.id);
          const cashAccId = resolveOfflinePaymentAccount(
            reqItem.refundMethod || "CASH",
            existingPayments[0]?.cashAccountId,
            targetOrder.shiftId
          );
          offlineState.cash_transactions.push({
            id: crypto.randomUUID(),
            accountId: cashAccId,
            type: "CASH_OUT",
            date: nowIso,
            amount: finalRefundAmount,
            description: `Remote Refund ${reqItem.refundMethod || "CASH"} POS #${targetOrder.receiptNo}: ${reqItem.reason}`,
            category: "PENGELUARAN",
            referenceId: targetOrder.id,
          });

          targetOrder.status = "REFUNDED";
          targetOrder.refundReason = reqItem.reason;
          targetOrder.refundApprovedBy = managerName;
          targetOrder.refundAmount = finalRefundAmount;
          targetOrder.refundMethod = reqItem.refundMethod || "CASH";
          targetOrder.refundRestockOption = reqItem.refundRestockOption;
          targetOrder.refundAt = nowIso;
          targetOrder.updatedAt = nowIso;
        } else if (reqItem.type === "VOID") {
          if (targetOrder.status === "PAID") {
            applyOfflineOrderStock(
              items,
              "RETURN",
              `Remote VOID #${targetOrder.receiptNo} (${reqItem.reason})`,
              managerName,
              targetOrder.id,
              nowIso
            );
            const existingPayments = (offlineState.payments || []).filter((p: any) => p.orderId === targetOrder.id);
            for (const pay of existingPayments) {
              const payMethod = pay.paymentMethod || pay.method || "CASH";
              const accId =
                pay.cashAccountId ||
                resolveOfflinePaymentAccount(payMethod, undefined, targetOrder.shiftId);
              offlineState.cash_transactions.push({
                id: crypto.randomUUID(),
                accountId: accId,
                type: "CASH_OUT",
                date: nowIso,
                amount: Math.round(Number(pay.amount) || 0),
                description: `Remote VOID/Refund ${payMethod} POS #${targetOrder.receiptNo}: ${reqItem.reason}`,
                category: "PENGELUARAN",
                referenceId: targetOrder.id,
              });
            }
            offlineState.sales_transactions = offlineState.sales_transactions.filter(
              (st: any) => st.orderId !== targetOrder.id && st.importLogId !== `POS-${targetOrder.receiptNo}`
            );
            targetOrder.status = "VOID";
          } else {
            targetOrder.status = "CANCELLED";
          }
          targetOrder.voidReason = reqItem.reason;
          targetOrder.voidApprovedBy = managerName;
          targetOrder.updatedAt = nowIso;
        }

        offlineState.audit_logs.push({
          id: crypto.randomUUID(),
          userId: authUser.id,
          userName: managerName,
          action: reqItem.type,
          tableName: "orders",
          recordId: targetOrder.id,
          timestamp: nowIso,
        });

        bumpDataVersion();
        return res.json({ success: true, status: "APPROVED", message: `Permintaan ${reqItem.type} berhasil disetujui` });
      }

      // DB Connected mode
      const reqList = await db
        .select()
        .from(schema.managerApprovalRequests)
        .where(eq(schema.managerApprovalRequests.id, id))
        .limit(1);

      if (reqList.length === 0) {
        return res.status(404).json({ error: "Permintaan otorisasi tidak ditemukan" });
      }

      const reqItem = reqList[0];
      if (reqItem.status !== "PENDING") {
        return res.status(400).json({ error: `Permintaan sudah diproses sebelumnya (${reqItem.status})` });
      }

      if (action === "REJECT") {
        const rejectedRows = await db
          .update(schema.managerApprovalRequests)
          .set({
            status: "REJECTED",
            respondedAt: nowIso,
            respondedBy: managerName,
            responseNote: responseNote,
          })
          .where(and(eq(schema.managerApprovalRequests.id, id), eq(schema.managerApprovalRequests.status, "PENDING")))
          .returning();
        if (rejectedRows.length === 0) {
          return res.status(400).json({ error: "Permintaan sudah diproses sebelumnya" });
        }

        bumpDataVersion();
        return res.json({ success: true, status: "REJECTED", message: "Permintaan ditolak" });
      }

      // Action is APPROVE -> Atomik di dalam transaksi DB
      await db.transaction(async (tx) => {
        const claimedRequests = await tx
          .update(schema.managerApprovalRequests)
          .set({
            status: "APPROVED",
            respondedAt: nowIso,
            respondedBy: managerName,
            responseNote: responseNote,
          })
          .where(and(eq(schema.managerApprovalRequests.id, id), eq(schema.managerApprovalRequests.status, "PENDING")))
          .returning();
        if (claimedRequests.length === 0) {
          throw new Error("APPROVAL_ALREADY_PROCESSED");
        }

        const orderList = await tx.select().from(schema.orders).where(eq(schema.orders.id, reqItem.orderId)).limit(1);
        if (orderList.length === 0) {
          throw new Error("APPROVAL_ORDER_NOT_FOUND");
        }
        const targetOrder = orderList[0];
        const approvalOrderPeriod = getLocalPeriodFromTimestamp(targetOrder.createdAt);
        const closedSetApprovalDb = await getActiveClosedPeriodSet(tx);
        if (approvalOrderPeriod && closedSetApprovalDb.has(approvalOrderPeriod)) {
          throw new Error(`APPROVAL_ORDER_CLOSED_PERIOD:${approvalOrderPeriod}`);
        }
        const items = await tx.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, targetOrder.id));

        if (reqItem.type === "REFUND") {
          const finalRefundAmount = resolveCappedRefundAmount(targetOrder.totalAmount, reqItem.amount);

          const claimedOrder = await tx
            .update(schema.orders)
            .set({
              status: "REFUNDED",
              refundReason: reqItem.reason,
              refundApprovedBy: managerName,
              refundAmount: finalRefundAmount,
              refundMethod: reqItem.refundMethod || "CASH",
              refundAt: nowIso,
              refundRestockOption: reqItem.refundRestockOption,
              updatedAt: nowIso,
            })
            .where(and(eq(schema.orders.id, targetOrder.id), eq(schema.orders.status, "PAID")))
            .returning();
          if (claimedOrder.length === 0) {
            throw new Error("APPROVAL_ORDER_INVALID_STATE");
          }

          if (reqItem.refundRestockOption === "RETURN_TO_STOCK") {
            await applyDbOrderStock(
              tx,
              items,
              "RETURN",
              `Remote Refund #${targetOrder.receiptNo} (${reqItem.reason})`,
              managerName,
              targetOrder.id,
              nowIso
            );
          } else if (reqItem.refundRestockOption === "WASTE") {
            await applyDbOrderStock(
              tx,
              items,
              "WASTE",
              `Kerusakan Remote Refund #${targetOrder.receiptNo} (${reqItem.reason})`,
              managerName,
              targetOrder.id,
              nowIso
            );
          }

          const existingPayments = await tx.select().from(schema.payments).where(eq(schema.payments.orderId, targetOrder.id));
          const cashAccId = await resolveDbPaymentAccount(
            tx,
            reqItem.refundMethod || "CASH",
            existingPayments[0]?.cashAccountId,
            targetOrder.shiftId
          );

          await tx.insert(schema.cashTransactions).values({
            id: crypto.randomUUID(),
            accountId: cashAccId,
            type: "CASH_OUT",
            date: nowIso,
            amount: finalRefundAmount,
            description: `Remote Refund ${reqItem.refundMethod || "CASH"} POS #${targetOrder.receiptNo}: ${reqItem.reason}`,
            category: "PENGELUARAN",
            referenceId: targetOrder.id,
          });

          await tx.insert(schema.auditLogs).values({
            id: crypto.randomUUID(),
            userId: authUser.id,
            action: "REFUND",
            tableName: "orders",
            recordId: targetOrder.id,
            timestamp: nowIso,
          });
        } else if (reqItem.type === "VOID") {
          if (targetOrder.status === "VOID" || targetOrder.status === "CANCELLED" || targetOrder.status === "REFUNDED") {
            throw new Error("APPROVAL_ORDER_INVALID_STATE");
          }

          const wasPaid = targetOrder.status === "PAID";
          const nextVoidStatus = wasPaid ? "VOID" : "CANCELLED";
          const claimedOrder = await tx
            .update(schema.orders)
            .set({
              status: nextVoidStatus,
              voidReason: reqItem.reason,
              voidApprovedBy: managerName,
              updatedAt: nowIso,
            })
            .where(and(eq(schema.orders.id, targetOrder.id), eq(schema.orders.status, targetOrder.status)))
            .returning();
          if (claimedOrder.length === 0) {
            throw new Error("APPROVAL_ORDER_INVALID_STATE");
          }

          if (wasPaid) {
            await applyDbOrderStock(
              tx,
              items,
              "RETURN",
              `Remote VOID #${targetOrder.receiptNo} (${reqItem.reason})`,
              managerName,
              targetOrder.id,
              nowIso
            );

            const existingPayments = await tx.select().from(schema.payments).where(eq(schema.payments.orderId, targetOrder.id));
            for (const pay of existingPayments) {
              const payMethod = pay.paymentMethod || (pay as any).method || "CASH";
              const accId =
                pay.cashAccountId ||
                (await resolveDbPaymentAccount(tx, payMethod, undefined, targetOrder.shiftId));
              await tx.insert(schema.cashTransactions).values({
                id: crypto.randomUUID(),
                accountId: accId,
                type: "CASH_OUT",
                date: nowIso,
                amount: Math.round(Number(pay.amount) || 0),
                description: `Remote VOID/Refund ${payMethod} POS #${targetOrder.receiptNo}: ${reqItem.reason}`,
                category: "PENGELUARAN",
                referenceId: targetOrder.id,
              });
            }

            await tx
              .delete(schema.salesTransactions)
              .where(
                or(
                  eq(schema.salesTransactions.orderId, targetOrder.id),
                  eq(schema.salesTransactions.importLogId, `POS-${targetOrder.receiptNo}`)
                )
              );
          }

          await tx.insert(schema.auditLogs).values({
            id: crypto.randomUUID(),
            userId: authUser.id,
            action: "VOID",
            tableName: "orders",
            recordId: targetOrder.id,
            timestamp: nowIso,
          });
        }
      });

      bumpDataVersion();

      res.json({
        success: true,
        status: "APPROVED",
        message: `Permintaan ${reqItem.type} #${reqItem.receiptNo} berhasil disetujui`,
      });
    } catch (e: any) {
      if (e?.message === "APPROVAL_ALREADY_PROCESSED") {
        return res.status(400).json({ error: "Permintaan sudah diproses sebelumnya" });
      }
      if (e?.message === "APPROVAL_ORDER_NOT_FOUND") {
        return res.status(404).json({ error: "Order terkait tidak ditemukan" });
      }
      if (e?.message === "APPROVAL_ORDER_INVALID_STATE") {
        return res.status(400).json({ error: "Status order sudah berubah dan tidak memenuhi syarat untuk diproses" });
      }
      if (typeof e?.message === "string" && e.message.startsWith("APPROVAL_ORDER_CLOSED_PERIOD:")) {
        const closedP = e.message.slice("APPROVAL_ORDER_CLOSED_PERIOD:".length);
        return res.status(400).json({ error: `Order berada pada periode tutup buku (${closedP}) dan tidak dapat diproses.` });
      }
      console.error("Respond approval error:", e);
      res.status(500).json({ error: e?.message || "Failed to respond to approval" });
    }
  });

  // 5. Get Active Open Bills
  app.get("/api/pos/orders/active", async (req, res) => {
    try {
      if (!(await requireAuth(req, res))) return;
      if (!isDbConnected && offlineState) {
        const activeOrders = (offlineState.orders || [])
          .filter((o: any) => o.status === "OPEN")
          .sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

        const ordersWithItems = activeOrders.map((ord: any) => {
          const items = (offlineState.order_items || []).filter((it: any) => it.orderId === ord.id);
          return { ...ord, items };
        });

        return res.json(ordersWithItems);
      }

      const activeOrders = await db
        .select()
        .from(schema.orders)
        .where(eq(schema.orders.status, "OPEN"))
        .orderBy(desc(schema.orders.createdAt));

      const ordersWithItems = await Promise.all(
        activeOrders.map(async (ord) => {
          const items = await db
            .select()
            .from(schema.orderItems)
            .where(eq(schema.orderItems.orderId, ord.id));
          return { ...ord, items };
        })
      );

      res.json(ordersWithItems);
    } catch (e: any) {
      console.error("Fetch active orders error:", e);
      res.status(500).json({ error: e?.message || "Failed to fetch active orders" });
    }
  });

  // 6. Get POS Orders Today / History Summary (MUST be before /:id)
  app.get("/api/pos/orders/today", async (req, res) => {
    try {
      if (!(await requireAuth(req, res))) return;
      const todayLocal = getLocalDateString();
      const { startUtcIso, endUtcIso } = getLocalDayUtcBounds(todayLocal);

      if (!isDbConnected && offlineState) {
        const todayOrders = (offlineState.orders || [])
          .filter((o: any) => isTimestampOnLocalDate(o.createdAt, todayLocal))
          .sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

        const summary = calculateTodayOrderSummary(todayOrders);

        return res.json({
          date: todayLocal,
          ...summary,
          orders: todayOrders,
        });
      }

      const todayOrders = await db
        .select()
        .from(schema.orders)
        .where(
          and(
            gte(schema.orders.createdAt, startUtcIso),
            lte(schema.orders.createdAt, endUtcIso)
          )
        )
        .orderBy(desc(schema.orders.createdAt));

      const summary = calculateTodayOrderSummary(todayOrders);

      res.json({
        date: todayLocal,
        ...summary,
        orders: todayOrders,
      });
    } catch (e: any) {
      console.error("Fetch today orders error:", e);
      res.status(500).json({ error: e?.message || "Failed to fetch today orders" });
    }
  });

  // 6b. Get All POS Orders with Filters (MUST be before /:id)
  app.get("/api/pos/orders/all", async (req, res) => {
    try {
      if (!(await requireAuth(req, res, ["SUPER_ADMIN", "OWNER", "MANAGER", "FINANCE", "KASIR"]))) return;
      const { startDate, endDate, status } = req.query as {
        startDate?: string;
        endDate?: string;
        status?: string;
      };

      const getOrderLocalDate = (createdAt?: string | null) => {
        if (!createdAt) return "";
        if (/^\d{4}-\d{2}-\d{2}$/.test(createdAt)) return createdAt;
        const parsed = new Date(createdAt);
        return Number.isNaN(parsed.getTime()) ? createdAt.slice(0, 10) : getLocalDateString(parsed);
      };

      if (!isDbConnected && offlineState) {
        const allOrders = (offlineState.orders || [])
          .slice()
          .sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        const filteredOrders = allOrders.filter((ord: any) => {
          const ordDate = getOrderLocalDate(ord.createdAt);
          if (startDate && ordDate && ordDate < startDate) return false;
          if (endDate && ordDate && ordDate > endDate) return false;
          if (status && status !== "ALL" && ord.status !== status) return false;
          return true;
        });

        const ordersWithDetails = filteredOrders.slice(0, 200).map((ord: any) => {
          const items = (offlineState.order_items || []).filter((it: any) => it.orderId === ord.id);
          const payments = (offlineState.payments || []).filter((p: any) => p.orderId === ord.id);
          return { ...ord, items, payments };
        });

        const summary = calculateTodayOrderSummary(filteredOrders);
        let totalTax = 0;
        let totalDiscount = 0;

        for (const ord of filteredOrders) {
          if (ord.status === "PAID") {
            totalTax += Number(ord.taxAmount) || 0;
            totalDiscount += Number(ord.discountAmount) || 0;
          }
        }

        return res.json({
          orders: ordersWithDetails,
          totalCount: filteredOrders.length,
          paidCount: summary.paidCount,
          totalRevenue: summary.totalRevenue,
          refundTotal: summary.refundTotal,
          netRevenue: summary.netRevenue,
          totalTax,
          totalDiscount,
        });
      }

      const allOrders = await db.select().from(schema.orders).orderBy(desc(schema.orders.createdAt));

      const filteredOrders = allOrders.filter((ord) => {
        const ordDate = getOrderLocalDate(ord.createdAt);
        if (startDate && ordDate && ordDate < startDate) return false;
        if (endDate && ordDate && ordDate > endDate) return false;
        if (status && status !== "ALL" && ord.status !== status) return false;
        return true;
      });

      const ordersWithDetails = await Promise.all(
        filteredOrders.slice(0, 200).map(async (ord) => {
          const items = await db
            .select()
            .from(schema.orderItems)
            .where(eq(schema.orderItems.orderId, ord.id));
          const payments = await db
            .select()
            .from(schema.payments)
            .where(eq(schema.payments.orderId, ord.id));
          return { ...ord, items, payments };
        })
      );

      const summary = calculateTodayOrderSummary(filteredOrders);
      let totalTax = 0;
      let totalDiscount = 0;

      for (const ord of filteredOrders) {
        if (ord.status === "PAID") {
          totalTax += Number(ord.taxAmount) || 0;
          totalDiscount += Number(ord.discountAmount) || 0;
        }
      }

      res.json({
        orders: ordersWithDetails,
        totalCount: filteredOrders.length,
        paidCount: summary.paidCount,
        totalRevenue: summary.totalRevenue,
        refundTotal: summary.refundTotal,
        netRevenue: summary.netRevenue,
        totalTax,
        totalDiscount,
      });
    } catch (e: any) {
      console.error("Fetch all POS orders error:", e);
      res.status(500).json({ error: e?.message || "Failed to fetch all orders" });
    }
  });

  // 7. Get Order Details by ID (for receipt reprint or detail view)
  app.get("/api/pos/orders/:id", async (req, res) => {
    try {
      if (!(await requireAuth(req, res))) return;
      if (!isDbConnected && offlineState) {
        const ord = (offlineState.orders || []).find((o: any) => o.id === req.params.id);
        if (!ord) {
          return res.status(404).json({ error: "Order tidak ditemukan" });
        }
        const items = (offlineState.order_items || []).filter((it: any) => it.orderId === req.params.id);
        const payments = (offlineState.payments || []).filter((p: any) => p.orderId === req.params.id);
        return res.json({ order: ord, items, payments });
      }

      const orderList = await db.select().from(schema.orders).where(eq(schema.orders.id, req.params.id)).limit(1);
      if (orderList.length === 0) {
        return res.status(404).json({ error: "Order tidak ditemukan" });
      }
      const items = await db.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, req.params.id));
      const payments = await db.select().from(schema.payments).where(eq(schema.payments.orderId, req.params.id));
      res.json({ order: orderList[0], items, payments });
    } catch (e: any) {
      res.status(500).json({ error: e?.message || "Failed to fetch order details" });
    }
  });

  // 8. POS Printers Configuration API
  app.get("/api/pos/printers", async (req, res) => {
    try {
      if (!(await requireAuth(req, res))) return;
      if (!isDbConnected && offlineState) {
        return res.json(offlineState.pos_printers || []);
      }
      const printers = await db.select().from(schema.posPrinters);
      res.json(printers);
    } catch (e: any) {
      res.status(500).json({ error: e?.message || "Failed to fetch printers" });
    }
  });

  app.post("/api/pos/printers", async (req, res) => {
    try {
      if (!(await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "KASIR"]))) return;
      const {
        id = crypto.randomUUID(),
        name,
        connectionType = "LAN",
        targetStation = "BAR",
        ipAddress,
        port = 9100,
        macAddress,
        paperWidth = "80mm",
        isActive = true,
      } = req.body;

      if (!name || !String(name).trim()) {
        return res.status(400).json({ error: "Nama printer wajib diisi" });
      }

      if (!isDbConnected && offlineState) {
        offlineState.pos_printers = offlineState.pos_printers || [];
        const existingIdx = offlineState.pos_printers.findIndex((p: any) => p.id === id);
        const printerRecord = {
          id,
          name,
          connectionType,
          targetStation,
          ipAddress: ipAddress || null,
          port: Number(port) || 9100,
          macAddress: macAddress || null,
          paperWidth,
          isActive: Boolean(isActive),
          createdAt:
            existingIdx >= 0 ? offlineState.pos_printers[existingIdx].createdAt : new Date().toISOString(),
        };
        if (existingIdx >= 0) {
          offlineState.pos_printers[existingIdx] = printerRecord;
        } else {
          offlineState.pos_printers.push(printerRecord);
        }
        bumpDataVersion();
        return res.json({ success: true, message: "Printer configuration saved", printer: printerRecord });
      }

      const existing = await db.select().from(schema.posPrinters).where(eq(schema.posPrinters.id, id)).limit(1);

      if (existing.length > 0) {
        await db
          .update(schema.posPrinters)
          .set({
            name,
            connectionType,
            targetStation,
            ipAddress: ipAddress || null,
            port: Number(port) || 9100,
            macAddress: macAddress || null,
            paperWidth,
            isActive: Boolean(isActive),
          })
          .where(eq(schema.posPrinters.id, id));
      } else {
        await db.insert(schema.posPrinters).values({
          id,
          name,
          connectionType,
          targetStation,
          ipAddress: ipAddress || null,
          port: Number(port) || 9100,
          macAddress: macAddress || null,
          paperWidth,
          isActive: Boolean(isActive),
          createdAt: new Date().toISOString(),
        });
      }

      bumpDataVersion();
      res.json({ success: true, message: "Printer configuration saved" });
    } catch (e: any) {
      res.status(500).json({ error: e?.message || "Failed to save printer" });
    }
  });

  // ─── Kitchen Display System (KDS) API ──────────────────────────────────────

}
