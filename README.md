# GeeChat 💬🎮

**Connect. Chat. Belong. Play.** — a complete, production-ready real-time messaging **and multiplayer gaming platform** with a premium glassmorphic interface. Pure HTML5, CSS3 and vanilla JavaScript (ES modules). No frameworks, no backend servers — everything runs on Firebase client SDKs, Firestore listeners and Realtime Database presence.

![GeeChat](icon-192.png)

---

## ✨ What's inside

| Area | What's included |
| --- | --- |
| **Real-time messaging** | Private 1:1 chats and group chats, live sync, delivery + read receipts, typing indicators, online / last-seen presence, offline outbox |
| **GIFs & stickers** | Trending, search, categories and recents for GIFs **and** stickers, powered by the Klipy API — the credential lives in Firestore (`system_config/klipy`), streams to clients live and is rotated in the admin panel. Never stored in source code. |
| **Social** | Username discovery, full friend-request lifecycle (pending / accepted / declined / cancelled), blocking, reporting — and **private chats require an accepted friendship** (enforced in the security rules, not just the UI) |
| **Groups** | Create groups, invite members, approval-required invitations, admins, promote/demote, public groups in Discover, join requests |
| **Interactive** | Polls (single/multiple, expiry, anonymous, live results) and quizzes (builder, timer, scoring) |
| **Games hub** | Carousel homepage with featured/community libraries: **Chess** (full rules — castling, en passant, promotion, checkmate/stalemate/draws), **Tic Tac Toe** and **Connect 4** — each with Easy/Medium/Hard AI and real online multiplayer |
| **Global multiplayer** | Quick match (random players), public rooms, private rooms with codes, friend invitations, best-of-1/3/5 series, live turn timers, rematch, forfeit, disconnect handling, transactional turn validation, in-game chat with quick reactions |
| **Game creation** | Upload a ZIP (unpacked in the browser), individual files, or paste code — dark editor with line numbers + syntax highlighting, live sandboxed preview, thumbnails, categories, drafts and **submit-for-approval** pipeline |
| **Administration** | Verified-admin console: approve / reject / suspend / restore / delete games, review reports, configure the media service, platform statistics |
| **Game sharing** | Dedicated Games button in the composer sends rich game cards (thumbnail, creator, description, Play Now) with real room invitations — never plain text |
| **Stats** | Gaming profiles (games, wins, losses, win rate, streaks, favourite game) derived from immutable match records, plus per-game leaderboards |
| **Notifications** | Real-time notification centre + web push via FCM: requests, invitations, matchmaking, results, rematches, approvals and moderation |
| **PWA** | Installable, offline app shell, cached assets, update prompts, fully responsive from 320 px phones to desktops |
| **Themes** | Light & dark glassmorphic themes with automatic day/night switching |

---

## 🚀 Quick start (local)

```bash
npx serve .            # or: python3 -m http.server 8080
# open http://localhost:8080
```

> Service workers and Google sign-in require `http://localhost` or HTTPS — opening `index.html` via `file://` will not work.

The Firebase project configuration ships in `firebase.js`. Local emulator testing: append `?emulator=1`.

---

## 🔧 Deployment guide

### 1. Deploy security rules + indexes (required!)

```bash
npm i -g firebase-tools
firebase login
firebase use <project-id>
firebase deploy --only firestore:rules,firestore:indexes,database
```

- `firestore.rules` — conversations (membership + **friendship-gated DMs**), messages, games library, submissions, rooms (turn/identity integrity), match records (write-once), leaderboards, notifications, reports and the admin-only `system_config` documents.
- `firestore.indexes.json` — all composite indexes used by the games platform.
- `database.rules.json` — Realtime Database presence for game rooms.

### 2. Hosting

```bash
firebase deploy --only hosting
```

`firebase.json` already points at this folder, adds cache headers and excludes rules/docs from hosting.

### 3. The media (Klipy) credential

The GIF/sticker API key is **not** in any source file. After deploying:

1. Sign in as the administrator.
2. Open **Admin → Media service** and paste the key once.
3. It is written to `system_config/klipy` and every open client picks it up instantly (live listener — no refresh).

> Honesty note: browsers call Klipy directly, so the key is inspectable at runtime by any user of the web app. Apply Klipy's domain restrictions and usage quotas; the credential is rotated any time from the same admin screen.

### 4. Administrator access

The administrator is the **verified** account `danielgiobari644@gmail.com` (authorization comes from the auth token's email + verified flag — never from editable profile data). Additional admin emails can be added to `system_config/admins` (writable only by the primary admin). The Admin nav item appears only for verified admins.

### 5. Optional Cloud Functions

`functions.js` contains the two trusted cloud functions (quiz score recomputation + FCM web push). To deploy them, place it in a `functions/` package (with a `package.json` depending on `firebase-functions` + `firebase-admin`) and run `firebase deploy --only functions`. The app degrades gracefully without them (client-side scoring fallback, in-app notifications still work).

---

## 🎮 Games platform notes

- **Match integrity** — every move lands through a Firestore transaction that re-checks the authoritative room state; scores are written only inside the same transaction that creates the immutable `gameMatches/{roomId}_{matchNo}` record. Match results cannot be edited afterwards by anyone.
- **Leaderboards** are refreshed from real match records, not hand-edited counters; a player can only ever write their own leaderboard entry.
- **Community games** run in a sandboxed iframe (`allow-scripts` only) — no access to GeeChat, its auth tokens, or Firebase. Project size is capped (≈800 KB) to fit one Firestore document; keep images tiny or host large assets externally.
- **Turn timers** use per-turn deadlines with an RTDB clock-offset correction; a stalled opponent forfeits the round automatically.
- **Open-rooms browser** — the hub lists every public waiting room live (game, host, best-of, code) with one-tap Join, plus join-by-code; private rooms stay discoverable for 2 hours while they wait.
- **Admin game control** — the admin can edit any game's title, description, category, thumbnail, modes, language, source code and build files in place, and delete any game or submission (published copies included).

---

## 🗂 Data model

```
users/{uid}                       profiles + public gaming stats
usernames/{name}                  case-insensitive username reservations
userSettings/{uid}                theme + notification prefs
friendships/{uidA_uidB}           accepted friendships (sorted-pair ids)
friendRequests/{id}               pending | accepted | declined | cancelled
blocks/{blocker_blocked}          block list
conversations/{id}                dm | group (+ discoverable public groups)
conversations/{id}/messages/{mid} text · image · video · audio · file · gif · sticker · game_share · poll · quiz
games/{gameId}                    approved games library
gameSubmissions/{id}              draft → pending → approved/rejected/suspended
gameRooms/{roomId}                waiting | active | finished | abandoned (+ live engine state)
gameRooms/{roomId}/messages/{mid} in-game chat
gameInvitations/{id}              chat invitations → real rooms
gameMatches/{matchId}             immutable match results (+ moves/{moveId})
leaderboard/{game_uid}            derived leaderboard entries
notifications/{id}                notification centre
reports/{id}                      moderation queue (admin-readable)
system_config/klipy · /admins     live configuration (admin-writable)
```

## 🧩 Project layout (flat by design)

```
index.html · styles.css · manifest.json · firebase.json
firebase.js (init) · store.js (state + bus) · ui.js (widgets)
auth.js · database.js (chats/friends data) · chat.js · media.js · klipy.js
groups.js · friends.js · notifications.js · profile.js · settings.js
gamesdb.js (games data) · games.js (hub) · gameplay.js (match screen)
gameshare.js (composer panel) · creator.js (create + sandbox) · admin.js
engine-ttt.js · engine-c4.js · engine-chess.js (pure game engines)
functions.js (optional Cloud Functions source)
firestore.rules · firestore.indexes.json · database.rules.json
sw.js · firebase-messaging-sw.js · lucide.min.js · icons
```

---

## 🛡 Security & privacy

- All real security comes from Firebase Authentication + the deployed security rules; the client is never trusted.
- Private conversations are gated by **accepted friendship** in the rules; the UI shows *“Send a friend request and wait for it to be accepted before starting a conversation.”*
- The administrator identity uses the verified auth-token email — not a user-editable field.
- Production assets are minified, logs stripped and source maps disabled; right-click/devtools deterrents are intentionally **not** used so accessibility and normal browsing stay intact.
- Match results, leaderboard entries and report contents are validated server-side by the rules.

## 🩺 Troubleshooting

> **Deploy the whole folder every time.** Mixing files from different builds (e.g. new `chat.js` with an old `database.js`) breaks Firestore paths and module APIs — the app version guard forces one clean reload per release, but it can only swap files your hosting actually serves.

| Symptom | Fix |
| --- | --- |
| Old screens/bugs reappear after an update | The app self-heals: `index.html` carries a build marker and forces one reload when the JS bundle is stale. If you ever see a loop, clear the site data once. |
| Chat list / notifications / game library empty | Deploy `firestore.indexes.json` for best performance — the app now **auto-falls back** to index-free queries either way, so features work without them. |
| Discover says search is blocked | Redeploy `firestore.rules`; sign out/in once so the token refreshes |
| GIF picker says "not configured" | Add the key in **Admin → Media service**, then press **Test connection** |
| Admin nav hidden | Sign in with the verified admin email (email verification required) |
| Moves not accepted | Ensure the room is `active`, it's your turn, and the rules were deployed |
| Room code says "no open room" | Codes are valid while the room is waiting (2-hour window); the host must still be in the room |
| Push notifications silent | Deploy the Cloud Functions and set the web-push certificate (see `firebase-messaging-sw.js`) |
| Leaving a game | Back button (top-right) or **Escape** — the hub's back button returns to GeeChat |
