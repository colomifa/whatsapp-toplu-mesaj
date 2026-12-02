import express from "express";
import multer from "multer";
import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import * as XLSX from "xlsx";
const app = express();
const upload = multer({
  dest: "/tmp/wa-uploads",
  limits: { fileSize: 8 * 1024 * 1024 }
});
const __dirname = path.dirname(fileURLToPath(import.meta.url));

app.use(express.json({ limit: "10mb" }));
app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_req, res) => res.json({ ok: true }));

const TEMPLATE_FILE = process.env.MESSAGE_TEMPLATES_FILE || "/data/message-templates.json";
const CONTACTS_FILE = process.env.CONTACTS_FILE || "/data/contacts.json";

async function readContactState() {
  try {
    const parsed = JSON.parse(await fs.readFile(CONTACTS_FILE, "utf8"));
    return {
      contacts: Array.isArray(parsed.contacts) ? parsed.contacts : [],
      sent: Array.isArray(parsed.sent) ? parsed.sent : []
    };
  } catch (error) {
    if (error.code === "ENOENT") return { contacts: [], sent: [] };
    throw error;
  }
}

async function writeContactState(state) {
  await fs.mkdir(path.dirname(CONTACTS_FILE), { recursive: true });
  const temporaryFile = CONTACTS_FILE + ".tmp";
  await fs.writeFile(temporaryFile, JSON.stringify(state, null, 2), "utf8");
  await fs.rename(temporaryFile, CONTACTS_FILE);
}

app.get("/api/contacts", async (_req, res) => {
  try {
    res.json(await readContactState());
  } catch (error) {
    console.error("Contact list read error:", error);
    res.status(500).json({ error: "Kişi listesi okunamadı." });
  }
});

app.put("/api/contacts", async (req, res) => {
  try {
    const contacts = Array.isArray(req.body?.contacts) ? req.body.contacts : [];
    const sent = Array.isArray(req.body?.sent) ? req.body.sent : [];
    if (contacts.length > 50000) {
      return res.status(413).json({ error: "Tek listede en fazla 50.000 kişi saklanabilir." });
    }
    const safeContacts = contacts
      .filter((item) => item && typeof item.id === "string" && typeof item.phone === "string")
      .map((item) => ({
        id: item.id,
        name: String(item.name || "").slice(0, 200),
        phone: item.phone.slice(0, 30),
        valid: Boolean(item.valid),
        consent: Boolean(item.consent)
      }));
    const safeSent = sent.filter((id) => typeof id === "string");
    const state = { contacts: safeContacts, sent: safeSent, updatedAt: new Date().toISOString() };
    await writeContactState(state);
    res.json({ ok: true, count: safeContacts.length });
  } catch (error) {
    console.error("Contact list save error:", error);
    res.status(500).json({ error: "Kişi listesi kaydedilemedi." });
  }
});

async function readTemplates() {
  try {
    const parsed = JSON.parse(await fs.readFile(TEMPLATE_FILE, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

app.get("/api/templates", async (_req, res) => {
  try {
    res.json({ templates: await readTemplates() });
  } catch (error) {
    console.error("Template read error:", error);
    res.status(500).json({ error: "Şablonlar okunamadı." });
  }
});

app.post("/api/templates", async (req, res) => {
  try {
    const name = String(req.body?.name || "").trim();
    const content = String(req.body?.content || "").trim();
    const id = String(req.body?.id || "").trim();
    if (!name || !content) {
      return res.status(400).json({ error: "Şablon adı ve mesaj metni zorunludur." });
    }
    const templates = await readTemplates();
    const existingIndex = id ? templates.findIndex((item) => item.id === id) : -1;
    const template = {
      id: existingIndex >= 0 ? id : randomUUID(),
      name: name.slice(0, 80),
      content: content.slice(0, 10000),
      updatedAt: new Date().toISOString()
    };
    if (existingIndex >= 0) templates[existingIndex] = template;
    else templates.push(template);
    await fs.mkdir(path.dirname(TEMPLATE_FILE), { recursive: true });
    await fs.writeFile(TEMPLATE_FILE, JSON.stringify(templates, null, 2), "utf8");
    res.json({ template, templates });
  } catch (error) {
    console.error("Template save error:", error);
    res.status(500).json({ error: "Şablon kaydedilemedi." });
  }
});

app.delete("/api/templates/:id", async (req, res) => {
  try {
    const templates = await readTemplates();
    const remaining = templates.filter((item) => item.id !== req.params.id);
    if (remaining.length === templates.length) {
      return res.status(404).json({ error: "Şablon bulunamadı." });
    }
    await fs.writeFile(TEMPLATE_FILE, JSON.stringify(remaining, null, 2), "utf8");
    res.json({ templates: remaining });
  } catch (error) {
    console.error("Template delete error:", error);
    res.status(500).json({ error: "Şablon silinemedi." });
  }
});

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
      .find(({ sheet }) => sheet && XLSX.utils.sheet_to_json(sheet, {
        header: 1,
        defval: ""
      }).some((row) => row.some((cell) => String(cell).trim() !== "")));

    if (!nonEmptySheet) {
      return res.status(400).json({ error: "Excel dosyasında okunabilir bir sayfa veya veri bulunamadı." });
    }

    // Fixed column mapping: A = name, B = phone, C = consent.
    // Column headers are ignored. If the first row does not look like a phone record,
    // treat it as a header row and skip it.
    const allRows = XLSX.utils.sheet_to_json(nonEmptySheet.sheet, {
      header: 1,
      defval: "",
      raw: false
    });

    const firstRowPhoneDigits = String(allRows[0]?.[1] ?? "").replace(/\\D/g, "");
    const firstRowIsData = firstRowPhoneDigits.length >= 7;
    const dataRows = allRows.slice(firstRowIsData ? 0 : 1);

    const contacts = dataRows
      .map((row) => {
        const consentValue = String(row[2] ?? "").trim().toLocaleLowerCase("tr");
        return {
          name: String(row[0] ?? "").trim(),
          phone: String(row[1] ?? "").trim(),
          consent: /^(1|evet|yes|true|onayli|izinli|var)$/i.test(consentValue)
        };
      })
      .filter((contact) => contact.phone);

    if (!contacts.length) {
      return res.status(400).json({
        error: "B sütununda telefon numarası bulunamadı. A: İsim Soyisim, B: Telefon, C: İzin olacak şekilde kontrol et."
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
