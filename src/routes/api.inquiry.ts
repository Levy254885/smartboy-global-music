import { createFileRoute } from "@tanstack/react-router";
import type {} from "@tanstack/react-start";

// Receives the website inquiry form and emails it via Resend (https://resend.com).
// Secrets live in environment variables (Vercel → Settings → Environment Variables):
//   RESEND_API_KEY  (required)  – your Resend API key
//   INQUIRY_TO      (optional)  – defaults to info@smartboymanagement.co.ke
//   INQUIRY_FROM    (optional)  – e.g. "Smartboy Management <noreply@smartboymanagement.co.ke>"
//                                 (must use a domain verified in Resend)

const DEFAULT_TO = "info@smartboymanagement.co.ke";
const DEFAULT_FROM = "Smartboy Management <noreply@smartboymanagement.co.ke>";

const INQUIRY_TYPES = [
  "Artist Signing",
  "Demo Submission",
  "Brand Partnership",
  "Event Booking",
  "Press & Media",
  "General Inquiry",
];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^[+()\d\s.-]{7,20}$/;

// Best-effort rate limit (per server instance): 5 submissions / 10 min / IP
const hits = new Map<string, number[]>();
function rateLimited(ip: string) {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 10 * 60 * 1000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > 5;
}

const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

export const Route = createFileRoute("/api/inquiry")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let data: Record<string, unknown>;
        try {
          data = (await request.json()) as Record<string, unknown>;
        } catch {
          return json({ ok: false, error: "Invalid request." }, 400);
        }

        const str = (k: string, max: number) => String(data[k] ?? "").trim().slice(0, max);
        const name = str("name", 120);
        const email = str("email", 160);
        const phone = str("phone", 30);
        const inquiryType = str("inquiry_type", 60);
        const message = str("message", 5000);

        // Honeypot: bots fill it. Pretend success, send nothing.
        if (str("_honey", 100)) return json({ ok: true });

        if (!name || !EMAIL_RE.test(email) || !message || !INQUIRY_TYPES.includes(inquiryType)) {
          return json({ ok: false, error: "Please complete all required fields." }, 400);
        }
        if (phone && !PHONE_RE.test(phone)) {
          return json({ ok: false, error: "Please enter a valid phone number." }, 400);
        }

        const ip = (request.headers.get("x-forwarded-for") ?? "unknown").split(",")[0].trim();
        if (rateLimited(ip)) {
          return json({ ok: false, error: "Too many messages. Please try again later." }, 429);
        }

        const apiKey = process.env.RESEND_API_KEY;
        if (!apiKey) {
          console.error("RESEND_API_KEY is not set");
          return json({ ok: false, error: "Email service is not configured." }, 500);
        }

        const rows: [string, string][] = [
          ["Name", name],
          ["Email", email],
          ["Phone", phone || "—"],
          ["Inquiry type", inquiryType],
        ];
        const html = `<div style="font-family:Arial,sans-serif;max-width:600px">
  <h2 style="margin:0 0 16px">New ${esc(inquiryType)} inquiry</h2>
  <table style="border-collapse:collapse;width:100%">
    ${rows
      .map(
        ([k, v]) =>
          `<tr><td style="padding:8px;border:1px solid #ddd;background:#f6f6f6;width:140px"><b>${k}</b></td><td style="padding:8px;border:1px solid #ddd">${esc(v)}</td></tr>`,
      )
      .join("")}
    <tr><td style="padding:8px;border:1px solid #ddd;background:#f6f6f6;vertical-align:top"><b>Message</b></td><td style="padding:8px;border:1px solid #ddd;white-space:pre-wrap">${esc(message)}</td></tr>
  </table>
  <p style="color:#888;font-size:12px;margin-top:16px">Sent from the Smartboy Global Music website. Reply to this email to answer ${esc(name)} directly.</p>
</div>`;
        const text = `${rows.map(([k, v]) => `${k}: ${v}`).join("\n")}\n\nMessage:\n${message}`;

        try {
          const res = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              from: process.env.INQUIRY_FROM || DEFAULT_FROM,
              to: [process.env.INQUIRY_TO || DEFAULT_TO],
              reply_to: email,
              subject: `New ${inquiryType} inquiry – Smartboy Global Music`,
              html,
              text,
            }),
          });
          if (!res.ok) {
            console.error("Resend error", res.status, await res.text());
            return json({ ok: false, error: "Could not send your message." }, 502);
          }
          return json({ ok: true });
        } catch (err) {
          console.error("Resend request failed", err);
          return json({ ok: false, error: "Could not send your message." }, 502);
        }
      },
    },
  },
});
