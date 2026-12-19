import React from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "motion/react";
import { CheckCircle2, Edit3, Info, ShieldCheck, X } from "lucide-react";
import type { DailyAttendance, Employee } from "../../types";
import { calculateWorkDurationHours } from "../../utils/attendanceRecap";
import { CustomSelect } from "../common/CustomSelect";

export type AttendanceCorrectionStatus = "HADIR" | "TERLAMBAT" | "IZIN" | "SAKIT" | "ALPHA";

export interface AttendanceCorrectionFormState {
  status: AttendanceCorrectionStatus;
  clockInTime: string;
  clockOutTime: string;
  overtimeApproved: boolean;
  reason: string;
}

interface AttendanceCorrectionModalProps {
  isOpen: boolean;
  attendance: DailyAttendance | null;
  employees: Employee[];
  getEmployeeName: (employeeId: string) => string;
  correctionForm: AttendanceCorrectionFormState;
  setCorrectionForm: React.Dispatch<React.SetStateAction<AttendanceCorrectionFormState>>;
  managerName: string;
  onClose: () => void;
  onSubmit: (e: React.FormEvent) => void;
}

export const AttendanceCorrectionModal: React.FC<AttendanceCorrectionModalProps> = ({
  isOpen,
  attendance,
  employees,
  getEmployeeName,
  correctionForm,
  setCorrectionForm,
  managerName,
  onClose,
  onSubmit,
}) => {
  if (typeof document === "undefined") return null;

  return createPortal(
    <AnimatePresence>
      {isOpen &&
        attendance &&
        (() => {
          const emp = employees.find((e) => e.id === attendance.employeeId);
          const isPresentStatus =
            correctionForm.status === "HADIR" || correctionForm.status === "TERLAMBAT";
          let previewHours = 0;
          if (isPresentStatus && correctionForm.clockInTime && correctionForm.clockOutTime) {
            const inDate = new Date(`${attendance.date}T${correctionForm.clockInTime}:00+08:00`);
            let outDate = new Date(`${attendance.date}T${correctionForm.clockOutTime}:00+08:00`);
            if (!Number.isNaN(inDate.getTime()) && !Number.isNaN(outDate.getTime())) {
              if (outDate.getTime() < inDate.getTime()) {
                outDate = new Date(outDate.getTime() + 24 * 60 * 60 * 1000);
              }
              previewHours = calculateWorkDurationHours(
                inDate.toISOString(),
                outDate.toISOString()
              );
            }
          }
          const previewOvertime = previewHours > 8 ? Math.round((previewHours - 8) * 10) / 10 : 0;

          return (
            <motion.div
              key="hr-correction-modal-backdrop"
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
                className="bg-white dark:bg-slate-900 rounded-3xl shadow-2xl w-full max-w-lg overflow-hidden border border-slate-200/90 dark:border-slate-700/80 my-auto flex flex-col"
              >
                <div className="px-6 py-4.5 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-amber-50/70 dark:bg-amber-500/15 shrink-0">
                  <div className="flex items-center gap-2.5">
                    <div className="w-10 h-10 rounded-2xl bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 flex items-center justify-center shrink-0 border border-amber-200 dark:border-amber-500/30 shadow-2xs">
                      <Edit3 className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 leading-tight">
                        Koreksi Kehadiran Karyawan
                      </h3>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        Perbaikan jam masuk / pulang lupa clock out dengan catatan Audit Log.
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

                <form onSubmit={onSubmit} className="p-6 space-y-4 text-xs">
                  <div className="p-3.5 bg-slate-50 dark:bg-slate-800/70 rounded-2xl border border-slate-200/80 dark:border-slate-700 flex items-center justify-between">
                    <div>
                      <h4 className="font-bold text-slate-900 dark:text-slate-100 text-sm">
                        {emp?.name || getEmployeeName(attendance.employeeId)}
                      </h4>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {emp?.position || "Staff"} • Tanggal:{" "}
                        <strong className="text-slate-800 dark:text-slate-200">
                          {attendance.date}
                        </strong>
                      </p>
                    </div>
                    <span className="px-2.5 py-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl font-mono font-bold text-slate-700 dark:text-slate-200 text-[11px]">
                      {attendance.status}
                    </span>
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Status Kehadiran <span className="text-rose-500">*</span>
                    </label>
                    <CustomSelect
                      value={correctionForm.status}
                      onChange={(val) =>
                        setCorrectionForm((prev) => ({
                          ...prev,
                          status: val as AttendanceCorrectionStatus,
                        }))
                      }
                      options={[
                        { value: "HADIR", label: "HADIR (Hadir Tepat Waktu)" },
                        { value: "TERLAMBAT", label: "TERLAMBAT (Hadir Melewati Toleransi)" },
                        { value: "IZIN", label: "IZIN (Izin Resmi dengan Surat)" },
                        { value: "SAKIT", label: "SAKIT (Sakit dengan Surat Dokter)" },
                        { value: "ALPHA", label: "ALPHA (Tanpa Keterangan)" },
                      ]}
                      buttonClassName="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-bold text-slate-800 dark:text-slate-100"
                    />
                  </div>

                  {isPresentStatus ? (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                          Jam Masuk (Clock In)
                        </label>
                        <input
                          type="time"
                          value={correctionForm.clockInTime}
                          onChange={(e) =>
                            setCorrectionForm((prev) => ({
                              ...prev,
                              clockInTime: e.target.value,
                            }))
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono font-bold text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                          Jam Pulang (Clock Out)
                        </label>
                        <input
                          type="time"
                          value={correctionForm.clockOutTime}
                          onChange={(e) =>
                            setCorrectionForm((prev) => ({
                              ...prev,
                              clockOutTime: e.target.value,
                            }))
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono font-bold text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="p-3 rounded-2xl bg-amber-50/70 dark:bg-amber-500/15 border border-amber-200/80 dark:border-amber-500/30 text-amber-800 dark:text-amber-200 text-[11px] font-medium flex items-center gap-2">
                      <Info className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                      <span>
                        Status non-hadir ({correctionForm.status}) tidak menghitung jam kerja &amp;
                        lembur.
                      </span>
                    </div>
                  )}

                  <div className="p-3 bg-brand-50/60 dark:bg-brand-500/15 rounded-2xl border border-brand-100 dark:border-brand-500/30 flex items-center justify-between text-xs">
                    <div>
                      <span className="text-slate-600 dark:text-slate-300 font-medium block">
                        Total Durasi Kerja:
                      </span>
                      <strong className="text-brand-950 dark:text-brand-200 font-mono font-extrabold text-sm tabular-nums">
                        {previewHours.toFixed(1)} Jam
                      </strong>
                    </div>
                    {isPresentStatus && previewOvertime > 0 ? (
                      <div className="text-right">
                        <span className="text-amber-800 dark:text-amber-300 font-bold block text-[11px]">
                          Kelebihan Kerja: +{previewOvertime} Jam
                        </span>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer mt-1">
                          <input
                            type="checkbox"
                            checked={correctionForm.overtimeApproved}
                            onChange={(e) =>
                              setCorrectionForm((prev) => ({
                                ...prev,
                                overtimeApproved: e.target.checked,
                              }))
                            }
                            className="rounded border-amber-300 text-amber-600 focus:ring-amber-500 cursor-pointer w-3.5 h-3.5"
                          />
                          <span className="text-[11px] font-bold text-slate-800 dark:text-slate-200">
                            Sahkan Lembur
                          </span>
                        </label>
                      </div>
                    ) : (
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
                        {isPresentStatus ? "Normal 8 Jam" : "Non-Hadir (0 Jam)"}
                      </span>
                    )}
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Alasan / Justifikasi Koreksi <span className="text-rose-500">*</span>
                    </label>
                    <textarea
                      rows={2}
                      required
                      value={correctionForm.reason}
                      onChange={(e) =>
                        setCorrectionForm((prev) => ({ ...prev, reason: e.target.value }))
                      }
                      placeholder="e.g. Lupa clock out saat closing, dikonfirmasi shift leader..."
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all"
                    />
                    <p className="text-[10px] text-slate-400 mt-1">
                      Wajib diisi sebagai bukti audit akuntabilitas bagi Owner dan Auditor.
                    </p>
                  </div>

                  <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700 text-[10px] text-slate-500 dark:text-slate-400 flex items-start gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                    <span>
                      Koreksi ini otomatis mengesahkan absensi (Status: Disahkan) dan merekam aksi
                      penyuntingan ke dalam <strong>Audit Log</strong> dengan nama akun Anda (
                      <strong>{managerName || "Manager"}</strong>).
                    </span>
                  </div>

                  <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={onClose}
                      className="px-4 py-2.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl font-bold cursor-pointer transition-colors"
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      className="px-5 py-2.5 bg-brand-600 hover:bg-brand-700 text-white rounded-xl font-bold cursor-pointer shadow-sm shadow-brand-600/20 active:scale-[0.98] transition-all flex items-center gap-1.5"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Simpan &amp; Sahkan Koreksi</span>
                    </button>
                  </div>
                </form>
              </motion.div>
            </motion.div>
          );
        })()}
    </AnimatePresence>,
    document.body
  );
};
