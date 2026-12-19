import crypto from "crypto";
import { pool } from "../src/db/db.ts";
import { shouldAutoSeedDummyData } from "../src/utils/dataCleaning.ts";

export async function ensureTables(): Promise<boolean> {
  let isDbConnected = false;
  if (process.env.FORCE_OFFLINE_TEST_MODE === "1") {
    console.log("🧪 FORCE_OFFLINE_TEST_MODE=1: running in isolated in-memory mode.");
    return false;
  }
  try {
    // Quick test if database is reachable (1.5s timeout)
    const client = await Promise.race([
      pool.connect(),
      new Promise<null>((_, reject) =>
        setTimeout(() => reject(new Error("Database connection timeout")), 1500)
      ),
    ]);
    if (client) {
      client.release();
      isDbConnected = true;
    }
  } catch (err: any) {
    isDbConnected = false;
    console.warn(
      "⚠️  Database PostgreSQL tidak terhubung / offline. Server akan berjalan dalam mode in-memory fallback:",
      err?.message
    );
    return false;
  }

  const queries = [
    `CREATE TABLE IF NOT EXISTS expense_categories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'LAINNYA',
        parent_id TEXT REFERENCES expense_categories(id) ON DELETE SET NULL,
        color TEXT NOT NULL DEFAULT '#6B7280',
        icon TEXT NOT NULL DEFAULT 'tag',
        is_active BOOLEAN NOT NULL DEFAULT true,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT NOW()::TEXT
      )`,
    `CREATE TABLE IF NOT EXISTS budgets (
        id TEXT PRIMARY KEY,
        category_id TEXT REFERENCES expense_categories(id),
        period TEXT NOT NULL,
        amount NUMERIC NOT NULL DEFAULT 0,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT NOW()::TEXT
      )`,
    `CREATE TABLE IF NOT EXISTS bank_reconciliations (
        id TEXT PRIMARY KEY,
        period TEXT NOT NULL,
        bank_name TEXT NOT NULL,
        account_number TEXT,
        opening_balance NUMERIC NOT NULL DEFAULT 0,
        closing_balance NUMERIC NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'DRAFT',
        notes TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL DEFAULT NOW()::TEXT
      )`,
    `CREATE TABLE IF NOT EXISTS bank_statement_lines (
        id TEXT PRIMARY KEY,
        reconciliation_id TEXT NOT NULL REFERENCES bank_reconciliations(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        description TEXT NOT NULL,
        amount NUMERIC NOT NULL DEFAULT 0,
        transaction_type TEXT NOT NULL DEFAULT 'CREDIT',
        matched_transaction_id TEXT,
        is_matched BOOLEAN NOT NULL DEFAULT false,
        created_at TEXT NOT NULL DEFAULT NOW()::TEXT
      )`,
    `CREATE TABLE IF NOT EXISTS stock_opnames (
        id TEXT PRIMARY KEY,
        period TEXT,
        date TEXT,
        status TEXT NOT NULL DEFAULT 'DRAFT',
        notes TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL DEFAULT NOW()::TEXT,
        approved_by TEXT,
        approved_at TEXT
      )`,
    `CREATE TABLE IF NOT EXISTS stock_opname_items (
        id TEXT PRIMARY KEY,
        opname_id TEXT NOT NULL REFERENCES stock_opnames(id) ON DELETE CASCADE,
        ingredient_id TEXT NOT NULL,
        system_stock NUMERIC NOT NULL DEFAULT 0,
        physical_stock NUMERIC NOT NULL DEFAULT 0,
        difference NUMERIC GENERATED ALWAYS AS (physical_stock - system_stock) STORED,
        unit_cost NUMERIC NOT NULL DEFAULT 0,
        notes TEXT
      )`,
    `CREATE TABLE IF NOT EXISTS daily_sales_recaps (
        id TEXT PRIMARY KEY,
        date VARCHAR(50) NOT NULL,
        shift VARCHAR(50) DEFAULT 'ALL',
        cash_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        qris_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        edc_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        transfer_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        online_delivery_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        discount_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        refund_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        mdr_fee_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        total_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        cash_account_id VARCHAR(255),
        bank_account_id VARCHAR(255),
        qris_account_id VARCHAR(255),
        edc_account_id VARCHAR(255),
        transfer_account_id VARCHAR(255),
        online_delivery_account_id VARCHAR(255),
        non_cash_settlement_status VARCHAR(50) DEFAULT 'SETTLED',
        non_cash_settled_at VARCHAR(100),
        notes TEXT,
        recorded_by VARCHAR(255) DEFAULT '',
        created_at TEXT NOT NULL DEFAULT NOW()::TEXT
      )`,
    `CREATE TABLE IF NOT EXISTS employees (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        name TEXT NOT NULL,
        position TEXT NOT NULL,
        department TEXT NOT NULL,
        employment_type TEXT NOT NULL,
        start_date TEXT NOT NULL,
        end_date TEXT,
        phone TEXT NOT NULL,
        address TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
    `CREATE TABLE IF NOT EXISTS employee_contracts (
        id TEXT PRIMARY KEY,
        employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        effective_date TEXT NOT NULL,
        basic_salary NUMERIC NOT NULL DEFAULT 0,
        meal_allowance NUMERIC NOT NULL DEFAULT 0,
        position_allowance NUMERIC NOT NULL DEFAULT 0,
        alpha_deduction_per_day NUMERIC NOT NULL DEFAULT 0,
        working_days_per_month INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL
      )`,
    `CREATE TABLE IF NOT EXISTS attendance_records (
        id TEXT PRIMARY KEY,
        employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        period TEXT NOT NULL,
        present_days INTEGER NOT NULL DEFAULT 0,
        sick_days INTEGER NOT NULL DEFAULT 0,
        permission_days INTEGER NOT NULL DEFAULT 0,
        alpha_days INTEGER NOT NULL DEFAULT 0,
        holiday_days INTEGER NOT NULL DEFAULT 0,
        working_days INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
    `CREATE TABLE IF NOT EXISTS kpi_records (
        id TEXT PRIMARY KEY,
        employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        quarter INTEGER NOT NULL DEFAULT 1,
        month INTEGER,
        year INTEGER NOT NULL DEFAULT 2026,
        period TEXT,
        targets JSONB NOT NULL DEFAULT '[]'::jsonb,
        total_score DOUBLE PRECISION NOT NULL DEFAULT 0,
        kpi_bonus DOUBLE PRECISION NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        evaluated_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT NOW()::TEXT
      )`,
    `CREATE TABLE IF NOT EXISTS kpi_tasks (
        id VARCHAR(255) PRIMARY KEY,
        employee_id VARCHAR(255) NOT NULL,
        period TEXT NOT NULL,
        task_name TEXT NOT NULL,
        weight DOUBLE PRECISION NOT NULL DEFAULT 0,
        target DOUBLE PRECISION NOT NULL DEFAULT 0,
        realization DOUBLE PRECISION NOT NULL DEFAULT 0,
        score DOUBLE PRECISION NOT NULL DEFAULT 0,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT NOW()::TEXT
      )`,
    `CREATE TABLE IF NOT EXISTS kpi_bonus_rules (
        id VARCHAR(255) PRIMARY KEY,
        min_score DOUBLE PRECISION NOT NULL DEFAULT 0,
        max_score DOUBLE PRECISION NOT NULL DEFAULT 100,
        bonus_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        is_active BOOLEAN NOT NULL DEFAULT TRUE
      )`,
    `CREATE TABLE IF NOT EXISTS payroll_records (
        id TEXT PRIMARY KEY,
        employee_id TEXT NOT NULL,
        period TEXT NOT NULL,
        basic_salary NUMERIC NOT NULL DEFAULT 0,
        meal_allowance NUMERIC NOT NULL DEFAULT 0,
        position_allowance NUMERIC NOT NULL DEFAULT 0,
        kpi_bonus NUMERIC NOT NULL DEFAULT 0,
        alpha_deduction NUMERIC NOT NULL DEFAULT 0,
        overtime_pay NUMERIC NOT NULL DEFAULT 0,
        other_deductions NUMERIC NOT NULL DEFAULT 0,
        gross_pay NUMERIC NOT NULL DEFAULT 0,
        net_pay NUMERIC NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'DRAFT',
        paid_date TEXT,
        paid_via TEXT,
        notes TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL DEFAULT NOW()::TEXT
      )`,
    `CREATE TABLE IF NOT EXISTS recipes (
        id TEXT PRIMARY KEY,
        menu_name TEXT NOT NULL UNIQUE,
        ingredients TEXT NOT NULL
      )`,
    `CREATE TABLE IF NOT EXISTS closed_periods (
        id TEXT PRIMARY KEY,
        period TEXT NOT NULL UNIQUE,
        closed_at TEXT NOT NULL,
        closed_by TEXT NOT NULL,
        notes TEXT,
        snapshot_json TEXT
      )`,
    `ALTER TABLE closed_periods ADD COLUMN IF NOT EXISTS snapshot_json TEXT`,
    `ALTER TABLE cash_transactions ADD COLUMN IF NOT EXISTS category_id TEXT REFERENCES expense_categories(id)`,
    `ALTER TABLE cash_transactions ADD COLUMN IF NOT EXISTS vendor_name TEXT`,
    `ALTER TABLE cash_transactions ADD COLUMN IF NOT EXISTS receipt_no TEXT`,
    `ALTER TABLE cash_transactions ADD COLUMN IF NOT EXISTS payment_method TEXT`,
    `ALTER TABLE cash_transactions ADD COLUMN IF NOT EXISTS items_json TEXT`,
    `ALTER TABLE payroll_records ADD COLUMN IF NOT EXISTS overtime_pay NUMERIC NOT NULL DEFAULT 0`,
    `ALTER TABLE payroll_records ADD COLUMN IF NOT EXISTS overtime_hours NUMERIC DEFAULT 0`,
    `ALTER TABLE payroll_records ADD COLUMN IF NOT EXISTS overtime_rate NUMERIC DEFAULT 0`,
    `ALTER TABLE payroll_records ADD COLUMN IF NOT EXISTS approved_by TEXT`,
    `ALTER TABLE payroll_records ADD COLUMN IF NOT EXISTS approved_at TEXT`,
    `ALTER TABLE daily_checklists ADD COLUMN IF NOT EXISTS leader_tasks TEXT DEFAULT '[]'`,
    `ALTER TABLE daily_attendances ADD COLUMN IF NOT EXISTS approval_status TEXT DEFAULT 'PENDING'`,
    `ALTER TABLE daily_attendances ADD COLUMN IF NOT EXISTS overtime_hours NUMERIC DEFAULT 0`,
    `ALTER TABLE daily_attendances ADD COLUMN IF NOT EXISTS overtime_approved BOOLEAN DEFAULT FALSE`,
    `ALTER TABLE daily_attendances ADD COLUMN IF NOT EXISTS is_corrected BOOLEAN DEFAULT FALSE`,
    `ALTER TABLE daily_attendances ADD COLUMN IF NOT EXISTS corrected_by TEXT`,
    `ALTER TABLE daily_attendances ADD COLUMN IF NOT EXISTS corrected_at TEXT`,
    `ALTER TABLE daily_attendances ADD COLUMN IF NOT EXISTS correction_reason TEXT`,
    `ALTER TABLE ingredients ADD COLUMN IF NOT EXISTS cost_per_unit NUMERIC NOT NULL DEFAULT 0`,
    `ALTER TABLE ingredients ADD COLUMN IF NOT EXISTS code VARCHAR(100)`,
    `ALTER TABLE ingredients ADD COLUMN IF NOT EXISTS purchase_unit TEXT`,
    `ALTER TABLE ingredients ADD COLUMN IF NOT EXISTS conversion_factor DOUBLE PRECISION`,
    `ALTER TABLE ingredients ADD COLUMN IF NOT EXISTS purchase_price DOUBLE PRECISION`,
    `ALTER TABLE ingredients ADD COLUMN IF NOT EXISTS storage_location VARCHAR(100)`,
    `ALTER TABLE ingredients ADD COLUMN IF NOT EXISTS notes TEXT`,
    `ALTER TABLE employees ADD COLUMN IF NOT EXISTS email TEXT`,
    `ALTER TABLE employee_contracts ADD COLUMN IF NOT EXISTS start_date TEXT`,
    `ALTER TABLE employee_contracts ADD COLUMN IF NOT EXISTS end_date TEXT`,
    `ALTER TABLE employee_contracts ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'ACTIVE'`,
    `ALTER TABLE employee_contracts ADD COLUMN IF NOT EXISTS transport_allowance DOUBLE PRECISION DEFAULT 0`,
    `ALTER TABLE employee_contracts ADD COLUMN IF NOT EXISTS alpha_deduction_per_day DOUBLE PRECISION DEFAULT 0`,
    `ALTER TABLE employee_contracts ADD COLUMN IF NOT EXISTS kpi_bonus_target DOUBLE PRECISION DEFAULT 0`,
    `ALTER TABLE payroll_records ADD COLUMN IF NOT EXISTS raw_position_allowance DOUBLE PRECISION DEFAULT 0`,
    `ALTER TABLE payroll_records ADD COLUMN IF NOT EXISTS leader_jobdesk_score DOUBLE PRECISION DEFAULT 0`,
    `ALTER TABLE payroll_records ADD COLUMN IF NOT EXISTS matched_leader_tier JSONB`,
    `ALTER TABLE payroll_records ADD COLUMN IF NOT EXISTS transport_allowance DOUBLE PRECISION DEFAULT 0`,
    `ALTER TABLE payroll_records ADD COLUMN IF NOT EXISTS target_bonus DOUBLE PRECISION DEFAULT 0`,
    `ALTER TABLE payroll_records ADD COLUMN IF NOT EXISTS late_deduction DOUBLE PRECISION DEFAULT 0`,
    `ALTER TABLE payroll_records ADD COLUMN IF NOT EXISTS late_hours DOUBLE PRECISION DEFAULT 0`,
    `ALTER TABLE payroll_records ADD COLUMN IF NOT EXISTS late_days INTEGER DEFAULT 0`,
    `ALTER TABLE payroll_records ADD COLUMN IF NOT EXISTS overtime_approved BOOLEAN DEFAULT FALSE`,
    `ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS supplier_name TEXT`,
    `ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS purchase_type VARCHAR(50) DEFAULT 'DISTRIBUTOR'`,
    `ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS cash_account_id VARCHAR(255)`,
    `ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS notes TEXT`,
    `ALTER TABLE stock_opnames ALTER COLUMN period DROP NOT NULL`,
    `ALTER TABLE kpi_records ADD COLUMN IF NOT EXISTS quarter INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE kpi_records ADD COLUMN IF NOT EXISTS month INTEGER`,
    `ALTER TABLE kpi_records ADD COLUMN IF NOT EXISTS year INTEGER NOT NULL DEFAULT 2026`,
    `ALTER TABLE kpi_records ADD COLUMN IF NOT EXISTS period TEXT`,
    `ALTER TABLE kpi_records ADD COLUMN IF NOT EXISTS targets JSONB NOT NULL DEFAULT '[]'::jsonb`,
    `ALTER TABLE kpi_records ADD COLUMN IF NOT EXISTS total_score DOUBLE PRECISION NOT NULL DEFAULT 0`,
    `ALTER TABLE kpi_records ADD COLUMN IF NOT EXISTS kpi_bonus DOUBLE PRECISION NOT NULL DEFAULT 0`,
    `ALTER TABLE kpi_records ALTER COLUMN score DROP NOT NULL`,
    `ALTER TABLE kpi_records ALTER COLUMN period DROP NOT NULL`,
    `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS unit_cost NUMERIC NOT NULL DEFAULT 0`,
    `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS total_cost NUMERIC NOT NULL DEFAULT 0`,
    `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS reference_id TEXT`,
    `ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS location TEXT`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS department TEXT`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS is_suspended BOOLEAN DEFAULT FALSE NOT NULL`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_pin_attempts INTEGER DEFAULT 0 NOT NULL`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at TEXT`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_reason TEXT`,
    `ALTER TABLE ingredients ADD COLUMN IF NOT EXISTS bulk_unit TEXT`,
    `ALTER TABLE ingredients ADD COLUMN IF NOT EXISTS bulk_conversion_factor DOUBLE PRECISION`,
    `ALTER TABLE ingredients ADD COLUMN IF NOT EXISTS bulk_price DOUBLE PRECISION`,
    `ALTER TABLE employees RENAME COLUMN nik TO username`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS leader_bar_tasks JSONB`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS leader_kitchen_tasks JSONB`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS leader_baker_tasks JSONB`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS manager_tasks JSONB`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS gemini_api_key TEXT`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS tax_enabled BOOLEAN DEFAULT FALSE`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS tax_rate NUMERIC DEFAULT 10`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS tax_mode TEXT DEFAULT 'EXCLUSIVE'`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS max_cashier_discount NUMERIC DEFAULT 10`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS monthly_revenue_target DOUBLE PRECISION DEFAULT 150000000`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS target_bonus_amount DOUBLE PRECISION DEFAULT 0`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS division_kpi_bonus_target TEXT DEFAULT '{}'`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS schedule_approvals TEXT DEFAULT '{}'`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS enable_store_sales_bonus BOOLEAN DEFAULT TRUE`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS enable_leader_allowance_bonus BOOLEAN DEFAULT TRUE`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS enable_kpi_score_bonus BOOLEAN DEFAULT FALSE`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS pos_supervisor_pin TEXT DEFAULT '1234'`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS auto_deduct_stock_on_sale BOOLEAN DEFAULT FALSE`,
    `ALTER TABLE settings ADD COLUMN IF NOT EXISTS allow_negative_stock_sale BOOLEAN DEFAULT TRUE`,
    `UPDATE cash_transactions SET type = 'CASH_OUT' WHERE type IN ('OUT', 'EXPENSE')`,
    `UPDATE cash_transactions SET type = 'CASH_IN' WHERE type IN ('IN', 'INCOME')`,
    `CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        receipt_no TEXT NOT NULL,
        shift_id TEXT,
        outlet_id TEXT NOT NULL DEFAULT 'OUTLET-MAIN',
        order_type TEXT NOT NULL,
        table_number TEXT,
        customer_name TEXT,
        status TEXT NOT NULL,
        subtotal NUMERIC NOT NULL DEFAULT 0,
        discount_percent NUMERIC NOT NULL DEFAULT 0,
        discount_amount NUMERIC NOT NULL DEFAULT 0,
        discount_reason TEXT,
        tax_percent NUMERIC NOT NULL DEFAULT 0,
        tax_amount NUMERIC NOT NULL DEFAULT 0,
        tax_mode TEXT NOT NULL DEFAULT 'EXCLUSIVE',
        total_amount NUMERIC NOT NULL DEFAULT 0,
        notes TEXT,
        idempotency_key TEXT,
        cashier_id TEXT,
        cashier_name TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT,
        paid_at TEXT,
        void_reason TEXT,
        void_approved_by TEXT
      )`,
    `CREATE TABLE IF NOT EXISTS order_items (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        menu_name TEXT NOT NULL,
        recipe_id TEXT,
        variant_name TEXT,
        quantity NUMERIC NOT NULL,
        unit_price NUMERIC NOT NULL,
        subtotal NUMERIC NOT NULL,
        modifiers JSONB DEFAULT '[]'::jsonb,
        notes TEXT,
        print_destination TEXT NOT NULL DEFAULT 'BAR',
        is_printed BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TEXT NOT NULL
      )`,
    `CREATE TABLE IF NOT EXISTS payments (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        shift_id TEXT,
        payment_method TEXT NOT NULL,
        amount NUMERIC NOT NULL,
        cash_received NUMERIC,
        change_amount NUMERIC,
        reference_no TEXT,
        cash_account_id TEXT,
        created_at TEXT NOT NULL
      )`,
    `CREATE TABLE IF NOT EXISTS pos_printers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        connection_type TEXT NOT NULL,
        target_station TEXT NOT NULL,
        ip_address TEXT,
        port INTEGER NOT NULL DEFAULT 9100,
        mac_address TEXT,
        paper_width TEXT NOT NULL DEFAULT '80mm',
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TEXT NOT NULL
      )`,
    `ALTER TABLE orders ADD COLUMN IF NOT EXISTS kitchen_status TEXT DEFAULT 'QUEUED'`,
    `ALTER TABLE orders ADD COLUMN IF NOT EXISTS applied_promotion_id TEXT`,
    `ALTER TABLE orders ADD COLUMN IF NOT EXISTS applied_promotion_name TEXT`,
    `ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_reason TEXT`,
    `ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_approved_by TEXT`,
    `ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_amount REAL`,
    `ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_method TEXT`,
    `ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_at TEXT`,
    `ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_restock_option TEXT`,
    `ALTER TABLE order_items ADD COLUMN IF NOT EXISTS item_status TEXT DEFAULT 'QUEUED'`,
    `ALTER TABLE shifts ADD COLUMN IF NOT EXISTS pic_employee_id TEXT`,
    `ALTER TABLE shifts ADD COLUMN IF NOT EXISTS pic_employee_name TEXT`,
    `ALTER TABLE shifts ADD COLUMN IF NOT EXISTS team_members TEXT`,
    `CREATE TABLE IF NOT EXISTS promotions (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        code TEXT,
        type TEXT NOT NULL,
        value REAL NOT NULL,
        min_spend REAL,
        max_discount REAL,
        is_active BOOLEAN NOT NULL DEFAULT true,
        start_date TEXT,
        end_date TEXT,
        description TEXT,
        created_at TEXT NOT NULL,
        created_by TEXT
      )`,
    `CREATE TABLE IF NOT EXISTS manager_approval_requests (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL,
        receipt_no TEXT NOT NULL,
        type TEXT NOT NULL,
        amount REAL NOT NULL,
        reason TEXT NOT NULL,
        cashier_name TEXT NOT NULL,
        table_number TEXT,
        customer_name TEXT,
        refund_method TEXT,
        refund_restock_option TEXT,
        status TEXT NOT NULL DEFAULT 'PENDING',
        requested_at TEXT NOT NULL,
        responded_at TEXT,
        responded_by TEXT,
        response_note TEXT
      )`,
    `CREATE TABLE IF NOT EXISTS products (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        product_group TEXT,
        division TEXT NOT NULL DEFAULT 'BAR',
        description TEXT,
        image_url TEXT,
        is_active BOOLEAN NOT NULL DEFAULT true,
        variants JSONB DEFAULT '[]'::jsonb,
        modifier_groups JSONB DEFAULT '[]'::jsonb,
        created_at TEXT NOT NULL,
        updated_at TEXT
      )`,
    `CREATE TABLE IF NOT EXISTS batch_preparations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        division TEXT NOT NULL DEFAULT 'BAR',
        target_ingredient_id TEXT NOT NULL,
        target_ingredient_name TEXT,
        yield_quantity NUMERIC NOT NULL,
        yield_unit TEXT NOT NULL,
        ingredients JSONB NOT NULL,
        notes TEXT,
        last_prepared_date TEXT
      )`,
    `ALTER TABLE batch_preparations ADD COLUMN IF NOT EXISTS division TEXT DEFAULT 'BAR'`,
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS product_group TEXT`,
    `ALTER TABLE sales_transactions ADD COLUMN IF NOT EXISTS payment_method TEXT DEFAULT 'CASH'`,
    `ALTER TABLE sales_transactions ADD COLUMN IF NOT EXISTS order_id TEXT`,
    `ALTER TABLE stock_opnames ADD COLUMN IF NOT EXISTS date TEXT`,
    `ALTER TABLE stock_opname_items ADD COLUMN IF NOT EXISTS unit_cost DOUBLE PRECISION DEFAULT 0`,
    `ALTER TABLE cash_transactions ALTER COLUMN amount TYPE DOUBLE PRECISION`,
    `ALTER TABLE sales_transactions ALTER COLUMN quantity_sold TYPE DOUBLE PRECISION`,
    `ALTER TABLE sales_transactions ALTER COLUMN total_price TYPE DOUBLE PRECISION`,
    `ALTER TABLE ingredients ALTER COLUMN current_stock TYPE DOUBLE PRECISION`,
    `ALTER TABLE ingredients ALTER COLUMN min_stock TYPE DOUBLE PRECISION`,
    `ALTER TABLE ingredients ALTER COLUMN cost_per_unit TYPE DOUBLE PRECISION`,
    `ALTER TABLE stock_movements ALTER COLUMN quantity TYPE DOUBLE PRECISION`,
    `ALTER TABLE stock_movements ALTER COLUMN unit_cost TYPE DOUBLE PRECISION`,
    `ALTER TABLE stock_movements ALTER COLUMN total_cost TYPE DOUBLE PRECISION`,
    `ALTER TABLE shifts ALTER COLUMN starting_cash TYPE DOUBLE PRECISION`,
    `ALTER TABLE shifts ALTER COLUMN expected_ending_cash TYPE DOUBLE PRECISION`,
    `ALTER TABLE shifts ALTER COLUMN actual_ending_cash TYPE DOUBLE PRECISION`,
    `ALTER TABLE shifts ALTER COLUMN difference TYPE DOUBLE PRECISION`,
    `ALTER TABLE orders ALTER COLUMN subtotal TYPE DOUBLE PRECISION`,
    `ALTER TABLE orders ALTER COLUMN discount_amount TYPE DOUBLE PRECISION`,
    `ALTER TABLE orders ALTER COLUMN tax_amount TYPE DOUBLE PRECISION`,
    `ALTER TABLE orders ALTER COLUMN total_amount TYPE DOUBLE PRECISION`,
    `ALTER TABLE orders ALTER COLUMN refund_amount TYPE DOUBLE PRECISION`,
    `ALTER TABLE order_items ALTER COLUMN quantity TYPE DOUBLE PRECISION`,
    `ALTER TABLE order_items ALTER COLUMN unit_price TYPE DOUBLE PRECISION`,
    `ALTER TABLE order_items ALTER COLUMN subtotal TYPE DOUBLE PRECISION`,
    `ALTER TABLE payments ALTER COLUMN amount TYPE DOUBLE PRECISION`,
    `ALTER TABLE payments ALTER COLUMN cash_received TYPE DOUBLE PRECISION`,
    `ALTER TABLE payments ALTER COLUMN change_amount TYPE DOUBLE PRECISION`,
    `ALTER TABLE purchase_orders ALTER COLUMN total_amount TYPE DOUBLE PRECISION`,
    `ALTER TABLE purchase_orders ALTER COLUMN amount_paid TYPE DOUBLE PRECISION`,
    `ALTER TABLE payroll_records ALTER COLUMN basic_salary TYPE DOUBLE PRECISION`,
    `ALTER TABLE payroll_records ALTER COLUMN gross_pay TYPE DOUBLE PRECISION`,
    `ALTER TABLE payroll_records ALTER COLUMN net_pay TYPE DOUBLE PRECISION`,
    `ALTER TABLE manager_approval_requests ALTER COLUMN amount TYPE DOUBLE PRECISION`,
    `ALTER TABLE daily_sales_recaps ADD COLUMN IF NOT EXISTS qris_account_id VARCHAR(255)`,
    `ALTER TABLE daily_sales_recaps ADD COLUMN IF NOT EXISTS edc_account_id VARCHAR(255)`,
    `ALTER TABLE daily_sales_recaps ADD COLUMN IF NOT EXISTS transfer_account_id VARCHAR(255)`,
    `ALTER TABLE daily_sales_recaps ADD COLUMN IF NOT EXISTS online_delivery_account_id VARCHAR(255)`
  ];

  for (const q of queries) {
    try {
      await pool.query(q);
    } catch (err: any) {
      if (!err?.message?.includes("already exists") && !err?.message?.includes("duplicate") && !err?.message?.includes("does not exist")) {
        console.warn("⚠️  ensureTables warning for query:", q, err?.message);
      }
    }
  }

  // Migrasi PIN default lama (1234) ke PIN 6-digit standar (123456)
  try {
    const pin1234Hash = crypto.createHash("sha256").update("1234").digest("hex");
    const pin123456Hash = crypto.createHash("sha256").update("123456").digest("hex");
    await pool.query(
      `UPDATE users SET pin = $1 WHERE pin = '1234' OR pin = $2`,
      [pin123456Hash, pin1234Hash]
    );

    // Pastikan user default POS Kasir hanya dibuat pada DB yang benar-benar baru & auto-seed aktif
    const userCountRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM users`);
    const userCount = Number(userCountRes.rows?.[0]?.cnt || 0);
    const settingsRes = await pool.query(
      `SELECT division_kpi_bonus_target AS "divisionKpiBonusTarget" FROM settings LIMIT 1`
    );
    const allowInitialSeed = shouldAutoSeedDummyData(settingsRes.rows?.[0]);
    if (userCount === 0 && allowInitialSeed) {
      await pool.query(
        `INSERT INTO users (id, username, pin, name, role, department)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        ["pos-terminal-1", "kasir", pin123456Hash, "Terminal Kasir POS", "KASIR", "Bar & Kasir"]
      );
    }
  } catch (migErr: any) {
    // Abaikan jika tabel users belum terisi atau database offline
  }

  // Migrasi idempoten kategori inti Penjualan Pastry (cat-penjualan-pastry) pada DB yang sudah terisi
  try {
    const catCountRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM expense_categories`);
    const catCount = Number(catCountRes.rows?.[0]?.cnt || 0);
    if (catCount > 0) {
      const existingPastryCore = await pool.query(
        `SELECT id FROM expense_categories WHERE id = 'cat-penjualan-pastry' LIMIT 1`
      );
      if ((existingPastryCore.rows?.length || 0) === 0) {
        const customPastryRes = await pool.query(
          `SELECT * FROM expense_categories
           WHERE type = 'PENDAPATAN' AND id <> 'cat-pendapatan'
             AND name ~* '(pastry|bakery|roti)'
           ORDER BY sort_order ASC LIMIT 1`
        );
        const oldRow = customPastryRes.rows?.[0];
        if (oldRow) {
          await pool.query(
            `INSERT INTO expense_categories (id, name, type, parent_id, color, icon, is_active, sort_order)
             VALUES ($1, $2, 'PENDAPATAN', 'cat-pendapatan', $3, $4, $5, $6)
             ON CONFLICT (id) DO NOTHING`,
            [
              "cat-penjualan-pastry",
              String(oldRow.name || "Penjualan Pastry & Bakery"),
              String(oldRow.color || "#10B981"),
              String(oldRow.icon || "cake"),
              oldRow.is_active !== undefined ? Boolean(oldRow.is_active) : true,
              Number(oldRow.sort_order) || 3,
            ]
          );
          await pool.query(
            `UPDATE cash_transactions SET category_id = 'cat-penjualan-pastry' WHERE category_id = $1`,
            [oldRow.id]
          );
          await pool.query(
            `UPDATE budgets SET category_id = 'cat-penjualan-pastry' WHERE category_id = $1`,
            [oldRow.id]
          );
          await pool.query(`DELETE FROM expense_categories WHERE id = $1`, [oldRow.id]);
        } else {
          await pool.query(
            `INSERT INTO expense_categories (id, name, type, parent_id, color, icon, is_active, sort_order)
             VALUES ('cat-penjualan-pastry', 'Penjualan Pastry & Bakery', 'PENDAPATAN', 'cat-pendapatan', '#10B981', 'cake', true, 3)
             ON CONFLICT (id) DO NOTHING`
          );
        }
      }
    }
  } catch (pastryMigErr: any) {
    // Abaikan jika tabel belum tersedia pada mode offline
  }

  console.log("✅ Schema ensured: Fase 1-4 & POS tables ready.");
  return isDbConnected;
}
