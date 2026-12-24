import {
  BankStatementLine,
  Budget,
  CashAccount,
  CashTransaction,
  ClosedPeriod,
  ClosedPeriodSnapshot,
  DailySalesRecap,
  Employee,
  EmployeeContract,
  ExpenseCategory,
  Ingredient,
  IngredientCategoryDivision,
  PayrollRecord,
  Product,
  PurchaseOrder,
  Recipe,
  SalesTransaction,
  Settings,
  StockMovement,
  StockOpname,
  StockOpnameItem,
} from "../types";
import { getLocalDateString, getLocalPeriodString } from "./dateUtils";

const HRD_KEYWORDS = [
  "gaji",
  "upah",
  "bonus",
  "tunjangan",
  "kasbon",
  "lembur",
  "bpjs",
  "asuransi",
  "pelatihan",
  "seragam",
  "hrd",
  "sdm",
  "payroll",
];

export type OverheadBaselineSourceType =
  | "PREVIOUS_MONTH"
  | "CURRENT_MONTH"
  | "LATEST_MONTH"
  | "CONTRACTS_FALLBACK"
  | "DEFAULT";

export interface OverheadBaselineResult {
  referencePeriod: string | null;
  sourceType: OverheadBaselineSourceType;
  sourceLabel: string;
  monthlyPayroll: number;
  monthlyOperational: number;
  monthlyTotalOpex: number;
  monthlyStorePortions: number;
  hasActualPortions: boolean;
}

export interface ComputeAutoOverheadBaselineParams {
  cashTransactions: CashTransaction[];
  expenseCategories: ExpenseCategory[];
  payrollRecords: PayrollRecord[];
  employees?: Employee[];
  contracts?: EmployeeContract[];
  salesTransactions: SalesTransaction[];
  currentPeriod?: string;
  fallbackMonthlyPortions?: number;
}

export interface HppOverheadSimulationResult {
  monthlyTotalOpex: number;
  overheadPerPortion: number;
  fullCostPerPortion: number;
  estimatedNetProfitPerPortion: number;
  estimatedNetMarginPercent: number;
  bepMonthlyPortions: number | null;
  bepDailyPortions: number | null;
  menuMonthlyGrossProfit: number;
  menuOpexCoveragePercent: number;
  status: "NO_OPEX" | "LOSS" | "THIN" | "HEALTHY";
}

export interface CalculateHppOverheadSimulationParams {
  totalHpp: number;
  targetSellingPrice: number;
  monthlyPayroll: number;
  monthlyOperational: number;
  monthlyStorePortions: number;
  menuDailyVolume: number;
}

export type FnbCostStatus = "NEUTRAL" | "HEALTHY" | "WARNING" | "DANGER";

export interface FnbHealthMetricsResult {
  netSales: number;
  foodCostPercent: number;
  foodCostStatus: FnbCostStatus;
  laborCostPercent: number;
  laborCostStatus: FnbCostStatus;
  primeCostAmount: number;
  primeCostPercent: number;
  primeCostStatus: FnbCostStatus;
  nonLaborOpexAmount: number;
  nonLaborOpexPercent: number;
  grossProfit: number;
  grossMarginPercent: number;
  bepMonthlyRevenue: number | null;
  bepGapAmount: number | null;
  bepProgressPercent: number;
  isAboveBep: boolean;
}

export interface CalculateFnbHealthMetricsParams {
  netSales: number;
  effectiveCOGS: number;
  totalHrdExpense: number;
  totalOPEX: number;
}

/**
 * Mengembalikan periode bulan sebelumnya dalam format YYYY-MM,
 * termasuk rollover tahun dari Januari (YYYY-01) ke Desember tahun lalu.
 */
export function getPreviousPeriodString(currentPeriod: string): string {
  const trimmed = String(currentPeriod || "").trim();
  const match = /^(\d{4})-(\d{2})$/.exec(trimmed);
  if (!match) {
    return getPreviousPeriodString(getLocalPeriodString());
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    return getPreviousPeriodString(getLocalPeriodString());
  }

  if (month === 1) {
    return `${year - 1}-12`;
  }
  return `${year}-${String(month - 1).padStart(2, "0")}`;
}

function resolveCategoryType(
  expenseCategories: ExpenseCategory[],
  categoryId?: string | null
): string {
  if (!categoryId) return "PENGELUARAN";
  const cat = expenseCategories.find((c) => c.id === categoryId);
  if (!cat) return "PENGELUARAN";
  if (cat.type) return cat.type;
  if (cat.parentId) {
    const parent = expenseCategories.find((p) => p.id === cat.parentId);
    if (parent?.type) return parent.type;
  }
  return "PENGELUARAN";
}

function extractValidPeriod(dateOrPeriod: string | null | undefined): string | null {
  if (!dateOrPeriod) return null;
  const candidate = String(dateOrPeriod).trim().slice(0, 7);
  return /^\d{4}-\d{2}$/.test(candidate) ? candidate : null;
}

function toPercent(numerator: number, denominator: number): number {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return 0;
  }
  return Math.round(((numerator * 100) / denominator) * 100) / 100;
}

/**
 * Menghitung baseline otomatis beban Gaji/SDM, Operasional & Utilitas bulanan,
 * serta total porsi terjual toko untuk Simulasi Overhead & BEP di Kalkulator HPP.
 * Mengecualikan TRANSFER, OPENING, BAHAN_BAKU (COGS), dan ASET (CapEx).
 */
export function computeAutoOverheadBaseline(
  params: ComputeAutoOverheadBaselineParams
): OverheadBaselineResult {
  const {
    cashTransactions,
    expenseCategories,
    payrollRecords,
    employees = [],
    contracts = [],
    salesTransactions,
    currentPeriod,
    fallbackMonthlyPortions = 1500,
  } = params;

  const activeCurrentPeriod =
    extractValidPeriod(currentPeriod) || getLocalPeriodString();
  const prevPeriod = getPreviousPeriodString(activeCurrentPeriod);

  const hrdCashByPeriod: Record<string, number> = {};
  const operationalByPeriod: Record<string, number> = {};
  const payrollRecordsByPeriod: Record<string, number> = {};
  const salesPortionsByPeriod: Record<string, number> = {};

  for (const t of cashTransactions) {
    if (t.type !== "CASH_OUT") continue;
    const p = extractValidPeriod(t.date);
    if (!p) continue;

    const catText = String(t.category || "").toLowerCase();
    if (isNonOperationalCashTransaction(t)) {
      continue;
    }

    const catType = resolveCategoryType(expenseCategories, t.categoryId);
    if (
      catType === "BAHAN_BAKU" ||
      t.categoryId === "cat-bahan-baku" ||
      catText.includes("bahan")
    ) {
      continue;
    }

    // CapEx pembelian aset tidak boleh mendistorsi simulasi beban bulanan rutin
    if (catType === "ASET") {
      continue;
    }

    const amount = Number.isFinite(t.amount) ? Math.max(0, t.amount) : 0;
    if (amount <= 0) continue;

    const isHrd =
      catType === "HRD" ||
      t.categoryId === "cat-hrd" ||
      (!t.categoryId && HRD_KEYWORDS.some((kw) => catText.includes(kw)));

    if (isHrd) {
      hrdCashByPeriod[p] = (hrdCashByPeriod[p] || 0) + amount;
    } else if (
      catType === "UTILITAS" ||
      t.categoryId === "cat-utilitas" ||
      catType === "PENGELUARAN" ||
      catType === "LAINNYA"
    ) {
      operationalByPeriod[p] = (operationalByPeriod[p] || 0) + amount;
    }
  }

  for (const rec of payrollRecords) {
    if (rec.status !== "PAID" && rec.status !== "APPROVED") continue;
    const p = extractValidPeriod(rec.period);
    if (!p) continue;
    const netPay = Number.isFinite(rec.netPay) ? Math.max(0, rec.netPay) : 0;
    if (netPay <= 0) continue;
    payrollRecordsByPeriod[p] = (payrollRecordsByPeriod[p] || 0) + netPay;
  }

  for (const sale of salesTransactions) {
    const p = extractValidPeriod(sale.date);
    if (!p) continue;
    const qty = Number.isFinite(sale.quantitySold) ? Math.max(0, sale.quantitySold) : 0;
    if (qty <= 0) continue;
    salesPortionsByPeriod[p] = (salesPortionsByPeriod[p] || 0) + qty;
  }

  const getPeriodCosts = (p: string) => {
    const cashPayroll = Math.round(hrdCashByPeriod[p] || 0);
    const recordsPayroll = Math.round(payrollRecordsByPeriod[p] || 0);
    const periodPayroll = Math.round(cashPayroll > 0 ? cashPayroll : recordsPayroll);
    const periodOperational = Math.round(operationalByPeriod[p] || 0);
    return {
      periodPayroll,
      periodOperational,
      total: periodPayroll + periodOperational,
    };
  };

  let referencePeriod: string | null = null;
  let sourceType: OverheadBaselineSourceType = "DEFAULT";
  let sourceLabel = "Simulasi Default (Belum Ada Data)";
  let monthlyPayroll = 0;
  let monthlyOperational = 0;

  const prevCosts = getPeriodCosts(prevPeriod);
  const currentCosts = getPeriodCosts(activeCurrentPeriod);

  if (prevCosts.total > 0) {
    referencePeriod = prevPeriod;
    sourceType = "PREVIOUS_MONTH";
    sourceLabel = `Data Aktual ${prevPeriod} (Bulan Lalu)`;
    monthlyPayroll = prevCosts.periodPayroll;
    monthlyOperational = prevCosts.periodOperational;
  } else if (currentCosts.total > 0) {
    referencePeriod = activeCurrentPeriod;
    sourceType = "CURRENT_MONTH";
    sourceLabel = `Data Aktual ${activeCurrentPeriod} (Bulan Ini)`;
    monthlyPayroll = currentCosts.periodPayroll;
    monthlyOperational = currentCosts.periodOperational;
  } else {
    const historicalPeriods = Array.from(
      new Set([
        ...Object.keys(hrdCashByPeriod),
        ...Object.keys(operationalByPeriod),
        ...Object.keys(payrollRecordsByPeriod),
      ])
    )
      .filter((p) => p <= activeCurrentPeriod)
      .sort((a, b) => b.localeCompare(a));

    const latestWithCosts = historicalPeriods.find((p) => getPeriodCosts(p).total > 0);
    if (latestWithCosts) {
      const latestCosts = getPeriodCosts(latestWithCosts);
      referencePeriod = latestWithCosts;
      sourceType = "LATEST_MONTH";
      sourceLabel = `Data Aktual ${latestWithCosts}`;
      monthlyPayroll = latestCosts.periodPayroll;
      monthlyOperational = latestCosts.periodOperational;
    } else {
      const employeeMap = new Map(employees.map((e) => [e.id, e]));
      const activeContractsPayroll = contracts
        .filter((c) => {
          if (c.status !== "ACTIVE") return false;
          if (employees.length === 0) return true;
          const emp = employeeMap.get(c.employeeId);
          return emp ? emp.status === "AKTIF" : true;
        })
        .reduce((sum, c) => {
          const comp =
            (Number(c.basicSalary) || 0) +
            (Number(c.mealAllowance) || 0) +
            (Number(c.positionAllowance) || 0) +
            (Number(c.transportAllowance) || 0);
          return sum + Math.max(0, comp);
        }, 0);

      if (activeContractsPayroll > 0) {
        referencePeriod = null;
        sourceType = "CONTRACTS_FALLBACK";
        sourceLabel = "Estimasi Kontrak Karyawan Aktif";
        monthlyPayroll = Math.round(activeContractsPayroll);
        monthlyOperational = 0;
      }
    }
  }

  const candidatePortionPeriods = Array.from(
    new Set(
      [
        referencePeriod,
        prevPeriod,
        activeCurrentPeriod,
        ...Object.keys(salesPortionsByPeriod)
          .filter((p) => p <= activeCurrentPeriod)
          .sort((a, b) => b.localeCompare(a)),
      ].filter((p): p is string => Boolean(p))
    )
  );

  let monthlyStorePortions = Math.max(1, Math.round(fallbackMonthlyPortions));
  let hasActualPortions = false;

  for (const p of candidatePortionPeriods) {
    const qty = Math.round(salesPortionsByPeriod[p] || 0);
    if (qty > 0) {
      monthlyStorePortions = qty;
      hasActualPortions = true;
      break;
    }
  }

  return {
    referencePeriod,
    sourceType,
    sourceLabel,
    monthlyPayroll,
    monthlyOperational,
    monthlyTotalOpex: monthlyPayroll + monthlyOperational,
    monthlyStorePortions,
    hasActualPortions,
  };
}

/**
 * Menghitung simulasi alokasi overhead per porsi, Full Cost, estimasi laba bersih per porsi,
 * dan Break-Even Point (BEP) porsi untuk membantu penentuan harga jual menu tanpa mengubah HPP resmi.
 */
export function calculateHppOverheadSimulation(
  params: CalculateHppOverheadSimulationParams
): HppOverheadSimulationResult {
  const safeHpp = Number.isFinite(params.totalHpp) ? Math.max(0, params.totalHpp) : 0;
  const safePrice = Number.isFinite(params.targetSellingPrice)
    ? Math.max(0, params.targetSellingPrice)
    : 0;
  const safePayroll = Number.isFinite(params.monthlyPayroll)
    ? Math.max(0, Math.round(params.monthlyPayroll))
    : 0;
  const safeOps = Number.isFinite(params.monthlyOperational)
    ? Math.max(0, Math.round(params.monthlyOperational))
    : 0;
  const safeStorePortions = Number.isFinite(params.monthlyStorePortions)
    ? Math.max(0, Math.round(params.monthlyStorePortions))
    : 0;
  const safeDailyVolume = Number.isFinite(params.menuDailyVolume)
    ? Math.max(0, params.menuDailyVolume)
    : 0;

  const monthlyTotalOpex = Math.max(0, safePayroll + safeOps);
  const overheadPerPortion =
    monthlyTotalOpex > 0 && safeStorePortions > 0
      ? Math.round(monthlyTotalOpex / safeStorePortions)
      : 0;
  const fullCostPerPortion = Math.round(safeHpp + overheadPerPortion);
  const estimatedNetProfitPerPortion = Math.round(safePrice - fullCostPerPortion);
  const estimatedNetMarginPercent = toPercent(estimatedNetProfitPerPortion, safePrice);

  const grossProfitPerPortion = safePrice - safeHpp;
  const bepMonthlyPortions =
    monthlyTotalOpex > 0 && grossProfitPerPortion > 0
      ? Math.ceil(Number((monthlyTotalOpex / grossProfitPerPortion).toFixed(4)))
      : null;
  const bepDailyPortions =
    bepMonthlyPortions !== null ? Math.ceil(bepMonthlyPortions / 30) : null;

  const menuMonthlyGrossProfit = Math.round(
    Math.max(0, grossProfitPerPortion) * safeDailyVolume * 30
  );
  const menuOpexCoveragePercent = toPercent(menuMonthlyGrossProfit, monthlyTotalOpex);

  const status: HppOverheadSimulationResult["status"] =
    monthlyTotalOpex <= 0
      ? "NO_OPEX"
      : estimatedNetProfitPerPortion < 0
      ? "LOSS"
      : estimatedNetMarginPercent < 15
      ? "THIN"
      : "HEALTHY";

  return {
    monthlyTotalOpex,
    overheadPerPortion,
    fullCostPerPortion,
    estimatedNetProfitPerPortion,
    estimatedNetMarginPercent,
    bepMonthlyPortions,
    bepDailyPortions,
    menuMonthlyGrossProfit,
    menuOpexCoveragePercent,
    status,
  };
}

/**
 * Menghitung rasio kesehatan biaya standar F&B (Food Cost %, Labor Cost %, Prime Cost %)
 * serta Break-Even Point (BEP) Omzet Bulanan dari data Laba Rugi aktual.
 */
export function calculateFnbHealthMetrics(
  params: CalculateFnbHealthMetricsParams
): FnbHealthMetricsResult {
  const safeNetSales = Number.isFinite(params.netSales) ? Math.max(0, params.netSales) : 0;
  const safeCogs = Number.isFinite(params.effectiveCOGS)
    ? Math.max(0, params.effectiveCOGS)
    : 0;
  const safeHrd = Number.isFinite(params.totalHrdExpense)
    ? Math.max(0, params.totalHrdExpense)
    : 0;
  const safeOpex = Number.isFinite(params.totalOPEX) ? Math.max(0, params.totalOPEX) : 0;

  const primeCostAmount = Math.round(safeCogs + safeHrd);
  const nonLaborOpexAmount = Math.max(0, Math.round(safeOpex - safeHrd));
  const grossProfit = Math.round(safeNetSales - safeCogs);

  if (safeNetSales <= 0) {
    return {
      netSales: 0,
      foodCostPercent: 0,
      foodCostStatus: "NEUTRAL",
      laborCostPercent: 0,
      laborCostStatus: "NEUTRAL",
      primeCostAmount,
      primeCostPercent: 0,
      primeCostStatus: "NEUTRAL",
      nonLaborOpexAmount,
      nonLaborOpexPercent: 0,
      grossProfit,
      grossMarginPercent: 0,
      bepMonthlyRevenue: null,
      bepGapAmount: null,
      bepProgressPercent: 0,
      isAboveBep: false,
    };
  }

  const foodCostPercent = toPercent(safeCogs, safeNetSales);
  const foodCostStatus: FnbCostStatus =
    foodCostPercent <= 30 ? "HEALTHY" : foodCostPercent <= 35 ? "WARNING" : "DANGER";

  const laborCostPercent = toPercent(safeHrd, safeNetSales);
  const laborCostStatus: FnbCostStatus =
    laborCostPercent <= 25 ? "HEALTHY" : laborCostPercent <= 30 ? "WARNING" : "DANGER";

  const primeCostPercent = toPercent(primeCostAmount, safeNetSales);
  const primeCostStatus: FnbCostStatus =
    primeCostPercent <= 60 ? "HEALTHY" : primeCostPercent <= 65 ? "WARNING" : "DANGER";

  const nonLaborOpexPercent = toPercent(nonLaborOpexAmount, safeNetSales);
  const grossMarginPercent = toPercent(grossProfit, safeNetSales);

  let bepMonthlyRevenue: number | null = null;
  let bepGapAmount: number | null = null;
  let bepProgressPercent = 0;
  let isAboveBep = false;

  if (safeOpex <= 0) {
    bepMonthlyRevenue = 0;
    bepGapAmount = Math.round(safeNetSales);
    bepProgressPercent = 100;
    isAboveBep = true;
  } else if (grossProfit > 0) {
    const exactBep = (safeOpex * safeNetSales) / grossProfit;
    bepMonthlyRevenue = Math.ceil(Number(exactBep.toFixed(4)));
    bepGapAmount = Math.round(safeNetSales - bepMonthlyRevenue);
    bepProgressPercent = toPercent(safeNetSales, bepMonthlyRevenue);
    isAboveBep = safeNetSales >= bepMonthlyRevenue;
  }

  return {
    netSales: Math.round(safeNetSales),
    foodCostPercent,
    foodCostStatus,
    laborCostPercent,
    laborCostStatus,
    primeCostAmount,
    primeCostPercent,
    primeCostStatus,
    nonLaborOpexAmount,
    nonLaborOpexPercent,
    grossProfit,
    grossMarginPercent,
    bepMonthlyRevenue,
    bepGapAmount,
    bepProgressPercent,
    isAboveBep,
  };
}

// ─── Kategori Bahan Baku & Helper Normalisasi ────────────────────────────────

export const DEFAULT_INGREDIENT_CATEGORIES: string[] = [
  "Biji Kopi",
  "Susu & Dairy",
  "Sirup & Pemanis",
  "Bahan Olahan",
  "Bahan Kitchen",
  "Bahan Bakery",
  "Packaging & Cup",
  "Lainnya",
];

export const DEFAULT_INGREDIENT_CATEGORY_DIVISIONS: Record<string, IngredientCategoryDivision> = {
  "Biji Kopi": "BAR",
  "Susu & Dairy": "BAR",
  "Sirup & Pemanis": "BAR",
  "Bahan Olahan": "BAR",
  "Bahan Kitchen": "KITCHEN",
  "Bahan Bakery": "BAKER",
  "Packaging & Cup": "OPERATIONAL",
  "Lainnya": "OPERATIONAL",
};

/** Menyimpulkan divisi pemilik kategori bahan baku bila belum ditetapkan eksplisit di Settings. */
export function inferIngredientCategoryDivision(catName: string): IngredientCategoryDivision {
  const normalized = normalizeIngredientCategoryName(catName).toLowerCase();
  for (const [key, div] of Object.entries(DEFAULT_INGREDIENT_CATEGORY_DIVISIONS)) {
    if (key.toLowerCase() === normalized) return div;
  }
  if (
    ["kitchen", "dapur", "makanan", "daging", "ayam", "bumbu", "sayur", "beras", "minyak", "telur", "sambal"].some(
      (kw) => normalized.includes(kw)
    )
  ) {
    return "KITCHEN";
  }
  if (
    ["bakery", "pastry", "roti", "dough", "butter", "tepung", "croissant", "yeast", "ragi", "keju"].some(
      (kw) => normalized.includes(kw)
    )
  ) {
    return "BAKER";
  }
  if (
    ["packaging", "kemasan", "cup", "operasional", "kebersihan", "sanitasi", "lainnya", "supplies", "tissue", "plastik"].some(
      (kw) => normalized.includes(kw)
    )
  ) {
    return "OPERATIONAL";
  }
  return "BAR";
}

/** Mengambil divisi pemilik kategori bahan dari pengaturan kustom atau fallback inferensi. */
export function resolveIngredientCategoryDivision(
  catName: string,
  configuredMap?: Record<string, IngredientCategoryDivision> | null
): IngredientCategoryDivision {
  const clean = String(catName || "").trim();
  const normalized = normalizeIngredientCategoryName(clean);
  if (configuredMap && typeof configuredMap === "object") {
    for (const [k, v] of Object.entries(configuredMap)) {
      const kLower = k.trim().toLowerCase();
      if (
        (kLower === clean.toLowerCase() || kLower === normalized.toLowerCase()) &&
        (v === "BAR" || v === "KITCHEN" || v === "BAKER" || v === "OPERATIONAL")
      ) {
        return v;
      }
    }
  }
  return inferIngredientCategoryDivision(clean);
}

/** Menyaring daftar kategori bahan sesuai divisi aktif (role BAR/KITCHEN/BAKER juga melihat kategori OPERATIONAL). */
export function filterIngredientCategoriesByDivision(
  categories: string[],
  division: "ALL" | IngredientCategoryDivision,
  configuredMap?: Record<string, IngredientCategoryDivision> | null
): string[] {
  if (division === "ALL") return categories;
  return categories.filter((cat) => {
    const ownerDiv = resolveIngredientCategoryDivision(cat, configuredMap);
    if (division === "OPERATIONAL") return ownerDiv === "OPERATIONAL";
    return ownerDiv === division || ownerDiv === "OPERATIONAL";
  });
}

const INGREDIENT_CATEGORY_ALIASES: Record<string, string[]> = {
  "biji kopi": ["coffee", "biji kopi", "espresso", "bean"],
  "susu & dairy": ["dairy", "susu & dairy", "susu", "milk"],
  "sirup & pemanis": ["pemanis", "sirup & pemanis", "syrup", "sirup", "gula"],
  "bahan olahan": ["kondimen olahan", "bahan olahan", "olahan", "racikan", "batch prep", "sub-recipe"],
  "bahan kitchen": ["kitchen", "bahan kitchen", "dapur"],
  "bahan bakery": ["bakery", "bahan bakery", "pastry", "roti"],
  "packaging & cup": ["packaging", "packaging & cup", "kemasan", "cup"],
};

/** Normalisasi nama kategori bahan baku lama ke label kategori kanonik. */
export function normalizeIngredientCategoryName(category?: string | null): string {
  const raw = String(category || "").trim();
  const lower = raw.toLowerCase();
  if (!lower) return "Lainnya";
  if (["coffee", "espresso", "bean"].includes(lower)) return "Biji Kopi";
  if (["dairy", "susu"].includes(lower)) return "Susu & Dairy";
  if (["pemanis", "sirup", "syrup"].includes(lower)) return "Sirup & Pemanis";
  if (["kondimen olahan", "bahan olahan", "olahan", "racikan", "batch prep", "sub-recipe"].includes(lower)) {
    return "Bahan Olahan";
  }
  if (["kitchen", "dapur"].includes(lower)) return "Bahan Kitchen";
  if (["bakery", "pastry", "roti"].includes(lower)) return "Bahan Bakery";
  if (["packaging", "kemasan", "cup"].includes(lower)) return "Packaging & Cup";
  return raw;
}

/** Mengecek apakah kategori bahan cocok dengan filter kategori (mendukung alias & hasil rename terintegrasi). */
export function matchesIngredientCategory(
  ingredientCategory: string | undefined | null,
  selectedCategory: string
): boolean {
  if (!selectedCategory || selectedCategory === "ALL") return true;
  const normalizedTarget = selectedCategory.trim().toLowerCase();
  const normalizedIng = String(ingredientCategory || "").trim().toLowerCase();
  if (normalizedIng === normalizedTarget) return true;
  if (normalizeIngredientCategoryName(ingredientCategory).toLowerCase() === normalizedTarget) {
    return true;
  }
  const aliases = INGREDIENT_CATEGORY_ALIASES[normalizedTarget];
  if (aliases && aliases.includes(normalizedIng)) {
    return true;
  }
  if (
    normalizedTarget === "bahan olahan" &&
    ["olahan", "racikan", "batch prep", "sub-recipe"].some((kw) => normalizedIng.includes(kw))
  ) {
    return true;
  }
  if (
    normalizedTarget === "packaging & cup" &&
    ["packaging", "kemasan", "cup"].some((kw) => normalizedIng.includes(kw))
  ) {
    return true;
  }
  return false;
}

/** Menyusun daftar kategori bahan baku dinamis dari Settings + kategori aktual pada daftar bahan. */
export function buildIngredientCategoryList(
  configuredCategories?: string[] | null,
  ingredientsList: Ingredient[] = []
): string[] {
  const base =
    Array.isArray(configuredCategories) && configuredCategories.length > 0
      ? configuredCategories
      : DEFAULT_INGREDIENT_CATEGORIES;
  const seen = new Set<string>();
  const result: string[] = [];

  const addUnique = (name: string) => {
    const clean = String(name || "").trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(clean);
    }
  };

  base.forEach(addUnique);
  ingredientsList.forEach((ing) => addUnique(normalizeIngredientCategoryName(ing.category)));
  if (result.length === 0) {
    result.push("Lainnya");
  }
  return result;
}

/** Mengubah nama kategori bahan & memutakhirkan bahan terkait (termasuk alias kategori warisan). */
export function applyRenameIngredientCategory(params: {
  currentList: string[];
  oldName: string;
  newName: string;
  ingredients: Ingredient[];
}): { updatedCategories: string[]; updatedIngredients: Ingredient[] } {
  const { currentList, oldName, newName, ingredients } = params;
  const cleanOld = String(oldName || "").trim();
  const cleanNew = String(newName || "").trim();
  const seen = new Set<string>();
  const updatedCategories: string[] = [];

  currentList.forEach((cat) => {
    const candidate =
      cat.trim().toLowerCase() === cleanOld.toLowerCase() ? cleanNew : cat.trim();
    if (!candidate) return;
    const key = candidate.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      updatedCategories.push(candidate);
    }
  });

  if (!seen.has(cleanNew.toLowerCase()) && cleanNew) {
    updatedCategories.push(cleanNew);
  }

  const updatedIngredients = ingredients
    .filter((ing) => matchesIngredientCategory(ing.category, cleanOld))
    .map((ing) => ({ ...ing, category: cleanNew }));

  return { updatedCategories, updatedIngredients };
}

/** Menghapus kategori bahan & memindahkan bahan terkait ke kategori cadangan (mis. Lainnya). */
export function applyDeleteIngredientCategory(params: {
  currentList: string[];
  targetName: string;
  ingredients: Ingredient[];
  fallbackCategory?: string;
}): {
  updatedCategories: string[];
  updatedIngredients: Ingredient[];
  fallbackCategory: string;
} {
  const { currentList, targetName, ingredients, fallbackCategory } = params;
  const cleanTarget = String(targetName || "").trim();
  const updatedCategories = currentList.filter(
    (c) => c.trim().toLowerCase() !== cleanTarget.toLowerCase()
  );

  const fallback =
    fallbackCategory ||
    updatedCategories.find((c) => c.toLowerCase() === "lainnya") ||
    "Lainnya";

  const updatedIngredients = ingredients
    .filter((ing) => matchesIngredientCategory(ing.category, cleanTarget))
    .map((ing) => ({ ...ing, category: fallback }));

  if (
    updatedIngredients.length > 0 &&
    !updatedCategories.some((c) => c.toLowerCase() === fallback.toLowerCase())
  ) {
    updatedCategories.push(fallback);
  }

  if (updatedCategories.length === 0) {
    updatedCategories.push(fallback);
  }

  return { updatedCategories, updatedIngredients, fallbackCategory: fallback };
}

/** Menyinkronkan nama kategori pada transaksi arus kas ketika Pos Kategori diubah namanya. */
export function cascadeExpenseCategoryUpdate(params: {
  updatedCategory: ExpenseCategory;
  previousCategory?: ExpenseCategory;
  cashTransactions: CashTransaction[];
}): CashTransaction[] {
  const { updatedCategory, previousCategory, cashTransactions } = params;
  const prevLower = String(previousCategory?.name || "").trim().toLowerCase();
  return cashTransactions.map((tx) => {
    const matchById = tx.categoryId === updatedCategory.id;
    const matchByOrphanName =
      !tx.categoryId &&
      Boolean(prevLower) &&
      String(tx.category || "").trim().toLowerCase() === prevLower;
    if (!matchById && !matchByOrphanName) return tx;
    return {
      ...tx,
      categoryId: updatedCategory.id,
      category: updatedCategory.name,
    };
  });
}

/** Melepas/memindahkan referensi kategori pada transaksi arus kas & anggaran saat Pos Kategori dihapus. */
export function cascadeExpenseCategoryDelete(params: {
  categoryId: string;
  categories: ExpenseCategory[];
  cashTransactions: CashTransaction[];
  budgets?: Budget[];
}): {
  updatedCategories: ExpenseCategory[];
  updatedTransactions: CashTransaction[];
  updatedBudgets: Budget[];
} {
  const { categoryId, categories, cashTransactions, budgets = [] } = params;
  const toDelete = categories.find((c) => c.id === categoryId);
  if (!toDelete) {
    return {
      updatedCategories: categories,
      updatedTransactions: cashTransactions,
      updatedBudgets: budgets,
    };
  }

  const deletedIds = new Set<string>([toDelete.id]);
  categories.forEach((c) => {
    if (c.parentId === toDelete.id) deletedIds.add(c.id);
  });

  const parentCat = toDelete.parentId
    ? categories.find((c) => c.id === toDelete.parentId && !deletedIds.has(c.id))
    : undefined;

  const updatedCategories = categories.filter((c) => !deletedIds.has(c.id));
  const deletedNamesLower = new Set(
    categories
      .filter((c) => deletedIds.has(c.id))
      .map((c) => String(c.name || "").trim().toLowerCase())
      .filter(Boolean)
  );

  const updatedTransactions = cashTransactions.map((tx) => {
    const matchById = Boolean(tx.categoryId && deletedIds.has(tx.categoryId));
    const matchByName =
      !tx.categoryId &&
      deletedNamesLower.has(String(tx.category || "").trim().toLowerCase());
    if (!matchById && !matchByName) return tx;
    if (parentCat) {
      return {
        ...tx,
        categoryId: parentCat.id,
        category: parentCat.name,
      };
    }
    return {
      ...tx,
      categoryId: null,
      category: "Lainnya",
    };
  });

  const updatedBudgets = budgets.filter(
    (b) => !b.categoryId || !deletedIds.has(b.categoryId)
  );

  return { updatedCategories, updatedTransactions, updatedBudgets };
}

/** Menghapus Pos Kas beserta mutasi Saldo Awal miliknya dan memindahkan mutasi tersisa agar Pos Kas tidak hidup kembali. */
export function cascadeCashAccountDelete(params: {
  accountId: string;
  cashAccounts: CashAccount[];
  cashTransactions: CashTransaction[];
}): {
  updatedAccounts: CashAccount[];
  updatedTransactions: CashTransaction[];
  transactionsChanged: boolean;
} {
  const { accountId, cashAccounts, cashTransactions } = params;
  const updatedAccounts = cashAccounts.filter((a) => a.id !== accountId);
  const fallbackAcc =
    updatedAccounts.find((a) => a.isDefault) || updatedAccounts[0];
  const openingRef = `OPENING:${accountId}`;
  let transactionsChanged = false;
  const updatedTransactions: CashTransaction[] = [];

  for (const tx of cashTransactions) {
    if (tx.accountId !== accountId) {
      updatedTransactions.push(tx);
      continue;
    }
    if (String(tx.referenceId || "") === openingRef) {
      transactionsChanged = true;
      continue;
    }
    if (fallbackAcc) {
      transactionsChanged = true;
      updatedTransactions.push({ ...tx, accountId: fallbackAcc.id });
    } else {
      updatedTransactions.push(tx);
    }
  }

  return { updatedAccounts, updatedTransactions, transactionsChanged };
}

/** Menghapus Purchase Order beserta mutasi stok (mengembalikan stok ke level sebelum PO) dan transaksi kas terkait PO. */
export function cascadePurchaseOrderDelete(params: {
  poId: string;
  purchaseOrders: PurchaseOrder[];
  stockMovements: StockMovement[];
  ingredients: Ingredient[];
  cashTransactions: CashTransaction[];
}): {
  updatedPurchaseOrders: PurchaseOrder[];
  updatedStockMovements: StockMovement[];
  updatedIngredients: Ingredient[];
  updatedCashTransactions: CashTransaction[];
  movementsChanged: boolean;
  ingredientsChanged: boolean;
  cashChanged: boolean;
} {
  const {
    poId,
    purchaseOrders,
    stockMovements,
    ingredients,
    cashTransactions,
  } = params;
  const targetPo = purchaseOrders.find((p) => p.id === poId);
  const updatedPurchaseOrders = purchaseOrders.filter((p) => p.id !== poId);

  const reverseQtyByIng = new Map<string, number>();
  const updatedStockMovements = stockMovements.filter((m) => {
    const matchByRef = Boolean(m.referenceId && m.referenceId === poId);
    const matchLegacyNote =
      !m.referenceId &&
      m.type === "IN" &&
      Boolean(targetPo?.poNumber) &&
      String(m.note || "").includes(targetPo!.poNumber);
    if (!matchByRef && !matchLegacyNote) {
      return true;
    }
    const delta =
      m.type === "IN" || m.type === "RETURN"
        ? -Number(m.quantity || 0)
        : Number(m.quantity || 0);
    if (delta !== 0) {
      reverseQtyByIng.set(
        m.ingredientId,
        (reverseQtyByIng.get(m.ingredientId) || 0) + delta
      );
    }
    return false;
  });

  const movementsChanged = updatedStockMovements.length !== stockMovements.length;
  let ingredientsChanged = false;
  const updatedIngredients = ingredients.map((ing) => {
    const delta = reverseQtyByIng.get(ing.id);
    if (!delta) return ing;
    ingredientsChanged = true;
    return {
      ...ing,
      currentStock: Math.max(0, Number((ing.currentStock + delta).toFixed(4))),
    };
  });

  const updatedCashTransactions = cashTransactions.filter(
    (tx) => tx.referenceId !== poId
  );
  const cashChanged = updatedCashTransactions.length !== cashTransactions.length;

  return {
    updatedPurchaseOrders,
    updatedStockMovements,
    updatedIngredients,
    updatedCashTransactions,
    movementsChanged,
    ingredientsChanged,
    cashChanged,
  };
}

/** Menghitung saldo aktual masing-masing Pos Kas berdasarkan seluruh riwayat transaksi kas. */
export function computeCashAccountBalances(
  cashAccounts: CashAccount[],
  cashTransactions: CashTransaction[]
): Record<string, number> {
  const balances: Record<string, number> = {};
  (cashAccounts || []).forEach((acc) => {
    if (acc?.id) balances[acc.id] = 0;
  });
  (cashTransactions || []).forEach((tx) => {
    if (!tx?.accountId) return;
    const rawType = String(tx.type || "").toUpperCase();
    const amt = Number(tx.amount) || 0;
    if (rawType === "CASH_IN" || rawType === "IN") {
      balances[tx.accountId] = (balances[tx.accountId] || 0) + amt;
    } else if (
      rawType === "CASH_OUT" ||
      rawType === "OUT" ||
      rawType === "EXPENSE"
    ) {
      balances[tx.accountId] = (balances[tx.accountId] || 0) - amt;
    }
  });
  return balances;
}

/** Mengurai nominal transaksi dari file mutasi CSV/Excel (mendukung format Rupiah Rp 150.000, kurung negatif, maupun format EN). */
export function parseBankStatementAmount(raw: unknown): number {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? Math.round(raw) : 0;
  }
  const str = String(raw ?? "").trim();
  if (!str) return 0;

  const isParenNegative = /^\(.*\)$/.test(str);
  const isMinusNegative = /^-\s*/.test(str) || /\(-\s*/.test(str);
  const isNegative = isParenNegative || isMinusNegative;

  // Sisakan hanya digit, titik, dan koma untuk dianalisis polanya
  const cleaned = str.replace(/[^\d.,]/g, "");
  if (!cleaned) return 0;

  let parsed = 0;
  const hasDot = cleaned.includes(".");
  const hasComma = cleaned.includes(",");

  if (hasDot && hasComma) {
    const lastDot = cleaned.lastIndexOf(".");
    const lastComma = cleaned.lastIndexOf(",");
    const lastIdx = Math.max(lastDot, lastComma);
    const digitsAfter = cleaned.length - lastIdx - 1;
    if (digitsAfter >= 1 && digitsAfter <= 2) {
      const intPart = cleaned.slice(0, lastIdx).replace(/[.,]/g, "");
      const decPart = cleaned.slice(lastIdx + 1).replace(/[.,]/g, "");
      parsed = Number.parseFloat(`${intPart || "0"}.${decPart}`);
    } else {
      parsed = Number.parseFloat(cleaned.replace(/[.,]/g, ""));
    }
  } else if (hasDot) {
    if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
      parsed = Number.parseFloat(cleaned.replace(/\./g, ""));
    } else {
      parsed = Number.parseFloat(cleaned.replace(/\.(?=.*\.)/g, ""));
    }
  } else if (hasComma) {
    if (/^\d{1,3}(,\d{3})+$/.test(cleaned)) {
      parsed = Number.parseFloat(cleaned.replace(/,/g, ""));
    } else {
      parsed = Number.parseFloat(cleaned.replace(/,(?=.*,)/g, "").replace(",", "."));
    }
  } else {
    parsed = Number.parseFloat(cleaned);
  }

  if (!Number.isFinite(parsed)) return 0;
  const rounded = Math.round(parsed);
  if (rounded === 0) return 0;
  return isNegative ? -rounded : rounded;
}

/** Memecah satu baris CSV mengikuti RFC 4180 (menghormati tanda kutip ganda & escape ""). */
function splitCsvRecord(line: string, delimiter: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

/** Mengurai teks CSV mutasi rekening bank secara aman (mendukung BOM UTF-8, delimiter ; / , / tab, serta kutip berkoma). */
export function parseBankStatementCsv(text: string): Record<string, string>[] {
  const normalized = String(text || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  if (!normalized.trim()) return [];

  // Gabungkan record yang mungkin memiliki newline di dalam kutip
  const records: string[] = [];
  let currentRec = "";
  let inQuotes = false;
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      currentRec += ch;
    } else if (ch === "\n" && !inQuotes) {
      if (currentRec.trim().length > 0) records.push(currentRec);
      currentRec = "";
    } else {
      currentRec += ch;
    }
  }
  if (currentRec.trim().length > 0) records.push(currentRec);
  if (records.length === 0) return [];

  const headerLine = records[0];
  let semicolonCount = 0;
  let tabCount = 0;
  let commaCount = 0;
  let headerInQuotes = false;
  for (let i = 0; i < headerLine.length; i++) {
    const ch = headerLine[i];
    if (ch === '"') headerInQuotes = !headerInQuotes;
    else if (!headerInQuotes) {
      if (ch === ";") semicolonCount++;
      else if (ch === "\t") tabCount++;
      else if (ch === ",") commaCount++;
    }
  }
  const delimiter =
    semicolonCount > commaCount && semicolonCount >= tabCount
      ? ";"
      : tabCount > commaCount && tabCount > semicolonCount
        ? "\t"
        : ",";

  const headers = splitCsvRecord(headerLine, delimiter).map((h) => h.toLowerCase());
  const rows: Record<string, string>[] = [];

  for (let r = 1; r < records.length; r++) {
    const cols = splitCsvRecord(records[r], delimiter);
    if (cols.every((c) => !c)) continue;
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => {
      if (h) obj[h] = cols[i] ?? "";
    });
    rows.push(obj);
  }

  return rows;
}

/** Menentukan tipe mutasi rekening koran ("CREDIT" vs "DEBIT") dengan memprioritaskan kolom tipe eksplisit sebelum fallback ke tanda nominal. */
export function resolveBankStatementType(
  rawType: string | undefined | null,
  amount: number
): "CREDIT" | "DEBIT" {
  const normalized = String(rawType || "").trim().toUpperCase();
  if (
    normalized === "DEBIT" ||
    normalized === "DB" ||
    normalized === "D" ||
    normalized === "OUT" ||
    normalized === "KELUAR" ||
    normalized === "DR"
  ) {
    return "DEBIT";
  }
  if (
    normalized === "CREDIT" ||
    normalized === "CR" ||
    normalized === "C" ||
    normalized === "IN" ||
    normalized === "MASUK"
  ) {
    return "CREDIT";
  }
  return amount < 0 ? "DEBIT" : "CREDIT";
}

/** Mencocokkan baris CSV mutasi rekening koran dengan transaksi buku kas secara 1-ke-1 agar nominal kembar tidak dobel cocok ke 1 transaksi. */
export function matchBankStatementLines(
  rawLines: Array<Record<string, unknown>>,
  systemTransactions: CashTransaction[],
  reconciliationId: string,
  idFactory: () => string,
  nowIso: string = new Date().toISOString()
): BankStatementLine[] {
  const usedTxIds = new Set<string>();

  return (rawLines || []).map((line) => {
    const date = String(line?.date || line?.tanggal || nowIso);
    const numericAmount = parseBankStatementAmount(line?.amount ?? line?.jumlah ?? "0");
    const desc = String(line?.description || line?.deskripsi || line?.keterangan || "");
    const rawType = String(line?.type ?? line?.tipe ?? "");
    const transactionType = resolveBankStatementType(rawType, numericAmount);
    const absAmount = Math.abs(numericAmount);

    const potentialMatch = systemTransactions.find((t) => {
      if (usedTxIds.has(t.id)) return false;
      const rawSysType = String(t.type || "").toUpperCase();
      if (rawSysType === "TRANSFER") return false;
      const sysType: "CREDIT" | "DEBIT" =
        rawSysType === "CASH_IN" || rawSysType === "IN" || rawSysType === "INCOME"
          ? "CREDIT"
          : "DEBIT";
      return Math.round(Math.abs(Number(t.amount) || 0)) === absAmount && sysType === transactionType;
    });

    if (potentialMatch) {
      usedTxIds.add(potentialMatch.id);
    }

    return {
      id: idFactory(),
      reconciliationId,
      date,
      description: desc,
      amount: absAmount,
      transactionType,
      isMatched: Boolean(potentialMatch),
      matchedTransactionId: potentialMatch ? potentialMatch.id : null,
      createdAt: nowIso,
    };
  });
}

// ─── Kalkulasi HPP + Overhead Persentase ─────────────────────────────────────

export interface HppWithOverheadParams {
  rawMaterialCost: number;
  packagingCost?: number;
  wastagePercent?: number;
  overheadPercent?: number;
}

export interface HppWithOverheadResult {
  rawMaterialCost: number;
  packagingCost: number;
  baseCostBeforePercentage: number;
  wastagePercent: number;
  wastageCost: number;
  overheadPercent: number;
  overheadCost: number;
  totalHpp: number;
}

/** Menghitung Total HPP per porsi dengan memasukkan Wastage (%) dan Overhead (%). */
export function calculateHppWithOverheadPercentage(
  params: HppWithOverheadParams
): HppWithOverheadResult {
  const rawMaterialCost = Number.isFinite(params.rawMaterialCost)
    ? Math.max(0, Math.round(params.rawMaterialCost))
    : 0;
  const packagingCost = Number.isFinite(params.packagingCost)
    ? Math.max(0, Math.round(params.packagingCost || 0))
    : 0;
  const baseCostBeforePercentage = rawMaterialCost + packagingCost;
  const wastagePercent = Number.isFinite(params.wastagePercent)
    ? Math.max(0, Number(params.wastagePercent || 0))
    : 0;
  const overheadPercent = Number.isFinite(params.overheadPercent)
    ? Math.max(0, Number(params.overheadPercent || 0))
    : 0;

  const wastageCost = Math.round(baseCostBeforePercentage * (wastagePercent / 100));
  const overheadCost = Math.round(baseCostBeforePercentage * (overheadPercent / 100));
  const totalHpp = Math.round(baseCostBeforePercentage + wastageCost + overheadCost);

  return {
    rawMaterialCost,
    packagingCost,
    baseCostBeforePercentage,
    wastagePercent,
    wastageCost,
    overheadPercent,
    overheadCost,
    totalHpp,
  };
}

// ─── Rekonsiliasi Penjualan, Omzet, & Arus Kas Terpusat ─────────────────────

function toLocalDateKey(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return /^\d{4}-\d{2}-\d{2}/.test(trimmed) ? trimmed.slice(0, 10) : null;
  }
  return getLocalDateString(parsed);
}

function matchesPeriodDate(
  rawDate: string | undefined | null,
  period: string
): boolean {
  if (!period || period === "ALL") return true;
  const dayKey = toLocalDateKey(rawDate);
  if (dayKey) return dayKey.slice(0, 7) === period;
  return extractValidPeriod(rawDate) === period;
}

function isBahanBakuCashTransaction(
  t: Pick<CashTransaction, "category" | "categoryId">,
  expenseCategories: ExpenseCategory[]
): boolean {
  const catType = resolveCategoryType(expenseCategories, t.categoryId);
  const catText = String(t.category || "").toLowerCase();
  return (
    catType === "BAHAN_BAKU" ||
    t.categoryId === "cat-bahan-baku" ||
    catText.includes("bahan") ||
    catText.includes("cogs")
  );
}

/** Mengecek apakah transaksi kas adalah mutasi internal, saldo awal, atau setoran/prive modal (non-operasional). */
export function isNonOperationalCashTransaction(
  t: Pick<CashTransaction, "category" | "description" | "referenceId">
): boolean {
  const cat = String(t.category || "").trim().toLowerCase();
  const desc = String(t.description || "").trim().toLowerCase();
  const ref = String(t.referenceId || "").trim().toUpperCase();

  return (
    cat === "transfer" ||
    cat === "mutasi" ||
    cat === "mutasi kas" ||
    cat.includes("transfer kas") ||
    cat.includes("mutasi kas") ||
    cat.includes("transfer antar kas") ||
    cat === "saldo awal" ||
    cat.includes("prive") ||
    cat.includes("setoran modal") ||
    cat.includes("tambahan modal") ||
    cat.includes("modal owner") ||
    cat.includes("modal awal") ||
    cat.includes("penarikan modal") ||
    cat.includes("bagi hasil") ||
    cat.includes("dividen") ||
    cat.includes("profit sharing") ||
    cat.includes("pembagian investor") ||
    cat.includes("distribusi investor") ||
    cat.includes("pembagian laba") ||
    desc.startsWith("transfer:") ||
    desc.startsWith("opening:") ||
    desc.includes("prive owner") ||
    desc.includes("setoran modal") ||
    desc.includes("tambahan modal") ||
    desc.includes("suntik modal") ||
    desc.includes("penarikan modal") ||
    desc.includes("bagi hasil investor") ||
    desc.includes("dividen") ||
    desc.includes("profit sharing") ||
    ref.startsWith("TRF-") ||
    ref.startsWith("TRANSFER:") ||
    ref.startsWith("OPENING-") ||
    ref.startsWith("OPENING:") ||
    ref.startsWith("PRIVE-") ||
    ref.startsWith("MODAL-OWNER:") ||
    ref.startsWith("CAPITAL-IN:") ||
    ref.startsWith("INVESTOR-SHARE:") ||
    ref.startsWith("DIVIDEN:")
  );
}

/** Mengecek apakah transaksi kas keluar merupakan belanja modal / pembelian aset (CapEx). */
export function isCapexCashTransaction(
  t: Pick<CashTransaction, "type" | "category" | "categoryId">,
  expenseCategories: ExpenseCategory[] = []
): boolean {
  if (t.type !== "CASH_OUT") return false;
  const catType = resolveCategoryType(expenseCategories, t.categoryId);
  const catId = String(t.categoryId || "").trim().toLowerCase();
  return catType === "ASET" || catId.startsWith("cat-aset");
}

/** Mengecek apakah transaksi kas keluar merupakan biaya MDR / admin bank. */
export function isAdminBankOrMdrTransaction(
  t: Pick<CashTransaction, "type" | "category" | "categoryId" | "description" | "referenceId">,
  expenseCategories: ExpenseCategory[] = []
): boolean {
  if (t.type !== "CASH_OUT") return false;
  const catId = String(t.categoryId || "").trim().toLowerCase();
  const cat = String(t.category || "").trim().toLowerCase();
  const desc = String(t.description || "").trim().toLowerCase();
  const ref = String(t.referenceId || "").trim().toLowerCase();
  const resolvedName = (
    expenseCategories.find((c) => c.id === t.categoryId)?.name || cat
  ).toLowerCase();

  return (
    catId === "cat-admin-bank" ||
    ref.startsWith("recap-mdr:") ||
    resolvedName.includes("admin bank") ||
    resolvedName.includes("mdr") ||
    desc.includes("biaya mdr") ||
    desc.includes("biaya admin bank")
  );
}

export interface CashLiquidityBreakdown {
  accountBalances: Record<string, number>;
  operationalBalance: number;
  savingsBalance: number;
  totalLiquidity: number;
  operationalAccounts: CashAccount[];
  savingsAccounts: CashAccount[];
}

/** Memisahkan saldo Kas Operasional (CASH/BANK/E_WALLET) dari Tabungan / Dana Cadangan (SAVINGS). */
export function computeCashLiquidityBreakdown(
  cashAccounts: CashAccount[] = [],
  cashTransactions: CashTransaction[] = []
): CashLiquidityBreakdown {
  const accountBalances: Record<string, number> = {};
  for (const acc of cashAccounts) {
    if (acc?.id) accountBalances[acc.id] = 0;
  }

  for (const trx of cashTransactions) {
    if (!trx?.accountId) continue;
    if (accountBalances[trx.accountId] === undefined) {
      accountBalances[trx.accountId] = 0;
    }
    const amt = Math.round(Number(trx.amount) || 0);
    const rawType = String(trx.type || "").toUpperCase();
    if (rawType === "CASH_IN" || rawType === "IN" || rawType === "INCOME") {
      accountBalances[trx.accountId] += amt;
    } else if (rawType === "CASH_OUT" || rawType === "OUT" || rawType === "EXPENSE") {
      accountBalances[trx.accountId] -= amt;
    }
  }

  const operationalAccounts = cashAccounts.filter((a) => a.type !== "SAVINGS");
  const savingsAccounts = cashAccounts.filter((a) => a.type === "SAVINGS");
  const savingsIdSet = new Set(savingsAccounts.map((a) => a.id));

  let operationalBalance = 0;
  let savingsBalance = 0;
  for (const [accId, bal] of Object.entries(accountBalances)) {
    if (savingsIdSet.has(accId)) {
      savingsBalance += bal;
    } else {
      operationalBalance += bal;
    }
  }

  operationalBalance = Math.round(operationalBalance);
  savingsBalance = Math.round(savingsBalance);

  return {
    accountBalances,
    operationalBalance,
    savingsBalance,
    totalLiquidity: operationalBalance + savingsBalance,
    operationalAccounts,
    savingsAccounts,
  };
}

export interface PeriodSavingsFlow {
  savingsDeposit: number;
  savingsWithdrawal: number;
  netSavingsAllocation: number;
}

/** Menghitung mutasi bersih penyisihan & penarikan Tabungan (SAVINGS) pada periode tertentu. */
export function computePeriodSavingsFlow(
  period: string,
  cashAccounts: CashAccount[] = [],
  cashTransactions: CashTransaction[] = []
): PeriodSavingsFlow {
  const savingsIds = new Set(
    cashAccounts.filter((a) => a.type === "SAVINGS").map((a) => a.id)
  );
  if (savingsIds.size === 0) {
    return { savingsDeposit: 0, savingsWithdrawal: 0, netSavingsAllocation: 0 };
  }

  let savingsDeposit = 0;
  let savingsWithdrawal = 0;

  for (const t of cashTransactions) {
    if (!savingsIds.has(t.accountId)) continue;
    if (!matchesPeriodDate(t.date, period)) continue;

    const cat = String(t.category || "").trim().toLowerCase();
    const desc = String(t.description || "").trim().toUpperCase();
    const ref = String(t.referenceId || "").trim().toUpperCase();
    if (
      cat === "saldo awal" ||
      desc.startsWith("OPENING:") ||
      ref.startsWith("OPENING")
    ) {
      continue;
    }

    const amt = Math.max(0, Math.round(Number(t.amount) || 0));
    if (t.type === "CASH_IN") {
      savingsDeposit += amt;
    } else if (t.type === "CASH_OUT") {
      savingsWithdrawal += amt;
    }
  }

  return {
    savingsDeposit: Math.round(savingsDeposit),
    savingsWithdrawal: Math.round(savingsWithdrawal),
    netSavingsAllocation: Math.round(savingsDeposit - savingsWithdrawal),
  };
}

export type CogsCalculationMethod =
  | "OPNAME_PERIODIC"
  | "THEORETICAL_FALLBACK"
  | "PURCHASE_FALLBACK";

export interface PeriodicOpnameCogsParams {
  period: string;
  stockOpnames?: StockOpname[];
  stockOpnameItems?: StockOpnameItem[];
  purchaseOrders?: PurchaseOrder[];
  cashTransactions: CashTransaction[];
  expenseCategories: ExpenseCategory[];
  ingredients?: Ingredient[];
  theoreticalCOGS: number;
}

export interface PeriodicOpnameCogsResult {
  openingInventoryValue: number;
  periodMaterialPurchases: number;
  poReceivedPurchases: number;
  directCashMaterialPurchases: number;
  closingInventoryValue: number;
  effectiveCOGS: number;
  cogsMethod: CogsCalculationMethod;
  cogsVariance: number | null;
  opnameCoverageCount: number;
  opnameTotalIngredients: number;
  hasOpeningOpname: boolean;
  hasClosingOpname: boolean;
}

/**
 * Menghitung HPP Aktual Opsi A (Periodik Opname):
 * `Nilai Stok Awal + Pembelian Bahan Periode − Nilai Stok Akhir Opname`.
 * Menggabungkan opname parsial per divisi dan mencegah double-counting PO tempo vs pelunasan kas.
 */
export function computePeriodicOpnameCogs(
  params: PeriodicOpnameCogsParams
): PeriodicOpnameCogsResult {
  const {
    period,
    stockOpnames = [],
    stockOpnameItems = [],
    purchaseOrders = [],
    cashTransactions,
    expenseCategories,
    ingredients = [],
    theoreticalCOGS,
  } = params;

  const poIdSet = new Set(purchaseOrders.map((po) => po.id));

  let poReceivedPurchases = 0;
  for (const po of purchaseOrders) {
    if (po.deliveryStatus !== "RECEIVED") continue;
    if (!matchesPeriodDate(po.date, period)) continue;
    poReceivedPurchases += Math.max(0, Math.round(Number(po.totalAmount) || 0));
  }

  let directCashMaterialPurchases = 0;
  for (const t of cashTransactions) {
    if (t.type !== "CASH_OUT") continue;
    if (!matchesPeriodDate(t.date, period)) continue;
    if (isNonOperationalCashTransaction(t)) continue;
    if (!isBahanBakuCashTransaction(t, expenseCategories)) continue;

    const rawRef = String(t.referenceId || "").trim();
    const normalizedPoRef = rawRef.startsWith("po:") ? rawRef.slice(3) : rawRef;
    const lowerRef = rawRef.toLowerCase();
    if (
      rawRef &&
      (poIdSet.has(rawRef) ||
        poIdSet.has(normalizedPoRef) ||
        lowerRef.startsWith("po:") ||
        lowerRef.startsWith("po-"))
    ) {
      continue;
    }

    directCashMaterialPurchases += Math.max(0, Math.round(Number(t.amount) || 0));
  }

  const periodMaterialPurchases = Math.round(
    poReceivedPurchases + directCashMaterialPurchases
  );

  const ingMap = new Map(ingredients.map((i) => [i.id, i]));
  const itemsByOpname = new Map<string, StockOpnameItem[]>();
  for (const item of stockOpnameItems) {
    if (!item?.opnameId || !item?.ingredientId) continue;
    const list = itemsByOpname.get(item.opnameId);
    if (list) list.push(item);
    else itemsByOpname.set(item.opnameId, [item]);
  }

  const buildOpnameValuationMap = (opnamesList: StockOpname[]) => {
    const sorted = [...opnamesList].sort((a, b) => {
      const aDate = toLocalDateKey(a.date) || "";
      const bDate = toLocalDateKey(b.date) || "";
      if (aDate !== bDate) return aDate.localeCompare(bDate);
      const aCreated = String(a.createdAt || "");
      const bCreated = String(b.createdAt || "");
      if (aCreated !== bCreated) return aCreated.localeCompare(bCreated);
      return String(a.id).localeCompare(String(b.id));
    });

    const latestValueByIngredient = new Map<string, number>();
    for (const op of sorted) {
      const items = itemsByOpname.get(op.id) || [];
      for (const item of items) {
        const ing = ingMap.get(item.ingredientId);
        const unitCost =
          Number(item.unitCost) > 0
            ? Number(item.unitCost)
            : Number(ing?.costPerUnit) || 0;
        const qty = Math.max(0, Number(item.physicalStock) || 0);
        latestValueByIngredient.set(item.ingredientId, qty * unitCost);
      }
    }
    return latestValueByIngredient;
  };

  const finalOpnames = stockOpnames.filter((op) => op.status === "FINAL");
  const isSpecificMonth = Boolean(period && period !== "ALL");

  const closingOpnames = isSpecificMonth
    ? finalOpnames.filter((op) => matchesPeriodDate(op.date, period))
    : [];
  const openingOpnames = isSpecificMonth
    ? finalOpnames.filter((op) => {
        const opDay = toLocalDateKey(op.date);
        const opPeriod = opDay ? opDay.slice(0, 7) : extractValidPeriod(op.date);
        return Boolean(opPeriod && opPeriod < period);
      })
    : [];

  const closingMap = buildOpnameValuationMap(closingOpnames);
  const openingMap = buildOpnameValuationMap(openingOpnames);

  const closingInventoryValue = Math.round(
    Array.from(closingMap.values()).reduce((sum, v) => sum + v, 0)
  );
  const openingInventoryValue = Math.round(
    Array.from(openingMap.values()).reduce((sum, v) => sum + v, 0)
  );

  const hasClosingOpname = closingMap.size > 0;
  const hasOpeningOpname = openingMap.size > 0;
  const opnameCoverageCount = closingMap.size;
  const opnameTotalIngredients = ingredients.length;

  let effectiveCOGS = 0;
  let cogsMethod: CogsCalculationMethod = "PURCHASE_FALLBACK";

  if (hasClosingOpname && isSpecificMonth) {
    effectiveCOGS = Math.max(
      0,
      Math.round(
        openingInventoryValue + periodMaterialPurchases - closingInventoryValue
      )
    );
    cogsMethod = "OPNAME_PERIODIC";
  } else if (theoreticalCOGS > 0) {
    effectiveCOGS = Math.round(theoreticalCOGS);
    cogsMethod = "THEORETICAL_FALLBACK";
  } else {
    effectiveCOGS = periodMaterialPurchases;
    cogsMethod = "PURCHASE_FALLBACK";
  }

  const cogsVariance =
    cogsMethod === "OPNAME_PERIODIC" && theoreticalCOGS > 0
      ? Math.round(effectiveCOGS - theoreticalCOGS)
      : null;

  return {
    openingInventoryValue,
    periodMaterialPurchases,
    poReceivedPurchases,
    directCashMaterialPurchases,
    closingInventoryValue,
    effectiveCOGS,
    cogsMethod,
    cogsVariance,
    opnameCoverageCount,
    opnameTotalIngredients,
    hasOpeningOpname,
    hasClosingOpname,
  };
}

/** Mengecek apakah transaksi kas masuk berasal dari penjualan / omzet kasir. */
export function isSalesCashTransaction(
  t: Pick<CashTransaction, "type" | "category" | "categoryId" | "description" | "referenceId">,
  expenseCategories: ExpenseCategory[] = []
): boolean {
  if (t.type !== "CASH_IN") return false;
  if (isNonOperationalCashTransaction(t)) return false;

  const catId = String(t.categoryId || "").trim().toLowerCase();
  const catName = String(t.category || "").trim().toLowerCase();
  const desc = String(t.description || "").trim().toLowerCase();
  const ref = String(t.referenceId || "").trim().toLowerCase();

  if (
    catId === "cat-penjualan" ||
    catId === "cat-penjualan-makanan" ||
    catId === "cat-penjualan-pastry" ||
    catName === "cat-penjualan"
  ) {
    return true;
  }
  if (ref.startsWith("pos-") || ref.startsWith("recap-") || ref.startsWith("sales-log-")) {
    return true;
  }

  const matchedCat = expenseCategories.find(
    (c) => c.id === t.categoryId || c.name === t.category
  );
  const resolvedName = (matchedCat?.name || t.category || "").toLowerCase();

  return (
    resolvedName.includes("penjualan") ||
    resolvedName.includes("omzet") ||
    resolvedName.includes("kasir") ||
    resolvedName.includes("pos") ||
    desc.includes("penjualan") ||
    desc.includes("rekap omzet")
  );
}

export interface SaleAmountLike {
  totalPrice?: number | string | null;
  finalAmount?: number | string | null;
  totalAmount?: number | string | null;
  total?: number | string | null;
  subtotal?: number | string | null;
}

/** Mengambil nominal transaksi penjualan secara aman dari field kanonik totalPrice (plus fallback). */
export function getSaleTransactionAmount(s: SalesTransaction | SaleAmountLike): number {
  const rec = s as SaleAmountLike;
  const val =
    rec.totalPrice ??
    rec.finalAmount ??
    rec.totalAmount ??
    rec.total ??
    rec.subtotal ??
    0;
  const num = Number(val);
  return Number.isFinite(num) ? Math.round(num) : 0;
}

export interface ComputePeriodFinancialSummaryParams {
  period: string; // "YYYY-MM" or "ALL"
  startDate?: string; // Opsional filter rentang tanggal lokal "YYYY-MM-DD"
  endDate?: string; // Opsional filter rentang tanggal lokal "YYYY-MM-DD"
  salesTransactions: SalesTransaction[];
  dailySalesRecaps?: DailySalesRecap[];
  cashTransactions: CashTransaction[];
  expenseCategories: ExpenseCategory[];
  payrollRecords?: PayrollRecord[];
  recipes?: Recipe[];
  ingredients?: Ingredient[];
  products?: Product[];
  stockOpnames?: StockOpname[];
  stockOpnameItems?: StockOpnameItem[];
  purchaseOrders?: PurchaseOrder[];
  cashAccounts?: CashAccount[];
}

export interface DailyFinancialBreakdownRow {
  date: string;
  recapRevenue: number;
  salesTxRevenue: number;
  cashSalesInflow: number;
  pendingNonCash: number;
  recognizedRevenue: number;
  operationalCashIn: number;
  operationalCashOut: number;
}

export interface PaymentMethodRecapBreakdown {
  cash: number;
  qris: number;
  edc: number;
  transfer: number;
  onlineDelivery: number;
}

export interface PeriodFinancialSummaryResult {
  period: string;
  grossSales: number;
  totalDiscountAmount: number;
  totalRefundAmount: number;
  totalMdrFee: number;
  netSales: number;
  recognizedRevenue: number;
  recapRevenue: number;
  salesTxRevenue: number;
  cashSalesInflow: number;
  otherCashInflow: number;
  pendingNonCashSettlement: number;
  paymentBreakdown: PaymentMethodRecapBreakdown;
  totalOperationalCashIn: number;
  totalOperationalCashOut: number;
  netOperationalCashFlow: number;
  theoreticalCOGS: number;
  actualCogsExpense: number;
  openingInventoryValue: number;
  periodMaterialPurchases: number;
  poReceivedPurchases: number;
  directCashMaterialPurchases: number;
  closingInventoryValue: number;
  effectiveCOGS: number;
  cogsMethod: CogsCalculationMethod;
  cogsVariance: number | null;
  opnameCoverageCount: number;
  opnameTotalIngredients: number;
  hasOpeningOpname: boolean;
  hasClosingOpname: boolean;
  totalHrdExpense: number;
  totalUtilityExpense: number;
  totalGeneralOpsExpense: number;
  totalAdminBankExpense: number;
  totalOPEX: number;
  capexExpense: number;
  savingsDeposit: number;
  savingsWithdrawal: number;
  netSavingsAllocation: number;
  unpaidPoDebt: number;
  grossProfit: number;
  netProfit: number;
  netMarginPercent: number;
  salesCogsMatchedCount: number;
  totalSalesQty: number;
  dailyBreakdown: DailyFinancialBreakdownRow[];
}

/**
 * Menghitung ringkasan penjualan, arus kas operasional, HPP Opsi A (Periodik Opname),
 * OPEX, CapEx, Tabungan, dan laba rugi periode secara terpusat tanpa double-counting.
 */
export function computePeriodFinancialSummary(
  params: ComputePeriodFinancialSummaryParams
): PeriodFinancialSummaryResult {
  const {
    period,
    startDate,
    endDate,
    salesTransactions,
    dailySalesRecaps = [],
    cashTransactions,
    expenseCategories,
    recipes = [],
    ingredients = [],
    products = [],
    stockOpnames = [],
    stockOpnameItems = [],
    purchaseOrders = [],
    cashAccounts = [],
  } = params;

  const hasDateRange = Boolean(startDate && endDate);
  const effectiveStartDate = hasDateRange
    ? startDate! <= endDate!
      ? startDate!
      : endDate!
    : "";
  const effectiveEndDate = hasDateRange
    ? startDate! <= endDate!
      ? endDate!
      : startDate!
    : "";

  const matchesPeriod = (rawDate: string | undefined | null) => {
    if (hasDateRange) {
      const day = toLocalDateKey(rawDate);
      return Boolean(day && day >= effectiveStartDate && day <= effectiveEndDate);
    }
    return matchesPeriodDate(rawDate, period);
  };

  const dailyMap = new Map<
    string,
    {
      recapRevenue: number;
      salesTxRevenue: number;
      cashSalesInflow: number;
      pendingNonCash: number;
      operationalCashIn: number;
      operationalCashOut: number;
    }
  >();

  const getOrCreateDay = (dateStr: string) => {
    const existing = dailyMap.get(dateStr);
    if (existing) return existing;
    const blank = {
      recapRevenue: 0,
      salesTxRevenue: 0,
      cashSalesInflow: 0,
      pendingNonCash: 0,
      operationalCashIn: 0,
      operationalCashOut: 0,
    };
    dailyMap.set(dateStr, blank);
    return blank;
  };

  let recapRevenue = 0;
  let totalDiscountAmount = 0;
  let totalRefundAmount = 0;
  let totalMdrFee = 0;
  let pendingNonCashSettlement = 0;
  const paymentBreakdown: PaymentMethodRecapBreakdown = {
    cash: 0,
    qris: 0,
    edc: 0,
    transfer: 0,
    onlineDelivery: 0,
  };

  for (const r of dailySalesRecaps) {
    if (!matchesPeriod(r.date)) continue;
    const amt = Math.max(0, Math.round(Number(r.totalAmount) || 0));
    recapRevenue += amt;
    totalDiscountAmount += Math.max(0, Math.round(Number(r.discountAmount) || 0));
    totalRefundAmount += Math.max(0, Math.round(Number(r.refundAmount) || 0));
    totalMdrFee += Math.max(0, Math.round(Number(r.mdrFeeAmount) || 0));

    const cashAmt = Math.max(0, Math.round(Number(r.cashAmount) || 0));
    const qrisAmt = Math.max(0, Math.round(Number(r.qrisAmount) || 0));
    const edcAmt = Math.max(0, Math.round(Number(r.edcAmount) || 0));
    const transferAmt = Math.max(0, Math.round(Number(r.transferAmount) || 0));
    const onlineAmt = Math.max(0, Math.round(Number(r.onlineDeliveryAmount) || 0));

    paymentBreakdown.cash += cashAmt;
    paymentBreakdown.qris += qrisAmt;
    paymentBreakdown.edc += edcAmt;
    paymentBreakdown.transfer += transferAmt;
    paymentBreakdown.onlineDelivery += onlineAmt;

    if (r.nonCashSettlementStatus === "PENDING") {
      pendingNonCashSettlement += qrisAmt + edcAmt + transferAmt + onlineAmt;
    }

    const dayKey = toLocalDateKey(r.date);
    if (dayKey) {
      const dayRow = getOrCreateDay(dayKey);
      dayRow.recapRevenue += amt;
      if (r.nonCashSettlementStatus === "PENDING") {
        dayRow.pendingNonCash += qrisAmt + edcAmt + transferAmt + onlineAmt;
      }
    }
  }

  let salesTxRevenue = 0;
  let theoreticalCOGS = 0;
  let salesCogsMatchedCount = 0;
  let totalSalesQty = 0;

  for (const s of salesTransactions) {
    if (!matchesPeriod(s.date)) continue;
    const amt = Math.max(0, getSaleTransactionAmount(s));
    const qty = Number(s.quantitySold) || 0;
    salesTxRevenue += amt;
    totalSalesQty += qty;

    const dayKey = toLocalDateKey(s.date);
    if (dayKey) {
      getOrCreateDay(dayKey).salesTxRevenue += amt;
    }

    if (qty > 0 && s.menuName) {
      const normalizedMenu = s.menuName.trim().toLowerCase();
      const recipe = recipes.find(
        (r) => r.menuName.trim().toLowerCase() === normalizedMenu
      );
      if (recipe && Array.isArray(recipe.ingredients) && recipe.ingredients.length > 0) {
        const unitCost = recipe.ingredients.reduce((sum, ri) => {
          const ing = ingredients.find((i) => i.id === ri.ingredientId);
          return sum + (ing ? (Number(ing.costPerUnit) || 0) * ri.quantity : 0);
        }, 0);
        theoreticalCOGS += unitCost * qty;
        salesCogsMatchedCount++;
      } else if (products.length > 0) {
        let matchedUnitHpp = 0;
        let foundVariant = false;
        for (const p of products) {
          for (const v of p.variants || []) {
            const fullName = `${p.name} - ${v.name}`.trim().toLowerCase();
            if (
              fullName === normalizedMenu ||
              p.name.trim().toLowerCase() === normalizedMenu
            ) {
              if (Number(v.estimatedHpp) > 0) {
                matchedUnitHpp = Number(v.estimatedHpp);
                foundVariant = true;
                break;
              }
            }
          }
          if (foundVariant) break;
        }
        if (foundVariant) {
          theoreticalCOGS += matchedUnitHpp * qty;
          salesCogsMatchedCount++;
        }
      }
    }
  }
  theoreticalCOGS = Math.round(theoreticalCOGS);

  let cashSalesInflow = 0;
  let otherCashInflow = 0;
  let totalOperationalCashIn = 0;
  let totalOperationalCashOut = 0;
  let actualCogsExpense = 0;
  let totalHrdExpense = 0;
  let totalUtilityExpense = 0;
  let totalGeneralOpsExpense = 0;
  let totalAdminBankExpense = 0;
  let capexExpense = 0;

  for (const t of cashTransactions) {
    if (!matchesPeriod(t.date)) continue;
    if (isNonOperationalCashTransaction(t)) continue;

    const amt = Math.max(0, Math.round(Number(t.amount) || 0));
    const dayKey = toLocalDateKey(t.date);

    if (t.type === "CASH_IN") {
      totalOperationalCashIn += amt;
      if (isSalesCashTransaction(t, expenseCategories)) {
        cashSalesInflow += amt;
        if (dayKey) getOrCreateDay(dayKey).cashSalesInflow += amt;
      } else {
        otherCashInflow += amt;
      }
      if (dayKey) getOrCreateDay(dayKey).operationalCashIn += amt;
    } else if (t.type === "CASH_OUT") {
      totalOperationalCashOut += amt;
      if (dayKey) getOrCreateDay(dayKey).operationalCashOut += amt;

      const catType = resolveCategoryType(expenseCategories, t.categoryId);
      const catText = String(t.category || "").toLowerCase();
      if (isCapexCashTransaction(t, expenseCategories)) {
        capexExpense += amt;
      } else if (isBahanBakuCashTransaction(t, expenseCategories)) {
        actualCogsExpense += amt;
      } else if (
        catType === "HRD" ||
        t.categoryId === "cat-hrd" ||
        (!t.categoryId && HRD_KEYWORDS.some((kw) => catText.includes(kw)))
      ) {
        totalHrdExpense += amt;
      } else if (
        catType === "UTILITAS" ||
        t.categoryId === "cat-utilitas" ||
        catText.includes("listrik") ||
        catText.includes("air") ||
        catText.includes("internet") ||
        catText.includes("utilitas")
      ) {
        totalUtilityExpense += amt;
      } else if (isAdminBankOrMdrTransaction(t, expenseCategories)) {
        totalAdminBankExpense += amt;
      } else {
        totalGeneralOpsExpense += amt;
      }
    }
  }

  const dailyBreakdown: DailyFinancialBreakdownRow[] = Array.from(dailyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, d]) => ({
      date,
      recapRevenue: d.recapRevenue,
      salesTxRevenue: d.salesTxRevenue,
      cashSalesInflow: d.cashSalesInflow,
      pendingNonCash: d.pendingNonCash,
      recognizedRevenue: Math.max(
        d.recapRevenue,
        d.salesTxRevenue,
        d.cashSalesInflow
      ),
      operationalCashIn: d.operationalCashIn,
      operationalCashOut: d.operationalCashOut,
    }));

  const recognizedRevenue = dailyBreakdown.reduce(
    (sum, d) => sum + d.recognizedRevenue,
    0
  );
  const netSales = recognizedRevenue;
  const grossSales = recognizedRevenue + totalDiscountAmount + totalRefundAmount;

  const rangeCashForHelpers = hasDateRange
    ? cashTransactions.filter((t) => matchesPeriod(t.date))
    : cashTransactions;
  const rangePosForHelpers = hasDateRange
    ? purchaseOrders.filter((po) => matchesPeriod(po.date))
    : purchaseOrders;

  const cogsResult = computePeriodicOpnameCogs({
    period: hasDateRange ? "ALL" : period,
    stockOpnames,
    stockOpnameItems,
    purchaseOrders: rangePosForHelpers,
    cashTransactions: rangeCashForHelpers,
    expenseCategories,
    ingredients,
    theoreticalCOGS,
  });

  const savingsFlow = computePeriodSavingsFlow(
    hasDateRange ? "ALL" : period,
    cashAccounts,
    rangeCashForHelpers
  );

  let unpaidPoDebt = 0;
  for (const po of purchaseOrders) {
    if (!matchesPeriod(po.date)) continue;
    if (po.status === "UNPAID" || po.status === "PARTIAL") {
      const rem = Math.round(Number(po.totalAmount) || 0) - Math.round(Number(po.amountPaid) || 0);
      if (rem > 0) unpaidPoDebt += rem;
    }
  }

  const netOperationalCashFlow = totalOperationalCashIn - totalOperationalCashOut;
  const effectiveCOGS = cogsResult.effectiveCOGS;
  const totalOPEX =
    totalHrdExpense +
    totalUtilityExpense +
    totalGeneralOpsExpense +
    totalAdminBankExpense;
  const grossProfit = Math.round(netSales - effectiveCOGS);
  const netProfit = Math.round(netSales - effectiveCOGS - totalOPEX);
  const netMarginPercent =
    netSales > 0 ? (netProfit / netSales) * 100 : 0;

  return {
    period,
    grossSales,
    totalDiscountAmount,
    totalRefundAmount,
    totalMdrFee,
    netSales,
    recognizedRevenue,
    recapRevenue,
    salesTxRevenue,
    cashSalesInflow,
    otherCashInflow,
    pendingNonCashSettlement,
    paymentBreakdown,
    totalOperationalCashIn,
    totalOperationalCashOut,
    netOperationalCashFlow,
    theoreticalCOGS,
    actualCogsExpense,
    openingInventoryValue: cogsResult.openingInventoryValue,
    periodMaterialPurchases: cogsResult.periodMaterialPurchases,
    poReceivedPurchases: cogsResult.poReceivedPurchases,
    directCashMaterialPurchases: cogsResult.directCashMaterialPurchases,
    closingInventoryValue: cogsResult.closingInventoryValue,
    effectiveCOGS,
    cogsMethod: cogsResult.cogsMethod,
    cogsVariance: cogsResult.cogsVariance,
    opnameCoverageCount: cogsResult.opnameCoverageCount,
    opnameTotalIngredients: cogsResult.opnameTotalIngredients,
    hasOpeningOpname: cogsResult.hasOpeningOpname,
    hasClosingOpname: cogsResult.hasClosingOpname,
    totalHrdExpense,
    totalUtilityExpense,
    totalGeneralOpsExpense,
    totalAdminBankExpense,
    totalOPEX,
    capexExpense,
    savingsDeposit: savingsFlow.savingsDeposit,
    savingsWithdrawal: savingsFlow.savingsWithdrawal,
    netSavingsAllocation: savingsFlow.netSavingsAllocation,
    unpaidPoDebt,
    grossProfit,
    netProfit,
    netMarginPercent,
    salesCogsMatchedCount,
    totalSalesQty,
    dailyBreakdown,
  };
}

export interface RecoverCashPositionsParams {
  cashAccounts: CashAccount[];
  cashTransactions: CashTransaction[];
  expenseCategories: ExpenseCategory[];
}

export interface RecoverCashPositionsResult {
  recoveredAccounts: CashAccount[];
  recoveredCategories: ExpenseCategory[];
  addedAccounts: CashAccount[];
  addedCategories: ExpenseCategory[];
  addedAccountCount: number;
  addedCategoryCount: number;
}

const SYSTEM_TX_CATEGORY_SKIP = new Set([
  "",
  "-",
  "lainnya",
  "lain-lain",
  "penjualan",
  "penjualan toko",
  "penjualan menu & kasir",
  "saldo awal",
  "transfer",
  "transfer kas",
  "transfer internal",
  "transfer internal kas",
  "transfer antar kas",
  "mutasi saldo",
]);

function inferRecoveredAccountType(
  name: string,
  paymentMethod: string,
  accountId: string
): CashAccount["type"] {
  const combined = `${name} ${paymentMethod} ${accountId}`.toLowerCase();
  if (
    combined.includes("tabungan") ||
    combined.includes("cadangan") ||
    combined.includes("saving")
  ) {
    return "SAVINGS";
  }
  if (
    combined.includes("qris") ||
    combined.includes("gopay") ||
    combined.includes("ovo") ||
    combined.includes("dana") ||
    combined.includes("shopeepay") ||
    combined.includes("e-wallet") ||
    combined.includes("ewallet") ||
    combined.includes("dompet digital")
  ) {
    return "E_WALLET";
  }
  if (
    (combined.includes("tunai") ||
      combined.includes("petty") ||
      combined.includes("laci") ||
      combined.includes("drawer") ||
      combined.includes("cash") ||
      combined.includes("kas kecil") ||
      combined.includes("kas operasional")) &&
    !combined.includes("bank") &&
    !combined.includes("rekening") &&
    !combined.includes("bca") &&
    !combined.includes("mandiri") &&
    !combined.includes("bri") &&
    !combined.includes("bni")
  ) {
    return "CASH";
  }
  return "BANK";
}

function extractRecoveredAccountName(
  accountId: string,
  relatedTransactions: CashTransaction[]
): string | null {
  for (const tx of relatedTransactions) {
    const desc = String(tx.description || "").trim();
    const ref = String(tx.referenceId || "").trim();

    // Pola Saldo Awal Pembukaan Pos Kas (Nama Pos)
    const openMatch = /Saldo Awal(?: Pembukaan)? Pos Kas\s*\(([^)]+)\)/i.exec(desc);
    if (openMatch?.[1]?.trim()) {
      return openMatch[1].trim();
    }

    // Pola Rekap Penjualan / Deskripsi POS yang mencantumkan nama rekening
    if (ref.startsWith("OPENING:") && desc) {
      const paren = /\(([^)]+)\)/.exec(desc);
      if (paren?.[1]?.trim()) return paren[1].trim();
    }

    // Pola Transfer: "Transfer ke Rekening BCA (dari Laci Kasir)" atau "Transfer dari Kas -> Bank BCA"
    const arrowMatch = /Transfer[^:]*:\s*([^(\n]+?)\s*(?:->|→|ke)\s*([^(\n]+)/i.exec(desc);
    if (arrowMatch) {
      if (tx.type === "CASH_OUT" && arrowMatch[1]?.trim()) return arrowMatch[1].trim();
      if (tx.type === "CASH_IN" && arrowMatch[2]?.trim()) return arrowMatch[2].trim();
    }

    const transferTargetMatch = /Transfer\s+(?:ke|dari)\s+([^\(\[\-:]+?)(?:\s*[\(\[]|$)/i.exec(desc);
    if (transferTargetMatch?.[1]?.trim() && relatedTransactions.length === 1) {
      const candidate = transferTargetMatch[1].trim();
      // Jika transaksi tunggal keluar "Transfer ke Tujuan", nama rekening ini adalah pengirimnya bukan tujuan
      if (tx.type === "CASH_IN" && /Transfer dari/i.test(desc)) return candidate;
      if (tx.type === "CASH_OUT" && /Transfer ke/i.test(desc)) continue;
    }
  }

  // Fallback deskriptif berdasarkan paymentMethod atau ID rekening
  const firstPm = relatedTransactions
    .map((t) => String(t.paymentMethod || "").trim())
    .find(Boolean) || "";
  const pmLower = firstPm.toLowerCase();
  const idLower = accountId.toLowerCase();

  if (idLower === "cash-drawer-main" || idLower.includes("cash-drawer")) {
    return "Laci Kasir Utama";
  }
  if (idLower === "bank-bca-main") {
    return "Rekening Bank / QRIS Utama";
  }

  const shortTag = accountId.replace(/[^a-zA-Z0-9]/g, "").slice(-4).toUpperCase() || "POS";
  if (pmLower.includes("tunai") || pmLower.includes("cash") || idLower.includes("cash")) {
    return `Pos Kas Tunai (${shortTag})`;
  }
  if (pmLower.includes("qris") || pmLower.includes("wallet")) {
    return `Pos QRIS / Dompet (${shortTag})`;
  }
  if (firstPm) {
    return `Pos ${firstPm} (${shortTag})`;
  }
  return `Pos Kas Terpulihkan (${shortTag})`;
}

/**
 * Memulihkan secara otomatis Pos Kas (`cash_accounts`) dan Pos Kategori (`expense_categories`)
 * yang hilang/terhapus dari daftar master namun masih direferensikan oleh transaksi arus kas.
 */
export function recoverOrphanCashAccountsAndCategories(
  params: RecoverCashPositionsParams
): RecoverCashPositionsResult {
  const existingAccounts = Array.isArray(params.cashAccounts) ? params.cashAccounts : [];
  const transactions = Array.isArray(params.cashTransactions) ? params.cashTransactions : [];
  const existingCategories = Array.isArray(params.expenseCategories) ? params.expenseCategories : [];

  const recoveredAccounts: CashAccount[] = [];
  const accountIdSet = new Set<string>();
  const addedAccounts: CashAccount[] = [];

  for (const acc of existingAccounts) {
    if (!acc?.id || accountIdSet.has(acc.id)) continue;
    accountIdSet.add(acc.id);
    recoveredAccounts.push(acc);
  }

  // Kumpulkan transaksi per accountId yang hilang dari daftar master cashAccounts
  const orphanTxByAccount = new Map<string, CashTransaction[]>();
  for (const tx of transactions) {
    const accId = String(tx?.accountId || "").trim();
    if (!accId || accountIdSet.has(accId)) continue;
    const list = orphanTxByAccount.get(accId) || [];
    list.push(tx);
    orphanTxByAccount.set(accId, list);
  }

  for (const [accId, relatedTxs] of orphanTxByAccount.entries()) {
    const firstPm = relatedTxs.map((t) => String(t.paymentMethod || "")).find(Boolean) || "";
    const inferredName = extractRecoveredAccountName(accId, relatedTxs) || "Pos Kas Terpulihkan";
    const inferredType = inferRecoveredAccountType(inferredName, firstPm, accId);
    const restored: CashAccount = {
      id: accId,
      name: inferredName,
      type: inferredType,
      isDefault: accId === "cash-drawer-main" || recoveredAccounts.length === 0,
    };
    accountIdSet.add(accId);
    recoveredAccounts.push(restored);
    addedAccounts.push(restored);
  }

  // Pastikan selalu ada pos kas dasar bila database benar-benar kosong
  if (recoveredAccounts.length === 0) {
    const defaults: CashAccount[] = [
      { id: "cash-drawer-main", name: "Laci Kasir Utama", type: "CASH", isDefault: true },
      { id: "bank-bca-main", name: "Rekening Bank / QRIS Utama", type: "BANK", isDefault: false },
    ];
    for (const def of defaults) {
      accountIdSet.add(def.id);
      recoveredAccounts.push(def);
      addedAccounts.push(def);
    }
  }

  // Pulihkan custom ExpenseCategory (Pos Pengeluaran / Pemasukan) yang hilang
  const recoveredCategories: ExpenseCategory[] = [];
  const catIdSet = new Set<string>();
  const catNameSet = new Set<string>();
  const addedCategories: ExpenseCategory[] = [];

  for (const cat of existingCategories) {
    if (!cat?.id || catIdSet.has(cat.id)) continue;
    catIdSet.add(cat.id);
    catNameSet.add(String(cat.name || "").trim().toLowerCase());
    recoveredCategories.push(cat);
  }

  for (const tx of transactions) {
    if (isNonOperationalCashTransaction(tx)) continue;
    const rawCatStr = String(tx.category || "").trim();
    const parts = rawCatStr.split(">").map((p) => p.trim()).filter(Boolean);
    const leafName = parts.length > 0 ? parts[parts.length - 1] : rawCatStr;
    const leafLower = leafName.toLowerCase();
    const txCatId = tx.categoryId ? String(tx.categoryId).trim() : "";

    if (txCatId && catIdSet.has(txCatId)) continue;
    if (leafName && catNameSet.has(leafLower)) continue;
    if (!txCatId && (!leafName || SYSTEM_TX_CATEGORY_SKIP.has(leafLower))) continue;
    if (leafName && SYSTEM_TX_CATEGORY_SKIP.has(leafLower) && !txCatId) continue;

    const newCatId =
      txCatId ||
      `cat-recovered-${leafLower.replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || "custom"}`;
    if (catIdSet.has(newCatId)) continue;

    const catName = leafName || "Pos Terpulihkan";
    const isIncome = tx.type === "CASH_IN";
    const restoredCat: ExpenseCategory = {
      id: newCatId,
      name: catName,
      type: isIncome ? "PENDAPATAN" : "PENGELUARAN",
      parentId: null,
      color: isIncome ? "#059669" : "#1b2cc0",
      icon: "tag",
      isActive: true,
      sortOrder: 90,
    };
    catIdSet.add(newCatId);
    catNameSet.add(catName.toLowerCase());
    recoveredCategories.push(restoredCat);
    addedCategories.push(restoredCat);
  }

  return {
    recoveredAccounts,
    recoveredCategories,
    addedAccounts,
    addedCategories,
    addedAccountCount: addedAccounts.length,
    addedCategoryCount: addedCategories.length,
  };
}

/** Mengecek apakah transaksi kas keluar adalah penarikan modal / prive Owner (eksklusif dari distribusi Investor). */
export function isOwnerPriveCashTransaction(
  t: Pick<CashTransaction, "type" | "category" | "description" | "referenceId">
): boolean {
  if (t.type !== "CASH_OUT") return false;
  const cat = String(t.category || "").trim().toLowerCase();
  const desc = String(t.description || "").trim().toLowerCase();
  const ref = String(t.referenceId || "").trim().toUpperCase();
  if (ref.startsWith("PRIVE-")) return true;
  if (isInvestorDistributionCashTransaction(t)) return false;
  return (
    cat.includes("prive") ||
    cat.includes("penarikan modal") ||
    cat.includes("penarikan owner") ||
    cat.includes("bagi hasil owner") ||
    desc.includes("prive") ||
    desc.includes("penarikan modal") ||
    desc.includes("bagi hasil owner")
  );
}

/** Mengecek apakah transaksi kas keluar adalah pembagian keuntungan / dividen Investor. */
export function isInvestorDistributionCashTransaction(
  t: Pick<CashTransaction, "type" | "category" | "description" | "referenceId">
): boolean {
  if (t.type !== "CASH_OUT") return false;
  const cat = String(t.category || "").trim().toLowerCase();
  const desc = String(t.description || "").trim().toLowerCase();
  const ref = String(t.referenceId || "").trim().toUpperCase();
  return (
    ref.startsWith("INVESTOR-SHARE:") ||
    ref.startsWith("DIVIDEN:") ||
    cat.includes("bagi hasil investor") ||
    cat.includes("dividen") ||
    cat.includes("profit sharing") ||
    cat.includes("pembagian investor") ||
    cat.includes("distribusi investor") ||
    cat.includes("bayar investor") ||
    desc.includes("bagi hasil investor") ||
    desc.includes("dividen") ||
    desc.includes("profit sharing") ||
    desc.includes("distribusi investor")
  );
}

/** Mengecek apakah transaksi kas masuk merupakan setoran / suntikan modal owner (non-omzet). */
export function isOwnerCapitalInjectionCashTransaction(
  t: Pick<CashTransaction, "type" | "category" | "description" | "referenceId">
): boolean {
  if (t.type !== "CASH_IN") return false;
  const cat = String(t.category || "").trim().toLowerCase();
  const desc = String(t.description || "").trim().toLowerCase();
  const ref = String(t.referenceId || "").trim().toUpperCase();
  return (
    ref.startsWith("MODAL-OWNER:") ||
    ref.startsWith("CAPITAL-IN:") ||
    cat.includes("setoran modal") ||
    cat.includes("tambahan modal") ||
    cat.includes("modal owner") ||
    cat.includes("modal awal") ||
    desc.includes("setoran modal") ||
    desc.includes("tambahan modal") ||
    desc.includes("suntik modal")
  );
}

/** Menormalkan persentase bagi hasil (default 70% Owner / 30% Tabungan Kedai / 0% Investor, total wajib 100%). */
export function normalizeProfitSharePercentages(input?: {
  ownerPercent?: unknown;
  reservePercent?: unknown;
  investorPercent?: unknown;
}): { ownerPercent: number; reservePercent: number; investorPercent: number } {
  const hasAny =
    input &&
    [input.ownerPercent, input.reservePercent, input.investorPercent].some(
      (v) => v !== undefined && v !== null && !Number.isNaN(Number(v))
    );
  if (!hasAny) {
    return { ownerPercent: 70, reservePercent: 30, investorPercent: 0 };
  }

  const clampPct = (v: unknown) => {
    const n = Math.round(Number(v) || 0);
    return Math.min(100, Math.max(0, n));
  };

  const ownerPercent = clampPct(input?.ownerPercent);
  const reservePercent = clampPct(input?.reservePercent);
  const investorPercent = clampPct(input?.investorPercent);

  if (ownerPercent + reservePercent + investorPercent !== 100) {
    return { ownerPercent: 70, reservePercent: 30, investorPercent: 0 };
  }

  return { ownerPercent, reservePercent, investorPercent };
}

export interface OwnerProfitAllocationResult {
  netProfit: number;
  ownerSharePercent: number;
  reserveSharePercent: number;
  investorSharePercent: number;
  ownerShareAmount: number;
  reserveShareAmount: number;
  investorShareAmount: number;
  investorPaidTotal: number;
  investorRemainingEntitlement: number;
  ownerPriveTotal: number;
  ownerRemainingEntitlement: number;
  savingsDepositTotal: number;
  savingsWithdrawalTotal: number;
  netSavingsAllocation: number;
  reserveRemainingToTransfer: number;
  capexExpense: number;
  retainedProfitAfterPrive: number;
}

/** Menghitung alokasi laba bersih (Owner, Tabungan Kedai, Investor), realisasi Prive, dan setoran tabungan. */
export function computeOwnerProfitAllocation(params: {
  netProfit: number;
  cashTransactions: CashTransaction[];
  cashAccounts: CashAccount[];
  expenseCategories?: ExpenseCategory[];
  ownerPercent?: number;
  reservePercent?: number;
  investorPercent?: number;
}): OwnerProfitAllocationResult {
  const { ownerPercent, reservePercent, investorPercent } = normalizeProfitSharePercentages({
    ownerPercent: params.ownerPercent,
    reservePercent: params.reservePercent,
    investorPercent: params.investorPercent,
  });

  const netProfit = Math.round(Number(params.netProfit) || 0);
  const txs = params.cashTransactions || [];

  const ownerPriveTotal = Math.round(
    txs
      .filter((t) => isOwnerPriveCashTransaction(t))
      .reduce((sum, t) => sum + (Number(t.amount) || 0), 0)
  );

  const investorPaidTotal = Math.round(
    txs
      .filter((t) => isInvestorDistributionCashTransaction(t))
      .reduce((sum, t) => sum + (Number(t.amount) || 0), 0)
  );

  const savingsFlow = computePeriodSavingsFlow("ALL", params.cashAccounts || [], txs);
  const savingsDepositTotal = Math.round(savingsFlow.savingsDeposit || 0);
  const savingsWithdrawalTotal = Math.round(savingsFlow.savingsWithdrawal || 0);
  const netSavingsAllocation = Math.round(savingsFlow.netSavingsAllocation || 0);

  const capexExpense = Math.round(
    txs
      .filter((t) => isCapexCashTransaction(t, params.expenseCategories || []))
      .reduce((sum, t) => sum + (Number(t.amount) || 0), 0)
  );

  let ownerShareAmount = 0;
  let reserveShareAmount = 0;
  let investorShareAmount = 0;

  if (netProfit > 0) {
    reserveShareAmount = Math.round((netProfit * reservePercent) / 100);
    investorShareAmount = Math.round((netProfit * investorPercent) / 100);
    ownerShareAmount = Math.max(0, netProfit - reserveShareAmount - investorShareAmount);
  }

  return {
    netProfit,
    ownerSharePercent: ownerPercent,
    reserveSharePercent: reservePercent,
    investorSharePercent: investorPercent,
    ownerShareAmount,
    reserveShareAmount,
    investorShareAmount,
    investorPaidTotal,
    investorRemainingEntitlement: investorShareAmount - investorPaidTotal,
    ownerPriveTotal,
    ownerRemainingEntitlement: ownerShareAmount - ownerPriveTotal,
    savingsDepositTotal,
    savingsWithdrawalTotal,
    netSavingsAllocation,
    reserveRemainingToTransfer: reserveShareAmount - netSavingsAllocation,
    capexExpense,
    retainedProfitAfterPrive: netProfit - ownerPriveTotal - investorPaidTotal,
  };
}

export interface OwnerRoiPaybackSummary {
  initialCapital: number;
  additionalCapitalTotal: number;
  totalCapitalInvested: number;
  totalPriveReturned: number;
  totalInvestorReturned: number;
  totalCapitalReturned: number;
  remainingPayback: number;
  netSurplusAfterPayback: number;
  roiPercent: number;
  progressBarPercent: number;
  isBreakEven: boolean;
  capitalInjectionCount: number;
  priveCount: number;
}

/** Menghitung progres balik modal (ROI) kumulatif owner berdasarkan modal awal + setoran modal vs akumulasi prive. */
export function computeOwnerRoiPayback(params: {
  initialCapital?: number;
  cashTransactions: CashTransaction[];
}): OwnerRoiPaybackSummary {
  const initialCapital = Math.max(0, Math.round(Number(params.initialCapital) || 0));
  const txs = params.cashTransactions || [];
  const capitalTxs = txs.filter((t) => isOwnerCapitalInjectionCashTransaction(t));
  const priveTxs = txs.filter((t) => isOwnerPriveCashTransaction(t));
  const investorTxs = txs.filter((t) => isInvestorDistributionCashTransaction(t));

  const additionalCapitalTotal = Math.round(
    capitalTxs.reduce((sum, t) => sum + (Number(t.amount) || 0), 0)
  );
  const totalCapitalInvested = initialCapital + additionalCapitalTotal;
  const totalPriveReturned = Math.round(
    priveTxs.reduce((sum, t) => sum + (Number(t.amount) || 0), 0)
  );
  const totalInvestorReturned = Math.round(
    investorTxs.reduce((sum, t) => sum + (Number(t.amount) || 0), 0)
  );
  const totalCapitalReturned = totalPriveReturned + totalInvestorReturned;
  const remainingPayback = Math.max(0, totalCapitalInvested - totalCapitalReturned);
  const netSurplusAfterPayback = Math.max(0, totalCapitalReturned - totalCapitalInvested);
  const roiPercent =
    totalCapitalInvested > 0
      ? Math.round((totalCapitalReturned / totalCapitalInvested) * 1000) / 10
      : 0;
  const progressBarPercent = Math.min(100, Math.max(0, roiPercent));
  const isBreakEven =
    totalCapitalInvested > 0 && totalCapitalReturned >= totalCapitalInvested;

  return {
    initialCapital,
    additionalCapitalTotal,
    totalCapitalInvested,
    totalPriveReturned,
    totalInvestorReturned,
    totalCapitalReturned,
    remainingPayback,
    netSurplusAfterPayback,
    roiPercent,
    progressBarPercent,
    isBreakEven,
    capitalInjectionCount: capitalTxs.length,
    priveCount: priveTxs.length,
  };
}

export type OwnerEquityLedgerType = "PRIVE" | "CAPITAL_IN" | "INVESTOR";

export interface OwnerEquityLedgerRow {
  id: string;
  date: string;
  period: string;
  type: OwnerEquityLedgerType;
  typeLabel: string;
  accountId: string;
  accountName: string;
  counterparty: string;
  description: string;
  amount: number;
  runningCapitalInvested: number;
  runningReturned: number;
  runningRoiPercent: number;
}

export interface OwnerMonthlyProfitHistoryRow {
  period: string;
  status: "CLOSED" | "OPEN";
  closedAt: string | null;
  closedBy: string | null;
  notes: string | null;
  netSales: number;
  netProfit: number;
  ownerSharePercent: number;
  reserveSharePercent: number;
  investorSharePercent: number;
  ownerShareAmount: number;
  ownerPriveTotal: number;
  ownerRemainingEntitlement: number;
  reserveShareAmount: number;
  savingsDepositTotal: number;
  investorShareAmount: number;
  investorPaidTotal: number;
  investorRemainingEntitlement: number;
  capexExpense: number;
  capitalInjectedTotal: number;
}

export interface OwnerEquityHistoryResult {
  monthlyRows: OwnerMonthlyProfitHistoryRow[];
  ledgerRows: OwnerEquityLedgerRow[];
  roiSummary: OwnerRoiPaybackSummary;
  totalNetProfit: number;
  totalOwnerShare: number;
  totalOwnerPrive: number;
  totalOwnerRemaining: number;
  totalReserveShare: number;
  totalInvestorShare: number;
  totalInvestorPaid: number;
  totalCapex: number;
  hasInvestorActivity: boolean;
}

function parseClosedPeriodSnapshotSafe(
  rec?: ClosedPeriod | null
): ClosedPeriodSnapshot | null {
  if (!rec) return null;
  if (rec.snapshot && typeof rec.snapshot === "object") {
    return rec.snapshot;
  }
  if (typeof rec.snapshotJson === "string" && rec.snapshotJson.trim()) {
    try {
      const parsed = JSON.parse(rec.snapshotJson);
      if (parsed && typeof parsed === "object") {
        return parsed as ClosedPeriodSnapshot;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function extractPeriodKeySafe(rawDate?: string | null): string | null {
  const dayKey = toLocalDateKey(rawDate);
  if (dayKey && /^\d{4}-\d{2}/.test(dayKey)) {
    return dayKey.slice(0, 7);
  }
  return extractValidPeriod(rawDate);
}

/**
 * Menyusun laporan riwayat bulanan pembagian laba bersih (Owner, Tabungan Kedai, Investor)
 * beserta buku kronologis mutasi Prive & Setoran Modal Owner dengan progres balik modal (ROI).
 */
export function computeOwnerEquityHistory(params: {
  currentPeriod?: string;
  initialCapital?: number;
  ownerPercent?: number;
  reservePercent?: number;
  investorPercent?: number;
  closedPeriods?: ClosedPeriod[];
  cashTransactions: CashTransaction[];
  cashAccounts: CashAccount[];
  expenseCategories?: ExpenseCategory[];
  salesTransactions?: SalesTransaction[];
  dailySalesRecaps?: DailySalesRecap[];
  payrollRecords?: PayrollRecord[];
  recipes?: Recipe[];
  ingredients?: Ingredient[];
  products?: Product[];
  stockOpnames?: StockOpname[];
  stockOpnameItems?: StockOpnameItem[];
  purchaseOrders?: PurchaseOrder[];
}): OwnerEquityHistoryResult {
  const {
    currentPeriod,
    initialCapital = 0,
    ownerPercent,
    reservePercent,
    investorPercent,
    closedPeriods = [],
    cashTransactions = [],
    cashAccounts = [],
    expenseCategories = [],
    salesTransactions = [],
    dailySalesRecaps = [],
    payrollRecords = [],
    recipes = [],
    ingredients = [],
    products = [],
    stockOpnames = [],
    stockOpnameItems = [],
    purchaseOrders = [],
  } = params;

  const pctCfg = normalizeProfitSharePercentages({
    ownerPercent,
    reservePercent,
    investorPercent,
  });

  const periodSet = new Set<string>();
  const validCurPeriod = extractValidPeriod(currentPeriod);
  if (validCurPeriod) periodSet.add(validCurPeriod);

  for (const cp of closedPeriods) {
    const p = extractValidPeriod(cp.period);
    if (p) periodSet.add(p);
  }
  for (const t of cashTransactions) {
    const p = extractPeriodKeySafe(t.date);
    if (p) periodSet.add(p);
  }
  for (const s of salesTransactions) {
    const p = extractPeriodKeySafe(s.date);
    if (p) periodSet.add(p);
  }
  for (const r of dailySalesRecaps) {
    const p = extractPeriodKeySafe(r.date);
    if (p) periodSet.add(p);
  }
  for (const pr of payrollRecords) {
    const p = extractValidPeriod(pr.period);
    if (p) periodSet.add(p);
  }

  const sortedPeriods = Array.from(periodSet).sort((a, b) => b.localeCompare(a));
  const closedByPeriod = new Map<string, ClosedPeriod>();
  for (const cp of closedPeriods) {
    const p = extractValidPeriod(cp.period);
    if (p) closedByPeriod.set(p, cp);
  }

  const monthlyRows: OwnerMonthlyProfitHistoryRow[] = sortedPeriods.map((period) => {
    const periodCashTxs = cashTransactions.filter((t) => matchesPeriodDate(t.date, period));
    const capitalInjectedTotal = Math.round(
      periodCashTxs
        .filter((t) => isOwnerCapitalInjectionCashTransaction(t))
        .reduce((sum, t) => sum + (Number(t.amount) || 0), 0)
    );
    const investorPaidLive = Math.round(
      periodCashTxs
        .filter((t) => isInvestorDistributionCashTransaction(t))
        .reduce((sum, t) => sum + (Number(t.amount) || 0), 0)
    );

    const closedRec = closedByPeriod.get(period);
    const snapshot = parseClosedPeriodSnapshotSafe(closedRec);

    if (closedRec && snapshot) {
      const ownerPct = Math.round(Number(snapshot.ownerSharePercent ?? pctCfg.ownerPercent) || 0);
      const reservePct = Math.round(Number(snapshot.reserveSharePercent ?? pctCfg.reservePercent) || 0);
      const investorPct = Math.round(Number(snapshot.investorSharePercent ?? pctCfg.investorPercent) || 0);
      const investorShareAmt = Math.round(Number(snapshot.investorShareAmount || 0));
      return {
        period,
        status: "CLOSED",
        closedAt: closedRec.closedAt || null,
        closedBy: closedRec.closedBy || null,
        notes: closedRec.notes || null,
        netSales: Math.round(Number(snapshot.netSales || 0)),
        netProfit: Math.round(Number(snapshot.netProfit || 0)),
        ownerSharePercent: ownerPct,
        reserveSharePercent: reservePct,
        investorSharePercent: investorPct,
        ownerShareAmount: Math.round(Number(snapshot.ownerShareAmount || 0)),
        ownerPriveTotal: Math.round(Number(snapshot.ownerPriveTotal || 0)),
        ownerRemainingEntitlement: Math.round(Number(snapshot.ownerRemainingEntitlement || 0)),
        reserveShareAmount: Math.round(Number(snapshot.reserveShareAmount || 0)),
        savingsDepositTotal: Math.round(Number(snapshot.savingsDepositTotal || 0)),
        investorShareAmount: investorShareAmt,
        investorPaidTotal: investorPaidLive,
        investorRemainingEntitlement: investorShareAmt - investorPaidLive,
        capexExpense: Math.round(Number(snapshot.capexExpense || 0)),
        capitalInjectedTotal,
      };
    }

    const summary = computePeriodFinancialSummary({
      period,
      salesTransactions,
      dailySalesRecaps,
      cashTransactions,
      expenseCategories,
      payrollRecords,
      recipes,
      ingredients,
      products,
      stockOpnames,
      stockOpnameItems,
      purchaseOrders,
      cashAccounts,
    });

    const alloc = computeOwnerProfitAllocation({
      netProfit: summary.netProfit,
      cashTransactions: periodCashTxs,
      cashAccounts,
      expenseCategories,
      ownerPercent: pctCfg.ownerPercent,
      reservePercent: pctCfg.reservePercent,
      investorPercent: pctCfg.investorPercent,
    });

    return {
      period,
      status: closedRec ? "CLOSED" : "OPEN",
      closedAt: closedRec?.closedAt || null,
      closedBy: closedRec?.closedBy || null,
      notes: closedRec?.notes || null,
      netSales: Math.round(summary.netSales || summary.recognizedRevenue || 0),
      netProfit: alloc.netProfit,
      ownerSharePercent: alloc.ownerSharePercent,
      reserveSharePercent: alloc.reserveSharePercent,
      investorSharePercent: alloc.investorSharePercent,
      ownerShareAmount: alloc.ownerShareAmount,
      ownerPriveTotal: alloc.ownerPriveTotal,
      ownerRemainingEntitlement: alloc.ownerRemainingEntitlement,
      reserveShareAmount: alloc.reserveShareAmount,
      savingsDepositTotal: alloc.netSavingsAllocation,
      investorShareAmount: alloc.investorShareAmount,
      investorPaidTotal: alloc.investorPaidTotal,
      investorRemainingEntitlement: alloc.investorRemainingEntitlement,
      capexExpense: alloc.capexExpense,
      capitalInjectedTotal,
    };
  });

  // Ledger kronologis Prive, Setoran Modal & Bagi Hasil Investor
  const accountNameMap = new Map<string, string>();
  for (const acc of cashAccounts) {
    accountNameMap.set(acc.id, acc.name);
  }

  const equityTxs = cashTransactions
    .filter(
      (t) =>
        isOwnerPriveCashTransaction(t) ||
        isOwnerCapitalInjectionCashTransaction(t) ||
        isInvestorDistributionCashTransaction(t)
    )
    .slice()
    .sort((a, b) => {
      const ta = new Date(a.date).getTime();
      const tb = new Date(b.date).getTime();
      const safeA = Number.isNaN(ta) ? 0 : ta;
      const safeB = Number.isNaN(tb) ? 0 : tb;
      if (safeA !== safeB) return safeA - safeB;
      return String(a.id).localeCompare(String(b.id));
    });

  let runningCapitalInvested = Math.max(0, Math.round(Number(initialCapital) || 0));
  let runningReturned = 0;

  const chronoLedger: OwnerEquityLedgerRow[] = equityTxs.map((t) => {
    const amt = Math.max(0, Math.round(Number(t.amount) || 0));
    const isCapitalIn = isOwnerCapitalInjectionCashTransaction(t);
    const isInvestor = !isCapitalIn && isInvestorDistributionCashTransaction(t);
    const type: OwnerEquityLedgerType = isCapitalIn
      ? "CAPITAL_IN"
      : isInvestor
        ? "INVESTOR"
        : "PRIVE";
    const typeLabel =
      type === "CAPITAL_IN"
        ? "Setoran Modal"
        : type === "INVESTOR"
          ? "Bagi Hasil Investor"
          : "Prive Owner";

    if (type === "CAPITAL_IN") {
      runningCapitalInvested += amt;
    } else {
      runningReturned += amt;
    }

    const runningRoiPercent =
      runningCapitalInvested > 0
        ? Math.round((runningReturned / runningCapitalInvested) * 1000) / 10
        : 0;

    return {
      id: t.id,
      date: t.date,
      period: extractPeriodKeySafe(t.date) || "-",
      type,
      typeLabel,
      accountId: t.accountId,
      accountName: accountNameMap.get(t.accountId) || t.accountId || "-",
      counterparty: t.vendorName || (type === "INVESTOR" ? "Investor" : "Owner"),
      description: t.description || typeLabel,
      amount: amt,
      runningCapitalInvested,
      runningReturned,
      runningRoiPercent,
    };
  });

  const ledgerRows = chronoLedger.slice().reverse();
  const roiSummary = computeOwnerRoiPayback({
    initialCapital,
    cashTransactions,
  });

  const totalNetProfit = monthlyRows.reduce((s, r) => s + r.netProfit, 0);
  const totalOwnerShare = monthlyRows.reduce((s, r) => s + r.ownerShareAmount, 0);
  const totalOwnerPrive = monthlyRows.reduce((s, r) => s + r.ownerPriveTotal, 0);
  const totalOwnerRemaining = totalOwnerShare - totalOwnerPrive;
  const totalReserveShare = monthlyRows.reduce((s, r) => s + r.reserveShareAmount, 0);
  const totalInvestorShare = monthlyRows.reduce((s, r) => s + r.investorShareAmount, 0);
  const totalInvestorPaid = monthlyRows.reduce((s, r) => s + r.investorPaidTotal, 0);
  const totalCapex = monthlyRows.reduce((s, r) => s + r.capexExpense, 0);
  const hasInvestorActivity =
    pctCfg.investorPercent > 0 ||
    totalInvestorShare > 0 ||
    totalInvestorPaid > 0 ||
    ledgerRows.some((r) => r.type === "INVESTOR");

  return {
    monthlyRows,
    ledgerRows,
    roiSummary,
    totalNetProfit,
    totalOwnerShare,
    totalOwnerPrive,
    totalOwnerRemaining,
    totalReserveShare,
    totalInvestorShare,
    totalInvestorPaid,
    totalCapex,
    hasInvestorActivity,
  };
}

export interface RevenueCategoryBreakdownRow {
  categoryId: string;
  name: string;
  isSales: boolean;
  amount: number;
  txCount: number;
  sharePercent: number;
}

export interface RevenueCategoryBreakdownResult {
  breakdownSource: "PRODUCT_DIVISION" | "CASH_CATEGORY";
  rows: RevenueCategoryBreakdownRow[];
  totalSalesCashIn: number;
  totalOtherCashIn: number;
  totalRevenueCashIn: number;
}

/** Mendeteksi kas masuk penjualan gabungan otomatis dari Rekap Harian, POS, atau batch impor (bukan khusus satu divisi). */
export function isCombinedAutoSalesCashTx(
  t: Pick<CashTransaction, "category" | "categoryId" | "description" | "referenceId">
): boolean {
  const ref = String(t.referenceId || "").trim().toLowerCase();
  if (ref.startsWith("recap-") || ref.startsWith("sales-log-") || ref.startsWith("pos-")) {
    return true;
  }
  const catLower = String(t.category || "").trim().toLowerCase();
  if (catLower === "penjualan menu & kasir" || catLower === "penjualan toko") {
    return true;
  }
  const desc = String(t.description || "").trim().toLowerCase();
  return (
    desc.startsWith("omzet penjualan") ||
    desc.startsWith("omzet non-tunai") ||
    desc.startsWith("sinkronisasi omzet") ||
    desc.startsWith("pemasukan penjualan")
  );
}

/** Mengelompokkan pendapatan per divisi produk (bila data POS/Impor tersedia) atau per sub-kategori Pendapatan & Rekap gabungan. */
export function computeRevenueCategoryBreakdown(params: {
  cashTransactions: CashTransaction[];
  expenseCategories?: ExpenseCategory[];
  salesTransactions?: SalesTransaction[];
  products?: Product[];
  recognizedSalesTotal?: number;
  period: string;
  startDate?: string;
  endDate?: string;
}): RevenueCategoryBreakdownResult {
  const {
    cashTransactions = [],
    expenseCategories = [],
    salesTransactions = [],
    products = [],
    recognizedSalesTotal,
    period,
    startDate,
    endDate,
  } = params;

  const hasDateRange = Boolean(startDate && endDate);
  const effectiveStart = hasDateRange
    ? startDate! <= endDate!
      ? startDate!
      : endDate!
    : "";
  const effectiveEnd = hasDateRange
    ? startDate! <= endDate!
      ? endDate!
      : startDate!
    : "";

  const matchesRange = (rawDate: string | undefined | null) => {
    if (hasDateRange) {
      const day = toLocalDateKey(rawDate);
      return Boolean(day && day >= effectiveStart && day <= effectiveEnd);
    }
    return matchesPeriodDate(rawDate, period);
  };

  // Hitung pendapatan non-penjualan & penjualan manual dari kas operasional
  const otherIncomeTxs: CashTransaction[] = [];
  for (const t of cashTransactions) {
    if (String(t.type || "").toUpperCase() !== "CASH_IN") continue;
    if (!matchesRange(t.date)) continue;
    if (isNonOperationalCashTransaction(t)) continue;
    if (!isSalesCashTransaction(t, expenseCategories)) {
      otherIncomeTxs.push(t);
    }
  }

  // Cek apakah periode memiliki transaksi produk terinci (POS / Impor Excel)
  const periodProductSales = (salesTransactions || []).filter(
    (s) => matchesRange(s.date) && getSaleTransactionAmount(s) > 0
  );

  if (periodProductSales.length > 0) {
    const productDivLookup = new Map<string, "BAR" | "KITCHEN" | "BAKER">();
    for (const p of products || []) {
      const div = p.division;
      if (div !== "BAR" && div !== "KITCHEN" && div !== "BAKER") continue;
      const baseName = String(p.name || "").trim().toLowerCase();
      if (baseName && !productDivLookup.has(baseName)) {
        productDivLookup.set(baseName, div);
      }
      for (const v of p.variants || []) {
        const vName = String(v.name || "").trim().toLowerCase();
        if (baseName && vName) {
          productDivLookup.set(`${baseName} (${vName})`, div);
          productDivLookup.set(`${baseName} - ${vName}`, div);
        }
      }
    }

    const resolveSaleDivision = (menuName?: string | null): "BAR" | "KITCHEN" | "BAKER" | "UNMAPPED" => {
      const clean = String(menuName || "").trim().toLowerCase();
      if (!clean) return "UNMAPPED";
      const direct = productDivLookup.get(clean);
      if (direct) return direct;
      const strippedParen = clean.replace(/\s*\([^)]*\)\s*$/, "").trim();
      if (strippedParen && productDivLookup.has(strippedParen)) {
        return productDivLookup.get(strippedParen)!;
      }
      const strippedDash = clean.replace(/\s*-\s*[^-]+$/, "").trim();
      if (strippedDash && productDivLookup.has(strippedDash)) {
        return productDivLookup.get(strippedDash)!;
      }
      for (const [pName, div] of productDivLookup.entries()) {
        if (clean.startsWith(`${pName} (`) || clean.startsWith(`${pName} - `)) {
          return div;
        }
      }
      return "UNMAPPED";
    };

    const divTotals: Record<"BAR" | "KITCHEN" | "BAKER" | "UNMAPPED", { amt: number; count: number }> = {
      BAR: { amt: 0, count: 0 },
      KITCHEN: { amt: 0, count: 0 },
      BAKER: { amt: 0, count: 0 },
      UNMAPPED: { amt: 0, count: 0 },
    };

    for (const s of periodProductSales) {
      const amt = Math.round(getSaleTransactionAmount(s));
      if (amt <= 0) continue;
      const div = resolveSaleDivision(s.menuName);
      divTotals[div].amt += amt;
      divTotals[div].count += 1;
    }

    const totalProductSales =
      divTotals.BAR.amt + divTotals.KITCHEN.amt + divTotals.BAKER.amt + divTotals.UNMAPPED.amt;

    const rawRows: Omit<RevenueCategoryBreakdownRow, "sharePercent">[] = [
      { categoryId: "div-bar", name: "Divisi BAR (Minuman)", isSales: true, amount: divTotals.BAR.amt, txCount: divTotals.BAR.count },
      { categoryId: "div-kitchen", name: "Divisi Kitchen (Makanan)", isSales: true, amount: divTotals.KITCHEN.amt, txCount: divTotals.KITCHEN.count },
      { categoryId: "div-baker", name: "Divisi Bakery & Pastry", isSales: true, amount: divTotals.BAKER.amt, txCount: divTotals.BAKER.count },
    ];
    if (divTotals.UNMAPPED.amt > 0) {
      rawRows.push({
        categoryId: "div-unmapped",
        name: "Menu Belum Terpetakan di Katalog",
        isSales: true,
        amount: divTotals.UNMAPPED.amt,
        txCount: divTotals.UNMAPPED.count,
      });
    }

    const cleanRecognized = Math.max(0, Math.round(Number(recognizedSalesTotal) || 0));
    const salesGap = cleanRecognized > totalProductSales ? cleanRecognized - totalProductSales : 0;
    if (salesGap > 0) {
      rawRows.push({
        categoryId: "combined-sales-gap",
        name: "Penjualan Gabungan (Rekap Belum Terinci per Menu)",
        isSales: true,
        amount: salesGap,
        txCount: 0,
      });
    }

    let totalOtherCashIn = 0;
    const otherAmt = Math.round(
      otherIncomeTxs.reduce((sum, t) => sum + Math.max(0, Number(t.amount) || 0), 0)
    );
    if (otherAmt > 0) {
      totalOtherCashIn = otherAmt;
      rawRows.push({
        categoryId: "cat-pendapatan-lain",
        name: "Pendapatan Lain (Buku Kas)",
        isSales: false,
        amount: otherAmt,
        txCount: otherIncomeTxs.length,
      });
    }

    const totalSalesCashIn = totalProductSales + salesGap;
    const totalRevenueCashIn = totalSalesCashIn + totalOtherCashIn;
    return {
      breakdownSource: "PRODUCT_DIVISION",
      rows: rawRows.map((r) => ({
        ...r,
        sharePercent:
          totalRevenueCashIn > 0
            ? Math.round((r.amount / totalRevenueCashIn) * 1000) / 10
            : 0,
      })),
      totalSalesCashIn,
      totalOtherCashIn,
      totalRevenueCashIn,
    };
  }

  // Mode 2: Tidak ada item produk di periode — rincikan berdasarkan Buku Kas & Rekap Gabungan
  const incomeSubCategories = (expenseCategories || [])
    .filter((c) => c.type === "PENDAPATAN" && c.parentId !== null && c.isActive !== false)
    .sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0) || a.name.localeCompare(b.name));

  const byId = new Map<string, ExpenseCategory>();
  const byNameLower = new Map<string, ExpenseCategory>();
  for (const cat of expenseCategories || []) {
    if (cat.id) byId.set(cat.id, cat);
    if (cat.name && cat.type === "PENDAPATAN") {
      byNameLower.set(cat.name.trim().toLowerCase(), cat);
    }
  }

  const buckets = new Map<
    string,
    { categoryId: string; name: string; isSales: boolean; amount: number; txCount: number; order: number }
  >();

  incomeSubCategories.forEach((cat, idx) => {
    const isOther = cat.id === "cat-pendapatan-lain" || cat.name.toLowerCase().includes("pendapatan lain");
    buckets.set(cat.id, {
      categoryId: cat.id,
      name: cat.name,
      isSales: !isOther,
      amount: 0,
      txCount: 0,
      order: idx,
    });
  });

  const ensureBucket = (
    key: string,
    name: string,
    isSales: boolean,
    fallbackOrder: number
  ) => {
    let b = buckets.get(key);
    if (!b) {
      b = { categoryId: key, name, isSales, amount: 0, txCount: 0, order: fallbackOrder };
      buckets.set(key, b);
    }
    return b;
  };

  let totalSalesCashIn = 0;
  let totalOtherCashIn = 0;

  for (const t of cashTransactions) {
    if (String(t.type || "").toUpperCase() !== "CASH_IN") continue;
    if (!matchesRange(t.date)) continue;
    if (isNonOperationalCashTransaction(t)) continue;

    const amt = Math.max(0, Math.round(Number(t.amount) || 0));
    if (amt <= 0) continue;

    if (isCombinedAutoSalesCashTx(t)) {
      const bucket = ensureBucket(
        "combined-sales",
        "Penjualan Toko Gabungan (Rekap / Kasir)",
        true,
        -1
      );
      bucket.amount += amt;
      bucket.txCount += 1;
      totalSalesCashIn += amt;
      continue;
    }

    const directCat = t.categoryId ? byId.get(t.categoryId) : undefined;
    const matchedCat =
      (directCat && directCat.type === "PENDAPATAN" && directCat.parentId !== null
        ? directCat
        : undefined) ||
      byNameLower.get(String(t.category || "").trim().toLowerCase());

    const txIsSales = isSalesCashTransaction(t, expenseCategories);

    let targetKey: string;
    let targetName: string;
    let isSalesBucket = txIsSales;
    let fallbackOrder = 900;

    if (matchedCat && matchedCat.parentId !== null) {
      targetKey = matchedCat.id;
      targetName = matchedCat.name;
      isSalesBucket =
        txIsSales ||
        matchedCat.id !== "cat-pendapatan-lain";
    } else if (txIsSales) {
      const primarySales = byId.get("cat-penjualan");
      targetKey = primarySales ? primarySales.id : "unmapped-sales";
      targetName = primarySales ? primarySales.name : "Penjualan Toko / Kasir";
      isSalesBucket = true;
      fallbackOrder = 500;
    } else {
      const otherInc = byId.get("cat-pendapatan-lain");
      targetKey = otherInc ? otherInc.id : "unmapped-other-income";
      targetName = otherInc ? otherInc.name : "Pendapatan Lain";
      isSalesBucket = false;
      fallbackOrder = 950;
    }

    const bucket = ensureBucket(targetKey, targetName, isSalesBucket, fallbackOrder);
    bucket.amount += amt;
    bucket.txCount += 1;

    if (isSalesBucket) {
      totalSalesCashIn += amt;
    } else {
      totalOtherCashIn += amt;
    }
  }

  const totalRevenueCashIn = totalSalesCashIn + totalOtherCashIn;
  const rows: RevenueCategoryBreakdownRow[] = Array.from(buckets.values())
    .sort((a, b) => a.order - b.order)
    .map((b) => ({
      categoryId: b.categoryId,
      name: b.name,
      isSales: b.isSales,
      amount: b.amount,
      txCount: b.txCount,
      sharePercent:
        totalRevenueCashIn > 0
          ? Math.round((b.amount / totalRevenueCashIn) * 1000) / 10
          : 0,
    }));

  return {
    breakdownSource: "CASH_CATEGORY",
    rows,
    totalSalesCashIn,
    totalOtherCashIn,
    totalRevenueCashIn,
  };
}

// ─── JADWAL TUTUP BUKU & CUT-OFF PAYROLL ────────────────────────────────────

export interface BookClosingConfig {
  bookClosingDueDay: number; // 1..28 (default 5)
  payrollCutoffDay: number; // 0 = Akhir Bulan (tgl 28-31), atau 1..28
  enableClosingReminder: boolean; // default true
}

export type BookClosingReminderStatus =
  | "DISABLED"
  | "CLOSED"
  | "UPCOMING"
  | "DUE_TODAY"
  | "OVERDUE";

export interface BookClosingReminderState {
  status: BookClosingReminderStatus;
  shouldShowBanner: boolean;
  currentPeriod: string;
  previousPeriod: string;
  currentDay: number;
  dueDay: number;
  daysRemaining: number;
  daysOverdue: number;
}

export function normalizeBookClosingConfig(raw?: {
  bookClosingDueDay?: unknown;
  payrollCutoffDay?: unknown;
  enableClosingReminder?: unknown;
} | null): BookClosingConfig {
  const rawDue = raw?.bookClosingDueDay;
  const parsedDue = Number(rawDue);
  const bookClosingDueDay =
    rawDue === undefined || rawDue === null || rawDue === "" || !Number.isFinite(parsedDue)
      ? 5
      : Math.min(28, Math.max(1, Math.round(parsedDue)));

  const rawCutoff = raw?.payrollCutoffDay;
  let payrollCutoffDay = 0;
  if (rawCutoff !== undefined && rawCutoff !== null && rawCutoff !== "") {
    const parsedCutoff = Math.round(Number(rawCutoff));
    if (Number.isFinite(parsedCutoff) && parsedCutoff >= 1 && parsedCutoff <= 28) {
      payrollCutoffDay = parsedCutoff;
    }
  }

  const enableClosingReminder = raw?.enableClosingReminder !== false;

  return {
    bookClosingDueDay,
    payrollCutoffDay,
    enableClosingReminder,
  };
}

export function formatPayrollCutoffLabel(payrollCutoffDay?: number): string {
  const normalized = normalizeBookClosingConfig({ payrollCutoffDay }).payrollCutoffDay;
  if (normalized === 0) return "Akhir Bulan (Tgl 28–31)";
  return `Tgl ${normalized} setiap bulan`;
}

export function evaluateBookClosingReminder(params: {
  todayYmd: string;
  closedPeriods: Array<{ period?: string | null }>;
  bookClosingDueDay?: number;
  enableClosingReminder?: boolean;
}): BookClosingReminderState {
  const cfg = normalizeBookClosingConfig({
    bookClosingDueDay: params.bookClosingDueDay,
    enableClosingReminder: params.enableClosingReminder,
  });

  const cleanToday = String(params.todayYmd || "").trim();
  const currentPeriod = /^\d{4}-\d{2}/.test(cleanToday)
    ? cleanToday.slice(0, 7)
    : getLocalPeriodString();
  const rawDay = /^\d{4}-\d{2}-\d{2}/.test(cleanToday)
    ? Number(cleanToday.slice(8, 10))
    : Number(getLocalDateString().slice(8, 10));
  const currentDay = Math.min(31, Math.max(1, Number.isFinite(rawDay) ? Math.round(rawDay) : 1));
  const previousPeriod = getPreviousPeriodString(currentPeriod);
  const dueDay = cfg.bookClosingDueDay;

  if (!cfg.enableClosingReminder) {
    return {
      status: "DISABLED",
      shouldShowBanner: false,
      currentPeriod,
      previousPeriod,
      currentDay,
      dueDay,
      daysRemaining: Math.max(0, dueDay - currentDay),
      daysOverdue: 0,
    };
  }

  const isPreviousClosed = (params.closedPeriods || []).some(
    (cp) => String(cp?.period || "").trim() === previousPeriod
  );
  if (isPreviousClosed) {
    return {
      status: "CLOSED",
      shouldShowBanner: false,
      currentPeriod,
      previousPeriod,
      currentDay,
      dueDay,
      daysRemaining: 0,
      daysOverdue: 0,
    };
  }

  if (currentDay < dueDay) {
    return {
      status: "UPCOMING",
      shouldShowBanner: true,
      currentPeriod,
      previousPeriod,
      currentDay,
      dueDay,
      daysRemaining: dueDay - currentDay,
      daysOverdue: 0,
    };
  }

  if (currentDay === dueDay) {
    return {
      status: "DUE_TODAY",
      shouldShowBanner: true,
      currentPeriod,
      previousPeriod,
      currentDay,
      dueDay,
      daysRemaining: 0,
      daysOverdue: 0,
    };
  }

  return {
    status: "OVERDUE",
    shouldShowBanner: true,
    currentPeriod,
    previousPeriod,
    currentDay,
    dueDay,
    daysRemaining: dueDay - currentDay,
    daysOverdue: currentDay - dueDay,
  };
}

// ─── ATURAN & KALKULASI HARGA OJOL (GOFOOD / GRABFOOD / SHOPEEFOOD) ──────────

export interface OjolPricingConfig {
  ojolCommissionPercent: number; // 0..50 (default 20)
  ojolExtraFeeAmount: number; // Rp integer >= 0 (default 1000)
  ojolPriceRounding: 100 | 500 | 1000; // default 500
}

export interface OjolNetMarginMetrics {
  ojolPrice: number;
  commissionAmount: number;
  extraFeeAmount: number;
  netPayout: number;
  netProfit: number;
  netMarginPercent: number;
  effectiveFoodCostPercent: number;
  isLoss: boolean;
}

export function normalizeOjolPricingConfig(raw?: {
  ojolCommissionPercent?: unknown;
  ojolExtraFeeAmount?: unknown;
  ojolPriceRounding?: unknown;
} | null): OjolPricingConfig {
  const rawComm = raw?.ojolCommissionPercent;
  const parsedComm = Number(rawComm);
  const ojolCommissionPercent =
    rawComm === undefined || rawComm === null || rawComm === "" || !Number.isFinite(parsedComm)
      ? 20
      : Math.min(50, Math.max(0, Math.round(parsedComm * 10) / 10));

  const rawExtra = raw?.ojolExtraFeeAmount;
  const parsedExtra = Number(rawExtra);
  const ojolExtraFeeAmount =
    rawExtra === undefined || rawExtra === null || rawExtra === "" || !Number.isFinite(parsedExtra)
      ? 1000
      : Math.max(0, Math.round(parsedExtra));

  const parsedRound = Math.round(Number(raw?.ojolPriceRounding));
  const ojolPriceRounding: 100 | 500 | 1000 =
    parsedRound === 100 || parsedRound === 500 || parsedRound === 1000
      ? parsedRound
      : 500;

  return {
    ojolCommissionPercent,
    ojolExtraFeeAmount,
    ojolPriceRounding,
  };
}

export function calculateRecommendedOjolPrice(params: {
  dineInPrice: number;
  commissionPercent?: number;
  extraFeeAmount?: number;
  roundingStep?: number;
}): number {
  const base = Math.max(0, Math.round(Number(params.dineInPrice) || 0));
  if (base <= 0) return 0;

  const comm = Math.min(50, Math.max(0, Number(params.commissionPercent) || 0));
  const extra = Math.max(0, Math.round(Number(params.extraFeeAmount) || 0));
  const stepNum = Math.round(Number(params.roundingStep));
  const step = stepNum === 100 || stepNum === 500 || stepNum === 1000 ? stepNum : 500;

  if (comm === 0 && extra === 0) return base;
  const raw = (base + extra) / (1 - comm / 100);
  return Math.ceil(raw / step) * step;
}

export function resolveVariantOjolPrice(
  variant: {
    price?: number;
    onlinePrice?: number;
    onlinePriceMode?: "AUTO" | "MANUAL";
  },
  config: OjolPricingConfig
): number {
  const manualPrice = Math.round(Number(variant.onlinePrice) || 0);
  if (variant.onlinePriceMode === "MANUAL" && manualPrice > 0) {
    return manualPrice;
  }
  return calculateRecommendedOjolPrice({
    dineInPrice: Number(variant.price) || 0,
    commissionPercent: config.ojolCommissionPercent,
    extraFeeAmount: config.ojolExtraFeeAmount,
    roundingStep: config.ojolPriceRounding,
  });
}

export function computeOjolNetMarginMetrics(params: {
  ojolPrice: number;
  hpp: number;
  commissionPercent: number;
  extraFeeAmount?: number;
}): OjolNetMarginMetrics {
  const ojolPrice = Math.max(0, Math.round(Number(params.ojolPrice) || 0));
  const cleanHpp = Math.max(0, Math.round(Number(params.hpp) || 0));
  const comm = Math.min(50, Math.max(0, Number(params.commissionPercent) || 0));
  const extraFeeAmount = Math.max(0, Math.round(Number(params.extraFeeAmount) || 0));
  const commissionAmount = Math.round(ojolPrice * (comm / 100));
  const netPayout = Math.max(0, ojolPrice - commissionAmount - extraFeeAmount);
  const netProfit = netPayout - cleanHpp;
  const netMarginPercent = netPayout > 0 ? (netProfit / netPayout) * 100 : 0;
  const effectiveFoodCostPercent = netPayout > 0 ? (cleanHpp / netPayout) * 100 : 0;
  return {
    ojolPrice,
    commissionAmount,
    extraFeeAmount,
    netPayout,
    netProfit,
    netMarginPercent,
    effectiveFoodCostPercent,
    isLoss: netProfit < 0,
  };
}

// ─── 12-MONTH PERIOD ARCHIVE & LOCK OVERVIEW ────────────────────────────────

export type PeriodArchiveStatus = "CLOSED" | "OPEN" | "ACTIVE" | "FUTURE";

export interface YearlyPeriodArchiveRow {
  period: string; // YYYY-MM
  monthIndex: number; // 1..12
  monthLabel: string; // Januari..Desember
  status: PeriodArchiveStatus;
  isClosed: boolean;
  hasSnapshot: boolean;
  hasActivity: boolean;
  netSales: number;
  netProfit: number;
  ownerShareAmount: number;
  ownerPriveTotal: number;
  closedBy?: string;
  closedAt?: string;
  notes?: string;
}

const ARCHIVE_MONTH_LABELS_ID = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

function extractYearFromDateLike(raw: string | undefined | null): number | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const ymdMatch = /^(\d{4})[-/]/.exec(trimmed);
  if (ymdMatch) {
    const y = Number(ymdMatch[1]);
    return y >= 2020 && y <= 2100 ? y : null;
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return null;
  const localYmd = getLocalDateString(new Date(parsed));
  const y = Number(localYmd.slice(0, 4));
  return y >= 2020 && y <= 2100 ? y : null;
}

function getLocalYmFromDateLike(raw: string | undefined | null): string {
  if (!raw || typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 7);
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return "";
  return getLocalDateString(new Date(parsed)).slice(0, 7);
}

/**
 * Collects all available 4-digit archive years sorted descending.
 */
export function extractAvailableArchiveYears(params: {
  currentYear: number;
  closedPeriods?: ClosedPeriod[];
  dailySalesRecaps?: DailySalesRecap[];
  salesTransactions?: SalesTransaction[];
  cashTransactions?: CashTransaction[];
}): number[] {
  const years = new Set<number>();
  if (Number.isFinite(params.currentYear) && params.currentYear >= 2020 && params.currentYear <= 2100) {
    years.add(Math.round(params.currentYear));
  }
  for (const cp of params.closedPeriods || []) {
    const y = extractYearFromDateLike(cp.period);
    if (y !== null) years.add(y);
  }
  for (const rec of params.dailySalesRecaps || []) {
    const y = extractYearFromDateLike(rec.date);
    if (y !== null) years.add(y);
  }
  for (const st of params.salesTransactions || []) {
    const y = extractYearFromDateLike(st.date);
    if (y !== null) years.add(y);
  }
  for (const ct of params.cashTransactions || []) {
    const y = extractYearFromDateLike(ct.date);
    if (y !== null) years.add(y);
  }
  return Array.from(years).sort((a, b) => b - a);
}

/**
 * Builds a unified 12-month (Jan..Dec) overview for a given year.
 * Closed periods prioritize frozen snapshot figures; open/active months compute live summaries.
 */
export function buildYearlyPeriodArchiveRows(params: {
  year: number;
  currentPeriod: string;
  closedPeriods: ClosedPeriod[];
  salesTransactions: SalesTransaction[];
  dailySalesRecaps?: DailySalesRecap[];
  cashTransactions: CashTransaction[];
  expenseCategories: ExpenseCategory[];
  recipes?: Recipe[];
  ingredients?: Ingredient[];
  products?: Product[];
  stockOpnames?: StockOpname[];
  stockOpnameItems?: StockOpnameItem[];
  purchaseOrders?: PurchaseOrder[];
  cashAccounts?: CashAccount[];
  settings?: Settings;
}): YearlyPeriodArchiveRow[] {
  const safeYear = Math.round(Number(params.year) || Number(params.currentPeriod.slice(0, 4)) || 2026);
  const closedMap = new Map<string, ClosedPeriod>();
  for (const cp of params.closedPeriods || []) {
    if (cp?.period) closedMap.set(cp.period, cp);
  }

  const cashByYm = new Map<string, CashTransaction[]>();
  const activeYms = new Set<string>();

  for (const tx of params.cashTransactions || []) {
    const ym = getLocalYmFromDateLike(tx.date);
    if (!ym.startsWith(`${safeYear}-`)) continue;
    activeYms.add(ym);
    const list = cashByYm.get(ym);
    if (list) list.push(tx);
    else cashByYm.set(ym, [tx]);
  }
  for (const rec of params.dailySalesRecaps || []) {
    const ym = getLocalYmFromDateLike(rec.date);
    if (ym.startsWith(`${safeYear}-`)) activeYms.add(ym);
  }
  for (const st of params.salesTransactions || []) {
    const ym = getLocalYmFromDateLike(st.date);
    if (ym.startsWith(`${safeYear}-`)) activeYms.add(ym);
  }

  const rows: YearlyPeriodArchiveRow[] = [];

  for (let m = 1; m <= 12; m++) {
    const mm = String(m).padStart(2, "0");
    const ym = `${safeYear}-${mm}`;
    const closedRecord = closedMap.get(ym);

    const status: PeriodArchiveStatus = closedRecord
      ? "CLOSED"
      : ym === params.currentPeriod
      ? "ACTIVE"
      : ym > params.currentPeriod
      ? "FUTURE"
      : "OPEN";

    if (closedRecord?.snapshot) {
      const snap = closedRecord.snapshot;
      rows.push({
        period: ym,
        monthIndex: m,
        monthLabel: ARCHIVE_MONTH_LABELS_ID[m - 1] || mm,
        status,
        isClosed: true,
        hasSnapshot: true,
        hasActivity: true,
        netSales: Math.round(Number(snap.netSales) || 0),
        netProfit: Math.round(Number(snap.netProfit) || 0),
        ownerShareAmount: Math.round(Number(snap.ownerShareAmount) || 0),
        ownerPriveTotal: Math.round(Number(snap.ownerPriveTotal) || 0),
        closedBy: closedRecord.closedBy,
        closedAt: closedRecord.closedAt,
        notes: closedRecord.notes,
      });
      continue;
    }

    const monthHasData = activeYms.has(ym);
    if (status === "FUTURE" && !monthHasData) {
      rows.push({
        period: ym,
        monthIndex: m,
        monthLabel: ARCHIVE_MONTH_LABELS_ID[m - 1] || mm,
        status,
        isClosed: false,
        hasSnapshot: false,
        hasActivity: false,
        netSales: 0,
        netProfit: 0,
        ownerShareAmount: 0,
        ownerPriveTotal: 0,
      });
      continue;
    }

    const summary = computePeriodFinancialSummary({
      period: ym,
      salesTransactions: params.salesTransactions,
      dailySalesRecaps: params.dailySalesRecaps,
      cashTransactions: params.cashTransactions,
      expenseCategories: params.expenseCategories,
      recipes: params.recipes,
      ingredients: params.ingredients,
      products: params.products,
      stockOpnames: params.stockOpnames,
      stockOpnameItems: params.stockOpnameItems,
      purchaseOrders: params.purchaseOrders,
      cashAccounts: params.cashAccounts,
    });

    const allocation = computeOwnerProfitAllocation({
      netProfit: summary.netProfit,
      cashTransactions: cashByYm.get(ym) || [],
      cashAccounts: params.cashAccounts || [],
      expenseCategories: params.expenseCategories,
      ownerPercent: params.settings?.profitShareOwnerPercent,
      reservePercent: params.settings?.profitShareReservePercent,
      investorPercent: params.settings?.profitShareInvestorPercent,
    });

    const hasActivity =
      summary.netSales !== 0 ||
      summary.totalOPEX !== 0 ||
      summary.effectiveCOGS !== 0 ||
      allocation.ownerPriveTotal !== 0;

    rows.push({
      period: ym,
      monthIndex: m,
      monthLabel: ARCHIVE_MONTH_LABELS_ID[m - 1] || mm,
      status,
      isClosed: Boolean(closedRecord),
      hasSnapshot: false,
      hasActivity,
      netSales: Math.round(Number(summary.netSales) || 0),
      netProfit: Math.round(Number(summary.netProfit) || 0),
      ownerShareAmount: Math.round(Number(allocation.ownerShareAmount) || 0),
      ownerPriveTotal: Math.round(Number(allocation.ownerPriveTotal) || 0),
      closedBy: closedRecord?.closedBy,
      closedAt: closedRecord?.closedAt,
      notes: closedRecord?.notes,
    });
  }

  return rows;
}
