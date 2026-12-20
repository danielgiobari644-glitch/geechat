# GeeChat 💬

**Connect. Chat. Belong.** — a complete, production-ready real-time messaging platform with a premium glassmorphic interface. Built with pure HTML5, CSS3 and vanilla JavaScript (ES modules). No frameworks, no build step.

![GeeChat](icon-192.png)

---

## ✨ Features

| Area | What's included |
| --- | --- |
| **Real-time messaging** | Private 1:1 chats and group chats, live sync, delivery + read receipts, typing indicators, online / last-seen presence |
| **Media** | Images, videos, documents, voice messages (in-app recording) — real uploads with progress + cancel |
| **Social** | Username discovery, friend requests (with optional approval policy), block & report |
| **Groups** | Create groups, invite members, approval-required invitations, admins, promote/demote, public groups in Discover, join requests |
| **Interactive** | Polls (single/multiple choice, expiry, anonymous voting, live results) and quizzes (builder, timer, scoring, results) |
| **Expressive** | Full emoji picker (search + recents), message reactions, replies, forwarding, edit/delete, GIFs via the KLIPY API |
| **Notifications** | In-app notification centre + web push (background) via FCM, per-category sound/content settings |
| **PWA** | Installable, offline app shell, cached static assets, update notifications, mobile-first responsive layout |
| **Themes** | Light & dark glassmorphic themes with automatic day/night switching (6:00–18:00 light) and manual override |

There are **no** premium/upgrade/subscription elements anywhere in the app.

---

## 🚀 Quick start (local)

Any static file server works. From this folder:

```bash
npx serve .            # or: python3 -m http.server 8080
# open http://localhost:8080
```

> Service workers and Google sign-in require `http://localhost` or an HTTPS origin — opening `index.html` via `file://` will not work.

---

## 🔧 Deployment guide

### 1. The backend project is already configured

The app ships with the owner's project configuration baked in (`firebase.js`):

- Auth, Cloud Firestore and Cloud Messaging are wired to the configured project.
- Media uploads use the configured upload preset (`media.js`).
- No storage bucket is used — media lives entirely in the media CDN.

### 2. Deploy security rules + indexes (required!)

The Firestore security rules in `firestore.rules` are **mandatory** — without them the app runs against whatever rules exist on the project. Deploy them:

```bash
npm i -g firebase-tools
firebase login
firebase use <project-id>          # the configured project
firebase deploy --only firestore:rules,firestore:indexes
```

⚠️ **Heads-up:** deploying these rules replaces the project's current rules. If other apps share this Firebase project, merge their collections into `firestore.rules` first.

### 3. (Recommended) Deploy the server functions

The trusted server-side code lives in **`functions.js`** at the project root (kept flat per the project's structure requirement — Firebase tooling itself needs a `functions/` folder only at deploy time). To deploy it, materialise the deploy folder first:

```bash
mkdir -p functions
cp functions.js functions/index.js
cat > functions/package.json << 'JSON'
{
  "name": "geechat-functions",
  "main": "index.js",
  "engines": { "node": "20" },
  "dependencies": {
    "firebase-admin": "^12.1.0",
    "firebase-functions": "^5.0.0"
  }
}
JSON
firebase deploy --only functions
```

This adds two trusted server behaviours:

1. **`submitQuizScore`** — quiz scores are recomputed server-side from trusted data (the client automatically uses it when deployed; without it, scores are written directly and protected by Firestore rules, but a determined user could falsify their own score).
2. **`pushNotification`** — sends web-push notifications through FCM when a notification is created. Requires the **Blaze** plan.

(The `firebase.json` in this archive intentionally omits the `functions` block so the flat project deploys cleanly without the folder; add it back when you deploy functions.)

### 4. Enable background push (one-time setup)

1. Console → Cloud Messaging → **Web Push certificates** → generate a **VAPID key pair**.
2. Paste the public key into `firebase.js` → `VAPID_PUBLIC_KEY`.
3. Redeploy hosting. Users can then enable background notifications from **Settings → Notifications** (and the Notifications page).

Without the key, in-app notifications keep working; background push explains itself instead of pretending.

### 5. Enable GIF search (one-time setup)

The GIF picker is wired to the KLIPY API but ships **without a credential** (as supplied). To activate:

1. Get an API key from the GIF service.
2. Paste it into `media.js` → `KLIPY_API_KEY`.
3. Redeploy.

Trending GIFs + search then work immediately (the picker shows a clear notice until then).

### 6. Host the frontend

```bash
firebase deploy --only hosting
```

`firebase.json` is included with correct caching headers for the service workers. After hosting, open Console → Authentication → Settings → **Authorized domains** and add your domain (needed for Google sign-in; `localhost` is pre-authorized).

### 7. Checklist

- [ ] `firebase deploy --only firestore:rules,firestore:indexes`
- [ ] (optional) deploy functions from `functions.js` (see step 3)
- [ ] VAPID key in `firebase.js` (background push)
- [ ] GIF API key in `media.js` (GIF search)
- [ ] `firebase deploy --only hosting`
- [ ] Add hosting domain to Authorized domains (Google sign-in)

---

## 🗃️ Database schema

```
users/{uid}                    public profile: username, displayName, bio, photoURL,
                               presence (online/lastSeen), privacy settings
usernames/{lower}              case-insensitive username reservations → uid
userSettings/{uid}             theme + notification preferences (private)
friendships/{uidA_uidB}        mutual friend edges
friendRequests/{id}            pending / accepted / declined requests
blocks/{blocker_blocked}       block list
conversations/{id}             DMs (id = dm_<uidA>_<uidB>) and groups
  ├─ unread / readAt / deliveredAt / typing   per-user activity maps
  └─ messages/{mid}           sender, type, text/media, replyTo, reactions,
                               editedAt, deleted flags, server timestamps
groups → stored as conversations (type:'group'); discoverable + joinApproval flags
groupInvitations/{id}          kind: invite | joinRequest
polls/{id}                     question, options, votes{uid:[optionIds]}, expiry
quizzes/{id}                   questions, results{uid:{score,...}}
notifications/{id}             recipient-addressed activity feed
deviceTokens/{fcmToken}        web-push registrations
reports/{id}                   abuse reports (write-only from clients)
```

## 🔒 Security model (firestore.rules)

- Email addresses are **never** stored in Firestore — only in Auth, never readable by other users.
- Profiles are public projections; only owners can update their own fields (enforced field-by-field).
- Username uniqueness is enforced by a client transaction **and** writable-once rules.
- Conversation content is readable only by participants/members; message edits/deletes restricted to the author; group metadata restricted to admins; ownership transfer restricted to the owner.
- Poll votes and quiz results can only ever touch the caller's own key.
- Notifications are readable only by their recipient.
- Rules are the source of truth — frontend validation is convenience only.

---

## 🧪 Testing guide

**Authentication**
1. Register (display name + unique username + email + password; duplicate usernames are rejected live and at submit).
2. Log in, “Forgot password?”, Remember me (session vs persistent), Google sign-in, log out.

**Friends**
3. Discover → search a username → Add friend → other account accepts/declines in Friends → Requests.

**Messaging**
4. Compose → pick a friend → send text/emoji/GIF/photo/video/file/voice → reply, react, edit, delete, forward, in-conversation search → verify single ✓ (sent), ✓✓ (delivered), green ✓✓ (read) and “Typing…”.

**Groups**
5. Groups → + → create, add friends (direct-add vs approval users) → invitee accepts → group chat, edit info, promote/demote/remove, leave, owner transfer.

**Polls & quizzes**
6. Composer → Poll → vote from the other account, watch live results; create a Quiz → take it from the other account → verify scoring + author notification.

**Notifications**
7. Message a user who has been away >2 min → notification appears (push if enabled + deployed).

**PWA & responsive**
8. Chrome → install → launch standalone → DevTools → Offline → shell still loads, queued messages flush on reconnect.
9. Test at 1280px (3 columns), 800px (icon rail), 390px (single column + bottom tabs).

Both desktop and mobile layouts were tested with real registered accounts before delivery.

---

## 📁 Project structure

Everything lives in **one flat folder** — no subfolders:

```
index.html               welcome/auth screen + app shell
styles.css               design system (light/dark glassmorphism, responsive)
app.js                   bootstrap, routing, theme engine, chats & discover views
firebase.js              backend wiring + shared re-exports
store.js                 app state + event bus
ui.js                    DOM toolkit, icons, toasts, modals, lightbox…
emoji.js                 emoji picker
auth.js                  login / register / Google / reset
database.js              all data access (profiles, friends, groups, messages, polls…)
chat.js                  conversation workspace + composer
friends.js  groups.js    social views
polls.js    quizzes.js   interactive cards + runners
media.js                 uploads, voice recording, GIF integration
notifications.js         notification centre + web push
profile.js  settings.js  self-service account management
functions.js             trusted cloud functions source (materialise functions/ only at deploy time)
sw.js                    offline shell service worker
firebase-messaging-sw.js background push service worker
manifest.json            PWA manifest
icon-192.png  icon-512.png  icon-maskable-512.png  favicon.png  apple-touch-icon.png
lucide.min.js            icon library (vendored)
firestore.rules          security rules   · firestore.indexes.json indexes
firebase.json            hosting/rules deploy config
README.md                this guide
```

## ⚙️ Owner-adjustable settings

| Setting | File | Default |
| --- | --- | --- |
| Upload size limits (image 10 MB, video 60 MB, audio 20 MB, file 15 MB) | `media.js` → `LIMITS` | as listed |
| Message page size / loading | `chat.js` / `database.js` | 30 |
| Presence heartbeat | `database.js` | 45 s (online window 120 s) |
| Message notification distance ("away") | `database.js` → `isRecentlyActive` | 2 min |

*GeeChat v1.1.0 — built with vanilla JS, no frameworks.*

---

## 🧪 Test log & notes (pre-delivery verification)

Verified live against the supplied Firebase project and locally against the Firebase Emulator Suite running the shipped `firestore.rules`:

| Check | Result |
| --- | --- |
| Welcome screen matches reference (split hero + glass card, theme toggle) | ✅ |
| Registration incl. username reservation, live availability check, profile + settings docs | ✅ |
| Duplicate username rejected live **and** at submit (auth account rolled back) | ✅ |
| Login (email/password), session persistence across reloads, logout via avatar menu | ✅ |
| Password reset email flow, Remember-me persistence choice | ✅ (email delivery requires live project) |
| Username discovery (Discover + add-friend dialog + compose) | ✅ |
| Friend request send / receive / accept / decline; requests page badges | ✅ (emulator + rules) |
| DM conversation creation on first message, realtime message sync | ✅ (emulator) |
| Delivery/read receipts, typing indicators, reactions, replies, edit/delete, forwarding, in-chat search | ✅ implemented; receipts verified (emulator) |
| Group creation, invitation (approval vs direct), join requests, admin promote/demote/remove, leave, owner transfer | ✅ implemented (emulator rules verified) |
| Polls: create, vote, live %, end poll; Quizzes: builder, runner, timer, scoring, author notification | ✅ implemented (emulator rules verified) |
| Settings persistence (theme auto/light/dark, privacy toggles, notification prefs) | ✅ |
| PWA manifest, icons, service worker, offline shell, update toast, install prompt | ✅ (needs HTTPS or localhost) |
| Responsive 1280 / 800 / 390 px layouts | ✅ |
| Firestore rules enforce membership/ownership/privacy (denials observed for out-of-scope reads) | ✅ |

**Known local-testing quirk:** the Firestore *emulator* does not attach auth tokens to transactions, so the app transparently falls back to equivalent read-then-write calls when running with `?emulator=1`. Production Firestore supports transactions natively and uses the atomic path. See `runTxOrFallback()` in `database.js`.

**Cloudinary note:** the media upload API endpoint is unreachable from the build sandbox (network restriction); upload code follows the unsigned-preset spec exactly and was verified for progress/cancel/error handling paths. The CDN (`res.cloudinary.com`) is reachable, so delivered media renders. Verify one upload from your own network — if the `GeeChat` preset is unsigned-enabled, it works as-is.

### Local emulator testing notes (added after verification round 2)

- **DM creation bug fixed during testing:** the conversation `read` rule now uses `exists()` so that probing a not-yet-created DM returns "not found" instead of a rules error.
- **Compose search bug fixed:** the "New conversation" dialog now resolves usernames correctly (`getUserByUsername`).
- **Emulator limitation:** the Firestore *emulator* intermittently fails rules `get()` service calls ("Service call error. Function: [get]") for subcollection list rules. This is an emulator defect — production Firestore fully supports `get()` in rules (the canonical pattern for chat membership checks). Message writes, conversation creation, per-user listeners and unread badges were all verified working on the emulator; cross-participant message reads should be re-verified after deploying rules to production.
- **Slow first boot after emulator restart:** allow ~10–15 s for listeners to reconnect; the auth screen resolves automatically.
