
// Jalali date inputs use three compact selectors (year/month/day) throughout the app.
if(typeof MutationObserver!=="undefined"){
  const jalaliDateObserver=new MutationObserver(records=>records.forEach(record=>record.addedNodes.forEach(node=>{if(node.nodeType===1){if(node.matches?.('input[name="date"],input[name="startDate"],input[name="endDate"],input[name="birthDate"]'))enhanceJalaliDateInputs(node.parentElement||document);else enhanceJalaliDateInputs(node);}})));
  jalaliDateObserver.observe(document.getElementById("app")||document.body,{childList:true,subtree:true});
  enhanceJalaliDateInputs(document);
}

// Hide the fixed bottom navigation while the mobile on-screen keyboard is open.
(function setupKeyboardAwareNavigation(){
  const root=document.getElementById("app");
  if(!root) return;
  const initialHeight=Math.max(window.innerHeight, document.documentElement.clientHeight);
  const isEditable=el=>!!el && (el.matches?.('input, textarea, select, [contenteditable="true"]'));
  const viewportIsReduced=()=>{
    const vv=window.visualViewport;
    const current=Math.min(window.innerHeight, document.documentElement.clientHeight, vv?.height ?? window.innerHeight);
    return initialHeight-current>120;
  };
  const update=()=>{
    const focused=isEditable(document.activeElement);
    root.classList.toggle("keyboard-open", focused && viewportIsReduced());
  };
  document.addEventListener("focusin", event=>{
    if(isEditable(event.target)) root.classList.add("keyboard-open");
    requestAnimationFrame(update);
    setTimeout(update,250);
    setTimeout(update,500);
  });
  document.addEventListener("focusout", ()=>{
    setTimeout(()=>{
      if(!isEditable(document.activeElement)) root.classList.remove("keyboard-open");
      else update();
    },120);
  });
  window.addEventListener("resize", update);
  window.visualViewport?.addEventListener("resize", update);
  window.visualViewport?.addEventListener("scroll", update);
})();

const APP_VERSION = "3.1.0";
window.KARAMATLOO_APP_VERSION = APP_VERSION;
/** نسل داده عملیاتی. با تغییر این مقدار، دستگاه‌های نسخه جدید یک‌بار داده محلی ناسازگار را کنار می‌گذارند و Snapshot سرور را می‌گیرند. */
const DATA_GENERATION = 3;
window.KARAMATLOO_DATA_GENERATION = DATA_GENERATION;
const GOOGLE_OAUTH_CLIENT_ID = "754511057778-kkh9ovhb6k6pbegake3se73cprqscvmq.apps.googleusercontent.com";
const GOOGLE_DRIVE_BACKUP_FOLDER_ID = "1dxy2TthJ3qjdgQyc3b0MaCKi0XlzG5w4";
const DEFAULT_REFERENCE_BACKUP_FILE_ID = "16qBmw54-rmTPCldkHD0M0xOo19FPNaXk";
let managerAuthStatusMessage = "";
/** وضعیت مهاجرت نسل: null = آماده؛ در غیر این صورت 'checking' | 'wiping' | 'waiting_server' | 'applying' | 'error' */
let generationMigrationState = null;
let generationMigrationMessage = "";

// ===== Google Drive Auto Backup (GIS OAuth) =====
let googleTokenClient = null;
let googleAccessToken = null;
let googleTokenExpiresAt = 0;

function initGoogleAuth() {
  if (typeof google === "undefined" || !google.accounts?.oauth2) {
    console.warn("Google Identity Services not loaded yet.");
    return false;
  }
  googleTokenClient = google.accounts.oauth2.initTokenClient({
    client_id: GOOGLE_OAUTH_CLIENT_ID,
    scope: "https://www.googleapis.com/auth/drive",
    callback: (tokenResponse) => {
      if (tokenResponse.access_token) {
        googleAccessToken = tokenResponse.access_token;
        const expiresIn = Number(tokenResponse.expires_in) || 3600;
        googleTokenExpiresAt = Date.now() + (expiresIn - 60) * 1000;
        console.log("Google access token acquired.");
      } else {
        console.error("Google token request failed:", tokenResponse);
      }
    },
  });
  return true;
}

function requestGoogleToken(callback) {
  if (googleAccessToken && Date.now() < googleTokenExpiresAt) {
    callback(googleAccessToken);
    return;
  }
  if (!googleTokenClient) {
    if (!initGoogleAuth()) {
      callback(null, "Google Identity Services در دسترس نیست. اتصال اینترنت را بررسی کنید.");
      return;
    }
  }
  const originalCallback = googleTokenClient.callback;
  googleTokenClient.callback = (tokenResponse) => {
    originalCallback(tokenResponse);
    if (tokenResponse.access_token) {
      callback(tokenResponse.access_token);
    } else {
      callback(null, tokenResponse.error || "دریافت مجوز Google ناموفق بود.");
    }
  };
  googleTokenClient.requestAccessToken({ prompt: "consent" });
}

async function uploadBackupToGoogleDrive(jsonData, fileName) {
  return new Promise((resolve, reject) => {
    requestGoogleToken(async (token, error) => {
      if (error) { reject(new Error(error)); return; }
      try {
        const metadata = {
          name: fileName,
          mimeType: "application/json",
        };
        if (typeof GOOGLE_DRIVE_BACKUP_FOLDER_ID === "string" && GOOGLE_DRIVE_BACKUP_FOLDER_ID.trim()) {
          metadata.parents = [GOOGLE_DRIVE_BACKUP_FOLDER_ID.trim()];
        }

        const form = new FormData();
        form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
        form.append("file", new Blob([JSON.stringify(jsonData)], { type: "application/json" }));
        const response = await fetch(
          "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart",
          {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
            body: form,
          }
        );
        if (!response.ok) {
          const errText = await response.text();
          throw new Error(`آپلود ناموفق (${response.status}): ${errText}`);
        }
        const result = await response.json();
        resolve(result);
      } catch (err) {
        reject(err);
      }
    });
  });
}

async function downloadBackupFromGoogleDrive(fileId) {
  return new Promise((resolve, reject) => {
    requestGoogleToken(async (token, error) => {
      if (error) { reject(new Error(error)); return; }
      try {
        const response = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
          {
            method: "GET",
            headers: { Authorization: `Bearer ${token}` },
          }
        );
        if (!response.ok) {
          const errText = await response.text();
          throw new Error(`دانلود ناموفق (${response.status}): ${errText}`);
        }
        const jsonData = await response.json();
        resolve(jsonData);
      } catch (err) {
        reject(err);
      }
    });
  });
}
async function findLatestBackupInDrive() {
  return new Promise((resolve, reject) => {
    requestGoogleToken(async (token, error) => {
      if (error) { reject(new Error(error)); return; }
      try {
        const folderId = (typeof GOOGLE_DRIVE_BACKUP_FOLDER_ID === "string" && GOOGLE_DRIVE_BACKUP_FOLDER_ID.trim())
          ? GOOGLE_DRIVE_BACKUP_FOLDER_ID.trim()
          : null;
        const qParts = ["name contains 'Karamatloo_Backup'", "trashed = false"];
        if (folderId) qParts.push(`'${folderId}' in parents`);
        const query = qParts.join(" and ");
        const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(query)}&orderBy=createdTime desc&pageSize=1&fields=files(id,name,createdTime)`;
        const response = await fetch(url, {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!response.ok) {
          const errText = await response.text();
          throw new Error(`جستجوی فایل‌ها ناموفق (${response.status}): ${errText}`);
        }
        const data = await response.json();
        const file = data.files && data.files[0] ? data.files[0] : null;
        resolve(file);
      } catch (err) {
        reject(err);
      }
    });
  });
}

async function uploadManagerPhotoToGoogleDrive(dataUrl, existingFileId = null) {
  return new Promise((resolve, reject) => {
    requestGoogleToken(async (token, tokenError) => {
      if (tokenError) { reject(new Error(tokenError)); return; }
      try {
        const match=String(dataUrl||"").match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
        if(!match) throw new Error("قالب عکس مدیر معتبر نیست.");
        const mime=match[1].toLowerCase();
        const binary=atob(match[2]);
        const bytes=new Uint8Array(binary.length);
        for(let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
        if(!bytes.length || bytes.length>2*1024*1024) throw new Error("حجم عکس مدیر باید کمتر از ۲ مگابایت باشد.");
        const blob=new Blob([bytes],{type:mime});
        let fileId=String(existingFileId||"");
        if(fileId){
          const updateResponse=await fetch(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media`,{
            method:"PATCH",headers:{Authorization:`Bearer ${token}`,"Content-Type":mime},body:blob
          });
          if(updateResponse.ok){const updated=await updateResponse.json().catch(()=>({id:fileId}));resolve({fileId:updated.id||fileId,folderId:null});return;}
          if(updateResponse.status!==404 && updateResponse.status!==410){const detail=await updateResponse.text();throw new Error(`به‌روزرسانی عکس قبلی در Drive ناموفق بود (${updateResponse.status}): ${detail}`);}
        }
        const parentId=String(GOOGLE_DRIVE_BACKUP_FOLDER_ID||"").trim();
        if(!parentId) throw new Error("پوشه پشتیبان Google Drive تنظیم نشده است.");
        const folderName="Karamatloo_Manager_Profile_Photos";
        const folderQuery=`name = '${folderName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false and '${parentId}' in parents`;
        const folderSearch=await fetch(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(folderQuery)}&pageSize=1&fields=files(id,name)`,{headers:{Authorization:`Bearer ${token}`}});
        if(!folderSearch.ok){const detail=await folderSearch.text();throw new Error(`جست‌وجوی پوشه عکس مدیر ناموفق بود (${folderSearch.status}): ${detail}`);}
        const folderData=await folderSearch.json();
        let folderId=folderData.files?.[0]?.id||"";
        if(!folderId){
          const createFolder=await fetch("https://www.googleapis.com/drive/v3/files?fields=id,name",{
            method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
            body:JSON.stringify({name:folderName,mimeType:"application/vnd.google-apps.folder",parents:[parentId]})
          });
          if(!createFolder.ok){const detail=await createFolder.text();throw new Error(`ساخت پوشه عکس مدیر ناموفق بود (${createFolder.status}): ${detail}`);}
          folderId=(await createFolder.json()).id;
        }
        const username=String(currentUser?.username||"manager").replace(/[^a-z0-9._-]/gi,"_");
        const form=new FormData();
        form.append("metadata",new Blob([JSON.stringify({name:`manager-${username}.jpg`,mimeType:mime,parents:[folderId]})],{type:"application/json"}));
        form.append("file",blob);
        const upload=await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name",{
          method:"POST",headers:{Authorization:`Bearer ${token}`},body:form
        });
        if(!upload.ok){const detail=await upload.text();throw new Error(`ذخیره عکس مدیر در Drive ناموفق بود (${upload.status}): ${detail}`);}
        const file=await upload.json();
        resolve({fileId:file.id,folderId});
      } catch(err) { reject(err); }
    });
  });
}

async function saveCurrentManagerPhotoToDrive({quiet=false}={}) {
  if(!currentUser?.photoDataUrl || !String(currentUser.photoDataUrl).startsWith("data:image/")){
    const error="ابتدا تصویر حساب مدیر را انتخاب کنید.";
    if(!quiet) alert(error);
    return {ok:false,error};
  }
  if(!navigator.onLine){
    const error="تصویر روی همین دستگاه ذخیره است؛ برای ارسال به Google Drive اتصال اینترنت لازم است.";
    currentUser={...currentUser,photoDriveSyncPending:true,updatedAt:new Date().toISOString()};
    await AcademyDB.put("users",currentUser);
    if(!quiet) alert(error);
    return {ok:false,error};
  }
  try{
    const saved=await uploadManagerPhotoToGoogleDrive(currentUser.photoDataUrl,currentUser.photoDriveFileId||null);
    currentUser={...currentUser,photoDriveFileId:saved.fileId,photoDriveFolderId:saved.folderId||currentUser.photoDriveFolderId||null,photoDriveSyncPending:false,photoDriveSavedAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
    await AcademyDB.put("users",currentUser);
    if(!quiet) alert("تصویر مدیر در پوشه خصوصی Karamatloo_Manager_Profile_Photos در Google Drive ذخیره شد.");
    return {ok:true};
  }catch(err){
    currentUser={...currentUser,photoDriveSyncPending:true,updatedAt:new Date().toISOString()};
    await AcademyDB.put("users",currentUser);
    const error=String(err?.message||err);
    if(!quiet) alert(`تصویر روی دستگاه ذخیره شد، اما ذخیره در Google Drive انجام نشد. از منوی حساب دوباره تلاش کنید.\n${error}`);
    return {ok:false,error};
  }
}

const app = document.getElementById("app");
let currentUser = null;

function getCurrentUser() {
  return currentUser;
}
window.getCurrentUser = getCurrentUser;

let currentPage = "home";
let selectedRosterShiftId = null;
let selectedAttendanceDate = null;
let pendingAttendanceEnrollment = null;
let currentStudentProfileId = null;
let financeStudentFilterId = null;
let financeTab = "overview";
let bulkPresetStudentIds = [];
let studentEnrollmentReturnToProfile = false;
let reportStudentPresetId = null;
let reportPresetType = "student";
let reportReturnPage = "home";
let academyManagementTab = "courses";
let settingsTab = "students";
let academyManagementFormOpen = "";
let academyManagementNotice = "";
let academyManagementNoticeType = "";

const navItems = [
  { id:"home", icon:"⌂", label:"خانه" },
  { id:"settings", icon:"⚙", label:"تنظیمات" },
  { id:"attendance", icon:"☑", label:"حضور" },
  { id:"finance", icon:"▣", label:"مالی" },
  { id:"backup", icon:"⇧", label:"پشتیبان‌گیری" }
];

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}

function timeOptions() {
  const options = [];
  for (let hour = 0; hour < 24; hour++) {
    for (const minute of [0, 30]) {
      const value = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
      options.push(`<option value="${value}">${toPersianDigits(value)}</option>`);
    }
  }
  return options.join("");
}

function parseMoney(value) {
  const normalized = normalizeDigits(String(value ?? "")).replace(/[٬,،\s]/g, "");
  const number = Number(normalized);
  return Number.isFinite(number) ? number : 0;
}
function formatMoneyInput(value) {
  const digits = normalizeDigits(String(value ?? "")).replace(/[^0-9]/g, "");
  return digits ? toPersianDigits(Number(digits).toLocaleString("en-US")) : "";
}
function moneyLabel(amount) {
  return `${toPersianDigits(Number(amount || 0).toLocaleString("en-US"))} تومان`;
}
function formatAttendanceDateLabel(key) {
  const date = jalaliKeyToDate(key);
  if (!date) return toPersianDigits(key);
  const weekday = new Intl.DateTimeFormat("fa-IR", {weekday:"long"}).format(date);
  const [year, month, day] = key.split("/").map(Number);
  return `${weekday} ${toPersianDigits(`${year}/${month}/${day}`)}`;
}
// All monetary fields use text inputs so grouping separators can be shown while typing.
app.addEventListener("focusin", event => {
  const input = event.target.closest?.("[data-money-input]");
  if (input && input.value) input.value = formatMoneyInput(input.value);
});
app.addEventListener("input", event => {
  const input = event.target.closest?.("[data-money-input]");
  if (!input) return;
  const old = input.value;
  const cursor = input.selectionStart ?? old.length;
  const digitsBefore = normalizeDigits(old.slice(0, cursor)).replace(/\D/g, "").length;
  const formatted = formatMoneyInput(old);
  input.value = formatted;
  let pos = 0, seen = 0;
  while (pos < formatted.length && seen < digitsBefore) { if (/\d/.test(normalizeDigits(formatted[pos]))) seen++; pos++; }
  try { input.setSelectionRange(pos, pos); } catch {}
});

function chargeChronologyKey(charge) {
  // Session charges must follow the actual session date, not insertion order.
  // Older records may only carry the date inside their description.
  let date = charge.date || "";
  if (!date && charge.kind === "session") {
    const match = String(charge.description || "").match(/(\d{4}\/\d{2}\/\d{2})/);
    if (match) date = match[1];
  }
  if (date) return `${date}\u0000${String(charge.month||"")}\u0000${String(charge.id||"")}`;
  // Monthly invoices are ordered by month; put them at the start of that month.
  return `${String(charge.month||"9999/99")}\/01\u0000${String(charge.id||"")}`;
}

function isCashReceipt(payment) { return !payment?.isCarryoverCredit && String(payment?.method||"") !== "غیر نقدی"; }

function allocateStudentPayments(charges, payments) {
  const allocation = new Map();
  const hasRealPayment=payments.some(p=>!p.isCarryoverCredit&&Number(p.amount||0)>0);
  const eligiblePayments=payments.filter(p=>!(p.isCarryoverCredit&&p.creditPolicy==="keep-credit")&&!(p.isCarryoverCredit&&p.creditPolicy==="first-payment"&&!p.creditReleased&&!hasRealPayment));
  const ordered = charges.slice().sort((a,b)=>chargeChronologyKey(a).localeCompare(chargeChronologyKey(b)) || Number(a.id)-Number(b.id));
  const byId = new Map(ordered.map(c=>[Number(c.id),c]));
  const unassigned = [];
  for (const payment of eligiblePayments.slice().sort((a,b)=>String(a.date||a.createdAt||"").localeCompare(String(b.date||b.createdAt||"")))) {
    const amount = Math.max(0,Number(payment.amount||0));
    if (!amount) continue;
    if (payment.chargeId != null && byId.has(Number(payment.chargeId))) {
      const id=Number(payment.chargeId), charge=byId.get(id), current=allocation.get(id)||0;
      const applied=Math.min(amount,Math.max(0,Number(charge.amount||0)-current));
      allocation.set(id,current+applied);
      if(amount>applied) unassigned.push({...payment,amount:amount-applied});
    } else unassigned.push(payment);
  }
  for (const payment of unassigned) {
    let remaining=Math.max(0,Number(payment.amount||0));
    for (const charge of ordered) {
      if(remaining<=0) break;
      const id=Number(charge.id), current=allocation.get(id)||0;
      const applied=Math.min(remaining,Math.max(0,Number(charge.amount||0)-current));
      if(applied>0){allocation.set(id,current+applied);remaining-=applied;}
    }
  }
  return allocation;
}

async function releaseFirstPaymentCredits(studentId) {
  const payments=await AcademyDB.getAll("payments");
  for(const credit of payments.filter(p=>Number(p.studentId)===Number(studentId)&&p.isCarryoverCredit&&p.creditPolicy==="first-payment"&&!p.creditReleased)){
    await AcademyDB.put("payments",{...credit,creditReleased:true,creditReleasedAt:new Date().toISOString()});
  }
}

async function syncFirstPaymentCredits(studentId) {
  const payments=await AcademyDB.getAll("payments");
  const hasRealPayment=payments.some(p=>Number(p.studentId)===Number(studentId)&&!p.isCarryoverCredit&&Number(p.amount||0)>0);
  for(const credit of payments.filter(p=>Number(p.studentId)===Number(studentId)&&p.isCarryoverCredit&&p.creditPolicy==="first-payment")){
    if(Boolean(credit.creditReleased)!==hasRealPayment){
      const updated={...credit,creditReleased:hasRealPayment,updatedAt:new Date().toISOString()};
      if(hasRealPayment)updated.creditReleasedAt=new Date().toISOString();else delete updated.creditReleasedAt;
      await AcademyDB.put("payments",updated);
    }
  }
}

const WEEKDAY_KEYS = {0:"sun",1:"mon",2:"tue",3:"wed",4:"thu",5:"fri",6:"sat"};
const WEEKDAY_NAMES = {sat:"شنبه",sun:"یکشنبه",mon:"دوشنبه",tue:"سه‌شنبه",wed:"چهارشنبه",thu:"پنجشنبه",fri:"جمعه"};

function localJalaliParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-u-ca-persian", {year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date);
  const get = type => parts.find(x=>x.type===type)?.value || "00";
  return {year:Number(get("year")),month:Number(get("month")),day:Number(get("day"))};
}
function jalaliKey(date = new Date()) {
  const p=localJalaliParts(date);
  return `${p.year}/${String(p.month).padStart(2,"0")}/${String(p.day).padStart(2,"0")}`;
}
function parseJalaliKey(value) {
  const normalized=normalizeDigits(String(value||"")).replace(/-/g,"/").trim();
  const m=normalized.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if(!m)return null;
  const y=Number(m[1]), mo=Number(m[2]), d=Number(m[3]);
  if(mo<1||mo>12||d<1||d>31)return null;
  return `${y}/${String(mo).padStart(2,"0")}/${String(d).padStart(2,"0")}`;
}
function jalaliKeyToDate(value) {
  const key=parseJalaliKey(value); if(!key)return null;
  const [y,m,d]=key.split("/").map(Number);
  const ordinal=(m<=6?(m-1)*31:186+(m-7)*30)+d-1;
  const estimate=new Date(y+621,2,20+ordinal,12,0,0,0);
  for(let offset=-4;offset<=4;offset++){
    const candidate=new Date(estimate); candidate.setDate(candidate.getDate()+offset);
    if(jalaliKey(candidate)===key)return candidate;
  }
  return null;
}
function formatJalaliDate(date, withWeekday=true) {
  const options={calendar:"persian",year:"numeric",month:"long",day:"numeric"};
  if(withWeekday)options.weekday="long";
  return new Intl.DateTimeFormat("fa-IR-u-ca-persian",options).format(date);
}
function shiftDayKeys(shift) {
  return Array.isArray(shift?.days) ? shift.days.map(String) : [];
}
function shiftOccursOn(shift, date) {
  return shiftDayKeys(shift).includes(WEEKDAY_KEYS[date.getDay()]);
}
function courseIncludesDate(course, date) {
  const key=jalaliKey(date);
  const start=parseJalaliKey(course?.startDate);
  const end=parseJalaliKey(course?.endDate);
  return (!start || key>=start) && (!end || key<=end);
}
function generateShiftDateOptions(shift, course, sessions=[]) {
  const today=new Date(); today.setHours(12,0,0,0);
  const courseStart=jalaliKeyToDate(course?.startDate);
  const courseEnd=jalaliKeyToDate(course?.endDate);
  const fallbackStart=new Date(today.getFullYear(),today.getMonth(),today.getDate()-120,12);
  const fallbackEnd=new Date(today.getFullYear(),today.getMonth(),today.getDate()+240,12);
  let start=courseStart || fallbackStart;
  let end=courseEnd || fallbackEnd;
  // If the course dates span an unusually long period, keep a practical window around today;
  // previously saved sessions outside this window are added below.
  if((end-start)/86400000>900){
    const windowStart=new Date(today); windowStart.setDate(windowStart.getDate()-365);
    const windowEnd=new Date(today); windowEnd.setDate(windowEnd.getDate()+365);
    if(start<windowStart)start=windowStart;
    if(end>windowEnd)end=windowEnd;
  }
  const dates=new Map();
  const cursor=new Date(start); cursor.setHours(12,0,0,0);
  const hardEnd=new Date(end); hardEnd.setHours(12,0,0,0);
  // A safety bound prevents malformed course dates from creating an enormous selector.
  const maxDays=900; let count=0;
  while(cursor<=hardEnd && count<maxDays){
    if(shiftOccursOn(shift,cursor)){
      const key=jalaliKey(cursor);
      dates.set(key,{key,date:new Date(cursor),label:formatJalaliDate(cursor,true)});
    }
    cursor.setDate(cursor.getDate()+1); count++;
  }
  // Keep previously created sessions selectable, including sessions outside the current date window.
  sessions.filter(x=>Number(x.shiftId)===Number(shift?.id)).forEach(sess=>{
    const date=jalaliKeyToDate(sess.date);
    if(date && shiftOccursOn(shift,date))dates.set(sess.date,{key:sess.date,date,label:formatJalaliDate(date,true),sessionStatus:sess.status});
  });
  return Array.from(dates.values()).sort((a,b)=>a.date-b.date).map(item=>({...item, label:formatAttendanceDateLabel(item.key)}));
}
function enrollmentShiftIds(en) {
  return Array.isArray(en?.shiftIds) && en.shiftIds.length ? en.shiftIds.map(Number) : (en?.shiftId != null ? [Number(en.shiftId)] : []);
}
function firstEligibleShiftDate(enrollment, shift, course) {
  // Legacy enrollments without a start date remain usable; do not lock old records.
  const startKey=parseJalaliKey(enrollment?.startDate) || parseJalaliKey(course?.startDate);
  if(!startKey) return null;
  if(!shift || !shiftDayKeys(shift).length) return startKey;
  const courseStart=parseJalaliKey(course?.startDate);
  const courseEnd=parseJalaliKey(course?.endDate);
  const effectiveStart=courseStart && courseStart>startKey ? courseStart : startKey;
  const startDate=jalaliKeyToDate(effectiveStart);
  if(!startDate) return effectiveStart;
  const cursor=new Date(startDate); cursor.setHours(12,0,0,0);
  for(let i=0;i<900;i++){
    const key=jalaliKey(cursor);
    if(courseEnd && key>courseEnd) return null;
    if(shiftOccursOn(shift,cursor)) return key;
    cursor.setDate(cursor.getDate()+1);
  }
  return null;
}
function isEnrollmentActive(enrollment) { return enrollment?.status !== "ended" && enrollment?.status !== "inactive"; }
function courseAllowsEnrollmentOnDate(course, dateKey) {
  const date=parseJalaliKey(dateKey);
  // Catalog status/deletion affects new enrollment choices, not historical attendance.
  // Historical eligibility is bounded by the course's own effective dates only.
  if(!course || !date) return false;
  const start=parseJalaliKey(course.startDate), end=parseJalaliKey(course.endDate);
  if(start && date<start) return false;
  if(end && date>end) return false;
  return true;
}
function courseLifecycleLabel(course, dateKey = jalaliKey()) {
  if(!course) return "دوره نامشخص";
  if(course.deletedAt) return "حذف‌شده (سوابق محفوظ)";
  if(course.status==="paused") return "متوقف";
  if(course.status==="ended") return "پایان‌یافته";
  if(course.status==="inactive") return "غیرفعال";
  const date=parseJalaliKey(dateKey), start=parseJalaliKey(course.startDate), end=parseJalaliKey(course.endDate);
  if(date && start && date<start) return "شروع‌نشده";
  if(date && end && date>end) return "پایان‌یافته طبق تاریخ";
  return "فعال";
}
function jalaliPreviousDay(dateKey) {
  const date=jalaliKeyToDate(dateKey);
  if(!date) return null;
  date.setDate(date.getDate()-1);
  return jalaliKey(date);
}
function enrollmentActiveOnDate(enrollment, dateKey, course = null) {
  const date=parseJalaliKey(dateKey);
  if(!date || !enrollment) return false;
  if(course && !courseAllowsEnrollmentOnDate(course,dateKey)) return false;
  const start=parseJalaliKey(enrollment.startDate);
  const end=parseJalaliKey(enrollment.endDate);
  if(start && date<start) return false;
  if(end && date>end) return false;
  // A closed enrollment remains historically valid through its explicit end date.
  if((enrollment.status==="ended" || enrollment.status==="inactive") && !end) return false;
  return true;
}
// Capture the class context when attendance is first recorded. Historical attendance
// must not be relabeled if a course, venue, or shift is renamed or reassigned later.
function attendanceHistorySnapshot(enrollment, shift, course, venue) {
  return {
    enrollmentIdSnapshot: enrollment?.id != null ? Number(enrollment.id) : null,
    courseIdSnapshot: course?.id != null ? Number(course.id) : (enrollment?.courseId != null ? Number(enrollment.courseId) : null),
    courseNameSnapshot: String(course?.name || ""),
    venueIdSnapshot: venue?.id != null ? Number(venue.id) : (shift?.venueId != null ? Number(shift.venueId) : null),
    venueNameSnapshot: String(venue?.name || ""),
    shiftIdSnapshot: shift?.id != null ? Number(shift.id) : null,
    shiftNameSnapshot: String(shift?.name || ""),
    shiftDaysSnapshot: Array.isArray(shift?.days) ? [...shift.days] : [],
    shiftStartTimeSnapshot: String(shift?.startTime || ""),
    shiftEndTimeSnapshot: String(shift?.endTime || "")
  };
}
function enrollmentAllowsAttendance(enrollment, shift, course, dateKey) {
  const date=parseJalaliKey(dateKey);
  if(!date) return false;
  if(!enrollmentActiveOnDate(enrollment,dateKey,course)) return false;
  const hasStart=parseJalaliKey(enrollment?.startDate)||parseJalaliKey(course?.startDate);
  if(!hasStart) return true;
  const first=firstEligibleShiftDate(enrollment,shift,course);
  return !!first && date>=first;
}
function enrollmentFirstClassDate(enrollment, shifts, courses) {
  const course=courses.find(c=>Number(c.id)===Number(enrollment.courseId));
  const ids=enrollmentShiftIds(enrollment);
  const matchingShifts=ids.map(id=>shifts.find(sh=>Number(sh.id)===Number(id))).filter(Boolean);
  if(!matchingShifts.length) return parseJalaliKey(enrollment.startDate) || parseJalaliKey(course?.startDate) || null;
  const dates=matchingShifts.map(shift=>firstEligibleShiftDate(enrollment,shift,course)).filter(Boolean).sort();
  return dates[0] || null;
}

function nearestShiftDate(shift, course, sessions=[], preferredKey=null) {
  const options=generateShiftDateOptions(shift,course,sessions);
  if(!options.length)return jalaliKey();
  if(preferredKey && options.some(x=>x.key===preferredKey))return preferredKey;
  const today=jalaliKey();
  if(options.some(x=>x.key===today))return today;
  const upcoming=options.find(x=>x.key>=today);
  return (upcoming || options[options.length-1]).key;
}
function chooseClosestShift(shifts, now=new Date()) {
  const currentMinutes=now.getHours()*60+now.getMinutes();
  const minutes=value=>{const m=String(value||"00:00").match(/^(\d{1,2}):(\d{2})$/);return m?Number(m[1])*60+Number(m[2]):0;};
  const candidates=[];
  for(const sh of shifts){
    for(let offset=0;offset<7;offset++){
      const day=new Date(now);day.setHours(12,0,0,0);day.setDate(day.getDate()+offset);
      if(!shiftOccursOn(sh,day))continue;
      const start=minutes(sh.startTime),end=minutes(sh.endTime);
      const active=offset===0&&currentMinutes>=start&&currentMinutes<end;
      const absoluteStart=offset*1440+start;
      const nowAbsolute=currentMinutes;
      const score=absoluteStart-nowAbsolute;
      candidates.push({shift:sh,group:active?0:score>=0?1:2,distance:active?0:Math.abs(score)});
      break;
    }
  }
  return candidates.sort((a,b)=>a.group-b.group||a.distance-b.distance)[0]?.shift||null;
}
async function hashPassword(password, saltHex) {
  const enc = new TextEncoder();
  const salt = saltHex ? Uint8Array.from(saltHex.match(/.{1,2}/g).map(x => parseInt(x,16))) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({name:"PBKDF2", salt, iterations:150000, hash:"SHA-256"}, key, 256);
  const hash = Array.from(new Uint8Array(bits)).map(b => b.toString(16).padStart(2,"0")).join("");
  return { salt: Array.from(salt).map(b => b.toString(16).padStart(2,"0")).join(""), hash };
}

async function logAction(action, details="") {
  try { await AcademyDB.add("audit", { action, details, username: currentUser?.username || "system", at:new Date().toISOString() }); } catch(e) {}
}

async function start() {
  try {
    if (!app) throw new Error("عنصر اصلی برنامه (#app) پیدا نشد.");
    // Show login chrome immediately so the phone is not stuck on a blank loading state.
    app.innerHTML = `<main class="content"><section class="form-card login-card login-card-compact">
      <div class="form-logo">🏐</div>
      <h1>آکادمی والیبال کرامتلو</h1>
      <p class="sub">در حال آماده‌سازی...</p>
      <p class="muted-note" style="text-align:center">نسخه ${toPersianDigits(APP_VERSION)}</p>
    </section></main>`;
    // DB open only — do not wait for SW / persist
    registerServiceWorker().catch(e => console.warn("SW:", e));
    setTimeout(() => { try { navigator.storage?.persist?.(); } catch (_) {} }, 2500);
    await AcademyDB.open();
    const users = await AcademyDB.getAll("users");
    renderLogin(!users.length ? "برای راه‌اندازی نخستین، نام کاربری zk1 و رمز مدیر را وارد کنید؛ ثبت مدیر مرکزی با تأیید مالک گوگل انجام می‌شود." : "");
  } catch (err) {
    console.error("Startup failed:", err);
    const detail = escapeHtml(err?.message || String(err));
    const root = document.getElementById("app") || document.body;
    root.innerHTML = `<div class="form-card" style="margin:24px auto"><h1>راه‌اندازی ناموفق بود</h1><p class="muted-note">${detail}</p><p class="muted-note">کش مرورگر یا Service Worker ممکن است نسخه خراب نگه داشته باشد. از منوی مرورگر «پاک‌کردن داده‌های سایت» را بزنید یا برنامه را در حالت ناشناس باز کنید.</p><button class="primary-button" type="button" id="startupReload">تلاش دوباره</button></div>`;
    document.getElementById("startupReload")?.addEventListener("click", () => location.reload());
  }
}

function renderSetup(error="") {
  app.innerHTML = `
    <main class="content">
      <section class="form-card">
        <div class="form-logo">🏐</div>
        <h1>آکادمی والیبال کرامتلو</h1>
        <p class="sub">راه‌اندازی اولیه · ساخت حساب مدیر اصلی</p>
        <form id="setupForm">
          <label class="field"><span>نام مدیر</span><input name="displayName" required maxlength="60" placeholder="نام و نام خانوادگی"></label>
          <label class="field"><span>نام کاربری</span><input name="username" required minlength="3" maxlength="30" autocomplete="username" placeholder="مثلاً coach"></label>
          <label class="field"><span>رمز عبور</span><input name="password" type="password" required minlength="8" autocomplete="new-password" placeholder="حداقل ۸ نویسه"></label>
          <label class="field"><span>تکرار رمز عبور</span><input name="confirm" type="password" required minlength="8" autocomplete="new-password"></label>
          <div class="form-error">${escapeHtml(error)}</div>
          <button class="primary-button" type="submit">ساخت حساب مدیر و شروع</button>
        </form>
        <p class="muted-note">این حساب روی همین دستگاه ساخته می‌شود. رمز عبور به‌صورت هش‌شده ذخیره خواهد شد.</p>
      </section>
    </main>`;
  document.getElementById("setupForm").addEventListener("submit", async e => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const displayName = String(f.get("displayName")).trim();
    const username = "zk1";
    const password = String(f.get("password"));
    if (password !== f.get("confirm")) return renderSetup("تکرار رمز عبور مطابقت ندارد.");
    if (!/^[a-zA-Z0-9_.-]+$/.test(username)) return renderSetup("نام کاربری فقط می‌تواند شامل حروف انگلیسی، عدد و . _ - باشد.");
    const credentials = await hashPassword(password);
    await AcademyDB.add("users", { displayName, username, ...credentials, role:"admin", createdAt:new Date().toISOString(), active:true });
    await logAction("ایجاد حساب مدیر اصلی", username);
    renderLogin("حساب مدیر ساخته شد؛ اکنون وارد شوید.");
  });
}

let automaticSyncTimer = null;
let automaticSyncBusy = false;
let automaticSyncListenersReady = false;
let managerAuthRetryAt = 0;


/**
 * بررسی نسل داده محلی. اگر با DATA_GENERATION فعلی یکی نباشد،
 * داده عملیاتی محلی کنار گذاشته می‌شود و دستگاه باید Snapshot سرور را دریافت کند.
 * تا پایان موفق مهاجرت، برنامه در حالت عملیاتی فعال نمی‌شود.
 */
async function getLocalDataGeneration() {
  try {
    const v = await AcademyDB.getSyncMeta("dataGeneration");
    return v == null ? null : Number(v);
  } catch (_) {
    return null;
  }
}

async function setLocalDataGeneration(gen) {
  await AcademyDB.setSyncMeta("dataGeneration", Number(gen));
}

function renderGenerationMigrationScreen() {
  const state = generationMigrationState || "checking";
  const msg = generationMigrationMessage || "در حال آماده‌سازی نسل جدید اطلاعات...";
  const canRetry = state === "error" || state === "waiting_server";
  app.innerHTML = `
    <main class="content">
      <section class="form-card login-card" style="max-width:420px;margin:2rem auto;">
        <img class="login-logo" src="icons/academy-logo.png" alt="لوگوی آکادمی">
        <h1>نسل جدید برنامه</h1>
        <p class="muted-note">نسخه ${toPersianDigits(APP_VERSION)} · نسل داده ${toPersianDigits(DATA_GENERATION)}</p>
        <p id="generationMigrationStatus">${escapeHtml(msg)}</p>
        <p class="muted-note">تا دریافت کامل و اعتبارسنجی اطلاعات از سرور، برنامه با داده قدیمی یا ناقص فعال نمی‌شود. حساب مدیران حفظ می‌شود.</p>
        ${canRetry ? `<button type="button" class="primary-button" id="retryGenerationMigration">تلاش دوباره</button>` : `<div class="muted-note">لطفاً اتصال اینترنت را برقرار نگه دارید...</div>`}
      </section>
    </main>`;
  document.getElementById("retryGenerationMigration")?.addEventListener("click", () => {
    void ensureDataGenerationReady(true);
  });
}




async function ensureDataGenerationReady(forceRetry = false) {
  if (
    generationMigrationState === "applying" ||
    generationMigrationState === "checking" ||
    generationMigrationState === "wiping"
  ) {
    return false;
  }

  const localGen = await getLocalDataGeneration();
  const lastAppVersion = await AcademyDB.getSyncMeta("clientAppVersion");
  const sourceReady = await AcademyDB.getSyncMeta("dataSourceReady");

  // نسل درست + منبع داده قبلاً انتخاب شده → ادامه عادی
  if (localGen === DATA_GENERATION && lastAppVersion === APP_VERSION && sourceReady === true && !forceRetry) {
    generationMigrationState = null;
    generationMigrationMessage = "";
    return true;
  }

  // نیاز به پاک‌سازی محلی و انتخاب دستی منبع (سرور خودکار پر نمی‌شود)
  if (!currentUser || currentUser.role !== "admin") {
    generationMigrationState = "error";
    generationMigrationMessage = "برای آماده‌سازی داده باید با حساب مدیر وارد شوید.";
    renderGenerationMigrationScreen();
    return false;
  }

  try {
    generationMigrationState = "wiping";
    generationMigrationMessage = "در حال پاک‌سازی اطلاعات محلی (حساب‌های کاربری حفظ می‌شوند)...";
    renderGenerationMigrationScreen();

    await AcademyDB.clearForNewGeneration();
    await AcademyDB.setSyncMeta("dataSourceReady", false);
    await AcademyDB.setSyncMeta("clientAppVersion", APP_VERSION);
    await AcademyDB.setSyncMeta("dataGeneration", DATA_GENERATION);

    generationMigrationState = null;
    generationMigrationMessage = "";
    managerAuthStatusMessage = "اطلاعات محلی پاک شد. منبع داده را از صفحه پشتیبان‌گیری انتخاب کنید (آفلاین، درایو یا سرور). همگام‌سازی تا انتخاب منبع خاموش است.";

    currentPage = "backup";
    renderApp();
    return true;
  } catch (error) {
    console.error("Local reset for data source selection failed:", error);
    generationMigrationState = "error";
    generationMigrationMessage = "پاک‌سازی محلی انجام نشد: " + (error && error.message || error);
    renderGenerationMigrationScreen();
    return false;
  }
}





async function runAutomaticSync() {
  if (generationMigrationState) return;
  if (automaticSyncBusy || !currentUser || currentUser.role !== "admin" || !navigator.onLine) return;
  try {
    const sourceReady = await AcademyDB.getSyncMeta("dataSourceReady");
    if (sourceReady !== true) return; // تا انتخاب منبع داده، همگام‌سازی نشود
  } catch (_) { return; }
  automaticSyncBusy = true;
  try {
    let managerSession = await AcademyDB.getManagerSession();
    if (managerSession && String(managerSession.managerId) !== String(currentUser.uid)) {
      await AcademyDB.clearManagerSession();
      managerSession = null;
    }
    if (!managerSession && Date.now() >= managerAuthRetryAt) {
      managerAuthRetryAt = Date.now() + 5 * 60 * 1000;
      try {
        managerSession = await AcademyDB.managerLogin(currentUser);
        managerAuthRetryAt = 0;
        managerAuthStatusMessage = "نشست مدیر مرکزی معتبر است و API همگام‌سازی فعال است.";
        const accessNote = document.querySelector("#managerSyncAccessNote");
        if (accessNote) accessNote.textContent = managerAuthStatusMessage;
        const endpointInput = document.querySelector("#syncEndpoint");
        const saveButton = document.querySelector("#saveSyncSettings");
        const loginButton = document.querySelector("#syncLoginAgain");
        const runButton = document.querySelector("#runSyncNow");
        const conflictButton = document.querySelector("#loadSyncConflicts");
        if (endpointInput) endpointInput.disabled = false;
        if (saveButton) saveButton.disabled = false;
        if (loginButton) loginButton.hidden = true;
        const status = await AcademyDB.getManagerAuthStatus();
        if (runButton) runButton.disabled = status.apiEnabled !== true;
        if (conflictButton) conflictButton.disabled = status.apiEnabled !== true;
      } catch (authError) {
        console.warn("Manager session could not be refreshed; local changes remain queued.", authError);
        return;
      }
    }
    if (!managerSession || String(managerSession.managerId) !== String(currentUser.uid)) return;
    const serverStatus = await AcademyDB.getManagerAuthStatus();
    if (serverStatus.apiEnabled !== true) {
      managerAuthStatusMessage = "نشست امن مدیر برقرار است؛ API همگام‌سازی فعلاً خاموش است و هیچ داده‌ای ارسال یا دریافت نمی‌شود.";
      const accessNote = document.querySelector("#managerSyncAccessNote");
      if (accessNote) accessNote.textContent = managerAuthStatusMessage;
      return;
    }
    const endpoint = await AcademyDB.getSyncEndpoint();
    if (!endpoint) return;
    const result = await AcademyDB.syncNow();
    const queue = await AcademyDB.getSyncQueueSummary();
    const statusNode = document.querySelector("#syncStatus");
    const summaryNode = document.querySelector("#syncQueueSummary");
    if (statusNode) statusNode.textContent = `همگام‌سازی خودکار انجام شد. ارسال‌شده: ${toPersianDigits(result.pushed)} · دریافت‌شده: ${toPersianDigits(result.pulled)} · تعارض: ${toPersianDigits(result.conflicted)}`;
    if (summaryNode) summaryNode.textContent = `در انتظار ارسال: ${toPersianDigits(queue.pending||0)} · تعارض سرور: ${toPersianDigits(queue.conflict||0)} · ارجاع ناقص و متوقف: ${toPersianDigits(queue.blocked||0)} · تأییدشده: ${toPersianDigits(queue.accepted||0)} · حل‌شده: ${toPersianDigits(queue.resolved||0)} · جایگزین‌شده: ${toPersianDigits(queue.superseded||0)}`;
    window.dispatchEvent(new CustomEvent("academy-sync-complete", { detail: result }));
    updateSyncStatusDot();
  } catch (error) {
    console.warn("Automatic sync deferred; local changes remain queued.", error);
    const statusNode = document.querySelector("#syncStatus");
    if (statusNode) statusNode.textContent = `همگام‌سازی خودکار فعلاً انجام نشد؛ پس از آماده‌شدن برنامه دوباره تلاش می‌شود. ${String(error?.message || error)}`;
    window.dispatchEvent(new CustomEvent("academy-sync-error", { detail: { message: String(error?.message || error) } }));
    updateSyncStatusDot();
  } finally { automaticSyncBusy = false; updateSyncStatusDot(); }
}
async function startAutomaticSync() {
  if (!currentUser || currentUser.role !== "admin") return;
  if (automaticSyncTimer) clearInterval(automaticSyncTimer);
  // First attempt immediately after login, then retry periodically while the
  // app is open. Network/focus events make reconnection faster than polling.
  runAutomaticSync();
  if (!automaticSyncListenersReady) {
    window.addEventListener("online", runAutomaticSync);
    window.addEventListener("online", updateSyncStatusDot);
    window.addEventListener("offline", updateSyncStatusDot);
    window.addEventListener("focus", runAutomaticSync);
    window.addEventListener("focus", updateSyncStatusDot);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") runAutomaticSync();
    });
    // بعد از هر ثبت/ویرایش/حذف محلی، با کمی تأخیر همگام‌سازی تا سرور و بقیه دستگاه‌ها به‌روز شوند
    let localChangeSyncTimer = null;
    window.addEventListener("academy-local-change", () => {
      if (localChangeSyncTimer) clearTimeout(localChangeSyncTimer);
      localChangeSyncTimer = setTimeout(() => {
        runAutomaticSync();
      }, 1200);
    });
    // وقتی از سرور داده جدید آمد، همان صفحه باز (مثلاً پرونده هنرجو) بدون خروج دوباره رسم شود
    window.addEventListener("academy-sync-complete", (event) => {
      const pulled = Number(event?.detail?.pulled || 0);
      if (pulled <= 0 || !currentUser || generationMigrationState) return;
      const active = document.activeElement;
      if (active && active.matches?.("input, textarea, select, [contenteditable='true']")) return;
      const y = window.scrollY || 0;
      renderApp(y);
    });
    automaticSyncListenersReady = true;
  }
  // پایش دوره‌ای کوتاه‌تر تا دستگاه‌های آنلاین تغییرات یکدیگر را زودتر بگیرند
  automaticSyncTimer = setInterval(() => {
    if (document.visibilityState === "visible") runAutomaticSync();
  }, 30000);
}

function renderLogin(message="", error="") {
  app.innerHTML = `
    <main class="content">
      <section class="form-card login-card login-card-compact">
        <img class="login-logo" src="icons/academy-logo.png" alt="لوگوی آکادمی والیبال کرامتلو">
        <div class="login-brand-kicker">سامانه مدیریت آکادمی</div>
        <h1>آکادمی والیبال کرامتلو</h1>
        <p class="sub">ورود به پنل مدیریت</p>
        <p class="login-version muted-note">نسخه ${toPersianDigits(APP_VERSION)}</p>
        ${message ? `<p class="muted-note" style="text-align:center;color:#16834c">${escapeHtml(message)}</p>` : ""}
        <form id="loginForm">
          <label class="field"><span>نام کاربری</span><input name="username" value="zk1" required maxlength="30" autocomplete="username" dir="ltr"></label>
          <label class="field"><span>رمز عبور</span><input name="password" type="password" required autocomplete="current-password"></label>
          <div class="form-error">${escapeHtml(error)}</div>
          <button class="primary-button" type="submit">ورود به برنامه</button>
        </form>
        <p class="muted-note">مدیران ثبت‌شده در سرور می‌توانند با همان نام کاربری و رمز وارد شوند؛ در صورت نیاز حساب روی دستگاه از سرور فراهم می‌شود. همگام‌سازی آنلاین برای مدیر مرکزی است.</p>
      </section>
    </main>`;
  document.getElementById("loginForm").addEventListener("submit", async e => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const username = String(f.get("username") || "").trim().toLowerCase();
    const password = String(f.get("password") || "");
    if (!/^[a-z0-9._-]{3,30}$/.test(username)) return renderLogin("", "نام کاربری معتبر نیست.");
    if (!password) return renderLogin("", "رمز عبور را وارد کنید.");
    try {
      const users = await AcademyDB.getAll("users");
      let user = users.find(u => String(u.username || "").trim().toLowerCase() === username);
      if (user && user.active === false) return renderLogin("", "این حساب کاربری غیرفعال است.");

      // اگر حساب روی این دستگاه نیست، از سرور با نام کاربری/رمز مدیر فعال فراهم شود
      if (!user && navigator.onLine) {
        try {
          const endpoint = await AcademyDB.getSyncEndpoint();
          if (endpoint) {
            let creds = null;
            try {
              creds = await AcademyDB.fetchManagerCredentials(username);
            } catch (credErr) {
              const msg = String(credErr?.message || credErr);
              if (msg.includes("account_not_found") || msg.includes("no_accounts")) {
                // ادامه: شاید حساب فقط محلی باشد یا در سرور active نباشد
                console.warn("Manager not on server or inactive:", msg);
              } else {
                console.warn("fetchManagerCredentials:", msg);
              }
            }
            if (creds?.ok && creds.salt && creds.hash && creds.uid) {
              const check = await hashPassword(password, String(creds.salt));
              if (String(check.hash).toLowerCase() !== String(creds.hash).toLowerCase()) {
                return renderLogin("", "نام کاربری یا رمز عبور نادرست است.");
              }
              let displayName = username;
              try {
                const status = await AcademyDB.getManagerAuthStatus();
                const managers = Array.isArray(status?.managers) ? status.managers : [];
                const found = managers.find(m => String(m.username || "").trim().toLowerCase() === username);
                if (found?.displayName) displayName = String(found.displayName);
              } catch (_) {}
              const id = await AcademyDB.add("users", {
                displayName,
                username,
                salt: String(creds.salt),
                hash: String(creds.hash),
                uid: String(creds.uid),
                role: "admin",
                active: true,
                createdAt: new Date().toISOString(),
                provisionedFromServer: true
              });
              user = await AcademyDB.get("users", id);
              if (user && !user.displayName) {
                user = { ...user, displayName };
                await AcademyDB.putLocalUser(user);
              }
            }
          }
        } catch (provisionErr) {
          console.warn("Server manager provision on login failed:", provisionErr);
        }
      }

      if (!user) {
        if (users.length || username !== "zk1") return renderLogin("", "این حساب روی این دستگاه ثبت نشده است و در فهرست مدیران سرور هم یافت نشد (یا آفلاین هستید).");
        // First local bootstrap remains available only on a truly empty device.
        const credentials = await hashPassword(password);
        const id = await AcademyDB.add("users", {
          displayName: "مدیر اصلی", username: "zk1", ...credentials,
          role: "admin", createdAt: new Date().toISOString(), active: true,
          localOnly: true
        });
        user = await AcademyDB.get("users", id);
      } else {
        if (!user.salt || !user.hash) return renderLogin("", "اطلاعات ورود محلی ناقص است؛ برای حفظ داده‌ها، حساب را حذف نکنید.");
        const result = await hashPassword(password, user.salt);
        if (result.hash !== user.hash) return renderLogin("", "نام کاربری یا رمز عبور نادرست است.");
        // همگام‌سازی شناسه/هش با سرور تا خطای «شناسه دیگری تعلق دارد» و mismatch برطرف شود
        if (navigator.onLine && user.role === "admin") {
          try {
            const creds = await AcademyDB.fetchManagerCredentials(username);
            if (creds?.ok && creds.salt && creds.hash && creds.uid) {
              const check = await hashPassword(password, String(creds.salt));
              if (String(check.hash).toLowerCase() === String(creds.hash).toLowerCase()) {
                if (
                  String(user.uid) !== String(creds.uid) ||
                  String(user.hash).toLowerCase() !== String(creds.hash).toLowerCase() ||
                  String(user.salt) !== String(creds.salt)
                ) {
                  user = {
                    ...user,
                    uid: String(creds.uid),
                    salt: String(creds.salt),
                    hash: String(creds.hash)
                  };
                  await AcademyDB.putLocalUser(user);
                }
              }
            }
          } catch (syncUidErr) {
            console.warn("Could not align local manager uid with server:", syncUidErr);
          }
        }
      }
      if (!user.uid) {
        user = { ...user, uid: (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : "u-" + Date.now().toString(36) + Math.random().toString(36).slice(2) };
        await AcademyDB.put("users", user);
      }
     
      currentUser = user;

      managerAuthStatusMessage = user.role === "admin"
        ? "این دستگاه هنوز نشست معتبر مدیر مرکزی ندارد؛ ورود محلی برقرار است."
        : "این حساب فقط دسترسی محلی دارد؛ همگام‌سازی آنلاین برای مدیر مرکزی است.";

      // نسل داده را قبل از فعال‌سازی عملیاتی بررسی کن
      const genReady = await ensureDataGenerationReady();
      if (!genReady) {
        // صفحه مهاجرت نمایش داده شده؛ همگام‌سازی عادی را فعلاً شروع نکن
        return;
      }

      // نمایش فوری برنامه پس از تأیید رمز محلی و سازگاری نسل
      renderApp();

      // ثبت گزارش و پشتیبان‌گیری در پس‌زمینه
      void logAction("ورود به برنامه", username).catch(err => {
        console.warn("Login activity log failed:", err);
      });

      void maybeCreateAutomaticBackup().catch(err => {
        console.warn("Automatic backup failed:", err);
      });

      // احراز هویت مرکزی بدون معطل کردن نمایش برنامه
      if (user.role === "admin" && navigator.onLine) {
        void (async () => {
          try {
            const managerSession = await AcademyDB.managerLogin(user);

            managerAuthRetryAt = 0;
            managerAuthStatusMessage = managerSession.syncApiEnabled
              ? "نشست امن مدیر مرکزی برقرار شد؛ همگام‌سازی آنلاین فعال است."
              : "نشست امن مدیر مرکزی برقرار شد؛ API همگام‌سازی فعلاً خاموش است تا آزمون امنیتی تکمیل شود.";

          } catch (authError) {
            console.warn("Manager server authentication unavailable; local mode remains active.", authError);

            managerAuthRetryAt = Date.now() + 5 * 60 * 1000;

            managerAuthStatusMessage = String(authError?.message || "تأیید مدیر مرکزی انجام نشد.").includes("manager_not_configured")
              ? "مدیر مرکزی هنوز با تأیید مالک گوگل ثبت نشده است؛ برنامه در حالت محلی فعال است."
              : "این حساب مدیر مرکزی ثبت‌شده نیست یا سرویس احراز هویت در دسترس نیست؛ اطلاعات محلی محفوظ می‌مانند.";

          } finally {
            startAutomaticSync();
          }
        })();

      } else {
        if (user.role === "admin") {
          managerAuthRetryAt = 0;
          managerAuthStatusMessage = "اینترنت در دسترس نیست؛ ورود محلی انجام شد و تغییرات در صف دستگاه می‌مانند.";
        }

        startAutomaticSync();
      }

    } catch (err) {
      console.error("Local login failed", err);
      renderLogin("", "ورود محلی انجام نشد. اطلاعات برنامه را پاک نکنید. جزئیات خطا در کنسول مرورگر ثبت شد.");
    }
  });
}


function enhanceJalaliDateInputs(root=document){
  root.querySelectorAll('input[name="date"],input[name="startDate"],input[name="endDate"],input[name="birthDate"]').forEach(input=>{
    if(input.dataset.jalaliEnhanced==="1"||input.type!=="text")return;
    input.dataset.jalaliEnhanced="1";
    const normalize=typeof normalizeDigits==="function"?normalizeDigits:(v)=>String(v||"").replace(/[۰-۹]/g,d=>"۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g,d=>"٠١٢٣٤٥٦٧٨٩".indexOf(d));
    const current=normalize(input.value).match(/^(\d{3,4})[\/-](\d{1,2})[\/-](\d{1,2})$/);
    const year=Number(current?.[1]||String(new Date().getFullYear()-621)),month=Number(current?.[2]||1),day=Number(current?.[3]||1);
    const wrap=document.createElement("div");wrap.className="jalali-date-selects";
    const make=(label,name,min,max,value)=>{const l=document.createElement("label");l.className="jalali-date-part";const t=document.createElement("span");t.textContent=label;const sel=document.createElement("select");sel.setAttribute("aria-label",label);sel.dataset.part=name;for(let n=min;n<=max;n++){const o=document.createElement("option");o.value=String(n).padStart(name==="year"?4:2,"0");o.textContent=String(n).padStart(name==="year"?4:2,"0").replace(/\d/g,d=>"۰۱۲۳۴۵۶۷۸۹"[Number(d)]);sel.append(o);}sel.value=String(value).padStart(name==="year"?4:2,"0");l.append(t,sel);return l;};
    const yearSel=make("سال","year",1300,1450,year),monthSel=make("ماه","month",1,12,month),daySel=make("روز","day",1,31,day);
    wrap.append(yearSel,monthSel,daySel);input.insertAdjacentElement("afterend",wrap);input.style.display="none";input.tabIndex=-1;input.required=false;
    const update=()=>{const y=yearSel.querySelector("select").value,m=monthSel.querySelector("select").value,d=daySel.querySelector("select").value;input.value=`${y}/${m}/${d}`;input.dispatchEvent(new Event("change",{bubbles:true}));};
    wrap.querySelectorAll("select").forEach(sel=>sel.addEventListener("change",update));
  });
}

function formatSyncTimeFa(iso) {
  if (!iso) return "هنوز ثبت نشده";
  const t = Date.parse(String(iso));
  if (!Number.isFinite(t)) return String(iso);
  try {
    return new Date(t).toLocaleString("fa-IR", { dateStyle: "medium", timeStyle: "short" });
  } catch (_) {
    return String(iso);
  }
}

function formatSyncTimeFa(iso) {
  if (!iso) return "هرگز";
  const t = Date.parse(String(iso));
  if (!Number.isFinite(t)) return String(iso);
  try { return new Date(t).toLocaleString("fa-IR", { dateStyle: "medium", timeStyle: "medium" }); }
  catch (_) { return String(iso); }
}
async function updateSyncStatusDot() {
  const dot = document.getElementById("syncStatusDot");
  if (!dot) return;
  if (automaticSyncBusy) {
    dot.className = "sync-status-dot syncing";
    dot.title = "در حال همگام‌سازی با سرور؛ برای جزئیات کلیک کنید";
    return;
  }
  if (!navigator.onLine) {
    dot.className = "sync-status-dot offline";
    dot.title = "آفلاین — برای جزئیات و آخرین همگام‌سازی کلیک کنید";
    return;
  }
  try {
    const queue = await AcademyDB.getSyncQueueSummary();
    const pending = Number(queue.pending || 0);
    const conflict = Number(queue.conflict || 0);
    const blocked = Number(queue.blocked || 0);
    const lastAt = await AcademyDB.getSyncMeta("lastFullSyncAt");
    const lastLabel = formatSyncTimeFa(lastAt);
    if (pending === 0 && conflict === 0 && blocked === 0) {
      if (lastAt) {
        dot.className = "sync-status-dot synced";
        dot.title = `صف ارسال خالی است · آخرین همگام‌سازی موفق: ${lastLabel} · برای جزئیات کلیک کنید`;
      } else {
        // صف خالی ولی هنوز هیچ همگام‌سازی موفقی ثبت نشده → ممکن است اطلاعات تیم را نگرفته باشد
        dot.className = "sync-status-dot pending";
        dot.title = "هنوز همگام‌سازی موفقی با سرور ثبت نشده؛ برای جزئیات و همگام‌سازی کلیک کنید";
      }
    } else {
      dot.className = "sync-status-dot pending";
      dot.title = `در انتظار ارسال: ${pending} · تعارض: ${conflict} · متوقف: ${blocked} · آخرین همگام‌سازی: ${lastLabel}`;
    }
  } catch (e) {
    dot.className = "sync-status-dot offline";
    dot.title = "خواندن وضعیت ممکن نشد؛ برای جزئیات کلیک کنید";
  }
}

function renderApp(restoreScrollY = null) {
  if (generationMigrationState) {
    renderGenerationMigrationScreen();
    return;
  }

  app.innerHTML = `
    <header class="topbar">
      <div class="topbar-row">
        <div class="brand">
          <img class="brand-mark-img" src="icons/academy-logo.png" alt="لوگوی آکادمی والیبال کرامتلو">
          <div><h1>آکادمی والیبال کرامتلو</h1><p>نسخه ${toPersianDigits(APP_VERSION)}</p></div>
        </div>
        <div class="topbar-user-actions"><button type="button" class="sync-status-dot offline" id="syncStatusDot" aria-label="وضعیت همگام‌سازی" title="در حال بررسی وضعیت همگام‌سازی"></button><div class="account-menu-wrap"><input type="file" id="headerUserPhotoInput" accept="image/*" hidden><button type="button" class="header-user-photo" id="headerUserPhoto" aria-label="حساب کاربری" aria-expanded="false">${currentUser?.photoDataUrl&&String(currentUser.photoDataUrl).startsWith("data:image/")?`<img src="${currentUser.photoDataUrl}" alt="">`:`<span>${escapeHtml((currentUser?.displayName||currentUser?.username||"ک").trim().slice(0,1))}</span>`}</button><div class="account-dropdown" id="accountDropdown" hidden><div class="account-dropdown-head"><strong>${escapeHtml(currentUser?.displayName||currentUser?.username||"مدیر")}</strong><small>${escapeHtml(currentUser?.username||"")} · ${currentUser?.role==="admin"?"مدیر":"کاربر"}</small></div><button type="button" data-account-action="profile">عملیات حساب کاربری</button><button type="button" data-account-action="photo">تغییر تصویر حساب</button>${currentUser?.photoDataUrl?`<button type="button" data-account-action="savePhotoToDrive">${currentUser.photoDriveFileId&&!currentUser.photoDriveSyncPending?"به‌روزرسانی تصویر در Google Drive":"ذخیره تصویر در Google Drive"}</button>`:""}<button type="button" data-account-action="logout" class="account-logout">خروج از برنامه</button></div><button class="logout-action-proxy" id="logoutBtn" type="button" aria-hidden="true" tabindex="-1"></button></div></div>
      </div>
    </header>
    <main class="content" id="pageContent"></main>
    <div class="font-scale-widget" id="fontScaleWidget" aria-label="تنظیم اندازه نوشته"><span class="font-scale-drag" id="fontScaleDrag" role="button" aria-label="جابجایی دکمه‌های زوم" title="برای جابجایی بکشید">⠿</span><button type="button" id="fontScaleDown" aria-label="کوچک‌تر کردن نوشته" title="کوچک‌تر">−</button><button type="button" id="fontScaleUp" aria-label="بزرگ‌تر کردن نوشته" title="بزرگ‌تر">+</button></div>
    <nav class="bottom-nav" aria-label="منوی اصلی">
      ${navItems.map(n => `<button class="nav-item ${(currentPage===n.id||(currentPage==="messaging"&&n.id==="students"))?"active":""}" data-page="${n.id}"><span class="nav-icon">${n.icon}</span>${n.label}</button>`).join("")}
    </nav>`;
  const syncStatusDot=document.getElementById("syncStatusDot");
  syncStatusDot?.addEventListener("click",()=>{currentPage="syncStatus";renderApp();});
  updateSyncStatusDot();
  const fontScaleKey="karamatloo-font-scale";
  let fontScale=Math.min(130,Math.max(85,Number(localStorage.getItem(fontScaleKey)||100)));
  const applyFontScale=()=>{app.style.setProperty("--ui-font-scale",String(fontScale/100));localStorage.setItem(fontScaleKey,String(fontScale));};
  applyFontScale();
  document.getElementById("fontScaleDown").addEventListener("click",()=>{fontScale=Math.max(85,fontScale-5);applyFontScale();});
  document.getElementById("fontScaleUp").addEventListener("click",()=>{fontScale=Math.min(130,fontScale+5);applyFontScale();});
  const zoomWidget=document.getElementById("fontScaleWidget"), zoomDrag=document.getElementById("fontScaleDrag"), zoomPositionKey="karamatloo-zoom-widget-position";
  try{const saved=JSON.parse(localStorage.getItem(zoomPositionKey)||"null");if(saved&&Number.isFinite(saved.left)&&Number.isFinite(saved.top)){zoomWidget.style.left=`${Math.max(0,Math.min(innerWidth-zoomWidget.offsetWidth,saved.left))}px`;zoomWidget.style.top=`${Math.max(0,Math.min(innerHeight-zoomWidget.offsetHeight,saved.top))}px`;zoomWidget.style.bottom="auto";}}catch{}
  let zoomDragState=null;
  zoomDrag.addEventListener("pointerdown",event=>{if(event.button!==undefined&&event.button!==0)return;const rect=zoomWidget.getBoundingClientRect();zoomDragState={pointerId:event.pointerId,startX:event.clientX,startY:event.clientY,left:rect.left,top:rect.top,moved:false};zoomDrag.setPointerCapture?.(event.pointerId);event.preventDefault();});
  zoomDrag.addEventListener("pointermove",event=>{if(!zoomDragState||event.pointerId!==zoomDragState.pointerId)return;const dx=event.clientX-zoomDragState.startX,dy=event.clientY-zoomDragState.startY;if(Math.abs(dx)+Math.abs(dy)>3)zoomDragState.moved=true;if(!zoomDragState.moved)return;const left=Math.max(0,Math.min(innerWidth-zoomWidget.offsetWidth,zoomDragState.left+dx)),top=Math.max(0,Math.min(innerHeight-zoomWidget.offsetHeight,zoomDragState.top+dy));zoomWidget.style.left=`${left}px`;zoomWidget.style.top=`${top}px`;zoomWidget.style.right="auto";zoomWidget.style.bottom="auto";});
  const finishZoomDrag=event=>{if(!zoomDragState||event.pointerId!==zoomDragState.pointerId)return;if(zoomDragState.moved){const rect=zoomWidget.getBoundingClientRect();localStorage.setItem(zoomPositionKey,JSON.stringify({left:rect.left,top:rect.top}));}zoomDragState=null;};
  zoomDrag.addEventListener("pointerup",finishZoomDrag);zoomDrag.addEventListener("pointercancel",finishZoomDrag);
  const userPhotoInput=document.getElementById("headerUserPhotoInput");
  const accountTrigger=document.getElementById("headerUserPhoto");
  const accountDropdown=document.getElementById("accountDropdown");
  accountTrigger.addEventListener("click",()=>{accountDropdown.hidden=!accountDropdown.hidden;accountTrigger.setAttribute("aria-expanded",String(!accountDropdown.hidden));});
  accountDropdown.querySelectorAll("[data-account-action]").forEach(button=>button.addEventListener("click",()=>{
    const action=button.dataset.accountAction;
    accountDropdown.hidden=true;accountTrigger.setAttribute("aria-expanded","false");
    if(action==="photo")userPhotoInput.click();
    else if(action==="savePhotoToDrive")saveCurrentManagerPhotoToDrive().then(()=>renderApp());
    else if(action==="profile"){currentPage="settings";settingsTab=currentUser?.role==="admin"?"users":"students";renderApp();}
    else if(action==="logout")document.getElementById("logoutBtn")?.click();
  }));
  userPhotoInput.addEventListener("change",async()=>{
    const file=userPhotoInput.files?.[0];if(!file)return;
    try{
      if(!file.type.startsWith("image/"))throw new Error("فایل انتخاب‌شده تصویر نیست.");
      const dataUrl=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(new Error("خواندن تصویر انجام نشد."));reader.onload=()=>{const img=new Image();img.onerror=()=>reject(new Error("بازکردن تصویر ممکن نیست."));img.onload=()=>{const scale=Math.min(1,320/Math.max(img.width,img.height)),canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.round(img.width*scale));canvas.height=Math.max(1,Math.round(img.height*scale));canvas.getContext("2d").drawImage(img,0,0,canvas.width,canvas.height);resolve(canvas.toDataURL("image/jpeg",.72));};img.src=reader.result;};reader.readAsDataURL(file);});
      const updated={...currentUser,photoDataUrl:dataUrl,photoDriveSyncPending:true,updatedAt:new Date().toISOString()};await AcademyDB.put("users",updated);currentUser=updated;
      const driveResult=await saveCurrentManagerPhotoToDrive({quiet:true});
      if(!driveResult.ok)alert(`عکس روی دستگاه ذخیره شد؛ ذخیره در Google Drive انجام نشد. می‌توانید بعداً از منوی حساب دوباره تلاش کنید.\n${driveResult.error||""}`);
      else alert("عکس حساب روی دستگاه و در پوشه خصوصی Google Drive ذخیره شد.");
      renderApp();
    }catch(err){alert(`ذخیره عکس حساب کاربری انجام نشد: ${err.message}`);}finally{userPhotoInput.value="";}
  });
  document.getElementById("logoutBtn").addEventListener("click", async () => {
    await logAction("خروج از برنامه");
    try { await AcademyDB.managerLogout(); } catch (error) { console.warn("Manager session revocation deferred", error); }
    currentUser = null; managerAuthRetryAt = 0; renderLogin("با موفقیت خارج شدید.");
  });
  app.querySelectorAll("[data-page]").forEach(b => b.addEventListener("click", () => {
    currentPage = b.dataset.page; if(currentPage==="finance"){financeTab="overview";financeStudentFilterId=null;} if (currentPage === "attendance") selectedRosterShiftId = null; if (currentPage !== "finance") financeStudentFilterId = null; renderApp();
  }));
  const pagePromise = renderPage();
  if (restoreScrollY !== null) {
    pagePromise.then(() => requestAnimationFrame(() => { if(restoreScrollY === "management-form"){const form=document.querySelector(`#${academyManagementFormOpen}Form`);form?.scrollIntoView({behavior:"auto",block:"start"});}else window.scrollTo(0, restoreScrollY); }));
  }
}

async function removePreStartTuitionCharges(enrollment, firstClassDate, chargeRows) {
  const startMonth=jalaliDateMonth(firstClassDate);
  if(!startMonth) return 0;
  const obsolete=(chargeRows||[]).filter(c=>Number(c.enrollmentId)===Number(enrollment.id)
    && ["first-month","monthly"].includes(String(c.kind||""))
    && String(c.month||"")<startMonth);
  for(const charge of obsolete){
    await AcademyDB.delete("financeCharges",charge.id);
    const index=chargeRows.findIndex(x=>Number(x.id)===Number(charge.id));
    if(index>=0) chargeRows.splice(index,1);
  }
  return obsolete.length;
}

function tuitionEnrollmentWindow(enrollment, shifts, courses) {
  const course=courses.find(c=>Number(c.id)===Number(enrollment.courseId));
  const firstClassDate=enrollment.billingStartDate || enrollmentFirstClassDate(enrollment,shifts,courses);
  const startMonth=jalaliDateMonth(firstClassDate);
  if(!startMonth)return null;
  let endMonth=(enrollment.status==="ended"||enrollment.status==="inactive")?jalaliDateMonth(enrollment.endDate):null;
  if(enrollment.status==="inactive"&&endMonth)endMonth=shiftJalaliMonth(endMonth,-1);
  const courseEndMonth=jalaliDateMonth(course?.endDate);
  if(courseEndMonth&&(!endMonth||courseEndMonth<endMonth))endMonth=courseEndMonth;
  return {startMonth,endMonth,firstClassDate,course};
}
function tuitionEnrollmentForMonth(enrollments,shifts,courses,month) {
  const candidates=[];
  for(const enrollment of enrollments){
    if(enrollment.feePeriod==="session")continue;
    const window=tuitionEnrollmentWindow(enrollment,shifts,courses);
    if(!window||window.startMonth>month||(window.endMonth&&window.endMonth<month))continue;
    candidates.push({enrollment,window});
  }
  // One monthly fee per student/course. When same-course transfers created
  // multiple historical enrollment rows, use the latest eligible row only.
  candidates.sort((a,b)=>String(b.window.firstClassDate||"").localeCompare(String(a.window.firstClassDate||""))||Number(b.enrollment.id)-Number(a.enrollment.id));
  return candidates[0]||null;
}
function hasTuitionChargeForStudentCourseMonth(charges,studentId,courseId,month) {
  return charges.some(charge=>Number(charge.studentId)===Number(studentId)
    &&Number(charge.courseId)===Number(courseId)
    &&String(charge.month||"")===String(month)
    &&["first-month","monthly"].includes(String(charge.kind||"")));
}
function duplicateMonthlyTuitionChargeGroups(charges) {
  const groups=new Map();
  for(const charge of charges){
    if(!["first-month","monthly"].includes(String(charge.kind||"")))continue;
    const key=`${Number(charge.studentId)}:${Number(charge.courseId)}:${String(charge.month||"")}`;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(charge);
  }
  return [...groups.values()].filter(group=>group.length>1
    &&group.every(charge=>Number(charge.amount||0)===Number(group[0].amount||0)));
}
async function removeDuplicateMonthlyTuitionCharges(charges) {
  const groups=duplicateMonthlyTuitionChargeGroups(charges);
  if(!groups.length)return {removed:0,updatedPayments:0};
  const payments=await AcademyDB.getAll("payments");
  let removed=0,updatedPayments=0;
  for(const group of groups){
    // Keep the oldest invoice ID as the canonical debt record. Repoint payments
    // before deleting duplicate invoices so no payment record is orphaned.
    group.sort((a,b)=>Number(a.id)-Number(b.id));
    const keeper=group[0];
    for(const duplicate of group.slice(1)){
      for(const payment of payments.filter(item=>Number(item.chargeId)===Number(duplicate.id))){
        await AcademyDB.put("payments",{...payment,chargeId:Number(keeper.id),updatedAt:new Date().toISOString(),deduplicatedFromChargeId:Number(duplicate.id)});
        updatedPayments++;
      }
      await AcademyDB.delete("financeCharges",duplicate.id);
      removed++;
    }
  }
  if(removed&&typeof logAction==="function"){
    await logAction("حذف صورتحساب‌های تکراری شهریه",`${removed} صورتحساب تکراری حذف شد؛ ${updatedPayments} پرداخت به صورتحساب اصلی منتقل شد.`);
  }
  return {removed,updatedPayments};
}
async function ensureMonthlyTuitionCharges() {
  const [enrollments, shifts, courses, loadedCharges] = await Promise.all([
    AcademyDB.getAll("enrollments"), AcademyDB.getAll("shifts"), AcademyDB.getAll("courses"), AcademyDB.getAll("financeCharges")
  ]);
  // Repair only unambiguous exact-amount duplicates. Different-amount records
  // are left untouched for review; payment records are retained and relinked.
  await removeDuplicateMonthlyTuitionCharges(loadedCharges);
  const existingCharges=(await AcademyDB.getAll("financeCharges"));
  const currentMonth=jalaliMonthKey();
  const groups=new Map();
  for(const enrollment of enrollments){
    if(enrollment.feePeriod==="session")continue;
    const window=tuitionEnrollmentWindow(enrollment,shifts,courses);
    if(!window||window.startMonth>currentMonth)continue;
    let month=window.startMonth,guard=0;
    while(month<=currentMonth&&(!window.endMonth||month<=window.endMonth)&&guard++<180){
      const key=`${Number(enrollment.studentId)}:${Number(enrollment.courseId)}:${month}`;
      if(!groups.has(key))groups.set(key,{studentId:Number(enrollment.studentId),courseId:Number(enrollment.courseId),month});
      month=shiftJalaliMonth(month,1);
    }
  }
  let created=0;
  for(const group of groups.values()){
    if(hasTuitionChargeForStudentCourseMonth(existingCharges,group.studentId,group.courseId,group.month))continue;
    const selected=tuitionEnrollmentForMonth(enrollments.filter(en=>Number(en.studentId)===group.studentId&&Number(en.courseId)===group.courseId),shifts,courses,group.month);
    if(!selected)continue;
    const {enrollment,window}=selected;
    const first=group.month===window.startMonth;
    const amount=Number(first&&enrollment.firstMonthFee!==undefined&&enrollment.firstMonthFee!==null&&enrollment.firstMonthFee!==""?enrollment.firstMonthFee:enrollment.monthlyFee);
    if(!Number.isFinite(amount)||amount<0)continue;
    const record={studentId:group.studentId,enrollmentId:Number(enrollment.id),courseId:group.courseId,month:group.month,amount,kind:first?"first-month":"monthly",description:first?"شهریه ماه اول":"شهریه ماهانه",createdAt:new Date().toISOString(),createdBy:currentUser?.username||""};
    await AcademyDB.add("financeCharges",record);
    existingCharges.push(record);created++;
  }
  return created;
}


async function renderSyncTrail(host) {
  const stageLabel = (stages = {}, key) => {
    const v = stages[key];
    if (v === true) return "بله";
    if (v === false || v === "no") return "خیر";
    if (v === "unknown") return "نامشخص";
    return "—";
  };
  const statusFa = (s) => ({
    pending: "در صف ارسال", blocked: "متوقف (ارجاع ناقص)", accepted: "روی سرور پذیرفته شد",
    conflict: "تعارض — روی سرور اعمال نشد", superseded: "با نسخه جدیدتر سرور جایگزین شد",
    resolved: "تعارض حل شد", pulled: "از سرور روی این دستگاه اعمال شد"
  }[s] || s || "—");

  host.innerHTML = `
    <div class="page-heading">
      <div><h2>مسیر تغییرات</h2><div class="muted-note">از این دستگاه تا سرور — و دریافت از سرور روی این دستگاه</div></div>
      <button type="button" class="back-button" id="syncTrailBack">بازگشت</button>
    </div>
    <section class="panel">
      <p class="muted-note">برای هر تغییر می‌بینید آیا روی دستگاه ثبت شده، در صف است، به سرور رسیده و روی سرور اعمال شده. وضعیت دستگاه‌های دیگر فقط بعد از همگام‌سازی آن‌ها مشخص می‌شود.</p>
      <div class="button-row" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
        <button type="button" class="secondary-button" id="syncTrailRefresh">تازه‌سازی</button>
        <button type="button" class="secondary-button" id="syncTrailRebuild">بازسازی از صف این دستگاه</button>
        <button type="button" class="secondary-button" id="syncTrailOpenStatus">وضعیت همگام‌سازی</button>
      </div>
      <div id="syncTrailList" class="record-list" style="margin-top:12px"><p class="muted-note">در حال بارگذاری...</p></div>
    </section>`;
  host.querySelector("#syncTrailBack").addEventListener("click", () => { currentPage = "syncStatus"; renderApp(); });
  host.querySelector("#syncTrailOpenStatus").addEventListener("click", () => { currentPage = "syncStatus"; renderApp(); });
  const list = host.querySelector("#syncTrailList");
  const paint = async () => {
    try {
      let rows = await AcademyDB.getSyncTrail(150);
      if (!rows.length) {
        await AcademyDB.rebuildSyncTrailFromOutbox();
        rows = await AcademyDB.getSyncTrail(150);
      }
      if (!rows.length) {
        list.innerHTML = `<p class="empty-state">هنوز مسیری ثبت نشده. پس از ثبت تغییر و همگام‌سازی، اینجا پر می‌شود.</p>`;
        return;
      }
      list.innerHTML = rows.map(row => {
        const st = row.stages || {};
        const dir = row.direction === "in" ? "ورود از سرور" : "خروج از این دستگاه";
        const when = String(row.updatedAt || row.createdAt || "").replace("T", " ").slice(0, 19);
        return `<article class="record-row" style="flex-direction:column;align-items:stretch;gap:6px">
          <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">
            <strong>${escapeHtml(row.label || row.store || "تغییر")}</strong>
            <span class="status">${escapeHtml(statusFa(row.status))}</span>
          </div>
          <small class="muted-note">${escapeHtml(dir)} · ${escapeHtml(when)}</small>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 12px;font-size:.9em">
            <span>روی این دستگاه ثبت شد: <strong>${stageLabel(st,"onDevice")}</strong></span>
            <span>در صف ارسال: <strong>${stageLabel(st,"queued")}</strong></span>
            <span>به سرور ارسال شد: <strong>${stageLabel(st,"sentToServer")}</strong></span>
            <span>روی سرور اعمال شد: <strong>${stageLabel(st,"appliedOnServer")}</strong></span>
            <span>روی این دستگاه از سرور: <strong>${stageLabel(st,"appliedOnThisDevice")}</strong></span>
            <span>روی دستگاه‌های دیگر: <strong>${stageLabel(st,"appliedOnOtherDevices")}</strong></span>
          </div>
          ${row.detail ? `<small class="muted-note">${escapeHtml(row.detail)}</small>` : ""}
          <small class="muted-note" dir="ltr">${escapeHtml(String(row.store||""))} · ${escapeHtml(String(row.operation||""))} · ${escapeHtml(String(row.eventId||"").slice(0,12))}…</small>
        </article>`;
      }).join("");
    } catch (error) {
      list.innerHTML = `<p class="form-error">${escapeHtml(error.message || String(error))}</p>`;
    }
  };
  host.querySelector("#syncTrailRefresh").addEventListener("click", paint);
  host.querySelector("#syncTrailRebuild").addEventListener("click", async () => {
    list.innerHTML = `<p class="muted-note">در حال بازسازی از صف...</p>`;
    try { await AcademyDB.rebuildSyncTrailFromOutbox(); await paint(); }
    catch (e) { list.innerHTML = `<p class="form-error">${escapeHtml(e.message || String(e))}</p>`; }
  });
  await paint();
}

async function renderSyncStatus(host) {
  host.innerHTML = `
    <div class="page-heading">
      <div><h2>وضعیت همگام‌سازی</h2><div class="muted-note">آیا این دستگاه با تیم به‌روز است؟ آخرین همگام‌سازی کی بوده؟</div></div>
      <button type="button" class="back-button" id="syncStatusBack">بازگشت</button>
    </div>
    <section class="panel">
      <h3 id="syncLiveState">در حال بررسی وضعیت...</h3>
      <p class="muted-note" id="syncLiveMessage">اطلاعات این دستگاه در حال خواندن است.</p>
      <div id="syncFreshnessBox" class="muted-note" style="margin-top:10px;padding:10px;border-radius:8px;background:rgba(0,0,0,.04)"></div>
      <div class="sync-status-stats" id="syncStatusStats" style="margin-top:12px">
        <div class="sync-stat"><strong>—</strong><span>در انتظار ارسال</span></div>
        <div class="sync-stat"><strong>—</strong><span>تأییدشده</span></div>
        <div class="sync-stat"><strong>—</strong><span>تعارض</span></div>
        <div class="sync-stat"><strong>—</strong><span>متوقف</span></div>
      </div>
      <div class="button-row" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">
        <button type="button" class="primary-button" id="syncStatusRefresh">به‌روزرسانی آمار</button>
        <button type="button" class="secondary-button" id="syncStatusRun">همگام‌سازی اکنون</button>
        <button type="button" class="secondary-button" id="syncStatusOpenBackup">رفتن به تنظیمات همگام‌سازی</button>
        <button type="button" class="secondary-button" id="syncStatusOpenTrail">مسیر تغییرات (رهگیری)</button>
      </div>
      <p class="muted-note" id="syncStatusLast" role="status" style="margin-top:12px">هنوز گزارشی در این صفحه ثبت نشده است.</p>
    </section>`;
  host.querySelector("#syncStatusBack").addEventListener("click", () => { currentPage = "home"; renderApp(); });
  host.querySelector("#syncStatusOpenBackup").addEventListener("click", () => { currentPage = "backup"; renderApp(); });
  host.querySelector("#syncStatusOpenTrail")?.addEventListener("click", () => { currentPage = "syncTrail"; renderApp(); });
  const state = host.querySelector("#syncLiveState");
  const message = host.querySelector("#syncLiveMessage");
  const freshness = host.querySelector("#syncFreshnessBox");
  const stats = host.querySelector("#syncStatusStats");
  const last = host.querySelector("#syncStatusLast");
  const runButton = host.querySelector("#syncStatusRun");
  const refresh = async () => {
    try {
      const q = await AcademyDB.getSyncQueueSummary();
      const items = [["pending","در انتظار ارسال"],["accepted","تأییدشده"],["conflict","تعارض"],["blocked","متوقف"],["resolved","حل‌شده"],["superseded","جایگزین‌شده"]];
      stats.innerHTML = items.map(([key,label]) => `<div class="sync-stat"><strong>${toPersianDigits(Number(q[key]||0))}</strong><span>${label}</span></div>`).join("");

      const lastAt = await AcademyDB.getSyncMeta("lastFullSyncAt");
      const summary = await AcademyDB.getSyncMeta("lastSyncSummary");
      const pullCursor = Number(await AcademyDB.getSyncMeta("pullCursor")) || 0;
      const serverCursor = Number(await AcademyDB.getSyncMeta("lastKnownServerCursor")) || 0;
      const endpoint = await AcademyDB.getSyncEndpoint();
      let managerSession = null;
      let apiEnabled = null;
      let authNote = "";
      try {
        managerSession = await AcademyDB.getManagerSession();
        if (managerSession && currentUser && String(managerSession.managerId) === String(currentUser.uid)) {
          const st = await AcademyDB.getManagerAuthStatus();
          apiEnabled = st.apiEnabled === true;
        } else {
          authNote = "نشست مدیر مرکزی روی این دستگاه برقرار نیست؛ تا ورود مدیر، دریافت اطلاعات تیم انجام نمی‌شود.";
        }
      } catch (authErr) {
        authNote = `بررسی دسترسی سرور: ${authErr?.message || authErr}`;
      }

      const queueBusy = Number(q.pending||0) + Number(q.conflict||0) + Number(q.blocked||0) > 0;
      const ageMs = lastAt ? (Date.now() - Date.parse(String(lastAt))) : null;
      const ageHours = ageMs != null && Number.isFinite(ageMs) ? ageMs / 3600000 : null;
      const looksStale = !lastAt || (ageHours != null && ageHours > 12);

      // توضیح شفاف برای مدیر
      const lines = [];
      lines.push(`آخرین همگام‌سازی موفق این دستگاه با سرور: <strong>${escapeHtml(formatSyncTimeFa(lastAt))}</strong>`);
      if (summary && typeof summary === "object") {
        lines.push(`در آن نوبت: ارسال ${toPersianDigits(summary.pushed||0)} · دریافت ${toPersianDigits(summary.pulled||0)} · تعارض ${toPersianDigits(summary.conflicted||0)} · جایگزین‌شده ${toPersianDigits(summary.superseded||0)}`);
      }
      lines.push(`نشانگر دریافت این دستگاه: ${toPersianDigits(pullCursor)}${serverCursor ? ` · آخرین نشانگر شناخته‌شده سرور: ${toPersianDigits(serverCursor)}` : ""}`);
      if (!endpoint) lines.push("نشانی سرویس همگام‌سازی تنظیم نشده است.");
      if (authNote) lines.push(authNote);
      if (apiEnabled === false) lines.push("<strong>API همگام‌سازی روی سرور خاموش است</strong>؛ هیچ دستگاهی داده جدید نمی‌فرستد و نمی‌گیرد.");
      if (apiEnabled === true) lines.push("API همگام‌سازی روی سرور روشن است.");
      if (!lastAt) {
        lines.push("<strong>نتیجه:</strong> این دستگاه هنوز یک همگام‌سازی موفق ثبت نکرده است. ممکن است هنرجوها و تغییرات تیم را ندیده باشید — دکمه «همگام‌سازی اکنون» را بزنید.");
      } else if (looksStale) {
        lines.push("<strong>نتیجه:</strong> از آخرین همگام‌سازی موفق بیش از ۱۲ ساعت گذشته؛ برای دیدن تغییرات شب گذشته حتماً یک‌بار همگام‌سازی کنید.");
      } else if (queueBusy) {
        lines.push("<strong>نتیجه:</strong> صف این دستگاه هنوز موارد باز دارد؛ تا ارسال/حل آن‌ها کامل نشود وضعیت کاملاً تمیز نیست.");
      } else {
        lines.push("<strong>نتیجه:</strong> صف ارسال این دستگاه خالی است و اخیراً با سرور همگام شده. اگر هنرجوی جدید هنوز نیست، یا روی دستگاه مبدأ ارسال نشده یا API آن موقع خاموش بوده است.");
      }
      freshness.innerHTML = lines.map(x => `<div style="margin:4px 0">${x}</div>`).join("");

      if (!navigator.onLine) {
        state.textContent = "دستگاه آفلاین است";
        message.textContent = "تغییرات محلی محفوظ‌اند؛ برای گرفتن هنرجوهای جدید تیم باید آنلاین شوید و همگام‌سازی کنید.";
      } else if (automaticSyncBusy) {
        state.textContent = "همگام‌سازی در حال انجام است";
        message.textContent = "در حال ارسال تغییرات این دستگاه و دریافت تغییرات سایر دستگاه‌ها.";
      } else if (apiEnabled === false) {
        state.textContent = "API سرور خاموش است";
        message.textContent = "تا وقتی API روشن نشود، دو هنرجوی اضافه‌شده روی دستگاه‌های دیگر به اینجا نمی‌رسند.";
      } else if (!lastAt) {
        state.textContent = "این دستگاه هنوز با سرور همگام نشده";
        message.textContent = "نقطه سبز/قرمز فقط صف ارسال محلی را نشان می‌دهد. برای دیدن تغییرات تیم، «همگام‌سازی اکنون» را بزنید.";
      } else if (looksStale) {
        state.textContent = "همگام‌سازی این دستگاه قدیمی است";
        message.textContent = `آخرین موفقیت: ${formatSyncTimeFa(lastAt)}. احتمال دارد تغییرات شب گذشته هنوز روی این دستگاه نیامده باشند.`;
      } else if (queueBusy) {
        state.textContent = "موارد باز در صف این دستگاه";
        message.textContent = "ارسال در انتظار، تعارض یا توقف وجود دارد؛ آمار بالا را ببینید.";
      } else {
        state.textContent = "این دستگاه از نظر صف ارسال به‌روز است";
        message.textContent = `آخرین همگام‌سازی موفق: ${formatSyncTimeFa(lastAt)}. اگر موردی را نمی‌بینید، روی دستگاه مبدأ همگام‌سازی و روشن بودن API را بررسی کنید.`;
      }
      last.textContent = `آخرین بررسی این صفحه: ${new Date().toLocaleString("fa-IR")}`;
      runButton.disabled = !navigator.onLine || automaticSyncBusy;
      updateSyncStatusDot();
    } catch (error) {
      state.textContent = "خواندن وضعیت ناموفق بود";
      message.textContent = String(error?.message || error);
    }
  };
  host.querySelector("#syncStatusRefresh").addEventListener("click", refresh);
  runButton.addEventListener("click", async () => {
    if (automaticSyncBusy) { message.textContent = "همگام‌سازی دیگری در حال اجراست."; return; }
    if (!navigator.onLine) { message.textContent = "اتصال اینترنت برقرار نیست؛ اطلاعات محلی محفوظ است."; return; }
    runButton.disabled = true;
    state.textContent = "همگام‌سازی در حال انجام است";
    message.textContent = "در حال ارسال تغییرات این دستگاه و دریافت تغییرات سایر دستگاه‌ها...";
    try {
      await runAutomaticSync();
      await refresh();
      const lastAt = await AcademyDB.getSyncMeta("lastFullSyncAt");
      last.textContent = lastAt
        ? `همگام‌سازی درخواست شد. آخرین موفقیت ثبت‌شده: ${formatSyncTimeFa(lastAt)}`
        : "درخواست همگام‌سازی پایان یافت؛ اگر موفقیت ثبت نشد، پیام خطا یا خاموش بودن API را در تنظیمات همگام‌سازی ببینید.";
    } catch (error) {
      message.textContent = `همگام‌سازی انجام نشد: ${error?.message || error}`;
    } finally { runButton.disabled = false; }
  });
  await refresh();
}

async function renderPage() {
  const host = document.getElementById("pageContent");
  // Keep support and sync-status screens responsive; monthly billing work is not needed there.
  let monthlyChargeWarning="";
  if (currentPage !== "backup" && currentPage !== "syncStatus" && currentPage !== "syncTrail") {
    try{await ensureMonthlyTuitionCharges();}catch(error){monthlyChargeWarning=error?.message||"صدور خودکار صورتحساب ماهانه انجام نشد.";console.error("Monthly invoice generation failed:",error);}
  }
  if (currentPage === "syncTrail") {
    await renderSyncTrail(host);
    return;
  }
  if (currentPage === "syncStatus") {
    await renderSyncStatus(host);
  } else if (currentPage === "home") {
    const [shifts, courses, venues, sessions, enrollments, allAttendance, allStudents] = await Promise.all([
      AcademyDB.getAll("shifts"), AcademyDB.getAll("courses"), AcademyDB.getAll("venues"),
      AcademyDB.getAll("sessions"), AcademyDB.getAll("enrollments"), AcademyDB.getAll("attendance"), AcademyDB.getAll("students")
    ]);
    const today=new Date();
    const todayKey=jalaliKey(today);
    const activeEnrollments=enrollments;
    const shiftIdsForHome=en=>Array.isArray(en.shiftIds)&&en.shiftIds.length?en.shiftIds.map(Number):(en.shiftId!=null?[Number(en.shiftId)]:[]);
    const scheduledTodayShifts=shifts.filter(sh=>{
      // شیفت حذف‌شده یا غیرفعال (مثلاً بعد از تغییر سالن) در لیست امروز نیاید
      if(sh.deletedAt || sh.status==="inactive" || sh.status==="paused")return false;
      if(!shiftOccursOn(sh,today))return false;
      const course=courses.find(c=>Number(c.id)===Number(sh.courseId));
      if(course && (course.deletedAt || (course.status && course.status!=="active")))return false;
      const venue=venues.find(v=>Number(v.id)===Number(sh.venueId));
      if(venue && venue.deletedAt)return false;
      return courseIncludesDate(course,today);
    });
    const todayShifts=scheduledTodayShifts.filter(sh=>{
      const course=courses.find(c=>Number(c.id)===Number(sh.courseId));
      // بدون هنرجوی واجد شرایط امروز نمایش داده نشود (شیفت خالی/غیرفعال عملی)
      const eligibleIds=new Set(activeEnrollments.filter(en=>shiftIdsForHome(en).includes(Number(sh.id))&&enrollmentAllowsAttendance(en,sh,course,todayKey)).map(en=>Number(en.studentId)));
      if(!eligibleIds.size)return false;
      const session=sessions.find(x=>Number(x.shiftId)===Number(sh.id)&&x.date===todayKey&&x.status!=="cancelled");
      if(!session)return true;
      const recordedIds=new Set(allAttendance.filter(a=>Number(a.sessionId)===Number(session.id)&&a.studentId!=null&&a.status!=="unmarked").map(a=>Number(a.studentId)));
      return [...eligibleIds].some(id=>!recordedIds.has(id));
    }).sort((a,b)=>String(a.startTime||"").localeCompare(String(b.startTime||"")));
    const studentByIdHome=new Map(allStudents.map(st=>[Number(st.id),st]));
    const allChargesHome=await AcademyDB.getAll("financeCharges");
    const allPaymentsHome=await AcademyDB.getAll("payments");
    const allocationsByStudentHome=new Map();
    for(const student of allStudents){
      const sid=Number(student.id);
      const studentCharges=allChargesHome.filter(ch=>Number(ch.studentId)===sid);
      const studentPayments=allPaymentsHome.filter(pay=>Number(pay.studentId)===sid || (pay.studentId==null && studentCharges.some(ch=>Number(ch.id)===Number(pay.chargeId))));
      allocationsByStudentHome.set(sid,allocateStudentPayments(studentCharges,studentPayments));
    }
    const todayShiftIds=new Set(scheduledTodayShifts.map(sh=>Number(sh.id)));
    const overdueCutoffMonth=shiftJalaliMonth(todayKey.slice(0,7),-1);
    const todayStudentIds=new Set();
    activeEnrollments.forEach(en=>{
      const ids=enrollmentShiftIds(en);
      const eligibleToday=scheduledTodayShifts.some(sh=>ids.includes(Number(sh.id))&&enrollmentAllowsAttendance(en,sh,courses.find(c=>Number(c.id)===Number(sh.courseId)),todayKey));
      if(eligibleToday)todayStudentIds.add(Number(en.studentId));
    });
    const todaySessionIds=new Set(sessions.filter(se=>se.date===todayKey&&se.status!=="cancelled").map(se=>Number(se.id)));
    const todayAttendanceRows=allAttendance.filter(a=>todaySessionIds.has(Number(a.sessionId))&&a.studentId!=null);
    const todayPresentCount=todayAttendanceRows.filter(a=>a.status==="present"||a.status==="late").length;
    const todayAbsentCount=todayAttendanceRows.filter(a=>a.status==="absent").length;
    const todayRecordedCount=todayAttendanceRows.filter(a=>a.status!=="unmarked").length;
    const todayDebtorRows=[];
    for(const studentId of todayStudentIds){
      const st=studentByIdHome.get(studentId); if(!st)continue;
      const paidMap=allocationsByStudentHome.get(studentId)||new Map();
      const dueCharges=allChargesHome.filter(ch=>Number(ch.studentId)===studentId&&String(ch.month||"")<=overdueCutoffMonth&&Math.max(0,Number(ch.amount||0)-(paidMap.get(Number(ch.id))||0))>0);
      if(!dueCharges.length)continue;
      const monthMap=new Map();
      dueCharges.forEach(ch=>monthMap.set(ch.month,(monthMap.get(ch.month)||0)+Math.max(0,Number(ch.amount||0)-(paidMap.get(Number(ch.id))||0))));
      const studentCarryovers=allPaymentsHome.filter(p=>Number(p.studentId)===studentId&&p.isCarryoverCredit);
      const hasCashPayment=allPaymentsHome.some(p=>Number(p.studentId)===studentId&&!p.isCarryoverCredit&&Number(p.amount||0)>0);
      const pendingAmount=studentCarryovers.filter(p=>p.creditPolicy==="keep-credit"||(p.creditPolicy==="first-payment"&&!p.creditReleased&&!hasCashPayment)).reduce((n,p)=>n+Number(p.amount||0),0);
      const due=Math.max(0,[...monthMap.values()].reduce((a,b)=>a+b,0)-pendingAmount);
      if(due>0)todayDebtorRows.push({student:st,due,months:[...monthMap.entries()].sort((a,b)=>String(a[0]).localeCompare(String(b[0])))});
    }
    todayDebtorRows.sort((a,b)=>b.due-a.due);
    const todayDebtorTotal=todayDebtorRows.reduce((n,x)=>n+x.due,0);
    const todayDebtorsHtml=todayDebtorRows.length?todayDebtorRows.map(x=>`<article class="record-row"><strong>${escapeHtml(fullName(x.student))} · ${escapeHtml(x.student.code||"")}</strong><small>بدهی: <b>${moneyLabel(x.due)}</b></small><small>${x.months.map(([m,v])=>`${escapeHtml(m==="0000/00"?"بدهی انتقالی":jalaliMonthLabel(m))}: ${moneyLabel(v)}`).join(" · ")}</small></article>`).join(""):`<p class="empty-state">هنرجوی بدهکاری در شیفت‌های امروز وجود ندارد.</p>`;
    // At the scheduled end of a session, finalize any enrolled student who was never marked present.
    for(const se of sessions.filter(x=>x.date===todayKey&&x.status!=="cancelled")){
      const sh=shifts.find(x=>Number(x.id)===Number(se.shiftId)); if(!sh)continue;
      const endParts=String(sh.endTime||"00:00").split(":").map(Number);
      if(new Date().getHours()*60+new Date().getMinutes()<endParts[0]*60+endParts[1])continue;
      const enrolledIds=new Set();
      activeEnrollments.filter(en=>{
        const ids=Array.isArray(en.shiftIds)&&en.shiftIds.length?en.shiftIds.map(Number):(en.shiftId!=null?[Number(en.shiftId)]:[]);
        return ids.includes(Number(sh.id))&&enrollmentAllowsAttendance(en,sh,courses.find(c=>Number(c.id)===Number(sh.courseId)),todayKey)&&(!en.endDate||String(en.endDate)>=todayKey);
      }).forEach(en=>enrolledIds.add(Number(en.studentId)));
      for(const sid of enrolledIds){
        const st=studentByIdHome.get(sid); if(!st||st.status==="inactive")continue;
        const existing=allAttendance.find(a=>Number(a.sessionId)===Number(se.id)&&Number(a.studentId)===sid);
        if(existing&&existing.status!=="unmarked")continue;
        if(existing){existing.status="absent";existing.updatedAt=new Date().toISOString();await AcademyDB.put("attendance",existing);}
        else {const enrollment=activeEnrollments.find(en=>Number(en.studentId)===sid&&shiftIdsForHome(en).includes(Number(sh.id))&&enrollmentAllowsAttendance(en,sh,courses.find(c=>Number(c.id)===Number(sh.courseId)),todayKey));const course=courses.find(c=>Number(c.id)===Number(sh.courseId));const venue=venues.find(v=>Number(v.id)===Number(sh.venueId));const newId=await AcademyDB.add("attendance",{sessionId:se.id,shiftId:Number(sh.id),date:todayKey,studentId:sid,type:"enrolled",status:"absent",...attendanceHistorySnapshot(enrollment,sh,course,venue),createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});allAttendance.push({id:newId,sessionId:se.id,shiftId:Number(sh.id),date:todayKey,studentId:sid,type:"enrolled",status:"absent"});}
      }
    }
    const followupSessions=sessions.filter(se=>se.date===todayKey && se.status!=="cancelled").map(se=>{
      const sh=shifts.find(x=>Number(x.id)===Number(se.shiftId));
      if(!sh)return null;
      const absentRows=allAttendance.filter(a=>Number(a.sessionId)===Number(se.id)&&a.studentId!=null&&a.status==="absent");
      return {session:se,shift:sh,rows:absentRows};
    }).filter(x=>x&&x.rows.length);
    const followupHtml=followupSessions.length?followupSessions.map(item=>{
      const sh=item.shift, course=courses.find(c=>Number(c.id)===Number(sh.courseId)), venue=venues.find(v=>Number(v.id)===Number(sh.venueId));
      const nowMinutes=new Date().getHours()*60+new Date().getMinutes(); const endParts=String(sh.endTime||"00:00").split(":").map(Number); const shiftEnded=nowMinutes>=endParts[0]*60+endParts[1];
      return `<div class="panel" style="margin:10px 0"><strong>${escapeHtml(course?.name||"دوره نامشخص")} · ${escapeHtml(venue?.name||"سالن نامشخص")} · ${toPersianDigits(sh.startTime||"")} تا ${toPersianDigits(sh.endTime||"")}</strong><div class="record-list" style="margin-top:8px">${item.rows.map(a=>{const st=studentByIdHome.get(Number(a.studentId));return `<div class="record-row"><div><strong>${escapeHtml(st?fullName(st):"هنرجوی نامشخص")}</strong><small>${shiftEnded?"غیبت نهایی":"غیبت موقت تا پایان شیفت"} · ${escapeHtml(a.date||todayKey)}</small></div><button class="small-primary" data-late-attendance="${a.id}">ثبت ورود با تأخیر</button></div>`}).join("")}</div></div>`;
    }).join(""):`<p class="empty-state">در حال حاضر غیبت ثبت‌شده‌ای برای پیگیری وجود ندارد.</p>`;
    const todayShiftCards=todayShifts.length?todayShifts.map(sh=>{
      const course=courses.find(c=>Number(c.id)===Number(sh.courseId));
      const venue=venues.find(v=>Number(v.id)===Number(sh.venueId));
      const studentIds=new Set(activeEnrollments.filter(en=>shiftIdsForHome(en).includes(Number(sh.id))&&enrollmentAllowsAttendance(en,sh,course,todayKey)).map(en=>Number(en.studentId)));
      const count=studentIds.size;
      const session=sessions.find(x=>Number(x.shiftId)===Number(sh.id)&&x.date===todayKey);
      const state=session?.status==="cancelled"?"جلسه لغو شده":session?"جلسه ثبت شده":"برنامه امروز";
      return `<article class="today-shift-card"><div class="today-shift-info"><strong>${escapeHtml(sh.startTime||"--:--")} تا ${escapeHtml(sh.endTime||"--:--")}</strong><span>${escapeHtml(sh.name||"شیفت والیبال")} · ${escapeHtml(venue?.name||"سالن نامشخص")}</span><small>${escapeHtml(course?.name||"دوره نامشخص")} · ${toPersianDigits(count)} هنرجو · ${state}</small></div><button type="button" class="small-primary" data-start-shift="${sh.id}">حضور و غیاب</button></article>`;
    }).join(""):`<p class="empty-state">برای امروز شیفتی در برنامه هفتگی ثبت نشده است.</p>`;
    const homeWelcomeName=(currentUser?.displayName && String(currentUser.displayName).trim()) || currentUser?.username || "مدیر";
    host.innerHTML = `
      <div class="home-welcome-row"><p class="welcome">${escapeHtml(homeWelcomeName)}، خوش آمدید</p><button class="reminder-bell" id="reminderBell" aria-label="بدهکاران شیفت‌های امروز">🔔<span class="reminder-count">${toPersianDigits(todayDebtorRows.length)}</span></button></div>
      <section class="home-stats-grid" aria-label="خلاصه امروز">
        <article class="home-stat"><small>شیفت‌های برنامه‌ریزی‌شده</small><strong>${toPersianDigits(scheduledTodayShifts.length)}</strong></article>
        <article class="home-stat"><small>هنرجویان دارای کلاس</small><strong>${toPersianDigits(todayStudentIds.size)}</strong></article>
        <article class="home-stat"><small>ثبت حضور و تأخیر</small><strong>${toPersianDigits(todayPresentCount)}</strong></article>
        <article class="home-stat"><small>غیبت ثبت‌شده</small><strong>${toPersianDigits(todayAbsentCount)}</strong></article>
      </section>
      <p class="home-attendance-progress muted-note">وضعیت ثبت حضور و غیاب: ${toPersianDigits(todayRecordedCount)} رکورد ثبت‌شده از ${toPersianDigits(todayAttendanceRows.length)} رکورد جلسه‌های امروز</p>
      <section class="panel today-debtors-panel" id="todayDebtorsPanel" hidden><div class="today-shifts-heading"><div><h2>بدهکاران شیفت‌های امروز</h2><p class="muted-note">${toPersianDigits(todayDebtorRows.length)} هنرجو · مجموع بدهی ${moneyLabel(todayDebtorTotal)}</p></div></div><div class="record-list">${todayDebtorsHtml}</div></section>
      <section class="panel today-shifts-panel">
        <div class="today-shifts-heading"><div><h2>شیفت‌های امروز</h2><p class="muted-note">${escapeHtml(formatJalaliDate(today,true))}</p></div><span class="roster-count">${toPersianDigits(todayShifts.length)} شیفت</span></div>
        <div class="today-shift-list">${todayShiftCards}</div>
      </section>
      <section class="panel"><div class="today-shifts-heading"><div><h2>پیگیری غیبت‌های امروز</h2><p class="muted-note">در صورت ورود هنرجو، وضعیت او را همین‌جا به «تأخیر» تغییر دهید.</p></div></div>${followupHtml}</section>
`;
    host.querySelectorAll("[data-report-mode]").forEach(btn=>btn.addEventListener("click",()=>{reportPresetType=btn.dataset.reportMode;currentPage="reports";renderApp();}));
    host.querySelectorAll("[data-start-shift]").forEach(btn=>btn.addEventListener("click",()=>{
      selectedRosterShiftId=Number(btn.dataset.startShift); selectedAttendanceDate=todayKey; currentPage="attendance"; renderApp();
    }));
    host.querySelectorAll("[data-late-attendance]").forEach(btn=>btn.addEventListener("click",async()=>{
      const id=Number(btn.dataset.lateAttendance); const rows=await AcademyDB.getAll("attendance"); const rec=rows.find(x=>Number(x.id)===id); if(!rec)return;
      rec.status="late"; rec.updatedAt=new Date().toISOString(); await AcademyDB.put("attendance",rec);
      // Keep per-session tuition consistent when this student is billed by attendance.
      const ens=await AcademyDB.getAll("enrollments"); const recShift=await AcademyDB.get("shifts",Number(rec.shiftId)); const recCourse=recShift?await AcademyDB.get("courses",Number(recShift.courseId)):null; const en=ens.find(x=>Number(x.studentId)===Number(rec.studentId)&&enrollmentActiveOnDate(x,rec.date)&&x.feePeriod==="session"&&enrollmentShiftIds(x).includes(Number(rec.shiftId))&&enrollmentAllowsAttendance(x,recShift,recCourse,rec.date));
      if(en&&Number(en.sessionFee)>0){const charges=await AcademyDB.getAll("financeCharges");if(!charges.some(ch=>Number(ch.attendanceId)===id))await AcademyDB.add("financeCharges",{studentId:Number(rec.studentId),enrollmentId:Number(en.id),courseId:Number(en.courseId),attendanceId:id,date:rec.date,month:jalaliDateMonth(rec.date),amount:Number(en.sessionFee),kind:"session",description:`شهریه جلسه حضور · ${rec.date}`,createdAt:new Date().toISOString(),createdBy:currentUser?.username||""});}
      await logAction("اصلاح غیبت به ورود با تأخیر",`${rec.studentId} · ${rec.date}`); renderApp();
    }));
    host.querySelector("#reminderBell")?.addEventListener("click",()=>{const panel=host.querySelector("#todayDebtorsPanel");if(panel)panel.hidden=!panel.hidden;});
  } else if (currentPage === "settings") {
    await renderSettings(host);
  } else if (currentPage === "students") {
    await renderStudents(host);
  } else if (currentPage === "messaging") {
    await renderMessaging(host);
  } else if (currentPage === "studentProfile") {
    await renderStudentProfile(host, currentStudentProfileId);
  } else if (currentPage === "bulkEnrollments") {
    await renderBulkEnrollments();
  } else if (currentPage === "courses") {
    await renderCourses(host);
  } else if (currentPage === "attendance") {
    await renderAttendance(host);
  } else if (currentPage === "backup") {
    await renderBackup(host);
  } else if (currentPage === "users") {
    await renderUsers(host);
  } else if (currentPage === "reports") {
    await renderReports(host);
  } else if (currentPage === "finance") {
    await renderFinance(host);
  }
  host.querySelectorAll("[data-go]").forEach(b => b.addEventListener("click", () => { if(b.dataset.go==="users"||b.dataset.go==="courses"){settingsTab=b.dataset.go;currentPage="settings";}else currentPage=b.dataset.go;renderApp(); }));
  if(monthlyChargeWarning)host.insertAdjacentHTML("afterbegin",`<div class="form-error" role="alert">هشدار محاسبه شهریه: ${escapeHtml(monthlyChargeWarning)}. اطلاعات قبلی حذف نشده است؛ لطفاً وضعیت پایگاه داده را بررسی کنید.</div>`);
}

function normalizeDigits(value) {
  return String(value ?? "").replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
    .replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d))
    .replace(/[\s\-()]/g, "");
}
function normalizeText(value) {
  return String(value ?? "").trim().replace(/[ي]/g,"ی").replace(/[ك]/g,"ک").replace(/\s+/g," ").toLowerCase();
}
function fullName(s) { return `${s.firstName || ""} ${s.lastName || ""}`.trim(); }

async function nextStudentCode() {
  const setting = await AcademyDB.get("settings", "studentSequence");
  const all = await AcademyDB.getAll("students");
  const maxFromRecords = all.reduce((m, s) => {
    const n = Number(String(s.code || "").replace("VA-",""));
    return Number.isFinite(n) ? Math.max(m,n) : m;
  }, 1000);
  const next = Math.max(Number(setting?.value || 1000), maxFromRecords) + 1;
  await AcademyDB.put("settings", {key:"studentSequence", value:next});
  return `VA-${next}`;
}

async function getStudentWorkspaceMode() {
  const setting = await AcademyDB.get("settings", "studentWorkspaceMode");
  return setting ? (setting.value === "profile" ? "profile" : "classic") : "profile";
}

async function setStudentWorkspaceMode(mode) {
  await AcademyDB.put("settings", { key:"studentWorkspaceMode", value:mode, updatedAt:new Date().toISOString() });
  await logAction("تغییر روش نمایش هنرجویان", mode === "profile" ? "نمای پرونده هنرجو" : "روش قبلی");
}

async function renderSettings(host) {
  if (settingsTab === "users" && currentUser?.role !== "admin") settingsTab = "courses";
  const tabLabel = settingsTab === "users" ? "حساب کاربری" : settingsTab === "courses" ? "دوره‌ها و شیفت‌ها" : "هنرجویان";
  host.innerHTML = `<div class="page-heading settings-page-heading"><div><p class="settings-breadcrumb">تنظیمات › ${tabLabel}</p><h2>${tabLabel}</h2></div></div>
    <div class="management-tabs settings-tabs" role="tablist" aria-label="تنظیمات آکادمی">
      ${currentUser?.role === "admin" ? `<button type="button" data-settings-tab="users" class="${settingsTab==="users"?"active":""}">حساب کاربری</button>` : ""}
      <button type="button" data-settings-tab="courses" class="${settingsTab==="courses"?"active":""}">دوره‌ها و شیفت‌ها</button>
      <button type="button" data-settings-tab="students" class="${settingsTab==="students"?"active":""}">هنرجویان</button>
    </div><div id="settingsTabContent"></div>`;
  const panel=host.querySelector("#settingsTabContent");
  if(settingsTab==="users") await renderUsers(panel);
  else if(settingsTab==="courses") await renderCourses(panel);
  else await renderStudents(panel);
  host.querySelectorAll("[data-settings-tab]").forEach(button=>button.addEventListener("click",()=>{settingsTab=button.dataset.settingsTab;renderApp();}));
  // Keep all management subpages inside Settings rather than navigating to the home screen.
  panel.querySelectorAll("#usersBack,#backHome").forEach(button=>button.addEventListener("click",()=>{settingsTab="students";renderApp();}));
}

function getStudentShiftAgeGroups(studentId, enrollments, shifts) {
  const groups = new Set();
  const ageGroupByShiftName = { "کودکان":"children", "نوجوانان":"teens", "بزرگسالان":"adults" };
  enrollments
    .filter(en => Number(en.studentId) === Number(studentId) && isEnrollmentActive(en))
    .forEach(en => {
      const ids = Array.isArray(en.shiftIds) && en.shiftIds.length
        ? en.shiftIds.map(Number)
        : (en.shiftId != null ? [Number(en.shiftId)] : []);
      ids.forEach(id => {
        const shift = shifts.find(sh => Number(sh.id) === id);
        const group = shift ? ageGroupByShiftName[String(shift.name || "").trim()] : null;
        if (group) groups.add(group);
      });
    });
  return groups.size ? groups : new Set(["unknown"]);
}

async function renderStudents(host) {
  const workspaceMode = await getStudentWorkspaceMode();
  const [studentRows, allEnrollments, allShifts] = await Promise.all([
    AcademyDB.getAll("students"), AcademyDB.getAll("enrollments"), AcademyDB.getAll("shifts")
  ]);
  const students = studentRows.sort((a,b) => fullName(a).localeCompare(fullName(b), "fa"));
  const registeredShiftCount = studentId => {
    const ids = new Set();
    allEnrollments.filter(en => Number(en.studentId) === Number(studentId) && isEnrollmentActive(en)).forEach(en => {
      (Array.isArray(en.shiftIds) && en.shiftIds.length ? en.shiftIds : (en.shiftId != null ? [en.shiftId] : []))
        .forEach(id => { if (allShifts.some(sh => Number(sh.id) === Number(id) && sh.active !== false)) ids.add(Number(id)); });
    });
    return ids.size;
  };
  host.innerHTML = `
    <div class="students-title-row">
      <div class="students-title-main">
        <h2>هنرجویان</h2>
        <div class="student-title-actions">
          <button type="button" class="icon-chip student-message-open" id="openStudentMessaging" aria-label="پیامک گروهی" title="پیامک گروهی">✉</button>
          <button type="button" class="icon-chip excel-import-icon" id="studentExcelImportBtn" aria-label="ورود از Excel" title="ورود از Excel">▦</button>
        </div>
      </div>
      <button class="add-student-round" id="addStudentBtn" aria-label="ثبت هنرجوی جدید">＋</button>
    </div>
    <section class="panel student-excel-import" id="studentExcelImportPanel" hidden>
      <h2>ورود هنرجویان از Excel</h2>
      <p>فقط مشخصات هنرجویان و مانده بدهی انتقالی وارد می‌شود؛ ثبت‌نام و سوابق قدیمی لازم نیست دوباره ثبت شوند.</p>
      <label class="field"><span>انتخاب فایل Excel</span><input id="studentExcelFile" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label>
      <button type="button" class="secondary-button" id="studentExcelPreviewBtn">بررسی فایل</button>
      <div id="studentExcelPreview" class="muted-note" role="status" style="margin-top:8px">ابتدا فایل اکسل را انتخاب کنید.</div>
      <div class="form-actions"><button type="button" class="small-primary" id="studentExcelApplyBtn" disabled>افزودن هنرجویان</button><button type="button" class="text-action" id="studentExcelCancelBtn">بستن</button></div>
      <div id="studentExcelMessage" class="form-error" role="status"></div>
    </section>
    <div class="student-tools student-tools-clean">
      <input id="studentSearch" class="search-input" type="search" placeholder="جست‌وجوی نام، کد یا شماره تماس">
      <div class="student-toolbar"><select id="studentStatus" class="filter-select status-filter" aria-label="وضعیت هنرجو"><option value="active" selected>وضعیت: فعال</option><option value="all">وضعیت: همه</option><option value="inactive">وضعیت: غیرفعال</option><option value="archived">وضعیت: بایگانی‌شده</option><option value="session">نوع: جلسه‌ای</option><option value="monthly">نوع: ماهانه</option></select><select id="studentAgeGroup" class="filter-select age-filter" aria-label="رده سنی"><option value="all">رده سنی: همه</option><option value="children">کودکان</option><option value="teens">نوجوانان</option><option value="adults">بزرگسالان</option><option value="unknown">بدون رده سنی مشخص</option></select></div>
      <div class="shift-assign-row student-bulk-actions" id="studentBulkActions"><button class="small-primary" id="openSelectedProfile" disabled>پرونده</button><button class="secondary-button" id="editSelectedStudents" disabled>ویرایش</button><button class="secondary-button" id="assignShiftBtn" disabled>شیفت ✎</button><button type="button" class="danger-button" id="deleteSelectedStudents" disabled>حذف</button><span class="muted-note" id="selectedStudentCount">۰ انتخاب</span></div>
    </div>
    <div id="studentResults" class="student-results"></div>
    <div class="student-floating-actions" id="studentFloatingActions" hidden>
      <button type="button" id="floatingStudentProfile" aria-label="پرونده" title="پرونده">پرونده</button>
      <button type="button" id="floatingStudentEdit" aria-label="ویرایش" title="ویرایش">✎</button>
      <button type="button" id="floatingStudentDelete" aria-label="حذف" title="حذف">×</button>
      <div class="student-floating-shift-wrap"><button type="button" id="floatingStudentShift" aria-label="شیفت" title="شیفت">شیفت ▾</button><div class="student-floating-shift-menu" id="floatingStudentShiftMenu" hidden><button type="button" id="floatingStudentManageShift">مدیریت شیفت‌ها</button></div></div>
    </div>`;
  const search = host.querySelector("#studentSearch");
  const status = host.querySelector("#studentStatus");
  const ageGroup = host.querySelector("#studentAgeGroup");
  // Keep selections in memory across list redraws and search/filter changes.
  const selectedStudentIds = new Set();
  const selectedIds = () => [...selectedStudentIds].filter(id => students.some(s => Number(s.id) === Number(id)));
  const updateSelectedStudentCount = () => {
    const n = selectedIds().length;
    const countEl = host.querySelector("#selectedStudentCount");
    if (countEl) countEl.textContent = `${toPersianDigits(n)} انتخاب`;
    const actionBar = host.querySelector("#studentBulkActions");
    if (actionBar) actionBar.classList.toggle("has-selection", n > 1);
    const floating=host.querySelector("#studentFloatingActions");if(floating)floating.hidden=n!==1;
    ["openSelectedProfile","editSelectedStudents","assignShiftBtn","deleteSelectedStudents"].forEach(id=>{const el=host.querySelector(`#${id}`);if(el)el.disabled=n===0||(id==="openSelectedProfile"&&n!==1)||(id==="editSelectedStudents"&&n!==1);});
  };
  const draw = () => {
    const q = normalizeText(search.value);
    const qDigits = normalizeDigits(search.value);
    const filtered = students.filter(s => {
      const activeMatch = ["session","monthly"].includes(status.value)
        ? allEnrollments.some(en=>Number(en.studentId)===Number(s.id)&&isEnrollmentActive(en)&&(status.value==="session" ? en.feePeriod==="session" : en.feePeriod!=="session"))
        : status.value === "all" || (status.value === "active" ? !["inactive","archived"].includes(s.status) : status.value === "inactive" ? s.status === "inactive" : s.status === "archived");
      const studentShiftAgeGroups = getStudentShiftAgeGroups(s.id, allEnrollments, allShifts);
      const ageMatch = ageGroup.value === "all" || studentShiftAgeGroups.has(ageGroup.value);
      const hay = normalizeText(`${fullName(s)} ${s.code} ${s.phone} ${s.guardianPhone || ""} ${s.guardianName || ""}`);
      const digitHay = normalizeDigits(`${s.phone || ""} ${s.guardianPhone || ""}`);
      return activeMatch && ageMatch && (!q || hay.includes(q) || (qDigits && digitHay.includes(qDigits)));
    });
    const results = host.querySelector("#studentResults");
    if (!filtered.length) {
      results.innerHTML = `<div class="empty-state"><div style="font-size:34px">👥</div><strong>هنرجویی پیدا نشد</strong><p class="muted-note">می‌توانید هنرجوی جدید ثبت کنید یا عبارت جست‌وجو را تغییر دهید.</p></div>`;
      updateSelectedStudentCount();
      return;
    }
    results.innerHTML = `<div class="student-contact-list">${filtered.map(s=>{
      const count=registeredShiftCount(s.id);
      const avatar=s.photoDataUrl&&String(s.photoDataUrl).startsWith("data:image/")?`<img src="${s.photoDataUrl}" alt="">`:`<span>${escapeHtml((s.firstName||"؟").slice(0,1))}</span>`;
      return `<article class="student-contact-row ${selectedStudentIds.has(Number(s.id))?"selected":""}" data-contact-row="${s.id}"><div class="student-avatar">${avatar}</div><div class="student-contact-main"><strong>${escapeHtml(fullName(s))}</strong><small>${escapeHtml(s.code||"")} ${s.phone?`· ${escapeHtml(s.phone)}`:""}${s.status==="inactive"?" · غیرفعال":s.status==="archived"?" · بایگانی":""}</small></div><span class="student-shift-count ${count>0?"has-shifts":"no-shifts"}">${toPersianDigits(count)} شیفت</span></article>`;
    }).join("")}</div>`;
    results.querySelectorAll(".student-contact-row").forEach(row=>row.addEventListener("click",()=>{
      const id=Number(row.dataset.contactRow);
      if(!id) return;
      if(selectedStudentIds.has(id)) selectedStudentIds.delete(id); else selectedStudentIds.add(id);
      row.classList.toggle("selected", selectedStudentIds.has(id));
      updateSelectedStudentCount();
    }));
    results.querySelectorAll("[data-finance-student]").forEach(b=>b.addEventListener("click",()=>{financeStudentFilterId=Number(b.dataset.financeStudent);financeTab="tuition";currentPage="finance";renderApp();}));
    results.querySelectorAll("[data-edit]").forEach(b => b.addEventListener("click", () => showStudentForm(Number(b.dataset.edit))));
    results.querySelectorAll("[data-enroll]").forEach(b => b.addEventListener("click", () => renderStudentEnrollments(Number(b.dataset.enroll))));
    updateSelectedStudentCount();
  };
  search.addEventListener("input", draw);
  status.addEventListener("change", draw);
  ageGroup.addEventListener("change", draw);
  host.querySelector("#addStudentBtn").addEventListener("click", () => showStudentForm());
  host.querySelector("#openStudentMessaging").addEventListener("click", () => { currentPage="messaging"; renderApp(); });
  const excelPanel=host.querySelector("#studentExcelImportPanel"), excelFile=host.querySelector("#studentExcelFile"), excelPreview=host.querySelector("#studentExcelPreview"), excelApply=host.querySelector("#studentExcelApplyBtn"), excelMessage=host.querySelector("#studentExcelMessage");
  let pendingStudentImport=null;
  host.querySelector("#studentExcelImportBtn").addEventListener("click",()=>{excelPanel.hidden=!excelPanel.hidden;});
  host.querySelector("#studentExcelCancelBtn").addEventListener("click",()=>{excelPanel.hidden=true;pendingStudentImport=null;excelApply.disabled=true;});
  excelFile.addEventListener("change",()=>{pendingStudentImport=null;excelApply.disabled=true;excelPreview.textContent="برای بررسی فایل، دکمه بررسی فایل را بزنید.";excelMessage.textContent="";});
  host.querySelector("#studentExcelPreviewBtn").addEventListener("click",async()=>{
    pendingStudentImport=null;excelApply.disabled=true;excelMessage.textContent="";
    const file=excelFile.files?.[0];if(!file){excelPreview.textContent="ابتدا فایل اکسل را انتخاب کنید.";return;}
    try{const book=await academyParseXlsx(file);const rows=book["هنرجویان"];const items=academyImportRows(rows,"students");if(!items.length)throw new Error("در شیت هنرجویان ردیف قابل ورود پیدا نشد.");pendingStudentImport=items;excelPreview.textContent=`${toPersianDigits(items.length)} ردیف هنرجو آماده بررسی و ورود است. بدهی انتقالی و توضیحات آن نیز خوانده می‌شود.`;excelApply.disabled=false;}
    catch(err){excelPreview.textContent=`فایل قابل بررسی نیست: ${err.message}`;}
  });
  excelApply.addEventListener("click",async()=>{
    if(!pendingStudentImport)return;
    if(!confirm(`اطلاعات ${toPersianDigits(pendingStudentImport.length)} ردیف هنرجو به برنامه اضافه شود؟ اطلاعات قبلی حذف نخواهد شد.`))return;
    excelApply.disabled=true;excelMessage.textContent="در حال تهیه پشتیبان و ورود اطلاعات...";
    try{
      await AcademyDB.saveLocalSnapshot();let added=0,skipped=0,priorDebtCount=0;
      for(const original of pendingStudentImport){
        const record={...original};delete record._excelSourceId;
        if(!record.firstName||!record.lastName||!record.phone){skipped++;continue;}
        const existing=await AcademyDB.getAll("students");
        const duplicate=existing.find(x=>(record.code&&String(x.code||"").trim()===String(record.code).trim())||(record.phone&&String(x.phone||"").trim()===String(record.phone).trim()&&normalizeText(x.firstName)===normalizeText(record.firstName)&&normalizeText(x.lastName)===normalizeText(record.lastName)));
        if(duplicate){skipped++;continue;}
        record.code=record.code||await nextStudentCode();record.registeredAt=record.registeredAt||new Date().toISOString();record.activityStartDate=record.activityStartDate||record.registeredAt;record.createdBy=record.createdBy||currentUser?.username||"admin";
        const priorDebt=Math.max(0,Number(record.priorBalanceType==="debt"?record.priorBalanceAmount:record.previousDebt||0));
        const priorCredit=Math.max(0,Number(record.priorBalanceType==="credit"?record.priorBalanceAmount:0));
        const studentId=await AcademyDB.add("students",{...record,priorBalanceEntered:!!(record.priorBalanceEntered||priorDebt>0||priorCredit>0)});
        if(priorDebt>0){
          await AcademyDB.add("financeCharges",{studentId:Number(studentId),enrollmentId:null,courseId:null,month:"0000/00",date:"0000/01/01",amount:priorDebt,kind:"prior-balance",description:record.previousDebtNotes?`بدهی انتقالی از دوره‌های قبل: ${record.previousDebtNotes}`:"بدهی انتقالی از دوره‌های قبل",createdAt:new Date().toISOString(),createdBy:currentUser?.username||"admin"});
          priorDebtCount++;
        }
        if(priorCredit>0){
          await AcademyDB.add("payments",{studentId:Number(studentId),chargeId:null,amount:priorCredit,date:jalaliKey(),method:"اعتبار انتقالی",description:record.priorBalanceNotes?`طلب از دوره قبل: ${record.priorBalanceNotes}`:"طلب از دوره قبل",isCarryoverCredit:true,creditPolicy:record.priorCreditPolicy||"first-payment",createdAt:new Date().toISOString(),createdBy:currentUser?.username||"admin"});
        }
        added++;
      }
      await logAction("ورود هنرجویان از Excel",`${added} افزوده · ${skipped} تکراری/ناقص · ${priorDebtCount} بدهی انتقالی`);
      excelMessage.textContent=`ورود انجام شد: ${toPersianDigits(added)} هنرجو افزوده شد، ${toPersianDigits(skipped)} ردیف تکراری یا ناقص رد شد.`;
      excelPreview.textContent=`بدهی انتقالی ${toPersianDigits(priorDebtCount)} هنرجو و اعتبارهای انتقالی ثبت‌شده نیز در حساب مالی درج شدند.`;pendingStudentImport=null;excelFile.value="";excelApply.disabled=true;renderApp();
    }catch(err){excelMessage.textContent=`ورود انجام نشد: ${err.message}`;excelApply.disabled=false;}
  });
  host.querySelector("#deleteSelectedStudents").addEventListener("click",async()=>{
    const ids=selectedIds();
    if(!ids.length)return alert("ابتدا هنرجو یا هنرجویان را انتخاب کنید.");
    const names=ids.map(id=>{const st=students.find(x=>Number(x.id)===id);return fullName(st);});
    const choice=prompt(`برای ${ids.length} هنرجو چه عملیاتی انجام شود؟
۱ = حذف کامل اطلاعات و تمام سوابق اختصاصی
۲ = لغو ثبت‌نام/بایگانی و حفظ سوابق مالی
۰ = انصراف

${names.join("، ")}`,"0");
    const actionChoice=choice===null?"0":normalizeDigits(choice).trim();
    if(!['0','1','2'].includes(actionChoice)||actionChoice==="0")return;
    if(actionChoice==="2"&&ids.length>1)return alert("برای لغو ثبت‌نام و تعیین مبلغ استرداد، هر بار فقط یک هنرجو را انتخاب کنید.");
    try{
      await AcademyDB.saveLocalSnapshot();
      if(actionChoice==="1"){
        if(!confirm(`تأیید نهایی: مشخصات، ثبت‌نام‌ها، حضور و غیاب، بدهی‌ها، طلب‌ها و پرداخت‌های اختصاصی ${ids.length} هنرجو به‌طور کامل حذف شوند؟ این عملیات قابل بازگشت نیست؛ ابتدا پشتیبان محلی ذخیره شده است.`))return;
        await AcademyDB.deleteStudents(ids);
        await logAction("حذف کامل هنرجو و سوابق وابسته",names.join("، "));
        alert("اطلاعات و سوابق اختصاصی انتخاب‌شده حذف شدند. سوابق شیفت‌ها و هنرجویان دیگر حفظ شده‌اند.");
      } else {
        if(!confirm(`ثبت‌نام ${ids.length} هنرجو لغو و پرونده‌ها بایگانی شوند؟ سوابق مالی و پرداخت‌ها حذف نمی‌شوند و برای استرداد وجه باید عملیات مالی جداگانه ثبت شود.`))return;
        for(const id of ids){
          const st=await AcademyDB.get("students",id);if(!st)continue;
          const [ens,allStudentPayments,allStudentCharges]=await Promise.all([AcademyDB.getAll("enrollments"),AcademyDB.getAll("payments"),AcademyDB.getAll("financeCharges")]);
          const cashPaid=allStudentPayments.filter(p=>Number(p.studentId)===id&&isCashReceipt(p)).reduce((n,p)=>n+Number(p.amount||0),0);
          const studentCharges=allStudentCharges.filter(c=>Number(c.studentId)===id);
          const allocation=allocateStudentPayments(studentCharges,allStudentPayments.filter(p=>Number(p.studentId)===id));
          const remainingDebt=studentCharges.reduce((n,c)=>n+Math.max(0,Number(c.amount||0)-(allocation.get(Number(c.id))||0)),0);
          const refundRaw=prompt(`مبلغی که واقعاً به ${fullName(st)} مسترد شده است را به تومان وارد کنید.
حداکثر دریافتی نقدی ثبت‌شده: ${moneyLabel(cashPaid)}
اگر وجهی مسترد نشده، عدد صفر را وارد کنید.`,"0");
          if(refundRaw===null)throw new Error("عملیات لغو شد.");
          const refundAmount=Number(normalizeDigits(refundRaw).replace(/[٬,]/g,""));
          if(!Number.isFinite(refundAmount)||refundAmount<0||refundAmount>cashPaid)throw new Error(`مبلغ استرداد برای ${fullName(st)} معتبر نیست یا از دریافتی نقدی بیشتر است.`);
          if(refundAmount>0)await AcademyDB.add("expenses",{title:`استرداد شهریه - ${fullName(st)}`,category:"استرداد وجه هنرجو",amount:refundAmount,date:jalaliKey(),notes:`بازپرداخت واقعی به هنرجوی منصرف‌شده · کد ${st.code||""}`,studentId:id,kind:"student-refund",createdAt:new Date().toISOString(),createdBy:currentUser?.username||""});
          const ensForStudent=ens.filter(x=>Number(x.studentId)===id&&isEnrollmentActive(x));
          for(const en of ensForStudent)await AcademyDB.put("enrollments",{...en,status:"ended",endDate:jalaliKey(),updatedAt:new Date().toISOString(),endReason:"انصراف هنرجو"});
          await AcademyDB.put("students",{...st,status:"archived",archivedAt:new Date().toISOString(),archiveReason:"لغو ثبت‌نام به درخواست هنرجو",updatedAt:new Date().toISOString()});
          if(remainingDebt>0)await logAction("باقی‌ماندن بدهی پس از انصراف",`${fullName(st)} · ${moneyLabel(remainingDebt)} · برای تعیین تکلیف بعدی حفظ شد`);
        }
        await logAction("لغو ثبت‌نام و بایگانی هنرجو",names.join("، "));
        alert("ثبت‌نام‌ها پایان یافتند و پرونده‌ها بایگانی شدند. مبالغ استردادشده به‌عنوان هزینه ثبت شدند؛ سوابق پرداخت و هر بدهی باقی‌مانده نیز برای پیگیری حفظ شده‌اند.");
      }
      renderApp();
    }catch(e){alert(`عملیات انجام نشد: ${e.message}`);}
  });
  host.querySelector("#openSelectedProfile").addEventListener("click",()=>{const ids=selectedIds();if(ids.length!==1)return;currentStudentProfileId=ids[0];currentPage="studentProfile";renderApp();});
  host.querySelector("#editSelectedStudents").addEventListener("click",()=>{const ids=selectedIds();if(ids.length!==1)return alert(ids.length?"برای ویرایش مشخصات، هر بار یک هنرجو را انتخاب کنید. برای چند هنرجو از تعیین/ویرایش شیفت استفاده کنید.":"ابتدا هنرجو را انتخاب کنید.");showStudentForm(ids[0]);});
  host.querySelector("#assignShiftBtn").addEventListener("click",()=>{const ids=selectedIds();if(ids.length===1)renderStudentEnrollments(ids[0]);else if(ids.length>1){bulkPresetStudentIds=ids;renderBulkEnrollments();}else alert("ابتدا یک یا چند هنرجو را انتخاب کنید.");});
  host.querySelector("#floatingStudentProfile")?.addEventListener("click",()=>{const ids=selectedIds();if(ids.length===1){currentStudentProfileId=ids[0];currentPage="studentProfile";renderApp();}});
  host.querySelector("#floatingStudentEdit").addEventListener("click",()=>{const ids=selectedIds();if(ids.length===1)showStudentForm(ids[0]);});
  host.querySelector("#floatingStudentDelete").addEventListener("click",()=>host.querySelector("#deleteSelectedStudents").click());
  host.querySelector("#floatingStudentShift").addEventListener("click",()=>{const menu=host.querySelector("#floatingStudentShiftMenu");menu.hidden=!menu.hidden;});
  host.querySelector("#floatingStudentManageShift").addEventListener("click",()=>{const ids=selectedIds();if(ids.length===1)renderStudentEnrollments(ids[0]); else if(ids.length>1){bulkPresetStudentIds=ids;renderBulkEnrollments();}});
  draw();
}

async function renderBulkEnrollments() {
  const host = document.getElementById("pageContent");
  const [students, courses, shifts, venues, enrollments] = await Promise.all([
    AcademyDB.getAll("students"), AcademyDB.getAll("courses"), AcademyDB.getAll("shifts"),
    AcademyDB.getAll("venues"), AcademyDB.getAll("enrollments")
  ]);
  const activeStudents = students.filter(s => s.status !== "inactive").sort((a,b) => fullName(a).localeCompare(fullName(b), "fa"));
  const todayForCourses=jalaliKey();
  const activeCourses = courses.filter(c => !c.deletedAt && c.status === "active" && (!parseJalaliKey(c.endDate) || parseJalaliKey(c.endDate)>=todayForCourses));
  const activeShifts = shifts.filter(sh => !sh.deletedAt && sh.status !== "inactive");
  const courseOptions = activeCourses.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("");
  const daysMap = WEEKDAY_NAMES;
  const shiftIdsFor = en => Array.isArray(en.shiftIds) && en.shiftIds.length ? en.shiftIds.map(Number) : (en.shiftId != null ? [Number(en.shiftId)] : []);
  let selectedStudentIds = bulkPresetStudentIds.splice(0);
  let selectedShiftIds = [];
  const shiftLabel = sh => {
    const venue = venues.find(v => Number(v.id) === Number(sh.venueId));
    const days = (sh.days || []).map(d => daysMap[d] || d).join("، ");
    return `${venue?.name || "سالن نامشخص"} · ${days || sh.name || "روز نامشخص"} · ${sh.startTime || ""} تا ${sh.endTime || ""}`;
  };
  host.innerHTML = `
    <div class="page-heading"><div><h2>ثبت‌نام گروهی هنرجویان</h2><div class="muted-note">یک یا چند هنرجو را انتخاب کنید و ثبت دوره و شیفت را یکجا انجام دهید.</div></div><button class="back-button" id="bulkBack">بازگشت</button></div>
    <section class="panel">
      <h2>۱. انتخاب هنرجویان</h2>
      <div class="bulk-student-picker">
        <details id="bulkStudentDropdown" class="bulk-student-dropdown">
          <summary><span id="bulkStudentSummary">انتخاب یک یا چند هنرجو</span><span class="bulk-chevron">⌄</span></summary>
          <div class="bulk-student-menu">
            <input id="bulkStudentSearch" class="search-input" type="search" placeholder="جست‌وجوی نام یا کد هنرجو">
            <div class="bulk-student-actions"><button type="button" class="text-action" id="bulkSelectEligible">انتخاب افراد بدون ثبت کامل</button><button type="button" class="text-action" id="bulkClearStudents">پاک کردن انتخاب</button></div>
            <div id="bulkStudentOptions" class="bulk-student-options"></div>
          </div>
        </details>
        <small class="muted-note">✓ سبز: همه شیفت‌های انتخابی قبلاً ثبت شده · ◐ نارنجی: بخشی ثبت شده · بدون علامت: هنوز ثبت نشده</small>
      </div>
      <div id="bulkSelectionSummary" class="muted-note">هنوز هنرجویی انتخاب نشده است.</div>
    </section>
    <section class="panel" id="bulkCourseShiftPanel" hidden>
      <h2>۲. انتخاب دوره و شیفت‌های مقصد</h2>
      <div class="form-grid">
        <label class="field"><span>دوره</span><select id="bulkCourse" required><option value="">انتخاب دوره</option>${courseOptions}</select></label>
        <label class="field"><span>تاریخ مؤثر شروع یا انتقال</span><input id="bulkStartDate" maxlength="10" placeholder="۱۴۰۵/۰۹/۱۸"></label>
      </div>
      <div class="field"><span>شیفت‌های موردنظر</span><div id="bulkShiftRows" class="enrollment-shift-rows"><p class="muted-note">ابتدا دوره را انتخاب کنید.</p></div></div>
    </section>
    <section class="panel" id="bulkFeePanel" hidden>
      <h2>۳. تعیین شهریه برای این گروه</h2>
      <div class="form-grid">
        <label class="field" id="bulkMonthlyField"><span>شهریه ماهانه گروه (تومان)</span><input id="bulkMonthlyFee" type="text" inputmode="numeric" data-money-input min="0" placeholder="شهریه دوره"></label>
        <label class="field" id="bulkFirstMonthField" hidden><span>شهریه توافقی ماه اول (برای شروع وسط ماه الزامی، تومان)</span><input id="bulkFirstMonthFee" type="text" inputmode="numeric" data-money-input min="0" disabled placeholder="مبلغ توافق‌شده ماه اول را وارد کنید"></label>
      </div>
      <label class="field"><span><input type="checkbox" id="bulkApplyFeeToExisting"> شهریه تعیین‌شده برای ثبت‌نام‌های انتقالی هم اعمال شود</span></label>
      <label class="field"><span><input type="checkbox" id="bulkSessionMode"> محاسبه شهریه به‌صورت جلسه‌ای</span></label>
      <div class="field" id="bulkSessionFeeField" hidden><label class="field"><span>شهریه هر جلسه (تومان)</span><input id="bulkSessionFee" type="text" inputmode="numeric" data-money-input min="1" disabled placeholder="مبلغ هر جلسه حضور"></label><small class="muted-note">فقط حضور یا تأخیر ثبت‌شده مشمول شهریه جلسه‌ای است.</small></div>
      <label class="field"><span>توضیحات ثبت‌نام</span><textarea id="bulkNotes" rows="2" placeholder="توضیحات مشترک برای هنرجویان جدید"></textarea></label>
      <p class="muted-note">برای هر هنرجو یک ثبت‌نام جدید از تاریخ مؤثر ساخته می‌شود و ثبت‌نام فعال قبلی با پایان روز قبل بسته می‌شود. اگر فقط سالن یا شیفت در همان دوره تغییر کند، شهریه قبلی حفظ می‌شود و صورتحساب ماهانه جدید از ماه بعد آغاز خواهد شد؛ در انتقال به دوره دیگر، شهریه دوره مقصد ثبت می‌شود. صورتحساب‌ها و پرداخت‌های قبلی دست‌نخورده می‌مانند.</p>
      <div class="form-error" id="bulkError"></div>
      <div class="form-actions"><button type="button" class="small-primary" id="bulkSubmit">ثبت برای هنرجویان انتخاب‌شده</button></div>
    </section>`;

  const courseSelect = host.querySelector("#bulkCourse");
  const shiftRows = host.querySelector("#bulkShiftRows");
  const studentDropdown = host.querySelector("#bulkStudentDropdown");
  const firstMonthField = host.querySelector("#bulkFirstMonthField");
  const monthlyInput = host.querySelector("#bulkMonthlyFee");
  const firstMonthInput = host.querySelector("#bulkFirstMonthFee");
  const sessionToggle = host.querySelector("#bulkSessionMode");
  const applyFeeToExisting = host.querySelector("#bulkApplyFeeToExisting");
  const sessionFeeField = host.querySelector("#bulkSessionFeeField");
  const sessionFeeInput = host.querySelector("#bulkSessionFee");
  const isMidMonth = value => { const v = parseJalaliKey(value); return !!v && Number(v.split("/")[2]) > 1; };
  function bulkEffectiveDate() { return parseJalaliKey(host.querySelector("#bulkStartDate")?.value) || jalaliKey(); }
  function activeEnrollmentsFor(studentId, courseId = null) {
    const effectiveDate=bulkEffectiveDate();
    return enrollments.filter(en => Number(en.studentId) === Number(studentId) && isEnrollmentActive(en)
      && (!en.endDate || String(en.endDate)>=effectiveDate)
      && (courseId==null || Number(en.courseId) === Number(courseId)));
  }
  function studentShiftState(studentId) {
    const existing = courseSelect.value ? activeEnrollmentsFor(studentId, Number(courseSelect.value)) : enrollments.filter(en => Number(en.studentId) === Number(studentId) && isEnrollmentActive(en));
    const already = new Set(existing.flatMap(shiftIdsFor));
    const count = already.size;
    const selectedCount = selectedShiftIds.filter(id => already.has(Number(id))).length;
    return { count, selectedCount, complete: !!selectedShiftIds.length && selectedCount === selectedShiftIds.length, partial: selectedCount > 0 && selectedCount < selectedShiftIds.length };
  }
  function renderStudentOptions() {
    const list = host.querySelector("#bulkStudentOptions");
    const q = normalizeText(host.querySelector("#bulkStudentSearch").value);
    const html = activeStudents.filter(st => !q || normalizeText(`${fullName(st)} ${st.code}`).includes(q)).map(st => {
      const state = studentShiftState(st.id);
      const checked = selectedStudentIds.includes(Number(st.id));
      const stateText = `<span class="bulk-status count">${toPersianDigits(state.count)} شیفت ثبت‌نام</span>`;
      const disabled = state.complete;
      const duplicateHint = state.complete ? ` title="تمام شیفت‌های انتخابی قبلاً ثبت شده‌اند"` : "";
      return `<label class="bulk-student-option ${disabled ? "already-complete" : ""}"${duplicateHint}><input type="checkbox" value="${st.id}" ${checked ? "checked" : ""} ${disabled ? "disabled" : ""}><span class="bulk-student-name"><strong>${escapeHtml(fullName(st))}</strong><small>${escapeHtml(st.code || "")}</small></span>${stateText}</label>`;
    }).join("");
    list.innerHTML = html || `<p class="muted-note">هنرجویی با این مشخصات پیدا نشد.</p>`;
    list.querySelectorAll('input[type="checkbox"]').forEach(ch => ch.addEventListener("change", () => {
      const id = Number(ch.value);
      selectedStudentIds = ch.checked ? [...new Set([...selectedStudentIds, id])] : selectedStudentIds.filter(x => x !== id);
      updateStudentSummary();
    }));
  }
  function updateStudentSummary() {
    const selected = activeStudents.filter(s => selectedStudentIds.includes(Number(s.id)));
    host.querySelector("#bulkStudentSummary").textContent = selected.length ? `${toPersianDigits(selected.length)} هنرجو انتخاب شده` : "انتخاب یک یا چند هنرجو";
    const names = selected.slice(0,5).map(fullName).join("، ");
    host.querySelector("#bulkSelectionSummary").textContent = selected.length ? `${names}${selected.length > 5 ? ` و ${toPersianDigits(selected.length-5)} نفر دیگر` : ""}` : "هنوز هنرجویی انتخاب نشده است.";
    host.querySelector("#bulkCourseShiftPanel").hidden = selected.length===0;
    host.querySelector("#bulkFeePanel").hidden = selected.length===0;
    host.querySelector("#bulkSelectEligible").disabled = !courseSelect.value || selectedShiftIds.length===0;
  }
  function updateBulkBillingFields() {
    const session = sessionToggle.checked;
    host.querySelector("#bulkMonthlyField").hidden = session;
    monthlyInput.disabled = session;
    monthlyInput.required = !session;
    sessionFeeField.hidden = !session;
    sessionFeeInput.disabled = !session;
    sessionFeeInput.required = session;
    const hasNewSelected = selectedStudentIds.some(id => { const source=activeEnrollmentsFor(id); return !source.length || source.some(en=>Number(en.courseId)!==Number(courseSelect.value)); });
    const showFirst = !session && !!courseSelect.value && hasNewSelected && isMidMonth(host.querySelector("#bulkStartDate").value);
    firstMonthField.hidden = !showFirst;
    firstMonthInput.disabled = !showFirst;
    firstMonthInput.required = showFirst;
    if (!showFirst && !session) firstMonthInput.value = "";
  }
  function renderShiftChoices() {
    const courseId = Number(courseSelect.value);
    const available = activeShifts.filter(sh => Number(sh.courseId) === courseId);
    if (!courseId) { shiftRows.innerHTML = `<p class="muted-note">ابتدا دوره را انتخاب کنید.</p>`; return; }
    if (!available.length) { shiftRows.innerHTML = `<p class="muted-note">برای این دوره شیفت فعالی تعریف نشده است.</p>`; return; }
    shiftRows.innerHTML = `<div class="enrollment-shift-list">${available.map(sh => `<label class="enrollment-shift-option"><input type="checkbox" value="${sh.id}" ${selectedShiftIds.includes(Number(sh.id)) ? "checked" : ""}><span>${escapeHtml(shiftLabel(sh))}</span></label>`).join("")}</div>`;
    shiftRows.querySelectorAll('input[type="checkbox"]').forEach(ch => ch.addEventListener("change", () => {
      const id = Number(ch.value);
      selectedShiftIds = ch.checked ? [...selectedShiftIds.filter(x => x !== id), id] : selectedShiftIds.filter(x => x !== id);
      renderStudentOptions(); updateStudentSummary(); updateBulkBillingFields(); host.querySelector("#bulkError").textContent = "";
    }));
  }
  courseSelect.addEventListener("change", () => {
    const course = activeCourses.find(c => Number(c.id) === Number(courseSelect.value));
    selectedShiftIds = [];
    monthlyInput.value = formatMoneyInput(course ? (course.monthlyFee ?? course.fee ?? "") : "");
    const today=jalaliKey(),courseStart=parseJalaliKey(course?.startDate);
    host.querySelector("#bulkStartDate").value = courseStart && courseStart>today ? courseStart : today;
    firstMonthInput.value = "";
    renderShiftChoices(); renderStudentOptions(); updateStudentSummary(); updateBulkBillingFields();
  });
  host.querySelector("#bulkStartDate").value = jalaliKey();
  host.querySelector("#bulkStartDate").addEventListener("input", () => { renderStudentOptions(); updateBulkBillingFields(); });
  host.querySelector("#bulkStartDate").addEventListener("change", () => { renderStudentOptions(); updateBulkBillingFields(); });
  sessionToggle.addEventListener("change", updateBulkBillingFields);
  host.querySelector("#bulkStudentSearch").addEventListener("input", renderStudentOptions);
  host.querySelector("#bulkSelectEligible").addEventListener("click", () => {
    selectedStudentIds = activeStudents.filter(st => !studentShiftState(st.id).complete).map(st => Number(st.id));
    renderStudentOptions(); updateStudentSummary(); updateBulkBillingFields();
  });
  host.querySelector("#bulkClearStudents").addEventListener("click", () => { selectedStudentIds = []; renderStudentOptions(); updateStudentSummary(); updateBulkBillingFields(); });
  host.querySelector("#bulkBack").addEventListener("click", () => { currentPage = "settings"; settingsTab="students"; renderApp(); });
  host.querySelector("#bulkSubmit").addEventListener("click", async () => {
    const error = host.querySelector("#bulkError"); error.textContent = "";
    const courseId = Number(courseSelect.value);
    const targetCourse=activeCourses.find(c=>Number(c.id)===courseId);
    const chosenShifts = selectedShiftIds.map(id => activeShifts.find(sh => Number(sh.id) === id && Number(sh.courseId) === courseId)).filter(Boolean);
    if (!courseId || !targetCourse) { error.textContent = "ابتدا یک دوره معتبر انتخاب کنید."; return; }
    if (!chosenShifts.length || chosenShifts.length !== selectedShiftIds.length) { error.textContent = "حداقل یک شیفت از همین دوره انتخاب کنید."; return; }
    if (!selectedStudentIds.length) { error.textContent = "حداقل یک هنرجو انتخاب کنید."; studentDropdown.open = true; return; }
    const effectiveDate = parseJalaliKey(host.querySelector("#bulkStartDate").value);
    if (!effectiveDate) { error.textContent = "تاریخ مؤثر معتبر نیست."; return; }
    const courseStart=parseJalaliKey(targetCourse.startDate), courseEnd=parseJalaliKey(targetCourse.endDate);
    if(courseStart && effectiveDate<courseStart){error.textContent=`تاریخ مؤثر نمی‌تواند قبل از شروع دوره مقصد (${targetCourse.startDate}) باشد.`;return;}
    if(courseEnd && effectiveDate>courseEnd){error.textContent=`تاریخ مؤثر بعد از پایان دوره مقصد (${targetCourse.endDate}) است؛ دوره دیگری انتخاب کنید.`;return;}
    const sessionMode = sessionToggle.checked;
    const monthlyFee = parseMoney(monthlyInput.value);
    const sessionFee = parseMoney(sessionFeeInput.value);
    const previousDay=jalaliPreviousDay(effectiveDate);
    if(!previousDay){error.textContent="تبدیل تاریخ مؤثر انجام نشد.";return;}
    const selectedPlans=selectedStudentIds.map(studentId=>{
      const sourceRows=activeEnrollmentsFor(studentId);
      const targetRows=sourceRows.filter(en=>Number(en.courseId)===courseId);
      const exact=sourceRows.length===1 && targetRows.length===1 && (()=>{
        const before=shiftIdsFor(targetRows[0]).map(Number).sort((a,b)=>a-b);
        const after=selectedShiftIds.map(Number).sort((a,b)=>a-b);
        return before.length===after.length && before.every((id,i)=>id===after[i]);
      })();
      const sameCourseOnly=sourceRows.length>0 && sourceRows.every(en=>Number(en.courseId)===courseId);
      return {studentId,sourceRows,exact,sameCourseOnly,targetRows};
    });
    const plansToChange=selectedPlans.filter(x=>!x.exact);
    if(!plansToChange.length){alert("ثبت‌نام همه هنرجویان انتخاب‌شده با همین دوره و شیفت‌ها از قبل برقرار است؛ تغییری لازم نبود.");return;}
    const needsNewFee=plansToChange.some(x=>!x.sameCourseOnly || !x.sourceRows.length || applyFeeToExisting.checked);
    if (!sessionMode && needsNewFee && (monthlyInput.value === "" || !Number.isFinite(monthlyFee) || monthlyFee < 0)) { error.textContent = "شهریه ماهانه دوره مقصد را وارد کنید."; monthlyInput.focus(); return; }
    const bulkStartDay = Number(effectiveDate.split("/")[2]);
    const bulkMidMonth = bulkStartDay > 1;
    const needsFirstMonth=plansToChange.some(x=>!x.sameCourseOnly || !x.sourceRows.length);
    if (!sessionMode && bulkMidMonth && needsFirstMonth && (firstMonthInput.value === "" || !Number.isFinite(parseMoney(firstMonthInput.value)) || parseMoney(firstMonthInput.value)<0)) {
      error.textContent = "تاریخ مؤثر در میانه ماه است. مبلغ توافق‌شده شهریه ماه اول را وارد کنید.";
      firstMonthInput.focus(); return;
    }
    let firstMonthFee = parseMoney(firstMonthInput.value);
    if (!sessionMode && needsFirstMonth) firstMonthFee = bulkMidMonth ? parseMoney(firstMonthInput.value) : monthlyFee;
    if (!sessionMode && needsFirstMonth && (!Number.isFinite(firstMonthFee) || firstMonthFee < 0)) { error.textContent = "مبلغ شهریه ماه اول معتبر نیست."; firstMonthInput.focus(); return; }
    if (sessionMode && needsNewFee && (sessionFeeInput.value === "" || !Number.isFinite(sessionFee) || sessionFee <= 0)) { error.textContent = "مبلغ هر جلسه را وارد کنید."; sessionFeeInput.focus(); return; }
    const confirmText = `برای ${toPersianDigits(plansToChange.length)} هنرجو، ثبت‌نام جدید در «${targetCourse.name}» از ${effectiveDate} ایجاد و ثبت‌نام‌های فعال قبلی تا ${previousDay} بسته شوند؟
سوابق حضور و غیاب، صورتحساب‌ها و پرداخت‌های قبلی حفظ می‌شوند.`;
    if (!confirm(confirmText)) return;
    const timestamp = new Date().toISOString();
    let created = 0, transferred = 0, skipped = 0;
    for (const plan of selectedPlans) {
      const {studentId,sourceRows,exact,sameCourseOnly}=plan;
      if(exact){skipped++;continue;}
      const student = students.find(s => Number(s.id) === Number(studentId));
      if (!student) { skipped++; continue; }
      const preserveFee=sameCourseOnly && sourceRows.length>0 && !applyFeeToExisting.checked;
      const feeSource=preserveFee ? sourceRows.slice().sort((a,b)=>String(b.updatedAt||b.createdAt||"").localeCompare(String(a.updatedAt||a.createdAt||"")))[0] : null;
      const newRecord={
        studentId:Number(studentId),courseId,shiftIds:selectedShiftIds.map(Number),shiftId:Number(selectedShiftIds[0]),
        monthlyFee:preserveFee?Number(feeSource.monthlyFee||0):(sessionMode?0:monthlyFee),
        firstMonthFee:sameCourseOnly?(preserveFee?Number(feeSource.monthlyFee??feeSource.firstMonthFee??0):(sessionMode?0:monthlyFee)):(sessionMode?0:firstMonthFee),
        feePeriod:preserveFee?(feeSource.feePeriod||"monthly"):(sessionMode?"session":"monthly"),
        sessionFee:preserveFee?(feeSource.sessionFee??null):(sessionMode?sessionFee:null),
        startDate:effectiveDate,notes:String(host.querySelector("#bulkNotes").value||"").trim(),status:"active",
        createdAt:timestamp,updatedAt:timestamp,createdBy:currentUser?.username||"",
        previousEnrollmentIds:sourceRows.map(en=>Number(en.id)),transitionReason:sourceRows.length?"انتقال گروهی ثبت‌نام":"ثبت‌نام گروهی"
      };
      // Same-course venue/shift changes do not create a duplicate monthly invoice in the month
      // already covered by the prior enrollment. A new course starts its own billing period.
      if(sameCourseOnly && newRecord.feePeriod!=="session") newRecord.billingStartDate=`${shiftJalaliMonth(jalaliDateMonth(effectiveDate),1)}/01`;
      const newId=await AcademyDB.add("enrollments",newRecord);
      for(const old of sourceRows){
        await AcademyDB.put("enrollments",{...old,status:"ended",endDate:previousDay,endReason:"انتقال گروهی ثبت‌نام",successorEnrollmentId:Number(newId),updatedAt:timestamp});
      }
      await logAction(sourceRows.length?"انتقال گروهی ثبت‌نام هنرجو":"ثبت‌نام گروهی هنرجو در دوره",`${student.code} · ${effectiveDate} · ${targetCourse.name} · ${chosenShifts.map(shiftLabel).join("، ")}`);
      if(sourceRows.length)transferred++;else created++;
    }
    alert(`عملیات گروهی انجام شد.
ثبت‌نام جدید: ${toPersianDigits(created)} نفر
انتقال از ثبت‌نام قبلی: ${toPersianDigits(transferred)} نفر
بدون تغییر: ${toPersianDigits(skipped)} نفر
سوابق مالی و حضور و غیاب قبلی حفظ شدند.`);
    currentPage = "settings"; settingsTab="students"; renderApp();
  });
  renderShiftChoices(); renderStudentOptions(); updateStudentSummary(); updateBulkBillingFields();
}

async function renderStudentProfile(host, studentId) {
  const student = await AcademyDB.get("students", Number(studentId));
  if (!student) { currentPage="settings"; settingsTab="students"; renderApp(); return; }
  const [courses, shifts, venues, enrollments, charges, payments, attendance, sessions] = await Promise.all([
    AcademyDB.getAll("courses"), AcademyDB.getAll("shifts"), AcademyDB.getAll("venues"), AcademyDB.getAll("enrollments"),
    AcademyDB.getAll("financeCharges"), AcademyDB.getAll("payments"), AcademyDB.getAll("attendance"), AcademyDB.getAll("sessions")
  ]);
  const courseById=new Map(courses.map(x=>[Number(x.id),x])), shiftById=new Map(shifts.map(x=>[Number(x.id),x]));
  const venueById=new Map(venues.map(x=>[Number(x.id),x])), sessionById=new Map(sessions.map(x=>[Number(x.id),x]));
  const studentEnrollments=enrollments.filter(x=>Number(x.studentId)===Number(student.id)).sort((a,b)=>String(b.startDate||"").localeCompare(String(a.startDate||"")));
  const activeEnrollments=studentEnrollments.filter(en=>isEnrollmentActive(en));
  // Monthly tuition generation is centralized in renderPage/ensureMonthlyTuitionCharges.
  // Do not generate invoices again per enrollment here: historical same-course
  // transfers can have multiple enrollment rows for one student and month.
  const studentCharges=charges.filter(x=>Number(x.studentId)===Number(student.id)).sort((a,b)=>chargeChronologyKey(a).localeCompare(chargeChronologyKey(b)) || Number(a.id)-Number(b.id));
  const studentPayments=payments.filter(x=>Number(x.studentId)===Number(student.id));
  const paymentByCharge=allocateStudentPayments(studentCharges,studentPayments);
  const totalBilled=studentCharges.reduce((n,x)=>n+Number(x.amount||0),0);
  const totalPaid=studentPayments.filter(p=>!p.isCarryoverCredit).reduce((n,x)=>n+Number(x.amount||0),0);
  const carryoverCredits=studentPayments.filter(p=>p.isCarryoverCredit);
  const carryoverApplied=[...allocateStudentPayments(studentCharges,carryoverCredits).values()].reduce((a,b)=>a+b,0);
  const unusedCarryoverCredit=Math.max(0,carryoverCredits.reduce((n,p)=>n+Number(p.amount||0),0)-carryoverApplied);
  const totalDue=Math.max(0,studentCharges.reduce((n,x)=>n+Math.max(0,Number(x.amount||0)-(paymentByCharge.get(Number(x.id))||0)),0)-unusedCarryoverCredit);
  const chargeDetailText=c=>{
    if(c.kind!=="session" && !c.attendanceId) return escapeHtml(c.description||"شهریه ماهانه");
    const att=attendance.find(a=>Number(a.id)===Number(c.attendanceId));
    const sess=att? sessions.find(x=>Number(x.id)===Number(att.sessionId)):null;
    const date=att?.date||sess?.date||c.date||"تاریخ نامشخص";
    const shiftId=Number(att?.shiftId??sess?.shiftId??0);
    const sh=shifts.find(x=>Number(x.id)===shiftId);
    const venue=sh?venues.find(x=>Number(x.id)===Number(sh.venueId)):null;
    const days=(sh?.days||[]).map(d=>WEEKDAY_NAMES[d]||d).join("، ");
    const shiftLabel=sh?`${sh.name||"شیفت"}${days?` · ${days}`:""}${sh.startTime?` · ${sh.startTime}${sh.endTime?` تا ${sh.endTime}`:""}`:""}${venue?` · ${venue.name}`:""}`:"شیفت نامشخص";
    return `تاریخ جلسه: ${escapeHtml(date)} · ${escapeHtml(shiftLabel)}`;
  };
  const moneyDetails={
    billed:studentCharges.map(c=>`<article class="record-row"><strong>${escapeHtml((c.kind==="prior-balance"?"بدهی دوره قبل":jalaliMonthLabel(c.month)))}</strong><small>${chargeDetailText(c)}</small><small>صورتحساب: ${moneyLabel(c.amount)}</small></article>`).join(""),
    paid:studentPayments.sort((a,b)=>Number(!!b.isCarryoverCredit)-Number(!!a.isCarryoverCredit)||String(b.date||b.createdAt||"").localeCompare(String(a.date||a.createdAt||""))).map(p=>`<article class="record-row profile-payment-row"><div class="profile-payment-main"><strong>${p.isCarryoverCredit?"بابت طلبکاری از دوره قبل":moneyLabel(p.amount)}</strong><small>${p.isCarryoverCredit?`اعتبار انتقالی: ${moneyLabel(p.amount)} · ${p.creditPolicy==="keep-credit"?"باقی‌مانده به‌عنوان اعتبار":"اولویت در اولین پرداخت"}`:`${escapeHtml(p.date||p.createdAt?.slice(0,10)||"تاریخ نامشخص")} · ${escapeHtml(p.method||"روش ثبت‌نشده")}`}</small></div>${p.isCarryoverCredit?"":`<div class="profile-payment-actions"><button type="button" class="icon-pay-edit" data-profile-edit-payment="${p.id}" aria-label="ویرایش پرداخت" title="ویرایش">✎</button><button type="button" class="icon-pay-delete" data-profile-delete-payment="${p.id}" aria-label="حذف پرداخت" title="حذف">×</button></div>`}</article>`).join(""),
    due:studentCharges.map(c=>{const paid=paymentByCharge.get(Number(c.id))||0, remain=Math.max(0,Number(c.amount||0)-paid);const status=remain===0?"تسویه شد":paid>0?"بخشی از شهریه پرداخت شده":"پرداخت نشده";return `<article class="record-row"><strong>${escapeHtml((c.kind==="prior-balance"?"بدهی دوره قبل":jalaliMonthLabel(c.month)))} · ${status}</strong><small>${chargeDetailText(c)}</small><small>شهریه: ${moneyLabel(c.amount)} · پرداخت/اعتبار تخصیص‌یافته: ${moneyLabel(paid)} · مانده: <b>${moneyLabel(remain)}</b></small></article>`;}).join("")+ (unusedCarryoverCredit>0?`<article class="record-row carryover-credit-note"><strong>اعتبار قابل کسر از دوره قبل</strong><small>مبلغ طلب انتقالی که هنوز به صورتحساب‌ها تخصیص نیافته است.</small><small>اعتبار باقی‌مانده: <b>${moneyLabel(unusedCarryoverCredit)}</b></small></article>`:"")
  };
  const enrollmentHtml=studentEnrollments.length?studentEnrollments.map(en=>{
    const course=courseById.get(Number(en.courseId));
    const ids=Array.isArray(en.shiftIds)&&en.shiftIds.length?en.shiftIds.map(Number):(en.shiftId!=null?[Number(en.shiftId)]:[]);
    const shiftNames=ids.map(id=>{const sh=shiftById.get(id);if(!sh)return "شیفت نامشخص";const venue=venueById.get(Number(sh.venueId));const days=(sh.days||[]).map(d=>WEEKDAY_NAMES[d]||d).join("، ");return `${escapeHtml(venue?.name||"سالن نامشخص")} · ${escapeHtml(days)} ${escapeHtml(sh.startTime||"")}${sh.endTime?" تا "+escapeHtml(sh.endTime):""}`;}).join("<br>");
    const courseStart=en.startDate||course?.startDate||"—";
    return `<article class="record-row profile-enrollment-row"><strong>${escapeHtml(course?.name||"دوره نامشخص")} · ${en.status==="ended"?"پایان‌یافته":en.status==="inactive"?"غیرفعال":"فعال"}</strong><small>${shiftNames||"بدون شیفت مشخص"}</small><div class="profile-course-fee">تاریخ شروع کلاس‌ها: ${escapeHtml(courseStart)} <span>·</span> ${en.feePeriod==="session"?`شهریه جلسه‌ای: ${moneyLabel(en.sessionFee||0)}`:`شهریه ماهانه: ${moneyLabel(en.monthlyFee||0)} · ماه اول: ${moneyLabel(en.firstMonthFee??en.monthlyFee??0)}`}</div></article>`;
  }).join(""):`<p class="empty-state">هنوز ثبت‌نامی برای این هنرجو ثبت نشده است.</p>`;
  const attendanceRows=attendance.filter(a=>Number(a.studentId)===Number(student.id));
  const attendanceLabels={present:"حاضر",late:"تأخیر",absent:"غایب",excused:"غیبت موجه",makeup:"جبرانی",unmarked:"ثبت‌نشده"};
  const enrollmentForAttendance=a=>{
    const se=sessionById.get(Number(a.sessionId)), shId=Number(a.shiftId??se?.shiftId);
    return studentEnrollments.find(en=>Number(en.id)===Number(a.enrollmentIdSnapshot??a.enrollmentId))||studentEnrollments.find(en=>{
      const ids=Array.isArray(en.shiftIds)&&en.shiftIds.length?en.shiftIds.map(Number):(en.shiftId!=null?[Number(en.shiftId)]:[]);
      return ids.includes(shId)&&(!en.startDate||String(a.date||se?.date||"")>=String(en.startDate));
    });
  };
  const uniqueCourses=[...new Map(studentEnrollments.map(en=>[Number(en.courseId),{courseId:Number(en.courseId)}])).values()];
  const monthKeysFrom=startDate=>{
    const normalized=parseJalaliKey(startDate), first=normalized?normalized.slice(0,7):jalaliMonthKey(), last=jalaliMonthKey();
    const out=[];let cur=first,guard=0;while(cur<=last&&guard++<180){out.push(cur);cur=shiftJalaliMonth(cur,1);}return out.reverse();
  };
  const getCourseStart=cid=>{
    const rows=studentEnrollments.filter(en=>cid==="all"||Number(en.courseId)===Number(cid));
    const dates=rows.map(en=>enrollmentFirstClassDate(en,shifts,courses)).filter(Boolean).sort();
    return dates[0]||jalaliKey().slice(0,7)+"/01";
  };
  const initialCourse=uniqueCourses.length?String(uniqueCourses[0].courseId):"all";
  const monthOptions=monthKeysFrom(getCourseStart(initialCourse));
  const currentMonth=jalaliMonthKey(), initialMonth=monthOptions.includes(currentMonth)?currentMonth:(monthOptions[0]||currentMonth);
  const attendanceHtmlFor=(cid,mkey)=>{
    const rows=attendanceRows.filter(a=>{
      const se=sessionById.get(Number(a.sessionId)), date=parseJalaliKey(a.date||se?.date);
      if(!date||date.slice(0,7)!==mkey)return false;
      if(cid==="all")return true;
      const sh=shiftById.get(Number(a.shiftId??se?.shiftId));
      const historicalCourseId=a.courseIdSnapshot??sh?.courseId;
      if(Number(historicalCourseId)!==Number(cid))return false;
      const en=enrollmentForAttendance(a);return !en||Number(en.courseId)===Number(cid);
    }).sort((a,b)=>String(b.date||"").localeCompare(String(a.date||"")));
    if(!rows.length)return `<p class="empty-state">برای این دوره و ماه سابقه‌ای ثبت نشده است.</p>`;
    return rows.map(a=>{const se=sessionById.get(Number(a.sessionId)),sh=shiftById.get(Number(a.shiftId??se?.shiftId)),co=courseById.get(Number(sh?.courseId)),st=a.status||a.type||"نامشخص";const courseName=a.courseNameSnapshot||co?.name||"دوره نامشخص";const shiftName=a.shiftNameSnapshot||sh?.name||"شیفت نامشخص";const venueName=a.venueNameSnapshot||venueById.get(Number(sh?.venueId))?.name;return `<article class="record-row"><strong>${escapeHtml(a.date||se?.date||"—")} · ${escapeHtml(attendanceLabels[st]||st)}</strong><small>${escapeHtml(courseName)} · ${escapeHtml(venueName?venueName+" · ":"")}${escapeHtml(shiftName)}</small></article>`;}).join("");
  };
  const profileFeeTypes=[...new Set(studentEnrollments.map(en=>en.feePeriod==="session"?"شهریه جلسه‌ای":"شهریه ماهانه"))];
  host.innerHTML=`
    <div class="page-heading profile-title-line"><div class="profile-heading-person">${student.photoDataUrl && String(student.photoDataUrl).startsWith("data:image/") ? `<img class="profile-heading-avatar" src="${student.photoDataUrl}" alt="عکس هنرجو">` : `<span class="profile-heading-avatar profile-heading-initial">${escapeHtml((student.firstName||"؟").slice(0,1))}</span>`}<div><h2>پرونده هنرجو · ${escapeHtml(fullName(student))}</h2><div class="profile-fee-type">${escapeHtml(profileFeeTypes.join(" · ")||"نوع شهریه ثبت نشده")}</div></div></div><button class="small-primary" id="profileReport">گزارش پرونده</button><button class="icon-button profile-edit-icon" id="profileEdit" aria-label="ویرایش اطلاعات هنرجو" title="ویرایش اطلاعات">✎</button><button class="back-button" id="profileBack">بازگشت</button></div>
    ${student.previousCourseStudent||Number(student.previousDebt||0)>0||student.priorBalanceEntered?`<section class="panel previous-debt-panel"><h2>مانده حساب از دوره‌های قبل</h2>${student.priorBalanceType==="credit"?`<strong>طلب انتقالی: ${moneyLabel(student.priorBalanceAmount||0)}</strong>`:student.priorBalanceType==="debt"||Number(student.previousDebt||0)>0?`<strong>بدهی انتقالی: ${moneyLabel(student.priorBalanceAmount||student.previousDebt||0)}</strong>`:`<strong>بدون بدهی یا طلب انتقالی</strong>`}${student.priorBalanceNotes||student.previousDebtNotes?`<p>${escapeHtml(student.priorBalanceNotes||student.previousDebtNotes)}</p>`:""}<small>این مبلغ در محاسبه مانده حساب لحاظ می‌شود و سابقه آن حفظ خواهد شد.</small></section>`:""}
    <section class="panel profile-contact-line"><span>تلفن: <strong>${escapeHtml(student.phone||"ثبت نشده")}</strong></span><span>سرپرست: <strong>${escapeHtml(student.guardianName||"ثبت نشده")}</strong></span><span>تلفن سرپرست: <strong>${escapeHtml(student.guardianPhone||"ثبت نشده")}</strong></span></section>
    <section class="panel"><div class="profile-section-head"><h2>دوره‌ها و شیفت‌ها</h2><button class="small-primary" id="profileEnroll">ویرایش دوره‌ها</button></div><div class="record-list">${enrollmentHtml}</div></section>
    <section class="panel"><div class="profile-section-head"><h2>خلاصه مالی</h2><button class="small-primary" id="profileShowPayment">＋ ثبت پرداخت</button></div>
      <div class="profile-finance-links">
        <button class="profile-finance-link" data-finance-detail="billed"><small>بدهی‌ها (شهریه‌ها)</small><strong>${moneyLabel(totalBilled)}</strong><span>جزئیات</span></button>
        <button class="profile-finance-link" data-finance-detail="paid"><small>پرداخت‌ها</small><strong id="profilePaidTotal">${moneyLabel(totalPaid)}</strong><span>جزئیات</span></button>
        <button class="profile-finance-link" data-finance-detail="due"><small>مانده</small><strong id="profileDueTotal">${moneyLabel(totalDue)}</strong><span>جزئیات</span></button>
      </div>
      ${unusedCarryoverCredit>0?`<p class="muted-note carryover-credit-note">اعتبار باقی‌مانده از دوره قبل: <strong>${moneyLabel(unusedCarryoverCredit)}</strong> · این مبلغ درآمد نقدی جدید محسوب نمی‌شود.</p>`:""}
      <div class="profile-finance-detail" id="profileFinanceDetail" hidden></div>
      <form id="profilePaymentForm" class="profile-payment-form" hidden>
        <div class="form-grid">
          <label class="field"><span>مبلغ پرداختی (تومان)</span><input name="amount" type="text" inputmode="numeric" data-money-input min="1" step="1" required></label>
          <label class="field"><span>تاریخ پرداخت شمسی</span><input name="date" required maxlength="10" value="${jalaliKey()}" placeholder="۱۴۰۵/۱۰/۰۱"></label>
          <label class="field"><span>نوع پرداخت</span><select name="method"><option>کارت‌به‌کارت</option><option>کارت‌خوان</option><option>نقدی</option><option>انتقال بانکی</option><option>غیر نقدی</option></select></label>
        </div>
        <div class="form-actions"><button class="small-primary" type="submit">ثبت پرداخت</button><button class="text-action" type="button" id="profileCancelPayment">انصراف</button></div>
      </form>
    </section>
    <section class="panel"><h2>سوابق حضور و غیاب</h2><div class="profile-attendance-filters"><label class="field"><span>دوره</span><select id="profileAttendanceCourse"><option value="all">همه دوره‌ها</option>${uniqueCourses.map(c=>`<option value="${c.courseId}" ${String(c.courseId)===initialCourse?"selected":""}>${escapeHtml(courseById.get(c.courseId)?.name||"دوره نامشخص")}</option>`).join("")}</select></label><label class="field"><span>ماه</span><select id="profileAttendanceMonth">${monthOptions.map(m=>`<option value="${m}" ${m===initialMonth?"selected":""}>${escapeHtml(jalaliMonthLabel(m))}</option>`).join("")}</select></label></div><div class="record-list" id="profileAttendanceList">${attendanceHtmlFor(initialCourse,initialMonth)}</div></section>`;
  host.querySelector("#profileBack").addEventListener("click",()=>{currentPage="settings";settingsTab="students";renderApp();});
  host.querySelector("#profileEdit").addEventListener("click",()=>showStudentForm(Number(student.id)));
  host.querySelector("#profileReport").addEventListener("click",()=>{reportPresetType="student";reportStudentPresetId=Number(student.id);reportReturnPage="studentProfile";currentPage="reports";renderApp();});
  host.querySelector("#profileEnroll").addEventListener("click",()=>{studentEnrollmentReturnToProfile=true;renderStudentEnrollments(Number(student.id));});
  const paymentForm=host.querySelector("#profilePaymentForm");
  host.querySelector("#profileShowPayment").addEventListener("click",()=>{paymentForm.hidden=!paymentForm.hidden;});
  host.querySelector("#profileCancelPayment").addEventListener("click",()=>{paymentForm.reset();paymentForm.hidden=true;});
  paymentForm.addEventListener("submit",async e=>{
    e.preventDefault();
    const fd=new FormData(paymentForm), amount=parseMoney(fd.get("amount")), date=parseJalaliKey(fd.get("date"));
    if(!Number.isFinite(amount)||amount<=0)return alert("مبلغ پرداختی باید بیشتر از صفر باشد.");
    if(!date)return alert("تاریخ پرداخت را به شکل سال/ماه/روز شمسی وارد کنید.");
    const record={studentId:Number(student.id),amount,date,method:String(fd.get("method")||""),createdAt:new Date().toISOString(),createdBy:currentUser?.username||""};
    await AcademyDB.add("payments",record);
    await releaseFirstPaymentCredits(Number(student.id));
    await logAction("ثبت پرداخت از پرونده هنرجو",`${fullName(student)} · ${moneyLabel(amount)}`);
    await renderStudentProfile(host,Number(student.id));
  });
  const courseSelect=host.querySelector("#profileAttendanceCourse"), monthSelect=host.querySelector("#profileAttendanceMonth");
  const refreshAttendance=()=>{
    const cid=courseSelect.value,opts=monthKeysFrom(getCourseStart(cid));
    monthSelect.innerHTML=opts.map(m=>`<option value="${m}">${escapeHtml(jalaliMonthLabel(m))}</option>`).join("");
    monthSelect.value=opts.includes(currentMonth)?currentMonth:(opts[0]||currentMonth);
    host.querySelector("#profileAttendanceList").innerHTML=attendanceHtmlFor(cid,monthSelect.value);
  };
  courseSelect.addEventListener("change",refreshAttendance);
  monthSelect.addEventListener("change",()=>{host.querySelector("#profileAttendanceList").innerHTML=attendanceHtmlFor(courseSelect.value,monthSelect.value);});
  host.querySelectorAll("[data-finance-detail]").forEach(btn=>btn.addEventListener("click",()=>{
    const key=btn.dataset.financeDetail,panel=host.querySelector("#profileFinanceDetail");
    if(!panel.hidden&&panel.dataset.open===key){panel.hidden=true;panel.innerHTML="";panel.dataset.open="";return;}
    const title=key==="billed"?"بدهی‌ها و شهریه‌ها":key==="paid"?"سوابق پرداخت‌ها":"بدهی مانده";
    const rows=moneyDetails[key]||"";
    panel.innerHTML=`<div class="profile-finance-detail-head"><strong>${title}</strong><button class="text-action" id="closeFinanceDetail">بستن</button></div><div class="record-list">${rows||`<p class="empty-state">موردی برای نمایش وجود ندارد.</p>`}</div>`;
    panel.hidden=false;panel.dataset.open=key;
    panel.querySelector("#closeFinanceDetail").addEventListener("click",()=>{panel.hidden=true;panel.innerHTML="";panel.dataset.open="";});
    // Event delegation so edit/delete always work after detail opens
    panel.onclick = async (e) => {
      const delBtn = e.target.closest("[data-profile-delete-payment]");
      const editBtn = e.target.closest("[data-profile-edit-payment]");
      if (!delBtn && !editBtn) return;
      e.preventDefault();
      e.stopPropagation();
      if (delBtn) {
        const id = Number(delBtn.getAttribute("data-profile-delete-payment"));
        if (!id) return alert("شناسه پرداخت نامعتبر است.");
        const payment = await AcademyDB.get("payments", id);
        if (!payment) return alert("پرداخت پیدا نشد.");
        if (!confirm(`پرداخت ${moneyLabel(payment.amount)} حذف شود؟`)) return;
        try {
          await AcademyDB.delete("payments", id);
          await syncFirstPaymentCredits(Number(student.id));
          await logAction("حذف پرداخت از پرونده", `${id} · ${moneyLabel(payment.amount)}`);
        } catch (err) {
          console.error(err);
          return alert("حذف پرداخت انجام نشد.");
        }
        await renderStudentProfile(host, Number(student.id));
        return;
      }
      if (editBtn) {
        const id = Number(editBtn.getAttribute("data-profile-edit-payment"));
        if (!id) return alert("شناسه پرداخت نامعتبر است.");
        const payment = await AcademyDB.get("payments", id);
        if (!payment) return alert("پرداخت پیدا نشد.");
        const methods = ["کارت‌به‌کارت","کارت‌خوان","نقدی","انتقال بانکی","غیر نقدی"];
        const modal = document.createElement("div");
        modal.className = "attendance-modal-backdrop";
        modal.style.zIndex = "3000";
        modal.innerHTML = `<section class="attendance-modal" role="dialog" aria-modal="true"><div class="attendance-modal-head"><h3>ویرایش پرداخت</h3><button type="button" class="icon-button" data-close aria-label="بستن">×</button></div>
          <form id="profileEditPaymentForm">
            <label class="field"><span>مبلغ</span><input name="amount" type="text" inputmode="numeric" data-money-input required value="${escapeHtml(String(payment.amount||""))}"></label>
            <label class="field"><span>تاریخ</span><input name="date" required value="${escapeHtml(payment.date||jalaliKey())}" maxlength="10"></label>
            <label class="field"><span>روش</span><select name="method">${methods.map(m=>`<option ${m===(payment.method||"")?"selected":""}>${m}</option>`).join("")}</select></label>
            <div class="form-actions"><button class="small-primary" type="submit">ذخیره</button><button type="button" class="text-action" data-close>انصراف</button></div>
          </form></section>`;
        document.body.appendChild(modal);
        const close = () => modal.remove();
        modal.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", close));
        modal.addEventListener("click", ev => { if (ev.target === modal) close(); });
        modal.querySelector("#profileEditPaymentForm").addEventListener("submit", async ev => {
          ev.preventDefault();
          const fd = new FormData(ev.currentTarget);
          const amount = parseMoney(fd.get("amount"));
          const date = parseJalaliKey(fd.get("date"));
          if (!amount || amount <= 0) return alert("مبلغ معتبر نیست.");
          if (!date) return alert("تاریخ معتبر نیست.");
          try {
            await AcademyDB.put("payments", { ...payment, amount, date, method: String(fd.get("method") || ""), updatedAt: new Date().toISOString() });
            await syncFirstPaymentCredits(Number(student.id));
            await logAction("ویرایش پرداخت از پرونده", `${id} · ${moneyLabel(amount)}`);
          } catch (err) {
            console.error(err);
            return alert("ذخیره تغییرات انجام نشد.");
          }
          close();
          await renderStudentProfile(host, Number(student.id));
        });
      }
    };
  }));
}

async function showStudentForm(studentId=null) {
  const returnPage = currentPage;
  const existing = studentId ? await AcademyDB.get("students", studentId) : null;
  const isEdit = !!existing;
  const content = document.getElementById("pageContent");
  const students = await AcademyDB.getAll("students");
  content.innerHTML = `
    <div class="page-heading"><button class="back-button" id="backStudents">→ بازگشت</button><h2>${isEdit ? "ویرایش پرونده" : "ثبت هنرجوی جدید"}</h2></div>
    <form id="studentForm" class="panel student-form">
      ${isEdit ? `<div class="student-code-label">کد هنرجو: <strong>${escapeHtml(existing.code)}</strong></div>` : ""}
      <section class="student-photo-editor">
        <div class="student-photo-preview" id="studentPhotoPreview">${existing?.photoDataUrl ? `<img src="${existing.photoDataUrl}" alt="پیش‌نمایش عکس هنرجو">` : `<span>${escapeHtml((existing?.firstName||"؟").slice(0,1))}</span>`}</div>
        <div class="student-photo-controls"><strong>عکس هنرجو</strong><small>عکس فقط روی همین دستگاه نگهداری می‌شود و در پشتیبان‌گیری نیز قرار می‌گیرد.</small>
          <div class="student-photo-buttons"><button type="button" class="secondary-button" id="chooseStudentPhoto">انتخاب از گالری</button><button type="button" class="secondary-button" id="takeStudentPhoto">گرفتن عکس</button><button type="button" class="text-action" id="removeStudentPhoto" ${existing?.photoDataUrl?"":"hidden"}>حذف عکس</button></div>
          <input type="file" id="studentPhotoGallery" accept="image/*" hidden><input type="file" id="studentPhotoCamera" accept="image/*" capture="environment" hidden>
        </div>
      </section>
      <div class="form-grid">
        <label class="field"><span>نام <b>*</b></span><input name="firstName" required maxlength="50" value="${escapeHtml(existing?.firstName || "")}"></label>
        <label class="field"><span>نام خانوادگی <b>*</b></span><input name="lastName" required maxlength="60" value="${escapeHtml(existing?.lastName || "")}"></label>
        <label class="field"><span>شماره تماس هنرجو / سرپرست <b>*</b></span><input name="phone" required inputmode="tel" maxlength="20" value="${escapeHtml(existing?.phone || "")}" placeholder="09xxxxxxxxx"></label>
        <label class="field"><span>تاریخ تولد شمسی (اختیاری)</span><input name="birthDate" inputmode="numeric" placeholder="مثلاً ۱۳۹۰/۰۵/۱۲" value="${escapeHtml(existing?.birthDate || "")}"></label>
        <label class="field"><span>نام سرپرست (اختیاری)</span><input name="guardianName" maxlength="80" value="${escapeHtml(existing?.guardianName || "")}"></label>
        <label class="field"><span>شماره سرپرست (اختیاری)</span><input name="guardianPhone" inputmode="tel" maxlength="20" value="${escapeHtml(existing?.guardianPhone || "")}"></label>
      </div>
      <label class="field"><span>توضیحات مربی</span><textarea name="notes" rows="3" placeholder="نکات ضروری درباره هنرجو">${escapeHtml(existing?.notes || "")}</textarea></label>
      <label class="field"><span>وضعیت پرونده</span><select name="status"><option value="active" ${existing?.status !== "inactive" ? "selected" : ""}>فعال</option><option value="inactive" ${existing?.status === "inactive" ? "selected" : ""}>غیرفعال</option></select></label>
      <div id="duplicateNotice" class="duplicate-notice" hidden></div>
      <div class="form-error" id="studentError"></div>
      <button class="primary-button" type="submit">${isEdit ? "ذخیره تغییرات" : "ثبت پرونده هنرجو"}</button>
      <button class="secondary-button" type="button" id="cancelStudent">انصراف</button>
    </form>`;
  const form = content.querySelector("#studentForm");
  let studentPhotoDataUrl = existing?.photoDataUrl || "";
  const photoPreview=form.querySelector("#studentPhotoPreview"), galleryInput=form.querySelector("#studentPhotoGallery"), cameraInput=form.querySelector("#studentPhotoCamera"), removePhoto=form.querySelector("#removeStudentPhoto");
  const compressStudentPhoto = file => new Promise((resolve,reject)=>{
    if(!file || !file.type.startsWith("image/")) return reject(new Error("فایل انتخاب‌شده تصویر نیست."));
    const reader=new FileReader(); reader.onerror=()=>reject(new Error("خواندن عکس انجام نشد."));
    reader.onload=()=>{const img=new Image();img.onerror=()=>reject(new Error("بازکردن تصویر ممکن نیست."));img.onload=()=>{const max=640,scale=Math.min(1,max/Math.max(img.width,img.height)),canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.round(img.width*scale));canvas.height=Math.max(1,Math.round(img.height*scale));const ctx=canvas.getContext("2d");ctx.drawImage(img,0,0,canvas.width,canvas.height);resolve(canvas.toDataURL("image/jpeg",0.78));};img.src=reader.result;};reader.readAsDataURL(file);
  });
  const updatePhotoPreview=()=>{photoPreview.innerHTML=studentPhotoDataUrl?`<img src="${studentPhotoDataUrl}" alt="پیش‌نمایش عکس هنرجو">`:`<span>${escapeHtml((form.elements.firstName.value||"؟").slice(0,1))}</span>`;removePhoto.hidden=!studentPhotoDataUrl;};
  form.querySelector("#chooseStudentPhoto").addEventListener("click",()=>galleryInput.click());
  form.querySelector("#takeStudentPhoto").addEventListener("click",()=>cameraInput.click());
  [galleryInput,cameraInput].forEach(input=>input.addEventListener("change",async()=>{const file=input.files?.[0];if(!file)return;try{studentPhotoDataUrl=await compressStudentPhoto(file);updatePhotoPreview();}catch(err){alert(err.message);}input.value="";}));
  removePhoto.addEventListener("click",()=>{studentPhotoDataUrl="";updatePhotoPreview();});
  form.elements.firstName.addEventListener("input",()=>{if(!studentPhotoDataUrl)updatePhotoPreview();});
  const leaveStudentForm = () => {
    if (pendingAttendanceEnrollment) { pendingAttendanceEnrollment = null; currentPage = "attendance"; }
    else currentPage = returnPage;
    renderApp();
  };
  content.querySelector("#backStudents").addEventListener("click", leaveStudentForm);
  content.querySelector("#cancelStudent").addEventListener("click", leaveStudentForm);

  const first = form.elements.firstName, last = form.elements.lastName, phone = form.elements.phone;
  const notice = form.querySelector("#duplicateNotice");
  const checkDuplicates = () => {
    const name = normalizeText(`${first.value} ${last.value}`);
    const digits = normalizeDigits(phone.value);
    const matches = students.filter(s => s.id !== studentId && (
      (name.length > 3 && normalizeText(fullName(s)) === name) ||
      (digits.length >= 7 && (normalizeDigits(s.phone) === digits || normalizeDigits(s.guardianPhone) === digits))
    ));
    if (matches.length) {
      notice.hidden = false;
      notice.innerHTML = `<strong>احتمال ثبت قبلی این هنرجو وجود دارد.</strong><br>${matches.map(s => `${escapeHtml(fullName(s))} (${escapeHtml(s.code)})`).join("، ")}<br><small>پرونده‌های مشابه را بررسی کنید؛ در صورت اطمینان می‌توانید ثبت جدید را ادامه دهید.</small>`;
    } else { notice.hidden = true; notice.innerHTML = ""; }
  };
  [first,last,phone].forEach(el => el.addEventListener("blur", checkDuplicates));

  form.addEventListener("submit", async e => {
    e.preventDefault();
    const submitButton = form.querySelector('button[type="submit"]');
    const errorBox = form.querySelector("#studentError");
    if (submitButton.disabled) return;
    errorBox.textContent = "";
    const fd = new FormData(form);
    const firstName = String(fd.get("firstName")).trim();
    const lastName = String(fd.get("lastName")).trim();
    const phoneValue = normalizeDigits(fd.get("phone"));
    if (!firstName || !lastName || phoneValue.length < 7) {
      form.querySelector("#studentError").textContent = "نام، نام خانوادگی و شماره تماس معتبر الزامی است.";
      return;
    }
    const now = new Date().toISOString();
    const record = {
      ...(existing || {}),
      firstName, lastName, phone:phoneValue,
      birthDate:String(fd.get("birthDate") || "").trim(),
      guardianName:String(fd.get("guardianName") || "").trim(),
      guardianPhone:normalizeDigits(fd.get("guardianPhone") || ""),
      notes:String(fd.get("notes") || "").trim(),
      status:String(fd.get("status") || "active"),
      photoDataUrl:studentPhotoDataUrl,
      updatedAt:now
    };
    submitButton.disabled = true;
    submitButton.textContent = existing ? "در حال ذخیره تغییرات..." : "در حال ثبت هنرجو...";
    try {
      if (!existing) {
        record.code = await nextStudentCode();
        record.registeredAt = now;
        record.activityStartDate = now;
        record.createdBy = currentUser?.username || "admin";
        record.id = await AcademyDB.add("students", record);
      } else {
        await AcademyDB.put("students", record);
      }
      // Logging is secondary: a logging error must not make a successful save look failed.
      try {
        await logAction(existing ? "ویرایش پرونده هنرجو" : "ثبت هنرجوی جدید", `${record.code} ${firstName} ${lastName}`);
      } catch (logError) { console.warn("Student was saved, but audit logging failed:", logError); }
      if (!existing && pendingAttendanceEnrollment) {
        await renderStudentEnrollments(record.id, { attendanceReturn:true, preselectShiftId:pendingAttendanceEnrollment.shiftId, startDate:pendingAttendanceEnrollment.date });
        return;
      }
      currentPage = returnPage;
      renderApp();
    } catch (saveError) {
      console.error("Student save failed:", saveError);
      errorBox.textContent = `ثبت هنرجو انجام نشد: ${saveError?.message || "خطای نامشخص"}. اطلاعات واردشده را پاک نکنید؛ پس از بررسی دوباره تلاش کنید.`;
      submitButton.disabled = false;
      submitButton.textContent = existing ? "ذخیره تغییرات" : "ثبت پرونده هنرجو";
    }
  });
}


async function renderStudentEnrollments(studentId, options = {}) {
  const host = document.getElementById("pageContent");
  const student = await AcademyDB.get("students", studentId);
  if (!student) { alert("پرونده هنرجو پیدا نشد."); currentPage="settings"; settingsTab="students"; renderApp(); return; }
  const [courses, shifts, enrollments, venues, allPriorCharges, allPriorPayments] = await Promise.all([
    AcademyDB.getAll("courses"), AcademyDB.getAll("shifts"), AcademyDB.getAll("enrollments"), AcademyDB.getAll("venues"), AcademyDB.getAll("financeCharges"), AcademyDB.getAll("payments")
  ]);
  // Carryover balances are ledger records, not a one-time registration-form flag.
  const existingPriorDebt = allPriorCharges.find(x => Number(x.studentId) === Number(studentId) && x.kind === "prior-balance");
  const existingPriorCredit = allPriorPayments.find(x => Number(x.studentId) === Number(studentId) && x.isCarryoverCredit);
  const priorAlreadyInLedger = !!(existingPriorDebt || existingPriorCredit);
  const initialPriorType = existingPriorDebt ? "debt" : existingPriorCredit ? "credit" : "none";
  const ledgerPriorAmount = existingPriorDebt ? Number(existingPriorDebt.amount || 0) : existingPriorCredit ? Number(existingPriorCredit.amount || 0) : 0;
  const initialPriorAmount = priorAlreadyInLedger && student.priorBalanceType===initialPriorType && Number.isFinite(Number(student.priorBalanceAmount)) ? Number(student.priorBalanceAmount) : ledgerPriorAmount;
  const hasPriorAdjustments = allPriorCharges.some(x=>Number(x.studentId)===Number(studentId)&&x.kind==="prior-balance-adjustment") || allPriorPayments.some(x=>Number(x.studentId)===Number(studentId)&&x.isCarryoverCredit&&/تعدیل|افزایش طلب انتقالی|کاهش طلب انتقالی/.test(String(x.method||"") + " " + String(x.description||"")));
  const initialPriorNotes = student.priorBalanceNotes || (existingPriorDebt ? String(existingPriorDebt.description || "").replace(/^بدهی( انتقالی)?( از دوره‌های قبل| دوره قبل)?:?\s*/, "") : existingPriorCredit ? String(existingPriorCredit.description || "").replace(/^طلب از دوره قبل:?\s*/, "") : "");
  const rows = enrollments.filter(e => Number(e.studentId) === Number(studentId)).sort((a,b) => String(b.createdAt||"").localeCompare(String(a.createdAt||"")));
  const todayForCourses=jalaliKey();
  const activeCourses = courses.filter(c => !c.deletedAt && c.status === "active" && (!parseJalaliKey(c.endDate) || parseJalaliKey(c.endDate)>=todayForCourses));
  const activeShifts = shifts.filter(sh => !sh.deletedAt && sh.status !== "inactive");
  const courseOptions = activeCourses.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("");
  const daysMap = {sat:"شنبه",sun:"یکشنبه",mon:"دوشنبه",tue:"سه‌شنبه",wed:"چهارشنبه",thu:"پنجشنبه",fri:"جمعه"};
  const ageOrder = {"کودکان":0,"نوجوانان":1,"بزرگسالان":2};
  const dayOrder = {sat:0,sun:1,mon:2,tue:3,wed:4,thu:5,fri:6};
  const shiftAgeRank = sh => Object.prototype.hasOwnProperty.call(ageOrder, String(sh.name||"")) ? ageOrder[String(sh.name)] : 99;
  const sortShiftsByAge = list => [...list].sort((a,b) => {
    const ageDiff = shiftAgeRank(a)-shiftAgeRank(b); if(ageDiff) return ageDiff;
    const aDay = Math.min(...(a.days||[]).map(d=>dayOrder[d]??99),99);
    const bDay = Math.min(...(b.days||[]).map(d=>dayOrder[d]??99),99);
    return aDay-bDay || String(a.startTime||"").localeCompare(String(b.startTime||""),"en");
  });
  const shiftLabel = sh => {
    const days = (sh.days || []).map(d => daysMap[d] || d).join("، ");
    const venue = venues.find(v=>Number(v.id)===Number(sh.venueId));
    const time = `${sh.startTime || ""}${sh.endTime ? ` تا ${sh.endTime}` : ""}`;
    return `${sh.name || "رده نامشخص"} - ${venue?.name || "سالن نامشخص"} - ${days || "روز نامشخص"}${time ? ` - ساعت ${time}` : ""}`;
  };

  host.innerHTML = `
    <div class="page-heading"><div><h2>ثبت‌نام و سوابق</h2><div class="muted-note">${escapeHtml(fullName(student))} · ${escapeHtml(student.code)}</div></div><div class="student-heading-actions"><button class="back-button" id="backToStudents">بازگشت</button></div></div>
    <section class="panel">
      <h2 id="enrollmentFormTitle">ثبت‌نام در دوره</h2>
      <form id="enrollmentForm">
        <input type="hidden" name="recordId">
        <div class="form-grid">
          <label class="field"><span>دوره</span><select name="courseId" required><option value="">انتخاب دوره</option>${courseOptions}</select></label>
          <label class="field"><span>تاریخ شروع کلاس‌ها</span><input name="startDate" required maxlength="10" placeholder="مثلاً ۱۴۰۵/۰۹/۱۷"></label>
          <label class="field" id="effectiveDateField" hidden><span>تاریخ مؤثر تغییر ثبت‌نام</span><input name="effectiveDate" maxlength="10" placeholder="مثلاً ۱۴۰۵/۱۰/۰۱"><small class="muted-note">سوابق قبلی تا روز قبل از این تاریخ حفظ می‌شوند.</small></label>
          <label class="field" id="monthlyFeeField"><span>شهریه ماهانه دوره برای این هنرجو (تومان)</span><input name="monthlyFee" type="text" inputmode="numeric" data-money-input min="0" required placeholder="شهریه مجموع همه شیفت‌ها"></label>
          <label class="field" id="firstMonthFeeField" hidden><span>شهریه توافقی ماه اول (برای شروع وسط ماه الزامی)</span><input name="firstMonthFee" type="text" inputmode="numeric" data-money-input min="0" disabled placeholder="مبلغ توافق‌شده ماه اول را وارد کنید"></label>
        </div>

        <div class="field"><span>شیفت‌های انتخابی هنرجو</span><div id="enrollmentShiftRows" class="enrollment-shift-rows"></div><small class="muted-note">هر تعداد شیفت موردنیاز را انتخاب کنید. شهریه دوره فقط یک‌بار محاسبه می‌شود و با تعداد شیفت‌ها تغییر نمی‌کند.</small></div>
        <section class="prior-balance-entry panel" id="priorBalanceEntry">
          <h3>مانده حساب از دوره‌های قبل</h3>
          ${priorAlreadyInLedger ? `<p class="muted-note">مانده انتقالی فعلی: <strong>${initialPriorType === "debt" ? "بدهی" : "طلب"} ${moneyLabel(initialPriorAmount)}</strong>. تغییرات پس از بررسی اثر مالی و تأیید مدیر ثبت می‌شود.</p>` : `<p class="muted-note">این بخش برای هنرجویان جدید و هنرجویانی که از قبل شیفت دارند قابل استفاده است.</p>`}
          <label class="field"><span>وضعیت حساب قبلی</span><select name="priorBalanceType" id="priorBalanceType"><option value="none">بدون بدهی یا طلب</option><option value="debt">هنرجو بدهکار است</option><option value="credit">هنرجو طلبکار است</option></select></label>
          <div id="priorBalanceDetails" hidden>
            <label class="field"><span>مبلغ مانده (تومان)</span><input name="priorBalanceAmount" type="text" inputmode="numeric" data-money-input min="0" placeholder="مبلغ را وارد کنید"></label>
            <label class="field"><span>توضیحات (اختیاری)</span><input name="priorBalanceNotes" maxlength="180" placeholder="مثلاً مانده دوره پاییز"></label>
            <label class="field" id="priorCreditPolicyField" hidden><span>مدیریت طلب در حساب جدید</span><select name="priorCreditPolicy"><option value="first-payment">در اولین پرداخت، ابتدا طلب دوره قبل از بدهی‌ها کسر شود</option><option value="keep-credit">به‌عنوان اعتبار هنرجو باقی بماند و در مانده حساب لحاظ شود</option></select></label>
          </div>
          <small class="muted-note">ثبت مانده در دفتر مالی انجام می‌شود و در محاسبه بدهی مانده هنرجو اثر می‌گذارد.</small>
        </section>
        <label class="field"><span><input type="checkbox" name="feePeriod" value="session"> محاسبه شهریه به‌صورت جلسه‌ای</span></label>
        <div class="field" id="sessionFeeField" hidden><label class="field"><span>شهریه هر جلسه (تومان)</span><input name="sessionFee" type="text" inputmode="numeric" data-money-input min="0" disabled placeholder="مبلغ هر جلسه حضور"></label><small class="muted-note">فقط حضور ثبت‌شده در جلسه مشمول شهریه است؛ غیبت و غیبت موجه محاسبه نمی‌شود.</small></div>
        <label class="field"><span>توضیحات ثبت‌نام</span><textarea name="notes" rows="2" placeholder="توضیحات یا توافق ویژه شهریه"></textarea></label>
        <div class="form-error" id="enrollmentError"></div>
        <div class="form-actions"><button class="small-primary" type="submit" id="enrollmentSubmit">＋ ثبت‌نام هنرجو</button><button class="secondary-button" type="button" id="enrollmentCancelEdit" hidden>انصراف از ویرایش</button></div>
        ${!activeCourses.length || !activeShifts.length ? `<p class="muted-note">برای ثبت‌نام، ابتدا یک دوره و شیفت فعال در بخش مدیریت آکادمی تعریف کنید.</p>` : ""}
      </form>
    </section>
    <section class="panel"><h2>سوابق ثبت‌نام هنرجو</h2><p class="muted-note">برای هنرجویی که ثبت‌نام فعال دارد، آخرین ثبت‌نام فعال در فرم بالا بارگذاری شده است؛ تغییر شیفت‌ها را همان‌جا انجام دهید.</p><div class="record-list" id="enrollmentHistory"></div></section>`;

  const form = host.querySelector("#enrollmentForm");
  if (!priorAlreadyInLedger && student.previousDebt && Number(student.previousDebt) > 0) {
    // Legacy debt values are shown for review but are not duplicated automatically.
  }
  if (priorAlreadyInLedger) {
    form.elements.priorBalanceType.value = initialPriorType;
    form.elements.priorBalanceAmount.value = formatMoneyInput(initialPriorAmount);
    form.elements.priorBalanceNotes.value = initialPriorNotes;
    if (existingPriorCredit) form.elements.priorCreditPolicy.value = existingPriorCredit.creditPolicy || "first-payment";
  }
  if (options.attendanceReturn) {
    const note = document.createElement("div"); note.className = "form-error";
    note.textContent = "پرونده هنرجو ثبت شد. برای اضافه شدن به جلسه، ثبت‌نام کامل او را انجام دهید. شیفت جلسه فعلی از قبل انتخاب شده است؛ در صورت نیاز هر تعداد شیفت دیگر از همین دوره را انتخاب کنید.";
    form.prepend(note);
  }
  const courseSelect = form.elements.courseId;
  const shiftRows = host.querySelector("#enrollmentShiftRows");
  let selectedShiftIds = options.preselectShiftId ? [Number(options.preselectShiftId)] : [];
  let originalStartDate = null;
  const initialActiveEnrollment = !options.attendanceReturn ? rows.filter(en => isEnrollmentActive(en) && activeCourses.some(c=>Number(c.id)===Number(en.courseId))).sort((a,b)=>String(b.updatedAt||b.createdAt||"").localeCompare(String(a.updatedAt||a.createdAt||"")))[0] : null;
  const sessionFeeToggle = form.elements.feePeriod;
  const priorTypeSelect=form.querySelector("#priorBalanceType");
  if(priorTypeSelect){
    const syncPriorFields=()=>{const type=priorTypeSelect.value;form.querySelector("#priorBalanceDetails").hidden=type==="none";form.querySelector("#priorCreditPolicyField").hidden=type!=="credit";};
    priorTypeSelect.addEventListener("change",syncPriorFields);syncPriorFields();
  }
  form.elements.startDate.value = jalaliKey();
  if (initialActiveEnrollment) {
    form.elements.recordId.value=String(initialActiveEnrollment.id);
    courseSelect.value=String(initialActiveEnrollment.courseId);
    selectedShiftIds=recordShiftIds(initialActiveEnrollment);
    form.elements.startDate.value=initialActiveEnrollment.startDate||jalaliKey();
    form.elements.monthlyFee.value=formatMoneyInput(initialActiveEnrollment.monthlyFee??"");
    form.elements.firstMonthFee.value=formatMoneyInput(initialActiveEnrollment.firstMonthFee??"");
    form.elements.notes.value=initialActiveEnrollment.notes||"";
    sessionFeeToggle.checked=initialActiveEnrollment.feePeriod==="session";
    form.elements.sessionFee.value=formatMoneyInput(initialActiveEnrollment.sessionFee??"");
    originalStartDate=initialActiveEnrollment.startDate||null;
    form.elements.effectiveDate.value=jalaliKey();
    host.querySelector("#effectiveDateField").hidden=false;
    host.querySelector("#enrollmentFormTitle").textContent="ویرایش شیفت‌ها و ثبت‌نام هنرجو";
    host.querySelector("#enrollmentSubmit").textContent="ذخیره تغییرات شیفت و ثبت‌نام";
    updateBillingFields();
  }
  if (options.preselectShiftId) {
    const preShift = activeShifts.find(sh => Number(sh.id) === Number(options.preselectShiftId));
    if (preShift) {
      courseSelect.value = String(preShift.courseId);
      const preCourse = activeCourses.find(c => Number(c.id) === Number(preShift.courseId));
      form.elements.startDate.value = options.startDate || preCourse?.startDate || jalaliKey();
      form.elements.monthlyFee.value = formatMoneyInput(preCourse ? (preCourse.monthlyFee ?? preCourse.fee ?? "") : "");
    }
  }
  function isMidMonthDate(value) {
    const parsed = parseJalaliKey(value);
    return !!parsed && Number(parsed.split("/")[2]) > 1;
  }
  function updateBillingFields() {
    const sessionMode = sessionFeeToggle.checked;
    const monthlyField = host.querySelector("#monthlyFeeField");
    const firstMonthField = host.querySelector("#firstMonthFeeField");
    const sessionField = host.querySelector("#sessionFeeField");
    monthlyField.hidden = sessionMode;
    form.elements.monthlyFee.disabled = sessionMode;
    form.elements.monthlyFee.required = !sessionMode;
    sessionField.hidden = !sessionMode;
    form.elements.sessionFee.disabled = !sessionMode;
    form.elements.sessionFee.required = sessionMode;
    let billingDate = form.elements.recordId.value ? form.elements.effectiveDate.value : form.elements.startDate.value;
    if(form.elements.recordId.value){const current=rows.find(en=>Number(en.id)===Number(form.elements.recordId.value));if(current&&Number(current.courseId)===Number(courseSelect.value)&&!sessionMode){const key=parseJalaliKey(billingDate);if(key)billingDate=`${shiftJalaliMonth(jalaliDateMonth(key),1)}/01`;}}
    const showFirstMonth = !sessionMode && !!courseSelect.value && isMidMonthDate(billingDate);
    firstMonthField.hidden = !showFirstMonth;
    form.elements.firstMonthFee.disabled = !showFirstMonth;
    form.elements.firstMonthFee.required = showFirstMonth;
    if (!showFirstMonth && !sessionMode) form.elements.firstMonthFee.value = "";
  }
  sessionFeeToggle.addEventListener("change", updateBillingFields);
  form.elements.startDate.addEventListener("input", updateBillingFields);
  form.elements.startDate.addEventListener("change", updateBillingFields);
  form.elements.effectiveDate.addEventListener("input", updateBillingFields);
  form.elements.effectiveDate.addEventListener("change", updateBillingFields);
  updateBillingFields();

  function availableForCourse(courseId) {
    return activeShifts.filter(sh => Number(sh.courseId) === Number(courseId));
  }
  function renderShiftChoices() {
    const courseId = Number(courseSelect.value);
    const available = sortShiftsByAge(availableForCourse(courseId));
    const selected = selectedShiftIds.map(Number);
    if (!courseId) {
      shiftRows.innerHTML = `<p class="muted-note">ابتدا دوره را انتخاب کنید.</p>`;
      return;
    }
    if (!available.length) {
      shiftRows.innerHTML = `<p class="muted-note">برای این دوره شیفتی تعریف نشده است.</p>`;
      return;
    }
    shiftRows.innerHTML = `<div class="enrollment-shift-list">${available.map(sh => {
      return `<label class="enrollment-shift-option"><input type="checkbox" value="${sh.id}" ${selected.includes(Number(sh.id)) ? "checked" : ""}><span>${escapeHtml(shiftLabel(sh))}</span></label>`;
    }).join("")}</div>`;
    shiftRows.querySelectorAll('input[type="checkbox"]').forEach(ch => ch.addEventListener("change", () => {
      const id = Number(ch.value);
      selectedShiftIds = ch.checked ? [...selectedShiftIds.filter(x => Number(x) !== id), id] : selectedShiftIds.filter(x => Number(x) !== id);
      host.querySelector("#enrollmentError").textContent = "";
      updateSelectedShiftCount();
    }));
    updateSelectedShiftCount();
  }
  function updateSelectedShiftCount() {
    let count = host.querySelector("#selectedShiftCount");
    if (!count) {
      count = document.createElement("div"); count.id = "selectedShiftCount"; count.className = "muted-note";
      shiftRows.appendChild(count);
    }
    count.textContent = `تعداد شیفت انتخاب‌شده: ${toPersianDigits(selectedShiftIds.length)}`;
  }
  courseSelect.addEventListener("change", () => {
    selectedShiftIds = [];
    const course = activeCourses.find(c => Number(c.id) === Number(courseSelect.value));
    form.elements.monthlyFee.value = formatMoneyInput(course ? (course.monthlyFee ?? course.fee ?? "") : "");
    form.elements.startDate.value=course?.startDate || jalaliKey();
    if(form.elements.recordId.value){const today=jalaliKey(),courseStart=parseJalaliKey(course?.startDate);form.elements.effectiveDate.value=courseStart&&courseStart>today?courseStart:today;}
    form.elements.firstMonthFee.value="";
    updateBillingFields();
    renderShiftChoices();
  });


  if (courseSelect.value) renderShiftChoices();

  function resetEnrollmentForm() {
    form.reset(); form.elements.recordId.value=""; form.elements.startDate.value=jalaliKey(); form.elements.effectiveDate.value=""; host.querySelector("#effectiveDateField").hidden=true; selectedShiftIds=[]; originalStartDate=null; updateBillingFields();
    shiftRows.innerHTML='<p class="muted-note">ابتدا دوره را انتخاب کنید.</p>';
    host.querySelector("#enrollmentFormTitle").textContent="ثبت‌نام در دوره";
    host.querySelector("#enrollmentSubmit").textContent="＋ ثبت‌نام هنرجو";
    host.querySelector("#enrollmentCancelEdit").hidden=true;
    host.querySelector("#enrollmentError").textContent="";
  }

  function recordShiftIds(en) {
    if (Array.isArray(en.shiftIds) && en.shiftIds.length) return en.shiftIds.map(Number);
    return en.shiftId != null ? [Number(en.shiftId)] : [];
  }
  function drawHistory() {
    const box = host.querySelector("#enrollmentHistory");
    if (!rows.length) { box.innerHTML='<p class="empty-state">هنوز ثبت‌نامی برای این هنرجو ثبت نشده است.</p>'; return; }
    box.innerHTML = rows.map(en => {
      const course = courses.find(c => Number(c.id) === Number(en.courseId));
      const ids = recordShiftIds(en);
      const shiftNames = sortShiftsByAge(ids.map(id => shifts.find(sh => Number(sh.id) === id)).filter(Boolean)).map(shiftLabel);
      const coursePeriod=courseLifecycleLabel(course);
      const active = isEnrollmentActive(en) && coursePeriod==="فعال";
      const enrollmentLabel=en.status==="inactive"?"غیرفعال":!isEnrollmentActive(en)?"پایان‌یافته":coursePeriod;
      return `<article class="record-row"><strong>${escapeHtml(course?.name || "دوره نامشخص")}</strong><small>${escapeHtml(enrollmentLabel)} · ${en.feePeriod==="session"?`شهریه جلسه‌ای: ${moneyLabel(en.sessionFee||0)}`:`شهریه ماهانه: ${moneyLabel(en.monthlyFee)} · ماه اول: ${moneyLabel(en.firstMonthFee ?? en.monthlyFee)}`} · تاریخ شروع کلاس‌ها: ${escapeHtml(en.startDate || "ثبت نشده")}</small><small>شیفت‌ها: ${escapeHtml(shiftNames.join(" | ") || "شیفت نامشخص")}</small>${en.notes?`<small>توضیحات: ${escapeHtml(en.notes)}</small>`:""}<div class="record-actions">${active?`<button class="text-action danger-action" data-end-enrollment="${en.id}">غیرفعال‌کردن شیفت</button>`:""}</div></article>`;
    }).join("");
    box.querySelectorAll("[data-end-enrollment]").forEach(btn => btn.addEventListener("click", async () => {
      const en = rows.find(x => Number(x.id) === Number(btn.dataset.endEnrollment)); if (!en) return;
      if (!confirm("این شیفت برای هنرجو غیرفعال شود؟ از این پس در حضور و غیاب و صورتحساب‌های جدید این شیفت شرکت نمی‌کند؛ سوابق و پرداخت‌های قبلی حفظ می‌شوند.")) return;
      const endDate = jalaliKey();
      en.status="inactive"; en.endDate=endDate; en.updatedAt=new Date().toISOString();
      await AcademyDB.put("enrollments", en); await logAction("غیرفعال‌کردن شیفت هنرجو", `${student.code} · ${en.id}`);
      renderStudentEnrollments(studentId);
    }));
  }

  form.addEventListener("submit", async e => {
    e.preventDefault();
    const fd = new FormData(form), id = Number(fd.get("recordId"));
    const courseId = Number(fd.get("courseId"));
    const chosenIds = [...new Set(selectedShiftIds.map(Number))];
    const chosenShifts = chosenIds.map(sid => activeShifts.find(sh => Number(sh.id) === sid && Number(sh.courseId) === courseId));
    if (!courseId || !activeCourses.some(c => Number(c.id) === courseId)) { host.querySelector("#enrollmentError").textContent="دوره معتبر را انتخاب کنید."; return; }
    if (chosenIds.length < 1 || chosenShifts.some(sh => !sh)) { host.querySelector("#enrollmentError").textContent="حداقل یک شیفت معتبر از همین دوره انتخاب کنید."; return; }
    const sessionMode=!!sessionFeeToggle.checked;
    const monthlyFee = sessionMode?0:parseMoney(fd.get("monthlyFee"));
    let firstMonthFee = parseMoney(fd.get("firstMonthFee"));
    if (!sessionMode && (!Number.isFinite(monthlyFee) || monthlyFee < 0 || fd.get("monthlyFee") === "")) { host.querySelector("#enrollmentError").textContent="شهریه ماهانه دوره را وارد کنید."; return; }
    const normalizedStartDate = parseJalaliKey(fd.get("startDate"));
    if (!normalizedStartDate) { host.querySelector("#enrollmentError").textContent="تاریخ شروع کلاس‌ها را به شکل سال/ماه/روز شمسی وارد کنید."; return; }
    const transferEffectiveDate = id ? (parseJalaliKey(fd.get("effectiveDate")) || jalaliKey()) : normalizedStartDate;
    const targetCourse=activeCourses.find(c=>Number(c.id)===courseId);
    const courseStart=parseJalaliKey(targetCourse?.startDate), courseEnd=parseJalaliKey(targetCourse?.endDate);
    if(courseStart && transferEffectiveDate<courseStart){host.querySelector("#enrollmentError").textContent=`تاریخ مؤثر نمی‌تواند قبل از شروع دوره مقصد (${targetCourse.startDate}) باشد.`;return;}
    if(courseEnd && transferEffectiveDate>courseEnd){host.querySelector("#enrollmentError").textContent=`تاریخ مؤثر بعد از پایان دوره مقصد (${targetCourse.endDate}) است؛ دوره دیگری انتخاب کنید.`;return;}
    const editingEnrollment= id ? rows.find(en=>Number(en.id)===id) : null;
    const sameCourseTransfer=!!(editingEnrollment&&Number(editingEnrollment.courseId)===Number(courseId));
    const billingEffectiveDate=sameCourseTransfer?`${shiftJalaliMonth(jalaliDateMonth(transferEffectiveDate),1)}/01`:transferEffectiveDate;
    const midMonthStart = isMidMonthDate(billingEffectiveDate);
    if(!sessionMode && midMonthStart && (fd.get("firstMonthFee")==null || String(fd.get("firstMonthFee")).trim()==="")){
      host.querySelector("#enrollmentError").textContent="تاریخ شروع کلاس هنرجو در میانه ماه است. لطفاً مبلغ توافق‌شده شهریه ماه اول را وارد کنید تا امکان ثبت‌نام فراهم شود.";
      form.elements.firstMonthFee.focus(); return;
    }
    if(!sessionMode) firstMonthFee=sameCourseTransfer?monthlyFee:(midMonthStart?parseMoney(fd.get("firstMonthFee")):monthlyFee);
    if(!sessionMode && (!Number.isFinite(firstMonthFee)||firstMonthFee<0)){host.querySelector("#enrollmentError").textContent="مبلغ شهریه ماه اول معتبر نیست.";return;}
    if(sessionMode) firstMonthFee=0;
    const sessionFee=parseMoney(fd.get("sessionFee"));
    if(sessionMode&&(!Number.isFinite(sessionFee)||sessionFee<=0||fd.get("sessionFee")==="")){host.querySelector("#enrollmentError").textContent="مبلغ شهریه هر جلسه را وارد کنید.";return;}
    const transferWillClose = new Set();
    if(editingEnrollment && Number(editingEnrollment.courseId)!==Number(courseId)) {
      rows.filter(en=>isEnrollmentActive(en)&&(!en.endDate||String(en.endDate)>=transferEffectiveDate)).forEach(en=>transferWillClose.add(Number(en.id)));
    } else if(editingEnrollment) transferWillClose.add(Number(editingEnrollment.id));
    const conflicts = rows.filter(en => !transferWillClose.has(Number(en.id)) && enrollmentActiveOnDate(en,transferEffectiveDate)).flatMap(recordShiftIds);
    const duplicateIds = chosenIds.filter(sid => conflicts.includes(sid));
    if (duplicateIds.length) {
      const duplicateLabels = duplicateIds.map(sid => shiftLabel(shifts.find(sh => Number(sh.id) === sid)));
      host.querySelector("#enrollmentError").textContent=`این هنرجو قبلاً در این شیفت‌ها ثبت‌نام فعال دارد: ${duplicateLabels.join("، ")}`; return;
    }
    const priorType=String(fd.get("priorBalanceType")||"none");
    const priorAmount=parseMoney(fd.get("priorBalanceAmount"));
    if(!priorAlreadyInLedger && priorType!=="none" && (!Number.isFinite(priorAmount)||priorAmount<=0)){
      host.querySelector("#enrollmentError").textContent="برای ثبت بدهی یا طلب دوره قبل، مبلغ معتبر و بیشتر از صفر وارد کنید.";form.querySelector('[name="priorBalanceAmount"]')?.focus();return;
    }
    const now = new Date().toISOString();
    // Existing carryover records are corrected through a traceable financial adjustment.
    if (priorAlreadyInLedger) {
      const nextNotes=String(fd.get("priorBalanceNotes")||"").trim();
      const nextPolicy=String(fd.get("priorCreditPolicy")||"first-payment");
      if (priorType === "none") {
        const allocationNow=allocateStudentPayments(allPriorCharges.filter(c=>Number(c.studentId)===Number(studentId)),allPriorPayments.filter(p=>Number(p.studentId)===Number(studentId)));
        const debtUsed=existingPriorDebt?Number(allocationNow.get(Number(existingPriorDebt.id))||0):0;
        const creditUsed=existingPriorCredit?(!!existingPriorCredit.creditReleased||allPriorPayments.some(p=>Number(p.studentId)===Number(studentId)&&!p.isCarryoverCredit&&Number(p.amount||0)>0)):false;
        if(debtUsed>0||creditUsed||hasPriorAdjustments){host.querySelector("#enrollmentError").textContent="این مانده قبلاً در تسویه یا تعدیل مالی اثر گذاشته است؛ حذف مستقیم ممکن نیست. برای جلوگیری از تغییر سوابق، ابتدا باید تعدیل معادل در دفتر مالی ثبت شود.";return;}
        if(!confirm(`مانده انتقالی ${moneyLabel(initialPriorAmount)} از دفتر مالی حذف شود؟`))return;
        if(existingPriorDebt)await AcademyDB.delete("financeCharges",existingPriorDebt.id);
        if(existingPriorCredit)await AcademyDB.delete("payments",existingPriorCredit.id);
        await AcademyDB.put("students",{...student,priorBalanceEntered:false,priorBalanceType:"none",priorBalanceAmount:0,priorBalanceNotes:"",priorCreditPolicy:null,updatedAt:now});
      } else if (priorType !== initialPriorType) {
        if(!Number.isFinite(priorAmount)||priorAmount<=0){host.querySelector("#enrollmentError").textContent="برای تبدیل نوع مانده، مبلغ معتبر و بیشتر از صفر وارد کنید.";return;}
        const allocationNow=allocateStudentPayments(allPriorCharges.filter(c=>Number(c.studentId)===Number(studentId)),allPriorPayments.filter(p=>Number(p.studentId)===Number(studentId)));
        const debtUsed=existingPriorDebt?Number(allocationNow.get(Number(existingPriorDebt.id))||0):0;
        const creditUsed=existingPriorCredit?(!!existingPriorCredit.creditReleased||allPriorPayments.some(p=>Number(p.studentId)===Number(studentId)&&!p.isCarryoverCredit&&Number(p.amount||0)>0)):false;
        if(debtUsed>0||creditUsed||hasPriorAdjustments){host.querySelector("#enrollmentError").textContent="تبدیل بدهی به طلب یا برعکس پس از تسویه یا تعدیل قبلی، بدون تعدیل تخصصی ممکن نیست؛ سوابق قبلی حفظ شده‌اند.";return;}
        if(!confirm(`نوع مانده از ${initialPriorType==="debt"?"بدهی":"طلب"} به ${priorType==="debt"?"بدهی":"طلب"} تغییر کند و رکورد قبلی جایگزین شود؟`))return;
        if(existingPriorDebt)await AcademyDB.delete("financeCharges",existingPriorDebt.id);
        if(existingPriorCredit)await AcademyDB.delete("payments",existingPriorCredit.id);
        if(priorType==="debt")await AcademyDB.add("financeCharges",{studentId:Number(studentId),enrollmentId:null,courseId:null,month:"0000/00",date:"0000/01/01",amount:priorAmount,kind:"prior-balance",description:nextNotes?`بدهی انتقالی از دوره‌های قبل: ${nextNotes}`:"بدهی انتقالی از دوره‌های قبل",createdAt:now,createdBy:currentUser?.username||""});
        else await AcademyDB.add("payments",{studentId:Number(studentId),chargeId:null,amount:priorAmount,date:jalaliKey(),method:"اعتبار انتقالی",description:nextNotes?`طلب از دوره قبل: ${nextNotes}`:"طلب از دوره قبل",isCarryoverCredit:true,creditPolicy:nextPolicy,createdAt:now,createdBy:currentUser?.username||""});
        await logAction("تغییر نوع مانده انتقالی هنرجو",`${student.code} · ${initialPriorType} به ${priorType} · ${moneyLabel(priorAmount)}`);
      }
      else if (!Number.isFinite(priorAmount) || priorAmount <= 0) { host.querySelector("#enrollmentError").textContent="مبلغ جدید باید بیشتر از صفر باشد."; return; }
      else if (priorAmount !== initialPriorAmount) {
        if(!confirm(`مبلغ مانده انتقالی از ${moneyLabel(initialPriorAmount)} به ${moneyLabel(priorAmount)} تغییر کند و اثر مالی آن در دفتر ثبت شود؟`))return;
        const delta=Math.abs(priorAmount-initialPriorAmount);
        const allocation=allocateStudentPayments(allPriorCharges.filter(c=>Number(c.studentId)===Number(studentId)),allPriorPayments.filter(p=>Number(p.studentId)===Number(studentId)));
        const usedDebt=existingPriorDebt ? Number(allocation.get(Number(existingPriorDebt.id))||0) : 0;
        const creditWasUsed=existingPriorCredit ? (!!existingPriorCredit.creditReleased || allPriorPayments.some(p=>Number(p.studentId)===Number(studentId)&&!p.isCarryoverCredit&&Number(p.amount||0)>0)) : false;
        if (existingPriorDebt && usedDebt<=0 && !hasPriorAdjustments) {
          await AcademyDB.put("financeCharges",{...existingPriorDebt,amount:priorAmount,description:nextNotes?`بدهی انتقالی از دوره‌های قبل: ${nextNotes}`:"بدهی انتقالی از دوره‌های قبل",updatedAt:now,updatedBy:currentUser?.username||""});
        } else if (existingPriorDebt) {
          if (!confirm(`بخشی از بدهی قبلی تسویه شده است. اصلاح ${moneyLabel(initialPriorAmount)} به ${moneyLabel(priorAmount)} با ثبت تعدیل مستقل در دفتر مالی انجام شود؟`)) return;
          if(priorAmount>initialPriorAmount) await AcademyDB.add("financeCharges",{studentId:Number(studentId),enrollmentId:null,courseId:null,month:"0000/00",date:jalaliKey(),amount:delta,kind:"prior-balance-adjustment",description:`افزایش بدهی انتقالی از ${moneyLabel(initialPriorAmount)} به ${moneyLabel(priorAmount)}${nextNotes?` · ${nextNotes}`:""}`,createdAt:now,createdBy:currentUser?.username||""});
          else await AcademyDB.add("payments",{studentId:Number(studentId),chargeId:null,amount:delta,date:jalaliKey(),method:"تعدیل بدهی انتقالی",description:`کاهش بدهی انتقالی از ${moneyLabel(initialPriorAmount)} به ${moneyLabel(priorAmount)}`,isCarryoverCredit:true,creditPolicy:"keep-credit",createdAt:now,createdBy:currentUser?.username||""});
        } else if (existingPriorCredit && !creditWasUsed && !hasPriorAdjustments) {
          await AcademyDB.put("payments",{...existingPriorCredit,amount:priorAmount,description:nextNotes?`طلب از دوره قبل: ${nextNotes}`:"طلب از دوره قبل",creditPolicy:nextPolicy,updatedAt:now});
        } else if (existingPriorCredit) {
          if (!confirm(`اعتبار قبلی ممکن است مصرف شده باشد. اصلاح ${moneyLabel(initialPriorAmount)} به ${moneyLabel(priorAmount)} با ثبت تعدیل مستقل در دفتر مالی انجام شود؟`)) return;
          if(priorAmount>initialPriorAmount) await AcademyDB.add("payments",{studentId:Number(studentId),chargeId:null,amount:delta,date:jalaliKey(),method:"افزایش طلب انتقالی",description:`افزایش طلب انتقالی به ${moneyLabel(priorAmount)}`,isCarryoverCredit:true,creditPolicy:nextPolicy,createdAt:now,createdBy:currentUser?.username||""});
          else await AcademyDB.add("financeCharges",{studentId:Number(studentId),enrollmentId:null,courseId:null,month:"0000/00",date:jalaliKey(),amount:delta,kind:"prior-balance-adjustment",description:`کاهش طلب انتقالی به ${moneyLabel(priorAmount)}`,createdAt:now,createdBy:currentUser?.username||""});
        }
        await logAction("اصلاح مانده انتقالی هنرجو",`${student.code} · ${moneyLabel(initialPriorAmount)} به ${moneyLabel(priorAmount)}`);
      } else if(priorType!=="none") {
        if(existingPriorDebt && nextNotes!==initialPriorNotes) await AcademyDB.put("financeCharges",{...existingPriorDebt,description:nextNotes?`بدهی انتقالی از دوره‌های قبل: ${nextNotes}`:"بدهی انتقالی از دوره‌های قبل",updatedAt:now});
        if(existingPriorCredit && (nextNotes!==initialPriorNotes || nextPolicy!==(existingPriorCredit.creditPolicy||"first-payment"))) await AcademyDB.put("payments",{...existingPriorCredit,description:nextNotes?`طلب از دوره قبل: ${nextNotes}`:"طلب از دوره قبل",creditPolicy:nextPolicy,updatedAt:now});
      }
      if(priorType!=="none") await AcademyDB.put("students",{...student,priorBalanceEntered:true,priorBalanceType:priorType,priorBalanceAmount:priorAmount,priorBalanceNotes:nextNotes,priorCreditPolicy:priorType==="credit"?nextPolicy:null,updatedAt:now});
    }
    const old = id ? rows.find(x => Number(x.id) === id) : null;
    const recordData = { studentId:Number(studentId), courseId, shiftIds:chosenIds, shiftId:chosenIds[0], monthlyFee, firstMonthFee, feePeriod:sessionMode?"session":"monthly", sessionFee:sessionMode?sessionFee:null, startDate:normalizedStartDate, notes:String(fd.get("notes")||"").trim(), status:"active", updatedAt:now };
    if (id && old) {
      const oldShiftIds=recordShiftIds(old).sort((a,b)=>a-b);
      const nextShiftIds=[...chosenIds].sort((a,b)=>a-b);
      const structureChanged=Number(old.courseId)!==Number(courseId) || oldShiftIds.length!==nextShiftIds.length || oldShiftIds.some((value,index)=>value!==nextShiftIds[index]);
      if (structureChanged) {
        const effectiveDate=parseJalaliKey(fd.get("effectiveDate")) || jalaliKey();
        const oldStart=parseJalaliKey(old.startDate);
        if (!oldStart || effectiveDate<=oldStart) { host.querySelector("#enrollmentError").textContent="تاریخ مؤثر تغییر باید بعد از تاریخ شروع ثبت‌نام قبلی باشد."; form.elements.effectiveDate.focus(); return; }
        const priorEndDate=jalaliPreviousDay(effectiveDate);
        if(!priorEndDate){host.querySelector("#enrollmentError").textContent="تاریخ مؤثر معتبر نیست.";return;}
        // Create the successor first. When moving to another course, close every still-open
        // enrollment so the student has only one active course; historical rows remain intact.
        const successorStartDate=effectiveDate;
        const successor={...recordData,startDate:successorStartDate,createdAt:now,createdBy:currentUser?.username||"",previousEnrollmentId:Number(old.id),transitionReason:"تغییر دوره/سالن/شیفت"};
        // A shift-only move within the same course must not create a second monthly tuition
        // charge for the month already covered by the prior enrollment.
        if(Number(old.courseId)===Number(courseId) && !sessionMode){
          successor.billingStartDate=`${shiftJalaliMonth(jalaliDateMonth(effectiveDate),1)}/01`;
        }
        const newId=await AcademyDB.add("enrollments",successor);
        const rowsToClose=Number(old.courseId)!==Number(courseId)
          ? rows.filter(en=>isEnrollmentActive(en)&&(!en.endDate||String(en.endDate)>=effectiveDate))
          : [old];
        for(const prior of rowsToClose) await AcademyDB.put("enrollments",{...prior,status:"ended",endDate:priorEndDate,endReason:Number(prior.id)===Number(old.id)?"انتقال ثبت‌نام":"بسته‌شدن با تغییر دوره",successorEnrollmentId:Number(newId),updatedAt:now});
        await logAction("انتقال تاریخ‌دار ثبت‌نام هنرجو",`${student.code} · ${effectiveDate} · ${chosenShifts.map(shiftLabel).join("، ")} · بسته‌شدن ${rowsToClose.length} پرونده فعال`);
      } else {
        await AcademyDB.put("enrollments",{...old,...recordData});
        await logAction("ویرایش اطلاعات مالی ثبت‌نام هنرجو",`${student.code} · ${chosenShifts.map(shiftLabel).join("، ")}`);
      }
    } else {
      const record={...recordData,createdAt:now,createdBy:currentUser?.username||""};
      await AcademyDB.add("enrollments", record);
      await logAction("ثبت‌نام هنرجو در دوره", `${student.code} · ${chosenShifts.map(shiftLabel).join("، ")}`);
    }
    // Save carryover balance independently from enrollment creation. This fixes existing students
    // whose enrollment was already created and whose priorBalanceEntered flag was set to "none".
    if (!priorAlreadyInLedger && priorType !== "none") {
      const priorNotes=String(fd.get("priorBalanceNotes")||"").trim();
      if(priorType==="debt"){
        await AcademyDB.add("financeCharges",{studentId:Number(studentId),enrollmentId:null,courseId:null,month:"0000/00",date:"0000/01/01",amount:priorAmount,kind:"prior-balance",description:priorNotes?`بدهی دوره قبل: ${priorNotes}`:"بدهی دوره قبل",createdAt:now,createdBy:currentUser?.username||""});
      }else if(priorType==="credit"){
        const policy=String(fd.get("priorCreditPolicy")||"first-payment");
        await AcademyDB.add("payments",{studentId:Number(studentId),chargeId:null,amount:priorAmount,date:normalizedStartDate,method:"اعتبار انتقالی",description:priorNotes?`طلب از دوره قبل: ${priorNotes}`:"طلب از دوره قبل",isCarryoverCredit:true,creditPolicy:policy,createdAt:now,createdBy:currentUser?.username||""});
      }
      await AcademyDB.put("students",{...student,priorBalanceEntered:true,priorBalanceType:priorType,priorBalanceAmount:priorAmount,priorBalanceNotes:priorNotes,priorCreditPolicy:priorType==="credit"?String(fd.get("priorCreditPolicy")||"first-payment"):null,updatedAt:now});
    }
    if (options.attendanceReturn && pendingAttendanceEnrollment) {
      const pending = pendingAttendanceEnrollment, timestamp = new Date().toISOString();
      const allSessions = await AcademyDB.getAll("sessions");
      let sess = allSessions.find(x => Number(x.shiftId) === Number(pending.shiftId) && x.date === pending.date);
      if (!sess) { const sid = await AcademyDB.add("sessions", {shiftId:Number(pending.shiftId), date:pending.date, status:"active", createdAt:timestamp}); sess = await AcademyDB.get("sessions", sid); }
      const attendanceRows = await AcademyDB.getAll("attendance");
      const already = attendanceRows.find(x => Number(x.sessionId) === Number(sess.id) && Number(x.studentId) === Number(studentId));
      if (!already) {
        const latestEnrollments=await AcademyDB.getAll("enrollments");
        const enrollment=latestEnrollments.filter(en=>Number(en.studentId)===Number(studentId)&&isEnrollmentActive(en)&&enrollmentShiftIds(en).includes(Number(pending.shiftId))).sort((a,b)=>Number(b.id)-Number(a.id))[0];
        const shift=await AcademyDB.get("shifts",Number(pending.shiftId));
        const course=shift?await AcademyDB.get("courses",Number(shift.courseId)):null;
        const venue=shift?await AcademyDB.get("venues",Number(shift.venueId)):null;
        await AcademyDB.add("attendance", {sessionId:sess.id, shiftId:Number(pending.shiftId), date:pending.date, studentId:Number(studentId), type:"enrolled", status:"unmarked", ...attendanceHistorySnapshot(enrollment,shift,course,venue), createdAt:timestamp, updatedAt:timestamp});
      }
      await logAction("افزودن هنرجوی تازه‌ثبت‌نام‌شده به جلسه", `${student.code} · ${pending.date}`);
      pendingAttendanceEnrollment = null; currentPage="attendance"; renderApp(); return;
    }
    renderStudentEnrollments(studentId);
  });
  host.querySelector("#enrollmentCancelEdit").addEventListener("click", resetEnrollmentForm);
  host.querySelector("#openBulkEnrollment")?.remove();
  host.querySelector("#backToStudents").addEventListener("click", () => { if (options.attendanceReturn) { pendingAttendanceEnrollment = null; currentPage="attendance"; renderApp(); } else if (studentEnrollmentReturnToProfile) { studentEnrollmentReturnToProfile=false; currentStudentProfileId=Number(studentId); currentPage="studentProfile"; renderApp(); } else { currentPage="settings"; settingsTab="students"; renderApp(); } });
  renderShiftChoices();
  drawHistory();
}


async function renderAttendance(host) {
  const [shifts, courses, venues, enrollments, students, sessions, allAttendance] = await Promise.all([
    AcademyDB.getAll("shifts"), AcademyDB.getAll("courses"), AcademyDB.getAll("venues"),
    AcademyDB.getAll("enrollments"), AcademyDB.getAll("students"),
    AcademyDB.getAll("sessions"), AcademyDB.getAll("attendance")
  ]);
  const activeShifts = shifts.filter(sh => !sh.deletedAt && sh.status !== "inactive");
  const attendanceAgeOrder = {"کودکان":0,"نوجوانان":1,"بزرگسالان":2};
  const attendanceDayOrder = {sat:0,sun:1,mon:2,tue:3,wed:4,thu:5,fri:6};
  activeShifts.sort((a,b)=>{
    const ageA=attendanceAgeOrder[String(a.name||"")]??99, ageB=attendanceAgeOrder[String(b.name||"")]??99;
    if(ageA!==ageB)return ageA-ageB;
    const dayA=Math.min(...(a.days||[]).map(d=>attendanceDayOrder[d]??99),99), dayB=Math.min(...(b.days||[]).map(d=>attendanceDayOrder[d]??99),99);
    return dayA-dayB || String(a.startTime||"").localeCompare(String(b.startTime||""));
  });
  if (selectedRosterShiftId && !activeShifts.some(sh => Number(sh.id) === Number(selectedRosterShiftId))) selectedRosterShiftId = null;
  const dayNames = WEEKDAY_NAMES;
  const labelFor = sh => `${shiftDayKeys(sh).map(d=>dayNames[d]||d).join("، ") || sh.name || "روز نامشخص"} · ${sh.startTime||""} تا ${sh.endTime||""}`;
  const activeEnrollments = enrollments;
  const shiftIdsFor = en => Array.isArray(en.shiftIds) && en.shiftIds.length ? en.shiftIds.map(Number) : (en.shiftId != null ? [Number(en.shiftId)] : []);
  const rosterFor = (shiftId, attendanceDate=null) => {
    const shift = shifts.find(sh => Number(sh.id) === Number(shiftId)) || activeShifts.find(sh => Number(sh.id) === Number(shiftId));
    const course=shift?courses.find(c=>Number(c.id)===Number(shift.courseId)):null;
    const date=attendanceDate||selectedAttendanceDate||jalaliKey();
    const eligibleIds = new Set(activeEnrollments.filter(en=>shiftIdsFor(en).includes(Number(shiftId)) && enrollmentAllowsAttendance(en,shift,course,date)).map(en=>Number(en.studentId)));
    return students.filter(st=>eligibleIds.has(Number(st.id)) && st.status !== "inactive").sort((a,b)=>fullName(a).localeCompare(fullName(b),"fa"));
  };
  const today = new Date();
  const jalaliToday = jalaliKey(today);
  // Fast calendar eligibility (no roster scan). Full roster only for the selected date.
  const courseById = new Map(courses.map(c => [Number(c.id), c]));
  const sessionsByDate = new Map();
  sessions.forEach(s => {
    if (!s?.date) return;
    const arr = sessionsByDate.get(s.date) || [];
    arr.push(s);
    sessionsByDate.set(s.date, arr);
  });
  const shiftEligibleOnDate = (sh, dateObj) => {
    if (!sh || !dateObj) return false;
    if (!shiftOccursOn(sh, dateObj)) return false;
    const course = courseById.get(Number(sh.courseId));
    // Prefer course range, but if course is missing still allow weekday match for history.
    if (course && !courseIncludesDate(course, dateObj)) return false;
    const day = new Date(dateObj); day.setHours(0,0,0,0);
    const dayKey = jalaliKey(day);
    // Soft-deleted / transferred: only before deletion day.
    if (sh.deletedAt) {
      const del = new Date(sh.deletedAt);
      if (Number.isFinite(del.getTime())) {
        del.setHours(0,0,0,0);
        if (day >= del) return false;
      }
    }
    // Inactive shifts remain selectable for past/today (historical), not future.
    if (sh.status === "inactive" && dayKey > jalaliToday) return false;
    return true;
  };
  const shiftsForDateKey = (key, withRoster = true) => {
    const d = jalaliKeyToDate(key);
    if (!d) return [];
    const eligible = shifts.filter(sh => shiftEligibleOnDate(sh, d));
    // Always list eligible shifts for the day (including historical inactive/deleted-before).
    // Roster emptiness must not hide the shift from the date picker.
    return eligible.sort((a,b)=>{
      const ageA=attendanceAgeOrder[String(a.name||"")]??99, ageB=attendanceAgeOrder[String(b.name||"")]??99;
      if(ageA!==ageB)return ageA-ageB;
      return String(a.startTime||"").localeCompare(String(b.startTime||""));
    });
  };
  const dateWindow = (() => {
    // Calendar starts from the earliest course startDate among related courses (active or historical with shifts).
    const courseStartKeys = courses
      .map(c => parseJalaliKey(c.startDate))
      .filter(Boolean)
      .sort();
    const earliestCourseStart = courseStartKeys[0] || null;
    const termStart = earliestCourseStart ? jalaliKeyToDate(earliestCourseStart) : null;
    const start = termStart ? new Date(termStart) : new Date(today);
    start.setHours(12,0,0,0);
    if (!termStart) start.setDate(start.getDate() - 120);
    const end = new Date(today); end.setHours(12,0,0,0); end.setDate(end.getDate() + 7);
    const keys = [];
    const cursor = new Date(start);
    const byWeekday = {sun:[],mon:[],tue:[],wed:[],thu:[],fri:[],sat:[]};
    shifts.forEach(sh => {
      shiftDayKeys(sh).forEach(day => { if (byWeekday[day]) byWeekday[day].push(sh); });
    });
    const minKey = earliestCourseStart || jalaliKey(start);
    while (cursor <= end) {
      const key = jalaliKey(cursor);
      const wd = WEEKDAY_KEYS[cursor.getDay()];
      const candidates = byWeekday[wd] || [];
      if (candidates.some(sh => shiftEligibleOnDate(sh, cursor)) || sessionsByDate.has(key)) keys.push(key);
      cursor.setDate(cursor.getDate() + 1);
    }
    sessions.forEach(sess => {
      if (!sess?.date) return;
      if (sess.date >= minKey && !keys.includes(sess.date)) keys.push(sess.date);
    });
    return keys.sort();
  })();
  if (!selectedAttendanceDate || !dateWindow.includes(selectedAttendanceDate)) {
    selectedAttendanceDate = dateWindow.includes(jalaliToday) ? jalaliToday : (dateWindow[dateWindow.length - 1] || jalaliToday);
  }
  const dateKey = selectedAttendanceDate;
  const dateObj = jalaliKeyToDate(dateKey);
  const shiftsForSelectedDate = shiftsForDateKey(dateKey);
  if (selectedRosterShiftId && !shiftsForSelectedDate.some(sh => Number(sh.id) === Number(selectedRosterShiftId))) {
    selectedRosterShiftId = null;
  }
  if (!selectedRosterShiftId && shiftsForSelectedDate.length) selectedRosterShiftId = Number(shiftsForSelectedDate[0].id);
  if (!selectedRosterShiftId && !shiftsForSelectedDate.length) {
    const closest = chooseClosestShift(activeShifts, new Date());
    if (closest) selectedRosterShiftId = Number(closest.id);
  }
  let selected = shiftsForSelectedDate.find(sh => Number(sh.id) === Number(selectedRosterShiftId))
    || activeShifts.find(sh => Number(sh.id) === Number(selectedRosterShiftId))
    || shifts.find(sh => Number(sh.id) === Number(selectedRosterShiftId));
  const selectedCourse = selected ? courses.find(c=>Number(c.id)===Number(selected.courseId)) : null;
  const selectedVenue = selected ? venues.find(v=>Number(v.id)===Number(selected.venueId)) : null;
  const selectedDateOptions = selected ? generateShiftDateOptions(selected,selectedCourse,sessions) : [];
  const session = selected ? sessions.find(x=>Number(x.shiftId)===Number(selected.id) && x.date===dateKey) : null;
  const rawSessionRows = session ? allAttendance.filter(x=>Number(x.sessionId)===Number(session.id)) : [];
  const baseRoster = selected ? rosterFor(selected.id,dateKey) : [];
  const eligibleStudentIds=new Set(baseRoster.map(st=>Number(st.id)));
  const sessionRows=rawSessionRows.filter(row=>row.studentId==null||eligibleStudentIds.has(Number(row.studentId)));
  const hasNotStartedStudents=selected&&activeEnrollments.some(en=>shiftIdsFor(en).includes(Number(selected.id))&&!enrollmentAllowsAttendance(en,selected,selectedCourse,dateKey));
  const attendeeMap = new Map();
  baseRoster.forEach(st=>attendeeMap.set(`s-${st.id}`, {studentId:st.id, name:fullName(st), photoDataUrl:st.photoDataUrl||"", code:st.code, phone:st.phone, type:"enrolled", status:"unmarked"}));
  sessionRows.forEach(row=>{
    const key = row.studentId != null ? `s-${row.studentId}` : `g-${row.id}`;
    const st = row.studentId != null ? students.find(x=>Number(x.id)===Number(row.studentId)) : null;
    attendeeMap.set(key, {...row, name:st?fullName(st):(row.guestName||"مهمان"), photoDataUrl:st?.photoDataUrl||"", code:st?.code||"", phone:st?.phone||row.guestPhone||""});
  });
  const attendees = Array.from(attendeeMap.values());
  const statusLabel = {present:"حاضر",absent:"غایب",excused:"غیبت موجه",late:"تأخیر",makeup:"جبرانی",guest:"مهمان",unmarked:"ثبت‌نشده"};
  const statusClass = {present:"present",absent:"absent",excused:"excused",late:"late",makeup:"makeup",guest:"guest",unmarked:"unmarked"};
  const persistSession = async (status="active") => {
    if (!selected) return null;
    let current = await AcademyDB.getAll("sessions");
    let found = current.find(x=>Number(x.shiftId)===Number(selected.id) && x.date===dateKey);
    if (found) { found.status=status; found.updatedAt=new Date().toISOString(); await AcademyDB.put("sessions",found); }
    else { const id=await AcademyDB.add("sessions",{shiftId:selected.id,date:dateKey,status,createdAt:new Date().toISOString()}); found=await AcademyDB.get("sessions",id); }
    await logAction(status==="cancelled"?"لغو جلسه":"ثبت جلسه حضور و غیاب",`${labelFor(selected)} · ${dateKey}`);
    return found;
  };
  const saveAttendance = async (sess, data) => {
    let targetEnrollment = null;
    if(data.studentId!=null){
      targetEnrollment=activeEnrollments.find(en=>Number(en.studentId)===Number(data.studentId)&&shiftIdsFor(en).includes(Number(selected.id))&&enrollmentAllowsAttendance(en,selected,selectedCourse,dateKey));
      if(!targetEnrollment){alert("این جلسه پیش از اولین شیفت مجاز هنرجو است و ثبت حضور و غیاب امکان‌پذیر نیست.");return;}
    }
    const rows=await AcademyDB.getAll("attendance");
    const found=rows.find(x=>Number(x.sessionId)===Number(sess.id) && ((data.studentId!=null && Number(x.studentId)===Number(data.studentId)) || (data.guestKey && x.guestKey===data.guestKey)));
    if(data.status==="unmarked" && found?.id!=null){
      const existingCharges=await AcademyDB.getAll("financeCharges");
      const linkedCharge=existingCharges.find(ch=>Number(ch.attendanceId)===Number(found.id));
      if(linkedCharge){
        const payments=await AcademyDB.getAll("payments");
        if(payments.some(pay=>Number(pay.chargeId)===Number(linkedCharge.id))){
          alert("برای این حضور، پرداختی ثبت شده است. ابتدا پرداخت مرتبط را بررسی یا اصلاح کنید؛ وضعیت حضور تغییر نکرد.");
          return false;
        }
      }
    }
    const record={...(found||{}),...data,sessionId:sess.id,shiftId:selected.id,date:dateKey,
      ...(!found || !found.courseNameSnapshot ? attendanceHistorySnapshot(targetEnrollment,selected,selectedCourse,selectedVenue) : {}),
      updatedAt:new Date().toISOString()};
    let attendanceId=found?.id;
    if(found) await AcademyDB.put("attendance",record); else attendanceId=await AcademyDB.add("attendance",{...record,createdAt:new Date().toISOString()});
    if(record.studentId!=null && record.type!=="makeup"){
      const enrollments=await AcademyDB.getAll("enrollments");
      const enrollment=enrollments.find(en=>Number(en.studentId)===Number(record.studentId)&&enrollmentActiveOnDate(en,dateKey)&&en.feePeriod==="session"&&shiftIdsFor(en).includes(Number(selected.id))&&enrollmentAllowsAttendance(en,selected,selectedCourse,dateKey));
      const charges=await AcademyDB.getAll("financeCharges");
      const existingCharge=charges.find(ch=>Number(ch.attendanceId)===Number(attendanceId));
      if(enrollment && (record.status==="present"||record.status==="late") && !existingCharge){
        const amount=Number(enrollment.sessionFee||0);
        if(amount>0) await AcademyDB.add("financeCharges",{studentId:Number(record.studentId),enrollmentId:Number(enrollment.id),courseId:Number(enrollment.courseId),attendanceId:Number(attendanceId),date:dateKey,month:jalaliDateMonth(dateKey),amount,kind:"session",description:`شهریه جلسه حضور · ${dateKey}`,createdAt:new Date().toISOString(),createdBy:currentUser?.username||""});
      } else if(existingCharge && record.status!=="present" && record.status!=="late"){
        const payments=await AcademyDB.getAll("payments");
        const linkedPayments=payments.filter(pay=>Number(pay.chargeId)===Number(existingCharge.id));
        if(linkedPayments.length){
          if(record.status==="unmarked"){
            alert("برای این حضور، پرداختی ثبت شده است. ابتدا پرداخت مرتبط را بررسی یا اصلاح کنید؛ وضعیت حضور فعلاً تغییر نکرد.");
            return false;
          }
        } else {
          await AcademyDB.delete("financeCharges",existingCharge.id);
        }
      }
    }
    return true;
  };
  const dateSet = new Set(dateWindow);
  const datePickerHtml = `<div class="field attendance-date-field"><span>۱- انتخاب تاریخ</span>
    <button type="button" id="openAttendanceCalendar" class="date-session-select attendance-compact-select attendance-date-btn" aria-haspopup="dialog">
      <span class="attendance-date-btn-label">${escapeHtml(formatAttendanceDateLabel(selectedAttendanceDate))}</span>
      <span class="attendance-date-btn-icon" aria-hidden="true">📅</span>
    </button>
    <select id="attendanceDate" class="sr-only" tabindex="-1" aria-hidden="true">${dateWindow.map(key=>{
      return `<option value="${escapeHtml(key)}" ${key===selectedAttendanceDate?"selected":""}>${escapeHtml(key)}</option>`;
    }).join("")}</select>
  </div>`;
  const shiftPickerHtml = `<label class="field attendance-shift-dropdown"><span>۲- انتخاب شیفت</span><select id="attendanceShift" class="attendance-compact-select">${shiftsForSelectedDate.length?shiftsForSelectedDate.map(sh=>{
    const count = rosterFor(sh.id, selectedAttendanceDate).length;
    const days = shiftDayKeys(sh).map(d=>dayNames[d]||d).join("، ")||"روز نامشخص";
    const venue = venues.find(v => Number(v.id) === Number(sh.venueId));
    return `<option value="${sh.id}" ${Number(sh.id)===Number(selectedRosterShiftId)?"selected":""}>${escapeHtml(days)} ${toPersianDigits(sh.startTime||"--:--")} تا ${toPersianDigits(sh.endTime||"--:--")} · ${escapeHtml(venue?.name||"سالن")} ـ ${toPersianDigits(count)} نفر</option>`;
  }).join(""):`<option value="">شیفتی با هنرجو برای این تاریخ نیست</option>`}</select></label>`;
  const attendeesHtml = attendees.length ? `<div class="attendance-roster-filters"><button type="button" class="active" data-roster-filter="all">همه (${toPersianDigits(attendees.length)})</button><button type="button" data-roster-filter="present">حاضر</button><button type="button" data-roster-filter="absent">غایب</button><button type="button" data-roster-filter="excused">موجه</button><button type="button" data-roster-filter="unmarked">ثبت‌نشده</button></div><div class="roster-list">${attendees.map(a=>{
    const key=a.studentId!=null?`s-${a.studentId}`:`g-${a.id||a.guestKey}`;
    const avatar=a.photoDataUrl&&String(a.photoDataUrl).startsWith("data:image/")?`<img src="${a.photoDataUrl}" alt="">`:`<span>${escapeHtml((a.name||"؟").trim().slice(0,1))}</span>`;
    return `<article class="roster-student attendance-student" data-roster-key="${escapeHtml(key)}" data-roster-status="${escapeHtml(a.status||"unmarked")}"><div class="attendance-avatar">${avatar}</div><div class="roster-student-main"><strong>${escapeHtml(a.name)}</strong><span class="attendance-status ${statusClass[a.status]||"unmarked"}">${statusLabel[a.status]||"ثبت‌نشده"}</span></div><span class="attendance-select-hint">برای انتخاب یا لغو انتخاب کلیک کنید</span></article>`;
  }).join("")}</div>` : `<p class="empty-state">هنوز هنرجویی در این جلسه وجود ندارد. می‌توانید هنرجو یا مهمان اضافه کنید.</p>`;
  const sessionControlsHtml = session?.status === "cancelled"
    ? `<div class="form-error">این جلسه لغو شده است و برای آن غیبت ثبت نمی‌شود.</div><button class="secondary-button" id="reopenSession">بازگشایی جلسه</button>`
    : `<div class="form-actions attendance-add-actions"><button class="secondary-button" id="cancelThisSession">لغو جلسه</button><button class="secondary-button" id="addNewStudentAttendance">＋ هنرجوی جدید</button><button class="secondary-button" id="addGuestOrMakeupAttendance">＋ مهمان / جبرانی</button></div>${attendeesHtml}`;
  const selectedHtml = selected ? `<section class="panel">
    <div class="roster-heading"><div><h2>${escapeHtml(labelFor(selected))}</h2><p class="muted-note">${toPersianDigits(escapeHtml(dateKey))} · ${escapeHtml(selectedCourse?.name||"دوره نامشخص")} · ${escapeHtml(selectedVenue?.name||"سالن نامشخص")}</p></div><span class="roster-count">${toPersianDigits(attendees.length)} نفر</span></div>${hasNotStartedStudents?`<div class="form-error attendance-start-warning">این تاریخ پیش از اولین شیفت مجاز برای بعضی هنرجویان است؛ حضور و غیاب آن‌ها تا رسیدن اولین شیفت پس از تاریخ شروع کلاس‌ها فعال نمی‌شود.</div>`:""}${sessionControlsHtml}</section>`
    : `<section class="panel"><p class="empty-state">برای این تاریخ شیفتی با هنرجوی ثبت‌نام‌شده پیدا نشد. تاریخ دیگری انتخاب کنید یا از بخش دوره‌ها و شیفت‌ها شیفت بسازید.</p></section>`;
  host.innerHTML = `<div class="page-heading"><div><h2>حضور و غیاب</h2></div></div>
    ${!activeShifts.length && !shiftsForSelectedDate.length ? `<section class="panel"><p class="empty-state">هنوز شیفت فعالی ثبت نشده است. ابتدا از بخش دوره‌ها و شیفت‌ها، شیفت بسازید.</p><button class="secondary-button" id="goCourses">رفتن به مدیریت دوره‌ها و شیفت‌ها</button></section>` : `<section class="panel attendance-picker-panel">${datePickerHtml}${shiftPickerHtml}</section>${selectedHtml}`}<div class="attendance-floating-actions" id="attendanceFloatingActions" hidden><strong id="attendanceFloatingName">هنرجو</strong><div><button type="button" data-floating-attendance="present">حاضر</button><button type="button" data-floating-attendance="absent">غایب</button><button type="button" data-floating-attendance="late">تأخیر</button><button type="button" data-floating-attendance="excused">موجه</button><button type="button" data-floating-attendance="unmarked">ثبت‌نشده</button></div></div>`;
  const selectedAttendanceKeys=new Set();
  const floatingAttendance=host.querySelector("#attendanceFloatingActions");
  let activeRosterFilter="all";
  const statusLabels={present:"حاضر",absent:"غایب",excused:"موجه",late:"تأخیر",makeup:"جبرانی",guest:"مهمان",unmarked:"ثبت‌نشده"};
  const refreshAttendanceRoster=()=>{
    const rows=[...host.querySelectorAll(".attendance-student")];
    const counts={all:rows.length,present:0,absent:0,excused:0,late:0,unmarked:0};
    rows.forEach(row=>{const status=row.dataset.rosterStatus||"unmarked";if(status in counts)counts[status]++;});
    host.querySelectorAll("[data-roster-filter]").forEach(button=>{
      const filter=button.dataset.rosterFilter;
      const labels={all:"همه",present:"حاضر",absent:"غایب",excused:"موجه",late:"تأخیر",unmarked:"ثبت‌نشده"};
      button.textContent=`${labels[filter]||filter} (${toPersianDigits(counts[filter]||0)})`;
      button.classList.toggle("active",filter===activeRosterFilter);
    });
    rows.forEach(row=>{const status=row.dataset.rosterStatus||"unmarked";row.hidden=activeRosterFilter!=="all"&&(activeRosterFilter==="present"?!["present","late"].includes(status):status!==activeRosterFilter);});
  };
  const updateAttendanceRowStatus=(attendee,status)=>{
    attendee.status=status;
    const key=attendee.studentId!=null?`s-${attendee.studentId}`:`g-${attendee.id||attendee.guestKey}`;
    const row=[...host.querySelectorAll(".attendance-student")].find(item=>item.dataset.rosterKey===key);
    if(!row)return;
    row.dataset.rosterStatus=status;
    const badge=row.querySelector(".attendance-status");
    if(badge){badge.className=`attendance-status ${statusClass[status]||"unmarked"}`;badge.textContent=statusLabels[status]||"ثبت‌نشده";}
  };
  const updateBulkSelection=()=>{
    host.querySelectorAll(".attendance-student").forEach(row=>row.classList.toggle("selected-for-attendance",selectedAttendanceKeys.has(row.dataset.rosterKey)));
    host.querySelector("#attendanceFloatingName").textContent=selectedAttendanceKeys.size?`${toPersianDigits(selectedAttendanceKeys.size)} نفر انتخاب شده`:"انتخاب هنرجویان";
    floatingAttendance.hidden=selectedAttendanceKeys.size===0;
  };
  refreshAttendanceRoster();
  host.querySelectorAll(".attendance-student").forEach(row=>row.addEventListener("click",()=>{
    const key=row.dataset.rosterKey;
    if(selectedAttendanceKeys.has(key)) selectedAttendanceKeys.delete(key); else selectedAttendanceKeys.add(key);
    updateBulkSelection();
  }));
  floatingAttendance.querySelectorAll("[data-floating-attendance]").forEach(btn=>btn.addEventListener("click",async()=>{
    if(!selectedAttendanceKeys.size)return;
    btn.disabled=true;
    const nextStatus=btn.dataset.floatingAttendance;
    try{
      const sess=await persistSession("active");
      for(const key of [...selectedAttendanceKeys]){
        const attendee=attendees.find(x=>(x.studentId!=null?`s-${x.studentId}`:`g-${x.id||x.guestKey}`)===key);
        if(!attendee)continue;
        const saved=await saveAttendance(sess,{...(attendee.studentId!=null?{studentId:attendee.studentId}:{guestKey:attendee.guestKey||`guest-${attendee.id}`,guestName:attendee.name,guestPhone:attendee.phone}),type:attendee.type||"enrolled",status:nextStatus});
        if(saved!==false) updateAttendanceRowStatus(attendee,nextStatus);
      }
      selectedAttendanceKeys.clear();
      refreshAttendanceRoster();
      updateBulkSelection();
    }catch(error){
      console.error("Attendance save failed:",error);
      alert("ثبت حضور و غیاب کامل نشد. لطفاً دوباره تلاش کنید.");
    }finally{btn.disabled=false;}
  }));

  if (!activeShifts.length) host.querySelector("#goCourses")?.addEventListener("click",()=>{currentPage="settings";settingsTab="courses";renderApp();});
  host.querySelectorAll("[data-roster-shift]").forEach(btn=>btn.addEventListener("click",()=>{
    selectedRosterShiftId=Number(btn.dataset.rosterShift);
    const nextShift=activeShifts.find(sh=>Number(sh.id)===Number(selectedRosterShiftId));
    const nextCourse=nextShift?courses.find(c=>Number(c.id)===Number(nextShift.courseId)):null;
    selectedAttendanceDate=nearestShiftDate(nextShift,nextCourse,sessions,null);
    const page=document.getElementById("pageContent")||host;
    renderAttendance(page);
  }));
  const softRerenderAttendance = () => {
    // Only rebuild attendance content — avoids full-app white flash.
    const page = document.getElementById("pageContent") || host;
    renderAttendance(page);
  };
  const openAttendanceCalendar = () => {
    const shiftDays = new Set(dateWindow);
    let viewKey = selectedAttendanceDate || jalaliToday;
    let viewDate = jalaliKeyToDate(viewKey) || new Date();
    let parts = localJalaliParts(viewDate);
    const modal = document.createElement("div");
    modal.className = "attendance-modal-backdrop jalali-cal-backdrop";
    const weekdayLabels = ["ش","ی","د","س","چ","پ","ج"]; // sat..fri (columns 0..6)
    const monthNames = ["","فروردین","اردیبهشت","خرداد","تیر","مرداد","شهریور","مهر","آبان","آذر","دی","بهمن","اسفند"];
    const daysInMonth = (y,m) => {
      const keys=[];
      for(let d=1;d<=31;d++){
        const key=`${y}/${String(m).padStart(2,"0")}/${String(d).padStart(2,"0")}`;
        const dt=jalaliKeyToDate(key);
        if(!dt) break;
        const p=localJalaliParts(dt);
        if(p.year!==y||p.month!==m) break;
        keys.push({key, date:dt, day:d});
      }
      return keys;
    };
    const paint = () => {
      const days = daysInMonth(parts.year, parts.month);
      const first = days[0]?.date;
      // JS getDay: 0=Sun..6=Sat. Iranian week starts Saturday → column 0.
      // Map: Sat=6→0, Sun=0→1, Mon=1→2, Tue=2→3, Wed=3→4, Thu=4→5, Fri=5→6
      const startPad = first ? ((first.getDay() + 1) % 7) : 0;
      const cells = [];
      for(let i=0;i<startPad;i++) cells.push(`<span class="jalali-cal-cell empty" aria-hidden="true"></span>`);
      for(const item of days){
        const isSelected = item.key === selectedAttendanceDate;
        const isToday = item.key === jalaliToday;
        const hasShift = shiftDays.has(item.key);
        const disabled = !hasShift;
        cells.push(`<button type="button" class="jalali-cal-cell${hasShift?" has-shift":""}${isSelected?" selected":""}${isToday?" is-today":""}" data-cal-day="${item.key}" ${disabled?"disabled":""}>${toPersianDigits(item.day)}</button>`);
      }
      modal.innerHTML = `<section class="attendance-modal jalali-cal-modal" role="dialog" aria-modal="true" aria-label="تقویم حضور" dir="rtl">
        <div class="attendance-modal-head jalali-cal-head">
          <button type="button" class="cal-nav-btn" id="calNextMonth" aria-label="ماه بعد">‹</button>
          <h3>${monthNames[parts.month]} ${toPersianDigits(parts.year)}</h3>
          <button type="button" class="cal-nav-btn" id="calPrevMonth" aria-label="ماه قبل">›</button>
        </div>
        <div class="jalali-cal-table">
          <div class="jalali-cal-weekdays">${weekdayLabels.map(w=>`<span>${w}</span>`).join("")}</div>
          <div class="jalali-cal-grid">${cells.join("")}</div>
        </div>
        <p class="muted-note jalali-cal-hint">روزهای آبی‌رنگ شیفت دارند و قابل انتخاب‌اند.</p>
        <div class="form-actions"><button type="button" class="secondary-button" id="calClose">بستن</button></div>
      </section>`;
      modal.querySelector("#calClose").onclick = () => modal.remove();
      modal.querySelector("#calPrevMonth").onclick = () => {
        let m = parts.month - 1, y = parts.year;
        if (m < 1) { m = 12; y--; }
        parts = { year:y, month:m, day:1 };
        paint();
      };
      modal.querySelector("#calNextMonth").onclick = () => {
        let m = parts.month + 1, y = parts.year;
        if (m > 12) { m = 1; y++; }
        parts = { year:y, month:m, day:1 };
        paint();
      };
      modal.querySelectorAll("[data-cal-day]").forEach(btn => {
        btn.addEventListener("click", () => {
          const key = parseJalaliKey(btn.dataset.calDay);
          if (!key) return;
          selectedAttendanceDate = key;
          selectedRosterShiftId = null;
          modal.remove();
          softRerenderAttendance();
        });
      });
    };
    paint();
    modal.addEventListener("click", e => { if (e.target === modal) modal.remove(); });
    (document.getElementById("pageContent") || host || document.body).appendChild(modal);
  };
  host.querySelector("#openAttendanceCalendar")?.addEventListener("click", openAttendanceCalendar);
  host.querySelector("#attendanceDate")?.addEventListener("change",e=>{
    const value=parseJalaliKey(e.target.value);
    if(!value){e.target.value=dateKey;return;}
    selectedAttendanceDate=value;
    selectedRosterShiftId=null;
    softRerenderAttendance();
  });
  host.querySelector("#attendanceShift")?.addEventListener("change",e=>{
    const nextId=Number(e.target.value);
    if(!nextId)return;
    selectedRosterShiftId=nextId;
    softRerenderAttendance();
  });
  host.querySelector("#cancelThisSession")?.addEventListener("click",async()=>{
    if(!confirm("جلسه لغو شود؟ با این کار برای هنرجویان غیبت ثبت نمی‌شود."))return;
    await persistSession("cancelled"); renderApp();
  });
  host.querySelector("#reopenSession")?.addEventListener("click",async()=>{if(!confirm("جلسه دوباره فعال شود؟"))return;await persistSession("active");renderApp();});
  host.querySelectorAll("[data-roster-filter]").forEach(btn=>btn.addEventListener("click",()=>{activeRosterFilter=btn.dataset.rosterFilter;refreshAttendanceRoster();}));
  host.querySelector("#addNewStudentAttendance")?.addEventListener("click",async()=>{
    if (!selected) return;
    if (!confirm("برای افزودن هنرجوی جدید، ابتدا باید پرونده کامل او ثبت شود و سپس در دوره و شیفت موردنظر ثبت‌نام شود. اکنون به فرم ثبت‌نام اولیه می‌روید. ادامه می‌دهید؟")) return;
    pendingAttendanceEnrollment = {shiftId:Number(selected.id), date:dateKey};
    currentPage = "settings"; settingsTab="students";
    await showStudentForm();
  });
  host.querySelector("#addGuestOrMakeupAttendance")?.addEventListener("click",async()=>{
    const alreadyIds = new Set(attendees.filter(a=>a.studentId!=null).map(a=>Number(a.studentId)));
    const candidates = students.filter(st=>st.status !== "inactive" && !alreadyIds.has(Number(st.id))).sort((a,b)=>fullName(a).localeCompare(fullName(b),"fa"));
    if (!candidates.length) return alert("هنرجوی دیگری برای افزودن پیدا نشد. برای هنرجوی تازه، ابتدا گزینه «ثبت هنرجوی جدید» را انتخاب کنید.");

    const modal = document.createElement("div");
    modal.className = "attendance-modal-backdrop";
    modal.innerHTML = `<section class="attendance-modal" role="dialog" aria-modal="true" aria-label="افزودن مهمان یا جبرانی">
      <div class="attendance-modal-head"><h3>انتخاب هنرجو</h3><button type="button" class="icon-button" data-modal-close aria-label="بستن">×</button></div>
      <p class="muted-note">ابتدا نام هنرجو را انتخاب کنید.</p>
      <input class="field-input" id="attendanceStudentSearch" type="search" placeholder="جست‌وجوی نام یا کد هنرجو" autocomplete="off">
      <div class="attendance-candidate-list">${candidates.map(st=>`<button type="button" class="attendance-candidate" data-candidate-id="${st.id}"><strong>${escapeHtml(fullName(st))}</strong><small>${escapeHtml(st.code||"بدون کد")} · ${escapeHtml(st.phone||"بدون شماره تماس")}</small><span>انتخاب ←</span></button>`).join("")}</div>
      <div class="attendance-modal-step" id="attendanceModalStep"></div>
    </section>`;
    host.appendChild(modal);
    const closeModal=()=>modal.remove();
    modal.querySelector("[data-modal-close]").addEventListener("click",closeModal);
    modal.addEventListener("click",e=>{if(e.target===modal)closeModal();});
    const search=modal.querySelector("#attendanceStudentSearch");
    search.addEventListener("input",()=>{
      const q=normalizeDigits(search.value).trim().toLocaleLowerCase();
      modal.querySelectorAll("[data-candidate-id]").forEach(btn=>{
        const st=candidates.find(x=>Number(x.id)===Number(btn.dataset.candidateId));
        const hay=normalizeDigits(`${fullName(st)} ${st.code||""} ${st.phone||""}`).toLocaleLowerCase();
        btn.hidden=!hay.includes(q);
      });
    });
    modal.querySelectorAll("[data-candidate-id]").forEach(btn=>btn.addEventListener("click",()=>{
      const student=candidates.find(st=>Number(st.id)===Number(btn.dataset.candidateId));
      if(!student)return;
      modal.querySelector(".attendance-modal-head h3").textContent=fullName(student);
      modal.querySelector(".muted-note").textContent="نوع حضور این هنرجو را انتخاب کنید.";
      search.hidden=true;
      modal.querySelector(".attendance-candidate-list").innerHTML=`<div class="selected-student-chip">${escapeHtml(fullName(student))} · ${escapeHtml(student.code||"")}</div>
        <div class="attendance-choice-grid"><button type="button" class="attendance-choice" data-kind="guest"><strong>مهمان با شهریه</strong><small>برای این جلسه مبلغ دریافت می‌شود</small></button><button type="button" class="attendance-choice" data-kind="makeup"><strong>جبرانی</strong><small>بدون دریافت شهریه جلسه</small></button></div>
        <button type="button" class="secondary-button attendance-back" id="attendanceBackToStudents">بازگشت به فهرست هنرجویان</button>`;
      modal.querySelector("#attendanceBackToStudents").addEventListener("click",()=>{closeModal();host.querySelector("#addGuestOrMakeupAttendance")?.click();});
      modal.querySelectorAll("[data-kind]").forEach(choice=>choice.addEventListener("click",async()=>{
        const kind=choice.dataset.kind;
        let feeDetails={};
        if(kind==="guest"){
          const step=modal.querySelector("#attendanceModalStep");
          modal.querySelector(".attendance-choice-grid").hidden=true;
          modal.querySelector("#attendanceBackToStudents").hidden=true;
          modal.querySelector(".muted-note").textContent="مبلغ شهریه همین جلسه/شیفت را وارد کنید؛ مبلغ ساعتی نیست.";
          step.innerHTML=`<label class="field"><span>شهریه این جلسه (تومان)</span><input id="guestSessionFee" type="text" inputmode="numeric" data-money-input placeholder="مثلاً ۱۵۰۰۰۰"></label><div class="form-actions"><button type="button" class="primary-button" id="confirmGuestFee">ثبت مهمان</button><button type="button" class="secondary-button" id="cancelGuestFee">انصراف</button></div>`;
          modal.querySelector("#cancelGuestFee").addEventListener("click",closeModal);
          modal.querySelector("#confirmGuestFee").addEventListener("click",async()=>{
            const raw=modal.querySelector("#guestSessionFee").value;
            const fee=parseMoney(raw);
            if(!raw.trim()||!Number.isFinite(fee)||fee<0)return alert("مبلغ شهریه این جلسه را به‌درستی وارد کنید.");
            if(!confirm(`شهریه این جلسه برای ${fullName(student)} برابر ${moneyLabel(fee)} است. تأیید می‌کنید؟`))return;
            feeDetails={feeType:"per-session",feeAmount:fee,feePeriod:"session"};
            await finishAdding(student,"guest",feeDetails);
          });
        } else {
          feeDetails={feeType:"makeup",feeAmount:0,feePeriod:"session"};
          await finishAdding(student,"makeup",feeDetails);
        }
      }));
    }));
    async function finishAdding(student,kind,feeDetails){
      const sess=await persistSession("active");
      const sourceEnrollment=enrollments.find(en=>Number(en.studentId)===Number(student.id)&&isEnrollmentActive(en)&&shiftIdsFor(en).some(id=>id!==Number(selected.id)));
      const sourceShiftId=sourceEnrollment?shiftIdsFor(sourceEnrollment).find(id=>Number(id)!==Number(selected.id)):null;
      await saveAttendance(sess,{studentId:Number(student.id),type:kind,status:kind==="guest"?"unmarked":"makeup",...feeDetails,...(sourceShiftId?{sourceShiftId}:{})});
      await logAction(kind==="guest"?"افزودن مهمان شهریه‌دار به جلسه":"افزودن هنرجوی جبرانی به جلسه",`${fullName(student)} · ${kind==="guest"?moneyLabel(feeDetails.feeAmount):"جبرانی"}`);
      closeModal();renderApp();
    }
  });
}

function toPersianDigits(value) {
  return String(value ?? "").replace(/\d/g, d => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);
}

function jalaliMonthKey(date = new Date()) {
  const p = localJalaliParts(date);
  return `${p.year}/${String(p.month).padStart(2,"0")}`;
}
function shiftJalaliMonth(key, offset) {
  const m = String(key || "").match(/^(\d{4})\/(\d{2})$/);
  if (!m) return jalaliMonthKey();
  let year = Number(m[1]), month = Number(m[2]) + Number(offset);
  while (month > 12) { month -= 12; year++; }
  while (month < 1) { month += 12; year--; }
  return `${year}/${String(month).padStart(2,"0")}`;
}
function jalaliMonthLabel(key) {
  const names = ["فروردین","اردیبهشت","خرداد","تیر","مرداد","شهریور","مهر","آبان","آذر","دی","بهمن","اسفند"];
  const m = String(key || "").match(/^(\d{4})\/(\d{2})$/);
  return m ? `${names[Number(m[2])-1] || "ماه نامعتبر"} ${toPersianDigits(m[1])}` : key;
}
function jalaliDateMonth(value) {
  const normalized = parseJalaliKey(value);
  return normalized ? normalized.slice(0,7) : "";
}
async function ensureFinanceStartMonth() {
  let setting = await AcademyDB.get("settings", "financeStartMonth");
  if (!setting?.value) {
    // Finance migration baseline agreed with the academy: 1 Dey 1405.
    setting = { key:"financeStartMonth", value:"1405/10", createdAt:new Date().toISOString() };
    await AcademyDB.add("settings", setting);
  }
  return setting.value;
}
function financeStudentName(student) {
  return student ? fullName(student) : "هنرجوی حذف‌شده";
}

async function renderFinance(host) {
  const financeStartMonth = await ensureFinanceStartMonth();
  const currentMonth = jalaliMonthKey();
  const defaultMonth = currentMonth;
  const months = Array.from({length:133}, (_,i)=>shiftJalaliMonth(currentMonth, i-120));
  if (!months.includes(financeStartMonth)) months.push(financeStartMonth);
  months.sort();
  const selectedMonth = months.includes(host.dataset.financeMonth) ? host.dataset.financeMonth : defaultMonth;
  const [students, courses, enrollments, charges, payments, expenses, venues, shifts] = await Promise.all([
    AcademyDB.getAll("students"), AcademyDB.getAll("courses"), AcademyDB.getAll("enrollments"),
    AcademyDB.getAll("financeCharges"), AcademyDB.getAll("payments"), AcademyDB.getAll("expenses"),
    AcademyDB.getAll("venues"), AcademyDB.getAll("shifts")
  ]);
  const studentById = new Map(students.map(x=>[Number(x.id),x]));
  const financeStudent = financeStudentFilterId ? studentById.get(Number(financeStudentFilterId)) : null;
  const courseById = new Map(courses.map(x=>[Number(x.id),x]));
  const monthCharges = charges.filter(x=>x.month===selectedMonth && (!financeStudentFilterId || Number(x.studentId)===Number(financeStudentFilterId))).sort((a,b)=>financeStudentName(studentById.get(Number(a.studentId))).localeCompare(financeStudentName(studentById.get(Number(b.studentId))),"fa"));
  const paymentByCharge = new Map();
  for(const st of students){const stCharges=charges.filter(c=>Number(c.studentId)===Number(st.id));const stPayments=payments.filter(p=>Number(p.studentId)===Number(st.id));for(const [id,amount] of allocateStudentPayments(stCharges,stPayments))paymentByCharge.set(id,amount);}
  const monthPayments = payments.filter(x=>!x.isCarryoverCredit && jalaliDateMonth(x.date)===selectedMonth && (!financeStudentFilterId || Number(x.studentId)===Number(financeStudentFilterId))).sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  const monthAdjustmentPayments = payments.filter(x=>x.isCarryoverCredit && /تعدیل|افزایش طلب انتقالی|کاهش طلب انتقالی/.test(String(x.method||"")+" "+String(x.description||"")) && jalaliDateMonth(x.date)===selectedMonth && (!financeStudentFilterId || Number(x.studentId)===Number(financeStudentFilterId))).sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  const monthAdjustmentCharges = charges.filter(x=>x.kind==="prior-balance-adjustment" && jalaliDateMonth(x.date)===selectedMonth && (!financeStudentFilterId || Number(x.studentId)===Number(financeStudentFilterId)));
  const monthExpenses = expenses.filter(x=>jalaliDateMonth(x.date)===selectedMonth).sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  // Venue rent is stored as a per-90-minute-shift rate and calculated from scheduled shifts in this Jalali month.
  const monthlyRentByVenue = new Map();
  const monthlyRentShiftDetails = new Map();
  const firstOfMonth = jalaliKeyToDate(`${selectedMonth}/01`);
  if(firstOfMonth){
    const cursor=new Date(firstOfMonth); let guard=0;
    while(jalaliDateMonth(jalaliKey(cursor))===selectedMonth && guard++<32){
      for(const sh of shifts){
        if(sh.status==="inactive" || !shiftOccursOn(sh,cursor))continue;
        const venue=venues.find(v=>Number(v.id)===Number(sh.venueId));
        const course=courses.find(c=>Number(c.id)===Number(sh.courseId));
        if(!venue || (course && !courseIncludesDate(course,cursor)))continue;
        {
          const venueId=Number(venue.id), shiftId=Number(sh.id);
          if(venue.rentPeriod==="perShift")monthlyRentByVenue.set(venueId,(monthlyRentByVenue.get(venueId)||0)+Number(venue.rent||0));
          if(!monthlyRentShiftDetails.has(venueId))monthlyRentShiftDetails.set(venueId,new Map());
          const detail=monthlyRentShiftDetails.get(venueId).get(shiftId)||{count:0,amount:0,name:`${sh.name||"شیفت"} · ${(sh.days||[]).join("، ")} · ${sh.startTime||""}${sh.endTime?` تا ${sh.endTime}`:""}`};
          detail.count++;if(venue.rentPeriod==="perShift")detail.amount+=Number(venue.rent||0);monthlyRentShiftDetails.get(venueId).set(shiftId,detail);
        }
      }
      cursor.setDate(cursor.getDate()+1);
    }
  }
  // Legacy venues whose rent was stored monthly remain monthly; do not multiply their old value.
  for(const venue of venues.filter(v=>v.rentPeriod!=="perShift"&&Number(v.rent||0)>0)) monthlyRentByVenue.set(Number(venue.id),Number(venue.rent||0));
  const calculatedRent = [...monthlyRentByVenue.entries()].reduce((sum,[,amount])=>sum+amount,0);
  const billed = monthCharges.reduce((n,x)=>n+Number(x.amount||0),0);
  const outstanding = monthCharges.reduce((n,x)=>n+Math.max(0,Number(x.amount||0)-(paymentByCharge.get(Number(x.id))||0)),0);
  // Pending first-payment credits reduce the account balance, but are not allocated to invoices until a real payment is recorded.
  const pendingFirstCreditByStudent=new Map();
  for(const st of students){const ps=payments.filter(p=>Number(p.studentId)===Number(st.id));const hasCash=ps.some(p=>!p.isCarryoverCredit&&Number(p.amount||0)>0);const keep=ps.filter(p=>p.isCarryoverCredit&&p.creditPolicy==="keep-credit").reduce((n,p)=>n+Number(p.amount||0),0);const first=hasCash?0:ps.filter(p=>p.isCarryoverCredit&&p.creditPolicy==="first-payment"&&!p.creditReleased).reduce((n,p)=>n+Number(p.amount||0),0);const pending=keep+first;if(pending>0)pendingFirstCreditByStudent.set(Number(st.id),pending);}
  // Only previously issued invoices from earlier Jalali months count as overdue.
  // Current-month unpaid tuition is displayed separately as not-yet-due.
  const overdueCharges = charges.filter(c=>String(c.month||"")<currentMonth && (!financeStudentFilterId || Number(c.studentId)===Number(financeStudentFilterId)));
  const currentDueCharges = charges.filter(c=>String(c.month||"")===currentMonth && (!financeStudentFilterId || Number(c.studentId)===Number(financeStudentFilterId)));
  const remainingForCharge = c=>Math.max(0,Number(c.amount||0)-(paymentByCharge.get(Number(c.id))||0));
  const overdueRawByStudent=new Map();
  overdueCharges.forEach(c=>overdueRawByStudent.set(Number(c.studentId),(overdueRawByStudent.get(Number(c.studentId))||0)+remainingForCharge(c)));
  const overdueCreditUsedByStudent=new Map();
  for(const [id,raw] of overdueRawByStudent)overdueCreditUsedByStudent.set(id,Math.min(raw,pendingFirstCreditByStudent.get(id)||0));
  const overdueTotal=[...overdueRawByStudent.entries()].reduce((n,[id,raw])=>n+Math.max(0,raw-(overdueCreditUsedByStudent.get(id)||0)),0);
  const currentRawByStudent=new Map();
  currentDueCharges.forEach(c=>currentRawByStudent.set(Number(c.studentId),(currentRawByStudent.get(Number(c.studentId))||0)+remainingForCharge(c)));
  const currentDueTotal=[...currentRawByStudent.entries()].reduce((n,[id,raw])=>n+Math.max(0,raw-Math.max(0,(pendingFirstCreditByStudent.get(id)||0)-(overdueCreditUsedByStudent.get(id)||0))),0);
  const debtByStudent = new Map();
  overdueCharges.forEach(c=>{
    const remain=remainingForCharge(c); if(remain<=0)return;
    const id=Number(c.studentId), old=debtByStudent.get(id)||{studentId:id,total:0,months:new Set(),items:[]};
    old.total+=remain; old.months.add(c.month); old.items.push(c); debtByStudent.set(id,old);
  });
  for(const [id,row] of debtByStudent)row.total=Math.max(0,row.total-(overdueCreditUsedByStudent.get(id)||0));
  const overdueStudentRows=[...debtByStudent.values()].filter(x=>x.total>0).sort((a,b)=>b.total-a.total);
  const collected = monthPayments.filter(isCashReceipt).reduce((n,x)=>n+Number(x.amount||0),0);
  const expenseTotal = monthExpenses.reduce((n,x)=>n+Number(x.amount||0),0) + calculatedRent;
  const summaryMode=host.dataset.financeSummaryMode||"monthly";
  const summaryCutoff=host.dataset.financeCutoff||jalaliKey();
  const summaryCutoffMonth=jalaliDateMonth(summaryCutoff)||currentMonth;
  const asOfCharges=charges.filter(c=>String(c.month||"")<=""+summaryCutoffMonth && (!financeStudentFilterId||Number(c.studentId)===Number(financeStudentFilterId)));
  const asOfPayments=payments.filter(p=>String(p.date||"")<=summaryCutoff&&(!financeStudentFilterId||Number(p.studentId)===Number(financeStudentFilterId)));
  const asOfAllocation=allocateStudentPayments(asOfCharges,asOfPayments);
  const cumulativeBilled=asOfCharges.reduce((n,c)=>n+Number(c.amount||0),0);
  const cumulativePaid=asOfPayments.filter(isCashReceipt).reduce((n,p)=>n+Number(p.amount||0),0);
  const cumulativeOutstandingRaw=asOfCharges.reduce((n,c)=>n+Math.max(0,Number(c.amount||0)-(asOfAllocation.get(Number(c.id))||0)),0);
  let asOfPendingCredits=0;
  for(const st of students){const ps=asOfPayments.filter(p=>Number(p.studentId)===Number(st.id));const hasCash=ps.some(p=>!p.isCarryoverCredit&&Number(p.amount||0)>0);asOfPendingCredits+=ps.filter(p=>p.isCarryoverCredit&&(p.creditPolicy==="keep-credit"||(p.creditPolicy==="first-payment"&&!p.creditReleased&&!hasCash))).reduce((n,p)=>n+Number(p.amount||0),0);}
  const cumulativeOutstanding=Math.max(0,cumulativeOutstandingRaw-asOfPendingCredits);
  const cumulativeExpenses=expenses.filter(x=>String(x.date||"")<=summaryCutoff).reduce((n,x)=>n+Number(x.amount||0),0);
  let cumulativeRent=0;
  const cutoffDateObj=parseJalaliKey(summaryCutoff)?jalaliKeyToDate(summaryCutoff):new Date();
  const rentStartObj=jalaliKeyToDate(`${financeStartMonth}/01`);
  if(rentStartObj&&cutoffDateObj&&cutoffDateObj>=rentStartObj){
    const cursor=new Date(rentStartObj);let guard=0;
    while(cursor<=cutoffDateObj&&guard++<5000){
      for(const sh of shifts){if(sh.status==="inactive"||!shiftOccursOn(sh,cursor))continue;const v=venues.find(x=>Number(x.id)===Number(sh.venueId));const c=courses.find(x=>Number(x.id)===Number(sh.courseId));if(v?.rentPeriod==="perShift"&&(!c||courseIncludesDate(c,cursor)))cumulativeRent+=Number(v.rent||0);}
      cursor.setDate(cursor.getDate()+1);
    }
    const startMonthNum=Number(financeStartMonth.slice(0,4))*12+Number(financeStartMonth.slice(5,7));
    const endMonthNum=Number(summaryCutoffMonth.slice(0,4))*12+Number(summaryCutoffMonth.slice(5,7));
    const monthCount=Math.max(0,endMonthNum-startMonthNum+1);
    cumulativeRent+=venues.filter(v=>v.rentPeriod!=="perShift"&&Number(v.rent||0)>0).reduce((n,v)=>n+Number(v.rent||0)*monthCount,0);
  }
  const cumulativeExpenseTotal=cumulativeExpenses+cumulativeRent;
  const summaryCollected=summaryMode==="cumulative"?cumulativePaid:collected;
  const summaryDebt=summaryMode==="cumulative"?cumulativeOutstanding:overdueTotal;
  const summaryMonthRaw=asOfCharges.filter(c=>String(c.month||"")===summaryCutoffMonth).reduce((n,c)=>n+Math.max(0,Number(c.amount||0)-(asOfAllocation.get(Number(c.id))||0)),0);
  const summaryPriorRaw=asOfCharges.filter(c=>String(c.month||"")<summaryCutoffMonth).reduce((n,c)=>n+Math.max(0,Number(c.amount||0)-(asOfAllocation.get(Number(c.id))||0)),0);
  const summaryDue=summaryMode==="cumulative"?Math.max(0,summaryMonthRaw-Math.max(0,asOfPendingCredits-summaryPriorRaw)):currentDueTotal;
  const summaryExpense=summaryMode==="cumulative"?cumulativeExpenseTotal:expenseTotal;
  const pendingCreditAppliedToCharge=new Map();
  for(const [studentId,credit] of pendingFirstCreditByStudent){let remainingCredit=credit;const ordered=charges.filter(c=>Number(c.studentId)===studentId).slice().sort((a,b)=>chargeChronologyKey(a).localeCompare(chargeChronologyKey(b)));for(const charge of ordered){if(remainingCredit<=0)break;const open=remainingForCharge(charge);const used=Math.min(open,remainingCredit);if(used>0){pendingCreditAppliedToCharge.set(Number(charge.id),used);remainingCredit-=used;}}}
  const netRemainingForCharge=c=>Math.max(0,remainingForCharge(c)-(pendingCreditAppliedToCharge.get(Number(c.id))||0));
  const openCharges = charges.filter(c=>
    (!financeStudentFilterId || Number(c.studentId)===Number(financeStudentFilterId)) && netRemainingForCharge(c)>0
  ).sort((a,b)=>String(a.month||"").localeCompare(String(b.month||"")) || Number(a.id)-Number(b.id));
  const chargeOptions = openCharges.map(c=>{
    const remaining=netRemainingForCharge(c);
    const student=studentById.get(Number(c.studentId));
    const course=courseById.get(Number(c.courseId));
    return `<option value="${c.id}" data-net-remaining="${remaining}">${escapeHtml(financeStudentName(student))} · ${escapeHtml((c.kind==="prior-balance"?"بدهی دوره قبل":jalaliMonthLabel(c.month||"")))} · ${escapeHtml(c.kind==="prior-balance"?"سوابق قبل از راه‌اندازی":(course?.name||"دوره نامشخص"))} · مانده ${toPersianDigits(remaining.toLocaleString("en-US"))}</option>`;
  }).join("");
  const monthOptions = months.map(m=>`<option value="${m}" ${m===selectedMonth?"selected":""}>${escapeHtml(jalaliMonthLabel(m))}</option>`).join("");
  const tuitionCourseId=Number(host.dataset.tuitionCourseId||courses[0]?.id||0);
  const tuitionCourse=courses.find(c=>Number(c.id)===tuitionCourseId);
  const tuitionCourseOptions=courses.slice().sort((a,b)=>String(a.name||"").localeCompare(String(b.name||""),"fa")).map(c=>`<option value="${c.id}" ${Number(c.id)===tuitionCourseId?"selected":""}>${escapeHtml(c.name)}${c.status==="inactive"?" · غیرفعال":""}</option>`).join("");
  const tuitionCutoffMonth=shiftJalaliMonth(jalaliMonthKey(),-1);
  const tuitionPaymentByCharge=new Map();
  for(const st of students){const stCharges=charges.filter(c=>Number(c.studentId)===Number(st.id)&&String(c.month||"")<=tuitionCutoffMonth);const stPayments=payments.filter(p=>Number(p.studentId)===Number(st.id)&&(p.isCarryoverCredit||(jalaliDateMonth(p.date)&&jalaliDateMonth(p.date)<=tuitionCutoffMonth)));for(const [id,amount] of allocateStudentPayments(stCharges,stPayments))tuitionPaymentByCharge.set(id,amount);}
  const tuitionStudentIds=[...new Set(enrollments.filter(en=>Number(en.courseId)===tuitionCourseId).map(en=>Number(en.studentId)))];
  const tuitionRows=tuitionStudentIds.map(id=>{
    const st=studentById.get(id);
    const studentCourseCharges=charges.filter(ch=>Number(ch.studentId)===id&&(ch.kind==="prior-balance"||(Number(ch.courseId??enrollments.find(en=>Number(en.id)===Number(ch.enrollmentId))?.courseId)===tuitionCourseId&&String(ch.month||"")<=tuitionCutoffMonth)));
    const billedToDate=studentCourseCharges.reduce((n,ch)=>n+Number(ch.amount||0),0);
    const paidToDate=studentCourseCharges.reduce((n,ch)=>n+(tuitionPaymentByCharge.get(Number(ch.id))||0),0);
    const rawDue=studentCourseCharges.reduce((n,ch)=>n+Math.max(0,Number(ch.amount||0)-(tuitionPaymentByCharge.get(Number(ch.id))||0)),0);
    return {id,student:st,billed:billedToDate,paid:paidToDate,due:Math.max(0,rawDue-(pendingFirstCreditByStudent.get(id)||0))};
  }).filter(x=>x.student).sort((a,b)=>a.student.lastName?.localeCompare(b.student.lastName||"","fa")||a.student.firstName?.localeCompare(b.student.firstName||"","fa"));
  const tuitionTotals=tuitionRows.reduce((o,x)=>({billed:o.billed+x.billed,paid:o.paid+x.paid,due:o.due+x.due}),{billed:0,paid:0,due:0});
  const tuitionTableHtml=tuitionRows.length?`<div class="table-wrap"><table class="data-table tuition-course-table"><thead><tr><th>هنرجو</th><th>پرداخت/اعتبار تخصیص‌یافته تا پایان ${escapeHtml(jalaliMonthLabel(tuitionCutoffMonth))}</th><th>بدهی</th></tr></thead><tbody>${tuitionRows.map(x=>`<tr class="tuition-student-row" data-tuition-student="${x.id}" tabindex="0"><td><strong>${escapeHtml(fullName(x.student))}</strong><small>${escapeHtml(x.student.code||"")}</small></td><td>${moneyLabel(x.paid)}</td><td class="${x.due>0?"text-danger":""}">${moneyLabel(x.due)}</td></tr>`).join("")}</tbody><tfoot><tr><th>جمع</th><th>${moneyLabel(tuitionTotals.paid)}</th><th>${moneyLabel(tuitionTotals.due)}</th></tr></tfoot></table></div>`:`<p class="empty-state">برای این دوره هنوز هنرجویی ثبت‌نام نشده است.</p>`;
  const chargesHtml = monthCharges.length ? monthCharges.map(c=>{
    const student=studentById.get(Number(c.studentId));
    const paid=paymentByCharge.get(Number(c.id))||0;
    const remain=Math.max(0,Number(c.amount||0)-paid);
    const course=courseById.get(Number(c.courseId));
    return `<article class="record-row finance-record"><strong>${escapeHtml(financeStudentName(student))} · ${escapeHtml(student?.code||"")}</strong><small>${escapeHtml(course?.name||"دوره نامشخص")} · مبلغ صورتحساب: ${moneyLabel(c.amount)} · پرداخت‌شده: ${moneyLabel(paid)} · مانده: <b>${moneyLabel(remain)}</b></small>${c.kind==="first-month"?'<small>شهریه توافقی ماه اول</small>':""}<div class="record-actions"><button type="button" class="text-action" data-edit-charge="${c.id}">ویرایش صورتحساب</button><button type="button" class="text-action danger-action" data-delete-charge="${c.id}">حذف صورتحساب</button></div></article>`;
  }).join("") : `<p class="empty-state">برای این ماه هنوز صورتحسابی ثبت نشده است. با دکمه «ایجاد صورتحساب ماه» صورتحساب ثبت‌نام‌های واجد شرایط ساخته می‌شود.</p>`;
  const cashPaymentHtml = monthPayments.map(p=>{
    const student=studentById.get(Number(p.studentId));
    const charge=charges.find(c=>Number(c.id)===Number(p.chargeId));
    return `<article class="record-row"><strong>${escapeHtml(financeStudentName(student))} · ${moneyLabel(p.amount)}</strong><small>${escapeHtml(p.date||"")} · نوع پرداخت: ${escapeHtml(p.method||"نامشخص")}${charge?` · صورتحساب ${escapeHtml(charge.month||"")}`:" · پرداخت ثبت‌شده در پرونده هنرجو"}</small>${p.reference?`<small>پیگیری: ${escapeHtml(p.reference)}</small>`:""}<div class="record-actions"><button type="button" class="text-action" data-edit-payment="${p.id}">ویرایش</button><button type="button" class="text-action danger-action" data-delete-payment="${p.id}">حذف</button></div></article>`;
  }).join("");
  const adjustmentHtml=[...monthAdjustmentPayments.map(p=>{const st=studentById.get(Number(p.studentId));return `<article class="record-row"><strong>اصلاح مالی · ${escapeHtml(financeStudentName(st))} · ${moneyLabel(p.amount)}</strong><small>${escapeHtml(p.date||"")} · ${escapeHtml(p.method||"تعدیل مانده انتقالی")}</small><small>${escapeHtml(p.description||"")}</small></article>`;}),...monthAdjustmentCharges.map(c=>{const st=studentById.get(Number(c.studentId));return `<article class="record-row"><strong>اصلاح مالی · ${escapeHtml(financeStudentName(st))} · ${moneyLabel(c.amount)}</strong><small>${escapeHtml(c.date||"")} · افزایش بدهی انتقالی</small><small>${escapeHtml(c.description||"")}</small></article>`;})].join("");
  const paymentHtml = cashPaymentHtml + adjustmentHtml || `<p class="empty-state">در این ماه پرداختی یا اصلاح مالی ثبت نشده است.</p>`;
  const manualExpenseHtml = monthExpenses.map(x=>`<article class="record-row"><strong>${escapeHtml(x.title||x.category)} · ${moneyLabel(x.amount)}</strong><small>${escapeHtml(x.date||"")} · ${escapeHtml(x.category||"سایر")} ${x.payee?`· ${escapeHtml(x.payee)}`:""}</small>${x.notes?`<small>${escapeHtml(x.notes)}</small>`:""}<div class="record-actions"><button type="button" class="text-action" data-edit-expense="${x.id}">ویرایش</button><button type="button" class="text-action danger-action" data-delete-expense="${x.id}">حذف</button></div></article>`).join("");
  const rentExpenseHtml = [...monthlyRentByVenue.entries()].map(([venueId,amount])=>{const venue=venues.find(v=>Number(v.id)===venueId);const details=[...(monthlyRentShiftDetails.get(venueId)||new Map()).values()];const detailHtml=details.length?`<div class="record-list">${details.map(d=>`<div class="record-row"><strong>${escapeHtml(d.name)}</strong><small>${toPersianDigits(d.count)} شیفت${venue?.rentPeriod==="perShift"?` × ${moneyLabel(venue?.rent||0)} = ${moneyLabel(d.amount)}`:" · محاسبه هزینه طبق اجاره ماهانه سالن"}</small></div>`).join("")}</div>`:"";return `<article class="record-row calculated-rent-row"><strong>اجاره سالن ${escapeHtml(venue?.name||"")} · ${moneyLabel(amount)}</strong><small>${venue?.rentPeriod==="perShift"?`جزئیات ${escapeHtml(jalaliMonthLabel(selectedMonth))} بر اساس شیفت‌های برنامه‌ریزی‌شده`:"اجاره ماهانه قدیمی؛ مبلغ قبلی بدون تغییر حفظ شده است."}</small>${detailHtml}<small><strong>جمع هزینه این سالن: ${moneyLabel(amount)}</strong></small></article>`;}).join("");
  const expenseHtml = manualExpenseHtml + rentExpenseHtml || `<p class="empty-state">هزینه‌ای برای این ماه ثبت نشده است.</p>`;

  host.innerHTML = `
    <div class="page-heading"><div><h2>${financeStudent ? `امور مالی · ${escapeHtml(fullName(financeStudent))}` : "امور مالی"}</h2><div class="muted-note">${financeStudent ? "دفتر شهریه و پرداخت‌های این هنرجو" : "دفتر شهریه، پرداخت‌ها و هزینه‌های آکادمی"}</div></div>${financeStudent ? `<button class="back-button" id="backToStudentProfile">بازگشت به پرونده</button>` : ""}</div>
    <nav class="finance-tabs finance-tabs-redesigned" role="tablist" aria-label="بخش‌های مالی">
      <button type="button" data-finance-tab="overview" class="${financeTab==="overview"?"active":""}">نمای کلی</button>
      <button type="button" data-finance-tab="receive" class="${financeTab==="receive"?"active":""}">دریافت</button>
      <button type="button" data-finance-tab="debts" class="${financeTab==="debts"?"active":""}">بدهی‌ها</button>
      <button type="button" data-finance-tab="tuition" class="${financeTab==="tuition"?"active":""}">صورتحساب‌ها</button>
      <button type="button" data-finance-tab="expenses" class="${financeTab==="expenses"?"active":""}">هزینه‌ها</button>
      <button type="button" data-finance-tab="reports" class="${financeTab==="reports"?"active":""}">گزارش‌ها</button>
    </nav>
    <section class="finance-overview" data-finance-section="overview">
      <div class="finance-overview-heading"><h2>خلاصه وضعیت مالی</h2><span class="muted-note">${summaryMode==="cumulative"?`تجمعی تا ${escapeHtml(summaryCutoff)}`:escapeHtml(jalaliMonthLabel(selectedMonth))}</span></div>
      <div class="form-grid"><label class="field"><span>نوع گزارش</span><select id="financeSummaryMode"><option value="monthly" ${summaryMode==="monthly"?"selected":""}>گزارش ماهانه</option><option value="cumulative" ${summaryMode==="cumulative"?"selected":""}>گزارش تجمعی تا تاریخ</option></select></label><label class="field" id="financeCutoffField" ${summaryMode!=="cumulative"?"hidden":""}><span>تا تاریخ</span><input id="financeCutoff" maxlength="10" placeholder="۱۴۰۵/۰۹/۲۳" value="${escapeHtml(summaryCutoff)}"></label></div>
      <div class="finance-stats">
        <div class="finance-stat"><small>${summaryMode==="cumulative"?"مجموع دریافتی تا تاریخ انتخابی":`دریافتی ${escapeHtml(jalaliMonthLabel(selectedMonth))}`}</small><strong>${moneyLabel(summaryCollected)}</strong></div>
        <div class="finance-stat"><small>${summaryMode==="cumulative"?"مانده بدهی تا تاریخ انتخابی":"بدهی عقب‌افتاده"}</small><strong class="${summaryDebt>0?"text-danger":""}">${moneyLabel(summaryDebt)}</strong></div>
        <div class="finance-stat"><small>${summaryMode==="cumulative"?"شهریه سررسیدنشده تا تاریخ انتخابی":"شهریه سررسیدنشده"}</small><strong>${moneyLabel(summaryDue)}</strong></div>
        <div class="finance-stat"><small>${summaryMode==="cumulative"?"مجموع هزینه تا تاریخ انتخابی":`هزینه ${escapeHtml(jalaliMonthLabel(selectedMonth))}`}</small><strong>${moneyLabel(summaryExpense)}</strong></div>
      </div>
      <div class="finance-shortcuts">
        <button type="button" class="quick-link" data-finance-go="receive"><span>＋</span>ثبت دریافت شهریه<small>ثبت پرداخت کامل یا بخشی از صورتحساب</small></button>
        <button type="button" class="quick-link" data-finance-go="debts"><span>!</span>مشاهده بدهکاران<small>${toPersianDigits(overdueStudentRows.length)} هنرجوی دارای بدهی عقب‌افتاده</small></button>
        <button type="button" class="quick-link" data-finance-go="reports"><span>▤</span>گزارش‌های مالی<small>گزارش هنرجو و گزارش مدیریتی</small></button>
        <button type="button" class="quick-link" data-finance-go="expenses"><span>−</span>ثبت و مشاهده هزینه‌ها<small>هزینه‌های ثبت‌شده و اجاره سالن</small></button>
      </div>
      <p class="muted-note">بدهی عقب‌افتاده فقط از مانده صورتحساب‌های ماه‌های قبل تشکیل شده است. شهریه ماه جاری تا پایان ماه در گروه سررسیدنشده قرار می‌گیرد.</p>
    </section>
    <section class="panel finance-month-panel" data-finance-section="overview expenses">
      <label class="field"><span>ماه مالی</span><select id="financeMonth">${monthOptions}</select></label>
      <p class="muted-note">شروع محاسبه بدهی‌های جدید: ${escapeHtml(jalaliMonthLabel(financeStartMonth))}. برای ماه‌های قبل از این تاریخ صورتحساب خودکار ایجاد نمی‌شود.</p>
    </section>
    <section class="panel finance-month-panel" data-finance-section="tuition">
      <label class="field"><span>دوره</span><select id="tuitionCourse" ${courses.length?"":"disabled"}>${tuitionCourseOptions||'<option value="">هنوز دوره‌ای ثبت نشده است</option>'}</select></label>
      <p class="muted-note">گزارش پرداختی و بدهی تا پایان ماه قبل از تاریخ جاری (${escapeHtml(jalaliMonthLabel(tuitionCutoffMonth))}) محاسبه می‌شود. دوره‌های فعال و غیرفعال در فهرست قرار دارند.</p>
      <div class="finance-stats"><div class="finance-stat"><small>تعداد هنرجویان دوره</small><strong>${toPersianDigits(tuitionRows.length)}</strong></div><div class="finance-stat"><small>مجموع پرداختی</small><strong>${moneyLabel(tuitionTotals.paid)}</strong></div><div class="finance-stat"><small>مجموع بدهی</small><strong>${moneyLabel(tuitionTotals.due)}</strong></div></div>
      ${tuitionTableHtml}
      <div class="form-actions"><button class="primary-button" id="generateCharges" data-finance-section="tuition" ${selectedMonth<financeStartMonth?"disabled":""}>ایجاد صورتحساب ماه جاری</button></div>
      <div class="muted-note" id="financeStatus" data-finance-section="tuition" role="status"></div>
    </section>
    <section class="finance-stats" data-finance-section="expenses">
      <div class="finance-stat"><small>کل صورتحساب ماه</small><strong>${moneyLabel(billed)}</strong></div>
      <div class="finance-stat"><small>دریافتی در این ماه</small><strong>${moneyLabel(collected)}</strong></div>
      <div class="finance-stat"><small>مانده صورتحساب‌ها</small><strong>${moneyLabel(outstanding)}</strong></div>
      ${!financeStudent ? `<div class="finance-stat"><small>هزینه‌های ثبت‌شده</small><strong>${moneyLabel(expenseTotal)}</strong></div>` : ""}
    </section>
    <section class="panel" data-finance-section="debts">
      <div class="finance-section-heading"><div><h2>بدهی‌های عقب‌افتاده</h2><p class="muted-note">مانده صورتحساب‌های ماه‌های قبل و بدهی انتقالی از دوره‌های قبلی؛ شهریه ماه جاری در این فهرست محاسبه نمی‌شود.</p></div><strong class="finance-section-total">${moneyLabel(overdueTotal)}</strong></div>
      ${overdueStudentRows.length?`<div class="table-wrap"><table class="data-table"><thead><tr><th>هنرجو</th><th>ماه‌های بدهی</th><th>مانده بدهی</th></tr></thead><tbody>${overdueStudentRows.map(x=>{const st=studentById.get(x.studentId);return `<tr class="finance-debtor-row" data-debtor-student="${x.studentId}" tabindex="0"><td><strong>${escapeHtml(financeStudentName(st))}</strong><small>${escapeHtml(st?.code||"")}</small></td><td>${[...x.months].sort().map(m=>escapeHtml((m==="0000/00"?"بدهی دوره قبل":jalaliMonthLabel(m)))).join("، ")}</td><td class="text-danger"><strong>${moneyLabel(x.total)}</strong></td></tr>`;}).join("")}</tbody></table></div>`:`<p class="empty-state">در حال حاضر صورتحساب عقب‌افتاده‌ای ثبت نشده است.</p>`}
      <div class="finance-stats finance-debt-summary"><div class="finance-stat"><small>بدهی عقب‌افتاده</small><strong class="text-danger">${moneyLabel(overdueTotal)}</strong></div><div class="finance-stat"><small>شهریه سررسیدنشده ماه جاری</small><strong>${moneyLabel(currentDueTotal)}</strong></div></div>
    </section>
    <section class="panel" data-finance-section="tuition"><h2>صورتحساب شهریه هنرجویان</h2><p class="muted-note">برای بررسی و ایجاد صورتحساب‌ها، دوره و ماه را انتخاب کنید. ثبت دریافت از بخش مستقل «دریافت» انجام می‌شود.</p><div class="record-list">${chargesHtml}</div></section>
    <section class="panel" data-finance-section="tuition">
      <h2>ثبت دریافت شهریه</h2>
      <form id="paymentForm">
        <label class="field"><span>صورتحساب هنرجو</span><select name="chargeId" required><option value="">انتخاب صورتحساب دارای مانده</option>${chargeOptions}</select></label>
        <div class="form-grid">
          <label class="field"><span>مبلغ پرداختی (تومان)</span><input name="amount" type="text" inputmode="numeric" data-money-input min="1" step="1" required></label>
          <label class="field"><span>تاریخ دریافت شمسی</span><input name="date" required maxlength="10" value="${jalaliKey()}" placeholder="۱۴۰۵/۱۰/۰۱"></label>
          <label class="field"><span>روش پرداخت</span><select name="method"><option>کارت‌به‌کارت</option><option>کارت‌خوان</option><option>نقدی</option><option>انتقال بانکی</option><option>غیر نقدی</option></select></label>
          <label class="field"><span>شماره پیگیری (اختیاری)</span><input name="reference" maxlength="80"></label>
        </div>
        <label class="field"><span>توضیحات (اختیاری)</span><input name="notes" maxlength="250"></label>
        <p class="muted-note">روش «غیر نقدی» در تسویه شهریه محاسبه می‌شود، اما به جمع دریافتی نقدی آکادمی اضافه نمی‌شود.</p>
        <div class="form-actions"><button class="small-primary" type="submit" ${!chargeOptions?"disabled":""}>ثبت پرداخت</button></div>
      </form>
    </section>
    <section class="panel" data-finance-section="receive"><h2>سوابق دریافت و اصلاحات مالی در ${escapeHtml(jalaliMonthLabel(selectedMonth))}</h2><div class="record-list">${paymentHtml}</div></section>
    ${!financeStudent ? `<section class="panel" data-finance-section="expenses">
      <h2>ثبت هزینه آکادمی</h2>
      <form id="expenseForm">
        <div class="form-grid">
          <label class="field"><span>عنوان هزینه</span><input name="title" required maxlength="100" placeholder="مثلاً اجاره سالن"></label>
          <label class="field"><span>دسته‌بندی</span><select name="category"><option>اجاره سالن</option><option>حقوق مربی</option><option>تجهیزات ورزشی</option><option>حمل‌ونقل</option><option>آب و برق و خدمات</option><option>تبلیغات</option><option>سایر</option></select></label>
          <label class="field"><span>مبلغ (تومان)</span><input name="amount" type="text" inputmode="numeric" data-money-input min="1" step="1" required></label>
          <label class="field"><span>تاریخ پرداخت شمسی</span><input name="date" required maxlength="10" value="${jalaliKey()}" placeholder="۱۴۰۵/۱۰/۰۱"></label>
          <label class="field"><span>پرداخت به (اختیاری)</span><input name="payee" maxlength="100"></label>
          <label class="field"><span>دوره مرتبط (اختیاری)</span><select name="courseId"><option value="">هزینه عمومی</option>${courses.map(c=>`<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select></label>
          <label class="field"><span>سالن مرتبط (اختیاری)</span><select name="venueId"><option value="">بدون سالن مشخص</option>${venues.map(v=>`<option value="${v.id}">${escapeHtml(v.name)}</option>`).join("")}</select></label>
        </div>
        <label class="field"><span>توضیحات</span><input name="notes" maxlength="250"></label>
        <div class="form-actions"><button class="small-primary" type="submit">ثبت هزینه</button></div>
      </form>
    </section>
    <section class="panel" data-finance-section="expenses"><h2>هزینه‌های ثبت‌شده در ${escapeHtml(jalaliMonthLabel(selectedMonth))}</h2><div class="record-list">${expenseHtml}</div></section>` : ""}
    <section class="panel" data-finance-section="reports"><h2>گزارش‌های مالی</h2><p class="muted-note">گزارش مالی هر هنرجو و گزارش درآمد و هزینه بر اساس ماه و دوره از این بخش قابل دسترسی است.</p><div class="quick-links"><button class="quick-link" id="financeStudentReport"><span>👤</span>گزارش مالی هنرجو</button><button class="quick-link" id="financeAcademyReport"><span>📊</span>گزارش درآمد و هزینه</button></div></section>
    <p class="muted-note finance-footnote">مبالغ صورتحساب هنگام ایجاد ذخیره می‌شوند؛ تغییر شهریه ثبت‌نام در آینده، صورتحساب‌های قبلی را تغییر نمی‌دهد. برای اصلاح سوابق مالی باید عملیات اصلاحی جداگانه و با تأیید مدیر طراحی شود.</p>`;

  host.dataset.financeMonth=selectedMonth;
  const applyFinanceTab=()=>{
    host.querySelectorAll("[data-finance-section]").forEach(el=>{const sections=String(el.dataset.financeSection||"").split(/\s+/);el.hidden=!sections.includes(financeTab);});
    host.querySelectorAll("[data-finance-tab]").forEach(el=>el.classList.toggle("active",el.dataset.financeTab===financeTab));
  };
  host.querySelectorAll("[data-finance-go]").forEach(btn=>btn.addEventListener("click",()=>{financeTab=btn.dataset.financeGo;applyFinanceTab();}));
  host.querySelectorAll("[data-finance-tab]").forEach(btn=>btn.addEventListener("click",()=>{financeTab=btn.dataset.financeTab;applyFinanceTab();}));
  host.querySelector("#financeStudentReport")?.addEventListener("click",()=>{reportPresetType="student";reportReturnPage="finance";currentPage="reports";renderApp();});
  host.querySelector("#financeAcademyReport")?.addEventListener("click",()=>{reportPresetType="academy";reportReturnPage="finance";currentPage="reports";renderApp();});
  applyFinanceTab();
  host.querySelector("#tuitionCourse")?.addEventListener("change",e=>{host.dataset.tuitionCourseId=e.target.value;renderFinance(host);});
  host.querySelectorAll("[data-debtor-student]").forEach(row=>{
    const openProfile=()=>{currentStudentProfileId=Number(row.dataset.debtorStudent);financeStudentFilterId=null;currentPage="studentProfile";renderApp();};
    row.addEventListener("click",openProfile);
    row.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();openProfile();}});
  });
  host.querySelectorAll("[data-tuition-student]").forEach(row=>{
    const openProfile=()=>{currentStudentProfileId=Number(row.dataset.tuitionStudent);financeStudentFilterId=null;currentPage="studentProfile";renderApp();};
    row.addEventListener("click",openProfile);
    row.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();openProfile();}});
  });
  host.querySelector("#backToStudentProfile")?.addEventListener("click",()=>{currentStudentProfileId=Number(financeStudentFilterId);financeStudentFilterId=null;currentPage="studentProfile";renderApp();});
  host.querySelector("#financeMonth")?.addEventListener("change", e=>{host.dataset.financeMonth=e.target.value;renderFinance(host);});
  host.querySelector("#financeSummaryMode")?.addEventListener("change",e=>{host.dataset.financeSummaryMode=e.target.value;renderFinance(host);});
  host.querySelector("#financeCutoff")?.addEventListener("change",e=>{const d=parseJalaliKey(e.target.value);if(!d){alert("تاریخ را به شکل سال/ماه/روز شمسی وارد کنید.");return;}host.dataset.financeCutoff=d;host.dataset.financeSummaryMode="cumulative";renderFinance(host);});
  host.querySelector("#generateCharges").addEventListener("click", async ()=>{
    const button=host.querySelector("#generateCharges"), status=host.querySelector("#financeStatus");
    button.disabled=true; status.textContent="در حال بررسی ثبت‌نام‌ها...";
    try {
      const allCharges=await AcademyDB.getAll("financeCharges");
      const allEnrollments=await AcademyDB.getAll("enrollments");
      const [allShiftsForFinance,allCoursesForFinance]=await Promise.all([AcademyDB.getAll("shifts"),AcademyDB.getAll("courses")]);
      let created=0, skipped=0;
      const groupKeys=new Set();
      for(const en of allEnrollments){
        if(en.feePeriod==="session") { skipped++; continue; }
        if(financeStudentFilterId&&Number(en.studentId)!==Number(financeStudentFilterId))continue;
        const window=tuitionEnrollmentWindow(en,allShiftsForFinance,allCoursesForFinance);
        if(!window||window.startMonth>selectedMonth||(window.endMonth&&window.endMonth<selectedMonth)){skipped++;continue;}
        groupKeys.add(`${Number(en.studentId)}:${Number(en.courseId)}`);
      }
      for(const key of groupKeys){
        const [studentId,courseId]=key.split(":").map(Number);
        if(hasTuitionChargeForStudentCourseMonth(allCharges,studentId,courseId,selectedMonth)){skipped++;continue;}
        const selected=tuitionEnrollmentForMonth(allEnrollments.filter(en=>Number(en.studentId)===studentId&&Number(en.courseId)===courseId),allShiftsForFinance,allCoursesForFinance,selectedMonth);
        if(!selected){skipped++;continue;}
        const {enrollment,window}=selected;
        const isFirstMonth=selectedMonth===window.startMonth;
        const amount=Number(isFirstMonth&&enrollment.firstMonthFee!==undefined&&enrollment.firstMonthFee!==null&&enrollment.firstMonthFee!==""?enrollment.firstMonthFee:enrollment.monthlyFee);
        if(!Number.isFinite(amount)||amount<0){skipped++;continue;}
        const record={studentId, enrollmentId:Number(enrollment.id), courseId, month:selectedMonth, amount, kind:isFirstMonth?"first-month":"monthly", description:isFirstMonth?"شهریه توافقی ماه اول":"شهریه ماهانه", createdAt:new Date().toISOString(), createdBy:currentUser?.username||""};
        await AcademyDB.add("financeCharges",record);allCharges.push(record);created++;
      }
      await logAction("ایجاد صورتحساب شهریه ماه",`${selectedMonth} · ${created} صورتحساب`);
      status.textContent=`${toPersianDigits(created)} صورتحساب جدید ایجاد شد؛ ${toPersianDigits(skipped)} مورد تکراری یا خارج از بازه نادیده گرفته شد.`;
      renderFinance(host);
    } catch(error) { status.textContent=`ایجاد صورتحساب ناموفق بود: ${error.message}`; button.disabled=false; }
  });
  host.querySelector("#paymentForm").addEventListener("submit",async e=>{
    e.preventDefault();
    const f=new FormData(e.currentTarget), chargeId=Number(f.get("chargeId")), amount=parseMoney(f.get("amount"));
    const charge=await AcademyDB.get("financeCharges",chargeId);
    if(!charge)return alert("صورتحساب انتخاب‌شده پیدا نشد.");
    const [oldPayments,allChargesForPayment]=await Promise.all([AcademyDB.getAll("payments"),AcademyDB.getAll("financeCharges")]);
    const studentPaymentsForPayment=oldPayments.filter(x=>Number(x.studentId)===Number(charge.studentId));
    const studentChargesForPayment=allChargesForPayment.filter(x=>Number(x.studentId)===Number(charge.studentId));
    const allocationForPayment=allocateStudentPayments(studentChargesForPayment,studentPaymentsForPayment);
    const paid=allocationForPayment.get(chargeId)||0;
    const remaining=netRemainingForCharge(charge);
    if(!Number.isFinite(amount)||amount<=0||amount>remaining)return alert(`مبلغ باید بیشتر از صفر و حداکثر ${moneyLabel(remaining)} باشد.`);
    const date=parseJalaliKey(f.get("date"));
    if(!date)return alert("تاریخ دریافت را به شکل سال/ماه/روز شمسی وارد کنید.");
    const record={chargeId,studentId:Number(charge.studentId),enrollmentId:Number(charge.enrollmentId),amount,date,method:String(f.get("method")||""),reference:String(f.get("reference")||"").trim(),notes:String(f.get("notes")||"").trim(),createdAt:new Date().toISOString(),createdBy:currentUser?.username||""};
    await AcademyDB.add("payments",record);
    await releaseFirstPaymentCredits(Number(charge.studentId));
    await logAction("ثبت دریافت شهریه",`${financeStudentName(studentById.get(Number(charge.studentId)))} · ${moneyLabel(amount)}`);
    renderFinance(host);
  });
  host.querySelectorAll("[data-edit-payment]").forEach(btn=>btn.addEventListener("click",async()=>{
    const payment=await AcademyDB.get("payments",Number(btn.dataset.editPayment));
    if(!payment||payment.isCarryoverCredit)return alert("این مورد اعتبار انتقالی است و از این بخش قابل ویرایش نیست.");
    const modal=document.createElement("div");modal.className="attendance-modal-backdrop";
    const methods=["کارت‌به‌کارت","کارت‌خوان","نقدی","انتقال بانکی","غیر نقدی","سایر"];
    modal.innerHTML=`<section class="attendance-modal" role="dialog" aria-modal="true" aria-label="ویرایش پرداخت"><div class="attendance-modal-head"><h3>ویرایش پرداخت</h3><button type="button" class="icon-button" data-payment-close aria-label="بستن">×</button></div><form id="editPaymentForm"><label class="field"><span>مبلغ پرداختی (تومان)</span><input name="amount" type="text" inputmode="numeric" data-money-input required value="${escapeHtml(String(payment.amount))}"></label><label class="field"><span>تاریخ پرداخت</span><input name="date" required value="${escapeHtml(payment.date||jalaliKey())}" maxlength="10"></label><label class="field"><span>روش پرداخت</span><select name="method">${methods.map(m=>`<option ${m===(payment.method||"")?"selected":""}>${m}</option>`).join("")}</select></label><label class="field"><span>شماره پیگیری</span><input name="reference" value="${escapeHtml(payment.reference||"")}" maxlength="80"></label><label class="field"><span>توضیحات</span><input name="notes" value="${escapeHtml(payment.notes||"")}" maxlength="250"></label><div class="form-actions"><button type="submit" class="small-primary">ذخیره تغییرات</button><button type="button" class="text-action" data-payment-close>انصراف</button></div></form></section>`;
    document.body.appendChild(modal);enhanceJalaliDateInputs(modal);
    const close=()=>modal.remove();modal.querySelectorAll("[data-payment-close]").forEach(x=>x.addEventListener("click",close));modal.addEventListener("click",e=>{if(e.target===modal)close();});
    modal.querySelector("#editPaymentForm").addEventListener("submit",async e=>{
      e.preventDefault();const fd=new FormData(e.currentTarget),amount=parseMoney(fd.get("amount")),date=parseJalaliKey(fd.get("date"));
      if(!Number.isFinite(amount)||amount<=0)return alert("مبلغ باید بیشتر از صفر باشد.");if(!date)return alert("تاریخ پرداخت معتبر نیست؛ روز، ماه و سال را انتخاب کنید.");
      const updated={...payment,amount,date,method:String(fd.get("method")||""),reference:String(fd.get("reference")||"").trim(),notes:String(fd.get("notes")||"").trim(),updatedAt:new Date().toISOString(),updatedBy:currentUser?.username||""};
      await AcademyDB.put("payments",updated);await syncFirstPaymentCredits(payment.studentId);await logAction("ویرایش پرداخت شهریه",`${payment.id} · ${moneyLabel(amount)} · ${updated.method}`);close();renderFinance(host);
    });
  }));
  host.querySelectorAll("[data-delete-payment]").forEach(btn=>btn.addEventListener("click",async()=>{
    const payment=await AcademyDB.get("payments",Number(btn.dataset.deletePayment)); if(!payment)return;
    if(!confirm(`پرداخت ${moneyLabel(payment.amount)} مربوط به هنرجو حذف شود؟ با حذف آن، مانده بدهی و سوابق مالی دوباره محاسبه می‌شوند.`))return;
    await AcademyDB.delete("payments",payment.id);
    await syncFirstPaymentCredits(payment.studentId);
    await logAction("حذف پرداخت شهریه",`${payment.id} · ${moneyLabel(payment.amount)} · ${payment.method||""}`);
    try { if (navigator.onLine && typeof AcademyDB.syncNow === "function") await AcademyDB.syncNow(); }
    catch (syncErr) { console.warn("همگام‌سازی پس از حذف پرداخت:", syncErr); }
    renderFinance(host);
  }));
  host.querySelectorAll("[data-edit-charge]").forEach(btn=>btn.addEventListener("click",async()=>{
    const charge=await AcademyDB.get("financeCharges",Number(btn.dataset.editCharge));if(!charge)return;
    const relatedPayments=(await AcademyDB.getAll("payments")).filter(p=>Number(p.chargeId)===Number(charge.id));
    const paid=relatedPayments.reduce((n,p)=>n+Number(p.amount||0),0);
    const modal=document.createElement("div");modal.className="attendance-modal-backdrop";
    modal.innerHTML=`<section class="attendance-modal" role="dialog" aria-modal="true" aria-label="ویرایش صورتحساب"><div class="attendance-modal-head"><h3>ویرایش صورتحساب</h3><button type="button" class="icon-button" data-close>×</button></div><form id="editChargeForm"><label class="field"><span>مبلغ (تومان)</span><input name="amount" data-money-input inputmode="numeric" required value="${escapeHtml(String(charge.amount||0))}"></label><label class="field"><span>ماه صورتحساب</span><input name="month" required maxlength="7" value="${escapeHtml(charge.month||jalaliMonthKey())}" placeholder="۱۴۰۵/۰۹"></label><label class="field"><span>توضیحات</span><input name="description" maxlength="250" value="${escapeHtml(charge.description||"")}"></label><p class="muted-note">پرداخت‌های مرتبط: ${moneyLabel(paid)}. مبلغ جدید نباید کمتر از پرداخت‌های ثبت‌شده باشد.</p><div class="form-actions"><button class="small-primary" type="submit">ذخیره تغییرات</button><button type="button" class="text-action" data-close>انصراف</button></div></form></section>`;
    document.body.appendChild(modal);const close=()=>modal.remove();modal.querySelectorAll("[data-close]").forEach(x=>x.addEventListener("click",close));modal.addEventListener("click",e=>{if(e.target===modal)close();});
    modal.querySelector("#editChargeForm").addEventListener("submit",async e=>{e.preventDefault();const fd=new FormData(e.currentTarget),amount=parseMoney(fd.get("amount")),month=normalizeDigits(fd.get("month")||"");if(!Number.isFinite(amount)||amount<paid)return alert(`مبلغ صورتحساب باید حداقل ${moneyLabel(paid)} باشد.`);if(!/^\d{4}\/\d{2}$/.test(month)||Number(month.slice(5,7))<1||Number(month.slice(5,7))>12)return alert("ماه را به شکل سال/ماه شمسی وارد کنید.");const updated={...charge,amount,month,description:String(fd.get("description")||"").trim(),updatedAt:new Date().toISOString(),updatedBy:currentUser?.username||""};await AcademyDB.put("financeCharges",updated);await logAction("ویرایش صورتحساب",`${charge.id} · ${moneyLabel(amount)}`);close();renderFinance(host);});
  }));
  host.querySelectorAll("[data-delete-charge]").forEach(btn=>btn.addEventListener("click",async()=>{const charge=await AcademyDB.get("financeCharges",Number(btn.dataset.deleteCharge));if(!charge)return;const related=(await AcademyDB.getAll("payments")).filter(p=>Number(p.chargeId)===Number(charge.id));if(related.length)return alert("برای این صورتحساب پرداخت ثبت شده است. ابتدا پرداخت‌های مرتبط را اصلاح یا حذف کنید.");if(!confirm(`صورتحساب ${moneyLabel(charge.amount)} حذف شود؟`))return;await AcademyDB.delete("financeCharges",charge.id);await logAction("حذف صورتحساب",`${charge.id} · ${moneyLabel(charge.amount)}`);renderFinance(host);}));
  host.querySelectorAll("[data-edit-expense]").forEach(btn=>btn.addEventListener("click",async()=>{const expense=await AcademyDB.get("expenses",Number(btn.dataset.editExpense));if(!expense)return;const modal=document.createElement("div");modal.className="attendance-modal-backdrop";modal.innerHTML=`<section class="attendance-modal" role="dialog" aria-modal="true" aria-label="ویرایش هزینه"><div class="attendance-modal-head"><h3>ویرایش هزینه</h3><button type="button" class="icon-button" data-close>×</button></div><form id="editExpenseForm"><label class="field"><span>عنوان</span><input name="title" required maxlength="120" value="${escapeHtml(expense.title||"")}"></label><label class="field"><span>مبلغ (تومان)</span><input name="amount" data-money-input inputmode="numeric" required value="${escapeHtml(String(expense.amount||0))}"></label><label class="field"><span>تاریخ</span><input name="date" required maxlength="10" value="${escapeHtml(expense.date||jalaliKey())}"></label><label class="field"><span>دسته‌بندی</span><input name="category" maxlength="80" value="${escapeHtml(expense.category||"سایر")}"></label><label class="field"><span>پرداخت‌شده به</span><input name="payee" maxlength="120" value="${escapeHtml(expense.payee||"")}"></label><label class="field"><span>توضیحات</span><input name="notes" maxlength="250" value="${escapeHtml(expense.notes||"")}"></label><div class="form-actions"><button class="small-primary" type="submit">ذخیره تغییرات</button><button type="button" class="text-action" data-close>انصراف</button></div></form></section>`;document.body.appendChild(modal);enhanceJalaliDateInputs(modal);const close=()=>modal.remove();modal.querySelectorAll("[data-close]").forEach(x=>x.addEventListener("click",close));modal.addEventListener("click",e=>{if(e.target===modal)close();});modal.querySelector("#editExpenseForm").addEventListener("submit",async e=>{e.preventDefault();const fd=new FormData(e.currentTarget),amount=parseMoney(fd.get("amount")),date=parseJalaliKey(fd.get("date"));if(!Number.isFinite(amount)||amount<=0)return alert("مبلغ باید بیشتر از صفر باشد.");if(!date)return alert("تاریخ هزینه معتبر نیست.");const updated={...expense,title:String(fd.get("title")||"").trim(),amount,date,category:String(fd.get("category")||"سایر").trim(),payee:String(fd.get("payee")||"").trim(),notes:String(fd.get("notes")||"").trim(),updatedAt:new Date().toISOString(),updatedBy:currentUser?.username||""};await AcademyDB.put("expenses",updated);await logAction("ویرایش هزینه آکادمی",`${updated.title} · ${moneyLabel(amount)}`);close();renderFinance(host);});}));
  host.querySelectorAll("[data-delete-expense]").forEach(btn=>btn.addEventListener("click",async()=>{const expense=await AcademyDB.get("expenses",Number(btn.dataset.deleteExpense));if(!expense)return;if(!confirm(`هزینه «${expense.title||expense.category}» به مبلغ ${moneyLabel(expense.amount)} حذف شود؟`))return;await AcademyDB.delete("expenses",expense.id);await logAction("حذف هزینه آکادمی",`${expense.title||expense.category} · ${moneyLabel(expense.amount)}`);renderFinance(host);}));

  host.querySelector("#expenseForm")?.addEventListener("submit",async e=>{
    e.preventDefault();
    const f=new FormData(e.currentTarget), amount=parseMoney(f.get("amount")), date=parseJalaliKey(f.get("date"));
    if(!Number.isFinite(amount)||amount<=0)return alert("مبلغ هزینه باید بیشتر از صفر باشد.");
    if(!date)return alert("تاریخ هزینه را به شکل سال/ماه/روز شمسی وارد کنید.");
    const record={title:String(f.get("title")||"").trim(),category:String(f.get("category")||"سایر"),amount,date,payee:String(f.get("payee")||"").trim(),courseId:f.get("courseId")?Number(f.get("courseId")):null,venueId:f.get("venueId")?Number(f.get("venueId")):null,notes:String(f.get("notes")||"").trim(),createdAt:new Date().toISOString(),createdBy:currentUser?.username||""};
    await AcademyDB.add("expenses",record);
    await logAction("ثبت هزینه آکادمی",`${record.title} · ${moneyLabel(amount)}`);
    renderFinance(host);
  });
}


// Reporting: reads existing records only; it never creates or edits financial/attendance data.
function reportEscapeXml(value) {
  return String(value ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&apos;");
}
function reportColumnName(n) {
  let out=""; while(n>0){const r=(n-1)%26;out=String.fromCharCode(65+r)+out;n=Math.floor((n-1)/26);} return out;
}
function reportWorksheet(rows) {
  const body=rows.map((row,ri)=>`<row r="${ri+1}">${row.map((v,ci)=>{
    const ref=reportColumnName(ci+1)+(ri+1);
    if(typeof v==="number" && Number.isFinite(v)) return `<c r="${ref}"><v>${v}</v></c>`;
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${reportEscapeXml(v)}</t></is></c>`;
  }).join("")}</row>`).join("");
  const maxCol=Math.max(1,...rows.map(r=>r.length));
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:${reportColumnName(maxCol)}${Math.max(1,rows.length)}"/><sheetViews><sheetView workbookViewId="0" rightToLeft="1"/></sheetViews><sheetData>${body}</sheetData><pageMargins left="0.25" right="0.25" top="0.35" bottom="0.35" header="0.1" footer="0.1"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="1"/></worksheet>`;
}
function reportCrc32(bytes) {
  let c=0xffffffff;
  for(const b of bytes){c^=b;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0);}
  return (c^0xffffffff)>>>0;
}
function reportZip(files) {
  const enc=new TextEncoder(), chunks=[], central=[]; let offset=0;
  const u16=n=>new Uint8Array([n&255,(n>>>8)&255]);
  const u32=n=>new Uint8Array([n&255,(n>>>8)&255,(n>>>16)&255,(n>>>24)&255]);
  for(const file of files){
    const name=enc.encode(file.name), data=enc.encode(file.data), crc=reportCrc32(data);
    const local=new Uint8Array([...u32(0x04034b50),...u16(20),...u16(0x0800),...u16(0),...u16(0),...u16(0),...u32(crc),...u32(data.length),...u32(data.length),...u16(name.length),...u16(0),...name,...data]);
    chunks.push(local);
    const dir=new Uint8Array([...u32(0x02014b50),...u16(20),...u16(20),...u16(0x0800),...u16(0),...u16(0),...u16(0),...u32(crc),...u32(data.length),...u32(data.length),...u16(name.length),...u16(0),...u16(0),...u16(0),...u16(0),...u32(0),...u32(offset),...name]);
    central.push(dir); offset+=local.length;
  }
  const centralSize=central.reduce((n,x)=>n+x.length,0);
  const end=new Uint8Array([...u32(0x06054b50),...u16(0),...u16(0),...u16(files.length),...u16(files.length),...u32(centralSize),...u32(offset),...u16(0)]);
  return new Blob([...chunks,...central,end],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
}
function makeReportXlsx(sheets) {
  const files=[
    {name:"[Content_Types].xml",data:`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_,i)=>`<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`},
    {name:"_rels/.rels",data:`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`},
    {name:"xl/workbook.xml",data:`<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${sheets.map((x,i)=>`<sheet name="${reportEscapeXml(x.name)}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join("")}</sheets></workbook>`},
    {name:"xl/_rels/workbook.xml.rels",data:`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_,i)=>`<Relationship Id="rId${i+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i+1}.xml"/>`).join("")}</Relationships>`}
  ];
  sheets.forEach((x,i)=>files.push({name:`xl/worksheets/sheet${i+1}.xml`,data:reportWorksheet(x.rows)}));
  return reportZip(files);
}
function downloadReportBlob(blob, filename) {
  const url=URL.createObjectURL(blob), a=document.createElement("a"); a.href=url; a.download=filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(url),1500);
}
function reportSingleSheetRows(tables) {
  const rows=[];
  for(const table of tables){
    rows.push([table.title]);
    if(table.headers?.length) rows.push(table.headers);
    for(const row of (table.rows||[])) rows.push(row);
    rows.push([]);
  }
  return rows.length?rows:[["گزارش آکادمی"]];
}
function reportPrint(title, subtitle, tables, notes=[]) {
  const w=window.open("","_blank");
  if(!w){alert("پنجره چاپ باز نشد. اجازه بازشدن پنجره جدید را در Firefox فعال کنید.");return;}
  w.document.open();
  w.document.write(`<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><title>${reportEscapeXml(title)}</title><style>
    *{box-sizing:border-box}html,body{margin:0;padding:0;direction:rtl;font-family:Tahoma,Arial,sans-serif;color:#172033}
    #reportPage{width:100%;min-height:0;padding:0;background:#fff}
    h1{font-size:19px;text-align:center;margin:0 0 5px} .subtitle{text-align:center;color:#555;font-size:10px;margin:0 0 10px}
    .block{margin:7px 0}h2{font-size:12px;border-bottom:1px solid #999;padding-bottom:3px;margin:5px 0}
    table{width:100%;border-collapse:collapse;font-size:8px;table-layout:auto}th,td{border:1px solid #aaa;padding:3px 4px;text-align:right;vertical-align:top;overflow-wrap:anywhere}th{background:#edf1f7}
    .notes{font-size:7px;color:#555;margin-top:6px}.notes p{margin:2px 0}
    @page{size:A4 landscape;margin:8mm}
    @media print{html,body{width:auto;height:auto;overflow:visible}#reportPage{height:auto;overflow:visible}.block{break-inside:avoid}table{break-inside:auto}tr{break-inside:avoid;break-after:auto}thead{display:table-header-group}}
  </style></head><body><main id="reportPage"><h1>${reportEscapeXml(title)}</h1><p class="subtitle">${reportEscapeXml(subtitle)}</p>${tables.map(t=>`<section class="block"><h2>${reportEscapeXml(t.title)}</h2><table><thead><tr>${t.headers.map(x=>`<th>${reportEscapeXml(x)}</th>`).join("")}</tr></thead><tbody>${t.rows.map(r=>`<tr>${r.map(x=>`<td>${reportEscapeXml(x)}</td>`).join("")}</tr>`).join("")}</tbody></table></section>`).join("")}<div class="notes">${notes.map(x=>`<p>${reportEscapeXml(x)}</p>`).join("")}</div></main><script>
    window.onload=()=>setTimeout(()=>window.print(),250);
  <\/script></body></html>`);
  w.document.close();
}
async function renderReports(host) {
  const [students,courses,shifts,enrollments,sessions,attendance,charges,payments,expenses,venues]=await Promise.all([
    AcademyDB.getAll("students"),AcademyDB.getAll("courses"),AcademyDB.getAll("shifts"),AcademyDB.getAll("enrollments"),
    AcademyDB.getAll("sessions"),AcademyDB.getAll("attendance"),AcademyDB.getAll("financeCharges"),AcademyDB.getAll("payments"),AcademyDB.getAll("expenses"),AcademyDB.getAll("venues")
  ]);
  const today=jalaliKey(), month=today.slice(0,7);
  const startDefault=month+"/01";
  const [yy,mm]=month.split("/").map(Number);
  const monthEnd=mm<=6?31:((mm<=11)?30:((yy%4===3)?30:29));
  const endDefault=month+"/"+String(Math.min(Number(today.slice(8)),monthEnd)).padStart(2,"0");
  const sortedStudents=students.slice().sort((a,b)=>fullName(a).localeCompare(fullName(b),"fa"));
  host.innerHTML=`<div class="page-heading"><div><h2>گزارش‌های آکادمی</h2><div class="muted-note">گزارش تفصیلی ماهانه یا دوره‌ای هنرجو و گزارش مدیریتی</div></div><button class="back-button" id="reportsBack">بازگشت</button></div>
    <section class="panel"><div class="form-grid"><label class="field"><span>نوع گزارش</span><select id="reportType"><option value="student" ${reportPresetType==="student"?"selected":""}>گزارش ماهانه هنرجو (حضور و غیاب + مالی)</option><option value="academy" ${reportPresetType==="academy"?"selected":""}>گزارش وضعیت شهریه‌های ماه</option></select></label><label class="field" id="reportStudentField"><span>انتخاب هنرجو</span><select id="reportStudent"><option value="">انتخاب هنرجو</option>${sortedStudents.map(x=>`<option value="${x.id}" ${Number(x.id)===Number(reportStudentPresetId)?"selected":""}>${escapeHtml(fullName(x))} · ${escapeHtml(x.code||"")}</option>`).join("")}</select></label><label class="field" id="reportScopeField"><span>بازه گزارش هنرجو</span><select id="reportScope"><option value="month">یک ماه مشخص</option><option value="course">یک دوره کامل</option><option value="all">از ابتدای ثبت‌نام</option></select></label><label class="field" id="reportCourseField"><span>دوره</span><select id="reportCourse"><option value="">همه دوره‌ها</option>${courses.map(x=>`<option value="${x.id}">${escapeHtml(x.name||"")}</option>`).join("")}</select></label><label class="field" id="reportVenueField"><span>سالن (اختیاری)</span><select id="reportVenue"><option value="">همه سالن‌ها</option>${venues.map(x=>`<option value="${x.id}">${escapeHtml(x.name||"")}</option>`).join("")}</select></label><label class="field"><span>از تاریخ شمسی</span><input id="reportStart" value="${startDefault}" placeholder="۱۴۰۵/۱۰/۰۱"></label><label class="field"><span>تا تاریخ شمسی</span><input id="reportEnd" value="${endDefault}" placeholder="۱۴۰۵/۱۰/۳۰"></label></div><p class="muted-note">برای گزارش ماهانه، ابتدا و انتهای همان ماه را وارد کنید؛ برای گزارش دوره‌ای، بازه دلخواه را انتخاب کنید. صورتحساب‌ها بر اساس ماه شهریه و پرداخت‌ها بر اساس تاریخ واقعی دریافت فیلتر می‌شوند.</p><div class="form-actions"><button class="primary-button" id="buildReport">تهیه گزارش</button></div></section><div id="reportResult"></div>`;
  host.querySelector("#reportsBack").addEventListener("click",()=>{reportPresetType="student";currentPage=reportReturnPage||"home";renderApp();});
  host.querySelector("#reportStudentField").hidden=host.querySelector("#reportType").value!=="student";
  host.querySelector("#reportCourseField").hidden=false;
  host.querySelector("#reportScopeField").hidden=host.querySelector("#reportType").value!=="student";
  host.querySelector("#reportVenueField").hidden=host.querySelector("#reportType").value!=="academy";
  host.querySelector("#reportType").addEventListener("change",e=>{host.querySelector("#reportStudentField").hidden=e.target.value!=="student";host.querySelector("#reportCourseField").hidden=false;host.querySelector("#reportScopeField").hidden=e.target.value!=="student";host.querySelector("#reportVenueField").hidden=e.target.value!=="academy";});
  const result=host.querySelector("#reportResult");
  host.querySelector("#buildReport").addEventListener("click",()=>{
    const type=host.querySelector("#reportType").value, studentId=Number(host.querySelector("#reportStudent").value);
    const selectedCourseId=Number(host.querySelector("#reportCourse")?.value||0), selectedVenueId=Number(host.querySelector("#reportVenue")?.value||0);
    let startInput=host.querySelector("#reportStart").value, endInput=host.querySelector("#reportEnd").value;
    if(type==="student"){const scope=host.querySelector("#reportScope")?.value||"month";const ens=enrollments.filter(en=>Number(en.studentId)===studentId&&(!selectedCourseId||Number(en.courseId)===selectedCourseId));const starts=ens.map(en=>enrollmentFirstClassDate(en,shifts,courses)).filter(Boolean).sort();if(scope==="all"&&starts.length){startInput=starts[0];endInput=jalaliKey();}else if(scope==="course"&&selectedCourseId){const co=courses.find(c=>Number(c.id)===selectedCourseId);const enStart=starts[0]||co?.startDate||startInput;startInput=enStart;endInput=co?.endDate||jalaliKey();}else if(scope==="course"&&!selectedCourseId){alert("برای گزارش دوره کامل، یک دوره انتخاب کنید.");return;}}
    const start=parseJalaliKey(startInput), end=parseJalaliKey(endInput);
    if(!start||!end||start>end){alert("تاریخ شروع و پایان را به شکل صحیح سال/ماه/روز وارد کنید.");return;}
    if(type==="student"&&!studentId){alert("ابتدا هنرجو را انتخاب کنید.");return;}
    const startMonth=start.slice(0,7), endMonth=end.slice(0,7);
    const inRange=d=>{const x=parseJalaliKey(d);return !!x&&x>=start&&x<=end;};
    const inMonthRange=m=>!!m&&m>=startMonth&&m<=endMonth;
    const enrollmentMatchesFilters=en=>{
      if(selectedCourseId&&Number(en.courseId)!==selectedCourseId)return false;
      if(selectedVenueId){const ids=Array.isArray(en.shiftIds)&&en.shiftIds.length?en.shiftIds.map(Number):(en.shiftId!=null?[Number(en.shiftId)]:[]);if(!ids.some(id=>Number(shifts.find(sh=>Number(sh.id)===id)?.venueId)===selectedVenueId))return false;}
      return true;
    };
    const student=students.find(x=>Number(x.id)===studentId);
    if(type==="student"&&!student){alert("پرونده هنرجو پیدا نشد.");return;}
    reportStudentPresetId=null;
    const statusNames={present:"حاضر",absent:"غایب",excused:"غیبت موجه",late:"تأخیر",makeup:"جبرانی",unmarked:"ثبت‌نشده",guest:"مهمان"};
    const sessionById=new Map(sessions.map(x=>[Number(x.id),x])), shiftById=new Map(shifts.map(x=>[Number(x.id),x])), courseById=new Map(courses.map(x=>[Number(x.id),x])), studentById=new Map(students.map(x=>[Number(x.id),x]));
    const targetAttendance=attendance.filter(a=>{const sh=shiftById.get(Number(a.shiftId??sessionById.get(Number(a.sessionId))?.shiftId));const courseId=Number(sh?.courseId||0);return inRange(a.date)&&(!student||Number(a.studentId)===studentId)&&a.studentId!=null&&a.status!=="unmarked"&&sessionById.get(Number(a.sessionId))?.status!=="cancelled"&&(!selectedCourseId||courseId===selectedCourseId)&&(!selectedVenueId||Number(sh?.venueId)===selectedVenueId);});
    const sortedAttendance=targetAttendance.slice().sort((a,b)=>String(a.date).localeCompare(String(b.date)));
    const attRows=sortedAttendance.map(a=>{const se=sessionById.get(Number(a.sessionId)),sh=shiftById.get(Number(a.shiftId??se?.shiftId)),co=courseById.get(Number(sh?.courseId));return [a.date,co?.name||"—",sh?.name||"—",sh?.startTime||"",sh?.endTime||"",statusNames[a.status]||a.status||"—",a.type==="makeup"?"جبرانی":a.type==="guest"?"مهمان":"ثبت‌نامی"];});
    const targetCharges=charges.filter(c=>((student&&c.kind==="prior-balance")||inMonthRange(String(c.month||"")))&&(!student||Number(c.studentId)===studentId)&&(!selectedCourseId||Number(c.courseId)===selectedCourseId)&&(!selectedVenueId||enrollmentMatchesFilters(enrollments.find(en=>Number(en.id)===Number(c.enrollmentId))||{}))).slice().sort((a,b)=>String(a.month).localeCompare(String(b.month))||String(a.id).localeCompare(String(b.id)));
    const targetChargeIds=new Set(targetCharges.map(c=>Number(c.id)));
    const targetPayments=payments.filter(p=>!p.isCarryoverCredit&&(()=>{const charge=charges.find(c=>Number(c.id)===Number(p.chargeId));return inRange(p.date)&&(!student||Number(p.studentId)===studentId)&&(!selectedCourseId||Number(charge?.courseId)===selectedCourseId)&&(!selectedVenueId||enrollmentMatchesFilters(enrollments.find(en=>Number(en.id)===Number(charge?.enrollmentId))||{}));})()).slice().sort((a,b)=>String(a.date).localeCompare(String(b.date)));
    const carryoverCreditRows=payments.filter(p=>p.isCarryoverCredit&&(!student||Number(p.studentId)===studentId)).map(p=>[studentById.get(Number(p.studentId))?fullName(studentById.get(Number(p.studentId))):"هنرجوی حذف‌شده",Number(p.amount||0),p.creditPolicy==="keep-credit"?"اعتبار باقی بماند":"کسر در اولین پرداخت",p.description||"طلب از دوره قبل"]);
    const paymentByCharge=new Map();
    for(const st of students){const stCharges=charges.filter(c=>Number(c.studentId)===Number(st.id));const stPayments=payments.filter(p=>Number(p.studentId)===Number(st.id));for(const [id,amount] of allocateStudentPayments(stCharges,stPayments))paymentByCharge.set(id,amount);}
    const paymentRows=targetPayments.map(p=>{const st=studentById.get(Number(p.studentId)),c=charges.find(x=>Number(x.id)===Number(p.chargeId));return [p.date,st?fullName(st):"هنرجوی حذف‌شده",c?(c.kind==="prior-balance"?"بدهی دوره قبل":jalaliMonthLabel(c.month)):"بدون صورتحساب",Number(p.amount||0),p.method||"",p.reference||"",p.notes||""];});
    if(student){const carryoverRows=payments.filter(p=>Number(p.studentId)===studentId&&p.isCarryoverCredit).map(p=>["—",fullName(student),"طلب از دوره قبل",Number(p.amount||0),"اعتبار انتقالی","",p.description||p.creditPolicy||""]);paymentRows.unshift(...carryoverRows);}
    const chargeData=targetCharges.map(c=>{const paid=paymentByCharge.get(Number(c.id))||0,amount=Number(c.amount||0),balance=amount-paid,st=studentById.get(Number(c.studentId)),co=courseById.get(Number(c.courseId));return {charge:c,student:st,amount,paid,balance,course:co};});
    const chargeRows=chargeData.map(x=>[x.student?fullName(x.student):"هنرجوی حذف‌شده",(x.charge.kind==="prior-balance"?"بدهی انتقالی از دوره‌های قبل":jalaliMonthLabel(x.charge.month)),x.course?.name||"—",x.charge.description|| (x.charge.kind==="first-month"?"شهریه توافقی ماه اول":"شهریه ماهانه"),x.amount,x.paid,Math.max(0,x.balance),Math.max(0,-x.balance)]);
    const billed=chargeData.reduce((n,x)=>n+x.amount,0);
    const collected=targetPayments.filter(isCashReceipt).reduce((n,p)=>n+Number(p.amount||0),0);
    const paidAgainstTarget=chargeData.reduce((n,x)=>n+x.paid,0);
    const due=chargeData.reduce((n,x)=>n+Math.max(0,x.balance),0);
    const credit=chargeData.reduce((n,x)=>n+Math.max(0,-x.balance),0);
    const expenseRows=expenses.filter(x=>inRange(x.date)&&(!selectedCourseId||!x.courseId||Number(x.courseId)===selectedCourseId)&&(!selectedVenueId||!x.venueId||Number(x.venueId)===selectedVenueId)).slice().sort((a,b)=>String(a.date).localeCompare(String(b.date))).map(x=>[x.date,x.title||x.category||"هزینه",x.category||"",Number(x.amount||0),x.payee||"",x.notes||""]);
    const rentByVenueMonth=new Map();
    const reportCursor=jalaliKeyToDate(start);
    if(reportCursor){let guard=0;while(jalaliKey(reportCursor)<=end&&guard++<400){for(const sh of shifts){if(sh.status==="inactive"||!shiftOccursOn(sh,reportCursor))continue;const venue=venues.find(v=>Number(v.id)===Number(sh.venueId));const course=courses.find(c=>Number(c.id)===Number(sh.courseId));if(!venue||venue.rentPeriod!=="perShift"||(selectedVenueId&&Number(venue.id)!==selectedVenueId)||(selectedCourseId&&Number(sh.courseId)!==selectedCourseId)||(course&&!courseIncludesDate(course,reportCursor)))continue;const key=`${venue.id}|${jalaliDateMonth(jalaliKey(reportCursor))}`;rentByVenueMonth.set(key,(rentByVenueMonth.get(key)||0)+Number(venue.rent||0));}reportCursor.setDate(reportCursor.getDate()+1);}}
    for(const venue of venues.filter(v=>v.rentPeriod!=="perShift"&&Number(v.rent||0)>0&&(!selectedVenueId||Number(v.id)===selectedVenueId))){let monthCursor=startMonth;while(monthCursor<=endMonth){rentByVenueMonth.set(`${venue.id}|${monthCursor}`,Number(venue.rent||0));monthCursor=shiftJalaliMonth(monthCursor,1);}}
    for(const [key,amount] of rentByVenueMonth){const [venueId,monthKey]=key.split("|");const venue=venues.find(v=>Number(v.id)===Number(venueId));expenseRows.push([`${jalaliMonthLabel(monthKey)} (محاسبه)`,`اجاره سالن ${venue?.name||""}`,"اجاره سالن",amount,"","بر اساس تعداد شیفت‌های ۹۰ دقیقه‌ای برنامه‌ریزی‌شده"]);}
    const expenseTotal=expenseRows.reduce((n,r)=>n+Number(r[3]||0),0);
    const present=targetAttendance.filter(x=>x.status==="present").length;
    const late=targetAttendance.filter(x=>x.status==="late").length;
    const makeup=targetAttendance.filter(x=>x.status==="makeup").length;
    const absent=targetAttendance.filter(x=>x.status==="absent").length;
    const excused=targetAttendance.filter(x=>x.status==="excused").length;
    const marked=present+late+makeup+absent+excused;
    const attended=present+late+makeup;
    let sheets=[], printTables=[], title, subtitle, managerDebtorCount=0;
    const notes=["تمام مبالغ به تومان هستند.","حضور و غیاب فقط از وضعیت‌های ثبت‌شده استخراج شده است؛ وضعیت ثبت‌نشده یا جلسه لغوشده به‌عنوان غیبت محاسبه نمی‌شود.","مانده هر صورتحساب با جمع همه پرداخت‌های تخصیص‌یافته به همان صورتحساب تا زمان تهیه گزارش محاسبه شده است؛ پرداخت‌های بازه فقط بر اساس تاریخ دریافت نمایش داده می‌شوند.","اعتبار انتقالی هنرجو در محاسبه مانده حساب لحاظ می‌شود اما درآمد نقدی نیست و جداگانه در گزارش اعتبارهای انتقالی نمایش داده می‌شود. تخفیف و بخشودگی مستقل هنوز در محاسبات این نسخه پشتیبانی نمی‌شود."];
    if(type==="student"){
      title=`گزارش تفصیلی هنرجو - ${fullName(student)}`;subtitle=`کد هنرجو: ${student.code||"—"} | بازه گزارش: ${start} تا ${end}`;
      const enrollRows=enrollments.filter(e=>Number(e.studentId)===studentId&&String(e.startDate||"")<=end&&(!e.endDate||String(e.endDate)>=start)).map(e=>{const co=courseById.get(Number(e.courseId));const ids=Array.isArray(e.shiftIds)&&e.shiftIds.length?e.shiftIds:[e.shiftId];const shNames=ids.filter(Boolean).map(id=>{const sh=shiftById.get(Number(id));return sh?`${sh.name||"شیفت"} ${sh.startTime||""}-${sh.endTime||""}`:"";}).filter(Boolean).join("، ");return [co?.name||"—",shNames,e.startDate||"",e.endDate||"",e.status==="ended"?"پایان‌یافته":e.status==="inactive"?"غیرفعال":"فعال",e.feePeriod==="session"?"جلسه‌ای":"ماهانه",Number(e.feePeriod==="session"?e.sessionFee||0:e.monthlyFee||0),Number(e.firstMonthFee??e.monthlyFee??0)];});
      const identity=[["مشخصات هنرجو","مقدار"],["نام و نام خانوادگی",fullName(student)],["کد هنرجو",student.code||"—"],["شماره تماس",student.phone||"—"],["تاریخ تولد",student.birthDate||"—"],["نام سرپرست",student.guardianName||"—"],["شماره سرپرست",student.guardianPhone||"—"],["وضعیت پرونده",student.status==="inactive"?"غیرفعال":"فعال"],["هنرجوی انتقالی از دوره قبل",student.previousCourseStudent?"بله":"خیر"],["بدهی انتقالی از دوره‌های قبل",Number(student.priorBalanceType==="debt"?student.priorBalanceAmount:student.previousDebt||0)],["طلب انتقالی از دوره‌های قبل",Number(student.priorBalanceType==="credit"?student.priorBalanceAmount:0)],["نحوه مدیریت طلب انتقالی",student.priorCreditPolicy==="keep-credit"?"اعتبار باقی بماند":student.priorCreditPolicy==="first-payment"?"اولویت در اولین پرداخت":"—"],["توضیحات مانده حساب انتقالی",student.priorBalanceNotes||student.previousDebtNotes||"—"],["توضیحات مربی",student.notes||"—"]];
      const summary=[["عنوان","مقدار"],["جلسات دارای وضعیت ثبت‌شده",marked],["حضور",present],["تأخیر",late],["جلسات جبرانی با وضعیت ثبت‌شده",makeup],["غیبت عادی",absent],["غیبت موجه",excused],["مجموع شهریه صورتحساب‌شده در ماه‌های بازه",billed],["پرداخت‌های دریافت‌شده در تاریخ‌های بازه",collected],["پرداخت/اعتبار تخصیص‌یافته به صورتحساب‌های بازه تا امروز",paidAgainstTarget],["بدهی باقی‌مانده صورتحساب‌های بازه",due],["بستانکاری ناشی از پرداخت مازاد ثبت‌شده",credit]];
      const attendanceHeader=["تاریخ جلسه","دوره","شیفت","شروع","پایان","وضعیت","نوع ثبت"];
      const chargeHeader=["هنرجو","ماه شهریه","دوره","شرح صورتحساب","مبلغ صورتحساب","پرداخت تخصیص‌یافته تا امروز","بدهی صورتحساب","پرداخت مازاد"];
      const paymentHeader=["تاریخ دریافت","هنرجو","ماه صورتحساب","مبلغ دریافتی","روش پرداخت","شماره پیگیری","توضیحات"];
      const enrollHeader=["دوره","شیفت‌ها","تاریخ شروع","تاریخ پایان","وضعیت","روش شهریه","مبلغ ماهانه/جلسه","شهریه ماه اول"];
      sheets=[{name:"مشخصات",rows:identity},{name:"خلاصه حساب",rows:summary},{name:"حضور و غیاب",rows:[attendanceHeader,...attRows]},{name:"شهریه و بدهی",rows:[chargeHeader,...chargeRows]},{name:"پرداخت‌ها",rows:[paymentHeader,...paymentRows]},{name:"ثبت‌نام و شیفت",rows:[enrollHeader,...enrollRows]}];
      const studentShiftIds=[...new Set(enrollments.filter(e=>Number(e.studentId)===studentId&&(!selectedCourseId||Number(e.courseId)===selectedCourseId)).flatMap(e=>Array.isArray(e.shiftIds)&&e.shiftIds.length?e.shiftIds:(e.shiftId!=null?[e.shiftId]:[])).map(Number))].slice(0,4);
      const matrixHeaders=["تاریخ جلسه",...studentShiftIds.map(id=>{const sh=shiftById.get(id);return sh?.name||"شیفت";})];
      const matrixDates=[...new Set(sortedAttendance.map(a=>String(a.date||sessionById.get(Number(a.sessionId))?.date||"")).filter(Boolean))].sort();
      const matrixRows=matrixDates.map(date=>[date,...studentShiftIds.map(id=>{const rec=sortedAttendance.find(a=>String(a.date||sessionById.get(Number(a.sessionId))?.date||"")===date&&Number(a.shiftId??sessionById.get(Number(a.sessionId))?.shiftId)===id);return rec?(statusNames[rec.status]||rec.status||"—"):"—";})]);
      sheets=sheets.map(sh=>sh.name==="حضور و غیاب"?{...sh,rows:[matrixHeaders,...matrixRows]}:sh);
      printTables=[{title:"مشخصات هنرجو",headers:["مشخصات","مقدار"],rows:identity.slice(1)},{title:"خلاصه حساب و حضور",headers:["عنوان","مقدار"],rows:summary.slice(1)},{title:"ثبت‌نام‌ها و شیفت‌ها",headers:enrollHeader,rows:enrollRows},{title:"جدول حضور و غیاب به تفکیک شیفت",headers:matrixHeaders,rows:matrixRows},{title:"ریز شهریه و مانده هر صورتحساب",headers:chargeHeader,rows:chargeRows},{title:"ریز پرداخت‌ها",headers:paymentHeader,rows:paymentRows}];
    } else {
      title="گزارش مدیریتی آکادمی والیبال کرامتلو";subtitle=`بازه گزارش: ${start} تا ${end}${selectedCourseId?` | دوره: ${courses.find(x=>Number(x.id)===selectedCourseId)?.name||""}`:""}${selectedVenueId?` | سالن: ${venues.find(x=>Number(x.id)===selectedVenueId)?.name||""}`:""}`;
      const activeStudents=students.filter(s=>s.status!=="inactive").length;
      const perStudent=new Map();
      chargeData.forEach(x=>{const id=Number(x.charge.studentId),rec=perStudent.get(id)||{billed:0,paid:0,due:0,credit:0,months:new Map()};rec.billed+=x.amount;rec.paid+=x.paid;rec.due+=Math.max(0,x.balance);rec.credit+=Math.max(0,-x.balance);const m=rec.months.get(x.charge.month)||{billed:0,paid:0,due:0};m.billed+=x.amount;m.paid+=x.paid;m.due+=Math.max(0,x.balance);rec.months.set(x.charge.month,m);perStudent.set(id,rec);});
      const accountRows=Array.from(perStudent.entries()).map(([id,r])=>{const st=studentById.get(id);return {id,name:st?fullName(st):"هنرجوی حذف‌شده",code:st?.code||"",...r};}).sort((a,b)=>b.due-a.due||a.name.localeCompare(b.name,"fa"));
      const debtorRows=accountRows.filter(x=>x.due>0).map(x=>[x.name,x.code,x.billed,x.paid,x.due,Array.from(x.months.entries()).filter(([,m])=>m.due>0).sort((a,b)=>a[0].localeCompare(b[0])).map(([m,v])=>`${m==="0000/00"?"بدهی دوره قبل":jalaliMonthLabel(m)}: ${v.due.toLocaleString("en-US")}`).join(" | ")]);
      managerDebtorCount=debtorRows.length;
      const unpaidRows=accountRows.filter(x=>x.due>0&&x.paid===0).map(x=>[x.name,x.code,x.billed,x.due]);
      const partialRows=accountRows.filter(x=>x.due>0&&x.paid>0).map(x=>[x.name,x.code,x.billed,x.paid,x.due]);
      const fullyPaidRows=accountRows.filter(x=>x.due===0&&x.credit===0).map(x=>[x.name,x.code,x.billed,x.paid]);
      const noInvoiceCount=Math.max(0,students.length-accountRows.length);
      const creditRows=accountRows.filter(x=>x.credit>0).map(x=>[x.name,x.code,x.credit]);
      const accountSummaryRows=accountRows.map(x=>[x.name,x.code,x.billed,x.paid,x.due,x.credit,x.due>0?"بدهکار":x.credit>0?"بستانکار":"تسویه"]);
      const summary=[["عنوان","مقدار"],["تعداد کل هنرجویان",students.length],["هنرجویان فعال",activeStudents],["هنرجویان دارای صورتحساب در بازه",accountRows.length],["تعداد بدهکاران",debtorRows.length],["پرداخت‌نشده",unpaidRows.length],["پرداخت ناقص",partialRows.length],["کاملاً پرداخت‌شده",fullyPaidRows.length],["بدون صورتحساب صادرشده",noInvoiceCount],["تعداد بستانکاران",creditRows.length],["جلسات دارای ثبت حضور و غیاب",new Set(targetAttendance.map(a=>a.sessionId)).size],["حضور",present],["تأخیر",late],["جلسات جبرانی با وضعیت ثبت‌شده",makeup],["غیبت عادی",absent],["غیبت موجه",excused],["مجموع صورتحساب‌های ماه‌های بازه",billed],["دریافتی واقعی در تاریخ‌های بازه",collected],["پرداخت/اعتبار تخصیص‌یافته به صورتحساب‌های بازه تا امروز",paidAgainstTarget],["کل بدهی باقی‌مانده صورتحساب‌های بازه",due],["کل بستانکاری ناشی از پرداخت مازاد",credit],["هزینه‌های پرداخت‌شده در تاریخ‌های بازه",expenseTotal],["خالص دریافتی بازه پس از هزینه‌ها",collected-expenseTotal]];
      const courseStats=courses.map(c=>[c.name||"",enrollments.filter(e=>Number(e.courseId)===Number(c.id)&&isEnrollmentActive(e)).length]);
      const allAttendanceRows=sortedAttendance.map(a=>{const st=studentById.get(Number(a.studentId)),se=sessionById.get(Number(a.sessionId)),sh=shiftById.get(Number(a.shiftId??se?.shiftId)),co=courseById.get(Number(sh?.courseId));return [a.date,st?fullName(st):"هنرجوی حذف‌شده",co?.name||"—",sh?.name||"—",statusNames[a.status]||a.status||"—"];});
      const expenseHeader=["تاریخ","عنوان","دسته","مبلغ","پرداخت به","توضیحات"];
      sheets=[{name:"خلاصه مدیر",rows:summary},{name:"حساب همه هنرجویان",rows:[["نام هنرجو","کد","کل صورتحساب","پرداخت/اعتبار تخصیص‌یافته","بدهی فعلی","بستانکاری","وضعیت"],...accountSummaryRows]},{name:"فهرست بدهکاران",rows:[["نام هنرجو","کد","کل صورتحساب","پرداخت/اعتبار تخصیص‌یافته","مجموع بدهی","جزئیات بدهی ماهانه"],...debtorRows]},{name:"پرداخت‌نشده",rows:[["نام هنرجو","کد","صورتحساب","بدهی"],...unpaidRows]},{name:"پرداخت ناقص",rows:[["نام هنرجو","کد","صورتحساب","پرداخت","بدهی"],...partialRows]},{name:"پرداخت کامل",rows:[["نام هنرجو","کد","صورتحساب","پرداخت"],...fullyPaidRows]},{name:"بستانکاران",rows:[["نام هنرجو","کد","مبلغ بستانکاری"],...creditRows]},{name:"جزئیات صورتحساب",rows:[["هنرجو","ماه","دوره","شرح","مبلغ","پرداخت/اعتبار تخصیص‌یافته","بدهی","پرداخت مازاد"],...chargeRows]},{name:"پرداخت‌های بازه",rows:[["تاریخ","هنرجو","ماه صورتحساب","مبلغ","روش","پیگیری","توضیحات"],...paymentRows]},{name:"اعتبارهای انتقالی",rows:[["هنرجو","مبلغ اعتبار","نحوه مدیریت","توضیحات"],...carryoverCreditRows]},{name:"حضور و غیاب",rows:[["تاریخ","هنرجو","دوره","شیفت","وضعیت"],...allAttendanceRows]},{name:"آمار دوره‌ها",rows:[["دوره","ثبت‌نام فعال"],...courseStats]},{name:"هزینه‌ها",rows:[expenseHeader,...expenseRows]}];
      printTables=[{title:"خلاصه مدیریتی",headers:["عنوان","مقدار"],rows:summary.slice(1)},{title:"حساب همه هنرجویان",headers:["نام هنرجو","کد","کل صورتحساب","پرداخت/اعتبار تخصیص‌یافته","بدهی فعلی","بستانکاری","وضعیت"],rows:accountSummaryRows},{title:"فهرست بدهکاران و ماه‌های بدهی",headers:["نام هنرجو","کد","کل صورتحساب","پرداخت/اعتبار تخصیص‌یافته","مجموع بدهی","جزئیات بدهی ماهانه"],rows:debtorRows},{title:"پرداخت‌نشده",headers:["نام هنرجو","کد","صورتحساب","بدهی"],rows:unpaidRows},{title:"پرداخت ناقص",headers:["نام هنرجو","کد","صورتحساب","پرداخت","بدهی"],rows:partialRows},{title:"پرداخت کامل",headers:["نام هنرجو","کد","صورتحساب","پرداخت"],rows:fullyPaidRows},{title:"فهرست بستانکاران",headers:["نام هنرجو","کد","مبلغ بستانکاری"],rows:creditRows},{title:"جزئیات صورتحساب‌ها",headers:["هنرجو","ماه","دوره","شرح","مبلغ","پرداخت/اعتبار تخصیص‌یافته","بدهی","پرداخت مازاد"],rows:chargeRows},{title:"پرداخت‌های بازه",headers:["تاریخ","هنرجو","ماه صورتحساب","مبلغ","روش","پیگیری","توضیحات"],rows:paymentRows},{title:"اعتبارهای انتقالی",headers:["هنرجو","مبلغ اعتبار","نحوه مدیریت","توضیحات"],rows:carryoverCreditRows},{title:"حضور و غیاب",headers:["تاریخ","هنرجو","دوره","شیفت","وضعیت"],rows:allAttendanceRows},{title:"آمار دوره‌ها",headers:["دوره","ثبت‌نام فعال"],rows:courseStats},{title:"هزینه‌ها",headers:expenseHeader,rows:expenseRows}];
    }
    const statItems=type==="student"?[["حضور",present],["غیبت",absent],["شهریه",billed],["پرداخت در بازه",collected],["بدهی",due],["بستانکاری",credit]]:[["بدهکاران",managerDebtorCount],["بدهی کل",due],["دریافتی بازه",collected],["هزینه‌ها",expenseTotal],["حضور",present],["غیبت",absent]];
    result.innerHTML=`<section class="panel"><h2>${escapeHtml(title)}</h2><p class="muted-note">${escapeHtml(subtitle)}</p><div class="finance-stats">${statItems.map(([label,value])=>`<div class="finance-stat"><small>${escapeHtml(label)}</small><strong>${typeof value==="number"&&label!=="بدهکاران"&&label!=="حضور"&&label!=="غیبت"?moneyLabel(value):toPersianDigits(value)}</strong></div>`).join("")}</div><div class="form-actions"><button class="primary-button" id="reportExcel">خروجی Excel (.xlsx)</button><button class="secondary-button" id="reportPdf">چاپ / ذخیره PDF</button></div><div class="muted-note">${notes.map(escapeHtml).join("<br>")}</div></section>`;
    result.querySelector("#reportExcel").addEventListener("click",()=>{
      const singleSheet=[{name:"گزارش یک‌صفحه‌ای",rows:reportSingleSheetRows(printTables)}];
      downloadReportBlob(makeReportXlsx(singleSheet),`Karamatloo_Report_${type}_${start.replaceAll("/","-")}_${end.replaceAll("/","-")}.xlsx`);
    });
    result.querySelector("#reportPdf").addEventListener("click",()=>reportPrint(title,subtitle,printTables,notes));
  });
}

async function maybeCreateAutomaticBackup() {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const last = await AcademyDB.get("settings", "lastAutomaticBackupDate");
    if (last?.value === today) return;
    await AcademyDB.saveLocalSnapshot();
    await AcademyDB.put("settings", { key: "lastAutomaticBackupDate", value: today });
    await logAction("تهیه پشتیبان خودکار داخلی", today);
  } catch (error) {
    console.warn("Automatic local backup failed", error);
  }
}


// Full academy workbook: one worksheet per data collection. Excel import is additive and limited to master data.
const ACADEMY_EXCEL_STORES = [
  ["courses","دوره‌ها"],["venues","سالن‌ها"],["shifts","شیفت‌ها"],["students","هنرجویان"],
  ["enrollments","ثبت‌نام‌ها"],["attendance","حضور و غیاب"],["sessions","جلسات"],
  ["financeCharges","شهریه‌ها"],["payments","پرداخت‌ها"],["expenses","هزینه‌ها"]
];
function academyExcelCell(value){
  if(value===null||value===undefined)return "";
  if(typeof value==="object")return JSON.stringify(value);
  return value;
}
function academyExcelWorkbookRows(storeName, records){
  const defaults={courses:["id","name","monthlyFee","startDate","endDate","status"],venues:["id","name","address","phone","rent","rentPeriod","notes"],shifts:["id","code","name","courseId","venueId","days","startTime","endTime","status","notes"],students:["id","code","firstName","lastName","phone","birthDate","guardianName","guardianPhone","notes","status","previousCourseStudent","previousDebt","previousDebtNotes","priorBalanceEntered","priorBalanceType","priorBalanceAmount","priorBalanceNotes","priorCreditPolicy"],enrollments:["id","studentId","courseId","shiftId","shiftIds","startDate","monthlyFee","feePeriod","status","notes"],attendance:["id","sessionId","shiftId","date","studentId","type","status","notes"],sessions:["id","shiftId","date","status","notes"],financeCharges:["id","studentId","enrollmentId","courseId","month","amount","kind","description","status"],payments:["id","chargeId","studentId","date","amount","method","description","isCarryoverCredit","creditPolicy","creditReleased","creditReleasedAt"],expenses:["id","date","category","amount","description","courseId","venueId"]};
  const keys=[...(defaults[storeName]||[])]; const seen=new Set(keys);
  records.forEach(rec=>Object.keys(rec||{}).forEach(k=>{if(!seen.has(k)){seen.add(k);keys.push(k);}}));
  return {headers:keys,rows:[keys,...records.map(rec=>keys.map(k=>academyExcelCell(rec[k]))) ]};
}
function academyExcelBlob(sheets){return makeReportXlsx(sheets.map(s=>({name:s.name.slice(0,31),rows:s.rows})));}
async function academyExportWorkbook(){
  const sheets=[];
  for(const [storeName,title] of ACADEMY_EXCEL_STORES){
    const records=await AcademyDB.getAll(storeName);
    const table=academyExcelWorkbookRows(storeName,records);
    sheets.push({name:title,rows:[table.headers,...table.rows.slice(1)]});
  }
  const [venues,shifts,courses,sessions]=await Promise.all([AcademyDB.getAll("venues"),AcademyDB.getAll("shifts"),AcademyDB.getAll("courses"),AcademyDB.getAll("sessions")]);
  const monthKeys=[...courses.flatMap(c=>[c.startDate,c.endDate]),...sessions.map(x=>x.date)].filter(x=>parseJalaliKey(x)).map(x=>String(x).slice(0,7));
  const currentMonth=jalaliMonthKey();
  let firstMonth=monthKeys.length?monthKeys.sort()[0]:currentMonth;
  if(shiftJalaliMonth(currentMonth,-60)>firstMonth)firstMonth=shiftJalaliMonth(currentMonth,-60);
  let lastMonth=monthKeys.length?monthKeys.sort().slice(-1)[0]:currentMonth;
  if(lastMonth<currentMonth)lastMonth=currentMonth;
  const rentRows=[["ماه","سالن","تعداد شیفت ۹۰ دقیقه‌ای","هزینه هر شیفت","اجاره محاسبه‌شده ماهانه","روش محاسبه"]];
  let monthCursor=firstMonth,monthGuard=0;
  while(monthCursor<=lastMonth&&monthGuard++<61){
    const firstDate=jalaliKeyToDate(`${monthCursor}/01`);const counts=new Map();
    if(firstDate){const day=new Date(firstDate);let guard=0;while(jalaliDateMonth(jalaliKey(day))===monthCursor&&guard++<32){for(const sh of shifts){if(sh.status==="inactive"||!shiftOccursOn(sh,day))continue;const course=courses.find(c=>Number(c.id)===Number(sh.courseId));if(course&&!courseIncludesDate(course,day))continue;const venue=venues.find(v=>Number(v.id)===Number(sh.venueId));if(!venue||venue.rentPeriod!=="perShift")continue;counts.set(Number(venue.id),(counts.get(Number(venue.id))||0)+1);}day.setDate(day.getDate()+1);}}
    for(const venue of venues){if(venue.rentPeriod==="perShift"){const count=counts.get(Number(venue.id))||0;rentRows.push([jalaliMonthLabel(monthCursor),venue.name,count,Number(venue.rent||0),count*Number(venue.rent||0),"تعداد شیفت‌های برنامه‌ریزی‌شده × هزینه هر شیفت"]);}else if(Number(venue.rent||0)>0){rentRows.push([jalaliMonthLabel(monthCursor),venue.name,"—","—",Number(venue.rent||0),"اجاره ماهانه قدیمی؛ بدون تغییر"]);}}
    monthCursor=shiftJalaliMonth(monthCursor,1);
  }
  sheets.push({name:"اجاره محاسبه‌شده",rows:rentRows});
  return academyExcelBlob(sheets);
}
async function academyReadZipText(file){
  const bytes=new Uint8Array(await file.arrayBuffer()); const view=new DataView(bytes.buffer); let eocd=-1;
  for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65558);i--){if(view.getUint32(i,true)===0x06054b50){eocd=i;break;}}
  if(eocd<0)throw new Error("ساختار فایل Excel معتبر نیست.");
  const count=view.getUint16(eocd+10,true), centralOffset=view.getUint32(eocd+16,true), decoder=new TextDecoder(); const entries={}; let pos=centralOffset;
  for(let n=0;n<count;n++){
    if(view.getUint32(pos,true)!==0x02014b50)throw new Error("فهرست فایل Excel خراب است.");
    const method=view.getUint16(pos+10,true), csize=view.getUint32(pos+20,true), nlen=view.getUint16(pos+28,true), elen=view.getUint16(pos+30,true), clen=view.getUint16(pos+32,true), lhoff=view.getUint32(pos+42,true);
    const name=decoder.decode(bytes.slice(pos+46,pos+46+nlen)); const lnam=view.getUint16(lhoff+26,true), lext=view.getUint16(lhoff+28,true), start=lhoff+30+lnam+lext; const compressed=bytes.slice(start,start+csize); let raw;
    if(method===0)raw=compressed; else if(method===8){if(typeof DecompressionStream==="undefined")throw new Error("مرورگر این گوشی امکان خواندن مستقیم فایل Excel را ندارد؛ مرورگر را به‌روز کنید.");const stream=new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));raw=new Uint8Array(await new Response(stream).arrayBuffer());} else throw new Error("روش فشرده‌سازی فایل Excel پشتیبانی نمی‌شود.");
    entries[name]=decoder.decode(raw); pos+=46+nlen+elen+clen;
  }
  return entries;
}
function academyXmlDoc(xml){return new DOMParser().parseFromString(xml,"application/xml");}
function academyColIndex(ref){let n=0;for(const c of String(ref).match(/^[A-Z]+/i)?.[0]||"A")n=n*26+c.toUpperCase().charCodeAt(0)-64;return n-1;}
async function academyParseXlsx(file){
  const z=await academyReadZipText(file); const parser=academyXmlDoc; const wb=parser(z["xl/workbook.xml"]||""); const rel=parser(z["xl/_rels/workbook.xml.rels"]||"");
  const relMap={};Array.from(rel.getElementsByTagName("Relationship")).forEach(x=>relMap[x.getAttribute("Id")]=x.getAttribute("Target"));
  const shared=[];if(z["xl/sharedStrings.xml"]){const doc=parser(z["xl/sharedStrings.xml"]);Array.from(doc.getElementsByTagName("si")).forEach(si=>shared.push(Array.from(si.getElementsByTagName("t")).map(t=>t.textContent).join("")));}
  const result={};
  for(const sh of Array.from(wb.getElementsByTagName("sheet"))){const name=sh.getAttribute("name"),target=relMap[sh.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships","id")];if(!target)continue;const path=target.startsWith("/")?target.slice(1):"xl/"+target.replace(/^\.\//,"");const xml=z[path];if(!xml)continue;const doc=parser(xml), rows=[];
    Array.from(doc.getElementsByTagName("row")).forEach(rowEl=>{const row=[];Array.from(rowEl.getElementsByTagName("c")).forEach(cell=>{const idx=academyColIndex(cell.getAttribute("r"));const type=cell.getAttribute("t");let value="";if(type==="inlineStr")value=Array.from(cell.getElementsByTagName("t")).map(t=>t.textContent).join("");else{const v=cell.getElementsByTagName("v")[0]?.textContent??"";value=type==="s"?(shared[Number(v)]??""):v;}row[idx]=value;});rows.push(row);});result[name]=rows;
  }
  return result;
}
function academyImportRows(rows,storeName){
  if(!rows||!rows.length)return [];
  const headers=(rows[0]||[]).map(v=>String(v||"").trim());
  const maps={
    courses:{"نام دوره":"name","شهریه ماهانه":"monthlyFee","تاریخ شروع":"startDate","تاریخ پایان":"endDate","وضعیت":"status"},
    venues:{"نام سالن":"name","نشانی":"address","آدرس":"address","تلفن":"phone","اجاره":"rent","هزینه هر شیفت ۹۰ دقیقه‌ای":"rent","توضیحات":"notes"},
    shifts:{"نام شیفت":"name","نام دوره":"_courseName","نام سالن":"_venueName","روزهای هفته":"days","ساعت شروع":"startTime","ساعت پایان":"endTime","وضعیت":"status","توضیحات":"notes"},
    students:{"نام":"firstName","نام خانوادگی":"lastName","شماره تماس":"phone","تاریخ تولد":"birthDate","نام سرپرست":"guardianName","شماره سرپرست":"guardianPhone","توضیحات مربی":"notes","وضعیت پرونده":"status","هنرجوی انتقالی از دوره قبل":"previousCourseStudent","بدهی انتقالی از دوره‌های قبل":"previousDebt","بدهی قبلی":"previousDebt","توضیحات بدهی انتقالی":"previousDebtNotes","نوع مانده حساب دوره قبل":"priorBalanceType","مبلغ مانده حساب دوره قبل":"priorBalanceAmount","توضیحات مانده حساب دوره قبل":"priorBalanceNotes","سیاست طلب انتقالی":"priorCreditPolicy","ثبت مانده حساب دوره قبل":"priorBalanceEntered"}
  };
  const allowed=new Set(Object.keys(maps));if(!allowed.has(storeName))return [];
  const fieldMap=maps[storeName];
  return rows.slice(1).filter(r=>r&&r.some(v=>String(v??"").trim()!=="")).map(r=>{const obj={};headers.forEach((header,i)=>{const key=fieldMap[header]||header;if(!key||key==="uid"||header.startsWith("_"))return;let v=r[i]??"";if(key==="id"){if(v!=="")obj._excelSourceId=String(v);return;}if(typeof v==="string")v=normalizeDigits(v.trim());if(v==="")return;if(key==="days"){const parts=Array.isArray(v)?v:String(v).replace(/^\[|\]$/g,"").split(/[،,؛;]/).map(x=>x.replace(/["]+/g,"").trim()).filter(Boolean);obj.days=parts.map(x=>({"شنبه":"sat","یکشنبه":"sun","دوشنبه":"mon","سه‌شنبه":"tue","چهارشنبه":"wed","پنجشنبه":"thu","جمعه":"fri"}[x]||x));return;}if(key==="status"){const st=String(v);v=st==="غیرفعال"?"inactive":st==="متوقف"?"paused":st==="پایان‌یافته"?"ended":"active";}if(key==="previousCourseStudent"||key==="priorBalanceEntered"){v=["بله","بلی","yes","true","1","دارد"].includes(String(v).toLowerCase());}if(storeName==="venues"&&header.includes("هر شیفت"))obj.rentPeriod="perShift";if(["monthlyFee","rent","previousDebt","priorBalanceAmount"].includes(key))v=Number(String(v).replace(/[,٬]/g,""))||0;obj[key]=v;});return obj;}).filter(x=>Object.keys(x).length);
}

async function renderMessaging(host) {
  const [students,enrollments,shifts,charges,payments,attendance]=await Promise.all([
    AcademyDB.getAll("students"),AcademyDB.getAll("enrollments"),AcademyDB.getAll("shifts"),AcademyDB.getAll("financeCharges"),AcademyDB.getAll("payments"),AcademyDB.getAll("attendance")
  ]);
  const activeStudents=students.filter(s=>!['inactive','archived'].includes(s.status));
  const shiftOptions=shifts.filter(sh=>sh.active!==false).map(sh=>`<option value="${sh.id}">${escapeHtml(sh.name||'شیفت بدون نام')}</option>`).join('');
  host.innerHTML=`<div class="page-heading"><div><h2>پیامک گروهی</h2><p class="muted-note">انتخاب گروه مخاطبان و انتقال یک‌جای شماره‌ها و متن به پیامک اندروید</p></div><button class="back-button" id="messagingBack">بازگشت</button></div>
    <section class="panel messaging-panel"><label class="field"><span>گروه مخاطبان</span><select id="messageGroup"><option value="all">همه هنرجویان فعال</option><option value="shift">اعضای یک شیفت</option><option value="adult">بزرگسالان (۱۸ سال به بالا)</option><option value="minor">زیر ۱۸ سال</option><option value="debtors">هنرجویان بدهکار</option><option value="absent">دارای غیبت ثبت‌شده در ۳۰ روز اخیر</option></select></label>
    <label class="field" id="messageShiftField" hidden><span>انتخاب شیفت</span><select id="messageShift"><option value="">انتخاب کنید</option>${shiftOptions}</select></label>
    <div class="messaging-recipient-summary" id="messageRecipientSummary">در حال محاسبه مخاطبان...</div><div class="messaging-recipient-list" id="messageRecipientList"></div>
    <label class="field"><span>متن پیامک</span><textarea id="messageBody" rows="4" maxlength="1000" placeholder="متن پیام را وارد کنید..."></textarea></label>
    <div class="messaging-hint">با زدن دکمه، شماره‌های انتخاب‌شده و متن پیام در یک نوبت به برنامه پیامک گوشی منتقل می‌شوند. ارسال نهایی را در گوشی تأیید کنید. پشتیبانی از چند گیرنده به برنامه پیامک پیش‌فرض گوشی بستگی دارد؛ بعضی برنامه‌ها فهرست چندشماره‌ای را نمی‌پذیرند یا آن را به پیام گروهی تبدیل می‌کنند. در صورت نمایش حالت گروهی، تنظیم ارسال جداگانه (Mass text) را در برنامه پیامک بررسی کنید.</div>
    <div class="messaging-actions"><button type="button" class="secondary-button" id="selectAllMessageRecipients">انتخاب همه</button><button type="button" class="text-action" id="clearMessageRecipients">لغو انتخاب</button><button type="button" class="primary-button" id="openNextSms">انتقال همه گیرندگان و متن به پیامک</button></div><div class="form-error" id="messagingStatus" role="status"></div></section>`;
  host.querySelector('#messagingBack').onclick=()=>{currentPage='settings';settingsTab='students';renderApp();};
  const group=host.querySelector('#messageGroup'),shiftField=host.querySelector('#messageShiftField'),shiftSelect=host.querySelector('#messageShift'),list=host.querySelector('#messageRecipientList'),summary=host.querySelector('#messageRecipientSummary'),body=host.querySelector('#messageBody'),status=host.querySelector('#messagingStatus'),openBtn=host.querySelector('#openNextSms');
  let visibleRecipients=[],selectedIds=new Set();
  const ageOf=s=>{const b=normalizeDigits(s.birthDate||'').split('/').map(Number),n=normalizeDigits(jalaliKey()).split('/').map(Number);if(b.length!==3||b.some(x=>!x)||n.length!==3)return null;return n[0]-b[0]-((n[1]<b[1]||(n[1]===b[1]&&n[2]<b[2]))?1:0);};
  const outstandingByStudent=new Map();
  const studentIds=new Set(students.map(s=>Number(s.id)));
  for(const sid of studentIds){const cs=charges.filter(c=>Number(c.studentId)===sid);const ps=payments.filter(p=>Number(p.studentId)===sid);const alloc=allocateStudentPayments(cs,ps);const hasCash=ps.some(p=>!p.isCarryoverCredit&&Number(p.amount||0)>0);const pending=ps.filter(p=>p.isCarryoverCredit&&(p.creditPolicy==="keep-credit"||(p.creditPolicy==="first-payment"&&!p.creditReleased&&!hasCash))).reduce((n,p)=>n+Number(p.amount||0),0);const due=Math.max(0,cs.reduce((sum,c)=>sum+Math.max(0,Number(c.amount||0)-Number(alloc.get(Number(c.id))||0)),0)-pending);if(due>0)outstandingByStudent.set(sid,due);}
  const cutoff=new Date();cutoff.setDate(cutoff.getDate()-30);const cutoffJalali=jalaliKey(cutoff);
  const absentIds=new Set(attendance.filter(a=>{const day=parseJalaliKey(a.date);return ['absent','غایب'].includes(String(a.status||a.type||'').toLowerCase())&&day&&day>=cutoffJalali;}).map(a=>Number(a.studentId)));
  const shiftStudentIds=shiftId=>new Set(enrollments.filter(en=>isEnrollmentActive(en)&&((Array.isArray(en.shiftIds)&&en.shiftIds.length?en.shiftIds:[en.shiftId]).some(id=>Number(id)===Number(shiftId)))).map(en=>Number(en.studentId)));
  const phoneDigits=value=>normalizeDigits(value||'').replace(/\D/g,'');
  const phoneKey=value=>{let d=phoneDigits(value);if(d.startsWith('0098'))d=d.slice(2);if(d.startsWith('98')&&d.length===12)d='0'+d.slice(2);return d;};
  const renderRecipients=()=>{
    const key=group.value, shiftIds=key==='shift'?shiftStudentIds(shiftSelect.value):null;
    const matched=activeStudents.filter(s=>{
      if(key==='shift')return shiftSelect.value&&shiftIds.has(Number(s.id));
      if(key==='adult')return ageOf(s)!==null&&ageOf(s)>=18;
      if(key==='minor')return ageOf(s)!==null&&ageOf(s)<18;
      if(key==='debtors')return outstandingByStudent.has(Number(s.id));
      if(key==='absent')return absentIds.has(Number(s.id));
      return true;
    }).map(s=>({...s,messagePhone:(ageOf(s)!==null&&ageOf(s)<18&&s.guardianPhone)?s.guardianPhone:(s.phone||s.guardianPhone||'')})).filter(s=>phoneKey(s.messagePhone));
    const seenPhones=new Set();
    visibleRecipients=matched.filter(s=>{const key=phoneKey(s.messagePhone);if(seenPhones.has(key))return false;seenPhones.add(key);return true;});
    selectedIds=new Set(visibleRecipients.map(s=>Number(s.id)));
    list.innerHTML=visibleRecipients.length?visibleRecipients.map(s=>`<label class="messaging-recipient"><input type="checkbox" data-message-recipient="${s.id}" checked><span><strong>${escapeHtml(fullName(s))}</strong><small>${escapeHtml(s.messagePhone)}${outstandingByStudent.has(Number(s.id))?' · بدهکار':''}</small></span></label>`).join(''):`<p class="empty-state">مخاطبی با شماره تماس معتبر در این گروه پیدا نشد.</p>`;
    updateSummary();
    list.querySelectorAll('[data-message-recipient]').forEach(ch=>ch.addEventListener('change',()=>{const id=Number(ch.dataset.messageRecipient);if(ch.checked)selectedIds.add(id);else selectedIds.delete(id);updateSummary();}));
  };
  const updateSummary=()=>{const count=visibleRecipients.filter(s=>selectedIds.has(Number(s.id))).length;summary.textContent=`${toPersianDigits(count)} گیرنده انتخاب‌شده از ${toPersianDigits(visibleRecipients.length)} شماره یکتا`;openBtn.disabled=count===0;};
  group.addEventListener('change',()=>{shiftField.hidden=group.value!=='shift';renderRecipients();});
  shiftSelect.addEventListener('change',renderRecipients);
  host.querySelector('#selectAllMessageRecipients').onclick=()=>{selectedIds=new Set(visibleRecipients.map(s=>Number(s.id)));list.querySelectorAll('[data-message-recipient]').forEach(x=>x.checked=true);updateSummary();};
  host.querySelector('#clearMessageRecipients').onclick=()=>{selectedIds.clear();list.querySelectorAll('[data-message-recipient]').forEach(x=>x.checked=false);updateSummary();};
  openBtn.onclick=async()=>{
    const messageText=body.value.trim();if(!messageText){status.textContent='ابتدا متن پیامک را بنویسید.';return;}
    const selected=visibleRecipients.filter(s=>selectedIds.has(Number(s.id))&&phoneKey(s.messagePhone));
    if(!selected.length){status.textContent='هیچ گیرنده انتخاب‌شده‌ای شماره تماس معتبر ندارد.';return;}
    const uniqueNumbers=[...new Set(selected.map(s=>phoneKey(s.messagePhone)))];
    if(uniqueNumbers.length>100){status.textContent='تعداد گیرندگان بیش از ۱۰۰ شماره است. لطفاً گروه را به چند بخش کوچک‌تر تقسیم کنید تا برنامه پیامک گوشی بتواند فهرست را دریافت کند.';return;}
    const encodedRecipients=uniqueNumbers.map(n=>encodeURIComponent(n)).join('%3B');
    const smsUrl=`sms:${encodedRecipients}?body=${encodeURIComponent(messageText)}`;
    try{await logAction('انتقال پیامک گروهی به گوشی',`${uniqueNumbers.length} گیرنده · گروه ${group.options[group.selectedIndex]?.text||''}`);}catch(e){console.warn(e);}
    status.textContent=`در حال بازکردن برنامه پیامک با ${toPersianDigits(uniqueNumbers.length)} گیرنده... اگر برنامه پیامک همه شماره‌ها را نشان نداد، برنامه پیامک پیش‌فرض گوشی از چندگیرنده پشتیبانی نمی‌کند.`;
    window.location.href=smsUrl;
  };
  renderRecipients();
}

async function renderBackup(host) {
  let managerSession = null;
  let managerServerStatus = { configured: false, apiEnabled: false };
  let hasManagerSession = false;
  let canSyncAsManager = false;
  host.innerHTML = `
    <div class="page-heading"><h2>پشتیبان‌گیری</h2><div class="muted-note">انتقال و خروجی اطلاعات</div></div>
    <section class="panel" id="dataSourceGatePanel" style="border:2px solid #16834c">
      <h2>انتخاب منبع داده (اولویت: آفلاین ← درایو ← سرور)</h2>
      <p class="muted-note" id="dataSourceGateNote">اگر اطلاعات محلی پاک شده یا نسخه برنامه عوض شده، ابتدا یکی از منابع زیر را انتخاب کنید. تا قبل از انتخاب، همگام‌سازی خودکار با سرور انجام نمی‌شود.</p>
      <div class="button-row" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px">
        <button type="button" class="primary-button" id="recoverFromOfflineFile">۱) دریافت از فایل آفلاین</button>
        <button type="button" class="secondary-button" id="recoverFromDriveFile">۲) دریافت از Google Drive</button>
        <button type="button" class="secondary-button" id="recoverFromServer">۳) دریافت از سرور زنده</button>
      </div>
      <label class="field" style="margin-top:12px"><span>شناسه فایل Drive (در صورت نیاز)</span>
        <input id="recoverDriveFileId" dir="ltr" value="${DEFAULT_REFERENCE_BACKUP_FILE_ID}" placeholder="fileId">
      </label>
      <div class="form-error" id="dataSourceGateStatus" role="status" style="margin-top:8px"></div>
    </section>
    <section class="panel" id="ownerServerRebuildPanel">
      <h2>مالک سیستم · بازسازی سرور از فایل پشتیبان</h2>
      <p class="muted-note">فقط با تأیید حساب گوگل مالک. سرور خالی می‌شود و از فایل پشتیبان Drive دوباره پر می‌شود. حساب‌های مدیر سرور حفظ می‌شوند.</p>
      <label class="field"><span>شناسه فایل پشتیبان Drive</span>
        <input id="ownerRebuildFileId" dir="ltr" value="${DEFAULT_REFERENCE_BACKUP_FILE_ID}">
      </label>
      <button type="button" class="danger-button" id="beginOwnerServerRebuild">تأیید مالک و بازسازی سرور</button>
      <div id="ownerRebuildGoogleArea" hidden style="margin-top:10px"><div id="ownerRebuildGoogleButton"></div></div>
      <div class="form-error" id="ownerRebuildStatus" role="status" style="margin-top:8px"></div>
    </section>
    <div class="management-tabs backup-tabs" role="tablist" aria-label="بخش‌های پشتیبان‌گیری"><button type="button" class="active" data-backup-tab="backup">پشتیبان آفلاین</button><button type="button" data-backup-tab="online">Google Drive</button><button type="button" data-backup-tab="sync">همگام‌سازی و رفع تعارض</button><button type="button" data-backup-tab="cleanup" hidden>مدیریت اطلاعات</button></div>
    <div class="backup-tab-panel" data-backup-panel="backup">
    <section class="panel">
      <h2>تهیه پشتیبان</h2>
      <p>یک نسخه از اطلاعات و حساب‌های کاربری این دستگاه دریافت کنید. فایل را در محل امن نگهداری کنید.</p>
      <button class="primary-button" id="downloadBackup" style="margin-top:14px">دریافت فایل پشتیبان</button>
    </section>
    <section class="panel">
      <h2>بازیابی از پشتیبان</h2>
      <label class="field"><span>انتخاب فایل پشتیبان</span><input id="backupFile" type="file" accept=".json,application/json"></label>
      <button class="secondary-button" id="previewBackup">بررسی فایل</button>
      <div id="mergePreview" class="muted-note" style="margin-top:12px" role="status">ابتدا فایل را انتخاب کنید.</div>
      <button class="primary-button" id="applyBackup" disabled style="margin-top:12px">بازیابی اطلاعات</button>
      <button type="button" class="text-action" data-backup-tab="cleanup" style="margin-top:14px">مدیریت اطلاعات آکادمی</button>
    </section>
    </div>
    <div class="backup-tab-panel" data-backup-panel="online" hidden>
      <section class="panel">
        <h2>۱. دریافت فایل پشتیبان از Google Drive</h2>
        <p>برای دریافت، کافی است لینک اشتراک‌گذاری Google Drive را وارد کنید یا دکمه دریافت را بزنید تا از آخرین فایل آپلودشده استفاده شود. پیش‌نمایش تغییرات قبل از اعمال نمایش داده می‌شود.</p>
        <label class="field"><span>لینک فایل Google Drive (اختیاری)</span><input id="onlineBackupUrl" type="url" inputmode="url" dir="ltr" placeholder="https://drive.google.com/file/d/.../view" autocomplete="url"></label>
        <button type="button" class="primary-button" id="downloadOnlineBackup" style="margin-top:12px">دریافت فایل از Google Drive</button>
        <div id="onlineBackupStatus" class="muted-note" role="status" style="margin-top:12px">اگر لینک را خالی بگذارید، از آخرین فایل پشتیبان ذخیره‌شده استفاده می‌شود.</div>
      </section>
      <section class="panel">
        <h2>۲. تهیه و ارسال فایل پشتیبان به Google Drive</h2>
        <p>برنامه از اطلاعات فعلی یک فایل پشتیبان JSON تهیه می‌کند و آن را در Google Drive حساب شما ذخیره می‌کند.</p>
        <div class="button-row" style="display:flex;gap:10px;flex-wrap:wrap">
          <button type="button" class="primary-button" id="uploadToGoogleDrive">ارسال به Google Drive</button>
        </div>
        <div id="uploadDriveStatus" class="muted-note" role="status" style="margin-top:12px"></div>
      </section>
    </div>
    <div class="backup-tab-panel" data-backup-panel="sync" hidden>
      <section class="panel">
        <h2>همگام‌سازی و رفع تعارض‌ها</h2>
        <p class="muted-note">در این بخش وضعیت ارسال و دریافت اطلاعات را ببینید. همگام‌سازی آنلاین فقط با نشست معتبر مدیر مرکزی انجام می‌شود. اگر یک رکورد در چند دستگاه به شکل متفاوت تغییر کرده باشد، از قسمت تعارض‌ها نسخه نهایی را انتخاب کنید. اطلاعات محلی تا زمان همگام‌سازی محفوظ می‌مانند.</p>
        <label class="field"><span>نشانی اتصال Google Apps Script</span><input id="syncEndpoint" type="url" dir="ltr" placeholder="https://script.google.com/macros/s/.../exec" autocomplete="off"></label>
        <div class="muted-note" id="managerSyncAccessNote"></div>
        <button type="button" class="secondary-button" id="syncLoginAgain" style="margin-top:8px">رفتن به صفحه ورود مدیر</button>
        <div class="button-row" style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="secondary-button" id="saveSyncSettings">ذخیره نشانی سرویس</button><button type="button" class="primary-button" id="runSyncNow" disabled>همگام‌سازی دستی</button></div>
        <div id="syncQueueSummary" class="muted-note" role="status" style="margin-top:12px">در حال خواندن وضعیت صف...</div>
        <section class="sync-conflict-section" aria-labelledby="syncConflictHeading">
          <div class="sync-conflict-heading"><div><h3 id="syncConflictHeading">تعارض‌ها و تصمیم‌های خودکار</h3><p class="muted-note">اگر دو دستگاه یک رکورد را متفاوت عوض کنند، نسخه با زمان تغییر جدیدتر به‌صورت خودکار پذیرفته می‌شود و اینجا به زبان ساده نمایش داده می‌شود. فقط در موارد نادر نیاز به انتخاب دستی است.</p></div><button type="button" class="primary-button sync-conflict-open" id="loadSyncConflicts" disabled>نمایش تعارض‌ها و تصمیم‌ها</button></div>
        </section>
        <div id="syncConflicts" style="margin-top:10px"></div>
        <div id="syncStatus" class="form-error" role="status" style="margin-top:8px"></div>
      </section>
    </div>
    <div class="backup-tab-panel" data-backup-panel="cleanup" hidden><section class="panel">
      <h2>حذف اطلاعات آکادمی</h2>
      <p class="muted-note">این عملیات هنرجویان، دوره‌ها، سالن‌ها، شیفت‌ها، حضور و غیاب، ثبت‌نام‌ها و اطلاعات مالی را پاک می‌کند. حساب‌های کاربری مدیر و تنظیمات ورود حفظ می‌شوند.</p>
      <button type="button" class="danger-button" id="clearAllAcademyData">پاک‌کردن تمام اطلاعات آکادمی</button>
      <div class="form-error" id="clearDataMessage" role="status" style="margin-top:10px"></div>
    </section></div><div class="form-error" id="backupMessage" role="status"></div>`;

  host.querySelectorAll("[data-backup-tab]").forEach(tab=>tab.addEventListener("click",()=>{const key=tab.dataset.backupTab;host.querySelectorAll("[data-backup-tab]").forEach(x=>x.classList.toggle("active",x===tab));host.querySelectorAll("[data-backup-panel]").forEach(panel=>panel.hidden=panel.dataset.backupPanel!==key);}));

  // وضعیت دروازه منبع داده
  void (async () => {
    try {
      const ready = await AcademyDB.getSyncMeta("dataSourceReady");
      const note = host.querySelector("#dataSourceGateNote");
      const panel = host.querySelector("#dataSourceGatePanel");
      if (ready === true) {
        if (note) note.textContent = "منبع داده قبلاً انتخاب شده است. در صورت نیاز می‌توانید دوباره از یکی از گزینه‌ها داده را دریافت کنید.";
        if (panel) panel.style.borderColor = "#cbd5e1";
      } else {
        if (note) note.textContent = "همگام‌سازی خودکار خاموش است تا منبع داده را انتخاب کنید (آفلاین، درایو یا سرور).";
      }
    } catch (_) {}
  })();

  const gateStatus = host.querySelector("#dataSourceGateStatus");
  const markSourceReady = async (label) => {
    await AcademyDB.setSyncMeta("dataSourceReady", true);
    await AcademyDB.setSyncMeta("clientAppVersion", APP_VERSION);
    await AcademyDB.setSyncMeta("dataGeneration", DATA_GENERATION);
    if (gateStatus) {
      gateStatus.style.color = "#16834c";
      gateStatus.textContent = (label || "منبع داده") + " اعمال شد. همگام‌سازی از این پس مجاز است.";
    }
  };

  host.querySelector("#recoverFromOfflineFile")?.addEventListener("click", () => {
    host.querySelector('[data-backup-tab="backup"]')?.click();
    const fileInput = host.querySelector("#backupFile");
    if (gateStatus) gateStatus.textContent = "فایل آفلاین را از بخش «پشتیبان آفلاین» انتخاب و بازیابی کنید؛ پس از موفقیت منبع داده ثبت می‌شود.";
    fileInput?.scrollIntoView({ behavior: "smooth", block: "center" });
    fileInput?.click();
  });

  host.querySelector("#recoverFromDriveFile")?.addEventListener("click", async () => {
    const fileId = String(host.querySelector("#recoverDriveFileId")?.value || DEFAULT_REFERENCE_BACKUP_FILE_ID).trim();
    if (!fileId) { if (gateStatus) gateStatus.textContent = "شناسه فایل Drive لازم است."; return; }
    if (gateStatus) gateStatus.textContent = "در حال دریافت فایل از Google Drive...";
    try {
      const token = await new Promise((resolve, reject) => {
        requestGoogleToken((tok, err) => err ? reject(new Error(err)) : resolve(tok));
      });
      const res = await fetch("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(fileId) + "?alt=media", {
        headers: { Authorization: "Bearer " + token }
      });
      if (!res.ok) throw new Error("دریافت فایل Drive ناموفق: " + res.status);
      const text = await res.text();
      const backup = JSON.parse(text);
      if (!confirm("اطلاعات این فایل با داده فعلی دستگاه ادغام شود؟")) return;
      await AcademyDB.saveLocalSnapshot();
      const stats = await AcademyDB.importAll(backup);
      await markSourceReady("فایل Google Drive");
      alert("دریافت از Drive انجام شد.\nجدید: " + (stats.added + stats.userAdded) + " · به‌روز: " + stats.updated);
      renderApp();
    } catch (error) {
      if (gateStatus) { gateStatus.style.color = "#b42318"; gateStatus.textContent = error.message || String(error); }
    }
  });

  host.querySelector("#recoverFromServer")?.addEventListener("click", async () => {
    if (!confirm("اطلاعات عملیاتی محلی پاک و Snapshot زنده سرور نصب شود؟ حساب‌های کاربری حفظ می‌شوند.")) return;
    if (gateStatus) gateStatus.textContent = "در حال دریافت Snapshot از سرور...";
    try {
      await AcademyDB.clearForNewGeneration();
      const snapshot = await AcademyDB.getFullSnapshot(currentUser);
      if (!snapshot || !snapshot.stores) throw new Error("Snapshot سرور معتبر نیست.");
      const installed = await AcademyDB.installGenerationSnapshot(snapshot, DATA_GENERATION);
      if (!installed || installed.installed !== true) throw new Error("نصب Snapshot تأیید نشد.");
      await markSourceReady("سرور زنده");
      alert("دریافت از سرور انجام شد.");
      currentPage = "home";
      renderApp();
    } catch (error) {
      if (gateStatus) { gateStatus.style.color = "#b42318"; gateStatus.textContent = error.message || String(error); }
    }
  });

  // پس از ادغام موفق فایل آفلاین، منبع داده را آماده علامت بزن
  const applyBackupBtn = host.querySelector("#applyBackup");
  if (applyBackupBtn) {
    const prevHandlerNote = true;
  }

  // مالک: بازسازی سرور
  host.querySelector("#beginOwnerServerRebuild")?.addEventListener("click", async () => {
    const statusNode = host.querySelector("#ownerRebuildStatus");
    const area = host.querySelector("#ownerRebuildGoogleArea");
    const googleButton = host.querySelector("#ownerRebuildGoogleButton");
    const fileId = String(host.querySelector("#ownerRebuildFileId")?.value || DEFAULT_REFERENCE_BACKUP_FILE_ID).trim();
    if (!fileId) { if (statusNode) statusNode.textContent = "شناسه فایل لازم است."; return; }
    try {
      area.hidden = false;
      if (statusNode) statusNode.textContent = "در حال آماده‌سازی تأیید مالک...";
      const ownerChallenge = await AcademyDB.createOwnerChallenge("ownerChange");
      await ensureGoogleIdentityScript();
      googleButton.innerHTML = "";
      window.google.accounts.id.initialize({
        client_id: GOOGLE_OAUTH_CLIENT_ID,
        nonce: ownerChallenge.nonce,
        callback: async (response) => {
          try {
            if (statusNode) statusNode.textContent = "در حال بازسازی سرور از فایل پشتیبان...";
            const result = await AcademyDB.ownerRebuildServerFromDrive({
              idToken: response.credential,
              challengeId: ownerChallenge.challengeId,
              fileId
            });
            if (statusNode) {
              statusNode.style.color = "#16834c";
              statusNode.textContent = result?.message || "بازسازی سرور انجام شد. دستگاه‌ها می‌توانند از سرور دریافت کنند.";
            }
            alert("بازسازی سرور انجام شد.");
          } catch (err) {
            if (statusNode) { statusNode.style.color = "#b42318"; statusNode.textContent = err.message || String(err); }
          }
        }
      });
      window.google.accounts.id.renderButton(googleButton, { theme: "outline", size: "large", text: "signin_with", shape: "rectangular" });
      if (statusNode) statusNode.textContent = "با حساب مالک گوگل وارد شوید.";
    } catch (error) {
      if (statusNode) { statusNode.style.color = "#b42318"; statusNode.textContent = error.message || String(error); }
    }
  });


  const syncStatus = host.querySelector("#syncStatus");
  const syncSummary = host.querySelector("#syncQueueSummary");
  const syncRunButton = host.querySelector("#runSyncNow");
  const syncConflictButton = host.querySelector("#loadSyncConflicts");
  const syncConflictsHost = host.querySelector("#syncConflicts");
  const accessNote = host.querySelector("#managerSyncAccessNote");
  accessNote.textContent = "صفحه آماده است؛ در حال بررسی دسترسی آنلاین...";
  syncRunButton.disabled = true;
  syncConflictButton.disabled = true;
  const refreshSyncQueue = async () => {
    const q = await AcademyDB.getSyncQueueSummary();
    const conflictCount = Number(q.conflict || 0);
    syncSummary.textContent = `در انتظار ارسال: ${toPersianDigits(q.pending||0)} · تعارض نیازمند رسیدگی: ${toPersianDigits(conflictCount)} · متوقف: ${toPersianDigits(q.blocked||0)} · تأییدشده: ${toPersianDigits(q.accepted||0)} · حل‌شده: ${toPersianDigits(q.resolved||0)} · جایگزین‌شده: ${toPersianDigits(q.superseded||0)}`;
    syncConflictButton.textContent = conflictCount ? `نمایش ${toPersianDigits(conflictCount)} تعارض` : "بررسی تعارض‌ها (۰)";
  };
  // Load local settings first; remote manager checks happen only after the page is visible.
  try {
    const endpoint = await AcademyDB.getSyncEndpoint();
    if (endpoint) host.querySelector("#syncEndpoint").value = endpoint;
    await refreshSyncQueue();
  } catch (error) { syncStatus.textContent = `خواندن تنظیمات محلی ناموفق بود: ${error.message}`; }
  try {
    managerSession = await AcademyDB.getManagerSession();
    try { managerServerStatus = await AcademyDB.getManagerAuthStatus(); } catch (_) {}
    hasManagerSession = !!(currentUser && currentUser.role === "admin" && managerSession && String(managerSession.managerId) === String(currentUser.uid));
    canSyncAsManager = hasManagerSession && managerServerStatus.apiEnabled === true;
  } catch (error) {
    accessNote.textContent = `بررسی دسترسی آنلاین انجام نشد؛ امکانات آفلاین در دسترس‌اند. ${error?.message || error}`;
  }
  if (!host.isConnected) return;
  accessNote.textContent = canSyncAsManager
    ? (managerAuthStatusMessage || "نشست مدیر مرکزی معتبر است و API همگام‌سازی فعال است.")
    : hasManagerSession
      ? "نشست مدیر معتبر است؛ اما API همگام‌سازی سرور فعلاً خاموش است."
      : (managerAuthStatusMessage || "این حساب نشست مدیر مرکزی ندارد؛ برای همگام‌سازی باید با حساب مدیر مرکزی وارد شوید.");
  host.querySelector("#syncEndpoint").disabled = !hasManagerSession;
  host.querySelector("#saveSyncSettings").disabled = !hasManagerSession;
  host.querySelector("#syncLoginAgain").hidden = hasManagerSession;
  const savedEndpoint = await AcademyDB.getSyncEndpoint().catch(() => "");
  syncRunButton.disabled = !savedEndpoint || !canSyncAsManager;
  syncConflictButton.disabled = !savedEndpoint || !canSyncAsManager;
  host.querySelector("#saveSyncSettings").addEventListener("click", async () => {
    const button = host.querySelector("#saveSyncSettings");
    const endpoint = host.querySelector("#syncEndpoint").value.trim();
    button.disabled = true; syncStatus.textContent = "در حال ذخیره نشانی سرویس...";
    try {
      await AcademyDB.setSyncEndpoint(endpoint);
      syncRunButton.disabled = !canSyncAsManager;
      syncConflictButton.disabled = !canSyncAsManager;
      syncStatus.textContent = canSyncAsManager ? "نشانی سرویس ذخیره شد. همگام‌سازی مدیر قابل استفاده است." : hasManagerSession ? "نشانی ذخیره شد؛ API همگام‌سازی سرور هنوز خاموش است." : "نشانی ذخیره شد؛ برای همگام‌سازی باید با مدیر مرکزی وارد شوید.";
    } catch (error) { syncStatus.textContent = `ذخیره نشانی انجام نشد: ${error.message}`; }
    finally { button.disabled = false; }
  });
  const loadSyncConflicts = async () => {
    syncConflictButton.disabled = true;
    syncConflictsHost.textContent = "در حال آماده‌سازی گزارش تعارض‌ها...";
    try {
      const storeLabels = {
        students: "هنرجو", courses: "دوره", venues: "سالن", shifts: "شیفت", sessions: "جلسه",
        enrollments: "ثبت‌نام", attendance: "حضور و غیاب", financeCharges: "شهریه / صورتحساب",
        payments: "پرداخت", expenses: "هزینه", audit: "گزارش", settings: "تنظیمات"
      };
      const fieldLabels = {
        firstName: "نام", lastName: "نام خانوادگی", familyName: "نام خانوادگی", name: "عنوان",
        phone: "شماره تماس", birthDate: "تاریخ تولد", status: "وضعیت", amount: "مبلغ",
        monthlyFee: "شهریه ماهانه", firstMonthFee: "شهریه ماه اول", sessionFee: "شهریه جلسه",
        feePeriod: "روش محاسبه شهریه", month: "ماه", date: "تاریخ", description: "شرح",
        notes: "توضیحات", kind: "نوع", method: "روش پرداخت", deleted: "حذف‌شده", code: "کد"
      };

      const formatFaDateTime = (iso) => {
        if (!iso) return "نامشخص";
        const t = Date.parse(String(iso));
        if (!Number.isFinite(t)) return String(iso);
        try {
          return new Date(t).toLocaleString("fa-IR", { dateStyle: "medium", timeStyle: "medium" });
        } catch (_) { return String(iso); }
      };

      const moneyText = (v) => {
        if (v == null || v === "") return "—";
        const n = Number(v);
        if (!Number.isFinite(n)) return String(v);
        return toPersianDigits(n.toLocaleString("en-US")) + " تومان";
      };

      const valueText = (value) => {
        if (value === undefined) return "ثبت نشده";
        if (value === null) return "خالی";
        if (typeof value === "boolean") return value ? "بله" : "خیر";
        if (Array.isArray(value)) return value.map(x => String(x)).join("، ") || "خالی";
        if (typeof value === "object") return "—";
        if (typeof value === "number" && Number.isFinite(value)) return moneyText(value);
        return String(value);
      };

      let studentsById = new Map();
      let studentsByUid = new Map();
      try {
        const students = await AcademyDB.getAll("students");
        students.forEach(st => {
          const nm = typeof fullName === "function" ? fullName(st) : [st.firstName, st.lastName || st.familyName].filter(Boolean).join(" ");
          if (st.id != null) studentsById.set(Number(st.id), nm);
          if (st.uid) studentsByUid.set(String(st.uid), nm);
        });
      } catch (_) {}

      const studentNameFromPayload = (store, payload) => {
        if (!payload || typeof payload !== "object") return "";
        if (store === "students") {
          return (typeof fullName === "function" ? fullName(payload) : [payload.firstName, payload.lastName || payload.familyName].filter(Boolean).join(" ")) || payload.code || "";
        }
        if (payload.studentId != null && studentsById.has(Number(payload.studentId))) {
          return studentsById.get(Number(payload.studentId));
        }
        if (payload._syncRefs && payload._syncRefs.studentId && studentsByUid.has(String(payload._syncRefs.studentId))) {
          return studentsByUid.get(String(payload._syncRefs.studentId));
        }
        return "";
      };

      const subjectLine = (store, devicePayload, serverPayload) => {
        const label = storeLabels[store] || "رکورد";
        const name = studentNameFromPayload(store, devicePayload) || studentNameFromPayload(store, serverPayload);
        const p = devicePayload || serverPayload || {};
        const extra = [];
        if (p.month) extra.push("ماه " + toPersianDigits(String(p.month)));
        if (p.kind === "prior-balance") extra.push("بدهی دوره قبل");
        if (p.kind === "session") extra.push("شهریه جلسه");
        if (p.description) extra.push(String(p.description).slice(0, 40));
        if (p.name && store !== "students") extra.push(String(p.name));
        const parts = [label];
        if (name) parts.push(name);
        if (extra.length) parts.push(extra.join(" · "));
        return parts.join(" · ");
      };

      const diffKeys = (a, b) => {
        const left = a && typeof a === "object" ? a : {};
        const right = b && typeof b === "object" ? b : {};
        const skip = new Set(["_syncUpdatedAt","_syncRefs","_syncVersion","updatedAt","createdAt","uid","id","photoDataUrl","photoDriveFileId","photoDriveFolderId","photoDriveSyncPending","photoDriveSavedAt"]);
        return [...new Set([...Object.keys(left), ...Object.keys(right)])].filter(k => !skip.has(k) && JSON.stringify(left[k]) !== JSON.stringify(right[k]));
      };

      const storyParagraph = (store, devicePayload, serverPayload, deviceTime, serverTime, winner, reason) => {
        const subject = subjectLine(store, devicePayload, serverPayload);
        const dTime = formatFaDateTime(deviceTime);
        const sTime = formatFaDateTime(serverTime);
        const changed = diffKeys(devicePayload, serverPayload);
        const bits = [];
        // Prefer amount comparison when present
        if (devicePayload?.amount != null || serverPayload?.amount != null) {
          bits.push(`مبلغ روی دستگاه: ${moneyText(devicePayload?.amount)} · مبلغ روی سرور: ${moneyText(serverPayload?.amount)}`);
        }
        if (devicePayload?.monthlyFee != null || serverPayload?.monthlyFee != null) {
          bits.push(`شهریه ماهانه دستگاه: ${moneyText(devicePayload?.monthlyFee)} · سرور: ${moneyText(serverPayload?.monthlyFee)}`);
        }
        if (devicePayload?.deleted === true || serverPayload?.deleted === true || changed.includes("deleted")) {
          const dDel = devicePayload?.deleted === true ? "حذف شده" : "حذف نشده";
          const sDel = serverPayload?.deleted === true ? "حذف شده" : "حذف نشده";
          bits.push(`وضعیت حذف — دستگاه: ${dDel} · سرور: ${sDel}`);
        }
        // a few other changed fields in plain language
        changed.filter(k => !["amount","monthlyFee","deleted"].includes(k)).slice(0, 4).forEach(k => {
          bits.push(`${fieldLabels[k] || k}: دستگاه «${valueText(devicePayload?.[k])}» · سرور «${valueText(serverPayload?.[k])}»`);
        });
        if (!bits.length) bits.push("جزئیات تفاوت در دسترس نیست.");
        let outcome = "";
        if (winner === "device") {
          if (reason === "device_same_time_action" || (deviceTime && serverTime && String(deviceTime) === String(serverTime))) {
            outcome = "نتیجه: نسخه دستگاه اعمال شد (زمان یکسان بود؛ اقدام دستگاه که هنوز روی سرور ثبت نشده بود پذیرفته شد).";
          } else {
            outcome = "نتیجه: نسخه دستگاه اعمال شد (زمان تغییر دستگاه جدیدتر بود).";
          }
        } else if (winner === "server") {
          outcome = "نتیجه: نسخه سرور حفظ شد (زمان تغییر سرور جدیدتر بود).";
        } else {
          outcome = "نتیجه: نیاز به انتخاب شما.";
        }
        return `تعارض: ${subject}\nدستگاه: ${dTime}\nسرور: ${sTime}\n${bits.join("\n")}\n${outcome}`;
      };

      // --- Auto-resolved (time-based) ---
      const autoList = typeof AcademyDB.getAutoResolvedDecisions === "function"
        ? await AcademyDB.getAutoResolvedDecisions()
        : [];

      const autoCards = autoList.slice(0, 40).map(item => {
        const devicePayload = item.devicePayload && typeof item.devicePayload === "object" ? item.devicePayload : {};
        const serverPayload = item.serverPayload && typeof item.serverPayload === "object" ? item.serverPayload : {};
        const story = storyParagraph(
          item.store, devicePayload, serverPayload,
          item.deviceModifiedAt, item.serverModifiedAt,
          item.winner === "device" ? "device" : "server",
          item.reason || ""
        );
        return `<section class="panel sync-conflict-card" style="margin-top:8px;border-right:3px solid #2e7d32">
          <strong>حل‌شده خودکار بر اساس زمان</strong>
          <pre style="white-space:pre-wrap;font-family:inherit;margin:8px 0 0;font-size:0.95em">${escapeHtml(story)}</pre>
          <div class="muted-note" style="margin-top:8px">اگر با این نتیجه موافق نیستید، همان مورد را در برنامه دوباره ویرایش کنید تا با زمان جدید همگام شود.</div>
        </section>`;
      }).join("");

      // --- Open conflicts needing choice ---
      const rows = await AcademyDB.getSyncConflictEvents();
      let openCards = "";
      if (rows.length) {
        const batch = rows.slice(0, 100);
        let details = [];
        try {
          details = await AcademyDB.getSyncConflictDetails(batch.map(row => row.eventId));
        } catch (e) {
          details = [];
        }
        openCards = (details.length ? details : batch.map(row => ({
          conflictId: row.eventId,
          store: row.store,
          uid: row.uid,
          status: "OPEN",
          latestServerEvent: null
        }))).map(item => {
          const localRow = batch.find(row => String(row.eventId) === String(item.conflictId || item.eventId));
          const localPayload = localRow?.payload && typeof localRow.payload === "object" ? localRow.payload : {};
          const serverPayload = item.latestServerEvent?.payload && typeof item.latestServerEvent.payload === "object"
            ? item.latestServerEvent.payload
            : (item.serverPayload && typeof item.serverPayload === "object" ? item.serverPayload : {});
          const deviceTime = localPayload._syncUpdatedAt || localPayload.updatedAt || localRow?.createdAt || "";
          const serverTime = item.latestServerEvent?.modifiedAt || serverPayload._syncUpdatedAt || serverPayload.updatedAt || "";
          const story = storyParagraph(item.store || localRow?.store, localPayload, serverPayload, deviceTime, serverTime, null);
          const resolved = String(item.status || "") === "RESOLVED";
          const cid = String(item.conflictId || localRow?.eventId || "");
          return `<section class="panel sync-conflict-card" style="margin-top:8px;border-right:3px solid #c62828">
            <strong>نیاز به تصمیم شما</strong>
            <pre style="white-space:pre-wrap;font-family:inherit;margin:8px 0;font-size:0.95em">${escapeHtml(story)}</pre>
            ${resolved
              ? `<button type="button" class="secondary-button" data-resolve-conflict="${escapeHtml(cid)}" data-resolve-choice="server">اعمال نسخه نهایی سرور روی این دستگاه</button>`
              : `<div class="button-row" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
                  <button type="button" class="secondary-button" data-resolve-conflict="${escapeHtml(cid)}" data-resolve-choice="server">بله — نسخه سرور درست است</button>
                  <button type="button" class="primary-button" data-resolve-conflict="${escapeHtml(cid)}" data-resolve-choice="local">بله — نسخه این دستگاه درست است</button>
                </div>`}
          </section>`;
        }).join("");
      }

      if (!autoCards && !openCards) {
        syncConflictsHost.textContent = "تعارض بازی و تصمیم خودکاری برای نمایش وجود ندارد.";
        return;
      }

      const clearBtn = `<div class="button-row" style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="primary-button" id="bulkResolveByTime">حل همه تعارض‌های باز با قانون زمان</button>
        <button type="button" class="secondary-button" id="bulkApplyResolvedConflicts">اعمال نتایج حل‌شده روی این دستگاه</button>
        ${autoList.length ? `<button type="button" class="secondary-button" id="clearAutoResolutions">پاک کردن فهرست تصمیم‌های خودکار</button>` : ""}
      </div>`;

      syncConflictsHost.innerHTML =
        (autoCards ? `<h4 style="margin:8px 0 4px">حل‌شده خودکار (زمان جدیدتر برنده)</h4>${autoCards}` : "") +
        (openCards ? `<h4 style="margin:16px 0 4px">نیاز به انتخاب شما</h4>${openCards}` : "") +
        clearBtn;

      syncConflictsHost.querySelector("#clearAutoResolutions")?.addEventListener("click", async () => {
        if (!confirm("فهرست پیام‌های تصمیم خودکار پاک شود؟ (خود داده‌ها تغییر نمی‌کنند)")) return;
        await AcademyDB.clearAutoResolvedDecisions();
        await loadSyncConflicts();
      });
      syncConflictsHost.querySelector("#bulkResolveByTime")?.addEventListener("click", async () => {
        if (!confirm("همه تعارض‌های باز روی سرور با قانون «زمان جدیدتر برنده است» حل شوند؟\nموارد نادر با زمان یکسان بعداً دستی می‌مانند.")) return;
        const btn = syncConflictsHost.querySelector("#bulkResolveByTime");
        if (btn) btn.disabled = true;
        syncStatus.textContent = "در حال حل دسته‌ای تعارض‌ها روی سرور با قانون زمان...";
        try {
          const serverResult = await AcademyDB.bulkResolveConflictsByTimeOnServer();
          syncStatus.textContent = `سرور: باز ${toPersianDigits(serverResult.totalOpen||0)} · برنده سرور ${toPersianDigits(serverResult.serverWins||0)} · برنده دستگاه ${toPersianDigits(serverResult.deviceWins||0)}. در حال اعمال روی این دستگاه...`;
          // همگام‌سازی برای دریافت رویدادهای device-wins
          try { await AcademyDB.syncNow(); } catch (syncErr) {
            console.warn("sync after bulk resolve", syncErr);
          }
          const localResult = await AcademyDB.bulkClearResolvedLocalConflicts();
          await refreshSyncQueue();
          syncStatus.textContent =
            `حل با قانون زمان انجام شد. سرور: ${toPersianDigits(serverResult.serverWins||0)} به نفع سرور، ${toPersianDigits(serverResult.deviceWins||0)} به نفع دستگاه. ` +
            `این دستگاه: ${toPersianDigits(localResult.cleared)} از صف خارج شد · هنوز باز/استثنا: ${toPersianDigits(localResult.stillOpen)}.`;
          await loadSyncConflicts();
          updateSyncStatusDot();
        } catch (error) {
          syncStatus.textContent = `حل دسته‌ای انجام نشد: ${error.message}`;
          if (btn) btn.disabled = false;
        }
      });
      syncConflictsHost.querySelector("#bulkApplyResolvedConflicts")?.addEventListener("click", async () => {
        if (!confirm("تعارض‌هایی که روی سرور حل شده‌اند روی این دستگاه اعمال و از صف خارج شوند؟")) return;
        syncStatus.textContent = "در حال اعمال تعارض‌های حل‌شده...";
        try {
          const result = await AcademyDB.bulkClearResolvedLocalConflicts();
          await refreshSyncQueue();
          syncStatus.textContent = `انجام شد. پاک‌شده از صف: ${toPersianDigits(result.cleared)} · اعمال روی داده: ${toPersianDigits(result.applied)} · هنوز باز: ${toPersianDigits(result.stillOpen)}`;
          await loadSyncConflicts();
          updateSyncStatusDot();
        } catch (error) {
          syncStatus.textContent = `اعمال دسته‌ای انجام نشد: ${error.message}`;
        }
      });

      syncConflictsHost.querySelectorAll("[data-resolve-conflict]").forEach(button => button.addEventListener("click", async () => {
        const conflictId = button.dataset.resolveConflict, choice = button.dataset.resolveChoice;
        if (choice === "local" && !confirm("نسخه این دستگاه روی سرور می‌نشیند و به بقیه دستگاه‌ها می‌رسد. ادامه؟")) return;
        if (choice === "server" && !confirm("نسخه سرور روی این دستگاه اعمال می‌شود و تغییر محلی این مورد کنار می‌رود. ادامه؟")) return;
        button.disabled = true; syncStatus.textContent = "در حال ثبت نتیجه...";
        try {
          await AcademyDB.resolveSyncConflict(conflictId, choice);
          await logAction("حل تعارض همگام‌سازی", `${conflictId} · ${choice === "server" ? "سرور" : "دستگاه"}`);
          await refreshSyncQueue();
          syncStatus.textContent = "تعارض حل شد.";
          await loadSyncConflicts();
        } catch (error) {
          syncStatus.textContent = `حل تعارض انجام نشد: ${error.message}`;
          button.disabled = false;
        }
      }));
    } catch (error) {
      syncConflictsHost.textContent = `دریافت تعارض‌ها انجام نشد: ${error.message}`;
    } finally {
      syncConflictButton.disabled = !canSyncAsManager;
    }
  };
  syncConflictButton.addEventListener("click", loadSyncConflicts);
  syncRunButton.addEventListener("click", async () => {
    if (automaticSyncBusy) { syncStatus.textContent = "همگام‌سازی در حال انجام است؛ کمی صبر کنید."; return; }
    const queueBeforeSync = await AcademyDB.getSyncQueueSummary();
    const pendingBeforeSync = Number(queueBeforeSync.pending || 0);
    const confirmText = `تأیید همگام‌سازی دستی\n\nتغییرات در انتظار ارسال از این دستگاه: ${pendingBeforeSync}\nهمچنین اطلاعات جدید دستگاه‌های دیگر دریافت می‌شود.\n\nاین عملیات ممکن است اطلاعات مشترک را تغییر دهد. آیا ادامه می‌دهید؟`;
    if (!confirm(confirmText)) return;
    if (automaticSyncBusy) { syncStatus.textContent = "همگام‌سازی در حال انجام است؛ کمی صبر کنید."; return; }
    automaticSyncBusy = true;
    syncRunButton.disabled = true; syncStatus.textContent = "در حال ارسال و دریافت تغییرات...";
    try {
      const result = await AcademyDB.syncNow();
      try { window.dispatchEvent(new CustomEvent("academy-sync-complete", { detail: result })); } catch (_) {}
      await refreshSyncQueue();
      syncStatus.textContent = `همگام‌سازی انجام شد. ارسال‌شده: ${toPersianDigits(result.pushed)} · دریافت‌شده: ${toPersianDigits(result.pulled)} · تعارض: ${toPersianDigits(result.conflicted)}`;
    } catch (error) {
      await refreshSyncQueue();
      syncStatus.textContent = `همگام‌سازی انجام نشد: ${error.message}`;
    } finally {
      automaticSyncBusy = false;
      syncRunButton.disabled = false;
      updateSyncStatusDot();
    }
  });
  host.querySelector("#clearAllAcademyData")?.addEventListener("click",async()=>{
    if(!confirm("هشدار: تمام اطلاعات آکادمی شامل هنرجویان، دوره‌ها، سالن‌ها، شیفت‌ها، حضور و غیاب و امور مالی حذف می‌شود. حساب مدیر حفظ می‌شود. ابتدا پشتیبان داخلی تهیه خواهد شد. آیا مطمئن هستید؟"))return;
    if(prompt('برای تأیید نهایی، عبارت «پاک‌کردن همه اطلاعات» را دقیقاً وارد کنید:')!=="پاک‌کردن همه اطلاعات")return;
    const button=host.querySelector("#clearAllAcademyData"), status=host.querySelector("#clearDataMessage");button.disabled=true;status.textContent="در حال تهیه پشتیبان و پاک‌سازی...";
    try{await AcademyDB.saveLocalSnapshot();const removed=await AcademyDB.clearAcademyData();await logAction("پاک‌کردن تمام اطلاعات آکادمی",removed.join(", "));status.textContent="تمام اطلاعات آکادمی پاک شد. حساب مدیر و تنظیمات ورود حفظ شدند.";alert("پاک‌سازی انجام شد. برای شروع دوباره، دوره‌ها، سالن‌ها و شیفت‌ها را ثبت کنید.");currentPage="home";renderApp();}
    catch(e){status.textContent=`پاک‌سازی انجام نشد: ${e.message}`;button.disabled=false;}
  });
  let pendingBackup = null;
  let pendingFile = null;
  let pendingStats = null;
  const message = host.querySelector("#backupMessage");
  const preview = host.querySelector("#mergePreview");
  const applyButton = host.querySelector("#applyBackup");

  // ===== ۱. تهیه پشتیبان آفلاین (دانلود محلی JSON) =====
  host.querySelector("#downloadBackup").addEventListener("click", async () => {
    const button = host.querySelector("#downloadBackup");
    button.disabled = true;
    button.textContent = "در حال آماده‌سازی...";
    message.textContent = "";
    try {
      const data = await AcademyDB.exportAll();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Karamatloo_Backup_${new Date().toISOString().slice(0,10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      await logAction("دریافت فایل پشتیبان", data.createdAt);
      message.style.color = "#16834c";
      message.textContent = "فایل پشتیبان آماده شد. پوشه دریافت‌ها را بررسی کنید.";
    } catch (error) {
      message.style.color = "#b42318";
      message.textContent = `تهیه فایل پشتیبان ناموفق بود: ${error.message}`;
    } finally {
      button.disabled = false;
      button.textContent = "دریافت فایل پشتیبان";
    }
  });

  host.querySelector("#previewBackup").addEventListener("click", async () => {
    const file = host.querySelector("#backupFile").files[0];
    message.textContent = ""; applyButton.disabled = true; pendingBackup = null; pendingFile = null; pendingStats = null;
    if (!file) { preview.textContent = "ابتدا فایل پشتیبان را انتخاب کنید."; return; }
    try {
      const backup = JSON.parse(await file.text());
      const stats = await AcademyDB.previewImport(backup);
      pendingBackup = backup; pendingFile = file; pendingStats = stats;
      const legacyNote = Number(backup.formatVersion || 1) < 3 ? `<br><br><strong>توجه:</strong> این فایل از قالب قدیمی‌تر است؛ ادغام با شناسه‌های سازگار انجام می‌شود و ممکن است بعضی سوابق قدیمی به‌صورت رکورد جدید اضافه شوند.` : "";
      const added = stats.addedByStore || {}, addedNames = stats.addedRecordsByStore || {};
      const addedLines = [["courses","دوره"],["venues","سالن"],["shifts","شیفت"]].filter(([key])=>Number(added[key]||0)>0).map(([key,label])=>`${label}: ${(addedNames[key]||[]).slice(0,12).join("، ")}${(addedNames[key]||[]).length>12?` و ${toPersianDigits(addedNames[key].length-12)} مورد دیگر`:""}`).join("<br>");
      preview.innerHTML = `<strong>خلاصه تغییرات فایل:</strong><br>اطلاعات جدید: ${toPersianDigits(stats.added + stats.userAdded)}<br>${addedLines?`مواردی که به برنامه اضافه می‌شوند:<br>${addedLines}<br>`:""}اطلاعات به‌روزشونده: ${toPersianDigits(stats.updated)}<br>موارد همسان یا بدون تغییر: ${toPersianDigits(stats.unchanged)}<br>تعارض حساب کاربری: ${toPersianDigits(stats.userConflicts)}<br><br>اطلاعاتی که فقط روی این دستگاه هستند حفظ می‌شوند. حساب‌های فعلی این دستگاه نیز با حساب‌های داخل فایل جایگزین نمی‌شوند.${legacyNote}`;
      applyButton.disabled = false;
    } catch (error) { preview.textContent = `فایل قابل بررسی نیست: ${error.message}`; }
  });
  applyButton.addEventListener("click", async () => {
    if (!pendingBackup || !pendingFile) return;
    const addedNames = pendingStats?.addedRecordsByStore || {};
    const additions = [["courses","دوره"],["venues","سالن"],["shifts","شیفت"]].flatMap(([key,label])=>(addedNames[key]||[]).map(name=>`${label}: ${name}`));
    const additionNotice = additions.length ? `\n\nموارد جدیدی که اضافه می‌شوند:\n${additions.slice(0,30).join("\n")}${additions.length>30?`\nو ${additions.length-30} مورد دیگر`:""}` : "";
    if (!confirm(`اطلاعات فایل به اطلاعات فعلی اضافه یا با نسخه جدید همان رکورد به‌روزرسانی می‌شود. اطلاعات فقط موجود در این دستگاه و حساب‌های فعلی آن حفظ می‌شوند.${additionNotice}\n\nادامه می‌دهید؟`)) return;
    applyButton.disabled = true; message.style.color = ""; message.textContent = "مرحله ۱ از ۳: تهیه نسخه پشتیبان داخلی از اطلاعات فعلی دستگاه...";
    try {
      await new Promise(resolve => requestAnimationFrame(() => resolve()));
      await AcademyDB.saveLocalSnapshot();
      message.textContent = "مرحله ۲ از ۳: تطبیق اطلاعات فایل با سوابق موجود دستگاه...";
      await new Promise(resolve => requestAnimationFrame(() => resolve()));
      const stats = await AcademyDB.importAll(pendingBackup, stage => { message.textContent = stage; });
      message.textContent = "مرحله ۳ از ۳: ثبت نتیجه و آماده‌سازی نمایش اطلاعات...";
      await logAction("ادغام اطلاعات از فایل پشتیبان", pendingBackup.createdAt || "");
      pendingBackup = null; pendingFile = null; pendingStats = null;
      message.style.color = "#16834c"; message.textContent = "بازیابی با موفقیت انجام شد؛ اطلاعات قبلی دستگاه و حساب‌های موجود حفظ شدند.";
      try { await AcademyDB.setSyncMeta("dataSourceReady", true); await AcademyDB.setSyncMeta("clientAppVersion", APP_VERSION); await AcademyDB.setSyncMeta("dataGeneration", DATA_GENERATION); } catch (_) {}
      alert(`به‌روزرسانی انجام شد.\nاطلاعات جدید: ${stats.added + stats.userAdded}\nاطلاعات به‌روزشده: ${stats.updated}\nتعارض حساب کاربری: ${stats.userConflicts}\nاطلاعات محلی دستگاه حفظ شد.`);
      renderApp();
    } catch (error) {
      message.style.color = "#b42318";
      message.textContent = `ادغام در یکی از مراحل متوقف شد: ${error?.message || "خطای نامشخص"}. اطلاعات قبلی دستگاه پاک نشده‌اند. می‌توانید پس از بررسی دوباره تلاش کنید.`;
      applyButton.disabled = false;
    }
  });

  // ===== ۲. ارسال به Google Drive (تب آنلاین) =====
  host.querySelector("#uploadToGoogleDrive")?.addEventListener("click", async () => {
    const button = host.querySelector("#uploadToGoogleDrive");
    const status = host.querySelector("#uploadDriveStatus");
    button.disabled = true;
    button.textContent = "در حال آماده‌سازی...";
    status.textContent = "";
    status.style.color = "";
    try {
      const data = await AcademyDB.exportAll();
      const fileName = `Karamatloo_Backup_${new Date().toISOString().slice(0,10)}.json`;
      button.textContent = "در حال آپلود به Google Drive...";
      const result = await uploadBackupToGoogleDrive(data, fileName);
      localStorage.setItem("lastBackupFileId", result.id);
      localStorage.setItem("lastBackupFileName", fileName);
      localStorage.setItem("lastBackupUploadedAt", new Date().toISOString());
      await logAction("آپلود پشتیبان به Google Drive", `${fileName} · ${result.id}`);
      status.style.color = "#16834c";
      status.textContent = `پشتیبان با موفقیت به Google Drive آپلود شد. (${fileName})`;
    } catch (error) {
      status.style.color = "#b42318";
      status.textContent = `آپلود به Google Drive ناموفق بود: ${error.message}`;
    } finally {
      button.disabled = false;
      button.textContent = "ارسال به Google Drive";
    }
  });

    // ===== ۳. دریافت از Google Drive (تب آنلاین) =====
  const onlineDownloadButton = host.querySelector("#downloadOnlineBackup");
  const onlineUrlInput = host.querySelector("#onlineBackupUrl");
  const onlineStatus = host.querySelector("#onlineBackupStatus");

  onlineDownloadButton?.addEventListener("click", async () => {
    onlineStatus.textContent = "";
    onlineStatus.style.color = "";

    onlineDownloadButton.disabled = true;
    onlineDownloadButton.textContent = "در حال جستجو...";
    onlineStatus.textContent = "در حال جستجوی جدیدترین فایل پشتیبان در Google Drive...";

    try {
      let fileId = null;
      let fileLabel = "";

      // ۱. اولویت اول: جستجو خودکار در پوشه بکاپ
      try {
        const latest = await findLatestBackupInDrive();
        if (latest && latest.id) {
          fileId = latest.id;
          fileLabel = latest.name || "فایل پشتیبان";
        }
      } catch (searchError) {
        console.warn("Drive search failed, falling back:", searchError);
      }

      // ۲. اولویت دوم: لینک دستی وارد شده توسط کاربر
      if (!fileId) {
        const rawUrl = String(onlineUrlInput?.value || "").trim();
        if (rawUrl) {
          const m = rawUrl.match(/\/file\/d\/([^/]+)/) || rawUrl.match(/[?&]id=([^&]+)/);
          if (m) {
            fileId = decodeURIComponent(m[1]);
            fileLabel = "فایل وارد شده با لینک";
          }
        }
      }

      // ۳. اولویت سوم: شناسه ذخیره‌شده در localStorage
      if (!fileId) {
        const savedFileId = localStorage.getItem("lastBackupFileId");
        if (savedFileId) {
          fileId = savedFileId;
          fileLabel = "آخرین فایل ذخیره‌شده روی این دستگاه";
        }
      }

      if (!fileId) {
        onlineStatus.textContent = "هیچ فایل پشتیبانی در پوشه Google Drive پیدا نشد. ابتدا در دستگاه دیگری پشتیبان تهیه کنید یا لینک فایل را وارد کنید.";
        onlineDownloadButton.disabled = false;
        onlineDownloadButton.textContent = "دریافت فایل از Google Drive";
        return;
      }

      onlineDownloadButton.textContent = "در حال دریافت...";
      onlineStatus.textContent = `در حال دریافت «${fileLabel}» از Google Drive...`;

      const jsonData = await downloadBackupFromGoogleDrive(fileId);

      if (jsonData.format !== "karamatloo-academy-backup") {
        throw new Error("این فایل متعلق به برنامه آکادمی کرامتلو نیست.");
      }

      const blob = new Blob([JSON.stringify(jsonData)], { type: "application/json" });
      const fileName = `Drive_Backup_${new Date().toISOString().slice(0,10)}.json`;
      const file = new File([blob], fileName, { type: "application/json" });
      const dt = new DataTransfer();
      dt.items.add(file);
      const localFileInput = host.querySelector("#backupFile");
      localFileInput.files = dt.files;

      host.querySelector('[data-backup-tab="backup"]')?.click();
      host.querySelector("#previewBackup")?.click();

      onlineStatus.style.color = "#16834c";
      onlineStatus.textContent = `فایل «${fileLabel}» از Google Drive دریافت شد. پیش‌نمایش را در تب آفلاین ببینید.`;
    } catch (error) {
      onlineStatus.style.color = "#b42318";
      onlineStatus.textContent = `دریافت از Google Drive ناموفق بود: ${error.message}`;
    } finally {
      onlineDownloadButton.disabled = false;
      onlineDownloadButton.textContent = "دریافت فایل از Google Drive";
    }
  });
}



async function ensureGoogleIdentityScript() {
  if (globalThis.google?.accounts?.id) return;
  await new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-google-identity="true"]');
    if (existing) {
      existing.addEventListener("load", resolve, { once: true });
      existing.addEventListener("error", () => reject(new Error("بارگذاری ورود گوگل ناموفق بود.")), { once: true });
      if (globalThis.google?.accounts?.id) resolve();
      return;
    }
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true; script.defer = true; script.dataset.googleIdentity = "true";
    script.onload = resolve;
    script.onerror = () => reject(new Error("بارگذاری ورود گوگل ناموفق بود؛ اتصال اینترنت را بررسی کنید."));
    document.head.appendChild(script);
  });
  if (!globalThis.google?.accounts?.id) throw new Error("سرویس ورود گوگل آماده نشد.");
}

async function renderUsers(host) {
  if (currentUser?.role !== "admin") { host.innerHTML = `<section class="panel"><p>دسترسی به مدیریت حساب‌ها فقط برای مدیر مجاز است.</p><button class="secondary-button" id="usersBack">بازگشت</button></section>`; host.querySelector("#usersBack").onclick=()=>{if(currentPage==="settings"){settingsTab="students";renderApp();}else{currentPage="home";renderApp();}}; return; }
  const users = await AcademyDB.getAll("users");
  const currentAccount = users.find(u => Number(u.id) === Number(currentUser?.id));
  const otherActive = users.filter(u => Number(u.id) !== Number(currentUser?.id) && u.active !== false);
  const inactiveAccounts = users.filter(u => Number(u.id) !== Number(currentUser?.id) && u.active === false);
  host.innerHTML = `<div class="page-heading users-page-heading"><div><p class="settings-breadcrumb">تنظیمات › حساب کاربری</p><h2 class="users-inline-title">حساب‌ها</h2></div>
      <button class="add-record-round add-record-round-lg" id="toggleNewUserForm" aria-label="ساخت حساب جدید" title="ساخت حساب جدید">＋</button></div>
    <section class="panel" id="newUserFormPanel" hidden>
      <h2>ساخت حساب جدید</h2>
      <form id="newUserForm">
      <label class="field"><span>نام و نام خانوادگی</span><input name="displayName" required maxlength="60"></label>
      <label class="field"><span>نام کاربری انگلیسی</span><input name="username" required minlength="3" maxlength="30" autocomplete="off"></label>
      <label class="field"><span>رمز عبور موقت (حداقل ۸ نویسه)</span><input name="password" type="password" required minlength="8" autocomplete="new-password"></label>
      <label class="field"><span>نوع حساب</span><select name="role"><option value="staff">همکار</option><option value="admin">مدیر</option></select></label>
      <div class="form-error" id="userFormError"></div>
      <div class="form-actions"><button class="primary-button" type="submit">ساخت حساب کاربری</button><button class="secondary-button" type="button" id="cancelNewUserForm">انصراف</button></div>
    </form></section>
    <section class="panel"><h2>حساب فعلی</h2><div class="record-list">${currentAccount?`<div class="record-row"><div><strong>${escapeHtml(currentAccount.displayName||currentAccount.username)}</strong><small>${escapeHtml(currentAccount.username)} · ${currentAccount.role==="admin"?"مدیر":"همکار"}</small></div><span class="status">حساب فعلی</span></div>`:`<p class="empty-state">حساب فعلی پیدا نشد.</p>`}</div></section>
    <section class="panel"><h2>سایر حساب‌های فعال</h2><div class="record-list">${otherActive.length?otherActive.map(u=>`<div class="record-row"><div><strong>${escapeHtml(u.displayName||u.username)}</strong><small>${escapeHtml(u.username)} · ${u.role==="admin"?"مدیر":"همکار"}</small></div><button class="secondary-button" data-toggle-user="${u.id}">غیرفعال‌سازی</button></div>`).join(""):`<p class="empty-state">حساب فعال دیگری وجود ندارد.</p>`}</div></section>
    ${inactiveAccounts.length?`<section class="panel"><h2>حساب‌های غیرفعال</h2><div class="record-list">${inactiveAccounts.map(u=>`<div class="record-row"><div><strong>${escapeHtml(u.displayName||u.username)}</strong><small>${escapeHtml(u.username)} · ${u.role==="admin"?"مدیر":"همکار"} · غیرفعال</small></div><button class="secondary-button" data-toggle-user="${u.id}">فعال‌سازی</button></div>`).join("")}</div></section>`:""}`;
  let centralManagerStatus = { configured: null };
  try { centralManagerStatus = await AcademyDB.getManagerAuthStatus(); }
  catch (error) { centralManagerStatus = { configured: null, error: String(error?.message || error) }; }
  const managerOptions = users.filter(u => u.active !== false).map(u => `<option value="${Number(u.id)}">${escapeHtml(u.displayName || u.username)} · ${escapeHtml(u.username)}</option>`).join("");
  host.insertAdjacentHTML("beforeend", `<section class="panel" id="centralManagerPanel">
    <h2>مدیر مرکزی و همگام‌سازی</h2>
    <p class="muted-note">تعیین یا تغییر مدیر مرکزی فقط پس از تأیید سمت سرور حساب مالک گوگل انجام می‌شود. رمز عبور جداگانه‌ای درخواست نمی‌شود؛ اطلاعات هش‌شده همان حساب محلی استفاده خواهد شد.</p>
    <p class="muted-note" id="centralManagerState">${centralManagerStatus.configured === true ? `مدیر مرکزی در سرور ثبت شده است${centralManagerStatus.username ? `: ${escapeHtml(centralManagerStatus.username)}` : ""}.` : centralManagerStatus.configured === false ? "هنوز مدیر مرکزی ثبت نشده است." : "وضعیت مدیر مرکزی از سرور قابل دریافت نیست؛ پس از آماده‌شدن API دوباره بررسی کنید."}</p>
    <label class="field"><span>حسابی که مدیر مرکزی می‌شود</span><select id="centralManagerSelect">${managerOptions}</select></label>
    <button type="button" class="secondary-button" id="beginOwnerManagerAuth" ${users.filter(u=>u.active!==false).length ? "" : "disabled"}>تأیید مالک گوگل و ثبت / تغییر مدیر</button>
    <div id="ownerGoogleAuthArea" hidden style="margin-top:12px"><p class="muted-note">با حساب مالک سیستم وارد شوید: hamidrezasasani@gmail.com</p><div id="ownerGoogleButton"></div><p class="form-error" id="ownerGoogleStatus" role="status"></p></div>
  </section>`);
  const newUserPanel = host.querySelector("#newUserFormPanel");
  const toggleNewUser = () => { if (!newUserPanel) return; newUserPanel.hidden = !newUserPanel.hidden; if (!newUserPanel.hidden) newUserPanel.scrollIntoView({behavior:"smooth",block:"start"}); };
  host.querySelector("#toggleNewUserForm")?.addEventListener("click", toggleNewUser);
  host.querySelector("#cancelNewUserForm")?.addEventListener("click", () => { if (newUserPanel) newUserPanel.hidden = true; });
  host.querySelector("#beginOwnerManagerAuth").addEventListener("click", async () => {
    const selectedId = Number(host.querySelector("#centralManagerSelect").value);
    let selected = users.find(u => Number(u.id) === selectedId && u.active !== false);
    const area = host.querySelector("#ownerGoogleAuthArea");
    const statusNode = host.querySelector("#ownerGoogleStatus");
    const googleButton = host.querySelector("#ownerGoogleButton");
    if (!selected) { statusNode.textContent = "یک حساب فعال انتخاب کنید."; area.hidden = false; return; }
    if (!selected.uid) {
      selected = { ...selected, uid: (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : "u-" + Date.now().toString(36) + Math.random().toString(36).slice(2) };
      await AcademyDB.put("users", selected);
    }
    if (!selected.salt || !selected.hash) { statusNode.textContent = "اطلاعات هش‌شده این حساب کامل نیست؛ حساب را حذف نکنید."; area.hidden = false; return; }
    area.hidden = false; statusNode.textContent = "در حال آماده‌سازی ورود امن گوگل..."; googleButton.innerHTML = "";
    try {
      const currentStatus = await AcademyDB.getManagerAuthStatus();
      const ownerAction = currentStatus.configured ? "ownerChange" : "ownerBootstrap";
      const ownerChallenge = await AcademyDB.createOwnerChallenge(ownerAction);
      await ensureGoogleIdentityScript();
      google.accounts.id.initialize({
        client_id: GOOGLE_OAUTH_CLIENT_ID,
        nonce: ownerChallenge.nonce,
        auto_select: false,
        callback: async response => {
          try {
            if (!response?.credential) throw new Error("توکن ورود گوگل دریافت نشد.");
            statusNode.textContent = "در حال تأیید مالک در سرور...";
            const result = await AcademyDB.ownerSetManager(ownerAction, response.credential, selected, ownerChallenge.challengeId);
            selected = { ...selected, role: "admin", active: true };
            await AcademyDB.put("users", selected);
            await AcademyDB.clearManagerSession();
            if (Number(currentUser?.id) === Number(selected.id)) {
              currentUser = selected;
              try {
                const managerSession = await AcademyDB.managerLogin(selected);
                managerAuthRetryAt = 0;
                managerAuthStatusMessage = managerSession.syncApiEnabled
                  ? "حساب مدیر مرکزی با تأیید مالک ثبت شد؛ نشست امن و API همگام‌سازی فعال است."
                  : "حساب مدیر مرکزی با تأیید مالک ثبت شد؛ نشست امن برقرار است اما API همگام‌سازی فعلاً خاموش است.";
                statusNode.textContent = `مدیر مرکزی ${selected.username} ثبت شد؛ ${Number(result.sessionsRevoked || 0)} نشست قبلی لغو شد.`;
                renderApp();
                startAutomaticSync();
              } catch (loginError) {
                managerAuthStatusMessage = "مدیر مرکزی ثبت شد؛ برای ایجاد نشست جدید دوباره با حساب مدیر وارد شوید.";
                statusNode.textContent = managerAuthStatusMessage;
              }
            } else {
              statusNode.textContent = `مدیر مرکزی ${selected.username} ثبت شد؛ نشست‌های قبلی لغو شدند. اکنون باید با حساب مدیر جدید وارد شوید.`;
              currentUser = null;
              managerAuthRetryAt = 0;
              setTimeout(() => renderLogin("مدیر مرکزی تغییر کرد؛ با حساب مدیر جدید وارد شوید."), 900);
            }
          } catch (error) {
            statusNode.textContent = `ثبت مدیر انجام نشد: ${error?.message || error}`;
          }
        }
      });
      google.accounts.id.renderButton(googleButton, { theme: "outline", size: "large", text: "continue_with", shape: "rectangular", locale: "fa" });
      statusNode.textContent = "دکمه ورود گوگل آماده است؛ فقط با حساب مالک سیستم ادامه دهید.";
    } catch (error) { statusNode.textContent = error.message || String(error); }
  });
  host.querySelector("#newUserForm").addEventListener("submit", async event=>{
    event.preventDefault(); const form=event.currentTarget, data=new FormData(form); const username=String(data.get("username")||"").trim().toLowerCase(); const error=host.querySelector("#userFormError");
    if(!/^[a-z0-9._-]{3,30}$/.test(username)){error.textContent="نام کاربری باید ۳ تا ۳۰ نویسه و فقط شامل حروف انگلیسی، عدد، نقطه، خط تیره یا زیرخط باشد.";return;}
    if((await AcademyDB.getAll("users")).some(u=>String(u.username).toLowerCase()===username)){error.textContent="این نام کاربری قبلاً ثبت شده است.";return;}
    try{const credentials=await hashPassword(String(data.get("password")));await AcademyDB.add("users",{displayName:String(data.get("displayName")).trim(),username,...credentials,role:String(data.get("role")),createdAt:new Date().toISOString(),active:true});await logAction("ساخت حساب کاربری",username);renderUsers(host);}catch(err){error.textContent=`ساخت حساب ناموفق بود: ${err.message}`;}
  });
  host.querySelectorAll("[data-toggle-user]").forEach(button=>button.addEventListener("click",async()=>{const id=Number(button.dataset.toggleUser);const user=await AcademyDB.get("users",id);if(!user)return;if(user.role==="admin"&&users.filter(x=>x.role==="admin"&&x.active!==false).length<=1&&user.active!==false)return alert("حداقل یک حساب مدیر فعال باید باقی بماند.");user.active=user.active===false;await AcademyDB.put("users",user);await logAction("تغییر وضعیت حساب کاربری",user.username);renderUsers(host);}));
}

async function renderCourses(host) {
  const [courses, venues, shifts] = await Promise.all([
    AcademyDB.getAll("courses"), AcademyDB.getAll("venues"), AcademyDB.getAll("shifts")
  ]);
  courses.splice(0, courses.length, ...courses.filter(x => !x.deletedAt));
  venues.splice(0, venues.length, ...venues.filter(x => !x.deletedAt));
  shifts.splice(0, shifts.length, ...shifts.filter(x => !x.deletedAt));
  const managementToday=jalaliKey();
  const activeCourses = courses.filter(x => !x.deletedAt && x.status === "active" && (!parseJalaliKey(x.startDate) || parseJalaliKey(x.startDate)<=managementToday) && (!parseJalaliKey(x.endDate) || parseJalaliKey(x.endDate)>=managementToday)).length;
  const daysList = [["sat","شنبه"],["sun","یکشنبه"],["mon","دوشنبه"],["tue","سه‌شنبه"],["wed","چهارشنبه"],["thu","پنجشنبه"],["fri","جمعه"]];

  host.innerHTML = `
    <p class="muted-note management-counts">${toPersianDigits(activeCourses)} دوره · ${toPersianDigits(venues.length)} سالن · ${toPersianDigits(shifts.length)} شیفت</p>
    <div class="management-tabs management-tabs-prominent" role="tablist"><button type="button" class="${academyManagementTab==="courses"?"active":""}" data-management-tab="courses">دوره‌ها</button><button type="button" class="${academyManagementTab==="venues"?"active":""}" data-management-tab="venues">سالن‌ها</button><button type="button" class="${academyManagementTab==="shifts"?"active":""}" data-management-tab="shifts">شیفت‌ها</button></div>
    <div class="management-tab-panel" data-management-panel="courses" ${academyManagementTab!=="courses"?"hidden":""}>
    <section class="panel">
      <h2 id="courseFormTitle">ثبت دوره جدید</h2>
      <form id="courseForm">
        <input type="hidden" name="recordId">
        <label class="field"><span>نام دوره</span><input name="name" required maxlength="80" placeholder="مثلاً تابستان ۱۴۰۶"></label>
        <div class="form-grid">
          <label class="field"><span>شهریه ماهانه دوره (تومان)</span><input name="monthlyFee" type="text" inputmode="numeric" data-money-input min="0" required placeholder="مثلاً ۱۵۰۰۰۰۰"></label>
          <label class="field"><span>تاریخ شروع (اختیاری)</span><input name="startDate" placeholder="۱۴۰۶/۰۳/۰۱"></label>
          <label class="field"><span>تاریخ پایان (اختیاری)</span><input name="endDate" placeholder="۱۴۰۶/۰۶/۳۱"></label>
        </div>
        <label class="field"><span>وضعیت</span><select name="status"><option value="active">فعال</option><option value="paused">متوقف</option><option value="ended">پایان‌یافته</option></select></label>
        <div class="form-actions"><button class="small-primary" type="submit" id="courseSubmit">＋ ثبت دوره</button><button class="secondary-button cancel-edit" type="button" id="courseCancel">انصراف</button></div><p class="management-save-note" id="courseSaveNote" role="status">${academyManagementNoticeType==="courses"?escapeHtml(academyManagementNotice):""}</p>
      </form>
    </section>
    </div><div class="management-tab-panel" data-management-panel="venues" ${academyManagementTab!=="venues"?"hidden":""}>
    <section class="panel">
      <h2 id="venueFormTitle">ثبت سالن جدید</h2>
      <form id="venueForm">
        <input type="hidden" name="recordId">
        <label class="field"><span>نام سالن</span><input name="name" required maxlength="100"></label>
        <label class="field"><span>آدرس</span><input name="address" maxlength="250"></label>
        <div class="form-grid">
          <label class="field"><span>شماره تماس</span><input name="phone" inputmode="tel" maxlength="20"></label>
          <label class="field"><span id="venueRentLabel">هزینه هر شیفت ۹۰ دقیقه‌ای (تومان)</span><input name="rent" type="text" inputmode="numeric" data-money-input min="0"><input type="hidden" name="rentPeriod" value="perShift"><small class="muted-note">برای سالن جدید، هزینه هر شیفت ۹۰ دقیقه‌ای را وارد کنید. اجاره‌های ماهانه ثبت‌شده قبلی حفظ می‌شوند.</small></label>
        </div>
        <label class="field"><span>توضیحات</span><textarea name="notes" rows="2"></textarea></label>
        <div class="form-actions"><button class="small-primary" type="submit" id="venueSubmit">＋ ثبت سالن</button><button class="secondary-button cancel-edit" type="button" id="venueCancel">انصراف</button></div><p class="management-save-note" id="venueSaveNote" role="status">${academyManagementNoticeType==="venues"?escapeHtml(academyManagementNotice):""}</p>
      </form>
    </section>
    </div><div class="management-tab-panel" data-management-panel="shifts" ${academyManagementTab!=="shifts"?"hidden":""}>
    <section class="panel">
      <h2 id="shiftFormTitle">ثبت شیفت جدید</h2>
      <form id="shiftForm">
        <input type="hidden" name="recordId">
        <div class="form-grid">
          <label class="field"><span>عنوان / گروه سنی شیفت</span><select name="name" required><option value="">انتخاب کنید</option><option value="بزرگسالان">بزرگسالان</option><option value="نوجوانان">نوجوانان</option><option value="کودکان">کودکان</option></select></label>
          <label class="field"><span>دوره</span><select name="courseId" required>${courses.filter(c=>!c.deletedAt&&c.status==="active"&&(!parseJalaliKey(c.endDate)||parseJalaliKey(c.endDate)>=jalaliKey())).map(c=>`<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select></label>
          <label class="field"><span>سالن</span><select name="venueId" required>${venues.map(v=>`<option value="${v.id}">${escapeHtml(v.name)}</option>`).join("")}</select></label>
          <label class="field"><span>روز هفته</span><select name="day" required><option value="">انتخاب روز</option>${daysList.map(([v,l])=>`<option value="${v}">${l}</option>`).join("")}</select></label>
          <label class="field"><span>ساعت شروع</span><select name="startTime" required><option value="">انتخاب ساعت</option>${timeOptions()}</select></label>
          <label class="field"><span>ساعت پایان (۹۰ دقیقه بعد، قابل ویرایش)</span><select name="endTime" required><option value="">انتخاب ساعت</option>${timeOptions()}</select></label>
        </div>
        <label class="field"><span>توضیحات</span><textarea name="notes" rows="2"></textarea></label>
        <div class="form-actions"><button class="primary-button" type="submit" id="shiftSubmit" ${!courses.length||!venues.length?"disabled":""}>＋ افزودن شیفت</button><button class="secondary-button cancel-edit" type="button" id="shiftCancel">انصراف</button></div><p class="management-save-note" id="shiftSaveNote" role="status">${academyManagementNoticeType==="shifts"?escapeHtml(academyManagementNotice):""}</p>
        ${!courses.length||!venues.length?`<p class="muted-note">برای ثبت شیفت، ابتدا حداقل یک دوره و یک سالن ثبت کنید.</p>`:""}
      </form>
    </section>
    <section class="panel"><h2>دوره‌های ثبت‌شده</h2><div class="record-list" id="courseRecordList">${courses.length?courses.map(c=>`<div class="record-row selectable-record" data-mgmt-kind="course" data-mgmt-id="${c.id}" tabindex="0"><strong>${escapeHtml(c.name)}</strong><small>${escapeHtml(courseLifecycleLabel(c))} · شهریه ماهانه: ${moneyLabel(c.monthlyFee??c.fee??0)} · ${escapeHtml(c.startDate||"بدون تاریخ شروع")} تا ${escapeHtml(c.endDate||"بدون تاریخ پایان")}</small></div>`).join(""):`<p class="empty-state">هنوز دوره‌ای ثبت نشده است.</p>`}</div></section>
    <section class="panel"><h2>سالن‌های ثبت‌شده</h2><div class="record-list" id="venueRecordList">${venues.length?venues.map(v=>`<div class="record-row selectable-record" data-mgmt-kind="venue" data-mgmt-id="${v.id}" tabindex="0"><strong>${escapeHtml(v.name)}</strong><small>${escapeHtml(v.address||"آدرس ثبت نشده")} · ${escapeHtml(v.phone||"بدون شماره تماس")} · ${v.rentPeriod==="perShift"?`هزینه هر شیفت ۹۰ دقیقه‌ای: ${moneyLabel(v.rent)}`:`اجاره ماهانه ثبت‌شده: ${moneyLabel(v.rent)}`}</small></div>`).join(""):`<p class="empty-state">هنوز سالنی ثبت نشده است.</p>`}</div></section>
    <section class="panel"><h2>شیفت‌های ثبت‌شده</h2>
      <div class="shift-mgmt-filters">
        <select id="shiftFilterCourse" class="filter-select" aria-label="فیلتر دوره"><option value="all">همه دوره‌ها</option>${courses.map(c=>`<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select>
        <select id="shiftFilterVenue" class="filter-select" aria-label="فیلتر سالن"><option value="all">همه سالن‌ها</option>${venues.map(v=>`<option value="${v.id}">${escapeHtml(v.name)}</option>`).join("")}</select>
        <select id="shiftFilterAge" class="filter-select" aria-label="فیلتر رده سنی"><option value="all">همه رده‌ها</option><option value="کودکان">کودکان</option><option value="نوجوانان">نوجوانان</option><option value="بزرگسالان">بزرگسالان</option></select>
      </div>
      <div class="record-list" id="shiftRecordList">${shifts.length?shifts.map(sh=>{const c=courses.find(x=>x.id===Number(sh.courseId));const v=venues.find(x=>x.id===Number(sh.venueId));return `<div class="record-row selectable-record" data-mgmt-kind="shift" data-mgmt-id="${sh.id}" data-course-id="${sh.courseId||""}" data-venue-id="${sh.venueId||""}" data-age-name="${escapeHtml(sh.name||"")}" tabindex="0"><strong>${escapeHtml(sh.code)} · ${escapeHtml(sh.name)}</strong><small>${escapeHtml(c?.name||"دوره حذف‌شده")} · ${escapeHtml(v?.name||"سالن حذف‌شده")} · ${escapeHtml((sh.days||[]).map(d=>daysList.find(x=>x[0]===d)?.[1]||d).join("، "))} · ${escapeHtml(sh.startTime)} تا ${escapeHtml(sh.endTime)}</small></div>`;}).join(""):`<p class="empty-state">هنوز شیفتی ثبت نشده است.</p>`}</div>
    </section>
    <div class="mgmt-floating-actions" id="mgmtFloatingActions" hidden>
      <button type="button" id="mgmtFloatingEdit" class="text-action">ویرایش</button>
      <button type="button" id="mgmtFloatingDelete" class="text-action danger-action">حذف</button>
      <button type="button" id="mgmtFloatingStatus" class="text-action" hidden>وضعیت</button>
    </div>
    </div>`;

  // Forms stay hidden until + on the list heading is pressed; + sits next to list title.
  for (const [key, formId, label, listHeading] of [
    ["courses","courseForm","دوره","دوره‌های ثبت‌شده"],
    ["venues","venueForm","سالن","سالن‌های ثبت‌شده"],
    ["shifts","shiftForm","شیفت","شیفت‌های ثبت‌شده"]
  ]) {
    const form=host.querySelector(`#${formId}`);
    const formSection=form?.closest("section.panel");
    if(!form||!formSection)continue;
    formSection.hidden = academyManagementFormOpen!==key;
    form.hidden = false;
    // move form section after list for cleaner order once we place lists
    const listPanel=[...host.querySelectorAll(".management-tab-panel section.panel")].find(section=>section.querySelector("h2")?.textContent.trim()===listHeading);
    const target=host.querySelector(`[data-management-panel="${key}"]`);
    if(listPanel && target){
      if(!target.contains(listPanel)) target.appendChild(listPanel);
      // list first, form below
      target.appendChild(listPanel);
      target.appendChild(formSection);
      const head=listPanel.querySelector("h2");
      if(head && !listPanel.querySelector(".add-record-round")){
        const wrap=document.createElement("div");
        wrap.className="profile-section-head list-heading-row";
        head.replaceWith(wrap);
        wrap.appendChild(head);
        const add=document.createElement("button");
        add.type="button"; add.className="add-record-round add-record-round-lg"; add.textContent="＋";
        add.setAttribute("aria-label",`افزودن ${label}`);
        wrap.appendChild(add);
        add.addEventListener("click",()=>{
          formSection.hidden=!formSection.hidden;
          academyManagementFormOpen=formSection.hidden?"":key;
          if(!formSection.hidden){
            requestAnimationFrame(()=>{
              formSection.scrollIntoView({behavior:"smooth",block:"start"});
              form.querySelector("input,select,textarea")?.focus?.({preventScroll:true});
            });
          }
        });
      }
    }
    formSection.querySelectorAll(".cancel-edit").forEach(btn=>btn.addEventListener("click",()=>{
      formSection.hidden=true; academyManagementFormOpen="";
      try { resetForm(formId, formId.replace("Form","FormTitle"), formId.replace("Form","Submit"), formId==="courseForm"?"ثبت دوره جدید":formId==="venueForm"?"ثبت سالن جدید":"ثبت شیفت جدید", formId==="shiftForm"?"＋ افزودن شیفت":formId==="venueForm"?"＋ ثبت سالن":"＋ ثبت دوره", formId.replace("Form","Cancel")); } catch(_){}
    }));
  }
  host.querySelectorAll("[data-management-tab]").forEach(tab=>tab.addEventListener("click",()=>{const key=tab.dataset.managementTab;academyManagementTab=key;academyManagementNotice="";academyManagementNoticeType="";host.querySelectorAll("[data-management-tab]").forEach(x=>x.classList.toggle("active",x===tab));host.querySelectorAll("[data-management-panel]").forEach(panel=>panel.hidden=panel.dataset.managementPanel!==key);}));
  ["courseForm","venueForm","shiftForm"].forEach((id)=>{const form=host.querySelector(`#${id}`);form.addEventListener("input",()=>{academyManagementNotice="";const note=host.querySelector(`#${id.replace("Form","SaveNote")}`);if(note)note.textContent="";});form.addEventListener("change",()=>{academyManagementNotice="";const note=host.querySelector(`#${id.replace("Form","SaveNote")}`);if(note)note.textContent="";});});
  const shiftForm=host.querySelector("#shiftForm");
  let endTimeManuallyChanged=false;
  shiftForm.elements.endTime.addEventListener("change",()=>{endTimeManuallyChanged=true;});
  shiftForm.elements.startTime.addEventListener("change",()=>{
    if(endTimeManuallyChanged)return;
    const [h,m]=shiftForm.elements.startTime.value.split(":").map(Number);
    if(!Number.isFinite(h)||!Number.isFinite(m))return;
    const total=(h*60+m+90)%(24*60), value=`${String(Math.floor(total/60)).padStart(2,"0")}:${String(total%60).padStart(2,"0")}`;
    shiftForm.elements.endTime.value=value;
  });
  shiftForm.elements.startTime.addEventListener("change",()=>{if(!shiftForm.elements.endTime.value)endTimeManuallyChanged=false;});
  shiftForm.querySelector("#shiftCancel").addEventListener("click",()=>{endTimeManuallyChanged=false;});

  host.querySelector("#backHome")?.addEventListener("click",()=>{if(currentPage==="settings"){settingsTab="students";renderApp();}else{currentPage="home";renderApp();}});

  function resetForm(formId, titleId, submitId, title, submitText, cancelId) {
    const form=host.querySelector(`#${formId}`); form.reset(); form.elements.recordId.value="";
    host.querySelector(`#${titleId}`).textContent=title;
    host.querySelector(`#${submitId}`).textContent=submitText;
    host.querySelector(`#${cancelId}`).hidden=true;
  }
  function beginEdit(formId, titleId, submitId, cancelId, title, submitText, record, fields) {
    const form=host.querySelector(`#${formId}`);
    const formSection=form?.closest("section.panel");
    if(formSection) formSection.hidden=false;
    if(formId==="courseForm") academyManagementFormOpen="courses";
    if(formId==="venueForm") academyManagementFormOpen="venues";
    if(formId==="shiftForm") academyManagementFormOpen="shifts";
    form.reset(); form.elements.recordId.value=String(record.id);
    for (const field of fields) {
      if(field==="name" && form.elements.name?.tagName==="SELECT" && record.name && !Array.from(form.elements.name.options).some(o=>o.value===record.name)){
        const opt=document.createElement("option"); opt.value=record.name; opt.textContent=record.name; form.elements.name.appendChild(opt);
      }
      if (field === "days") {
        if (form.elements.day) form.elements.day.value=(record.days||[])[0]||"";
        else form.querySelectorAll('input[name="days"]').forEach(input=>input.checked=(record.days||[]).includes(input.value));
      } else if (form.elements[field]) {
        form.elements[field].value=form.elements[field].matches?.("[data-money-input]") ? formatMoneyInput(record[field] ?? "") : (record[field] ?? "");
      }
    }
    if(formId==="venueForm"){form.elements.rentPeriod.value=record.rentPeriod||"monthly";host.querySelector("#venueRentLabel").textContent=record.rentPeriod==="perShift"?"هزینه هر شیفت ۹۰ دقیقه‌ای (تومان)":"اجاره ماهانه (ثبت قدیمی، تومان)";}
    host.querySelector(`#${titleId}`).textContent=title;
    host.querySelector(`#${submitId}`).textContent=submitText;
    host.querySelector(`#${cancelId}`).hidden=false;
    form.scrollIntoView({behavior:"smooth",block:"start"});
  }

  host.querySelector("#courseForm").addEventListener("submit",async e=>{
    e.preventDefault(); const f=new FormData(e.currentTarget); const id=Number(f.get("recordId"));
    const values={name:String(f.get("name")).trim(),monthlyFee:parseMoney(f.get("monthlyFee")||0),startDate:String(f.get("startDate")||"").trim(),endDate:String(f.get("endDate")||"").trim(),status:String(f.get("status"))};
    if(id){const old=await AcademyDB.get("courses",id);if(!old)return alert("دوره موردنظر پیدا نشد.");await AcademyDB.put("courses",{...old,...values,updatedAt:new Date().toISOString()});await logAction("ویرایش دوره",values.name);}
    else {await AcademyDB.add("courses",{...values,createdAt:new Date().toISOString()});await logAction("ثبت دوره",values.name);}
    academyManagementTab="courses";academyManagementFormOpen="courses";academyManagementNotice=id?"تغییرات دوره ذخیره شد.":"دوره ثبت شد.";academyManagementNoticeType="courses";renderApp("management-form");
  });
  host.querySelector("#venueForm").addEventListener("submit",async e=>{
    e.preventDefault(); const f=new FormData(e.currentTarget); const id=Number(f.get("recordId"));
    const values={name:String(f.get("name")).trim(),address:String(f.get("address")||"").trim(),phone:normalizeDigits(f.get("phone")||""),rent:parseMoney(f.get("rent")||0),rentPeriod:String(f.get("rentPeriod")||"perShift"),notes:String(f.get("notes")||"").trim()};
    if(id){const old=await AcademyDB.get("venues",id);if(!old)return alert("سالن موردنظر پیدا نشد.");await AcademyDB.put("venues",{...old,...values,updatedAt:new Date().toISOString()});await logAction("ویرایش سالن",values.name);}
    else {await AcademyDB.add("venues",{...values,createdAt:new Date().toISOString()});await logAction("ثبت سالن",values.name);}
    academyManagementTab="venues";academyManagementFormOpen="venues";academyManagementNotice=id?"تغییرات سالن ذخیره شد.":"سالن ثبت شد.";academyManagementNoticeType="venues";renderApp("management-form");
  });
  host.querySelector("#shiftForm").addEventListener("submit",async e=>{
    e.preventDefault(); const f=new FormData(e.currentTarget); const id=Number(f.get("recordId")); const day=String(f.get("day")||""); const days=day?[day]:f.getAll("days");
    const startTime=String(f.get("startTime")),endTime=String(f.get("endTime"));
    if(!/^([01]\d|2[0-3]):(00|30)$/.test(startTime)||!/^([01]\d|2[0-3]):(00|30)$/.test(endTime)){alert("دقیقه ساعت فقط می‌تواند ۰۰ یا ۳۰ باشد.");return;}
    if(startTime>=endTime){alert("ساعت پایان باید بعد از ساعت شروع باشد.");return;}
    if(!days.length){alert("حداقل یک روز هفته را انتخاب کنید.");return;}
    const values={name:String(f.get("name")).trim(),courseId:Number(f.get("courseId")),venueId:Number(f.get("venueId")),days,startTime,endTime,notes:String(f.get("notes")||"").trim(),status:"active"};
    if(id){const old=await AcademyDB.get("shifts",id);if(!old)return alert("شیفت موردنظر پیدا نشد.");await AcademyDB.put("shifts",{...old,...values,updatedAt:new Date().toISOString()});await logAction("ویرایش شیفت",`${old.code} ${values.name}`);}
    else {const all=await AcademyDB.getAll("shifts");const seq=all.reduce((m,x)=>Math.max(m,Number(String(x.code||"").replace("SH-",""))||0),0)+1;await AcademyDB.add("shifts",{...values,code:`SH-${String(seq).padStart(3,"0")}`,createdAt:new Date().toISOString()});await logAction("ثبت شیفت",values.name);}
    academyManagementTab="shifts";academyManagementFormOpen="shifts";academyManagementNotice=id?"تغییرات شیفت ذخیره شد.":"شیفت ثبت شد.";academyManagementNoticeType="shifts";renderApp("management-form");
  });

  host.querySelectorAll(".cancel-edit").forEach(btn=>btn.addEventListener("click",()=>{
    if(btn.id==="courseCancel")resetForm("courseForm","courseFormTitle","courseSubmit","ثبت دوره جدید","＋ ثبت دوره","courseCancel");
    if(btn.id==="venueCancel")resetForm("venueForm","venueFormTitle","venueSubmit","ثبت سالن جدید","＋ ثبت سالن","venueCancel");
    if(btn.id==="shiftCancel"){endTimeManuallyChanged=false;resetForm("shiftForm","shiftFormTitle","shiftSubmit","ثبت شیفت جدید","＋ افزودن شیفت","shiftCancel");}
  }));


  // Shift list filters
  const applyShiftFilters = () => {
    const courseVal = String(host.querySelector("#shiftFilterCourse")?.value || "all");
    const venueVal = String(host.querySelector("#shiftFilterVenue")?.value || "all");
    const ageVal = String(host.querySelector("#shiftFilterAge")?.value || "all");
    const rows = host.querySelectorAll("#shiftRecordList .selectable-record, #shiftRecordList .record-row");
    let visible = 0;
    rows.forEach(row => {
      const courseId = String(row.getAttribute("data-course-id") || row.dataset.courseId || "");
      const venueId = String(row.getAttribute("data-venue-id") || row.dataset.venueId || "");
      const ageName = String(row.getAttribute("data-age-name") || row.dataset.ageName || "").trim();
      const okCourse = courseVal === "all" || courseId === courseVal;
      const okVenue = venueVal === "all" || venueId === venueVal;
      const okAge = ageVal === "all" || ageName === ageVal;
      const show = okCourse && okVenue && okAge;
      row.style.display = show ? "" : "none";
      row.hidden = !show;
      if (show) visible++;
    });
    let empty = host.querySelector("#shiftFilterEmpty");
    if (!empty) {
      empty = document.createElement("p");
      empty.id = "shiftFilterEmpty";
      empty.className = "empty-state";
      empty.textContent = "با این فیلتر شیفتی پیدا نشد.";
      host.querySelector("#shiftRecordList")?.appendChild(empty);
    }
    empty.hidden = visible > 0 || rows.length === 0;
  };
  host.addEventListener("change", (e) => {
    if (e.target && ["shiftFilterCourse","shiftFilterVenue","shiftFilterAge"].includes(e.target.id)) applyShiftFilters();
  });
  // run once in case tab already has values
  applyShiftFilters();

  let selectedMgmt = null;
  const mgmtBar = host.querySelector("#mgmtFloatingActions");
  const clearMgmtSelection = () => {
    selectedMgmt = null;
    host.querySelectorAll(".selectable-record.selected").forEach(r => r.classList.remove("selected"));
    if (mgmtBar) mgmtBar.hidden = true;
  };
  const selectMgmtRow = (row) => {
    if (!row) return;
    host.querySelectorAll(".selectable-record.selected").forEach(r => r.classList.remove("selected"));
    row.classList.add("selected");
    selectedMgmt = { kind: row.dataset.mgmtKind, id: Number(row.dataset.mgmtId) };
    if (mgmtBar) {
      mgmtBar.hidden = false;
      const statusBtn = host.querySelector("#mgmtFloatingStatus");
      if (statusBtn) statusBtn.hidden = selectedMgmt.kind !== "course";
    }
  };
  host.querySelectorAll(".selectable-record").forEach(row => {
    row.addEventListener("click", () => {
      if (row.classList.contains("selected")) clearMgmtSelection();
      else selectMgmtRow(row);
    });
  });
  host.querySelector("#mgmtFloatingEdit")?.addEventListener("click", async () => {
    if (!selectedMgmt) return;
    const { kind, id } = selectedMgmt;
    if (kind === "course") {
      const r = await AcademyDB.get("courses", id);
      if (r) { academyManagementTab = "courses"; academyManagementFormOpen = "courses"; beginEdit("courseForm","courseFormTitle","courseSubmit","courseCancel","ویرایش دوره","ذخیره تغییرات",r,["name","monthlyFee","startDate","endDate","status"]); }
    } else if (kind === "venue") {
      const r = await AcademyDB.get("venues", id);
      if (r) { academyManagementTab = "venues"; academyManagementFormOpen = "venues"; beginEdit("venueForm","venueFormTitle","venueSubmit","venueCancel","ویرایش سالن","ذخیره تغییرات",r,["name","address","phone","rent","notes"]); }
    } else if (kind === "shift") {
      const r = await AcademyDB.get("shifts", id);
      if (r) { academyManagementTab = "shifts"; academyManagementFormOpen = "shifts"; beginEdit("shiftForm","shiftFormTitle","shiftSubmit","shiftCancel","ویرایش شیفت","ذخیره تغییرات",r,["name","courseId","venueId","startTime","endTime","days","notes"]); }
    }
    clearMgmtSelection();
  });
  host.querySelector("#mgmtFloatingStatus")?.addEventListener("click", async () => {
    if (!selectedMgmt || selectedMgmt.kind !== "course") return;
    const c = await AcademyDB.get("courses", selectedMgmt.id);
    if (!c) return;
    c.status = c.status === "active" ? "paused" : "active";
    await AcademyDB.put("courses", c);
    await logAction("تغییر وضعیت دوره", c.name);
    renderApp();
  });
  // delete handlers remain below via data attributes fallback removed; use floating delete after helpers defined
  window.__mgmtSelected = () => selectedMgmt;
  window.__mgmtClear = clearMgmtSelection;

    async function hasLinkedRecords(storeNames, fields, id) {
    const available=Array.from((await AcademyDB.open()).objectStoreNames);
    for(const name of storeNames.filter(n=>available.includes(n))){
      const rows=await AcademyDB.getAll(name);
      if(rows.some(row=>fields.some(field=>{
        const value=row[field];
        return value!==undefined && value!==null && (
          String(value)===String(id) ||
          (Array.isArray(value) && value.some(item=>String(item)===String(id)))
        );
      })))return true;
    }
    return false;
  }
  const detachDeletedShifts = async (shiftIds, courseId = null) => {
    // Keep enrollment rows and their original course/shift IDs intact. They are referenced
    // by attendance and finance ledgers; deleted course/shift records are hidden from
    // active pickers, while historical reports can still resolve their original context.
    const wanted = new Set(shiftIds.map(Number));
    const enrollments = await AcademyDB.getAll("enrollments");
    return enrollments.filter(en => (courseId != null && Number(en.courseId) === Number(courseId)) ||
      (Array.isArray(en.shiftIds) ? en.shiftIds.some(id=>wanted.has(Number(id))) : wanted.has(Number(en.shiftId))));
  };
  const affectedStudentNames = async rows => {
    const students = await AcademyDB.getAll("students"), ids=[...new Set(rows.map(x=>Number(x.studentId)))];
    return ids.map(id=>students.find(st=>Number(st.id)===id)).filter(Boolean).map(st=>fullName(st));
  };
  host.querySelector("#mgmtFloatingDelete")?.addEventListener("click", async () => {
    const selectedMgmt = window.__mgmtSelected?.();
    if (!selectedMgmt) return;
    const { kind, id } = selectedMgmt;
    if (kind === "course") {
      const r = await AcademyDB.get("courses", id); if (!r) return;
      const linkedShifts = (await AcademyDB.getAll("shifts")).filter(x => Number(x.courseId) === id && !x.deletedAt);
      const enrollments = (await AcademyDB.getAll("enrollments")).filter(x => Number(x.courseId) === id);
      const names = await affectedStudentNames(enrollments);
      const msg = `دوره «${r.name}» حذف شود؟\nشیفت‌های وابسته: ${linkedShifts.length}\nهنرجویان ثبت‌نام‌شده: ${names.length ? names.join("، ") : "ندارد"}\nبا تأیید، دوره و شیفت‌ها غیرفعال می‌شوند؛ سوابق ثبت‌نام، حضور و غیاب و تراکنش‌های مالی بدون تغییر حفظ می‌شوند.`;
      if (!confirm(msg)) return;
      await AcademyDB.saveLocalSnapshot(); const stamp = new Date().toISOString();
      await detachDeletedShifts(linkedShifts.map(x => x.id), id);
      await AcademyDB.put("courses", { ...r, deletedAt: stamp, deletedBy: currentUser?.username || "admin" });
      for (const sh of linkedShifts) await AcademyDB.put("shifts", { ...sh, deletedAt: stamp, deletedBy: currentUser?.username || "admin" });
      await logAction("غیرفعال‌سازی دوره با حفظ سوابق ثبت‌نام", `${r.name} · ${names.length} هنرجو`);
      renderApp(); return;
    }
    if (kind === "venue") {
      const r = await AcademyDB.get("venues", id); if (!r) return;
      const linkedShifts = (await AcademyDB.getAll("shifts")).filter(x => Number(x.venueId) === id && !x.deletedAt);
      const shiftIds = linkedShifts.map(x => Number(x.id));
      const enrollments = (await AcademyDB.getAll("enrollments")).filter(en => (Array.isArray(en.shiftIds) && en.shiftIds.length ? en.shiftIds : (en.shiftId != null ? [en.shiftId] : [])).some(sid => shiftIds.includes(Number(sid))));
      const names = await affectedStudentNames(enrollments);
      if (!confirm(`سالن «${r.name}» حذف شود؟\nشیفت‌های وابسته: ${linkedShifts.length}\nهنرجویان متأثر: ${names.length ? names.join("، ") : "ندارد"}\nبا تأیید، شیفت‌های این سالن غیرفعال می‌شوند؛ ثبت‌نام‌ها و سوابق گذشته بدون تغییر حفظ خواهند شد.`)) return;
      await AcademyDB.saveLocalSnapshot(); const stamp = new Date().toISOString();
      await detachDeletedShifts(shiftIds);
      await AcademyDB.put("venues", { ...r, deletedAt: stamp, deletedBy: currentUser?.username || "admin" });
      for (const sh of linkedShifts) await AcademyDB.put("shifts", { ...sh, deletedAt: stamp, deletedBy: currentUser?.username || "admin" });
      await logAction("غیرفعال‌سازی سالن و شیفت‌ها با حفظ سوابق", `${r.name} · ${names.length} هنرجو`);
      renderApp(); return;
    }
    if (kind === "shift") {
      const r = await AcademyDB.get("shifts", id); if (!r) return;
      const enrollments = (await AcademyDB.getAll("enrollments")).filter(en => (Array.isArray(en.shiftIds) && en.shiftIds.length ? en.shiftIds : (en.shiftId != null ? [en.shiftId] : [])).some(sid => Number(sid) === id));
      const names = await affectedStudentNames(enrollments);
      if (!confirm(`شیفت «${r.name}» (${r.code}) حذف شود؟\nهنرجویان ثبت‌نام‌شده: ${names.length ? names.join("، ") : "ندارد"}\nبا تأیید، این شیفت غیرفعال می‌شود؛ ارتباط آن با ثبت‌نام‌های قبلی و تمام سوابق حضور و غیاب و مالی حفظ خواهد شد.`)) return;
      await AcademyDB.saveLocalSnapshot(); await detachDeletedShifts([id]);
      await AcademyDB.put("shifts", { ...r, deletedAt: new Date().toISOString(), deletedBy: currentUser?.username || "admin" });
      await logAction("غیرفعال‌سازی شیفت با حفظ سوابق", `${r.code} ${r.name} · ${names.length} هنرجو`);
      renderApp();
    }
  });
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return false;
  try {
    const registration = await navigator.serviceWorker.register("./service-worker.js", { updateViaCache: "none" });
    // Never block app startup on SW install/activation (mobile can hang here).
    const timeout = (ms) => new Promise(resolve => setTimeout(resolve, ms));
    const installing = registration.installing;
    if (installing) {
      await Promise.race([
        new Promise(resolve => {
          if (installing.state === "activated" || installing.state === "redundant") return resolve();
          installing.addEventListener("statechange", () => {
            if (installing.state === "activated" || installing.state === "redundant") resolve();
          });
        }),
        timeout(2500)
      ]);
    }
    await Promise.race([
      navigator.serviceWorker.ready.catch(() => null),
      timeout(2500)
    ]);
    // Ask waiting worker to activate so users get the new app.js sooner.
    if (registration.waiting) {
      try { registration.waiting.postMessage({ type: "SKIP_WAITING" }); } catch (_) {}
    }
    return true;
  } catch (e) {
    console.warn("Service worker registration failed", e);
    return false;
  }
}

start();
