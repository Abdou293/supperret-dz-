export const PAGE = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>لوحة تراخيص GroceryPOS</title>
<style>
body{font-family:Tahoma,Arial,sans-serif;background:#f4f6f8;margin:0;color:#1b2430}
header{background:#14532d;color:#fff;padding:16px 24px;font-size:20px}
main{max-width:900px;margin:20px auto;padding:0 16px}
.card{background:#fff;border-radius:10px;padding:18px;margin-bottom:16px;box-shadow:0 1px 3px #0002}
label{display:block;margin:10px 0 4px;font-weight:bold}
input{width:100%;box-sizing:border-box;padding:10px;font-size:16px;border:1px solid #b8c2cc;border-radius:6px}
button{background:#15803d;color:#fff;border:0;border-radius:6px;padding:10px 18px;font-size:16px;cursor:pointer;margin-top:12px;margin-inline-end:8px}
button.sec{background:#475569}
textarea{width:100%;box-sizing:border-box;height:110px;font-family:monospace;direction:ltr;margin-top:8px}
.err{background:#fee2e2;color:#991b1b;padding:10px;border-radius:6px;margin-top:10px}
.ok{background:#dcfce7;color:#166534;padding:10px;border-radius:6px;margin-top:10px}
.warn{background:#fef9c3;color:#854d0e;padding:10px;border-radius:6px;margin-top:10px}
table{width:100%;border-collapse:collapse}th,td{padding:8px;border-bottom:1px solid #e5e7eb;text-align:right;font-size:14px}
.ltr{direction:ltr;unicode-bidi:embed;font-family:monospace}
small{color:#64748b}
</style></head><body>
<header>🔑 لوحة تراخيص GroceryPOS (محلية — لك وحدك)</header>
<main>
<div id="nokey" class="err" style="display:none">لا يوجد مفتاح توقيع بعد. اضغط الزر ① أدناه.</div>
<div class="card"><h3>الإعداد والبناء (بدون أوامر)</h3>
<p id="keystate"></p>
<button id="init">① إنشاء مفتاح التوقيع (مرة واحدة)</button>
<button id="bk" class="sec">نسخة احتياطية من المفتاح الخاص</button>
<button id="build">② بناء Setup.exe</button>
<button id="open" class="sec">فتح مجلد البرنامج</button>
<p><small>الترتيب: ① ثم احفظ النسخة الاحتياطية، ثم ② (يستغرق عدة دقائق). إن أنشأت المفتاح بعد البناء فأعد البناء.</small></p>
<div id="jobbox" style="display:none"><b id="jobname"></b> <span id="jobst"></span><textarea id="joblog" readonly style="height:160px"></textarea></div></div>
<div class="card"><h3>إصدار ترخيص جديد (دائم، لجهاز واحد)</h3>
<label>اسم المحل</label><input id="store" placeholder="مثال: سوبيرات النور">
<label>رقم الجهاز (Machine ID) — يرسله الزبون من التطبيق</label><input id="machine" class="ltr" placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX">
<label>مرجع الزبون <small>(اتركه فارغًا ليُولَّد تلقائيًا)</small></label><input id="owner" class="ltr" placeholder="OWN-0001">
<label>اشتراك المزامنة السحابية حتى <small>(اختياري، اتركه فارغًا إن لم يشترِ المزامنة)</small></label><input id="sync" type="date">
<button id="go">إصدار الترخيص</button>
<div id="msg"></div>
<div id="result" style="display:none"><textarea id="txt" readonly></textarea>
<button id="copy" class="sec">نسخ النص</button><button id="dl" class="sec">تنزيل ملف .lic</button>
<p><small>أرسل الملف أو النص للزبون (واتساب/فلاشة). يعمل على ذلك الجهاز فقط.</small></p></div></div>
<div class="card"><h3>التحقق من ترخيص</h3><textarea id="vtxt" placeholder="الصق نص الترخيص هنا" style="direction:ltr"></textarea><button id="vgo" class="sec">تحقق</button><div id="vmsg"></div></div>
<div class="card"><h3>التراخيص الصادرة</h3><table><thead><tr><th>المحل</th><th>المرجع</th><th>الجهاز</th><th>المزامنة</th><th>التاريخ</th><th></th></tr></thead><tbody id="rows"></tbody></table></div>
</main>
<script>
const T='__TOKEN__';const $=id=>document.getElementById(id);let last=null;
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
function download(name,text){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'text/plain'}));a.download=name;a.click();}
async function load(){const s=await (await fetch('/api/state')).json();$('nokey').style.display=s.hasKey?'none':'block';$('keystate').innerHTML=s.hasKey?'🟢 مفتاح التوقيع موجود':'🔴 لا يوجد مفتاح توقيع بعد';
$('rows').innerHTML=s.list.map(e=>'<tr><td>'+esc(e.store)+'</td><td class="ltr">'+esc(e.owner)+'</td><td class="ltr">'+esc(e.machine)+'</td><td>'+esc(e.sync||'—')+'</td><td>'+esc(e.issued_at.slice(0,10))+'</td><td><button class="sec" data-id="'+esc(e.license_id)+'">تنزيل</button></td></tr>').join('')||'<tr><td colspan="6">لا شيء بعد</td></tr>';
document.querySelectorAll('button[data-id]').forEach(b=>b.onclick=async()=>{const r=await (await fetch('/api/license/'+b.dataset.id)).json();download(r.file,r.text);});}
$('go').onclick=async()=>{$('msg').innerHTML='';$('result').style.display='none';
const r=await fetch('/api/issue',{method:'POST',headers:{'x-dash-token':T},body:JSON.stringify({store:$('store').value,machine:$('machine').value,owner:$('owner').value,sync:$('sync').value||null})});
const j=await r.json();if(!r.ok){$('msg').innerHTML='<div class="err">'+esc(j.error)+'</div>';return;}
last=j;$('txt').value=j.text;$('result').style.display='block';$('msg').innerHTML='<div class="ok">تم إصدار الترخيص ✔</div>'+(j.warning?'<div class="warn">'+esc(j.warning)+'</div>':'');load();};
$('copy').onclick=async()=>{await navigator.clipboard.writeText($('txt').value);$('msg').innerHTML='<div class="ok">تم النسخ</div>';};
$('dl').onclick=()=>last&&download(last.file,last.text);
$('vgo').onclick=async()=>{const r=await (await fetch('/api/verify',{method:'POST',headers:{'x-dash-token':T},body:$('vtxt').value})).json();
$('vmsg').innerHTML=r.valid?'<div class="ok">صالح ✔ — '+esc(r.store)+' — '+esc(r.machine)+'</div>':'<div class="err">غير صالح: التوقيع لا يطابق مفتاحك</div>';};

const post=(u)=>fetch(u,{method:'POST',headers:{'x-dash-token':T}});
async function act(u){const r=await post(u);const j=await r.json();if(!r.ok)alert(j.error||'لا يمكن الآن (عملية أخرى تعمل؟)');poll();}
$('init').onclick=()=>act('/api/init');
$('build').onclick=()=>{if(confirm('سيبدأ بناء Setup.exe وقد يستغرق عدة دقائق. متابعة؟'))act('/api/build');};
$('open').onclick=()=>act('/api/open-output');
$('bk').onclick=async()=>{const r=await post('/api/backup-key');const j=await r.json();if(!r.ok){alert(j.error);return;}download(j.file,j.text);alert('احفظ الملف المنزَّل في مكان آمن بعيدًا عن المحل (فلاشة أو مدير كلمات مرور). لا تعطه لأحد.');};
let timer=null;
async function poll(){const j=await (await fetch('/api/job')).json();if(j.name===''){return;}
$('jobbox').style.display='block';$('jobname').textContent=j.name;$('joblog').value=j.log;$('joblog').scrollTop=1e9;
$('jobst').textContent=j.running?'⏳ جارٍ...':(j.code===0?'✔ انتهى بنجاح':'✘ فشل (انظر السجل)');
if(j.running){clearTimeout(timer);timer=setTimeout(poll,1500);}else{load();}}
poll();
load();
</script></body></html>`;
