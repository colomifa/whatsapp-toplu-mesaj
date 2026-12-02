const contacts = [];
const sent = new Set();
let templates = [];
const TEMPLATE_CACHE_KEY = "wa-panel-templates-v1";
const CONTACTS_CACHE_KEY = "wa-panel-contacts-v1";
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

async function saveContactState() {
  const state = { contacts, sent: Array.from(sent) };
  try { localStorage.setItem(CONTACTS_CACHE_KEY, JSON.stringify(state)); } catch {}
  try {
    const response = await fetch("/api/contacts", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(state) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Kişi listesi sunucuya kaydedilemedi.");
    $("#importStatus").textContent = "Kişi listesi sunucuya kaydedildi; diğer tarayıcılarda da görünecek.";
    return true;
  } catch (error) {
    console.error("Contact sync error:", error);
    $("#importStatus").textContent = "Sunucuya kaydedilemedi. İnternet bağlantısını kontrol edip tekrar dene.";
    return false;
  }
}

async function loadContactState() {
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(CONTACTS_CACHE_KEY) || "null"); } catch {}
  try {
    const response = await fetch("/api/contacts");
    const serverState = await response.json();
    if (!response.ok) throw new Error(serverState.error || "Kişi listesi alınamadı.");
    const migrateCache = !serverState.updatedAt && Array.isArray(cached?.contacts) && cached.contacts.length > 0;
    const state = migrateCache ? cached : serverState;
    contacts.splice(0, contacts.length, ...(Array.isArray(state.contacts) ? state.contacts : []));
    sent.clear();
    if (Array.isArray(state.sent)) state.sent.forEach((id) => sent.add(id));
    try { localStorage.setItem(CONTACTS_CACHE_KEY, JSON.stringify({ contacts, sent: Array.from(sent) })); } catch {}
    if (migrateCache) await saveContactState();
    paint();
  } catch (error) {
    console.error("Contact load error:", error);
    if (Array.isArray(cached?.contacts)) {
      contacts.splice(0, contacts.length, ...cached.contacts);
      sent.clear();
      if (Array.isArray(cached.sent)) cached.sent.forEach((id) => sent.add(id));
      paint();
    }
    $("#importStatus").textContent = "Sunucu listesine ulaşılamadı; bu tarayıcıdaki kayıtlı kopya gösteriliyor.";
  }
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

$("#rows").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const contact = contacts.find((item) => item.id === button.dataset.id);
  if (!contact) return;
  if (button.dataset.action === "open") {
    const message = renderMessage($("#message").value, contact.name);
    if (!contact.valid || !contact.consent) return;
    if (!message.trim()) return alert("Önce mesaj yaz.");
    window.open("https://wa.me/" + contact.phone + "?text=" + encodeURIComponent(message), "_blank", "noopener");
    sent.add(contact.id);
    await saveContactState();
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
    await saveContactState();
    paint();
    $("#importStatus").textContent = added + " kişi eklendi · " + duplicates + " tekrar/boş numara atlandı · Sayfa: " + result.sheet;
  } catch (error) {
    $("#importStatus").textContent = error.message;
    alert(error.message);
  }
});

$("#filter").addEventListener("input", paint);

$("#clearFile").addEventListener("click", () => {
  $("#file").value = "";
  $("#importStatus").textContent = "Dosya seçimi temizlendi.";
});

$("#clearContacts").addEventListener("click", () => {
  if (!contacts.length) return alert("Silinecek kişi listesi yok.");
  if (!confirm(contacts.length + " kişiyi ve gönderim durumlarını listeden silmek istiyor musun?")) return;
  contacts.splice(0, contacts.length);
  sent.clear();
  saveContactState();
  $("#filter").value = "";
  paint();
  $("#importStatus").textContent = "Kişi listesi temizlendi.";
});

const femaleNames = new Set(`
ayse fatma emine hatice zeynep elif merve esra busra büşra seda selin selma sibel serap sevgi sevil sevda ebru ece eylül yağmur yagmur derya dilek gül gul gülşah gulsah özlem ozlem pınar pinar tuğba tugba tuba melis melike melek nur nisa nisanur sümeyye sumeyye rabia rümeysa rumeysa kübra kubra hilal hande hazal aslı asli aslıhan aslihan ceren cansu cansel damla dilara feride feyza gamze gizem gönül gonul hümeyra humeyra ilayda irem jale leyla lale mine naz nazlı nazli neşe nese nuray nurcan öykü oyku pelin rüya ruya şule sule şirin sirin tuğçe tugce yasemin
`.trim().split(/\s+/));

const maleNames = new Set(`
ahmet mehmet mustafa ali veli hasan hüseyin huseyin ibrahim ismail osman murat burak cem cenk berk berke kaan kağan kagan emre onur umut serkan hakan tolga oğuz oguz oğuzhan oguzhan yusuf yunus furkan kerem mert alp arda barış baris batuhan berkay doğan dogan erdem erhan fatih fehmi fikret ilker koray levent mahmut metin orhan ömer omer rıza riza salih samet selçuk selcuk sinan tuna uğur ugur volkan yavuz zafer
`.trim().split(/\s+/));

function normalizeTurkishName(value) {
  return String(value || "").trim().toLocaleLowerCase("tr")
    .replace(/ı/g, "i").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function addressedName(fullName) {
  const firstName = String(fullName || "").trim().split(/\s+/)[0] || "";
  const normalized = normalizeTurkishName(firstName);
  if (femaleNames.has(normalized)) return firstName + " Hanım";
  if (maleNames.has(normalized)) return firstName + " Bey";
  return firstName || "Merhaba";
}

function renderMessage(content, name) {
  const greeting = addressedName(name);
  return String(content || "").replace(/\{\{\s*isim\s*\}\}\s*[,;:—-]?\s*/gi, greeting + " ");
}

function normalizeTemplateContent(content) {
  const body = String(content || "").trim()
    .replace(/^\{\{\s*isim\s*\}\}\s*[,;:—-]?\s*/i, "")
    .replace(/\{\{\s*isim\s*\}\}/gi, "")
    .trim();
  return body ? "{{isim}} " + body : "{{isim}}";
}

function setTemplateStatus(message, isError = false) {
  $("#templateStatus").textContent = message;
  $("#templateStatus").style.color = isError ? "#a33" : "";
}

function paintTemplates(selectedId = $("#templateSelect").value) {
  $("#templateSelect").innerHTML = '<option value="">Yeni mesaj şablonu</option>' +
    templates.map((template) => '<option value="' + esc(template.id) + '">' + esc(template.name) + '</option>').join("");
  $("#templateSelect").value = templates.some((item) => item.id === selectedId) ? selectedId : "";
  $("#deleteTemplate").disabled = !$("#templateSelect").value;
}

function cacheTemplates() {
  try { localStorage.setItem(TEMPLATE_CACHE_KEY, JSON.stringify(templates)); } catch {}
}

async function loadTemplates() {
  let cached = [];
  try { cached = JSON.parse(localStorage.getItem(TEMPLATE_CACHE_KEY) || "[]"); } catch {}
  try {
    const response = await fetch("/api/templates");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Şablonlar yüklenemedi.");
    const serverTemplates = Array.isArray(data.templates) ? data.templates : [];
    templates = serverTemplates.length ? serverTemplates : (Array.isArray(cached) ? cached : []);
    cacheTemplates();
    paintTemplates();
    if (!serverTemplates.length && templates.length) {
      for (const item of templates) {
        await fetch("/api/templates", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(item) });
      }
    }
  } catch (error) {
    templates = Array.isArray(cached) ? cached : [];
    paintTemplates();
    setTemplateStatus(templates.length ? "Sunucuya ulaşılamadı; tarayıcı yedeği yüklendi." : error.message, !templates.length);
  }
}

$("#templateSelect").addEventListener("change", () => {
  const template = templates.find((item) => item.id === $("#templateSelect").value);
  $("#templateName").value = template?.name || "";
  $("#message").value = template ? normalizeTemplateContent(template.content) : "";
  $("#deleteTemplate").disabled = !template;
  setTemplateStatus(template ? "Şablon yüklendi. Kişi adı sohbet açılırken otomatik yerleştirilecek." : "");
  $("#previewText").textContent = "";
});

$("#saveTemplate").addEventListener("click", async () => {
  const name = $("#templateName").value.trim();
  const content = normalizeTemplateContent($("#message").value);
  if (!name) return setTemplateStatus("Şablona bir ad ver.", true);
  if (!content || content === "{{isim}},") return setTemplateStatus("Önce mesaj metnini yaz.", true);
  const button = $("#saveTemplate");
  button.disabled = true;
  try {
    const response = await fetch("/api/templates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: $("#templateSelect").value || undefined, name, content })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Şablon kaydedilemedi.");
    templates = data.templates || templates;
    cacheTemplates();
    $("#message").value = data.template.content;
    paintTemplates(data.template.id);
    setTemplateStatus("Şablon kaydedildi.");
  } catch (error) {
    setTemplateStatus(error.message, true);
  } finally {
    button.disabled = false;
  }
});

$("#deleteTemplate").addEventListener("click", async () => {
  const id = $("#templateSelect").value;
  if (!id || !confirm("Seçili şablonu silmek istiyor musun?")) return;
  try {
    const response = await fetch("/api/templates/" + encodeURIComponent(id), { method: "DELETE" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Şablon silinemedi.");
    templates = data.templates || [];
    cacheTemplates();
    paintTemplates("");
    $("#templateName").value = "";
    $("#message").value = "";
    setTemplateStatus("Şablon silindi.");
  } catch (error) {
    setTemplateStatus(error.message, true);
  }
});

$("#preview").addEventListener("click", () => {
  const exampleName = contacts[0]?.name || "Örnek İsim";
  $("#previewText").textContent = renderMessage($("#message").value, exampleName) || "Henüz mesaj yazılmadı.";
});

loadContactState();
loadTemplates();
paint();
