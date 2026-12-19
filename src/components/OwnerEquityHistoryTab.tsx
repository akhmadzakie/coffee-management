import React, { useMemo, useState } from "react";
import { motion } from "motion/react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  History,
  Lock,
  PiggyBank,
  Search,
  Target,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { toast } from "../context/ToastContext";
import { Settings } from "../types";
import { formatCurrency } from "../utils/format";
import { DEFAULT_STORE_TIMEZONE } from "../utils/dateUtils";
import { exportOwnerEquityHistoryPDF } from "../utils/export";
import { exportOwnerEquityHistoryXlsx } from "../utils/exportXlsx";
import { type OwnerEquityHistoryResult } from "../utils/financeMetrics";

interface OwnerEquityHistoryTabProps {
  history: OwnerEquityHistoryResult;
  settings: Settings;
  onJumpToPnl?: (period: string) => void;
}

function formatPeriodMonthName(period: string): string {
  const parts = String(period || "").split("-");
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) {
    return period || "-";
  }
  const d = new Date(Date.UTC(y, m - 1, 15));
  return d.toLocaleDateString("id-ID", {
    timeZone: DEFAULT_STORE_TIMEZONE,
    month: "long",
    year: "numeric",
  });
}

function formatDateWitaShort(iso: string): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString("id-ID", {
    timeZone: DEFAULT_STORE_TIMEZONE,
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export const OwnerEquityHistoryTab: React.FC<OwnerEquityHistoryTabProps> = ({
  history,
  settings,
  onJumpToPnl,
}) => {
  const [selectedYear, setSelectedYear] = useState<string>("ALL");
  const [ledgerFilter, setLedgerFilter] = useState<"ALL" | "PRIVE" | "CAPITAL_IN" | "INVESTOR">("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [isExporting, setIsExporting] = useState(false);

  const availableYears = useMemo(() => {
    const years = new Set<string>();
    history.monthlyRows.forEach((r) => {
      const y = String(r.period || "").slice(0, 4);
      if (/^\d{4}$/.test(y)) years.add(y);
    });
    history.ledgerRows.forEach((l) => {
      const y = String(l.period || "").slice(0, 4);
      if (/^\d{4}$/.test(y)) years.add(y);
    });
    return Array.from(years).sort((a, b) => b.localeCompare(a));
  }, [history.monthlyRows, history.ledgerRows]);

  const filteredMonthlyRows = useMemo(() => {
    if (selectedYear === "ALL") return history.monthlyRows;
    return history.monthlyRows.filter((r) => String(r.period || "").startsWith(`${selectedYear}-`));
  }, [history.monthlyRows, selectedYear]);

  const filteredMonthlyTotals = useMemo(() => {
    return filteredMonthlyRows.reduce(
      (acc, r) => ({
        netSales: acc.netSales + r.netSales,
        netProfit: acc.netProfit + r.netProfit,
        ownerShareAmount: acc.ownerShareAmount + r.ownerShareAmount,
        ownerPriveTotal: acc.ownerPriveTotal + r.ownerPriveTotal,
        ownerRemainingEntitlement: acc.ownerRemainingEntitlement + r.ownerRemainingEntitlement,
        reserveShareAmount: acc.reserveShareAmount + r.reserveShareAmount,
        capitalInjectedTotal: acc.capitalInjectedTotal + r.capitalInjectedTotal,
        capexExpense: acc.capexExpense + r.capexExpense,
        investorShareAmount: acc.investorShareAmount + r.investorShareAmount,
        investorPaidTotal: acc.investorPaidTotal + r.investorPaidTotal,
      }),
      {
        netSales: 0,
        netProfit: 0,
        ownerShareAmount: 0,
        ownerPriveTotal: 0,
        ownerRemainingEntitlement: 0,
        reserveShareAmount: 0,
        capitalInjectedTotal: 0,
        capexExpense: 0,
        investorShareAmount: 0,
        investorPaidTotal: 0,
      }
    );
  }, [filteredMonthlyRows]);

  const filteredLedgerRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return history.ledgerRows.filter((row) => {
      if (selectedYear !== "ALL" && !String(row.period || "").startsWith(`${selectedYear}-`)) {
        return false;
      }
      if (ledgerFilter !== "ALL" && row.type !== ledgerFilter) {
        return false;
      }
      if (!q) return true;
      return (
        row.description.toLowerCase().includes(q) ||
        row.accountName.toLowerCase().includes(q) ||
        row.counterparty.toLowerCase().includes(q) ||
        row.typeLabel.toLowerCase().includes(q) ||
        row.period.toLowerCase().includes(q)
      );
    });
  }, [history.ledgerRows, selectedYear, ledgerFilter, searchQuery]);

  const periodLabel = selectedYear === "ALL" ? "Semua_Periode" : `Tahun_${selectedYear}`;

  const exportHistory: OwnerEquityHistoryResult = useMemo(
    () => ({
      ...history,
      monthlyRows: filteredMonthlyRows,
      ledgerRows: filteredLedgerRows,
      totalNetProfit: filteredMonthlyTotals.netProfit,
      totalOwnerShare: filteredMonthlyTotals.ownerShareAmount,
      totalOwnerPrive: filteredMonthlyTotals.ownerPriveTotal,
      totalOwnerRemaining: filteredMonthlyTotals.ownerRemainingEntitlement,
      totalReserveShare: filteredMonthlyTotals.reserveShareAmount,
      totalInvestorShare: filteredMonthlyTotals.investorShareAmount,
      totalInvestorPaid: filteredMonthlyTotals.investorPaidTotal,
      totalCapex: filteredMonthlyTotals.capexExpense,
    }),
    [history, filteredMonthlyRows, filteredLedgerRows, filteredMonthlyTotals]
  );

  const handleExportExcel = async () => {
    setIsExporting(true);
    try {
      await exportOwnerEquityHistoryXlsx({
        history: exportHistory,
        settings,
        periodLabel,
      });
      toast.success("Laporan Excel Riwayat Bagi Laba & Modal berhasil diunduh.");
    } catch (err: any) {
      toast.error(err?.message || "Gagal mengekspor laporan Excel.");
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportPdf = () => {
    try {
      exportOwnerEquityHistoryPDF({
        history: exportHistory,
        settings,
        periodLabel,
      });
      toast.success("Laporan PDF Riwayat Bagi Laba & Modal berhasil diunduh.");
    } catch (err: any) {
      toast.error(err?.message || "Gagal mengekspor laporan PDF.");
    }
  };

  const { roiSummary, hasInvestorActivity } = history;

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: "easeOut" }}
      className="space-y-6"
    >
      {/* ─── Header Card + Actions ───────────────────────────────────────── */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 sm:p-6 border border-slate-200/90 dark:border-slate-800 shadow-coffee-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="w-11 h-11 rounded-2xl bg-brand-50 dark:bg-brand-500/15 text-brand-600 dark:text-brand-300 border border-brand-200/70 dark:border-brand-500/30 flex items-center justify-center shrink-0 shadow-2xs">
            <History className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100 tracking-tight">
              Riwayat Bagi Laba &amp; Mutasi Modal Owner
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Arsip per bulan pembagian laba bersih (Tutup Buku &amp; Berjalan), riwayat penarikan Prive, setoran modal, dan progres balik modal (ROI).
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isExporting}
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition-colors cursor-pointer disabled:opacity-60"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>{isExporting ? "Menyiapkan..." : "Ekspor Excel"}</span>
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-bold shadow-sm shadow-brand-600/20 transition-colors cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>Ekspor PDF</span>
          </button>
        </div>
      </div>

      {/* ─── 4 Soft-Tinted Cumulative KPI Cards ─────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 sm:p-5 rounded-3xl bg-gradient-to-br from-brand-50/70 via-white to-white dark:from-brand-500/15 dark:via-slate-900 dark:to-slate-900 border border-brand-200/70 dark:border-brand-500/30 shadow-coffee-sm space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Total Modal Disetor
            </span>
            <Wallet className="w-4 h-4 text-brand-600 dark:text-brand-300" />
          </div>
          <p className="text-xl font-black font-mono tabular-nums text-brand-700 dark:text-brand-300">
            {formatCurrency(roiSummary.totalCapitalInvested)}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            Awal: {formatCurrency(roiSummary.initialCapital)} • Setoran: {formatCurrency(roiSummary.additionalCapitalTotal)}
          </p>
        </div>

        <div className="p-4 sm:p-5 rounded-3xl bg-gradient-to-br from-emerald-50/70 via-white to-white dark:from-emerald-500/15 dark:via-slate-900 dark:to-slate-900 border border-emerald-200/70 dark:border-emerald-500/30 shadow-coffee-sm space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Akumulasi Prive Kembali
            </span>
            <TrendingUp className="w-4 h-4 text-emerald-600 dark:text-emerald-300" />
          </div>
          <p className="text-xl font-black font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
            {formatCurrency(roiSummary.totalCapitalReturned)}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums inline-flex items-center gap-1">
            {roiSummary.isBreakEven ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-300 shrink-0" />
            ) : (
              <Target className="w-3.5 h-3.5 text-brand-600 dark:text-brand-300 shrink-0" />
            )}
            <span>
              {roiSummary.totalCapitalInvested > 0
                ? roiSummary.isBreakEven
                  ? `Balik Modal (${roiSummary.roiPercent.toFixed(1)}%)`
                  : `ROI ${roiSummary.roiPercent.toFixed(1)}% • Sisa ${formatCurrency(roiSummary.remainingPayback)}`
                : `${roiSummary.priveCount}× penarikan tercatat`}
            </span>
          </p>
        </div>

        <div className="p-4 sm:p-5 rounded-3xl bg-gradient-to-br from-sky-50/70 via-white to-white dark:from-sky-500/15 dark:via-slate-900 dark:to-slate-900 border border-sky-200/70 dark:border-sky-500/30 shadow-coffee-sm space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Akumulasi Sisa Hak Owner
            </span>
            <FileText className="w-4 h-4 text-sky-600 dark:text-sky-300" />
          </div>
          <p
            className={`text-xl font-black font-mono tabular-nums ${
              history.totalOwnerRemaining >= 0
                ? "text-sky-700 dark:text-sky-300"
                : "text-rose-600 dark:text-rose-300"
            }`}
          >
            {formatCurrency(history.totalOwnerRemaining)}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            Total Hak: {formatCurrency(history.totalOwnerShare)} − Prive: {formatCurrency(history.totalOwnerPrive)}
          </p>
        </div>

        <div className="p-4 sm:p-5 rounded-3xl bg-gradient-to-br from-amber-50/70 via-white to-white dark:from-amber-500/15 dark:via-slate-900 dark:to-slate-900 border border-amber-200/70 dark:border-amber-500/30 shadow-coffee-sm space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Akumulasi Laba &amp; Tabungan
            </span>
            <PiggyBank className="w-4 h-4 text-amber-600 dark:text-amber-300" />
          </div>
          <p className="text-xl font-black font-mono tabular-nums text-amber-700 dark:text-amber-300">
            {formatCurrency(history.totalNetProfit)}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            Porsi Tabungan: {formatCurrency(history.totalReserveShare)} • CapEx: {formatCurrency(history.totalCapex)}
          </p>
        </div>
      </div>

      {/* ─── Table 1: Riwayat Bulanan Bagi Laba Bersih ───────────────────── */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 sm:p-6 border border-slate-200/90 dark:border-slate-800 shadow-coffee-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider">
              Rekap Bulanan Bagi Laba Bersih
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Periode yang sudah <strong>Tutup Buku</strong> menggunakan arsip snapshot terkunci; klik nama bulan untuk membuka Rincian P&amp;L periode tersebut.
            </p>
          </div>

          {availableYears.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedYear("ALL")}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                  selectedYear === "ALL"
                    ? "bg-brand-600 text-white border-brand-600 shadow-xs"
                    : "bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700"
                }`}
              >
                Semua Tahun
              </button>
              {availableYears.map((yr) => (
                <button
                  key={yr}
                  type="button"
                  onClick={() => setSelectedYear(yr)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer tabular-nums ${
                    selectedYear === yr
                      ? "bg-brand-600 text-white border-brand-600 shadow-xs"
                      : "bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700"
                  }`}
                >
                  {yr}
                </button>
              ))}
            </div>
          )}
        </div>

        {filteredMonthlyRows.length === 0 ? (
          <div className="py-10 text-center bg-slate-50/90 dark:bg-slate-800/70 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 space-y-2">
            <History className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
            <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
              Belum Ada Riwayat Pembukuan Bulanan
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Riwayat bulanan akan muncul otomatis saat transaksi penjualan atau arus kas tercatat.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-slate-200/80 dark:border-slate-800">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50/90 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                  <th className="p-3 font-bold uppercase tracking-wider text-[10px]">Periode</th>
                  <th className="p-3 font-bold uppercase tracking-wider text-[10px]">Status</th>
                  <th className="p-3 font-bold uppercase tracking-wider text-[10px] text-right">Laba Bersih</th>
                  <th className="p-3 font-bold uppercase tracking-wider text-[10px] text-right">Hak Owner</th>
                  <th className="p-3 font-bold uppercase tracking-wider text-[10px] text-right">Prive Ditarik</th>
                  <th className="p-3 font-bold uppercase tracking-wider text-[10px] text-right">Sisa Hak</th>
                  <th className="p-3 font-bold uppercase tracking-wider text-[10px] text-right">Tabungan Kedai</th>
                  <th className="p-3 font-bold uppercase tracking-wider text-[10px] text-right">Setor Modal</th>
                  <th className="p-3 font-bold uppercase tracking-wider text-[10px] text-right">CapEx</th>
                  {hasInvestorActivity && (
                    <th className="p-3 font-bold uppercase tracking-wider text-[10px] text-right">Investor</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredMonthlyRows.map((row) => (
                  <tr
                    key={row.period}
                    className="hover:bg-slate-50/70 dark:hover:bg-slate-800/50 transition-colors"
                  >
                    <td className="p-3 whitespace-nowrap">
                      {onJumpToPnl ? (
                        <button
                          type="button"
                          onClick={() => onJumpToPnl(row.period)}
                          className="font-bold text-brand-600 dark:text-brand-300 hover:underline text-left cursor-pointer"
                        >
                          {formatPeriodMonthName(row.period)}
                        </button>
                      ) : (
                        <span className="font-bold text-slate-900 dark:text-slate-100">
                          {formatPeriodMonthName(row.period)}
                        </span>
                      )}
                      <span className="block text-[10px] text-slate-400 font-mono">{row.period}</span>
                    </td>
                    <td className="p-3 whitespace-nowrap">
                      {row.status === "CLOSED" ? (
                        <span
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-500/30"
                          title={row.notes || undefined}
                        >
                          <Lock className="w-3 h-3" />
                          <span>Tutup Buku</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-200/70 dark:border-amber-500/30">
                          <Clock className="w-3 h-3" />
                          <span>Berjalan</span>
                        </span>
                      )}
                    </td>
                    <td
                      className={`p-3 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                        row.netProfit >= 0
                          ? "text-slate-900 dark:text-slate-100"
                          : "text-rose-600 dark:text-rose-300"
                      }`}
                    >
                      {formatCurrency(row.netProfit)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums whitespace-nowrap text-brand-700 dark:text-brand-300 font-bold">
                      {formatCurrency(row.ownerShareAmount)}
                      <span className="block text-[10px] text-slate-400 font-normal">
                        ({row.ownerSharePercent}%)
                      </span>
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-200">
                      {formatCurrency(row.ownerPriveTotal)}
                    </td>
                    <td
                      className={`p-3 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                        row.ownerRemainingEntitlement >= 0
                          ? "text-emerald-700 dark:text-emerald-300"
                          : "text-rose-600 dark:text-rose-300"
                      }`}
                    >
                      {formatCurrency(row.ownerRemainingEntitlement)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums whitespace-nowrap text-amber-700 dark:text-amber-300">
                      {formatCurrency(row.reserveShareAmount)}
                      <span className="block text-[10px] text-slate-400 font-normal">
                        ({row.reserveSharePercent}%)
                      </span>
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums whitespace-nowrap text-emerald-700 dark:text-emerald-300">
                      {row.capitalInjectedTotal > 0 ? formatCurrency(row.capitalInjectedTotal) : "-"}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums whitespace-nowrap text-slate-600 dark:text-slate-300">
                      {row.capexExpense > 0 ? formatCurrency(row.capexExpense) : "-"}
                    </td>
                    {hasInvestorActivity && (
                      <td className="p-3 text-right font-mono tabular-nums whitespace-nowrap text-sky-700 dark:text-sky-300">
                        {formatCurrency(row.investorPaidTotal)}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-brand-50/50 dark:bg-brand-500/15 border-t-2 border-brand-200/70 dark:border-brand-500/30 font-bold text-slate-900 dark:text-slate-100">
                  <td className="p-3" colSpan={2}>
                    TOTAL ({filteredMonthlyRows.length} Bulan)
                  </td>
                  <td className="p-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatCurrency(filteredMonthlyTotals.netProfit)}
                  </td>
                  <td className="p-3 text-right font-mono tabular-nums whitespace-nowrap text-brand-700 dark:text-brand-300">
                    {formatCurrency(filteredMonthlyTotals.ownerShareAmount)}
                  </td>
                  <td className="p-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatCurrency(filteredMonthlyTotals.ownerPriveTotal)}
                  </td>
                  <td
                    className={`p-3 text-right font-mono tabular-nums whitespace-nowrap ${
                      filteredMonthlyTotals.ownerRemainingEntitlement >= 0
                        ? "text-emerald-700 dark:text-emerald-300"
                        : "text-rose-600 dark:text-rose-300"
                    }`}
                  >
                    {formatCurrency(filteredMonthlyTotals.ownerRemainingEntitlement)}
                  </td>
                  <td className="p-3 text-right font-mono tabular-nums whitespace-nowrap text-amber-700 dark:text-amber-300">
                    {formatCurrency(filteredMonthlyTotals.reserveShareAmount)}
                  </td>
                  <td className="p-3 text-right font-mono tabular-nums whitespace-nowrap text-emerald-700 dark:text-emerald-300">
                    {formatCurrency(filteredMonthlyTotals.capitalInjectedTotal)}
                  </td>
                  <td className="p-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatCurrency(filteredMonthlyTotals.capexExpense)}
                  </td>
                  {hasInvestorActivity && (
                    <td className="p-3 text-right font-mono tabular-nums whitespace-nowrap text-sky-700 dark:text-sky-300">
                      {formatCurrency(filteredMonthlyTotals.investorPaidTotal)}
                    </td>
                  )}
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {/* ─── Table 2: Buku Kronologis Prive & Setoran Modal Owner ────────── */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 sm:p-6 border border-slate-200/90 dark:border-slate-800 shadow-coffee-sm space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider">
              Buku Riwayat Prive &amp; Setoran Modal Owner
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Jejak kronologis setiap penarikan Prive dan suntikan modal beserta akumulasi progres balik modalnya.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: "ALL" as const, label: "Semua" },
                { id: "PRIVE" as const, label: "Prive Owner" },
                { id: "CAPITAL_IN" as const, label: "Setoran Modal" },
                ...(hasInvestorActivity
                  ? [{ id: "INVESTOR" as const, label: "Bagi Hasil Investor" }]
                  : []),
              ].map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setLedgerFilter(pill.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                    ledgerFilter === pill.id
                      ? "bg-brand-600 text-white border-brand-600 shadow-xs"
                      : "bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700"
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari catatan / rekening..."
                className="pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/30 w-48 sm:w-56"
              />
            </div>
          </div>
        </div>

        {filteredLedgerRows.length === 0 ? (
          <div className="py-10 text-center bg-slate-50/90 dark:bg-slate-800/70 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 space-y-2">
            <Wallet className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
            <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
              Belum Ada Mutasi Prive atau Setoran Modal
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Catat penarikan profit lewat tombol <strong>Prive &amp; Modal</strong> di halaman Buku Kas Besar agar seluruh riwayatnya tersusun rapi di sini.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-slate-200/80 dark:border-slate-800">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50/90 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                  <th className="p-3 font-bold uppercase tracking-wider text-[10px]">Tanggal</th>
                  <th className="p-3 font-bold uppercase tracking-wider text-[10px]">Jenis</th>
                  <th className="p-3 font-bold uppercase tracking-wider text-[10px]">Pos Kas / Rekening</th>
                  <th className="p-3 font-bold uppercase tracking-wider text-[10px]">Pihak &amp; Keterangan</th>
                  <th className="p-3 font-bold uppercase tracking-wider text-[10px] text-right">Nominal</th>
                  <th className="p-3 font-bold uppercase tracking-wider text-[10px] text-right">Progres ROI Akum.</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredLedgerRows.map((row) => (
                  <tr
                    key={row.id}
                    className="hover:bg-slate-50/70 dark:hover:bg-slate-800/50 transition-colors"
                  >
                    <td className="p-3 whitespace-nowrap">
                      <span className="font-bold text-slate-900 dark:text-slate-100 block">
                        {formatDateWitaShort(row.date)}
                      </span>
                      <span className="text-[10px] text-slate-400 font-mono">{row.period}</span>
                    </td>
                    <td className="p-3 whitespace-nowrap">
                      {row.type === "CAPITAL_IN" ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-500/30">
                          <ArrowDownLeft className="w-3 h-3" />
                          <span>Setoran Modal</span>
                        </span>
                      ) : row.type === "INVESTOR" ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-200/70 dark:border-sky-500/30">
                          <ArrowUpRight className="w-3 h-3" />
                          <span>Bagi Hasil Investor</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-brand-50 dark:bg-brand-500/15 text-brand-700 dark:text-brand-300 border border-brand-200/70 dark:border-brand-500/30">
                          <ArrowUpRight className="w-3 h-3" />
                          <span>Prive Owner</span>
                        </span>
                      )}
                    </td>
                    <td className="p-3 whitespace-nowrap font-semibold text-slate-700 dark:text-slate-200">
                      {row.accountName}
                    </td>
                    <td className="p-3 min-w-[200px]">
                      <span className="font-bold text-slate-800 dark:text-slate-100 block">
                        {row.counterparty}
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        {row.description}
                      </span>
                    </td>
                    <td
                      className={`p-3 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                        row.type === "CAPITAL_IN"
                          ? "text-emerald-700 dark:text-emerald-300"
                          : row.type === "INVESTOR"
                            ? "text-sky-700 dark:text-sky-300"
                            : "text-brand-700 dark:text-brand-300"
                      }`}
                    >
                      {row.type === "CAPITAL_IN" ? "+" : "−"}
                      {formatCurrency(row.amount)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <span className="font-bold text-slate-900 dark:text-slate-100 block">
                        {row.runningCapitalInvested > 0 ? `${row.runningRoiPercent.toFixed(1)}%` : "-"}
                      </span>
                      <span className="text-[10px] text-slate-400">
                        {formatCurrency(row.runningReturned)} / {formatCurrency(row.runningCapitalInvested)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </motion.div>
  );
};
