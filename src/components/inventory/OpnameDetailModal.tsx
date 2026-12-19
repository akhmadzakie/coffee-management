import React from "react";
import { motion, AnimatePresence } from "motion/react";
import { ClipboardList, Edit2, Trash2, X } from "lucide-react";
import type { Ingredient, StockOpname, StockOpnameItem } from "../../types";

interface OpnameDetailModalProps {
  opname: StockOpname | null;
  stockOpnameItems: StockOpnameItem[];
  ingredients: Ingredient[];
  isReadOnly: boolean;
  onClose: () => void;
  onDeleteDraft: (opnameId: string) => void;
  onResumeDraft: (opname: StockOpname) => void;
}

export const OpnameDetailModal: React.FC<OpnameDetailModalProps> = ({
  opname,
  stockOpnameItems,
  ingredients,
  isReadOnly,
  onClose,
  onDeleteDraft,
  onResumeDraft,
}) => {
  return (
    <AnimatePresence>
      {opname && (
        <motion.div
          key="opname-detail-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-50 flex justify-center items-start sm:items-center p-3 sm:p-6 bg-slate-950/60 backdrop-blur-xs overflow-y-auto"
        >
          <motion.div
            key="opname-detail-card"
            initial={{ opacity: 0, scale: 0.92, y: 15 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.92, y: 15 }}
            transition={{ type: "spring", damping: 25, stiffness: 350 }}
            className="my-auto bg-white dark:bg-slate-900 w-full max-w-3xl rounded-3xl shadow-2xl border border-slate-200/90 dark:border-slate-800 overflow-hidden max-h-[85vh] sm:max-h-[88vh] flex flex-col"
          >
            <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50/80 dark:bg-slate-800/70 shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-brand-50 dark:bg-brand-500/15 border border-brand-100 dark:border-brand-500/30 flex items-center justify-center text-brand-600 dark:text-brand-300 shrink-0">
                  <ClipboardList className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-slate-900 dark:text-slate-100 text-sm sm:text-base">
                    Rincian Hasil Stok Opname
                  </h3>
                  <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Audit oleh {opname.createdBy} •{" "}
                    {new Date(opname.date).toLocaleDateString("id-ID", {
                      day: "numeric",
                      month: "long",
                      year: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-full hover:bg-slate-200/60 dark:hover:bg-slate-700 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 sm:p-5 overflow-y-auto custom-scrollbar flex-1 space-y-4">
              {/* DESKTOP/TABLET VIEW */}
              <div className="hidden sm:block overflow-x-auto border border-slate-200 dark:border-slate-700 rounded-2xl">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-bold uppercase text-[10px]">
                      <th className="p-3">Bahan Baku</th>
                      <th className="p-3 text-center">Stok Sistem</th>
                      <th className="p-3 text-center">Stok Fisik Nyata</th>
                      <th className="p-3 text-center">Selisih</th>
                      <th className="p-3">Keterangan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {stockOpnameItems.filter((i) => i.opnameId === opname.id).length === 0 ? (
                      <tr>
                        <td colSpan={5} className="p-8 text-center text-slate-400">
                          <ClipboardList className="w-7 h-7 mx-auto mb-2 text-slate-300 dark:text-slate-600" />
                          <p className="font-semibold text-xs text-slate-600 dark:text-slate-300">
                            Belum ada rincian item tercatat pada sesi ini.
                          </p>
                          <p className="text-[11px] text-slate-400 mt-0.5">
                            Sesi ini mungkin disimpan sebagai draf awal tanpa item.
                          </p>
                        </td>
                      </tr>
                    ) : (
                      stockOpnameItems
                        .filter((i) => i.opnameId === opname.id)
                        .map((item) => {
                          const ing = ingredients.find((i) => i.id === item.ingredientId);
                          return (
                            <tr
                              key={item.id}
                              className="hover:bg-slate-50/70 dark:hover:bg-slate-800/50 transition-colors"
                            >
                              <td className="p-3 font-bold text-slate-900 dark:text-slate-100">
                                {ing ? ing.name : "Bahan Terhapus"}{" "}
                                {ing && (
                                  <span className="text-slate-400 font-normal">({ing.unit})</span>
                                )}
                              </td>
                              <td className="p-3 text-center font-mono tabular-nums text-slate-600 dark:text-slate-300">
                                {item.systemStock.toLocaleString("id-ID")}
                              </td>
                              <td className="p-3 text-center font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">
                                {item.physicalStock.toLocaleString("id-ID")}
                              </td>
                              <td
                                className={`p-3 text-center font-mono tabular-nums font-bold ${
                                  item.difference < 0
                                    ? "text-rose-600 dark:text-rose-400"
                                    : item.difference > 0
                                      ? "text-emerald-600 dark:text-emerald-400"
                                      : "text-slate-500 dark:text-slate-400"
                                }`}
                              >
                                {item.difference > 0
                                  ? `+${item.difference.toLocaleString("id-ID")}`
                                  : item.difference.toLocaleString("id-ID")}
                              </td>
                              <td className="p-3 text-slate-500 dark:text-slate-400">
                                {item.notes || "-"}
                              </td>
                            </tr>
                          );
                        })
                    )}
                  </tbody>
                </table>
              </div>

              {/* MOBILE VIEW */}
              <div className="block sm:hidden divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl overflow-hidden bg-white dark:bg-slate-900">
                {stockOpnameItems.filter((i) => i.opnameId === opname.id).length === 0 ? (
                  <div className="p-6 text-center text-slate-400">
                    <ClipboardList className="w-6 h-6 mx-auto mb-1.5 text-slate-300 dark:text-slate-600" />
                    <p className="font-semibold text-xs text-slate-600 dark:text-slate-300">
                      Belum ada rincian item tercatat.
                    </p>
                  </div>
                ) : (
                  stockOpnameItems
                    .filter((i) => i.opnameId === opname.id)
                    .map((item) => {
                      const ing = ingredients.find((i) => i.id === item.ingredientId);
                      return (
                        <div
                          key={item.id}
                          className="p-3.5 space-y-1.5 hover:bg-slate-50/60 dark:hover:bg-slate-800/40 transition-colors"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-slate-900 dark:text-slate-100 text-xs">
                              {ing ? ing.name : "Bahan Terhapus"}
                            </span>
                            <span
                              className={`font-mono tabular-nums text-xs font-bold ${
                                item.difference < 0
                                  ? "text-rose-600 dark:text-rose-400"
                                  : item.difference > 0
                                    ? "text-emerald-600 dark:text-emerald-400"
                                    : "text-slate-500 dark:text-slate-400"
                              }`}
                            >
                              Selisih:{" "}
                              {item.difference > 0
                                ? `+${item.difference.toLocaleString("id-ID")}`
                                : item.difference.toLocaleString("id-ID")}{" "}
                              {ing?.unit}
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                            <span>
                              Sistem:{" "}
                              <strong className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                                {item.systemStock.toLocaleString("id-ID")}
                              </strong>
                            </span>
                            <span>
                              Fisik Nyata:{" "}
                              <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                                {item.physicalStock.toLocaleString("id-ID")} {ing?.unit}
                              </strong>
                            </span>
                          </div>
                          {item.notes && (
                            <p className="text-[10px] text-slate-400 italic bg-slate-50 dark:bg-slate-800 p-1.5 rounded-lg border border-slate-100 dark:border-slate-700">
                              Catatan: {item.notes}
                            </p>
                          )}
                        </div>
                      );
                    })
                )}
              </div>
            </div>

            <div className="p-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/70 flex flex-wrap justify-between items-center gap-2 shrink-0">
              <div>
                {opname.status === "DRAFT" && !isReadOnly && (
                  <button
                    type="button"
                    onClick={() => onDeleteDraft(opname.id)}
                    className="px-3.5 py-2 bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-100 text-rose-700 dark:text-rose-300 text-xs font-bold rounded-xl cursor-pointer flex items-center gap-1.5 border border-rose-200 dark:border-rose-500/30 transition-all active:scale-95"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Hapus Draf</span>
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                {opname.status === "DRAFT" && !isReadOnly && (
                  <button
                    type="button"
                    onClick={() => onResumeDraft(opname)}
                    className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white text-xs font-bold rounded-xl cursor-pointer flex items-center gap-1.5 shadow-xs transition-all active:scale-95"
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                    <span>Lanjutkan Draf Ini</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  className="px-5 py-2 bg-brand-600 hover:bg-brand-700 text-white text-xs font-bold rounded-xl cursor-pointer transition-colors active:scale-95"
                >
                  Tutup
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
