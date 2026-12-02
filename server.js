import express from "express";
import multer from "multer";
import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import * as XLSX from "xlsx";

const app = express();
const upload = multer({ dest: "/tmp/wa-uploads", limits: { fileSize: 8 * 1024 * 1024 } });
const __dirname = path.dirname(fileURLToPath(import.meta.url));
app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_req, res) => res.json({ ok: true }));

app.post("/api/import", upload.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Dosya seçilmedi." });
  try {
    const workbook = XLSX.readFile(req.file.path, { cellText: true, cellDates: false });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet, { defval: "", raw: false });
    const normalizeKey = (s) => String(s).trim().toLocaleLowerCase("tr").replace(/[ıİ]/g, "i");
    const find = (row, aliases) => {
      const key = Object.keys(row).find((k) => aliases.includes(normalizeKey(k)));
      return key ? row[key] : "";
    };
    const contacts = rows.map((row) => ({
      name: String(find(row, ["ad", "isim", "name", "adi soyadi", "ad soyad"])).trim(),
      phone: String(find(row, ["telefon", "phone", "tel", "numara", "telefon numarasi", "gsm"])).trim(),
      consent: /^(1|evet|yes|true|onayli)$/i.test(String(find(row, ["izin", "onay", "consent", "izinli", "onay durumu"])).trim())
    })).filter((c) => c.phone);
    res.json({ contacts, count: contacts.length, sheet: workbook.SheetNames[0] });
  } catch (error) {
    res.status(400).json({ error: "Dosya okunamadı. İlk sayfada Ad, Telefon ve İzin sütunlarını kontrol et." });
  } finally {
    await fs.unlink(req.file.path).catch(() => {});
  }
});
const port = process.env.PORT || 3000;
app.listen(port, "0.0.0.0", () => console.log("WhatsApp panel listening on", port));
