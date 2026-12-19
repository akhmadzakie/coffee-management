import React from "react";
import { motion, AnimatePresence } from "motion/react";
import { AlertTriangle, Check, X } from "lucide-react";
import type { Ingredient } from "../../types";
import { formatCurrency } from "../../utils/format";
import { CustomSelect } from "../common/CustomSelect";
import { CurrencyInput } from "../common/CurrencyInput";

export interface WasteReasonOption {
  id: string;
  label: string;
  desc: string;
}

export interface UnitConversionSummary {
  hasConversion: boolean;
  purchaseUnit: string;
  conversionFactor: number;
}

interface InventoryQuickWasteModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (e: React.FormEvent) => void;
  accessibleIngredients: Ingredient[];
  allIngredients: Ingredient[];
  wasteIngredientId: string;
  setWasteIngredientId: (id: string) => void;
  wasteQuantity: number;
  setWasteQuantity: (qty: number) => void;
  wasteUnitMode: "BASE" | "PURCHASE";
  setWasteUnitMode: (mode: "BASE" | "PURCHASE") => void;
  wasteReason: string;
  setWasteReason: (reason: string) => void;
  wasteCustomNote: string;
  setWasteCustomNote: (note: string) => void;
  wasteReasons: WasteReasonOption[];
  getUnitConversion: (ing: Ingredient) => UnitConversionSummary;
}

export const InventoryQuickWasteModal: React.FC<InventoryQuickWasteModalProps> = ({
  isOpen,
  onClose,
  onSubmit,
  accessibleIngredients,
  allIngredients,
  wasteIngredientId,
  setWasteIngredientId,
  wasteQuantity,
  setWasteQuantity,
  wasteUnitMode,
  setWasteUnitMode,
  wasteReason,
  setWasteReason,
  wasteCustomNote,
  setWasteCustomNote,
  wasteReasons,
  getUnitConversion,
}) => {
  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="quick-waste-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs flex justify-center items-start sm:items-center p-3 sm:p-6 z-50 overflow-y-auto"
        >
          <motion.div
            key="quick-waste-card"
            initial={{ opacity: 0, scale: 0.92, y: 15 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.92, y: 15 }}
            transition={{ type: "spring", damping: 25, stiffness: 350 }}
            className="bg-white dark:bg-slate-900 rounded-3xl shadow-2xl w-full max-w-md overflow-hidden border border-slate-200/90 dark:border-slate-800 my-auto max-h-[90dvh] sm:max-h-[88vh] flex flex-col"
          >
            <div className="shrink-0 flex justify-between items-center p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 bg-rose-50/60 dark:bg-rose-500/15">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-2xl bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 flex items-center justify-center shrink-0 border border-rose-200 dark:border-rose-500/30 shadow-2xs">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 tracking-tight">
                    Catat Waste / Bahan Rusak
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Pencatatan cepat kalibrasi, racikan salah, atau bahan kedaluwarsa.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-700 rounded-full transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={onSubmit} className="flex flex-col flex-1 min-h-0 text-xs">
              <div className="flex-1 overflow-y-auto custom-scrollbar p-4 sm:p-5 space-y-4">
                <div>
                  <label className="block font-bold text-slate-800 dark:text-slate-200 mb-1">
                    Pilih Bahan Baku <span className="text-rose-500">*</span>
                  </label>
                  <CustomSelect
                    required
                    value={wasteIngredientId}
                    onChange={(val) => {
                      setWasteIngredientId(val);
                      setWasteUnitMode("BASE");
                    }}
                    options={accessibleIngredients.map((ing) => ({
                      value: ing.id,
                      label: `${ing.name} (Stok: ${ing.currentStock.toLocaleString("id-ID")} ${ing.unit})`,
                    }))}
                    buttonClassName="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-medium text-base sm:text-xs text-slate-900 dark:text-slate-100"
                  />
                </div>

                {(() => {
                  const currentIng = allIngredients.find((i) => i.id === wasteIngredientId);
                  const conv = currentIng ? getUnitConversion(currentIng) : null;
                  const hasConv = conv?.hasConversion;

                  return (
                    <div className="space-y-2">
                      <div className="flex justify-between items-center">
                        <label className="font-bold text-slate-800 dark:text-slate-200">
                          Jumlah Bahan Terbuang <span className="text-rose-500">*</span>
                        </label>

                        {hasConv && conv && (
                          <div className="flex gap-1 p-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg text-[10px] font-bold border border-slate-200/60 dark:border-slate-700">
                            <button
                              type="button"
                              onClick={() => setWasteUnitMode("BASE")}
                              className={`px-2 py-0.5 rounded-md transition-all cursor-pointer ${
                                wasteUnitMode === "BASE"
                                  ? "bg-brand-600 text-white shadow-xs"
                                  : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                              }`}
                            >
                              {currentIng?.unit} (Resep)
                            </button>
                            <button
                              type="button"
                              onClick={() => setWasteUnitMode("PURCHASE")}
                              className={`px-2 py-0.5 rounded-md transition-all cursor-pointer ${
                                wasteUnitMode === "PURCHASE"
                                  ? "bg-brand-600 text-white shadow-xs"
                                  : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                              }`}
                            >
                              {conv.purchaseUnit} (Kemasan)
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <CurrencyInput
                          allowDecimals
                          emptyWhenZero
                          required
                          value={wasteQuantity}
                          onValueChange={(_, num) => setWasteQuantity(Math.max(0, num))}
                          className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono tabular-nums font-bold text-base sm:text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all"
                          placeholder="0"
                        />
                        <span className="font-bold text-slate-700 dark:text-slate-200 shrink-0 text-xs px-2.5 py-2.5 bg-slate-100 dark:bg-slate-800 rounded-xl border border-slate-200/80 dark:border-slate-700">
                          {hasConv && conv && wasteUnitMode === "PURCHASE"
                            ? conv.purchaseUnit
                            : currentIng?.unit || "unit"}
                        </span>
                      </div>

                      {hasConv && conv && wasteUnitMode === "PURCHASE" && wasteQuantity > 0 && (
                        <div className="p-2.5 bg-slate-50 dark:bg-slate-800/70 rounded-xl border border-slate-200/80 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300 flex justify-between items-center">
                          <span>Konversi Satuan:</span>
                          <span className="font-mono tabular-nums font-bold text-brand-700 dark:text-brand-300">
                            {wasteQuantity.toLocaleString("id-ID")} {conv.purchaseUnit} ={" "}
                            {(wasteQuantity * conv.conversionFactor).toLocaleString("id-ID")}{" "}
                            {currentIng?.unit}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })()}

                <div>
                  <label className="block font-bold text-slate-800 dark:text-slate-200 mb-1.5">
                    Alasan Terstandar <span className="text-rose-500">*</span>
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {wasteReasons.map((r) => {
                      const isSelected = wasteReason === r.id;
                      return (
                        <button
                          type="button"
                          key={r.id}
                          onClick={() => setWasteReason(r.id)}
                          className={`p-2.5 rounded-xl text-left transition-all border cursor-pointer active:scale-95 ${
                            isSelected
                              ? "bg-rose-50 dark:bg-rose-500/15 border-rose-300 dark:border-rose-500/40 ring-2 ring-rose-500/20 text-rose-950 dark:text-rose-200 font-bold shadow-2xs"
                              : "bg-slate-50 dark:bg-slate-800 border-slate-200/80 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200"
                          }`}
                        >
                          <div className="font-bold text-[11px] leading-tight">{r.label}</div>
                          <div className="text-[9px] text-slate-400 mt-0.5 truncate">{r.desc}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {(() => {
                  const currentIng = allIngredients.find((i) => i.id === wasteIngredientId);
                  const conv = currentIng ? getUnitConversion(currentIng) : null;
                  let actualQty = Number(wasteQuantity) || 0;
                  if (wasteUnitMode === "PURCHASE" && conv?.hasConversion) {
                    actualQty = actualQty * conv.conversionFactor;
                  }
                  const unitCost = currentIng?.costPerUnit || 0;
                  const estimatedLoss = Math.round(actualQty * unitCost);

                  return (
                    <div className="p-3.5 rounded-2xl bg-rose-50/70 dark:bg-rose-500/15 border border-rose-200/80 dark:border-rose-500/30 flex items-center justify-between">
                      <div>
                        <span className="text-xs font-bold text-rose-900 dark:text-rose-200 block">
                          Taksiran Nilai Kerugian (Rp)
                        </span>
                        <span className="text-[10px] text-rose-700 dark:text-rose-300 font-mono tabular-nums">
                          {actualQty.toLocaleString("id-ID")} {currentIng?.unit} &times;{" "}
                          {formatCurrency(unitCost)}
                        </span>
                      </div>
                      <span className="text-base sm:text-lg font-black font-mono tabular-nums text-rose-700 dark:text-rose-300">
                        {formatCurrency(estimatedLoss)}
                      </span>
                    </div>
                  );
                })()}

                <div>
                  <label className="block font-bold text-slate-800 dark:text-slate-200 mb-1">
                    Catatan Tambahan (Opsional)
                  </label>
                  <input
                    type="text"
                    value={wasteCustomNote}
                    onChange={(e) => setWasteCustomNote(e.target.value)}
                    placeholder="e.g. Kalibrasi beans gayo pagi, susu overheat saat rush..."
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all"
                  />
                </div>
              </div>

              <div className="shrink-0 px-4 sm:px-5 py-3.5 bg-slate-50/95 dark:bg-slate-800/80 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[44px] px-4 py-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl font-bold cursor-pointer transition-colors"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="min-h-[44px] px-5 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-bold cursor-pointer shadow-xs active:scale-[0.98] transition-all flex items-center gap-1.5"
                >
                  <Check className="w-4 h-4" />
                  <span>Simpan &amp; Potong Stok</span>
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
