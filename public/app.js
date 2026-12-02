const contacts=[];const sent=new Set();const $=s=>document.querySelector(s);
const norm=v=>{let n=String(v||"").replace(/\\D/g,"");if(n.startsWith("00"))n=n.slice(2);if(n.startsWith("0")&&n.length===11)n="90"+n.slice(1);if(n.length===10)n="90"+n;return n.length>=11&&n.length<=15?n:null};
function paint(){const q=$("#filter").value.toLocaleLowerCase("tr");const list=contacts.filter(c=>(c.name+" "+c.phone).toLocaleLowerCase("tr").includes(q));$("#rows").innerHTML=list.length?list.map(c=>{const ok=c.consent&&c.valid;return `<tr><td>${esc(c.name||"—")}</td><td>${esc(c.phone||"")}</td><td><span class="pill ${c.consent?"":"no"}">${c.consent?"İzinli":"İzin yok"}</span></td><td>${sent.has(c.id)?"Gönderildi":ok?"Bekliyor":"Uygun değil"}</td><td><button ${ok?"":"disabled"} onclick="openChat('${c.id}')">Sohbeti aç</button> ${ok?'<button class="secondary" onclick="markSent(\\''+c.id+'\\')">Gönderildi işaretle</button>':""}</td></tr>`}).join(""):'<tr><td colspan="5" class="empty">Kayıt bulunamadı.</td></tr>';$("#total").textContent=contacts.length;$("#eligible").textContent=contacts.filter(c=>c.consent&&c.valid).length;$("#sent").textContent=sent.size;$("#pending").textContent=contacts.filter(c=>c.consent&&c.valid&&!sent.has(c.id)).length}
function esc(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
$("#import").onclick=async()=>{const f=$("#file").files[0];if(!f)return alert("Önce Excel veya CSV dosyası seç.");const data=new FormData();data.append("file",f);$("#importStatus").textContent="Dosya okunuyor…";try{const r=await fetch("/api/import",{method:"POST",body:data});const out=await r.json();if(!r.ok)throw new Error(out.error||"Dosya yüklenemedi.");const seen=new Set(contacts.map(c=>norm(c.phone)||c.phone));let added=0,duplicates=0;for(const row of out.contacts){const phone=norm(row.phone);const key=phone||row.phone;if(!key||seen.has(key)){duplicates++;continue;}seen.add(key);contacts.push({id:crypto.randomUUID(),name:row.name,phone:phone||row.phone,valid:!!phone,consent:!!row.consent});added++;}paint();$("#importStatus").textContent=added+" kişi eklendi · "+duplicates+" tekrar/boş numara atlandı · Sayfa: "+out.sheet;}catch(e){$("#importStatus").textContent=e.message;alert(e.message)}};
$("#filter").oninput=paint;$("#preview").onclick=()=>{$("#previewText").textContent=$("#message").value.trim()||"Henüz mesaj yazılmadı."};
window.openChat=id=>{const c=contacts.find(x=>x.id===id);const msg=$("#message").value.trim();if(!c||!c.valid||!c.consent)return;if(!msg)return alert("Önce mesaj yaz.");window.open("https://wa.me/"+c.phone+"?text="+encodeURIComponent(msg),"_blank","noopener")};
window.markSent=id=>{if(confirm("Bu kişiye WhatsApp içinde mesajı gönderdiğini onaylıyor musun?")){sent.add(id);paint()}};paint();

let waPanelPassword="";
let waPollTimer=null;
let waPollStartedAt=0;
const waAuthHeaders=()=>({"Authorization":"Bearer "+waPanelPassword});
async function waFetch(url,options={},timeoutMs=10000){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{return await fetch(url,{...options,signal:controller.signal});}
  finally{clearTimeout(timer);}
}
function setWaStatus(status,message){
  const labels={disconnected:"Bağlı değil",connecting:"Bağlanıyor…",qr:"QR bekleniyor",connected:"Bağlandı",logged_out:"Oturum kapandı",error:"Bağlantı hatası"};
  const el=$("#waStatus");if(el){el.textContent=labels[status]||status;el.className="pill "+(status==="connected"?"":"no");}
  if(message)$("#waMessage").textContent=message;
  $("#waLogout").hidden=status!=="connected";
}
async function refreshWhatsAppStatus(){
  let response;
  try{response=await waFetch("/api/whatsapp/status",{headers:waAuthHeaders()},8000);}
  catch(e){throw new Error(e.name==="AbortError"?"Sunucudan durum yanıtı 8 saniyede gelmedi. Lütfen tekrar dene.":"Sunucuya ulaşılamadı: "+e.message);}
  let data;try{data=await response.json();}catch{throw new Error("Sunucudan geçerli yanıt alınamadı (HTTP "+response.status+").");}
  if(!response.ok)throw new Error(data.error||"WhatsApp durumu alınamadı (HTTP "+response.status+").");
  const statusMessage=data.error||(data.status==="connecting"?"WhatsApp oturumu hazırlanıyor; QR kod bekleniyor…":data.status==="qr"?"Telefonunda WhatsApp → Bağlı Cihazlar → Cihaz Bağla yolunu izle.":data.status==="connected"?"WhatsApp hesabı bağlandı.":data.status==="disconnected"?"WhatsApp bağlantısı kurulamadı. Tekrar bağlanmayı dene.":"");
  setWaStatus(data.status,statusMessage);
  if(data.qr){$("#waQr").src=data.qr;$("#waQrWrap").hidden=false;}else{$("#waQrWrap").hidden=true;}
  if(data.status==="connected"||data.status==="logged_out"||data.status==="error"){
    if(waPollTimer)clearInterval(waPollTimer);waPollTimer=null;
  }else if(data.status==="connecting"&&Date.now()-waPollStartedAt>45000){
    if(waPollTimer)clearInterval(waPollTimer);waPollTimer=null;
    $("#waMessage").textContent="45 saniyedir QR/bağlantı yanıtı gelmedi. Sunucu tarafında WhatsApp bağlantısı takılmış olabilir. Tekrar denemeden önce sayfayı yenile.";
  }
}
$("#waConnect").onclick=async()=>{
  waPanelPassword=$("#waPassword").value;
  if(!waPanelPassword){$("#waMessage").textContent="Panel parolasını gir.";return;}
  $("#waConnect").disabled=true;
  if(waPollTimer)clearInterval(waPollTimer);waPollTimer=null;
  waPollStartedAt=Date.now();
  setWaStatus("connecting","Sunucuya bağlantı isteği gönderiliyor…");
  try{
    const response=await waFetch("/api/whatsapp/connect",{method:"POST",headers:waAuthHeaders()},10000);
    let data;try{data=await response.json();}catch{throw new Error("Bağlantı isteğinden geçerli yanıt alınamadı (HTTP "+response.status+").");}
    if(!response.ok)throw new Error(data.error||"Bağlantı başlatılamadı (HTTP "+response.status+").");
    setWaStatus(data.status,"İstek sunucuya ulaştı. WhatsApp oturumu hazırlanıyor; QR kod bekleniyor…");
    await refreshWhatsAppStatus();
    if(!waPollTimer)waPollTimer=setInterval(()=>refreshWhatsAppStatus().catch(e=>{$("#waMessage").textContent=e.message;}),2000);
  }catch(error){setWaStatus("error",error.name==="AbortError"?"Bağlantı isteği 10 saniyede yanıtlanmadı.":error.message);}
  finally{$("#waConnect").disabled=false;}
};
$("#waLogout").onclick=async()=>{
  if(!confirm("WhatsApp bağlantısını kesmek ve kayıtlı oturumu silmek istiyor musun?"))return;
  try{
    const response=await waFetch("/api/whatsapp/logout",{method:"POST",headers:waAuthHeaders()},10000);
    const data=await response.json();if(!response.ok)throw new Error(data.error||"Bağlantı kesilemedi.");
    if(waPollTimer)clearInterval(waPollTimer);waPollTimer=null;$("#waQrWrap").hidden=true;setWaStatus(data.status,"WhatsApp oturumu kapatıldı.");
  }catch(error){$("#waMessage").textContent=error.message;}
};
