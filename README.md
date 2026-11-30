# LOVE WISH PREMIUM BOT — starter backend

This is the first backend scaffold for Cloudflare Workers + Telegram Bot.
It uses Cloudflare D1 for bot accounts, credits, referrals and usage counts.
Your existing wish pages can continue using Firebase Realtime Database for wish content.

## Included now

- Telegram webhook receiver
- `/start` with 10 starter credits for each new user
- Referral link; 2 credits for a successful first-time referral
- `/credits` and the Bengali credit menu
- Admin `/stats`, `/user`, `/addcredits`, `/ban`, `/unban`
- Duplicate Telegram update protection
- A Worker health endpoint

## Important: not yet connected to your Wish HTML

The Love Wish and Birthday Wish HTML pages still need integration:
1. Open the app from a Telegram Mini App button.
2. Verify Telegram `initData` on the Worker.
3. Charge 2 credits atomically in D1 before creating a wish.
4. Save `creatorTelegramId` with each Firebase wish.
5. Send a notification to the creator when the recipient replies.

Do not publish the bot token in HTML, GitHub, screenshots, or chat.

## 1. Create D1 database

In Cloudflare dashboard:
Workers & Pages → D1 SQL Database → Create database
Name: `love-wish-premium-db`

Copy its database ID and replace `PASTE_YOUR_D1_DATABASE_ID_HERE` in `wrangler.toml`.

Open the D1 database → Console → paste the complete contents of `schema.sql` → Execute.

## 2. Add Worker secrets

After the Worker is created, add these under Settings → Variables and Secrets:

- `BOT_TOKEN` (Secret): a NEW token from BotFather. Revoke the token previously shared in chat first.
- `ADMIN_ID` (Text): your Telegram numeric admin ID.
- `ADMIN_USERNAME` (Text): your admin username without the @, e.g. `Username_Emon`.
- `WEBHOOK_SECRET` (Secret): a random string, 20+ characters.
- `SETUP_KEY` (Secret): another random string, 20+ characters.

Never put the token in this repository.

## 3. Deploy

Install dependencies on a computer or use Cloudflare's dashboard workflow:
`npm install`
`npx wrangler deploy`

The repository is configured for a Worker, not a static Pages site.

## 4. Set webhook

After deploy, open:
`https://YOUR-WORKER.workers.dev/set-webhook?key=YOUR_SETUP_KEY`

Replace both placeholders. The response should contain `"ok": true`.

## 5. Test

Open your Telegram bot and send `/start`, then `/credits` and `/refer`.
As admin, try `/admin` and `/stats`.

## Admin commands

- `/stats`
- `/user TELEGRAM_USER_ID`
- `/addcredits TELEGRAM_USER_ID AMOUNT`
- `/ban TELEGRAM_USER_ID`
- `/unban TELEGRAM_USER_ID`

A user must send `/start` before the admin can look them up or grant credits.

## Capacity and reliability

Workers can handle concurrent requests, but no free hosting service can promise every reply in exactly one second or unlimited 24/7 capacity. D1 and Telegram also have usage/rate limits. Monitor Cloudflare usage.
