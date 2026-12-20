/* GeeChat — Cloud Functions (server-side, trusted)
   1. submitQuizScore  — recomputes quiz scores from trusted data so
      participants can't write their own scores.
   2. sendNotificationOnMessage — Firestore trigger: sends web push
      notifications through FCM when a message/notification is created,
      keeping all privileged credentials server-side.

   Deploy:  firebase deploy --only functions
   Requires the " Blaze " plan for FCM web-push delivery. */

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const logger = require("firebase-functions/logger");

admin.initializeApp();
const db = admin.firestore();
const fcm = admin.messaging();

/* ── 1. Trusted quiz scoring ───────────────────────────────────────── */
exports.submitQuizScore = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Sign in first.");

  const { quizId, answers } = request.data || {};
  if (!quizId || !Array.isArray(answers)) {
    throw new HttpsError("invalid-argument", "quizId and answers are required.");
  }

  const quizRef = db.collection("quizzes").doc(quizId);
  const quizSnap = await quizRef.get();
  if (!quizSnap.exists) throw new HttpsError("not-found", "Quiz not found.");
  const quiz = quizSnap.data();

  /* membership check (DM participants or group members) */
  const convSnap = await db.collection("conversations").doc(quiz.conversationId).get();
  if (!convSnap.exists) throw new HttpsError("permission-denied", "Conversation missing.");
  const conv = convSnap.data();
  const members = conv.type === "group" ? (conv.members || []) : (conv.participants || []);
  if (!members.includes(uid)) throw new HttpsError("permission-denied", "Not a participant.");

  /* recompute the score from the stored questions — client values ignored */
  let score = 0;
  const safeAnswers = quiz.questions.map((q, i) =>
    Number.isInteger(answers[i]) && answers[i] >= 0 && answers[i] < q.options.length ? answers[i] : null
  );
  quiz.questions.forEach((q, i) => { if (safeAnswers[i] === q.correct) score++; });

  const result = {
    score,
    total: quiz.questions.length,
    answers: safeAnswers,
    completedAt: Date.now(),
  };
  await quizRef.update({ [`results.${uid}`]: result });

  /* notify the quiz author */
  const userSnap = await db.collection("users").doc(uid).get();
  const name = userSnap.exists ? userSnap.data().displayName : "Someone";
  if (quiz.createdBy && quiz.createdBy !== uid) {
    await db.collection("notifications").add({
      uid: quiz.createdBy,
      type: "quiz",
      title: "Quiz completed",
      body: `${name} scored ${result.score}/${result.total} on “${quiz.title}”.`,
      link: `chat:${quiz.conversationId}`,
      fromUid: uid,
      fromName: name,
      fromPhoto: userSnap.exists ? (userSnap.data().photoURL || "") : "",
      read: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  }
  return result;
});

/* ── 2. Web push for new notifications ────────────────────────────── */
exports.pushNotification = onDocumentCreated("notifications/{id}", async (event) => {
  const snap = event.data;
  if (!snap) return;
  const n = snap.data();

  /* only notify users who registered a device token */
  const tokensSnap = await db.collection("deviceTokens")
    .where("uid", "==", n.uid).get();
  const tokens = tokensSnap.docs.map((d) => d.id);
  if (!tokens.length) return;

  /* respect per-user notification preferences when present */
  const settingsSnap = await db.collection("userSettings").doc(n.uid).get();
  const notif = settingsSnap.exists ? (settingsSnap.data().notif || {}) : {};
  if (notif.push === false) return;
  const kind = (n.type || "").startsWith("friend") ? "friendRequests"
    : (n.type || "").startsWith("group") ? "groups" : "messages";
  if (notif[kind] === false) return;
  const preview = notif.previews === false ? "New activity in GeeChat" : (n.body || "");

  const message = {
    notification: {
      title: n.title || "GeeChat",
      body: preview || "You have a new update",
      icon: "./icon-192.png",
    },
    data: { link: n.link || "./index.html", type: n.type || "message" },
    webpush: {
      fcmOptions: { link: "./index.html" },
      notification: { icon: "./icon-192.png" },
    },
    tokens,
  };

  try {
    const res = await fcm.sendEachForMulticast(message);
    /* clean up dead tokens */
    const dead = [];
    res.responses.forEach((r, i) => {
      if (!r.success && (r.error?.code === "messaging/registration-token-not-registered")) {
        dead.push(tokens[i]);
      }
    });
    if (dead.length) {
      await Promise.all(dead.map((t) => db.collection("deviceTokens").doc(t).delete()));
    }
    logger.info(`push sent to ${res.successCount}/${tokens.length}`);
  } catch (err) {
    logger.error("push failed", err);
  }
});
