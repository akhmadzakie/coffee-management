import {
  DEFAULT_SHIFT_DEFINITIONS,
  type AttendanceRecord,
  type DailyAttendance,
  type Employee,
  type PayrollRecord,
  type ShiftDefinition,
  type User,
} from "../types";
import { DEFAULT_STORE_TIMEZONE } from "./dateUtils";

export function getWitaTimeMinutes(
  date: Date = new Date(),
  timeZone: string = DEFAULT_STORE_TIMEZONE
): number {
  if (Number.isNaN(date.getTime())) return 0;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const hourRaw = Number(parts.find((p) => p.type === "hour")?.value || "0");
  const minuteRaw = Number(parts.find((p) => p.type === "minute")?.value || "0");
  return (hourRaw % 24) * 60 + minuteRaw;
}

export function formatWitaTimeHm(
  iso?: string | null,
  timeZone: string = DEFAULT_STORE_TIMEZONE
): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const hour = String(Number(parts.find((p) => p.type === "hour")?.value || "0") % 24).padStart(2, "0");
  const minute = String(Number(parts.find((p) => p.type === "minute")?.value || "0")).padStart(2, "0");
  return `${hour}:${minute}`;
}

export function evaluateClockInLateness(params: {
  now?: Date;
  shiftId: string;
  shiftDefinitions?: ShiftDefinition[];
  timeZone?: string;
}): {
  status: "HADIR" | "TERLAMBAT";
  lateMinutes: number;
  matchedShift: ShiftDefinition | null;
} {
  const {
    now = new Date(),
    shiftId,
    shiftDefinitions,
    timeZone = DEFAULT_STORE_TIMEZONE,
  } = params;

  if (String(shiftId || "").toUpperCase() === "OFF") {
    return { status: "HADIR", lateMinutes: 0, matchedShift: null };
  }

  const defs =
    shiftDefinitions && shiftDefinitions.length > 0
      ? shiftDefinitions
      : DEFAULT_SHIFT_DEFINITIONS;
  const matchedShift =
    defs.find((s) => s.id === shiftId) ||
    DEFAULT_SHIFT_DEFINITIONS.find((s) => s.id === shiftId) ||
    null;

  if (!matchedShift) {
    return { status: "HADIR", lateMinutes: 0, matchedShift: null };
  }

  const [startH, startM] = (matchedShift.startTime || "07:00").split(":").map(Number);
  const shiftStartMin = (Number.isFinite(startH) ? startH : 7) * 60 + (Number.isFinite(startM) ? startM : 0);
  const currentMin = getWitaTimeMinutes(now, timeZone);
  const tolerance = Number.isFinite(Number(matchedShift.lateToleranceMinutes))
    ? Number(matchedShift.lateToleranceMinutes)
    : 15;

  if (currentMin > shiftStartMin + tolerance) {
    return {
      status: "TERLAMBAT",
      lateMinutes: currentMin - shiftStartMin,
      matchedShift,
    };
  }

  return { status: "HADIR", lateMinutes: 0, matchedShift };
}

export type ClassifiedAttendanceStatus =
  | "HADIR"
  | "TERLAMBAT"
  | "SAKIT"
  | "IZIN"
  | "ALPHA";

export interface AttendanceCorrectionFormInput {
  status: DailyAttendance["status"];
  clockInTime: string;
  clockOutTime: string;
  overtimeApproved: boolean;
  reason: string;
}

export interface MonthlyAttendanceRecapRow {
  id: string;
  employeeId: string;
  employeeName: string;
  employeePosition: string;
  period: string;
  onTimeDays: number;
  lateDays: number;
  presentDays: number;
  sickDays: number;
  permissionDays: number;
  alphaDays: number;
  totalWorkHours: number;
  approvedOvertimeHours: number;
  correctedCount: number;
  pendingCount: number;
  source: "DAILY" | "MANUAL";
  manualRecordId?: string;
}

/**
 * Memetakan ID mentah (bisa berupa `employee.id` atau `user.id`) ke `employee.id` kanonik
 * agar rekap absensi, payroll, dan export tidak terpecah menjadi dua baris.
 */
export function resolveCanonicalEmployeeId(
  rawEmployeeId: string,
  employees: Pick<Employee, "id" | "username">[] = [],
  users: Pick<User, "id" | "username" | "employeeId">[] = []
): string {
  if (!rawEmployeeId) return "";
  if (employees.some((e) => e.id === rawEmployeeId)) {
    return rawEmployeeId;
  }

  const matchedUser = users.find((u) => u.id === rawEmployeeId);
  if (matchedUser) {
    if (
      matchedUser.employeeId &&
      employees.some((e) => e.id === matchedUser.employeeId)
    ) {
      return matchedUser.employeeId;
    }
    const cleanUsername = (matchedUser.username || "").toLowerCase().trim();
    if (cleanUsername) {
      const matchedEmp = employees.find(
        (e) => (e.username || "").toLowerCase().trim() === cleanUsername
      );
      if (matchedEmp) return matchedEmp.id;
    }
  }

  return rawEmployeeId;
}

export interface UserOwnPayslipsResult {
  matchedEmployee: Employee | null;
  canonicalEmployeeId: string;
  payslips: PayrollRecord[];
}

/**
 * Mencocokkan akun user login (Employee / Manager / Finance) ke profil karyawan kanonik
 * dan mengembalikan seluruh slip gaji miliknya berurutan dari periode terbaru.
 */
export function resolveUserOwnPayslips(params: {
  currentUser: Pick<User, "id" | "username" | "name" | "employeeId"> | null | undefined;
  employees: Employee[];
  users: Pick<User, "id" | "username" | "employeeId">[];
  payrollRecords: PayrollRecord[];
}): UserOwnPayslipsResult {
  const { currentUser, employees = [], users = [], payrollRecords = [] } = params;
  if (!currentUser) {
    return { matchedEmployee: null, canonicalEmployeeId: "", payslips: [] };
  }

  const cleanUser = (currentUser.username || "").toLowerCase().trim();
  const cleanName = (currentUser.name || "").toLowerCase().trim();
  const matchedEmployee =
    (currentUser.employeeId ? employees.find((e) => e.id === currentUser.employeeId) : undefined) ||
    (cleanUser ? employees.find((e) => (e.username || "").toLowerCase().trim() === cleanUser) : undefined) ||
    employees.find((e) => e.id === currentUser.id) ||
    (cleanName ? employees.find((e) => (e.name || "").toLowerCase().trim() === cleanName) : undefined) ||
    null;

  const canonicalEmployeeId = resolveCanonicalEmployeeId(
    currentUser.employeeId || matchedEmployee?.id || currentUser.id || "",
    employees,
    users
  );

  const candidateIds = new Set<string>(
    [canonicalEmployeeId, matchedEmployee?.id, currentUser.employeeId, currentUser.id].filter(
      (v): v is string => Boolean(v)
    )
  );

  const payslips = payrollRecords
    .filter((record) => {
      const resolvedRecordEmpId = resolveCanonicalEmployeeId(record.employeeId, employees, users);
      return (
        candidateIds.has(record.employeeId) ||
        (resolvedRecordEmpId !== "" && candidateIds.has(resolvedRecordEmpId))
      );
    })
    .sort((a, b) => String(b.period || "").localeCompare(String(a.period || "")));

  return { matchedEmployee, canonicalEmployeeId, payslips };
}

/**
 * Mengklasifikasikan status presensi harian secara seragam.
 * Catatan yang ditolak Manager (`approvalStatus === "REJECTED"`) selalu dianggap `ALPHA`.
 */
export function classifyDailyAttendanceStatus(
  att: Pick<DailyAttendance, "status" | "approvalStatus"> | {
    status?: string | null;
    approvalStatus?: string | null;
  }
): ClassifiedAttendanceStatus {
  const approval = String(att.approvalStatus || "").toUpperCase().trim();
  const status = String(att.status || "").toUpperCase().trim();

  if (approval === "REJECTED" || status === "ALPHA" || status === "DITOLAK") {
    return "ALPHA";
  }
  if (status === "HADIR" || status === "PRESENT" || status === "ON_TIME") {
    return "HADIR";
  }
  if (status === "TERLAMBAT" || status === "LATE") {
    return "TERLAMBAT";
  }
  if (status === "SAKIT") {
    return "SAKIT";
  }
  if (status === "IZIN") {
    return "IZIN";
  }
  return "ALPHA";
}

/**
 * Menghitung durasi jam kerja bersih (mendukung shift lintas tengah malam hingga 18 jam),
 * dibulatkan 1 angka di belakang koma.
 */
export function calculateWorkDurationHours(
  clockInTime?: string | null,
  clockOutTime?: string | null
): number {
  if (!clockInTime || !clockOutTime) return 0;
  const inMs = new Date(clockInTime).getTime();
  const outMs = new Date(clockOutTime).getTime();
  if (!Number.isFinite(inMs) || !Number.isFinite(outMs)) return 0;

  let diffHours = (outMs - inMs) / 3600000;
  if (diffHours < 0 && diffHours + 24 > 0 && diffHours + 24 <= 18) {
    diffHours += 24;
  }
  if (diffHours <= 0 || diffHours >= 24) return 0;
  return Math.round(diffHours * 10) / 10;
}

/**
 * Membangun payload pembaruan `DailyAttendance` hasil koreksi Manager secara konsisten:
 * - Status non-hadir (`ALPHA`, `IZIN`, `SAKIT`) mengosongkan jam masuk/pulang & lembur.
 * - Mendukung shift lintas tengah malam (`clockOut < clockIn`).
 * - Membersihkan tag `[Terlambat ... menit]` ketika status dikoreksi menjadi selain `TERLAMBAT`.
 */
export function buildAttendanceCorrectionUpdate(
  existing: DailyAttendance,
  form: AttendanceCorrectionFormInput,
  managerName: string
): DailyAttendance {
  const isPresentStatus = form.status === "HADIR" || form.status === "TERLAMBAT";
  const dateStr = existing.date;
  let clockInIso: string | null = null;
  let clockOutIso: string | null = null;
  let overtimeHours = 0;
  let overtimeApproved = false;

  if (isPresentStatus) {
    const inDate = form.clockInTime
      ? new Date(`${dateStr}T${form.clockInTime}:00+08:00`)
      : null;
    const outDate = form.clockOutTime
      ? new Date(`${dateStr}T${form.clockOutTime}:00+08:00`)
      : null;

    const validIn = inDate && !Number.isNaN(inDate.getTime()) ? inDate : null;
    let validOut = outDate && !Number.isNaN(outDate.getTime()) ? outDate : null;

    if (validIn && validOut && validOut.getTime() < validIn.getTime()) {
      validOut = new Date(validOut.getTime() + 24 * 60 * 60 * 1000);
    }

    clockInIso = validIn ? validIn.toISOString() : null;
    clockOutIso = validOut ? validOut.toISOString() : null;

    const workHours = calculateWorkDurationHours(clockInIso, clockOutIso);
    overtimeHours =
      workHours > 8 ? Math.round((workHours - 8) * 10) / 10 : 0;
    overtimeApproved = Boolean(form.overtimeApproved && overtimeHours > 0);
  }

  const trimmedReason = form.reason.trim();
  const rawSegments = String(existing.notes || "")
    .split(/\s*(?:•|\|)\s*/)
    .map((seg) => seg.trim())
    .filter(Boolean)
    .filter((seg) => !/^\[KOREKSI MANAGER\b/i.test(seg))
    .map((seg) =>
      form.status !== "TERLAMBAT"
        ? seg.replace(/\[?\s*Terlambat\s+\d+\s+menit\s*\]?/gi, "").trim()
        : seg
    )
    .filter(Boolean);

  rawSegments.push(`[KOREKSI MANAGER oleh ${managerName}]: ${trimmedReason}`);

  return {
    ...existing,
    status: form.status,
    clockInTime: clockInIso,
    clockOutTime: clockOutIso,
    overtimeHours,
    overtimeApproved,
    approvalStatus: "APPROVED",
    isCorrected: true,
    correctedBy: managerName,
    correctedAt: new Date().toISOString(),
    correctionReason: trimmedReason,
    notes: rawSegments.join(" • "),
  };
}

/**
 * Menghitung rekap absensi bulanan untuk satu periode `YYYY-MM` dengan menggabungkan
 * presensi harian (`dailyAttendances`) sebagai sumber utama dan rekap manual (`attendances`)
 * sebagai fallback bagi karyawan yang belum memiliki log harian di periode tersebut.
 */
export function computeMonthlyAttendanceRecap({
  period,
  dailyAttendances = [],
  manualAttendances = [],
  employees = [],
  users = [],
}: {
  period: string;
  dailyAttendances?: DailyAttendance[];
  manualAttendances?: AttendanceRecord[];
  employees?: Pick<Employee, "id" | "username" | "name" | "position">[];
  users?: Pick<User, "id" | "username" | "name" | "role" | "employeeId">[];
}): MonthlyAttendanceRecapRow[] {
  const cleanPeriod = String(period || "").trim();
  const logsByEmp = new Map<string, DailyAttendance[]>();

  for (const log of dailyAttendances) {
    if (cleanPeriod && !(log.date || "").startsWith(cleanPeriod)) continue;
    const canonId = resolveCanonicalEmployeeId(log.employeeId, employees, users);
    if (!canonId) continue;
    const list = logsByEmp.get(canonId);
    if (list) list.push(log);
    else logsByEmp.set(canonId, [log]);
  }

  const manualByEmp = new Map<string, AttendanceRecord>();
  for (const rec of manualAttendances) {
    if (cleanPeriod && rec.period !== cleanPeriod) continue;
    const canonId = resolveCanonicalEmployeeId(rec.employeeId, employees, users);
    if (!canonId) continue;
    manualByEmp.set(canonId, rec);
  }

  const allEmpIds = Array.from(
    new Set([...logsByEmp.keys(), ...manualByEmp.keys()])
  );

  const rows: MonthlyAttendanceRecapRow[] = [];

  for (const empId of allEmpIds) {
    const emp = employees.find((e) => e.id === empId);
    const user = !emp ? users.find((u) => u.id === empId) : undefined;
    const employeeName = emp?.name || user?.name || "Unknown";
    const employeePosition = emp?.position || user?.role || "-";
    const logs = logsByEmp.get(empId) || [];
    const manualRec = manualByEmp.get(empId);

    if (logs.length > 0) {
      let onTimeDays = 0;
      let lateDays = 0;
      let sickDays = 0;
      let permissionDays = 0;
      let alphaDays = 0;
      let totalWorkHoursRaw = 0;
      let approvedOvertimeRaw = 0;
      let correctedCount = 0;
      let pendingCount = 0;

      for (const l of logs) {
        const classified = classifyDailyAttendanceStatus(l);
        if (classified === "HADIR") onTimeDays++;
        else if (classified === "TERLAMBAT") lateDays++;
        else if (classified === "SAKIT") sickDays++;
        else if (classified === "IZIN") permissionDays++;
        else alphaDays++;

        if (classified === "HADIR" || classified === "TERLAMBAT") {
          const dur = calculateWorkDurationHours(l.clockInTime, l.clockOutTime);
          totalWorkHoursRaw += dur;
          if (l.overtimeApproved === true) {
            const ot =
              Number(l.overtimeHours) > 0
                ? Number(l.overtimeHours)
                : Math.max(0, Math.round((dur - 8) * 10) / 10);
            approvedOvertimeRaw += ot;
          }
        }

        if (l.isCorrected) correctedCount++;
        const rawAppStatus = String(l.approvalStatus || "PENDING").toUpperCase();
        const rawStatus = String(l.status || "").toUpperCase();
        if (rawAppStatus === "PENDING" && rawStatus !== "ALPHA") {
          pendingCount++;
        }
      }

      rows.push({
        id: `${empId}-${cleanPeriod || "ALL"}`,
        employeeId: empId,
        employeeName,
        employeePosition,
        period: cleanPeriod,
        onTimeDays,
        lateDays,
        presentDays: onTimeDays + lateDays,
        sickDays,
        permissionDays,
        alphaDays,
        totalWorkHours: Math.round(totalWorkHoursRaw * 10) / 10,
        approvedOvertimeHours: Math.round(approvedOvertimeRaw * 10) / 10,
        correctedCount,
        pendingCount,
        source: "DAILY",
      });
    } else if (manualRec) {
      rows.push({
        id: `${empId}-${manualRec.period}`,
        employeeId: empId,
        employeeName,
        employeePosition,
        period: manualRec.period,
        onTimeDays: Number(manualRec.presentDays) || 0,
        lateDays: 0,
        presentDays: Number(manualRec.presentDays) || 0,
        sickDays: Number(manualRec.sickDays) || 0,
        permissionDays: Number(manualRec.permissionDays) || 0,
        alphaDays: Number(manualRec.alphaDays) || 0,
        totalWorkHours: 0,
        approvedOvertimeHours: 0,
        correctedCount: 0,
        pendingCount: 0,
        source: "MANUAL",
        manualRecordId: manualRec.id,
      });
    }
  }

  return rows.sort((a, b) => a.employeeName.localeCompare(b.employeeName, "id"));
}

/**
 * Menyinkronkan rekaman rekap manual (`attendance_records`) yang terdampak ketika
 * `dailyAttendances` dikoreksi atau disahkan, sehingga data lama pada tabel `attendances`
 * tidak pernah tertinggal dari hasil koreksi harian.
 */
export function syncAttendanceRecordsWithDaily({
  dailyAttendances = [],
  existingAttendances = [],
  affectedPairs = [],
  employees = [],
  users = [],
}: {
  dailyAttendances?: DailyAttendance[];
  existingAttendances?: AttendanceRecord[];
  affectedPairs?: Array<{ employeeId: string; period: string }>;
  employees?: Pick<Employee, "id" | "username" | "name" | "position">[];
  users?: Pick<User, "id" | "username" | "name" | "role" | "employeeId">[];
}): { updatedAttendances: AttendanceRecord[]; changed: boolean } {
  if (existingAttendances.length === 0 || affectedPairs.length === 0) {
    return { updatedAttendances: existingAttendances, changed: false };
  }

  const affectedPeriods = new Set<string>();
  const affectedKeys = new Set<string>();

  for (const pair of affectedPairs) {
    const cleanPeriod = String(pair.period || "").slice(0, 7);
    if (cleanPeriod.length !== 7 || !pair.employeeId) continue;
    const canonId = resolveCanonicalEmployeeId(pair.employeeId, employees, users);
    if (!canonId) continue;
    affectedPeriods.add(cleanPeriod);
    affectedKeys.add(`${canonId}::${cleanPeriod}`);
  }

  if (affectedKeys.size === 0) {
    return { updatedAttendances: existingAttendances, changed: false };
  }

  const recapByPeriod = new Map<string, Map<string, MonthlyAttendanceRecapRow>>();
  for (const period of affectedPeriods) {
    const rows = computeMonthlyAttendanceRecap({
      period,
      dailyAttendances,
      manualAttendances: [],
      employees,
      users,
    });
    const map = new Map<string, MonthlyAttendanceRecapRow>();
    for (const r of rows) {
      if (r.source === "DAILY") {
        map.set(r.employeeId, r);
      }
    }
    recapByPeriod.set(period, map);
  }

  let changed = false;
  const updatedAttendances = existingAttendances.map((rec) => {
    const canonId = resolveCanonicalEmployeeId(rec.employeeId, employees, users);
    const key = `${canonId}::${rec.period}`;
    if (!affectedKeys.has(key)) return rec;

    const dailyRow = recapByPeriod.get(rec.period)?.get(canonId);
    if (!dailyRow) return rec;

    if (
      rec.presentDays === dailyRow.presentDays &&
      rec.sickDays === dailyRow.sickDays &&
      rec.permissionDays === dailyRow.permissionDays &&
      rec.alphaDays === dailyRow.alphaDays
    ) {
      return rec;
    }

    changed = true;
    return {
      ...rec,
      presentDays: dailyRow.presentDays,
      sickDays: dailyRow.sickDays,
      permissionDays: dailyRow.permissionDays,
      alphaDays: dailyRow.alphaDays,
    };
  });

  return { updatedAttendances, changed };
}
