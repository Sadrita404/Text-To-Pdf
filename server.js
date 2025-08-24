import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import fs from "fs";
import path from "path";
import fetch from "node-fetch";
import nodemailer from "nodemailer";
import PDFDocument from "pdfkit";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

// Ensure uploads folder exists
const UPLOAD_DIR = path.join(process.cwd(), "uploads");
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

app.use(cors({ origin: true }));
app.use(express.json({ limit: "1mb" }));

// --- helpers ---
const isValidEmail = (email) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).toLowerCase());

const isValidHttpUrl = (str) => {
  try {
    const u = new URL(str);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
};

async function fetchTextFromUrl(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000); // 20s timeout
  const res = await fetch(url, { signal: controller.signal });
  clearTimeout(timer);

  if (!res.ok) throw new Error(`Fetch failed (${res.status})`);
  // Basic size guard (if server provides it)
  const len = Number(res.headers.get("content-length") || 0);
  if (len && len > 1_000_000) throw new Error("TXT file too large (>1MB).");

  const text = await res.text();
  if (!text || !text.trim()) throw new Error("Empty text from URL.");
  return text;
}

async function createPdfFromText(text) {
  const pdfPath = path.join(UPLOAD_DIR, `txt2pdf-${Date.now()}.pdf`);
  const doc = new PDFDocument({ margin: 50 });
  const stream = fs.createWriteStream(pdfPath);
  doc.pipe(stream);

  // Simple readable layout
  doc.fontSize(14).text(text, { align: "left" });
  doc.end();

  await new Promise((resolve, reject) => {
    stream.on("finish", resolve);
    stream.on("error", reject);
  });

  return pdfPath;
}

function makeTransporter() {
  // Use generic SMTP via env (works for Gmail App Password, SendGrid, Resend, etc.)
  // For Gmail, set: SMTP_HOST=smtp.gmail.com, SMTP_PORT=465, SMTP_SECURE=true
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 465),
    secure: String(process.env.SMTP_SECURE || "true") === "true",
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });
}

// --- API: /api/convert ---
// Accepts { email, url?, text? }  -> prefers `text` if provided, otherwise fetches from `url`.
app.post("/api/convert", async (req, res) => {
  const { email, url, text } = req.body || {};

  try {
    if (!email || !isValidEmail(email)) {
      return res.status(400).json({ ok: false, message: "Provide a valid email." });
    }
    if ((!text || !text.trim()) && (!url || !isValidHttpUrl(url))) {
      return res.status(400).json({
        ok: false,
        message: "Provide either non-empty text or a valid TXT URL."
      });
    }

    const sourceText = (text && text.trim()) || (await fetchTextFromUrl(url));

    const pdfPath = await createPdfFromText(sourceText);

    const transporter = makeTransporter();

    await transporter.sendMail({
      from: process.env.MAIL_FROM || process.env.SMTP_USER,
      to: email,
      subject: "Your TXT → PDF file",
      text: "Attached is your converted PDF.",
      attachments: [{ filename: "converted.pdf", path: pdfPath }]
    });

    // Clean up temp file
    fs.promises.unlink(pdfPath).catch(() => {});

    return res.json({ ok: true, message: `PDF sent to ${email}.` });
  } catch (err) {
    console.error(err);
    return res.status(500).json({
      ok: false,
      message: err?.message || "Something went wrong."
    });
  }
});

app.listen(PORT, () => {
  console.log(`✅ Backend running at http://localhost:${PORT}`);
});
