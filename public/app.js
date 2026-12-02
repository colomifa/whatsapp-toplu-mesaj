const contacts = [];
const sent = new Set();
const $ = (selector) => document.querySelector(selector);

const norm = (value) => {
  let number = String(value || "").replace(/\D/g, "");
  if (number.startsWith("00")) number = number.slice(2);
  if (number.startsWith("0") && number.length === 11) number = "90" + number.slice(1);
  if (number.length === 10) number = "90" + number;
  return number.length >= 11 && number.length <= 15 ? number : null;
};

function esc(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function paint() {
  const query = $("#filter").value.toLocaleLowerCase("tr");
  const list = contacts.filter((contact) =>
    (contact.name + " " + contact.phone).toLocaleLowerCase("tr").includes(query)
  );
  $("#rows").innerHTML = list.length ? list.map((contact) => {
    const eligible = contact.consent && contact.valid;
    const state = sent.has(contact.id) ? "Gönderildi" : eligible ? "Bekliyor" : "Uygun değil";
    return `<tr>
      <td>${esc(contact.name || "—")}</td>
      <td>${esc(contact.phone)}</td>
      <td><span class="pill ${contact.consent ? "" : "no"}">${contact.consent ? "İzinli" : "İzin yok"}</span></td>
      <td>${state}</td>
      <td>
        <button type="button" data-action="open" data-id="${esc(contact.id)}" ${eligible ? "" : "disabled"}>Sohbeti aç</button>
        ${eligible ? `<button type="button" class="secondary" data-action="sent" data-id="${esc(contact.id)}">Gönderildi işaretle</button>` : ""}
      </td>
    </tr>`;
  }).join("") : '<tr><td colspan="5" class="empty">Kayıt bulunamadı.</td></tr>';

  $("#total").textContent = contacts.length;
  $("#eligible").textContent = contacts.filter((c) => c.consent && c.valid).length;
  $("#sent").textContent = sent.size;
  $("#pending").textContent = contacts.filter((c) => c.consent && c.valid && !sent.has(c.id)).length;
}

$("#rows").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const contact = contacts.find((item) => item.id === button.dataset.id);
  if (!contact) return;
  if (button.dataset.action === "open") {
    const message = $("#message").value.trim();
    if (!contact.valid || !contact.consent) return;
    if (!message) return alert("Önce mesaj yaz.");
    window.open("https://wa.me/" + contact.phone + "?text=" + encodeURIComponent(message), "_blank", "noopener");
  }
  if (button.dataset.action === "sent" && confirm("Bu kişiye WhatsApp içinde mesajı gönderdiğini onaylıyor musun?")) {
    sent.add(contact.id);
    paint();
  }
});

$("#import").addEventListener("click", async () => {
  const file = $("#file").files[0];
  if (!file) return alert("Önce Excel veya CSV dosyası seç.");
  const form = new FormData();
  form.append("file", file);
  $("#importStatus").textContent = "Dosya okunuyor…";
  try {
    const response = await fetch("/api/import", { method: "POST", body: form });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Dosya yüklenemedi.");
    const seen = new Set(contacts.map((c) => norm(c.phone) || c.phone));
    let added = 0;
    let duplicates = 0;
    for (const row of result.contacts) {
      const phone = norm(row.phone);
      const key = phone || row.phone;
      if (!key || seen.has(key)) { duplicates++; continue; }
      seen.add(key);
      contacts.push({
        id: crypto.randomUUID(),
        name: row.name,
        phone: phone || row.phone,
        valid: !!phone,
        consent: !!row.consent
      });
      added++;
    }
    paint();
    $("#importStatus").textContent = added + " kişi eklendi · " + duplicates + " tekrar/boş numara atlandı · Sayfa: " + result.sheet;
  } catch (error) {
    $("#importStatus").textContent = error.message;
    alert(error.message);
  }
});

$("#filter").addEventListener("input", paint);
$("#preview").addEventListener("click", () => {
  $("#previewText").textContent = $("#message").value.trim() || "Henüz mesaj yazılmadı.";
});

let waPanelPassword = "";
let waPollTimer = null;
let waPollStartedAt = 0;
const waAuthHeaders = () => ({ Authorization: "Bearer " + waPanelPassword });

async function waFetch(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function setWaStatus(status, message) {
  const labels = {
    disconnected: "Bağlı değil",
    connecting: "Bağlanıyor…",
    qr: "QR bekleniyor",
    connected: "Bağlandı",
    logged_out: "Oturum kapandı",
    error: "Bağlantı hatası"
  };
  $("#waStatus").textContent = labels[status] || status;
  $("#waStatus").className = "pill " + (status === "connected" ? "" : "no");
  if (message) $("#waMessage").textContent = message;
  $("#waLogout").hidden = status !== "connected";
}

async function refreshWhatsAppStatus() {
  let response;
  try {
    response = await waFetch("/api/whatsapp/status", { headers: waAuthHeaders() }, 8000);
  } catch (error) {
    throw new Error(error.name === "AbortError"
      ? "Sunucudan durum yanıtı 8 saniyede gelmedi."
      : "Sunucuya ulaşılamadı: " + error.message);
  }

  let data;
  try { data = await response.json(); }
  catch { throw new Error("Sunucudan geçerli yanıt alınamadı (HTTP " + response.status + ")."); }
  if (!response.ok) throw new Error(data.error || "WhatsApp durumu alınamadı (HTTP " + response.status + ").");

  let message = data.error || "";
  if (!message && data.status === "connecting") message = "WhatsApp oturumu hazırlanıyor; QR kod bekleniyor…";
  if (!message && data.status === "qr") message = "Telefonunda WhatsApp → Bağlı Cihazlar → Cihaz Bağla yolunu izle.";
  if (!message && data.status === "connected") message = "WhatsApp hesabı bağlandı.";
  if (!message && data.status === "disconnected") message = "WhatsApp bağlantısı kurulamadı. Tekrar deneyebilirsin.";
  setWaStatus(data.status, message);

  if (data.qr) {
    $("#waQr").src = data.qr;
    $("#waQrWrap").hidden = false;
  } else {
    $("#waQrWrap").hidden = true;
  }

  if (["connected", "logged_out", "error"].includes(data.status)) {
    if (waPollTimer) clearInterval(waPollTimer);
    waPollTimer = null;
  } else if (data.status === "connecting" && Date.now() - waPollStartedAt > 45000) {
    if (waPollTimer) clearInterval(waPollTimer);
    waPollTimer = null;
    $("#waMessage").textContent = "45 saniyedir QR/bağlantı yanıtı gelmedi. Sunucu tarafında WhatsApp bağlantısı takılmış olabilir.";
  }
}

$("#waConnect").addEventListener("click", async () => {
  waPanelPassword = $("#waPassword").value.trim();
  if (!waPanelPassword) {
    $("#waMessage").textContent = "Panel parolasını gir.";
    return;
  }

  const button = $("#waConnect");
  button.disabled = true;
  if (waPollTimer) clearInterval(waPollTimer);
  waPollTimer = null;
  waPollStartedAt = Date.now();
  setWaStatus("connecting", "Sunucuya bağlantı isteği gönderiliyor…");

  try {
    const response = await waFetch("/api/whatsapp/connect", {
      method: "POST",
      headers: waAuthHeaders()
    }, 10000);

    let data;
    try { data = await response.json(); }
    catch { throw new Error("Bağlantı isteğinden geçerli yanıt alınamadı (HTTP " + response.status + ")."); }
    if (!response.ok) throw new Error(data.error || "Bağlantı başlatılamadı (HTTP " + response.status + ").");

    setWaStatus(data.status, "İstek sunucuya ulaştı. WhatsApp oturumu hazırlanıyor…");
    await refreshWhatsAppStatus();
    if (!waPollTimer) {
      waPollTimer = setInterval(() => {
        refreshWhatsAppStatus().catch((error) => { $("#waMessage").textContent = error.message; });
      }, 2000);
    }
  } catch (error) {
    setWaStatus("error", error.name === "AbortError"
      ? "Bağlantı isteği 10 saniyede yanıtlanmadı."
      : error.message);
  } finally {
    button.disabled = false;
  }
});

$("#waLogout").addEventListener("click", async () => {
  if (!confirm("WhatsApp bağlantısını kesmek ve kayıtlı oturumu silmek istiyor musun?")) return;
  try {
    const response = await waFetch("/api/whatsapp/logout", {
      method: "POST",
      headers: waAuthHeaders()
    }, 10000);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Bağlantı kesilemedi.");
    if (waPollTimer) clearInterval(waPollTimer);
    waPollTimer = null;
    $("#waQrWrap").hidden = true;
    setWaStatus(data.status, "WhatsApp oturumu kapatıldı.");
  } catch (error) {
    $("#waMessage").textContent = error.message;
  }
});

paint();
