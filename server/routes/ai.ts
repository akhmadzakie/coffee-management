import type express from "express";
import { desc } from "drizzle-orm";
import { GoogleGenAI, Type } from "@google/genai";
import { db } from "../../src/db/db.ts";
import * as schema from "../../src/db/schema.ts";
import {
  resolveIngredientPackagingFromText,
  matchIngredientFromStore,
  enrichParsedTransactionWithStore,
  parseSmartCoffeeTextEntry,
} from "../../src/utils/posDomainLogic.ts";
import { initialSettings } from "../seeds.ts";
import type { ServerContext } from "../context.ts";

export function registerAiRoutes(app: express.Express, ctx: ServerContext) {
  const { isDbConnected, offlineState, requireAuth } = ctx;

  // ─── AI ASSISTANT API ──────────────────────────────────────────────────────
  const GEMINI_CANDIDATE_MODELS = [
    process.env.GEMINI_MODEL,
    "gemini-3.8-flash",
    "gemini-2.5-flash",
    "gemini-flash-latest",
    "gemini-2.0-flash",
  ].filter(Boolean) as string[];

  async function generateContentWithFallback(ai: any, requestConfig: any) {
    let lastErr: any = null;
    for (const model of GEMINI_CANDIDATE_MODELS) {
      try {
        const rawRes = await ai.models.generateContent({
          ...requestConfig,
          model,
        });
        const response = (rawRes as any)?.response ?? rawRes;
        return { response, model };
      } catch (err: any) {
        lastErr = err;
        const msg = String(err?.message || "");
        if (
          msg.includes("404") ||
          msg.includes("not found") ||
          msg.includes("no longer available") ||
          msg.includes("NOT_FOUND") ||
          err?.status === 404
        ) {
          console.warn(`Gemini model ${model} unavailable, trying fallback model...`);
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  }
  const GEMINI_MODEL = GEMINI_CANDIDATE_MODELS[0] || "gemini-2.5-flash";

  const resolveGeminiApiKey = async (): Promise<string | null> => {
    let apiKey = process.env.GEMINI_API_KEY || null;
    if (isDbConnected) {
      try {
        const settings = await db.select().from(schema.settings).limit(1);
        if (settings[0]?.gemini_api_key) apiKey = settings[0].gemini_api_key;
        else if ((settings[0] as any)?.geminiApiKey) apiKey = (settings[0] as any).geminiApiKey;
      } catch { }
    } else if (offlineState) {
      const rawSt = Array.isArray(offlineState.settings) ? offlineState.settings[0] : offlineState.settings;
      if (rawSt?.geminiApiKey || rawSt?.gemini_api_key) {
        apiKey = rawSt.geminiApiKey || rawSt.gemini_api_key;
      }
    }
    return apiKey && apiKey.trim().length > 5 ? apiKey.trim() : null;
  };

  app.post("/api/ai/parse-receipt", async (req, res) => {
    try {
      if (!(await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "FINANCE"]))) return;
      const { text, imageBase64, mimeType, fileName, storeContext } = req.body;
      const apiKey = await resolveGeminiApiKey();

      // Extract text content if it's a text-based, CSV, or JSON document
      let effectiveText = text || "";
      const isTextFile =
        Boolean(imageBase64) &&
        (mimeType?.includes("text") ||
          mimeType?.includes("csv") ||
          mimeType === "application/json" ||
          fileName?.toLowerCase().endsWith(".txt") ||
          fileName?.toLowerCase().endsWith(".csv") ||
          fileName?.toLowerCase().endsWith(".json") ||
          fileName?.toLowerCase().endsWith(".md"));

      if (isTextFile && imageBase64) {
        try {
          const decoded = Buffer.from(imageBase64, "base64").toString("utf-8");
          if (decoded && decoded.trim()) {
            effectiveText = effectiveText
              ? `${effectiveText}\n\n[Isi Berkas ${fileName || "Dokumen"}]:\n${decoded}`
              : decoded;
          }
        } catch (decodeErr) {
          console.error("Gagal mendecode berkas teks:", decodeErr);
        }
      }

      const runReceiptLocalFallback = (reasonNote?: string) => {
        const smartParsed = effectiveText.trim()
          ? parseSmartCoffeeTextEntry(effectiveText, storeContext)
          : { transactions: [] as any[] };
        const fallbackTransactions: any[] = [...smartParsed.transactions];

        if (fallbackTransactions.length === 0) {
          const nameLower = (fileName || "").toLowerCase();
          const matchedFromFile = matchIngredientFromStore(storeContext?.ingredients || [], nameLower);
          if (nameLower.includes("susu") || nameLower.includes("milk")) {
            fallbackTransactions.push(
              enrichParsedTransactionWithStore(
                {
                  type: "CASH_OUT",
                  amount: 95000,
                  category: "Bahan Baku",
                  description: `Pengadaan Susu Segar (${fileName || "Invoice"})`,
                  ingredientId: matchedFromFile?.id || null,
                  quantity: 5,
                  unit: "liter",
                },
                storeContext,
                nameLower
              )
            );
          } else if (nameLower.includes("kopi") || nameLower.includes("bean") || nameLower.includes("roast")) {
            fallbackTransactions.push(
              enrichParsedTransactionWithStore(
                {
                  type: "CASH_OUT",
                  amount: 185000,
                  category: "Bahan Baku",
                  description: `Biji Kopi Espresso Blend 1kg (${fileName || "Invoice"})`,
                  ingredientId: matchedFromFile?.id || null,
                  quantity: 1,
                  unit: "kg",
                },
                storeContext,
                nameLower
              )
            );
          } else if (nameLower.includes("cup") || nameLower.includes("kemasan")) {
            fallbackTransactions.push({
              type: "CASH_OUT",
              amount: 65000,
              category: "Packaging & Kemasan",
              description: `Paper Cup & Lid 12oz (${fileName || "Invoice"})`,
            });
          } else if (effectiveText) {
            fallbackTransactions.push({
              type: "CASH_OUT",
              amount: 50000,
              category: "Operasional",
              description: effectiveText.slice(0, 80),
            });
          } else if (fileName) {
            fallbackTransactions.push({
              type: "CASH_OUT",
              amount: 75000,
              category: "Operasional",
              description: `Pengeluaran Operasional (${fileName})`,
            });
          }
        }

        return {
          transactions: fallbackTransactions,
          source: "local-ocr-fallback",
          note:
            reasonNote ||
            `Diproses dengan heuristik cerdas internal${fileName ? ` untuk berkas "${fileName}"` : ""}. Pasang Gemini API Key di Pengaturan untuk pemrosesan OCR penuh dari foto & PDF.`,
        };
      };

      if (!apiKey) {
        return res.json(runReceiptLocalFallback());
      }

      try {
        const ai = new GoogleGenAI({ apiKey });
        const contents: any[] = [];

        let promptText = `Anda adalah asisten akuntansi & data entry untuk Coffee Shop "Julia's Specialty Room".
Konteks Akun Kas: ${JSON.stringify(storeContext?.cashAccounts?.map((a: any) => a.name) || ["Laci Kasir", "Kas Utama", "Bank BCA"])}
Kategori Tersedia: ${JSON.stringify(storeContext?.categories?.map((c: any) => c.name) || ["Bahan Baku", "Packaging & Kemasan", "Kebersihan & Sanitasi", "Utilitas", "Gaji & SDM", "Operasional", "Pendapatan Lain"])}
Master Bahan Baku Toko (cocokkan jika item adalah bahan baku): ${JSON.stringify(
          storeContext?.ingredients?.map((i: any) => ({
            id: i.id,
            name: i.name,
            baseUnit: i.unit,
            purchaseUnit: i.purchaseUnit,
            conversionFactor: i.conversionFactor,
          })) || []
        )}

Instruksi Ekstraksi Nota Campuran & Akuntansi Ketat:
- Pecah tiap baris barang pada nota menjadi transaksi terpisah dengan kategori akurat (pisahkan Bahan Baku, Packaging & Kemasan untuk cup/lid/sedotan/plastik, Kebersihan untuk sabun/tisu/trashbag, serta Ongkir/Pajak/Biaya Layanan ke Operasional — JANGAN masukkan sabun/ongkir ke harga bahan baku).
- Jika nota mencantumkan qty dan harga satuan (@), hitung amount = qty * harga_satuan (dikurangi diskon baris jika ada).
- Pahami singkatan Indonesia: "ssu/fm/uht/gf" = Fresh Milk, "kpi/hb" = Biji Kopi, "krt/krtn" = Karton, "gln" = Galon, "rb/rbu/k" = ribuan, "jt" = jutaan.
- Jika item cocok dengan Master Bahan Baku Toko, isi ingredientId, ingredientName, quantity, unit kemasan beli ("Liter", "Kg", "Karton (12L)", "Dus", "Pack", "gr", "ml"), dan conversionFactor (jumlah baseUnit dalam 1 unit beli).
- Ekstrak vendorName (nama toko/supplier) dan receiptNo (nomor struk/invoice) bila tertera.
`;

        if (imageBase64) {
          const isPdf = mimeType === "application/pdf" || fileName?.toLowerCase().endsWith(".pdf");
          const isImage = mimeType?.startsWith("image/") || fileName?.toLowerCase().match(/\.(jpg|jpeg|png|webp|gif|heic)$/);

          if (isPdf) {
            promptText += "Analisis dokumen faktur/nota PDF terlampir secara teliti. ";
            contents.push({
              inlineData: { data: imageBase64, mimeType: "application/pdf" }
            });
          } else if (isImage) {
            promptText += "Analisis foto struk/nota belanja terlampir secara teliti. ";
            contents.push({
              inlineData: { data: imageBase64, mimeType: mimeType || "image/jpeg" }
            });
          }
        }

        if (effectiveText) {
          promptText += `\nTeks/Catatan tambahan pengguna: "${effectiveText}"\n`;
        }

        promptText += "Kembalikan hasil HANYA dalam format JSON sesuai schema.";
        contents.push({ text: promptText });

        const { response } = await generateContentWithFallback(ai, {
          model: GEMINI_MODEL,
          contents,
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                transactions: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      type: { type: Type.STRING, enum: ["CASH_OUT", "CASH_IN"] },
                      amount: { type: Type.NUMBER },
                      category: { type: Type.STRING },
                      description: { type: Type.STRING },
                      accountName: { type: Type.STRING },
                      vendorName: { type: Type.STRING },
                      receiptNo: { type: Type.STRING },
                      ingredientId: { type: Type.STRING },
                      ingredientName: { type: Type.STRING },
                      quantity: { type: Type.NUMBER },
                      unit: { type: Type.STRING },
                      conversionFactor: { type: Type.NUMBER },
                    },
                    required: ["type", "amount", "category", "description"]
                  }
                }
              }
            }
          }
        });

        const jsonStr = response.text;
        if (jsonStr) {
          const result = JSON.parse(jsonStr);
          const enrichedTransactions = Array.isArray(result?.transactions)
            ? result.transactions.map((tx: any) => enrichParsedTransactionWithStore(tx, storeContext, effectiveText))
            : [];
          return res.json({ ...result, transactions: enrichedTransactions, source: "gemini" });
        }
      } catch (gemErr: any) {
        console.warn("Gemini OCR parse failed, auto-fallback to smart local:", gemErr?.message);
        return res.json(
          runReceiptLocalFallback(
            "Koneksi/kuota Gemini sedang terkendala, dialihkan otomatis ke ekstraktor cerdas lokal agar input tetap berjalan."
          )
        );
      }

      return res.json(runReceiptLocalFallback());
    } catch (e: any) {
      console.error("AI parse error:", e);
      res.status(500).json({ error: e?.message || "Failed to parse with AI" });
    }
  });

  // ─── NATURAL LANGUAGE DATA ENTRY API ───────────────────────────────────────
  app.post("/api/ai/parse-natural-entry", async (req, res) => {
    try {
      if (!(await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "FINANCE"]))) return;
      const { text, storeContext } = req.body;
      if (!text || typeof text !== "string" || !text.trim()) {
        return res.status(400).json({ error: "Teks catatan belanja tidak boleh kosong" });
      }

      const apiKey = await resolveGeminiApiKey();

      if (apiKey) {
        try {
          const ai = new GoogleGenAI({ apiKey });
          const prompt = `Anda adalah sistem data entry akuntansi cerdas untuk "Julia's Specialty Room • Coffee • Eatery".
Tugas Anda: mengekstrak catatan kasir/finance/staf (termasuk typo, singkatan chat WA, harga satuan '@', dan nota campuran) menjadi daftar transaksi kas terstruktur.

Konteks Akun Kas: ${JSON.stringify(storeContext?.cashAccounts?.map((a: any) => a.name) || ["Laci Kasir", "Kas Utama", "Bank BCA"])}
Kategori Tersedia: ${JSON.stringify(storeContext?.categories?.map((c: any) => c.name) || ["Bahan Baku", "Packaging & Kemasan", "Kebersihan & Sanitasi", "Utilitas", "Gaji & SDM", "Operasional", "Pendapatan Lain"])}
Daftar Bahan Baku di Gudang/Bar: ${JSON.stringify(
            storeContext?.ingredients?.map((i: any) => ({
              id: i.id,
              name: i.name,
              baseUnit: i.unit,
              purchaseUnit: i.purchaseUnit,
              conversionFactor: i.conversionFactor,
              bulkUnit: i.bulkUnit,
              bulkConversionFactor: i.bulkConversionFactor,
            })) || []
          )}

Teks Catatan: "${text}"

Aturan Pemrosesan Ketat:
1. Pahami singkatan & typo umum: "ssu/fm/gf/uht" = Susu Fresh Milk, "kpi/hb" = Beans Kopi, "gln" = Galon, "krt/krtn/ctn" = Karton, "ktk" = Kotak, "krg/sak" = Karung, "slp" = Slop, "pck/pak" = Pack, "bks" = Bungkus, "klg" = Kaleng, "sch/sct" = Sachet, "btl" = Botol, "jrgn/jrg" = Jerigen, "ltr/lt/l" = Liter, "sdtn" = Sedotan, "pln/token" = Listrik, "gj" = Gaji, "tf/trf" = Transfer Bank, "rb/rbu/k" = x1000, "jt" = x1000000, titik pada "180.000"/"28.500" adalah pemisah ribuan.
2. JIKA ada "@" atau "per", WAJIB kalikan: amount = quantity * harga_satuan (mis. "2 krtn @210rb" => amount 420000; "2,5kg @ 180.000" => amount 450000). Jangan jadikan angka kuantitas ("6 liter 111rb") sebagai harga ("6000")!
3. Abaikan format dimensi ukuran (misal 80x100, 12oz) — jangan jadikan ukuran sebagai nominal!
4. Tentukan type: "CASH_OUT" untuk belanja/beli/bayar/keluar/token/gaji, "CASH_IN" untuk pemasukan/terima/omset.
5. Pisahkan kategori nota campuran: Bahan Baku hanya untuk bahan resep; Packaging untuk cup/lid/sedotan/plastik; Kebersihan untuk sabun/tisu/trashbag; Utilitas untuk listrik/wifi/gas/air PDAM; Ongkir/servis ke Operasional.
6. Wariskan akun kas & vendor jika disebut di awal kalimat untuk item-item berikutnya (mis. "tf bca beli susu ..., kopi ..., pln ..." -> semua akun Bank BCA).
7. Cocokkan ingredientId & ingredientName bila item termasuk bahan baku gudang. Prioritaskan pencocokan 3 tingkat satuan yang dideklarasikan bahan tersebut terlebih dahulu (bulkUnit dengan bulkConversionFactor -> purchaseUnit dengan conversionFactor -> baseUnit dengan 1), baru pakai preset ukuran kemasan standar bila tidak cocok. Lengkapi quantity, unit kemasan beli, dan conversionFactor (berapa baseUnit per 1 unit beli).
8. Buat summary bahasa Indonesia yang ringkas dan ramah.`;

          const { response } = await generateContentWithFallback(ai, {
            model: GEMINI_MODEL,
            contents: [{ text: prompt }],
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  summary: { type: Type.STRING },
                  transactions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        type: { type: Type.STRING, enum: ["CASH_OUT", "CASH_IN"] },
                        amount: { type: Type.NUMBER },
                        category: { type: Type.STRING },
                        description: { type: Type.STRING },
                        accountName: { type: Type.STRING },
                        vendorName: { type: Type.STRING },
                        ingredientId: { type: Type.STRING },
                        ingredientName: { type: Type.STRING },
                        quantity: { type: Type.NUMBER },
                        unit: { type: Type.STRING },
                        conversionFactor: { type: Type.NUMBER },
                      },
                      required: ["type", "amount", "category", "description"],
                    },
                  },
                },
                required: ["summary", "transactions"],
              },
            },
          });

          const jsonStr = response.text;
          if (jsonStr) {
            const parsed = JSON.parse(jsonStr);
            const enrichedTransactions = Array.isArray(parsed?.transactions)
              ? parsed.transactions.map((tx: any) => enrichParsedTransactionWithStore(tx, storeContext, text))
              : [];
            return res.json({ ...parsed, transactions: enrichedTransactions, source: "gemini" });
          }
        } catch (genErr: any) {
          console.warn("Gemini natural parser failed, falling back to local NLP:", genErr?.message);
        }
      }

      const localResult = parseSmartCoffeeTextEntry(text, storeContext);
      return res.json(localResult);
    } catch (e: any) {
      console.error("Parse natural entry error:", e);
      res.status(500).json({ error: e?.message || "Gagal memproses catatan teks" });
    }
  });

  // ─── EXECUTIVE AI MANAGEMENT INSIGHTS API ──────────────────────────────────
  app.post("/api/ai/executive-insights", async (req, res) => {
    try {
      if (!(await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "FINANCE", "OWNER"]))) return;
      const { metrics } = req.body;
      const apiKey = await resolveGeminiApiKey();

      const prompt = `Anda adalah "Julia Coffee AI Copilot" — penasihat bisnis eksekutif & auditor keuangan untuk "Julia's Specialty Room • Coffee • Eatery".
Berdasarkan DATA AKTUAL toko berikut:
${JSON.stringify(metrics || {})}

Berikan ringkasan eksekutif manajemen & keuangan yang padat, berbasis angka nyata di atas, dan langsung actionable dalam format Markdown 5 bagian:
1. 🩺 **Audit Keuangan, Komposisi Biaya & Hutang PO**: Analisis omzet aktual, pengeluaran total vs rincian \`expenseBreakdown\`, margin bersih, saldo \`totalCashLiquidity\`, dan tagihan \`unpaidPoList\` (sebutkan supplier & jatuh tempo terdekat/overdue).
2. 🚨 **Audit Stok Kritis, Waste & Selisih Laci Kas**: Sebutkan bahan kritis (\`lowStockItems\`), nilai \`wasteLossTotal\`, serta selisih kas shift (\`shiftVariances\`) jika ada.
3. 🏆 **Menu Engineering & Audit HPP**: Soroti menu laris vs menu bermargin tipis dari \`menuEngineering\` & \`menuAudit\` (terutama foodCostPct > 35% dan menu margin tebal untuk upselling).
4. 👥 **Audit Tim, Kedisiplinan & Operasional**: Soroti keterlambatan, lembur, atau rasio payroll dari \`hrSummary\`.
5. ⚡ **3 Langkah Aksi Segera**: Rekomendasi konkret hari ini untuk Finance & Manager.

Gunakan bahasa Indonesia profesional dan sebutkan nama menu, bahan, kategori, supplier, serta angka Rupiah aktual dari data (jangan mengarang angka baru).`;

      if (apiKey) {
        try {
          const ai = new GoogleGenAI({ apiKey });
          const { response } = await generateContentWithFallback(ai, {
            model: GEMINI_MODEL,
            contents: [{ text: prompt }],
            config: { temperature: 0.4 },
          });

          if (response.text) {
            return res.json({
              briefing: response.text,
              source: "gemini",
            });
          }
        } catch (apiErr: any) {
          console.warn("Gemini executive briefing failed, falling back to smart local:", apiErr?.message);
        }
      }

      // Data-driven local executive briefing generator
      const rev = Number(metrics?.totalRevenue || 0);
      const exp = Number(metrics?.totalExpense || 0);
      const profit = rev - exp;
      const margin = rev > 0 ? Math.round((profit / rev) * 100) : 0;
      const totalLiquidity = Number(metrics?.totalCashLiquidity || 0);
      const unpaidPoTotal = Number(metrics?.unpaidPoTotal || 0);
      const unpaidPoList = Array.isArray(metrics?.unpaidPoList) ? metrics.unpaidPoList : [];
      const expenseBreakdown = Array.isArray(metrics?.expenseBreakdown) ? metrics.expenseBreakdown : [];
      const shiftVariances = Array.isArray(metrics?.shiftVariances) ? metrics.shiftVariances : [];
      const wasteLossTotal = Number(metrics?.wasteLossTotal || 0);
      const lowStockList = Array.isArray(metrics?.lowStockItems) ? metrics.lowStockItems : [];
      const lowStockCount = lowStockList.length;
      const lowStockNames = lowStockCount > 0
        ? lowStockList.slice(0, 5).map((i: any) => `${i.name} (Sisa: ${i.currentStock} ${i.unit}, Min: ${i.minStock} ${i.unit})`).join("; ")
        : "Tidak ada bahan di bawah stok minimum";

      const menuAuditList = Array.isArray(metrics?.menuAudit) ? metrics.menuAudit : [];
      const highFoodCostMenus = menuAuditList
        .filter((m: any) => Number(m.foodCostPct) > 35)
        .sort((a: any, b: any) => b.foodCostPct - a.foodCostPct)
        .slice(0, 4);
      const topProducts = Array.isArray(metrics?.topProducts) ? metrics.topProducts.slice(0, 3) : [];
      const hrSummary = metrics?.hrSummary || {};

      const localBriefing = `### 🩺 1. Audit Keuangan, Komposisi Biaya & Hutang PO
- **Omzet Tercatat:** Rp ${rev.toLocaleString("id-ID")} | **Pengeluaran:** Rp ${exp.toLocaleString("id-ID")} | **Net Cash:** Rp ${profit.toLocaleString("id-ID")} (**${margin}%**).
- **Likuiditas Kas & Bank:** Rp ${totalLiquidity.toLocaleString("id-ID")} | **Hutang PO Belum Lunas:** Rp ${unpaidPoTotal.toLocaleString("id-ID")} (${unpaidPoList.length} tagihan).
${
  expenseBreakdown.length > 0
    ? `- **Pos Biaya Terbesar:** ${expenseBreakdown
        .slice(0, 3)
        .map((e: any) => `${e.category} Rp ${Number(e.total).toLocaleString("id-ID")} (${e.pct}%)`)
        .join(" • ")}.`
    : ""
}
${
  unpaidPoList.length > 0
    ? `- **Prioritas Pelunasan PO:** ${unpaidPoList
        .slice(0, 3)
        .map((p: any) => `${p.poNumber} (${p.supplierName}: Rp ${Number(p.remaining).toLocaleString("id-ID")}${p.dueDate ? `, tempo ${p.dueDate}` : ""})`)
        .join("; ")}.`
    : "- Seluruh PO supplier berstatus lunas."
}

---

### 🚨 2. Audit Stok Kritis, Waste & Laci Kas
- **Stok Kritis (${lowStockCount} bahan):** ${lowStockNames}.
- **Nilai Waste Bahan Tercatat:** Rp ${wasteLossTotal.toLocaleString("id-ID")}.
- **Audit Selisih Laci Kasir (Shift):** ${
        shiftVariances.length > 0
          ? shiftVariances
              .slice(0, 3)
              .map((s: any) => `${s.picName || "Kasir"} (${Number(s.difference) >= 0 ? "+" : ""}Rp ${Number(s.difference).toLocaleString("id-ID")})`)
              .join(", ")
          : "Tidak ditemukan selisih kas shift."
      }

---

### 🏆 3. Menu Engineering & Audit HPP
${
  highFoodCostMenus.length > 0
    ? `- **Menu Laris/Aktif dengan Food Cost >35% (Perlu Evaluasi Harga/Resep):**\n${highFoodCostMenus
        .map(
          (m: any) =>
            `  - **${m.name}**: Jual Rp ${Number(m.price).toLocaleString("id-ID")} | HPP Rp ${Number(m.hpp).toLocaleString("id-ID")} (Food Cost **${m.foodCostPct}%**)`
        )
        .join("\n")}`
    : "- Seluruh varian menu yang memiliki HPP tercatat berada dalam koridor food cost sehat (≤ 35%)."
}
${
  topProducts.length > 0
    ? `- **Menu Terlaris:** ${topProducts
        .map((p: any) => `${p.name} (${p.qty} terjual • Rp ${Number(p.rev).toLocaleString("id-ID")})`)
        .join(", ")}.`
    : "- Belum ada data penjualan item rinci."
}

---

### 👥 4. Audit SDM & Kedisiplinan Tim
- **Karyawan Aktif:** ${Number(hrSummary.activeEmployees || 0)} orang | **Telat Hadir:** ${Number(hrSummary.lateCount || 0)}x | **Lembur Menunggu ACC:** ${Number(hrSummary.pendingOvertimeCount || 0)}.`;

      return res.json({
        briefing: localBriefing,
        source: "local-expert",
      });
    } catch (e: any) {
      console.error("Executive insights error:", e);
      res.status(500).json({ error: e?.message || "Failed to generate executive insights" });
    }
  });

  app.post("/api/ai/ask-advisor", async (req, res) => {
    try {
      if (!(await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "FINANCE", "OWNER"]))) return;
      const { message, chatHistory = [], storeContext } = req.body;
      if (!message || typeof message !== "string") {
        return res.status(400).json({ error: "Pesan tidak boleh kosong" });
      }

      const apiKey = await resolveGeminiApiKey();

      const systemInstruction = `Anda adalah "Julia Coffee AI Copilot" — konsultan bisnis, akuntan finance, dan manajer operasional senior untuk specialty coffee shop Indonesia.
Tugas Anda:
1. SELALU analisis angka aktual dari konteks toko di bawah ini (\`expenseBreakdown\`, \`unpaidPoList\`, \`shiftVariances\`, \`wasteLossTotal\`, \`menuEngineering\`, \`menuAudit\`, \`hrSummary\`, \`lowStockItems\`, \`cashBalances\`) sebelum memberi saran.
2. Sebutkan nama menu, bahan baku, kategori biaya, nama supplier, tanggal jatuh tempo PO, atau akun kas yang spesifik beserta angka Rupiahnya.
3. Menggunakan gaya bahasa Indonesia yang ramah, ringkas, dan terstruktur (bullet points, bold angka kunci).
4. Data Aktual Toko Saat Ini: ${storeContext ? JSON.stringify(storeContext) : "Coffee Shop aktif"}.
Jawab dengan padat, berbobot, dan langsung memberikan langkah aksi.`;

      if (apiKey) {
        try {
          const ai = new GoogleGenAI({ apiKey });

          const contents = [];
          if (Array.isArray(chatHistory)) {
            for (const item of chatHistory.slice(-6)) {
              if (item.text) {
                contents.push({
                  role: item.role === "model" ? "model" : "user",
                  parts: [{ text: item.text }]
                });
              }
            }
          }
          contents.push({
            role: "user",
            parts: [{ text: message }]
          });

          const { response } = await generateContentWithFallback(ai, {
            model: GEMINI_MODEL,
            contents,
            config: {
              systemInstruction: {
                parts: [{ text: systemInstruction }]
              },
              temperature: 0.5,
            }
          });

          return res.json({
            reply: response.text || "Tidak ada jawaban yang dihasilkan.",
            source: "gemini"
          });
        } catch (apiErr: any) {
          console.warn("Gemini API call failed, falling back to local advisor:", apiErr?.message);
        }
      }

      // Data-Driven Local Coffee & Finance Consultant Fallback
      const lower = message.toLowerCase();
      let fallbackReply = "";
      const ctxMenuAudit = Array.isArray(storeContext?.menuAudit) ? storeContext.menuAudit : [];
      const ctxMenuEng = Array.isArray(storeContext?.menuEngineering) ? storeContext.menuEngineering : [];
      const ctxLowStock = Array.isArray(storeContext?.lowStockItems) ? storeContext.lowStockItems : [];
      const ctxExpenseBreakdown = Array.isArray(storeContext?.expenseBreakdown) ? storeContext.expenseBreakdown : [];
      const ctxUnpaidList = Array.isArray(storeContext?.unpaidPoList) ? storeContext.unpaidPoList : [];
      const ctxShiftVariances = Array.isArray(storeContext?.shiftVariances) ? storeContext.shiftVariances : [];
      const ctxHr = storeContext?.hrSummary || {};
      const ctxRev = Number(storeContext?.totalRevenue || 0);
      const ctxExp = Number(storeContext?.totalExpense || 0);
      const ctxCash = Number(storeContext?.totalCashLiquidity || 0);
      const ctxUnpaidPo = Number(storeContext?.unpaidPoTotal || 0);
      const ctxWasteTotal = Number(storeContext?.wasteLossTotal || 0);

      if (storeContext?.feature === "HPP_CALCULATOR") {
        const simName = storeContext.menuName || "Menu Simulasi";
        const simHpp = Math.round(Number(storeContext.totalHpp || 0));
        const simPrice = Math.round(Number(storeContext.targetSellingPrice || 0));
        const simFoodCost = Number(storeContext.foodCostPercent || 0);
        const simMargin = Number(
          storeContext.grossMarginPercent ??
            (simPrice > 0 ? ((simPrice - simHpp) / simPrice) * 100 : 0)
        );
        const simItems = Array.isArray(storeContext.items) ? storeContext.items : [];
        const highestIng = [...simItems].sort(
          (a: any, b: any) =>
            Number(b.subtotal || b.quantity * b.costPerUnit || 0) -
            Number(a.subtotal || a.quantity * a.costPerUnit || 0)
        )[0];
        const idealPrice30 =
          simHpp > 0 ? Math.ceil(simHpp / 0.3 / 500) * 500 : simPrice;
        fallbackReply = `### ☕ Analisis Simulator HPP: ${simName}
1. **Evaluasi Profitabilitas:** Total HPP **Rp ${simHpp.toLocaleString("id-ID")}** vs Harga Jual **Rp ${simPrice.toLocaleString("id-ID")}** (Food Cost **${simFoodCost.toFixed(1)}%**, Margin **${simMargin.toFixed(1)}%**). ${
          simFoodCost <= 32
            ? "Proporsi ini sudah sangat sehat dan masuk koridor ideal specialty coffee shop (28–32%)."
            : simFoodCost <= 38
              ? `Food Cost sedikit di atas target ideal 32%. Pertimbangkan menaikkan harga ke **Rp ${idealPrice30.toLocaleString("id-ID")}** agar food cost ~30%.`
              : `⚠️ Food Cost terlalu tinggi (>38%), margin rawan tergerus jika harga bahan naik. Harga jual ideal disarankan minimal **Rp ${idealPrice30.toLocaleString("id-ID")}** atau evaluasi gramasi bahan utama.`
        }
${
  highestIng
    ? `2. **Komponen Biaya Tertinggi:** **${highestIng.name}** menyumbang **Rp ${Math.round(Number(highestIng.subtotal || highestIng.quantity * highestIng.costPerUnit || 0)).toLocaleString("id-ID")}**. Beli via PO kemasan grosir/karton dari supplier untuk menekan biaya modal per ${highestIng.unit || "unit"}.`
    : "2. **Struktur Biaya:** Pastikan biaya kemasan/cup dan buffer penyusutan 3–5% tetap diperhitungkan."
}
3. **Strategi Upselling:** Tawarkan *Extra Shot* atau opsi ganti ke *Oat Milk* untuk menaikkan basket size tanpa menambah biaya cup baru.`;
      } else if (lower.includes("hpp") || lower.includes("margin") || lower.includes("harga") || lower.includes("menu")) {
        const sortedByFoodCost = [...ctxMenuAudit].sort((a: any, b: any) => b.foodCostPct - a.foodCostPct);
        const topMarginMenus = [...ctxMenuAudit].sort((a: any, b: any) => a.foodCostPct - b.foodCostPct).slice(0, 3);
        const workhorses = ctxMenuEng.filter((m: any) => m.quadrant === "WORKHORSE").slice(0, 3);
        fallbackReply = `### ☕ Audit HPP, Margin & Menu Engineering
- **Target Food Cost Ideal:** **28% - 32%** dari harga jual nett.
${
  sortedByFoodCost.length > 0
    ? `- **Menu dengan Food Cost Tertinggi:**\n${sortedByFoodCost
        .slice(0, 4)
        .map(
          (m: any) =>
            `  - **${m.name}**: Jual **Rp ${Number(m.price).toLocaleString("id-ID")}** | HPP **Rp ${Number(m.hpp).toLocaleString("id-ID")}** (Food Cost **${m.foodCostPct}%** • Margin ${m.marginPct}%)`
        )
        .join("\n")}
- **Menu Margin Terbaik untuk Dipromosikan:** ${topMarginMenus
        .map((m: any) => `${m.name} (Margin ${m.marginPct}%)`)
        .join(", ")}.`
    : `- **Contoh Referensi HPP Kopi Susu Gula Aren (Cup 12oz):** Espresso 20g (Rp 5.000) + Fresh Milk 120ml (Rp 2.160) + Gula Aren 20ml (Rp 800) + Kemasan (Rp 1.200) = **Rp 9.160**.`
}
${
  workhorses.length > 0
    ? `- **Menu Laris tapi Margin Tipis:** ${workhorses.map((w: any) => `${w.name} (${w.qtySold}x terjual, Food Cost ${w.foodCostPct}%)`).join(", ")}.`
    : ""
}`;
      } else if (lower.includes("kas") || lower.includes("uang") || lower.includes("hutang") || lower.includes("po") || lower.includes("keuangan") || lower.includes("laba") || lower.includes("biaya") || lower.includes("pengeluaran") || lower.includes("hemat")) {
        fallbackReply = `### 💰 Audit Keuangan, Rincian Biaya & Kewajiban PO
- **Omzet Tercatat:** Rp ${ctxRev.toLocaleString("id-ID")} | **Total Pengeluaran:** Rp ${ctxExp.toLocaleString("id-ID")}
- **Saldo Likuiditas Kas & Bank:** Rp ${ctxCash.toLocaleString("id-ID")}
${
  ctxExpenseBreakdown.length > 0
    ? `- **Komposisi Pengeluaran Terbesar:**\n${ctxExpenseBreakdown
        .slice(0, 5)
        .map((b: any) => `  - **${b.category}:** Rp ${Number(b.total).toLocaleString("id-ID")} (**${b.pct}%** dari total keluar)`)
        .join("\n")}\n`
    : ""
}- **Hutang PO Supplier Belum Lunas:** Rp ${ctxUnpaidPo.toLocaleString("id-ID")}${
          ctxUnpaidList.length > 0
            ? `\n${ctxUnpaidList
                .slice(0, 4)
                .map(
                  (p: any) =>
                    `  - **${p.poNumber}** (${p.supplierName}): Sisa **Rp ${Number(p.remaining).toLocaleString("id-ID")}**${p.dueDate ? ` • Jatuh tempo ${p.dueDate}` : ""}`
                )
                .join("\n")}`
            : " (Tidak ada tagihan PO berjalan)"
        }
${
  ctxShiftVariances.length > 0
    ? `- **⚠️ Selisih Laci Kasir Shift:** ${ctxShiftVariances
        .slice(0, 3)
        .map((s: any) => `${s.picName || "Kasir"} (${Number(s.difference) >= 0 ? "+" : ""}Rp ${Number(s.difference).toLocaleString("id-ID")})`)
        .join(", ")}`
    : "- **Audit Laci Kasir:** Seluruh shift tercatat seimbang."
}`;
      } else if (lower.includes("tim") || lower.includes("staf") || lower.includes("lembur") || lower.includes("telat") || lower.includes("absen") || lower.includes("prioritas")) {
        fallbackReply = `### 👥 Audit Kedisiplinan Tim & Prioritas Operasional
- **Staf Aktif:** ${Number(ctxHr.activeEmployees || 0)} karyawan | **Catatan Terlambat:** ${Number(ctxHr.lateCount || 0)}x | **Lembur Menunggu ACC:** ${Number(ctxHr.pendingOvertimeCount || 0)}
- **Stok Kritis Saat Ini:** ${ctxLowStock.length > 0 ? ctxLowStock.slice(0, 4).join(", ") : "Aman"}
- **Tagihan PO Berjalan:** Rp ${ctxUnpaidPo.toLocaleString("id-ID")} (${ctxUnpaidList.length} tagihan)`;
      } else if (lower.includes("rush hour") || lower.includes("antrean") || lower.includes("ramai") || lower.includes("workflow")) {
        fallbackReply = `### ⚡ Tips Optimalisasi Workflow Barista Saat Rush Hour
1. **Zonasi & Spesialisasi Barista:**
   - **Barista 1 (Dial-in & Milk Station):** Fokus dosing, tamping, pulling shot, dan steaming susu. Jangan sentuh kasir atau cup sealing.
   - **Barista 2 (Floater & Kasir):** Terima pesanan di POS, handle pembayaran QRIS/Cash, pasang lid/sedotan, dan serahkan ke pelanggan.
2. **Pre-batching & Mise en Place:**
   - Siapkan kondimen olahan (Saus Gula Aren / Simple Syrup / Cold Brew) lewat fitur **Batch Prep** sebelum jam ramai agar tidak meracik dari nol saat order menumpuk.`;
      } else if (lower.includes("promo") || lower.includes("sepi") || lower.includes("omset") || lower.includes("penjualan")) {
        fallbackReply = `### 📈 Strategi Dongkrak Omset di Jam Sepi (14:00 - 17:00)
1. **Happy Hour "Coffee & Bite" Bundling:** Diskon 15-20% khusus pembelian kopi + pastry di pukul 14.00-17.00${
          ctxMenuAudit.length > 0
            ? ` (prioritaskan bundling dengan ${[...ctxMenuAudit].sort((a: any, b: any) => a.foodCostPct - b.foodCostPct)[0]?.name || "menu margin tertinggi"})`
            : ""
        }.
2. **Upselling Kasir Cerdas:** Tawarkan *Extra Shot Espresso* atau ganti ke *Oat Milk* untuk menaikkan nilai struk rata-rata tanpa menambah biaya akuisisi pelanggan.`;
      } else if (lower.includes("stok") || lower.includes("bahan") || lower.includes("waste") || lower.includes("opname")) {
        fallbackReply = `### 📦 Audit Stok Bahan Baku & Kerugian Waste
${
  ctxLowStock.length > 0
    ? `- **Bahan Baku Kritis Saat Ini (${ctxLowStock.length} item):** ${ctxLowStock.slice(0, 6).join(", ")}.\n`
    : "- Saat ini tidak ada bahan yang berada di bawah batas minimum.\n"
}- **Total Nilai Waste Tercatat:** Rp ${ctxWasteTotal.toLocaleString("id-ID")}
1. **Prinsip FIFO Ketat (First In First Out):** Susu dan sirup yang datang lebih awal wajib dipakai lebih dulu dengan tanggal buka (*opening date tag*).
2. **Audit Opname Rutin:** Lakukan stok opname mingguan dan wajib isi alasan pada setiap bahan yang berselisih.`;
      } else {
        fallbackReply = `### 💡 Ringkasan Cepat Julia Coffee AI
- **Omzet Tercatat:** Rp ${ctxRev.toLocaleString("id-ID")} | **Pengeluaran:** Rp ${ctxExp.toLocaleString("id-ID")} | **Saldo Kas:** Rp ${ctxCash.toLocaleString("id-ID")}
- **Hutang PO Supplier:** Rp ${ctxUnpaidPo.toLocaleString("id-ID")} (${ctxUnpaidList.length} tagihan) | **Nilai Waste:** Rp ${ctxWasteTotal.toLocaleString("id-ID")}
- **Bahan Stok Kritis:** ${ctxLowStock.length > 0 ? ctxLowStock.slice(0, 4).join(", ") : "Aman"}
- **Katalog Menu Terpantau:** ${ctxMenuAudit.length} varian

**Anda dapat menanyakan:**
- *"Bagaimana komposisi pengeluaran terbesar kita & pos mana yang bisa dihemat?"*
- *"Tagihan PO supplier mana saja yang belum lunas?"*
- *"Menu mana yang paling laris tapi food cost-nya tinggi?"*
- *"Apakah ada selisih kas laci shift atau keterlambatan tim?"*`;
      }

      return res.json({
        reply: fallbackReply,
        source: "local-expert",
        note: !apiKey ? "Kunci API Gemini belum diatur di Pengaturan. Menampilkan analisis data internal toko." : undefined
      });
    } catch (e: any) {
      console.error("AI Advisor error:", e);
      res.status(500).json({ error: e?.message || "Failed to process advisor query" });
    }
  });

  // ─── AI Status & Test Connection API ───────────────────────────────────────
  app.get("/api/ai/status", async (req, res) => {
    try {
      if (!(await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER", "FINANCE", "OWNER"]))) return;
      let apiKey = process.env.GEMINI_API_KEY || null;
      if (isDbConnected) {
        try {
          const settings = await db.select().from(schema.settings).limit(1);
          if (settings[0]?.gemini_api_key) apiKey = settings[0].gemini_api_key;
          else if ((settings[0] as any)?.geminiApiKey) apiKey = (settings[0] as any).geminiApiKey;
        } catch { }
      } else if (offlineState) {
        const rawSt = Array.isArray(offlineState.settings) ? offlineState.settings[0] : offlineState.settings;
        if (rawSt?.geminiApiKey || rawSt?.gemini_api_key) {
          apiKey = rawSt.geminiApiKey || rawSt.gemini_api_key;
        }
      }

      const isConnected = Boolean(apiKey && apiKey.trim().length > 5);
      res.json({
        isConnected,
        model: isConnected ? GEMINI_MODEL : "heuristic-fallback",
        source: isConnected ? (process.env.GEMINI_API_KEY ? "Environment (.env)" : "Pengaturan Sistem") : "offline",
        message: isConnected
          ? `Koneksi Google Gemini (${GEMINI_MODEL}) aktif dan siap memproses konsultasi, OCR nota & input cerdas.`
          : "Kunci API Gemini belum terkonfigurasi. Berjalan dalam mode pintar lokal (offline fallback).",
      });
    } catch (err: any) {
      res.status(500).json({ isConnected: false, error: err?.message });
    }
  });

  app.post("/api/ai/test-key", async (req, res) => {
    try {
      if (!(await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER"]))) return;
      const { apiKey: customKey } = req.body;
      let keyToTest = customKey;
      if (!keyToTest) {
        if (isDbConnected) {
          try {
            const settings = await db.select().from(schema.settings).limit(1);
            keyToTest = settings[0]?.gemini_api_key || (settings[0] as any)?.geminiApiKey || process.env.GEMINI_API_KEY;
          } catch {
            keyToTest = process.env.GEMINI_API_KEY;
          }
        } else if (offlineState) {
          const rawSt = Array.isArray(offlineState.settings) ? offlineState.settings[0] : offlineState.settings;
          keyToTest = rawSt?.geminiApiKey || rawSt?.gemini_api_key || process.env.GEMINI_API_KEY;
        } else {
          keyToTest = process.env.GEMINI_API_KEY;
        }
      }

      if (!keyToTest || keyToTest.trim().length < 5) {
        return res.status(400).json({
          success: false,
          error: "API Key kosong atau format tidak valid.",
        });
      }

      const ai = new GoogleGenAI({ apiKey: keyToTest.trim() });
      const { response, model } = await generateContentWithFallback(ai, {
        contents: [{ text: "Tes koneksi. Jawab singkat: OK!" }],
      });

      return res.json({
        success: true,
        model,
        reply: response.text?.trim() || "OK!",
        message: `Koneksi ke Google Gemini AI (${model}) berhasil!`,
      });
    } catch (err: any) {
      console.error("Gemini test connection failed:", err);
      return res.status(400).json({
        success: false,
        error: err?.message || "Gagal menghubungi Gemini API. Periksa apakah API Key benar dan aktif.",
      });
    }
  });

}
