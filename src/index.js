
const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8"
};

const WISH_COST = 2;
const FREE_CREDITS = 10;
const REFERRAL_REWARD = 2;

const REQUIRED_CHANNEL = "@rangpurcyberemon";
const REQUIRED_CHANNEL_LINK = "https://t.me/rangpurcyberemon";

const PREMIUM_PACKAGES = [
  { days: 7, price: 70 },
  { days: 30, price: 120 },
  { days: 60, price: 200 },
  { days: 90, price: 290 },
  { days: 365, price: 600 }
];

const PREMIUM_TABLE = "lw_subscriptions";
const PENDING_TABLE = "lw_pending_referrals";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("LOVE WISH PREMIUM BOT backend is running.", {
        headers: { "content-type": "text/plain; charset=utf-8" }
      });
    }

    if (request.method === "GET" && url.pathname === "/health") {
      let database = false;

      try {
        await env.DB.prepare("SELECT 1").first();
        database = true;
      } catch (error) {}

      return json({
        ok: true,
        service: "LOVE WISH PREMIUM BOT",
        database,
        botToken: Boolean(env.BOT_TOKEN),
        webhookSecret: Boolean(env.WEBHOOK_SECRET),
        requiredChannel: REQUIRED_CHANNEL
      });
    }

    if (request.method === "GET" && url.pathname === "/set-webhook") {
      if (!env.SETUP_KEY || url.searchParams.get("key") !== env.SETUP_KEY) {
        return json({ ok: false, error: "Unauthorized" }, 401);
      }

      try {
        await setupTables(env);
        const result = await telegram(env, "setWebhook", {
          url: `${url.origin}/telegram-webhook`,
          secret_token: env.WEBHOOK_SECRET,
          allowed_updates: ["message", "callback_query"]
        });

        return json({
          ok: true,
          message: "Telegram webhook configured",
          webhook_url: `${url.origin}/telegram-webhook`,
          telegram_result: result
        });
      } catch (error) {
        return json({ ok: false, error: error.message }, 500);
      }
    }

    if (request.method === "POST" && url.pathname === "/telegram-webhook") {
      if (
        env.WEBHOOK_SECRET &&
        request.headers.get("x-telegram-bot-api-secret-token") !== env.WEBHOOK_SECRET
      ) {
        return new Response("Unauthorized", { status: 401 });
      }

      try {
        const update = await request.json();
        await setupTables(env);

        if (update.update_id !== undefined) {
          const inserted = await env.DB.prepare(
            "INSERT OR IGNORE INTO processed_updates (update_id, processed_at) VALUES (?, ?)"
          ).bind(update.update_id, Date.now()).run();

          if (!inserted.meta || inserted.meta.changes === 0) {
            return new Response("OK");
          }
        }

        if (update.message) {
          await handleMessage(update.message, env);
        }

        if (update.callback_query) {
          await handleCallback(update.callback_query, env);
        }

        return new Response("OK");
      } catch (error) {
        console.error("Webhook error:", error);
        return new Response("Webhook error", { status: 500 });
      }
    }

    return new Response("Not found", { status: 404 });
  }
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: JSON_HEADERS
  });
}

async function setupTables(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS lw_subscriptions (
      telegram_id TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `).run();

  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS lw_pending_referrals (
      referred_id TEXT PRIMARY KEY,
      referrer_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )
  `).run();

  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_lw_subscriptions_expiry
    ON lw_subscriptions(expires_at)
  `).run();

  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_lw_pending_referrals_referrer
    ON lw_pending_referrals(referrer_id)
  `).run();
}

async function telegram(env, method, data = {}) {
  if (!env.BOT_TOKEN) {
    throw new Error("BOT_TOKEN is missing");
  }

  const response = await fetch(
    `https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data)
    }
  );

  const result = await response.json();

  if (!result.ok) {
    throw new Error(result.description || `Telegram ${method} failed`);
  }

  return result.result;
}

async function sendMessage(env, chatId, text, keyboard = null) {
  const data = {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true
  };

  if (keyboard) {
    data.reply_markup = keyboard;
  }

  return telegram(env, "sendMessage", data);
}

async function answerCallback(env, callbackId, text = "", alert = false) {
  try {
    return await telegram(env, "answerCallbackQuery", {
      callback_query_id: callbackId,
      text,
      show_alert: alert
    });
  } catch (error) {
    console.error("Callback answer error:", error);
  }
}

function mainKeyboard() {
  return {
    keyboard: [
      [{ text: "💌 Create Wish" }, { text: "💎 Premium" }],
      [{ text: "💰 My Credits" }, { text: "🎁 Referral" }],
      [{ text: "📊 My Account" }, { text: "🆘 Help & Support" }]
    ],
    resize_keyboard: true
  };
}

function channelKeyboard() {
  return {
    inline_keyboard: [
      [{ text: "📢 Join Channel", url: REQUIRED_CHANNEL_LINK }],
      [{ text: "✅ Verify Join", callback_data: "verify_join" }]
    ]
  };
}

function referralKeyboard() {
  return {
    inline_keyboard: [
      [{ text: "🎁 My Referral", callback_data: "my_referral" }],
      [{ text: "🔄 Verify Channel Join", callback_data: "verify_join" }]
    ]
  };
}

function adminKeyboard() {
  return {
    inline_keyboard: [
      [{ text: "📊 Statistics", callback_data: "admin_stats" }],
      [{ text: "💎 Premium Packages", callback_data: "premium_packages" }]
    ]
  };
}

function getAdminId(env) {
  return String(env.ADMIN_ID || "").trim();
}

function isAdmin(userId, env) {
  return String(userId) === getAdminId(env);
}

function getAdminUsername(env) {
  return String(env.ADMIN_USERNAME || "Username_Emon").replace(/^@/, "");
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function getUser(env, userId) {
  return env.DB.prepare(
    "SELECT * FROM users WHERE telegram_id = ?"
  ).bind(String(userId)).first();
}

async function registerUser(env, user) {
  const userId = String(user.id);
  const username = user.username || "";
  const firstName = user.first_name || "Friend";
  const now = Date.now();

  await env.DB.prepare(`
    INSERT OR IGNORE INTO users
      (telegram_id, username, first_name, credits, is_banned, created_at, last_seen)
    VALUES (?, ?, ?, ?, 0, ?, ?)
  `).bind(
    userId,
    username,
    firstName,
    FREE_CREDITS,
    now,
    now
  ).run();

  await env.DB.prepare(`
    UPDATE users
    SET username = ?, first_name = ?, last_seen = ?
    WHERE telegram_id = ?
  `).bind(username, firstName, now, userId).run();

  return getUser(env, userId);
}

async function updateLastSeen(env, userId) {
  await env.DB.prepare(
    "UPDATE users SET last_seen = ? WHERE telegram_id = ?"
  ).bind(Date.now(), String(userId)).run();
}

async function isBanned(env, userId) {
  const user = await getUser(env, userId);
  return Boolean(user && Number(user.is_banned) === 1);
}

async function isChannelMember(env, userId) {
  try {
    const member = await telegram(env, "getChatMember", {
      chat_id: REQUIRED_CHANNEL,
      user_id: Number(userId)
    });

    if (["creator", "administrator", "member"].includes(member.status)) {
      return true;
    }

    return member.status === "restricted" && member.is_member === true;
  } catch (error) {
    console.error("Channel check error:", error);
    return false;
  }
}

async function isPremium(env, userId) {
  const subscription = await env.DB.prepare(
    `SELECT expires_at FROM ${PREMIUM_TABLE} WHERE telegram_id = ?`
  ).bind(String(userId)).first();

  return Boolean(subscription && Number(subscription.expires_at) > Date.now());
}

async function getPremiumExpiry(env, userId) {
  const subscription = await env.DB.prepare(
    `SELECT expires_at FROM ${PREMIUM_TABLE} WHERE telegram_id = ?`
  ).bind(String(userId)).first();

  if (!subscription || Number(subscription.expires_at) <= Date.now()) {
    return null;
  }

  return Number(subscription.expires_at);
}

function formatDate(timestamp) {
  return new Date(Number(timestamp)).toLocaleString("en-GB", {
    timeZone: "Asia/Dhaka",
    dateStyle: "medium",
    timeStyle: "short"
  });
}

async function requireChannel(env, chatId) {
  await sendMessage(
    env,
    chatId,
    "🔒 <b>Channel Join Required</b>\n\nবট ব্যবহার করতে প্রথমে আমাদের Telegram Channel-এ Join করুন। এরপর Verify Join চাপুন।",
    channelKeyboard()
  );
}

async function savePendingReferral(env, referredId, referrerId) {
  if (!referrerId || String(referredId) === String(referrerId)) {
    return;
  }

  const referrer = await getUser(env, referrerId);

  if (!referrer) {
    return;
  }

  const existing = await env.DB.prepare(
    "SELECT referred_id FROM referrals WHERE referred_id = ?"
  ).bind(String(referredId)).first();

  if (existing) {
    return;
  }

  await env.DB.prepare(`
    INSERT OR IGNORE INTO lw_pending_referrals
      (referred_id, referrer_id, created_at)
    VALUES (?, ?, ?)
  `).bind(
    String(referredId),
    String(referrerId),
    Date.now()
  ).run();
}

async function completeReferral(env, referredUser) {
  const referredId = String(referredUser.id);

  const pending = await env.DB.prepare(`
    SELECT referrer_id
    FROM lw_pending_referrals
    WHERE referred_id = ?
  `).bind(referredId).first();

  if (!pending) {
    return false;
  }

  const referrerId = String(pending.referrer_id);

  if (referrerId === referredId) {
    await env.DB.prepare(
      "DELETE FROM lw_pending_referrals WHERE referred_id = ?"
    ).bind(referredId).run();
    return false;
  }

  const referrer = await getUser(env, referrerId);

  if (!referrer) {
    await env.DB.prepare(
      "DELETE FROM lw_pending_referrals WHERE referred_id = ?"
    ).bind(referredId).run();
    return false;
  }

  const existing = await env.DB.prepare(
    "SELECT referred_id FROM referrals WHERE referred_id = ?"
  ).bind(referredId).first();

  if (existing) {
    await env.DB.prepare(
      "DELETE FROM lw_pending_referrals WHERE referred_id = ?"
    ).bind(referredId).run();
    return false;
  }

  const inserted = await env.DB.prepare(`
    INSERT OR IGNORE INTO referrals
      (referred_id, referrer_id, created_at)
    VALUES (?, ?, ?)
  `).bind(referredId, referrerId, Date.now()).run();

  if (!inserted.meta || inserted.meta.changes === 0) {
    await env.DB.prepare(
      "DELETE FROM lw_pending_referrals WHERE referred_id = ?"
    ).bind(referredId).run();
    return false;
  }

  await env.DB.prepare(`
    UPDATE users
    SET credits = credits + ?
    WHERE telegram_id = ?
  `).bind(REFERRAL_REWARD, referrerId).run();

  await env.DB.prepare(
    "DELETE FROM lw_pending_referrals WHERE referred_id = ?"
  ).bind(referredId).run();

  const referredName = escapeHtml(
    referredUser.first_name || referredUser.username || referredId
  );

  const referredUsername = referredUser.username
    ? ` (@${escapeHtml(referredUser.username)})`
    : "";

  await sendMessage(
    env,
    referrerId,
    "🎉 <b>আপনার একটি Referral সম্পূর্ণ হয়েছে!</b>\n\n" +
    `👤 নতুন সদস্য: <b>${referredName}</b>${referredUsername}\n` +
    `🎁 আপনি পেয়েছেন: <b>${REFERRAL_REWARD} Credits</b>\n\n` +
    "আপনার ক্রেডিট অ্যাকাউন্টে যোগ হয়েছে। ❤️"
  );

  await sendMessage(
    env,
    referredId,
    "✅ <b>Referral Successful!</b>\n\n" +
    `আপনি ${referredName}-এর Referral Link ব্যবহার করে এসেছেন।\n` +
    "আপনার Referrer সফলভাবে যুক্ত হয়েছে। ❤️"
  );

  return true;
}

async function getBotUsername(env) {
  const me = await telegram(env, "getMe", {});
  return me.username;
}

async function getReferralStats(env, userId) {
  const total = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM referrals WHERE referrer_id = ?"
  ).bind(String(userId)).first();

  return Number(total?.total || 0);
}

async function showReferral(env, chatId, userId) {
  const username = await getBotUsername(env);
  const link = `https://t.me/${username}?start=ref_${userId}`;

  const total = await getReferralStats(env, userId);
  const credits = total * REFERRAL_REWARD;

  await sendMessage(
    env,
    chatId,
    "🎁 <b>Your Referral Center</b>\n\n" +
    "আপনার Referral Link:\n" +
    `<code>${link}</code>\n\n` +
    `👥 সফল Referral: <b>${total}</b>\n` +
    `💰 Referral থেকে অর্জিত: <b>${credits} Credits</b>\n\n` +
    "এই লিংকটি বন্ধুদের কাছে শেয়ার করুন।\n" +
    "বন্ধু বট Start করে Channel Join ও Verify করলে আপনি ২ ক্রেডিট পাবেন।",
    {
      inline_keyboard: [
        [{
          text: "📤 Share Referral Link",
          url: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent("LOVE WISH PREMIUM BOT ব্যবহার করতে এখানে ক্লিক করুন ❤️")}`
        }]
      ]
    }
  );
}

async function showCredits(env, chatId, userId) {
  const user = await getUser(env, userId);
  const premium = await getPremiumExpiry(env, userId);

  if (premium) {
    await sendMessage(
      env,
      chatId,
      "💎 <b>Premium Active</b>\n\n" +
      "আপনার Premium চালু আছে।\n" +
      "Wish তৈরি করতে কোনো Credit কাটবে না।\n\n" +
      `⏳ মেয়াদ শেষ: <b>${formatDate(premium)}</b>`
    );
    return;
  }

  await sendMessage(
    env,
    chatId,
    "💰 <b>Your Credit Account</b>\n\n" +
    `আপনার বর্তমান Credit: <b>${Number(user?.credits || 0)}</b>\n` +
    `একটি Wish তৈরি করতে লাগবে: <b>${WISH_COST} Credits</b>\n\n` +
    "Referral করে আরও Credit অর্জন করুন।"
  );
}

async function showPremium(env, chatId, userId) {
  const activeExpiry = await getPremiumExpiry(env, userId);

  let message = "💎 <b>LOVE WISH PREMIUM</b>\n\n";

  if (activeExpiry) {
    message += `✅ আপনার Premium চালু আছে।\nমেয়াদ শেষ: <b>${formatDate(activeExpiry)}</b>\n\n`;
  }

  message += "Premium Package:\n\n";

  for (const item of PREMIUM_PACKAGES) {
    message += `📦 ${item.days} দিন — ৳${item.price}\n`;
  }

  message +=
    "\n💎 Premium চলাকালে Unlimited Wish তৈরি করতে পারবেন।\n" +
    "কোনো Credit কাটবে না।\n\n" +
    "Premium নিতে Admin-এর সঙ্গে যোগাযোগ করুন।\n" +
    `👨‍💻 Admin: @${escapeHtml(getAdminUsername(env))}\n` +
    `🆔 আপনার Telegram ID: <code>${userId}</code>\n\n` +
    "পেমেন্ট যাচাই করে Admin আপনার Premium চালু করবেন।";

  await sendMessage(env, chatId, message);
}

async function showSupport(env, chatId, userId) {
  await sendMessage(
    env,
    chatId,
    "🆘 <b>HELP & SUPPORT</b>\n\n" +
    "যেকোনো সমস্যা বা Premium নিতে Admin-এর সঙ্গে যোগাযোগ করুন।\n\n" +
    `👨‍💻 Admin: @${escapeHtml(getAdminUsername(env))}\n` +
    `🆔 Your Telegram ID: <code>${userId}</code>\n\n` +
    "আপনার সমস্যা বিস্তারিত লিখে Admin-কে পাঠান।"
  );
}

async function showAccount(env, chatId, userId) {
  const user = await getUser(env, userId);
  const expiry = await getPremiumExpiry(env, userId);
  const total = await getReferralStats(env, userId);

  await sendMessage(
    env,
    chatId,
    "📊 <b>MY ACCOUNT</b>\n\n" +
    `👤 Name: <b>${escapeHtml(user?.first_name || "User")}</b>\n` +
    `🆔 Telegram ID: <code>${userId}</code>\n` +
    `📛 Username: ${user?.username ? "@" + escapeHtml(user.username) : "Not set"}\n` +
    `💰 Credits: <b>${Number(user?.credits || 0)}</b>\n` +
    `👥 Successful Referrals: <b>${total}</b>\n` +
    `💎 Premium: <b>${expiry ? "Active" : "Inactive"}</b>\n` +
    (expiry ? `⏳ Expiry: <b>${formatDate(expiry)}</b>\n` : "")
  );
}

async function handleMessage(message, env) {
  if (!message.from || !message.chat) return;

  const user = message.from;
  const userId = String(user.id);
  const chatId = message.chat.id;
  const text = String(message.text || "").trim();

  await registerUser(env, user);

  if (await isBanned(env, userId)) {
    await sendMessage(env, chatId, "⛔ আপনার অ্যাকাউন্ট Admin দ্বারা Block করা হয়েছে।");
    return;
  }

  if (text.startsWith("/start")) {
    const parts = text.split(/\s+/);
    const payload = parts[1] || "";

    if (payload.startsWith("ref_")) {
      const referrerId = payload.slice(4).trim();

      if (/^\d+$/.test(referrerId)) {
        await savePendingReferral(env, userId, referrerId);
      }
    }

    if (!(await isChannelMember(env, userId))) {
      await requireChannel(env, chatId);
      return;
    }

    const completed = await completeReferral(env, user);

    await sendMessage(
      env,
      chatId,
      "আসসালামু আলাইকুম! ❤️\n\n" +
      "LOVE WISH PREMIUM BOT-এ স্বাগতম।\n\n" +
      (completed ? "🎁 আপনার Referral সফলভাবে সম্পূর্ণ হয়েছে!\n\n" : "") +
      "নিচের Menu থেকে আপনার পছন্দের অপশন নির্বাচন করুন।",
      mainKeyboard()
    );
    return;
  }

  if (!(await isChannelMember(env, userId))) {
    await requireChannel(env, chatId);
    return;
  }

  if (text === "/admin" && isAdmin(userId, env)) {
    await sendMessage(
      env,
      chatId,
      "👑 <b>ADMIN CONTROL PANEL</b>\n\n" +
      "Available Commands:\n" +
      "/stats\n" +
      "/user USER_ID অথবা @username\n" +
      "/addcredits USER_ID AMOUNT\n" +
      "/ban USER_ID\n" +
      "/unban USER_ID\n" +
      "/sub @username DAYS\n" +
      "/subcheck @username\n\n" +
      "Premium চালু করতে ব্যবহার করুন:\n" +
      "<code>/sub @username 30</code>",
      adminKeyboard()
    );
    return;
  }

  if (text.startsWith("/")) {
    if (await handleAdminCommand(message, env)) return;
  }

  if (
    text === "💰 My Credits" ||
    text === "/credits"
  ) {
    await showCredits(env, chatId, userId);
    return;
  }

  if (
    text === "🎁 Referral" ||
    text === "/refer" ||
    text === "/referral"
  ) {
    await showReferral(env, chatId, userId);
    return;
  }

  if (
    text === "💎 Premium" ||
    text === "/premium" ||
    text === "/buy"
  ) {
    await showPremium(env, chatId, userId);
    return;
  }

  if (
    text === "🆘 Help & Support" ||
    text === "/support"
  ) {
    await showSupport(env, chatId, userId);
    return;
  }

  if (
    text === "📊 My Account" ||
    text === "/account"
  ) {
    await showAccount(env, chatId, userId);
    return;
  }

  if (
    text === "💌 Create Wish" ||
    text === "/wish"
  ) {
    const premium = await isPremium(env, userId);

    if (!premium) {
      const current = await getUser(env, userId);

      if (Number(current?.credits || 0) < WISH_COST) {
        await sendMessage(
          env,
          chatId,
          "❌ আপনার পর্যাপ্ত Credit নেই।\n\n" +
          "বন্ধুদের Referral Link শেয়ার করে ২ Credit করে অর্জন করুন।\n" +
          "অথবা Premium নিতে Admin-এর সঙ্গে যোগাযোগ করুন।",
          mainKeyboard()
        );
        return;
      }
    }

    await sendMessage(
      env,
      chatId,
      "💌 <b>Wish Creator</b>\n\n" +
      "Wish Creator-এর কোড আলাদা <code>wish.js</code> ফাইলে যুক্ত হবে।\n" +
      "এখনো Wish তৈরির ফিচার সংযুক্ত করা হয়নি।\n\n" +
      "আপনার Credit এখনো কাটা হয়নি।"
    );
    return;
  }

  await sendMessage(
    env,
    chatId,
    "নিচের Menu থেকে একটি অপশন নির্বাচন করুন।",
    mainKeyboard()
  );
}

async function handleCallback(callback, env) {
  const data = callback.data || "";
  const user = callback.from;
  const userId = String(user.id);
  const chatId = callback.message?.chat?.id;

  if (await isBanned(env, userId)) {
    await answerCallback(env, callback.id, "আপনার অ্যাকাউন্ট Block করা হয়েছে।", true);
    return;
  }

  if (data === "verify_join") {
    const joined = await isChannelMember(env, userId);

    if (!joined) {
      await answerCallback(
        env,
        callback.id,
        "আপনি এখনো Channel Join করেননি। Join করে আবার Verify করুন।",
        true
      );
      return;
    }

    await answerCallback(env, callback.id, "Channel Join Verified!");

    await registerUser(env, user);

    const completed = await completeReferral(env, user);

    await sendMessage(
      env,
      chatId,
      "✅ <b>Channel Verification Successful!</b>\n\n" +
      (completed ? "🎁 আপনার Referral সফল হয়েছে!\n\n" : "") +
      "এখন আপনি LOVE WISH PREMIUM BOT ব্যবহার করতে পারবেন।",
      mainKeyboard()
    );
    return;
  }

  if (!(await isChannelMember(env, userId))) {
    await answerCallback(env, callback.id, "আগে Channel Join করুন।", true);
    await requireChannel(env, chatId);
    return;
  }

  if (data === "my_referral") {
    await answerCallback(env, callback.id);
    await showReferral(env, chatId, userId);
    return;
  }

  if (data === "premium_packages") {
    await answerCallback(env, callback.id);
    await showPremium(env, chatId, userId);
    return;
  }

  if (data === "admin_stats" && isAdmin(userId, env)) {
    await answerCallback(env, callback.id);
    await showStats(env, chatId);
    return;
  }

  await answerCallback(env, callback.id);
}

async function findUserByIdentifier(env, identifier) {
  const value = String(identifier || "").trim();

  if (!value) return null;

  if (/^\d+$/.test(value)) {
    return getUser(env, value);
  }

  const username = value.replace(/^@/, "").toLowerCase();

  return env.DB.prepare(`
    SELECT *
    FROM users
    WHERE LOWER(username) = ?
    LIMIT 1
  `).bind(username).first();
}

async function grantPremium(env, targetUser, days, adminChatId) {
  const userId = String(targetUser.telegram_id);
  const now = Date.now();

  const currentExpiry = await getPremiumExpiry(env, userId);
  const startFrom = currentExpiry || now;
  const newExpiry = startFrom + days * 24 * 60 * 60 * 1000;

  await env.DB.prepare(`
    INSERT INTO ${PREMIUM_TABLE}
      (telegram_id, expires_at, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(telegram_id)
    DO UPDATE SET
      expires_at = excluded.expires_at,
      updated_at = excluded.updated_at
  `).bind(userId, newExpiry, now).run();

  const name = escapeHtml(targetUser.first_name || "User");
  const username = targetUser.username
    ? `@${escapeHtml(targetUser.username)}`
    : "No username";

  await sendMessage(
    env,
    userId,
    "🎉 <b>আপনার Premium Subscription চালু হয়েছে!</b>\n\n" +
    `💎 Premium মেয়াদ: <b>${days} দিন যোগ হয়েছে</b>\n` +
    `⏳ মেয়াদ শেষ: <b>${formatDate(newExpiry)}</b>\n\n` +
    "এখন আপনি Premium চলাকালে Unlimited Wish তৈরি করতে পারবেন। ❤️"
  );

  await sendMessage(
    env,
    adminChatId,
    "✅ <b>Premium Successfully Activated!</b>\n\n" +
    `👤 User: <b>${name}</b>\n` +
    `📛 Username: ${username}\n` +
    `🆔 Telegram ID: <code>${userId}</code>\n` +
    `📅 Added: <b>${days} days</b>\n` +
    `⏳ Expiry: <b>${formatDate(newExpiry)}</b>`
  );
}

async function handleAdminCommand(message, env) {
  const text = String(message.text || "").trim();
  const chatId = message.chat.id;
  const adminId = String(message.from.id);

  if (!isAdmin(adminId, env)) {
    return false;
  }

  const parts = text.split(/\s+/);
  const command = parts[0].split("@")[0].toLowerCase();

  if (command === "/stats") {
    await showStats(env, chatId);
    return true;
  }

  if (command === "/addcredits") {
    const target = await findUserByIdentifier(env, parts[1]);
    const amount = Number(parts[2]);

    if (!target || !Number.isInteger(amount) || amount <= 0) {
      await sendMessage(
        env,
        chatId,
        "ব্যবহার:\n<code>/addcredits USER_ID AMOUNT</code>\nঅথবা\n<code>/addcredits @username AMOUNT</code>"
      );
      return true;
    }

    await env.DB.prepare(
      "UPDATE users SET credits = credits + ? WHERE telegram_id = ?"
    ).bind(amount, String(target.telegram_id)).run();

    await sendMessage(
      env,
      chatId,
      `✅ ${escapeHtml(target.first_name)}-কে ${amount} Credit যোগ করা হয়েছে।`
    );

    await sendMessage(
      env,
      target.telegram_id,
      `🎁 Admin আপনাকে ${amount} Credit দিয়েছেন।`
    );

    return true;
  }

  if (command === "/ban" || command === "/unban") {
    const target = await findUserByIdentifier(env, parts[1]);

    if (!target) {
      await sendMessage(env, chatId, "ব্যবহারকারী খুঁজে পাওয়া যায়নি।");
      return true;
    }

    const value = command === "/ban" ? 1 : 0;

    await env.DB.prepare(
      "UPDATE users SET is_banned = ? WHERE telegram_id = ?"
    ).bind(value, String(target.telegram_id)).run();

    await sendMessage(
      env,
      chatId,
      command === "/ban"
        ? "⛔ User successfully banned."
        : "✅ User successfully unbanned."
    );

    if (command === "/unban") {
      await sendMessage(
        env,
        target.telegram_id,
        "✅ আপনার অ্যাকাউন্ট Admin দ্বারা Unban করা হয়েছে।"
      );
    }

    return true;
  }

  if (command === "/user") {
    const target = await findUserByIdentifier(env, parts[1]);

    if (!target) {
      await sendMessage(env, chatId, "ব্যবহারকারী পাওয়া যায়নি।");
      return true;
    }

    const expiry = await getPremiumExpiry(env, target.telegram_id);
    const referrals = await getReferralStats(env, target.telegram_id);

    await sendMessage(
      env,
      chatId,
      "👤 <b>USER INFORMATION</b>\n\n" +
      `Name: ${escapeHtml(target.first_name)}\n` +
      `Username: ${target.username ? "@" + escapeHtml(target.username) : "None"}\n` +
      `ID: <code>${target.telegram_id}</code>\n` +
      `Credits: ${target.credits}\n` +
      `Banned: ${target.is_banned ? "Yes" : "No"}\n` +
      `Referrals: ${referrals}\n` +
      `Premium: ${expiry ? "Active" : "Inactive"}\n` +
      (expiry ? `Expiry: ${formatDate(expiry)}` : "")
    );

    return true;
  }

  if (command === "/sub") {
    const target = await findUserByIdentifier(env, parts[1]);
    const days = Number(parts[2]);

    if (!target) {
      await sendMessage(
        env,
        chatId,
        "❌ User পাওয়া যায়নি। ব্যবহারকারীকে আগে বট Start করতে হবে।"
      );
      return true;
    }

    if (!PREMIUM_PACKAGES.some(item => item.days === days)) {
      await sendMessage(
        env,
        chatId,
        "❌ সঠিক দিন লিখুন: 7, 30, 60, 90 অথবা 365\n\n" +
        "উদাহরণ: <code>/sub @username 30</code>"
      );
      return true;
    }

    try {
      await grantPremium(env, target, days, chatId);
    } catch (error) {
      console.error("Premium grant error:", error);
      await sendMessage(
        env,
        chatId,
        "Premium চালু করা যায়নি। User আগে বট Start করেছেন কি না যাচাই করুন।"
      );
    }

    return true;
  }

  if (command === "/subcheck") {
    const target = await findUserByIdentifier(env, parts[1]);

    if (!target) {
      await sendMessage(env, chatId, "User পাওয়া যায়নি।");
      return true;
    }

    const expiry = await getPremiumExpiry(env, target.telegram_id);

    await sendMessage(
      env,
      chatId,
      "💎 <b>SUBSCRIPTION STATUS</b>\n\n" +
      `User: ${escapeHtml(target.first_name)}\n` +
      `Username: ${target.username ? "@" + escapeHtml(target.username) : "None"}\n` +
      `ID: <code>${target.telegram_id}</code>\n` +
      `Status: <b>${expiry ? "ACTIVE" : "INACTIVE / EXPIRED"}</b>\n` +
      (expiry ? `Expiry: <b>${formatDate(expiry)}</b>` : "")
    );

    return true;
  }

  return false;
}

async function showStats(env, chatId) {
  const users = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM users"
  ).first();

  const wishes = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM wishes"
  ).first();

  const referrals = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM referrals"
  ).first();

  const activePremium = await env.DB.prepare(`
    SELECT COUNT(*) AS total
    FROM ${PREMIUM_TABLE}
    WHERE expires_at > ?
  `).bind(Date.now()).first();

  const banned = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM users WHERE is_banned = 1"
  ).first();

  await sendMessage(
    env,
    chatId,
    "📊 <b>BOT STATISTICS</b>\n\n" +
    `👥 Total Users: <b>${users?.total || 0}</b>\n` +
    `💌 Total Wishes: <b>${wishes?.total || 0}</b>\n` +
    `🎁 Successful Referrals: <b>${referrals?.total || 0}</b>\n` +
    `💎 Active Premium: <b>${activePremium?.total || 0}</b>\n` +
    `⛔ Banned Users: <b>${banned?.total || 0}</b>`
  );
}
