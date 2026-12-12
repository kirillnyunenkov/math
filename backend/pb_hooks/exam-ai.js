/// <reference path="../pb_data/types.d.ts" />
const COLLECTION = "exam_ai_reviews";
const LEASE_SECONDS = 900;
const PHOTO_SETTLE_SECONDS = 10;
const MAX_ATTEMPTS = 3;
const TASK_STATES = ["graded", "unreadable", "missing", "no_criteria", "needs_review", "unsafe_input"];

const nowS = () => Math.floor(Date.now() / 1000);
const fail = (e, status, message) => e.json(status, { message });
const obj = (v) => v && typeof v === "object" && !Array.isArray(v);
const own = (v, key) => obj(v) && Object.prototype.hasOwnProperty.call(v, key) ? v[key] : undefined;

function value(rec, field, fallback) {
  try { return JSON.parse(rec.getString(field)) || fallback; } catch (_) { return fallback; }
}

function workerToken() {
  const token = $os.getenv("EXAM_AI_WORKER_TOKEN").trim();
  if (token) return token;
  const directory = $os.getenv("CREDENTIALS_DIRECTORY");
  if (!directory) return "";
  try { return toString($os.readFile(directory + "/token")).trim(); } catch (_) { return ""; }
}

function isWorker(e) {
  const token = workerToken();
  return token && $security.equal(e.request.header.get("X-Exam-AI-Token"), token);
}

function enqueue(tx, id, tasks, hasPhotos, t) {
  if (!tasks.some((task) => task && task.kind === "long") || !workerToken()) return;
  const job = new Record(tx.findCollectionByNameOrId(COLLECTION));
  job.set("assignment", id);
  job.set("status", hasPhotos ? "pending" : "skipped");
  job.set("available", t + PHOTO_SETTLE_SECONDS);
  tx.save(job);
}

function review(e) {
  if (!e.auth || e.auth.collection().name !== "users" || e.auth.get("role") !== "teacher") return fail(e, 403, "forbidden");
  const rows = $app.findRecordsByFilter(COLLECTION, "assignment = {:id}", "", 1, 0, { id: e.request.pathValue("id") });
  const job = rows[0], status = job ? job.getString("status") : "unavailable";
  if ((status === "pending" || status === "running") && !workerToken()) {
    return e.json(200, { status: "unavailable", tasks: {} });
  }
  return e.json(200, { status, tasks: status === "ready" ? value(job, "tasks", {}) : {} });
}

function photosFor(app, assignment, limits) {
  const rows = app.findRecordsByFilter("exam_photos", "assignment = {:id}", "created,id", 250, 0, { id: assignment });
  const photos = [];
  for (let i = 0; i < rows.length; i++) {
    const n = rows[i].getString("n");
    if (n === "" || own(limits, n)) photos.push({ id: rows[i].id, n: n === "" ? null : Number(n) });
  }
  return photos;
}

function inputFor(tx, assignment) {
  const exam = tx.findRecordById("exams", assignment.getString("exam"));
  const key = value(exam, "key", {}), grading = value(exam, "grading", {});
  const tasks = [], limits = {};
  for (const task of value(exam, "tasks", [])) {
    if (!task || task.kind !== "long" || !Number.isInteger(task.n) || task.n < 1 || task.n > 40 || own(limits, task.n)) continue;
    const n = task.n, max = task.max || 1;
    if (!Number.isInteger(max) || max < 1 || max > 10 || typeof task.cond !== "string") continue;
    const rawCriteria = own(grading, n), answer = own(own(key, n), "a");
    const criteria = typeof rawCriteria === "string" ? rawCriteria.trim() : "";
    const canGrade = !!criteria && criteria.length <= 6000;
    limits[n] = { max, canGrade };
    tasks.push({ n, max, condition: task.cond, answer: typeof answer === "string" ? answer : "", ...(canGrade ? { criteria } : {}) });
  }
  return { tasks, limits, photos: photosFor(tx, assignment.id, limits) };
}

// For a pending job, available is the retry time. For a running job it is the lease deadline.
function reset(job, status, available) {
  job.set("status", status);
  job.set("available", available);
  job.set("lease", "");
  job.set("snapshot", null);
}

function claim(e) {
  if (!isWorker(e)) return fail(e, 403, "forbidden");
  let out = null;
  $app.runInTransaction((tx) => {
    const t = nowS();
    const rows = tx.findRecordsByFilter(COLLECTION,
      "(status = 'pending' || status = 'running') && available <= {:t}", "available,id", 20, 0, { t });
    for (let i = 0; i < rows.length; i++) {
      const rec = rows[i], attempts = rec.getInt("attempts");
      const assignment = tx.findRecordById("exam_assignments", rec.getString("assignment"));
      if (assignment.getInt("checked") || attempts >= MAX_ATTEMPTS) {
        reset(rec, assignment.getInt("checked") ? "skipped" : "failed", 0);
        tx.save(rec);
        continue;
      }
      const { tasks, limits, photos } = inputFor(tx, assignment);
      if (!tasks.length || !photos.length) {
        reset(rec, "skipped", 0);
        tx.save(rec);
        continue;
      }
      const lease = $security.randomString(32);
      rec.set("lease", lease);
      rec.set("status", "running");
      rec.set("available", t + LEASE_SECONDS);
      rec.set("attempts", attempts + 1);
      rec.set("snapshot", { limits, photos: photos.map((photo) => photo.id) });
      tx.save(rec);
      out = { id: rec.id, lease, tasks, photos };
      break;
    }
  });
  return e.json(200, { job: out });
}

function leasedJob(app, e, t) {
  const rows = app.findRecordsByFilter(COLLECTION, "id = {:id}", "", 1, 0, { id: e.request.pathValue("id") });
  const job = rows[0];
  if (!job || job.getString("status") !== "running" || job.getInt("available") <= t) return null;
  return $security.equal(job.getString("lease"), e.request.header.get("X-Exam-AI-Lease")) ? job : null;
}

function photo(e) {
  if (!isWorker(e)) return fail(e, 403, "forbidden");
  const job = leasedJob($app, e, nowS());
  if (!job) return fail(e, 409, "lease expired");
  const id = e.request.pathValue("pid"), snapshot = value(job, "snapshot", {});
  if (!Array.isArray(snapshot.photos) || !snapshot.photos.includes(id)) return fail(e, 404, "not found");
  const rows = $app.findRecordsByFilter("exam_photos", "id = {:id} && assignment = {:a}", "", 1, 0,
    { id, a: job.getString("assignment") });
  const record = rows[0];
  if (!record) return fail(e, 404, "not found");

  const fs = $app.newFilesystem();
  try {
    const key = record.baseFilesPath() + "/" + record.getString("file");
    if (!fs.exists(key)) return fail(e, 404, "not found");
    const mime = fs.attributes(key).contentType, reader = fs.getReader(key);
    try {
      e.response.header().set("Cache-Control", "private, no-store");
      return e.stream(200, mime, reader);
    } finally { reader.close(); }
  } finally { fs.close(); }
}

function normalizeTasks(tasks, limits) {
  if (!obj(tasks) || !obj(limits) || Object.keys(tasks).length !== Object.keys(limits).length) return null;
  const out = {};
  for (const n of Object.keys(limits)) {
    const suggestion = own(tasks, n), limit = limits[n];
    if (!obj(suggestion) || !TASK_STATES.includes(suggestion.status)) return null;
    const entry = { status: suggestion.status };
    if (entry.status === "graded") {
      if (!limit.canGrade || !Number.isInteger(suggestion.pts) || suggestion.pts < 0 || suggestion.pts > limit.max) return null;
      entry.pts = suggestion.pts;
    } else if (suggestion.pts != null) return null;
    if (typeof suggestion.comment === "string" && suggestion.comment.trim()) entry.comment = suggestion.comment.trim().slice(0, 2000);
    if (typeof suggestion.reason === "string" && suggestion.reason.trim()) entry.reason = suggestion.reason.trim().slice(0, 500);
    out[n] = entry;
  }
  return out;
}

function finish(e) {
  if (!isWorker(e)) return fail(e, 403, "forbidden");
  const body = e.requestInfo().body || {};
  if (!["ready", "retry", "defer", "failed"].includes(body.status)) return fail(e, 400, "bad status");
  let code = 200;
  $app.runInTransaction((tx) => {
    const t = nowS(), job = leasedJob(tx, e, t);
    if (!job) { code = 409; return; }
    const attempts = job.getInt("attempts");

    if (body.status === "ready") {
      const snapshot = value(job, "snapshot", {}), tasks = normalizeTasks(body.tasks, snapshot.limits);
      if (!tasks) { code = 400; return; }
      const current = photosFor(tx, job.getString("assignment"), snapshot.limits).map((photo) => photo.id);
      if (JSON.stringify(current) !== JSON.stringify(snapshot.photos)) {
        job.set("attempts", attempts - 1);
        reset(job, "pending", t + PHOTO_SETTLE_SECONDS);
      } else {
        job.set("tasks", tasks);
        reset(job, "ready", 0);
      }
    } else if (body.status === "failed" || (body.status === "retry" && attempts >= MAX_ATTEMPTS)) {
      reset(job, "failed", 0);
    } else {
      const defer = body.status === "defer";
      const max = defer ? 604800 : 300;
      const delay = Number.isInteger(body.delay) ? Math.min(max, Math.max(10, body.delay)) : (defer ? 1800 : 30);
      if (defer) job.set("attempts", attempts - 1);
      reset(job, "pending", t + delay);
    }
    tx.save(job);
  });
  if (code === 400) return fail(e, 400, "bad suggestions");
  if (code === 409) return fail(e, 409, "lease expired");
  return e.json(200, { ok: true });
}

module.exports = { enqueue, review, claim, photo, finish };
