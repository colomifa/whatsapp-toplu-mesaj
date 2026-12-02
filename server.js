import express from "express";
import multer from "multer";
import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import * as XLSX from "xlsx";
import * as Baileys from "@whiskeysockets/baileys";
import QRCode from "qrcode";

const makeWASocket = Baileys.default?.default ?? Baileys.default ?? Baileys.makeWASocket;
const { DisconnectReason, useMultiFileAuthState, Browsers, fetchLatestWaWebVersion } = Baileys;

if (typeof makeWASocket !== "function") {
  throw new TypeError("Baileys makeWASocket export could not be resolved.");
}

const app = express();
const upload = multer({
  dest: "/tmp/wa-uploads",
  limits: { fileSize: 8 * 1024 * 1024 }
});
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUTH_DIR = process.env.WHATSAPP_AUTH_DIR || "/data/whatsapp-auth";

app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_req, res) => res.json({ ok: true }));

function requirePanelPassword(req, res, next) {
  const expected = process.env.PANEL_PASSWORD;
  if (!expected) {
    return res.status(423).json({
      error: "WhatsApp bağlantısını açmadan önce Railway'de PANEL_PASSWORD ayarlanmalı."
    });
  }
  const authHeader = (req.get("authorization") || "").trim();
  const supplied = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : authHeader;
  if (!supplied || supplied !== expected) {
    return res.status(401).json({ error: "Panel parolası hatalı." });
  }
  next();
}

let waSocket = null;
let waQr = null;
let waStatus = "disconnected";
let waError = null;
let waStarting = false;

async function startWhatsApp() {
  if (waStarting || waSocket) return;
  waStarting = true;
  waStatus = "connecting";
  waError = null;
  try {
    await fs.mkdir(AUTH_DIR, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const versionResult = await fetchLatestWaWebVersion({
      signal: AbortSignal.timeout(10000)
    });
    if (!versionResult.isLatest) {
      const reason = versionResult.error?.message || "WhatsApp Web sürümü alınamadı.";
      throw new Error(`WhatsApp Web sürümü doğrulanamadı: ${reason}`);
    }
    console.log("Using live WhatsApp Web version:", versionResult.version.join("."));
    const socket = makeWASocket({
      version: versionResult.version,
      auth: state,
      browser: Browsers.macOS("Chrome"),
      markOnlineOnConnect: false,
      syncFullHistory: false
    });
    waSocket = socket;
    socket.ev.on("creds.update", saveCreds);
    socket.ev.on("connection.update", async (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        try {
          waQr = await QRCode.toDataURL(qr, { width: 280, margin: 2 });
          waStatus = "qr";
        } catch (error) {
          waError = "QR kodu oluşturulamadı.";
          console.error("WhatsApp QR error:", error);
        }
      }
      if (connection === "open") {
        waQr = null;
        waStatus = "connected";
        waError = null;
        console.log("WhatsApp Web connected");
      }
      if (connection === "close") {
        const disconnectError = lastDisconnect?.error;
        const code = disconnectError?.output?.statusCode ?? disconnectError?.statusCode ?? "bilinmiyor";
        const reason = disconnectError?.message || "WhatsApp bağlantıyı kapattı; ayrıntı alınamadı.";
        waSocket = null;
        waQr = null;
        waStatus = code === DisconnectReason.loggedOut ? "logged_out" : "disconnected";
        waError = `WhatsApp bağlantısı kapandı. Kod: ${code}. Ayrıntı: ${reason}`;
        console.error("WhatsApp connection closed:", {
          code,
          reason,
          stack: disconnectError?.stack
        });
        if (code !== DisconnectReason.loggedOut) {
          setTimeout(() => startWhatsApp().catch((error) => {
            waStatus = "error";
            waError = `WhatsApp yeniden başlatılamadı: ${error?.message || String(error)}`;
            console.error("WhatsApp reconnect error:", error?.stack || error);
          }), 5000);
        }
      }
    });
  } catch (error) {
    waSocket = null;
    waStatus = "error";
    waError = `WhatsApp başlatma hatası: ${error?.message || String(error)}`;
    console.error("WhatsApp start error:", error?.stack || error);
  } finally {
    waStarting = false;
  }
}

// Respond immediately; socket initialization and QR generation continue in the background.
app.post("/api/whatsapp/connect", requirePanelPassword, (_req, res) => {
  if (!waStarting && !waSocket) {
    startWhatsApp().catch((error) => {
      waStatus = "error";
      waError = `WhatsApp başlatma hatası: ${error?.message || String(error)}`;
      console.error("WhatsApp start error:", error?.stack || error);
    });
  }
  return res.json({ status: waStatus });
});

app.get("/api/whatsapp/status", requirePanelPassword, (_req, res) => {
  res.json({ status: waStatus, qr: waQr, error: waError });
});

app.post("/api/whatsapp/logout", requirePanelPassword, async (_req, res) => {
  try {
    if (waSocket) {
      await waSocket.logout();
      waSocket = null;
    }
  } catch (error) {
    console.error("WhatsApp logout error:", error);
  }
  waQr = null;
  waStatus = "disconnected";
  await fs.rm(AUTH_DIR, { recursive: true, force: true }).catch(() => {});
  res.json({ status: waStatus });
});

fs.access(path.join(AUTH_DIR, "creds.json"))
  .then(() => startWhatsApp())
  .catch(() => {});

const normalizeKey = (value) =>
  String(value ?? "")
    .trim()
    .toLocaleLowerCase("tr")
    .replace(/ı/g, "i")
    .normalize("NFD")
    .replace(/[\\u0300-\\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");

const aliases = {
  name: ["ad", "isim", "name", "adisoyadi", "adsoyad", "isimsoyisim", "fullname"],
  phone: ["telefon", "phone", "tel", "numara", "telefonnumarasi", "telefonno", "gsm", "ceptel", "ceptelefonu", "whatsapp"],
  consent: ["izin", "onay", "consent", "izinli", "onaydurumu", "kvkkonayi", "ilet iz izni".replace(/ /g, "")]
};

app.post("/api/import", upload.single("file"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: "Dosya seçilmedi." });
  }

  try {
    const fileBuffer = await fs.readFile(req.file.path);
    const workbook = XLSX.read(fileBuffer, {
      type: "buffer",
      cellText: true,
      cellDates: false
    });

    const nonEmptySheet = workbook.SheetNames
      .map((name) => ({ name, sheet: workbook.Sheets[name] }))
      .find(({ sheet }) => sheet && XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" }).some((row) => row.some((cell) => String(cell).trim() !== "")));

    if (!nonEmptySheet) {
      return res.status(400).json({ error: "Excel dosyasında okunabilir bir sayfa veya veri bulunamadı." });
    }

    const rows = XLSX.utils.sheet_to_json(nonEmptySheet.sheet, {
      defval: "",
      raw: false
    });

    if (!rows.length) {
      return res.status(400).json({ error: "Excel sayfasında başlık satırının altında kişi kaydı bulunamadı." });
    }

    const headers = Object.keys(rows[0]);
    const findHeader = (kind) =>
      headers.find((header) => aliases[kind].includes(normalizeKey(header)));

    const nameHeader = findHeader("name");
    const phoneHeader = findHeader("phone");
    const consentHeader = findHeader("consent");

    if (!phoneHeader) {
      return res.status(400).json({
        error: "Telefon sütunu bulunamadı. Sütun adı Telefon, Telefon No, Cep Telefonu veya GSM olabilir."
      });
    }

    if (!consentHeader) {
      return res.status(400).json({
        error: "İzin sütunu bulunamadı. İzin veya Onay sütunu ekleyip izinli kişileri 'evet' olarak işaretle."
      });
    }

    const contacts = rows
      .map((row) => ({
        name: String(nameHeader ? row[nameHeader] : "").trim(),
        phone: String(row[phoneHeader] ?? "").trim(),
        consent: /^(1|evet|yes|true|onayli)$/i.test(String(row[consentHeader] ?? "").trim())
      }))
      .filter((contact) => contact.phone);

    if (!contacts.length) {
      return res.status(400).json({
        error: "Telefon sütunu bulundu ancak içinde telefon numarası olan kayıt yok."
      });
    }

    return res.json({
      contacts,
      count: contacts.length,
      sheet: nonEmptySheet.name
    });
  } catch (error) {
    console.error("Excel import error:", error?.stack || error);
    return res.status(400).json({
      error: "Excel dosyası okunamadı. Dosyanın bozulmadığını ve şifre korumalı olmadığını kontrol et."
    });
  } finally {
    await fs.unlink(req.file.path).catch(() => {});
  }
});

app.use((error, _req, res, _next) => {
  console.error("Upload error:", error?.stack || error);
  if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ error: "Dosya boyutu 8 MB sınırını aşıyor." });
  }
  return res.status(400).json({ error: "Dosya yüklenemedi. Lütfen .xlsx, .xls veya .csv formatında tekrar dene." });
});

const port = process.env.PORT || 3000;
app.listen(port, "0.0.0.0", () => console.log("WhatsApp panel listening on", port));
