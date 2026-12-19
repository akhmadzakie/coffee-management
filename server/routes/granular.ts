import type express from "express";
import crypto from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../../src/db/db.ts";
import * as schema from "../../src/db/schema.ts";
import {
  getLocalPeriodFromTimestamp,
  evaluateSyncVersionConflict,
} from "../../src/utils/syncSanitizers.ts";
import { sanitizeCashTransaction, sanitizeStockMovement } from "../sanitizers.ts";
import type { ServerContext } from "../context.ts";

function computeAdjustedStock(currentStock: number, type: string, quantity: number): number {
  const cur = Number(currentStock) || 0;
  const qty = Number(quantity) || 0;
  const upperType = String(type || "").toUpperCase();
  let next = cur;
  if (upperType === "IN" || upperType === "RETURN") {
    next = cur + qty;
  } else if (upperType === "OUT" || upperType === "WASTE" || upperType === "USAGE") {
    next = cur - qty;
  } else if (upperType === "ADJUSTMENT") {
    next = qty;
  }
  return Math.max(0, Number(next.toFixed(4)));
}

function computeReversedStock(currentStock: number, type: string, quantity: number): number {
  const cur = Number(currentStock) || 0;
  const qty = Number(quantity) || 0;
  const upperType = String(type || "").toUpperCase();
  let next = cur;
  if (upperType === "IN" || upperType === "RETURN") {
    next = cur - qty;
  } else if (upperType === "OUT" || upperType === "WASTE" || upperType === "USAGE") {
    next = cur + qty;
  }
  return Math.max(0, Number(next.toFixed(4)));
}

export function registerGranularRoutes(app: express.Express, ctx: ServerContext) {
  const {
    isDbConnected,
    offlineState,
    getServerDataVersion,
    bumpDataVersion,
    requireAuth,
    getActiveClosedPeriodSet,
  } = ctx;

  // 1. Atomic Create/Upsert Single Cash Transaction
  app.post("/api/v2/cash-transactions", async (req, res) => {
    try {
      const requestUser = await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "FINANCE"]);
      if (!requestUser) return;

      const conflict = evaluateSyncVersionConflict({
        expectedVersion: req.body?.expectedVersion,
        strictConflictCheck: req.body?.strictConflictCheck,
        currentVersion: getServerDataVersion(),
      });
      if (conflict.hasConflict) {
        return res.status(409).json({
          error: "Konflik versi data: perangkat lain telah memperbarui data lebih baru. Muat ulang sinkronisasi.",
          conflict: true,
          serverVersion: conflict.currentVersion,
        });
      }

      const rawRecord = req.body?.record ?? req.body;
      if (!rawRecord || typeof rawRecord !== "object") {
        return res.status(400).json({ error: "Payload transaksi kas tidak valid." });
      }
      const sanitized = sanitizeCashTransaction(rawRecord);
      const targetPeriod = getLocalPeriodFromTimestamp(sanitized.date);
      const closedSet = await getActiveClosedPeriodSet();
      if (targetPeriod && closedSet.has(targetPeriod)) {
        return res.status(400).json({
          error: `Periode ${targetPeriod} sudah ditutup buku. Tidak dapat menambahkan transaksi kas pada periode tersebut.`,
        });
      }

      const nowIso = new Date().toISOString();
      const auditEntry = {
        id: crypto.randomUUID(),
        userId: String(requestUser.id),
        action: "CREATE",
        tableName: "cash_transactions",
        recordId: sanitized.id,
        timestamp: nowIso,
      };

      if (!isDbConnected && offlineState) {
        offlineState.cash_transactions = offlineState.cash_transactions || [];
        offlineState.audit_logs = offlineState.audit_logs || [];
        const existingIdx = offlineState.cash_transactions.findIndex(
          (t: any) => String(t.id) === sanitized.id
        );
        if (existingIdx >= 0) {
          offlineState.cash_transactions[existingIdx] = sanitized;
          auditEntry.action = "UPDATE";
        } else {
          offlineState.cash_transactions.push(sanitized);
        }
        offlineState.audit_logs.push(auditEntry);
        bumpDataVersion();
        return res.json({ success: true, record: sanitized, v: getServerDataVersion() });
      }

      await db.transaction(async (tx) => {
        await tx
          .insert(schema.cashTransactions)
          .values([sanitized])
          .onConflictDoUpdate({
            target: schema.cashTransactions.id,
            set: {
              accountId: sanitized.accountId,
              type: sanitized.type,
              date: sanitized.date,
              amount: sanitized.amount,
              description: sanitized.description,
              category: sanitized.category,
              categoryId: sanitized.categoryId,
              referenceId: sanitized.referenceId,
              vendorName: sanitized.vendorName,
              receiptNo: sanitized.receiptNo,
              paymentMethod: sanitized.paymentMethod,
              itemsJson: sanitized.itemsJson,
            },
          });
        await tx.insert(schema.auditLogs).values(auditEntry);
      });

      bumpDataVersion();
      return res.json({ success: true, record: sanitized, v: getServerDataVersion() });
    } catch (err: any) {
      console.error("POST /api/v2/cash-transactions error:", err);
      return res.status(500).json({ error: err?.message || "Gagal menyimpan transaksi kas." });
    }
  });

  // 2. Atomic Update Single Cash Transaction
  app.put("/api/v2/cash-transactions/:id", async (req, res) => {
    try {
      const requestUser = await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "FINANCE"]);
      if (!requestUser) return;

      const conflict = evaluateSyncVersionConflict({
        expectedVersion: req.body?.expectedVersion,
        strictConflictCheck: req.body?.strictConflictCheck,
        currentVersion: getServerDataVersion(),
      });
      if (conflict.hasConflict) {
        return res.status(409).json({
          error: "Konflik versi data: perangkat lain telah memperbarui data lebih baru. Muat ulang sinkronisasi.",
          conflict: true,
          serverVersion: conflict.currentVersion,
        });
      }

      const id = String(req.params.id || "").trim();
      if (!id) return res.status(400).json({ error: "ID transaksi kas wajib diisi." });

      const rawRecord = req.body?.record ?? req.body;
      const nowIso = new Date().toISOString();
      const closedSet = await getActiveClosedPeriodSet();

      if (!isDbConnected && offlineState) {
        offlineState.cash_transactions = offlineState.cash_transactions || [];
        offlineState.audit_logs = offlineState.audit_logs || [];
        const existingIdx = offlineState.cash_transactions.findIndex((t: any) => String(t.id) === id);
        if (existingIdx < 0) {
          return res.status(404).json({ error: "Transaksi kas tidak ditemukan." });
        }
        const existing = offlineState.cash_transactions[existingIdx];
        const posOrderIds = new Set((offlineState.orders || []).map((o: any) => String(o.id)));
        if (existing.referenceId && posOrderIds.has(String(existing.referenceId))) {
          return res.status(400).json({
            error: "Transaksi kas yang terhubung ke order POS tidak dapat diubah secara manual.",
          });
        }
        const updated = sanitizeCashTransaction({ ...existing, ...rawRecord, id });
        const oldPeriod = getLocalPeriodFromTimestamp(existing.date);
        const newPeriod = getLocalPeriodFromTimestamp(updated.date);
        if ((oldPeriod && closedSet.has(oldPeriod)) || (newPeriod && closedSet.has(newPeriod))) {
          return res.status(400).json({
            error: `Transaksi berada atau dipindahkan ke periode tutup buku (${oldPeriod && closedSet.has(oldPeriod) ? oldPeriod : newPeriod}).`,
          });
        }
        offlineState.cash_transactions[existingIdx] = updated;
        offlineState.audit_logs.push({
          id: crypto.randomUUID(),
          userId: String(requestUser.id),
          action: "UPDATE",
          tableName: "cash_transactions",
          recordId: id,
          timestamp: nowIso,
        });
        bumpDataVersion();
        return res.json({ success: true, record: updated, v: getServerDataVersion() });
      }

      const result = await db.transaction(async (tx) => {
        const existingRows = await tx
          .select()
          .from(schema.cashTransactions)
          .where(eq(schema.cashTransactions.id, id))
          .limit(1);
        const existing = existingRows[0];
        if (!existing) {
          return { status: 404 as const, error: "Transaksi kas tidak ditemukan." };
        }
        if (existing.referenceId) {
          const posRows = await tx
            .select({ id: schema.orders.id })
            .from(schema.orders)
            .where(eq(schema.orders.id, String(existing.referenceId)))
            .limit(1);
          if (posRows.length > 0) {
            return {
              status: 400 as const,
              error: "Transaksi kas yang terhubung ke order POS tidak dapat diubah secara manual.",
            };
          }
        }
        const updated = sanitizeCashTransaction({ ...existing, ...rawRecord, id });
        const oldPeriod = getLocalPeriodFromTimestamp(existing.date);
        const newPeriod = getLocalPeriodFromTimestamp(updated.date);
        if ((oldPeriod && closedSet.has(oldPeriod)) || (newPeriod && closedSet.has(newPeriod))) {
          return {
            status: 400 as const,
            error: `Transaksi berada atau dipindahkan ke periode tutup buku (${oldPeriod && closedSet.has(oldPeriod) ? oldPeriod : newPeriod}).`,
          };
        }
        await tx
          .update(schema.cashTransactions)
          .set({
            accountId: updated.accountId,
            type: updated.type,
            date: updated.date,
            amount: updated.amount,
            description: updated.description,
            category: updated.category,
            categoryId: updated.categoryId,
            referenceId: updated.referenceId,
            vendorName: updated.vendorName,
            receiptNo: updated.receiptNo,
            paymentMethod: updated.paymentMethod,
            itemsJson: updated.itemsJson,
          })
          .where(eq(schema.cashTransactions.id, id));
        await tx.insert(schema.auditLogs).values({
          id: crypto.randomUUID(),
          userId: String(requestUser.id),
          action: "UPDATE",
          tableName: "cash_transactions",
          recordId: id,
          timestamp: nowIso,
        });
        return { status: 200 as const, record: updated };
      });

      if ("error" in result) {
        return res.status(result.status).json({ error: result.error });
      }
      bumpDataVersion();
      return res.json({ success: true, record: result.record, v: getServerDataVersion() });
    } catch (err: any) {
      console.error("PUT /api/v2/cash-transactions/:id error:", err);
      return res.status(500).json({ error: err?.message || "Gagal memperbarui transaksi kas." });
    }
  });

  // 3. Atomic Delete Single Cash Transaction + Reversal Linked Stock Movements
  app.delete("/api/v2/cash-transactions/:id", async (req, res) => {
    try {
      const requestUser = await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "FINANCE"]);
      if (!requestUser) return;

      const id = String(req.params.id || "").trim();
      if (!id) return res.status(400).json({ error: "ID transaksi kas wajib diisi." });
      const nowIso = new Date().toISOString();
      const closedSet = await getActiveClosedPeriodSet();

      if (!isDbConnected && offlineState) {
        offlineState.cash_transactions = offlineState.cash_transactions || [];
        offlineState.stock_movements = offlineState.stock_movements || [];
        offlineState.ingredients = offlineState.ingredients || [];
        offlineState.audit_logs = offlineState.audit_logs || [];

        const existingIdx = offlineState.cash_transactions.findIndex((t: any) => String(t.id) === id);
        if (existingIdx < 0) {
          return res.status(404).json({ error: "Transaksi kas tidak ditemukan." });
        }
        const existing = offlineState.cash_transactions[existingIdx];
        const posOrderIds = new Set((offlineState.orders || []).map((o: any) => String(o.id)));
        if (existing.referenceId && posOrderIds.has(String(existing.referenceId))) {
          return res.status(400).json({
            error: "Transaksi kas yang terhubung ke order POS tidak dapat dihapus secara manual.",
          });
        }
        const existingPeriod = getLocalPeriodFromTimestamp(existing.date);
        if (existingPeriod && closedSet.has(existingPeriod)) {
          return res.status(400).json({
            error: `Transaksi kas berada pada periode tutup buku (${existingPeriod}) dan tidak dapat dihapus.`,
          });
        }

        const linkedMovements = offlineState.stock_movements.filter(
          (m: any) => String(m.referenceId || "") === id
        );
        for (const mov of linkedMovements) {
          const ing = offlineState.ingredients.find((i: any) => String(i.id) === String(mov.ingredientId));
          if (ing) {
            ing.currentStock = computeReversedStock(ing.currentStock, mov.type, mov.quantity);
          }
        }
        offlineState.stock_movements = offlineState.stock_movements.filter(
          (m: any) => String(m.referenceId || "") !== id
        );
        offlineState.cash_transactions.splice(existingIdx, 1);
        offlineState.audit_logs.push({
          id: crypto.randomUUID(),
          userId: String(requestUser.id),
          action: "DELETE",
          tableName: "cash_transactions",
          recordId: id,
          timestamp: nowIso,
        });
        bumpDataVersion();
        return res.json({
          success: true,
          deletedId: id,
          reversedMovements: linkedMovements.length,
          v: getServerDataVersion(),
        });
      }

      const result = await db.transaction(async (tx) => {
        const existingRows = await tx
          .select()
          .from(schema.cashTransactions)
          .where(eq(schema.cashTransactions.id, id))
          .limit(1);
        const existing = existingRows[0];
        if (!existing) {
          return { status: 404 as const, error: "Transaksi kas tidak ditemukan." };
        }
        if (existing.referenceId) {
          const posRows = await tx
            .select({ id: schema.orders.id })
            .from(schema.orders)
            .where(eq(schema.orders.id, String(existing.referenceId)))
            .limit(1);
          if (posRows.length > 0) {
            return {
              status: 400 as const,
              error: "Transaksi kas yang terhubung ke order POS tidak dapat dihapus secara manual.",
            };
          }
        }
        const existingPeriod = getLocalPeriodFromTimestamp(existing.date);
        if (existingPeriod && closedSet.has(existingPeriod)) {
          return {
            status: 400 as const,
            error: `Transaksi kas berada pada periode tutup buku (${existingPeriod}) dan tidak dapat dihapus.`,
          };
        }

        const linkedMovements = await tx
          .select()
          .from(schema.stockMovements)
          .where(eq(schema.stockMovements.referenceId, id));
        for (const mov of linkedMovements) {
          const ingRows = await tx
            .select()
            .from(schema.ingredients)
            .where(eq(schema.ingredients.id, String(mov.ingredientId)))
            .limit(1);
          const ing = ingRows[0];
          if (ing) {
            const nextStock = computeReversedStock(ing.currentStock, mov.type, mov.quantity);
            await tx
              .update(schema.ingredients)
              .set({ currentStock: nextStock })
              .where(eq(schema.ingredients.id, ing.id));
          }
        }
        if (linkedMovements.length > 0) {
          await tx.delete(schema.stockMovements).where(eq(schema.stockMovements.referenceId, id));
        }
        await tx.delete(schema.cashTransactions).where(eq(schema.cashTransactions.id, id));
        await tx.insert(schema.auditLogs).values({
          id: crypto.randomUUID(),
          userId: String(requestUser.id),
          action: "DELETE",
          tableName: "cash_transactions",
          recordId: id,
          timestamp: nowIso,
        });
        return { status: 200 as const, reversedMovements: linkedMovements.length };
      });

      if ("error" in result) {
        return res.status(result.status).json({ error: result.error });
      }
      bumpDataVersion();
      return res.json({
        success: true,
        deletedId: id,
        reversedMovements: result.reversedMovements,
        v: getServerDataVersion(),
      });
    } catch (err: any) {
      console.error("DELETE /api/v2/cash-transactions/:id error:", err);
      return res.status(500).json({ error: err?.message || "Gagal menghapus transaksi kas." });
    }
  });

  // 4. Atomic Create Stock Movement + Update Ingredient Stock
  app.post("/api/v2/stock-movements", async (req, res) => {
    try {
      const requestUser = await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "FINANCE", "LEADER"]);
      if (!requestUser) return;

      const rawMovement = req.body?.movement ?? req.body;
      if (!rawMovement || typeof rawMovement !== "object" || !rawMovement.ingredientId) {
        return res.status(400).json({ error: "Data mutasi stok dan ingredientId wajib diisi." });
      }
      const movement = sanitizeStockMovement(rawMovement);
      const movPeriod = getLocalPeriodFromTimestamp(movement.date);
      const closedSet = await getActiveClosedPeriodSet();
      if (movPeriod && closedSet.has(movPeriod)) {
        return res.status(400).json({
          error: `Periode ${movPeriod} sudah ditutup buku. Tidak dapat mencatat mutasi stok pada periode tersebut.`,
        });
      }
      const nowIso = new Date().toISOString();

      if (!isDbConnected && offlineState) {
        offlineState.stock_movements = offlineState.stock_movements || [];
        offlineState.ingredients = offlineState.ingredients || [];
        offlineState.audit_logs = offlineState.audit_logs || [];
        const ing = offlineState.ingredients.find(
          (i: any) => String(i.id) === String(movement.ingredientId)
        );
        if (ing) {
          ing.currentStock = computeAdjustedStock(ing.currentStock, movement.type, movement.quantity);
        }
        offlineState.stock_movements.push(movement);
        offlineState.audit_logs.push({
          id: crypto.randomUUID(),
          userId: String(requestUser.id),
          action: "CREATE",
          tableName: "stock_movements",
          recordId: movement.id,
          timestamp: nowIso,
        });
        bumpDataVersion();
        return res.json({
          success: true,
          movement,
          ingredient: ing || null,
          v: getServerDataVersion(),
        });
      }

      const updatedIngredient = await db.transaction(async (tx) => {
        const ingRows = await tx
          .select()
          .from(schema.ingredients)
          .where(eq(schema.ingredients.id, String(movement.ingredientId)))
          .limit(1);
        const ing = ingRows[0] || null;
        let nextIng = ing;
        if (ing) {
          const nextStock = computeAdjustedStock(ing.currentStock, movement.type, movement.quantity);
          await tx
            .update(schema.ingredients)
            .set({ currentStock: nextStock })
            .where(eq(schema.ingredients.id, ing.id));
          nextIng = { ...ing, currentStock: nextStock };
        }
        await tx.insert(schema.stockMovements).values([movement]);
        await tx.insert(schema.auditLogs).values({
          id: crypto.randomUUID(),
          userId: String(requestUser.id),
          action: "CREATE",
          tableName: "stock_movements",
          recordId: movement.id,
          timestamp: nowIso,
        });
        return nextIng;
      });

      bumpDataVersion();
      return res.json({
        success: true,
        movement,
        ingredient: updatedIngredient,
        v: getServerDataVersion(),
      });
    } catch (err: any) {
      console.error("POST /api/v2/stock-movements error:", err);
      return res.status(500).json({ error: err?.message || "Gagal mencatat mutasi stok." });
    }
  });

  // 5. Atomic Payroll Status Transition (DRAFT -> APPROVED -> PAID)
  app.patch("/api/v2/payroll/:id/status", async (req, res) => {
    try {
      const requestUser = await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "FINANCE"]);
      if (!requestUser) return;

      const id = String(req.params.id || "").trim();
      const targetStatus = String(req.body?.status || "").trim().toUpperCase();
      if (targetStatus !== "APPROVED" && targetStatus !== "PAID") {
        return res.status(400).json({ error: "Status target payroll wajib APPROVED atau PAID." });
      }
      const nowIso = new Date().toISOString();
      const closedSet = await getActiveClosedPeriodSet();

      if (!isDbConnected && offlineState) {
        offlineState.payroll_records = offlineState.payroll_records || [];
        offlineState.audit_logs = offlineState.audit_logs || [];
        const existingIdx = offlineState.payroll_records.findIndex((p: any) => String(p.id) === id);
        if (existingIdx < 0) {
          return res.status(404).json({ error: "Slip gaji tidak ditemukan." });
        }
        const existing = offlineState.payroll_records[existingIdx];
        if (String(existing.period || "").trim() && closedSet.has(String(existing.period).trim())) {
          return res.status(400).json({
            error: `Slip gaji berada pada periode tutup buku (${existing.period}) dan tidak dapat diubah.`,
          });
        }
        if (existing.status === "PAID") {
          return res.status(400).json({
            error: "Slip gaji yang sudah berstatus PAID bersifat final dan tidak dapat diubah.",
          });
        }
        const updated = {
          ...existing,
          status: targetStatus,
          ...(targetStatus === "APPROVED"
            ? { approvedBy: requestUser.name || requestUser.role, approvedAt: nowIso }
            : {}),
          ...(targetStatus === "PAID"
            ? {
                paidDate: String(req.body?.paidDate || nowIso),
                paidVia: req.body?.paidVia ? String(req.body.paidVia) : existing.paidVia || null,
              }
            : {}),
        };
        offlineState.payroll_records[existingIdx] = updated;
        offlineState.audit_logs.push({
          id: crypto.randomUUID(),
          userId: String(requestUser.id),
          action: `PAYROLL_${targetStatus}`,
          tableName: "payroll_records",
          recordId: id,
          timestamp: nowIso,
        });
        bumpDataVersion();
        return res.json({ success: true, record: updated, v: getServerDataVersion() });
      }

      const result = await db.transaction(async (tx) => {
        const existingRows = await tx
          .select()
          .from(schema.payrollRecords)
          .where(eq(schema.payrollRecords.id, id))
          .limit(1);
        const existing = existingRows[0];
        if (!existing) {
          return { status: 404 as const, error: "Slip gaji tidak ditemukan." };
        }
        if (String(existing.period || "").trim() && closedSet.has(String(existing.period).trim())) {
          return {
            status: 400 as const,
            error: `Slip gaji berada pada periode tutup buku (${existing.period}) dan tidak dapat diubah.`,
          };
        }
        if (existing.status === "PAID") {
          return {
            status: 400 as const,
            error: "Slip gaji yang sudah berstatus PAID bersifat final dan tidak dapat diubah.",
          };
        }
        const patchFields: Record<string, any> = { status: targetStatus };
        if (targetStatus === "APPROVED") {
          patchFields.approvedBy = requestUser.name || requestUser.role;
          patchFields.approvedAt = nowIso;
        }
        if (targetStatus === "PAID") {
          patchFields.paidDate = String(req.body?.paidDate || nowIso);
          if (req.body?.paidVia) {
            patchFields.paidVia = String(req.body.paidVia);
          }
        }
        await tx
          .update(schema.payrollRecords)
          .set(patchFields)
          .where(eq(schema.payrollRecords.id, id));
        await tx.insert(schema.auditLogs).values({
          id: crypto.randomUUID(),
          userId: String(requestUser.id),
          action: `PAYROLL_${targetStatus}`,
          tableName: "payroll_records",
          recordId: id,
          timestamp: nowIso,
        });
        return { status: 200 as const, record: { ...existing, ...patchFields } };
      });

      if ("error" in result) {
        return res.status(result.status).json({ error: result.error });
      }
      bumpDataVersion();
      return res.json({ success: true, record: result.record, v: getServerDataVersion() });
    } catch (err: any) {
      console.error("PATCH /api/v2/payroll/:id/status error:", err);
      return res.status(500).json({ error: err?.message || "Gagal memperbarui status slip gaji." });
    }
  });
}
