import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import puppeteer, { type Page } from "puppeteer-core";

const E2E_PORT = 3299;
const BASE_URL = `http://127.0.0.1:${E2E_PORT}`;

let passed = 0;
let failed = 0;

function pass(message: string) {
  console.log(`  PASS: ${message}`);
  passed++;
}

function fail(message: string, detail?: unknown) {
  console.error(`  FAIL: ${message}${detail ? ` — ${String(detail)}` : ""}`);
  failed++;
}

function findBrowserExecutable(): string | null {
  const envPath = String(process.env.CHROME_EXECUTABLE_PATH || "").trim();
  if (envPath && fs.existsSync(envPath)) return envPath;

  const candidates: string[] = [];
  if (process.platform === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const localApp = process.env.LOCALAPPDATA || "";
    candidates.push(
      path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
      localApp ? path.join(localApp, "Google", "Chrome", "Application", "chrome.exe") : "",
      path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe")
    );
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium"
    );
  } else {
    candidates.push(
      "/usr/bin/google-chrome",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/snap/bin/chromium"
    );
  }

  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

async function waitForServer(url: string, timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // Server still booting
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for E2E server at ${url}`);
}

function stopServer(proc: ChildProcess | null) {
  if (!proc || proc.killed) return;
  try {
    if (process.platform === "win32" && proc.pid) {
      spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], {
        stdio: "ignore",
      });
    } else {
      proc.kill("SIGTERM");
    }
  } catch {
    // Ignore cleanup errors
  }
}

async function waitForText(page: Page, text: string, timeoutMs = 15000): Promise<boolean> {
  try {
    await page.waitForFunction(
      (needle: string) =>
        (document.body?.innerText || "").toLowerCase().includes(needle.toLowerCase()),
      { timeout: timeoutMs },
      text
    );
    return true;
  } catch {
    return false;
  }
}

async function clickButtonByText(page: Page, text: string, exact = false): Promise<boolean> {
  return page.evaluate(
    (target: string, isExact: boolean) => {
      const targetLc = target.toLowerCase();
      const buttons = Array.from(document.querySelectorAll("button, a"));
      const match = buttons.find((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return false;
        const label = (el.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
        return isExact ? label === targetLc : label.includes(targetLc);
      }) as HTMLElement | undefined;
      if (!match) return false;
      match.scrollIntoView({ block: "center" });
      match.click();
      return true;
    },
    text,
    exact
  );
}

interface ContrastIssue {
  text: string;
  color: string;
  backgroundColor: string;
}

async function checkVisibleSelectTriggersContrast(page: Page): Promise<{
  totalChecked: number;
  issues: ContrastIssue[];
  emptyLabels: number;
}> {
  return page.evaluate(() => {
    const triggers = Array.from(
      document.querySelectorAll('button[aria-haspopup="listbox"]')
    );
    const issues: Array<{ text: string; color: string; backgroundColor: string }> = [];
    let totalChecked = 0;
    let emptyLabels = 0;

    for (const btn of triggers) {
      const rect = btn.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      totalChecked++;
      const text = (btn.textContent || "").replace(/\s+/g, " ").trim();
      if (!text) emptyLabels++;

      const textEl = btn.querySelector("span") || btn;
      const color = getComputedStyle(textEl).color;
      let backgroundColor = "rgb(255, 255, 255)";
      let cur: Element | null = btn;
      while (cur) {
        const bg = getComputedStyle(cur).backgroundColor;
        if (bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)") {
          backgroundColor = bg;
          break;
        }
        cur = cur.parentElement;
      }
      if (color === backgroundColor) {
        issues.push({ text: text.slice(0, 40), color, backgroundColor });
      }
    }
    return { totalChecked, issues, emptyLabels };
  });
}

async function runE2eSmoke() {
  console.log("=== JULIA'S HEADLESS BROWSER E2E SMOKE SUITE ===");

  const executablePath = findBrowserExecutable();
  if (!executablePath) {
    const msg = "Chrome/Edge executable not found — skipping browser E2E smoke test.";
    if (process.env.REQUIRE_BROWSER_E2E === "1") {
      console.error(`ERROR: ${msg}`);
      process.exit(1);
    }
    console.log(`SKIP: ${msg}`);
    process.exit(0);
  }

  const distIndex = path.join(process.cwd(), "dist", "index.html");
  if (!fs.existsSync(distIndex)) {
    console.error("ERROR: dist/index.html not found. Run `npm run build` before `npm run test:e2e`.");
    process.exit(1);
  }

  console.log(`Using browser: ${executablePath}`);
  let serverProc: ChildProcess | null = null;
  let browser: Awaited<ReturnType<typeof puppeteer.launch>> | null = null;
  let serverLogs = "";

  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const server5xx: string[] = [];

  try {
    serverProc = spawn(process.execPath, ["--import", "tsx", "server.ts"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "production",
        PORT: String(E2E_PORT),
        FORCE_OFFLINE_TEST_MODE: "1",
        SERVE_STATIC_IN_TEST: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    serverProc.stdout?.on("data", (d) => {
      serverLogs += d.toString();
    });
    serverProc.stderr?.on("data", (d) => {
      serverLogs += d.toString();
    });

    await waitForServer(BASE_URL, 30000);
    pass("Isolated production static server started on port 3299");

    browser = await puppeteer.launch({
      executablePath,
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
      ],
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });

    page.on("pageerror", (err) => {
      pageErrors.push(err instanceof Error ? err.message : String(err));
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        // Ignore harmless browser favicon / external font warnings in offline test
        if (/favicon\.ico|fonts\.googleapis|fonts\.gstatic/i.test(text)) return;
        consoleErrors.push(text);
      }
    });
    page.on("response", (res) => {
      if (res.status() >= 500) {
        server5xx.push(`${res.status()} ${res.url()}`);
      }
    });

    // 1. Login screen & authenticate as admin
    await page.goto(BASE_URL, { waitUntil: "networkidle2", timeout: 30000 });
    const loginLoaded = await waitForText(page, "Pilih Operator", 15000);
    if (loginLoaded) pass("Login screen rendered");
    else fail("Login screen did not render");

    const usernameInput = await page.$('input[placeholder="Masukkan username..."]');
    if (usernameInput) {
      await usernameInput.click({ count: 3 });
      await usernameInput.type("admin");
    } else {
      const clickedAdmin = await clickButtonByText(page, "admin");
      if (!clickedAdmin) fail("Could not locate username input or admin operator card");
    }

    const pinInput = await page.$('input[placeholder="Masukkan PIN / Password"]');
    if (pinInput) {
      await pinInput.click();
      await pinInput.type("123456");
      await page.keyboard.press("Enter");
    } else {
      // Fallback: type digits for keypad mode
      await page.keyboard.type("123456");
    }

    const appLoaded = await waitForText(page, "Katalog & Menu", 15000);
    if (appLoaded) pass("Authenticated as SUPER_ADMIN and sidebar rendered");
    else fail("Sidebar did not render after login");

    // 2. Owner Dashboard & BackupHealthBanner
    if (!(await waitForText(page, "Backup Otomatis Google Drive", 3000))) {
      await clickButtonByText(page, "Bisnis & Omzet");
    }
    const bannerVisible = await waitForText(page, "Backup Otomatis Google Drive Belum Aktif", 10000);
    if (bannerVisible) pass("OwnerDashboard renders BackupHealthBanner (NOT_CONFIGURED)");
    else fail("BackupHealthBanner did not appear on OwnerDashboard");

    // 3. Navigate to Settings via banner CTA ("Atur Backup") & test CustomSelect contrast (Light Mode)
    const clickedCta = await clickButtonByText(page, "Atur Backup");
    if (!clickedCta) {
      await clickButtonByText(page, "Pengaturan Sistem");
    }
    const settingsLoaded = await waitForText(page, "Aturan Harga Ojol", 12000);
    if (settingsLoaded) pass("Settings page renders Aturan Harga Ojol card");
    else fail("Settings page did not render Aturan Harga Ojol card");

    // Wait briefly for PaymentAccountMappingForm & CustomSelect triggers
    await page.waitForSelector('button[aria-haspopup="listbox"]', { timeout: 10000 });
    await new Promise((r) => setTimeout(r, 300));

    const lightCheck = await checkVisibleSelectTriggersContrast(page);
    if (lightCheck.totalChecked > 0 && lightCheck.issues.length === 0 && lightCheck.emptyLabels === 0) {
      pass(`Light Mode CustomSelect contrast OK (${lightCheck.totalChecked} triggers checked)`);
    } else {
      fail("Light Mode CustomSelect contrast/label issue", JSON.stringify(lightCheck));
    }

    // Open & close first visible CustomSelect listbox portal
    const openedListbox = await page.evaluate(() => {
      const btn = Array.from(
        document.querySelectorAll('button[aria-haspopup="listbox"]')
      ).find((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }) as HTMLElement | undefined;
      if (!btn) return false;
      btn.scrollIntoView({ block: "center" });
      btn.click();
      return true;
    });
    if (openedListbox) {
      try {
        await page.waitForSelector('[role="listbox"]', { timeout: 5000 });
        pass("CustomSelect listbox portal opens cleanly");
        await page.keyboard.press("Escape");
        await new Promise((r) => setTimeout(r, 200));
      } catch {
        fail("CustomSelect listbox portal did not appear");
      }
    } else {
      fail("No visible CustomSelect trigger found to open");
    }

    // 4. Toggle Dark Mode & re-verify CustomSelect trigger contrast
    await page.evaluate(() => {
      document.documentElement.classList.add("dark");
    });
    await new Promise((r) => setTimeout(r, 250));
    const darkCheck = await checkVisibleSelectTriggersContrast(page);
    if (darkCheck.totalChecked > 0 && darkCheck.issues.length === 0 && darkCheck.emptyLabels === 0) {
      pass(`Dark Mode CustomSelect contrast OK (${darkCheck.totalChecked} triggers checked)`);
    } else {
      fail("Dark Mode CustomSelect contrast/label issue", JSON.stringify(darkCheck));
    }
    await page.evaluate(() => {
      document.documentElement.classList.remove("dark");
    });

    // 5. Navigate across core operational pages
    const routes: Array<{ nav: string; expectText: string; label: string }> = [
      { nav: "Katalog & Menu", expectText: "Katalog", label: "Menu Management" },
      { nav: "Rekap Penjualan", expectText: "Penjualan", label: "Sales" },
      { nav: "Buku Kas & Arus Kas", expectText: "Kas", label: "Cash Flow" },
    ];
    for (const r of routes) {
      const clicked = await clickButtonByText(page, r.nav);
      if (!clicked) {
        fail(`Could not click sidebar nav "${r.nav}"`);
        continue;
      }
      const loaded = await waitForText(page, r.expectText, 12000);
      await new Promise((resolve) => setTimeout(resolve, 350));
      if (loaded) pass(`Navigated to ${r.label} (${r.nav})`);
      else fail(`${r.label} did not render expected text "${r.expectText}"`);
    }

    // 6. Runtime error checks
    if (pageErrors.length === 0) {
      pass("Zero uncaught page errors");
    } else {
      fail("Uncaught page errors detected", pageErrors.join(" | "));
    }
    if (server5xx.length === 0) {
      pass("Zero HTTP 5xx server responses");
    } else {
      fail("HTTP 5xx responses detected", server5xx.join(" | "));
    }
    if (consoleErrors.length === 0) {
      pass("Zero fatal console errors");
    } else {
      fail("Console errors detected", consoleErrors.join(" | "));
    }
  } catch (err) {
    fail("E2E smoke suite threw unexpected error", err);
    if (serverLogs) {
      console.error("--- Server logs (tail) ---\n" + serverLogs.slice(-2000));
    }
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    stopServer(serverProc);
  }

  console.log(`\nE2E SMOKE SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  if (failed > 0) {
    process.exit(1);
  }
}

runE2eSmoke();
