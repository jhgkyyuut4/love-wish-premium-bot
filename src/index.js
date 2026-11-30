
const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8"
};

const WISH_COST = 2;
const FREE_CREDITS = 10;
const REFERRAL_REWARD = 2;

// FORCE SUBSCRIBE CHANNEL
const REQUIRED_CHANNEL = "@rangpurcyberemon";
const REQUIRED_CHANNEL_LINK = "https://t.me/rangpurcyberemon";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("LOVE WISH PREMIUM BOT backend is running.", {
        headers: { "content-type": "text/plain; charset=utf-8" }
      });
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return json({
        ok: true,
        service: "LOVE WISH PREMIUM BOT",
        database: Boolean(env.DB),
        botToken: Boolean(env.BOT_TOKEN),
        webhookSecret: Boolean(env.WEBHOOK_SECRET),
        requiredChannel: REQUIRED_CHANNEL
      });
    }

    if (request.method === "GET" && url.pathname === "/set-webhook") {
      if (!env.SETUP_KEY ||
          url.searchParams.get("key") !== env.SETUP_KEY) {
        return json({ ok: false, error: "Unauthorized" }, 401);
      }

      if (!env.BOT_TOKEN || !env.WEBHOOK_SECRET) {
        return json({
          ok: false,
          error: "BOT_TOKEN or WEBHOOK_SECRET is missing"
        }, 500);
      }

      if (!/^[A-Za-z0-9_-]{1,256}$/.test(env.WEBHOOK_SECRET)) {
        return json({
          ok: false,
          error: "WEBHOOK_SECRET must use letters, numbers, _ or -"
        }, 400);
      }

      try {
        const result = await telegram(env, "setWebhook", {
          url: `${url.origin}/telegram-webhook`,
          secret_token: env.WEBHOOK_SECRET,
          allowed_updates: ["message", "callback_query"]
        });

        return json({
          ok: true,
          message: "Telegram webhook configured",
          webhook_url: `${url.origin}/telegram-webhook`,
          telegram_result: result.result
        });
      } catch (error) {
        console.error("Webhook setup error:", error);
        return json({ ok: false, error: error.message }, 502);
      }
    }

    if (request.method === "POST" &&
        url.pathname === "/telegram-webhook") {
      const suppliedSecret =
        request.headers.get("x-telegram-bot-api-secret-token");

      if (!env.WEBHOOK_SECRET ||
          suppliedSecret !== env.WEBHOOK_SECRET) {
        return new Response("Forbidden", { status: 403 });
      }

      let update;
      try {
        update = await request.json();
      } catch {
        return new Response("Bad Request", { status: 400 });
      }

      ctx.waitUntil(
        handleUpdate(update, env).catch(error => {
          console.error("Update processing error:", error);
        })
      );

      return new Response("OK");
    }

    return json({ ok: false, error: "Not found" }, 404);
  }
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: JSON_HEADERS
  });
}

async function telegram(env, method, payload) {
  if (!env.BOT_TOKEN) {
    throw new Error("BOT_TOKEN secret is missing");
  }

  const response = await fetch(
    `https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    }
  );

  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(`Telegram returned HTTP ${response.status}`);
  }

  if (!response.ok || !data.ok) {
    throw new Error(data.description || `Telegram API error ${response.status}`);
  }

  return data;
}

async function sendMessage(env, chatId, message, extra = {}) {
  return telegram(env, "sendMessage", {
    chat_id: chatId,
    text: message,
    parse_mode: "HTML",
    ...extra
  });
}

async function ensureExtraTables(env) {
  await env.DB.batch([
    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS lw_subscriptions (
        telegram_id TEXT PRIMARY KEY,
        expires_at TEXT NOT NULL,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `),
    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS lw_credit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        telegram_id TEXT NOT NULL,
        amount INTEGER NOT NULL,
        reason TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `)
  ]);
}

async function isChannelMember(env, userId) {
  try {
    const result = await telegram(env, "getChatMember", {
      chat_id: REQUIRED_CHANNEL,
      user_id: Number(userId)
    });

    const member = result.result;

    return (
      ["creator", "administrator", "member"].includes(member.status) ||
      (member.status === "restricted" && member.is_member === true)
    );
  } catch (error) {
    console.error("Channel membership check failed:", error);
    return false;
  }
}

async function sendJoinPrompt(env, chatId) {
  await sendMessage(
    env,
    chatId,
    `🔒 <b>বট ব্যবহার করতে আগে আমাদের Telegram Channel-এ Join করো।</b>\n\n১. JOIN CHANNEL বাটনে চাপ দিয়ে চ্যানেলে Join করো।\n২. ফিরে এসে VERIFY JOIN বাটনে চাপ দাও।\n\nচ্যানেলে Join না করলে বটের ফিচার ব্যবহার করা যাবে না।`,
    {
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: "📢 JOIN CHANNEL",
              url: REQUIRED_CHANNEL_LINK
            }
          ],
          [
            {
              text: "✅ VERIFY JOIN",
              callback_data: "verify_join"
            }
          ]
        ]
      }
    }
  );
}

function mainKeyboard() {
  return {
    keyboard: [
      [
        { text: "❤️ LOVE WISH তৈরি" },
        { text: "🎂 BIRTHDAY WISH তৈরি" }
      ],
      [
        { text: "💎 আমার ক্রেডিট" },
        { text: "👥 রেফার" }
      ],
      [
        { text: "💳 ক্রেডিট কিনুন" },
        { text: "🆘 সাপোর্ট" }
      ]
    ],
    resize_keyboard: true
  };
}

async function sendWelcome(env, chatId, firstName, credits) {
  await sendMessage(
    env,
    chatId,
    `আসসালামু আলাইকুম, ${escapeHtml(firstName)}! 💖\n\nLOVE WISH PREMIUM BOT-এ স্বাগতম।\n\n💎 তোমার ব্যালেন্স: <b>${credits} ক্রেডিট</b>\nএকটি Wish তৈরি করতে ${WISH_COST} ক্রেডিট লাগবে।`,
    { reply_markup: mainKeyboard() }
  );
}

async function handleUpdate(update, env) {
  if (!env.DB) throw new Error("D1 binding DB is missing");

  await ensureExtraTables(env);

  // Prevent duplicate Telegram update processing.
  if (update.update_id !== undefined) {
    const inserted = await env.DB.prepare(
      `INSERT OR IGNORE INTO processed_updates(update_id) VALUES (?)`
    ).bind(String(update.update_id)).run();

    if (!inserted.meta.changes) return;
  }

  // Verify Join button handler.
  if (update.callback_query) {
    const cb = update.callback_query;
    const callbackUserId = String(cb.from.id);
    const callbackChatId = cb.message?.chat?.id
      ? String(cb.message.chat.id)
      : callbackUserId;

    if (cb.data === "verify_join") {
      const joined = await isChannelMember(env, callbackUserId);

      await telegram(env, "answerCallbackQuery", {
        callback_query_id: cb.id,
        text: joined
          ? "✅ চ্যানেল Join যাচাই সফল হয়েছে!"
          : "❌ আগে চ্যানেলে Join করো, তারপর Verify করো।",
        show_alert: true
      });

      if (joined) {
        const user = await env.DB.prepare(
          "SELECT first_name, credits, is_banned FROM users WHERE telegram_id=?"
        ).bind(callbackUserId).first();

        if (user?.is_banned) {
          await sendMessage(env, callbackChatId,
            "⛔ তোমার বট ব্যবহারের অ্যাক্সেস বন্ধ করা হয়েছে।");
          return;
        }

        if (user) {
          await sendWelcome(
            env,
            callbackChatId,
            user.first_name || "বন্ধু",
            user.credits ?? 0
          );
        } else {
          await sendMessage(env, callbackChatId,
            "✅ Join যাচাই সফল হয়েছে। এখন /start লিখে বট চালু করো।");
        }
      }
    } else {
      await telegram(env, "answerCallbackQuery", {
        callback_query_id: cb.id
      });
    }

    return;
  }

  const message = update.message;
  if (!message?.chat?.id || !message.from) return;

  const chatId = String(message.chat.id);
  const userId = String(message.from.id);
  const firstName = message.from.first_name || "বন্ধু";
  const username = message.from.username || "";
  const text = (message.text || "").trim();

  // Register new users with 10 free credits.
  await env.DB.prepare(`
    INSERT INTO users (telegram_id, username, first_name, credits)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(telegram_id) DO UPDATE SET
      username=excluded.username,
      first_name=excluded.first_name,
      last_seen=CURRENT_TIMESTAMP
  `).bind(userId, username, firstName, FREE_CREDITS).run();

  const user = await env.DB.prepare(
    `SELECT telegram_id, credits, is_banned
     FROM users WHERE telegram_id=?`
  ).bind(userId).first();

  if (user?.is_banned) {
    await sendMessage(env, chatId,
      "⛔ দুঃখিত, তোমার বট ব্যবহারের অ্যাক্সেস বন্ধ করা হয়েছে।");
    return;
  }

  // Force Subscribe check applies to every message/command.
  const joined = await isChannelMember(env, userId);

  if (!joined) {
    await sendJoinPrompt(env, chatId);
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

    await sendWelcome(
      env,
      chatId,
      firstName,
      fresh?.credits ?? FREE_CREDITS
    );
    return;
  }

  if (text === "/credits" || text === "💎 আমার ক্রেডিট") {
    await sendMessage(env, chatId,
      `💎 তোমার বর্তমান ব্যালেন্স: <b>${user.credits} ক্রেডিট</b>`);
    return;
  }

  if (text === "/refer" || text === "👥 রেফার") {
    const me = await telegram(env, "getMe", {});
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS total FROM referrals WHERE referrer_id=?"
    ).bind(userId).first();

    const link =
      `https://t.me/${me.result.username}?start=ref_${userId}`;

    await sendMessage(env, chatId,
      `👥 তোমার রেফারেল লিংক:\n${link}\n\nপ্রতি সফল নতুন রেফারেলে ${REFERRAL_REWARD} ক্রেডিট পাবে।\nমোট রেফারেল: <b>${count?.total ?? 0}</b>`);
    return;
  }

  if (text === "❤️ LOVE WISH তৈরি" ||
      text === "🎂 BIRTHDAY WISH তৈরি") {
    if ((user.credits || 0) < WISH_COST) {
      await sendMessage(env, chatId,
        "❌ তোমার পর্যাপ্ত ক্রেডিট নেই। 💳 ক্রেডিট কিনুন অপশনে যোগাযোগ করো।");
      return;
    }

    await sendMessage(env, chatId,
      "💖 Wish Creator ওয়েব অ্যাপটি এখনো বটের সঙ্গে যুক্ত করা হয়নি।\n\nঅ্যাপ সংযোগ সম্পন্ন হলে সফলভাবে Wish তৈরি করার সময় ২ ক্রেডিট কাটা হবে।");
    return;
  }

  if (text === "💳 ক্রেডিট কিনুন" || text === "/buy") {
    await sendMessage(env, chatId,
      `💳 ক্রেডিট কিনতে অ্যাডমিনের সঙ্গে যোগাযোগ করো: ${escapeHtml(adminUsername(env))}\n\nপ্যাকেজ ও পেমেন্টের নিয়ম অ্যাডমিনের কাছ থেকে জেনে নাও।`);
    return;
  }

  if (text === "🆘 সাপোর্ট" || text === "/support") {
    await sendMessage(env, chatId,
      `🆘 সাহায্যের জন্য যোগাযোগ: ${escapeHtml(adminUsername(env))}`);
    return;
  }

  if (userId === String(env.ADMIN_ID)) {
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

  const result = await env.DB.prepare(
    `INSERT OR IGNORE INTO referrals(referred_id, referrer_id)
     VALUES (?, ?)`
  ).bind(referredId, referrerId).run();

  if (result.meta.changes) {
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE users SET credits=credits+? WHERE telegram_id=?"
      ).bind(REFERRAL_REWARD, referrerId),

      env.DB.prepare(
        `INSERT INTO lw_credit_logs(telegram_id, amount, reason)
         VALUES (?, ?, ?)`
      ).bind(referrerId, REFERRAL_REWARD, "Referral reward")
    ]);
  }
}

async function handleAdminCommand(text, chatId, env) {
  const parts = text.split(/\s+/);
  const command = parts[0].split("@")[0];

  if (command === "/admin") {
    await sendMessage(env, chatId,
      `👑 ADMIN COMMANDS

/stats
/user USER_ID
/addcredits USER_ID AMOUNT
/ban USER_ID
/unban USER_ID
/sub USER_ID DAYS
/subcheck USER_ID

উদাহরণ:
/addcredits 123456789 50
/sub 123456789 30

সাবস্ক্রিপশনের দিন: 7, 30, 60, 90, 365`);
    return;
  }

  if (command === "/stats") {
    const users = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM users"
    ).first();

    const banned = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM users WHERE is_banned=1"
    ).first();

    const wishes = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM wishes"
    ).first();

    await sendMessage(env, chatId,
      `📊 <b>BOT STATISTICS</b>\n\n👥 মোট ইউজার: ${users?.n ?? 0}\n⛔ ব্যান: ${banned?.n ?? 0}\n💖 রেকর্ড করা Wish: ${wishes?.n ?? 0}`);
    return;
  }

  if (command === "/addcredits") {
    const target = parts[1];
    const amount = Number(parts[2]);

    if (!/^\d+$/.test(target || "") ||
        !Number.isSafeInteger(amount) ||
        amount < 1 || amount > 100000) {
      await sendMessage(env, chatId,
        "ব্যবহার: /addcredits USER_ID AMOUNT");
      return;
    }

    const result = await env.DB.prepare(
      "UPDATE users SET credits=credits+? WHERE telegram_id=?"
    ).bind(amount, target).run();

    if (result.meta.changes) {
      await env.DB.prepare(
        `INSERT INTO lw_credit_logs(telegram_id, amount, reason)
         VALUES (?, ?, ?)`
      ).bind(target, amount, "Admin credit").run();
    }

    await sendMessage(env, chatId,
      result.meta.changes
        ? `✅ ${amount} ক্রেডিট ${target}-কে দেওয়া হয়েছে।`
        : "❌ ইউজার পাওয়া যায়নি। আগে তাকে /start দিতে হবে।");
    return;
  }

  if (command === "/ban" || command === "/unban") {
    const target = parts[1];

    if (!/^\d+$/.test(target || "")) {
      await sendMessage(env, chatId, `ব্যবহার: ${command} USER_ID`);
      return;
    }

    const banned = command === "/ban" ? 1 : 0;

    const result = await env.DB.prepare(
      "UPDATE users SET is_banned=? WHERE telegram_id=?"
    ).bind(banned, target).run();

    await sendMessage(env, chatId,
      result.meta.changes
        ? (banned ? "⛔ ইউজার ব্যান করা হয়েছে।" : "✅ ইউজার আনব্যান করা হয়েছে।")
        : "ইউজার পাওয়া যায়নি।");
    return;
  }

  if (command === "/user") {
    const target = parts[1];

    if (!/^\d+$/.test(target || "")) {
      await sendMessage(env, chatId, "ব্যবহার: /user USER_ID");
      return;
    }

    const u = await env.DB.prepare(
      `SELECT telegram_id, username, first_name, credits,
              is_banned, created_at
       FROM users WHERE telegram_id=?`
    ).bind(target).first();

    if (!u) {
      await sendMessage(env, chatId, "ইউজার পাওয়া যায়নি।");
      return;
    }

    await sendMessage(env, chatId,
      `👤 USER DETAILS\n\nID: ${u.telegram_id}\nUsername: @${escapeHtml(u.username || "নেই")}\nনাম: ${escapeHtml(u.first_name || "")}\nক্রেডিট: ${u.credits}\nব্যান: ${u.is_banned ? "হ্যাঁ" : "না"}\nযোগদান: ${u.created_at || "তথ্য নেই"}`);
    return;
  }

  if (command === "/sub") {
    const target = parts[1];
    const days = Number(parts[2]);
    const allowedDays = [7, 30, 60, 90, 365];

    if (!/^\d+$/.test(target || "") ||
        !allowedDays.includes(days)) {
      await sendMessage(env, chatId,
        "ব্যবহার: /sub USER_ID DAYS\nঅনুমোদিত দিন: 7, 30, 60, 90, 365");
      return;
    }

    const exists = await env.DB.prepare(
      "SELECT telegram_id FROM users WHERE telegram_id=?"
    ).bind(target).first();

    if (!exists) {
      await sendMessage(env, chatId,
        "ইউজার পাওয়া যায়নি। আগে তাকে /start দিতে হবে।");
      return;
    }

    const current = await env.DB.prepare(
      "SELECT expires_at FROM lw_subscriptions WHERE telegram_id=?"
    ).bind(target).first();

    const now = Date.now();
    const oldExpiry = current ? Date.parse(current.expires_at) : 0;
    const base = Math.max(
      now,
      Number.isFinite(oldExpiry) ? oldExpiry : 0
    );

    const expiry = new Date(base + days * 86400000).toISOString();

    await env.DB.prepare(`
      INSERT INTO lw_subscriptions (telegram_id, expires_at)
      VALUES (?, ?)
      ON CONFLICT(telegram_id) DO UPDATE SET
        expires_at=excluded.expires_at,
        updated_at=CURRENT_TIMESTAMP
    `).bind(target, expiry).run();

    await sendMessage(env, chatId,
      `✅ ${target}-এর সাবস্ক্রিপশন ${days} দিন বাড়ানো হয়েছে।\nমেয়াদ শেষ: ${expiry}`);
    return;
  }

  if (command === "/subcheck") {
    const target = parts[1];

    if (!/^\d+$/.test(target || "")) {
      await sendMessage(env, chatId, "ব্যবহার: /subcheck USER_ID");
      return;
    }

    const sub = await env.DB.prepare(
      "SELECT expires_at FROM lw_subscriptions WHERE telegram_id=?"
    ).bind(target).first();

    const active = sub && Date.parse(sub.expires_at) > Date.now();

    await sendMessage(env, chatId,
      active
        ? `✅ সাবস্ক্রিপশন চালু আছে।\nমেয়াদ শেষ: ${sub.expires_at}`
        : "❌ সাবস্ক্রিপশন নেই অথবা মেয়াদ শেষ।");
    return;
  }
}

function adminUsername(env) {
  return env.ADMIN_USERNAME
    ? "@" + env.ADMIN_USERNAME.replace(/^@/, "")
    : "অ্যাডমিন";
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, ch => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[ch]));
}
