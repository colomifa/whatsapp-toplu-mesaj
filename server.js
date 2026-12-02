import express from "express";
import multer from "multer";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = express();
const upload = multer({ dest: "/tmp/wa-uploads", limits: { fileSize: 8 * 1024 * 1024 } });
const __dirname = path.dirname(fileURLToPath(import.meta.url));
app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_req, res) => res.json({ ok: true }));
app.post("/api/import", upload.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Dosya seçilmedi." });
  try {
    const fs = await import("node:fs/promises");
    const content = await fs.readFile(req.file.path, "utf8");
    const rows = content.split(/\r?\n/).filter(Boolean);
    const contacts = rows.slice(1).map((line) => {
      const cols = line.split(/[;,\t]/);
      return { name: (cols[0] || "").trim(), phone: (cols[1] || cols[0] || "").trim(), consent: /^(1|evet|yes|true)$/i.test((cols[2] || "").trim()) };
    });
    await fs.unlink(req.file.path);
    res.json({ contacts });
  } catch {
    res.status(400).json({ error: "Dosya okunamadı. CSV formatını kullanın: Ad,Telefon,İzin" });
  }
});
const port = process.env.PORT || 3000;
app.listen(port, "0.0.0.0", () => console.log("WhatsApp panel listening on", port));
