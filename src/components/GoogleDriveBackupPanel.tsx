import React, { useCallback, useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudOff,
  Copy,
  ExternalLink,
  FolderOpen,
  History,
  Loader2,
  RefreshCw,
  Save,
  ShieldCheck,
  Unlink,
  AlertCircle,
} from "lucide-react";
import { authFetch } from "../utils/authHeaders";
import { toast } from "../context/ToastContext";
import { DEFAULT_STORE_TIMEZONE } from "../utils/dateUtils";
import { CustomSelect } from "./common/CustomSelect";
import { ConfirmModal } from "./common/ConfirmModal";

interface DriveBackupHistoryEntry {
  at: string;
  status: "SUCCESS" | "FAILED";
  trigger: "SCHEDULED" | "MANUAL";
  fileName?: string;
  fileUrl?: string;
  sizeBytes?: number;
  error?: string;
}

interface DriveBackupClientStatus {
  enabled: boolean;
  isConnected: boolean;
  hasClientCredentials: boolean;
  usingEnvCredentials: boolean;
  clientIdPreview: string;
  scheduleHourWita: number;
  retentionDays: number;
  folderName: string;
  folderId: string | null;
  connectedAt: string | null;
  lastBackupAt: string | null;
  lastBackupDateWita: string | null;
  lastBackupStatus: "SUCCESS" | "FAILED" | null;
  lastBackupFileName: string | null;
  lastBackupFileUrl: string | null;
  lastBackupSizeBytes: number | null;
  lastBackupError: string | null;
  lastRetentionDeleted: number | null;
  history: DriveBackupHistoryEntry[];
  redirectUri: string;
}

function formatBytesReadable(bytes?: number | null): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "-";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTimeWita(iso?: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString("id-ID", {
    timeZone: DEFAULT_STORE_TIMEZONE,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, h) => ({
  value: String(h),
  label: `${String(h).padStart(2, "0")}:00 WITA${h === 2 ? " (Disarankan)" : ""}`,
}));

const RETENTION_OPTIONS = [
  { value: "7", label: "7 Arsip Terakhir (~1 minggu)" },
  { value: "14", label: "14 Arsip Terakhir (~2 minggu)" },
  { value: "30", label: "30 Arsip Terakhir (~1 bulan)" },
  { value: "60", label: "60 Arsip Terakhir (~2 bulan)" },
  { value: "90", label: "90 Arsip Terakhir (~3 bulan)" },
];

export const GoogleDriveBackupPanel: React.FC = () => {
  const [status, setStatus] = useState<DriveBackupClientStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [confirmDisconnectOpen, setConfirmDisconnectOpen] = useState(false);

  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [folderName, setFolderName] = useState("Julia's ERP Backups");
  const [scheduleHourWita, setScheduleHourWita] = useState("2");
  const [retentionDays, setRetentionDays] = useState("30");
  const [enabled, setEnabled] = useState(false);

  const applyStatus = useCallback((next: DriveBackupClientStatus) => {
    setStatus(next);
    setFolderName(next.folderName || "Julia's ERP Backups");
    setScheduleHourWita(String(next.scheduleHourWita ?? 2));
    setRetentionDays(String(next.retentionDays ?? 30));
    setEnabled(Boolean(next.enabled));
  }, []);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await authFetch("/api/admin/google-drive/status");
      if (!res.ok) return;
      const data: DriveBackupClientStatus = await res.json();
      applyStatus(data);
    } catch {
      // Abaikan error load awal
    } finally {
      setIsLoading(false);
    }
  }, [applyStatus]);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === "google-drive-oauth-result") {
        if (event.data.success) {
          toast.success(event.data.message || "Google Drive berhasil terhubung.");
        } else {
          toast.error(event.data.message || "Gagal menghubungkan Google Drive.");
        }
        void fetchStatus();
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [fetchStatus]);

  const handleSaveConfig = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setIsSaving(true);
    try {
      const res = await authFetch("/api/admin/google-drive/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled,
          scheduleHourWita: Number(scheduleHourWita),
          retentionDays: Number(retentionDays),
          folderName: folderName.trim() || "Julia's ERP Backups",
          ...(clientId.trim() ? { clientId: clientId.trim() } : {}),
          ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Gagal menyimpan konfigurasi Google Drive.");
      }
      applyStatus(data);
      setClientId("");
      setClientSecret("");
      toast.success("Konfigurasi Backup Google Drive berhasil disimpan.");
    } catch (err: any) {
      toast.error(err?.message || "Gagal menyimpan konfigurasi Google Drive.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleConnect = async () => {
    setIsConnecting(true);
    try {
      // Simpan kredensial dulu jika user baru mengetiknya
      if (clientId.trim() || clientSecret.trim()) {
        const saveRes = await authFetch("/api/admin/google-drive/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            folderName: folderName.trim() || "Julia's ERP Backups",
            scheduleHourWita: Number(scheduleHourWita),
            retentionDays: Number(retentionDays),
            ...(clientId.trim() ? { clientId: clientId.trim() } : {}),
            ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
          }),
        });
        if (!saveRes.ok) {
          const saveErr = await saveRes.json().catch(() => ({}));
          throw new Error(saveErr?.error || "Gagal menyimpan kredensial sebelum otorisasi.");
        }
        setClientId("");
        setClientSecret("");
      }

      const res = await authFetch("/api/admin/google-drive/auth-url", { method: "POST" });
      const data = await res.json();
      if (!res.ok || !data?.authUrl) {
        throw new Error(data?.error || "Gagal membuka halaman otorisasi Google.");
      }

      const popup = window.open(
        data.authUrl,
        "google_drive_oauth",
        "width=520,height=660,menubar=no,toolbar=no,status=no"
      );
      if (!popup) {
        window.location.href = data.authUrl;
      } else {
        toast.info("Selesaikan izin Google Drive di jendela popup yang terbuka.");
      }
    } catch (err: any) {
      toast.error(err?.message || "Gagal memulai otorisasi Google Drive.");
    } finally {
      setIsConnecting(false);
    }
  };

  const handleBackupNow = async () => {
    setIsBackingUp(true);
    try {
      const res = await authFetch("/api/admin/google-drive/backup-now", { method: "POST" });
      const data = await res.json();
      if (data?.status) {
        applyStatus(data.status);
      }
      if (!res.ok) {
        throw new Error(data?.error || "Backup manual ke Google Drive gagal.");
      }
      toast.success(
        `Backup berhasil diunggah (${data.status?.lastBackupFileName || "file.json.gz"}).`
      );
    } catch (err: any) {
      toast.error(err?.message || "Gagal menjalankan backup manual.");
    } finally {
      setIsBackingUp(false);
    }
  };

  const handleDisconnect = async () => {
    setIsDisconnecting(true);
    try {
      const res = await authFetch("/api/admin/google-drive/disconnect", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Gagal memutuskan koneksi Google Drive.");
      }
      applyStatus(data);
      toast.info("Koneksi Google Drive telah diputuskan.");
    } catch (err: any) {
      toast.error(err?.message || "Gagal memutuskan koneksi Google Drive.");
    } finally {
      setIsDisconnecting(false);
      setConfirmDisconnectOpen(false);
    }
  };

  const handleCopyRedirectUri = async () => {
    if (!status?.redirectUri) return;
    try {
      await navigator.clipboard.writeText(status.redirectUri);
      toast.success("Redirect URI berhasil disalin.");
    } catch {
      toast.warning("Gagal menyalin otomatis. Silakan salin manual dari kotak.");
    }
  };

  const isConnected = Boolean(status?.isConnected);
  const canConnect = Boolean(
    status?.hasClientCredentials || (clientId.trim() && clientSecret.trim())
  );

  return (
    <>
      <div className="bg-white dark:bg-slate-900 rounded-3xl shadow-coffee-sm border border-slate-200/90 dark:border-slate-800 p-5 sm:p-6 space-y-5">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-2xl bg-brand-50 dark:bg-brand-500/15 border border-brand-200/70 dark:border-brand-500/30 text-brand-600 dark:text-brand-300 flex items-center justify-center shrink-0">
              <Cloud className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-black text-slate-900 dark:text-slate-100">
                Backup Otomatis ke Google Drive (OAuth2)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Gratis &amp; aman memakai izin terbatas <code className="font-mono text-[11px] px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800">drive.file</code> (hanya dapat mengelola file backup buatan aplikasi).
              </p>
            </div>
          </div>

          <span
            className={`self-start sm:self-auto inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${
              isConnected
                ? "bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200/80 dark:border-emerald-500/30"
                : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700"
            }`}
          >
            {isConnected ? <CheckCircle2 className="w-3.5 h-3.5" /> : <CloudOff className="w-3.5 h-3.5" />}
            <span>{isConnected ? (status?.enabled ? "Terhubung & Otomatis Aktif" : "Terhubung (Manual)") : "Belum Terhubung"}</span>
          </span>
        </div>

        {isLoading ? (
          <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin text-brand-600 dark:text-brand-300" />
            <span>Memuat status backup Google Drive...</span>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Ringkasan Backup Terakhir */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3.5 rounded-2xl bg-slate-50/90 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                  Backup Terakhir
                </span>
                <p className="text-xs font-bold text-slate-900 dark:text-slate-100 mt-1">
                  {status?.lastBackupAt ? formatDateTimeWita(status.lastBackupAt) : "Belum pernah"}
                </p>
                {status?.lastBackupStatus === "FAILED" && status.lastBackupError && (
                  <p className="text-[11px] text-rose-600 dark:text-rose-300 mt-1 line-clamp-2">
                    {status.lastBackupError}
                  </p>
                )}
              </div>

              <div className="p-3.5 rounded-2xl bg-slate-50/90 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                  File &amp; Ukuran (.json.gz)
                </span>
                <div className="flex items-center gap-2 mt-1">
                  <p className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                    {status?.lastBackupFileName || "-"}
                  </p>
                  {status?.lastBackupFileUrl && (
                    <a
                      href={status.lastBackupFileUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-brand-600 dark:text-brand-300 hover:underline shrink-0"
                      title="Buka di Google Drive"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                  {formatBytesReadable(status?.lastBackupSizeBytes)}
                </p>
              </div>

              <div className="p-3.5 rounded-2xl bg-slate-50/90 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                  Folder &amp; Retensi
                </span>
                <p className="text-xs font-bold text-slate-900 dark:text-slate-100 mt-1 flex items-center gap-1.5 truncate">
                  <FolderOpen className="w-3.5 h-3.5 text-brand-600 dark:text-brand-300 shrink-0" />
                  <span className="truncate">{status?.folderName || "Julia's ERP Backups"}</span>
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                  Simpan maks. {status?.retentionDays || 30} arsip terbaru
                </p>
              </div>
            </div>

            {/* Panduan Setup Google Cloud Console */}
            <div className="rounded-2xl border border-brand-200/70 dark:border-brand-500/30 bg-brand-50/50 dark:bg-brand-500/10 overflow-hidden">
              <button
                type="button"
                onClick={() => setShowGuide((prev) => !prev)}
                className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left cursor-pointer"
              >
                <span className="text-xs font-bold text-brand-900 dark:text-brand-200 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-brand-600 dark:text-brand-300 shrink-0" />
                  <span>Panduan Cepat Setup Google Cloud Console (100% Gratis, ~5 Menit)</span>
                </span>
                {showGuide ? (
                  <ChevronUp className="w-4 h-4 text-brand-600 dark:text-brand-300 shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-brand-600 dark:text-brand-300 shrink-0" />
                )}
              </button>

              <AnimatePresence>
                {showGuide && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.18, ease: "easeOut" }}
                    className="overflow-hidden"
                  >
                    <div className="px-4 pb-4 space-y-2.5 text-xs text-slate-700 dark:text-slate-200 border-t border-brand-200/50 dark:border-brand-500/20 pt-3">
                      <ol className="list-decimal list-inside space-y-1.5 leading-relaxed">
                        <li>
                          Buka <strong>console.cloud.google.com</strong> → buat Project baru (tanpa billing/kartu kredit).
                        </li>
                        <li>
                          Masuk <strong>APIs &amp; Services → Library</strong> → cari &amp; klik <strong>Enable</strong> pada <strong>Google Drive API</strong>.
                        </li>
                        <li>
                          Masuk <strong>Google Auth Platform / OAuth Consent Screen</strong> → pilih <strong>External</strong> → isi nama aplikasi &amp; email → lalu ubah status ke <strong>In Production</strong> (agar Refresh Token tidak kedaluwarsa tiap 7 hari).
                        </li>
                        <li>
                          Masuk <strong>Credentials → Create Credentials → OAuth client ID → Web application</strong> → tambahkan <strong>Authorized redirect URI</strong> persis di bawah ini:
                        </li>
                      </ol>

                      <div className="flex items-center gap-2 p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                        <code className="text-[11px] font-mono text-slate-800 dark:text-slate-200 truncate flex-1">
                          {status?.redirectUri || `${window.location.origin}/api/admin/google-drive/callback`}
                        </code>
                        <button
                          type="button"
                          onClick={handleCopyRedirectUri}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-[11px] font-bold shrink-0 cursor-pointer"
                        >
                          <Copy className="w-3 h-3" />
                          <span>Salin</span>
                        </button>
                      </div>

                      <p className="text-[11px] text-slate-600 dark:text-slate-300">
                        5. Salin <strong>Client ID</strong> &amp; <strong>Client Secret</strong> ke form di bawah (atau pasang di env Railway <code className="font-mono">GOOGLE_DRIVE_CLIENT_ID</code> &amp; <code className="font-mono">GOOGLE_DRIVE_CLIENT_SECRET</code>), lalu klik <strong>Hubungkan Google Drive</strong>.
                      </p>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Form Konfigurasi */}
            <form onSubmit={handleSaveConfig} className="space-y-4">
              {status?.usingEnvCredentials ? (
                <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-500/15 border border-emerald-200/70 dark:border-emerald-500/30 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  <span>
                    Kredensial OAuth2 dibaca otomatis dari Environment Variable Railway (<code className="font-mono">{status.clientIdPreview}</code>).
                  </span>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                      Google OAuth Client ID
                    </label>
                    <input
                      type="text"
                      value={clientId}
                      onChange={(e) => setClientId(e.target.value)}
                      placeholder={status?.clientIdPreview || "xxxx.apps.googleusercontent.com"}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/30"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                      Google OAuth Client Secret
                    </label>
                    <input
                      type="password"
                      value={clientSecret}
                      onChange={(e) => setClientSecret(e.target.value)}
                      placeholder={status?.hasClientCredentials ? "•••••••• (sudah tersimpan)" : "GOCSPX-..."}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/30"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                    Nama Folder di Drive
                  </label>
                  <input
                    type="text"
                    value={folderName}
                    onChange={(e) => setFolderName(e.target.value)}
                    placeholder="Julia's ERP Backups"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/30"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                    Jadwal Backup Harian
                  </label>
                  <CustomSelect
                    value={scheduleHourWita}
                    onChange={setScheduleHourWita}
                    options={HOUR_OPTIONS}
                    buttonClassName="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                    Batas Simpan Arsip
                  </label>
                  <CustomSelect
                    value={retentionDays}
                    onChange={setRetentionDays}
                    options={RETENTION_OPTIONS}
                    buttonClassName="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold"
                  />
                </div>
              </div>

              {isConnected && (
                <label className="flex items-center gap-2.5 p-3 rounded-xl bg-slate-50/90 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    className="w-4 h-4 accent-brand-600 rounded"
                  />
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Aktifkan backup otomatis harian setiap pukul {String(scheduleHourWita).padStart(2, "0")}:00 WITA
                  </span>
                </label>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="submit"
                  disabled={isSaving}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 text-xs font-bold transition-colors cursor-pointer disabled:opacity-60"
                >
                  {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  <span>Simpan Konfigurasi</span>
                </button>

                {!isConnected ? (
                  <button
                    type="button"
                    disabled={!canConnect || isConnecting}
                    onClick={handleConnect}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-bold shadow-sm shadow-brand-600/20 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {isConnecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cloud className="w-3.5 h-3.5" />}
                    <span>Hubungkan Google Drive</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={isBackingUp}
                      onClick={handleBackupNow}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-bold shadow-sm shadow-brand-600/20 transition-colors cursor-pointer disabled:opacity-60"
                    >
                      {isBackingUp ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                      <span>{isBackingUp ? "Mengunggah..." : "Backup Sekarang"}</span>
                    </button>

                    <button
                      type="button"
                      disabled={isDisconnecting}
                      onClick={() => setConfirmDisconnectOpen(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-100 dark:hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 text-xs font-bold transition-colors cursor-pointer"
                    >
                      <Unlink className="w-3.5 h-3.5" />
                      <span>Putuskan</span>
                    </button>
                  </>
                )}
              </div>
            </form>

            {/* Riwayat Backup Terbaru */}
            {status && status.history.length > 0 && (
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5" />
                  <span>Riwayat Backup Terbaru</span>
                </p>
                <div className="space-y-1.5">
                  {status.history.slice(0, 5).map((entry, idx) => (
                    <div
                      key={`${entry.at}-${idx}`}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50/90 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700 text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {entry.status === "SUCCESS" ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-300 shrink-0" />
                        ) : (
                          <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-300 shrink-0" />
                        )}
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {formatDateTimeWita(entry.at)}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200/70 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
                          {entry.trigger === "SCHEDULED" ? "Otomatis" : "Manual"}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {entry.status === "SUCCESS" ? (
                          <>
                            <span className="truncate max-w-[180px]">{entry.fileName}</span>
                            <span>{formatBytesReadable(entry.sizeBytes)}</span>
                            {entry.fileUrl && (
                              <a
                                href={entry.fileUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-brand-600 dark:text-brand-300 hover:underline"
                                title="Buka file di Google Drive"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            )}
                          </>
                        ) : (
                          <span className="text-rose-600 dark:text-rose-300 truncate max-w-[260px]">
                            {entry.error || "Gagal"}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <ConfirmModal
        isOpen={confirmDisconnectOpen}
        variant="warning"
        title="Putuskan Koneksi Google Drive?"
        message="Backup otomatis harian akan berhenti sampai Anda menghubungkan akun Google Drive kembali. File backup yang sudah tersimpan di Drive tidak akan terhapus."
        confirmLabel="Ya, Putuskan"
        cancelLabel="Batal"
        onConfirm={handleDisconnect}
        onCancel={() => setConfirmDisconnectOpen(false)}
      />
    </>
  );
};
