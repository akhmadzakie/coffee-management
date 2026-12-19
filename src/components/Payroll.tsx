import React, { useState, useMemo } from "react";
import { createPortal } from "react-dom";
import { useStore } from "../store/StoreContext";
import { toast } from "../context/ToastContext";
import { ConfirmModal, useConfirm } from "./common/ConfirmModal";
import { CustomSelect } from "./common/CustomSelect";
import { formatCurrency } from "../utils/format";
import { computePeriodFinancialSummary, formatPayrollCutoffLabel } from "../utils/financeMetrics";
import { DEFAULT_STORE_TIMEZONE, getLocalPeriodString } from "../utils/dateUtils";
import {
  calculateWorkDurationHours,
  classifyDailyAttendanceStatus,
  getWitaTimeMinutes,
  resolveCanonicalEmployeeId,
} from "../utils/attendanceRecap";
import {
  computePayrollCategoryBreakdown,
  validatePayrollMutation,
} from "../utils/syncSanitizers";
import { PayrollRecord, LeaderAllowanceRule, DEFAULT_LEADER_ALLOWANCE_RULES } from "../types";
import {
  Calculator,
  CheckCircle,
  Clock,
  Download,
  Search,
  Wallet,
  AlertCircle,
  Edit2,
  FileText,
  X,
  Target,
  UserCheck,
  FileSpreadsheet,
  Plus,
  Trash2,
  Calendar,
  Sparkles,
  CheckCircle2,
  Users,
  TrendingUp,
  ChevronRight,
  ShieldCheck,
  RotateCcw,
  Lock,
  Zap,
  Shield,
} from "lucide-react";
import { PayslipModal } from "./PayslipModal";
import { ExportModal } from "./ExportModal";
import { RupiahSign } from "./common/RupiahSign";
import { exportPayrollToXlsx } from "../utils/exportXlsx";
import { motion, AnimatePresence } from "motion/react";
import { CustomMonthPicker } from "./common/CustomMonthPicker";

export function Payroll() {
  const {
    employees,
    contracts,
    attendances,
    kpiRecords,
    payrollRecords,
    addPayrollRecord,
    updatePayrollRecord,
    deletePayrollRecord,
    bulkAddPayrollRecords,
    cashAccounts,
    addCashTransaction,
    expenseCategories,
    currentUser,
    users,
    isReadOnly,
    dailyAttendances,
    dailyChecklists,
    kpiTasks,
    kpiBonusRules,
    closedPeriods,
    settings,
    updateSettings,
    salesTransactions,
    dailySalesRecaps,
    cashTransactions,
    recipes,
    ingredients,
    products,
  } = (useStore() as any);

  const confirmModal = useConfirm();
  const [period, setPeriod] = useState(
    () => getLocalPeriodString()
  );
  const [searchTerm, setSearchTerm] = useState("");
  const [activeTab, setActiveTab] = useState<"list" | "generate">("list");
  const [selectedPayroll, setSelectedPayroll] = useState<PayrollRecord | null>(null);
  const [editingPayroll, setEditingPayroll] = useState<PayrollRecord | null>(null);
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [payrollToPay, setPayrollToPay] = useState<PayrollRecord | null>(null);
  const [bulkPayModalOpen, setBulkPayModalOpen] = useState(false);
  const [paymentAccountId, setPaymentAccountId] = useState<string>("");
  const [paymentSplitMode, setPaymentSplitMode] = useState<"SPLIT_CATEGORY" | "SINGLE_COMBINED">("SPLIT_CATEGORY");
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [manualForm, setManualForm] = useState({
    employeeId: "",
    basicSalary: 0,
    mealAllowance: 0,
    positionAllowance: 0,
    transportAllowance: 0,
    kpiBonus: 0,
    targetBonus: 0,
    overtimePay: 0,
    alphaDeduction: 0,
    otherDeductions: 0,
    notes: "",
  });

  const [statusFilter, setStatusFilter] = useState<"ALL" | "DRAFT" | "APPROVED" | "PAID">("ALL");

  // Aturan #5 & #5b:
  // Owner berstatus strictly read-only: pengawasan & audit saja (tanpa tombol approve, bayar, edit, generate)
  // Manager: input/approve lembur & bonus, finalkan/approve DRAFT -> APPROVED (Final)
  // Finance: proses pembuatan draf dan mencairkan pembayaran APPROVED -> PAID
  const isOwner = currentUser?.role === "OWNER" || Boolean(isReadOnly);
  const isFinance = currentUser?.role === "FINANCE" || currentUser?.role === "SUPER_ADMIN";
  const isManager = currentUser?.role === "MANAGER" || currentUser?.role === "SUPER_ADMIN";
  const isHRD = isManager;
  const canApprove = !isOwner && isManager;
  const canPay = !isOwner && isFinance;
  const canEdit = !isOwner && isManager;
  const canGenerate = !isOwner && (isManager || isFinance);

  // All records in the selected period (for count badges)
  const allPeriodRecords = useMemo(() => {
    return (payrollRecords || []).filter((r: PayrollRecord) => r.period === period);
  }, [payrollRecords, period]);

  // Filter records based on period, status, and search
  const currentPeriodRecords = useMemo(() => {
    let filtered = allPeriodRecords;
    if (statusFilter !== "ALL") {
      filtered = filtered.filter((r: PayrollRecord) => r.status === statusFilter);
    }
    if (searchTerm) {
      filtered = filtered.filter((r: PayrollRecord) => {
        const empName = employees.find((e: any) => e.id === r.employeeId)?.name || "";
        return empName.toLowerCase().includes(searchTerm.toLowerCase());
      });
    }
    return filtered;
  }, [allPeriodRecords, statusFilter, searchTerm, employees]);

  // Store Revenue Target & Target Bonus Calculation
  const periodSales = useMemo(() => {
    return computePeriodFinancialSummary({
      period,
      salesTransactions: salesTransactions || [],
      dailySalesRecaps: dailySalesRecaps || [],
      cashTransactions: cashTransactions || [],
      expenseCategories: expenseCategories || [],
      recipes: recipes || [],
      ingredients: ingredients || [],
      products: products || [],
    }).recognizedRevenue;
  }, [
    salesTransactions,
    dailySalesRecaps,
    cashTransactions,
    expenseCategories,
    recipes,
    ingredients,
    products,
    period,
  ]);

  const monthlyTarget = settings?.monthlyRevenueTarget || 0;
  const isTargetAchieved = monthlyTarget > 0 && periodSales >= monthlyTarget;
  const isStoreBonusActive = settings?.enableStoreSalesBonus !== false;
  const targetBonusPerEmployee = (isTargetAchieved && isStoreBonusActive) ? (settings?.targetBonusAmount || 0) : 0;
  const achievementRate = monthlyTarget > 0 ? (periodSales / monthlyTarget) * 100 : 0;

  // Generate calculations for employees
  const generatedCalculations = useMemo(() => {
    const uniqueEmpIds = Array.from(new Set([
      ...employees.filter((e: any) => e.status === "AKTIF").map((e: any) => e.id),
      ...dailyAttendances
        .filter((a: any) => (a.date || "").startsWith(period))
        .map((a: any) => resolveCanonicalEmployeeId(a.employeeId, employees, users))
    ]));

    return uniqueEmpIds.map((empId: any) => {
        const emp = employees.find((e: any) => e.id === empId) || users.find((u: any) => u.id === empId) || { id: empId, name: "Unknown Karyawan" };
        const contract = contracts.find((c: any) => c.employeeId === empId && (c.status === "ACTIVE" || c.isActive))
          || contracts.find((c: any) => c.employeeId === empId);
        
        // Auto-calculate from daily attendances (Opsi B: dihitung hadir kecuali ditolak Manager atau berstatus Alpha)
        const dailyLogs = dailyAttendances.filter(
          (a: any) =>
            resolveCanonicalEmployeeId(a.employeeId, employees, users) === emp.id &&
            (a.date || "").startsWith(period)
        );
        const presentDays = dailyLogs.filter((a: any) => {
          const cls = classifyDailyAttendanceStatus(a);
          return cls === "HADIR" || cls === "TERLAMBAT";
        }).length;
        const alphaDays = dailyLogs.filter(
          (a: any) => classifyDailyAttendanceStatus(a) === "ALPHA"
        ).length;
        const kpi = kpiRecords.find(
          (k: any) =>
            resolveCanonicalEmployeeId(k.employeeId, employees, users) === emp.id &&
            (k.period || `${k.year}-${String(k.month || 1).padStart(2, "0")}`) === period
        );

        const rawBasicSalary = contract?.basicSalary || contract?.baseSalary || 0;
        const dailyWage = Math.round(rawBasicSalary / 26);
        const rawPositionAllowance = contract?.positionAllowance || 0;
        const mealAllowanceRate = contract?.mealAllowance || 0;
        const transportAllowanceRate = contract?.transportAllowance || 0;
        const dailyBonusRate = contract?.dailyBonusRate || 0;
        const sopBonusRate = contract?.sopBonusRate || 0;
        
        const posUpper = String(emp.position || "").toUpperCase();
        const roleUpper = String(emp.role || "").toUpperCase();
        const deptUpper = String(emp.department || "").toUpperCase();
        const isManagerOrFinance =
          posUpper.includes("MANAGER") ||
          posUpper.includes("MANAJER") ||
          posUpper.includes("FINANCE") ||
          posUpper.includes("KEUANGAN") ||
          posUpper.includes("ACCOUNTING") ||
          posUpper.includes("AKUNTAN") ||
          roleUpper === "MANAGER" ||
          roleUpper === "FINANCE" ||
          deptUpper.includes("FINANCE") ||
          deptUpper.includes("KEUANGAN") ||
          deptUpper.includes("MANAGEMENT") ||
          deptUpper.includes("MANAJEMEN");
        
        const totalBasicSalary = Math.round(isManagerOrFinance ? rawBasicSalary : (presentDays * dailyWage));
        const totalMealAllowance = Math.round(isManagerOrFinance ? (26 * mealAllowanceRate) : (presentDays * mealAllowanceRate));
        const totalTransportAllowance = Math.round(isManagerOrFinance ? (26 * transportAllowanceRate) : (presentDays * transportAllowanceRate));
        const totalDailyBonus = Math.round(isManagerOrFinance ? (26 * dailyBonusRate) : (presentDays * dailyBonusRate));
        
        // Otomatisasi Perhitungan Bonus KPI Berdasarkan Jobdesk & Disiplin
        const userObj = (users || []).find((u: any) => u.id === emp.id || u.username === emp.username);
        const isLeader =
          !isManagerOrFinance &&
          (emp.position?.toUpperCase().includes("LEADER") ||
            emp.position?.toUpperCase().includes("HEAD") ||
            emp.position?.toUpperCase().includes("SPV") ||
            emp.position?.toUpperCase().includes("SUPERVISOR") ||
            userObj?.role === "LEADER" ||
            dailyChecklists.some((c: any) => c.employeeId === emp.id || c.employeeId === userObj?.id));

        const empChecklists = (dailyChecklists || []).filter(
          (c: any) => (c.employeeId === emp.id || (userObj && c.employeeId === userObj.id)) && String(c.date || "").startsWith(period)
        );
        const checklistDays = empChecklists.length;
        const sopBonus = checklistDays >= 20 ? sopBonusRate : 0;
        
        const alphaDeduction = isManagerOrFinance
          ? 0
          : alphaDays * (contract?.alphaDeductionPerDay !== undefined && contract?.alphaDeductionPerDay !== 0 ? contract.alphaDeductionPerDay : dailyWage);
        
        // Potongan Keterlambatan Proporsional Jam Kerja
        const lateLogs = dailyLogs.filter(
          (a: any) => classifyDailyAttendanceStatus(a) === "TERLAMBAT"
        );
        const lateDays = lateLogs.length;
        let totalLateHours = 0;
        lateLogs.forEach((l: any) => {
          const match = l.notes?.match(/Terlambat\s+(\d+)\s+menit/i);
          if (match && match[1]) {
            totalLateHours += parseFloat(match[1]) / 60;
          } else if (l.clockInTime) {
            try {
              const dec = getWitaTimeMinutes(new Date(l.clockInTime), DEFAULT_STORE_TIMEZONE) / 60;
              let targetStart = 7;
              if (dec > 13) targetStart = 15;
              else if (dec > 9) targetStart = 11;
              const diff = Math.max(0, dec - targetStart);
              totalLateHours += diff > 0 ? diff : 0.5;
            } catch {
              totalLateHours += 0.5;
            }
          } else {
            totalLateHours += 0.5;
          }
        });
        const roundedLateHours = Math.round(totalLateHours * 10) / 10;
        const hourlyWage = Math.round(dailyWage / 8);
        const lateDeduction = isManagerOrFinance ? 0 : Math.round(hourlyWage * roundedLateHours);

        const divisionBonusPlafon = settings?.divisionKpiBonusTarget?.[emp.department?.toUpperCase() || ""] || 0;
        const targetKpiBonus = contract?.kpiBonusTarget || divisionBonusPlafon || 0;
        const expectedDays = Math.max(1, presentDays || 22);

        // Otomatisasi Tunjangan Jabatan Leader Berbasis Capaian Jobdesk
        let positionAllowance = rawPositionAllowance;
        let leaderJobdeskScore = 0;
        let matchedLeaderTier: any = null;

        if (rawPositionAllowance > 0 && isLeader) {
          leaderJobdeskScore = checklistDays > 0 ? Math.min(100, Math.round((checklistDays / expectedDays) * 100)) : 0;
          const leaderRules: LeaderAllowanceRule[] = settings?.leaderJobdeskAllowanceRules && settings.leaderJobdeskAllowanceRules.length > 0
            ? settings.leaderJobdeskAllowanceRules
            : DEFAULT_LEADER_ALLOWANCE_RULES;
          const activeLeaderRules = leaderRules.filter((r) => r.isActive !== false);
          matchedLeaderTier = activeLeaderRules.find(
            (r) => leaderJobdeskScore >= r.minScore && leaderJobdeskScore <= r.maxScore
          );
          const isLeaderAllowanceActive = settings?.enableLeaderAllowanceBonus !== false;
          if (!isLeaderAllowanceActive) {
            positionAllowance = 0;
          } else {
            const payoutPct = matchedLeaderTier ? matchedLeaderTier.payoutPercentage : leaderJobdeskScore;
            positionAllowance = Math.round((rawPositionAllowance * payoutPct) / 100);
          }
        }

        // Skor KPI Otomatis: Manager & Finance berbasis evaluasi jobdesk/KPI, Leader dari Checklist Shift, Staf dari Presensi & Disiplin
        const autoScore = isManagerOrFinance
          ? Math.max(
              0,
              Math.min(
                100,
                Math.round(
                  Number(
                    (kpi as any)?.totalScore ??
                      (kpi as any)?.score ??
                      (kpi as any)?.completionPercentage ??
                      0
                  )
                )
              )
            )
          : isLeader
          ? (checklistDays > 0 
              ? Math.max(0, Math.min(100, Math.round((checklistDays / expectedDays) * 100) - (lateDays * 5) - (alphaDays * 10)))
              : 0)
          : (presentDays > 0
              ? Math.max(0, 100 - (lateDays * 5) - (alphaDays * 10))
              : 0);

        // Cek Aturan Bonus Bertingkat (Tiered) Masuk Otomatis
        const isKpiScoreBonusActive = Boolean(settings?.enableKpiScoreBonus);
        const activeRules = (kpiBonusRules || []).filter((r: any) => r.isActive !== false);
        const applicableRule = autoScore > 0 ? activeRules.find((r: any) => autoScore >= r.minScore && autoScore <= r.maxScore) : undefined;

        const kpiBonus = (!isKpiScoreBonusActive || autoScore === 0)
          ? 0
          : (applicableRule 
              ? applicableRule.bonusAmount 
              : (targetKpiBonus > 0 ? Math.round(targetKpiBonus * (autoScore / 100)) : 0));

        // Perhitungan Lembur (Aturan #4: Durasi > 8 jam, hanya cair jika disetujui Manager)
        let detectedOvertimeHours = 0;
        let approvedOvertimeHours = 0;
        dailyLogs.forEach((l: any) => {
          const cls = classifyDailyAttendanceStatus(l);
          if (l.clockInTime && l.clockOutTime && (cls === "HADIR" || cls === "TERLAMBAT")) {
            const durHours = calculateWorkDurationHours(l.clockInTime, l.clockOutTime);
            if (durHours > 8) {
              const ot = Math.round((durHours - 8) * 10) / 10;
              detectedOvertimeHours += ot;
              if (l.overtimeApproved === true) {
                approvedOvertimeHours += (l.overtimeHours || ot);
              }
            }
          }
        });
        detectedOvertimeHours = Math.round(detectedOvertimeHours * 10) / 10;
        approvedOvertimeHours = Math.round(approvedOvertimeHours * 10) / 10;

        const targetBonus = targetBonusPerEmployee;
        // Hanya lembur yang sudah disetujui Manager yang otomatis masuk ke draf THP
        const overtimeHours = approvedOvertimeHours;
        const overtimeRate = hourlyWage;
        const overtimePay = Math.round(overtimeHours * overtimeRate);
        const otherDeductions = 0;
        
        const grossPay = Math.round(totalBasicSalary + positionAllowance + totalMealAllowance + totalTransportAllowance + totalDailyBonus + sopBonus + kpiBonus + targetBonus + overtimePay);
        const netPay = Math.max(0, Math.round(grossPay - alphaDeduction - lateDeduction - otherDeductions));

        const completionPercentage = autoScore;

        const existingRecord = (payrollRecords || []).find(
          (r: PayrollRecord) => r.employeeId === emp.id && r.period === period
        );

        return {
          emp,
          existingRecord,
          performanceSummary: {
            presentDays,
            lateDays,
            lateHours: roundedLateHours,
            lateDeduction,
            alphaDays,
            detectedOvertimeHours,
            approvedOvertimeHours,
            hourlyWage,
            checklistDays: isLeader ? checklistDays : presentDays,
            expectedDays: Math.max(1, presentDays || 22),
            completionPercentage,
            targetKpiBonus,
            isLeader,
          },
          calculation: {
            employeeId: emp.id,
            period,
            basicSalary: totalBasicSalary,
            mealAllowance: totalMealAllowance,
            positionAllowance,
            rawPositionAllowance,
            leaderJobdeskScore,
            matchedLeaderTier,
            transportAllowance: totalTransportAllowance,
            kpiBonus,
            targetBonus,
            overtimeHours,
            overtimeRate,
            overtimeApproved: overtimeHours > 0,
            overtimePay,
            alphaDeduction,
            lateDeduction,
            lateHours: roundedLateHours,
            lateDays,
            otherDeductions,
            grossPay,
            netPay: netPay > 0 ? netPay : 0,
            status: "DRAFT" as const,
          }
        };
      });
  }, [employees, contracts, attendances, kpiRecords, period, payrollRecords, dailyAttendances, dailyChecklists, users, kpiTasks, kpiBonusRules, targetBonusPerEmployee, settings]);

  const getEmpPerformanceSummary = (employeeId: string) => {
    const dailyLogs = (dailyAttendances || []).filter(
      (a: any) =>
        resolveCanonicalEmployeeId(a.employeeId, employees, users) === employeeId &&
        (a.date || "").startsWith(period)
    );
    const presentDays = dailyLogs.filter((a: any) => {
      const cls = classifyDailyAttendanceStatus(a);
      return cls === "HADIR" || cls === "TERLAMBAT";
    }).length;
    const lateDays = dailyLogs.filter(
      (a: any) => classifyDailyAttendanceStatus(a) === "TERLAMBAT"
    ).length;
    const alphaDays = dailyLogs.filter(
      (a: any) => classifyDailyAttendanceStatus(a) === "ALPHA"
    ).length;
    const sickOrLeaveDays = dailyLogs.filter((a: any) => {
      const cls = classifyDailyAttendanceStatus(a);
      return cls === "IZIN" || cls === "SAKIT";
    }).length;

    let detectedOvertimeHours = 0;
    let approvedOvertimeHours = 0;
    dailyLogs.forEach((l: any) => {
      const cls = classifyDailyAttendanceStatus(l);
      if (l.clockInTime && l.clockOutTime && (cls === "HADIR" || cls === "TERLAMBAT")) {
        const durHours = calculateWorkDurationHours(l.clockInTime, l.clockOutTime);
        if (durHours > 8) {
          const ot = Math.round((durHours - 8) * 10) / 10;
          detectedOvertimeHours += ot;
          if (l.overtimeApproved === true) {
            approvedOvertimeHours += (l.overtimeHours || ot);
          }
        }
      }
    });
    detectedOvertimeHours = Math.round(detectedOvertimeHours * 10) / 10;
    approvedOvertimeHours = Math.round(approvedOvertimeHours * 10) / 10;

    const empObj = employees.find((e: any) => e.id === employeeId);
    const contract = contracts.find((c: any) => c.employeeId === employeeId && (c.status === "ACTIVE" || c.isActive))
      || contracts.find((c: any) => c.employeeId === employeeId);
    const rawBasicSalary = contract?.basicSalary || contract?.baseSalary || 0;
    const dailyWage = Math.round(rawBasicSalary / 26);
    const hourlyWage = Math.round(dailyWage / 8);

    const userObj = (users || []).find(
      (u: any) => u.id === employeeId || (empObj && u.username === empObj.username)
    );
    const empChecklists = (dailyChecklists || []).filter(
      (c: any) => (c.employeeId === employeeId || (userObj && c.employeeId === userObj.id)) && String(c.date || "").startsWith(period)
    );
    const checklistDays = empChecklists.length;
    const expectedDays = Math.max(1, presentDays || 22);

    const pos = (empObj?.position || "").toUpperCase();
    const isLeader = pos.includes("LEADER") || pos.includes("HEAD") || userObj?.role === "LEADER";

    const completionPercentage = isLeader
      ? Math.min(100, Math.round((checklistDays / expectedDays) * 100))
      : (presentDays > 0 ? Math.max(0, 100 - (lateDays * 5) - (alphaDays * 10)) : 0);

    return {
      presentDays,
      lateDays,
      alphaDays,
      sickOrLeaveDays,
      detectedOvertimeHours,
      approvedOvertimeHours,
      hourlyWage,
      checklistDays: isLeader ? checklistDays : presentDays,
      expectedDays,
      completionPercentage,
      isLeader,
    };
  };

  const getDefaultPaymentAccountId = () => {
    const defAcc =
      cashAccounts.find((a: any) => a.type === "BANK" && a.isDefault) ||
      cashAccounts.find((a: any) => a.type === "BANK") ||
      cashAccounts.find((a: any) => a.isDefault) ||
      cashAccounts[0];
    return defAcc ? defAcc.id : "";
  };

  const handleGenerateAll = () => {
    if (!canGenerate) {
      toast.warning("Anda tidak memiliki hak akses untuk membuat draf penggajian.");
      return;
    }
    if (closedPeriods.some((p: any) => p.period === period)) {
      toast.error("Periode ini telah ditutup. Tidak dapat membuat slip gaji.");
      return;
    }

    const newRecords = generatedCalculations
      .filter(item => !item.existingRecord)
      .map(item => {
        const noteParts: string[] = [];
        if (isTargetAchieved && targetBonusPerEmployee > 0) {
          noteParts.push(`Termasuk Bonus Tembus Target Omzet (${formatCurrency(targetBonusPerEmployee)})`);
        }
        if (item.calculation.matchedLeaderTier && (item.calculation.rawPositionAllowance || 0) > 0) {
          noteParts.push(`Tunj. Jabatan Leader: ${item.calculation.matchedLeaderTier.grade} (${item.calculation.matchedLeaderTier.payoutPercentage}%)`);
        }
        return {
          id: `pay-${Date.now()}-${item.emp.id}`,
          ...item.calculation,
          notes: noteParts.length > 0 ? noteParts.join(" • ") : null,
          createdBy: currentUser?.name || "Manager",
          createdAt: new Date().toISOString(),
        };
      });

    if (newRecords.length > 0) {
      confirmModal.open({
        title: `Generate ${newRecords.length} Slip Gaji?`,
        message: `Membuat ${newRecords.length} slip gaji baru berstatus DRAFT untuk periode ${period}.`,
        confirmLabel: "Ya, Generate Draft",
        variant: "info",
        onConfirm: () => {
          bulkAddPayrollRecords(newRecords);
          setActiveTab("list");
          toast.success(`${newRecords.length} draf slip gaji berhasil digenerate.`);
        },
      });
    } else {
      toast.info("Semua slip gaji untuk periode ini sudah tergenerate.");
      setActiveTab("list");
    }
  };

  const handleUpdateStatus = (record: PayrollRecord, newStatus: "DRAFT" | "APPROVED" | "PAID") => {
    if (isOwner) return;
    if (closedPeriods.some((p: any) => p.period === record.period)) {
      toast.error("Periode ini telah ditutup.");
      return;
    }

    if (newStatus === "PAID") {
      if (!canPay) {
        toast.warning("Hanya Finance / Super Admin yang dapat mencairkan slip gaji.");
        return;
      }
      if (record.status !== "APPROVED") {
        toast.warning("Slip gaji harus berstatus FINAL (Disetujui oleh Manager) terlebih dahulu sebelum dapat dicairkan oleh Keuangan.");
        return;
      }
      setPayrollToPay(record);
      setPaymentAccountId(getDefaultPaymentAccountId());
      setPaymentModalOpen(true);
    } else if (newStatus === "APPROVED") {
      if (!canApprove) {
        toast.warning("Hanya Manager / Super Admin yang dapat mengesahkan slip gaji.");
        return;
      }
      updatePayrollRecord({
        ...record,
        status: "APPROVED",
        approvedBy: currentUser?.name || "Manager",
        approvedAt: new Date().toISOString(),
      });
      toast.success("Slip gaji disahkan (FINAL).");
    } else if (newStatus === "DRAFT") {
      if (!canApprove) {
        toast.warning("Hanya Manager / Super Admin yang dapat membatalkan pengesahan.");
        return;
      }
      if (record.status === "PAID") {
        toast.error("Slip gaji yang sudah DIBAYAR tidak dapat dikembalikan ke status Draft!");
        return;
      }
      const empName = employees.find((e: any) => e.id === record.employeeId)?.name || "Karyawan";
      confirmModal.open({
        title: "Kembalikan Slip ke Status Draft?",
        message: `Kembalikan slip gaji ${empName} ke status DRAFT agar angka komponen dapat diedit kembali?`,
        confirmLabel: "Ya, Kembalikan ke Draft",
        variant: "warning",
        onConfirm: () => {
          updatePayrollRecord({
            ...record,
            status: "DRAFT",
            approvedBy: null,
            approvedAt: null,
          });
          toast.info(`Slip gaji ${empName} dikembalikan ke Draft.`);
        },
      });
    }
  };

  const handleApproveAllDrafts = () => {
    if (!canApprove) return;
    if (closedPeriods.some((p: any) => p.period === period)) {
      toast.error("Periode ini telah ditutup.");
      return;
    }
    const drafts = allPeriodRecords.filter((r: PayrollRecord) => r.status === "DRAFT");
    if (drafts.length === 0) {
      toast.info("Tidak ada slip gaji berstatus DRAFT pada periode ini.");
      return;
    }
    confirmModal.open({
      title: `Sahkan ${drafts.length} Slip Gaji Draft?`,
      message: `Sahkan dan finalkan ${drafts.length} slip gaji periode ${period}? Data yang disahkan akan terkunci dari pengubahan angka dan siap dicairkan oleh Keuangan.`,
      confirmLabel: "Ya, Sahkan Semua",
      variant: "info",
      onConfirm: () => {
        const nowIso = new Date().toISOString();
        drafts.forEach((r: PayrollRecord) => {
          updatePayrollRecord({
            ...r,
            status: "APPROVED",
            approvedBy: currentUser?.name || "Manager",
            approvedAt: nowIso,
          });
        });
        toast.success(`${drafts.length} slip gaji berhasil disahkan.`);
      },
    });
  };

  // Breakdown komponen slip gaji ke Sub-Kategori HRD & Personalia
  const getPayrollCategoryBreakdown = (record: PayrollRecord) => {
    return computePayrollCategoryBreakdown(record);
  };

  const disburseSinglePayrollRecord = (
    record: PayrollRecord,
    accountId: string,
    splitMode: "SPLIT_CATEGORY" | "SINGLE_COMBINED",
    silent: boolean = false
  ): boolean => {
    if (!canPay || isOwner) return false;
    const payCheck = validatePayrollMutation({
      action: "PAY",
      recordPeriod: record.period,
      existingStatus: record.status,
      closedPeriods: closedPeriods || [],
      paymentDatePeriod: getLocalPeriodString(),
      existingCashRefIds: (cashTransactions || []).map((t: any) => String(t.referenceId || "")),
      recordId: record.id,
    });
    if ("error" in payCheck) {
      if (!silent) toast.error(payCheck.error);
      return false;
    }

    const empName =
      employees.find((e: any) => e.id === record.employeeId)?.name ||
      users.find((u: any) => u.id === record.employeeId)?.name ||
      "Karyawan";

    const salaryCat =
      expenseCategories?.find((c: any) => c.id === "cat-gaji") ||
      expenseCategories?.find((c: any) => c.name.toLowerCase().includes("gaji"));

    const bonusCat =
      expenseCategories?.find((c: any) => c.id === "cat-tunjangan") ||
      expenseCategories?.find(
        (c: any) =>
          c.name.toLowerCase().includes("bonus") ||
          c.name.toLowerCase().includes("tunjangan")
      ) ||
      salaryCat;

    const breakdown = getPayrollCategoryBreakdown(record);
    const nowIso = new Date().toISOString();

    if (splitMode === "SPLIT_CATEGORY" && breakdown.netBonusAllowancePortion > 0 && breakdown.netBasicPortion > 0) {
      // 1. Transaksi Gaji Pokok -> Sub-Kategori "Gaji & Upah Karyawan" (cat-gaji)
      addCashTransaction({
        accountId,
        type: "CASH_OUT",
        date: nowIso,
        amount: breakdown.netBasicPortion,
        description: `Gaji Pokok Karyawan - ${empName} (${record.period})`,
        category: salaryCat ? salaryCat.name : "Gaji & Upah Karyawan",
        categoryId: salaryCat ? salaryCat.id : "cat-gaji",
        referenceId: record.id,
        items: breakdown.salaryItems,
        quantity: 1,
        unitPrice: breakdown.netBasicPortion,
      });

      // 2. Transaksi Bonus, Tunjangan & Lembur -> Sub-Kategori "Bonus, Kasbon & Tunjangan" (cat-tunjangan)
      addCashTransaction({
        accountId,
        type: "CASH_OUT",
        date: nowIso,
        amount: breakdown.netBonusAllowancePortion,
        description: `Tunjangan, Bonus & Lembur SDM - ${empName} (${record.period})`,
        category: bonusCat ? bonusCat.name : "Bonus, Kasbon & Tunjangan",
        categoryId: bonusCat ? bonusCat.id : "cat-tunjangan",
        referenceId: `${record.id}-bonus`,
        items: breakdown.bonusItems,
        quantity: breakdown.bonusItems.length || 1,
        unitPrice: breakdown.netBonusAllowancePortion,
      });
    } else if (record.netPay > 0) {
      // Gabung 1 Transaksi Slip Gaji Utuh (atau jika hanya salah satu komponen yang > 0)
      const isOnlyBonus = breakdown.netBasicPortion === 0 && breakdown.netBonusAllowancePortion > 0;
      const targetCat = isOnlyBonus ? bonusCat : salaryCat;
      addCashTransaction({
        accountId,
        type: "CASH_OUT",
        date: nowIso,
        amount: record.netPay,
        description: `Pembayaran Slip Gaji & Tunjangan - ${empName} (${record.period})`,
        category: targetCat ? targetCat.name : "Gaji & Upah Karyawan",
        categoryId: targetCat ? targetCat.id : "cat-gaji",
        referenceId: record.id,
        items: breakdown.combinedItems,
        quantity: breakdown.combinedItems.length || 1,
        unitPrice: record.netPay,
      });
    }

    updatePayrollRecord({
      ...record,
      status: "PAID",
      paidDate: nowIso,
      paidVia: accountId,
    });
    if (!silent) {
      toast.success(`Gaji ${empName} (${formatCurrency(record.netPay)}) berhasil dicairkan ke Buku Kas.`);
    }
    return true;
  };

  const handleQuickExportXlsx = async () => {
    if (currentPeriodRecords.length === 0) {
      toast.warning(`Tidak ada data penggajian untuk periode ${period} yang dapat diekspor.`);
      return;
    }
    try {
      await exportPayrollToXlsx({
        payroll: currentPeriodRecords,
        employees,
        settings,
        periodLabel: `Bulan_${period}`,
      });
      toast.success(`Laporan payroll periode ${period} berhasil diekspor ke Excel.`);
    } catch (err: any) {
      toast.error("Gagal mengekspor laporan payroll: " + (err?.message || err));
    }
  };

  const handleSelectManualEmployee = (empId: string) => {
    const contract =
      contracts.find((c: any) => c.employeeId === empId && c.status === "ACTIVE") ||
      contracts.find((c: any) => c.employeeId === empId);

    setManualForm((prev) => ({
      ...prev,
      employeeId: empId,
      basicSalary: contract?.basicSalary || 0,
      mealAllowance: contract?.mealAllowance || 0,
      positionAllowance: contract?.positionAllowance || 0,
      transportAllowance: contract?.transportAllowance || 0,
    }));
  };

  const resetManualForm = () => {
    setManualForm({
      employeeId: "",
      basicSalary: 0,
      mealAllowance: 0,
      positionAllowance: 0,
      transportAllowance: 0,
      kpiBonus: 0,
      targetBonus: 0,
      overtimePay: 0,
      alphaDeduction: 0,
      otherDeductions: 0,
      notes: "",
    });
  };

  const executeSaveManualPayroll = (existing?: PayrollRecord) => {
    const bSal = Math.round(Math.max(0, Number(manualForm.basicSalary) || 0));
    const mAll = Math.round(Math.max(0, Number(manualForm.mealAllowance) || 0));
    const pAll = Math.round(Math.max(0, Number(manualForm.positionAllowance) || 0));
    const tAll = Math.round(Math.max(0, Number(manualForm.transportAllowance) || 0));
    const kBon = Math.round(Math.max(0, Number(manualForm.kpiBonus) || 0));
    const tBon = Math.round(Math.max(0, Number(manualForm.targetBonus) || 0));
    const oPay = Math.round(Math.max(0, Number(manualForm.overtimePay) || 0));
    const aDed = Math.round(Math.max(0, Number(manualForm.alphaDeduction) || 0));
    const oDed = Math.round(Math.max(0, Number(manualForm.otherDeductions) || 0));

    const gross = bSal + mAll + pAll + tAll + kBon + tBon + oPay;
    const net = Math.max(0, gross - aDed - oDed);
    const cleanNote = manualForm.notes.trim();
    const formattedNote = cleanNote
      ? cleanNote.startsWith("[Manual]")
        ? cleanNote
        : `[Manual] ${cleanNote}`
      : "[Manual Entry]";

    const recordToSave: PayrollRecord = {
      id: existing ? existing.id : `pay-manual-${Date.now()}-${manualForm.employeeId}`,
      employeeId: manualForm.employeeId,
      period,
      basicSalary: bSal,
      mealAllowance: mAll,
      positionAllowance: pAll,
      transportAllowance: tAll,
      kpiBonus: kBon,
      targetBonus: tBon,
      overtimePay: oPay,
      alphaDeduction: aDed,
      otherDeductions: oDed,
      grossPay: gross,
      netPay: net,
      status: existing ? existing.status : ("DRAFT" as const),
      paidDate: existing ? existing.paidDate : null,
      paidVia: existing ? existing.paidVia : null,
      notes: formattedNote,
      createdBy: currentUser?.name || "Admin",
      createdAt: existing ? existing.createdAt : new Date().toISOString(),
    };

    if (existing) {
      updatePayrollRecord(recordToSave);
      toast.success("Slip gaji manual berhasil diperbarui.");
    } else {
      addPayrollRecord(recordToSave);
      toast.success("Slip gaji manual berhasil ditambahkan.");
    }

    setManualModalOpen(false);
    resetManualForm();
  };

  const handleSaveManualPayroll = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || isOwner) return;
    if (closedPeriods.some((p: any) => p.period === period)) {
      toast.error(`Periode ${period} telah ditutup. Tidak dapat membuat atau mengubah slip gaji.`);
      return;
    }
    if (!manualForm.employeeId) {
      toast.warning("Silakan pilih karyawan terlebih dahulu.");
      return;
    }

    const existing = (payrollRecords || []).find(
      (r: any) => r.employeeId === manualForm.employeeId && r.period === period
    );
    if (existing) {
      if (existing.status !== "DRAFT") {
        toast.error(`Slip gaji karyawan ini pada periode ${period} sudah berstatus ${existing.status} dan tidak bisa ditimpa.`);
        return;
      }
      confirmModal.open({
        title: "Timpa Slip Gaji Draft?",
        message: `Karyawan ini sudah memiliki slip gaji DRAFT pada periode ${period}. Timpa angka dengan entri manual ini?`,
        confirmLabel: "Ya, Timpa Slip",
        variant: "warning",
        onConfirm: () => executeSaveManualPayroll(existing),
      });
      return;
    }

    executeSaveManualPayroll(undefined);
  };

  // KPI Summary Calculations (based on whole period)
  const totalPayrollAmount = useMemo(() => {
    return allPeriodRecords.reduce((sum: number, r: any) => sum + (r.netPay || 0), 0);
  }, [allPeriodRecords]);

  const paidCount = useMemo(() => {
    return allPeriodRecords.filter((r: any) => r.status === "PAID").length;
  }, [allPeriodRecords]);

  const approvedCount = useMemo(() => {
    return allPeriodRecords.filter((r: any) => r.status === "APPROVED").length;
  }, [allPeriodRecords]);

  const draftCount = useMemo(() => {
    return allPeriodRecords.filter((r: any) => r.status === "DRAFT").length;
  }, [allPeriodRecords]);

  const avgNetPay = useMemo(() => {
    return allPeriodRecords.length > 0 ? Math.round(totalPayrollAmount / allPeriodRecords.length) : 0;
  }, [totalPayrollAmount, allPeriodRecords]);

  return (
    <div className="space-y-6">
      {/* ─── BRAND HERO & TOP BAR ─── */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white p-4 sm:p-5 rounded-3xl border border-slate-200/80 shadow-xs">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-brand-50 text-brand-700 border border-brand-200/80">
              <Sparkles className="w-3 h-3 text-brand-600" />
              Julia's • Payroll & Insentif Karyawan
            </span>
          </div>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
            Penggajian & Slip Gaji
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            Kalkulasi otomatis take-home pay berdasarkan kehadiran shift, KPI checklist & target omset.
          </p>
        </div>

        {/* Month Selector Pill */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-[11px] font-bold bg-slate-50/90 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700/70 tabular-nums whitespace-nowrap">
            <Calendar className="w-3.5 h-3.5 text-brand-600 dark:text-brand-300 shrink-0" />
            <span>Cut-Off: {formatPayrollCutoffLabel(settings?.payrollCutoffDay)}</span>
          </span>
          <CustomMonthPicker
            value={period}
            onChange={setPeriod}
            allowClear={false}
            placeholder="Pilih Periode Penggajian"
          />
        </div>
      </div>

      {/* ─── 4 BENTO KPI CARDS ─── */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {/* Card 1: Total Penggajian */}
        <motion.div
          whileHover={{ y: -2 }}
          className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/80 shadow-xs relative overflow-hidden"
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
              Total Penggajian
            </span>
            <div className="w-8 h-8 rounded-xl bg-brand-50 text-brand-600 border border-brand-200/80 flex items-center justify-center shrink-0">
              <RupiahSign className="w-4 h-4" />
            </div>
          </div>
          <div className="text-lg sm:text-2xl font-black text-slate-900 font-mono tracking-tight">
            {formatCurrency(totalPayrollAmount)}
          </div>
          <p className="text-[11px] text-slate-500 mt-1 flex items-center gap-1">
            <span>{allPeriodRecords.length} slip terdaftar</span>
          </p>
        </motion.div>

        {/* Card 2: Target Omzet Toko */}
        <motion.div
          whileHover={{ y: -2 }}
          className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/80 shadow-xs relative overflow-hidden"
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
              Target Omzet Toko
            </span>
            <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 border ${
              isTargetAchieved 
                ? "bg-emerald-50 text-emerald-600 border-emerald-200/80" 
                : "bg-brand-50 text-brand-600 border-brand-200/80"
            }`}>
              <Target className="w-4 h-4" />
            </div>
          </div>
          <div className={`text-lg sm:text-2xl font-black font-mono tracking-tight ${
            isTargetAchieved ? "text-emerald-700" : "text-brand-900"
          }`}>
            {monthlyTarget > 0 ? `${achievementRate.toFixed(1)}%` : "Belum Diatur"}
          </div>
          <p className="text-[11px] text-slate-500 mt-1 truncate">
            {isTargetAchieved ? "🎉 Tembus Target! Bonus Aktif" : `Omzet: ${formatCurrency(periodSales)}`}
          </p>
        </motion.div>

        {/* Card 3: Status Pencairan */}
        <motion.div
          whileHover={{ y: -2 }}
          className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/80 shadow-xs relative overflow-hidden"
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
              Status Pencairan
            </span>
            <div className="w-8 h-8 rounded-xl bg-brand-50 text-brand-600 border border-brand-200/80 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-4 h-4" />
            </div>
          </div>
          <div className="text-lg sm:text-2xl font-black text-slate-900 font-mono tracking-tight">
            {paidCount} <span className="text-sm font-medium text-slate-400">/ {allPeriodRecords.length}</span>
          </div>
          <p className="text-[11px] text-slate-500 mt-1 flex items-center gap-1.5 flex-wrap">
            <span className="text-emerald-700 font-bold">{paidCount} Dibayar</span>
            <span>•</span>
            <span className="text-brand-700 font-bold">{approvedCount} Sah</span>
            <span>•</span>
            <span className="text-amber-700 font-bold">{draftCount} Draft</span>
          </p>
        </motion.div>

        {/* Card 4: Rata-rata Take Home Pay */}
        <motion.div
          whileHover={{ y: -2 }}
          className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/80 shadow-xs relative overflow-hidden"
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
              Rata-rata THP
            </span>
            <div className="w-8 h-8 rounded-xl bg-purple-50 text-purple-600 border border-purple-200/80 flex items-center justify-center shrink-0">
              <Calculator className="w-4 h-4" />
            </div>
          </div>
          <div className="text-lg sm:text-2xl font-black text-slate-900 font-mono tracking-tight">
            {formatCurrency(avgNetPay)}
          </div>
          <p className="text-[11px] text-slate-500 mt-1">
            Per staf aktif periode berjalan
          </p>
        </motion.div>
      </div>

      {/* ─── FORMULA PENGGAJIAN COFFEE SHOP (TRANSPARAN & SEDERHANA) ─── */}
      <div className="bg-brand-gradient text-white rounded-3xl p-5 sm:p-6 shadow-xl border border-white/10 relative overflow-hidden">
        <div className="absolute top-0 right-0 w-96 h-96 bg-brand-600/10 rounded-full blur-3xl pointer-events-none -mr-20 -mt-20" />
        <div className="relative z-10">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-4 pb-3 border-b border-white/10">
            <div className="flex items-center gap-3">
              <span className="p-2.5 bg-brand-500/20 text-brand-300 rounded-2xl border border-brand-400/30 shrink-0">
                <Calculator className="w-5 h-5 text-brand-300" />
              </span>
              <div>
                <h3 className="text-sm sm:text-base font-bold text-white flex items-center gap-2">
                  Alur & Formula Payroll Coffee Shop Julia's
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-brand-500/20 text-brand-200 border border-brand-400/30 font-semibold">
                    SOP Terpadu
                  </span>
                </h3>
                <p className="text-xs text-slate-300 mt-0.5">
                  Penggajian difokuskan pada kehadiran nyata, tunjangan penanggung jawab shift (Leader), dan bonus omset toko.
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
            <div className="p-3 bg-white/5 rounded-2xl border border-white/10 backdrop-blur-xs">
              <span className="text-[10px] font-bold uppercase tracking-wider text-brand-300 block mb-1">1. Gaji Pokok Harian</span>
              <div className="font-black text-white text-sm">Hari Hadir × Upah Harian</div>
              <p className="text-[11px] text-slate-300 mt-1 leading-relaxed">
                Dihitung riil dari jumlah shift masuk aktif (Upah = Gaji Pokok / 26).
              </p>
            </div>

            <div className="p-3 bg-white/5 rounded-2xl border border-white/10 backdrop-blur-xs">
              <span className="text-[10px] font-bold uppercase tracking-wider text-brand-300 block mb-1">2. Makan & Transport</span>
              <div className="font-black text-white text-sm">Fasilitas Kehadiran</div>
              <p className="text-[11px] text-slate-300 mt-1 leading-relaxed">
                Uang makan & transport per hari hadir untuk operasional shift kerja.
              </p>
            </div>

            <div className="p-3 bg-white/5 rounded-2xl border border-white/10 backdrop-blur-xs">
              <span className="text-[10px] font-bold uppercase tracking-wider text-amber-300 block mb-1">3. Tunjangan Leader</span>
              <div className="font-black text-amber-200 text-sm">Tanggung Jawab Shift</div>
              <p className="text-[11px] text-slate-300 mt-1 leading-relaxed">
                Khusus Head Bar/Kitchen/Baker yang mengawal SOP & checklist divisi.
              </p>
            </div>

            <div className="p-3 bg-white/5 rounded-2xl border border-white/10 backdrop-blur-xs">
              <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-300 block mb-1">4. Bonus Omset Toko</span>
              <div className="font-black text-emerald-200 text-sm">Target Bersama Outlet</div>
              <p className="text-[11px] text-slate-300 mt-1 leading-relaxed">
                Jika penjualan toko tembus target bulanan, seluruh tim kecipratan bonus.
              </p>
            </div>

            <div className="p-3 bg-white/5 rounded-2xl border border-white/10 backdrop-blur-xs">
              <span className="text-[10px] font-bold uppercase tracking-wider text-rose-300 block mb-1">5. Potongan Disiplin</span>
              <div className="font-black text-rose-200 text-sm">Telat & Alpha</div>
              <p className="text-[11px] text-slate-300 mt-1 leading-relaxed">
                Hanya memotong jika staf terlambat jam kerja atau tidak masuk tanpa izin (Alpha).
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* ─── TARGET OMZET STORE BANNER & POLICIES ─── */}
      {monthlyTarget > 0 && (
        <div className={`p-4 sm:p-5 rounded-3xl border flex flex-col lg:flex-row lg:items-center justify-between gap-4 text-xs transition-all shadow-xs ${
          isTargetAchieved 
            ? "bg-emerald-50/80 border-emerald-200 text-emerald-950" 
            : "bg-brand-50/70 border-brand-200 text-brand-950"
        }`}>
          <div className="flex items-start sm:items-center gap-3">
            <span className={`p-2.5 rounded-2xl text-white shadow-xs shrink-0 ${isTargetAchieved ? "bg-emerald-600" : "bg-brand-600"}`}>
              <Target className="w-5 h-5" />
            </span>
            <div>
              <div className="font-bold flex items-center gap-2 text-sm flex-wrap">
                <span>Target Omzet Toko ({period}):</span>
                <span className="font-mono text-base font-black">{formatCurrency(periodSales)}</span>
                <span className="text-slate-400">/</span>
                <span className="font-mono font-bold text-slate-700">{formatCurrency(monthlyTarget)}</span>
                <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-black ${
                  isTargetAchieved ? "bg-emerald-200 text-emerald-900 border border-emerald-300" : "bg-brand-200 text-brand-900 border border-brand-300"
                }`}>
                  {achievementRate.toFixed(1)}%
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                {!isStoreBonusActive 
                  ? "⚠️ Pencairan Bonus Omzet Toko saat ini DINONAKTIFKAN oleh kebijakan Manajer (tidak akan masuk ke slip gaji)."
                  : isTargetAchieved 
                    ? `🎉 TEMBUS TARGET! Seluruh staf otomatis menerima bonus omzet +${formatCurrency(targetBonusPerEmployee)}.` 
                    : `Belum tembus target. Kurang ${formatCurrency(Math.max(0, monthlyTarget - periodSales))} lagi untuk mencairkan bonus omzet.`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-nowrap overflow-x-auto no-scrollbar">
            {/* Quick Toggle for Store Bonus */}
            <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-xl border border-slate-200 shadow-2xs shrink-0">
              <span className="text-xs font-semibold text-slate-700">Bonus Omzet:</span>
              <button
                type="button"
                disabled={!canEdit}
                onClick={() => {
                  if (!canEdit) return;
                  updateSettings({
                    ...settings,
                    enableStoreSalesBonus: settings?.enableStoreSalesBonus === false,
                  });
                }}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  settings?.enableStoreSalesBonus !== false
                    ? "bg-emerald-100 text-emerald-800 hover:bg-emerald-200 border border-emerald-300"
                    : "bg-slate-100 text-slate-500 hover:bg-slate-200 border border-slate-300"
                } ${!canEdit ? "opacity-60 cursor-not-allowed" : ""}`}
                title="Klik untuk aktifkan / nonaktifkan pencairan bonus omzet toko"
              >
                {settings?.enableStoreSalesBonus !== false ? "✓ AKTIF" : "✕ NONAKTIF"}
              </button>
            </div>

            {/* Quick Toggle for Leader Allowance */}
            <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-xl border border-slate-200 shadow-2xs shrink-0">
              <span className="text-xs font-semibold text-slate-700">Tunj. Leader:</span>
              <button
                type="button"
                disabled={!canEdit}
                onClick={() => {
                  if (!canEdit) return;
                  updateSettings({
                    ...settings,
                    enableLeaderAllowanceBonus: settings?.enableLeaderAllowanceBonus === false,
                  });
                }}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  settings?.enableLeaderAllowanceBonus !== false
                    ? "bg-brand-100 text-brand-800 hover:bg-brand-200 border border-brand-300"
                    : "bg-slate-100 text-slate-500 hover:bg-slate-200 border border-slate-300"
                } ${!canEdit ? "opacity-60 cursor-not-allowed" : ""}`}
                title="Klik untuk aktifkan / nonaktifkan pencairan tunjangan jabatan leader"
              >
                {settings?.enableLeaderAllowanceBonus !== false ? "✓ AKTIF" : "✕ NONAKTIF"}
              </button>
            </div>

            {isTargetAchieved && targetBonusPerEmployee > 0 && (
              <div className="bg-white px-3 py-1.5 rounded-xl border border-emerald-300 shadow-xs font-mono text-emerald-800 font-bold shrink-0 text-xs">
                +{formatCurrency(targetBonusPerEmployee)} / Staf
              </div>
            )}
          </div>
        </div>
      )}

      {/* ─── TAB NAVIGATION & ACTION TOOLBAR ─── */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-white p-2.5 rounded-3xl border border-slate-200/80 shadow-2xs">
        {/* Spring Sliding Tabs */}
        <div className="flex items-center gap-1.5 p-1 bg-slate-100/80 rounded-2xl relative">
          <button
            onClick={() => setActiveTab("list")}
            className={`relative z-10 flex items-center justify-center gap-2 py-2 px-3 sm:px-4 rounded-xl text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
              activeTab === "list" ? "text-brand-900" : "text-slate-500 hover:text-slate-800"
            }`}
          >
            {activeTab === "list" && (
              <motion.div
                layoutId="payrollMainTab"
                className="absolute inset-0 bg-white rounded-xl shadow-xs border border-slate-200/80"
                transition={{ type: "spring", stiffness: 450, damping: 32 }}
              />
            )}
            <span className="relative z-10 flex items-center gap-2">
              <FileText className="w-4 h-4" />
              <span>Daftar Slip Gaji</span>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                activeTab === "list" ? "bg-brand-100 text-brand-700" : "bg-slate-200 text-slate-600"
              }`}>
                {currentPeriodRecords.length}
              </span>
            </span>
          </button>

          {canGenerate && (
            <button
              type="button"
              onClick={() => setActiveTab("generate")}
              className={`relative z-10 flex items-center justify-center gap-2 py-2 px-3 sm:px-4 rounded-xl text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
                activeTab === "generate" ? "text-brand-900" : "text-slate-500 hover:text-slate-800"
              }`}
            >
              {activeTab === "generate" && (
                <motion.div
                  layoutId="payrollMainTab"
                  className="absolute inset-0 bg-white rounded-xl shadow-xs border border-slate-200/80"
                  transition={{ type: "spring", stiffness: 450, damping: 32 }}
                />
              )}
              <span className="relative z-10 flex items-center gap-2">
                <Calculator className="w-4 h-4" />
                <span>Generate & Preview</span>
                {generatedCalculations.some(c => !c.existingRecord) && (
                  <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                )}
              </span>
            </button>
          )}
        </div>

        {/* Toolbar Buttons */}
        {activeTab === "list" && (
          <div className="flex items-center gap-2 shrink-0 flex-nowrap overflow-x-auto no-scrollbar">
            {canEdit && (
              <button
                onClick={() => setManualModalOpen(true)}
                className="whitespace-nowrap shrink-0 flex items-center gap-1.5 px-3 py-2 bg-brand-50 border border-brand-200/80 hover:bg-brand-100 text-brand-700 rounded-xl text-xs font-bold transition-all shadow-2xs cursor-pointer active:scale-95"
                title="Buat slip gaji manual jika ada kekhususan data"
              >
                <Plus className="w-3.5 h-3.5 shrink-0" />
                <span>+ Slip Manual</span>
              </button>
            )}

            <button
              onClick={handleQuickExportXlsx}
              className="whitespace-nowrap shrink-0 flex items-center gap-1.5 px-3 py-2 bg-emerald-50 border border-emerald-300 hover:bg-emerald-100 text-emerald-800 rounded-xl text-xs font-bold transition-all shadow-2xs cursor-pointer active:scale-95"
              title="Unduh detail slip gaji periode ini dalam format Excel (.xlsx)"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>Excel</span>
            </button>

            <button
              onClick={() => setIsExportModalOpen(true)}
              className="whitespace-nowrap shrink-0 flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 rounded-xl text-xs font-semibold transition-all shadow-2xs cursor-pointer active:scale-95"
              title="Buka opsi ekspor lengkap (PDF Rekap, CSV)"
            >
              <Download className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>Laporan</span>
            </button>
          </div>
        )}
      </div>

      {/* ─── TAB 1: DAFTAR SLIP GAJI ─── */}
      {activeTab === "list" && (
        <div className="bg-white border border-slate-200/80 rounded-3xl overflow-hidden shadow-xs space-y-0">
          {/* OWNER READ-ONLY MONITORING BANNER (Aturan #5b) */}
          {isOwner && (
            <div className="m-4 sm:m-5 mb-0 bg-amber-500/10 border border-amber-300/80 rounded-2xl p-3.5 sm:p-4 text-xs text-amber-950 flex items-start gap-3">
              <div className="p-2 bg-amber-500 text-white rounded-xl shrink-0 mt-0.5 shadow-2xs">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <div className="flex-1">
                <div className="font-bold flex items-center gap-2">
                  <span>Mode Monitoring Owner (Strictly Read-Only)</span>
                  <span className="text-[10px] bg-amber-200/90 text-amber-900 px-2 py-0.5 rounded-full font-black border border-amber-300">
                    Aturan #5b
                  </span>
                </div>
                <p className="text-[11px] text-amber-900/80 mt-1 leading-relaxed">
                  Sesuai Aturan Sistem #5b, akun Owner bersifat strictly read-only untuk memantau status persetujuan, THP tim, dan riwayat transfer tanpa intervensi operasional kasir atau manajer. Tombol pengesahan, pembayaran, dan kalkulasi dinonaktifkan.
                </p>
              </div>
            </div>
          )}

          {/* Search bar & count */}
          <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-slate-50/60">
            <div>
              <h2 className="font-black text-slate-800 text-base">Daftar Slip Gaji ({period})</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Menampilkan {currentPeriodRecords.length} dari {allPeriodRecords.length} slip gaji periode ini
              </p>
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={15} />
              <input
                type="text"
                placeholder="Cari nama karyawan..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-3 py-2 bg-white border border-slate-200 rounded-xl text-base sm:text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 outline-none shadow-2xs transition-all"
              />
            </div>
          </div>

          {/* Status Filter Tabs & Manager Batch Action / Finance Readiness Indicator */}
          <div className="px-4 sm:px-5 py-3 border-b border-slate-100 bg-white flex flex-col md:flex-row md:items-center justify-between gap-3">
            {/* Status Filter Pills */}
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
              <button
                type="button"
                onClick={() => setStatusFilter("ALL")}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 cursor-pointer ${
                  statusFilter === "ALL"
                    ? "bg-brand-600 text-white shadow-2xs"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                }`}
              >
                Semua ({allPeriodRecords.length})
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter("DRAFT")}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 flex items-center gap-1.5 cursor-pointer ${
                  statusFilter === "DRAFT"
                    ? "bg-amber-600 text-white shadow-2xs"
                    : "bg-amber-50 text-amber-800 hover:bg-amber-100 border border-amber-200/60"
                }`}
              >
                <Clock className="w-3 h-3" />
                <span>Draft ({draftCount})</span>
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter("APPROVED")}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 flex items-center gap-1.5 cursor-pointer ${
                  statusFilter === "APPROVED"
                    ? "bg-brand-600 text-white shadow-2xs"
                    : "bg-brand-50 text-brand-800 hover:bg-brand-100 border border-brand-200/60"
                }`}
              >
                <CheckCircle2 className="w-3 h-3" />
                <span>Final / Disetujui ({approvedCount})</span>
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter("PAID")}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 flex items-center gap-1.5 cursor-pointer ${
                  statusFilter === "PAID"
                    ? "bg-emerald-600 text-white shadow-2xs"
                    : "bg-emerald-50 text-emerald-800 hover:bg-emerald-100 border border-emerald-200/60"
                }`}
              >
                <Wallet className="w-3 h-3" />
                <span>Dibayar / Lunas ({paidCount})</span>
              </button>
            </div>

            {/* Manager Batch Action / Finance Indicator */}
            <div className="flex items-center gap-2 shrink-0">
              {canApprove && draftCount > 0 && !closedPeriods.some((p: any) => p.period === period) && (
                <button
                  type="button"
                  onClick={handleApproveAllDrafts}
                  className="px-3 py-1.5 bg-brand-600 hover:bg-brand-700 text-white text-xs font-bold rounded-xl transition-all shadow-xs flex items-center gap-1.5 cursor-pointer active:scale-95"
                  title="Sahkan seluruh slip DRAFT periode ini menjadi FINAL (Disetujui)"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Sahkan Semua Draft ({draftCount})</span>
                </button>
              )}

              {canPay && approvedCount > 0 && !closedPeriods.some((p: any) => p.period === period) && (
                <button
                  type="button"
                  onClick={() => {
                    setPaymentAccountId(getDefaultPaymentAccountId());
                    setBulkPayModalOpen(true);
                  }}
                  className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-xs transition-all cursor-pointer active:scale-95"
                  title="Cairkan seluruh slip gaji berstatus FINAL (Disetujui) sekaligus ke Buku Kas"
                >
                  <Wallet className="w-3.5 h-3.5" />
                  <span>Cairkan Semua Slip Final ({approvedCount})</span>
                </button>
              )}
            </div>
          </div>

          {currentPeriodRecords.length === 0 ? (
            <div className="p-12 text-center text-slate-500">
              <div className="w-16 h-16 rounded-3xl bg-slate-100 flex items-center justify-center mx-auto text-slate-400 mb-3 border border-slate-200">
                <Calculator className="w-8 h-8" />
              </div>
              <p className="font-bold text-slate-700">Belum ada slip gaji pada periode {period}.</p>
              <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
                Anda dapat membuat slip gaji otomatis dari presensi shift atau menambahkannya secara manual.
              </p>
              {canGenerate && (
                <button 
                  type="button"
                  onClick={() => setActiveTab("generate")}
                  className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95"
                >
                  <Calculator className="w-3.5 h-3.5" />
                  <span>Generate Slip Gaji Sekarang</span>
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Desktop / Tablet Table View (hidden md:block) */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50/80 text-slate-500 text-xs uppercase tracking-wider border-b border-slate-200/80">
                      <th className="p-4 font-bold">Karyawan</th>
                      <th className="p-4 font-bold">Kehadiran Shift</th>
                      <th className="p-4 font-bold">Tunjangan & Bonus</th>
                      <th className="p-4 font-bold text-right">Gaji Pokok</th>
                      <th className="p-4 font-bold text-right text-emerald-700">Take Home Pay</th>
                      <th className="p-4 font-bold">Status</th>
                      <th className="p-4 font-bold text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="text-sm divide-y divide-slate-100">
                    {currentPeriodRecords.map((record: PayrollRecord) => {
                      const empObj = employees.find((e: any) => e.id === record.employeeId) || users.find((u: any) => u.id === record.employeeId);
                      const empName = empObj?.name || "Unknown";
                      const perf = getEmpPerformanceSummary(record.employeeId);
                      return (
                        <tr key={record.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="p-4">
                            <div className="font-bold text-slate-900">{empName}</div>
                            <div className="text-[11px] text-slate-400 flex items-center gap-1 mt-0.5">
                              <span>{empObj?.position || "Staff"} • {empObj?.department || "Main"}</span>
                              {record.matchedLeaderTier && (
                                <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                                  👑 {record.matchedLeaderTier.grade} ({record.matchedLeaderTier.payoutPercentage}%)
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="p-4">
                            <div className="flex flex-col gap-1 text-xs">
                              <span className="font-bold text-slate-800 flex items-center gap-1">
                                <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
                                {perf.presentDays} Hari Hadir
                              </span>
                              <div className="flex items-center gap-1.5 text-[11px] flex-wrap">
                                {perf.lateDays > 0 ? (
                                  <span className="text-amber-700 font-medium">({perf.lateDays} Terlambat)</span>
                                ) : (
                                  <span className="text-emerald-700 font-medium">(Tepat Waktu)</span>
                                )}
                                {perf.alphaDays > 0 && (
                                  <span className="text-rose-700 font-bold bg-rose-50 px-1 rounded border border-rose-200">
                                    {perf.alphaDays} Alpha
                                  </span>
                                )}
                              </div>
                              {/* Aturan #4: Lembur >8 jam hanya dihitung jika disetujui Manager */}
                              {perf.detectedOvertimeHours > 0 && (
                                <div className="mt-0.5">
                                  {record.overtimeApproved ? (
                                    <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200" title="Lembur disetujui Manager">
                                      ⚡ {record.overtimeHours || perf.detectedOvertimeHours}j Lembur Disetujui
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200" title="Durasi >8 jam terdeteksi, menunggu approval Manager (Aturan #4)">
                                      ⏳ {perf.detectedOvertimeHours}j Menunggu Approval
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          </td>
                          <td className="p-4">
                            <div className="flex flex-col gap-1 text-xs">
                              {record.positionAllowance > 0 && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200 w-fit">
                                  👑 Tunj. Leader +{formatCurrency(record.positionAllowance)}
                                </span>
                              )}
                              {(record.targetBonus || 0) > 0 && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200 w-fit">
                                  🎯 Bonus Omset +{formatCurrency(record.targetBonus)}
                                </span>
                              )}
                              {(record.overtimePay || 0) > 0 && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold text-purple-800 bg-purple-50 px-2 py-0.5 rounded border border-purple-200 w-fit">
                                  ⚡ Upah Lembur +{formatCurrency(record.overtimePay)}
                                </span>
                              )}
                              <span className="text-[11px] text-slate-500 font-medium">
                                Makan/Transport: +{formatCurrency(record.mealAllowance + (record.transportAllowance || 0))}
                              </span>
                            </div>
                          </td>
                          <td className="p-4 text-right font-mono font-bold text-slate-800">{formatCurrency(record.basicSalary)}</td>
                          <td className="p-4 text-right font-mono font-black text-emerald-700 text-base">{formatCurrency(record.netPay)}</td>
                          <td className="p-4">
                            {record.status === "DRAFT" && (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-amber-50 text-amber-800 rounded-lg text-xs font-bold border border-amber-200/80">
                                <Clock size={12} className="text-amber-600" /> Draft
                              </span>
                            )}
                            {record.status === "APPROVED" && (
                              <span
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-brand-50 text-brand-700 rounded-lg text-xs font-bold border border-brand-200"
                                title={`Disahkan oleh: ${record.approvedBy || "Manager"} pada ${record.approvedAt ? new Date(record.approvedAt).toLocaleDateString("id-ID") : "-"}`}
                              >
                                <CheckCircle size={12} className="text-brand-600" /> Final (Disetujui)
                              </span>
                            )}
                            {record.status === "PAID" && (
                              <span
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-emerald-50 text-emerald-700 rounded-lg text-xs font-bold border border-emerald-200"
                                title={record.paidDate ? `Lunas via kas pada ${new Date(record.paidDate).toLocaleDateString("id-ID")}` : "Lunas"}
                              >
                                <Wallet size={12} className="text-emerald-600" /> Dibayar (Lunas)
                              </span>
                            )}
                          </td>
                          <td className="p-4 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              {/* Lihat Slip Gaji - Semua role termasuk Owner */}
                              <button
                                onClick={() => setSelectedPayroll(record)}
                                className="p-2 text-slate-500 hover:text-brand-600 hover:bg-brand-50 rounded-xl transition-all cursor-pointer border border-transparent hover:border-brand-200"
                                title="Lihat Detail & Slip Gaji"
                              >
                                <FileText size={16} />
                              </button>

                              {/* DRAFT: Manager can edit or delete */}
                              {record.status === "DRAFT" && !isReadOnly && canEdit && !closedPeriods.some((p: any) => p.period === record.period) && (
                                <>
                                  <button
                                    onClick={() => setEditingPayroll(record)}
                                    className="p-2 text-slate-500 hover:text-amber-600 hover:bg-amber-50 rounded-xl transition-all cursor-pointer border border-transparent hover:border-amber-200"
                                    title="Edit Slip & Approval Lembur"
                                  >
                                    <Edit2 size={16} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      confirmModal.open({
                                        title: "Hapus Slip Gaji Draft?",
                                        message: `Hapus slip gaji DRAFT untuk ${empName} periode ${record.period}?`,
                                        confirmLabel: "Ya, Hapus",
                                        variant: "danger",
                                        onConfirm: () => {
                                          deletePayrollRecord(record.id);
                                          toast.success(`Slip gaji ${empName} berhasil dihapus.`);
                                        },
                                      });
                                    }}
                                    className="p-2 text-slate-500 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition-all cursor-pointer border border-transparent hover:border-rose-200"
                                    title="Hapus Slip Gaji (Draft)"
                                  >
                                    <Trash2 size={16} />
                                  </button>
                                </>
                              )}
                              
                              {/* DRAFT: Manager can Approve */}
                              {record.status === "DRAFT" && canApprove && !isReadOnly && !closedPeriods.some((p: any) => p.period === record.period) && (
                                <button
                                  onClick={() => handleUpdateStatus(record, "APPROVED")}
                                  className="px-2.5 py-1 bg-brand-600 hover:bg-brand-700 text-white text-xs rounded-xl font-bold transition-all shadow-2xs cursor-pointer active:scale-95 flex items-center gap-1"
                                  title="Sahkan Draf menjadi Final (Aturan #5)"
                                >
                                  <CheckCircle2 size={13} />
                                  <span>Sahkan</span>
                                </button>
                              )}
                              
                              {/* APPROVED: Manager can revert to DRAFT; Finance can Pay */}
                              {record.status === "APPROVED" && (
                                <>
                                  {canApprove && !isReadOnly && !closedPeriods.some((p: any) => p.period === record.period) && (
                                    <button
                                      onClick={() => handleUpdateStatus(record, "DRAFT")}
                                      className="p-2 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded-xl transition-all cursor-pointer border border-transparent hover:border-amber-200"
                                      title="Batal Sahkan (Kembalikan ke Draft untuk Koreksi)"
                                    >
                                      <RotateCcw size={15} />
                                    </button>
                                  )}
                                  {canPay && !isReadOnly && !closedPeriods.some((p: any) => p.period === record.period) && (
                                    <button
                                      onClick={() => handleUpdateStatus(record, "PAID")}
                                      className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white text-xs rounded-xl font-bold transition-all shadow-2xs cursor-pointer active:scale-95 flex items-center gap-1"
                                      title="Pencairan Kas Penggajian (Aturan #5)"
                                    >
                                      <Wallet size={13} />
                                      <span>Bayar</span>
                                    </button>
                                  )}
                                  <span title="Data disahkan & terkunci dari pengubahan langsung">
                                    <Lock size={15} className="text-slate-400 ml-1" />
                                  </span>
                                </>
                              )}

                              {/* PAID: Mutlak Immutable */}
                              {record.status === "PAID" && (
                                <span title="Slip gaji lunas dan mutlak immutable (tidak bisa diubah/dihapus)">
                                  <Lock size={16} className="text-emerald-600 ml-1" />
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile Card Feed View (block md:hidden) */}
              <div className="block md:hidden space-y-3 p-3 sm:p-4">
                {currentPeriodRecords.map((record) => {
                  const empObj = employees.find((e: any) => e.id === record.employeeId) || users.find((u: any) => u.id === record.employeeId);
                  const empName = empObj?.name || "Unknown";
                  const perf = getEmpPerformanceSummary(record.employeeId);
                  return (
                    <div
                      key={record.id}
                      className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-2xs hover:shadow-xs transition-all"
                    >
                      {/* Top Header */}
                      <div className="flex items-start justify-between gap-2.5 mb-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-10 h-10 rounded-xl bg-brand-50 text-brand-700 border border-brand-200/80 font-black flex items-center justify-center text-sm shrink-0 shadow-2xs">
                            {empName.slice(0, 2).toUpperCase()}
                          </div>
                          <div className="min-w-0">
                            <h4 className="font-black text-slate-900 text-sm truncate flex items-center gap-1.5">
                              <span>{empName}</span>
                              {record.matchedLeaderTier && (
                                <span className="text-[10px] font-bold text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200 shrink-0">
                                  👑 {record.matchedLeaderTier.grade}
                                </span>
                              )}
                            </h4>
                            <p className="text-xs text-slate-500 truncate">
                              {empObj?.position || "Staff"} • {empObj?.department || "Main"}
                            </p>
                          </div>
                        </div>

                        {/* Status Badge */}
                        <div className="shrink-0">
                          {record.status === "DRAFT" && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-amber-50 text-amber-800 rounded-lg text-xs font-bold border border-amber-200/80">
                              <Clock className="w-3 h-3 text-amber-600" /> Draft
                            </span>
                          )}
                          {record.status === "APPROVED" && (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 bg-brand-50 text-brand-700 rounded-lg text-xs font-bold border border-brand-200"
                              title={`Disahkan oleh ${record.approvedBy || "Manager"}`}
                            >
                              <CheckCircle className="w-3 h-3 text-brand-600" /> Disetujui
                            </span>
                          )}
                          {record.status === "PAID" && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-emerald-50 text-emerald-700 rounded-lg text-xs font-bold border border-emerald-200">
                              <Wallet className="w-3 h-3 text-emerald-600" /> Dibayar
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Attendance Pills */}
                      <div className="flex flex-wrap items-center gap-1.5 mb-3 bg-slate-50/80 p-2 rounded-xl border border-slate-100 text-xs">
                        <span className="font-bold text-slate-800 flex items-center gap-1">
                          <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
                          {perf.presentDays} Hadir
                        </span>
                        <span className="text-slate-300">•</span>
                        {perf.lateDays > 0 ? (
                          <span className="text-amber-700 font-semibold">{perf.lateDays} Terlambat</span>
                        ) : (
                          <span className="text-emerald-700 font-medium">Tepat Waktu</span>
                        )}
                        {perf.alphaDays > 0 && (
                          <>
                            <span className="text-slate-300">•</span>
                            <span className="text-rose-700 font-bold bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200">
                              {perf.alphaDays} Alpha
                            </span>
                          </>
                        )}
                        {perf.detectedOvertimeHours > 0 && (
                          <>
                            <span className="text-slate-300">•</span>
                            {record.overtimeApproved ? (
                              <span className="text-emerald-700 font-bold bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200">
                                ⚡ {record.overtimeHours || perf.detectedOvertimeHours}j Lembur Disetujui
                              </span>
                            ) : (
                              <span className="text-amber-700 font-bold bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                                ⏳ {perf.detectedOvertimeHours}j Menunggu Approval
                              </span>
                            )}
                          </>
                        )}
                      </div>

                      {/* Mini Bento Breakdown */}
                      <div className="grid grid-cols-2 gap-2 text-xs mb-3 bg-slate-50/60 p-2.5 rounded-xl border border-slate-100">
                        <div>
                          <span className="text-[10px] text-slate-500 block uppercase font-bold tracking-wider">Gaji Pokok</span>
                          <span className="font-mono font-bold text-slate-800 text-xs">
                            {formatCurrency(record.basicSalary)}
                          </span>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-500 block uppercase font-bold tracking-wider">Tunj. & Fasilitas</span>
                          <span className="font-mono font-bold text-brand-700 text-xs">
                            +{formatCurrency(record.mealAllowance + (record.transportAllowance || 0) + (record.positionAllowance || 0) + (record.targetBonus || 0) + (record.kpiBonus || 0) + (record.overtimePay || 0))}
                          </span>
                        </div>
                        {(record.alphaDeduction > 0 || (record.lateDeduction || 0) > 0 || record.otherDeductions > 0) && (
                          <div className="col-span-2 pt-1 border-t border-slate-200/60 flex justify-between items-center text-rose-600 font-medium">
                            <span className="text-[10px] uppercase font-bold tracking-wider">Total Potongan</span>
                            <span className="font-mono font-bold">
                              -{formatCurrency(record.alphaDeduction + (record.lateDeduction || 0) + record.otherDeductions)}
                            </span>
                          </div>
                        )}
                      </div>

                      {/* Footer: Take Home Pay + Actions */}
                      <div className="flex items-center justify-between pt-2.5 border-t border-slate-100">
                        <div>
                          <span className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">Take Home Pay</span>
                          <span className="font-mono font-black text-emerald-700 text-base">
                            {formatCurrency(record.netPay)}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => setSelectedPayroll(record)}
                            className="p-2 bg-slate-100 hover:bg-brand-50 text-slate-600 hover:text-brand-700 rounded-xl transition-colors cursor-pointer border border-slate-200/60 active:scale-95"
                            title="Lihat Slip Gaji"
                          >
                            <FileText className="w-4 h-4" />
                          </button>

                          {/* DRAFT: Manager can edit or delete */}
                          {record.status === "DRAFT" && !isReadOnly && canEdit && !closedPeriods.some((p: any) => p.period === record.period) && (
                            <>
                              <button
                                onClick={() => setEditingPayroll(record)}
                                className="p-2 bg-amber-50 hover:bg-amber-100 text-amber-700 rounded-xl transition-colors cursor-pointer border border-amber-200/80 active:scale-95"
                                title="Edit Slip"
                              >
                                <Edit2 className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  confirmModal.open({
                                    title: "Hapus Slip Gaji Draft?",
                                    message: `Hapus slip gaji DRAFT untuk ${empName} periode ${record.period}?`,
                                    confirmLabel: "Ya, Hapus",
                                    variant: "danger",
                                    onConfirm: () => {
                                      deletePayrollRecord(record.id);
                                      toast.success(`Slip gaji ${empName} berhasil dihapus.`);
                                    },
                                  });
                                }}
                                className="p-2 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-xl transition-colors cursor-pointer border border-rose-200/80 active:scale-95"
                                title="Hapus Slip"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </>
                          )}

                          {/* DRAFT: Manager can Approve */}
                          {record.status === "DRAFT" && canApprove && !isReadOnly && !closedPeriods.some((p: any) => p.period === record.period) && (
                            <button
                              onClick={() => handleUpdateStatus(record, "APPROVED")}
                              className="px-3 py-1.5 bg-brand-600 hover:bg-brand-700 text-white text-xs font-bold rounded-xl transition-colors shadow-2xs cursor-pointer active:scale-95"
                            >
                              Sahkan
                            </button>
                          )}

                          {/* APPROVED: Manager can revert; Finance can pay */}
                          {record.status === "APPROVED" && (
                            <>
                              {canApprove && !isReadOnly && !closedPeriods.some((p: any) => p.period === record.period) && (
                                <button
                                  onClick={() => handleUpdateStatus(record, "DRAFT")}
                                  className="p-2 bg-amber-50 hover:bg-amber-100 text-amber-700 rounded-xl transition-colors cursor-pointer border border-amber-200/80 active:scale-95"
                                  title="Batal Sahkan (Kembalikan ke Draft)"
                                >
                                  <RotateCcw className="w-4 h-4" />
                                </button>
                              )}
                              {canPay && !isReadOnly && !closedPeriods.some((p: any) => p.period === record.period) && (
                                <button
                                  onClick={() => handleUpdateStatus(record, "PAID")}
                                  className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition-colors shadow-2xs cursor-pointer active:scale-95 flex items-center gap-1"
                                >
                                  <Wallet className="w-3.5 h-3.5" />
                                  <span>Bayar</span>
                                </button>
                              )}
                              <span title="Data disahkan & terkunci dari pengubahan langsung">
                                <Lock className="w-4 h-4 text-slate-400" />
                              </span>
                            </>
                          )}

                          {/* PAID: Mutlak Immutable */}
                          {record.status === "PAID" && (
                            <span title="Slip gaji lunas dan mutlak immutable (tidak bisa diubah/dihapus)">
                              <Lock className="w-4 h-4 text-emerald-600" />
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {/* ─── TAB 2: GENERATE & PREVIEW GAJI ─── */}
      {activeTab === "generate" && (
        <div className="bg-white border border-slate-200/80 rounded-3xl overflow-hidden shadow-xs space-y-0">
          <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-slate-50/60">
            <div>
              <h2 className="font-black text-slate-800 text-base">Preview Kalkulasi Gaji ({period})</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Hitungan estimasi otomatis dari seluruh presensi dan SOP shift tim aktif
              </p>
            </div>
            <button 
              onClick={handleGenerateAll}
              className="w-full sm:w-auto bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all shadow-xs cursor-pointer active:scale-95 flex items-center justify-center gap-2"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Simpan & Generate Semua Draft</span>
            </button>
          </div>

          {/* Desktop Table View */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/80 text-slate-500 text-xs uppercase tracking-wider border-b border-slate-200/80">
                  <th className="p-4 font-bold">Karyawan</th>
                  <th className="p-4 font-bold">Presensi Shift</th>
                  <th className="p-4 font-bold text-right">Gaji Pokok</th>
                  <th className="p-4 font-bold text-right">Makan & Transport</th>
                  <th className="p-4 font-bold text-right">Tunj. Leader</th>
                  <th className="p-4 font-bold text-right">Bonus Omset</th>
                  <th className="p-4 font-bold text-right">Potongan</th>
                  <th className="p-4 font-bold text-right text-emerald-700">Take Home Pay</th>
                  <th className="p-4 font-bold">Status</th>
                </tr>
              </thead>
              <tbody className="text-sm divide-y divide-slate-100">
                {generatedCalculations.map(({ emp, calculation, existingRecord, performanceSummary }) => (
                  <tr key={emp.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="p-4">
                      <div className="font-bold text-slate-900">{emp.name}</div>
                      <div className="text-[11px] text-slate-400">{emp.position || "Staff"} • {emp.department || "Main"}</div>
                    </td>
                    <td className="p-4">
                      <div className="flex flex-col gap-1 text-xs">
                        <span className="font-bold text-slate-800 flex items-center gap-1">
                          <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
                          {performanceSummary.presentDays} Hari Hadir
                        </span>
                        <div className="flex items-center gap-1.5 text-[11px]">
                          {performanceSummary.lateDays > 0 ? (
                            <span className="text-amber-700 font-medium">({performanceSummary.lateDays} Terlambat)</span>
                          ) : (
                            <span className="text-emerald-700 font-medium">(Tepat Waktu)</span>
                          )}
                          {performanceSummary.alphaDays > 0 && (
                            <span className="text-rose-700 font-bold bg-rose-50 px-1 rounded border border-rose-200">
                              {performanceSummary.alphaDays} Alpha
                            </span>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="p-4 text-right font-mono font-bold text-slate-800">
                      {formatCurrency(calculation.basicSalary)}
                    </td>
                    <td className="p-4 text-right">
                      <div className="font-mono font-semibold">{formatCurrency(calculation.mealAllowance + (calculation.transportAllowance || 0))}</div>
                      <span className="text-[10px] text-slate-400 block mt-0.5">Kehadiran aktif</span>
                    </td>
                    <td className="p-4 text-right">
                      {calculation.positionAllowance > 0 ? (
                        <div>
                          <div className="font-mono font-bold text-amber-700">{formatCurrency(calculation.positionAllowance)}</div>
                          <span className="inline-flex items-center gap-1 mt-0.5 text-[10px] font-bold text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                            👑 {calculation.matchedLeaderTier?.grade || "Leader"} ({calculation.matchedLeaderTier?.payoutPercentage || 100}%)
                          </span>
                        </div>
                      ) : (
                        <span className="text-slate-400">-</span>
                      )}
                    </td>
                    <td className="p-4 text-right">
                      {(calculation.targetBonus || 0) > 0 ? (
                        <div>
                          <div className="font-mono font-bold text-emerald-700">+{formatCurrency(calculation.targetBonus)}</div>
                          <span className="inline-block mt-0.5 text-[10px] font-bold text-emerald-800 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200">
                            🎯 Tembus Target
                          </span>
                        </div>
                      ) : (
                        <span className="text-slate-400 text-xs">Belum capai</span>
                      )}
                    </td>
                    <td className="p-4 text-right text-rose-600">
                      <div className="font-mono font-semibold">-{formatCurrency(calculation.alphaDeduction + (calculation.lateDeduction || 0))}</div>
                      {(calculation.lateDeduction || 0) > 0 && (
                        <span className="text-[10px] text-amber-700 bg-amber-50 px-1 py-0.5 rounded border border-amber-200 block mt-0.5">
                          Telat: -{formatCurrency(calculation.lateDeduction || 0)}
                        </span>
                      )}
                      {calculation.alphaDeduction > 0 && (
                        <span className="text-[10px] text-rose-700 bg-rose-50 px-1 py-0.5 rounded border border-rose-200 block mt-0.5">
                          Alpha: -{formatCurrency(calculation.alphaDeduction)}
                        </span>
                      )}
                    </td>
                    <td className="p-4 text-right font-black text-emerald-700 font-mono text-base">{formatCurrency(calculation.netPay)}</td>
                    <td className="p-4">
                      {existingRecord ? (
                        <span className="px-2.5 py-1 bg-slate-100 text-slate-600 rounded-lg text-xs font-bold border border-slate-200">Sudah Digenerate</span>
                      ) : (
                        <span className="px-2.5 py-1 bg-amber-100 text-amber-800 rounded-lg text-xs font-bold border border-amber-300">Baru (Draft)</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile Card Feed View for Generated Calculations */}
          <div className="block md:hidden space-y-3 p-3 sm:p-4">
            {generatedCalculations.map(({ emp, calculation, existingRecord, performanceSummary }) => (
              <div
                key={emp.id}
                className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-2xs space-y-3"
              >
                <div className="flex items-start justify-between gap-2.5">
                  <div>
                    <h4 className="font-black text-slate-900 text-sm">{emp.name}</h4>
                    <p className="text-xs text-slate-500">{emp.position || "Staff"} • {emp.department || "Main"}</p>
                  </div>
                  <div>
                    {existingRecord ? (
                      <span className="px-2 py-0.5 bg-slate-100 text-slate-600 rounded-md text-[11px] font-bold border border-slate-200">Sudah Digenerate</span>
                    ) : (
                      <span className="px-2 py-0.5 bg-amber-100 text-amber-800 rounded-md text-[11px] font-bold border border-amber-300">Baru (Draft)</span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 bg-slate-50 p-2 rounded-xl border border-slate-100 text-xs">
                  <span className="font-bold text-slate-800">{performanceSummary.presentDays} Hari Hadir</span>
                  <span className="text-slate-300">•</span>
                  <span className="text-slate-500">{performanceSummary.lateDays} Terlambat</span>
                  {performanceSummary.alphaDays > 0 && (
                    <>
                      <span className="text-slate-300">•</span>
                      <span className="text-rose-600 font-bold">{performanceSummary.alphaDays} Alpha</span>
                    </>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50/60 p-2.5 rounded-xl border border-slate-100">
                  <div>
                    <span className="text-[10px] text-slate-500 block uppercase font-bold">Gaji Pokok</span>
                    <span className="font-mono font-bold text-slate-800">{formatCurrency(calculation.basicSalary)}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block uppercase font-bold">Makan & Transport</span>
                    <span className="font-mono font-bold text-brand-700">+{formatCurrency(calculation.mealAllowance + (calculation.transportAllowance || 0))}</span>
                  </div>
                  {calculation.positionAllowance > 0 && (
                    <div className="col-span-2 pt-1 border-t border-slate-200/60 flex justify-between items-center text-amber-800">
                      <span className="text-[10px] uppercase font-bold">Tunjangan Leader:</span>
                      <span className="font-mono font-bold">+{formatCurrency(calculation.positionAllowance)}</span>
                    </div>
                  )}
                  {(calculation.targetBonus || 0) > 0 && (
                    <div className="col-span-2 flex justify-between items-center text-emerald-700">
                      <span className="text-[10px] uppercase font-bold">Bonus Target Omzet:</span>
                      <span className="font-mono font-bold">+{formatCurrency(calculation.targetBonus)}</span>
                    </div>
                  )}
                  {(calculation.alphaDeduction > 0 || (calculation.lateDeduction || 0) > 0) && (
                    <div className="col-span-2 flex justify-between items-center text-rose-600 font-medium pt-1 border-t border-slate-200/60">
                      <span className="text-[10px] uppercase font-bold">Potongan Disiplin:</span>
                      <span className="font-mono font-bold">-{formatCurrency(calculation.alphaDeduction + (calculation.lateDeduction || 0))}</span>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                  <span className="text-xs font-bold text-slate-600">Take Home Pay:</span>
                  <span className="font-mono font-black text-emerald-700 text-base">{formatCurrency(calculation.netPay)}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ─── MODAL EDIT / KOREKSI SLIP GAJI ─── */}
      {createPortal(
        <AnimatePresence>
          {editingPayroll && (() => {
            const perfForEdit = getEmpPerformanceSummary(editingPayroll.employeeId);
            const isLocked = editingPayroll.status !== "DRAFT" || !canEdit;
            const empName = employees.find((e: any) => e.id === editingPayroll.employeeId)?.name || editingPayroll.employeeId;

            return (
              <motion.div
                key="payroll-edit-modal"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
                onClick={() => setEditingPayroll(null)}
                className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/60 backdrop-blur-xs p-3 sm:p-6 flex justify-center items-start sm:items-center"
              >
                <motion.div
                  initial={{ opacity: 0, scale: 0.96, y: 12 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, y: 8 }}
                  transition={{ type: "spring", damping: 28, stiffness: 360 }}
                  onClick={(e) => e.stopPropagation()}
                  className="my-auto bg-white dark:bg-slate-900 rounded-3xl w-full max-w-xl shadow-2xl flex flex-col max-h-[85vh] sm:max-h-[88vh] border border-slate-200/80 dark:border-slate-700/80 overflow-hidden"
                >
                <div className="flex justify-between items-center p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/60 shrink-0">
                  <div>
                    <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
                      <span>Edit & Koreksi Slip Gaji</span>
                      {isLocked && <Lock className="w-4 h-4 text-slate-400" />}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Karyawan: <strong>{empName}</strong> • Periode: {editingPayroll.period}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditingPayroll(null)}
                    className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl hover:bg-slate-200/60 dark:hover:bg-slate-700/60 transition-colors cursor-pointer"
                  >
                    <X size={20} />
                  </button>
                </div>
              
              <div className="p-4 sm:p-5 space-y-4 overflow-y-auto custom-scrollbar text-xs flex-1">
                {/* LOCKED BANNER IF NOT DRAFT (Aturan #5) */}
                {editingPayroll.status !== "DRAFT" ? (
                  <div className="bg-rose-50 border border-rose-200 p-3.5 rounded-2xl text-rose-950 flex items-start gap-3">
                    <div className="p-2 bg-rose-500 text-white rounded-xl shrink-0 mt-0.5 shadow-2xs">
                      <Lock className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="font-bold text-xs flex items-center gap-2">
                        <span>Slip Gaji Terkunci ({editingPayroll.status === "PAID" ? "Sudah Dibayar / Lunas" : "Sudah Disahkan / Final"})</span>
                        <span className="text-[10px] bg-rose-200 text-rose-900 px-1.5 py-0.2 rounded font-bold">Aturan #5</span>
                      </div>
                      <p className="text-[11px] text-rose-800 mt-1 leading-relaxed">
                        Sesuai Aturan Sistem #5, slip gaji yang telah berstatus <strong>{editingPayroll.status}</strong> terkunci dari pengubahan angka langsung.
                        {editingPayroll.status === "APPROVED" && canApprove && (
                          <span className="block mt-1 font-semibold">
                            Jika perlu melakukan koreksi, Manager dapat mengembalikan status ke DRAFT terlebih dahulu menggunakan tombol "Batal Sahkan" pada tabel.
                          </span>
                        )}
                        {editingPayroll.status === "PAID" && (
                          <span className="block mt-1 font-semibold">
                            Data yang sudah lunas berstatus mutlak immutable dan tidak dapat diubah kembali.
                          </span>
                        )}
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="bg-amber-50 border border-amber-200 p-3.5 rounded-2xl text-amber-900 text-xs leading-relaxed">
                    💡 <strong>Koreksi Fleksibel:</strong> Anda dapat menyesuaikan angka jika terdapat ketidaksesuaian absensi atau kesepakatan khusus. Total Take Home Pay akan dihitung otomatis secara live.
                  </div>
                )}

                {/* Komponen Penghasilan */}
                <div>
                  <span className="font-bold text-slate-700 uppercase tracking-wider block mb-2 pb-1 border-b border-slate-100">
                    A. Komponen Penghasilan / Tunjangan
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-600 font-semibold mb-1">Gaji Pokok (Upah Kehadiran)</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          placeholder="0"
                          min="0"
                          disabled={isLocked}
                          value={editingPayroll.basicSalary || ""}
                          onChange={(e) => {
                            const val = Math.max(0, Math.round(parseFloat(e.target.value) || 0));
                            setEditingPayroll((prev: any) => {
                              if (!prev) return null;
                              const gross = val + (prev.positionAllowance || 0) + (prev.mealAllowance || 0) + (prev.transportAllowance || 0) + (prev.kpiBonus || 0) + (prev.targetBonus || 0) + (prev.overtimePay || 0);
                              const net = Math.max(0, gross - (prev.alphaDeduction || 0) - (prev.lateDeduction || 0) - (prev.otherDeductions || 0));
                              return { ...prev, basicSalary: val, grossPay: gross, netPay: net };
                            });
                          }}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 text-base sm:text-xs font-mono tabular-nums disabled:bg-slate-100 dark:disabled:bg-slate-800/50 disabled:text-slate-400"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-slate-600 dark:text-slate-300 font-semibold mb-1">Tunjangan Jabatan (Leader)</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          disabled={isLocked}
                          value={editingPayroll.positionAllowance || ""}
                          onChange={(e) => {
                            const val = Math.max(0, Math.round(parseFloat(e.target.value) || 0));
                            setEditingPayroll((prev: any) => {
                              if (!prev) return null;
                              const gross = (prev.basicSalary || 0) + val + (prev.mealAllowance || 0) + (prev.transportAllowance || 0) + (prev.kpiBonus || 0) + (prev.targetBonus || 0) + (prev.overtimePay || 0);
                              const net = Math.max(0, gross - (prev.alphaDeduction || 0) - (prev.lateDeduction || 0) - (prev.otherDeductions || 0));
                              return { ...prev, positionAllowance: val, grossPay: gross, netPay: net };
                            });
                          }}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 text-base sm:text-xs font-mono tabular-nums disabled:bg-slate-100 dark:disabled:bg-slate-800/50 disabled:text-slate-400"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-slate-600 dark:text-slate-300 font-semibold mb-1">Uang Makan</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          disabled={isLocked}
                          value={editingPayroll.mealAllowance || ""}
                          onChange={(e) => {
                            const val = Math.max(0, Math.round(parseFloat(e.target.value) || 0));
                            setEditingPayroll((prev: any) => {
                              if (!prev) return null;
                              const gross = (prev.basicSalary || 0) + (prev.positionAllowance || 0) + val + (prev.transportAllowance || 0) + (prev.kpiBonus || 0) + (prev.targetBonus || 0) + (prev.overtimePay || 0);
                              const net = Math.max(0, gross - (prev.alphaDeduction || 0) - (prev.lateDeduction || 0) - (prev.otherDeductions || 0));
                              return { ...prev, mealAllowance: val, grossPay: gross, netPay: net };
                            });
                          }}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 text-base sm:text-xs font-mono tabular-nums disabled:bg-slate-100 dark:disabled:bg-slate-800/50 disabled:text-slate-400"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-slate-600 dark:text-slate-300 font-semibold mb-1">Uang Transport</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          disabled={isLocked}
                          value={editingPayroll.transportAllowance || ""}
                          onChange={(e) => {
                            const val = Math.max(0, Math.round(parseFloat(e.target.value) || 0));
                            setEditingPayroll((prev: any) => {
                              if (!prev) return null;
                              const gross = (prev.basicSalary || 0) + (prev.positionAllowance || 0) + (prev.mealAllowance || 0) + val + (prev.kpiBonus || 0) + (prev.targetBonus || 0) + (prev.overtimePay || 0);
                              const net = Math.max(0, gross - (prev.alphaDeduction || 0) - (prev.lateDeduction || 0) - (prev.otherDeductions || 0));
                              return { ...prev, transportAllowance: val, grossPay: gross, netPay: net };
                            });
                          }}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 text-base sm:text-xs font-mono tabular-nums disabled:bg-slate-100 dark:disabled:bg-slate-800/50 disabled:text-slate-400"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-slate-600 dark:text-slate-300 font-semibold mb-1">Bonus KPI / Capaian</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          disabled={isLocked}
                          value={editingPayroll.kpiBonus || ""}
                          onChange={(e) => {
                            const val = Math.max(0, Math.round(parseFloat(e.target.value) || 0));
                            setEditingPayroll((prev: any) => {
                              if (!prev) return null;
                              const gross = (prev.basicSalary || 0) + (prev.positionAllowance || 0) + (prev.mealAllowance || 0) + (prev.transportAllowance || 0) + val + (prev.targetBonus || 0) + (prev.overtimePay || 0);
                              const net = Math.max(0, gross - (prev.alphaDeduction || 0) - (prev.lateDeduction || 0) - (prev.otherDeductions || 0));
                              return { ...prev, kpiBonus: val, grossPay: gross, netPay: net };
                            });
                          }}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 text-base sm:text-xs font-mono tabular-nums disabled:bg-slate-100 dark:disabled:bg-slate-800/50 disabled:text-slate-400"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-slate-600 dark:text-slate-300 font-semibold mb-1">Bonus Omset Toko</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          disabled={isLocked}
                          value={editingPayroll.targetBonus || ""}
                          onChange={(e) => {
                            const val = Math.max(0, Math.round(parseFloat(e.target.value) || 0));
                            setEditingPayroll((prev: any) => {
                              if (!prev) return null;
                              const gross = (prev.basicSalary || 0) + (prev.positionAllowance || 0) + (prev.mealAllowance || 0) + (prev.transportAllowance || 0) + (prev.kpiBonus || 0) + val + (prev.overtimePay || 0);
                              const net = Math.max(0, gross - (prev.alphaDeduction || 0) - (prev.lateDeduction || 0) - (prev.otherDeductions || 0));
                              return { ...prev, targetBonus: val, grossPay: gross, netPay: net };
                            });
                          }}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 text-base sm:text-xs font-mono tabular-nums disabled:bg-slate-100 dark:disabled:bg-slate-800/50 disabled:text-slate-400"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* ─── PERSETUJUAN LEMBUR STAF OLEH MANAGER (ATURAN #4) ─── */}
                <div className="bg-slate-50 border border-slate-200/90 rounded-2xl p-3.5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="p-1.5 bg-amber-100 text-amber-800 rounded-lg">
                        <Zap className="w-4 h-4 text-amber-600" />
                      </span>
                      <div>
                        <div className="font-bold text-slate-800 text-xs">Persetujuan Lembur Staf (Aturan Operasional #4)</div>
                        <div className="text-[11px] text-slate-500">
                          Durasi &gt; 8 jam hanya dihitung lembur jika disetujui Manajer (tidak otomatis cair).
                        </div>
                      </div>
                    </div>
                    <span className="text-[11px] font-mono px-2 py-0.5 bg-slate-200/80 rounded-md font-bold text-slate-700">
                      Terdeteksi: {perfForEdit.detectedOvertimeHours} Jam (&gt;8j)
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-200/60">
                    <div className="sm:col-span-1 flex items-center">
                      <label className="flex items-center gap-2 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          disabled={isLocked}
                          checked={Boolean(editingPayroll.overtimeApproved)}
                          onChange={(e) => {
                            const isApproved = e.target.checked;
                            const hours = isApproved ? (editingPayroll.overtimeHours || perfForEdit.detectedOvertimeHours) : 0;
                            const rate = editingPayroll.overtimeRate || perfForEdit.hourlyWage;
                            const otPay = isApproved ? Math.round(hours * rate) : 0;

                            setEditingPayroll((prev: any) => {
                              if (!prev) return null;
                              const gross = (prev.basicSalary || 0) + (prev.positionAllowance || 0) + (prev.mealAllowance || 0) + (prev.transportAllowance || 0) + (prev.kpiBonus || 0) + (prev.targetBonus || 0) + otPay;
                              const net = Math.max(0, gross - (prev.alphaDeduction || 0) - (prev.lateDeduction || 0) - (prev.otherDeductions || 0));
                              return {
                                ...prev,
                                overtimeApproved: isApproved,
                                overtimeHours: hours,
                                overtimeRate: rate,
                                overtimePay: otPay,
                                grossPay: gross,
                                netPay: net,
                              };
                            });
                          }}
                          className="w-4 h-4 text-brand-600 rounded focus:ring-brand-500 border-slate-300"
                        />
                        <span className="font-bold text-slate-700 text-xs">
                          {editingPayroll.overtimeApproved ? "✓ Lembur Disetujui" : "Belum Disetujui"}
                        </span>
                      </label>
                    </div>

                    <div>
                      <label className="block text-slate-600 font-semibold mb-1 text-[11px]">Jam Lembur Disetujui</label>
                      <input
                        type="number"
                        min="0"
                        step="0.5"
                        disabled={isLocked || !editingPayroll.overtimeApproved}
                        value={editingPayroll.overtimeHours ?? (editingPayroll.overtimeApproved ? perfForEdit.detectedOvertimeHours : 0)}
                        onChange={(e) => {
                          const hours = Math.max(0, parseFloat(e.target.value) || 0);
                          const rate = editingPayroll.overtimeRate || perfForEdit.hourlyWage;
                          const otPay = editingPayroll.overtimeApproved ? Math.round(hours * rate) : 0;
                          setEditingPayroll((prev: any) => {
                            if (!prev) return null;
                            const gross = (prev.basicSalary || 0) + (prev.positionAllowance || 0) + (prev.mealAllowance || 0) + (prev.transportAllowance || 0) + (prev.kpiBonus || 0) + (prev.targetBonus || 0) + otPay;
                            const net = Math.max(0, gross - (prev.alphaDeduction || 0) - (prev.lateDeduction || 0) - (prev.otherDeductions || 0));
                            return {
                              ...prev,
                              overtimeHours: hours,
                              overtimePay: otPay,
                              grossPay: gross,
                              netPay: net,
                            };
                          });
                        }}
                        className="w-full px-3 py-1.5 border border-slate-300 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 font-mono disabled:bg-slate-100 disabled:text-slate-400"
                      />
                    </div>

                    <div>
                      <label className="block text-slate-600 font-semibold mb-1 text-[11px]">Tarif Lembur / Jam</label>
                      <div className="relative">
                        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-[10px] pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          disabled={isLocked || !editingPayroll.overtimeApproved}
                          value={editingPayroll.overtimeRate ?? perfForEdit.hourlyWage}
                          onChange={(e) => {
                            const rate = Math.max(0, parseFloat(e.target.value) || 0);
                            const hours = editingPayroll.overtimeHours || 0;
                            const otPay = editingPayroll.overtimeApproved ? Math.round(hours * rate) : 0;
                            setEditingPayroll((prev: any) => {
                              if (!prev) return null;
                              const gross = (prev.basicSalary || 0) + (prev.positionAllowance || 0) + (prev.mealAllowance || 0) + (prev.transportAllowance || 0) + (prev.kpiBonus || 0) + (prev.targetBonus || 0) + otPay;
                              const net = Math.max(0, gross - (prev.alphaDeduction || 0) - (prev.lateDeduction || 0) - (prev.otherDeductions || 0));
                              return {
                                ...prev,
                                overtimeRate: rate,
                                overtimePay: otPay,
                                grossPay: gross,
                                netPay: net,
                              };
                            });
                          }}
                          className="w-full pl-7 pr-2 py-1.5 border border-slate-300 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 font-mono disabled:bg-slate-100 disabled:text-slate-400"
                        />
                      </div>
                    </div>
                  </div>

                  {editingPayroll.overtimeApproved && (
                    <div className="flex justify-between items-center text-xs bg-amber-50/80 p-2.5 rounded-xl border border-amber-200/80 text-amber-900">
                      <span>Total Upah Lembur Tambahan:</span>
                      <span className="font-mono font-bold text-amber-800">
                        +{formatCurrency(editingPayroll.overtimePay || 0)}
                      </span>
                    </div>
                  )}
                </div>

                {/* Komponen Potongan */}
                <div>
                  <span className="font-bold text-rose-700 uppercase tracking-wider block mb-2 pb-1 border-b border-rose-100">
                    B. Komponen Potongan
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-slate-600 font-semibold mb-1">Potongan Alpha</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-rose-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          disabled={isLocked}
                          value={editingPayroll.alphaDeduction || ""}
                          onChange={(e) => {
                            const val = Math.max(0, Math.round(parseFloat(e.target.value) || 0));
                            setEditingPayroll((prev: any) => {
                              if (!prev) return null;
                              const net = Math.max(0, prev.grossPay - val - (prev.lateDeduction || 0) - (prev.otherDeductions || 0));
                              return { ...prev, alphaDeduction: val, netPay: net };
                            });
                          }}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 text-base sm:text-xs font-mono tabular-nums disabled:bg-slate-100 dark:disabled:bg-slate-800/50 disabled:text-slate-400"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-slate-600 dark:text-slate-300 font-semibold mb-1">Potongan Telat</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-rose-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          disabled={isLocked}
                          value={editingPayroll.lateDeduction || ""}
                          onChange={(e) => {
                            const val = Math.max(0, Math.round(parseFloat(e.target.value) || 0));
                            setEditingPayroll((prev: any) => {
                              if (!prev) return null;
                              const net = Math.max(0, prev.grossPay - (prev.alphaDeduction || 0) - val - (prev.otherDeductions || 0));
                              return { ...prev, lateDeduction: val, netPay: net };
                            });
                          }}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 text-base sm:text-xs font-mono tabular-nums disabled:bg-slate-100 dark:disabled:bg-slate-800/50 disabled:text-slate-400"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-slate-600 dark:text-slate-300 font-semibold mb-1">Potongan Lainnya</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-rose-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          disabled={isLocked}
                          value={editingPayroll.otherDeductions || ""}
                          onChange={(e) => {
                            const val = Math.max(0, Math.round(parseFloat(e.target.value) || 0));
                            setEditingPayroll((prev: any) => {
                              if (!prev) return null;
                              const net = Math.max(0, prev.grossPay - (prev.alphaDeduction || 0) - (prev.lateDeduction || 0) - val);
                              return { ...prev, otherDeductions: val, netPay: net };
                            });
                          }}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 text-base sm:text-xs font-mono tabular-nums disabled:bg-slate-100 dark:disabled:bg-slate-800/50 disabled:text-slate-400"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Catatan Koreksi */}
                <div>
                  <label className="block text-slate-600 dark:text-slate-300 font-semibold mb-1">Catatan Slip Gaji / Alasan Koreksi</label>
                  <input
                    type="text"
                    disabled={isLocked}
                    placeholder="Misal: Penyesuaian lembur event akhir pekan..."
                    value={editingPayroll.notes || ""}
                    onChange={(e) => setEditingPayroll((prev: any) => prev ? { ...prev, notes: e.target.value } : null)}
                    className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 text-base sm:text-xs disabled:bg-slate-100 dark:disabled:bg-slate-800/50 disabled:text-slate-400"
                  />
                </div>
                
                {/* Ringkasan Akhir */}
                <div className="bg-brand-gradient text-white p-4 rounded-2xl shadow-xs">
                  <div className="flex justify-between text-xs text-brand-100 mb-1">
                    <span>Total Penghasilan Kotor (Gross):</span>
                    <span className="font-mono tabular-nums font-bold text-white">{formatCurrency(editingPayroll.grossPay)}</span>
                  </div>
                  <div className="flex justify-between text-xs text-rose-200 mb-2">
                    <span>Total Seluruh Potongan:</span>
                    <span className="font-mono tabular-nums font-bold text-rose-200">
                      -{formatCurrency((editingPayroll.alphaDeduction || 0) + (editingPayroll.lateDeduction || 0) + (editingPayroll.otherDeductions || 0))}
                    </span>
                  </div>
                  <div className="flex justify-between text-base font-black border-t border-white/20 pt-2 text-emerald-300">
                    <span>Take Home Pay (Diterima):</span>
                    <span className="font-mono tabular-nums text-lg">{formatCurrency(editingPayroll.netPay)}</span>
                  </div>
                </div>
              </div>

              <div className="p-4 sm:p-5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 bg-slate-50/90 dark:bg-slate-800/60 shrink-0">
                <div>
                  <div className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Take Home Pay</div>
                  <div className="text-base sm:text-lg font-black text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
                    {formatCurrency(editingPayroll.netPay)}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingPayroll(null)}
                    className="px-4 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 font-bold rounded-xl text-xs transition-colors cursor-pointer shadow-2xs"
                  >
                    {isLocked ? "Tutup" : "Batal"}
                  </button>
                  {!isLocked && (
                    <button
                      type="button"
                      onClick={() => {
                        const check = validatePayrollMutation({
                          action: "UPDATE",
                          recordPeriod: editingPayroll.period,
                          existingStatus: editingPayroll.status,
                          closedPeriods,
                          recordId: editingPayroll.id,
                        });
                        if ("error" in check) {
                          toast.error(check.error);
                          return;
                        }
                        updatePayrollRecord(editingPayroll);
                        toast.success(`Koreksi slip gaji ${empName} berhasil disimpan.`);
                        setEditingPayroll(null);
                      }}
                      className="px-4 py-2.5 bg-brand-600 hover:bg-brand-700 text-white font-bold rounded-xl text-xs transition-colors shadow-xs cursor-pointer active:scale-95"
                    >
                      Simpan Hasil Koreksi
                    </button>
                  )}
                </div>
              </div>
              </motion.div>
            </motion.div>
          );
        })()}
        </AnimatePresence>,
        document.body
      )}

      {/* ─── MODAL BUAT SLIP GAJI MANUAL ─── */}
      {createPortal(
        <AnimatePresence>
          {manualModalOpen && (
            <motion.div
              key="payroll-manual-modal"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18, ease: "easeOut" }}
              onClick={() => setManualModalOpen(false)}
              className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/60 backdrop-blur-xs p-3 sm:p-6 flex justify-center items-start sm:items-center"
            >
              <motion.div
                initial={{ opacity: 0, scale: 0.96, y: 12 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.96, y: 8 }}
                transition={{ type: "spring", damping: 28, stiffness: 360 }}
                onClick={(e) => e.stopPropagation()}
                className="my-auto bg-white dark:bg-slate-900 rounded-3xl w-full max-w-xl shadow-2xl flex flex-col max-h-[85vh] sm:max-h-[88vh] border border-slate-200/80 dark:border-slate-700/80 overflow-hidden"
              >
              <div className="flex justify-between items-center p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/60 shrink-0">
                <div>
                  <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-slate-100">Buat Slip Gaji Manual</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Periode: {period} • Buat slip gaji kustom jika terdapat staf baru atau kondisi khusus
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setManualModalOpen(false)}
                  className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl hover:bg-slate-200/60 dark:hover:bg-slate-700/60 transition-colors cursor-pointer"
                >
                  <X size={20} />
                </button>
              </div>

            <form onSubmit={handleSaveManualPayroll} className="flex flex-col flex-1 overflow-hidden">
              <div className="p-4 sm:p-5 space-y-4 overflow-y-auto custom-scrollbar text-xs flex-1">
                {/* Pilih Karyawan */}
                <div>
                  <label className="block text-slate-700 font-bold mb-1 uppercase tracking-wider text-[11px]">
                    Pilih Karyawan <span className="text-rose-500">*</span>
                  </label>
                  <CustomSelect
                    required
                    value={manualForm.employeeId}
                    onChange={handleSelectManualEmployee}
                    placeholder="-- Pilih Staf Karyawan --"
                    options={[
                      { value: "", label: "-- Pilih Staf Karyawan --" },
                      ...employees.map((emp: any) => ({
                        value: emp.id,
                        label: `${emp.name} (${emp.position || "Staff"} • ${emp.department || "Main"})`,
                      })),
                    ]}
                    buttonClassName="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-base sm:text-xs font-semibold bg-white"
                  />
                </div>

                {/* Penghasilan */}
                <div>
                  <span className="font-bold text-slate-700 uppercase tracking-wider block mb-2 pb-1 border-b border-slate-100">
                    A. Komponen Penghasilan
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-600 font-semibold mb-1">Gaji Pokok (IDR)</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          value={manualForm.basicSalary || ""}
                          onChange={(e) => setManualForm(prev => ({ ...prev, basicSalary: Math.max(0, Math.round(parseFloat(e.target.value) || 0)) }))}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 font-mono tabular-nums text-base sm:text-xs"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-slate-600 dark:text-slate-300 font-semibold mb-1">Tunjangan Jabatan (IDR)</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          value={manualForm.positionAllowance || ""}
                          onChange={(e) => setManualForm(prev => ({ ...prev, positionAllowance: Math.max(0, Math.round(parseFloat(e.target.value) || 0)) }))}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 font-mono tabular-nums text-base sm:text-xs"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-slate-600 dark:text-slate-300 font-semibold mb-1">Uang Makan (IDR)</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          value={manualForm.mealAllowance || ""}
                          onChange={(e) => setManualForm(prev => ({ ...prev, mealAllowance: Math.max(0, Math.round(parseFloat(e.target.value) || 0)) }))}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 font-mono tabular-nums text-base sm:text-xs"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-slate-600 dark:text-slate-300 font-semibold mb-1">Uang Transport (IDR)</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          value={manualForm.transportAllowance || ""}
                          onChange={(e) => setManualForm(prev => ({ ...prev, transportAllowance: Math.max(0, Math.round(parseFloat(e.target.value) || 0)) }))}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 font-mono tabular-nums text-base sm:text-xs"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-slate-600 dark:text-slate-300 font-semibold mb-1">Bonus KPI / Capaian (IDR)</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          value={manualForm.kpiBonus || ""}
                          onChange={(e) => setManualForm(prev => ({ ...prev, kpiBonus: Math.max(0, Math.round(parseFloat(e.target.value) || 0)) }))}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 font-mono tabular-nums text-base sm:text-xs"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-slate-600 dark:text-slate-300 font-semibold mb-1">Bonus Omset Toko (IDR)</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          value={manualForm.targetBonus || ""}
                          onChange={(e) => setManualForm(prev => ({ ...prev, targetBonus: Math.max(0, Math.round(parseFloat(e.target.value) || 0)) }))}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 font-mono tabular-nums text-base sm:text-xs"
                        />
                      </div>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-slate-600 dark:text-slate-300 font-semibold mb-1">Lembur / Insentif (IDR)</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          value={manualForm.overtimePay || ""}
                          onChange={(e) => setManualForm(prev => ({ ...prev, overtimePay: Math.max(0, Math.round(parseFloat(e.target.value) || 0)) }))}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 font-mono tabular-nums text-base sm:text-xs"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Potongan */}
                <div>
                  <span className="font-bold text-rose-700 dark:text-rose-400 uppercase tracking-wider block mb-2 pb-1 border-b border-rose-100 dark:border-rose-500/20">
                    B. Potongan
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-600 dark:text-slate-300 font-semibold mb-1">Potongan Alpha (IDR)</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-rose-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          value={manualForm.alphaDeduction || ""}
                          onChange={(e) => setManualForm(prev => ({ ...prev, alphaDeduction: Math.max(0, Math.round(parseFloat(e.target.value) || 0)) }))}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 font-mono tabular-nums text-base sm:text-xs"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-slate-600 dark:text-slate-300 font-semibold mb-1">Potongan Terlambat / Lainnya (IDR)</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-rose-400 font-semibold text-xs pointer-events-none select-none">Rp</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          value={manualForm.otherDeductions || ""}
                          onChange={(e) => setManualForm(prev => ({ ...prev, otherDeductions: Math.max(0, Math.round(parseFloat(e.target.value) || 0)) }))}
                          className="w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 font-mono tabular-nums text-base sm:text-xs"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Catatan */}
                <div>
                  <label className="block text-slate-600 dark:text-slate-300 font-semibold mb-1">Catatan Khusus</label>
                  <input
                    type="text"
                    placeholder="Alasan pembuatan manual / catatan untuk karyawan..."
                    value={manualForm.notes}
                    onChange={(e) => setManualForm(prev => ({ ...prev, notes: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 rounded-xl focus:ring-2 focus:ring-brand-500/20 text-base sm:text-xs"
                  />
                </div>

                {/* Live Preview Take Home Pay */}
                {(() => {
                  const gross = (manualForm.basicSalary || 0) + (manualForm.mealAllowance || 0) + (manualForm.positionAllowance || 0) + (manualForm.transportAllowance || 0) + (manualForm.kpiBonus || 0) + (manualForm.targetBonus || 0) + (manualForm.overtimePay || 0);
                  const deductions = (manualForm.alphaDeduction || 0) + (manualForm.otherDeductions || 0);
                  const net = Math.max(0, gross - deductions);
                  return (
                    <div className="bg-brand-gradient text-white p-4 rounded-2xl shadow-xs">
                      <div className="flex justify-between text-xs text-brand-100 mb-1">
                        <span>Penghasilan Kotor:</span>
                        <span className="font-mono tabular-nums font-bold text-white">{formatCurrency(gross)}</span>
                      </div>
                      <div className="flex justify-between text-xs text-rose-200 mb-2">
                        <span>Total Potongan:</span>
                        <span className="font-mono tabular-nums font-bold text-rose-200">-{formatCurrency(deductions)}</span>
                      </div>
                      <div className="flex justify-between text-base font-black border-t border-white/20 pt-2 text-emerald-300">
                        <span>Take Home Pay Diterima:</span>
                        <span className="font-mono tabular-nums text-lg">{formatCurrency(net)}</span>
                      </div>
                    </div>
                  );
                })()}
              </div>

              {(() => {
                const gross = (manualForm.basicSalary || 0) + (manualForm.mealAllowance || 0) + (manualForm.positionAllowance || 0) + (manualForm.transportAllowance || 0) + (manualForm.kpiBonus || 0) + (manualForm.targetBonus || 0) + (manualForm.overtimePay || 0);
                const deductions = (manualForm.alphaDeduction || 0) + (manualForm.otherDeductions || 0);
                const net = Math.max(0, gross - deductions);
                return (
                  <div className="p-4 sm:p-5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 bg-slate-50/90 dark:bg-slate-800/60 shrink-0">
                    <div>
                      <div className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Take Home Pay</div>
                      <div className="text-base sm:text-lg font-black text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
                        {formatCurrency(net)}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setManualModalOpen(false)}
                        className="px-4 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 font-bold rounded-xl text-xs transition-colors cursor-pointer shadow-2xs"
                      >
                        Batal
                      </button>
                      <button
                        type="submit"
                        className="px-5 py-2.5 bg-brand-600 hover:bg-brand-700 text-white font-bold rounded-xl text-xs transition-colors shadow-xs cursor-pointer active:scale-95"
                      >
                        Simpan Slip Gaji Manual
                      </button>
                    </div>
                  </div>
                );
              })()}
            </form>
            </motion.div>
          </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}

      {/* ─── MODAL EXPORT LAPORAN ─── */}
      <ExportModal
        isOpen={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
        defaultModule="payroll"
        defaultPeriod={period}
      />

      {/* ─── MODAL LIHAT SLIP GAJI ─── */}
      {selectedPayroll && (
        <PayslipModal
          payroll={selectedPayroll}
          onClose={() => setSelectedPayroll(null)}
        />
      )}

      {/* ─── MODAL BAYAR GAJI KARYAWAN (SINGLE SLIP) ─── */}
      {createPortal(
        <AnimatePresence>
          {paymentModalOpen && payrollToPay && (() => {
            const breakdown = getPayrollCategoryBreakdown(payrollToPay);
            const empName =
              employees.find((e: any) => e.id === payrollToPay.employeeId)?.name ||
              users.find((u: any) => u.id === payrollToPay.employeeId)?.name ||
              "Karyawan";

            return (
              <motion.div
                key="payroll-single-pay-modal"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
                onClick={() => {
                  setPaymentModalOpen(false);
                  setPayrollToPay(null);
                }}
                className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs z-50 overflow-y-auto p-3 sm:p-6 flex justify-center items-start sm:items-center"
              >
                <motion.div
                  initial={{ opacity: 0, scale: 0.96, y: 12 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, y: 8 }}
                  transition={{ type: "spring", damping: 28, stiffness: 360 }}
                  onClick={(e) => e.stopPropagation()}
                  className="my-auto bg-white dark:bg-slate-900 rounded-3xl shadow-2xl w-full max-w-lg flex flex-col border border-slate-200/80 dark:border-slate-700/80 overflow-hidden max-h-[88vh]"
                >
                <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50/80 dark:bg-slate-800/60 shrink-0">
                  <div>
                    <h2 className="text-lg font-black text-slate-800 dark:text-slate-100 flex items-center">
                      <Wallet className="w-5 h-5 mr-2 text-emerald-600 dark:text-emerald-400" />
                      Pencairan Slip Gaji & Tunjangan SDM
                    </h2>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Terintegrasi langsung ke Buku Kas & Laporan Laba Rugi (HRD & Personalia)
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setPaymentModalOpen(false);
                      setPayrollToPay(null);
                    }}
                    className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1.5 rounded-xl hover:bg-slate-200/60 dark:hover:bg-slate-700/60 transition-colors cursor-pointer"
                  >
                    <X size={20} />
                  </button>
                </div>

                <div className="p-5 overflow-y-auto custom-scrollbar flex-1 space-y-4">
                  <div className="p-4 bg-slate-50/90 dark:bg-slate-800/50 rounded-2xl border border-slate-200/90 dark:border-slate-700/80 space-y-3">
                    <div className="flex justify-between items-start">
                      <div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 uppercase font-bold tracking-wider">Penerima</p>
                        <p className="font-black text-slate-900 dark:text-slate-100 text-base">{empName}</p>
                      </div>
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-brand-50 dark:bg-brand-500/15 text-brand-700 dark:text-brand-300 border border-brand-200 dark:border-brand-500/30">
                        Periode {payrollToPay.period}
                      </span>
                    </div>

                    {/* Rincian Alokasi Sub-Kategori HRD */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-slate-200/70 dark:border-slate-700/70 text-xs">
                      <div className="p-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200/80 dark:border-slate-700">
                        <span className="text-[10px] font-bold text-purple-700 dark:text-purple-400 uppercase block">
                          Sub: Gaji & Upah Karyawan
                        </span>
                        <span className="font-mono tabular-nums font-black text-slate-900 dark:text-slate-100 text-sm">
                          {formatCurrency(breakdown.netBasicPortion)}
                        </span>
                        <span className="text-[10px] text-slate-400 block mt-0.5">
                          Gaji Pokok {breakdown.totalDeductions > 0 ? `(Net setelah potongan)` : `Kehadiran`}
                        </span>
                      </div>

                      <div className="p-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200/80 dark:border-slate-700">
                        <span className="text-[10px] font-bold text-amber-700 dark:text-amber-400 uppercase block">
                          Sub: Bonus, Kasbon & Tunjangan
                        </span>
                        <span className="font-mono tabular-nums font-black text-amber-700 dark:text-amber-400 text-sm">
                          {formatCurrency(breakdown.netBonusAllowancePortion)}
                        </span>
                        <span className="text-[10px] text-slate-400 block mt-0.5">
                          Makan, Transport, Leader, Bonus & Lembur
                        </span>
                      </div>
                    </div>

                    <div className="flex justify-between items-center border-t border-slate-200/70 dark:border-slate-700/70 pt-3">
                      <span className="text-xs font-bold text-slate-600 dark:text-slate-300">Total Take Home Pay (THP):</span>
                      <span className="text-xl font-black font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                        {formatCurrency(payrollToPay.netPay)}
                      </span>
                    </div>
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!paymentAccountId) {
                        toast.error("Pilih Pos Kas / Rekening Pembayaran terlebih dahulu.");
                        return;
                      }

                      const ok = disburseSinglePayrollRecord(payrollToPay, paymentAccountId, paymentSplitMode);
                      if (ok) {
                        setPaymentModalOpen(false);
                        setPayrollToPay(null);
                      }
                    }}
                    className="space-y-4"
                  >
                    {/* Pilihan Mode Pencatatan Kategori di Buku Kas */}
                    {breakdown.netBonusAllowancePortion > 0 && breakdown.netBasicPortion > 0 && (
                      <div>
                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-2">
                          Mode Pencatatan Kategori di Buku Kas:
                        </label>
                        <div className="grid grid-cols-1 gap-2 text-xs">
                          <label
                            className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                              paymentSplitMode === "SPLIT_CATEGORY"
                                ? "bg-emerald-50/70 dark:bg-emerald-500/15 border-emerald-400 dark:border-emerald-500/50 text-emerald-950 dark:text-emerald-200 shadow-2xs"
                                : "bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700/60"
                            }`}
                          >
                            <input
                              type="radio"
                              name="splitMode"
                              checked={paymentSplitMode === "SPLIT_CATEGORY"}
                              onChange={() => setPaymentSplitMode("SPLIT_CATEGORY")}
                              className="mt-0.5 text-emerald-600 focus:ring-emerald-500"
                            />
                            <div>
                              <div className="font-bold flex items-center gap-1.5">
                                <span>Pisah Otomatis ke Sub-Kategori HRD</span>
                                <span className="text-[10px] px-1.5 py-0.2 bg-emerald-200/80 text-emerald-900 rounded font-black">
                                  Rekomendasi
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                                Otomatis membuat 2 pencatatan terperinci di Buku Kas: <strong>Gaji & Upah Karyawan</strong> ({formatCurrency(breakdown.netBasicPortion)}) serta <strong>Bonus, Kasbon & Tunjangan</strong> ({formatCurrency(breakdown.netBonusAllowancePortion)}).
                              </p>
                            </div>
                          </label>

                          <label
                            className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                              paymentSplitMode === "SINGLE_COMBINED"
                                ? "bg-emerald-50/70 dark:bg-emerald-500/15 border-emerald-400 dark:border-emerald-500/50 text-emerald-950 dark:text-emerald-200 shadow-2xs"
                                : "bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700/60"
                            }`}
                          >
                            <input
                              type="radio"
                              name="splitMode"
                              checked={paymentSplitMode === "SINGLE_COMBINED"}
                              onChange={() => setPaymentSplitMode("SINGLE_COMBINED")}
                              className="mt-0.5 text-emerald-600 focus:ring-emerald-500"
                            />
                            <div>
                              <div className="font-bold">Gabung 1 Transaksi Slip Gaji Utuh</div>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                                Mencatat 1 transaksi sebesar {formatCurrency(payrollToPay.netPay)} ke sub-kategori <strong>Gaji & Upah Karyawan</strong> lengkap dengan rincian item komponen di dalamnya.
                              </p>
                            </div>
                          </label>
                        </div>
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-2">
                        Gunakan Pos Kas / Rekening Pembayaran:
                      </label>
                      <CustomSelect
                        name="accountId"
                        value={paymentAccountId}
                        onChange={(val) => setPaymentAccountId(val)}
                        required
                        placeholder="-- Pilih Pos Kas Pembayaran --"
                        options={cashAccounts.map((a: any) => ({
                          value: a.id,
                          label: `${a.name} (${a.type})`,
                        }))}
                        buttonClassName="w-full px-3 py-2.5 border border-slate-300 dark:border-slate-700 rounded-xl text-base sm:text-xs font-semibold bg-white dark:bg-slate-800 dark:text-slate-100"
                      />
                    </div>

                    <div className="flex justify-end gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={() => {
                          setPaymentModalOpen(false);
                          setPayrollToPay(null);
                        }}
                        className="px-4 py-2.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors font-bold text-xs cursor-pointer"
                      >
                        Batal
                      </button>
                      <button
                        type="submit"
                        className="px-4 py-2.5 bg-emerald-600 text-white rounded-xl hover:bg-emerald-700 transition-colors font-bold text-xs flex items-center shadow-xs cursor-pointer active:scale-95"
                      >
                        <CheckCircle className="w-4 h-4 mr-2" />
                        Konfirmasi & Catat ke Buku Kas
                      </button>
                    </div>
                  </form>
                </div>
                </motion.div>
              </motion.div>
            );
          })()}
        </AnimatePresence>,
        document.body
      )}

      {/* ─── MODAL CAIRKAN SEMUA SLIP FINAL SEKALIGUS (BATCH PAY) ─── */}
      {createPortal(
        <AnimatePresence>
          {bulkPayModalOpen && (() => {
            const approvedSlips = allPeriodRecords.filter((r: PayrollRecord) => r.status === "APPROVED");
            const totalBatchNet = approvedSlips.reduce((sum: number, r: PayrollRecord) => sum + (r.netPay || 0), 0);
            const totalBatchBasic = approvedSlips.reduce(
              (sum: number, r: PayrollRecord) => sum + getPayrollCategoryBreakdown(r).netBasicPortion,
              0
            );
            const totalBatchBonus = approvedSlips.reduce(
              (sum: number, r: PayrollRecord) => sum + getPayrollCategoryBreakdown(r).netBonusAllowancePortion,
              0
            );

            return (
              <motion.div
                key="payroll-bulk-pay-modal"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
                onClick={() => setBulkPayModalOpen(false)}
                className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs z-50 overflow-y-auto p-3 sm:p-6 flex justify-center items-start sm:items-center"
              >
                <motion.div
                  initial={{ opacity: 0, scale: 0.96, y: 12 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, y: 8 }}
                  transition={{ type: "spring", damping: 28, stiffness: 360 }}
                  onClick={(e) => e.stopPropagation()}
                  className="my-auto bg-white dark:bg-slate-900 rounded-3xl shadow-2xl w-full max-w-lg flex flex-col border border-slate-200/80 dark:border-slate-700/80 overflow-hidden max-h-[88vh]"
                >
                <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50/80 dark:bg-slate-800/60 shrink-0">
                  <div>
                    <h2 className="text-lg font-black text-slate-800 dark:text-slate-100 flex items-center">
                      <Wallet className="w-5 h-5 mr-2 text-emerald-600 dark:text-emerald-400" />
                      Pencairan Serentak Slip Gaji Final ({approvedSlips.length} Staf)
                    </h2>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Periode {period} • Otomatis masuk ke Buku Kas & Laporan Laba Rugi
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setBulkPayModalOpen(false)}
                    className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1.5 rounded-xl hover:bg-slate-200/60 dark:hover:bg-slate-700/60 transition-colors cursor-pointer"
                  >
                    <X size={20} />
                  </button>
                </div>

                <div className="p-5 overflow-y-auto custom-scrollbar flex-1 space-y-4">
                  <div className="p-4 bg-slate-50/90 dark:bg-slate-800/50 rounded-2xl border border-slate-200/90 dark:border-slate-700/80 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                      <div className="p-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200/80 dark:border-slate-700">
                        <span className="text-[10px] font-bold text-purple-700 dark:text-purple-400 uppercase block">
                          Total Sub: Gaji & Upah Karyawan
                        </span>
                        <span className="font-mono tabular-nums font-black text-slate-900 dark:text-slate-100 text-sm">
                          {formatCurrency(totalBatchBasic)}
                        </span>
                      </div>
                      <div className="p-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200/80 dark:border-slate-700">
                        <span className="text-[10px] font-bold text-amber-700 dark:text-amber-400 uppercase block">
                          Total Sub: Bonus, Kasbon & Tunjangan
                        </span>
                        <span className="font-mono tabular-nums font-black text-amber-700 dark:text-amber-400 text-sm">
                          {formatCurrency(totalBatchBonus)}
                        </span>
                      </div>
                    </div>

                    <div className="flex justify-between items-center border-t border-slate-200/70 dark:border-slate-700/70 pt-3">
                      <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
                        Total Kas Keluar ({approvedSlips.length} Slip Final):
                      </span>
                      <span className="text-xl font-black font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                        {formatCurrency(totalBatchNet)}
                      </span>
                    </div>
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!paymentAccountId) {
                        toast.error("Pilih Pos Kas / Rekening Pembayaran terlebih dahulu.");
                        return;
                      }
                      if (approvedSlips.length === 0) {
                        toast.warning("Tidak ada slip berstatus APPROVED untuk dicairkan.");
                        return;
                      }

                      let paidCount = 0;
                      let firstError = "";
                      approvedSlips.forEach((slip: PayrollRecord) => {
                        const ok = disburseSinglePayrollRecord(slip, paymentAccountId, paymentSplitMode, true);
                        if (ok) {
                          paidCount += 1;
                        } else if (!firstError) {
                          firstError = "Sebagian slip tidak dapat dicairkan (cek status tutup buku/validasi).";
                        }
                      });

                      if (paidCount > 0) {
                        toast.success(`${paidCount} slip gaji periode ${period} berhasil dicairkan ke Buku Kas.`);
                        setBulkPayModalOpen(false);
                      } else if (firstError) {
                        toast.error(firstError);
                      }
                    }}
                    className="space-y-4"
                  >
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-2">
                        Mode Pencatatan Kategori di Buku Kas:
                      </label>
                      <div className="grid grid-cols-1 gap-2 text-xs">
                        <label
                          className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                            paymentSplitMode === "SPLIT_CATEGORY"
                              ? "bg-emerald-50/70 dark:bg-emerald-500/15 border-emerald-400 dark:border-emerald-500/50 text-emerald-950 dark:text-emerald-200 shadow-2xs"
                              : "bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700/60"
                          }`}
                        >
                          <input
                            type="radio"
                            name="batchSplitMode"
                            checked={paymentSplitMode === "SPLIT_CATEGORY"}
                            onChange={() => setPaymentSplitMode("SPLIT_CATEGORY")}
                            className="mt-0.5 text-emerald-600 focus:ring-emerald-500"
                          />
                          <div>
                            <div className="font-bold flex items-center gap-1.5">
                              <span>Pisah Otomatis Gaji Pokok vs Bonus/Tunjangan</span>
                              <span className="text-[10px] px-1.5 py-0.2 bg-emerald-200/80 text-emerald-900 rounded font-black">
                                Rekomendasi
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                              Memisahkan porsi Gaji Pokok ke <strong>Gaji & Upah Karyawan</strong> dan porsi Tunjangan/Bonus/Lembur ke <strong>Bonus, Kasbon & Tunjangan</strong>.
                            </p>
                          </div>
                        </label>

                        <label
                          className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                            paymentSplitMode === "SINGLE_COMBINED"
                              ? "bg-emerald-50/70 dark:bg-emerald-500/15 border-emerald-400 dark:border-emerald-500/50 text-emerald-950 dark:text-emerald-200 shadow-2xs"
                              : "bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700/60"
                          }`}
                        >
                          <input
                            type="radio"
                            name="batchSplitMode"
                            checked={paymentSplitMode === "SINGLE_COMBINED"}
                            onChange={() => setPaymentSplitMode("SINGLE_COMBINED")}
                            className="mt-0.5 text-emerald-600 focus:ring-emerald-500"
                          />
                          <div>
                            <div className="font-bold">Gabung 1 Transaksi per Karyawan</div>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                              Mencatat 1 transaksi Take Home Pay utuh per staf ke <strong>Gaji & Upah Karyawan</strong> beserta rincian itemnya.
                            </p>
                          </div>
                        </label>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-2">
                        Gunakan Pos Kas / Rekening Pembayaran:
                      </label>
                      <CustomSelect
                        name="accountId"
                        value={paymentAccountId}
                        onChange={(val) => setPaymentAccountId(val)}
                        required
                        placeholder="-- Pilih Pos Kas Pembayaran --"
                        options={cashAccounts.map((a: any) => ({
                          value: a.id,
                          label: `${a.name} (${a.type})`,
                        }))}
                        buttonClassName="w-full px-3 py-2.5 border border-slate-300 dark:border-slate-700 rounded-xl text-base sm:text-xs font-semibold bg-white dark:bg-slate-800 dark:text-slate-100"
                      />
                    </div>

                    <div className="flex justify-end gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={() => setBulkPayModalOpen(false)}
                        className="px-4 py-2.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors font-bold text-xs cursor-pointer"
                      >
                        Batal
                      </button>
                      <button
                        type="submit"
                        className="px-4 py-2.5 bg-emerald-600 text-white rounded-xl hover:bg-emerald-700 transition-colors font-bold text-xs flex items-center shadow-xs cursor-pointer active:scale-95"
                      >
                        <CheckCircle className="w-4 h-4 mr-2" />
                        Cairkan {approvedSlips.length} Slip Sekarang
                      </button>
                    </div>
                  </form>
                </div>
                </motion.div>
              </motion.div>
            );
          })()}
        </AnimatePresence>,
        document.body
      )}

      <ConfirmModal {...confirmModal.modalProps} />
    </div>
  );
}
