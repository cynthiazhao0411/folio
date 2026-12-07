// Background collecting (run by folio-fetch.yml in the PRIVATE data repository, on GitHub's servers).
// The 收书 bookmark leaves a task in fetch/tasks/ (the works to collect) and wakes this workflow; it then
// fetches each work the same way the bookmark does in the page (collector.js, fetchWork) and writes the
// very same inbox file (inbox/in-<id>.html), so Folio takes it in exactly as if the bookmark had sent it.
// When every work of a task is done it leaves inbox/arrived.json and asks folio-push.yml for the one
// notification of the batch, like the bookmark.
//
// The site is busy and often answers "too many requests": a work that could not be fetched for such a
// reason is tried again later, with growing pauses (at most 2 minutes), until it arrives. A run stops
// after RUN_MINUTES and, if works are still waiting, starts the next run itself; a schedule picks up
// anything left over. Works that can never be fetched from here (need a login, deleted) are not
// retried: they are counted as failed, listed in fetch/failed.json, and the bookmark offers to collect
// them in the page (where you are signed in) the next time it is tapped.
// Only one run at a time (concurrency in the workflow); every run handles all waiting tasks, oldest first.
//
// Environment: GITHUB_TOKEN (the workflow's own token, contents: write), REPO (owner/name), BRANCH.
// Optional: WORKS + FROM (a run started by hand: work addresses to collect), CHECK (自动追更 now), RUN_MINUTES, GAP_MS,
// BACKOFF_S, GITHUB_API (tests), NO_RELAY (tests).
import { parseHTML } from 'linkedom';

const env = process.env;
const API = (env.GITHUB_API || 'https://api.github.com') + '/repos/' + env.REPO;
const BRANCH = env.BRANCH || 'main';
const RUN_MS = (+env.RUN_MINUTES || 40) * 60e3;
// Comments (all of it: after a work arrives, the daily and weekly reads, the owed queue, 补收评论) are
// off unless COMMENTS is 'on' in folio-fetch.yml (v1.5.13: off to save the month's Actions minutes;
// works, 自动追更 and notifications go on as before; what is owed is kept for when they are back on)
const COMMENTS = env.COMMENTS === 'on';
const GAP = env.GAP_MS ? +env.GAP_MS : 5000;              // pause between page loads, to be polite to the site
const BACKOFF = env.BACKOFF_S ? +env.BACKOFF_S : 30;        // first pause after "too many requests", in seconds
const MAX_PAUSE = 120;                                      // pauses grow to at most 2 minutes
const KEEP_DAYS = 14;                                       // finished tasks are kept this long, then removed
const started = Date.now();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------- what the bookmark does, in Node (collector.js) ----------
const workId = href => ((href || '').match(/\/works\/(\d+)/) || [])[1];
const bareTitle = t => {
  let s = String(t || '').trim();
  const O = '【\\[(（{［｛〔〖', C = '】\\])）}］｝〕〗';
  const head = new RegExp(`^[${O}][^${O}${C}]*[${C}]\\s*`), tail = new RegExp(`\\s*[${O}][^${O}${C}]*[${C}]$`);
  for (let k = 0, m; k < 8; k++) {
    if ((m = s.match(head)) && m[0].length < s.length) { s = s.slice(m[0].length).trim(); continue; }
    if ((m = s.match(tail)) && m.index > 0) { s = s.slice(0, m.index).trim(); continue; }
    break;
  }
  return s || String(t || '').trim();
};
const shortTitle = t => { const c = Array.from(bareTitle(t)); return c.length > 12 ? c.slice(0, 12).join('') + '…' : c.join(''); };

// Why a page could not be had: `later` = try again later (busy, challenge, network), otherwise final
class Miss extends Error { constructor(msg, later) { super(msg); this.later = later; } }
const UA = { 'User-Agent': 'Folio personal reader', Accept: 'text/html' };
export async function getDoc(url) {
  let r, html;
  try { r = await fetch(url, { redirect: 'follow', headers: UA }); html = await r.text(); }
  catch (e) { throw new Miss('连不上网站：' + e.message, true); }
  if (r.status === 429 || /^\s*Retry later\s*$/i.test(html.slice(0, 400).replace(/<[^>]+>/g, ''))) throw new Miss('网站说请求太多', true);
  if (r.headers.get('cf-mitigated') || /<title>\s*(Just a moment|Attention Required)|cf_chl_opt/i.test(html)) throw new Miss('网站要人机验证', true);
  if (r.status >= 500) throw new Miss('网站暂时出错 ' + r.status, true);
  if (r.status === 404 || r.status === 410) throw new Miss('作品不存在或已删除', false);
  if (/\/users\/login/.test(r.url || '')) throw new Miss('需要登录才能看', false);
  if (!r.ok) throw new Miss('打开失败 ' + r.status, true);
  return { html, url: r.url || url, doc: parseHTML(html).document };
}
// Start from the work's first page; pass a content notice if one is shown, then follow the page's own
// link to the whole work (all chapters on one page). Same steps as collector.js, fetchWork.
export async function fetchWork(site, id) {
  let page = await getDoc(site + '/works/' + id), wholeDone = false;
  const abs = href => new URL(href, page.url).href;
  for (let hop = 0; hop < 4; hop++) {
    const d = page.doc;
    if (!d.querySelector('#chapters')) {
      const go = [...d.querySelectorAll('a[href]')].find(a => /\?/.test(a.getAttribute('href')) && workId(a.getAttribute('href')) === id);
      if (!go) throw new Miss(/only available to registered users/i.test(page.html) ? '需要登录才能看' : '打不开这篇（可能需要登录）', false);
      page = await getDoc(abs(go.getAttribute('href')));
      continue;
    }
    const whole = d.querySelector('.chapter.entire a[href]');
    if (whole && !wholeDone) { wholeDone = true; await sleep(Math.min(800, GAP)); page = await getDoc(abs(whole.getAttribute('href'))); continue; }
    break;
  }
  const title = page.doc.querySelector('.preface h2.title')?.textContent.trim() || '作品 ' + id;
  const authors = [...page.doc.querySelectorAll('.preface .byline a[rel="author"], .preface .byline a')].map(a => a.textContent.trim()).filter(Boolean);
  const chapters = +((page.doc.querySelector('dl.stats dd.chapters')?.textContent || '').match(/(\d+)/) || [])[1] || 0;
  return { id, title, authors, chapters, html: `<meta name="folio-source" content="${site}/works/${id}">` + page.html };
}

// ---------- the site's comments on a work (shown at the end of each chapter in Folio) ----------
// Read from the work's comments pages (the whole work's comments, each saying which chapter it is on). Each comment: { id, ch (chapter index, or null for the whole work), by, author
// (written by the work's author), date, text, parent (the comment it answers) }. The same reading is
// in collector.js (the bookmark), so both send the same file: inbox/cm-<work>.json { w, at, list }.
export function parseComments(doc, authors = []) {
  const out = [], own = new Set(authors.map(a => a.trim().toLowerCase()));
  for (const li of doc.querySelectorAll('li.comment[id^="comment_"]')) {
    const body = li.querySelector('blockquote.userstuff, .userstuff');
    if (!body) continue;                                             // a deleted or hidden comment
    const head = li.querySelector('h4.heading, h4.byline, .byline');
    const by = (head?.querySelector('a[href*="/users/"]')?.textContent || head?.querySelector('span')?.textContent || '').trim();
    const chap = (head?.querySelector('.parent')?.textContent || '').match(/(\d+)/);
    const paras = [...body.querySelectorAll('p')].map(p => p.textContent.trim()).filter(Boolean);
    // a reply sits in <li><ol class="thread"> right after the comment it answers
    const wrap = li.parentElement?.closest('li');
    const parent = wrap && !wrap.matches('li.comment') ? wrap.previousElementSibling?.id?.replace('comment_', '') || null : null;
    out.push({
      id: li.id.replace('comment_', ''), ch: chap ? +chap[1] - 1 : null, by: by || '匿名',
      author: li.classList.contains('byauthor') || own.has(by.toLowerCase()),
      date: (li.querySelector('.posted, .datetime')?.textContent || '').replace(/\s+/g, ' ').trim(),
      text: (paras.length ? paras.join('\n') : body.textContent.trim()).slice(0, 8000), parent,
    });
  }
  return out;
}
// Pages `from`..`to` of a work's comments (oldest first: page 1 has the first chapters' comments, the
// last page the newest). A page the busy site refuses is waited for and asked again (pauses growing
// to 2 minutes), so the pages already read are kept; only when `until` comes first is it given up.
// The list returned knows how many pages the work has (`pages`) and the last one read (`last`).
const MAX_PAGES = 400;
export async function fetchComments(site, id, authors, until = Date.now() + 5 * 60e3, from = 1, to = MAX_PAGES) {
  const url = k => `${site}/works/${id}?show_comments=true&view_adult=true&view_full_work=true${k > 1 ? `&page=${k}` : ''}`;
  const get = async k => {
    for (let n = 0; ; n++) {
      try { return (await getDoc(url(k))).doc; }
      catch (e) {
        if (!(e instanceof Miss) || !e.later) throw e;
        const pause = Math.min(MAX_PAUSE, BACKOFF * 2 ** Math.min(n, 6)) * 1000;
        if (n >= 30 || Date.now() + pause > until) throw e;
        log(`  ${id}: comments page ${k}: ${e.message}; again in ${Math.round(pause / 1000)} s`);
        await sleep(pause);
      }
    }
  };
  const count = doc => Math.max(1, ...[...doc.querySelectorAll('a[href*="show_comments"]')]
    .map(a => +((a.getAttribute('href') || '').match(/[?&]page=(\d+)/) || [])[1] || 1));
  let first = await get(from), pages = Math.min(MAX_PAGES, Math.max(from, count(first)));
  if (from > pages) { from = Math.max(1, pages - 1); first = await get(from); pages = Math.min(MAX_PAGES, Math.max(from, count(first))); }
  authors ||= [...first.querySelectorAll('.preface .byline a')].map(a => a.textContent.trim()).filter(Boolean);
  const list = parseComments(first, authors), last = Math.min(pages, Math.max(from, to));
  for (let k = from + 1; k <= last; k++) { await sleep(GAP); list.push(...parseComments(await get(k), authors)); }
  const seen = new Set(), out = list.filter(c => !seen.has(c.id) && seen.add(c.id));
  out.pages = pages; out.last = last;
  return out;
}

// A work's comments, a part at a time (fetch/comments-pages.json { <work>: { pages, next } }):
// a work read for the first time gets its first 5 pages at once (its first chapters' comments, where
// reading starts), then 20 more pages each run until all are read; a work whose pages were all read
// gets only its last two pages (and any new ones after them), where new comments come. What is read
// goes into inbox/cm-<work>.json, added to what is still there; Folio adds it to the comments it has
// (`fill`: the older comments being filled in, not counted as 新). `more`: pages are still to be read.
const FIRST_PAGES = 5, PART_PAGES = 20;
export async function readComments(site, w, authors, until) {
  w = String(w);
  const st = JSON.parse(await readText('fetch/comments-pages.json') || '{}')[w];
  const filling = !st || st.next <= st.pages;
  const from = !st ? 1 : filling ? st.next : Math.max(1, st.pages - 1);
  const cl = await fetchComments(site, w, authors, until, from, from + (st ? PART_PAGES : FIRST_PAGES) - 1);
  const next = cl.last + 1, more = next <= cl.pages;
  // all of a work's comments read at once (`whole`): they replace the book's, as before (comments the
  // site deleted go too); a part is added to them
  const whole = from === 1 && !more, fill = filling && !whole ? cl.map(c => c.id) : [];
  await updateJson(`inbox/cm-${w}.json`, o => {
    if (whole) return { w, at: Date.now(), list: [...cl], whole: 1 };
    const byId = new Map((o?.list || []).map(c => [c.id, c]));
    for (const c of cl) byId.set(c.id, c);
    const list = [...byId.values()].sort((a, b) => (+a.id || 0) - (+b.id || 0));
    const f = [...new Set([...(o?.fill || []), ...fill])];
    return { w, at: Date.now(), list, part: 1, ...(o?.whole ? { whole: 1 } : {}), ...(f.length ? { fill: f } : {}) };
  }, 'inbox: comments ' + w);
  await updateJson('fetch/comments-pages.json', o => ({ ...(o || {}), [w]: { pages: cl.pages, next } }), 'fetch: comments pages ' + w);
  log(`  ${w}: comments pages ${from}–${cl.last} of ${cl.pages}: ${cl.length}${more ? '; the rest in later runs' : ''}`);
  return { list: cl, more };
}

// ---------- the repository (GitHub's API, with this workflow's own token) ----------
async function api(method, path, body, raw) {
  const r = await fetch(API + path, {
    method, body: body && JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + env.GITHUB_TOKEN, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
  });
  if (!r.ok) { const e = new Error(`GitHub ${method} ${path.split('?')[0]}: ${r.status}`); e.status = r.status; throw e; }
  return r.status === 204 ? null : raw ? r.text() : r.json();
}
const b64 = s => Buffer.from(s, 'utf8').toString('base64');
// Write one file; replace it if it is there (its sha is needed); retry when the repository moved on
async function put(path, text, message) {
  const body = { message, content: b64(text), branch: BRANCH };
  for (let i = 0; i < 4; i++) {
    try { return await api('PUT', `/contents/${path}`, body); } catch (e) {
      if (e.status !== 422 && e.status !== 409) throw e;
      try { body.sha = (await api('GET', `/contents/${path}?ref=${BRANCH}`)).sha; } catch { delete body.sha; }
      await sleep(800);
    }
  }
  throw new Error('仓库一直在被改动：' + path);
}
async function list(dir) {
  try { return await api('GET', `/contents/${dir}?ref=${BRANCH}`); } catch (e) { if (e.status === 404) return []; throw e; }
}
async function readText(path) {
  try { return await api('GET', `/contents/${path}?ref=${BRANCH}`, null, true); } catch (e) { if (e.status === 404) return null; throw e; }
}

// Change a JSON file in place: read it with its sha, change it, write it; again if it moved meanwhile
async function updateJson(path, change, message) {
  for (let i = 0; i < 5; i++) {
    let sha, data;
    try { const f = await api('GET', `/contents/${path}?ref=${BRANCH}`); sha = f.sha; data = JSON.parse(Buffer.from(f.content, 'base64').toString('utf8')); }
    catch (e) { if (e.status !== 404) throw e; }
    const next = change(data);
    if (next === undefined) return null;                    // nothing to write
    const body = { message, content: b64(JSON.stringify(next)), branch: BRANCH };
    if (sha) body.sha = sha;
    try { return await api('PUT', `/contents/${path}`, body); } catch (e) { if (e.status !== 409 && e.status !== 422) throw e; await sleep(600 + i * 400); }
  }
  throw new Error('仓库一直在被改动：' + path);
}

// ---------- tasks: fetch/tasks/<task>.json ----------
// Left by the bookmark: { id, at, site, from: 'phone' | 'computer', ids: [work ids] }. This run adds the
// state of each work: { state: 'waiting' | 'done' | 'failed' | 'twice' (already waiting in an earlier
// task), tries, next, title, error, doneAt } and `notified` once the batch has been told about.
const taskPath = id => `fetch/tasks/${id}.json`;
export function newTask(urls, from = 'phone', at = Date.now()) {
  const ids = [], sites = new Set();
  for (const u of String(urls || '').split(/[\s,]+/).filter(Boolean)) {
    let url; try { url = new URL(u); } catch { continue; }
    const w = workId(url.pathname);
    if (w && /^https?:$/.test(url.protocol)) { ids.push(w); sites.add(url.origin); }
  }
  if (!ids.length || sites.size !== 1) return null;
  return { id: 't' + at + '-' + Math.random().toString(36).slice(2, 7), at, site: [...sites][0], from: from === 'computer' ? 'computer' : 'phone', ids: [...new Set(ids)] };
}
// A task as written: works with no state yet are waiting
function ready(t) {
  t.ids = [...new Set((t.ids || []).map(String).filter(w => /^\d+$/.test(w)))];
  t.works ||= {};
  for (const w of t.ids) t.works[w] ||= { state: 'waiting', tries: 0, next: 0 };
  return t;
}
// Tasks are read from the repository now and then (new ones arrive while a run goes on); a task already
// read stays as this run holds it, with its tries and pauses (only this workflow changes a task)
const held = new Map();
async function loadTasks() {
  const seen = new Set();
  for (const f of await list('fetch/tasks')) {
    if (!/\.json$/.test(f.name)) continue;
    const id = f.name.slice(0, -5);
    seen.add(id);
    if (held.has(id)) continue;
    try { const t = JSON.parse(await readText(f.path)); if (t && t.id && t.site) held.set(id, ready(t)); } catch (e) { log('skipped a task that cannot be read:', f.name, e.message); }
  }
  for (const id of held.keys()) if (!seen.has(id)) held.delete(id);
  return [...held.values()].sort((a, b) => a.at - b.at);
}
// The bookmark's page collects the same works alongside (while it stays open) and marks what it got
// in the task, so a task is always merged, never overwritten: for each work the further state wins
// (done > failed > twice > waiting); on a tie `over` wins unless `keepTies`. `over` goes into `into`.
const RANK = { waiting: 0, twice: 1, failed: 2, done: 3 };
function merge(into, over, keepTies) {
  ready(into);
  for (const w of into.ids) {
    const a = into.works[w], b = over?.works?.[w], ra = RANK[a.state] ?? 0, rb = RANK[b?.state] ?? 0;
    if (b && (rb > ra || (rb === ra && !keepTies))) into.works[w] = { ...a, ...b };
  }
  if (over?.notified && !into.notified) into.notified = over.notified;
  return into;
}
// Write this run's view of a task, merged with what is in the repository; the run then holds the result
async function saveTask(t) {
  let out = t;
  await updateJson(taskPath(t.id), remote => (out = remote ? merge(ready(remote), t) : t), 'fetch: ' + t.id);
  if (out !== t) { merge(t, out); }
}
// What the page has done meanwhile (one read): taken into the task this run holds
async function refresh(t) {
  try { const remote = JSON.parse(await readText(taskPath(t.id)) || 'null'); if (remote) merge(t, ready(remote), true); }
  catch (e) { log('task not re-read:', e.message); }
}

// ---------- 自动追更: is there anything new in the serials on the shelf? ----------
// Folio keeps its settings in fetch/auto.json ({ on, every: hours }) and the shelf list in
// inbox/library.json ({ w, c: chapters it has, done, s: site }). When `every` hours have passed since
// the last check (the schedule runs every two hours), or when asked (立即检查: repository_dispatch with
// { check: true }), each unfinished work's first page is read for its chapter count, politely and with
// a few tries when the site is busy. Works with more chapters than the shelf's are collected as one
// task (from: 'auto'), whose one notification says how many serials have new chapters and opens the
// shelf. What was found is left in fetch/auto-state.json for Folio's 自动追更 panel.
const chaptersOf = doc => +((doc.querySelector('dl.stats dd.chapters')?.textContent || '').match(/(\d+)/) || [])[1] || 0;
export async function autoCheck(force, until = Infinity) {
  // One round checks every unfinished serial; a round can run over several runs (its place is kept in
  // fetch/auto-state.json), so a busy site never makes a run time out and lose the round, and the
  // works sent from the bookmark are collected first (run() calls this once its tasks are done)
  const cfg = { on: true, every: 6, ...JSON.parse(await readText('fetch/auto.json') || '{}') };
  const state = JSON.parse(await readText('fetch/auto-state.json') || '{}');
  let round = state.round;
  if (!round) {
    if (!force && (!cfg.on || Date.now() - (state.last || 0) < cfg.every * 3600e3 - 20 * 60e3)) return null;
    round = { at: Date.now(), done: [], found: [], missed: [], tries: {} };
  }
  const list = JSON.parse(await readText('inbox/library.json') || '[]').filter(b => b && !b.done && b.s && b.w);
  const left = list.filter(b => !round.done.includes(String(b.w)));
  log(`自动追更: ${round.done.length ? 'going on with' : 'checking'} ${list.length} serials (${left.length} left)${force ? ' (asked for)' : ''}`);
  const cm = { ...(state.cm || {}) };
  let cmNew = 0, since = 0, out = false;
  const save = async () => put('fetch/auto-state.json', JSON.stringify({ ...state, round, cm }), 'fetch: auto check');
  for (const b of left) {
    if (Date.now() > until) { out = true; break; }                     // the run's time is nearly up: next run goes on
    const w = String(b.w);
    let n = 0, doc = null;
    for (let k = 0; k < 2 && !n; k++) {                                // a busy site: one more try, then the next run
      try { doc = (await getDoc(`${b.s}/works/${w}?view_adult=true`)).doc; n = chaptersOf(doc) || -1; }
      catch (e) { if (!(e instanceof Miss) || !e.later) { n = -1; break; } if (!k) await sleep(BACKOFF * 1000); }
      await sleep(GAP);
    }
    if (!n) {
      round.tries[w] = (round.tries[w] || 0) + 1;
      log(`  ${w}: site busy (${round.tries[w]}/3)`);
      if (round.tries[w] < 3) continue;                                // tried again in the next run
      round.missed.push(w);
    } else if (n > b.c) { round.found.push({ w, t: b.t || '', s: b.s, c: b.c, n }); log(`  ${w}: ${b.c} → ${n} chapters`); }
    // No new chapter: once a day its comments are read again (a work that moved on gets them when it
    // is collected), so new comments on earlier chapters show up too; finished works are not checked
    else if (COMMENTS && n > 0 && doc && Date.now() - (cm[w] || 0) > 22 * 3600e3) {
      try {
        const authors = [...doc.querySelectorAll('.preface .byline a[rel="author"], .preface .byline a')].map(a => a.textContent.trim()).filter(Boolean);
        log(`  ${w}: no new chapter; its comments`);
        const { more } = await readComments(b.s, w, authors);
        cm[w] = Date.now(); cmNew++;
        if (more) await owe(w, b.s, false, true);
      } catch (e) { log(`  ${w}: no new chapter; comments not read this time (${e.message}); owed`); await owe(w, b.s); }
      await sleep(GAP);
    } else log(`  ${w}: no new chapter`);
    round.done.push(w);
    if (++since >= 5) { since = 0; try { await save(); } catch (e) { log('auto-state not saved:', e.message); } }
  }
  // What was found so far is collected now (one task per site), even while the round goes on
  for (const site of new Set(round.found.map(f => f.s))) {
    const mine = round.found.filter(f => f.s === site), at = Date.now();
    const t = { id: 'auto' + at + '-' + Math.random().toString(36).slice(2, 6), at, site, from: 'auto', auto: true,
      ids: mine.map(f => f.w), gains: Object.fromEntries(mine.map(f => [f.w, f.n - f.c])) };
    await put(taskPath(t.id), JSON.stringify(t), 'fetch: ' + t.id);
  }
  const found = round.found.map(({ w, t, c, n }) => ({ w, t, c, n }));
  round.found = [];
  for (const w of Object.keys(cm)) if (!list.some(b => String(b.w) === w)) delete cm[w];   // finished or gone
  // Works the busy site did not answer stay in the round (tried in the next run, at most 3 times)
  if (!out && list.some(b => !round.done.includes(String(b.w)) && !round.missed.includes(String(b.w)))) out = true;
  let res;
  if (out) {
    res = { ...state, round, cm, found: [...(state.round ? state.found || [] : []), ...found] };
    log(`自动追更: ${round.done.length} of ${list.length} checked, the rest in the next run`);
  } else {
    res = { last: Date.now(), checked: list.length, found: [...(state.round ? state.found || [] : []), ...found], missed: round.missed, cm };
    log(`自动追更: done, ${res.found.length} with new chapters${round.missed.length ? `, ${round.missed.length} not reachable` : ''}${cmNew ? `, comments read again for ${cmNew}` : ''}`);
  }
  await put('fetch/auto-state.json', JSON.stringify(res), 'fetch: auto check');
  return res;
}

// ---------- comments owed, and the week after a new chapter ----------
// fetch/comments-owed.json { <work>: { s, tries, since, until?, next?, fill? } }:
// - a work that just arrived (new or with new chapters) is watched for a week (`until`): its comments
//   are read once this run's works are done, then once a day (`next`), since readers comment in the
//   days after; the work itself is never kept waiting for them;
// - a work with comments pages still to be read (`fill`, see readComments) gets 20 more each run;
// - a work's comments the busy site refused are owed.
// Every run, once its works and checks are done, reads the ones due — the week's works first, then the
// ones tried least. They are never given up while the site is only busy: tried again every run, and
// while new comments still come in, the next run is started at once (run()); pages being filled in
// wait for the schedule (every 2 hours), slowly. Only a work that is gone or needs signing in leaves.
const NEXT_DAY = 22 * 3600e3, WATCH = 7 * 864e5, FILL_GAP = 90 * 60e3;
async function owe(w, site, watch, fill) {
  const now = Date.now();
  try {
    await updateJson('fetch/comments-owed.json', o => {
      const was = o?.[w] || {};
      return { ...(o || {}), [w]: { ...was, s: site, tries: watch || fill ? 0 : was.tries || 0, since: watch ? now : was.since || now,
        ...(watch ? { until: now + WATCH } : {}), ...(fill ? { fill: 1 } : {}), next: fill && !watch ? now + FILL_GAP : 0 } };
    }, 'fetch: comments owed ' + w);
  } catch (e) { log('comments owed not saved:', e.message); }
}
export async function owedComments(until = Infinity) {
  const owed = JSON.parse(await readText('fetch/comments-owed.json') || '{}'), now = Date.now();
  const inWeek = e => (e.until || 0) > now;
  const ids = Object.keys(owed).filter(w => !owed[w].next || owed[w].next <= now)
    .sort((a, b) => inWeek(owed[b]) - inWeek(owed[a]) || !!owed[a].fill - !!owed[b].fill || (owed[a].tries || 0) - (owed[b].tries || 0) || (owed[a].since || 0) - (owed[b].since || 0));
  if (!ids.length) return { left: 0, got: 0 };
  log(`comments due: ${ids.length} (${ids.filter(w => inWeek(owed[w])).length} in the week after a new chapter)`);
  let left = ids.length, got = 0;     // left: refused (or not reached); got: read in full
  for (const w of ids) {
    if (Date.now() > until) break;
    const { s: site } = owed[w];
    let r = null;
    try { r = await readComments(site, w, undefined, Math.min(until, Date.now() + 10 * 60e3)); }
    catch (e) {
      if (!(e instanceof Miss)) throw e;
      if (!e.later) { log(`  ${w}: ${e.message} — no longer read`); r = 'gone'; }
      else log(`  ${w}: still busy (${e.message}); next run`);
    }
    if (r && r !== 'gone') {
      if (inWeek(owed[w])) log(`  ${w}: in its week, until ${new Date(owed[w].until).toISOString().slice(0, 10)}`);
      if (!r.more) got++;
      try { await updateJson('fetch/auto-state.json', o => o ? { ...o, cm: { ...(o.cm || {}), [w]: Date.now() } } : undefined, 'fetch: auto check'); } catch { /* not needed */ }
    }
    await updateJson('fetch/comments-owed.json', o => {
      const e = o?.[w];
      if (!e) return undefined;
      const { [w]: _, ...rest } = o;
      if (r === 'gone') return rest;
      if (!r) return { ...o, [w]: { ...e, tries: (e.tries || 0) + 1, next: 0 } };    // never given up
      if (r.more) return { ...o, [w]: { ...e, tries: 0, fill: 1, next: Date.now() + FILL_GAP } };   // the rest in later runs
      const { fill: __, ...done } = e;
      if ((e.until || 0) <= Date.now()) return rest;
      return { ...o, [w]: { ...done, tries: 0, next: Date.now() + NEXT_DAY } };
    }, 'fetch: comments owed');
    if (r) left--;
    await sleep(GAP);
  }
  return { left, got };
}

// ---------- finished works, once a week ----------
// A finished work is not looked at by 自动追更, but an extra chapter (番外) can still come, and its
// comments go on. So every finished work on the shelf is looked at once a week (every day while its
// comments are still lively), a few per run:
// more chapters → collected like a serial's; its comments read again (refused → owed).
// Kept in fetch/finished-state.json { <work>: last time looked at }.
const WEEK = 7 * 864e5, DAY = 22 * 3600e3, PER_RUN = 5;
// A work whose newest comment is less than a week old is still being talked about (often the days
// right after the last chapter): it is looked at every day; the others once a week.
const newestComment = list => Math.max(0, ...list.map(c => Date.parse(c.date) || 0));
export async function finishedWeekly(until = Infinity) {
  const st = JSON.parse(await readText('fetch/finished-state.json') || '{}');
  const seen = { ...(st.seen || {}) }, lively = { ...(st.lively || {}) };
  const every = w => lively[w] ? DAY : WEEK;
  const shelf = JSON.parse(await readText('inbox/library.json') || '[]').filter(b => b && b.done && b.s && b.w);
  const isDue = b => Date.now() - (seen[b.w] || 0) > every(b.w);
  const due = shelf.filter(isDue).sort((a, b) => (lively[b.w] ? 1 : 0) - (lively[a.w] ? 1 : 0) || (seen[a.w] || 0) - (seen[b.w] || 0)).slice(0, PER_RUN);
  if (!due.length) return 0;
  log(`finished works: looking at ${due.length} (${shelf.filter(isDue).length} due)`);
  const found = [];
  for (const b of due) {
    if (Date.now() > until) break;
    const w = String(b.w);
    let doc;
    try { doc = (await getDoc(`${b.s}/works/${w}?view_adult=true`)).doc; }
    catch (e) { log(`  ${w}: ${e.message}; next run`); if (!(e instanceof Miss) || !e.later) seen[w] = Date.now(); await sleep(GAP); continue; }
    const n = chaptersOf(doc);
    if (n > (b.c || 0)) { found.push({ w, t: b.t || '', s: b.s, c: b.c, n }); log(`  ${w}: ${b.c} → ${n} chapters (番外?)`); }
    await sleep(GAP);
    try {
      const authors = [...doc.querySelectorAll('.preface .byline a')].map(a => a.textContent.trim()).filter(Boolean);
      const { list: cl, more } = await readComments(b.s, w, authors);
      if (more) await owe(w, b.s, false, true);
      else if (Date.now() - newestComment(cl) < WEEK) lively[w] = 1; else delete lively[w];
      if (lively[w]) log(`  ${w}: still lively: every day`);
    } catch (e) { log(`  ${w}: comments refused (${e.message}); owed`); await owe(w, b.s); }
    seen[w] = Date.now();
    await sleep(GAP);
  }
  for (const site of new Set(found.map(f => f.s))) {
    const mine = found.filter(f => f.s === site), at = Date.now();
    const t = { id: 'auto' + at + '-' + Math.random().toString(36).slice(2, 6), at, site, from: 'auto', auto: true,
      ids: mine.map(f => f.w), gains: Object.fromEntries(mine.map(f => [f.w, f.n - (f.c || 0)])) };
    await put(taskPath(t.id), JSON.stringify(t), 'fetch: ' + t.id);
  }
  await updateJson('fetch/finished-state.json', o => ({ seen: { ...(o?.seen || {}), ...seen }, lively }), 'fetch: finished works looked at');
  return found.length;
}

// ---------- 补收评论: the comments of every work on the shelf, once (asked for in Folio) ----------
// Folio leaves fetch/comments-all.json ({ asked }); every run, after its tasks and 自动追更, reads the
// comments of a few more works, slowly, keeping its place in that file ({ done, tries, finished })
export async function backfill(until = Infinity) {
  const job = JSON.parse(await readText('fetch/comments-all.json') || 'null');
  if (!job || job.finished) return null;
  job.done ||= []; job.tries ||= {}; job.missed ||= [];
  const shelf = JSON.parse(await readText('inbox/library.json') || '[]').filter(b => b && b.s && b.w);
  const left = shelf.filter(b => !job.done.includes(String(b.w)) && !job.missed.includes(String(b.w)));
  log(`补收评论: ${job.done.length} of ${shelf.length} done, ${left.length} left`);
  let since = 0, out = false;
  // Saved by merging: the bookmark may be doing 补收评论 in a page at the same time (its works count
  // as done here too), and once it says finished this run stops
  let stop = false;
  const save = () => updateJson('fetch/comments-all.json', remote => {
    if (remote?.finished && !job.finished) { stop = true; return undefined; }
    if (remote?.done) job.done = [...new Set([...job.done, ...remote.done])];
    return job;
  }, 'fetch: comments of the shelf');
  for (const b of left) {
    if (Date.now() > until) { out = true; break; }
    if (stop) break;
    const w = String(b.w);
    if (job.done.includes(w)) continue;
    try {
      const doc = (await getDoc(`${b.s}/works/${w}?view_adult=true`)).doc;
      await sleep(GAP);
      const authors = [...doc.querySelectorAll('.preface .byline a[rel="author"], .preface .byline a')].map(a => a.textContent.trim()).filter(Boolean);
      const { more } = await readComments(b.s, w, authors);
      if (more) await owe(w, b.s, false, true);
      job.done.push(w);
    } catch (e) {
      job.tries[w] = (job.tries[w] || 0) + 1;
      log(`  ${w}: not this time (${e.message}, ${job.tries[w]}/5)`);
      if (!(e instanceof Miss && e.later) || job.tries[w] >= 5) job.missed.push(w);   // gone, or needs signing in
      else await sleep(BACKOFF * 1000);
    }
    await sleep(GAP);
    if (++since >= 5) { since = 0; try { await save(); } catch (e) { log('comments-all not saved:', e.message); } }
  }
  if (stop) { log('补收评论: finished in the page (the bookmark)'); return { finished: true }; }
  if (!out && !shelf.some(b => !job.done.includes(String(b.w)) && !job.missed.includes(String(b.w)))) {
    job.finished = Date.now();
    log(`补收评论: finished, ${job.done.length} works${job.missed.length ? `, ${job.missed.length} could not be read` : ''}`);
  }
  await save();
  return job;
}

// ---------- one batch is finished: arrived.json and the notification (as the bookmark does) ----------
// Works that cannot be had from here are listed in fetch/failed.json ({ w, site, error, at }); the
// bookmark offers them the next time it is tapped on that site, and fetches them in the page
async function finishTask(t, shelf) {
  // Claim the batch's one notification: only if nobody (the page) has sent it already
  let mine = false;
  await updateJson(taskPath(t.id), remote => {
    const r = remote ? merge(ready(remote), t) : t;
    mine = !r.notified;
    if (!mine) return undefined;
    r.notified = Date.now();
    return r;
  }, 'fetch: ' + t.id);
  if (!mine) { t.notified ||= Date.now(); log(`task ${t.id}: already told about (the page finished it)`); return; }
  t.notified = Date.now();
  const done = t.ids.filter(w => t.works[w].state === 'done');
  const failed = t.ids.filter(w => t.works[w].state === 'failed');
  if (failed.length) {
    try {
      await updateJson('fetch/failed.json', list => {
        list = (Array.isArray(list) ? list : []).filter(x => Date.now() - x.at < 30 * 864e5);   // a month is enough
        for (const w of failed) if (!list.some(x => x.w === w && x.site === t.site)) list.push({ w, site: t.site, error: t.works[w].error || '', at: Date.now() });
        return list;
      }, 'fetch: failed');
    } catch (e) { log('failed.json not written:', e.message); }
  }
  if (done.length) {
    const lastId = done.reduce((a, b) => (t.works[b].doneAt > t.works[a].doneAt ? b : a));
    const last = { id: lastId, title: bareTitle(t.works[lastId].title).slice(0, 80) };
    const updated = done.filter(w => shelf.has(w)).length;
    const titles = [...done].sort((a, b) => t.works[a].doneAt - t.works[b].doneAt).map(w => shortTitle(t.works[w].title) + (t.gains?.[w] ? ` +${t.gains[w]} 章` : ''));
    // 自动追更: one notification for the serials that moved on; it opens the shelf, nothing opens by itself
    if (t.auto) {
      if ((await list('push').catch(() => [])).some?.(f => /^subscription[^/]*\.json$/.test(f.name))) {
        try { await api('POST', '/dispatches', { event_type: 'folio-collected', client_payload: { ok: done.length, failed: failed.length, updated: done.length, titles: titles.slice(0, 3), auto: true, at: Date.now() } }); }
        catch (e) { log('notification not sent:', e.message); }
      }
      return;
    }
    try {
      await put('inbox/arrived.json', JSON.stringify({ id: String(last.id), title: last.title, at: Date.now(), from: t.from }), 'inbox: arrived');
    } catch (e) { log('arrived.json not written:', e.message); }
    const subs = (await list('push').catch(() => [])).some?.(f => /^subscription[^/]*\.json$/.test(f.name));
    if (subs) {
      try {
        await api('POST', '/dispatches', { event_type: 'folio-collected', client_payload: { ok: done.length, failed: failed.length, updated, titles: titles.slice(0, 3), last, at: Date.now() } });
        log(`notification asked for: ${done.length} arrived, ${failed.length} failed, ${updated} updates`);
      } catch (e) { log('notification not sent:', e.message); }
    }
  }
}

// ---------- the run ----------
export async function run() {
  if (!env.GITHUB_TOKEN || !env.REPO) throw new Error('GITHUB_TOKEN and REPO are needed');
  // Started by hand with work addresses: leave them as a task first, like the bookmark would
  if (env.WORKS) {
    const t = newTask(env.WORKS, env.FROM);
    if (t) { await put(taskPath(t.id), JSON.stringify(t), 'fetch: ' + t.id); log(`task ${t.id}: ${t.ids.length} works`); }
    else log('No work addresses found in WORKS (all from one site): nothing added.');
  }
  let checked = false, roundLeft = false, weeklyDone = false;
  const shelf = new Set(JSON.parse(await readText('inbox/library.json') || '[]').map(b => String(b.w)));
  let fetched = 0, tasks = [], readAt = 0;
  for (;;) {
    // Look for new tasks every minute, and before deciding that nothing is left
    const due = tasks.some(t => !t.notified && t.ids.some(w => t.works[w].state === 'waiting'));
    if (!due || Date.now() - readAt > 60e3) { tasks = await loadTasks(); readAt = Date.now(); }
    // Finished tasks: removed after two weeks
    for (const t of tasks.filter(t => t.notified && Date.now() - t.notified > KEEP_DAYS * 864e5)) {
      try { const f = await api('GET', `/contents/${taskPath(t.id)}?ref=${BRANCH}`); await api('DELETE', `/contents/${taskPath(t.id)}`, { message: 'fetch: cleanup', sha: f.sha, branch: BRANCH }); } catch { /* next run */ }
      held.delete(t.id);
    }
    tasks = [...held.values()].sort((a, b) => a.at - b.at);
    const open = tasks.filter(t => !t.notified);
    // A work sent twice (still waiting in an earlier task) is fetched once
    const waitingIn = new Map();
    for (const t of open) for (const w of t.ids) {
      const s = t.works[w];
      if (s.state !== 'waiting') continue;
      if (waitingIn.has(w) && waitingIn.get(w) !== t) { s.state = 'twice'; await saveTask(t); continue; }
      waitingIn.set(w, t);
    }
    for (const t of open) if (t.ids.every(w => t.works[w].state !== 'waiting')) await finishTask(t, shelf);
    const todo = open.flatMap(t => t.ids.filter(w => t.works[w].state === 'waiting').map(w => ({ t, w, s: t.works[w] })));
    if (!todo.length) {
      log(`Nothing left to collect (${fetched} fetched in this run).`);
      // Then 自动追更, with the time left; serials it finds are collected in this run too
      if (!checked) {
        checked = true;
        try { roundLeft = !!(await autoCheck(env.CHECK === 'true' || env.CHECK === '1', started + RUN_MS - Math.min(3 * 60e3, RUN_MS / 3)))?.round; } catch (e) { log('自动追更 check failed:', e.message); }
        readAt = 0; continue;                                          // serials it found: collected in this run too
      }
      if (roundLeft) return relay(0, '自动追更 goes on');
      if (!COMMENTS) return 'done';                         // comments off (see COMMENTS)
      let owedLeft = null;
      try { owedLeft = await owedComments(started + RUN_MS - Math.min(3 * 60e3, RUN_MS / 3)); } catch (e) { log('comments owed failed:', e.message); }
      let extra = 0;
      if (!weeklyDone) try { weeklyDone = true; extra = await finishedWeekly(started + RUN_MS - Math.min(3 * 60e3, RUN_MS / 3)); } catch (e) { log('finished works check failed:', e.message); }
      if (extra) { readAt = 0; continue; }                // a 番外 found: collected in this run too
      let job = null;
      try { job = await backfill(started + RUN_MS - Math.min(3 * 60e3, RUN_MS / 3)); } catch (e) { log('补收评论 failed:', e.message); }
      if (job && !job.finished) return relay(0, '补收评论 goes on');
      // Comments still due: while some came in this run, the next run goes on at once; when the site
      // refused them all, the schedule (every 2 hours) tries again — never given up
      if (owedLeft?.left && owedLeft.got) return relay(0, '评论 goes on');
      if (owedLeft?.left) log(`comments: ${owedLeft.left} still due; the site is busy, tried again at the next scheduled run`);
      return 'done';
    }
    // The work whose turn comes first; wait for it unless the run's time is up
    todo.sort((a, b) => a.s.next - b.s.next || a.t.at - b.t.at);
    const { t, w } = todo[0];
    let s = t.works[w];
    const wait = s.next - Date.now();
    if (Date.now() + Math.max(0, wait) - started > RUN_MS) return relay(todo.length);
    if (wait > 0) { log(`all ${todo.length} waiting works are pausing; next try in ${Math.round(wait / 1000)} s`); await sleep(wait); }
    await refresh(t);
    s = t.works[w];
    if (s.state !== 'waiting') { log(`work ${w}: already ${t.works[w].state === 'done' ? 'collected by the page' : t.works[w].state}`); continue; }
    s.tries++;
    try {
      const work = await fetchWork(t.site, w);
      await put(`inbox/in-${w}.html`, work.html, 'inbox: ' + w);
      Object.assign(s, { state: 'done', title: work.title, doneAt: Date.now(), error: undefined, chapters: work.chapters || undefined });
      fetched++;
      log(`work ${w}: arrived (try ${s.tries})`);
      await saveTask(t);
      // its comments come after (the work is not kept waiting for them): due at once, then once a day
      // for a week; read once this run's works are done (owedComments)
      if (COMMENTS) await owe(w, t.site, true);
    } catch (e) {
      if (!(e instanceof Miss)) throw e;                  // the repository itself failed: stop; the next run goes on
      if (!e.later || (e.message.startsWith('打开失败') && s.tries >= 8)) {
        Object.assign(s, { state: 'failed', error: e.message });
        log(`work ${w}: ${e.message} — not retried`);
        await saveTask(t);
      } else {
        const pause = Math.min(MAX_PAUSE, BACKOFF * 2 ** Math.min(s.tries - 1, 6)) * (0.8 + Math.random() * 0.4);
        Object.assign(s, { next: Date.now() + pause * 1000, error: e.message });
        log(`work ${w}: ${e.message} (try ${s.tries}); again in ${Math.round(pause)} s`);
        if (s.tries % 5 === 0) await saveTask(t);         // the count of tries, now and then
      }
    }
    await sleep(GAP);
  }
}
// Time is up with works still waiting: start the next run (a schedule catches anything missed)
async function relay(n, why) {
  log(why ? `${why}: starting the next run.` : `Run time is up with ${n} works still waiting: starting the next run.`);
  if (env.NO_RELAY) return 'relay';
  try { await api('POST', '/dispatches', { event_type: 'folio-fetch', client_payload: { relay: true, at: Date.now() } }); }
  catch (e) { log('could not start the next run (the schedule will):', e.message); }
  return 'relay';
}

if (import.meta.url === `file://${process.argv[1]}`) run().catch(e => { console.error(e.message); process.exit(1); });
