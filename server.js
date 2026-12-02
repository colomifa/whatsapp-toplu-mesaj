import express from "express";
import multer from "multer";
import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import * as XLSX from "xlsx";

const app = express();
const upload = multer({
  dest: "/tmp/wa-uploads",
  limits: { fileSize: 8 * 1024 * 1024 }
});
const __dirname = path.dirname(fileURLToPath(import.meta.url));

app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_req, res) => res.json({ ok: true }));

const normalizeKey = (value) =>
  String(value ?? "")
    .trim()
    .toLocaleLowerCase("tr")
    .replace(/ı/g, "i")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");

const aliases = {
  name: ["ad", "isim", "name", "adisoyadi", "adsoyad", "isimsoyisim", "fullname"],
  phone: ["telefon", "phone", "tel", "numara", "telefonnumarasi", "telefonno", "gsm", "ceptel", "ceptelefonu", "whatsapp"],
  consent: ["izin", "onay", "consent", "izinli", "onaydurumu", "kvkkonayi", "ilet iz izni", "ilet iz izni".replace(/ /g, "")]
};

app.post("/api/import", upload.single("file"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: "Dosya seçilmedi." });
  }

  try {
    // Read the uploaded file as a buffer instead of relying on readFile's path handling.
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

// Handle upload errors (including the 8 MB file-size limit) with a clear response.
app.use((error, _req, res, _next) => {
  console.error("Upload error:", error?.stack || error);
  if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ error: "Dosya boyutu 8 MB sınırını aşıyor." });
  }
  return res.status(400).json({ error: "Dosya yüklenemedi. Lütfen .xlsx, .xls veya .csv formatında tekrar dene." });
});

const port = process.env.PORT || 3000;
app.listen(port, "0.0.0.0", () => console.log("WhatsApp panel listening on", port));
