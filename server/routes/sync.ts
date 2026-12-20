import type express from "express";
import crypto from "crypto";
import { eq, ne, not, desc, like, and, sql, inArray, notInArray } from "drizzle-orm";
import { db } from "../../src/db/db.ts";
import * as schema from "../../src/db/schema.ts";
import {
  formatContractForClient,
  formatKpiRecordForClient,
  applyRoleSyncRestrictions,
  filterVisibleSessionsForUser,
  dedupeRecipesByMenuName,
  mergeOfflinePayrollPreservingPaid,
  mergePreservingProtectedRows,
  protectSuperAdminAccountsOnSync,
  getLocalPeriodFromTimestamp,
  protectClosedPeriodsOnSync,
  enforceClosedPeriodDataLock,
  computeSyncWindowCutoff,
  filterRowsBySyncWindow,
  evaluateSyncVersionConflict,
} from "../../src/utils/syncSanitizers.ts";
import {
  normalizeProfitSharePercentages,
  normalizeBookClosingConfig,
  normalizeOjolPricingConfig,
  recoverOrphanCashAccountsAndCategories,
} from "../../src/utils/financeMetrics.ts";
import { DEFAULT_STORE_TIMEZONE } from "../../src/utils/dateUtils.ts";
import {
  shouldAutoSeedDummyData,
  extractCleaningMetaFromSettings,
} from "../../src/utils/dataCleaning.ts";
import {
  protectCoreExpenseCategoriesOnSync,
  protectCashAccountsOnSync,
} from "../../src/utils/systemGuards.ts";
import { sanitizePaymentAccountMapping } from "../../src/utils/paymentRouting.ts";
import {
  initialSettings,
  initialUsers,
  initialIngredients,
  initialRecipes,
  initialProducts,
  defaultCategories,
  initialPromotions,
} from "../seeds.ts";
import {
  getTable,
  formatRecipesForClient,
  formatShiftsForClient,
  formatClosedPeriodForClient,
  parseJsonObjectSafe,
  sanitizeIngredient,
  sanitizeRecipe,
  sanitizeStockMovement,
  sanitizeSalesTransaction,
  sanitizeDailySalesRecap,
  sanitizeSalesImportLog,
  sanitizeAuditLog,
  sanitizeCashTransaction,
  sanitizeExpenseCategory,
  sanitizeBudget,
  sanitizeBankReconciliation,
  sanitizeBankStatementLine,
  sanitizeStockOpname,
  sanitizeStockOpnameItem,
  sanitizePayrollRecord,
  sanitizeCashAccount,
  sanitizeClosedPeriodForDb,
  sanitizeSettings,
  sanitizeUser,
  sanitizeUserForInsert,
  ensureDefaultUsers,
  sanitizeDeviceSession,
  sanitizeEmployee,
  sanitizeEmployeeContract,
  sanitizeAttendanceRecord,
  sanitizeEmployeeShift,
  sanitizeDailyAttendance,
  sanitizeDailyChecklist,
  sanitizeKPIRecord,
  sanitizeKpiTask,
  sanitizeKpiBonusRule,
  sanitizeSupplier,
  sanitizePurchaseOrder,
  sanitizeShift,
  sanitizePromotion,
  sanitizeGenericInsertPayload,
} from "../sanitizers.ts";
import type { ServerContext } from "../context.ts";

export function registerSyncRoutes(app: express.Express, ctx: ServerContext) {
  const {
    isDbConnected,
    offlineState,
    getServerDataVersion,
    bumpDataVersion,
    resolveAuthUser,
    requireAuth,
    getActiveClosedPeriodSet,
  } = ctx;

  app.get("/api/sync", async (req, res) => {
    try {
      const authUser = await resolveAuthUser(req);
      const isPrivilegedRole =
        authUser?.role === "MANAGER" || authUser?.role === "SUPER_ADMIN";
      const isSuperAdminRole = authUser?.role === "SUPER_ADMIN";

      // Jika belum login (mis. halaman pilih akun Login): hanya kirim daftar nama akun publik & branding dasar,
      // TANPA membocorkan kas, gaji, inventori, audit log, API key, maupun PIN!
      if (!authUser) {
        let publicUsers: any[] = initialUsers;
        let rawSt: any = initialSettings;
        if (isDbConnected) {
          try {
            const [uRows, sRows] = await Promise.all([
              db.select().from(schema.users),
              db.select().from(schema.settings).limit(1),
            ]);
            const allowPublicAutoSeed = shouldAutoSeedDummyData(sRows[0]);
            if (uRows.length === 0 && allowPublicAutoSeed) {
              await db.transaction(async (tx) => {
                await tx
                  .insert(schema.users)
                  .values(initialUsers.map((u: any) => sanitizeUserForInsert(u, u.pin)));
                await tx
                  .insert(schema.settings)
                  .values([sanitizeSettings(initialSettings, undefined, true, true)]);
              });
              publicUsers = initialUsers;
              rawSt = initialSettings;
            } else {
              publicUsers = allowPublicAutoSeed ? await ensureDefaultUsers(db, uRows, true) : uRows;
              rawSt = sRows[0] || initialSettings;
            }
          } catch {
            const rawOffline = offlineState?.users || initialUsers;
            rawSt = (Array.isArray(offlineState?.settings) ? offlineState.settings[0] : offlineState?.settings) || initialSettings;
            const allowOfflineSeed = shouldAutoSeedDummyData(rawSt);
            publicUsers = allowOfflineSeed
              ? initialUsers.map((iu: any) => rawOffline.find((ou: any) => ou.username === iu.username) || sanitizeUserForInsert(iu, iu.pin))
              : rawOffline;
          }
        } else if (offlineState) {
          const rawOffline = offlineState.users || initialUsers;
          rawSt = (Array.isArray(offlineState.settings) ? offlineState.settings[0] : offlineState.settings) || initialSettings;
          const allowOfflineSeed = shouldAutoSeedDummyData(rawSt);
          publicUsers = allowOfflineSeed
            ? initialUsers.map((iu: any) => rawOffline.find((ou: any) => ou.username === iu.username) || sanitizeUserForInsert(iu, iu.pin))
            : rawOffline;
        }

        return res.json({
          publicOnly: true,
          v: 0,
          users: publicUsers.map(sanitizeUser),
          settings: {
            id: "1",
            brandName: String(rawSt?.brandName || "Julia's"),
            logoDataUrl: rawSt?.logoDataUrl || "/logo-wordmark-white.png",
            companyAddress: String(rawSt?.companyAddress || ""),
            bankDetails: "",
            salesPerson: "",
            footerMessage: String(rawSt?.footerMessage || ""),
            language: rawSt?.language === "en" ? "en" : "id",
          },
          serverTime: new Date().toISOString(),
        });
      }

      if (authUser.isSuspended) {
        return res.status(403).json({
          error: "Forbidden: Akun Anda sedang ditangguhkan (suspended).",
        });
      }

      const clientVersion = req.query.v ? Number(req.query.v) : null;
      if (clientVersion && clientVersion === getServerDataVersion()) {
        return res.json({
          notModified: true,
          v: getServerDataVersion(),
          serverTime: new Date().toISOString(),
        });
      }

      const syncWin = computeSyncWindowCutoff(req.query.months);
      const applyWindowToTimeSeries = (data: {
        cash_transactions: any[];
        sales_transactions: any[];
        stock_movements: any[];
        audit_logs: any[];
        dailyAttendances: any[];
        dailyChecklists: any[];
        employeeShifts: any[];
      }) => {
        const archivedCounts: Record<string, number> = {};
        if (!syncWin.cutoffYmd) {
          return {
            ...data,
            syncWindow: { months: null, cutoffYmd: null, archivedCounts },
          };
        }
        const ct = filterRowsBySyncWindow(data.cash_transactions, syncWin.cutoffYmd, (r: any) => r?.date);
        const st = filterRowsBySyncWindow(data.sales_transactions, syncWin.cutoffYmd, (r: any) => r?.date);
        const sm = filterRowsBySyncWindow(data.stock_movements, syncWin.cutoffYmd, (r: any) => r?.date);
        const al = filterRowsBySyncWindow(data.audit_logs, syncWin.cutoffYmd, (r: any) => r?.timestamp);
        const da = filterRowsBySyncWindow(data.dailyAttendances, syncWin.cutoffYmd, (r: any) => r?.date);
        const dc = filterRowsBySyncWindow(data.dailyChecklists, syncWin.cutoffYmd, (r: any) => r?.date);
        const es = filterRowsBySyncWindow(data.employeeShifts, syncWin.cutoffYmd, (r: any) => r?.date);
        archivedCounts.cash_transactions = ct.archivedCount;
        archivedCounts.sales_transactions = st.archivedCount;
        archivedCounts.stock_movements = sm.archivedCount;
        archivedCounts.audit_logs = al.archivedCount;
        archivedCounts.dailyAttendances = da.archivedCount;
        archivedCounts.dailyChecklists = dc.archivedCount;
        archivedCounts.employeeShifts = es.archivedCount;
        return {
          cash_transactions: ct.rows,
          sales_transactions: st.rows,
          stock_movements: sm.rows,
          audit_logs: al.rows,
          dailyAttendances: da.rows,
          dailyChecklists: dc.rows,
          employeeShifts: es.rows,
          syncWindow: {
            months: syncWin.months,
            cutoffYmd: syncWin.cutoffYmd,
            archivedCounts,
          },
        };
      };

      const buildOfflineSyncPayload = () => {
        const rawSettings =
          offlineState.settings && offlineState.settings.length > 0
            ? Array.isArray(offlineState.settings)
              ? offlineState.settings[0]
              : offlineState.settings
            : initialSettings;
        const effectiveApiKey =
          rawSettings?.gemini_api_key ||
          rawSettings?.geminiApiKey ||
          process.env.GEMINI_API_KEY ||
          "";
        const parseJsonArr = (v: unknown) => {
          if (Array.isArray(v)) return v;
          if (typeof v === "string" && v.trim()) {
            try {
              const p = JSON.parse(v);
              if (Array.isArray(p)) return p;
            } catch {}
          }
          return [];
        };
        const rawDivObj = parseJsonObjectSafe(rawSettings?.divisionKpiBonusTarget);
        const offAllowanceRules = Array.isArray(rawDivObj.__leaderAllowanceRules)
          ? rawDivObj.__leaderAllowanceRules
          : parseJsonArr(rawSettings?.leaderJobdeskAllowanceRules);
        delete rawDivObj.__leaderAllowanceRules;
        const offShiftDefs = Array.isArray(rawDivObj.__shiftDefinitions)
          ? rawDivObj.__shiftDefinitions
          : parseJsonArr(rawSettings?.shiftDefinitions);
        delete rawDivObj.__shiftDefinitions;
        const offIngCats = Array.isArray(rawDivObj.__ingredientCategories)
          ? rawDivObj.__ingredientCategories
          : Array.isArray(rawSettings?.ingredientCategories)
            ? rawSettings.ingredientCategories
            : undefined;
        delete rawDivObj.__ingredientCategories;
        const offIngCatDivisions =
          rawDivObj.__ingredientCategoryDivisions &&
          typeof rawDivObj.__ingredientCategoryDivisions === "object" &&
          !Array.isArray(rawDivObj.__ingredientCategoryDivisions)
            ? rawDivObj.__ingredientCategoryDivisions
            : rawSettings?.ingredientCategoryDivisions;
        delete rawDivObj.__ingredientCategoryDivisions;
        const offMenuCategories =
          rawDivObj.__menuCategories &&
          typeof rawDivObj.__menuCategories === "object" &&
          !Array.isArray(rawDivObj.__menuCategories)
            ? rawDivObj.__menuCategories
            : rawSettings?.menuCategories;
        delete rawDivObj.__menuCategories;
        delete rawDivObj.__dailySalesRecaps;
        const offDefaultOverhead =
          rawDivObj.__defaultOverheadPercent !== undefined
            ? Number(rawDivObj.__defaultOverheadPercent)
            : rawSettings?.defaultOverheadPercent !== undefined
              ? Number(rawSettings.defaultOverheadPercent)
              : undefined;
        delete rawDivObj.__defaultOverheadPercent;
        const profitShareCfg = normalizeProfitSharePercentages(
          rawDivObj.__profitShareConfig || {
            ownerPercent: rawSettings?.profitShareOwnerPercent,
            reservePercent: rawSettings?.profitShareReservePercent,
            investorPercent: rawSettings?.profitShareInvestorPercent,
          }
        );
        delete rawDivObj.__profitShareConfig;
        const offOwnerInitialCapital = Math.max(
          0,
          Math.round(Number(rawDivObj.__ownerInitialCapital ?? rawSettings?.ownerInitialCapital ?? 0) || 0)
        );
        delete rawDivObj.__ownerInitialCapital;
        const offBookClosingCfg = normalizeBookClosingConfig(
          rawDivObj.__bookClosingConfig || {
            bookClosingDueDay: rawSettings?.bookClosingDueDay,
            payrollCutoffDay: rawSettings?.payrollCutoffDay,
            enableClosingReminder: rawSettings?.enableClosingReminder,
          }
        );
        delete rawDivObj.__bookClosingConfig;
        const offOjolPricingCfg = normalizeOjolPricingConfig(
          rawDivObj.__ojolPricingConfig || {
            ojolCommissionPercent: rawSettings?.ojolCommissionPercent,
            ojolExtraFeeAmount: rawSettings?.ojolExtraFeeAmount,
            ojolPriceRounding: rawSettings?.ojolPriceRounding,
          }
        );
        delete rawDivObj.__ojolPricingConfig;
        const offPaymentAccountMapping = sanitizePaymentAccountMapping(
          rawDivObj.__paymentAccountMapping || rawSettings?.paymentAccountMapping
        );
        delete rawDivObj.__paymentAccountMapping;
        const offlineCleaningMeta = extractCleaningMetaFromSettings({
          divisionKpiBonusTarget: rawDivObj,
          autoSeedDisabled: rawSettings?.autoSeedDisabled,
          lastCleanedAt: rawSettings?.lastCleanedAt,
        });
        delete rawDivObj.__autoSeedDisabled;
        delete rawDivObj.__lastCleanedAt;
        delete rawDivObj.__googleDriveBackup;
        const offWindowed = applyWindowToTimeSeries({
          cash_transactions: offlineState.cash_transactions || [],
          sales_transactions: offlineState.sales_transactions || [],
          stock_movements: offlineState.stock_movements || [],
          audit_logs: offlineState.audit_logs || [],
          dailyAttendances: offlineState.dailyAttendances || [],
          dailyChecklists: offlineState.dailyChecklists || [],
          employeeShifts: offlineState.employeeShifts || [],
        });
        return {
          ...offlineState,
          cash_transactions: offWindowed.cash_transactions,
          sales_transactions: offWindowed.sales_transactions,
          stock_movements: offWindowed.stock_movements,
          audit_logs: offWindowed.audit_logs,
          dailyAttendances: offWindowed.dailyAttendances,
          dailyChecklists: offWindowed.dailyChecklists,
          employeeShifts: offWindowed.employeeShifts,
          syncWindow: offWindowed.syncWindow,
          users: (offlineState.users || initialUsers).map(sanitizeUser),
          device_sessions: filterVisibleSessionsForUser(
            offlineState.device_sessions || [],
            authUser
          ),
          contracts: (offlineState.contracts || []).map(formatContractForClient),
          kpiRecords: (offlineState.kpiRecords || []).map(formatKpiRecordForClient),
          closed_periods: (offlineState.closed_periods || []).map(formatClosedPeriodForClient),
          v: getServerDataVersion(),
          settings: {
            ...rawSettings,
            divisionKpiBonusTarget: rawDivObj,
            scheduleApprovals: parseJsonObjectSafe(rawSettings?.scheduleApprovals),
            leaderBarTasks: parseJsonArr(rawSettings?.leaderBarTasks),
            leaderKitchenTasks: parseJsonArr(rawSettings?.leaderKitchenTasks),
            leaderBakerTasks: parseJsonArr(rawSettings?.leaderBakerTasks),
            managerTasks: parseJsonArr(rawSettings?.managerTasks),
            leaderJobdeskAllowanceRules: offAllowanceRules,
            shiftDefinitions: offShiftDefs,
            ...(offIngCats !== undefined ? { ingredientCategories: offIngCats } : {}),
            ...(offMenuCategories !== undefined ? { menuCategories: offMenuCategories } : {}),
            ...(offDefaultOverhead !== undefined ? { defaultOverheadPercent: offDefaultOverhead } : {}),
            hasGeminiApiKey: Boolean(effectiveApiKey),
            hasPosSupervisorPin: Boolean(rawSettings?.posSupervisorPin),
            geminiApiKey: isSuperAdminRole ? effectiveApiKey : "",
            gemini_api_key: isSuperAdminRole ? effectiveApiKey : "",
            posSupervisorPin: isPrivilegedRole ? (rawSettings?.posSupervisorPin || "1234") : "",
            ...(offIngCatDivisions ? { ingredientCategoryDivisions: offIngCatDivisions } : {}),
            ...(Object.keys(offPaymentAccountMapping).length > 0
              ? { paymentAccountMapping: offPaymentAccountMapping }
              : {}),
            profitShareOwnerPercent: profitShareCfg.ownerPercent,
            profitShareReservePercent: profitShareCfg.reservePercent,
            profitShareInvestorPercent: profitShareCfg.investorPercent,
            ownerInitialCapital: offOwnerInitialCapital,
            bookClosingDueDay: offBookClosingCfg.bookClosingDueDay,
            payrollCutoffDay: offBookClosingCfg.payrollCutoffDay,
            enableClosingReminder: offBookClosingCfg.enableClosingReminder,
            ojolCommissionPercent: offOjolPricingCfg.ojolCommissionPercent,
            ojolExtraFeeAmount: offOjolPricingCfg.ojolExtraFeeAmount,
            ojolPriceRounding: offOjolPricingCfg.ojolPriceRounding,
            autoSeedDisabled: offlineCleaningMeta.autoSeedDisabled,
            lastCleanedAt: offlineCleaningMeta.lastCleanedAt,
          },
          serverTime: new Date().toISOString(),
        };
      };

      if (!isDbConnected) {
        return res.json(buildOfflineSyncPayload());
      }
      let cash_accounts: any[] = [];
      let cash_transactions: any[] = [];
      let settings: any[] = [];
      let users: any[] = [];
      let device_sessions: any[] = [];
      let ingredients: any[] = [];
      let stock_movements: any[] = [];
      let sales_transactions: any[] = [];
      let daily_sales_recaps: any[] = [];
      let sales_import_logs: any[] = [];
      let recipes: any[] = [];
      let audit_logs: any[] = [];
      let employees: any[] = [];
      let employee_contracts: any[] = [];
      let attendance_records: any[] = [];
      let kpi_records: any[] = [];
      let kpi_tasks: any[] = [];
      let kpi_bonus_rules: any[] = [];
      let employee_shifts: any[] = [];
      let daily_checklists: any[] = [];
      let daily_attendances: any[] = [];
      let suppliers: any[] = [];
      let purchase_orders: any[] = [];
      let shifts: any[] = [];
      // Fase 1-4 tables
      let expense_categories: any[] = [];
      let budgets: any[] = [];
      let bank_reconciliations: any[] = [];
      let bank_statement_lines: any[] = [];
      let stock_opnames: any[] = [];
      let stock_opname_items: any[] = [];
      let payroll_records: any[] = [];
      let closed_periods: any[] = [];
      let products: any[] = [];
      let batch_preparations: any[] = [];
      let promotions: any[] = [];

      try {
        [
          cash_accounts,
          cash_transactions,
          settings,
          users,
          device_sessions,
          ingredients,
          stock_movements,
          sales_transactions,
          daily_sales_recaps,
          sales_import_logs,
          recipes,
          audit_logs,
          employees,
          employee_contracts,
          employee_shifts,
          attendance_records,
          daily_checklists,
          daily_attendances,
          kpi_records,
          suppliers,
          purchase_orders,
          shifts,
          expense_categories,
          budgets,
          bank_reconciliations,
          bank_statement_lines,
          stock_opnames,
          stock_opname_items,
          payroll_records,
          closed_periods,
          products,
          batch_preparations,
          promotions,
          kpi_tasks,
          kpi_bonus_rules,
        ] = await Promise.all([
          db.select().from(schema.cashAccounts),
          db.select().from(schema.cashTransactions),
          db.select().from(schema.settings),
          db.select().from(schema.users),
          db.select().from(schema.deviceSessions),
          db.select().from(schema.ingredients),
          db.select().from(schema.stockMovements),
          db.select().from(schema.salesTransactions),
          db.select().from(schema.dailySalesRecaps),
          db.select().from(schema.salesImportLogs),
          db.select().from(schema.recipes),
          db.select().from(schema.auditLogs),
          db.select().from(schema.employees),
          db.select().from(schema.employeeContracts),
          db.select().from(schema.employeeShifts),
          db.select().from(schema.attendanceRecords),
          db.select().from(schema.dailyChecklists),
          db.select().from(schema.dailyAttendances),
          db.select().from(schema.kpiRecords),
          db.select().from(schema.suppliers),
          db.select().from(schema.purchaseOrders),
          db.select().from(schema.shifts),
          db.select().from(schema.expenseCategories),
          db.select().from(schema.budgets),
          db.select().from(schema.bankReconciliations),
          db.select().from(schema.bankStatementLines),
          db.select().from(schema.stockOpnames),
          db.select().from(schema.stockOpnameItems),
          db.select().from(schema.payrollRecords),
          db.select().from(schema.closedPeriods),
          db.select().from(schema.products),
          db.select().from(schema.batchPreparations),
          db.select().from(schema.promotions),
          db.select().from(schema.kpiTasks),
          db.select().from(schema.kpiBonusRules),
        ]);

        const allowAutoSeed = shouldAutoSeedDummyData(settings[0]);

        // Seed default promotions if empty (only when auto-seed is enabled)
        if (promotions.length === 0 && allowAutoSeed) {
          try {
            await db.insert(schema.promotions).values(initialPromotions).onConflictDoNothing();
            promotions = initialPromotions;
          } catch (seedErr) {
            console.warn("Could not seed default promotions:", seedErr);
          }
        }

        // Seed default expense categories if empty
        if (expense_categories.length === 0) {
          try {
            await db.insert(schema.expenseCategories).values(defaultCategories.map(sanitizeExpenseCategory)).onConflictDoNothing();
            expense_categories = defaultCategories as any;
          } catch (seedErr) {
            console.warn("Expense category seed skipped:", seedErr);
          }
        }

        // Auto seed if completely new database (only when auto-seed is enabled)
        if (users.length === 0 && allowAutoSeed) {
          try {
            await db.transaction(async (tx) => {
              await tx
                .insert(schema.users)
                .values(initialUsers.map((u: any) => sanitizeUserForInsert(u, u.pin)))
                .onConflictDoNothing();
              await tx
                .insert(schema.settings)
                .values([sanitizeSettings(initialSettings, undefined, true, true)])
                .onConflictDoNothing();
            });
            users = initialUsers as any;
            settings = [initialSettings] as any;
          } catch (seedErr) {
            console.warn("Auto seed skipped or failed:", seedErr);
          }
        } else if (allowAutoSeed) {
          users = (await ensureDefaultUsers(db, users, true)) as any;
        }

        // Auto seed default cash accounts & pulihkan Pos Kas / Pos Kategori yang masih direferensikan cash_transactions
        const cashRecovery = recoverOrphanCashAccountsAndCategories({
          cashAccounts: cash_accounts as any[],
          cashTransactions: cash_transactions as any[],
          expenseCategories: expense_categories as any[],
        });
        if (cashRecovery.addedAccounts.length > 0) {
          try {
            await db
              .insert(schema.cashAccounts)
              .values(cashRecovery.addedAccounts.map(sanitizeCashAccount))
              .onConflictDoNothing();
            cash_accounts = cashRecovery.recoveredAccounts as any;
            console.log(`[AutoRecover] Memulihkan ${cashRecovery.addedAccounts.length} Pos Kas ke database.`);
          } catch (seedErr) {
            console.warn("Cash accounts recovery/seed skipped:", seedErr);
            cash_accounts = cashRecovery.recoveredAccounts as any;
          }
        }
        if (cashRecovery.addedCategories.length > 0) {
          try {
            await db
              .insert(schema.expenseCategories)
              .values(cashRecovery.addedCategories.map(sanitizeExpenseCategory))
              .onConflictDoNothing();
            expense_categories = cashRecovery.recoveredCategories as any;
            console.log(`[AutoRecover] Memulihkan ${cashRecovery.addedCategories.length} Pos Kategori ke database.`);
          } catch (seedErr) {
            console.warn("Expense categories recovery skipped:", seedErr);
            expense_categories = cashRecovery.recoveredCategories as any;
          }
        }

        // Auto seed ingredients, recipes, and products if ingredients is empty and auto-seed is enabled
        if (ingredients.length === 0 && allowAutoSeed) {
          try {
            await db.transaction(async (tx) => {
              for (const ing of initialIngredients) {
                await tx.insert(schema.ingredients).values(sanitizeIngredient(ing));
              }
              for (const rec of initialRecipes) {
                await tx.insert(schema.recipes).values(sanitizeRecipe(rec));
              }
              for (const prod of initialProducts) {
                await tx.insert(schema.products).values({
                  id: String(prod.id),
                  name: String(prod.name),
                  category: String(prod.category || "COFFEE"),
                  productGroup: (prod as any).productGroup || null,
                  division: String(prod.division || "BAR"),
                  description: prod.description || null,
                  imageUrl: (prod as any).imageUrl || null,
                  isActive: Boolean(prod.isActive !== false),
                  variants: prod.variants || [],
                  modifierGroups: (prod as any).modifierGroups || [],
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                });
              }
            });
            ingredients = await db.select().from(schema.ingredients);
            recipes = await db.select().from(schema.recipes);
            products = await db.select().from(schema.products);
          } catch (seedErr) {
            console.warn("Ingredients and recipes seed skipped:", seedErr);
          }
        }
      } catch (dbErr) {
        console.error(
          "Database connection failed, using fallback data in memory:",
          dbErr,
        );
        if (offlineState) {
          return res.json(buildOfflineSyncPayload());
        }
        users = initialUsers as any;
        settings = [initialSettings] as any;
      }

      const parseTasksJson = (val: any) => {
        if (Array.isArray(val)) return val;
        if (typeof val === "string") {
          try {
            const p = JSON.parse(val);
            if (Array.isArray(p)) return p;
          } catch { }
        }
        return [];
      };

      const rawSettings = settings.length > 0 ? settings[0] : initialSettings;
      const effectiveApiKey =
        rawSettings.gemini_api_key ||
        rawSettings.geminiApiKey ||
        process.env.GEMINI_API_KEY ||
        "";
      const parseObjSafe = (val: any) => {
        if (!val) return {};
        if (typeof val === "object") return val;
        try {
          return JSON.parse(val);
        } catch {
          return {};
        }
      };

      const rawDivTarget = parseObjSafe(rawSettings.divisionKpiBonusTarget);
      const cleanDivForMigration = { ...rawDivTarget };
      const allowanceRules = Array.isArray(rawDivTarget.__leaderAllowanceRules)
        ? rawDivTarget.__leaderAllowanceRules
        : (Array.isArray(rawSettings.leaderJobdeskAllowanceRules) ? rawSettings.leaderJobdeskAllowanceRules : []);
      delete rawDivTarget.__leaderAllowanceRules;

      const shiftDefs = Array.isArray(rawDivTarget.__shiftDefinitions)
        ? rawDivTarget.__shiftDefinitions
        : (Array.isArray(rawSettings.shiftDefinitions) ? rawSettings.shiftDefinitions : []);
      delete rawDivTarget.__shiftDefinitions;

      const ingredientCategories = Array.isArray(rawDivTarget.__ingredientCategories)
        ? rawDivTarget.__ingredientCategories
        : (Array.isArray(rawSettings.ingredientCategories) ? rawSettings.ingredientCategories : undefined);
      delete rawDivTarget.__ingredientCategories;

      const ingredientCategoryDivisions =
        rawDivTarget.__ingredientCategoryDivisions &&
        typeof rawDivTarget.__ingredientCategoryDivisions === "object" &&
        !Array.isArray(rawDivTarget.__ingredientCategoryDivisions)
          ? rawDivTarget.__ingredientCategoryDivisions
          : (rawSettings.ingredientCategoryDivisions &&
              typeof rawSettings.ingredientCategoryDivisions === "object" &&
              !Array.isArray(rawSettings.ingredientCategoryDivisions)
                ? rawSettings.ingredientCategoryDivisions
                : undefined);
      delete rawDivTarget.__ingredientCategoryDivisions;

      const paymentAccountMappingRaw =
        rawDivTarget.__paymentAccountMapping || rawSettings.paymentAccountMapping;
      const paymentAccountMapping = sanitizePaymentAccountMapping(paymentAccountMappingRaw);
      delete rawDivTarget.__paymentAccountMapping;

      const menuCategories =
        rawDivTarget.__menuCategories &&
        typeof rawDivTarget.__menuCategories === "object" &&
        !Array.isArray(rawDivTarget.__menuCategories)
          ? rawDivTarget.__menuCategories
          : (rawSettings.menuCategories &&
              typeof rawSettings.menuCategories === "object" &&
              !Array.isArray(rawSettings.menuCategories)
                ? rawSettings.menuCategories
                : undefined);
      delete rawDivTarget.__menuCategories;

      const legacyDailySalesRecaps = Array.isArray(rawDivTarget.__dailySalesRecaps)
        ? rawDivTarget.__dailySalesRecaps
        : (Array.isArray(rawSettings.dailySalesRecaps) ? rawSettings.dailySalesRecaps : undefined);
      delete rawDivTarget.__dailySalesRecaps;
      delete cleanDivForMigration.__dailySalesRecaps;

      // Migrasi aman data rekap lama dari settings ke tabel relasional daily_sales_recaps (sekali jalan tanpa kehilangan data)
      if (
        daily_sales_recaps.length === 0 &&
        Array.isArray(legacyDailySalesRecaps) &&
        legacyDailySalesRecaps.length > 0
      ) {
        const migratedRecaps = legacyDailySalesRecaps.map(sanitizeDailySalesRecap);
        try {
          await db
            .insert(schema.dailySalesRecaps)
            .values(migratedRecaps)
            .onConflictDoNothing();
          await db
            .update(schema.settings)
            .set({ divisionKpiBonusTarget: JSON.stringify(cleanDivForMigration) })
            .where(eq(schema.settings.id, String(rawSettings.id || "1")));
          daily_sales_recaps = migratedRecaps;
        } catch (migErr) {
          console.warn("Migrasi daily_sales_recaps ditunda:", migErr);
          daily_sales_recaps = migratedRecaps;
        }
      }

      const defaultOverheadPercent =
        rawDivTarget.__defaultOverheadPercent !== undefined
          ? Number(rawDivTarget.__defaultOverheadPercent)
          : (rawSettings.defaultOverheadPercent !== undefined ? Number(rawSettings.defaultOverheadPercent) : undefined);
      delete rawDivTarget.__defaultOverheadPercent;

      const profitShareCfg = normalizeProfitSharePercentages(
        rawDivTarget.__profitShareConfig || {
          ownerPercent: rawSettings.profitShareOwnerPercent,
          reservePercent: rawSettings.profitShareReservePercent,
          investorPercent: rawSettings.profitShareInvestorPercent,
        }
      );
      delete rawDivTarget.__profitShareConfig;
      const ownerInitialCapital = Math.max(
        0,
        Math.round(Number(rawDivTarget.__ownerInitialCapital ?? rawSettings.ownerInitialCapital ?? 0) || 0)
      );
      delete rawDivTarget.__ownerInitialCapital;
      const bookClosingCfg = normalizeBookClosingConfig(
        rawDivTarget.__bookClosingConfig || {
          bookClosingDueDay: rawSettings.bookClosingDueDay,
          payrollCutoffDay: rawSettings.payrollCutoffDay,
          enableClosingReminder: rawSettings.enableClosingReminder,
        }
      );
      delete rawDivTarget.__bookClosingConfig;
      const ojolPricingCfg = normalizeOjolPricingConfig(
        rawDivTarget.__ojolPricingConfig || {
          ojolCommissionPercent: rawSettings.ojolCommissionPercent,
          ojolExtraFeeAmount: rawSettings.ojolExtraFeeAmount,
          ojolPriceRounding: rawSettings.ojolPriceRounding,
        }
      );
      delete rawDivTarget.__ojolPricingConfig;

      const cleaningMeta = extractCleaningMetaFromSettings({
        divisionKpiBonusTarget: rawDivTarget,
        autoSeedDisabled: rawSettings.autoSeedDisabled,
        lastCleanedAt: rawSettings.lastCleanedAt,
      });
      delete rawDivTarget.__autoSeedDisabled;
      delete rawDivTarget.__lastCleanedAt;
      delete rawDivTarget.__googleDriveBackup;

      const formattedSettings = {
        ...rawSettings,
        hasGeminiApiKey: Boolean(effectiveApiKey),
        hasPosSupervisorPin: Boolean(rawSettings.posSupervisorPin),
        geminiApiKey: isSuperAdminRole ? effectiveApiKey : "",
        gemini_api_key: isSuperAdminRole ? effectiveApiKey : "",
        posSupervisorPin: isPrivilegedRole ? String(rawSettings.posSupervisorPin || "1234") : "",
        leaderBarTasks: parseTasksJson(rawSettings.leaderBarTasks),
        leaderKitchenTasks: parseTasksJson(rawSettings.leaderKitchenTasks),
        leaderBakerTasks: parseTasksJson(rawSettings.leaderBakerTasks),
        managerTasks: parseTasksJson(rawSettings.managerTasks),
        leaderJobdeskAllowanceRules: allowanceRules,
        shiftDefinitions: shiftDefs,
        ...(ingredientCategories ? { ingredientCategories } : {}),
        ...(ingredientCategoryDivisions ? { ingredientCategoryDivisions } : {}),
        ...(Object.keys(paymentAccountMapping).length > 0 ? { paymentAccountMapping } : {}),
        ...(menuCategories ? { menuCategories } : {}),
        ...(defaultOverheadPercent !== undefined && !isNaN(defaultOverheadPercent)
          ? { defaultOverheadPercent }
          : {}),
        profitShareOwnerPercent: profitShareCfg.ownerPercent,
        profitShareReservePercent: profitShareCfg.reservePercent,
        profitShareInvestorPercent: profitShareCfg.investorPercent,
        ownerInitialCapital,
        bookClosingDueDay: bookClosingCfg.bookClosingDueDay,
        payrollCutoffDay: bookClosingCfg.payrollCutoffDay,
        enableClosingReminder: bookClosingCfg.enableClosingReminder,
        ojolCommissionPercent: ojolPricingCfg.ojolCommissionPercent,
        ojolExtraFeeAmount: ojolPricingCfg.ojolExtraFeeAmount,
        ojolPriceRounding: ojolPricingCfg.ojolPriceRounding,
        autoSeedDisabled: cleaningMeta.autoSeedDisabled,
        lastCleanedAt: cleaningMeta.lastCleanedAt,
        monthlyRevenueTarget: Number(rawSettings.monthlyRevenueTarget ?? 150000000),
        targetBonusAmount: Number(rawSettings.targetBonusAmount ?? 0),
        divisionKpiBonusTarget: rawDivTarget,
        scheduleApprovals: parseObjSafe(rawSettings.scheduleApprovals),
        enableStoreSalesBonus: rawSettings.enableStoreSalesBonus !== false,
        enableLeaderAllowanceBonus: rawSettings.enableLeaderAllowanceBonus !== false,
        enableKpiScoreBonus: Boolean(rawSettings.enableKpiScoreBonus),
        taxEnabled: Boolean(rawSettings.taxEnabled ?? false),
        taxRate: Number(rawSettings.taxRate ?? 10),
        taxMode: String(rawSettings.taxMode || "EXCLUSIVE"),
        maxCashierDiscount: Number(rawSettings.maxCashierDiscount ?? 10),
      };

      const dbWindowed = applyWindowToTimeSeries({
        cash_transactions,
        sales_transactions,
        stock_movements,
        audit_logs,
        dailyAttendances: daily_attendances,
        dailyChecklists: daily_checklists,
        employeeShifts: employee_shifts,
      });

      res.json({
        cash_accounts,
        cash_transactions: dbWindowed.cash_transactions,
        settings: formattedSettings,
        users: users.map(sanitizeUser),
        device_sessions: filterVisibleSessionsForUser(device_sessions, authUser),
        ingredients,
        stock_movements: dbWindowed.stock_movements,
        sales_transactions: dbWindowed.sales_transactions,
        daily_sales_recaps,
        sales_import_logs,
        recipes: formatRecipesForClient(recipes),
        audit_logs: dbWindowed.audit_logs,
        suppliers,
        purchase_orders,
        shifts: formatShiftsForClient(shifts),
        employees,
        contracts: employee_contracts.map(formatContractForClient),
        employeeShifts: dbWindowed.employeeShifts,
        attendances: attendance_records,
        dailyChecklists: dbWindowed.dailyChecklists,
        dailyAttendances: dbWindowed.dailyAttendances,
        kpiRecords: kpi_records.map(formatKpiRecordForClient),
        kpiTasks: kpi_tasks,
        kpiBonusRules: kpi_bonus_rules,
        // Fase 1-4
        expense_categories,
        budgets,
        bank_reconciliations,
        bank_statement_lines,
        stock_opnames,
        stock_opname_items,
        payroll_records,
        closed_periods: closed_periods.map(formatClosedPeriodForClient),
        products,
        batch_preparations,
        promotions,
        syncWindow: dbWindowed.syncWindow,
        v: getServerDataVersion(),
        serverTime: new Date().toISOString(),
      });
    } catch (e) {
      console.error("Sync error:", e);
      res.status(500).json({ error: "Internal error" });
    }
  });

  app.post("/api/sync", async (req, res) => {
    try {
      const requestUser = await requireAuth(req, res);
      if (!requestUser) return;

      const versionConflict = evaluateSyncVersionConflict({
        expectedVersion: req.body?.expectedVersion,
        strictConflictCheck: req.body?.strictConflictCheck,
        currentVersion: getServerDataVersion(),
      });
      if (versionConflict.hasConflict) {
        return res.status(409).json({
          error: "Konflik versi data: perangkat lain telah memperbarui data lebih baru. Muat ulang sinkronisasi.",
          conflict: true,
          serverVersion: versionConflict.currentVersion,
        });
      }

      let currentUsersDB: any[] = [];

      const isPrivilegedSyncUser =
        requestUser.role === "MANAGER" || requestUser.role === "SUPER_ADMIN";
      const isSuperAdminSyncUser = requestUser.role === "SUPER_ADMIN";

      // ── ATURAN #5b: OWNER READ-ONLY ENFORCEMENT ──────────────────────────
      // Owner berstatus Read-Only (Pengawasan). Seluruh mutasi data via API ditolak di sisi server.
      if (requestUser.role === "OWNER") {
        return res.status(403).json({
          error: "Forbidden: Akun Owner berstatus Read-Only (Pengawasan). Tidak diizinkan melakukan perubahan data operasional.",
        });
      }

      const restrictedBody = applyRoleSyncRestrictions(
        requestUser.role,
        req.body || {}
      );
      let {
        cash_accounts,
        cash_transactions,
        settings,
        users,
        device_sessions,
        ingredients,
        stock_movements,
        sales_transactions,
        daily_sales_recaps,
        sales_import_logs,
        recipes,
        audit_logs,
        suppliers,
        purchase_orders,
        shifts,
        employees,
        contracts,
        employeeShifts,
        attendances,
        dailyChecklists,
        kpiTasks,
        kpiBonusRules,
        dailyAttendances,
        kpiRecords,
        expense_categories,
        budgets,
        bank_reconciliations,
        bank_statement_lines,
        stock_opnames,
        stock_opname_items,
        payroll_records,
        closed_periods,
        products,
        batch_preparations,
        promotions,
      } = restrictedBody;

      const mergeByIdPreservingExisting = mergePreservingProtectedRows;

      if (!isDbConnected && offlineState) {
        const offlineOrderIds = new Set<string>((offlineState.orders || []).map((o: any) => String(o.id)));
        const existingClosedPeriods = offlineState.closed_periods || [];
        const guardedClosedPeriods =
          closed_periods !== undefined
            ? protectClosedPeriodsOnSync(requestUser.role, closed_periods, existingClosedPeriods).map(
                sanitizeClosedPeriodForDb
              )
            : existingClosedPeriods;
        if (closed_periods !== undefined) {
          offlineState.closed_periods = guardedClosedPeriods;
        }
        const effectiveClosedPeriods = guardedClosedPeriods;
        if (ingredients !== undefined && Array.isArray(ingredients)) {
          offlineState.ingredients = ingredients.map(sanitizeIngredient);
        }
        if (recipes !== undefined && Array.isArray(recipes)) {
          offlineState.recipes = dedupeRecipesByMenuName(recipes);
        }
        if (products !== undefined) offlineState.products = products;
        if (batch_preparations !== undefined) offlineState.batch_preparations = batch_preparations;
        if (Array.isArray(cash_accounts) && cash_accounts.length > 0) {
          offlineState.cash_accounts = cash_accounts;
        }
        if (cash_transactions !== undefined && Array.isArray(cash_transactions)) {
          const protectedPosCash = (offlineState.cash_transactions || []).filter(
            (ct: any) => ct.referenceId && offlineOrderIds.has(String(ct.referenceId))
          );
          const lockedCashTx = enforceClosedPeriodDataLock(
            cash_transactions,
            offlineState.cash_transactions || [],
            effectiveClosedPeriods,
            (t: any) => getLocalPeriodFromTimestamp(t?.date)
          );
          offlineState.cash_transactions = mergeByIdPreservingExisting(lockedCashTx, protectedPosCash);
        }
        if (stock_movements !== undefined && Array.isArray(stock_movements)) {
          const protectedPosMovements = (offlineState.stock_movements || []).filter(
            (sm: any) => sm.referenceId && offlineOrderIds.has(String(sm.referenceId))
          );
          offlineState.stock_movements = mergeByIdPreservingExisting(stock_movements, protectedPosMovements);
        }
        if (sales_transactions !== undefined && Array.isArray(sales_transactions)) {
          const protectedPosSales = (offlineState.sales_transactions || []).filter((st: any) =>
            String(st.importLogId || "").startsWith("POS-")
          );
          const lockedSales = enforceClosedPeriodDataLock(
            sales_transactions,
            offlineState.sales_transactions || [],
            effectiveClosedPeriods,
            (s: any) => getLocalPeriodFromTimestamp(s?.date)
          );
          offlineState.sales_transactions = mergeByIdPreservingExisting(lockedSales, protectedPosSales);
        }
        if (sales_import_logs !== undefined) {
          offlineState.sales_import_logs = Array.isArray(sales_import_logs)
            ? sales_import_logs.map(sanitizeSalesImportLog)
            : [];
        }
        if (daily_sales_recaps !== undefined) {
          const incomingRecaps = Array.isArray(daily_sales_recaps)
            ? daily_sales_recaps.map(sanitizeDailySalesRecap)
            : [];
          offlineState.daily_sales_recaps = enforceClosedPeriodDataLock(
            incomingRecaps,
            offlineState.daily_sales_recaps || [],
            effectiveClosedPeriods,
            (r: any) => getLocalPeriodFromTimestamp(r?.date)
          );
        }
        if (shifts !== undefined) offlineState.shifts = shifts;
        if (users !== undefined && Array.isArray(users) && users.length > 0) {
          const existingOfflineUsers = offlineState.users || initialUsers;
          const guardedUsers = protectSuperAdminAccountsOnSync(
            requestUser.role,
            users,
            existingOfflineUsers
          );
          offlineState.users = guardedUsers.map((u: any) => {
            const ex = existingOfflineUsers.find((cu: any) => String(cu.id) === String(u.id));
            return sanitizeUserForInsert(u, ex?.pin, ex);
          });
          const validOfflineUserIds = new Set(offlineState.users.map((u: any) => String(u.id)));
          offlineState.device_sessions = (offlineState.device_sessions || []).filter((s: any) =>
            validOfflineUserIds.has(String(s.userId))
          );
        }
        if (settings !== undefined && settings !== null) {
          const rawExisting = Array.isArray(offlineState.settings) ? offlineState.settings[0] : offlineState.settings;
          const incomingSt = Array.isArray(settings) ? settings[0] : settings;
          offlineState.settings = [
            sanitizeSettings(
              incomingSt,
              rawExisting,
              isPrivilegedSyncUser,
              isSuperAdminSyncUser
            ),
          ];
        }
        if (expense_categories !== undefined) offlineState.expense_categories = expense_categories;
        if (budgets !== undefined) {
          const incomingBudgets = Array.isArray(budgets) ? budgets.map(sanitizeBudget) : [];
          offlineState.budgets = enforceClosedPeriodDataLock(
            incomingBudgets,
            offlineState.budgets || [],
            effectiveClosedPeriods,
            (b: any) => String(b?.period || "")
          );
        }
        if (bank_reconciliations !== undefined) {
          offlineState.bank_reconciliations = Array.isArray(bank_reconciliations)
            ? bank_reconciliations.map(sanitizeBankReconciliation)
            : [];
        }
        if (bank_statement_lines !== undefined) {
          offlineState.bank_statement_lines = Array.isArray(bank_statement_lines)
            ? bank_statement_lines.map(sanitizeBankStatementLine)
            : [];
        }
        const preSyncOfflineOpnamePeriods = new Map<string, string>();
        for (const op of offlineState.stock_opnames || []) {
          preSyncOfflineOpnamePeriods.set(String(op.id), getLocalPeriodFromTimestamp(op?.date));
        }
        if (stock_opnames !== undefined) {
          const incomingOpnames = Array.isArray(stock_opnames)
            ? stock_opnames.map(sanitizeStockOpname)
            : [];
          offlineState.stock_opnames = enforceClosedPeriodDataLock(
            incomingOpnames,
            offlineState.stock_opnames || [],
            effectiveClosedPeriods,
            (op: any) => getLocalPeriodFromTimestamp(op?.date)
          );
          for (const op of offlineState.stock_opnames) {
            preSyncOfflineOpnamePeriods.set(String(op.id), getLocalPeriodFromTimestamp(op?.date));
          }
        }
        if (stock_opname_items !== undefined) {
          const incomingItems = Array.isArray(stock_opname_items)
            ? stock_opname_items.map(sanitizeStockOpnameItem)
            : [];
          offlineState.stock_opname_items = enforceClosedPeriodDataLock(
            incomingItems,
            offlineState.stock_opname_items || [],
            effectiveClosedPeriods,
            (it: any) => preSyncOfflineOpnamePeriods.get(String(it?.opnameId || "")) || ""
          );
        }
        if (device_sessions !== undefined && Array.isArray(device_sessions)) {
          const protectedActive = (offlineState.device_sessions || []).filter(
            (s: any) => s.status === "ACTIVE"
          );
          offlineState.device_sessions = mergeByIdPreservingExisting(
            device_sessions.map(sanitizeDeviceSession),
            protectedActive
          );
        }
        if (payroll_records !== undefined && Array.isArray(payroll_records)) {
          const mergedPaidPayroll = mergeOfflinePayrollPreservingPaid(
            payroll_records.map(sanitizePayrollRecord),
            offlineState.payroll_records || []
          );
          offlineState.payroll_records = enforceClosedPeriodDataLock(
            mergedPaidPayroll,
            offlineState.payroll_records || [],
            effectiveClosedPeriods,
            (p: any) => String(p?.period || "")
          );
        }
        if (promotions !== undefined) offlineState.promotions = promotions;
        if (suppliers !== undefined) offlineState.suppliers = suppliers;
        if (purchase_orders !== undefined && Array.isArray(purchase_orders)) {
          offlineState.purchase_orders = enforceClosedPeriodDataLock(
            purchase_orders.map(sanitizePurchaseOrder),
            offlineState.purchase_orders || [],
            effectiveClosedPeriods,
            (po: any) => getLocalPeriodFromTimestamp(po?.date)
          );
        }
        if (employees !== undefined && Array.isArray(employees)) {
          offlineState.employees = employees.map(sanitizeEmployee);
        }
        if (contracts !== undefined && Array.isArray(contracts)) {
          offlineState.contracts = contracts.map(sanitizeEmployeeContract);
        }
        if (employeeShifts !== undefined) offlineState.employeeShifts = employeeShifts;
        if (attendances !== undefined) offlineState.attendances = attendances;
        if (dailyAttendances !== undefined) offlineState.dailyAttendances = dailyAttendances;
        if (dailyChecklists !== undefined) offlineState.dailyChecklists = dailyChecklists;
        if (kpiRecords !== undefined && Array.isArray(kpiRecords)) {
          offlineState.kpiRecords = kpiRecords.map(sanitizeKPIRecord);
        }
        if (kpiTasks !== undefined && Array.isArray(kpiTasks)) {
          offlineState.kpiTasks = kpiTasks.map(sanitizeKpiTask);
        }
        if (kpiBonusRules !== undefined && Array.isArray(kpiBonusRules)) {
          offlineState.kpiBonusRules = kpiBonusRules.map(sanitizeKpiBonusRule);
        }
        if (audit_logs !== undefined && Array.isArray(audit_logs)) {
          offlineState.audit_logs = mergeByIdPreservingExisting(audit_logs, offlineState.audit_logs || []);
        }
        bumpDataVersion();
        return res.json({ success: true, v: getServerDataVersion(), serverTime: new Date().toISOString() });
      }

      await db.transaction(async (tx) => {
        // --- SNAPSHOT DATA TRANSAKSIONAL POS, REKENING KAS & KATEGORI AGAR TIDAK TERHAPUS MULTI-DEVICE ---
        let existingPaidIds = new Set<string>();
        let existingSettingsRow: any = null;
        let protectedPosSales: any[] = [];
        let protectedPosCash: any[] = [];
        let protectedPosMovements: any[] = [];
        let protectedAuditLogs: any[] = [];
        let protectedActiveSessions: any[] = [];
        let protectedDbAllCashTx: any[] = [];
        let existingClosedPeriods: any[] = [];
        let existingDbRecaps: any[] = [];
        let existingDbPayrolls: any[] = [];
        let existingDbBudgets: any[] = [];
        let existingDbPurchaseOrders: any[] = [];
        let existingDbSalesTransactions: any[] = [];
        let existingDbStockOpnames: any[] = [];
        let existingDbStockOpnameItems: any[] = [];

        if (
          closed_periods !== undefined ||
          cash_transactions !== undefined ||
          daily_sales_recaps !== undefined ||
          payroll_records !== undefined ||
          sales_transactions !== undefined ||
          stock_opnames !== undefined ||
          stock_opname_items !== undefined ||
          purchase_orders !== undefined ||
          budgets !== undefined
        ) {
          existingClosedPeriods = await tx.select().from(schema.closedPeriods);
        }
        const effectiveDbClosedPeriods =
          closed_periods !== undefined
            ? protectClosedPeriodsOnSync(requestUser.role, closed_periods, existingClosedPeriods)
            : existingClosedPeriods;
        if (daily_sales_recaps !== undefined) {
          existingDbRecaps = await tx.select().from(schema.dailySalesRecaps);
        }
        if (payroll_records !== undefined) {
          existingDbPayrolls = await tx.select().from(schema.payrollRecords);
        }
        if (budgets !== undefined) {
          existingDbBudgets = await tx.select().from(schema.budgets);
        }
        if (purchase_orders !== undefined) {
          existingDbPurchaseOrders = await tx.select().from(schema.purchaseOrders);
        }
        if (sales_transactions !== undefined) {
          existingDbSalesTransactions = await tx.select().from(schema.salesTransactions);
        }
        if (stock_opnames !== undefined || stock_opname_items !== undefined) {
          existingDbStockOpnames = await tx.select().from(schema.stockOpnames);
        }
        if (stock_opname_items !== undefined) {
          existingDbStockOpnameItems = await tx.select().from(schema.stockOpnameItems);
        }

        const needPosOrdersCheck =
          cash_transactions !== undefined ||
          stock_movements !== undefined ||
          sales_transactions !== undefined;

        let posOrderIds = new Set<string>();
        if (cash_transactions !== undefined) {
          protectedDbAllCashTx = await tx.select().from(schema.cashTransactions);
        }

        if (needPosOrdersCheck) {
          const ordRows = await tx.select({ id: schema.orders.id, status: schema.orders.status, receiptNo: schema.orders.receiptNo }).from(schema.orders);
          const voidReceipts = new Set<string>();
          for (const o of ordRows) {
            posOrderIds.add(String(o.id));
            if (o.status === "VOID" || o.status === "CANCELLED") {
              voidReceipts.add(`POS-${o.receiptNo}`);
            }
          }
          if (sales_transactions !== undefined) {
            const dbPosSales = await tx
              .select()
              .from(schema.salesTransactions)
              .where(like(schema.salesTransactions.importLogId, "POS-%"));
            protectedPosSales = dbPosSales.filter((s) => !voidReceipts.has(String(s.importLogId)));
          }
          if (cash_transactions !== undefined) {
            protectedPosCash = protectedDbAllCashTx.filter((ct) => ct.referenceId && posOrderIds.has(String(ct.referenceId)));
          }
          if (stock_movements !== undefined) {
            const dbMoves = await tx.select().from(schema.stockMovements);
            protectedPosMovements = dbMoves.filter((sm) => sm.referenceId && posOrderIds.has(String(sm.referenceId)));
          }
        }

        const hasValidCashAccounts =
          Array.isArray(cash_accounts) && cash_accounts.length > 0;
        if ((settings !== undefined && settings !== null) || hasValidCashAccounts) {
          const stRows = await tx.select().from(schema.settings).limit(1);
          existingSettingsRow = stRows[0] || null;
        }
        if (audit_logs !== undefined) {
          protectedAuditLogs = await tx.select().from(schema.auditLogs);
        }
        if (device_sessions !== undefined) {
          const sessRows = await tx.select().from(schema.deviceSessions);
          protectedActiveSessions = sessRows.filter((s) => s.status === "ACTIVE");
        }

        const preDeleteCashTxs = hasValidCashAccounts
          ? await tx
              .select({ accountId: schema.cashTransactions.accountId })
              .from(schema.cashTransactions)
          : [];
        const preDeleteRecaps = hasValidCashAccounts
          ? await tx
              .select({
                cashAccountId: schema.dailySalesRecaps.cashAccountId,
                bankAccountId: schema.dailySalesRecaps.bankAccountId,
                qrisAccountId: schema.dailySalesRecaps.qrisAccountId,
                edcAccountId: schema.dailySalesRecaps.edcAccountId,
                transferAccountId: schema.dailySalesRecaps.transferAccountId,
                onlineDeliveryAccountId: schema.dailySalesRecaps.onlineDeliveryAccountId,
              })
              .from(schema.dailySalesRecaps)
          : [];

        // --- PHASE 1: DELETES (Child -> Parent) ---
        if (promotions !== undefined) {
          await tx.delete(schema.promotions);
        }
        if (products !== undefined) {
          await tx.delete(schema.products);
        }
        if (batch_preparations !== undefined) {
          await tx.delete(schema.batchPreparations);
        }
        if (device_sessions !== undefined) {
          await tx.delete(schema.deviceSessions);
        }
        if (stock_opname_items !== undefined) {
          await tx.delete(schema.stockOpnameItems);
        }
        // stock_opnames di-upsert di Phase 2 agar delta sync tidak memicu ON DELETE CASCADE ke stock_opname_items
        if (bank_statement_lines !== undefined) {
          await tx.delete(schema.bankStatementLines);
        }
        // bank_reconciliations di-upsert di Phase 2 agar delta sync tidak memicu ON DELETE CASCADE ke bank_statement_lines
        if (shifts !== undefined) {
          await tx.delete(schema.shifts);
        }
        if (audit_logs !== undefined) {
          await tx.delete(schema.auditLogs);
        }
        if (recipes !== undefined) {
          await tx.delete(schema.recipes);
        }
        if (sales_import_logs !== undefined) {
          await tx.delete(schema.salesImportLogs);
        }
        if (sales_transactions !== undefined) {
          await tx.delete(schema.salesTransactions);
        }
        if (daily_sales_recaps !== undefined) {
          await tx.delete(schema.dailySalesRecaps);
        }
        if (stock_movements !== undefined) {
          await tx.delete(schema.stockMovements);
        }
        if (cash_transactions !== undefined) {
          await tx.delete(schema.cashTransactions);
        }
        if (purchase_orders !== undefined) {
          await tx.delete(schema.purchaseOrders);
        }
        if (ingredients !== undefined) {
          await tx.delete(schema.ingredients);
        }
        if (suppliers !== undefined) {
          await tx.delete(schema.suppliers);
        }
        if (payroll_records !== undefined) {
          const existingPaid = await tx.select({ id: schema.payrollRecords.id }).from(schema.payrollRecords).where(eq(schema.payrollRecords.status, "PAID"));
          existingPaid.forEach(r => existingPaidIds.add(r.id));
          await tx.delete(schema.payrollRecords).where(not(eq(schema.payrollRecords.status, "PAID")));
        }
        if (kpiRecords !== undefined) {
          await tx.delete(schema.kpiRecords);
        }
        if (kpiTasks !== undefined) {
          await tx.delete(schema.kpiTasks);
        }
        if (kpiBonusRules !== undefined) {
          await tx.delete(schema.kpiBonusRules);
        }
        if (attendances !== undefined) {
          await tx.delete(schema.attendanceRecords);
        }
        if (dailyAttendances !== undefined) await tx.delete(schema.dailyAttendances);
        if (dailyChecklists !== undefined) await tx.delete(schema.dailyChecklists);
        if (employeeShifts !== undefined) await tx.delete(schema.employeeShifts);
        if (contracts !== undefined) {
          await tx.delete(schema.employeeContracts);
        }
        // employees di-upsert di Phase 2 agar delta sync tidak memicu ON DELETE CASCADE ke contracts/attendances/kpi_records
        if (budgets !== undefined) {
          await tx.delete(schema.budgets);
        }
        // Jangan pernah hapus seluruh kategori atau pos kas jika payload kosong ([]) atau null
        const hasValidExpenseCategories =
          Array.isArray(expense_categories) && expense_categories.length > 0;

        let guardedExpenseCategories = hasValidExpenseCategories ? expense_categories : null;
        let existingDbCategoriesSnapshot: any[] = [];
        if (hasValidExpenseCategories) {
          existingDbCategoriesSnapshot = await tx.select().from(schema.expenseCategories);
          guardedExpenseCategories = protectCoreExpenseCategoriesOnSync(
            expense_categories,
            existingDbCategoriesSnapshot
          );
          // expense_categories di-upsert di Phase 2 agar FK cash_transactions/budgets tidak crash (23503)
        }
        const hasValidUsers = Array.isArray(users) && users.length > 0;
        if (hasValidUsers) {
          if (currentUsersDB.length === 0) {
            currentUsersDB = await tx.select().from(schema.users);
          }
          await tx.delete(schema.users);
        }
        let guardedCashAccounts = hasValidCashAccounts ? cash_accounts : null;
        if (hasValidCashAccounts) {
          const existingDbCashAccounts = await tx.select().from(schema.cashAccounts);
          const existingDivMap = parseJsonObjectSafe(existingSettingsRow?.divisionKpiBonusTarget);
          const existingPaymentMapping = sanitizePaymentAccountMapping(
            existingDivMap.__paymentAccountMapping || settings?.paymentAccountMapping
          );
          guardedCashAccounts = protectCashAccountsOnSync(
            cash_accounts,
            existingDbCashAccounts,
            preDeleteCashTxs,
            preDeleteRecaps,
            existingPaymentMapping
          );
          await tx.delete(schema.cashAccounts);
        }
        if (settings !== undefined && settings !== null) {
          await tx.delete(schema.settings);
        }
        if (closed_periods !== undefined) {
          await tx.delete(schema.closedPeriods);
        }

        // --- PHASE 2: INSERTS (Parent -> Child) ---
        let validUserIds: Set<string> | null = null;
        const guardedUsers = hasValidUsers
          ? protectSuperAdminAccountsOnSync(requestUser.role, users, currentUsersDB)
          : null;
        if (guardedUsers) {
          validUserIds = new Set(guardedUsers.map((u: any) => String(u.id)));
        }

        if (settings !== undefined && settings !== null) {
          const incomingSt = Array.isArray(settings) ? settings[0] : settings;
          await tx
            .insert(schema.settings)
            .values([
              sanitizeSettings(
                incomingSt,
                existingSettingsRow,
                isPrivilegedSyncUser,
                isSuperAdminSyncUser
              ),
            ]);
        }
        if (hasValidCashAccounts && guardedCashAccounts) {
          if (guardedCashAccounts.length > 0) {
            await tx.insert(schema.cashAccounts).values(guardedCashAccounts.map(sanitizeCashAccount)).onConflictDoNothing();
          }
        }
        if (guardedUsers && guardedUsers.length > 0) {
          await tx.insert(schema.users).values(
            guardedUsers.map((u: any) => {
              const ex = currentUsersDB.find((cu) => cu.id === String(u.id));
              return sanitizeUserForInsert(u, ex?.pin, ex);
            })
          );
          if (validUserIds) {
            const allDbSessions = await tx
              .select({ id: schema.deviceSessions.id, userId: schema.deviceSessions.userId })
              .from(schema.deviceSessions);
            for (const s of allDbSessions) {
              if (!validUserIds.has(String(s.userId))) {
                await tx.delete(schema.deviceSessions).where(eq(schema.deviceSessions.id, s.id));
              }
            }
          }
        }
        if (hasValidExpenseCategories && guardedExpenseCategories) {
          const sortedCategories = [...guardedExpenseCategories]
            .sort((a, b) => (a.parentId && !b.parentId ? 1 : !a.parentId && b.parentId ? -1 : 0))
            .map(sanitizeExpenseCategory);
          const incomingCatIds = sortedCategories.map((c) => c.id);
          for (const cat of sortedCategories) {
            await tx
              .insert(schema.expenseCategories)
              .values([cat])
              .onConflictDoUpdate({
                target: schema.expenseCategories.id,
                set: {
                  name: cat.name,
                  type: cat.type,
                  parentId: cat.parentId,
                  color: cat.color,
                  icon: cat.icon,
                  isActive: cat.isActive,
                  sortOrder: cat.sortOrder,
                },
              });
          }
          const incomingCatIdSet = new Set(incomingCatIds);
          const removedCatIds = existingDbCategoriesSnapshot
            .map((c: any) => String(c.id))
            .filter((id) => !incomingCatIdSet.has(id));
          if (removedCatIds.length > 0) {
            await tx
              .update(schema.cashTransactions)
              .set({ categoryId: null })
              .where(inArray(schema.cashTransactions.categoryId, removedCatIds));
            await tx
              .update(schema.budgets)
              .set({ categoryId: null })
              .where(inArray(schema.budgets.categoryId, removedCatIds));
            await tx
              .update(schema.expenseCategories)
              .set({ parentId: null })
              .where(inArray(schema.expenseCategories.parentId, removedCatIds));
            await tx
              .delete(schema.expenseCategories)
              .where(inArray(schema.expenseCategories.id, removedCatIds));
          }
        }
        if (budgets !== undefined) {
          const lockedBudgets = enforceClosedPeriodDataLock(
            Array.isArray(budgets) ? budgets.map(sanitizeBudget) : [],
            existingDbBudgets,
            effectiveDbClosedPeriods,
            (b: any) => String(b?.period || "")
          );
          if (lockedBudgets.length > 0) {
            await tx.insert(schema.budgets).values(lockedBudgets);
          }
        }
        if (employees !== undefined) {
          if (Array.isArray(employees)) {
            const sanitizedEmps = employees.map(sanitizeEmployee);
            for (const emp of sanitizedEmps) {
              await tx
                .insert(schema.employees)
                .values([emp])
                .onConflictDoUpdate({
                  target: schema.employees.id,
                  set: {
                    username: emp.username,
                    name: emp.name,
                    position: emp.position,
                    department: emp.department,
                    employmentType: emp.employmentType,
                    startDate: emp.startDate,
                    endDate: emp.endDate,
                    phone: emp.phone,
                    email: emp.email,
                    address: emp.address,
                    status: emp.status,
                  },
                });
            }
            if (sanitizedEmps.length > 0) {
              const empIds = sanitizedEmps.map((e) => e.id);
              await tx
                .delete(schema.employees)
                .where(notInArray(schema.employees.id, empIds));
            } else if (contracts !== undefined && attendances !== undefined && kpiRecords !== undefined) {
              await tx.delete(schema.employees);
            }
          }
        }
        if (dailyAttendances !== undefined) {
          if (Array.isArray(dailyAttendances) && dailyAttendances.length > 0) {
            await tx.insert(schema.dailyAttendances).values(dailyAttendances.map(sanitizeDailyAttendance));
          }
        }
        if (dailyChecklists !== undefined) {
          if (Array.isArray(dailyChecklists) && dailyChecklists.length > 0) {
            await tx.insert(schema.dailyChecklists).values(dailyChecklists.map(sanitizeDailyChecklist));
          }
        }
        if (employeeShifts !== undefined) {
          if (Array.isArray(employeeShifts) && employeeShifts.length > 0) {
            await tx.insert(schema.employeeShifts).values(employeeShifts.map(sanitizeEmployeeShift));
          }
        }
        if (contracts !== undefined) {
          if (Array.isArray(contracts) && contracts.length > 0) {
            await tx.insert(schema.employeeContracts).values(contracts.map(sanitizeEmployeeContract));
          }
        }
        if (attendances !== undefined) {
          if (Array.isArray(attendances) && attendances.length > 0) {
            await tx.insert(schema.attendanceRecords).values(attendances.map(sanitizeAttendanceRecord));
          }
        }
        if (kpiRecords !== undefined) {
          if (Array.isArray(kpiRecords) && kpiRecords.length > 0) {
            await tx.insert(schema.kpiRecords).values(kpiRecords.map(sanitizeKPIRecord));
          }
        }
        if (kpiTasks !== undefined) {
          if (Array.isArray(kpiTasks) && kpiTasks.length > 0) {
            await tx.insert(schema.kpiTasks).values(kpiTasks.map(sanitizeKpiTask));
          }
        }
        if (kpiBonusRules !== undefined) {
          if (Array.isArray(kpiBonusRules) && kpiBonusRules.length > 0) {
            await tx.insert(schema.kpiBonusRules).values(kpiBonusRules.map(sanitizeKpiBonusRule));
          }
        }
        if (payroll_records !== undefined) {
          const incomingFiltered = Array.isArray(payroll_records)
            ? payroll_records.filter((pr: any) => !existingPaidIds.has(pr.id))
            : [];
          const existingUnpaidOrAll = existingDbPayrolls.filter((pr: any) => !existingPaidIds.has(pr.id));
          const lockedPayrolls = enforceClosedPeriodDataLock(
            incomingFiltered,
            existingUnpaidOrAll,
            effectiveDbClosedPeriods,
            (p: any) => String(p?.period || "")
          );
          if (lockedPayrolls.length > 0) {
            await tx.insert(schema.payrollRecords).values(lockedPayrolls.map(sanitizePayrollRecord));
          }
        }
        if (suppliers !== undefined) {
          if (Array.isArray(suppliers) && suppliers.length > 0) {
            await tx.insert(schema.suppliers).values(suppliers.map(sanitizeSupplier));
          }
        }
        if (ingredients !== undefined) {
          if (Array.isArray(ingredients) && ingredients.length > 0) {
            await tx.insert(schema.ingredients).values(ingredients.map(sanitizeIngredient));
          }
        }
        if (purchase_orders !== undefined) {
          const lockedPos = enforceClosedPeriodDataLock(
            Array.isArray(purchase_orders) ? purchase_orders.map(sanitizePurchaseOrder) : [],
            existingDbPurchaseOrders,
            effectiveDbClosedPeriods,
            (po: any) => getLocalPeriodFromTimestamp(po?.date)
          );
          if (lockedPos.length > 0) {
            await tx.insert(schema.purchaseOrders).values(lockedPos);
          }
        }
        if (closed_periods !== undefined) {
          if (Array.isArray(effectiveDbClosedPeriods) && effectiveDbClosedPeriods.length > 0) {
            const sanitizedClosed = effectiveDbClosedPeriods.map(sanitizeClosedPeriodForDb);
            await tx.execute(sql.raw("SAVEPOINT sp_closed_periods"));
            try {
              await tx.insert(schema.closedPeriods).values(sanitizedClosed);
              await tx.execute(sql.raw("RELEASE SAVEPOINT sp_closed_periods"));
            } catch {
              await tx.execute(sql.raw("ROLLBACK TO SAVEPOINT sp_closed_periods"));
              const withoutSnap = sanitizedClosed.map(({ snapshotJson: _sj, ...rest }) => rest);
              await tx.insert(schema.closedPeriods).values(withoutSnap as any);
              await tx.execute(sql.raw("RELEASE SAVEPOINT sp_closed_periods"));
            }
          }
        }
        if (cash_transactions !== undefined) {
          const lockedCashTx = enforceClosedPeriodDataLock(
            Array.isArray(cash_transactions) ? cash_transactions : [],
            protectedDbAllCashTx,
            effectiveDbClosedPeriods,
            (t: any) => getLocalPeriodFromTimestamp(t?.date)
          );
          const mergedCashTx = mergeByIdPreservingExisting(
            lockedCashTx,
            protectedPosCash
          );
          if (mergedCashTx.length > 0) {
            await tx.insert(schema.cashTransactions).values(mergedCashTx.map(sanitizeCashTransaction));
          }
        }
        if (stock_movements !== undefined) {
          const mergedMovements = mergeByIdPreservingExisting(
            Array.isArray(stock_movements) ? stock_movements : [],
            protectedPosMovements
          );
          if (mergedMovements.length > 0) {
            await tx.insert(schema.stockMovements).values(mergedMovements.map(sanitizeStockMovement));
          }
        }
        if (sales_transactions !== undefined) {
          const lockedSales = enforceClosedPeriodDataLock(
            Array.isArray(sales_transactions) ? sales_transactions : [],
            existingDbSalesTransactions,
            effectiveDbClosedPeriods,
            (s: any) => getLocalPeriodFromTimestamp(s?.date)
          );
          const mergedSales = mergeByIdPreservingExisting(
            lockedSales,
            protectedPosSales
          );
          if (mergedSales.length > 0) {
            await tx.insert(schema.salesTransactions).values(mergedSales.map(sanitizeSalesTransaction));
          }
        }
        if (daily_sales_recaps !== undefined) {
          const sanitizedIncomingRecaps = Array.isArray(daily_sales_recaps)
            ? daily_sales_recaps.map(sanitizeDailySalesRecap)
            : [];
          const lockedRecaps = enforceClosedPeriodDataLock(
            sanitizedIncomingRecaps,
            existingDbRecaps,
            effectiveDbClosedPeriods,
            (r: any) => getLocalPeriodFromTimestamp(r?.date)
          );
          if (lockedRecaps.length > 0) {
            await tx
              .insert(schema.dailySalesRecaps)
              .values(lockedRecaps)
              .onConflictDoNothing();
          }
        }
        if (recipes !== undefined) {
          if (Array.isArray(recipes) && recipes.length > 0) {
            const uniqueRecipes = dedupeRecipesByMenuName(recipes);
            if (uniqueRecipes.length > 0) {
              await tx.insert(schema.recipes).values(uniqueRecipes.map(sanitizeRecipe)).onConflictDoNothing();
            }
          }
        }
        if (sales_import_logs !== undefined) {
          if (Array.isArray(sales_import_logs) && sales_import_logs.length > 0) {
            await tx.insert(schema.salesImportLogs).values(sales_import_logs.map(sanitizeSalesImportLog));
          }
        }
        if (audit_logs !== undefined) {
          const mergedAudit = mergeByIdPreservingExisting(
            Array.isArray(audit_logs) ? audit_logs : [],
            protectedAuditLogs
          );
          let filteredItems = mergedAudit;
          if (validUserIds !== null) {
            filteredItems = mergedAudit.filter((item: any) => validUserIds!.has(String(item.userId)));
          }
          if (filteredItems.length > 0) {
            await tx.insert(schema.auditLogs).values(filteredItems.map(sanitizeAuditLog));
          }
        }
        if (shifts !== undefined) {
          if (Array.isArray(shifts) && shifts.length > 0) {
            let filteredItems = shifts;
            if (validUserIds !== null) {
              filteredItems = shifts.filter((item: any) => validUserIds!.has(String(item.userId)));
            }
            if (filteredItems.length > 0) {
              await tx.insert(schema.shifts).values(filteredItems.map(sanitizeShift));
            }
          }
        }
        if (bank_reconciliations !== undefined) {
          if (Array.isArray(bank_reconciliations)) {
            const sanitizedRecons = bank_reconciliations.map(sanitizeBankReconciliation);
            for (const rec of sanitizedRecons) {
              await tx
                .insert(schema.bankReconciliations)
                .values([rec])
                .onConflictDoUpdate({
                  target: schema.bankReconciliations.id,
                  set: {
                    period: rec.period,
                    bankName: rec.bankName,
                    accountNumber: rec.accountNumber,
                    openingBalance: rec.openingBalance,
                    closingBalance: rec.closingBalance,
                    status: rec.status,
                    notes: rec.notes,
                    createdBy: rec.createdBy,
                  },
                });
            }
            if (sanitizedRecons.length > 0) {
              await tx
                .delete(schema.bankReconciliations)
                .where(notInArray(schema.bankReconciliations.id, sanitizedRecons.map((r) => r.id)));
            } else if (bank_statement_lines !== undefined) {
              await tx.delete(schema.bankReconciliations);
            }
          }
        }
        if (bank_statement_lines !== undefined) {
          if (Array.isArray(bank_statement_lines) && bank_statement_lines.length > 0) {
            await tx.insert(schema.bankStatementLines).values(bank_statement_lines.map(sanitizeBankStatementLine));
          }
        }
        const opnamePeriodMap = new Map<string, string>();
        for (const op of existingDbStockOpnames) {
          opnamePeriodMap.set(String(op.id), getLocalPeriodFromTimestamp(op?.date));
        }
        let validOpnameIds: Set<string> | null = null;
        if (stock_opnames !== undefined) {
          if (Array.isArray(stock_opnames)) {
            const sanitizedOpnames = stock_opnames.map(sanitizeStockOpname);
            const lockedOpnames = enforceClosedPeriodDataLock(
              sanitizedOpnames,
              existingDbStockOpnames,
              effectiveDbClosedPeriods,
              (o: any) => getLocalPeriodFromTimestamp(o?.date)
            );
            validOpnameIds = new Set(lockedOpnames.map((o) => String(o.id)));
            for (const op of lockedOpnames) {
              opnamePeriodMap.set(String(op.id), getLocalPeriodFromTimestamp(op?.date));
              await tx
                .insert(schema.stockOpnames)
                .values([op])
                .onConflictDoUpdate({
                  target: schema.stockOpnames.id,
                  set: {
                    date: op.date,
                    status: op.status,
                    notes: op.notes,
                    createdBy: op.createdBy,
                  },
                });
            }
            if (lockedOpnames.length > 0) {
              await tx
                .delete(schema.stockOpnames)
                .where(notInArray(schema.stockOpnames.id, lockedOpnames.map((o) => o.id)));
            } else if (stock_opname_items !== undefined) {
              await tx.delete(schema.stockOpnames);
            }
          }
        }
        if (stock_opname_items !== undefined) {
          const rawItems = Array.isArray(stock_opname_items)
            ? stock_opname_items.map(sanitizeStockOpnameItem)
            : [];
          const lockedItems = enforceClosedPeriodDataLock(
            rawItems,
            existingDbStockOpnameItems,
            effectiveDbClosedPeriods,
            (it: any) => opnamePeriodMap.get(String(it?.opnameId || "")) || ""
          );
          const validItems = validOpnameIds
            ? lockedItems.filter((i: any) => validOpnameIds!.has(String(i.opnameId || "")))
            : lockedItems;
          if (validItems.length > 0) {
            await tx.execute(sql.raw("SAVEPOINT sp_stock_opname_items"));
            try {
              await tx.insert(schema.stockOpnameItems).values(validItems);
              await tx.execute(sql.raw("RELEASE SAVEPOINT sp_stock_opname_items"));
            } catch (_insErr: any) {
              await tx.execute(sql.raw("ROLLBACK TO SAVEPOINT sp_stock_opname_items"));
              const withoutDiff = validItems.map((s: any) => {
                const { difference, ...rest } = s;
                return rest;
              });
              await tx.insert(schema.stockOpnameItems).values(withoutDiff as any);
              await tx.execute(sql.raw("RELEASE SAVEPOINT sp_stock_opname_items"));
            }
          }
        }
        if (device_sessions !== undefined) {
          const mergedSessions = mergeByIdPreservingExisting(
            Array.isArray(device_sessions) ? device_sessions : [],
            protectedActiveSessions
          );
          let filteredItems = mergedSessions;
          if (validUserIds !== null) {
            filteredItems = mergedSessions.filter((item: any) => validUserIds!.has(String(item.userId)));
          }
          if (filteredItems.length > 0) {
            await tx.insert(schema.deviceSessions).values(filteredItems.map(sanitizeDeviceSession));
          }
        }
        if (products !== undefined) {
          if (Array.isArray(products) && products.length > 0) {
            await tx.insert(schema.products).values(products.map((p: any) => ({
              id: String(p.id),
              name: String(p.name),
              category: String(p.category || "COFFEE"),
              productGroup: p.productGroup || null,
              division: String(p.division || "BAR"),
              description: p.description || null,
              imageUrl: p.imageUrl || null,
              isActive: Boolean(p.isActive !== false),
              variants: Array.isArray(p.variants) ? p.variants : [],
              modifierGroups: Array.isArray(p.modifierGroups) ? p.modifierGroups : [],
              createdAt: p.createdAt || new Date().toISOString(),
              updatedAt: p.updatedAt || new Date().toISOString(),
            })));
          }
        }
        if (batch_preparations !== undefined) {
          if (Array.isArray(batch_preparations) && batch_preparations.length > 0) {
            await tx.insert(schema.batchPreparations).values(batch_preparations.map((bp: any) => ({
              id: String(bp.id),
              name: String(bp.name),
              targetIngredientId: String(bp.targetIngredientId),
              targetIngredientName: bp.targetIngredientName || null,
              yieldQuantity: Number(bp.yieldQuantity || 0),
              yieldUnit: String(bp.yieldUnit || "ml"),
              ingredients: Array.isArray(bp.ingredients) ? bp.ingredients : [],
              division: String(bp.division || "BAR"),
              notes: bp.notes || null,
              lastPreparedDate: bp.lastPreparedDate || null,
            })));
          }
        }
        if (promotions !== undefined) {
          if (Array.isArray(promotions) && promotions.length > 0) {
            await tx.insert(schema.promotions).values(promotions.map(sanitizePromotion));
          }
        }
      });
      bumpDataVersion();
      res.json({ success: true, v: getServerDataVersion(), serverTime: new Date().toISOString() });
    } catch (e) {
      console.error("Save error (running in offline mode):", e);
      // Store in memory for offline usage so it doesn't get overwritten on next GET
      // Do NOT mask the error as offline if the db is reachable. We want the client to know it failed.
      console.error("Transaction failed due to constraint or logic error. Returning 500.");
      return res.status(500).json({ error: e.message || "Sync transaction failed" });
    }
  });


  app.post("/api/import/sales", async (req, res) => {
    try {
      const requestUser = await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "FINANCE"]);
      if (!requestUser) return;

      const { sales_transactions, log } = req.body;

      // ── ATURAN ANTI DOUBLE COUNT (Import Arsip) ──────────────────────────
      // Cek apakah file dengan nama yang sama sudah pernah berhasil diimpor
      if (log?.fileName) {
        if (isDbConnected) {
          try {
            const existingLogs = await db
              .select()
              .from(schema.salesImportLogs)
              .where(and(eq(schema.salesImportLogs.fileName, log.fileName), eq(schema.salesImportLogs.status, "SUCCESS")));
            if (existingLogs.length > 0) {
              return res.status(400).json({
                error: `File "${log.fileName}" sudah pernah diimpor pada ${new Date(existingLogs[0].importDate).toLocaleString("id-ID", { timeZone: DEFAULT_STORE_TIMEZONE })}. Impor ditolak untuk mencegah double count omzet dan pemotongan stok bahan berulang.`,
              });
            }
          } catch (chkErr) {
            console.warn("Could not check duplicate import logs in DB:", chkErr);
          }
        } else if (offlineState) {
          const existing = (offlineState.sales_import_logs || []).find(
            (l: any) => l.fileName === log.fileName && l.status === "SUCCESS"
          );
          if (existing) {
            return res.status(400).json({
              error: `File "${log.fileName}" sudah pernah diimpor pada ${new Date(existing.importDate).toLocaleString("id-ID", { timeZone: DEFAULT_STORE_TIMEZONE })}. Impor ditolak untuk mencegah double count omzet dan pemotongan stok bahan berulang.`,
            });
          }
        }
      }

      if (!log?.fileName || !String(log.fileName).trim()) {
        return res.status(400).json({ error: "Nama file impor wajib disertakan." });
      }
      if (!Array.isArray(sales_transactions) || sales_transactions.length === 0) {
        return res.status(400).json({ error: "Daftar transaksi penjualan tidak boleh kosong." });
      }

      const activeClosedSet = await getActiveClosedPeriodSet();
      const lockedImportPeriods = Array.from(
        new Set(
          sales_transactions
            .map((s: any) => getLocalPeriodFromTimestamp(s?.date))
            .filter((p) => Boolean(p) && activeClosedSet.has(p))
        )
      );
      if (lockedImportPeriods.length > 0) {
        return res.status(400).json({
          error: `Impor ditolak: terdapat transaksi pada periode tutup buku (${lockedImportPeriods.join(", ")}).`,
        });
      }

      const logId = crypto.randomUUID();
      const nowIso = new Date().toISOString();

      if (!isDbConnected && offlineState) {
        offlineState.sales_import_logs = offlineState.sales_import_logs || [];
        offlineState.sales_transactions = offlineState.sales_transactions || [];
        offlineState.stock_movements = offlineState.stock_movements || [];
        offlineState.ingredients = offlineState.ingredients || [];

        offlineState.sales_import_logs.unshift(
          sanitizeSalesImportLog({
            id: logId,
            importDate: nowIso,
            fileName: log.fileName,
            rowCount: Number(log.rowCount) || sales_transactions.length,
            status: "SUCCESS",
            createdBy: log.createdBy || requestUser.name || "System",
          })
        );

        const sanitizedTxs = sales_transactions.map((s: any) => ({
          ...sanitizeSalesTransaction(s),
          importLogId: logId,
        }));
        offlineState.sales_transactions.unshift(...sanitizedTxs);

        const rawOffSt = Array.isArray(offlineState.settings) ? offlineState.settings[0] : offlineState.settings;
        const shouldAutoDeduct = rawOffSt?.autoDeductStockOnSale === true;
        if (shouldAutoDeduct) {
          const allRecipes = offlineState.recipes || [];
          for (const s of sanitizedTxs) {
            const recipe = allRecipes.find(
              (r: any) => String(r.menuName || "").toLowerCase() === String(s.menuName || "").toLowerCase()
            );
            if (!recipe) continue;
            let ingredientsList: any[] = [];
            try {
              ingredientsList = Array.isArray(recipe.ingredients)
                ? recipe.ingredients
                : JSON.parse(recipe.ingredients || "[]");
            } catch {
              ingredientsList = [];
            }
            for (const reqIng of ingredientsList) {
              const ing = offlineState.ingredients.find((i: any) => i.id === reqIng.ingredientId);
              if (!ing) continue;
              const qtyToDeduct = (Number(reqIng.quantity) || 0) * (Number(s.quantitySold) || 0);
              if (qtyToDeduct <= 0) continue;
              ing.currentStock = Number(((Number(ing.currentStock) || 0) - qtyToDeduct).toFixed(4));
              offlineState.stock_movements.push({
                id: crypto.randomUUID(),
                ingredientId: reqIng.ingredientId,
                type: "OUT",
                quantity: qtyToDeduct,
                date: nowIso,
                note: `Auto deduction for sales: ${s.menuName} (${s.quantitySold}x)`,
                unitCost: Math.round(Number(ing.costPerUnit) || 0),
                totalCost: Math.round((Number(ing.costPerUnit) || 0) * qtyToDeduct),
                referenceId: s.id,
                location: null,
                createdBy: "System",
              });
            }
          }
        }

        bumpDataVersion();
        return res.json({ success: true, logId });
      }

      await db.transaction(async (tx) => {
        // Insert log
        await tx.insert(schema.salesImportLogs).values({
          id: logId,
          importDate: nowIso,
          fileName: log.fileName,
          rowCount: Number(log.rowCount) || sales_transactions.length,
          status: "SUCCESS",
          createdBy: log.createdBy || requestUser.name || "System",
        });

        // Insert transactions
        const transactions = sales_transactions.map((s: any) => ({
          ...sanitizeSalesTransaction(s),
          importLogId: logId,
        }));
        await tx.insert(schema.salesTransactions).values(transactions);

        const currentSettings = await tx.select().from(schema.settings).limit(1);
        const shouldAutoDeduct = currentSettings[0]?.autoDeductStockOnSale === true;
        if (shouldAutoDeduct) {
          // Process stock reduction based on recipes
          const allRecipes = await tx.select().from(schema.recipes);
          const allIngredients = await tx.select().from(schema.ingredients);
          const stockMovementsToInsert: any[] = [];

          for (const s of transactions) {
            const recipe = allRecipes.find(r => r.menuName.toLowerCase() === s.menuName.toLowerCase());
            if (recipe) {
              let ingredientsList: any[] = [];
              try {
                ingredientsList = JSON.parse(recipe.ingredients);
              } catch (err) {
                console.warn(`Failed to parse recipe ingredients for ${recipe.menuName}`);
              }
              for (const reqIng of ingredientsList) {
                const dbIngredient = allIngredients.find(i => i.id === reqIng.ingredientId);
                if (dbIngredient) {
                  const qtyToDeduct = reqIng.quantity * s.quantitySold;
                  const nextStock = Number((Number(dbIngredient.currentStock) - qtyToDeduct).toFixed(4));
                  // Deduct current stock
                  await tx.update(schema.ingredients)
                    .set({ currentStock: nextStock })
                    .where(eq(schema.ingredients.id, reqIng.ingredientId));
                  // Update local copy to prevent sequential overwriting
                  dbIngredient.currentStock = nextStock;

                  // Add stock movement log
                  stockMovementsToInsert.push({
                    id: crypto.randomUUID(),
                    ingredientId: reqIng.ingredientId,
                    type: "OUT",
                    quantity: qtyToDeduct,
                    date: nowIso,
                    note: `Auto deduction for sales: ${s.menuName} (${s.quantitySold}x)`,
                    unitCost: Math.round(Number(dbIngredient.costPerUnit) || 0),
                    totalCost: Math.round((Number(dbIngredient.costPerUnit) || 0) * qtyToDeduct),
                    referenceId: s.id,
                    location: null,
                    createdBy: "System"
                  });
                }
              }
            }
          }

          if (stockMovementsToInsert.length > 0) {
            await tx.insert(schema.stockMovements).values(stockMovementsToInsert);
          }
        }
      });
      bumpDataVersion();
      res.json({ success: true, logId });
    } catch (e) {
      console.error("Import sales error:", e);
      res.status(500).json({ error: "Internal error" });
    }
  });
}

export function registerGenericCrudRoutes(app: express.Express, ctx: ServerContext) {
  const {
    isDbConnected,
    bumpDataVersion,
    rbacMiddleware,
    getActiveClosedPeriodSet,
  } = ctx;

  const auditLogMiddleware = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    const originalSend = res.json;
    res.json = function (body) {
      if (res.statusCode >= 200 && res.statusCode < 300 && body?.success) {
        const userId = String((req as any).authUser?.id || "System");
        const action =
          req.method === "POST"
            ? "CREATE"
            : req.method === "PUT"
              ? "UPDATE"
              : "DELETE";
        const tableName = req.params.table;
        const recordId = req.params.id || req.body?.id || "unknown";

        if (isDbConnected) {
          db.insert(schema.auditLogs)
            .values({
              id: crypto.randomUUID(),
              userId,
              action,
              tableName,
              recordId,
              timestamp: new Date().toISOString(),
            })
            .catch((err) => console.error("Failed to write audit log:", err));
        }
      }
      return originalSend.call(this, body);
    };
    next();
  };

  const PERIOD_LOCKED_GENERIC_TABLES = new Set([
    "cash_transactions",
    "daily_sales_recaps",
    "payroll_records",
    "purchase_orders",
    "sales_transactions",
  ]);

  const extractGenericRowPeriod = (tableName: string, row: any): string | null => {
    if (!row || typeof row !== "object") return null;
    if (tableName === "payroll_records") {
      const p = String(row.period || "").trim().slice(0, 7);
      return /^\d{4}-\d{2}$/.test(p) ? p : null;
    }
    if (row.date) return getLocalPeriodFromTimestamp(row.date);
    if (row.createdAt) return getLocalPeriodFromTimestamp(row.createdAt);
    return null;
  };

  app.post(
    "/api/:table",
    rbacMiddleware,
    auditLogMiddleware,
    async (req, res) => {
      try {
        if (!isDbConnected) {
          return res.status(503).json({ error: "Database sedang offline." });
        }
        const tableName = req.params.table;
        const table = getTable(tableName);
        if (!table) return res.status(404).json({ error: "Table not found" });
        const payload = sanitizeGenericInsertPayload(tableName, req.body);
        if (PERIOD_LOCKED_GENERIC_TABLES.has(tableName)) {
          const closedSet = await getActiveClosedPeriodSet();
          const period = extractGenericRowPeriod(tableName, payload);
          if (period && closedSet.has(period)) {
            return res.status(400).json({
              error: `Periode ${period} sudah tutup buku dan terkunci dari perubahan.`,
            });
          }
        }
        await db.insert(table).values(payload);
        bumpDataVersion();
        res.json({ success: true });
      } catch (e) {
        console.error("Insert error:", e);
        res.status(500).json({ error: "Internal error" });
      }
    },
  );

  app.put(
    "/api/:table/:id",
    rbacMiddleware,
    auditLogMiddleware,
    async (req, res) => {
      try {
        if (!isDbConnected) {
          return res.status(503).json({ error: "Database sedang offline." });
        }
        const tableName = req.params.table;
        const table = getTable(tableName);
        if (!table) return res.status(404).json({ error: "Table not found" });
        const existingRows = await db
          .select()
          .from(table)
          .where(eq(table.id, req.params.id))
          .limit(1);
        const existingRow = existingRows[0];
        if (!existingRow) {
          return res.status(404).json({ error: "Record not found" });
        }
        if (tableName === "payroll_records" && String((existingRow as any).status || "").toUpperCase() === "PAID") {
          return res.status(400).json({
            error: "Slip gaji berstatus PAID (lunas) terkunci dan tidak dapat diubah.",
          });
        }
        if (PERIOD_LOCKED_GENERIC_TABLES.has(tableName)) {
          const closedSet = await getActiveClosedPeriodSet();
          const existingPeriod = extractGenericRowPeriod(tableName, existingRow);
          const incomingPeriod = extractGenericRowPeriod(tableName, req.body);
          const lockedPeriod =
            (existingPeriod && closedSet.has(existingPeriod) ? existingPeriod : null) ||
            (incomingPeriod && closedSet.has(incomingPeriod) ? incomingPeriod : null);
          if (lockedPeriod) {
            return res.status(400).json({
              error: `Periode ${lockedPeriod} sudah tutup buku dan terkunci dari perubahan.`,
            });
          }
        }
        const { id: _ignoredId, ...rawPatch } = req.body && typeof req.body === "object" ? req.body : {};
        const mergedSanitized = sanitizeGenericInsertPayload(tableName, {
          ...existingRow,
          ...rawPatch,
          id: req.params.id,
        });
        const { id: _omitId, ...safeUpdateSet } = mergedSanitized || {};
        await db.update(table).set(safeUpdateSet).where(eq(table.id, req.params.id));
        bumpDataVersion();
        res.json({ success: true });
      } catch (e) {
        console.error("Update error:", e);
        res.status(500).json({ error: "Internal error" });
      }
    },
  );

  app.delete(
    "/api/:table/:id",
    rbacMiddleware,
    auditLogMiddleware,
    async (req, res) => {
      try {
        if (!isDbConnected) {
          return res.status(503).json({ error: "Database sedang offline." });
        }
        const tableName = req.params.table;
        const table = getTable(tableName);
        if (!table) return res.status(404).json({ error: "Table not found" });
        if (PERIOD_LOCKED_GENERIC_TABLES.has(tableName)) {
          const closedSet = await getActiveClosedPeriodSet();
          const existingRows = await db
            .select()
            .from(table)
            .where(eq(table.id, req.params.id))
            .limit(1);
          const existingPeriod = extractGenericRowPeriod(tableName, existingRows[0]);
          if (existingPeriod && closedSet.has(existingPeriod)) {
            return res.status(400).json({
              error: `Periode ${existingPeriod} sudah tutup buku dan data tidak dapat dihapus.`,
            });
          }
        }
        await db.delete(table).where(eq(table.id, req.params.id));
        bumpDataVersion();
        res.json({ success: true });
      } catch (e) {
        console.error("Delete error:", e);
        res.status(500).json({ error: "Internal error" });
      }
    },
  );
}
