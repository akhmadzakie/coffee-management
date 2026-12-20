import React, { useMemo, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { AlertTriangle, CloudOff, Clock, ArrowRight, X } from "lucide-react";
import {
  BackupHealthSnapshot,
  evaluateBackupHealthAlert,
} from "../../utils/backupHealth";

interface BackupHealthBannerProps {
  health: BackupHealthSnapshot | null;
  canOpenSettings: boolean;
  onOpenSettings: () => void;
}

export const BackupHealthBanner: React.FC<BackupHealthBannerProps> = ({
  health,
  canOpenSettings,
  onOpenSettings,
}) => {
  const [dismissed, setDismissed] = useState(false);

  const alert = useMemo(() => evaluateBackupHealthAlert(health), [health]);
  const shouldRender = !dismissed && alert.shouldShowBanner;

  const isFailed = alert.severity === "FAILED";
  const isStale = alert.severity === "STALE";

  return (
    <AnimatePresence>
      {shouldRender && (
        <motion.div
          key={`backup-health-${alert.severity}-${alert.badgeLabel}`}
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.2, ease: "easeOut" }}
          className={`p-4 rounded-2xl border shadow-coffee-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            isFailed
              ? "bg-gradient-to-br from-rose-50/80 via-white to-white dark:from-rose-500/15 dark:via-slate-900 dark:to-slate-900 border-rose-200/90 dark:border-rose-500/30"
              : isStale
              ? "bg-gradient-to-br from-amber-50/80 via-white to-white dark:from-amber-500/15 dark:via-slate-900 dark:to-slate-900 border-amber-200/90 dark:border-amber-500/30"
              : "bg-gradient-to-br from-sky-50/70 via-white to-white dark:from-sky-500/15 dark:via-slate-900 dark:to-slate-900 border-sky-200/80 dark:border-sky-500/30"
          }`}
        >
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
                isFailed
                  ? "bg-rose-100/80 dark:bg-rose-500/20 border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300"
                  : isStale
                  ? "bg-amber-100/80 dark:bg-amber-500/20 border-amber-200 dark:border-amber-500/30 text-amber-700 dark:text-amber-300"
                  : "bg-sky-100/80 dark:bg-sky-500/20 border-sky-200 dark:border-sky-500/30 text-sky-700 dark:text-sky-300"
              }`}
            >
              {isFailed ? (
                <AlertTriangle className="w-5 h-5" />
              ) : isStale ? (
                <Clock className="w-5 h-5" />
              ) : (
                <CloudOff className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  {alert.title}
                </p>
                <span
                  className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border tabular-nums ${
                    isFailed
                      ? "bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30"
                      : isStale
                      ? "bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-500/30"
                      : "bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-500/30"
                  }`}
                >
                  {alert.badgeLabel}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                {alert.description}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
            {canOpenSettings ? (
              <button
                type="button"
                onClick={onOpenSettings}
                className={`inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white shadow-sm transition-all cursor-pointer active:scale-[0.98] ${
                  isFailed
                    ? "bg-rose-600 hover:bg-rose-700 shadow-rose-600/20"
                    : "bg-brand-600 hover:bg-brand-700 shadow-brand-600/20"
                }`}
              >
                <span>Atur Backup</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <span className="inline-flex items-center px-3 py-1.5 rounded-xl text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700">
                Minta Super Admin cek Pengaturan
              </span>
            )}
            <button
              type="button"
              onClick={() => setDismissed(true)}
              aria-label="Tutup peringatan backup"
              className="p-2 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
