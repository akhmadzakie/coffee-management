import React, { useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileText,
  UserCheck,
  Wallet,
} from "lucide-react";
import { useStore } from "../../store/StoreContext";
import { PayrollRecord, ViewState } from "../../types";
import { resolveUserOwnPayslips } from "../../utils/attendanceRecap";
import { DEFAULT_STORE_TIMEZONE } from "../../utils/dateUtils";
import { formatCurrency } from "../../utils/format";
import { PayslipModal } from "../PayslipModal";

interface MyPayslipsCardProps {
  onNavigate?: (view: ViewState) => void;
  maxVisible?: number;
}

function formatPayslipPeriodLabel(period: string): string {
  const parts = String(period || "").split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    return period || "-";
  }
  const dateObj = new Date(Date.UTC(year, month - 1, 15));
  return dateObj.toLocaleDateString("id-ID", {
    timeZone: DEFAULT_STORE_TIMEZONE,
    month: "long",
    year: "numeric",
  });
}

/**
 * Kartu akses mandiri "Riwayat Slip Gaji Saya" agar Manager & Finance dapat langsung
 * melihat, mencetak, dan mengunduh slip gaji pribadinya dari Dashboard masing-masing.
 */
export const MyPayslipsCard: React.FC<MyPayslipsCardProps> = ({
  onNavigate,
  maxVisible = 6,
}) => {
  const { currentUser, employees, users, payrollRecords } = useStore();
  const [selectedPayslip, setSelectedPayslip] = useState<PayrollRecord | null>(null);
  const [showAll, setShowAll] = useState(false);

  const { matchedEmployee, payslips } = useMemo(
    () =>
      resolveUserOwnPayslips({
        currentUser,
        employees: employees || [],
        users: users || [],
        payrollRecords: payrollRecords || [],
      }),
    [currentUser, employees, users, payrollRecords]
  );

  const visiblePayslips = showAll ? payslips : payslips.slice(0, maxVisible);
  const roleUpper = String(currentUser?.role || "").toUpperCase();
  const canOpenHr = roleUpper === "MANAGER" || roleUpper === "SUPER_ADMIN";

  return (
    <>
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2, ease: "easeOut" }}
        className="bg-white dark:bg-slate-900 rounded-3xl p-5 sm:p-6 border border-slate-200/90 dark:border-slate-800 shadow-coffee-sm space-y-5"
      >
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-500/30 flex items-center justify-center shrink-0 shadow-2xs">
              <Wallet className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100">
                Riwayat Slip Gaji Saya
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Akses mandiri untuk melihat dan mengunduh slip gaji resmi Anda kapan saja.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {payslips.length > 0 && (
              <span className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 rounded-full border border-emerald-200/70 dark:border-emerald-500/30 tabular-nums">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{payslips.length} Periode Tersedia</span>
              </span>
            )}
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate("payroll")}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-brand-50 dark:bg-brand-500/15 hover:bg-brand-100 dark:hover:bg-brand-500/25 text-brand-700 dark:text-brand-300 border border-brand-200/70 dark:border-brand-500/30 text-xs font-bold transition-colors cursor-pointer"
              >
                <span>Kelola Payroll</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Body */}
        {!matchedEmployee && payslips.length === 0 ? (
          <div className="py-7 px-4 text-center space-y-2.5 bg-slate-50/90 dark:bg-slate-800/70 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700">
            <UserCheck className="w-8 h-8 text-amber-500 dark:text-amber-400 mx-auto" />
            <p className="text-xs font-bold text-slate-800 dark:text-slate-100">
              Akun Login Belum Terhubung ke Data Karyawan (SDM)
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Daftarkan akun Anda di menu Data Karyawan &amp; Kontrak terlebih dahulu agar slip gaji bulanan otomatis tampil di sini.
            </p>
            {onNavigate && canOpenHr && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => onNavigate("hr")}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-bold shadow-xs transition-colors cursor-pointer"
                >
                  <span>Buka Data SDM</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        ) : payslips.length === 0 ? (
          <div className="py-7 px-4 text-center space-y-2 bg-slate-50/90 dark:bg-slate-800/70 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700">
            <FileText className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
            <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
              Belum Ada Slip Gaji Diterbitkan
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Slip gaji resmi untuk <strong>{matchedEmployee?.name || currentUser?.name}</strong> akan otomatis muncul di sini setelah draf digenerate dan disahkan di menu Payroll.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {visiblePayslips.map((pay) => {
                const formattedPeriod = formatPayslipPeriodLabel(pay.period);
                const statusConfig =
                  pay.status === "PAID"
                    ? {
                        label: "Lunas Diterima",
                        badgeClass:
                          "bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200/70 dark:border-emerald-500/30",
                        cardClass:
                          "from-emerald-50/40 via-white to-white dark:from-emerald-500/10 dark:via-slate-900 dark:to-slate-900 border-emerald-200/70 dark:border-emerald-500/30",
                        Icon: CheckCircle2,
                      }
                    : pay.status === "APPROVED"
                      ? {
                          label: "Disahkan",
                          badgeClass:
                            "bg-brand-50 dark:bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-200/70 dark:border-brand-500/30",
                          cardClass:
                            "from-brand-50/40 via-white to-white dark:from-brand-500/10 dark:via-slate-900 dark:to-slate-900 border-brand-200/70 dark:border-brand-500/30",
                          Icon: CheckCircle2,
                        }
                      : {
                          label: "Draft",
                          badgeClass:
                            "bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-200/70 dark:border-amber-500/30",
                          cardClass:
                            "from-amber-50/40 via-white to-white dark:from-amber-500/10 dark:via-slate-900 dark:to-slate-900 border-amber-200/70 dark:border-amber-500/30",
                          Icon: Clock,
                        };
                const StatusIcon = statusConfig.Icon;

                return (
                  <div
                    key={pay.id}
                    className={`p-5 rounded-2xl border bg-gradient-to-br ${statusConfig.cardClass} hover:shadow-coffee transition-all flex flex-col justify-between gap-4`}
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                            Periode Gaji
                          </span>
                          <h4 className="font-bold text-slate-900 dark:text-slate-100 text-sm sm:text-base mt-0.5">
                            {formattedPeriod}
                          </h4>
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold border shrink-0 ${statusConfig.badgeClass}`}
                        >
                          <StatusIcon className="w-3 h-3" />
                          <span>{statusConfig.label}</span>
                        </span>
                      </div>

                      <div className="p-3 bg-slate-50/90 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700 rounded-xl">
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 uppercase tracking-wider font-bold block">
                          Take Home Pay (THP)
                        </span>
                        <span className="text-xl font-black text-slate-900 dark:text-slate-100 font-mono tabular-nums block mt-0.5">
                          {formatCurrency(pay.netPay)}
                        </span>
                        {pay.paidDate && (
                          <span className="text-[11px] text-slate-500 dark:text-slate-400 block mt-1">
                            Dibayar tgl{" "}
                            {new Date(pay.paidDate).toLocaleDateString("id-ID", {
                              timeZone: DEFAULT_STORE_TIMEZONE,
                            })}
                          </span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setSelectedPayslip(pay)}
                      className="w-full py-2.5 px-3 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-xs font-bold transition-all shadow-sm shadow-brand-600/20 flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>Lihat &amp; Unduh Slip Gaji</span>
                    </button>
                  </div>
                );
              })}
            </div>

            {payslips.length > maxVisible && (
              <div className="flex justify-center pt-1">
                <button
                  type="button"
                  onClick={() => setShowAll((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                >
                  {showAll ? (
                    <>
                      <ChevronUp className="w-3.5 h-3.5" />
                      <span>Tampilkan Ringkas</span>
                    </>
                  ) : (
                    <>
                      <ChevronDown className="w-3.5 h-3.5" />
                      <span>Lihat Semua ({payslips.length})</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        )}
      </motion.div>

      <AnimatePresence>
        {selectedPayslip && (
          <PayslipModal
            key={selectedPayslip.id}
            payroll={selectedPayslip}
            onClose={() => setSelectedPayslip(null)}
          />
        )}
      </AnimatePresence>
    </>
  );
};
