const JSON_HEADERS={"content-type":"application/json; charset=utf-8","Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"GET, POST, OPTIONS","Access-Control-Allow-Headers":"Content-Type"};
const FREE_CREDITS=10,REFERRAL_REWARD=2,WISH_COST=2,WISH_TTL_MS=15*60*1000;
const REQUIRED_CHANNEL="@rangpurcyberemon";
const REQUIRED_CHANNEL_LINK="https://t.me/rangpurcyberemon";
const PREMIUM_PACKAGES={7:70,30:120,60:200,90:290,365:600};

export default {
 async fetch(request,env,ctx){
  const url=new URL(request.url);
  if(request.method==="OPTIONS")return new Response(null,{headers:JSON_HEADERS});
  try{
   await ensureSchema(env);
   if(request.method==="GET"&&url.pathname==="/")return new Response("LOVE WISH PREMIUM BOT backend is running.",{headers:{"content-type":"text/plain; charset=utf-8"}});
   if(request.method==="GET"&&url.pathname==="/health")return json({ok:true,service:"LOVE WISH PREMIUM BOT",database:!!env.DB,assets:!!env.LOVE_WISH_ASSETS});
   if(request.method==="GET"&&url.pathname==="/set-webhook"){
    if(!env.SETUP_KEY||url.searchParams.get("key")!==env.SETUP_KEY)return json({ok:false,error:"Unauthorized"},401);
    if(!env.BOT_TOKEN||!env.WEBHOOK_SECRET)return json({ok:false,error:"Missing bot configuration"},500);
    const result=await tg(env,"setWebhook",{url:`${url.origin}/telegram-webhook`,secret_token:env.WEBHOOK_SECRET,allowed_updates:["message","callback_query"]});
    return json({ok:true,result:result.result});
   }
   if(request.method==="POST"&&url.pathname==="/telegram-webhook"){
    if(request.headers.get("x-telegram-bot-api-secret-token")!==env.WEBHOOK_SECRET)return new Response("Forbidden",{status:403});
    const update=await request.json();
    ctx.waitUntil(handleUpdate(update,env).catch(e=>console.error("update",e)));
    return new Response("OK");
   }
   if(request.method==="GET"&&url.pathname==="/api/wish"){
    const id=url.searchParams.get("id")||"";
    if(!/^[A-Za-z0-9_-]{12,80}$/.test(id))return json({ok:false,error:"Invalid link"},400);
    const w=await env.DB.prepare("SELECT id,type,sender,receiver,message,note,wa,photo_key,audio_key,expires_at,response,feedback FROM lw_wishes WHERE id=?").bind(id).first();
    if(!w||Date.parse(w.expires_at)<=Date.now())return json({ok:false,error:"expired"},410);
    return json({ok:true,wish:{...w,photo_url:w.photo_key?`${url.origin}/asset/${encodeURIComponent(w.photo_key)}`:null,audio_url:w.audio_key?`${url.origin}/asset/${encodeURIComponent(w.audio_key)}`:null}});
   }
   if(request.method==="POST"&&url.pathname==="/api/response"){
    const body=await request.json(),id=String(body.id||""),response=String(body.response||""),feedback=String(body.feedback||"").slice(0,1000);
    if(!/^[A-Za-z0-9_-]{12,80}$/.test(id)||!["YES","NO"].includes(response))return json({ok:false,error:"Invalid request"},400);
    const w=await env.DB.prepare("SELECT expires_at FROM lw_wishes WHERE id=?").bind(id).first();
    if(!w||Date.parse(w.expires_at)<=Date.now())return json({ok:false,error:"expired"},410);
    await env.DB.prepare("UPDATE lw_wishes SET response=?,feedback=? WHERE id=?").bind(response,feedback,id).run();
    return json({ok:true});
   }
   if(request.method==="GET"&&url.pathname.startsWith("/asset/")){
    const key=decodeURIComponent(url.pathname.slice(7));
    if(!key||key.includes("..")||!env.LOVE_WISH_ASSETS)return new Response("Not found",{status:404});
    const obj=await env.LOVE_WISH_ASSETS.get(key);
    if(!obj)return new Response("Not found",{status:404});
    return new Response(obj.body,{headers:{...JSON_HEADERS,"content-type":obj.httpMetadata?.contentType||"application/octet-stream","cache-control":"public, max-age=300"}});
   }
   return json({ok:false,error:"Not found"},404);
  }catch(e){console.error("request error",e);return json({ok:false,error:"Server error"},500);}
 }
};

function json(data,status=200){return new Response(JSON.stringify(data),{status,headers:JSON_HEADERS});}

async function ensureSchema(env){
 if(!env.DB)throw new Error("D1 binding DB missing");
 await env.DB.batch([
  env.DB.prepare("CREATE TABLE IF NOT EXISTS users(telegram_id TEXT PRIMARY KEY,username TEXT,first_name TEXT,credits INTEGER NOT NULL DEFAULT 10,is_banned INTEGER NOT NULL DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP,last_seen TEXT DEFAULT CURRENT_TIMESTAMP)"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS referrals(referred_id TEXT PRIMARY KEY,referrer_id TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP)"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS processed_updates(update_id TEXT PRIMARY KEY,created_at TEXT DEFAULT CURRENT_TIMESTAMP)"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS lw_subscriptions(telegram_id TEXT PRIMARY KEY,expires_at TEXT NOT NULL,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS lw_credit_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,telegram_id TEXT NOT NULL,amount INTEGER NOT NULL,reason TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP)"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS lw_sessions(telegram_id TEXT PRIMARY KEY,step TEXT NOT NULL,data TEXT NOT NULL,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS lw_wishes(id TEXT PRIMARY KEY,telegram_id TEXT NOT NULL,type TEXT NOT NULL,sender TEXT,receiver TEXT,message TEXT,note TEXT,wa TEXT,photo_key TEXT,audio_key TEXT,created_at TEXT NOT NULL,expires_at TEXT NOT NULL,response TEXT,feedback TEXT)"),
  env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_lw_wishes_user ON lw_wishes(telegram_id,created_at)"),
  env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_lw_wishes_expiry ON lw_wishes(expires_at)")
 ]);
}

async function tg(env,method,payload){
 if(!env.BOT_TOKEN)throw new Error("BOT_TOKEN secret missing");
 const r=await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
 const d=await r.json();
 if(!r.ok||!d.ok)throw new Error(d.description||"Telegram API error");
 return d;
}
async function msg(env,id,text,extra={}){return tg(env,"sendMessage",{chat_id:id,text,parse_mode:"HTML",...extra});}
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function member(env,id){
 try{
  const r=await tg(env,"getChatMember",{chat_id:REQUIRED_CHANNEL,user_id:Number(id)});
  return ["creator","administrator","member"].includes(r.result.status)||(r.result.status==="restricted"&&r.result.is_member===true);
 }catch{return false;}
}
function keyboard(){return {keyboard:[[{text:"❤️ LOVE WISH তৈরি"},{text:"🎂 BIRTHDAY WISH তৈরি"}],[{text:"💎 আমার ক্রেডিট"},{text:"💎 Premium"}],[{text:"👥 রেফার"},{text:"📋 আমার Wish"}],[{text:"🆘 সাপোর্ট"}]],resize_keyboard:true};}
async function premium(env,id){
 const s=await env.DB.prepare("SELECT expires_at FROM lw_subscriptions WHERE telegram_id=?").bind(id).first();
 return !!s&&Date.parse(s.expires_at)>Date.now();
}
async function saveSession(env,id,step,data){
 await env.DB.prepare("INSERT INTO lw_sessions(telegram_id,step,data) VALUES(?,?,?) ON CONFLICT(telegram_id) DO UPDATE SET step=excluded.step,data=excluded.data,updated_at=CURRENT_TIMESTAMP").bind(id,step,JSON.stringify(data)).run();
}
async function getSession(env,id){
 const s=await env.DB.prepare("SELECT step,data FROM lw_sessions WHERE telegram_id=?").bind(id).first();
 if(!s)return null;
 try{return {step:s.step,data:JSON.parse(s.data)};}catch{return null;}
}
async function clearSession(env,id){await env.DB.prepare("DELETE FROM lw_sessions WHERE telegram_id=?").bind(id).run();}

async function downloadTelegramAsset(env,fileId,userId,kind){
 if(!env.LOVE_WISH_ASSETS)throw new Error("R2 binding LOVE_WISH_ASSETS missing");
 const f=await tg(env,"getFile",{file_id:fileId}),path=f.result.file_path;
 if(!path||f.result.file_size>15*1024*1024)throw new Error("File too large (max 15MB)");
 const r=await fetch(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${path}`);
 if(!r.ok)throw new Error("Could not download Telegram file");
 const type=r.headers.get("content-type")||(kind==="photo"?"image/jpeg":"audio/mpeg");
 if(kind==="photo"&&!type.startsWith("image/"))throw new Error("Invalid image");
 if(kind==="audio"&&!(/audio\/|application\/octet-stream/.test(type)))throw new Error("Invalid audio");
 const key=`${kind}/${userId}/${crypto.randomUUID()}.${kind==="photo"?"jpg":"mp3"}`;
 await env.LOVE_WISH_ASSETS.put(key,await r.arrayBuffer(),{httpMetadata:{contentType:type}});
 return key;
}

async function startWish(env,chatId,userId,type){
 const pro=await premium(env,userId);
 const u=await env.DB.prepare("SELECT credits FROM users WHERE telegram_id=?").bind(userId).first();
 if(!pro&&(u?.credits||0)<WISH_COST){await msg(env,chatId,"❌ পর্যাপ্ত Credit নেই। Referral করো অথবা Premium নাও।");return;}
 await saveSession(env,userId,"sender",{type});
 await msg(env,chatId,`✨ ${type==="love"?"❤️ Love Wish":"🎂 Birthday Wish"} তৈরি শুরু করি।\n\nপ্রথমে Sender Name পাঠাও।`);
}

async function finishWish(env,chatId,userId,data){
 const pro=await premium(env,userId);
 if(!pro){
  const debit=await env.DB.prepare("UPDATE users SET credits=credits-? WHERE telegram_id=? AND credits>=?").bind(WISH_COST,userId,WISH_COST).run();
  if(!debit.meta.changes){await clearSession(env,userId);await msg(env,chatId,"❌ Credit যথেষ্ট নেই।");return;}
  await env.DB.prepare("INSERT INTO lw_credit_logs(telegram_id,amount,reason) VALUES(?,?,?)").bind(userId,-WISH_COST,`${data.type} wish`).run();
 }
 const id=crypto.randomUUID().replace(/-/g,""),now=Date.now(),expires=new Date(now+WISH_TTL_MS).toISOString();
 await env.DB.prepare("INSERT INTO lw_wishes(id,telegram_id,type,sender,receiver,message,note,wa,photo_key,audio_key,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
 .bind(id,userId,data.type,data.sender,data.receiver,data.message,data.note,data.wa||"",data.photo_key||null,data.audio_key||null,new Date(now).toISOString(),expires).run();
 await clearSession(env,userId);
 const page=data.type==="love"?(env.LOVE_PAGE_URL||"https://tehhjf.github.io/love-wish-bot/wish.html"):(env.BIRTHDAY_PAGE_URL||"https://tehhjf.github.io/love-wish-bot/wish.html");
 const link=`${page}?id=${id}&type=${data.type}`;
 await msg(env,chatId,`🎉 <b>তোমার ${data.type==="love"?"Love":"Birthday"} Wish তৈরি হয়েছে!</b>\n\n${link}\n\n⏳ লিংকটি তৈরির পর ১৫ মিনিট কাজ করবে।`,{reply_markup:{inline_keyboard:[[{text:"🔗 Wish Link খুলুন",url:link}]]}});
}

async function handleUpdate(update,env){
 if(update.update_id!==undefined){
  const x=await env.DB.prepare("INSERT OR IGNORE INTO processed_updates(update_id) VALUES(?)").bind(String(update.update_id)).run();
  if(!x.meta.changes)return;
 }
 if(update.callback_query){
  const c=update.callback_query,uid=String(c.from.id);
  if(c.data==="verify"){
   const ok=await member(env,uid);
   await tg(env,"answerCallbackQuery",{callback_query_id:c.id,text:ok?"✅ Verification successful!":"❌ আগে Channel Join করো।",show_alert:!ok});
   if(ok)await msg(env,c.message.chat.id,"✅ Channel Verify হয়েছে। এখন /start দাও।",{reply_markup:keyboard()});
   return;
  }
  await tg(env,"answerCallbackQuery",{callback_query_id:c.id});
  return;
 }
 const m=update.message;
 if(!m?.chat?.id||!m.from)return;
 const chat=String(m.chat.id),uid=String(m.from.id),name=m.from.first_name||"বন্ধু",username=m.from.username||"";
 await env.DB.prepare("INSERT INTO users(telegram_id,username,first_name) VALUES(?,?,?) ON CONFLICT(telegram_id) DO UPDATE SET username=excluded.username,first_name=excluded.first_name,last_seen=CURRENT_TIMESTAMP").bind(uid,username,name).run();
 const user=await env.DB.prepare("SELECT credits,is_banned FROM users WHERE telegram_id=?").bind(uid).first();
 if(user?.is_banned){await msg(env,chat,"⛔ তোমার অ্যাক্সেস বন্ধ।");return;}
 const text=(m.text||m.caption||"").trim();
 if(text.startsWith("/start")){
  if(!(await member(env,uid))){
   await msg(env,chat,"🔒 আগে আমাদের Channel Join করো, তারপর Verify করো।",{reply_markup:{inline_keyboard:[[{text:"📢 JOIN CHANNEL",url:REQUIRED_CHANNEL_LINK}],[{text:"✅ VERIFY JOIN",callback_data:"verify"}]]}});
   return;
  }
  const ref=text.split(/\s+/)[1]?.replace(/^ref_/,"");
  if(ref&&ref!==uid){
   const r=await env.DB.prepare("INSERT OR IGNORE INTO referrals(referred_id,referrer_id) VALUES(?,?)").bind(uid,ref).run();
   if(r.meta.changes){
    await env.DB.batch([
     env.DB.prepare("UPDATE users SET credits=credits+? WHERE telegram_id=?").bind(REFERRAL_REWARD,ref),
     env.DB.prepare("INSERT INTO lw_credit_logs(telegram_id,amount,reason) VALUES(?,?,?)").bind(ref,REFERRAL_REWARD,"Referral reward")
    ]);
    await msg(env,ref,`🎉 সফল Referral! তোমার ${REFERRAL_REWARD} Credit যোগ হয়েছে।`).catch(()=>{});
   }
  }
  await msg(env,chat,`স্বাগতম ${esc(name)}! 💖\nতোমার Credit: ${user.credits}\nFree Wish প্রতি ${WISH_COST} Credit। Premium-এ Unlimited Wish।`,{reply_markup:keyboard()});
  return;
 }
 if(!(await member(env,uid))){
  await msg(env,chat,"🔒 আগে Channel Join করো।",{reply_markup:{inline_keyboard:[[{text:"📢 JOIN CHANNEL",url:REQUIRED_CHANNEL_LINK}],[{text:"✅ VERIFY JOIN",callback_data:"verify"}]]}});
  return;
 }
 if(uid===String(env.ADMIN_ID)&&text.startsWith("/"))if(await adminCommand(text,chat,env))return;
 if(text==="/cancel"){await clearSession(env,uid);await msg(env,chat,"প্রক্রিয়া বাতিল হয়েছে।",{reply_markup:keyboard()});return;}
 if(text==="❤️ LOVE WISH তৈরি"||text==="🎂 BIRTHDAY WISH তৈরি"){await startWish(env,chat,uid,text.startsWith("❤️")?"love":"birthday");return;}
 if(text==="💎 আমার ক্রেডিট"){await msg(env,chat,`💎 তোমার Credit: ${user.credits}\nPremium: ${(await premium(env,uid))?"Active":"Inactive"}`);return;}
 if(text==="💎 Premium"){
  await msg(env,chat,"💎 Premium Packages\n\n৭ দিন — ৳৭০\n৩০ দিন — ৳১২০\n৬০ দিন — ৳২০০\n৯০ দিন — ৳২৯০\n৩৬৫ দিন — ৳৬০০\n\nPremium নিলে Love ও Birthday—দুই ধরনের Wish-ই Unlimited। পেমেন্ট যাচাইয়ের জন্য Admin-এ যোগাযোগ করো।",{reply_markup:{inline_keyboard:[[{text:"🆘 Admin Support",url:`https://t.me/${(env.ADMIN_USERNAME||"").replace(/^@/,"")}`}]]}});
  return;
 }
 if(text==="👥 রেফার"){
  const me=await tg(env,"getMe",{}),count=await env.DB.prepare("SELECT COUNT(*) n FROM referrals WHERE referrer_id=?").bind(uid).first();
  await msg(env,chat,`👥 তোমার Referral Link:\nhttps://t.me/${me.result.username}?start=ref_${uid}\n\nসফল নতুন User-এ +২ Credit।\nমোট Referral: ${count.n}`);
  return;
 }
 if(text==="📋 আমার Wish"){
  const rows=await env.DB.prepare("SELECT id,type,receiver,expires_at,response FROM lw_wishes WHERE telegram_id=? ORDER BY created_at DESC LIMIT 10").bind(uid).all();
  if(!rows.results.length){await msg(env,chat,"এখনো কোনো Wish তৈরি করোনি।");return;}
  await msg(env,chat,rows.results.map(w=>`${w.type==="love"?"❤️":"🎂"} ${esc(w.receiver)} — ${Date.parse(w.expires_at)>Date.now()?"Active":"Expired"} — ${w.response||"No response"}`).join("\n"));
  return;
 }
 if(text==="🆘 সাপোর্ট"){await msg(env,chat,`সাপোর্ট: ${esc(env.ADMIN_USERNAME?"@"+env.ADMIN_USERNAME.replace(/^@/,""):"Admin")}`);return;}
 const s=await getSession(env,uid);
 if(!s){await msg(env,chat,"মেনু থেকে একটি অপশন বেছে নাও।",{reply_markup:keyboard()});return;}
 const d=s.data;
 if(s.step==="sender"){d.sender=text.slice(0,80);await saveSession(env,uid,"receiver",d);await msg(env,chat,"যার জন্য Wish তৈরি করবে তার নাম পাঠাও।");return;}
 if(s.step==="receiver"){d.receiver=text.slice(0,80);await saveSession(env,uid,"message",d);await msg(env,chat,"তোমার চিঠি বা Birthday Message পাঠাও।");return;}
 if(s.step==="message"){d.message=text.slice(0,3000);await saveSession(env,uid,"note",d);await msg(env,chat,d.type==="love"?"Proposal Note পাঠাও (না থাকলে skip লিখো)।":"Birthday Special Note পাঠাও (না থাকলে skip লিখো)।");return;}
 if(s.step==="note"){d.note=text.toLowerCase()==="skip"?"":text.slice(0,1500);await saveSession(env,uid,"wa",d);await msg(env,chat,"WhatsApp Number পাঠাও (না থাকলে skip লিখো)।");return;}
 if(s.step==="wa"){d.wa=text.toLowerCase()==="skip"?"":text.slice(0,30);await saveSession(env,uid,"photo",d);await msg(env,chat,"Profile Photo পাঠাও, অথবা skip লিখো।");return;}
 if(s.step==="photo"){
  if(m.photo?.length){
   try{d.photo_key=await downloadTelegramAsset(env,m.photo[m.photo.length-1].file_id,uid,"photo");}
   catch(e){await msg(env,chat,`ছবি আপলোড হয়নি: ${esc(e.message)}। আবার পাঠাও বা skip লিখো।`);return;}
  }else if(text.toLowerCase()!=="skip"){await msg(env,chat,"ছবি পাঠাও অথবা skip লিখো।");return;}
  await saveSession(env,uid,"audio",d);await msg(env,chat,"নিজের গান/অডিও পাঠাও, অথবা skip লিখো।");return;
 }
 if(s.step==="audio"){
  if(m.audio||m.document){
   const fileId=m.audio?.file_id||m.document?.file_id;
   try{d.audio_key=await downloadTelegramAsset(env,fileId,uid,"audio");}
   catch(e){await msg(env,chat,`অডিও আপলোড হয়নি: ${esc(e.message)}। আবার পাঠাও বা skip লিখো।`);return;}
  }else if(text.toLowerCase()!=="skip"){await msg(env,chat,"Audio পাঠাও অথবা skip লিখো।");return;}
  await finishWish(env,chat,uid,d);return;
 }
}

async function adminMenu(env,chat){
 await msg(env,chat,"👑 ADMIN PANEL\n\n/stats — Statistics\n/user ID — User Details\n/addcredits ID AMOUNT\n/ban ID\n/unban ID\n/sub ID DAYS\n/subcheck ID\n/broadcast MESSAGE\n\nPremium Days: 7,30,60,90,365");
}
async function adminCommand(text,chat,env){
 const p=text.trim().split(/\s+/),cmd=p[0].split("@")[0];
 if(cmd==="/admin"){await adminMenu(env,chat);return true;}
 if(cmd==="/stats"){
  const u=await env.DB.prepare("SELECT COUNT(*) n FROM users").first();
  const b=await env.DB.prepare("SELECT COUNT(*) n FROM users WHERE is_banned=1").first();
  const w=await env.DB.prepare("SELECT COUNT(*) n FROM lw_wishes").first();
  const l=await env.DB.prepare("SELECT COUNT(*) n FROM lw_wishes WHERE type='love'").first();
  const bd=await env.DB.prepare("SELECT COUNT(*) n FROM lw_wishes WHERE type='birthday'").first();
  const r=await env.DB.prepare("SELECT COUNT(*) n FROM referrals").first();
  const pr=await env.DB.prepare("SELECT COUNT(*) n FROM lw_subscriptions WHERE expires_at>?").bind(new Date().toISOString()).first();
  await msg(env,chat,`📊 BOT STATS\nUsers: ${u.n}\nBanned: ${b.n}\nAll Wish: ${w.n}\nLove: ${l.n}\nBirthday: ${bd.n}\nReferral: ${r.n}\nActive Premium: ${pr.n}`);
  return true;
 }
 if(cmd==="/user"){
  const x=await env.DB.prepare("SELECT * FROM users WHERE telegram_id=?").bind(p[1]||"").first();
  await msg(env,chat,x?`ID: ${x.telegram_id}\nName: ${esc(x.first_name)}\nUsername: @${esc(x.username)}\nCredit: ${x.credits}\nBanned: ${x.is_banned}`:"User not found");
  return true;
 }
 if(cmd==="/addcredits"){
  const n=Number(p[2]);
  if(!/^\d+$/.test(p[1]||"")||!Number.isInteger(n)||n<1||n>100000){await msg(env,chat,"ব্যবহার: /addcredits USER_ID AMOUNT");return true;}
  const r=await env.DB.prepare("UPDATE users SET credits=credits+? WHERE telegram_id=?").bind(n,p[1]).run();
  if(r.meta.changes)await env.DB.prepare("INSERT INTO lw_credit_logs(telegram_id,amount,reason) VALUES(?,?,?)").bind(p[1],n,"Admin grant").run();
  await msg(env,chat,r.meta.changes?"Credit যোগ হয়েছে।":"User পাওয়া যায়নি।");
  return true;
 }
 if(cmd==="/ban"||cmd==="/unban"){
  const r=await env.DB.prepare("UPDATE users SET is_banned=? WHERE telegram_id=?").bind(cmd==="/ban"?1:0,p[1]||"").run();
  await msg(env,chat,r.meta.changes?"আপডেট হয়েছে।":"User পাওয়া যায়নি।");
  return true;
 }
 if(cmd==="/sub"){
  const days=Number(p[2]);
  if(!/^\d+$/.test(p[1]||"")||!Object.keys(PREMIUM_PACKAGES).includes(String(days))){await msg(env,chat,"ব্যবহার: /sub USER_ID DAYS (7,30,60,90,365)");return true;}
  const old=await env.DB.prepare("SELECT expires_at FROM lw_subscriptions WHERE telegram_id=?").bind(p[1]).first();
  const base=Math.max(Date.now(),old?Date.parse(old.expires_at):0),expiry=new Date(base+days*86400000).toISOString();
  await env.DB.prepare("INSERT INTO lw_subscriptions(telegram_id,expires_at) VALUES(?,?) ON CONFLICT(telegram_id) DO UPDATE SET expires_at=excluded.expires_at,updated_at=CURRENT_TIMESTAMP").bind(p[1],expiry).run();
  await msg(env,chat,`Premium চালু/বাড়ানো হয়েছে। মেয়াদ: ${expiry}`);
  return true;
 }
 if(cmd==="/subcheck"){
  const s=await env.DB.prepare("SELECT expires_at FROM lw_subscriptions WHERE telegram_id=?").bind(p[1]||"").first();
  await msg(env,chat,s&&Date.parse(s.expires_at)>Date.now()?`Premium Active: ${s.expires_at}`:"Premium নেই/মেয়াদ শেষ");
  return true;
 }
 if(cmd==="/broadcast"){
  const body=text.slice("/broadcast".length).trim();
  if(!body){await msg(env,chat,"ব্যবহার: /broadcast তোমার মেসেজ");return true;}
  const ids=await env.DB.prepare("SELECT telegram_id FROM users WHERE is_banned=0").all();
  let ok=0,fail=0;
  for(let i=0;i<ids.results.length;i+=20){
   const batch=ids.results.slice(i,i+20);
   const results=await Promise.allSettled(batch.map(x=>msg(env,x.telegram_id,body)));
   ok+=results.filter(x=>x.status==="fulfilled").length;
   fail+=results.length-results.filter(x=>x.status==="fulfilled").length;
  }
  await msg(env,chat,`Broadcast শেষ। সফল: ${ok}, ব্যর্থ: ${fail}`);
  return true;
 }
 return false;
}
