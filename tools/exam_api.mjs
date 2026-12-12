// Owner's tool for Claude Code: work with assigned exams on the server.
//   node tools/exam_api.mjs exams | students | status
//   node tools/exam_api.mjs upload <exam.json>
//   node tools/exam_api.mjs criteria <exam.json> --exam 3 [--yes]
//   node tools/exam_api.mjs assign --student "Иван" --exam 3 --at "2026-10-09 18:00" [--minutes 235] [--yes]
//   node tools/exam_api.mjs delete --exam 3 [--yes]
//   node tools/exam_api.mjs link --exam 3 --url https://… [--yes]   (link to the solutions, shown only on the check page)
//   node tools/exam_api.mjs pause --student "Иван" --exam 3 [--at "2026-10-18 14:05"] [--add 15] [--yes]
//     (a one-off exception: puts a running exam on hold; the student resumes it with a button; --add = extra minutes)
// --exam takes a catalog number ("3" or "№3", as in `exams` and in the panel) or a title / fragment.
// DEFAULT TARGET IS PRODUCTION (https://api.kirillnyun.space/api). For tests always pass
// --api http://127.0.0.1:8090/api (local dev stack). Every write command prints the target host first.
// Logs in with the teacher link file; never prints the link, the secret, the password or a token:
// network and server errors are reduced to fixed texts and status codes.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { checkExam } from './exam-check-lib.mjs';
import { checkWhen, pickOne, pickExam, linkFromText, checkSolutionUrl } from './exam-cli-lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const Core = require(join(ROOT, 'exam-core.js'));
const P = require(join(ROOT, 'exam-panel-core.js'));
const Hist = require(join(ROOT, 'exam-history-core.js'));

const die = (msg, code = 1) => { console.error(msg); process.exit(code); };
// Whatever goes wrong below, no stack trace or raw error text reaches the terminal.
process.on('uncaughtException', () => die('Непредвиденная ошибка инструмента (подробности скрыты, чтобы не показать секреты).'));
process.on('unhandledRejection', () => die('Непредвиденная ошибка инструмента (подробности скрыты, чтобы не показать секреты).'));

// ---- arguments: unknown options are refused (a typo must never silently fall back to production) ----
const VALUE_OPTS = ['api', 'link-file', 'student', 'exam', 'at', 'minutes', 'url', 'date', 'title', 'scores', 'test', 'id', 'add'], FLAG_OPTS = ['yes'];
const COMMANDS = ['exams', 'students', 'status', 'upload', 'criteria', 'assign', 'delete', 'link', 'history', 'pause'];
const USAGE = 'Команды: exams | students | status | upload <exam.json> | criteria <exam.json> --exam [--yes] | assign --student --exam --at [--minutes] [--yes] | delete --exam [--yes] | link --exam --url https://… [--yes] | pause --student --exam [--at] [--add минуты] [--yes]\n'
  + '| history add --student --date ГГГГ-ММ-ДД --title --scores "<20 значений>" --test [--yes] | history list --student | history delete --student --id [--yes]\n'
  + 'Адрес сервера по умолчанию — боевой. Для проверок всегда указывай --api http://127.0.0.1:8090/api';
const raw = process.argv.slice(2), cmd = raw.shift();
const opts = {}, pos = [];
for (let i = 0; i < raw.length; i++) {
  const a = raw[i];
  if (!a.startsWith('--')) { pos.push(a); continue; }
  const name = a.slice(2);
  if (FLAG_OPTS.includes(name)) opts[name] = true;
  else if (VALUE_OPTS.includes(name)) {
    const v = raw[i + 1];
    if (v === undefined || v.startsWith('--')) die('У параметра --' + name + ' нет значения.', 2);
    opts[name] = v; i++;
  } else die('Неизвестный параметр ' + a + '.\n' + USAGE, 2);
}
if (!COMMANDS.includes(cmd)) die(USAGE, 2);
if (cmd === 'history' && (!['add', 'list', 'delete'].includes(pos[0]) || pos.length > 1)) die('Укажи: history add | history list | history delete\n' + USAGE, 2);
const opt = (name, dflt) => (opts[name] === undefined ? dflt : opts[name]);
const flag = (name) => !!opts[name];

// history: everything that can be checked without the server is checked before login.
let hist = null;
if (cmd === 'history' && pos[0] === 'add') {
  const date = String(opt('date', '')), title = String(opt('title', '')).trim();
  if (!Hist.validDate(date)) die('Дата в виде 2025-10-21 (такой даты не бывает или она записана иначе).');
  if (!title || title.length > 80) die('Название: от 1 до 80 символов.');
  const sc = Hist.parseScores(opt('scores', ''));
  if (sc.error) die(sc.error);
  const testRaw = opt('test'), test = testRaw === undefined || !/^[0-9]+$/.test(testRaw) ? NaN : Number(testRaw), testBad = Hist.checkTest(test);
  if (testBad) die(testBad + ' Укажи --test, например --test 52 (итоговый балл этого пробника из твоей таблицы).');
  hist = { date, title, sc, test };
}
if (cmd === 'history' && pos[0] === 'delete' && !/^[A-Za-z0-9]{15}$/.test(String(opt('id', '')))) die('Укажи --id записи из `history list`.');

let API = String(opt('api', 'https://api.kirillnyun.space/api')).replace(/\/+$/, ''), HOST = '';
const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])$/;
try {
  const u = new URL(API);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw 0;
  if (u.username || u.password) throw 0;
  // The teacher secret is POSTed at login: plain http is only for the local machine.
  if (u.protocol === 'http:' && !LOOPBACK.test(u.hostname)) throw 0;
  HOST = u.host;
}
catch { die('--api должен быть адресом вида https://хост/api (без логина и пароля в адресе); http:// допустим только для 127.0.0.1, localhost и [::1].', 2); }
const IS_LOCAL = LOOPBACK.test(new URL(API).hostname);
const LINK = opt('link-file', join(homedir(), 'ege-teacher-link.txt'));

const WRITES = ['upload', 'criteria', 'assign', 'delete', 'link', 'pause'];
if (WRITES.includes(cmd)) console.log('Сервер: ' + HOST + (IS_LOCAL ? ' (локальный, для проверки)' : ' (БОЕВОЙ)'));
if (cmd === 'history' && pos[0] !== 'list') console.log('Сервер: ' + HOST + (IS_LOCAL ? ' (локальный, для проверки)' : ' (БОЕВОЙ)'));

let token = '';
async function call(method, path, body) {
  let r;
  try {
    r = await fetch(API + path, { method, signal: AbortSignal.timeout(60000),
      headers: { 'content-type': 'application/json', ...(token ? { Authorization: token } : {}) },
      body: body ? JSON.stringify(body) : undefined });
  } catch { die('Не достучался до сервера ' + HOST + '. Проверь адрес и интернет.'); }
  let json = null; try { json = await r.json(); } catch {}
  return { status: r.status, json };
}
async function login() {
  let text; try { text = readFileSync(LINK, 'utf8'); } catch { die('Не нашёл файл со ссылкой преподавателя (' + LINK + ').'); }
  const l = linkFromText(text);
  if (!l) die('В файле со ссылкой нет ссылки вида #/login/<логин>.<секрет>.');
  const r = await call('POST', '/collections/users/auth-with-password', { identity: l.login, password: l.secret });
  if (r.status !== 200 || !r.json || !r.json.token || !r.json.record || r.json.record.role !== 'teacher') die('Не удалось войти как преподаватель (ответ сервера ' + r.status + ').');
  token = r.json.token;
}
async function all(path) {
  const out = [];
  for (let page = 1; ; page++) {
    const r = await call('GET', path + (path.includes('?') ? '&' : '?') + 'perPage=500&page=' + page + '&skipTotal=1');
    if (r.status !== 200 || !r.json || !Array.isArray(r.json.items)) die('Сервер ответил ' + r.status + ' на ' + path.split('?')[0] + '.');
    out.push(...r.json.items); if (r.json.items.length < 500) return out;
  }
}
const fmt = (ts) => new Date(ts * 1000).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
// The catalog order = the numbering shown to the owner and in the panel: ascending creation time, ties by id.
const exams = () => all('/collections/exams/records?sort=created,id&fields=id,title,full,created,solution_url');
const examName = (list, e) => '№' + (list.indexOf(e) + 1) + ' · ' + e.title;
async function people() {
  const users = await all('/collections/users/records?filter=' + encodeURIComponent('role="student"') + '&fields=id,name,login,active');
  const leads = await call('GET', '/ege/leads');
  const prof = {}; (leads.json && leads.json.items || []).forEach((p) => { prof[p.user] = p; });
  return users.filter((u) => u.active !== false).map((u) => ({ id: u.id, name: u.name || u.login, login: u.login, lead: !!prof[u.id] && !prof[u.id].mine }));
}

// Validate local sources before opening a session or making any catalog writes.
let source = null;
if (cmd === 'upload' || cmd === 'criteria') {
  const file = pos[0];
  if (!file || pos.length > 1 || (cmd === 'criteria' && !opt('exam'))) {
    die('Укажи: ' + (cmd === 'upload' ? 'upload <exam.json>' : 'criteria <exam.json> --exam <номер> [--yes]'), 2);
  }
  try { source = JSON.parse(readFileSync(file, 'utf8')); } catch { die('Не прочитал файл как JSON: ' + file); }
  const validation = checkExam(source);
  validation.warnings.forEach((warning) => console.log('ВНИМАНИЕ: ' + warning));
  if (validation.errors.length) {
    validation.errors.forEach((error) => console.log('ОШИБКА: ' + error));
    die('В файле есть ошибки (' + validation.errors.length + ').');
  }
  if (cmd === 'criteria' && !Object.keys(source.grading || {}).length) die('В файле нет критериев grading.');
}

await login();

if (cmd === 'exams') {
  const list = await exams();
  list.forEach((e) => console.log(examName(list, e) + (e.full ? ' (полный вариант)' : '') + (e.solution_url ? ' · ссылка на решения: ' + e.solution_url : ' · ссылки на решения нет')));
  if (!list.length) console.log('Каталог пуст.');
} else if (cmd === 'students') {
  (await people()).forEach((p) => console.log('• ' + p.name + ' (' + p.login + ')' + (p.lead ? ' — из канала' : '')));
} else if (cmd === 'status') {
  const [asg, ex, ph, ppl] = await Promise.all([all('/collections/exam_assignments/records?fields=id,user,exam,start,duration,opened,finished,photos_done,settled,checked,p1,paused'),
    exams(), all('/collections/exam_photos/records?fields=id,assignment'), people()]);
  const now = Math.floor(Date.now() / 1000);
  asg.sort((a, b) => b.start - a.start).forEach((a) => {
    const phase = Core.phase(a, now), who = (ppl.find((p) => p.id === a.user) || {}).name || '—', e = ex.find((x) => x.id === a.exam);
    console.log('• ' + who + ' · ' + (e ? examName(ex, e) : '—') + ' · ' + fmt(a.start) + ' · ' + P.PHASE_TEXT[phase] + (a.settled ? ' · 1 часть: ' + a.p1 : '') + ' · фото: ' + ph.filter((x) => x.assignment === a.id).length);
  });
  if (!asg.length) console.log('Назначений нет.');
} else if (cmd === 'upload') {
  const exam = source;
  const before = await exams();
  if (before.some((e) => e.title.trim().toLowerCase() === exam.title.trim().toLowerCase())) die('Пробник с названием «' + exam.title + '» уже есть. Смени название.');
  const res = await call('POST', '/collections/exams/records', {
    title: exam.title, full: !!exam.full, tasks: exam.tasks, key: exam.key, ...(exam.grading ? { grading: exam.grading } : {}),
  });
  if (res.status === 413) die('Сервер отклонил размер файла (413): на сервере не применена настройка Caddy из backend/README.md.');
  if (res.status !== 200 || !res.json || !res.json.id) die('Сервер ответил ' + res.status + '. Ничего не загружено.');
  const after = await exams(), idx = after.findIndex((e) => e.id === res.json.id);
  const long = exam.tasks.filter((task) => task.kind === 'long').length;
  console.log('Загружено: ' + (idx >= 0 ? '№' + (idx + 1) + ' · ' : '') + '«' + exam.title + '» (' + (exam.tasks.length - long) + ' + ' + long + ' заданий). Ученики его не видят, пока ты не назначишь.');
} else if (cmd === 'criteria') {
  const list = await exams(), selected = pickExam(list, opt('exam'), (x) => x.title);
  if (selected.error) die('Пробник: ' + selected.error);
  const path = '/collections/exams/records/' + encodeURIComponent(selected.item.id);
  const target = await call('GET', path + '?fields=tasks,key,grading');
  if (target.status !== 200 || !Array.isArray(target.json?.tasks) || !target.json.key) die('Не удалось прочитать задания пробника.');
  const numbers = Object.keys(source.grading);
  for (const n of numbers) {
    const local = source.tasks.find((t) => String(t.n) === n);
    const live = target.json.tasks.find((t) => String(t.n) === n);
    if (!live || live.kind !== 'long' || live.cond !== local.cond || live.max !== local.max || target.json.key[n]?.a !== source.key[n]?.a) {
      die('Задание ' + n + ' в файле и каталоге различается. Критерии не обновлены.');
    }
  }
  console.log('Критерии: «' + selected.item.title + '», задания ' + numbers.join(', ') + '.');
  if (!flag('yes')) die('Проверка без записи. Для сохранения добавь --yes.', 3);
  const result = await call('PATCH', path, { grading: { ...target.json.grading, ...source.grading } });
  if (result.status !== 200) die('Сервер ответил ' + result.status + '. Критерии не обновлены.');
  console.log('Критерии сохранены.');
} else if (cmd === 'assign') {
  const [list, ppl] = await Promise.all([exams(), people()]);
  const s = pickOne(ppl, opt('student'), (p) => p.name), e = pickExam(list, opt('exam'), (x) => x.title);
  if (s.error) die('Ученик: ' + s.error); if (e.error) die('Пробник: ' + e.error);
  const now = Math.floor(Date.now() / 1000), when = checkWhen(opt('at'), now);
  if (when.error) die(when.error);
  const start = when.ts;
  const minutes = Number(opt('minutes', '235'));
  if (!(minutes >= 1 && minutes <= 360)) die('Минут на работу: от 1 до 360.');
  console.log('Назначу: ' + s.item.name + ' · ' + examName(list, e.item) + ' · ' + fmt(start) + ' (МСК) · ' + minutes + ' мин.');
  console.log('Ученику сразу уйдёт сообщение в Telegram, потом напоминание за час.');
  if (when.past) console.log('ВНИМАНИЕ: это время уже прошло, пробник откроется сразу.');
  if (!flag('yes')) die('Ничего не сделано. Подтверди и добавь --yes.', 3);
  const r = await call('POST', '/ege/exams/assign', { user: s.item.id, exam: e.item.id, start, duration: Math.round(minutes * 60) });
  if (r.status !== 200) die('Сервер не принял назначение (ответ ' + r.status + '). Подробности скрыты; проверь `status`: возможно, этот пробник уже назначен ученику.');
  console.log('Назначено. Ученик получил сообщение.');
} else if (cmd === 'pause') {
  const [list, ppl] = await Promise.all([exams(), people()]);
  const s = pickOne(ppl, opt('student'), (p) => p.name), e = pickExam(list, opt('exam'), (x) => x.title);
  if (s.error) die('Ученик: ' + s.error); if (e.error) die('Пробник: ' + e.error);
  const now = Math.floor(Date.now() / 1000);
  let at = now;
  if (opt('at') !== undefined) {
    const w = checkWhen(opt('at'), now);
    if (w.error) die(w.error);
    if (w.ts > now) die('Момент паузы не может быть в будущем.');
    at = w.ts;
  }
  const add = Number(opt('add', '0'));
  if (!(Number.isInteger(add) && add >= 0 && add <= 60)) die('--add: целое число минут от 0 до 60.');
  const rows = await all('/collections/exam_assignments/records?filter=' + encodeURIComponent('user="' + s.item.id + '" && exam="' + e.item.id + '"') + '&fields=id,start,duration,opened,finished,photos_done,checked,paused');
  const a = rows[0];
  if (!a) die('У ' + s.item.name + ' нет назначения на ' + examName(list, e.item) + '.');
  if (Core.phase(a, now) !== 'open') die('Пробник сейчас не идёт (статус: ' + P.PHASE_TEXT[Core.phase(a, now)] + '). Ничего не сделано.');
  if (!a.opened) die('Ученик ещё не открывал этот пробник, ставить на паузу нечего. Ничего не сделано.');
  const left = Math.max(0, a.start + a.duration - at);
  console.log('Поставлю на паузу: ' + s.item.name + ' · ' + examName(list, e.item) + ' · с ' + fmt(at) + ' (МСК).');
  console.log('После «Возобновить» у ученика будет ' + Math.floor(left / 60) + ' мин' + (add ? ' + ' + add + ' мин сверху = ' + (Math.floor(left / 60) + add) + ' мин' : '') + '. Сообщение в Telegram не уходит.');
  if (!flag('yes')) die('Ничего не сделано. Подтверди и добавь --yes.', 3);
  const r = await call('POST', '/ege/exams/' + a.id + '/pause', { at, add: add * 60 });
  if (r.status === 404) die('Сервер не знает маршрута паузы (404): сначала выложи серверную часть из backend/README.md.');
  if (r.status !== 200) die('Сервер не принял паузу (ответ ' + r.status + ').');
  console.log('На паузе. У ученика на странице пробника кнопка «Возобновить».');
} else if (cmd === 'delete') {
  const list = await exams(), e = pickExam(list, opt('exam'), (x) => x.title);
  if (e.error) die('Пробник: ' + e.error);
  console.log('Удалю из каталога: ' + examName(list, e.item) + ' (только если его ни разу не назначали). Номера следующих пробников сдвинутся на 1.');
  if (!flag('yes')) die('Ничего не сделано. Подтверди и добавь --yes.', 3);
  const r = await call('DELETE', '/collections/exams/records/' + e.item.id);
  if (r.status !== 204 && r.status !== 200) die('Сервер не принял удаление (ответ ' + r.status + '). Подробности скрыты; проверь `status`: возможно, этот пробник уже назначали ученикам.');
  console.log('Удалено.');
} else if (cmd === 'link') {
  const list = await exams(), e = pickExam(list, opt('exam'), (x) => x.title), u = checkSolutionUrl(opt('url'));
  if (e.error) die('Пробник: ' + e.error); if (u.error) die(u.error);
  console.log('Привяжу к ' + examName(list, e.item) + ' ссылку на решения: ' + u.url + (e.item.solution_url ? ' (заменит прежнюю).' : '.') + ' Видна только тебе, на странице проверки.');
  if (!flag('yes')) die('Ничего не сделано. Подтверди и добавь --yes.', 3);
  const r = await call('PATCH', '/collections/exams/records/' + e.item.id, { solution_url: u.url });
  if (r.status !== 200) die('Сервер не принял ссылку (ответ ' + r.status + '). Если 400: на сервере не применена миграция 1790800016_exam_solution_url.js.');
  console.log('Готово.');
} else if (cmd === 'history') {
  const sub = pos[0];
  const ppl = await people(), s = pickOne(ppl, opt('student'), (p) => p.name);
  if (s.error) die('Ученик: ' + s.error);
  if (sub === 'list') {
    const r = await call('GET', '/ege/exams/history?user=' + encodeURIComponent(s.item.id));
    if (r.status !== 200 || !r.json || !Array.isArray(r.json.items)) die('Сервер ответил ' + r.status + '.');
    r.json.items.forEach((x) => { const it = { scores: x.scores, na: x.na }; console.log('• ' + x.date + ' · ' + x.title + ' · ' + Hist.primaryOf(it) + ' из ' + Hist.maxOfItem(it) + ' · тест ' + x.test + ' · id ' + x.id); });
    if (!r.json.items.length) console.log('У ' + s.item.name + ' нет записанных вручную пробников.');
  } else if (sub === 'add') {
    const { date, title, sc, test } = hist;
    const item = { scores: sc.scores, na: sc.na }, primary = Hist.primaryOf(item), max = Hist.maxOfItem(item);
    console.log('Запишу: ' + s.item.name + ' · ' + title + ' · ' + date);
    Hist.NUMS.forEach((n) => console.log('  №' + n + ': ' + (sc.na.includes(n) ? '— (не было в варианте)' : sc.scores[n] === null ? 'не решал' : sc.scores[n])));
    console.log('Первичный балл: ' + primary + ' из ' + max + '. Тестовый балл: ' + test + ' (как ты указал).');
    if (!flag('yes')) die('Ничего не сделано. Проверь таблицу и добавь --yes.', 3);
    const r = await call('POST', '/ege/exams/history', { user: s.item.id, date, title, scores: sc.scores, na: sc.na, test });
    if (r.status !== 200) die('Сервер не принял запись (ответ ' + r.status + '). Возможно, такой пробник у этого ученика уже записан: проверь `history list`.');
    console.log('Записано.' + (r.json && r.json.id ? ' id ' + r.json.id : ''));
  } else {
    const id = String(opt('id', ''));
    const own = await call('GET', '/ege/exams/history?user=' + encodeURIComponent(s.item.id));
    if (own.status !== 200 || !own.json || !Array.isArray(own.json.items)) die('Сервер ответил ' + own.status + '.');
    const row = own.json.items.find((x) => x.id === id);
    if (!row) die('У ' + s.item.name + ' нет записи с таким id. Ничего не удалено; смотри `history list`.');
    console.log('Удалю: ' + row.date + ' · ' + row.title + ' · тест ' + row.test + ' у ' + s.item.name + '.');
    if (!flag('yes')) die('Ничего не сделано. Подтверди и добавь --yes.', 3);
    const r = await call('DELETE', '/ege/exams/history/' + id);
    if (r.status !== 200) die('Сервер не принял удаление (ответ ' + r.status + ').');
    console.log('Удалено.');
  }
}
