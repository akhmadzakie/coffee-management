import React from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "motion/react";
import { X } from "lucide-react";
import type { CashAccount } from "../../types";
import { CustomDatePicker } from "../common/CustomDatePicker";
import { CustomSelect } from "../common/CustomSelect";
import { CurrencyInput } from "../common/CurrencyInput";

export type CashDistributionKind = "PRIVE" | "CAPITAL_IN" | "INVESTOR";

interface CashDistributionModalProps {
  isOpen: boolean;
  onClose: () => void;
  hasInvestorShare: boolean;
  distKind: CashDistributionKind;
  setDistKind: (kind: CashDistributionKind) => void;
  distDate: string;
  setDistDate: (date: string) => void;
  distAmount: string;
  setDistAmount: (amount: string) => void;
  distAccountId: string;
  setDistAccountId: (accountId: string) => void;
  distRecipient: string;
  setDistRecipient: (recipient: string) => void;
  distNotes: string;
  setDistNotes: (notes: string) => void;
  cashAccounts: CashAccount[];
  onSubmit: (e: React.FormEvent) => void;
}

export const CashDistributionModal: React.FC<CashDistributionModalProps> = ({
  isOpen,
  onClose,
  hasInvestorShare,
  distKind,
  setDistKind,
  distDate,
  setDistDate,
  distAmount,
  setDistAmount,
  distAccountId,
  setDistAccountId,
  distRecipient,
  setDistRecipient,
  distNotes,
  setDistNotes,
  cashAccounts,
  onSubmit,
}) => {
  if (typeof document === "undefined") return null;

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="dist-modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: "easeOut" }}
          onClick={onClose}
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-md flex items-center justify-center p-4"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ type: "spring", damping: 28, stiffness: 360 }}
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-md border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
          >
            <div className="p-5 sm:p-6 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-slate-50/70 dark:bg-slate-800/70">
              <div>
                <h3 className="text-base font-black text-slate-900 dark:text-slate-100">
                  {hasInvestorShare
                    ? "Prive, Setor Modal & Bagi Hasil"
                    : "Prive & Setoran Modal Owner"}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {distKind === "CAPITAL_IN"
                    ? "Menambah saldo kas/bank & Modal Disetor Owner tanpa menggelembungkan Omzet P&L."
                    : "Memotong saldo kas/bank & menghitung Sisa Hak tanpa mengurangi Laba Bersih P&L."}
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={onSubmit} className="p-5 sm:p-6 space-y-4">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                  Jenis Transaksi Modal / Laba
                </label>
                <div className={`grid gap-2 ${hasInvestorShare ? "grid-cols-3" : "grid-cols-2"}`}>
                  <button
                    type="button"
                    onClick={() => setDistKind("PRIVE")}
                    className={`py-2.5 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                      distKind === "PRIVE"
                        ? "bg-brand-600 text-white border-brand-600 shadow-xs"
                        : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700"
                    }`}
                  >
                    Prive Owner
                  </button>
                  <button
                    type="button"
                    onClick={() => setDistKind("CAPITAL_IN")}
                    className={`py-2.5 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                      distKind === "CAPITAL_IN"
                        ? "bg-emerald-600 text-white border-emerald-600 shadow-xs"
                        : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700"
                    }`}
                  >
                    Setoran Modal
                  </button>
                  {hasInvestorShare && (
                    <button
                      type="button"
                      onClick={() => setDistKind("INVESTOR")}
                      className={`py-2.5 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                        distKind === "INVESTOR"
                          ? "bg-sky-600 text-white border-sky-600 shadow-xs"
                          : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700"
                      }`}
                    >
                      Bagi Hasil Investor
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                    Tanggal
                  </label>
                  <CustomDatePicker value={distDate} onChange={(val) => setDistDate(val)} />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                    Nominal (Rp)
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-xs">
                      Rp
                    </span>
                    <CurrencyInput
                      value={distAmount}
                      onValueChange={(raw) => setDistAmount(raw)}
                      placeholder="0"
                      className="w-full pl-9 pr-3 py-2 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/30"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                  {distKind === "CAPITAL_IN"
                    ? "Rekening / Pos Kas Tujuan (Masuk)"
                    : "Rekening / Pos Kas Sumber (Keluar)"}
                </label>
                <CustomSelect
                  value={distAccountId}
                  onChange={setDistAccountId}
                  options={cashAccounts.map((a) => ({
                    value: a.id,
                    label: `${a.name} (${a.type})`,
                  }))}
                  placeholder={
                    distKind === "CAPITAL_IN" ? "Pilih rekening tujuan" : "Pilih rekening sumber"
                  }
                  buttonClassName="w-full px-3 py-2 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold bg-white dark:bg-slate-800"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                  {distKind === "CAPITAL_IN"
                    ? "Nama Penyetor (Opsional)"
                    : "Nama Penerima (Opsional)"}
                </label>
                <input
                  type="text"
                  value={distRecipient}
                  onChange={(e) => setDistRecipient(e.target.value)}
                  placeholder={
                    distKind === "CAPITAL_IN"
                      ? "Mis. Owner Utama"
                      : distKind === "INVESTOR"
                        ? "Mis. Pak Hendra (Investor)"
                        : "Mis. Owner Utama"
                  }
                  className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-700 rounded-xl text-xs bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/30"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                  Catatan / Keperluan (Opsional)
                </label>
                <input
                  type="text"
                  value={distNotes}
                  onChange={(e) => setDistNotes(e.target.value)}
                  placeholder={
                    distKind === "CAPITAL_IN"
                      ? "Mis. Tambahan modal beli mesin kopi / stok awal"
                      : "Mis. Penarikan profit owner periode berjalan"
                  }
                  className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-700 rounded-xl text-xs bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/30"
                />
              </div>

              <div
                className={`p-3 rounded-xl border text-[11px] ${
                  distKind === "CAPITAL_IN"
                    ? "bg-emerald-50/70 dark:bg-emerald-500/15 border-emerald-200/70 dark:border-emerald-500/30 text-emerald-900 dark:text-emerald-200"
                    : "bg-brand-50/70 dark:bg-brand-500/15 border-brand-200/70 dark:border-brand-500/30 text-brand-900 dark:text-brand-200"
                }`}
              >
                {distKind === "CAPITAL_IN" ? (
                  <>
                    Transaksi ini otomatis tercatat sebagai{" "}
                    <strong>Pemasukan Non-Omzet (Modal)</strong> sehingga saldo kas bertambah dan
                    masuk ke hitungan <strong>Total Modal Disetor (ROI)</strong> tanpa mengubah
                    Omzet Penjualan.
                  </>
                ) : (
                  <>
                    Transaksi ini otomatis tercatat sebagai <strong>Non-OPEX</strong> sehingga
                    saldo kas &amp; mutasi bank akurat tanpa menggerus Laba Bersih usaha, serta
                    otomatis mengurangi sisa balik modal Owner.
                  </>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-bold shadow-xs cursor-pointer"
                >
                  {distKind === "CAPITAL_IN"
                    ? "Simpan Setoran Modal"
                    : distKind === "INVESTOR"
                      ? "Simpan Bagi Hasil Investor"
                      : "Simpan Prive Owner"}
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
};
