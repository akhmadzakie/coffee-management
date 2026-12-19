import type express from "express";
import crypto from "crypto";
import { eq, ne, notInArray } from "drizzle-orm";
import { db } from "../../src/db/db.ts";
import * as schema from "../../src/db/schema.ts";
import { getLocalDateString, getLocalPeriodString, DEFAULT_STORE_TIMEZONE } from "../../src/utils/dateUtils.ts";
import { isNonOperationalCashTransaction } from "../../src/utils/financeMetrics.ts";
import {
  CLEANING_CONFIRM_PHRASE,
  CORE_EXPENSE_CATEGORY_IDS,
  CLEANING_GROUP_DEFINITIONS,
  parseCleaningGroups,
  extractCleaningMetaFromSettings,
  validateClientSetupPayload,
  buildCleaningSummary,
} from "../../src/utils/dataCleaning.ts";
import {
  initialSettings,
  initialUsers,
  defaultCategories,
} from "../seeds.ts";
import {
  sanitizeUser,
  sanitizeUserForInsert,
  sanitizeCashAccount,
  sanitizeSettings,
  sanitizeExpenseCategory,
} from "../sanitizers.ts";
import type { ServerContext } from "../context.ts";

export function registerAdminRoutes(app: express.Express, ctx: ServerContext) {
  const {
    isDbConnected,
    offlineState,
    bumpDataVersion,
    pinVerifyLimiter,
    resolveAuthUser,
    requireAuth,
    requireSuperAdminAuth,
    verifyPosPin,
    getDatabaseTableCounts,
  } = ctx;

  // ─── Dashboard Summary API ─────────────────────────────────────────────────
  app.get("/api/dashboard/summary", async (req, res) => {
    try {
      if (!(await requireAuth(req, res, ["SUPER_ADMIN", "OWNER", "MANAGER", "FINANCE"]))) return;
      const now = new Date();
      const currentPeriod = getLocalPeriodString(now);
      const [curYear, curMonth] = currentPeriod.split("-").map(Number);
      const prevYear = curMonth === 1 ? curYear - 1 : curYear;
      const prevMonthNum = curMonth === 1 ? 12 : curMonth - 1;
      const prevPeriod = `${prevYear}-${String(prevMonthNum).padStart(2, "0")}`;
      const todayLocal = getLocalDateString(now);
      const thirtyDaysLater = getLocalDateString(new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000));

      let transactions: any[] = [];
      let employees: any[] = [];
      let ingredients: any[] = [];
      let payrolls: any[] = [];
      let expenseCategories: any[] = [];

      if (!isDbConnected && offlineState) {
        transactions = offlineState.cash_transactions || [];
        employees = offlineState.employees || [];
        ingredients = offlineState.ingredients || [];
        payrolls = offlineState.payroll_records || [];
        expenseCategories = offlineState.expense_categories || [];
      } else {
        [transactions, employees, ingredients, payrolls, expenseCategories] = await Promise.all([
          db.select().from(schema.cashTransactions),
          db.select().from(schema.employees),
          db.select().from(schema.ingredients),
          db.select().from(schema.payrollRecords),
          db.select().from(schema.expenseCategories),
        ]);
      }

      const getTxPeriod = (rawDate?: string) => {
        if (!rawDate) return "";
        if (/^\d{4}-\d{2}(-\d{2})?$/.test(rawDate)) return rawDate.slice(0, 7);
        const d = new Date(rawDate);
        return Number.isNaN(d.getTime()) ? rawDate.slice(0, 7) : getLocalPeriodString(d);
      };

      const operationalTransactions = transactions.filter((t) => !isNonOperationalCashTransaction(t));
      const currentTx = operationalTransactions.filter((t) => getTxPeriod(t.date) === currentPeriod);
      const prevTx = operationalTransactions.filter((t) => getTxPeriod(t.date) === prevPeriod);

      const sumIn = (txs: any[]) => txs.filter((t) => t.type === "CASH_IN").reduce((s, t) => s + (Number(t.amount) || 0), 0);
      const sumOut = (txs: any[]) => txs.filter((t) => t.type === "CASH_OUT").reduce((s, t) => s + (Number(t.amount) || 0), 0);

      const currentRevenue = sumIn(currentTx);
      const currentExpense = sumOut(currentTx);
      const prevRevenue = sumIn(prevTx);
      const prevExpense = sumOut(prevTx);

      const expenseBreakdown = expenseCategories
        .filter((c) => !c.parentId)
        .map((cat) => {
          const childIds = expenseCategories.filter((c) => c.parentId === cat.id).map((c) => c.id);
          const allIds = [cat.id, ...childIds];
          const total = currentTx
            .filter((t) => t.type === "CASH_OUT" && t.categoryId && allIds.includes(t.categoryId))
            .reduce((s, t) => s + (Number(t.amount) || 0), 0);
          return { categoryId: cat.id, name: cat.name, color: cat.color, total };
        })
        .filter((b) => b.total > 0)
        .sort((a, b) => b.total - a.total);

      const lowStockCount = ingredients.filter((i) => Number(i.currentStock) <= Number(i.minStock)).length;

      const activeEmployeeCount = employees.filter((e) => e.status === "AKTIF").length;
      const expiringContracts = employees.filter(
        (e) => e.endDate && e.endDate <= thirtyDaysLater && e.endDate >= todayLocal
      ).length;

      const currentPayrolls = payrolls.filter((p) => p.period === currentPeriod);
      const payrollStatus = {
        draft: currentPayrolls.filter((p) => p.status === "DRAFT").length,
        approved: currentPayrolls.filter((p) => p.status === "APPROVED").length,
        paid: currentPayrolls.filter((p) => p.status === "PAID").length,
        total: currentPayrolls.length,
      };

      res.json({
        currentPeriod,
        revenue: { current: currentRevenue, previous: prevRevenue },
        expense: { current: currentExpense, previous: prevExpense },
        profit: { current: currentRevenue - currentExpense, previous: prevRevenue - prevExpense },
        expenseBreakdown,
        lowStockCount,
        activeEmployeeCount,
        expiringContracts,
        payrollStatus,
      });
    } catch (e) {
      console.error("Dashboard summary error:", e);
      res.status(500).json({ error: "Internal error" });
    }
  });

  // ─── ADMIN DATA PURGE / RESET ENDPOINT (Pembersihan Data Uji Coba) ──────────────
  // Syarat: sesi login aktif ber-role SUPER_ADMIN + ketik ulang PIN sendiri + kalimat konfirmasi.
  // Master data (menu, resep, bahan, user, pengaturan, rekening) TIDAK dihapus.
  const RESET_CONFIRM_TEXT = "HAPUS DATA UJI COBA";
  app.post("/api/admin/reset-transactions", pinVerifyLimiter, async (req, res) => {
    try {
      const requestUser: any = await resolveAuthUser(req);
      if (!requestUser) {
        return res.status(401).json({ error: "Sesi tidak valid. Silakan login ulang." });
      }
      if (requestUser.isSuspended) {
        return res.status(403).json({ error: "Akun sedang ditangguhkan (suspended)." });
      }
      if (requestUser.role !== "SUPER_ADMIN") {
        return res.status(403).json({ error: "Hanya Super Admin yang boleh mereset data." });
      }

      const { pin, confirmText } = req.body || {};
      if (confirmText !== RESET_CONFIRM_TEXT) {
        return res.status(400).json({ error: `Ketik persis: ${RESET_CONFIRM_TEXT}` });
      }

      const rawPin = String(pin || "");
      const hashedPin = rawPin.length === 64 ? rawPin : crypto.createHash("sha256").update(rawPin).digest("hex");
      if (!rawPin || (requestUser.pin !== hashedPin && requestUser.pin !== rawPin)) {
        return res.status(403).json({ error: "PIN Super Admin salah." });
      }

      const resetAudit = {
        id: crypto.randomUUID(),
        userId: requestUser.id,
        action: "DELETE",
        tableName: "RESET_DATA_UJI_COBA",
        recordId: "ALL_TRANSACTIONS",
        timestamp: new Date().toISOString(),
      };

      if (!isDbConnected && offlineState) {
        offlineState.orders = [];
        offlineState.order_items = [];
        offlineState.payments = [];
        offlineState.sales_transactions = [];
        offlineState.daily_sales_recaps = [];
        offlineState.sales_import_logs = [];
        offlineState.shifts = [];
        offlineState.cash_transactions = [];
        offlineState.stock_movements = [];
        offlineState.stock_opnames = [];
        offlineState.stock_opname_items = [];
        offlineState.dailyAttendances = [];
        offlineState.dailyChecklists = [];
        offlineState.attendances = [];
        offlineState.audit_logs = [resetAudit];
        offlineState.payroll_records = [];
        offlineState.kpiRecords = [];
        offlineState.batch_preparations = [];
        offlineState.manager_approval_requests = [];
        bumpDataVersion();
        return res.json({ success: true, message: "Data transaksional berhasil dibersihkan (Offline Mode)." });
      }

      await db.transaction(async (tx) => {
        // Hapus pesanan dan pembayaran POS
        await tx.delete(schema.payments);
        await tx.delete(schema.orderItems);
        await tx.delete(schema.orders);

        // Hapus penjualan & mutasi kas
        await tx.delete(schema.salesTransactions);
        await tx.delete(schema.dailySalesRecaps);
        await tx.delete(schema.salesImportLogs);
        await tx.delete(schema.cashTransactions);
        await tx.delete(schema.shifts);

        // Hapus kartu stok & opname
        await tx.delete(schema.stockMovements);
        await tx.delete(schema.stockOpnameItems);
        await tx.delete(schema.stockOpnames);

        // Hapus catatan presensi & payroll uji coba
        await tx.delete(schema.dailyAttendances);
        await tx.delete(schema.dailyChecklists);
        await tx.delete(schema.attendanceRecords);
        await tx.delete(schema.payrollRecords);
        await tx.delete(schema.kpiRecords);
        await tx.delete(schema.batchPreparations);
        await tx.delete(schema.managerApprovalRequests);
        await tx.delete(schema.auditLogs);

        // Jejak audit: siapa yang melakukan reset
        await tx.insert(schema.auditLogs).values(resetAudit);
      });

      bumpDataVersion();
      res.json({
        success: true,
        message: "Data transaksi, shift, presensi, dan log uji coba berhasil dibersihkan ke kondisi awal.",
      });
    } catch (err: any) {
      console.error("Gagal membersihkan data transaksi:", err);
      res.status(500).json({ error: err?.message || "Gagal membersihkan data transaksi" });
    }
  });

  app.get("/api/admin/data-inventory", async (req, res) => {
    try {
      const requestUser = await requireSuperAdminAuth(req, res);
      if (!requestUser) return;

      const currentSessionId = String(req.headers["x-session-id"] || "").trim();
      const tableCounts = await getDatabaseTableCounts();

      let userRows: any[] = [];
      let cashAccountRows: any[] = [];
      let settingsRow: any = initialSettings;
      let categoryRows: any[] = [];
      let sessionRows: any[] = [];

      if (!isDbConnected && offlineState) {
        userRows = offlineState.users || [];
        cashAccountRows = offlineState.cash_accounts || [];
        settingsRow =
          (Array.isArray(offlineState.settings) ? offlineState.settings[0] : offlineState.settings) ||
          initialSettings;
        categoryRows = offlineState.expense_categories || [];
        sessionRows = offlineState.device_sessions || [];
      } else {
        const [u, ca, st, ec, ds] = await Promise.all([
          db.select().from(schema.users),
          db.select().from(schema.cashAccounts),
          db.select().from(schema.settings).limit(1),
          db.select().from(schema.expenseCategories),
          db.select().from(schema.deviceSessions),
        ]);
        userRows = u;
        cashAccountRows = ca;
        settingsRow = st[0] || initialSettings;
        categoryRows = ec;
        sessionRows = ds;
      }

      const cleaningMeta = extractCleaningMetaFromSettings(settingsRow);
      const coreCategoryCount = categoryRows.filter((c: any) =>
        CORE_EXPENSE_CATEGORY_IDS.has(String(c.id))
      ).length;
      const customCategoryCount = Math.max(0, categoryRows.length - coreCategoryCount);
      const otherUsersCount = userRows.filter(
        (u: any) => String(u.id) !== String(requestUser.id)
      ).length;
      const cleanableSessionsCount = sessionRows.filter(
        (s: any) => !currentSessionId || String(s.id) !== currentSessionId
      ).length;

      const groupCounts: Record<string, number> = {};
      for (const def of CLEANING_GROUP_DEFINITIONS) {
        if (def.key === "dummyUsers") {
          groupCounts[def.key] = otherUsersCount;
        } else if (def.key === "devicesPrinters") {
          groupCounts[def.key] = Number(tableCounts.pos_printers || 0) + cleanableSessionsCount;
        } else if (def.key === "customExpenseCategories") {
          groupCounts[def.key] = customCategoryCount;
        } else {
          groupCounts[def.key] = def.tables.reduce(
            (sum, tbl) => sum + Number(tableCounts[tbl] || 0),
            0
          );
        }
      }

      res.json({
        isDbConnected,
        tableCounts,
        groupCounts,
        protectedSummary: {
          users: userRows.map(sanitizeUser),
          cashAccounts: cashAccountRows.map(sanitizeCashAccount),
          settings: {
            brandName: String(settingsRow?.brandName || "Julia's"),
            companyAddress: String(settingsRow?.companyAddress || ""),
            bankDetails: String(settingsRow?.bankDetails || ""),
            footerMessage: String(settingsRow?.footerMessage || ""),
            taxEnabled: Boolean(settingsRow?.taxEnabled ?? false),
            taxRate: Number(settingsRow?.taxRate ?? 10),
            taxMode: String(settingsRow?.taxMode || "EXCLUSIVE"),
            monthlyRevenueTarget: Number(settingsRow?.monthlyRevenueTarget ?? 150000000),
            autoDeductStockOnSale: settingsRow?.autoDeductStockOnSale === true,
            autoSeedDisabled: cleaningMeta.autoSeedDisabled,
            lastCleanedAt: cleaningMeta.lastCleanedAt,
          },
          expenseCategories: {
            total: categoryRows.length,
            coreCount: coreCategoryCount,
            customCount: customCategoryCount,
          },
        },
      });
    } catch (err: any) {
      console.error("Gagal memuat inventaris database:", err);
      res.status(500).json({ error: err?.message || "Gagal memuat inventaris database" });
    }
  });

  app.post("/api/admin/clean-data", pinVerifyLimiter, async (req, res) => {
    try {
      const requestUser = await requireSuperAdminAuth(req, res);
      if (!requestUser) return;

      const { pin, confirmText } = req.body || {};
      if (confirmText !== CLEANING_CONFIRM_PHRASE) {
        return res.status(400).json({ error: `Ketik persis: ${CLEANING_CONFIRM_PHRASE}` });
      }

      const rawPin = String(pin || "");
      const hashedPin =
        rawPin.length === 64 ? rawPin : crypto.createHash("sha256").update(rawPin).digest("hex");
      if (!rawPin || (requestUser.pin !== hashedPin && requestUser.pin !== rawPin)) {
        return res.status(403).json({ error: "PIN Super Admin salah." });
      }

      const groups = parseCleaningGroups(req.body?.groups);
      const disableAutoSeed = req.body?.disableAutoSeed !== false;
      const keepUserIds = new Set<string>([
        String(requestUser.id),
        ...(Array.isArray(req.body?.keepUserIds) ? req.body.keepUserIds.map(String) : []),
      ]);
      const currentSessionId = String(req.headers["x-session-id"] || "").trim();

      let currentUsersSnapshot: any[] = [];
      if (!isDbConnected && offlineState) {
        currentUsersSnapshot = offlineState.users || [];
      } else {
        currentUsersSnapshot = await db.select().from(schema.users);
      }

      const keptUsernames = currentUsersSnapshot
        .filter((u: any) => !groups.dummyUsers || keepUserIds.has(String(u.id)))
        .map((u: any) => String(u.username || "").toLowerCase())
        .filter(Boolean);

      const clientValidation = validateClientSetupPayload(req.body?.clientSetup, keptUsernames);
      if (!clientValidation.valid) {
        return res.status(400).json({
          error: clientValidation.errors[0] || "Konfigurasi setup klien tidak valid.",
          errors: clientValidation.errors,
        });
      }

      const clientSetup = clientValidation.sanitized;
      const beforeCounts = await getDatabaseTableCounts();
      const cleanedAt = new Date().toISOString();
      const selectedGroupKeys = Object.entries(groups)
        .filter(([, checked]) => Boolean(checked))
        .map(([k]) => k);

      const cleanAudit = {
        id: crypto.randomUUID(),
        userId: String(requestUser.id),
        action: "DELETE",
        tableName: "CLEAN_CLIENT_DATA",
        recordId: selectedGroupKeys.join(",") || "SETUP_ONLY",
        timestamp: cleanedAt,
      };

      let createdUsersCount = 0;
      let updatedCashAccountsCount = 0;

      if (!isDbConnected && offlineState) {
        if (groups.salesPos) {
          offlineState.payments = [];
          offlineState.order_items = [];
          offlineState.orders = [];
          offlineState.sales_transactions = [];
          offlineState.daily_sales_recaps = [];
          offlineState.sales_import_logs = [];
          offlineState.shifts = [];
          offlineState.manager_approval_requests = [];
        }
        if (groups.financeCash) {
          offlineState.bank_statement_lines = [];
          offlineState.bank_reconciliations = [];
          offlineState.cash_transactions = [];
          offlineState.budgets = [];
          offlineState.closed_periods = [];
        }
        if (groups.inventoryOps) {
          offlineState.stock_opname_items = [];
          offlineState.stock_opnames = [];
          offlineState.stock_movements = [];
          offlineState.purchase_orders = [];
          if (!groups.catalogIngredients && Array.isArray(offlineState.ingredients)) {
            offlineState.ingredients = offlineState.ingredients.map((ing: any) => ({
              ...ing,
              currentStock: 0,
            }));
          }
        }
        if (groups.hrAudit) {
          offlineState.dailyAttendances = [];
          offlineState.dailyChecklists = [];
          offlineState.attendances = [];
          offlineState.payroll_records = [];
          offlineState.kpiRecords = [];
          offlineState.audit_logs = [];
        }
        if (groups.catalogMenu) {
          offlineState.batch_preparations = [];
          offlineState.recipes = [];
          offlineState.products = [];
        }
        if (groups.catalogIngredients) {
          offlineState.ingredients = [];
        }
        if (groups.hrSuppliers) {
          offlineState.employeeShifts = [];
          offlineState.contracts = [];
          offlineState.employees = [];
          offlineState.suppliers = [];
        }
        if (groups.promotions) {
          offlineState.promotions = [];
        }
        if (groups.dummyUsers && Array.isArray(offlineState.users)) {
          offlineState.users = offlineState.users.filter((u: any) =>
            keepUserIds.has(String(u.id))
          );
        }
        if (groups.devicesPrinters) {
          offlineState.pos_printers = [];
          offlineState.device_sessions = (offlineState.device_sessions || []).filter(
            (s: any) => currentSessionId && String(s.id) === currentSessionId
          );
        }
        if (groups.kpiTemplates) {
          offlineState.kpiTasks = [];
          offlineState.kpiBonusRules = [];
        }
        if (groups.customExpenseCategories) {
          offlineState.expense_categories = (offlineState.expense_categories || []).filter(
            (c: any) => CORE_EXPENSE_CATEGORY_IDS.has(String(c.id))
          );
          const existingCatIds = new Set(
            offlineState.expense_categories.map((c: any) => String(c.id))
          );
          for (const coreCat of defaultCategories) {
            if (!existingCatIds.has(coreCat.id)) {
              offlineState.expense_categories.push(coreCat);
            }
          }
        }

        const rawExistingSt =
          (Array.isArray(offlineState.settings)
            ? offlineState.settings[0]
            : offlineState.settings) || initialSettings;
        const mergedOfflineSt: any = {
          ...rawExistingSt,
          ...(clientSetup.applyProfile && clientSetup.profile ? clientSetup.profile : {}),
          autoSeedDisabled: disableAutoSeed,
          lastCleanedAt: cleanedAt,
        };
        if (groups.salesPos) {
          mergedOfflineSt.dailySalesRecaps = [];
        }
        offlineState.settings = [sanitizeSettings(mergedOfflineSt, rawExistingSt, true, true)];

        if (clientSetup.applyCashAccounts && clientSetup.cashAccounts.length > 0) {
          const referencedIds = new Set(
            (offlineState.cash_transactions || []).map((t: any) => String(t.accountId || ""))
          );
          const nextIds = new Set(clientSetup.cashAccounts.map((a) => a.id));
          const preservedOld = groups.financeCash
            ? []
            : (offlineState.cash_accounts || []).filter(
                (a: any) => referencedIds.has(String(a.id)) && !nextIds.has(String(a.id))
              );
          offlineState.cash_accounts = [
            ...clientSetup.cashAccounts.map(sanitizeCashAccount),
            ...preservedOld,
          ];
          updatedCashAccountsCount = clientSetup.cashAccounts.length;
        }

        if (clientSetup.newUsers.length > 0) {
          offlineState.users = offlineState.users || [];
          for (const nu of clientSetup.newUsers) {
            offlineState.users.push(
              sanitizeUserForInsert(
                {
                  id: `usr-${crypto.randomUUID().slice(0, 8)}`,
                  username: nu.username,
                  name: nu.name,
                  role: nu.role,
                  department: nu.department || nu.role,
                  pin: nu.pin,
                },
                nu.pin
              )
            );
            createdUsersCount += 1;
          }
        }

        offlineState.audit_logs = [cleanAudit, ...(offlineState.audit_logs || [])];
        const afterCounts = await getDatabaseTableCounts();
        bumpDataVersion();
        return res.json({
          success: true,
          summary: buildCleaningSummary(beforeCounts, afterCounts, groups),
          beforeCounts,
          afterCounts,
          autoSeedDisabled: disableAutoSeed,
          createdUsersCount,
          updatedCashAccountsCount,
        });
      }

      await db.transaction(async (tx) => {
        if (groups.salesPos) {
          await tx.delete(schema.payments);
          await tx.delete(schema.orderItems);
          await tx.delete(schema.orders);
          await tx.delete(schema.salesTransactions);
          await tx.delete(schema.dailySalesRecaps);
          await tx.delete(schema.salesImportLogs);
          await tx.delete(schema.shifts);
          await tx.delete(schema.managerApprovalRequests);
        }
        if (groups.financeCash) {
          await tx.delete(schema.bankStatementLines);
          await tx.delete(schema.bankReconciliations);
          await tx.delete(schema.cashTransactions);
          await tx.delete(schema.budgets);
          await tx.delete(schema.closedPeriods);
        }
        if (groups.inventoryOps) {
          await tx.delete(schema.stockOpnameItems);
          await tx.delete(schema.stockOpnames);
          await tx.delete(schema.stockMovements);
          await tx.delete(schema.purchaseOrders);
          if (!groups.catalogIngredients) {
            await tx.update(schema.ingredients).set({ currentStock: 0 });
          }
        }
        if (groups.hrAudit) {
          await tx.delete(schema.dailyAttendances);
          await tx.delete(schema.dailyChecklists);
          await tx.delete(schema.attendanceRecords);
          await tx.delete(schema.payrollRecords);
          await tx.delete(schema.kpiRecords);
          await tx.delete(schema.auditLogs);
        }
        if (groups.catalogMenu) {
          await tx.delete(schema.batchPreparations);
          await tx.delete(schema.recipes);
          await tx.delete(schema.products);
        }
        if (groups.catalogIngredients) {
          await tx.delete(schema.ingredients);
        }
        if (groups.hrSuppliers) {
          await tx.delete(schema.employeeShifts);
          await tx.delete(schema.employeeContracts);
          await tx.delete(schema.employees);
          await tx.delete(schema.suppliers);
        }
        if (groups.promotions) {
          await tx.delete(schema.promotions);
        }
        if (groups.dummyUsers) {
          const keepArr = Array.from(keepUserIds);
          if (keepArr.length > 0) {
            await tx.delete(schema.users).where(notInArray(schema.users.id, keepArr));
          }
        }
        if (groups.devicesPrinters) {
          await tx.delete(schema.posPrinters);
          if (currentSessionId) {
            await tx
              .delete(schema.deviceSessions)
              .where(ne(schema.deviceSessions.id, currentSessionId));
          } else {
            await tx.delete(schema.deviceSessions);
          }
        }
        if (groups.kpiTemplates) {
          await tx.delete(schema.kpiTasks);
          await tx.delete(schema.kpiBonusRules);
        }
        if (groups.customExpenseCategories) {
          const coreCatIds = Array.from(CORE_EXPENSE_CATEGORY_IDS);
          await tx
            .update(schema.cashTransactions)
            .set({ categoryId: null })
            .where(notInArray(schema.cashTransactions.categoryId, coreCatIds));
          await tx
            .update(schema.budgets)
            .set({ categoryId: null })
            .where(notInArray(schema.budgets.categoryId, coreCatIds));
          await tx
            .delete(schema.expenseCategories)
            .where(notInArray(schema.expenseCategories.id, coreCatIds));
          await tx
            .insert(schema.expenseCategories)
            .values(defaultCategories.map(sanitizeExpenseCategory))
            .onConflictDoNothing();
        }

        // Update settings (profil klien + flag __autoSeedDisabled & __lastCleanedAt)
        const existingSettingsRows = await tx.select().from(schema.settings).limit(1);
        const existingSt: any = existingSettingsRows[0] || initialSettings;
        let existingDiv: Record<string, any> = {};
        try {
          existingDiv =
            typeof existingSt.divisionKpiBonusTarget === "string"
              ? JSON.parse(existingSt.divisionKpiBonusTarget)
              : existingSt.divisionKpiBonusTarget &&
                  typeof existingSt.divisionKpiBonusTarget === "object"
                ? { ...existingSt.divisionKpiBonusTarget }
                : {};
        } catch {
          existingDiv = {};
        }
        if (groups.salesPos) {
          delete existingDiv.__dailySalesRecaps;
        }
        const mergedSettingsInput: any = {
          ...existingSt,
          divisionKpiBonusTarget: existingDiv,
          ...(clientSetup.applyProfile && clientSetup.profile ? clientSetup.profile : {}),
          autoSeedDisabled: disableAutoSeed,
          lastCleanedAt: cleanedAt,
        };
        const sanitizedSettingsRow = sanitizeSettings(
          mergedSettingsInput,
          existingSt,
          true,
          true
        );
        await tx
          .insert(schema.settings)
          .values([sanitizedSettingsRow])
          .onConflictDoUpdate({
            target: schema.settings.id,
            set: sanitizedSettingsRow,
          });

        // Update Pos Kas / Rekening klien bila diaktifkan
        if (clientSetup.applyCashAccounts && clientSetup.cashAccounts.length > 0) {
          const sanitizedAccounts = clientSetup.cashAccounts.map(sanitizeCashAccount);
          if (groups.financeCash) {
            await tx.delete(schema.cashAccounts);
            await tx.insert(schema.cashAccounts).values(sanitizedAccounts);
          } else {
            const remainingTxRefs = await tx
              .select({ accountId: schema.cashTransactions.accountId })
              .from(schema.cashTransactions);
            const protectedIds = new Set<string>([
              ...sanitizedAccounts.map((a) => a.id),
              ...remainingTxRefs.map((r) => String(r.accountId || "")).filter(Boolean),
            ]);
            if (protectedIds.size > 0) {
              await tx
                .delete(schema.cashAccounts)
                .where(notInArray(schema.cashAccounts.id, Array.from(protectedIds)));
            }
            for (const acc of sanitizedAccounts) {
              await tx
                .insert(schema.cashAccounts)
                .values([acc])
                .onConflictDoUpdate({
                  target: schema.cashAccounts.id,
                  set: acc,
                });
            }
          }
          updatedCashAccountsCount = sanitizedAccounts.length;
        }

        // Tambahkan akun user baru klien bila ada
        if (clientSetup.newUsers.length > 0) {
          const remainingUsers = await tx
            .select({ username: schema.users.username })
            .from(schema.users);
          const existingUsernamesSet = new Set(
            remainingUsers.map((u) => String(u.username || "").toLowerCase())
          );
          const usersToInsert = clientSetup.newUsers
            .filter((nu) => !existingUsernamesSet.has(nu.username.toLowerCase()))
            .map((nu) =>
              sanitizeUserForInsert(
                {
                  id: `usr-${crypto.randomUUID().slice(0, 8)}`,
                  username: nu.username,
                  name: nu.name,
                  role: nu.role,
                  department: nu.department || nu.role,
                  pin: nu.pin,
                },
                nu.pin
              )
            );
          if (usersToInsert.length > 0) {
            await tx.insert(schema.users).values(usersToInsert);
            createdUsersCount = usersToInsert.length;
          }
        }

        await tx.insert(schema.auditLogs).values(cleanAudit);
      });

      const afterCounts = await getDatabaseTableCounts();
      bumpDataVersion();
      res.json({
        success: true,
        summary: buildCleaningSummary(beforeCounts, afterCounts, groups),
        beforeCounts,
        afterCounts,
        autoSeedDisabled: disableAutoSeed,
        createdUsersCount,
        updatedCashAccountsCount,
      });
    } catch (err: any) {
      console.error("Gagal menjalankan pembersihan data klien:", err);
      res.status(500).json({ error: err?.message || "Gagal membersihkan data klien" });
    }
  });
}
