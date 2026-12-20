export type BackupHealthSeverity = "OK" | "FAILED" | "STALE" | "NOT_CONFIGURED";

export interface BackupHealthSnapshot {
  enabled: boolean;
  isConnected: boolean;
  scheduleHourWita: number;
  lastBackupAt: string | null;
  lastBackupDateWita: string | null;
  lastBackupStatus: "SUCCESS" | "FAILED" | null;
  lastBackupFileName: string | null;
  lastBackupError: string | null;
}

export interface BackupHealthAlert {
  shouldShowBanner: boolean;
  severity: BackupHealthSeverity;
  badgeLabel: string;
  title: string;
  description: string;
  daysSinceLastBackup: number | null;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Pure browser-safe evaluator for automated Google Drive backup health.
 * Never imports Node crypto or server-side backup helpers.
 */
export function evaluateBackupHealthAlert(
  snapshot: BackupHealthSnapshot | null | undefined,
  options: { now?: Date; staleThresholdDays?: number } = {}
): BackupHealthAlert {
  if (!snapshot) {
    return {
      shouldShowBanner: false,
      severity: "OK",
      badgeLabel: "",
      title: "",
      description: "",
      daysSinceLastBackup: null,
    };
  }

  const now = options.now ?? new Date();
  const staleThresholdDays = Math.max(1, Math.round(options.staleThresholdDays ?? 2));

  if (snapshot.isConnected && snapshot.lastBackupStatus === "FAILED") {
    const detail = snapshot.lastBackupError?.trim();
    return {
      shouldShowBanner: true,
      severity: "FAILED",
      badgeLabel: "Backup Gagal",
      title: "Backup Otomatis Google Drive Gagal",
      description: detail
        ? `Percobaan backup terakhir gagal: ${detail}. Periksa koneksi akun Google Drive di menu Pengaturan.`
        : "Percobaan backup otomatis terakhir gagal. Periksa koneksi akun Google Drive atau token OAuth di menu Pengaturan.",
      daysSinceLastBackup: computeDaysElapsed(snapshot.lastBackupAt, now),
    };
  }

  if (!snapshot.isConnected || !snapshot.enabled) {
    return {
      shouldShowBanner: true,
      severity: "NOT_CONFIGURED",
      badgeLabel: "Belum Aktif",
      title: "Backup Otomatis Google Drive Belum Aktif",
      description: !snapshot.isConnected
        ? "Akun Google Drive belum terhubung. Aktifkan backup harian otomatis agar data transaksi dan laporan aman di luar database."
        : "Google Drive sudah terhubung, tetapi jadwal backup otomatis harian sedang nonaktif. Aktifkan di Pengaturan untuk perlindungan rutin.",
      daysSinceLastBackup: computeDaysElapsed(snapshot.lastBackupAt, now),
    };
  }

  const daysSinceLastBackup = computeDaysElapsed(snapshot.lastBackupAt, now);
  if (daysSinceLastBackup === null) {
    return {
      shouldShowBanner: true,
      severity: "STALE",
      badgeLabel: "Belum Pernah Jalan",
      title: "Backup Otomatis Google Drive Belum Pernah Berhasil",
      description: `Backup terjadwal setiap pukul ${String(snapshot.scheduleHourWita).padStart(2, "0")}:00 WITA, namun belum ada riwayat backup sukses. Jalankan backup manual sekali untuk memastikan izin folder berjalan.`,
      daysSinceLastBackup: null,
    };
  }

  if (daysSinceLastBackup >= staleThresholdDays) {
    return {
      shouldShowBanner: true,
      severity: "STALE",
      badgeLabel: `${daysSinceLastBackup} hari lalu`,
      title: "Backup Google Drive Sudah Lama Tidak Berjalan",
      description: `Backup sukses terakhir tercatat ${daysSinceLastBackup} hari lalu (${snapshot.lastBackupDateWita || "tanggal tidak diketahui"}). Periksa jadwal server atau uji backup manual di Pengaturan.`,
      daysSinceLastBackup,
    };
  }

  return {
    shouldShowBanner: false,
    severity: "OK",
    badgeLabel: "Aman",
    title: "",
    description: "",
    daysSinceLastBackup,
  };
}

function computeDaysElapsed(isoDate: string | null | undefined, now: Date): number | null {
  if (!isoDate || typeof isoDate !== "string") return null;
  const parsed = Date.parse(isoDate);
  if (!Number.isFinite(parsed)) return null;
  const diffMs = now.getTime() - parsed;
  if (diffMs < 0) return 0;
  return Math.floor(diffMs / MS_PER_DAY);
}
