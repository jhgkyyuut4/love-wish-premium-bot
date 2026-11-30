
const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "Content-Type",
  "cache-control": "no-store"
};

const FREE_CREDITS = 10;
const REFERRAL_REWARD = 2;
const WISH_COST = 2;
const WISH_TTL_MS = 15 * 60 * 1000;

const REQUIRED_CHANNEL = "@rangpurcyberemon";
const REQUIRED_CHANNEL_LINK = "https://t.me/rangpurcyberemon";

const PREMIUM_PACKAGES = {
  7: 70,
  30: 120,
  60: 200,
  90: 290,
  365: 600
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

let schemaPromise = null;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    try {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: JSON_HEADERS
        });
      }

      await ensureSchema(env);

      if (request.method === "GET" && url.pathname === "/") {
        return new Response("LOVE WISH PREMIUM BOT running.", {
          headers: { "access-control-allow-origin": "*" }
        });
      }

      if (request.method === "GET" && url.pathname === "/health") {
        return json({
          ok: true,
          database: !!env.DB,
          assets: !!env.LOVE_WISH_ASSETS
        });
      }

      if (request.method === "GET" && url.pathname === "/set-webhook") {
        if (!env.SETUP_KEY || url.searchParams.get("key") !== env.SETUP_KEY) {
          return json({ ok: false, error: "Unauthorized" }, 401);
        }

        if (!env.WEBHOOK_SECRET) {
          return json({ ok: false, error: "WEBHOOK_SECRET missing" }, 500);
        }

        const result = await tg(env, "setWebhook", {
          url: url.origin + "/telegram-webhook",
          secret_token: env.WEBHOOK_SECRET,
          allowed_updates: ["message", "callback_query"]
        });

        return json({ ok: true, result: result.result });
      }

      if (request.method === "POST" && url.pathname === "/telegram-webhook") {
        if (
          !env.WEBHOOK_SECRET ||
          request.headers.get("x-telegram-bot-api-secret-token") !== env.WEBHOOK_SECRET
        ) {
          return new Response("Forbidden", { status: 403 });
        }

        const update = await request.json();

        ctx.waitUntil(
          handleUpdate(update, env).catch(error => {
            console.error("Update processing failed:", error);
          })
        );

        return new Response("OK");
      }

      if (request.method === "GET" && url.pathname === "/api/wish") {
        const id = url.searchParams.get("id") || "";

        if (!/^[A-Za-z0-9_-]{12,80}$/.test(id)) {
          return json({ ok: false, error: "Invalid link" }, 400);
        }

        const wish = await env.DB.prepare(`
          SELECT id,type,sender,receiver,message,note,wa,
                 photo_key,audio_key,expires_at,response,feedback
          FROM lw_wishes
          WHERE id=?
          AND julianday(expires_at)>julianday('now')
        `).bind(id).first();

        if (!wish) {
          return json({ ok: false, error: "expired" }, 410);
        }

        return json({
          ok: true,
          wish: {
            ...wish,
            photo_url: wish.photo_key
              ? url.origin + "/asset/" + encodeURIComponent(wish.photo_key)
              : null,
            audio_url: wish.audio_key
              ? url.origin + "/asset/" + encodeURIComponent(wish.audio_key)
              : null
          }
        });
      }

      if (request.method === "POST" && url.pathname === "/api/response") {
        const body = await request.json();
        const id = String(body.id || "");
        const response = String(body.response || "");
        const feedback = String(body.feedback || "").slice(0, 1000);

        if (
          !/^[A-Za-z0-9_-]{12,80}$/.test(id) ||
          !["YES", "NO"].includes(response)
        ) {
          return json({ ok: false, error: "Invalid request" }, 400);
        }

        const result = await env.DB.prepare(`
          UPDATE lw_wishes
          SET response=?, feedback=?
          WHERE id=?
          AND response IS NULL
          AND julianday(expires_at)>julianday('now')
        `).bind(response, feedback, id).run();

        if (!result.meta.changes) {
          const existing = await env.DB.prepare(`
            SELECT response FROM lw_wishes
            WHERE id=?
            AND julianday(expires_at)>julianday('now')
          `).bind(id).first();

          if (!existing) {
            return json({ ok: false, error: "expired" }, 410);
          }

          return json({
            ok: false,
            error: "already_responded",
            response: existing.response
          }, 409);
        }

        return json({ ok: true });
      }

      if (request.method === "GET" && url.pathname.startsWith("/asset/")) {
        let key;

        try {
          key = decodeURIComponent(url.pathname.slice(7));
        } catch {
          return new Response("Invalid asset", { status: 400 });
        }

        if (!key || key.includes("..") || !env.LOVE_WISH_ASSETS) {
          return new Response("Not found", {
            status: 404,
            headers: JSON_HEADERS
          });
        }

        const active = await env.DB.prepare(`
          SELECT id FROM lw_wishes
          WHERE (photo_key=? OR audio_key=?)
          AND julianday(expires_at)>julianday('now')
          LIMIT 1
        `).bind(key, key).first();

        if (!active) {
          return new Response("Expired or not found", {
            status: 404,
            headers: JSON_HEADERS
          });
        }

        const object = await env.LOVE_WISH_ASSETS.get(key);

        if (!object) {
          return new Response("Not found", {
            status: 404,
            headers: JSON_HEADERS
          });
        }

        const headers = new Headers(JSON_HEADERS);
        headers.set(
          "content-type",
          object.httpMetadata?.contentType || "application/octet-stream"
        );
        headers.set("cache-control", "private, no-store");

        return new Response(object.body, { headers });
      }

      return json({ ok: false, error: "Not found" }, 404);

    } catch (error) {
      console.error("Request error:", error);
      return json({
        ok: false,
        error: error.message || "Server error"
      }, 500);
    }
  }
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: JSON_HEADERS
  });
}

async function ensureColumn(db, table, column, definition) {
  const allowedTables = ["users"];

  if (!allowedTables.includes(table)) {
    throw new Error("Invalid table name");
  }

  const result = await db.prepare(
    "PRAGMA table_info(" + table + ")"
  ).all();

  const exists = result.results.some(row => row.name === column);

  if (!exists) {
    await db.prepare(
      "ALTER TABLE " + table +
      " ADD COLUMN " + column + " " + definition
    ).run();
  }
}

async function runSchema(env) {
  if (!env.DB) throw Error("D1 binding DB missing");

  await env.DB.batch([
    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS users(
        telegram_id TEXT PRIMARY KEY,
        username TEXT,
        first_name TEXT,
        credits INTEGER NOT NULL DEFAULT 10,
        is_banned INTEGER NOT NULL DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        last_seen TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `),

    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS referrals(
        referred_id TEXT PRIMARY KEY,
        referrer_id TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `),

    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS processed_updates(
        update_id TEXT PRIMARY KEY,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `),

    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS pending_referrals(
        referred_id TEXT PRIMARY KEY,
        referrer_id TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `),

    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS lw_subscriptions(
        telegram_id TEXT PRIMARY KEY,
        expires_at TEXT NOT NULL,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `),

    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS lw_credit_logs(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        telegram_id TEXT NOT NULL,
        amount INTEGER NOT NULL,
        reason TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `),

    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS lw_sessions(
        telegram_id TEXT PRIMARY KEY,
        step TEXT NOT NULL,
        data TEXT NOT NULL,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `),

    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS lw_wishes(
        id TEXT PRIMARY KEY,
        telegram_id TEXT NOT NULL,
        type TEXT NOT NULL,
        sender TEXT,
        receiver TEXT,
        message TEXT,
        note TEXT,
        wa TEXT,
        photo_key TEXT,
        audio_key TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        response TEXT,
        feedback TEXT
      )
    `)
  ]);

  const columns = [
    ["username", "TEXT"],
    ["first_name", "TEXT"],
    ["credits", "INTEGER NOT NULL DEFAULT 10"],
    ["is_banned", "INTEGER NOT NULL DEFAULT 0"],
    ["created_at", "TEXT"],
    ["last_seen", "TEXT"]
  ];

  for (const [name, definition] of columns) {
    await ensureColumn(env.DB, "users", name, definition);
  }

  const userColumns = await env.DB.prepare(
    "PRAGMA table_info(users)"
  ).all();

  if (!userColumns.results.some(column => column.name === "telegram_id")) {
    throw Error("users table-এ telegram_id পাওয়া যায়নি।");
  }

  await env.DB.prepare(`
    UPDATE users
    SET
      created_at=COALESCE(created_at,CURRENT_TIMESTAMP),
      last_seen=COALESCE(last_seen,CURRENT_TIMESTAMP)
  `).run();

  await env.DB.batch([
    env.DB.prepare(`
      CREATE INDEX IF NOT EXISTS idx_lw_wishes_user
      ON lw_wishes(telegram_id,created_at)
    `),
    env.DB.prepare(`
      CREATE INDEX IF NOT EXISTS idx_lw_wishes_expiry
      ON lw_wishes(expires_at)
    `),
    env.DB.prepare(`
      CREATE INDEX IF NOT EXISTS idx_lw_wishes_assets
      ON lw_wishes(photo_key,audio_key)
    `)
  ]);
}

async function ensureSchema(env) {
  if (!schemaPromise) {
    schemaPromise = runSchema(env).catch(error => {
      schemaPromise = null;
      throw error;
    });
  }

  return schemaPromise;
}

async function tg(env, method, payload) {
  if (!env.BOT_TOKEN) throw Error("BOT_TOKEN missing");

  const response = await fetch(
    "https://api.telegram.org/bot" + env.BOT_TOKEN + "/" + method,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    }
  );

  const data = await response.json();

  if (!response.ok || !data.ok) {
    throw Error(data.description || "Telegram API error");
  }

  return data;
}

async function msg(env, id, text, extra = {}) {
  return tg(env, "sendMessage", {
    chat_id: id,
    text,
    parse_mode: "HTML",
    ...extra
  });
}

const esc = value =>
  String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[char]));

async function member(env, id) {
  try {
    const result = await tg(env, "getChatMember", {
      chat_id: REQUIRED_CHANNEL,
      user_id: Number(id)
    });

    return (
      ["creator", "administrator", "member"].includes(result.result.status) ||
      (
        result.result.status === "restricted" &&
        result.result.is_member === true
      )
    );
  } catch {
    return false;
  }
}

function keyboard(admin = false) {
  const result = {
    keyboard: [
      [
        { text: "❤️ LOVE WISH তৈরি" },
        { text: "🎂 BIRTHDAY WISH তৈরি" }
      ],
      [
        { text: "💎 আমার ক্রেডিট" },
        { text: "💎 Premium" }
      ],
      [
        { text: "👥 রেফার" },
        { text: "📋 আমার Wish" }
      ],
      [
        { text: "🆘 সাপোর্ট" }
      ]
    ],
    resize_keyboard: true
  };

  if (admin) {
    result.keyboard.push([
      { text: "👑 Admin Panel" },
      { text: "📢 সবাইকে মেসেজ" }
    ]);
  }

  return result;
}

async function premium(env, id) {
  const subscription = await env.DB.prepare(`
    SELECT expires_at FROM lw_subscriptions
    WHERE telegram_id=?
    AND julianday(expires_at)>julianday('now')
  `).bind(id).first();

  return !!subscription;
}

async function saveSession(env, id, step, data) {
  await env.DB.prepare(`
    INSERT INTO lw_sessions(telegram_id,step,data)
    VALUES(?,?,?)
    ON CONFLICT(telegram_id) DO UPDATE SET
      step=excluded.step,
      data=excluded.data,
      updated_at=CURRENT_TIMESTAMP
  `).bind(id, step, JSON.stringify(data)).run();
}

async function getSession(env, id) {
  const session = await env.DB.prepare(`
    SELECT step,data FROM lw_sessions WHERE telegram_id=?
  `).bind(id).first();

  if (!session) return null;

  try {
    return {
      step: session.step,
      data: JSON.parse(session.data)
    };
  } catch {
    return null;
  }
}

async function clearSession(env, id) {
  await env.DB.prepare(
    "DELETE FROM lw_sessions WHERE telegram_id=?"
  ).bind(id).run();
}

async function savePendingReferral(env, referredId, referrerId) {
  if (!referrerId || referrerId === referredId) return;

  const referrer = await env.DB.prepare(`
    SELECT telegram_id FROM users WHERE telegram_id=?
  `).bind(referrerId).first();

  if (!referrer) return;

  await env.DB.prepare(`
    INSERT OR IGNORE INTO pending_referrals(referred_id,referrer_id)
    VALUES(?,?)
  `).bind(referredId, referrerId).run();
}

async function applyPendingReferral(env, referredId) {
  const pending = await env.DB.prepare(`
    SELECT referrer_id FROM pending_referrals
    WHERE referred_id=?
  `).bind(referredId).first();

  if (!pending || pending.referrer_id === referredId) return;

  const result = await env.DB.prepare(`
    INSERT OR IGNORE INTO referrals(referred_id,referrer_id)
    VALUES(?,?)
  `).bind(referredId, pending.referrer_id).run();

  await env.DB.prepare(`
    DELETE FROM pending_referrals WHERE referred_id=?
  `).bind(referredId).run();

  if (!result.meta.changes) return;

  await env.DB.batch([
    env.DB.prepare(`
      UPDATE users SET credits=credits+?
      WHERE telegram_id=?
    `).bind(REFERRAL_REWARD, pending.referrer_id),

    env.DB.prepare(`
      INSERT INTO lw_credit_logs(telegram_id,amount,reason)
      VALUES(?,?,?)
    `).bind(
      pending.referrer_id,
      REFERRAL_REWARD,
      "Referral reward"
    )
  ]);

  await msg(
    env,
    pending.referrer_id,
    "🎉 সফল Referral! তোমার ২ Credit যোগ হয়েছে।"
  ).catch(() => {});
}

function getMedia(message) {
  if (message.photo?.length) {
    return {
      file_id: message.photo[message.photo.length - 1].file_id,
      kind: "photo",
      mime: "image/jpeg"
    };
  }

  if (message.document) {
    const mime = message.document.mime_type || "";
    const filename = message.document.file_name || "";

    if (mime.startsWith("image/")) {
      return {
        file_id: message.document.file_id,
        kind: "photo",
        mime
      };
    }

    if (
      mime.startsWith("audio/") ||
      /\.(mp3|m4a|aac|wav|ogg|flac|opus|webm)$/i.test(filename)
    ) {
      return {
        file_id: message.document.file_id,
        kind: "audio",
        mime: mime || "audio/mpeg"
      };
    }
  }

  if (message.audio) {
    return {
      file_id: message.audio.file_id,
      kind: "audio",
      mime: message.audio.mime_type || "audio/mpeg"
    };
  }

  if (message.voice) {
    return {
      file_id: message.voice.file_id,
      kind: "audio",
      mime: message.voice.mime_type || "audio/ogg"
    };
  }

  return null;
}

async function downloadTelegramAsset(env, fileId, userId, kind, mime) {
  if (!env.LOVE_WISH_ASSETS) {
    throw Error("Cloudflare R2 binding LOVE_WISH_ASSETS পাওয়া যায়নি");
  }

  const file = await tg(env, "getFile", { file_id: fileId });
  const path = file.result.file_path;
  const size = file.result.file_size || 0;

  if (!path) throw Error("Telegram file path পাওয়া যায়নি");

  if (size > 20 * 1024 * 1024) {
    throw Error("Telegram Bot API দিয়ে ২০ MB-এর বেশি ফাইল ডাউনলোড করা যাচ্ছে না।");
  }

  const response = await fetch(
    "https://api.telegram.org/file/bot" + env.BOT_TOKEN + "/" + path
  );

  if (!response.ok) {
    throw Error("Telegram থেকে ফাইল ডাউনলোড হয়নি");
  }

  const type =
    mime ||
    response.headers.get("content-type") ||
    (kind === "photo" ? "image/jpeg" : "audio/mpeg");

  if (kind === "photo" && !type.startsWith("image/")) {
    throw Error("এটি ছবি নয়। Photo অথবা Image Document হিসেবে পাঠাও।");
  }

  if (
    kind === "audio" &&
    !(/audio\/|application\/octet-stream|video\/mp4/.test(type))
  ) {
    throw Error("এটি অডিও ফাইল নয়।");
  }

  const ext = kind === "photo"
    ? (type.includes("png") ? "png" : type.includes("webp") ? "webp" : "jpg")
    : (type.includes("mp4") ? "m4a"
      : type.includes("ogg") ? "ogg"
      : type.includes("wav") ? "wav"
      : type.includes("webm") ? "webm"
      : "mp3");

  const key = kind + "/" + userId + "/" + crypto.randomUUID() + "." + ext;

  await env.LOVE_WISH_ASSETS.put(key, response.body, {
    httpMetadata: { contentType: type }
  });

  return key;
}

async function startWish(env, chatId, userId, type) {
  const isPremium = await premium(env, userId);

  const user = await env.DB.prepare(`
    SELECT credits FROM users WHERE telegram_id=?
  `).bind(userId).first();

  if (!isPremium && (user?.credits || 0) < WISH_COST) {
    await msg(
      env,
      chatId,
      "❌ পর্যাপ্ত Credit নেই। সফল Referral করো অথবা Premium নাও।"
    );
    return;
  }

  await saveSession(env, userId, "sender", { type });

  await msg(
    env,
    chatId,
    "✨ " + (type === "love" ? "❤️ Love Wish" : "🎂 Birthday Wish") +
    " তৈরি শুরু করি।\n\nপ্রথমে Sender Name পাঠাও।"
  );
}

async function refundCredits(env, userId, amount, reason) {
  await env.DB.batch([
    env.DB.prepare(`
      UPDATE users SET credits=credits+?
      WHERE telegram_id=?
    `).bind(amount, userId),

    env.DB.prepare(`
      INSERT INTO lw_credit_logs(telegram_id,amount,reason)
      VALUES(?,?,?)
    `).bind(userId, amount, reason)
  ]);
}

async function finishWish(env, chatId, userId, data) {
  const isPremium = await premium(env, userId);
  let charged = false;

  if (!isPremium) {
    const result = await env.DB.prepare(`
      UPDATE users SET credits=credits-?
      WHERE telegram_id=?
      AND credits>=?
    `).bind(WISH_COST, userId, WISH_COST).run();

    if (!result.meta.changes) {
      await clearSession(env, userId);
      await msg(env, chatId, "❌ Credit যথেষ্ট নেই।");
      return;
    }

    charged = true;
  }

  const id = crypto.randomUUID().replace(/-/g, "");
  const now = Date.now();
  const expires = new Date(now + WISH_TTL_MS).toISOString();

  try {
    await env.DB.prepare(`
      INSERT INTO lw_wishes(
        id,telegram_id,type,sender,receiver,message,note,wa,
        photo_key,audio_key,created_at,expires_at
      )
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(
      id,
      userId,
      data.type,
      data.sender,
      data.receiver,
      data.message,
      data.note,
      data.wa || "",
      data.photo_key || null,
      data.audio_key || null,
      new Date(now).toISOString(),
      expires
    ).run();

    if (charged) {
      await env.DB.prepare(`
        INSERT INTO lw_credit_logs(telegram_id,amount,reason)
        VALUES(?,?,?)
      `).bind(userId, -WISH_COST, data.type + " wish").run();
    }

  } catch (error) {
    if (charged) {
      await refundCredits(
        env,
        userId,
        WISH_COST,
        "Wish creation refund"
      ).catch(refundError => {
        console.error("Credit refund failed:", refundError);
      });
    }

    if (data.photo_key && env.LOVE_WISH_ASSETS) {
      await env.LOVE_WISH_ASSETS.delete(data.photo_key).catch(() => {});
    }

    if (data.audio_key && env.LOVE_WISH_ASSETS) {
      await env.LOVE_WISH_ASSETS.delete(data.audio_key).catch(() => {});
    }

    throw error;
  }

  await clearSession(env, userId);

  const page = data.type === "love"
    ? (env.LOVE_PAGE_URL || "https://tehhjf.github.io/love-wish-bot/wish.html")
    : (env.BIRTHDAY_PAGE_URL || "https://tehhjf.github.io/love-wish-bot/wish.html");

  const link = page + "?id=" + id + "&type=" + data.type;

  await msg(
    env,
    chatId,
    "🎉 <b>তোমার " +
    (data.type === "love" ? "Love" : "Birthday") +
    " Wish তৈরি হয়েছে!</b>\n\n" +
    link +
    "\n\n⏳ লিংকটি ১৫ মিনিট কাজ করবে।",
    {
      reply_markup: {
        inline_keyboard: [[
          { text: "🔗 Wish Link খুলুন", url: link }
        ]]
      }
    }
  );
}

async function broadcast(env, adminChat, sourceChat, messageId) {
  const users = await env.DB.prepare(`
    SELECT telegram_id FROM users WHERE is_banned=0
  `).all();

  const total = users.results.length;
  let success = 0;
  let failed = 0;

  await msg(
    env,
    adminChat,
    "📢 Broadcast শুরু হয়েছে। মোট প্রাপক: " + total
  );

  for (const user of users.results) {
    try {
      await tg(env, "copyMessage", {
        chat_id: user.telegram_id,
        from_chat_id: sourceChat,
        message_id: messageId
      });
      success++;
    } catch (error) {
      failed++;
      console.error("Broadcast failed:", user.telegram_id, error.message);
    }

    await sleep(50);
  }

  await msg(
    env,
    adminChat,
    "📊 <b>Broadcast সম্পন্ন</b>\n\n" +
    "👥 মোট প্রাপক: " + total +
    "\n✅ সফল: " + success +
    "\n❌ ব্যর্থ: " + failed
  );
}

async function handleUpdate(update, env) {
  const updateId = update.update_id === undefined
    ? null
    : String(update.update_id);

  if (updateId) {
    const exists = await env.DB.prepare(`
      SELECT update_id FROM processed_updates WHERE update_id=?
    `).bind(updateId).first();

    if (exists) return;
  }

  await handleUpdateCore(update, env);

  if (updateId) {
    await env.DB.prepare(`
      INSERT OR IGNORE INTO processed_updates(update_id)
      VALUES(?)
    `).bind(updateId).run();
  }
}

async function handleUpdateCore(update, env) {
  if (update.callback_query) {
    const callback = update.callback_query;
    const uid = String(callback.from.id);
    const isAdmin = uid === String(env.ADMIN_ID);

    await tg(env, "answerCallbackQuery", {
      callback_query_id: callback.id
    });

    if (callback.data === "verify") {
      if (await member(env, uid)) {
        await applyPendingReferral(env, uid);

        await msg(
          env,
          callback.message.chat.id,
          "✅ Channel Join Verify হয়েছে। এখন /start দাও।",
          { reply_markup: keyboard(isAdmin) }
        );
      } else {
        await msg(
          env,
          callback.message.chat.id,
          "❌ এখনো Channel Join পাওয়া যায়নি।"
        );
      }
      return;
    }

    if (
      callback.data === "broadcast_yes" ||
      callback.data === "broadcast_no"
    ) {
      if (!isAdmin) return;

      const session = await getSession(env, uid);

      if (!session || session.step !== "broadcast_confirm") {
        await msg(
          env,
          callback.message.chat.id,
          "এই Broadcast Request আর সক্রিয় নেই।"
        );
        return;
      }

      if (callback.data === "broadcast_no") {
        await clearSession(env, uid);
        await msg(
          env,
          callback.message.chat.id,
          "❌ Broadcast বাতিল হয়েছে।",
          { reply_markup: keyboard(true) }
        );
        return;
      }

      const sourceChat = session.data.sourceChat;
      const messageId = session.data.messageId;

      await clearSession(env, uid);
      await broadcast(env, callback.message.chat.id, sourceChat, messageId);
      return;
    }

    return;
  }

  const message = update.message;

  if (!message?.chat?.id || !message.from) return;

  const chat = String(message.chat.id);
  const uid = String(message.from.id);
  const admin = uid === String(env.ADMIN_ID);
  const name = message.from.first_name || "বন্ধু";
  const username = message.from.username || "";
  const text = (message.text || message.caption || "").trim();

  await env.DB.prepare(`
    INSERT INTO users(telegram_id,username,first_name,credits)
    VALUES(?,?,?,?)
    ON CONFLICT(telegram_id) DO UPDATE SET
      username=excluded.username,
      first_name=excluded.first_name,
      last_seen=CURRENT_TIMESTAMP
  `).bind(uid, username, name, FREE_CREDITS).run();

  const user = await env.DB.prepare(`
    SELECT credits,is_banned FROM users WHERE telegram_id=?
  `).bind(uid).first();

  if (user?.is_banned) {
    await msg(env, chat, "⛔ তোমার অ্যাক্সেস বন্ধ।");
    return;
  }

  // Referral payload Channel Join-এর আগেই সংরক্ষণ।
  if (text.startsWith("/start")) {
    const ref = text.split(/\s+/)[1]?.replace(/^ref_/, "");

    if (ref && /^\d+$/.test(ref) && ref !== uid) {
      await savePendingReferral(env, uid, ref);
    }
  }

  if (admin && (text === "📢 সবাইকে মেসেজ" || text === "/broadcast")) {
    await saveSession(env, uid, "admin_broadcast", {});

    const count = await env.DB.prepare(`
      SELECT COUNT(*) AS n FROM users WHERE is_banned=0
    `).first();

    await msg(
      env,
      chat,
      "📢 <b>Broadcast Message</b>\n\n" +
      "মোট প্রাপক: " + count.n +
      "\n\nএখন যে Text/Photo/Video/Audio সবাইকে পাঠাতে চাও, সেটি পাঠাও।" +
      "\n\nবাতিল করতে /cancel লিখো।"
    );
    return;
  }

  if (admin && text === "👑 Admin Panel") {
    await adminMenu(env, chat);
    return;
  }

  if (admin && text === "📊 Statistics") {
    await adminCommand("/stats", chat, env);
    return;
  }

  if (admin && text === "🔙 Main Menu") {
    await msg(env, chat, "মূল মেনুতে ফিরে এসেছো।", {
      reply_markup: keyboard(true)
    });
    return;
  }

  const session = await getSession(env, uid);

  if (admin && session?.step === "admin_broadcast") {
    if (text === "/cancel") {
      await clearSession(env, uid);
      await msg(env, chat, "Broadcast বাতিল হয়েছে।", {
        reply_markup: keyboard(true)
      });
      return;
    }

    const supported =
      message.text ||
      message.photo ||
      message.video ||
      message.audio ||
      message.document ||
      message.voice ||
      message.animation ||
      message.video_note;

    if (!supported) {
      await msg(
        env,
        chat,
        "এই ধরনের মেসেজ কপি করা যাচ্ছে না। অন্য মেসেজ পাঠাও।"
      );
      return;
    }

    await saveSession(env, uid, "broadcast_confirm", {
      sourceChat: message.chat.id,
      messageId: message.message_id
    });

    const count = await env.DB.prepare(`
      SELECT COUNT(*) AS n FROM users WHERE is_banned=0
    `).first();

    await msg(
      env,
      chat,
      "📢 <b>Broadcast Confirmation</b>\n\n" +
      "এই মেসেজটি সব " + count.n +
      " জন Unbanned User-কে পাঠানো হবে।\n\nতুমি কি নিশ্চিত?",
      {
        reply_markup: {
          inline_keyboard: [
            [
              { text: "✅ হ্যাঁ, পাঠাও", callback_data: "broadcast_yes" },
              { text: "❌ বাতিল", callback_data: "broadcast_no" }
            ]
          ]
        }
      }
    );
    return;
  }

  if (admin && session?.step === "broadcast_confirm") {
    if (text === "/cancel") {
      await clearSession(env, uid);
      await msg(env, chat, "Broadcast বাতিল হয়েছে।", {
        reply_markup: keyboard(true)
      });
    } else {
      await msg(
        env,
        chat,
        "আগের Broadcast Confirmation সম্পন্ন করো অথবা /cancel লেখো।"
      );
    }
    return;
  }

  if (!admin && !(await member(env, uid))) {
    await msg(
      env,
      chat,
      "🔒 আগে আমাদের Channel Join করো, তারপর Verify করো।",
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "📢 JOIN CHANNEL", url: REQUIRED_CHANNEL_LINK }],
            [{ text: "✅ VERIFY JOIN", callback_data: "verify" }]
          ]
        }
      }
    );
    return;
  }

  if (text.startsWith("/start")) {
    if (await member(env, uid)) {
      await applyPendingReferral(env, uid);
    }

    const updatedUser = await env.DB.prepare(`
      SELECT credits FROM users WHERE telegram_id=?
    `).bind(uid).first();

    await msg(
      env,
      chat,
      "স্বাগতম " + esc(name) + "! 💖\n" +
      "তোমার Credit: " + (updatedUser?.credits ?? 0) +
      "\nপ্রতি Free Wish: ২ Credit। Premium-এ Unlimited Wish।",
      { reply_markup: keyboard(admin) }
    );
    return;
  }

  if (admin && text.startsWith("/")) {
    if (await adminCommand(text, chat, env)) return;
  }

  if (text === "/cancel") {
    await clearSession(env, uid);
    await msg(env, chat, "প্রক্রিয়া বাতিল হয়েছে।", {
      reply_markup: keyboard(admin)
    });
    return;
  }

  if (
    text === "❤️ LOVE WISH তৈরি" ||
    text === "🎂 BIRTHDAY WISH তৈরি"
  ) {
    await startWish(
      env,
      chat,
      uid,
      text.startsWith("❤️") ? "love" : "birthday"
    );
    return;
  }

  if (text === "💎 আমার ক্রেডিট") {
    const latest = await env.DB.prepare(`
      SELECT credits FROM users WHERE telegram_id=?
    `).bind(uid).first();

    await msg(
      env,
      chat,
      "💎 তোমার Credit: " + (latest?.credits ?? 0) +
      "\nPremium: " + (await premium(env, uid) ? "Active" : "Inactive")
    );
    return;
  }

  if (text === "💎 Premium") {
    const adminUsername = (env.ADMIN_USERNAME || "").replace(/^@/, "");
    const adminName = env.ADMIN_NAME || "Admin";

    await msg(
      env,
      chat,
      "💎 <b>Premium Packages</b>\n\n" +
      "৭ দিন — ৳৭০\n" +
      "৩০ দিন — ৳১২০\n" +
      "৬০ দিন — ৳২০০\n" +
      "৯০ দিন — ৳২৯০\n" +
      "৩৬৫ দিন — ৳৬০০\n\n" +
      "❤️ Love ও 🎂 Birthday—দুই ধরনের Wish Unlimited।\n\n" +
      "💳 পেমেন্ট ও Premium চালুর জন্য:\n" +
      "👑 Admin: " + esc(adminName) +
      "\nUsername: " + esc(adminUsername ? "@" + adminUsername : "সেট করা হয়নি"),
      {
        reply_markup: {
          inline_keyboard: adminUsername
            ? [[{
                text: "🆘 Admin-কে মেসেজ",
                url: "https://t.me/" + adminUsername
              }]]
            : []
        }
      }
    );
    return;
  }

  if (text === "👥 রেফার") {
    const me = await tg(env, "getMe", {});
    const count = await env.DB.prepare(`
      SELECT COUNT(*) AS n FROM referrals WHERE referrer_id=?
    `).bind(uid).first();

    await msg(
      env,
      chat,
      "👥 Referral Link:\nhttps://t.me/" +
      me.result.username +
      "?start=ref_" + uid +
      "\n\nসফল Referral-এ +২ Credit।\nমোট Referral: " + count.n
    );
    return;
  }

  if (text === "📋 আমার Wish") {
    const rows = await env.DB.prepare(`
      SELECT id,type,receiver,expires_at,response
      FROM lw_wishes
      WHERE telegram_id=?
      ORDER BY created_at DESC
      LIMIT 10
    `).bind(uid).all();

    if (!rows.results.length) {
      await msg(env, chat, "এখনো কোনো Wish তৈরি করোনি।");
      return;
    }

    await msg(
      env,
      chat,
      rows.results.map(w =>
        (w.type === "love" ? "❤️" : "🎂") +
        " " + esc(w.receiver) +
        " — " +
        (Date.parse(w.expires_at) > Date.now() ? "Active" : "Expired") +
        " — " + (w.response || "No response")
      ).join("\n")
    );
    return;
  }

  if (text === "🆘 সাপোর্ট") {
    const adminUsername = (env.ADMIN_USERNAME || "").replace(/^@/, "");
    const adminName = env.ADMIN_NAME || "Admin";

    await msg(
      env,
      chat,
      "🆘 <b>Support</b>\n" +
      "Admin: " + esc(adminName) +
      "\nUsername: " + esc(adminUsername ? "@" + adminUsername : "সেট করা হয়নি"),
      {
        reply_markup: {
          inline_keyboard: adminUsername
            ? [[{
                text: "Admin-কে মেসেজ",
                url: "https://t.me/" + adminUsername
              }]]
            : []
        }
      }
    );
    return;
  }

  const currentSession = await getSession(env, uid);

  if (!currentSession) {
    await msg(env, chat, "মেনু থেকে একটি অপশন বেছে নাও।", {
      reply_markup: keyboard(admin)
    });
    return;
  }

  const data = currentSession.data;

  if (currentSession.step === "sender") {
    if (!text) {
      await msg(env, chat, "Sender Name লিখে পাঠাও।");
      return;
    }

    data.sender = text.slice(0, 80);
    await saveSession(env, uid, "receiver", data);
    await msg(env, chat, "যার জন্য Wish তৈরি করবে তার নাম পাঠাও।");
    return;
  }

  if (currentSession.step === "receiver") {
    if (!text) {
      await msg(env, chat, "Receiver Name লিখে পাঠাও।");
      return;
    }

    data.receiver = text.slice(0, 80);
    await saveSession(env, uid, "message", data);
    await msg(env, chat, "তোমার চিঠি বা Birthday Message পাঠাও।");
    return;
  }

  if (currentSession.step === "message") {
    if (!text) {
      await msg(env, chat, "Message লিখে পাঠাও।");
      return;
    }

    data.message = text.slice(0, 3000);
    await saveSession(env, uid, "note", data);

    await msg(
      env,
      chat,
      data.type === "love"
        ? "Proposal Note পাঠাও (না থাকলে skip লিখো)।"
        : "Birthday Special Note পাঠাও (না থাকলে skip লিখো)।"
    );
    return;
  }

  if (currentSession.step === "note") {
    data.note = text.toLowerCase() === "skip"
      ? ""
      : text.slice(0, 1500);

    await saveSession(env, uid, "wa", data);
    await msg(env, chat, "WhatsApp Number পাঠাও (না থাকলে skip লিখো)।");
    return;
  }

  if (currentSession.step === "wa") {
    data.wa = text.toLowerCase() === "skip"
      ? ""
      : text.slice(0, 30);

    await saveSession(env, uid, "photo", data);
    await msg(
      env,
      chat,
      "🖼️ Profile Photo পাঠাও (Photo অথবা Image Document), অথবা skip লিখো।"
    );
    return;
  }

  if (currentSession.step === "photo") {
    const media = getMedia(message);

    if (media?.kind === "photo") {
      try {
        data.photo_key = await downloadTelegramAsset(
          env,
          media.file_id,
          uid,
          "photo",
          media.mime
        );
      } catch (error) {
        await msg(
          env,
          chat,
          "ছবি আপলোড হয়নি: " + esc(error.message) +
          "\nআবার পাঠাও অথবা skip লিখো।"
        );
        return;
      }
    } else if (text.toLowerCase() !== "skip") {
      await msg(env, chat, "🖼️ Image Photo/Document পাঠাও অথবা skip লিখো।");
      return;
    }

    await saveSession(env, uid, "audio", data);
    await msg(
      env,
      chat,
      "🎵 সম্পূর্ণ গান/অডিও পাঠাও (Audio অথবা Audio Document), অথবা skip লিখো।"
    );
    return;
  }

  if (currentSession.step === "audio") {
    const media = getMedia(message);

    if (media?.kind === "audio") {
      try {
        data.audio_key = await downloadTelegramAsset(
          env,
          media.file_id,
          uid,
          "audio",
          media.mime
        );
      } catch (error) {
        await msg(
          env,
          chat,
          "অডিও আপলোড হয়নি: " + esc(error.message) +
          "\nআবার পাঠাও অথবা skip লিখো।"
        );
        return;
      }
    } else if (text.toLowerCase() !== "skip") {
      await msg(
        env,
        chat,
        "🎵 Audio/MP3/M4A/WAV ফাইল হিসেবে পাঠাও অথবা skip লিখো।"
      );
      return;
    }

    await finishWish(env, chat, uid, data);
    return;
  }
}

async function adminMenu(env, chat) {
  const users = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM users"
  ).first();

  const adminName = env.ADMIN_NAME || "Admin";
  const adminUsername = (env.ADMIN_USERNAME || "").replace(/^@/, "");

  await msg(
    env,
    chat,
    "👑 <b>ADMIN PANEL</b>\n\n" +
    "👤 Admin: " + esc(adminName) +
    "\nUsername: " + esc(adminUsername ? "@" + adminUsername : "সেট করা হয়নি") +
    "\n👥 মোট User: " + users.n +
    "\n\n📊 /stats\n" +
    "👤 /user ID\n" +
    "➕ /addcredits ID AMOUNT\n" +
    "🚫 /ban ID\n" +
    "✅ /unban ID\n" +
    "💎 /sub ID DAYS\n" +
    "🔎 /subcheck ID\n" +
    "📢 /broadcast",
    {
      reply_markup: {
        keyboard: [
          [{ text: "📢 সবাইকে মেসেজ" }],
          [{ text: "📊 Statistics" }, { text: "🔙 Main Menu" }]
        ],
        resize_keyboard: true
      }
    }
  );
}

async function adminCommand(text, chat, env) {
  const parts = text.trim().split(/\s+/);
  const command = parts[0].split("@")[0];

  if (command === "/admin") {
    await adminMenu(env, chat);
    return true;
  }

  if (command === "/stats") {
    const count = async query =>
      (await env.DB.prepare(query).first())?.n || 0;

    await msg(
      env,
      chat,
      "📊 <b>BOT STATS</b>\n\n" +
      "👥 Users: " + await count("SELECT COUNT(*) n FROM users") +
      "\n🚫 Banned: " + await count("SELECT COUNT(*) n FROM users WHERE is_banned=1") +
      "\n🎁 All Wish: " + await count("SELECT COUNT(*) n FROM lw_wishes") +
      "\n❤️ Love: " + await count("SELECT COUNT(*) n FROM lw_wishes WHERE type='love'") +
      "\n🎂 Birthday: " + await count("SELECT COUNT(*) n FROM lw_wishes WHERE type='birthday'") +
      "\n👥 Referral: " + await count("SELECT COUNT(*) n FROM referrals") +
      "\n💎 Active Premium: " +
      await count("SELECT COUNT(*) n FROM lw_subscriptions WHERE julianday(expires_at)>julianday('now')")
    );
    return true;
  }

  if (command === "/user") {
    const user = await env.DB.prepare(`
      SELECT * FROM users WHERE telegram_id=?
    `).bind(parts[1] || "").first();

    await msg(
      env,
      chat,
      user
        ? "🆔 ID: " + user.telegram_id +
          "\n👤 Name: " + esc(user.first_name) +
          "\nUsername: @" + esc(user.username || "none") +
          "\n💎 Credit: " + user.credits +
          "\nBanned: " + user.is_banned
        : "User not found"
    );
    return true;
  }

  if (command === "/addcredits") {
    const amount = Number(parts[2]);

    if (
      !/^\d+$/.test(parts[1] || "") ||
      !Number.isInteger(amount) ||
      amount < 1
    ) {
      await msg(env, chat, "/addcredits USER_ID AMOUNT");
      return true;
    }

    const result = await env.DB.prepare(`
      UPDATE users SET credits=credits+?
      WHERE telegram_id=?
    `).bind(amount, parts[1]).run();

    if (result.meta.changes) {
      await env.DB.prepare(`
        INSERT INTO lw_credit_logs(telegram_id,amount,reason)
        VALUES(?,?,?)
      `).bind(parts[1], amount, "Admin grant").run();
    }

    await msg(
      env,
      chat,
      result.meta.changes
        ? "✅ Credit যোগ হয়েছে।"
        : "❌ User পাওয়া যায়নি।"
    );
    return true;
  }

  if (command === "/ban" || command === "/unban") {
    const result = await env.DB.prepare(`
      UPDATE users SET is_banned=?
      WHERE telegram_id=?
    `).bind(command === "/ban" ? 1 : 0, parts[1] || "").run();

    await msg(
      env,
      chat,
      result.meta.changes
        ? "✅ আপডেট হয়েছে।"
        : "❌ User পাওয়া যায়নি।"
    );
    return true;
  }

  if (command === "/sub") {
    const days = Number(parts[2]);

    if (
      !/^\d+$/.test(parts[1] || "") ||
      !Object.keys(PREMIUM_PACKAGES).includes(String(days))
    ) {
      await msg(env, chat, "/sub USER_ID DAYS (7,30,60,90,365)");
      return true;
    }

    const old = await env.DB.prepare(`
      SELECT expires_at FROM lw_subscriptions
      WHERE telegram_id=?
    `).bind(parts[1]).first();

    const oldExpiry = old ? Date.parse(old.expires_at) : 0;
    const base = Math.max(
      Date.now(),
      Number.isFinite(oldExpiry) ? oldExpiry : 0
    );
    const expiry = new Date(base + days * 86400000).toISOString();

    await env.DB.prepare(`
      INSERT INTO lw_subscriptions(telegram_id,expires_at)
      VALUES(?,?)
      ON CONFLICT(telegram_id) DO UPDATE SET
        expires_at=excluded.expires_at,
        updated_at=CURRENT_TIMESTAMP
    `).bind(parts[1], expiry).run();

    await msg(
      env,
      chat,
      "💎 Premium চালু হয়েছে। মেয়াদ: " + expiry
    );
    return true;
  }

  if (command === "/subcheck") {
    const subscription = await env.DB.prepare(`
      SELECT expires_at FROM lw_subscriptions
      WHERE telegram_id=?
      AND julianday(expires_at)>julianday('now')
    `).bind(parts[1] || "").first();

    await msg(
      env,
      chat,
      subscription
        ? "💎 Premium Active: " + subscription.expires_at
        : "Premium নেই/মেয়াদ শেষ"
    );
    return true;
  }

  if (command === "/broadcast") {
    await saveSession(env, chat, "admin_broadcast", {});

    const count = await env.DB.prepare(`
      SELECT COUNT(*) AS n FROM users WHERE is_banned=0
    `).first();

    await msg(
      env,
      chat,
      "📢 Broadcast-এর জন্য Text/Photo/Video/Audio পাঠাও। মোট প্রাপক: " +
      count.n
    );
    return true;
  }

  return false;
}
