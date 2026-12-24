/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, Suspense } from "react";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { StoreProvider, useStore } from "./store/StoreContext";
import { ThemeProvider } from "./context/ThemeContext";
import { ToastProvider } from "./context/ToastContext";
import { Layout } from "./components/Layout";
import { Login } from "./components/Login";
import { ViewState } from "./types";
import { motion, AnimatePresence } from "motion/react";

// ─── Lazy-loaded page components ─────────────────────────────────────────────
// These are only downloaded when the user navigates to that page,
// dramatically reducing the initial bundle size.
const Dashboard = React.lazy(() =>
  import("./components/Dashboard").then((m) => ({ default: m.Dashboard })),
);
const OwnerDashboard = React.lazy(() =>
  import("./components/OwnerDashboard").then((m) => ({ default: m.OwnerDashboard })),
);
const FinanceDashboard = React.lazy(() =>
  import("./components/FinanceDashboard").then((m) => ({ default: m.FinanceDashboard })),
);
const ManagerDashboard = React.lazy(() =>
  import("./components/ManagerDashboard").then((m) => ({ default: m.ManagerDashboard })),
);
const HppCalculator = React.lazy(() =>
  import("./components/HppCalculator").then((m) => ({ default: m.HppCalculator })),
);
const Inventory = React.lazy(() =>
  import("./components/Inventory").then((m) => ({ default: m.Inventory })),
);
const Sales = React.lazy(() =>
  import("./components/Sales").then((m) => ({ default: m.Sales })),
);
const CashFlow = React.lazy(() =>
  import("./components/CashFlow").then((m) => ({ default: m.CashFlow })),
);
const AuditLogViewer = React.lazy(() =>
  import("./components/AuditLogViewer").then((m) => ({ default: m.AuditLogViewer })),
);
const SettingsComponent = React.lazy(() =>
  import("./components/Settings").then((m) => ({ default: m.SettingsComponent })),
);
const UsersComponent = React.lazy(() =>
  import("./components/Users").then((m) => ({ default: m.UsersComponent })),
);
const ShiftManagement = React.lazy(() =>
  import("./components/ShiftManagement").then((m) => ({ default: m.ShiftManagement })),
);
const Suppliers = React.lazy(() =>
  import("./components/Suppliers").then((m) => ({ default: m.Suppliers })),
);
const Purchases = React.lazy(() =>
  import("./components/Purchases").then((m) => ({ default: m.Purchases })),
);
const HRManagement = React.lazy(() =>
  import("./components/HRManagement").then((m) => ({ default: m.HRManagement })),
);
const ExpenseCategories = React.lazy(() =>
  import("./components/ExpenseCategories").then((m) => ({ default: m.ExpenseCategories })),
);
const Payroll = React.lazy(() =>
  import("./components/Payroll").then((m) => ({ default: m.Payroll })),
);
const BankReconciliationComponent = React.lazy(() =>
  import("./components/BankReconciliation"),
);
const FinanceReports = React.lazy(() =>
  import("./components/FinanceReports"),
);
const LeaderChecklist = React.lazy(() =>
  import("./components/LeaderChecklist").then((m) => ({ default: m.LeaderChecklist })),
);
const ClockIn = React.lazy(() =>
  import("./components/ClockIn").then((m) => ({ default: m.ClockIn })),
);
const EmployeeDashboard = React.lazy(() =>
  import("./components/EmployeeDashboard").then((m) => ({ default: m.EmployeeDashboard })),
);
const PosTerminal = React.lazy(() =>
  import("./components/pos/PosTerminal").then((m) => ({ default: m.PosTerminal })),
);
const PosCashierLogin = React.lazy(() =>
  import("./components/pos/PosCashierLogin").then((m) => ({ default: m.PosCashierLogin })),
);
const KitchenDisplaySystem = React.lazy(() =>
  import("./components/pos/KitchenDisplaySystem").then((m) => ({ default: m.KitchenDisplaySystem })),
);
const MenuManagement = React.lazy(() =>
  import("./components/MenuManagement").then((m) => ({ default: m.MenuManagement })),
);
const PromotionsManagement = React.lazy(() =>
  import("./components/PromotionsManagement").then((m) => ({ default: m.PromotionsManagement })),
);

// Page loading skeleton — shown while a lazy chunk is downloading
const PageLoader = () => (
  <div className="flex flex-col items-center justify-center h-full min-h-[60vh] gap-4">
    <div className="flex gap-1.5">
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          className="w-2.5 h-2.5 rounded-full bg-slate-300 animate-bounce"
          style={{ animationDelay: `${i * 150}ms` }}
        />
      ))}
    </div>
    <p className="text-xs text-slate-400">Memuat...</p>
  </div>
);

// Placeholder for modules not yet built
const ComingSoon = ({ title }: { title: string }) => (
  <div className="flex flex-col items-center justify-center h-full min-h-[60vh] text-center p-8">
    <div className="w-20 h-20 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center mb-4">
      <span className="text-3xl">🚧</span>
    </div>
    <h2 className="text-xl font-bold text-slate-800 dark:text-slate-100 mb-2">{title}</h2>
    <p className="text-slate-500 dark:text-slate-400 text-sm max-w-xs">
      Modul ini sedang dalam pengembangan dan akan segera tersedia.
    </p>
  </div>
);

import { FEATURES, DISABLED_VIEWS } from "./config/features";

function AppContent() {
  const isPosDedicatedRoute = FEATURES.POS && (() => {
    try {
      const pathname = window.location.pathname.toLowerCase();
      const params = new URLSearchParams(window.location.search);
      return (
        pathname === "/pos" ||
        pathname.startsWith("/pos/") ||
        params.get("view") === "pos_cashier" ||
        params.get("mode") === "pos"
      );
    } catch {
      return false;
    }
  })();

  const isKdsDedicatedRoute = FEATURES.KDS && (() => {
    try {
      const pathname = window.location.pathname.toLowerCase();
      const params = new URLSearchParams(window.location.search);
      return (
        pathname === "/kds" ||
        pathname.startsWith("/kds/") ||
        params.get("view") === "kitchen_display" ||
        params.get("mode") === "kds"
      );
    } catch {
      return false;
    }
  })();

  const [currentView, setCurrentView] = useState<ViewState>(() => {
    if (isPosDedicatedRoute) return "pos_cashier";
    if (isKdsDedicatedRoute) return "kitchen_display";
    return "dashboard_finance";
  });
  const { currentUser, employees } = useStore();

  // Halaman default saat pertama login atau saat view tidak diizinkan
  const roleDefaultView: Record<string, ViewState> = {
    SUPER_ADMIN: "dashboard_manager",
    OWNER:       "dashboard_owner",
    MANAGER:     "dashboard_manager",
    FINANCE:     "dashboard_finance",
    KASIR:       "dashboard_employee",
    LEADER:      "leader_checklist",
    BAR:         "dashboard_employee",
    KITCHEN:     "dashboard_employee",
    BAKER:       "dashboard_employee",
  };

  // Daftar view yang diizinkan per role (SUPER_ADMIN mendapat semua akses)
  const ALL_VIEWS: ViewState[] = ([
    "dashboard_owner",
    "dashboard_employee",
    "dashboard_manager",
    "dashboard_finance", "dashboard_inventory", "cash_flow",
    "expense_categories", "finance_reports", "bank_reconciliation",
    "inventory", "import_sales", "hr", "payroll", "leader_checklist",
    "users", "audit_log", "shifts", "suppliers", "purchases", "settings",
    "attendance_clock", "menu_management", "hpp_calculator", "promotions", "pos_cashier", "kitchen_display"
  ] as ViewState[]).filter((v) => !DISABLED_VIEWS.includes(v));

  const roleAllowedViews: Record<string, ViewState[]> = {
    SUPER_ADMIN: ALL_VIEWS,
    OWNER: [
      "dashboard_owner",
      "dashboard_finance",
      "dashboard_manager",
      "dashboard_inventory",
      "cash_flow",
      "expense_categories",
      "finance_reports",
      "import_sales",
      "menu_management",
      "hpp_calculator",
      "promotions",
      "payroll",
      "inventory",
      "audit_log",
    ],
    MANAGER: [
      "dashboard_manager",
      "dashboard_owner",
      "dashboard_finance",
      "dashboard_inventory",
      "menu_management",
      "hpp_calculator",
      "promotions",
      "inventory",
      "purchases",
      "suppliers",
      "expense_categories",
      "cash_flow",
      "finance_reports",
      "import_sales",
      "shifts",
      "hr",
      "payroll",
      "leader_checklist",
      "users",
      "audit_log",
      "settings",
      "pos_cashier",
      "kitchen_display",
    ],
    FINANCE: [
      "dashboard_finance",
      "import_sales",
      "cash_flow",
      "expense_categories",
      "finance_reports",
      "bank_reconciliation",
      "purchases",
      "payroll",
      "audit_log",
    ],
    KASIR: [
      "dashboard_employee",
      "attendance_clock",
      "pos_cashier",
      "kitchen_display",
    ],
    LEADER: [
      "dashboard_employee",
      "leader_checklist",
      "attendance_clock",
      "hr",
      "inventory",
      "purchases",
      "suppliers",
      "menu_management",
      "kitchen_display",
    ],
    BAR: ["dashboard_employee", "attendance_clock", "kitchen_display"],
    KITCHEN: ["dashboard_employee", "attendance_clock", "kitchen_display"],
    BAKER: ["dashboard_employee", "attendance_clock", "kitchen_display"],
  };

  // Buang view modul yang dinonaktifkan (POS / KDS / Shift Kasir) dari semua role
  Object.keys(roleAllowedViews).forEach((role) => {
    roleAllowedViews[role] = roleAllowedViews[role].filter((v) => !DISABLED_VIEWS.includes(v));
  });

  const getAllowedViewsForCurrentUser = (): ViewState[] => {
    if (!currentUser) return ALL_VIEWS;
    const userEmp = (employees || []).find(
      (e: any) => e.username === currentUser.username || e.id === currentUser.employeeId
    );
    const isEmpLeader = Boolean(
      currentUser.role === "LEADER" ||
      ((userEmp?.position || "").toUpperCase().includes("LEADER") || (userEmp?.position || "").toUpperCase().includes("HEAD"))
    );
    const baseAllowed = roleAllowedViews[currentUser.role] || ALL_VIEWS;
    return isEmpLeader && !baseAllowed.includes("leader_checklist")
      ? [...baseAllowed, "leader_checklist"]
      : baseAllowed;
  };

  const handleSafeViewChange = (nextView: ViewState) => {
    if (!currentUser) {
      setCurrentView(nextView);
      return;
    }
    const allowed = getAllowedViewsForCurrentUser();
    if (allowed.includes(nextView)) {
      setCurrentView(nextView);
    } else {
      setCurrentView(roleDefaultView[currentUser.role] || "dashboard_finance");
    }
  };

  React.useEffect(() => {
    if (!currentUser) {
      if (!isPosDedicatedRoute && !isKdsDedicatedRoute) {
        setCurrentView("dashboard_finance");
      }
      return;
    }
    const allowed = getAllowedViewsForCurrentUser();
    if (!allowed.includes(currentView)) {
      setCurrentView(roleDefaultView[currentUser.role] || "dashboard_finance");
    }
  }, [currentUser?.role, currentUser?.username, employees, currentView, isPosDedicatedRoute, isKdsDedicatedRoute]);

  // Dukungan navigasi URL Hash (mis. #inventory, #users, #payroll, #cash_flow, #leader_checklist)
  useEffect(() => {
    const handleHashNav = () => {
      const h = window.location.hash.replace("#", "").trim() as ViewState;
      if (h && ALL_VIEWS.includes(h)) {
        handleSafeViewChange(h);
      }
    };
    window.addEventListener("hashchange", handleHashNav);
    handleHashNav();
    return () => window.removeEventListener("hashchange", handleHashNav);
  }, [currentUser?.role, currentUser?.username, employees]);

  // ─── 1. DEDICATED ROUTE: /pos (POS KASIR TERISOLASI) ──────────────────────────
  if (isPosDedicatedRoute) {
    if (!currentUser) {
      return (
        <Suspense fallback={<PageLoader />}>
          <ErrorBoundary>
            <PosCashierLogin onLoginSuccess={() => setCurrentView("pos_cashier")} />
          </ErrorBoundary>
        </Suspense>
      );
    }

    const allowedPosViews = getAllowedViewsForCurrentUser();
    if (!allowedPosViews.includes("pos_cashier")) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-coffee-sm p-6 text-center space-y-4">
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              Akses Terminal POS Dibatasi
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Akun <strong>{currentUser.name}</strong> ({currentUser.role}) tidak memiliki izin mengoperasikan Terminal Kasir POS.
            </p>
            <button
              type="button"
              onClick={() => {
                window.location.href = "/";
              }}
              className="inline-flex items-center justify-center rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold px-5 py-2.5 transition-colors cursor-pointer"
            >
              Kembali ke Back-Office
            </button>
          </div>
        </div>
      );
    }

    return (
      <Suspense fallback={<PageLoader />}>
        <ErrorBoundary>
          <PosTerminal onNavigateBack={undefined} />
        </ErrorBoundary>
      </Suspense>
    );
  }

  // ─── 2. DEDICATED ROUTE: /kds (LAYAR DAPUR, BAR & BAKER KDS MANDIRI) ───────
  if (isKdsDedicatedRoute) {
    return (
      <Suspense fallback={<PageLoader />}>
        <ErrorBoundary>
          <KitchenDisplaySystem onNavigateBack={undefined} />
        </ErrorBoundary>
      </Suspense>
    );
  }

  // ─── 3. WEB MANAJEMEN BACK-OFFICE (URL UMUM /) ────────────────────────────────
  const renderView = () => {
    switch (currentView) {
      case "dashboard_owner":
        return <OwnerDashboard onNavigate={handleSafeViewChange} />;
      case "dashboard_finance":
        return <FinanceDashboard onNavigate={handleSafeViewChange} />;
      case "dashboard_manager":
        return <ManagerDashboard onNavigate={handleSafeViewChange} />;
      case "dashboard_inventory":
        return <Dashboard view="INVENTORY" />;
      case "inventory":
        return <Inventory onNavigate={handleSafeViewChange} />;
      case "import_sales":
        return <Sales onNavigate={handleSafeViewChange} />;
      case "cash_flow":
        return <CashFlow onNavigate={handleSafeViewChange} />;
      case "audit_log":
        return <AuditLogViewer />;
      case "users":
        return <UsersComponent />;
      case "settings":
        return <SettingsComponent />;
      case "shifts":
        return <ShiftManagement />;
      case "suppliers":
        return <Suppliers />;
      case "purchases":
        return <Purchases />;
      case "leader_checklist":
        return <LeaderChecklist />;
      case "hr":
        return <HRManagement />;
      // Fase 1: Expense Categories
      case "expense_categories":
        return <ExpenseCategories />;
      // Fase 2: Finance
      case "finance_reports":
        return <FinanceReports />;
      case "bank_reconciliation":
        return <BankReconciliationComponent />;
      // Fase 4: Payroll (Coming Soon)
      case "payroll":
        return <Payroll />;
      case "attendance_clock":
        return <ClockIn />;
      case "dashboard_employee":
        return <EmployeeDashboard onNavigate={handleSafeViewChange} />;
      case "hpp_calculator":
        return <HppCalculator onNavigate={handleSafeViewChange} />;
      case "menu_management":
        return <MenuManagement onNavigate={handleSafeViewChange} />;
      case "promotions":
        return <PromotionsManagement />;
      default:
        return <Dashboard view="FINANCE" />;
    }
  };

  const getSafeReturnView = (): ViewState => {
    if (!currentUser) return "dashboard_finance";
    if (currentUser.role === "KASIR") {
      return "dashboard_employee";
    }
    return roleDefaultView[currentUser.role] || "dashboard_owner";
  };

  const renderAppContent = () => {
    if (currentView === "pos_cashier") {
      return (
        <Suspense fallback={<PageLoader />}>
          <ErrorBoundary>
            <PosTerminal
              onNavigateBack={() => setCurrentView(getSafeReturnView())}
            />
          </ErrorBoundary>
        </Suspense>
      );
    }

    if (currentView === "kitchen_display") {
      return (
        <Suspense fallback={<PageLoader />}>
          <ErrorBoundary>
            <KitchenDisplaySystem
              onNavigateBack={() => setCurrentView(getSafeReturnView())}
            />
          </ErrorBoundary>
        </Suspense>
      );
    }

    return (
      <Layout currentView={currentView} onViewChange={handleSafeViewChange}>
        <Suspense fallback={<PageLoader />}>
          <ErrorBoundary>
            {renderView()}
          </ErrorBoundary>
        </Suspense>
      </Layout>
    );
  };

  return (
    <AnimatePresence mode="wait">
      {!currentUser ? (
        <motion.div
          key="auth-login"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, scale: 0.98 }}
          transition={{ duration: 0.25, ease: "easeInOut" }}
        >
          <Login />
        </motion.div>
      ) : (
        <motion.div
          key="app-shell"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
          className="min-h-screen"
        >
          {renderAppContent()}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <StoreProvider>
          <AppContent />
        </StoreProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
