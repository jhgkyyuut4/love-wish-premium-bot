const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("LOVE WISH PREMIUM BOT backend is running.", {
        headers: { "content-type": "text/plain; charset=utf-8" }
      });
    }

    // Set the Telegram webhook once after deployment:
    // https://YOUR-WORKER.workers.dev/set-webhook?key=YOUR_SETUP_KEY
    if (request.method === "GET" && url.pathname === "/set-webhook") {
      if (!env.SETUP_KEY || url.searchParams.get("key") !== env.SETUP_KEY) {
        return json({ ok: false, error: "Unauthorized" }, 401);
      }
      const webhookUrl = `${url.origin}/telegram-webhook`;
      const result = await telegram(env, "setWebhook", {
        url: webhookUrl,
        secret_token: env.WEBHOOK_SECRET,
        allowed_updates: ["message", "callback_query"]
      });
      return json(result);
    }

    if (request.method === "POST" && url.pathname === "/telegram-webhook") {
      const suppliedSecret = request.headers.get("x-telegram-bot-api-secret-token");
      if (env.WEBHOOK_SECRET && suppliedSecret !== env.WEBHOOK_SECRET) {
        return new Response("Forbidden", { status: 403 });
      }

      let update;
      try { update = await request.json(); }
      catch { return new Response("Bad Request", { status: 400 }); }

      // Respond to Telegram immediately; process the update in the Worker.
      ctx.waitUntil(handleUpdate(update, env));
      return new Response("OK");
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, service: "love-wish-premium-bot" });
    }

    return json({ ok: false, error: "Not found" }, 404);
  }
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

async function telegram(env, method, payload) {
  if (!env.BOT_TOKEN) throw new Error("BOT_TOKEN secret is missing");
  const response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  const data = await response.json();
  if (!data.ok) throw new Error(`Telegram API error: ${data.description || "unknown"}`);
  return data;
}

async function sendMessage(env, chatId, text, extra = {}) {
  return telegram(env, "sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    ...extra
  });
}

async function handleUpdate(update, env) {
  if (!env.DB) throw new Error("D1 binding DB is missing");

  // Ignore duplicate Telegram deliveries. The unique key makes processing idempotent.
  if (update.update_id !== undefined) {
    const inserted = await env.DB.prepare(
      "INSERT OR IGNORE INTO processed_updates(update_id) VALUES (?)"
    ).bind(String(update.update_id)).run();
    if (!inserted.meta.changes) return;
  }

  if (update.callback_query) {
    const cb = update.callback_query;
    await telegram(env, "answerCallbackQuery", { callback_query_id: cb.id });
    if (cb.message?.chat?.id) {
      await sendMessage(env, cb.message.chat.id,
        "এই বাটনটি এখনো সেটআপ করা হচ্ছে। মেনু থেকে কমান্ড ব্যবহার করো।");
    }
    return;
  }

  const message = update.message;
  if (!message?.chat?.id || !message.from) return;

  const chatId = String(message.chat.id);
  const userId = String(message.from.id);
  const username = message.from.username || "";
  const firstName = message.from.first_name || "বন্ধু";
  const text = (message.text || "").trim();

  await env.DB.prepare(`
    INSERT INTO users(telegram_id, username, first_name)
    VALUES (?, ?, ?)
    ON CONFLICT(telegram_id) DO UPDATE SET
      username=excluded.username,
      first_name=excluded.first_name,
      last_seen=CURRENT_TIMESTAMP
  `).bind(userId, username, firstName).run();

  const user = await env.DB.prepare(
    "SELECT credits, is_banned FROM users WHERE telegram_id=?"
  ).bind(userId).first();

  if (user?.is_banned) {
    await sendMessage(env, chatId, "দুঃখিত, তোমার বট ব্যবহারের অ্যাক্সেস বন্ধ করা হয়েছে।");
    return;
  }

  if (text.startsWith("/start")) {
    const parts = text.split(/\s+/);
    const referrerId = (parts[1] || "").replace(/^ref_/, "");
    if (referrerId && referrerId !== userId) {
      await applyReferral(env, userId, referrerId);
    }
    const fresh = await env.DB.prepare(
      "SELECT credits FROM users WHERE telegram_id=?"
    ).bind(userId).first();

    const keyboard = {
      keyboard: [
        [{ text: "❤️ LOVE WISH তৈরি" }, { text: "🎂 BIRTHDAY WISH তৈরি" }],
        [{ text: "💎 আমার ক্রেডিট" }, { text: "👥 রেফার" }],
        [{ text: "💳 ক্রেডিট কিনুন" }, { text: "🆘 সাপোর্ট" }]
      ],
      resize_keyboard: true
    };
    await sendMessage(env, chatId,
      `আসসালামু আলাইকুম, ${escapeHtml(firstName)}! 💖\n\nLOVE WISH PREMIUM BOT-এ স্বাগতম।\nতোমার ব্যালেন্স: <b>${fresh?.credits ?? 10} ক্রেডিট</b>\n\nএকটি Wish তৈরি করতে ২ ক্রেডিট লাগবে।`,
      { reply_markup: keyboard }
    );
    return;
  }

  if (text === "/credits" || text === "💎 আমার ক্রেডিট") {
    await sendMessage(env, chatId, `💎 তোমার বর্তমান ব্যালেন্স: <b>${user.credits} ক্রেডিট</b>`);
    return;
  }

  if (text === "/refer" || text === "👥 রেফার") {
    const me = await telegram(env, "getMe", {});
    const botUsername = me.result.username;
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS total FROM referrals WHERE referrer_id=?"
    ).bind(userId).first();
    const link = `https://t.me/${botUsername}?start=ref_${userId}`;
    await sendMessage(env, chatId,
      `👥 তোমার রেফারেল লিংক:\n${link}\n\nপ্রতি নতুন সফল রেফারেলে ২ ক্রেডিট পাবে।\nমোট রেফারেল: <b>${count?.total ?? 0}</b>`);
    return;
  }

  if (text === "❤️ LOVE WISH তৈরি" || text === "🎂 BIRTHDAY WISH তৈরি") {
    if ((user.credits || 0) < 2) {
      await sendMessage(env, chatId, "তোমার পর্যাপ্ত ক্রেডিট নেই। 💎 ক্রেডিট কিনুন অপশনে যোগাযোগ করো।");
      return;
    }
    await sendMessage(env, chatId,
      "এই Wish তৈরির ওয়েব অ্যাপটি এখনো Telegram-এর সঙ্গে যুক্ত করা হচ্ছে।\n\nঅ্যাপ যুক্ত হলে এখান থেকেই নিরাপদে ২ ক্রেডিট কেটে Wish তৈরি করতে পারবে।");
    return;
  }

  if (text === "💳 ক্রেডিট কিনুন" || text === "/buy") {
    const admin = env.ADMIN_USERNAME ? `@${env.ADMIN_USERNAME.replace(/^@/, "")}` : "অ্যাডমিন";
    await sendMessage(env, chatId,
      `💳 ক্রেডিট কিনতে অ্যাডমিনের সঙ্গে যোগাযোগ করো: ${escapeHtml(admin)}\n\nপেমেন্ট করার আগে প্যাকেজ ও ক্রেডিট নিশ্চিত করে নিও।`);
    return;
  }

  if (text === "🆘 সাপোর্ট" || text === "/support") {
    const admin = env.ADMIN_USERNAME ? `@${env.ADMIN_USERNAME.replace(/^@/, "")}` : "অ্যাডমিন";
    await sendMessage(env, chatId, `🆘 সাহায্যের জন্য যোগাযোগ: ${escapeHtml(admin)}`);
    return;
  }

  if (String(userId) === String(env.ADMIN_ID)) {
    await handleAdminCommand(text, chatId, env);
    if (text.startsWith("/")) return;
  }

  await sendMessage(env, chatId,
    "কমান্ড বুঝতে পারিনি। /start লিখে মেনু দেখো।");
}

async function applyReferral(env, referredId, referrerId) {
  const referrer = await env.DB.prepare(
    "SELECT telegram_id FROM users WHERE telegram_id=?"
  ).bind(referrerId).first();
  if (!referrer) return;

  // Unique referred_id ensures a user can reward a referrer only once.
  const result = await env.DB.prepare(
    "INSERT OR IGNORE INTO referrals(referred_id, referrer_id) VALUES (?, ?)"
  ).bind(referredId, referrerId).run();

  if (result.meta.changes) {
    await env.DB.prepare(
      "UPDATE users SET credits=credits+2 WHERE telegram_id=?"
    ).bind(referrerId).run();
  }
}

async function handleAdminCommand(text, chatId, env) {
  const parts = text.split(/\s+/);
  const command = parts[0];

  if (command === "/stats") {
    const users = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first();
    const banned = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE is_banned=1").first();
    const wishes = await env.DB.prepare("SELECT COUNT(*) AS n FROM wishes").first();
    await sendMessage(env, chatId,
      `📊 <b>BOT STATS</b>\nমোট ইউজার: ${users?.n ?? 0}\nব্যান: ${banned?.n ?? 0}\nরেকর্ড করা Wish: ${wishes?.n ?? 0}`);
    return;
  }

  if (command === "/addcredits" && parts.length >= 3) {
    const target = parts[1].replace(/^@/, "");
    const amount = Number(parts[2]);
    if (!/^\d+$/.test(target) || !Number.isInteger(amount) || amount < 1 || amount > 100000) {
      await sendMessage(env, chatId, "ব্যবহার: /addcredits USER_ID AMOUNT");
      return;
    }
    const result = await env.DB.prepare(
      "UPDATE users SET credits=credits+? WHERE telegram_id=?"
    ).bind(amount, target).run();
    await sendMessage(env, chatId, result.meta.changes
      ? `✅ ${target}-কে ${amount} ক্রেডিট দেওয়া হয়েছে।`
      : "ইউজার পাওয়া যায়নি। সে আগে /start দিক।");
    return;
  }

  if ((command === "/ban" || command === "/unban") && parts[1]) {
    const target = parts[1].replace(/^@/, "");
    const banned = command === "/ban" ? 1 : 0;
    const result = await env.DB.prepare(
      "UPDATE users SET is_banned=? WHERE telegram_id=?"
    ).bind(banned, target).run();
    await sendMessage(env, chatId, result.meta.changes
      ? (banned ? "⛔ ইউজার ব্যান করা হয়েছে।" : "✅ ইউজার আনব্যান করা হয়েছে।")
      : "ইউজার পাওয়া যায়নি।");
    return;
  }

  if (command === "/user" && parts[1]) {
    const target = parts[1].replace(/^@/, "");
    const targetUser = await env.DB.prepare(
      "SELECT telegram_id, username, first_name, credits, is_banned, created_at FROM users WHERE telegram_id=?"
    ).bind(target).first();
    if (!targetUser) {
      await sendMessage(env, chatId, "ইউজার পাওয়া যায়নি।");
    } else {
      await sendMessage(env, chatId,
        `👤 ID: ${targetUser.telegram_id}\nUsername: @${escapeHtml(targetUser.username || "নেই")}\nনাম: ${escapeHtml(targetUser.first_name || "")}\nক্রেডিট: ${targetUser.credits}\nব্যান: ${targetUser.is_banned ? "হ্যাঁ" : "না"}\nযোগদান: ${targetUser.created_at}`);
    }
    return;
  }

  if (command === "/admin") {
    await sendMessage(env, chatId,
      "অ্যাডমিন কমান্ড:\n/stats\n/user USER_ID\n/addcredits USER_ID AMOUNT\n/ban USER_ID\n/unban USER_ID");
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[ch]));
}
