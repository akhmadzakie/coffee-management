import React, { useMemo } from "react";
import { motion, AnimatePresence } from "motion/react";
import { AlertTriangle, CalendarClock, ArrowRight, Clock } from "lucide-react";
import { ClosedPeriod, Role, Settings } from "../../types";
import { getLocalDateString } from "../../utils/dateUtils";
import { evaluateBookClosingReminder } from "../../utils/financeMetrics";

interface BookClosingReminderBannerProps {
  settings: Settings;
  closedPeriods: ClosedPeriod[];
  currentRole?: Role | string;
  isReadOnly?: boolean;
  onReviewPreviousPeriod: (previousPeriod: string) => void;
  /** Sembunyikan banner bila pengguna sedang membuka periode bulan lalu yang diingatkan. */
  activeViewingPeriod?: string;
}

const MONTH_NAMES_ID = [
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

function formatPeriodLabelId(period: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(String(period || ""));
  if (!match) return period;
  const year = match[1];
  const monthIdx = Number(match[2]) - 1;
  return `${MONTH_NAMES_ID[monthIdx] || match[2]} ${year}`;
}

export const BookClosingReminderBanner: React.FC<BookClosingReminderBannerProps> = ({
  settings,
  closedPeriods,
  currentRole,
  isReadOnly = false,
  onReviewPreviousPeriod,
  activeViewingPeriod,
}) => {
  const canSeeReminder =
    !isReadOnly &&
    Boolean(currentRole && ["FINANCE", "MANAGER", "SUPER_ADMIN"].includes(currentRole));

  const reminder = useMemo(() => {
    return evaluateBookClosingReminder({
      todayYmd: getLocalDateString(),
      closedPeriods,
      bookClosingDueDay: settings?.bookClosingDueDay,
      enableClosingReminder: settings?.enableClosingReminder,
    });
  }, [closedPeriods, settings?.bookClosingDueDay, settings?.enableClosingReminder]);

  const shouldRender =
    canSeeReminder &&
    reminder.shouldShowBanner &&
    (!activeViewingPeriod || activeViewingPeriod !== reminder.previousPeriod);

  const prevLabel = formatPeriodLabelId(reminder.previousPeriod);
  const isOverdue = reminder.status === "OVERDUE";
  const isDueToday = reminder.status === "DUE_TODAY";

  return (
    <AnimatePresence>
      {shouldRender && (
        <motion.div
          key={`closing-reminder-${reminder.previousPeriod}-${reminder.status}`}
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.2, ease: "easeOut" }}
          className={`p-4 rounded-2xl border shadow-coffee-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            isOverdue
              ? "bg-gradient-to-br from-rose-50/80 via-white to-white dark:from-rose-500/15 dark:via-slate-900 dark:to-slate-900 border-rose-200/90 dark:border-rose-500/30"
              : isDueToday
              ? "bg-gradient-to-br from-amber-50/80 via-white to-white dark:from-amber-500/15 dark:via-slate-900 dark:to-slate-900 border-amber-200/90 dark:border-amber-500/30"
              : "bg-gradient-to-br from-sky-50/70 via-white to-white dark:from-sky-500/15 dark:via-slate-900 dark:to-slate-900 border-sky-200/80 dark:border-sky-500/30"
          }`}
        >
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
                isOverdue
                  ? "bg-rose-100/80 dark:bg-rose-500/20 border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300"
                  : isDueToday
                  ? "bg-amber-100/80 dark:bg-amber-500/20 border-amber-200 dark:border-amber-500/30 text-amber-700 dark:text-amber-300"
                  : "bg-sky-100/80 dark:bg-sky-500/20 border-sky-200 dark:border-sky-500/30 text-sky-700 dark:text-sky-300"
              }`}
            >
              {isOverdue ? (
                <AlertTriangle className="w-5 h-5" />
              ) : isDueToday ? (
                <Clock className="w-5 h-5" />
              ) : (
                <CalendarClock className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  {isOverdue
                    ? `Tutup Buku ${prevLabel} Melewati Jatuh Tempo`
                    : isDueToday
                    ? `Hari Ini Batas Tutup Buku ${prevLabel}`
                    : `Pengingat Tutup Buku ${prevLabel}`}
                </p>
                <span
                  className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border ${
                    isOverdue
                      ? "bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30"
                      : isDueToday
                      ? "bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-500/30"
                      : "bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-500/30"
                  }`}
                >
                  {isOverdue
                    ? `Terlambat ${reminder.daysOverdue} hari`
                    : isDueToday
                    ? `Batas Tgl ${reminder.dueDay}`
                    : `${reminder.daysRemaining} hari lagi`}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                Jadwal tutup buku ditetapkan tiap{" "}
                <strong className="font-semibold text-slate-800 dark:text-slate-100 tabular-nums">
                  tgl {reminder.dueDay}
                </strong>{" "}
                bulan berikutnya. Periksa opname, rekonsiliasi non-tunai, payroll, dan PO sebelum mengunci periode.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onReviewPreviousPeriod(reminder.previousPeriod)}
            className={`shrink-0 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-bold text-white shadow-sm transition-all cursor-pointer active:scale-[0.98] ${
              isOverdue
                ? "bg-rose-600 hover:bg-rose-700 shadow-rose-600/20"
                : "bg-brand-600 hover:bg-brand-700 shadow-brand-600/20"
            }`}
          >
            <span>Review &amp; Tutup Buku</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
