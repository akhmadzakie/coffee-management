import React, { useMemo, useState } from "react";
import { motion } from "motion/react";
import {
  Archive,
  Calendar,
  CheckCircle2,
  Clock,
  Eye,
  Info,
  KeyRound,
  Lock,
  ShieldCheck,
  TrendingUp,
  Unlock,
  Wallet,
} from "lucide-react";
import { CustomSelect } from "../common/CustomSelect";
import { formatCurrency } from "../../utils/format";
import type { YearlyPeriodArchiveRow } from "../../utils/financeMetrics";

interface PeriodArchiveTabProps {
  selectedYear: number;
  availableYears: number[];
  onChangeYear: (year: number) => void;
  rows: YearlyPeriodArchiveRow[];
  activePeriod: string;
  canManagePeriod: boolean;
  canReopenPeriod: boolean;
  bookClosingDueDay: number;
  onViewPnl: (period: string) => void;
  onRequestClose: (period: string) => void;
  onRequestReopen: (period: string) => void;
}

type StatusFilter = "ALL" | "CLOSED" | "OPEN";

function formatClosedDate(iso?: string): string {
  if (!iso) return "";
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso.slice(0, 10);
  try {
    return new Intl.DateTimeFormat("id-ID", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(new Date(parsed));
  } catch {
    return iso.slice(0, 10);
  }
}

export const PeriodArchiveTab: React.FC<PeriodArchiveTabProps> = ({
  selectedYear,
  availableYears,
  onChangeYear,
  rows,
  activePeriod,
  canManagePeriod,
  canReopenPeriod,
  bookClosingDueDay,
  onViewPnl,
  onRequestClose,
  onRequestReopen,
}) => {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");

  const totals = useMemo(() => {
    let closedCount = 0;
    let totalSales = 0;
    let totalProfit = 0;
    let totalOwnerShare = 0;
    for (const r of rows) {
      if (r.isClosed) closedCount++;
      totalSales += r.netSales;
      totalProfit += r.netProfit;
      totalOwnerShare += r.ownerShareAmount;
    }
    return { closedCount, totalSales, totalProfit, totalOwnerShare };
  }, [rows]);

  const filteredRows = useMemo(() => {
    if (statusFilter === "CLOSED") return rows.filter((r) => r.isClosed);
    if (statusFilter === "OPEN") {
      return rows.filter((r) => !r.isClosed && r.status !== "FUTURE");
    }
    return rows;
  }, [rows, statusFilter]);

  const renderStatusBadge = (row: YearlyPeriodArchiveRow) => {
    if (row.isClosed) {
      return (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30">
            <Lock className="w-3 h-3" />
            Terkunci
          </span>
          {row.hasSnapshot && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30">
              <ShieldCheck className="w-3 h-3" />
              Snapshot
            </span>
          )}
        </div>
      );
    }
    if (row.status === "ACTIVE") {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-brand-50 dark:bg-brand-500/15 text-brand-700 dark:text-brand-300 border border-brand-200 dark:border-brand-500/30">
          <Clock className="w-3 h-3" />
          Bulan Berjalan
        </span>
      );
    }
    if (row.status === "FUTURE") {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
          <Calendar className="w-3 h-3" />
          Mendatang
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30">
        <Unlock className="w-3 h-3" />
        Terbuka
      </span>
    );
  };

  const renderActions = (row: YearlyPeriodArchiveRow) => {
    const canView = row.status !== "FUTURE" || row.hasActivity || row.isClosed;
    return (
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {canView && (
          <button
            type="button"
            onClick={() => onViewPnl(row.period)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-slate-100 hover:bg-slate-200/80 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200/80 dark:border-slate-700 transition-colors cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>Lihat P&amp;L</span>
          </button>
        )}
        {row.isClosed ? (
          canReopenPeriod ? (
            <button
              type="button"
              onClick={() => onRequestReopen(row.period)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-amber-600 hover:bg-amber-700 text-white shadow-2xs transition-colors cursor-pointer active:scale-[0.98]"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>Buka Kunci</span>
            </button>
          ) : (
            <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[10px] font-bold bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-200/80 dark:border-rose-500/30">
              <Lock className="w-3 h-3" />
              Khusus Manager
            </span>
          )
        ) : (
          row.status !== "FUTURE" &&
          canManagePeriod && (
            <button
              type="button"
              onClick={() => onRequestClose(row.period)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-brand-600 hover:bg-brand-700 text-white shadow-2xs transition-colors cursor-pointer active:scale-[0.98]"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Kunci Bulan</span>
            </button>
          )
        )}
      </div>
    );
  };

  return (
    <motion.div
      key={`period-archive-${selectedYear}`}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: "easeOut" }}
      className="space-y-5"
    >
      {/* Info clarity banner */}
      <div className="p-4 rounded-2xl bg-gradient-to-br from-sky-50/75 via-white to-white dark:from-sky-500/15 dark:via-slate-900 dark:to-slate-900 border border-sky-200/80 dark:border-sky-500/30 shadow-coffee-sm flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl bg-sky-100/90 dark:bg-sky-500/20 border border-sky-200 dark:border-sky-500/30 text-sky-700 dark:text-sky-300 flex items-center justify-center shrink-0">
          <Info className="w-4 h-4" />
        </div>
        <div className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
          <p className="font-bold text-slate-900 dark:text-slate-100">
            Bulan yang terkunci tetap 100% bisa dilihat, diaudit, dan diekspor kapan saja
          </p>
          <p className="mt-0.5">
            Tutup buku hanya mengunci tombol <strong>Tambah / Edit / Hapus</strong> transaksi agar laporan lama tidak berubah diam-diam. Jadwal tutup buku rutin ditetapkan tiap{" "}
            <strong className="tabular-nums">tgl {bookClosingDueDay}</strong> bulan berikutnya. Jika ada nota tertinggal, Manager/Super Admin dapat menekan <strong>Buka Kunci</strong> dengan PIN.
          </p>
        </div>
      </div>

      {/* 4 Soft-tinted KPI summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="p-4 rounded-2xl bg-gradient-to-br from-brand-50/70 via-white to-white dark:from-brand-500/15 dark:via-slate-900 dark:to-slate-900 border border-brand-200/70 dark:border-brand-500/30 shadow-coffee-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Periode Terkunci
            </span>
            <Archive className="w-4 h-4 text-brand-600 dark:text-brand-400" />
          </div>
          <p className="text-xl font-black text-slate-900 dark:text-slate-100 mt-1.5 tabular-nums">
            {totals.closedCount}{" "}
            <span className="text-sm font-bold text-slate-400">/ 12 bulan</span>
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Tahun buku {selectedYear}
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-gradient-to-br from-emerald-50/70 via-white to-white dark:from-emerald-500/15 dark:via-slate-900 dark:to-slate-900 border border-emerald-200/70 dark:border-emerald-500/30 shadow-coffee-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Total Omzet {selectedYear}
            </span>
            <TrendingUp className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <p className="text-xl font-black text-slate-900 dark:text-slate-100 mt-1.5 tabular-nums">
            {formatCurrency(totals.totalSales)}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Gabungan snapshot &amp; bulan berjalan
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-gradient-to-br from-sky-50/70 via-white to-white dark:from-sky-500/15 dark:via-slate-900 dark:to-slate-900 border border-sky-200/70 dark:border-sky-500/30 shadow-coffee-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Total Laba Bersih
            </span>
            <CheckCircle2 className="w-4 h-4 text-sky-600 dark:text-sky-400" />
          </div>
          <p
            className={`text-xl font-black mt-1.5 tabular-nums ${
              totals.totalProfit < 0
                ? "text-rose-600 dark:text-rose-400"
                : "text-slate-900 dark:text-slate-100"
            }`}
          >
            {formatCurrency(totals.totalProfit)}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Akumulasi Januari–Desember {selectedYear}
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-gradient-to-br from-amber-50/70 via-white to-white dark:from-amber-500/15 dark:via-slate-900 dark:to-slate-900 border border-amber-200/70 dark:border-amber-500/30 shadow-coffee-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Total Hak Owner
            </span>
            <Wallet className="w-4 h-4 text-amber-600 dark:text-amber-400" />
          </div>
          <p className="text-xl font-black text-slate-900 dark:text-slate-100 mt-1.5 tabular-nums">
            {formatCurrency(totals.totalOwnerShare)}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Porsi laba sesuai persentase aktif
          </p>
        </div>
      </div>

      {/* Main container */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 shadow-coffee-sm overflow-hidden">
        {/* Toolbar */}
        <div className="p-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
              Tahun Buku:
            </span>
            <div className="w-32">
              <CustomSelect
                value={String(selectedYear)}
                onChange={(val) => onChangeYear(Number(val))}
                options={availableYears.map((y) => ({
                  value: String(y),
                  label: String(y),
                }))}
                buttonClassName="w-full px-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-700">
            {(
              [
                { id: "ALL", label: "Semua (12)" },
                { id: "CLOSED", label: `Terkunci (${totals.closedCount})` },
                {
                  id: "OPEN",
                  label: `Terbuka (${rows.filter((r) => !r.isClosed && r.status !== "FUTURE").length})`,
                },
              ] as Array<{ id: StatusFilter; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStatusFilter(opt.id)}
                className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer tabular-nums ${
                  statusFilter === opt.id
                    ? "bg-brand-600 text-white shadow-2xs"
                    : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Desktop table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200/80 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4">Bulan</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Omzet Bersih</th>
                <th className="py-3 px-4 text-right">Laba Bersih</th>
                <th className="py-3 px-4 text-right">Hak Owner</th>
                <th className="py-3 px-4">Audit Penutupan</th>
                <th className="py-3 px-4 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
              {filteredRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="py-10 text-center text-slate-500 dark:text-slate-400"
                  >
                    Tidak ada bulan dengan status filter ini di tahun {selectedYear}.
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => {
                  const isActiveRow = row.period === activePeriod;
                  return (
                    <tr
                      key={row.period}
                      className={`transition-colors ${
                        isActiveRow
                          ? "bg-brand-50/40 dark:bg-brand-500/10"
                          : "hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                      }`}
                    >
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-slate-900 dark:text-slate-100">
                            {row.monthLabel} {selectedYear}
                          </span>
                          {isActiveRow && (
                            <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-brand-600 text-white">
                              Dipilih
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
                          {row.period}
                        </span>
                      </td>
                      <td className="py-3.5 px-4">{renderStatusBadge(row)}</td>
                      <td className="py-3.5 px-4 text-right font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                        {row.hasActivity || row.isClosed
                          ? formatCurrency(row.netSales)
                          : "—"}
                      </td>
                      <td
                        className={`py-3.5 px-4 text-right font-bold tabular-nums ${
                          !row.hasActivity && !row.isClosed
                            ? "text-slate-400 dark:text-slate-500"
                            : row.netProfit < 0
                            ? "text-rose-600 dark:text-rose-400"
                            : "text-emerald-700 dark:text-emerald-400"
                        }`}
                      >
                        {row.hasActivity || row.isClosed
                          ? formatCurrency(row.netProfit)
                          : "—"}
                      </td>
                      <td className="py-3.5 px-4 text-right font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                        {row.hasActivity || row.isClosed
                          ? formatCurrency(row.ownerShareAmount)
                          : "—"}
                      </td>
                      <td className="py-3.5 px-4 max-w-[220px]">
                        {row.isClosed ? (
                          <div className="space-y-0.5">
                            <p className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                              {row.closedBy || "Admin"}
                              {row.closedAt ? ` • ${formatClosedDate(row.closedAt)}` : ""}
                            </p>
                            {row.notes && (
                              <p
                                className="text-[11px] text-slate-500 dark:text-slate-400 truncate"
                                title={row.notes}
                              >
                                {row.notes}
                              </p>
                            )}
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400 dark:text-slate-500">
                            {row.status === "FUTURE"
                              ? "Belum dimulai"
                              : row.hasActivity
                              ? "Data dapat direvisi"
                              : "Belum ada transaksi"}
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4">{renderActions(row)}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile cards */}
        <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
          {filteredRows.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
              Tidak ada bulan dengan status filter ini di tahun {selectedYear}.
            </div>
          ) : (
            filteredRows.map((row) => {
              const isActiveRow = row.period === activePeriod;
              return (
                <div
                  key={row.period}
                  className={`p-4 space-y-3 ${
                    isActiveRow ? "bg-brand-50/40 dark:bg-brand-500/10" : ""
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                          {row.monthLabel} {selectedYear}
                        </span>
                        {isActiveRow && (
                          <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-brand-600 text-white">
                            Dipilih
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] font-mono text-slate-400">{row.period}</p>
                    </div>
                    {renderStatusBadge(row)}
                  </div>

                  <div className="grid grid-cols-3 gap-2 p-2.5 rounded-xl bg-slate-50/90 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70 text-[11px] tabular-nums">
                    <div>
                      <p className="text-slate-500 dark:text-slate-400">Omzet</p>
                      <p className="font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                        {row.hasActivity || row.isClosed
                          ? formatCurrency(row.netSales)
                          : "—"}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500 dark:text-slate-400">Laba</p>
                      <p
                        className={`font-bold mt-0.5 ${
                          row.netProfit < 0
                            ? "text-rose-600 dark:text-rose-400"
                            : "text-emerald-700 dark:text-emerald-400"
                        }`}
                      >
                        {row.hasActivity || row.isClosed
                          ? formatCurrency(row.netProfit)
                          : "—"}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500 dark:text-slate-400">Hak Owner</p>
                      <p className="font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                        {row.hasActivity || row.isClosed
                          ? formatCurrency(row.ownerShareAmount)
                          : "—"}
                      </p>
                    </div>
                  </div>

                  {row.isClosed && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Dikunci oleh <strong className="text-slate-700 dark:text-slate-200">{row.closedBy || "Admin"}</strong>
                      {row.closedAt ? ` pada ${formatClosedDate(row.closedAt)}` : ""}
                      {row.notes ? ` — ${row.notes}` : ""}
                    </p>
                  )}

                  {renderActions(row)}
                </div>
              );
            })
          )}
        </div>
      </div>
    </motion.div>
  );
};
