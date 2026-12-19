import React from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "motion/react";
import { CheckCircle2, Clock, Info, Plus, RotateCcw, Trash2, X } from "lucide-react";
import type { ShiftDefinition } from "../../types";
import { CustomSelect } from "../common/CustomSelect";

interface ShiftConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  shiftDefsForm: ShiftDefinition[];
  onSubmit: (e: React.FormEvent) => void;
  onResetDefaults: () => void;
  onAddCustomShift: () => void;
  onRemoveCustomShift: (id: string) => void;
  onUpdateShiftField: (idx: number, field: keyof ShiftDefinition, value: unknown) => void;
}

export const ShiftConfigModal: React.FC<ShiftConfigModalProps> = ({
  isOpen,
  onClose,
  shiftDefsForm,
  onSubmit,
  onResetDefaults,
  onAddCustomShift,
  onRemoveCustomShift,
  onUpdateShiftField,
}) => {
  if (typeof document === "undefined") return null;

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="hr-shift-config-modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: "easeOut" }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex justify-center items-start sm:items-center bg-slate-950/60 backdrop-blur-xs p-3 sm:p-6 overflow-y-auto"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ type: "spring", damping: 28, stiffness: 360 }}
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-3xl shadow-2xl w-full max-w-3xl overflow-hidden max-h-[85vh] sm:max-h-[88vh] flex flex-col my-auto border border-slate-100 dark:border-slate-700/80"
          >
            <div className="px-6 py-5 bg-brand-gradient text-white flex justify-between items-center shrink-0">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-2xl bg-white/15 text-white border border-white/25">
                  <Clock className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-black tracking-tight">
                    Pengaturan Master Shift &amp; Jam Operasional
                  </h3>
                  <p className="text-xs text-brand-100 mt-0.5">
                    Sesuaikan jam mulai/selesai, toleransi keterlambatan, dan buat shift baru untuk kedai kopi Anda.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white/80 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={onSubmit}
              className="flex-1 overflow-y-auto custom-scrollbar p-6 space-y-6"
            >
              <div className="bg-brand-50/70 dark:bg-brand-500/15 border border-brand-100 dark:border-brand-500/30 rounded-2xl p-4 text-xs text-brand-950 dark:text-brand-100 flex items-start gap-3">
                <Info className="w-4 h-4 text-brand-600 dark:text-brand-300 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-semibold text-brand-900 dark:text-brand-200">
                    Petunjuk Konfigurasi Shift &amp; Jam Kerja:
                  </p>
                  <p className="leading-relaxed text-brand-800 dark:text-brand-100/90">
                    • <strong>Jam Mulai &amp; Selesai:</strong> Digunakan untuk acuan absensi (Clock-in/out) dan jadwal kerja tim operasional.
                  </p>
                  <p className="leading-relaxed text-brand-800 dark:text-brand-100/90">
                    • <strong>Toleransi Keterlambatan:</strong> Waktu toleransi (menit). Jika toleransi 15 menit pada shift 07:00, maka kehadiran di atas 07:15 akan otomatis ditandai terlambat.
                  </p>
                  <p className="leading-relaxed text-brand-800 dark:text-brand-100/90">
                    • <strong>Jam Kerja Flat (8 Jam):</strong> Standar kerja harian tanpa hitung lembur otomatis. Lembur diinput manual di slip gaji jika disetujui Manajer.
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Daftar Shift Kerja Aktif ({shiftDefsForm.length})
                  </h4>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={onResetDefaults}
                      className="text-xs font-bold text-slate-500 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 transition-colors flex items-center gap-1 px-2.5 py-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Reset Default</span>
                    </button>
                    <button
                      type="button"
                      onClick={onAddCustomShift}
                      className="text-xs font-bold bg-brand-600 hover:bg-brand-700 text-white transition-colors flex items-center gap-1.5 px-3 py-1.5 rounded-xl shadow-xs cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Tambah Shift</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-3">
                  {shiftDefsForm.map((s, idx) => {
                    const isCore = s.id === "PAGI" || s.id === "MIDDLE" || s.id === "SORE";
                    return (
                      <div
                        key={s.id}
                        className={`p-4 rounded-2xl border transition-all ${
                          s.isActive !== false
                            ? "bg-white dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 shadow-2xs hover:border-brand-300"
                            : "bg-slate-50/70 dark:bg-slate-900 border-slate-200 dark:border-slate-800 opacity-60"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3 mb-3 pb-3 border-b border-slate-100 dark:border-slate-700">
                          <div className="flex items-center gap-3">
                            <label className="flex items-center gap-2 cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={s.isActive !== false}
                                onChange={(e) =>
                                  onUpdateShiftField(idx, "isActive", e.target.checked)
                                }
                                className="w-4 h-4 rounded text-brand-600 focus:ring-brand-500"
                              />
                              <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                                {s.isActive !== false ? "Aktif di Jadwal" : "Dinonaktifkan"}
                              </span>
                            </label>
                            <span className="text-[10px] px-2 py-0.5 rounded font-mono font-bold bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-200">
                              ID: {s.id}
                            </span>
                          </div>

                          <div className="flex items-center gap-2">
                            <CustomSelect
                              value={s.color || "brand"}
                              onChange={(val) => onUpdateShiftField(idx, "color", val)}
                              options={[
                                { value: "emerald", label: "Emerald (Pagi)" },
                                { value: "sky", label: "Sky (Middle)" },
                                { value: "amber", label: "Amber (Sore)" },
                                { value: "violet", label: "Violet (Khusus)" },
                                { value: "brand", label: "Brand (Malam)" },
                              ]}
                              buttonClassName="text-xs font-semibold py-1 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
                            />

                            {!isCore && (
                              <button
                                type="button"
                                onClick={() => onRemoveCustomShift(s.id)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-colors cursor-pointer"
                                title="Hapus Shift Kustom"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                          <div>
                            <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                              Nama Label Shift
                            </label>
                            <input
                              type="text"
                              value={s.name}
                              onChange={(e) => onUpdateShiftField(idx, "name", e.target.value)}
                              required
                              className="w-full px-3 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-xl focus:ring-2 focus:ring-brand-500 font-semibold text-slate-800 dark:text-slate-100"
                              placeholder="cth: Shift Pagi"
                            />
                          </div>

                          <div>
                            <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                              Jam Mulai
                            </label>
                            <input
                              type="time"
                              value={s.startTime}
                              onChange={(e) =>
                                onUpdateShiftField(idx, "startTime", e.target.value)
                              }
                              required
                              className="w-full px-3 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-xl focus:ring-2 focus:ring-brand-500 font-semibold text-slate-800 dark:text-slate-100"
                            />
                          </div>

                          <div>
                            <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                              Jam Selesai
                            </label>
                            <input
                              type="time"
                              value={s.endTime}
                              onChange={(e) => onUpdateShiftField(idx, "endTime", e.target.value)}
                              required
                              className="w-full px-3 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-xl focus:ring-2 focus:ring-brand-500 font-semibold text-slate-800 dark:text-slate-100"
                            />
                          </div>

                          <div>
                            <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                              Toleransi Telat (Menit)
                            </label>
                            <input
                              type="number"
                              min="0"
                              max="120"
                              value={s.lateToleranceMinutes ?? 15}
                              onChange={(e) =>
                                onUpdateShiftField(
                                  idx,
                                  "lateToleranceMinutes",
                                  Math.max(0, parseInt(e.target.value) || 0)
                                )
                              }
                              required
                              className="w-full px-3 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-xl focus:ring-2 focus:ring-brand-500 font-semibold text-slate-800 dark:text-slate-100 tabular-nums"
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold transition-colors cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="px-6 py-2.5 bg-brand-600 hover:bg-brand-700 text-white text-xs font-bold rounded-xl transition-all shadow-xs flex items-center gap-2 cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Simpan Pengaturan Shift</span>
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
