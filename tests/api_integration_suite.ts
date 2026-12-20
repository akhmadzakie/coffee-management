import { spawn, spawnSync, type ChildProcess } from "node:child_process";

const TEST_PORT = 4199;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

let passed = 0;
let failed = 0;

function assert(condition: unknown, message: string) {
  if (condition) {
    console.log(`  PASS: ${message}`);
    passed++;
  } else {
    console.error(`  FAIL: ${message}`);
    failed++;
  }
}

function assertEqual(actual: unknown, expected: unknown, message: string) {
  if (Object.is(actual, expected)) {
    console.log(`  PASS: ${message} (${String(actual)})`);
    passed++;
  } else {
    console.error(
      `  FAIL: ${message} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
    failed++;
  }
}

async function apiRequest(
  path: string,
  options: RequestInit & { token?: string } = {}
): Promise<{ status: number; json: any; text: string }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string> | undefined),
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

function startTestServer(): ChildProcess {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FORCE_OFFLINE_TEST_MODE: "1",
    ENABLE_POS: "true",
    PORT: String(TEST_PORT),
    NODE_ENV: "development",
  };
  return spawn(process.execPath, ["--import", "tsx", "server.ts"], {
    cwd: process.cwd(),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function stopTestServer(proc: ChildProcess) {
  if (!proc.pid) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], {
        stdio: "ignore",
      });
    } else {
      proc.kill("SIGTERM");
    }
  } catch {
    // Ignore cleanup errors
  }
}

async function waitForServerReady(timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await apiRequest("/api/health");
      if (res.status === 200 && res.json?.status === "ok" && res.json?.isDbConnected === false) {
        return;
      }
    } catch {
      // Server not ready yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Test server did not become ready on ${BASE_URL} within ${timeoutMs}ms`);
}

async function runTests() {
  console.log("=== JULIA'S ERP HTTP API INTEGRATION TEST SUITE ===");
  const serverProc = startTestServer();
  let serverLogs = "";
  serverProc.stdout?.on("data", (chunk) => {
    serverLogs += chunk.toString();
  });
  serverProc.stderr?.on("data", (chunk) => {
    serverLogs += chunk.toString();
  });

  try {
    await waitForServerReady();
    console.log(`Server ready on ${BASE_URL} (isolated offline mode)\n`);

    // 1. Unauthenticated GET /api/sync
    console.log("[1] Unauthenticated GET /api/sync");
    const publicSync = await apiRequest("/api/sync");
    assertEqual(publicSync.status, 200, "GET /api/sync returns 200");
    assertEqual(publicSync.json?.publicOnly, true, "Unauthenticated sync returns publicOnly=true");
    assert(
      !Array.isArray(publicSync.json?.cash_transactions),
      "Unauthenticated sync omits cash_transactions"
    );
    assert(
      !Array.isArray(publicSync.json?.payroll_records),
      "Unauthenticated sync omits payroll_records"
    );
    assert(
      !publicSync.json?.settings?.__googleDriveBackup &&
        !String(publicSync.json?.settings?.divisionKpiBonusTarget || "").includes("__googleDriveBackup"),
      "Unauthenticated sync does not leak __googleDriveBackup"
    );
    assert(
      Array.isArray(publicSync.json?.users) &&
        publicSync.json.users.every((u: any) => !u.pin),
      "Unauthenticated sync strips user PIN hashes"
    );

    // 2. POST /api/login & Bearer tokens
    console.log("\n[2] POST /api/login & authentication");
    const badLogin = await apiRequest("/api/login", {
      method: "POST",
      body: JSON.stringify({ username: "kasir", pin: "000000" }),
    });
    assertEqual(badLogin.status, 401, "Invalid PIN returns 401");

    const adminLogin = await apiRequest("/api/login", {
      method: "POST",
      body: JSON.stringify({ username: "admin", pin: "123456" }),
    });
    assertEqual(adminLogin.status, 200, "Admin login returns 200");
    const adminToken = String(adminLogin.json?.token || "");
    assert(Boolean(adminToken), "Admin login returns Bearer token");
    assertEqual(adminLogin.json?.user?.role, "SUPER_ADMIN", "Admin role is SUPER_ADMIN");

    const kasirLogin = await apiRequest("/api/login", {
      method: "POST",
      body: JSON.stringify({ username: "kasir", pin: "123456" }),
    });
    assertEqual(kasirLogin.status, 200, "Kasir login returns 200");
    const kasirToken = String(kasirLogin.json?.token || "");
    assert(Boolean(kasirToken), "Kasir login returns Bearer token");
    assertEqual(kasirLogin.json?.user?.role, "KASIR", "Kasir role is KASIR");

    // 3. Google Drive Backup Admin RBAC
    console.log("\n[3] Google Drive Backup Admin RBAC");
    const gdUnauth = await apiRequest("/api/admin/google-drive/status");
    assertEqual(gdUnauth.status, 401, "Unauthenticated GD status returns 401");

    const gdKasir = await apiRequest("/api/admin/google-drive/status", { token: kasirToken });
    assertEqual(gdKasir.status, 403, "Kasir GD status returns 403");

    const gdAdmin = await apiRequest("/api/admin/google-drive/status", { token: adminToken });
    assertEqual(gdAdmin.status, 200, "Super Admin GD status returns 200");
    assertEqual(gdAdmin.json?.isConnected, false, "GD status initially isConnected=false");
    assert(
      !("clientSecretEnc" in (gdAdmin.json || {})) &&
        !("refreshTokenEnc" in (gdAdmin.json || {})),
      "GD status does not expose encrypted secret fields"
    );

    // 3b. Book closing, payroll cut-off & Ojol pricing settings round-trip
    console.log("\n[3b] Book closing, payroll cut-off & Ojol pricing settings round-trip");
    const saveBookCfg = await apiRequest("/api/sync", {
      method: "POST",
      token: adminToken,
      body: JSON.stringify({
        settings: {
          bookClosingDueDay: 7,
          payrollCutoffDay: 25,
          enableClosingReminder: false,
          ojolCommissionPercent: 22.5,
          ojolExtraFeeAmount: 1500,
          ojolPriceRounding: 1000,
        },
      }),
    });
    assertEqual(saveBookCfg.status, 200, "Save bookClosingConfig & ojolPricingConfig via sync returns 200");
    const checkBookCfg = await apiRequest("/api/sync", { token: adminToken });
    assertEqual(checkBookCfg.json?.settings?.bookClosingDueDay, 7, "bookClosingDueDay persisted (7)");
    assertEqual(checkBookCfg.json?.settings?.payrollCutoffDay, 25, "payrollCutoffDay persisted (25)");
    assertEqual(checkBookCfg.json?.settings?.enableClosingReminder, false, "enableClosingReminder persisted (false)");
    assertEqual(checkBookCfg.json?.settings?.ojolCommissionPercent, 22.5, "ojolCommissionPercent persisted (22.5)");
    assertEqual(checkBookCfg.json?.settings?.ojolExtraFeeAmount, 1500, "ojolExtraFeeAmount persisted (1500)");
    assertEqual(checkBookCfg.json?.settings?.ojolPriceRounding, 1000, "ojolPriceRounding persisted (1000)");
    assert(
      !checkBookCfg.json?.settings?.divisionKpiBonusTarget?.__bookClosingConfig,
      "__bookClosingConfig stripped from divisionKpiBonusTarget"
    );
    assert(
      !checkBookCfg.json?.settings?.divisionKpiBonusTarget?.__ojolPricingConfig,
      "__ojolPricingConfig stripped from divisionKpiBonusTarget"
    );

    // 4. Generic CRUD blocked tables
    console.log("\n[4] Generic CRUD blocked tables");
    const putSettings = await apiRequest("/api/settings/1", {
      method: "PUT",
      token: adminToken,
      body: JSON.stringify({ brandName: "Hacked" }),
    });
    assertEqual(putSettings.status, 403, "PUT /api/settings/1 blocked with 403");

    const putClosed = await apiRequest("/api/closed_periods/1", {
      method: "PUT",
      token: adminToken,
      body: JSON.stringify({ period: "2026-06" }),
    });
    assertEqual(putClosed.status, 403, "PUT /api/closed_periods/1 blocked with 403");

    // 5. POST /api/sync closed_periods lock parity
    console.log("\n[5] POST /api/sync closed_periods lock parity");
    const seedRes = await apiRequest("/api/sync", {
      method: "POST",
      token: adminToken,
      body: JSON.stringify({
        cash_transactions: [
          {
            id: "ct-locked-06",
            accountId: "cash-drawer-main",
            type: "CASH_IN",
            date: "2026-06-15T10:00:00.000Z",
            amount: 500000,
            description: "Original June Cash",
          },
        ],
        sales_transactions: [
          {
            id: "sale-locked-06",
            date: "2026-06-15T10:00:00.000Z",
            menuName: "Americano",
            quantity: 2,
            unitPrice: 25000,
            totalRevenue: 50000,
            totalCogs: 15000,
            grossProfit: 35000,
          },
        ],
        budgets: [
          {
            id: "bgt-locked-06",
            categoryId: "cat-lain-rupa",
            period: "2026-06",
            amount: 1000000,
          },
        ],
        purchase_orders: [
          {
            id: "po-locked-06",
            supplierId: null,
            date: "2026-06-10T08:00:00.000Z",
            status: "COMPLETED",
            totalAmount: 300000,
            items: [],
          },
        ],
        stock_opnames: [
          {
            id: "opn-locked-06",
            date: "2026-06-20T09:00:00.000Z",
            status: "COMPLETED",
            notes: "Original June Opname",
            createdBy: "admin",
          },
        ],
        stock_opname_items: [
          {
            id: "opni-locked-06",
            opnameId: "opn-locked-06",
            ingredientId: "ing-coffee",
            systemStock: 1000,
            physicalStock: 980,
            difference: -20,
            unitCost: 200,
          },
        ],
      }),
    });
    assertEqual(seedRes.status, 200, "Initial June seed sync returns 200");

    const closeRes = await apiRequest("/api/sync", {
      method: "POST",
      token: adminToken,
      body: JSON.stringify({
        closed_periods: [
          {
            id: "cp-2026-06",
            period: "2026-06",
            closedAt: "2026-07-01T00:00:00.000Z",
            closedBy: "admin",
          },
        ],
      }),
    });
    assertEqual(closeRes.status, 200, "Close period 2026-06 sync returns 200");

    const tamperRes = await apiRequest("/api/sync", {
      method: "POST",
      token: adminToken,
      body: JSON.stringify({
        cash_transactions: [
          {
            id: "ct-locked-06",
            accountId: "cash-drawer-main",
            type: "CASH_IN",
            date: "2026-06-15T10:00:00.000Z",
            amount: 9999999,
            description: "Tampered June Cash",
          },
          {
            id: "ct-injected-06",
            accountId: "cash-drawer-main",
            type: "CASH_OUT",
            date: "2026-06-18T10:00:00.000Z",
            amount: 123000,
            description: "Injected June Cash",
          },
          {
            id: "ct-open-07",
            accountId: "cash-drawer-main",
            type: "CASH_IN",
            date: "2026-07-02T10:00:00.000Z",
            amount: 250000,
            description: "Valid July Cash",
          },
        ],
        sales_transactions: [
          {
            id: "sale-injected-06",
            date: "2026-06-16T10:00:00.000Z",
            menuName: "Fake Item",
            quantity: 1,
            unitPrice: 10000,
            totalRevenue: 10000,
          },
          {
            id: "sale-open-07",
            date: "2026-07-02T10:00:00.000Z",
            menuName: "Latte",
            quantity: 1,
            unitPrice: 30000,
            totalRevenue: 30000,
          },
        ],
        budgets: [
          {
            id: "bgt-locked-06",
            categoryId: "cat-lain-rupa",
            period: "2026-06",
            amount: 9999999,
          },
          {
            id: "bgt-injected-06",
            categoryId: "cat-lain-rupa",
            period: "2026-06",
            amount: 111111,
          },
          {
            id: "bgt-open-07",
            categoryId: "cat-lain-rupa",
            period: "2026-07",
            amount: 1200000,
          },
        ],
        purchase_orders: [
          {
            id: "po-injected-06",
            date: "2026-06-12T08:00:00.000Z",
            status: "DRAFT",
            totalAmount: 555000,
            items: [],
          },
          {
            id: "po-open-07",
            date: "2026-07-03T08:00:00.000Z",
            status: "COMPLETED",
            totalAmount: 450000,
            items: [],
          },
        ],
        stock_opnames: [
          {
            id: "opn-injected-06",
            date: "2026-06-21T09:00:00.000Z",
            status: "DRAFT",
            notes: "Injected",
            createdBy: "admin",
          },
          {
            id: "opn-open-07",
            date: "2026-07-05T09:00:00.000Z",
            status: "COMPLETED",
            notes: "Valid July Opname",
            createdBy: "admin",
          },
        ],
        stock_opname_items: [
          {
            id: "opni-locked-06",
            opnameId: "opn-locked-06",
            ingredientId: "ing-coffee",
            systemStock: 1000,
            physicalStock: 100,
            difference: -900,
            unitCost: 200,
          },
          {
            id: "opni-open-07",
            opnameId: "opn-open-07",
            ingredientId: "ing-coffee",
            systemStock: 500,
            physicalStock: 495,
            difference: -5,
            unitCost: 200,
          },
        ],
      }),
    });
    assertEqual(tamperRes.status, 200, "Tamper sync returns 200 (locks enforced silently)");

    const verifySync = await apiRequest("/api/sync", { token: adminToken });
    assertEqual(verifySync.status, 200, "Authenticated GET /api/sync returns 200");
    const vData = verifySync.json || {};

    const lockedCt = (vData.cash_transactions || []).find((x: any) => x.id === "ct-locked-06");
    assertEqual(lockedCt?.amount, 500000, "Locked cash_transaction amount preserved");
    assert(
      !(vData.cash_transactions || []).some((x: any) => x.id === "ct-injected-06"),
      "Injected closed-period cash_transaction rejected"
    );
    assert(
      (vData.cash_transactions || []).some((x: any) => x.id === "ct-open-07"),
      "Open-period July cash_transaction saved"
    );

    assert(
      (vData.sales_transactions || []).some((x: any) => x.id === "sale-locked-06"),
      "Locked sales_transaction preserved"
    );
    assert(
      !(vData.sales_transactions || []).some((x: any) => x.id === "sale-injected-06"),
      "Injected closed-period sales_transaction rejected"
    );
    assert(
      (vData.sales_transactions || []).some((x: any) => x.id === "sale-open-07"),
      "Open-period July sales_transaction saved"
    );

    const lockedBgt = (vData.budgets || []).find((x: any) => x.id === "bgt-locked-06");
    assertEqual(lockedBgt?.amount, 1000000, "Locked budget amount preserved");
    assert(
      !(vData.budgets || []).some((x: any) => x.id === "bgt-injected-06"),
      "Injected closed-period budget rejected"
    );
    assert(
      (vData.budgets || []).some((x: any) => x.id === "bgt-open-07"),
      "Open-period July budget saved"
    );

    assert(
      (vData.purchase_orders || []).some((x: any) => x.id === "po-locked-06"),
      "Locked purchase_order preserved"
    );
    assert(
      !(vData.purchase_orders || []).some((x: any) => x.id === "po-injected-06"),
      "Injected closed-period purchase_order rejected"
    );
    assert(
      (vData.purchase_orders || []).some((x: any) => x.id === "po-open-07"),
      "Open-period July purchase_order saved"
    );

    assert(
      (vData.stock_opnames || []).some((x: any) => x.id === "opn-locked-06"),
      "Locked stock_opname preserved"
    );
    assert(
      !(vData.stock_opnames || []).some((x: any) => x.id === "opn-injected-06"),
      "Injected closed-period stock_opname rejected"
    );
    assert(
      (vData.stock_opnames || []).some((x: any) => x.id === "opn-open-07"),
      "Open-period July stock_opname saved"
    );

    const lockedOpni = (vData.stock_opname_items || []).find((x: any) => x.id === "opni-locked-06");
    assertEqual(lockedOpni?.physicalStock, 980, "Locked stock_opname_item physicalStock preserved");
    assert(
      (vData.stock_opname_items || []).some((x: any) => x.id === "opni-open-07"),
      "Open-period July stock_opname_item saved"
    );

    // 6. POS Order Lifecycle
    console.log("\n[6] POS Order Lifecycle (create, idempotency, split, void)");
    const idempKey = `test-order-${Date.now()}`;
    const orderPayload = {
      idempotencyKey: idempKey,
      orderType: "DINE_IN",
      tableNumber: "A1",
      customerName: "Budi Test",
      status: "OPEN",
      subtotal: 60000,
      discountAmount: 0,
      taxAmount: 0,
      totalAmount: 60000,
      items: [
        {
          menuName: "Es Kopi Susu",
          quantity: 2,
          unitPrice: 30000,
          subtotal: 60000,
          printDestination: "BAR",
        },
      ],
    };
    const createOrder = await apiRequest("/api/pos/orders", {
      method: "POST",
      token: kasirToken,
      body: JSON.stringify(orderPayload),
    });
    assert(
      createOrder.status === 200 || createOrder.status === 201,
      `POST /api/pos/orders succeeds (${createOrder.status})`
    );
    const orderId = String(createOrder.json?.order?.id || "");
    assert(Boolean(orderId), "Created order has an ID");

    const dupOrder = await apiRequest("/api/pos/orders", {
      method: "POST",
      token: kasirToken,
      body: JSON.stringify(orderPayload),
    });
    assertEqual(dupOrder.status, 200, "Idempotent retry returns 200");
    assertEqual(dupOrder.json?.isDuplicate, true, "Idempotent retry flags isDuplicate=true");

    const splitRes = await apiRequest(`/api/pos/orders/${orderId}/split`, {
      method: "POST",
      token: kasirToken,
      body: JSON.stringify({
        splitMode: "EVENLY",
        splitAmount: 20000,
        payment: {
          method: "CASH",
          amount: 20000,
          amountPaid: 20000,
          changeAmount: 0,
        },
      }),
    });
    assertEqual(splitRes.status, 200, "POST /api/pos/orders/:id/split (EVENLY) returns 200");

    const badVoid = await apiRequest(`/api/pos/orders/${orderId}/void`, {
      method: "POST",
      token: kasirToken,
      body: JSON.stringify({ managerPin: "999999", voidReason: "Salah input" }),
    });
    assert(
      badVoid.status === 401 || badVoid.status === 403,
      `Void with wrong supervisor PIN rejected (${badVoid.status})`
    );

    const goodVoid = await apiRequest(`/api/pos/orders/${orderId}/void`, {
      method: "POST",
      token: kasirToken,
      body: JSON.stringify({ managerPin: "1234", voidReason: "Test void" }),
    });
    assertEqual(goodVoid.status, 200, "Void with valid supervisor PIN returns 200");
    const voidedOrderCheck = await apiRequest(`/api/pos/orders/${orderId}`, {
      token: kasirToken,
    });
    assertEqual(voidedOrderCheck.json?.order?.status, "CANCELLED", "Voided OPEN order status is CANCELLED");

    // 7. Session revocation security
    console.log("\n[7] Session revocation security (POST /api/sessions/logout)");
    const unauthRevoke = await apiRequest("/api/sessions/logout", {
      method: "POST",
      body: JSON.stringify({ sessionId: adminToken }),
    });
    assertEqual(unauthRevoke.status, 401, "Unauthenticated revoke of admin session returns 401");

    const crossRevoke = await apiRequest("/api/sessions/logout", {
      method: "POST",
      token: kasirToken,
      body: JSON.stringify({ sessionId: adminToken }),
    });
    assertEqual(crossRevoke.status, 403, "Kasir revoking admin session returns 403");

    const selfRevoke = await apiRequest("/api/sessions/logout", {
      method: "POST",
      token: kasirToken,
      body: JSON.stringify({ sessionId: kasirToken }),
    });
    assertEqual(selfRevoke.status, 200, "Kasir revoking own session returns 200");

    const afterRevoke = await apiRequest("/api/pos/orders/active", {
      token: kasirToken,
    });
    assertEqual(afterRevoke.status, 401, "Revoked token rejected with 401");

    // 8. Granular /api/v2/* atomic endpoints (Fase 3)
    console.log("\n[8] Granular /api/v2/* atomic endpoints (Fase 3)");
    const v2CreateOpen = await apiRequest("/api/v2/cash-transactions", {
      method: "POST",
      token: adminToken,
      body: JSON.stringify({
        record: {
          id: "ct-v2-open-07",
          accountId: "cash-drawer-main",
          type: "CASH_IN",
          date: "2026-07-10T10:00:00.000Z",
          amount: 175000,
          description: "Granular v2 cash in",
        },
      }),
    });
    assertEqual(v2CreateOpen.status, 200, "POST /api/v2/cash-transactions open period returns 200");
    assertEqual(v2CreateOpen.json?.record?.amount, 175000, "v2 created cash tx amount matches");

    const v2CreateClosed = await apiRequest("/api/v2/cash-transactions", {
      method: "POST",
      token: adminToken,
      body: JSON.stringify({
        record: {
          id: "ct-v2-closed-06",
          accountId: "cash-drawer-main",
          type: "CASH_OUT",
          date: "2026-06-15T10:00:00.000Z",
          amount: 50000,
          description: "Should be blocked",
        },
      }),
    });
    assertEqual(v2CreateClosed.status, 400, "POST /api/v2/cash-transactions closed period blocked (400)");

    const v2Conflict = await apiRequest("/api/v2/cash-transactions", {
      method: "POST",
      token: adminToken,
      body: JSON.stringify({
        strictConflictCheck: true,
        expectedVersion: 1,
        record: {
          id: "ct-v2-conflict",
          accountId: "cash-drawer-main",
          type: "CASH_IN",
          date: "2026-07-11T10:00:00.000Z",
          amount: 10000,
          description: "Conflict check",
        },
      }),
    });
    assertEqual(v2Conflict.status, 409, "POST /api/v2/cash-transactions stale expectedVersion returns 409");

    const v2UpdateOpen = await apiRequest("/api/v2/cash-transactions/ct-v2-open-07", {
      method: "PUT",
      token: adminToken,
      body: JSON.stringify({
        record: { amount: 225000, description: "Granular v2 updated" },
      }),
    });
    assertEqual(v2UpdateOpen.status, 200, "PUT /api/v2/cash-transactions/:id returns 200");
    assertEqual(v2UpdateOpen.json?.record?.amount, 225000, "v2 updated amount matches");

    const v2MoveClosed = await apiRequest("/api/v2/cash-transactions/ct-v2-open-07", {
      method: "PUT",
      token: adminToken,
      body: JSON.stringify({
        record: { date: "2026-06-15T10:00:00.000Z" },
      }),
    });
    assertEqual(v2MoveClosed.status, 400, "PUT /api/v2/cash-transactions/:id moving into closed period blocked (400)");

    const v2DeleteLocked = await apiRequest("/api/v2/cash-transactions/ct-locked-06", {
      method: "DELETE",
      token: adminToken,
    });
    assertEqual(v2DeleteLocked.status, 400, "DELETE /api/v2/cash-transactions/:id on closed period blocked (400)");

    const v2DeleteOpen = await apiRequest("/api/v2/cash-transactions/ct-v2-open-07", {
      method: "DELETE",
      token: adminToken,
    });
    assertEqual(v2DeleteOpen.status, 200, "DELETE /api/v2/cash-transactions/:id on open period returns 200");

    // Seed ingredient + stock movement test
    await apiRequest("/api/sync", {
      method: "POST",
      token: adminToken,
      body: JSON.stringify({
        ingredients: [
          {
            id: "ing-v2-test",
            name: "V2 Test Beans",
            unit: "gr",
            currentStock: 500,
            minStock: 100,
            category: "Coffee",
            costPerUnit: 250,
          },
        ],
        payroll_records: [
          {
            id: "pay-v2-open-07",
            employeeId: "emp-kasir",
            period: "2026-07",
            basicSalary: 2500000,
            mealAllowance: 200000,
            positionAllowance: 0,
            kpiBonus: 0,
            alphaDeduction: 0,
            overtimePay: 0,
            otherDeductions: 0,
            grossPay: 2700000,
            netPay: 2700000,
            status: "DRAFT",
            createdBy: "admin",
            createdAt: "2026-07-15T10:00:00.000Z",
          },
        ],
      }),
    });

    const v2StockMov = await apiRequest("/api/v2/stock-movements", {
      method: "POST",
      token: adminToken,
      body: JSON.stringify({
        movement: {
          id: "sm-v2-01",
          ingredientId: "ing-v2-test",
          type: "OUT",
          quantity: 120,
          date: "2026-07-12T10:00:00.000Z",
          notes: "Kalibrasi v2",
        },
      }),
    });
    assertEqual(v2StockMov.status, 200, "POST /api/v2/stock-movements returns 200");
    assertEqual(v2StockMov.json?.ingredient?.currentStock, 380, "Ingredient stock decremented atomically (500->380)");

    const v2PayApprove = await apiRequest("/api/v2/payroll/pay-v2-open-07/status", {
      method: "PATCH",
      token: adminToken,
      body: JSON.stringify({ status: "APPROVED" }),
    });
    assertEqual(v2PayApprove.status, 200, "PATCH /api/v2/payroll/:id/status DRAFT->APPROVED returns 200");
    const v2PayPaid = await apiRequest("/api/v2/payroll/pay-v2-open-07/status", {
      method: "PATCH",
      token: adminToken,
      body: JSON.stringify({ status: "PAID", paidVia: "bank-bca-main" }),
    });
    assertEqual(v2PayPaid.status, 200, "PATCH /api/v2/payroll/:id/status APPROVED->PAID returns 200");
    const v2PayImmutable = await apiRequest("/api/v2/payroll/pay-v2-open-07/status", {
      method: "PATCH",
      token: adminToken,
      body: JSON.stringify({ status: "APPROVED" }),
    });
    assertEqual(v2PayImmutable.status, 400, "PATCH /api/v2/payroll/:id/status blocks mutating PAID payroll (400)");

    // 9. Windowed Sync (?months=3) & strictConflictCheck on POST /api/sync
    console.log("\n[9] Windowed sync (?months=3) & strict conflict check on POST /api/sync");
    await apiRequest("/api/sync", {
      method: "POST",
      token: adminToken,
      body: JSON.stringify({
        cash_transactions: [
          {
            id: "ct-ancient-2024",
            accountId: "cash-drawer-main",
            type: "CASH_IN",
            date: "2024-01-15T10:00:00.000Z",
            amount: 100000,
            description: "Old archived transaction",
          },
          {
            id: "ct-current-now",
            accountId: "cash-drawer-main",
            type: "CASH_IN",
            date: new Date().toISOString(),
            amount: 300000,
            description: "Recent transaction",
          },
        ],
      }),
    });

    const windowedSync = await apiRequest("/api/sync?months=3", { token: adminToken });
    assertEqual(windowedSync.status, 200, "GET /api/sync?months=3 returns 200");
    assert(
      !(windowedSync.json?.cash_transactions || []).some((x: any) => x.id === "ct-ancient-2024"),
      "Windowed sync excludes 2024 transaction"
    );
    assert(
      (windowedSync.json?.cash_transactions || []).some((x: any) => x.id === "ct-current-now"),
      "Windowed sync retains current transaction"
    );
    assert(
      Number(windowedSync.json?.syncWindow?.archivedCounts?.cash_transactions || 0) >= 1,
      "syncWindow reports archived cash_transactions count"
    );

    const fullSync = await apiRequest("/api/sync", { token: adminToken });
    assert(
      (fullSync.json?.cash_transactions || []).some((x: any) => x.id === "ct-ancient-2024"),
      "Default full sync still includes 2024 transaction"
    );

    const bulkConflict = await apiRequest("/api/sync", {
      method: "POST",
      token: adminToken,
      body: JSON.stringify({
        strictConflictCheck: true,
        expectedVersion: 1,
        ingredients: [],
      }),
    });
    assertEqual(bulkConflict.status, 409, "POST /api/sync with strictConflictCheck and stale version returns 409");

    // 10. Security headers & Google Drive backup health endpoint RBAC
    console.log("\n[10] Security headers & GET /api/admin/google-drive/health RBAC");
    const healthRes = await fetch(`${BASE_URL}/api/health`);
    assertEqual(healthRes.status, 200, "GET /api/health returns 200");
    assertEqual(
      healthRes.headers.get("x-content-type-options"),
      "nosniff",
      "X-Content-Type-Options header is nosniff"
    );
    assertEqual(
      healthRes.headers.get("x-frame-options"),
      "SAMEORIGIN",
      "X-Frame-Options header is SAMEORIGIN"
    );
    assertEqual(
      healthRes.headers.get("x-powered-by"),
      null,
      "X-Powered-By header is removed"
    );

    const ownerLogin = await apiRequest("/api/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", pin: "123456" }),
    });
    assertEqual(ownerLogin.status, 200, "Owner login returns 200");
    const ownerToken = String(ownerLogin.json?.token || "");

    const financeLogin = await apiRequest("/api/login", {
      method: "POST",
      body: JSON.stringify({ username: "finance", pin: "123456" }),
    });
    assertEqual(financeLogin.status, 200, "Finance login returns 200");
    const financeToken = String(financeLogin.json?.token || "");

    const gdHealthUnauth = await apiRequest("/api/admin/google-drive/health");
    assertEqual(gdHealthUnauth.status, 401, "Unauthenticated GD health returns 401");

    const gdHealthFinance = await apiRequest("/api/admin/google-drive/health", { token: financeToken });
    assertEqual(gdHealthFinance.status, 403, "Finance GD health returns 403");

    const gdHealthAdmin = await apiRequest("/api/admin/google-drive/health", { token: adminToken });
    assertEqual(gdHealthAdmin.status, 200, "Super Admin GD health returns 200");

    const gdHealthOwner = await apiRequest("/api/admin/google-drive/health", { token: ownerToken });
    assertEqual(gdHealthOwner.status, 200, "Owner GD health returns 200");
    assertEqual(
      gdHealthOwner.json?.clientSecretEnc,
      undefined,
      "Owner GD health never leaks clientSecretEnc"
    );
    assertEqual(
      gdHealthOwner.json?.refreshTokenEnc,
      undefined,
      "Owner GD health never leaks refreshTokenEnc"
    );
    assertEqual(
      gdHealthOwner.json?.clientId,
      undefined,
      "Owner GD health never leaks clientId"
    );
  } catch (err) {
    console.error("Test suite error:", err);
    if (serverLogs) {
      console.error("--- Server logs ---\n" + serverLogs.slice(-2000));
    }
    failed++;
  } finally {
    stopTestServer(serverProc);
  }

  console.log(`\n=== API INTEGRATION RESULTS: ${passed} PASSED, ${failed} FAILED ===`);
  if (failed > 0) {
    process.exit(1);
  }
}

runTests();
