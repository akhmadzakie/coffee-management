import crypto from "crypto";
import * as schema from "../src/db/schema.ts";
import {
  sanitizeIngredientRecord,
  sanitizeEmployeeRecord,
  sanitizeEmployeeContractRecord,
  sanitizePayrollRecordData,
  sanitizePurchaseOrderRecord,
  sanitizeKPIRecordData,
  sanitizeKpiTaskRecord,
  sanitizeKpiBonusRuleRecord,
  resolveGeminiApiKeyForSave,
  getLocalPeriodFromTimestamp,
} from "../src/utils/syncSanitizers.ts";
import { normalizeProfitSharePercentages, normalizeBookClosingConfig, normalizeOjolPricingConfig } from "../src/utils/financeMetrics.ts";
import { getLocalDateString } from "../src/utils/dateUtils.ts";
import { extractCleaningMetaFromSettings } from "../src/utils/dataCleaning.ts";
import { sanitizePaymentAccountMapping } from "../src/utils/paymentRouting.ts";
import { initialUsers } from "./seeds.ts";

export const getTable = (tableName: string) => {
  switch (tableName) {
    case "cash_accounts":
      return schema.cashAccounts;
    case "cash_transactions":
      return schema.cashTransactions;
    case "settings":
      return schema.settings;
    case "users":
      return schema.users;
    case "device_sessions":
      return schema.deviceSessions;
    case "ingredients":
      return schema.ingredients;
    case "stock_movements":
      return schema.stockMovements;
    case "sales_transactions":
      return schema.salesTransactions;
    case "daily_sales_recaps":
      return schema.dailySalesRecaps;
    case "sales_import_logs":
      return schema.salesImportLogs;
    case "recipes":
      return schema.recipes;
    case "audit_logs":
      return schema.auditLogs;
    // Fase 1
    case "expense_categories":
      return schema.expenseCategories;
    // Fase 2
    case "budgets":
      return schema.budgets;
    case "bank_reconciliations":
      return schema.bankReconciliations;
    case "bank_statement_lines":
      return schema.bankStatementLines;
    // Fase 3
    case "stock_opnames":
      return schema.stockOpnames;
    case "stock_opname_items":
      return schema.stockOpnameItems;
    // Fase 4
    case "payroll_records":
      return schema.payrollRecords;
    case "employees":
      return schema.employees;
    case "employee_contracts":
    case "contracts":
      return schema.employeeContracts;
    case "attendance_records":
    case "attendances":
      return schema.attendanceRecords;
    case "daily_attendances":
      return schema.dailyAttendances;
    case "employee_shifts":
      return schema.employeeShifts;
    case "kpi_records":
      return schema.kpiRecords;
    case "kpi_tasks":
      return schema.kpiTasks;
    case "kpi_bonus_rules":
      return schema.kpiBonusRules;
    case "shifts":
      return schema.shifts;
    // POS & Kasir
    case "orders":
      return schema.orders;
    case "order_items":
      return schema.orderItems;
    case "payments":
      return schema.payments;
    case "pos_printers":
      return schema.posPrinters;
    case "promotions":
      return schema.promotions;

    default:
      return null;
  }
};

export const sanitizeIngredient = (i: any) =>
  sanitizeIngredientRecord(i, crypto.randomUUID());

export const sanitizeRecipe = (r: any) => ({
  id: String(r.id || crypto.randomUUID()),
  menuName: String(r.menuName || ""),
  ingredients: Array.isArray(r.ingredients)
    ? JSON.stringify(r.ingredients)
    : (typeof r.ingredients === "string" ? r.ingredients : "[]"),
});

export const formatRecipesForClient = (recs: any[]) =>
  (recs || []).map((r: any) => {
    let ingList = r?.ingredients;
    if (typeof ingList === "string") {
      try {
        ingList = JSON.parse(ingList);
      } catch {
        ingList = [];
      }
    }
    return {
      ...r,
      ingredients: Array.isArray(ingList) ? ingList : [],
    };
  });

export const formatShiftsForClient = (shiftList: any[]) =>
  (shiftList || []).map((s: any) => {
    let tm = s?.teamMembers;
    if (typeof tm === "string") {
      try {
        tm = JSON.parse(tm);
      } catch {
        tm = [];
      }
    }
    return {
      ...s,
      teamMembers: Array.isArray(tm) ? tm : [],
    };
  });

export const sanitizeStockMovement = (m: any) => ({
  id: String(m.id || crypto.randomUUID()),
  ingredientId: String(m.ingredientId || ""),
  type: String(m.type || "IN"),
  quantity: Number(m.quantity) || 0,
  date: String(m.date || new Date().toISOString()),
  note: m.note ? String(m.note) : null,
  unitCost: m.unitCost != null ? Number(m.unitCost) : null,
  totalCost: m.totalCost != null ? Number(m.totalCost) : null,
  referenceId: m.referenceId ? String(m.referenceId) : null,
  location: m.location ? String(m.location) : null,
  createdBy: String(m.createdBy || "System"),
});

export const sanitizeSalesTransaction = (s: any) => ({
  id: String(s.id || crypto.randomUUID()),
  date: String(s.date || new Date().toISOString()),
  menuName: String(s.menuName || ""),
  quantitySold: Number(s.quantitySold) || 0,
  totalPrice: Math.round(Number(s.totalPrice) || 0),
  importLogId: String(s.importLogId || ""),
  paymentMethod: s.paymentMethod ? String(s.paymentMethod) : "CASH",
  orderId: s.orderId ? String(s.orderId) : null,
});

export const sanitizeDailySalesRecap = (r: any) => ({
  id: String(r.id || crypto.randomUUID()),
  date: String(r.date || getLocalDateString()),
  shift: String(r.shift || "ALL"),
  cashAmount: Math.round(Number(r.cashAmount) || 0),
  qrisAmount: Math.round(Number(r.qrisAmount) || 0),
  edcAmount: Math.round(Number(r.edcAmount) || 0),
  transferAmount: Math.round(Number(r.transferAmount) || 0),
  onlineDeliveryAmount: Math.round(Number(r.onlineDeliveryAmount) || 0),
  discountAmount: Math.round(Number(r.discountAmount) || 0),
  refundAmount: Math.round(Number(r.refundAmount) || 0),
  mdrFeeAmount: Math.round(Number(r.mdrFeeAmount) || 0),
  totalAmount: Math.round(Number(r.totalAmount) || 0),
  cashAccountId: r.cashAccountId ? String(r.cashAccountId) : null,
  bankAccountId: r.bankAccountId ? String(r.bankAccountId) : null,
  qrisAccountId: r.qrisAccountId ? String(r.qrisAccountId) : null,
  edcAccountId: r.edcAccountId ? String(r.edcAccountId) : null,
  transferAccountId: r.transferAccountId ? String(r.transferAccountId) : null,
  onlineDeliveryAccountId: r.onlineDeliveryAccountId ? String(r.onlineDeliveryAccountId) : null,
  nonCashSettlementStatus: r.nonCashSettlementStatus === "PENDING" ? "PENDING" : "SETTLED",
  nonCashSettledAt: r.nonCashSettledAt ? String(r.nonCashSettledAt) : null,
  notes: r.notes ? String(r.notes) : null,
  recordedBy: String(r.recordedBy || ""),
  createdAt: String(r.createdAt || new Date().toISOString()),
});

export const sanitizeSalesImportLog = (l: any) => ({
  id: String(l.id || crypto.randomUUID()),
  importDate: String(l.importDate || new Date().toISOString()),
  fileName: String(l.fileName || ""),
  rowCount: Number(l.rowCount) || 0,
  status: String(l.status || "SUCCESS"),
  createdBy: String(l.createdBy || "System"),
});

export const sanitizeAuditLog = (a: any) => ({
  id: String(a.id || crypto.randomUUID()),
  userId: String(a.userId || ""),
  action: String(a.action || "CREATE"),
  tableName: String(a.tableName || ""),
  recordId: String(a.recordId || ""),
  timestamp: String(a.timestamp || new Date().toISOString()),
});

export const sanitizeCashTransaction = (f: any) => {
  let type = String(f.type || "CASH_IN");
  if (type === "OUT" || type === "EXPENSE") type = "CASH_OUT";
  if (type === "IN" || type === "INCOME") type = "CASH_IN";
  return {
    id: String(f.id || crypto.randomUUID()),
    accountId: String(f.accountId || ""),
    type,
    date: String(f.date || new Date().toISOString()),
    amount: Number(f.amount) || 0,
    description: String(f.description || ""),
    category: String(f.category || ""),
    categoryId: f.categoryId ? String(f.categoryId) : null,
    referenceId: f.referenceId ? String(f.referenceId) : null,
    vendorName: f.vendorName ? String(f.vendorName) : null,
    receiptNo: f.receiptNo ? String(f.receiptNo) : null,
    paymentMethod: f.paymentMethod ? String(f.paymentMethod) : null,
    itemsJson: typeof f.itemsJson === "string" && f.itemsJson.trim()
      ? f.itemsJson
      : Array.isArray(f.items) && f.items.length > 0
        ? JSON.stringify(f.items)
        : null,
  };
};

// ─── New sanitizers (Fase 1-4) ───────────────────────────────────────────
export const sanitizeExpenseCategory = (c: any) => ({
  id: String(c.id || crypto.randomUUID()),
  name: String(c.name || ""),
  type: String(c.type || "LAINNYA"),
  parentId: c.parentId ? String(c.parentId) : null,
  color: String(c.color || "#6B7280"),
  icon: String(c.icon || "tag"),
  isActive: c.isActive !== undefined ? Boolean(c.isActive) : true,
  sortOrder: Number(c.sortOrder) || 0,
});

export const sanitizeBudget = (b: any) => ({
  id: String(b.id || crypto.randomUUID()),
  categoryId: b.categoryId ? String(b.categoryId) : null,
  period: String(b.period || ""),
  amount: Number(b.amount) || 0,
  notes: b.notes ? String(b.notes) : null,
  createdAt: String(b.createdAt || new Date().toISOString()),
});

export const sanitizeBankReconciliation = (r: any) => ({
  id: String(r.id || crypto.randomUUID()),
  period: String(r.period || ""),
  bankName: String(r.bankName || ""),
  accountNumber: r.accountNumber ? String(r.accountNumber) : null,
  openingBalance: Number(r.openingBalance) || 0,
  closingBalance: Number(r.closingBalance) || 0,
  status: String(r.status || "DRAFT"),
  notes: r.notes ? String(r.notes) : null,
  createdBy: r.createdBy ? String(r.createdBy) : null,
  createdAt: String(r.createdAt || new Date().toISOString()),
});

export const sanitizeBankStatementLine = (l: any) => ({
  id: String(l.id || crypto.randomUUID()),
  reconciliationId: String(l.reconciliationId || ""),
  date: String(l.date || ""),
  description: String(l.description || ""),
  amount: Number(l.amount) || 0,
  transactionType: String(l.transactionType || "CREDIT"),
  isMatched: Boolean(l.isMatched),
  matchedTransactionId: l.matchedTransactionId ? String(l.matchedTransactionId) : null,
  createdAt: String(l.createdAt || new Date().toISOString()),
});

export const sanitizeStockOpname = (o: any) => ({
  id: String(o.id || crypto.randomUUID()),
  date: String(o.date || new Date().toISOString()),
  status: String(o.status || "DRAFT"),
  notes: o.notes ? String(o.notes) : null,
  createdBy: String(o.createdBy || "System"),
  createdAt: String(o.createdAt || new Date().toISOString()),
});

export const sanitizeStockOpnameItem = (i: any) => ({
  id: String(i.id || crypto.randomUUID()),
  opnameId: String(i.opnameId || ""),
  ingredientId: String(i.ingredientId || ""),
  systemStock: Number(i.systemStock) || 0,
  physicalStock: Number(i.physicalStock) || 0,
  difference: Number(i.difference) || 0,
  unitCost: Number(i.unitCost) || 0,
  notes: i.notes ? String(i.notes) : null,
});

export const sanitizePayrollRecord = (p: any) =>
  sanitizePayrollRecordData(p, crypto.randomUUID());

export const sanitizeCashAccount = (a: any) => ({
  id: String(a.id || crypto.randomUUID()),
  name: String(a.name || ""),
  type: String(a.type || "CASH"),
  isDefault: Boolean(a.isDefault),
});

export const sanitizeClosedPeriodForDb = (cp: any) => {
  const snapJson = cp?.snapshot
    ? JSON.stringify(cp.snapshot)
    : typeof cp?.snapshotJson === "string"
      ? cp.snapshotJson
      : null;
  return {
    id: String(cp?.id || crypto.randomUUID()),
    period: String(cp?.period || ""),
    closedAt: String(cp?.closedAt || new Date().toISOString()),
    closedBy: String(cp?.closedBy || "Manager"),
    notes: cp?.notes ? String(cp.notes) : "",
    snapshotJson: snapJson,
  };
};

export const formatClosedPeriodForClient = (cp: any) => {
  let parsedSnapshot = cp?.snapshot && typeof cp.snapshot === "object" ? cp.snapshot : null;
  const rawSnapJson = cp?.snapshotJson ?? cp?.snapshot_json ?? null;
  if (!parsedSnapshot && typeof rawSnapJson === "string" && rawSnapJson.trim()) {
    try {
      parsedSnapshot = JSON.parse(rawSnapJson);
    } catch {
      parsedSnapshot = null;
    }
  }
  return {
    id: String(cp?.id || ""),
    period: String(cp?.period || ""),
    closedAt: String(cp?.closedAt || cp?.closed_at || ""),
    closedBy: String(cp?.closedBy || cp?.closed_by || "Manager"),
    notes: cp?.notes || "",
    ...(parsedSnapshot ? { snapshot: parsedSnapshot } : {}),
    snapshotJson: typeof rawSnapJson === "string" ? rawSnapJson : parsedSnapshot ? JSON.stringify(parsedSnapshot) : null,
  };
};

export const parseJsonObjectSafe = (val: unknown): Record<string, any> => {
  if (val && typeof val === "object" && !Array.isArray(val)) {
    return { ...(val as Record<string, any>) };
  }
  if (typeof val === "string" && val.trim()) {
    try {
      const parsed = JSON.parse(val);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {}
  }
  return {};
};

export const sanitizeSettings = (
  st: any,
  existingRow?: any,
  isPrivilegedRole = true,
  isSuperAdmin = false
) => {
  const existingDivObj = existingRow ? parseJsonObjectSafe(existingRow.divisionKpiBonusTarget) : {};
  const divTarget: Record<string, any> = {
    ...existingDivObj,
    ...parseJsonObjectSafe(st?.divisionKpiBonusTarget),
  };
  // Pastikan konfigurasi/token Google Drive hanya dapat diubah melalui endpoint Super Admin khusus
  if (existingDivObj.__googleDriveBackup !== undefined) {
    divTarget.__googleDriveBackup = existingDivObj.__googleDriveBackup;
  } else {
    delete divTarget.__googleDriveBackup;
  }
  if (st?.leaderJobdeskAllowanceRules && Array.isArray(st.leaderJobdeskAllowanceRules)) {
    divTarget.__leaderAllowanceRules = st.leaderJobdeskAllowanceRules;
  }
  if (st?.shiftDefinitions && Array.isArray(st.shiftDefinitions)) {
    divTarget.__shiftDefinitions = st.shiftDefinitions;
  }
  if (st?.ingredientCategories && Array.isArray(st.ingredientCategories)) {
    divTarget.__ingredientCategories = st.ingredientCategories;
  }
  if (
    st?.ingredientCategoryDivisions &&
    typeof st.ingredientCategoryDivisions === "object" &&
    !Array.isArray(st.ingredientCategoryDivisions)
  ) {
    divTarget.__ingredientCategoryDivisions = st.ingredientCategoryDivisions;
  }
  if (
    st?.paymentAccountMapping &&
    typeof st.paymentAccountMapping === "object" &&
    !Array.isArray(st.paymentAccountMapping)
  ) {
    divTarget.__paymentAccountMapping = sanitizePaymentAccountMapping(st.paymentAccountMapping);
  }
  if (st?.menuCategories && typeof st.menuCategories === "object" && !Array.isArray(st.menuCategories)) {
    divTarget.__menuCategories = st.menuCategories;
  }
  if (st?.dailySalesRecaps && Array.isArray(st.dailySalesRecaps)) {
    divTarget.__dailySalesRecaps = st.dailySalesRecaps;
  }
  if (st?.defaultOverheadPercent !== undefined && st?.defaultOverheadPercent !== null) {
    divTarget.__defaultOverheadPercent = Number(st.defaultOverheadPercent);
  }
  if (
    isPrivilegedRole &&
    (st?.profitShareOwnerPercent !== undefined ||
      st?.profitShareReservePercent !== undefined ||
      st?.profitShareInvestorPercent !== undefined ||
      divTarget.__profitShareConfig)
  ) {
    divTarget.__profitShareConfig =
      st?.profitShareOwnerPercent !== undefined ||
      st?.profitShareReservePercent !== undefined ||
      st?.profitShareInvestorPercent !== undefined
        ? normalizeProfitSharePercentages({
            ownerPercent: st?.profitShareOwnerPercent,
            reservePercent: st?.profitShareReservePercent,
            investorPercent: st?.profitShareInvestorPercent,
          })
        : normalizeProfitSharePercentages(divTarget.__profitShareConfig);
  } else if (!isPrivilegedRole && existingDivObj.__profitShareConfig !== undefined) {
    divTarget.__profitShareConfig = existingDivObj.__profitShareConfig;
  }

  if (
    isPrivilegedRole &&
    (st?.ownerInitialCapital !== undefined ||
      divTarget.__ownerInitialCapital !== undefined ||
      existingDivObj.__ownerInitialCapital !== undefined)
  ) {
    const resolvedInitialCapital =
      st?.ownerInitialCapital !== undefined
        ? Math.max(0, Math.round(Number(st.ownerInitialCapital) || 0))
        : Math.max(
            0,
            Math.round(
              Number(divTarget.__ownerInitialCapital ?? existingDivObj.__ownerInitialCapital ?? 0) || 0
            )
          );
    divTarget.__ownerInitialCapital = resolvedInitialCapital;
  } else if (!isPrivilegedRole && existingDivObj.__ownerInitialCapital !== undefined) {
    divTarget.__ownerInitialCapital = existingDivObj.__ownerInitialCapital;
  }

  if (
    isPrivilegedRole &&
    (st?.bookClosingDueDay !== undefined ||
      st?.payrollCutoffDay !== undefined ||
      st?.enableClosingReminder !== undefined ||
      divTarget.__bookClosingConfig !== undefined ||
      existingDivObj.__bookClosingConfig !== undefined)
  ) {
    const existingBookCfg =
      divTarget.__bookClosingConfig || existingDivObj.__bookClosingConfig || {};
    divTarget.__bookClosingConfig = normalizeBookClosingConfig({
      bookClosingDueDay:
        st?.bookClosingDueDay !== undefined
          ? st.bookClosingDueDay
          : existingBookCfg.bookClosingDueDay,
      payrollCutoffDay:
        st?.payrollCutoffDay !== undefined
          ? st.payrollCutoffDay
          : existingBookCfg.payrollCutoffDay,
      enableClosingReminder:
        st?.enableClosingReminder !== undefined
          ? st.enableClosingReminder
          : existingBookCfg.enableClosingReminder,
    });
  } else if (!isPrivilegedRole && existingDivObj.__bookClosingConfig !== undefined) {
    divTarget.__bookClosingConfig = existingDivObj.__bookClosingConfig;
  }

  if (
    isPrivilegedRole &&
    (st?.ojolCommissionPercent !== undefined ||
      st?.ojolExtraFeeAmount !== undefined ||
      st?.ojolPriceRounding !== undefined ||
      divTarget.__ojolPricingConfig !== undefined ||
      existingDivObj.__ojolPricingConfig !== undefined)
  ) {
    const existingOjolCfg =
      divTarget.__ojolPricingConfig || existingDivObj.__ojolPricingConfig || {};
    divTarget.__ojolPricingConfig = normalizeOjolPricingConfig({
      ojolCommissionPercent:
        st?.ojolCommissionPercent !== undefined
          ? st.ojolCommissionPercent
          : existingOjolCfg.ojolCommissionPercent,
      ojolExtraFeeAmount:
        st?.ojolExtraFeeAmount !== undefined
          ? st.ojolExtraFeeAmount
          : existingOjolCfg.ojolExtraFeeAmount,
      ojolPriceRounding:
        st?.ojolPriceRounding !== undefined
          ? st.ojolPriceRounding
          : existingOjolCfg.ojolPriceRounding,
    });
  } else if (!isPrivilegedRole && existingDivObj.__ojolPricingConfig !== undefined) {
    divTarget.__ojolPricingConfig = existingDivObj.__ojolPricingConfig;
  }

  const existingCleaningMeta = extractCleaningMetaFromSettings(existingRow);
  const resolvedAutoSeedDisabled = isSuperAdmin
    ? st?.autoSeedDisabled !== undefined
      ? Boolean(st.autoSeedDisabled)
      : existingCleaningMeta.autoSeedDisabled
    : existingCleaningMeta.autoSeedDisabled;
  if (resolvedAutoSeedDisabled) {
    divTarget.__autoSeedDisabled = true;
  } else if (isSuperAdmin && st?.autoSeedDisabled === false) {
    delete divTarget.__autoSeedDisabled;
  }
  const resolvedLastCleanedAt =
    isSuperAdmin && st?.lastCleanedAt !== undefined
      ? st.lastCleanedAt
      : existingCleaningMeta.lastCleanedAt;
  if (resolvedLastCleanedAt) {
    divTarget.__lastCleanedAt = String(resolvedLastCleanedAt);
  }

  const incomingKey = st?.gemini_api_key ?? st?.geminiApiKey;
  const resolvedGeminiKey = resolveGeminiApiKeyForSave({
    role: isSuperAdmin ? "SUPER_ADMIN" : isPrivilegedRole ? "MANAGER" : "STAFF",
    incomingKey,
    existingKey: existingRow?.gemini_api_key ?? null,
    envKey: process.env.GEMINI_API_KEY ?? null,
  });

  const incomingSupPin = st?.posSupervisorPin;
  const isMaskedPin = typeof incomingSupPin === "string" && incomingSupPin.startsWith("••");
  let resolvedSupervisorPin = String(existingRow?.posSupervisorPin || "1234");
  if (isPrivilegedRole && incomingSupPin !== undefined && incomingSupPin !== "" && !isMaskedPin) {
    resolvedSupervisorPin = String(incomingSupPin);
  }

  const keepExisting = !isPrivilegedRole && Boolean(existingRow);
  return {
    id: "1",
    logoDataUrl: st?.logoDataUrl || null,
    brandName: String(st?.brandName || "Julia's Management System"),
    companyAddress: String(st?.companyAddress || ""),
    bankDetails: String(st?.bankDetails || ""),
    salesPerson: String(st?.salesPerson || ""),
    footerMessage: String(st?.footerMessage || ""),
    language: String(st?.language || "id"),
    leaderBarTasks: Array.isArray(st?.leaderBarTasks) ? JSON.stringify(st.leaderBarTasks) : (st?.leaderBarTasks || "[]"),
    leaderKitchenTasks: Array.isArray(st?.leaderKitchenTasks) ? JSON.stringify(st.leaderKitchenTasks) : (st?.leaderKitchenTasks || "[]"),
    leaderBakerTasks: Array.isArray(st?.leaderBakerTasks) ? JSON.stringify(st.leaderBakerTasks) : (st?.leaderBakerTasks || "[]"),
    managerTasks: Array.isArray(st?.managerTasks) ? JSON.stringify(st.managerTasks) : (st?.managerTasks || "[]"),
    gemini_api_key: resolvedGeminiKey,
    taxEnabled: keepExisting ? Boolean(existingRow.taxEnabled ?? false) : Boolean(st?.taxEnabled ?? false),
    taxRate: keepExisting ? Number(existingRow.taxRate ?? 10) : Number(st?.taxRate ?? 10),
    taxMode: keepExisting ? String(existingRow.taxMode || "EXCLUSIVE") : String(st?.taxMode || "EXCLUSIVE"),
    maxCashierDiscount: keepExisting ? Number(existingRow.maxCashierDiscount ?? 10) : Number(st?.maxCashierDiscount ?? 10),
    monthlyRevenueTarget: keepExisting
      ? Number(existingRow.monthlyRevenueTarget ?? 150000000)
      : Number(st?.monthlyRevenueTarget !== undefined ? st.monthlyRevenueTarget : 150000000),
    targetBonusAmount: keepExisting
      ? Number(existingRow.targetBonusAmount ?? 0)
      : Number(st?.targetBonusAmount !== undefined ? st.targetBonusAmount : 0),
    divisionKpiBonusTarget: JSON.stringify(divTarget),
    scheduleApprovals: keepExisting
      ? (typeof existingRow.scheduleApprovals === "object"
          ? JSON.stringify(existingRow.scheduleApprovals)
          : String(existingRow.scheduleApprovals || "{}"))
      : (typeof st?.scheduleApprovals === "object"
          ? JSON.stringify(st.scheduleApprovals)
          : String(st?.scheduleApprovals || "{}")),
    enableStoreSalesBonus: keepExisting ? existingRow.enableStoreSalesBonus !== false : st?.enableStoreSalesBonus !== false,
    enableLeaderAllowanceBonus: keepExisting ? existingRow.enableLeaderAllowanceBonus !== false : st?.enableLeaderAllowanceBonus !== false,
    enableKpiScoreBonus: keepExisting ? Boolean(existingRow.enableKpiScoreBonus) : Boolean(st?.enableKpiScoreBonus),
    posSupervisorPin: resolvedSupervisorPin,
    autoDeductStockOnSale: keepExisting ? existingRow.autoDeductStockOnSale === true : st?.autoDeductStockOnSale === true,
    allowNegativeStockSale: keepExisting ? existingRow.allowNegativeStockSale !== false : st?.allowNegativeStockSale !== false,
  };
};

export const sanitizeUser = (u: any) => {
  let role = String(u.role || "MANAGER");
  if (["ADMIN_OPERASIONAL", "HRD", "MARKETING", "PURCHASING"].includes(role)) role = "MANAGER";
  if (["BARISTA", "WAITER"].includes(role)) role = "KASIR";

  return {
    id: String(u.id || crypto.randomUUID()),
    username: String(u.username || ""),
    name: String(u.name || ""),
    role,
    department: u.department ? String(u.department) : null,
    isSuspended: Boolean(u.isSuspended ?? u.is_suspended ?? false),
    failedPinAttempts: Number(u.failedPinAttempts ?? u.failed_pin_attempts ?? 0) || 0,
    suspendedAt: u.suspendedAt || u.suspended_at || null,
    suspendedReason: u.suspendedReason || u.suspended_reason || null,
  };
};

export const sanitizeUserForInsert = (u: any, existingPin?: string, existingUser?: any) => {
  let role = String(u.role || "MANAGER");
  if (["ADMIN_OPERASIONAL", "HRD", "MARKETING", "PURCHASING"].includes(role)) role = "MANAGER";
  if (["BARISTA", "WAITER"].includes(role)) role = "KASIR";
  let finalPin = u.pin ? String(u.pin) : (existingPin || existingUser?.pin || "123456");
  if (finalPin.length !== 64) {
    finalPin = crypto.createHash("sha256").update(finalPin).digest("hex");
  }

  const isSuspended =
    u.isSuspended !== undefined
      ? Boolean(u.isSuspended)
      : Boolean(existingUser?.isSuspended ?? existingUser?.is_suspended ?? false);
  const failedPinAttempts = isSuspended
    ? Number(u.failedPinAttempts ?? existingUser?.failedPinAttempts ?? 3) || 3
    : Number(u.failedPinAttempts ?? 0) || 0;

  return {
    id: String(u.id || crypto.randomUUID()),
    username: String(u.username || ""),
    pin: finalPin,
    name: String(u.name || ""),
    role,
    department: u.department ? String(u.department) : null,
    isSuspended,
    failedPinAttempts,
    suspendedAt: isSuspended
      ? String(u.suspendedAt || existingUser?.suspendedAt || new Date().toISOString())
      : null,
    suspendedReason: isSuspended
      ? String(
          u.suspendedReason ||
            existingUser?.suspendedReason ||
            "Salah memasukkan PIN sebanyak 3 kali berturut-turut"
        )
      : null,
  };
};

export const ensureDefaultUsers = async (targetDb: any, existingUsers: any[], allowAutoSeed = true) => {
  if (!allowAutoSeed) return existingUsers || [];
  if (!existingUsers) return initialUsers;
  const existingIds = new Set(existingUsers.map((u: any) => String(u.id || "")));
  const existingUsernames = new Set(
    existingUsers.map((u: any) => String(u.username || "").toLowerCase())
  );
  const missing = initialUsers.filter(
    (u: any) =>
      !existingIds.has(String(u.id || "")) &&
      !existingUsernames.has(String(u.username || "").toLowerCase())
  );
  if (missing.length > 0 && targetDb) {
    try {
      const sanitized = missing.map((u: any) => sanitizeUserForInsert(u, u.pin));
      await targetDb.insert(schema.users).values(sanitized).onConflictDoNothing();
      console.log(`[AutoSeed] Injected ${missing.length} missing default users into database.`);
      return [...existingUsers, ...sanitized];
    } catch (err) {
      console.warn("[AutoSeed] Failed to insert missing default users:", err);
    }
  }
  return existingUsers;
};

export const sanitizeDeviceSession = (s: any) => ({
  id: String(s.id || crypto.randomUUID()),
  userId: String(s.userId || ""),
  username: String(s.username || ""),
  userName: String(s.userName || ""),
  deviceName: String(s.deviceName || "Unknown"),
  browser: String(s.browser || "Unknown"),
  os: String(s.os || "Unknown"),
  deviceType: String(s.deviceType || "desktop"),
  ipAddress: s.ipAddress ? String(s.ipAddress) : null,
  location: s.location ? String(s.location) : null,
  lastActive: String(s.lastActive || new Date().toISOString()),
  createdAt: String(s.createdAt || new Date().toISOString()),
  status: String(s.status || "ACTIVE"),
});

export const sanitizeEmployee = (e: any) =>
  sanitizeEmployeeRecord(e, crypto.randomUUID());

export const sanitizeEmployeeContract = (c: any) =>
  sanitizeEmployeeContractRecord(c, crypto.randomUUID());

export const sanitizeAttendanceRecord = (a: any) => ({
  id: String(a.id || crypto.randomUUID()),
  employeeId: String(a.employeeId || ""),
  period: String(a.period || ""),
  presentDays: Number(a.presentDays) || 0,
  sickDays: Number(a.sickDays) || 0,
  permissionDays: Number(a.permissionDays) || 0,
  alphaDays: Number(a.alphaDays) || 0,
  holidayDays: Number(a.holidayDays) || 0,
  workingDays: Number(a.workingDays) || 0,
  notes: String(a.notes || ""),
  createdBy: String(a.createdBy || ""),
  createdAt: String(a.createdAt || new Date().toISOString()),
});


export const sanitizeEmployeeShift = (s: any) => ({
  id: String(s.id || crypto.randomUUID()),
  employeeId: String(s.employeeId || ""),
  date: String(s.date || ""),
  shiftType: String(s.shiftType || "OFF"),
  notes: String(s.notes || ""),
});
export const sanitizeDailyAttendance = (a: any) => ({
  id: String(a.id || crypto.randomUUID()),
  employeeId: String(a.employeeId || ""),
  date: String(a.date || ""),
  clockInTime: a.clockInTime ? String(a.clockInTime) : null,
  clockOutTime: a.clockOutTime ? String(a.clockOutTime) : null,
  clockInLocation: a.clockInLocation ? a.clockInLocation : null,
  clockOutLocation: a.clockOutLocation ? a.clockOutLocation : null,
  clockInPhotoUrl: a.clockInPhotoUrl ? String(a.clockInPhotoUrl) : null,
  clockOutPhotoUrl: a.clockOutPhotoUrl ? String(a.clockOutPhotoUrl) : null,
  status: String(a.status || "HADIR"),
  approvalStatus: a.approvalStatus ? String(a.approvalStatus) : "PENDING",
  overtimeHours: Number(a.overtimeHours) || 0,
  overtimeApproved: Boolean(a.overtimeApproved),
  notes: String(a.notes || ""),
  isCorrected: Boolean(a.isCorrected),
  correctedBy: a.correctedBy ? String(a.correctedBy) : null,
  correctedAt: a.correctedAt ? String(a.correctedAt) : null,
  correctionReason: a.correctionReason ? String(a.correctionReason) : null,
});


export const sanitizeDailyChecklist = (c: any) => ({
  id: String(c.id || crypto.randomUUID()),
  employeeId: String(c.employeeId || ""),
  date: String(c.date || ""),
  cleaningDone: Boolean(c.cleaningDone),
  equipmentChecked: Boolean(c.equipmentChecked),
  leaderTasks: Array.isArray(c.leaderTasks) ? JSON.stringify(c.leaderTasks) : (typeof c.leaderTasks === "string" ? c.leaderTasks : "[]"),
  notes: String(c.notes || ""),
});

export const sanitizeKPIRecord = (k: any) =>
  sanitizeKPIRecordData(k, crypto.randomUUID());

export const sanitizeKpiTask = (t: any) =>
  sanitizeKpiTaskRecord(t, crypto.randomUUID());

export const sanitizeKpiBonusRule = (r: any) =>
  sanitizeKpiBonusRuleRecord(r, crypto.randomUUID());

export const sanitizeSupplier = (s: any) => ({
  id: String(s.id || crypto.randomUUID()),
  name: String(s.name || ""),
  picName: String(s.picName || ""),
  contact: String(s.contact || ""),
  address: String(s.address || ""),
  notes: String(s.notes || ""),
});

export const sanitizePurchaseOrder = (p: any) =>
  sanitizePurchaseOrderRecord(p, crypto.randomUUID());

export const sanitizeShift = (s: any) => ({
  id: String(s.id || crypto.randomUUID()),
  userId: String(s.userId || ""),
  cashAccountId: String(s.cashAccountId || ""),
  startTime: String(s.startTime || new Date().toISOString()),
  endTime: s.endTime ? String(s.endTime) : null,
  startingCash: Math.round(Math.max(0, Number(s.startingCash) || 0)),
  expectedEndingCash:
    s.expectedEndingCash !== null && s.expectedEndingCash !== undefined
      ? Math.round(Number(s.expectedEndingCash) || 0)
      : null,
  actualEndingCash:
    s.actualEndingCash !== null && s.actualEndingCash !== undefined
      ? Math.round(Number(s.actualEndingCash) || 0)
      : null,
  difference:
    s.difference !== null && s.difference !== undefined
      ? Math.round(Number(s.difference) || 0)
      : null,
  status: String(s.status || "OPEN"),
  picEmployeeId: s.picEmployeeId ? String(s.picEmployeeId) : null,
  picEmployeeName: s.picEmployeeName ? String(s.picEmployeeName) : null,
  teamMembers: Array.isArray(s.teamMembers)
    ? JSON.stringify(s.teamMembers)
    : s.teamMembers
      ? String(s.teamMembers)
      : null,
});

export const sanitizePromotion = (p: any) => ({
  id: String(p.id || crypto.randomUUID()),
  name: String(p.name || ""),
  code: p.code ? String(p.code) : null,
  type: String(p.type || "PERCENT"),
  value: Number(p.value) || 0,
  minSpend: p.minSpend !== null && p.minSpend !== undefined ? Number(p.minSpend) : null,
  maxDiscount: p.maxDiscount !== null && p.maxDiscount !== undefined ? Number(p.maxDiscount) : null,
  isActive: Boolean(p.isActive !== undefined ? p.isActive : true),
  startDate: p.startDate ? String(p.startDate) : null,
  endDate: p.endDate ? String(p.endDate) : null,
  description: p.description ? String(p.description) : null,
  createdAt: String(p.createdAt || new Date().toISOString()),
  createdBy: p.createdBy ? String(p.createdBy) : null,
});

export const sanitizeGenericInsertPayload = (tableName: string, body: any) => {
  switch (tableName) {
    case "ingredients":
      return sanitizeIngredient(body);
    case "stock_movements":
      return sanitizeStockMovement(body);
    case "sales_transactions":
      return sanitizeSalesTransaction(body);
    case "daily_sales_recaps":
      return sanitizeDailySalesRecap(body);
    case "sales_import_logs":
      return sanitizeSalesImportLog(body);
    case "cash_transactions":
      return sanitizeCashTransaction(body);
    case "cash_accounts":
      return sanitizeCashAccount(body);
    case "expense_categories":
      return sanitizeExpenseCategory(body);
    case "budgets":
      return sanitizeBudget(body);
    case "bank_reconciliations":
      return sanitizeBankReconciliation(body);
    case "bank_statement_lines":
      return sanitizeBankStatementLine(body);
    case "stock_opnames":
      return sanitizeStockOpname(body);
    case "stock_opname_items":
      return sanitizeStockOpnameItem(body);
    case "payroll_records":
      return sanitizePayrollRecord(body);
    case "purchase_orders":
      return sanitizePurchaseOrder(body);
    default:
      return body;
  }
};

export const INVENTORY_TABLE_MAP = [
  { name: "orders", table: schema.orders, offlineKey: "orders" },
  { name: "order_items", table: schema.orderItems, offlineKey: "order_items" },
  { name: "payments", table: schema.payments, offlineKey: "payments" },
  { name: "shifts", table: schema.shifts, offlineKey: "shifts" },
  { name: "sales_transactions", table: schema.salesTransactions, offlineKey: "sales_transactions" },
  { name: "daily_sales_recaps", table: schema.dailySalesRecaps, offlineKey: "daily_sales_recaps" },
  { name: "sales_import_logs", table: schema.salesImportLogs, offlineKey: "sales_import_logs" },
  { name: "manager_approval_requests", table: schema.managerApprovalRequests, offlineKey: "manager_approval_requests" },
  { name: "cash_transactions", table: schema.cashTransactions, offlineKey: "cash_transactions" },
  { name: "budgets", table: schema.budgets, offlineKey: "budgets" },
  { name: "bank_reconciliations", table: schema.bankReconciliations, offlineKey: "bank_reconciliations" },
  { name: "bank_statement_lines", table: schema.bankStatementLines, offlineKey: "bank_statement_lines" },
  { name: "closed_periods", table: schema.closedPeriods, offlineKey: "closed_periods" },
  { name: "stock_movements", table: schema.stockMovements, offlineKey: "stock_movements" },
  { name: "stock_opnames", table: schema.stockOpnames, offlineKey: "stock_opnames" },
  { name: "stock_opname_items", table: schema.stockOpnameItems, offlineKey: "stock_opname_items" },
  { name: "purchase_orders", table: schema.purchaseOrders, offlineKey: "purchase_orders" },
  { name: "daily_attendances", table: schema.dailyAttendances, offlineKey: "dailyAttendances" },
  { name: "daily_checklists", table: schema.dailyChecklists, offlineKey: "dailyChecklists" },
  { name: "attendance_records", table: schema.attendanceRecords, offlineKey: "attendances" },
  { name: "payroll_records", table: schema.payrollRecords, offlineKey: "payroll_records" },
  { name: "kpi_records", table: schema.kpiRecords, offlineKey: "kpiRecords" },
  { name: "audit_logs", table: schema.auditLogs, offlineKey: "audit_logs" },
  { name: "products", table: schema.products, offlineKey: "products" },
  { name: "recipes", table: schema.recipes, offlineKey: "recipes" },
  { name: "batch_preparations", table: schema.batchPreparations, offlineKey: "batch_preparations" },
  { name: "ingredients", table: schema.ingredients, offlineKey: "ingredients" },
  { name: "suppliers", table: schema.suppliers, offlineKey: "suppliers" },
  { name: "employees", table: schema.employees, offlineKey: "employees" },
  { name: "employee_contracts", table: schema.employeeContracts, offlineKey: "contracts" },
  { name: "employee_shifts", table: schema.employeeShifts, offlineKey: "employeeShifts" },
  { name: "promotions", table: schema.promotions, offlineKey: "promotions" },
  { name: "users", table: schema.users, offlineKey: "users" },
  { name: "device_sessions", table: schema.deviceSessions, offlineKey: "device_sessions" },
  { name: "pos_printers", table: schema.posPrinters, offlineKey: "pos_printers" },
  { name: "kpi_tasks", table: schema.kpiTasks, offlineKey: "kpiTasks" },
  { name: "kpi_bonus_rules", table: schema.kpiBonusRules, offlineKey: "kpiBonusRules" },
  { name: "expense_categories", table: schema.expenseCategories, offlineKey: "expense_categories" },
  { name: "cash_accounts", table: schema.cashAccounts, offlineKey: "cash_accounts" },
  { name: "settings", table: schema.settings, offlineKey: "settings" },
] as const;
