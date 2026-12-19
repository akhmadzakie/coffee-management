import { RupiahSign } from './common/RupiahSign';
import React, { useState, useMemo } from "react";
import { useStore } from "../store/StoreContext";
import { formatCurrency } from "../utils/format";
import { getLocalPeriodString } from "../utils/dateUtils";
import { getLocalPeriodFromTimestamp } from "../utils/syncSanitizers";
import {
  computeCashLiquidityBreakdown,
  computePeriodFinancialSummary,
  isNonOperationalCashTransaction,
} from "../utils/financeMetrics";
import { ViewState } from "../types";
import { BookClosingReminderBanner } from "./common/BookClosingReminderBanner";
import {
  Wallet,
  PiggyBank,
  Building2,
  Landmark,
  Smartphone,
  TrendingUp,
  TrendingDown,
    ReceiptText,
  AlertCircle,
  CreditCard,
  FileSpreadsheet,
  Calendar,
  CheckCircle2,
  Clock,
  ArrowUpRight,
  ArrowDownRight,
  PieChart as PieChartIcon,
  Activity,
  ArrowRight,
  Sparkles,
  Send,
  Zap,
  Receipt,
  Upload,
  Lock,
  Unlock,
  Eye,
  Package,
  BarChart3,
} from "lucide-react";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RechartsTooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Legend,
} from "recharts";
import { motion } from "motion/react";
import { CustomMonthPicker } from "./common/CustomMonthPicker";
import { MyPayslipsCard } from "./common/MyPayslipsCard";

interface FinanceDashboardProps {
  onNavigate: (view: ViewState) => void;
}

export const FinanceDashboard: React.FC<FinanceDashboardProps> = ({ onNavigate }) => {
  const {
    currentUser,
    isReadOnly,
    cashAccounts,
    cashTransactions,
    salesTransactions,
    dailySalesRecaps,
    recipes,
    ingredients,
    products,
    expenseCategories,
    purchaseOrders,
    stockOpnames = [],
    stockOpnameItems = [],
    suppliers,
    employees,
    contracts,
    bankReconciliations,
    closedPeriods,
    settings,
  } = useStore();

  const [initialPeriodYear, initialPeriodMonthNum] = getLocalPeriodString()
    .split("-")
    .map(Number);
  const [filterMonth, setFilterMonth] = useState<number>(initialPeriodMonthNum - 1);
  const [filterYear, setFilterYear] = useState<number>(initialPeriodYear);
  const [financeAiInput, setFinanceAiInput] = useState("");

  const selectedPeriodStr =
    filterMonth !== -1
      ? `${filterYear}-${String(filterMonth + 1).padStart(2, "0")}`
      : null;
  const isSelectedPeriodClosed = selectedPeriodStr
    ? closedPeriods.some((p) => p.period === selectedPeriodStr)
    : false;

  const handleOpenCopilot = (
    tab: "quick-input" | "receipt" | "insights",
    prompt?: string
  ) => {
    window.dispatchEvent(
      new CustomEvent("open-ai-assistant", {
        detail: { tab, prompt: prompt || financeAiInput },
      })
    );
    if (prompt || financeAiInput) setFinanceAiInput("");
  };

  const currentYear = initialPeriodYear;
  const yearOptions = Array.from({ length: 5 }, (_, i) => currentYear - i);

  // Helper date filter (zona waktu WITA)
  const isDateInFilter = (dateStr: string) => {
    const period = getLocalPeriodFromTimestamp(dateStr);
    if (!period) return false;
    if (filterMonth === -1) return period.startsWith(`${filterYear}-`);
    return period === `${filterYear}-${String(filterMonth + 1).padStart(2, "0")}`;
  };

  const filteredFinance = useMemo(
    () =>
      cashTransactions.filter(
        (f) => isDateInFilter(f.date) && !isNonOperationalCashTransaction(f)
      ),
    [cashTransactions, filterMonth, filterYear]
  );

  // Hitung Saldo Tiap Akun Kas & Bank (memisahkan Kas Operasional vs Tabungan)
  const liquidityBreakdown = useMemo(
    () => computeCashLiquidityBreakdown(cashAccounts, cashTransactions),
    [cashAccounts, cashTransactions]
  );
  const accountBalances = liquidityBreakdown.accountBalances;
  const operationalBalance = liquidityBreakdown.operationalBalance;
  const savingsBalance = liquidityBreakdown.savingsBalance;
  const totalLiquidity = liquidityBreakdown.totalLiquidity;

  // Ringkasan Terpusat Penjualan, Omzet & Arus Kas Operasional (Bebas Mutasi Internal / Saldo Awal)
  const periodSummary = useMemo(() => {
    if (filterMonth !== -1) {
      const pStr = `${filterYear}-${String(filterMonth + 1).padStart(2, "0")}`;
      return computePeriodFinancialSummary({
        period: pStr,
        salesTransactions,
        dailySalesRecaps,
        cashTransactions,
        expenseCategories,
        recipes,
        ingredients,
        products,
        stockOpnames,
        stockOpnameItems,
        purchaseOrders,
        cashAccounts,
      });
    }
    const yearStr = `${filterYear}-`;
    return computePeriodFinancialSummary({
      period: "ALL",
      salesTransactions: salesTransactions.filter((s) =>
        getLocalPeriodFromTimestamp(s.date).startsWith(yearStr)
      ),
      dailySalesRecaps: dailySalesRecaps.filter((r) =>
        getLocalPeriodFromTimestamp(r.date).startsWith(yearStr)
      ),
      cashTransactions: cashTransactions.filter((c) =>
        getLocalPeriodFromTimestamp(c.date).startsWith(yearStr)
      ),
      expenseCategories,
      recipes,
      ingredients,
      products,
      stockOpnames,
      stockOpnameItems,
      purchaseOrders: purchaseOrders.filter((po) =>
        getLocalPeriodFromTimestamp(po.date).startsWith(yearStr)
      ),
      cashAccounts,
    });
  }, [
    filterMonth,
    filterYear,
    salesTransactions,
    dailySalesRecaps,
    cashTransactions,
    expenseCategories,
    recipes,
    ingredients,
    products,
    stockOpnames,
    stockOpnameItems,
    purchaseOrders,
    cashAccounts,
  ]);

  const totalCashIn = periodSummary.totalOperationalCashIn;
  const totalCashOut = periodSummary.totalOperationalCashOut;

  const isOwner = currentUser?.role === "OWNER" || isReadOnly;

  // Hitung HPP Bahan Baku Riil (Metode Periodik Opname Opsi A atau fallback teoretis/pembelian)
  const totalHpp = periodSummary.effectiveCOGS;

  const netSalesRevenue =
    periodSummary.netSales > 0
      ? periodSummary.netSales
      : periodSummary.recognizedRevenue > 0
      ? periodSummary.recognizedRevenue
      : totalCashIn;
  const netProfit = periodSummary.netProfit;

  // Food Cost & Margin
  const foodCostPercent = netSalesRevenue > 0 ? ((totalHpp / netSalesRevenue) * 100).toFixed(1) : "0.0";
  const grossProfit = periodSummary.grossProfit;
  const grossProfitMargin = netSalesRevenue > 0 ? ((grossProfit / netSalesRevenue) * 100).toFixed(1) : "0.0";

  // Margin Laba Operasional Bersih
  const profitMarginPercent = periodSummary.netMarginPercent.toFixed(1);

  // Data Grafik Omzet & Kas Masuk Operasional vs Arus Keluar
  const getDaysInMonth = (month: number, year: number) => new Date(year, month + 1, 0).getDate();
  const daysInMonth = filterMonth === -1 ? 30 : getDaysInMonth(filterMonth, filterYear);

  const chartData = useMemo(() => {
    if (filterMonth === -1) {
      return Array.from({ length: 12 }, (_, i) => {
        const pStr = `${filterYear}-${String(i + 1).padStart(2, "0")}`;
        const mSum = computePeriodFinancialSummary({
          period: pStr,
          salesTransactions,
          dailySalesRecaps,
          cashTransactions,
          expenseCategories,
          recipes,
          ingredients,
          products,
          stockOpnames,
          stockOpnameItems,
          purchaseOrders,
          cashAccounts,
        });

        return {
          name: new Date(0, i).toLocaleString("id-ID", { month: "short" }),
          masuk: Math.max(mSum.recognizedRevenue, mSum.totalOperationalCashIn),
          keluar: mSum.totalOperationalCashOut,
        };
      });
    } else {
      const byDayMap = new Map<string, (typeof periodSummary.dailyBreakdown)[number]>(
        periodSummary.dailyBreakdown.map((d) => [d.date, d])
      );
      return Array.from({ length: daysInMonth }, (_, i) => {
        const day = i + 1;
        const dayStr = `${filterYear}-${String(filterMonth + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        const dayEntry = byDayMap.get(dayStr);

        const dayIn = dayEntry
          ? Math.max(dayEntry.recognizedRevenue, dayEntry.operationalCashIn)
          : 0;
        const dayOut = dayEntry ? dayEntry.operationalCashOut : 0;

        return {
          name: `${day}`,
          masuk: dayIn,
          keluar: dayOut,
        };
      });
    }
  }, [
    filterMonth,
    filterYear,
    salesTransactions,
    dailySalesRecaps,
    cashTransactions,
    expenseCategories,
    recipes,
    ingredients,
    products,
    stockOpnames,
    stockOpnameItems,
    purchaseOrders,
    cashAccounts,
    periodSummary,
    daysInMonth,
  ]);

  // Donut Chart: Pengeluaran per Kategori
  const expenseByCategory = useMemo(() => {
    const expenses: Record<string, number> = {};
    filteredFinance
      .filter((f) => f.type === "CASH_OUT")
      .forEach((f) => {
        const catName = expenseCategories.find((c) => c.id === f.categoryId)?.name || "Operasional";
        expenses[catName] = (expenses[catName] || 0) + f.amount;
      });

    const sorted = Object.entries(expenses).sort((a, b) => b[1] - a[1]);
    const top = sorted.slice(0, 5).map(([name, value]) => ({ name, value }));
    const others = sorted.slice(5).reduce((sum, [_, val]) => sum + val, 0);
    if (others > 0) {
      top.push({ name: "Lainnya", value: others });
    }
    return top;
  }, [filteredFinance, expenseCategories]);

  const PIE_COLORS = ["#1b2cc0", "#4a5ff0", "#059669", "#d97706", "#7c3aed", "#e11d48"];

  // Kewajiban Pembayaran PO Belum Lunas (Accounts Payable)
  const unpaidPurchaseOrders = useMemo(() => {
    return purchaseOrders.filter((po) => po.status === "UNPAID" || po.status === "PARTIAL");
  }, [purchaseOrders]);

  const totalUnpaidPOAmount = useMemo(() => {
    return unpaidPurchaseOrders.reduce((sum, po) => {
      const remaining = po.totalAmount - (po.amountPaid || 0);
      return sum + (remaining > 0 ? remaining : 0);
    }, 0);
  }, [unpaidPurchaseOrders]);

  // Estimasi Beban Gaji Karyawan Aktif
  const activeContracts = useMemo(() => {
    return contracts.filter((c) => {
      const emp = employees.find((e) => e.id === c.employeeId);
      return emp && emp.status === "AKTIF" && c.status === "ACTIVE";
    });
  }, [contracts, employees]);

  const estimatedMonthlyPayroll = useMemo(() => {
    return activeContracts.reduce((sum, c) => sum + (c.basicSalary || 0), 0);
  }, [activeContracts]);

  // Status Rekonsiliasi Bank Terakhir
  const latestRecon = useMemo(() => {
    if (bankReconciliations.length === 0) return null;
    return [...bankReconciliations].sort((a, b) => b.period.localeCompare(a.period))[0];
  }, [bankReconciliations]);

  const getAccountIcon = (type: string) => {
    switch (type) {
      case "BANK":
        return <Building2 className="w-5 h-5 text-brand-600" />;
      case "SAVINGS":
        return <Landmark className="w-5 h-5 text-purple-600" />;
      case "E_WALLET":
        return <Smartphone className="w-5 h-5 text-emerald-600" />;
      default:
        return <Wallet className="w-5 h-5 text-amber-600" />;
    }
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      {/* ── HEADER & FILTER BAR ─────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white p-4 sm:p-6 rounded-3xl border border-slate-200/90 shadow-2xs">
        <div>
          <div className="flex items-center gap-2 mb-1.5">
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black tracking-wider bg-brand-50 text-brand-700 uppercase border border-brand-200/60">
              Finance Command Center
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
            Dashboard Keuangan & Arus Kas
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            Kelola likuiditas kas, rekonsiliasi bank, beban pengeluaran, dan kewajiban pembayaran kafe.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0 flex-nowrap">
          {selectedPeriodStr && (
            <button
              onClick={() => onNavigate("finance_reports")}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-2xl text-xs font-bold transition shadow-2xs border cursor-pointer whitespace-nowrap shrink-0 ${
                isSelectedPeriodClosed
                  ? "bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100"
                  : "bg-white text-slate-700 border-slate-200/90 hover:bg-slate-50"
              }`}
              title={
                isSelectedPeriodClosed
                  ? `Periode ${selectedPeriodStr} telah Tutup Buku. Klik untuk melihat Laporan Laba Rugi.`
                  : `Periode ${selectedPeriodStr} masih terbuka. Klik untuk mengelola atau menutup buku.`
              }
            >
              {isSelectedPeriodClosed ? (
                <>
                  <Lock className="w-3.5 h-3.5 text-rose-600" />
                  <span>Tutup Buku: Terkunci</span>
                </>
              ) : (
                <>
                  <Unlock className="w-3.5 h-3.5 text-slate-500" />
                  <span>Tutup Buku: Terbuka</span>
                </>
              )}
            </button>
          )}

          <CustomMonthPicker
            month={filterMonth}
            year={filterYear}
            onMonthYearChange={(m, y) => {
              setFilterMonth(m);
              setFilterYear(y);
            }}
            allowAllMonths={true}
          />
        </div>
      </div>

      {/* ─── Pengingat Tutup Buku Bulan Lalu ─────────────────────────────── */}
      <BookClosingReminderBanner
        settings={settings}
        closedPeriods={closedPeriods}
        currentRole={currentUser?.role}
        isReadOnly={isOwner}
        onReviewPreviousPeriod={(prevPeriod) => {
          try {
            window.sessionStorage.setItem("julias_finance_reports_period", prevPeriod);
          } catch {}
          onNavigate("finance_reports");
        }}
      />

      {/* ─── Finance AI Copilot Hub (Bookkeeping & Smart OCR) ─────────────── */}
      <div className="relative overflow-hidden rounded-3xl bg-brand-gradient text-white p-5 sm:p-6 shadow-xl border border-brand-700/60">
        <div className="absolute -top-24 -right-24 w-72 h-72 rounded-full bg-brand-500/20 blur-3xl pointer-events-none" />
        <div className="absolute -bottom-24 -left-24 w-72 h-72 rounded-full bg-brand-500/15 blur-3xl pointer-events-none" />

        <div className="relative z-10 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-white/10 border border-white/20 backdrop-blur-md flex items-center justify-center text-amber-300 shadow-inner">
                <Sparkles className="w-5 h-5 stroke-[2.2]" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base sm:text-lg font-bold tracking-tight text-white flex items-center gap-1.5">
                    <span>Julia AI Copilot</span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white/10 text-brand-200 border border-white/15">
                      Finance & Cash Flow Hub
                    </span>
                  </h3>
                </div>
                <p className="text-xs text-slate-300">
                  Pencatatan kas instan berbasis AI, ekstraksi struk/invoice otomatis (OCR), & audit saldo bank.
                </p>
              </div>
            </div>

            <button
              onClick={() => handleOpenCopilot(isOwner ? "insights" : "quick-input")}
              className="self-start sm:self-auto px-4 py-2 rounded-xl bg-white dark:bg-slate-900 text-brand-900 dark:text-brand-200 hover:bg-slate-100 dark:hover:bg-slate-800 border border-transparent dark:border-brand-300/30 font-bold text-xs flex items-center gap-1.5 transition-all shadow-md cursor-pointer shrink-0"
            >
              <Zap className="w-3.5 h-3.5 text-amber-500 fill-amber-500" />
              <span>Buka Copilot Penuh →</span>
            </button>
          </div>

          {/* Quick Ask / Data Entry Input Box (Hidden for OWNER read-only) */}
          {!isOwner ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (financeAiInput.trim()) {
                  handleOpenCopilot("quick-input", financeAiInput);
                }
              }}
              className="flex items-center gap-2 bg-white/10 backdrop-blur-md border border-white/20 rounded-2xl p-1.5 pl-4 focus-within:bg-white/15 focus-within:border-white/40 transition-all shadow-inner"
            >
              <Sparkles className="w-4 h-4 text-amber-300 shrink-0" />
              <input
                type="text"
                value={financeAiInput}
                onChange={(e) => setFinanceAiInput(e.target.value)}
                placeholder="Ketik catatan pengeluaran cepat (misal: Beli susu 6L 111rb kas laci, es kristal 2 bal 30rb)..."
                className="w-full bg-transparent text-xs sm:text-sm text-white placeholder-slate-300 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!financeAiInput.trim()}
                className="px-4 py-2 rounded-xl bg-brand-500 hover:bg-brand-400 disabled:opacity-40 text-white font-bold text-xs transition-colors shrink-0 flex items-center gap-1 cursor-pointer"
              >
                <span>Proses</span>
                <Send className="w-3 h-3" />
              </button>
            </form>
          ) : (
            <div className="p-3 bg-white/10 backdrop-blur-md rounded-2xl border border-white/15 flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2">
                <Eye className="w-4 h-4 text-amber-300 shrink-0" />
                <span className="text-slate-200">
                  Mode Owner: Memantau likuiditas kas, food cost bahan baku, dan audit margin toko secara berkala.
                </span>
              </div>
              <button
                onClick={() => onNavigate("finance_reports")}
                className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 text-brand-900 dark:text-brand-200 hover:bg-slate-100 dark:hover:bg-slate-800 border border-transparent dark:border-brand-300/30 font-bold text-xs transition-colors shrink-0 flex items-center gap-1 cursor-pointer"
              >
                <span>Buka Laporan P&L →</span>
              </button>
            </div>
          )}

          {/* Finance Action Pills */}
          <div className="flex items-center gap-2 flex-wrap pt-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-300 mr-1">
              {isOwner ? "Navigasi Eksekutif Owner:" : "Aksi Cepat Finance:"}
            </span>
            {!isOwner && (
              <>
                <button
                  onClick={() => handleOpenCopilot("quick-input")}
                  className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs text-white font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Zap className="w-3.5 h-3.5 text-amber-400 fill-amber-400" />
                  <span>⚡ Catat Pengeluaran Cepat</span>
                </button>
                <button
                  onClick={() => handleOpenCopilot("receipt")}
                  className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs text-white font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Receipt className="w-3.5 h-3.5 text-brand-200" />
                  <span>📸 Pindai Nota / Dokumen (OCR)</span>
                </button>
              </>
            )}
            <button
              onClick={() => handleOpenCopilot("insights")}
              className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs text-white font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <TrendingUp className="w-3.5 h-3.5 text-emerald-400" />
              <span>📊 Audit Margin & Laba Toko</span>
            </button>
            <button
              onClick={() => onNavigate("finance_reports")}
              className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs text-white font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-amber-300" />
              <span>📑 Laporan Laba Rugi (P&L)</span>
            </button>
            <button
              onClick={() =>
                handleOpenCopilot("insights")
              }
              className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs text-white font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-sky-200" />
              <span>💡 Konsultasi Penghematan Biaya</span>
            </button>
          </div>
        </div>
      </div>

      {/* ── HERO FINANCIAL KPI CARDS (5 BENTO PILLARS) ───────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5 sm:gap-4">
        {/* 1. Total Likuiditas Kas */}
        <motion.div
          initial={{ opacity: 0, y: 15 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-brand-gradient p-5 rounded-3xl border border-brand-800 text-white shadow-sm flex flex-col justify-between relative overflow-hidden"
        >
          <div className="flex items-center justify-between mb-3 relative z-10">
            <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-brand-200">
              Total Likuiditas Kas
            </span>
            <div className="w-8 h-8 rounded-xl bg-white/10 text-white flex items-center justify-center border border-white/20">
              <RupiahSign className="w-4 h-4" />
            </div>
          </div>
          <div className="relative z-10">
            <p className="text-xl sm:text-2xl font-black font-mono tabular-nums text-white tracking-tight">
              {formatCurrency(totalLiquidity)}
            </p>
            <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[10px]">
              <span className="px-2 py-0.5 rounded-full bg-white/15 border border-white/20 text-white font-semibold tabular-nums">
                Ops: {formatCurrency(operationalBalance)}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-amber-400/20 border border-amber-300/30 text-amber-100 font-semibold tabular-nums">
                Tabungan: {formatCurrency(savingsBalance)}
              </span>
            </div>
          </div>
        </motion.div>

        {/* 2. Total Arus Masuk (In) */}
        <motion.div
          initial={{ opacity: 0, y: 15 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.05 }}
          className="bg-gradient-to-br from-brand-50/60 via-white to-white dark:from-brand-500/15 dark:via-slate-900 dark:to-slate-900 p-5 rounded-3xl border border-brand-200/70 dark:border-brand-500/30 shadow-coffee-sm hover:shadow-coffee transition-all flex flex-col justify-between"
        >
          <div className="flex items-center justify-between mb-3">
            <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Total Arus Masuk (In)
            </span>
            <div className="w-8 h-8 rounded-xl bg-brand-100/80 dark:bg-brand-500/20 border border-brand-200/70 dark:border-brand-500/30 text-brand-600 dark:text-brand-300 flex items-center justify-center">
              <TrendingUp className="w-4 h-4" />
            </div>
          </div>
          <div>
            <p className="text-xl font-bold font-mono tabular-nums tracking-tight text-slate-900 dark:text-slate-100">
              {formatCurrency(totalCashIn)}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
              Omzet bersih: {formatCurrency(netSalesRevenue)}
            </p>
            {periodSummary.pendingNonCashSettlement > 0 && (
              <p className="text-[10px] font-semibold text-amber-700 dark:text-amber-300 mt-0.5 tabular-nums">
                Menunggu cair H+1: {formatCurrency(periodSummary.pendingNonCashSettlement)}
              </p>
            )}
          </div>
        </motion.div>

        {/* 3. HPP Bahan Baku & Food Cost % */}
        <motion.div
          initial={{ opacity: 0, y: 15 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
          className="bg-gradient-to-br from-amber-50/60 via-white to-white dark:from-amber-500/15 dark:via-slate-900 dark:to-slate-900 p-5 rounded-3xl border border-amber-200/70 dark:border-amber-500/30 shadow-coffee-sm hover:shadow-coffee transition-all flex flex-col justify-between"
        >
          <div className="flex items-center justify-between mb-3">
            <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              HPP Bahan Baku (COGS)
            </span>
            <div className="w-8 h-8 rounded-xl bg-amber-100/80 dark:bg-amber-500/20 border border-amber-200/70 dark:border-amber-500/30 text-amber-600 dark:text-amber-300 flex items-center justify-center">
              <Package className="w-4 h-4" />
            </div>
          </div>
          <div>
            <p className="text-xl font-bold font-mono tabular-nums tracking-tight text-slate-900 dark:text-slate-100">
              {formatCurrency(totalHpp)}
            </p>
            <div className="flex flex-wrap items-center gap-1.5 mt-1">
              <span
                className={`text-[10px] font-bold font-mono px-2 py-0.5 rounded-full border ${
                  Number(foodCostPercent) <= 35
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30"
                    : Number(foodCostPercent) <= 40
                    ? "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30"
                    : "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30"
                }`}
              >
                Food Cost: {foodCostPercent}%
              </span>
              <span
                className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                  periodSummary.cogsMethod === "OPNAME_PERIODIC"
                    ? "bg-brand-50 text-brand-700 border-brand-200 dark:bg-brand-500/15 dark:text-brand-300 dark:border-brand-500/30"
                    : "bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700"
                }`}
              >
                {periodSummary.cogsMethod === "OPNAME_PERIODIC"
                  ? "Opname"
                  : periodSummary.cogsMethod === "THEORETICAL_FALLBACK"
                  ? "Estimasi BOM"
                  : "Belanja Kas"}
              </span>
            </div>
          </div>
        </motion.div>

        {/* 4. Total Beban Keluar (Out) */}
        <motion.div
          initial={{ opacity: 0, y: 15 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.15 }}
          className="bg-gradient-to-br from-rose-50/60 via-white to-white dark:from-rose-500/15 dark:via-slate-900 dark:to-slate-900 p-5 rounded-3xl border border-rose-200/70 dark:border-rose-500/30 shadow-coffee-sm hover:shadow-coffee transition-all flex flex-col justify-between"
        >
          <div className="flex items-center justify-between mb-3">
            <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Total Beban Keluar (Out)
            </span>
            <div className="w-8 h-8 rounded-xl bg-rose-100/80 dark:bg-rose-500/20 border border-rose-200/70 dark:border-rose-500/30 text-rose-600 dark:text-rose-300 flex items-center justify-center">
              <TrendingDown className="w-4 h-4" />
            </div>
          </div>
          <div>
            <p className="text-xl font-bold font-mono tabular-nums tracking-tight text-rose-600 dark:text-rose-300">
              {formatCurrency(totalCashOut)}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
              Bahan baku, gaji & operasional
            </p>
            {periodSummary.capexExpense > 0 && (
              <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                CapEx aset dipisah: {formatCurrency(periodSummary.capexExpense)}
              </p>
            )}
          </div>
        </motion.div>

        {/* 5. Laba Bersih & Margin */}
        <motion.div
          initial={{ opacity: 0, y: 15 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.2 }}
          className={`bg-gradient-to-br ${
            netProfit >= 0
              ? "from-emerald-50/60 via-white to-white border-emerald-200/70 dark:from-emerald-500/15 dark:via-slate-900 dark:to-slate-900 dark:border-emerald-500/30"
              : "from-rose-50/60 via-white to-white border-rose-200/70 dark:from-rose-500/15 dark:via-slate-900 dark:to-slate-900 dark:border-rose-500/30"
          } p-5 rounded-3xl border shadow-coffee-sm hover:shadow-coffee transition-all flex flex-col justify-between`}
        >
          <div className="flex items-center justify-between mb-3">
            <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Laba Bersih (Net Profit)
            </span>
            <div
              className={`w-8 h-8 rounded-xl flex items-center justify-center ${
                netProfit >= 0
                  ? "bg-emerald-100/80 text-emerald-600 border border-emerald-200/70 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-500/30"
                  : "bg-rose-100/80 text-rose-600 border border-rose-200/70 dark:bg-rose-500/20 dark:text-rose-300 dark:border-rose-500/30"
              }`}
            >
              <Activity className="w-4 h-4" />
            </div>
          </div>
          <div>
            <p
              className={`text-xl font-bold font-mono tabular-nums tracking-tight ${
                netProfit >= 0 ? "text-emerald-600 dark:text-emerald-300" : "text-rose-600 dark:text-rose-300"
              }`}
            >
              {formatCurrency(netProfit)}
            </p>
            <div className="flex items-center gap-1.5 mt-1">
              <span
                className={`text-[10px] font-bold font-mono px-2 py-0.5 rounded-full border ${
                  netProfit >= 0
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30"
                    : "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30"
                }`}
              >
                Margin: {profitMarginPercent}%
              </span>
            </div>
          </div>
        </motion.div>
      </div>

      {/* ── SALDO POS KAS & AKUN BANK ────────────────────────────────────── */}
      <div className="bg-white dark:bg-slate-900 p-5 sm:p-7 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xs">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 mb-5">
          <div>
            <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 tracking-tight">
              Rincian Pos Kas &amp; Rekening Bank
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Distribusi saldo riil di kas fisik toko, rekening bank operasional, e-wallet, dan tabungan cadangan.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200/80 dark:border-slate-700 tabular-nums">
              Kas Ops: {formatCurrency(operationalBalance)}
            </span>
            <span className="text-[11px] font-semibold px-2.5 py-1 rounded-xl bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-200/80 dark:border-amber-500/30 tabular-nums inline-flex items-center gap-1">
              <PiggyBank className="w-3.5 h-3.5" />
              Tabungan: {formatCurrency(savingsBalance)}
            </span>
            <button
              onClick={() => onNavigate("cash_flow")}
              className="text-xs font-bold text-brand-600 dark:text-brand-300 hover:text-brand-700 flex items-center gap-1 group cursor-pointer ml-1"
            >
              <span>Buka Mutasi Kas</span>
              <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {cashAccounts.map((acc) => {
            const bal = accountBalances[acc.id] || 0;
            const isSavings = acc.type === "SAVINGS";
            return (
              <div
                key={acc.id}
                className={`p-4 rounded-2xl border transition-all flex flex-col justify-between ${
                  isSavings
                    ? "bg-amber-50/40 dark:bg-amber-500/10 border-amber-200/80 dark:border-amber-500/30 hover:border-amber-300"
                    : "bg-slate-50/80 dark:bg-slate-800/50 border-slate-200/70 dark:border-slate-700/80 hover:border-brand-300"
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate mr-2">
                    {acc.name}
                  </span>
                  <div className="w-8 h-8 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-700 flex items-center justify-center shrink-0">
                    {getAccountIcon(acc.type)}
                  </div>
                </div>
                <p className={`text-lg font-bold font-mono tabular-nums ${bal < 0 ? "text-rose-600 dark:text-rose-400" : "text-slate-900 dark:text-slate-100"}`}>
                  {formatCurrency(bal)}
                </p>
                <div className="flex items-center justify-between mt-2 pt-2 border-t border-slate-200/60 dark:border-slate-700/60 text-[10px]">
                  <span className="text-slate-400 font-semibold uppercase">{acc.type}</span>
                  {isSavings ? (
                    <span className="px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 font-bold border border-amber-200/70 dark:border-amber-500/30">
                      Tabungan
                    </span>
                  ) : (
                    <span className="text-emerald-700 dark:text-emerald-300 font-bold">Aktif</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ── CHARTS SECTION ───────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Tren Arus Kas Area Chart */}
        <div className="lg:col-span-2 bg-white p-5 sm:p-7 rounded-3xl border border-slate-200/90 shadow-2xs">
          <div className="mb-4">
            <h3 className="text-sm sm:text-base font-bold text-slate-900 tracking-tight">
              Tren Arus Masuk vs Arus Keluar
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {filterMonth === -1 ? "Agregasi per bulan sepanjang tahun" : "Pergerakan kas harian bulan ini"}
            </p>
          </div>
          <ResponsiveContainer width="100%" height={280}>
            <AreaChart data={chartData} margin={{ top: 5, right: 10, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="colorCashIn" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#1b2cc0" stopOpacity={0.25} />
                  <stop offset="95%" stopColor="#1b2cc0" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="colorCashOut" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#e11d48" stopOpacity={0.2} />
                  <stop offset="95%" stopColor="#e11d48" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
              <XAxis dataKey="name" tick={{ fontSize: 11, fill: "#64748b" }} axisLine={false} tickLine={false} />
              <YAxis
                tick={{ fontSize: 11, fill: "#94a3b8" }}
                axisLine={false}
                tickLine={false}
                tickFormatter={(v) => `${(v / 1000).toFixed(0)}k`}
              />
              <RechartsTooltip
                content={({ active, payload, label }) => {
                  if (!active || !payload?.length) return null;
                  return (
                    <div className="bg-white border border-slate-200 rounded-2xl shadow-xl px-3.5 py-3 text-xs">
                      <p className="font-bold text-slate-800 mb-1.5">{label}</p>
                      {payload.map((entry: any) => (
                        <div key={entry.dataKey} className="flex items-center gap-2">
                          <div className="w-2 h-2 rounded-full" style={{ background: entry.color }} />
                          <span className="text-slate-600 font-medium">{entry.name === "masuk" ? "Arus Masuk" : "Arus Keluar"}:</span>
                          <span className="font-bold font-mono" style={{ color: entry.color }}>
                            {formatCurrency(entry.value)}
                          </span>
                        </div>
                      ))}
                    </div>
                  );
                }}
              />
              <Area type="monotone" dataKey="masuk" name="masuk" stroke="#1b2cc0" strokeWidth={2.5} fill="url(#colorCashIn)" dot={false} />
              <Area type="monotone" dataKey="keluar" name="keluar" stroke="#e11d48" strokeWidth={2.5} fill="url(#colorCashOut)" dot={false} />
            </AreaChart>
          </ResponsiveContainer>
          <div className="flex items-center gap-5 mt-3 justify-center">
            <div className="flex items-center gap-2">
              <div className="w-3 h-1 bg-brand-600 rounded-full" />
              <span className="text-xs font-semibold text-slate-600">Arus Masuk (In)</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-3 h-1 bg-rose-600 rounded-full" />
              <span className="text-xs font-semibold text-slate-600">Arus Keluar (Out)</span>
            </div>
          </div>
        </div>

        {/* Donut Chart: Pengeluaran per Kategori */}
        <div className="bg-white p-5 sm:p-7 rounded-3xl border border-slate-200/90 shadow-2xs">
          <div className="mb-4">
            <h3 className="text-sm sm:text-base font-bold text-slate-900 tracking-tight">
              Struktur Beban Biaya
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">Pengeluaran berdasarkan kategori</p>
          </div>
          {expenseByCategory.length > 0 ? (
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie
                  data={expenseByCategory}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  outerRadius={80}
                  innerRadius={45}
                >
                  {expenseByCategory.map((_, i) => (
                    <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />
                  ))}
                </Pie>
                <RechartsTooltip
                  content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    return (
                      <div className="bg-white border border-slate-200 rounded-2xl shadow-xl px-3.5 py-2.5 text-xs">
                        <p className="font-semibold text-slate-800">{payload[0].name}</p>
                        <p className="text-slate-600 font-bold font-mono mt-0.5">
                          {formatCurrency(payload[0].value)}
                        </p>
                      </div>
                    );
                  }}
                />
                <Legend
                  iconType="circle"
                  iconSize={8}
                  formatter={(val) => <span className="text-xs font-medium text-slate-700">{val}</span>}
                />
              </PieChart>
            </ResponsiveContainer>
          ) : (
            <div className="flex flex-col items-center justify-center h-[240px] text-slate-400">
              <AlertCircle className="w-8 h-8 mb-2 opacity-40" />
              <p className="text-xs font-medium">Belum ada data pengeluaran</p>
            </div>
          )}
        </div>
      </div>

      {/* ── FINANCE TASK & LIABILITIES RADAR ─────────────────────────────── */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-6">
        {/* Hutang PO Bahan Baku Belum Lunas */}
        <div className="bg-white p-5 sm:p-6 rounded-3xl border border-slate-200/90 shadow-2xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-3">
              <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Hutang Pembelian (PO)
              </span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                {unpaidPurchaseOrders.length} Pending
              </span>
            </div>
            <p className="text-xl font-bold font-mono text-slate-900">
              {formatCurrency(totalUnpaidPOAmount)}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Total tagihan supplier yang belum lunas.
            </p>

            <div className="mt-4 space-y-2 max-h-36 overflow-y-auto no-scrollbar">
              {unpaidPurchaseOrders.slice(0, 3).map((po) => {
                const supp = suppliers.find((s) => s.id === po.supplierId)?.name || "Supplier";
                const rem = po.totalAmount - (po.amountPaid || 0);
                return (
                  <div key={po.id} className="p-2.5 rounded-xl bg-slate-50 text-xs flex justify-between items-center border border-slate-100">
                    <div>
                      <p className="font-bold text-slate-800">{po.poNumber}</p>
                      <p className="text-[10px] text-slate-500">{supp}</p>
                    </div>
                    <span className="font-bold font-mono text-rose-600">{formatCurrency(rem)}</span>
                  </div>
                );
              })}
              {unpaidPurchaseOrders.length === 0 && (
                <p className="text-xs text-slate-400 py-3 text-center">Tidak ada hutang tagihan PO.</p>
              )}
            </div>
          </div>
          {!isOwner ? (
            <button
              onClick={() => onNavigate("purchases")}
              className="w-full mt-4 py-2.5 rounded-2xl bg-slate-100 hover:bg-slate-200/80 text-slate-800 font-bold text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <span>Lihat Daftar Pembelian</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <div className="w-full mt-4 py-2.5 px-3 rounded-2xl bg-slate-50 border border-slate-200/70 text-slate-400 font-semibold text-xs text-center">
              Ringkasan Tagihan (Mode Pantau Owner)
            </div>
          )}
        </div>

        {/* Status Rekonsiliasi Bank */}
        <div className="bg-white p-5 sm:p-6 rounded-3xl border border-slate-200/90 shadow-2xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-3">
              <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Rekonsiliasi Bank
              </span>
              <div className="w-7 h-7 rounded-xl bg-brand-50 border border-brand-100 flex items-center justify-center text-brand-600">
                <CreditCard className="w-4 h-4" />
              </div>
            </div>
            {latestRecon ? (
              <div>
                <p className="text-base font-bold text-slate-900">
                  Periode: {latestRecon.period}
                </p>
                <div className="flex items-center gap-2 mt-1.5">
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${latestRecon.status === "FINAL" ? "bg-emerald-50 text-emerald-800 border border-emerald-200" : "bg-amber-50 text-amber-800 border border-amber-200"}`}>
                    Status: {latestRecon.status}
                  </span>
                </div>
                <div className="mt-4 p-3 bg-slate-50 rounded-2xl border border-slate-200/50 text-xs space-y-1">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Saldo Awal:</span>
                    <span className="font-bold font-mono text-slate-800">{formatCurrency(latestRecon.openingBalance)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Saldo Akhir:</span>
                    <span className="font-bold font-mono text-slate-800">{formatCurrency(latestRecon.closingBalance)}</span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="py-4 text-center">
                <Clock className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                <p className="text-xs text-slate-500">Belum ada rekonsiliasi yang dicatat bulan ini.</p>
              </div>
            )}
          </div>
          {currentUser?.role === "FINANCE" || currentUser?.role === "SUPER_ADMIN" ? (
            <button
              onClick={() => onNavigate("bank_reconciliation")}
              className="w-full mt-4 py-2.5 rounded-2xl bg-brand-50 hover:bg-brand-100 dark:bg-brand-500/20 dark:hover:bg-brand-500/30 text-brand-700 dark:text-brand-200 border border-brand-200/70 dark:border-brand-500/30 font-bold text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <span>Buka Rekonsiliasi Bank</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <div className="w-full mt-4 py-2.5 px-3 rounded-2xl bg-slate-50 border border-slate-200/70 text-slate-400 font-semibold text-xs text-center">
              Dikelola Tim Finance &amp; Admin
            </div>
          )}
        </div>

        {/* Beban Gaji & Payroll Liability */}
        <div className="bg-white p-5 sm:p-6 rounded-3xl border border-slate-200/90 shadow-2xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-3">
              <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Estimasi Beban Payroll
              </span>
              <div className="w-7 h-7 rounded-xl bg-purple-50 border border-purple-100 flex items-center justify-center text-purple-600">
                <FileSpreadsheet className="w-4 h-4" />
              </div>
            </div>
            <p className="text-xl font-bold font-mono text-slate-900">
              {formatCurrency(estimatedMonthlyPayroll)}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Estimasi total gaji pokok {activeContracts.length} karyawan aktif bulan ini.
            </p>

            <div className="mt-4 p-3.5 bg-brand-50/50 border border-brand-100 rounded-2xl">
              <p className="text-xs font-semibold text-brand-900">
                Pencairan Penggajian
              </p>
              <p className="text-[11px] text-brand-700 mt-0.5">
                Pastikan saldo rekening operasional mencukupi sebelum tanggal cut-off gaji.
              </p>
            </div>
          </div>
          <button
            onClick={() => onNavigate("payroll")}
            className="w-full mt-4 py-2.5 rounded-2xl bg-slate-100 hover:bg-slate-200/80 text-slate-800 font-bold text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <span>Kelola Payroll &amp; Gaji</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* ── RIWAYAT SLIP GAJI SAYA (FINANCE SELF-SERVICE) ────────────────── */}
      <MyPayslipsCard onNavigate={onNavigate} />

      {/* ── FINANCE QUICK ACTIONS GRID ───────────────────────────────────── */}
      <div className="bg-slate-50/80 border border-slate-200/80 rounded-3xl p-5 sm:p-6 shadow-2xs">
        <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-4">
          Aksi Cepat Tim Keuangan
        </h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <button
            onClick={() => onNavigate("cash_flow")}
            className="p-4 bg-white rounded-2xl border border-slate-200/80 hover:border-brand-500 hover:shadow-xs transition-all text-left group cursor-pointer active:scale-95"
          >
            <div className="w-8 h-8 rounded-xl bg-brand-50 text-brand-600 border border-brand-100 flex items-center justify-center mb-2 group-hover:scale-105 transition-transform">
              <Wallet className="w-4 h-4" />
            </div>
            <p className="text-xs font-bold text-slate-900">Catat Arus Kas</p>
            <p className="text-[10px] text-slate-500 mt-0.5">Input kas masuk / keluar</p>
          </button>

          {(currentUser?.role === "FINANCE" || currentUser?.role === "SUPER_ADMIN") && (
            <button
              onClick={() => onNavigate("bank_reconciliation")}
              className="p-4 bg-white rounded-2xl border border-slate-200/80 hover:border-brand-500 hover:shadow-xs transition-all text-left group cursor-pointer active:scale-95"
            >
              <div className="w-8 h-8 rounded-xl bg-purple-50 text-purple-600 border border-purple-100 flex items-center justify-center mb-2 group-hover:scale-105 transition-transform">
                <CreditCard className="w-4 h-4" />
              </div>
              <p className="text-xs font-bold text-slate-900">Rekonsiliasi Bank</p>
              <p className="text-[10px] text-slate-500 mt-0.5">Cocokkan rekening koran</p>
            </button>
          )}

          <button
            onClick={() => onNavigate("finance_reports")}
            className="p-4 bg-white rounded-2xl border border-slate-200/80 hover:border-brand-500 hover:shadow-xs transition-all text-left group cursor-pointer active:scale-95"
          >
            <div className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-600 border border-emerald-100 flex items-center justify-center mb-2 group-hover:scale-105 transition-transform">
              <FileSpreadsheet className="w-4 h-4" />
            </div>
            <p className="text-xs font-bold text-slate-900">Laporan Laba Rugi</p>
            <p className="text-[10px] text-slate-500 mt-0.5">Evaluasi performa berkala</p>
          </button>

          <button
            onClick={() => onNavigate("expense_categories")}
            className="p-4 bg-white rounded-2xl border border-slate-200/80 hover:border-brand-500 hover:shadow-xs transition-all text-left group cursor-pointer active:scale-95"
          >
            <div className="w-8 h-8 rounded-xl bg-amber-50 text-amber-600 border border-amber-100 flex items-center justify-center mb-2 group-hover:scale-105 transition-transform">
              <PieChartIcon className="w-4 h-4" />
            </div>
            <p className="text-xs font-bold text-slate-900">Kategori Biaya</p>
            <p className="text-[10px] text-slate-500 mt-0.5">Atur pos pengeluaran</p>
          </button>
        </div>
      </div>
    </div>
  );
};
