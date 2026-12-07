// collector.js — the "Folio 收书" bookmark.
//
// Folio turns this file into a bookmark (a javascript: URL) with your sync token and
// inbox id filled in. Tapped on a site page, it runs there, signed in as you:
//   • on a work's page: sends that work to Folio right away
//   • on a list page: adds a checkbox to every work, then sends the ones you pick;
//     works already on your shelf that have new chapters are marked and pre-selected
//   • anywhere: "检查书架更新" looks up every unfinished work on your shelf and sends
//     the ones with new chapters
//   • on any other site: finds the e-book files the page offers for download (EPUB, TXT,
//     HTML, PDF, ZIP — e.g. a public-domain library's book page) and sends the ones you pick
// Works travel through the inbox/ folder of your own private repository (before v1.2.6: a
// secret inbox gist); Folio collects them when it opens.
// With the repository, works are collected in the background: the bookmark leaves the list as a task
// (fetch/tasks/) and starts the repository's workflow (folio-fetch.yml), which fetches them on GitHub's
// servers, so the page can be left at once; a notification follows when they have arrived. While the
// page stays open it collects the same works alongside (usually much faster: the site rarely turns
// the page away), marking each one in the task so the servers skip it. If the task
// cannot be handed over, the works are collected here in the page as before. Works the servers could
// not get (a login is needed, or they are gone) are offered the next time the bookmark is tapped on
// that site, to collect here in the page.
// If the site does not let the page talk to GitHub, the works are copied to the
// clipboard instead, to paste into Folio.
//
// Batches survive interruptions: the list of works and which ones are already delivered
// are saved in this site's local storage after every work. If the phone reloads the page
// (iOS does this to background tabs), tapping the bookmark again offers to continue with
// only the works that are left. The screen is kept awake while a batch runs.
(async () => {
  const CFG = { token: '__TOKEN__', inbox: '__INBOX__', repo: '__REPO__', branch: '__BRANCH__', app: '__APP__', installed: '__INSTALLED__' };
  const API = CFG.repo ? 'https://api.github.com/repos/' + CFG.repo : 'https://api.github.com/gists/' + CFG.inbox;
  // The browser's own fetch, taken from a fresh frame, so a site script that replaced window.fetch
  // does not get to see the token (this narrows the risk; it cannot rule out a hostile page)
  const send = (() => {
    try {
      const f = document.createElement('iframe');
      f.style.display = 'none';
      document.documentElement.appendChild(f);
      const native = f.contentWindow.fetch.bind(f.contentWindow);
      return (url, opts) => native(url, opts);
    } catch { return (url, opts) => fetch(url, opts); }
  })();
  const WAIT = 2500;                                  // pause between page loads, to be polite to the site
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const workId = href => ((href || '').match(/\/works\/(\d+)/) || [])[1];
  const abs = href => new URL(href, location.href).href;

  if (window.__folio) window.__folio.close();

  // ---------- panel (shadow DOM keeps the site's styles out) ----------
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:2147483647';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      .p { margin: 0 auto 12px; max-width: 440px; width: calc(100% - 24px); box-sizing: border-box;
           background: #f6f1e7; color: #2b2622; border-radius: 18px; padding: 14px 16px 12px;
           font: 15px/1.5 "Songti SC", "STSong", "Noto Serif SC", serif; box-shadow: 0 10px 40px rgba(0,0,0,.28);
           animation: up .35s cubic-bezier(.32,.72,0,1); }
      @keyframes up { from { transform: translateY(30px); opacity: 0 } }
      .h { display: flex; align-items: center; gap: 8px; font-weight: 600; letter-spacing: .12em; }
      .h i { flex: 1 }
      .x { border: 0; background: none; font-size: 20px; color: #8a8178; padding: 0 4px; }
      .m { color: #6f665d; font-size: 13px; margin: 6px 0 10px; min-height: 1.5em; white-space: pre-line; }
      .m em { font-style: normal; font-size: 11px; color: #a0522d; background: #ece3d2; border-radius: 999px; padding: 1px 8px; margin-right: 6px; white-space: nowrap; vertical-align: 1px; }
      .r { display: flex; gap: 8px; flex-wrap: wrap; }
      button.b, a.b { flex: 1; border: 0; border-radius: 999px; padding: 9px 12px; font: inherit; font-size: 14px;
                 background: #e9e1d3; color: #2b2622; text-align: center; text-decoration: none; box-sizing: border-box; }
      a.b.a { background: #a0522d; color: #fff; }
      button.b.a { background: #a0522d; color: #fff; }
      button.b:disabled { opacity: .45 }
      .bar { height: 3px; background: #e9e1d3; border-radius: 2px; overflow: hidden; margin-bottom: 10px; display: none; }
      .bar i { display: block; height: 100%; width: 0; background: #a0522d; transition: width .3s; }
    </style>
    <div class="p">
      <div class="h">Folio 收书<i></i><button class="x" title="关闭">×</button></div>
      <div class="m"></div>
      <div class="bar"><i></i></div>
      <div class="r"></div>
    </div>`;
  document.body.appendChild(host);
  const $ = s => shadow.querySelector(s);
  const say = (t, tag = '') => {
    const m = $('.m');
    m.textContent = '';
    const [first, ...rest] = t.split('\n');
    // The title of the work being fetched goes in front of the progress text
    if (tag) { const e = document.createElement('em'); e.textContent = tag; m.append(e); }
    m.append(first);
    if (rest.length) m.append('\n' + rest.join('\n'));
  };
  // A short form of the title: drop a leading 【tag】, keep 12 characters
  // Titles as Folio shows them: no brackets (with what is inside) at either end (ui.js, cleanTitle)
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
  const shortTitle = t => {
    const s = bareTitle(t);
    const c = Array.from(s);
    return c.length > 12 ? c.slice(0, 12).join('') + '…' : s;
  };
  const progress = (i, n) => { $('.bar').style.display = n ? 'block' : 'none'; $('.bar i').style.width = n ? (i / n * 100) + '%' : 0; };
  const buttons = list => {
    $('.r').innerHTML = '';
    for (const [label, fn, accent] of list) {
      // A string instead of a function makes a real link: the tap itself opens it, which is what
      // browsers require before they hand a link to an installed app or to another app
      const link = typeof fn === 'string', b = document.createElement(link ? 'a' : 'button');
      b.className = 'b' + (accent ? ' a' : '');
      b.textContent = label;
      if (link) { b.href = fn; if (/^https?:/.test(fn)) { b.target = '_blank'; b.rel = 'noopener'; } b.onclick = () => setTimeout(() => window.__folio?.close(), 400); }
      else b.onclick = fn;
      $('.r').appendChild(b);
    }
  };
  // "打开 Folio" after delivery. What can really open the installed app differs by platform:
  //  • Computer / Android, bookmark copied from the installed Folio window: a web+folio:// link. Folio's
  //    manifest declares it (protocol_handlers); Chrome and Edge register it with the system when Folio
  //    is installed, so the tap opens the Folio app window (the browser may ask once to allow it).
  //    "在浏览器打开" stays as the second button for when that is not set up.
  //  • Computer / Android otherwise: a link to Folio's own address. Chrome 139+ opens such a link in
  //    the installed app when there is one (navigation capturing); otherwise in a tab of the same
  //    browser, with the same books.
  //  • iPhone: Safari cannot open a home-screen web app, and Folio in a Safari tab keeps a separate,
  //    empty shelf, so the panel says to go back to Folio, which collects the new works by itself as
  //    soon as it comes to the front (and a 收书 notification, if turned on, opens it with one tap).
  // The marker (#from=collect / ?open=) makes Folio collect the inbox at once.
  const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const APP = /^https?:\/\//.test(CFG.app) ? CFG.app : '';
  let lastArrived = null;                            // the last work of the current batch that reached the inbox
  const openButtons = () => {
    if (IOS) return null;
    if (!APP) return null;
    const book = lastArrived ? `book=${encodeURIComponent(lastArrived.id)}&t=${encodeURIComponent(lastArrived.title.slice(0, 80))}` : '';
    const web = APP + '#from=collect' + (book ? '&' + book : '');
    return CFG.installed === 'yes' ? [['打开 Folio', 'web+folio://collect' + (book ? '?' + book : ''), true], ['在浏览器打开', web]] : [['打开 Folio', web, true], ['好', () => window.__folio.close()]];
  };
  const marks = [];
  window.__folio = { close() { host.remove(); marks.forEach(m => m.remove()); delete window.__folio; } };
  $('.x').onclick = () => window.__folio.close();

  // ---------- fetching a whole work ----------
  const getDoc = async url => {
    const r = await fetch(url, { credentials: 'include' });
    if (!r.ok) throw new Error('打开失败 ' + r.status);
    const html = await r.text();
    return { html, doc: new DOMParser().parseFromString(html, 'text/html') };
  };
  const siteDoc = getDoc;
  // Start from the work's first page; pass a content notice if one is shown, then
  // follow the page's own link to the whole work (all chapters on one page).
  async function fetchWork(id) {
    let page = await getDoc(location.origin + '/works/' + id), wholeDone = false;
    for (let hop = 0; hop < 4; hop++) {
      const d = page.doc;
      if (!d.querySelector('#chapters')) {
        const go = [...d.querySelectorAll('a[href]')].find(a => /\?/.test(a.getAttribute('href')) && workId(a.getAttribute('href')) === id);
        if (!go) throw new Error('打不开这篇（可能需要登录）');
        page = await getDoc(abs(go.getAttribute('href')));
        continue;
      }
      const whole = d.querySelector('.chapter.entire a[href]');
      if (whole && !wholeDone) { wholeDone = true; await sleep(800); page = await getDoc(abs(whole.getAttribute('href'))); continue; }
      break;
    }
    const title = page.doc.querySelector('.preface h2.title')?.textContent.trim() || '作品 ' + id;
    return { id, title, html: `<meta name="folio-source" content="${location.origin}/works/${id}">` + page.html };
  }

  // ---------- inbox ----------
  // ---------- the saved batch ----------
  const JOB = 'folio-collect-job';
  const loadJob = () => { try { return JSON.parse(localStorage.getItem(JOB)); } catch { return null; } };
  const saveJob = j => { try { j ? localStorage.setItem(JOB, JSON.stringify(j)) : localStorage.removeItem(JOB); } catch { /* storage full or blocked */ } };
  let lock = null;
  const keepAwake = async on => {
    try {
      if (on && !lock && navigator.wakeLock) { lock = await navigator.wakeLock.request('screen'); lock.onrelease = () => { lock = null; }; }
      if (!on && lock) { await lock.release(); lock = null; }
    } catch { lock = null; }
  };
  // The lock is dropped whenever the page is hidden; take it again on return
  document.addEventListener('visibilitychange', () => { if (!document.hidden && loadJob()) keepAwake(true); });

  let blocked = false;
  const held = [];                                   // works kept for the clipboard when GitHub is unreachable
  async function api(method, body, path = '', accept = 'application/vnd.github+json') {
    const r = await send(API + path, {
      method, body: body && JSON.stringify(body), cache: 'no-store',
      headers: { Authorization: 'Bearer ' + CFG.token, Accept: accept },
    });
    if (r.status === 401) throw new Error('令牌失效了，请在 Folio 里重新生成书签');
    if (!r.ok) { const e = new Error('收件箱出错 ' + r.status); e.status = r.status; throw e; }
    return accept.includes('raw') ? r.text() : r.json();
  }
  const utf8b64 = text => { const b = new TextEncoder().encode(text); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
  // Repository inbox: a work's page is one file (one request); an e-book file goes in as itself,
  // with what its page said about it beside it, both in one commit
  async function putRepo(w) {
    if (!w.b64) {
      const path = `/contents/inbox/in-${w.id}.html`, body = { message: 'inbox: ' + w.id, content: utf8b64(w.html), branch: CFG.branch };
      for (let i = 0; i < 3; i++) {
        try { return await api('PUT', body, path); } catch (e) {
          if (e.status === 422) {                      // sent before and not collected yet: replace it
            try { body.sha = (await api('GET', null, path + '?ref=' + CFG.branch)).sha; } catch { /* gone meanwhile */ }
          } else if (e.status !== 409) throw e;          // 409: the repository moved on during the write
          await sleep(800);
        }
      }
      throw new Error('收件箱一直在被改动，稍后再试');
    }
    const name = `inbox/in-${w.id}.${w.ext}`;
    const file = await api('POST', { content: w.b64, encoding: 'base64' }, '/git/blobs');
    const info = await api('POST', { content: JSON.stringify({ name: w.name, meta: w.meta || null }), encoding: 'utf-8' }, '/git/blobs');
    for (let i = 0; i < 4; i++) {
      const ref = await api('GET', null, '/git/ref/heads/' + CFG.branch);
      const base = await api('GET', null, '/git/commits/' + ref.object.sha);
      const tree = await api('POST', { base_tree: base.tree.sha, tree: [
        { path: name, mode: '100644', type: 'blob', sha: file.sha },
        { path: name + '.meta.json', mode: '100644', type: 'blob', sha: info.sha }] }, '/git/trees');
      const c = await api('POST', { message: 'inbox: ' + w.id, tree: tree.sha, parents: [ref.object.sha] }, '/git/commits');
      try { return await api('PATCH', { sha: c.sha, force: false }, '/git/refs/heads/' + CFG.branch); }
      catch (e) { if (e.status !== 422 && e.status !== 409) throw e; await sleep(800); }
    }
    throw new Error('收件箱一直在被改动，稍后再试');
  }
  // Returns true when the work reached the inbox, false when it is held for the clipboard
  // Chapters per work as last sent from this browser (kept two weeks): an update is only an update
  // when the site has more chapters than both the shelf and what was already sent
  function sentCounts() {
    try {
      const all = JSON.parse(localStorage.getItem('folio-sent-chapters') || '{}'), now = Date.now(), keep = {};
      for (const [w, v] of Object.entries(all)) if (now - v.at < 14 * 864e5) keep[w] = v.n;
      return keep;
    } catch { return {}; }
  }
  function rememberSent(w, html, count) {
    const n = count || +((html || '').match(/Chapters:\s*(\d+)/) || [])[1];
    if (!n) return;
    try {
      const all = JSON.parse(localStorage.getItem('folio-sent-chapters') || '{}');
      all[w] = { n, at: Date.now() };
      localStorage.setItem('folio-sent-chapters', JSON.stringify(all));
    } catch { /* private mode: nothing to remember */ }
  }
  // ---------- the work's comments (shown at chapter ends in Folio) ----------
  // Read from the work's comments pages (at most 5 here; the background reads up to 15), in the same
  // shape as push-workflow/fetch.mjs (parseComments): inbox/cm-<work>.json { w, at, list }.
  // Best effort: a work arrives the same whether or not its comments do.
  function parseComments(doc, authors) {
    const out = [], own = new Set(authors.map(a => a.trim().toLowerCase()));
    for (const li of doc.querySelectorAll('li.comment[id^="comment_"]')) {
      const body = li.querySelector('blockquote.userstuff, .userstuff');
      if (!body) continue;
      const head = li.querySelector('h4.heading, h4.byline, .byline');
      const by = (head?.querySelector('a[href*="/users/"]')?.textContent || head?.querySelector('span')?.textContent || '').trim();
      const chap = (head?.querySelector('.parent')?.textContent || '').match(/(\d+)/);
      const paras = [...body.querySelectorAll('p')].map(p => p.textContent.trim()).filter(Boolean);
      const wrap = li.parentElement?.closest('li');
      const parent = wrap && !wrap.matches('li.comment') ? wrap.previousElementSibling?.id?.replace('comment_', '') || null : null;
      out.push({ id: li.id.replace('comment_', ''), ch: chap ? +chap[1] - 1 : null, by: by || '匿名',
        author: li.classList.contains('byauthor') || own.has(by.toLowerCase()),
        date: (li.querySelector('.posted, .datetime')?.textContent || '').replace(/\s+/g, ' ').trim(),
        text: (paras.length ? paras.join('\n') : body.textContent.trim()).slice(0, 8000), parent });
    }
    return out;
  }
  // A work's comments, read from all its comments pages (the newest are on the last ones) and left in
  // the inbox (inbox/cm-<id>.json). A page the busy site refuses is waited for and asked again, so the
  // pages already read are kept; only after several refusals of one page is the reading given up.
  async function commentsOf(id, authors) {
    // A page of the site that does not load (the connection dropped, often when the site is busy) is
    // tried again like a busy reply; only GitHub not answering means this site blocks sending
    const getDoc = url => siteDoc(url).catch(e => { throw e?.name === 'TypeError' ? new Error('打开失败 网络') : e; });
    const url = k => `${location.origin}/works/${id}?show_comments=true&view_adult=true&view_full_work=true${k > 1 ? `&page=${k}` : ''}`;
    const get = async k => {
      for (let n = 0; ; n++) {
        try {
          const d = await getDoc(url(k));
          if (/^\s*Retry later\s*$/i.test(d.html.slice(0, 400).replace(/<[^>]+>/g, ''))) throw new Error('打开失败 429');
          return d.doc;
        } catch (e) {
          if (!/429|50\d|网络/.test(e?.message || '') || n >= 4) throw e;
          await sleep(15000 * (n + 1));
        }
      }
    };
    const first = await get(1);
    authors ||= [...first.querySelectorAll('.preface .byline a')].map(a => a.textContent.trim()).filter(Boolean);
    const pages = Math.min(200, Math.max(1, ...[...first.querySelectorAll('a[href*="show_comments"]')].map(a => +((a.getAttribute('href') || '').match(/[?&]page=(\d+)/) || [])[1] || 1)));
    const list = parseComments(first, authors);
    for (let k = 2; k <= pages; k++) { await sleep(1200); list.push(...parseComments(await get(k), authors)); }
    const seen = new Set();
    const text = JSON.stringify({ w: String(id), at: Date.now(), list: list.filter(c => !seen.has(c.id) && seen.add(c.id)) });
    const path = `/contents/inbox/cm-${id}.json`, body = { message: 'inbox: comments ' + id, branch: CFG.branch, content: utf8b64(text) };
    try { await api('PUT', body, path); }
    catch (e) { if (e.status !== 422) throw e; body.sha = (await api('GET', null, path + '?ref=' + CFG.branch)).sha; await api('PUT', body, path); }
    return JSON.parse(text).list.length;
  }
  // A work that just arrived is watched for a week by the background (fetch/comments-owed.json, the
  // same as fetch.mjs): its comments read once a day; `had` = read here just now (else due at once)
  async function watchComments(id, had) {
    const path = '/contents/fetch/comments-owed.json', now = Date.now();
    for (let i = 0; i < 3; i++) {
      try {
        let o = {}, sha;
        try { const f = await api('GET', null, path + '?ref=' + CFG.branch); sha = f.sha; o = JSON.parse(decodeURIComponent(escape(atob(f.content.replace(/\n/g, ''))))); } catch (e) { if (e.status !== 404) throw e; }
        o[id] = { ...(o[id] || {}), s: location.origin, tries: 0, since: now, until: now + 7 * 864e5, next: had ? now + 22 * 3600e3 : 0 };
        await api('PUT', { message: 'fetch: comments read ' + id, branch: CFG.branch, content: utf8b64(JSON.stringify(o)), ...(sha ? { sha } : {}) }, path);
        return;
      } catch (e) { if (e.status !== 409 && e.status !== 422) return; await sleep(800); }
    }
  }
  // A work collected here: its comments are left to the background (a work with thousands of them
  // has a hundred pages; reading them here kept the work and the page waiting): due at once, then once
  // a day for a week, a part at a time (fetch.mjs readComments)
  async function sendComments(w) {
    if (!CFG.repo || blocked || w.b64) return;
    await watchComments(String(w.id), false);
  }


  // ---------- 补收评论: the comments of every book on the shelf, read here in the page ----------
  // Only comments: no book is collected again, nothing on the shelf changes. Its place is kept on
  // this device (a reload goes on), and the background's 补收评论 (fetch/comments-all.json) is told
  // which works are done, so the two never read the same work twice.
  const CMJOB = 'folio-comments-all';
  async function tellBackground(done, finished) {
    const path = '/contents/fetch/comments-all.json';
    for (let i = 0; i < 3; i++) {
      try {
        let job = { asked: Date.now() }, sha;
        try { const f = await api('GET', null, path + '?ref=' + CFG.branch); sha = f.sha; job = JSON.parse(decodeURIComponent(escape(atob(f.content.replace(/\n/g, ''))))); } catch (e) { if (e.status !== 404) throw e; }
        if (job.finished && !finished) return;
        job.done = [...new Set([...(job.done || []), ...done])];
        if (finished) job.finished = Date.now();
        await api('PUT', { message: 'fetch: comments of the shelf', branch: CFG.branch, content: utf8b64(JSON.stringify(job)), ...(sha ? { sha } : {}) }, path);
        return;
      } catch (e) { if (e.status !== 409 && e.status !== 422) return; await sleep(800); }
    }
  }
  async function allComments() {
    if (!CFG.repo) { say('补收评论需要 Folio 的设备同步（私有仓库）。'); return buttons([['好', () => window.__folio.close(), true]]); }
    buttons([]);
    say('正在读取书架…');
    const list = (await readShelf()).filter(b => b.w);
    // Only here, before anything is read, does GitHub not answering mean the site blocks sending
    if (blocked) { say('这个网站不让页面往外发数据，补收评论做不了。'); return buttons([['好', () => window.__folio.close(), true]]); }
    let job; try { job = JSON.parse(localStorage.getItem(CMJOB)); } catch {}
    if (!job || Date.now() - job.at > 7 * 864e5) job = { at: Date.now(), done: [], missed: [] };
    const save = () => localStorage.setItem(CMJOB, JSON.stringify(job));
    keepAwake(true);
    let told = 0, total = 0;
    for (let i = 0; i < list.length; i++) {
      const w = String(list[i].w);
      if (job.done.includes(w) || job.missed.includes(w)) continue;
      progress(job.done.length + job.missed.length, list.length);
      for (let k = 0; k < 4; k++) {
        say(`补收评论 ${job.done.length + job.missed.length + 1} / ${list.length}${k ? `　网站忙，等一下再试（${k}/3）` : ''}\n只收评论，不会重新收书。可以开着这一页等它收完。`);
        try { total += await commentsOf(w); job.done.push(w); break; }
        catch (e) {
          // busy, or a connection that dropped (the site's page or GitHub): wait and try again
          const busy = e?.name === 'TypeError' || /429|503|502|网络/.test(e?.message || '');
          if (!busy || k === 3) { job.missed.push(w); break; }                             // gone or needs signing in: leave it
          await sleep(15000 * (k + 1));
        }
      }
      save();
      if (job.done.length - told >= 5) { told = job.done.length; await tellBackground(job.done, false); }
      await sleep(WAIT);
    }
    keepAwake(false);
    progress(1, 1);
    await tellBackground(job.done, !job.missed.length || job.done.length + job.missed.length >= list.length);
    localStorage.removeItem(CMJOB);
    say(`补收评论完成：${job.done.length} 本，共 ${total} 条${job.missed.length ? `；${job.missed.length} 本读不到（可能已删除或要登录）` : ''}。\n下次打开 Folio 时会放进各本书。`);
    buttons([['好', () => window.__folio.close(), true]]);
  }

  async function deliver(w) {
    if (!blocked) {
      try {
        if (CFG.repo) { await putRepo(w); return true; }
        const file = w.b64 ? `in-${w.id}.${w.ext}.b64` : `in-${w.id}.html`;              // one file per work: never twice
        // A file: one line of JSON (file name and what the page says about the book), then the file
        const head = JSON.stringify({ name: w.name, meta: w.meta || null });
        await api('PATCH', { files: { [file]: { content: w.b64 ? head + '\n' + w.b64 : w.html } } });
        return true;
      } catch (e) {
        if (!(e?.name === 'TypeError')) throw e;      // TypeError = the request never left the page
        blocked = true;
      }
    }
    held.push(w.b64 ? { id: w.id, name: w.name, meta: w.meta, b64: w.b64 } : { id: w.id, html: w.html });
    return false;
  }
  let shelf = null;
  async function readShelf() {
    if (shelf) return shelf;
    try {
      let txt;
      if (CFG.repo) {
        try { txt = await api('GET', null, `/contents/inbox/library.json?ref=${CFG.branch}`, 'application/vnd.github.raw+json'); }
        catch (e) { if (e.status === 404) txt = '[]'; else throw e; }
      } else {
        const g = await api('GET');
        const f = g.files['library.json'];
        txt = !f ? '[]' : f.truncated ? await (await send(f.raw_url)).text() : f.content;
      }
      shelf = JSON.parse(txt);
      // Works sent since Folio last wrote this list are already on their way: count what was sent,
      // so the same chapters are never offered (or sent) as an update twice
      const sentNow = sentCounts();
      for (const b of shelf) if (sentNow[b.w] > b.c) b.c = sentNow[b.w];
    } catch (e) {
      if (e?.name === 'TypeError') blocked = true; else throw e;
      shelf = [];
    }
    return shelf;
  }
  // One notification per batch (push.js / folio-push.yml): once every work of the batch has been
  // handled and each delivery is already committed to the repository, tell the repository how many
  // were written and how many failed. Only when a device has turned notifications on (the file
  // push/subscription.json exists) and at least one work arrived. Uses the same token (Contents:
  // read and write); any problem here is ignored, so collecting never depends on it.
  // `last`: the last work of the batch that arrived ({ id, title }); Folio opens its card
  // The last work of the batch, left in the repository (inbox/arrived.json) so Folio opens it however
  // it is brought up next: the notification, the 打开 Folio button or switching back by hand
  async function markArrival(last) {
    const path = '/contents/inbox/arrived.json';
    const body = { message: 'inbox: arrived', branch: CFG.branch,
      content: utf8b64(JSON.stringify({ id: String(last.id), title: String(last.title || '').slice(0, 80), at: Date.now(),
        from: /iPhone|iPod|Android|Mobile/i.test(navigator.userAgent) ? 'phone' : 'computer' })) };   // only that kind of device jumps to it
    for (let i = 0; i < 3; i++) {
      try { await api('PUT', body, path); return; } catch (e) {
        if (e.status !== 422 && e.status !== 409) return;  // 422: the file is there (its sha is needed); 409: it changed meanwhile
        try { body.sha = (await api('GET', null, path + '?ref=' + CFG.branch)).sha; } catch { return; }
      }
    }
  }
  // One notification per batch: a repository_dispatch event; the repository's workflow
  // (folio-push.yml) sends it to every device that turned notifications on (push/subscription*.json)
  // updated: how many of the ok works were already on the shelf (an update, not a new book)
  async function notifyBatch(ok, failed, titles, last, updated = 0) {
    if (!CFG.repo || !ok || blocked) return;
    if (last) await markArrival(last).catch(() => {});
    try {
      const t = new AbortController(); setTimeout(() => t.abort(), 6000);
      const has = await send(API + `/contents/push?ref=${CFG.branch}`, { cache: 'no-store', signal: t.signal,
        headers: { Authorization: 'Bearer ' + CFG.token, Accept: 'application/vnd.github+json' } });
      if (!has.ok || !(await has.json()).some?.(f => /^subscription[^/]*\.json$/.test(f.name))) return;
      await send(API + '/dispatches', { method: 'POST', signal: t.signal, headers: { Authorization: 'Bearer ' + CFG.token, Accept: 'application/vnd.github+json' },
        body: JSON.stringify({ event_type: 'folio-collected', client_payload: { ok, failed, updated, titles: titles.slice(0, 3), last: last || null, at: Date.now() } }) });
    } catch { /* no notification this time; the works are in the inbox all the same */ }
  }
  // ---------- collecting in the background ----------
  const FROM = /iPhone|iPod|Android|Mobile/i.test(navigator.userAgent) ? 'phone' : 'computer';
  const fromB64 = t => new TextDecoder().decode(Uint8Array.from(atob(String(t).replace(/\s/g, '')), c => c.charCodeAt(0)));
  // Leave the works as a task and start the workflow. 'now': it is running; 'later': it could not be
  // started but the task stays (the workflow's schedule takes it within two hours). Throws when nothing
  // was handed over (then the page collects them itself).
  async function submitTask(ids) {
    const id = 't' + Date.now() + '-' + Math.random().toString(36).slice(2, 7), path = `/contents/fetch/tasks/${id}.json`;
    await api('PUT', { message: 'fetch: ' + id, branch: CFG.branch, content: utf8b64(JSON.stringify({ id, at: Date.now(), site: location.origin, from: FROM, ids })) }, path);
    try {
      const r = await send(API + '/dispatches', { method: 'POST', headers: { Authorization: 'Bearer ' + CFG.token, Accept: 'application/vnd.github+json' },
        body: JSON.stringify({ event_type: 'folio-fetch', client_payload: { task: id, at: Date.now() } }) });
      if (!r.ok) throw new Error('后台没有启动 ' + r.status);
    } catch (e) {
      // Not started: take the task back and collect here, or it would be collected twice
      try { const f = await api('GET', null, path + '?ref=' + CFG.branch); await api('DELETE', { message: 'fetch: taken back', sha: f.sha, branch: CFG.branch }, path); }
      catch { return { how: 'later', id }; }
      throw e;
    }
    return { how: 'now', id };
  }
  // Collect these works: in the background when possible, otherwise here in the page.
  // `counts`: chapters the site shows for each work, remembered as sent (so no update is offered twice)
  // Until 2027-01-01 the background cannot run (the month's GitHub Actions minutes are used up, v1.5.14):
  // works are not handed to it, the page collects them all itself (stay on the page until it is done)
  const BACKGROUND_OFF_UNTIL = window.__folioBackgroundFrom ?? Date.parse('2027-01-01T06:00:00Z');   // (tests set the first)
  async function collect(ids, counts = {}) {
    ids = [...new Set(ids.map(String))];
    if (CFG.repo && !blocked && ids.length && Date.now() >= BACKGROUND_OFF_UNTIL) {
      buttons([]);
      say(`正在交给后台 ${ids.length} 篇…`);
      try {
        const task = await submitTask(ids);
        saveJob(null);
        for (const w of ids) if (counts[w]) rememberSent(w, '', counts[w]);
        return alongside(task, ids);
      } catch (e) {
        if (e?.name === 'TypeError') blocked = true;   // the site does not let the page reach GitHub
      }
    }
    return sendAll(ids);
  }
  // The task as it is in the repository ({ sha, t }), and a change to it (written with its sha, again
  // if the servers changed it meanwhile; `change` returns undefined to leave it as it is)
  const RANK = { waiting: 0, twice: 1, failed: 2, done: 3 };
  const readyTask = t => { t.works ||= {}; for (const w of t.ids) t.works[w] ||= { state: 'waiting', tries: 0, next: 0 }; return t; };
  async function taskGet(id) {
    const f = await api('GET', null, `/contents/fetch/tasks/${id}.json?ref=${CFG.branch}`);
    return { sha: f.sha, t: readyTask(JSON.parse(fromB64(f.content))) };
  }
  async function taskUpdate(id, change) {
    for (let i = 0; i < 5; i++) {
      const { sha, t } = await taskGet(id);
      const next = change(t);
      if (next === undefined) return null;
      try { await api('PUT', { message: 'fetch: ' + id, sha, branch: CFG.branch, content: utf8b64(JSON.stringify(next)) }, `/contents/fetch/tasks/${id}.json`); return next; }
      catch (e) { if (e.status !== 409 && e.status !== 422) throw e; await sleep(500 + i * 300); }
    }
    return null;
  }
  // Handed over: while this page stays open it collects the same works too, one by one, skipping any
  // the servers already have; each one it gets is marked done in the task. Whoever finishes the last
  // work sends the batch's one notification (the task's `notified` is claimed with its sha, so never twice).
  async function alongside(task, ids) {
    keepAwake(true);
    const onShelf = new Set((await readShelf().catch(() => [])).map(b => String(b.w)));
    const head = `已交给后台 ✓ ${ids.length} 篇，现在离开也没关系，${task.how === 'now' ? '收好后会发通知' : '两小时内后台会开始收'}。`;
    buttons([['离开', () => window.__folio.close()]]);
    let mine = 0;
    for (const [i, id] of ids.entries()) {
      if (!window.__folio) return;                       // closed: the background goes on alone
      let known = '';
      try { known = shortTitle(blurbs.find(b => b.id === id)?.li.querySelector('h4.heading a[href*="/works/"]')?.textContent); } catch { /* not a list page */ }
      say(`${head}\n留在这里会更快：正在一起收 ${i + 1} / ${ids.length}`, known);
      progress(i, ids.length);
      try {
        const cur = await taskGet(task.id);
        if (cur.t.works[id]?.state !== 'waiting') continue;   // the servers have it already
        const work = await fetchWork(id);
        say(`${head}\n留在这里会更快：正在一起收 ${i + 1} / ${ids.length}`, shortTitle(work.title));
        if (!await deliver(work)) { blocked = false; held.length = 0; break; }   // GitHub out of reach now: the servers go on
        rememberSent(String(id), work.html);
        await sendComments(work);
        mine++;
        await taskUpdate(task.id, t => {
          if ((RANK[t.works[id]?.state] ?? 0) >= RANK.done) return undefined;
          t.works[id] = { ...t.works[id], state: 'done', by: 'page', title: work.title, doneAt: Date.now() };
          return t;
        }).catch(() => {});
      } catch { /* this one stays with the servers */ }
      await sleep(WAIT);
    }
    keepAwake(false);
    progress(0, 0);
    let t;
    try { t = (await taskGet(task.id)).t; } catch { t = null; }
    const waiting = t ? t.ids.filter(w => t.works[w].state === 'waiting') : ids;
    if (waiting.length) {
      say(`已交给后台 ✓ ${ids.length} 篇${mine ? `，这里已经收好 ${mine} 篇` : ''}。\n其余 ${waiting.length} 篇后台会继续收，收好后会发通知，现在可以离开了。`);
      buttons([['好', () => window.__folio.close(), true]]);
      return;
    }
    // Everything is in: the batch's notification, unless the servers already sent it
    let claimed = false;
    await taskUpdate(task.id, x => { claimed = !x.notified; if (!claimed) return undefined; x.notified = Date.now(); return x; }).catch(() => { claimed = false; });
    const done = t.ids.filter(w => t.works[w].state === 'done').sort((a, b) => t.works[a].doneAt - t.works[b].doneAt);
    const failedN = t.ids.filter(w => t.works[w].state === 'failed').length;
    const updated = done.filter(w => onShelf.has(w)).length;
    const lastId = done.at(-1);
    lastArrived = lastId ? { id: lastId, title: bareTitle(t.works[lastId].title) } : null;
    if (claimed) await notifyBatch(done.length, failedN, done.map(w => shortTitle(t.works[w].title)), lastArrived, updated);
    finish(done.length, failedN ? `\n${failedN} 篇没能收到（需要登录或已删除）。` : '', updated);
  }

  // Works the background could not collect, for this site: { sha, all, mine }
  async function failedHere() {
    if (!CFG.repo || blocked) return null;
    try {
      const f = await api('GET', null, `/contents/fetch/failed.json?ref=${CFG.branch}`);
      const all = JSON.parse(fromB64(f.content));
      return { sha: f.sha, all, mine: all.filter(x => x.site === location.origin) };
    } catch { return null; }
  }
  // Take works off that list (collected here now, or not wanted)
  async function dropFailed(ids) {
    for (let i = 0; i < 4; i++) {
      const f = await failedHere();
      if (!f) return;
      const keep = f.all.filter(x => !(x.site === location.origin && ids.includes(String(x.w))));
      try { await api('PUT', { message: 'fetch: failed handled', sha: f.sha, branch: CFG.branch, content: utf8b64(JSON.stringify(keep)) }, '/contents/fetch/failed.json'); return; }
      catch (e) { if (e.status !== 409 && e.status !== 422) return; await sleep(600); }
    }
  }
  function offerRetake(miss) {
    const ids = [...new Set(miss.mine.map(x => String(x.w)))];
    const why = [...new Set(miss.mine.map(x => x.error).filter(Boolean))].slice(0, 2).join('、') || '可能需要登录';
    say(`后台有 ${ids.length} 篇没能收到（${why}）。\n要在这个页面补收吗？补收时请留在这个页面，直到完成。`);
    buttons([
      ['以后再说', start],
      ['不要了', async () => { await dropFailed(ids); start(); }],
      [`补收 ${ids.length} 篇`, async () => { await dropFailed(ids); sendAll(ids); }, true],
    ]);
  }

  function finish(n, extra = '', updated = 0) {
    progress(0, 0);
    if (held.length) {
      say(`已抓好 ${held.length} 篇，但没能连到 GitHub（网络不稳，或这个网站不让页面连出去）。\n网络恢复后再点一次书签就能接着送；也可以点「复制」，再去 Folio 里「粘贴剪贴板里的作品」。${extra}`);
      buttons([['复制', async () => {
        await navigator.clipboard.writeText(JSON.stringify({ app: 'folio-bundle', items: held.map(h => h.b64 ? { name: h.name, meta: h.meta, b64: h.b64 } : { html: h.html }) }));
        const job = loadJob();
        if (job) { job.done.push(...held.map(h => h.id)); job.done.length >= job.ids.length ? saveJob(null) : saveJob(job); }
        say('已复制，打开 Folio 粘贴吧');
      }, true], ['关闭', () => window.__folio.close()]]);
    } else {
      const open = n ? openButtons() : null;
      // Sent is not shelved: Folio takes the works in when it opens (and opens the last one, within 15 minutes)
      const how = IOS ? '切回主屏幕的 Folio，会马上收进书架，并打开最后一本。'
        : open ? '点「打开 Folio」，会马上收进书架，并打开最后一本。' : '打开 Folio 时会收进书架，并打开最后一本。';
      // New books and updates of books already on the shelf are told apart
      const what = updated >= n ? `${n} 本更新` : updated ? `${n - updated} 本新书、${updated} 本更新` : `${n} 本新书`;
      const how2 = updated >= n ? how.replace('收进书架，并打开最后一本', '更新书架上的书') : how;
      say(n ? `已送出 ✓ ${what}\n${how2}${extra}` : '没有需要送的作品。' + extra);
      buttons(open || [['好', () => window.__folio.close(), true]]);
    }
  }
  // Send a batch; `job` is the saved record, so a reload can pick up where this stopped
  async function sendAll(ids, job = { ids: [...new Set(ids)], done: [], failed: {}, at: Date.now() }) {
    saveJob(job);
    keepAwake(true);
    buttons([]);
    const total = job.ids.length;
    let sent = 0, updated = 0;
    const arrived = [];
    lastArrived = null;
    const onShelf = new Set((await readShelf().catch(() => [])).map(b => String(b.w)));   // already on the shelf = an update
    for (const id of job.ids) {
      if (job.done.includes(id)) continue;
      const n = job.done.length + Object.keys(job.failed).length + 1;
      const hint = '\n请保持这个页面打开。如果页面被刷新，再点一次书签就能接着送。';
      // On a list page the title is already on screen; otherwise it appears once the work is opened
      let known = '';
      try { known = shortTitle(blurbs.find(b => b.id === id)?.li.querySelector('h4.heading a[href*="/works/"]')?.textContent); } catch { /* not a list page */ }
      say(`正在抓取 ${Math.min(n, total)} / ${total}${known ? '' : ' …'}` + hint, known);
      progress(n - 1, total);
      try {
        const work = await fetchWork(id);
        say(`正在抓取 ${Math.min(n, total)} / ${total}` + hint, shortTitle(work.title));
        if (await deliver(work)) { job.done.push(id); sent++; rememberSent(String(id), work.html); if (onShelf.has(String(id))) updated++; arrived.push(shortTitle(work.title)); lastArrived = { id, title: bareTitle(work.title) }; await sendComments(work); }
        delete job.failed[id];
      } catch (e) {
        job.failed[id] = e.message;
      }
      saveJob(job);
      await sleep(WAIT);
    }
    keepAwake(false);
    const failed = Object.keys(job.failed);
    if (!held.length) saveJob(failed.length ? { ...job, ids: failed, done: [], failed: job.failed } : null);
    const already = total - sent - failed.length - held.length;
    // This batch: every work now in the inbox (also those an interrupted earlier run delivered), and
    // every work that did not get there (could not be fetched, or held because GitHub was unreachable)
    await notifyBatch(job.done.length, failed.length + held.length, arrived, lastArrived, updated);
    finish(sent, (already > 0 ? `\n（其中 ${already} 篇之前已经送过）` : '')
      + (failed.length ? `\n${failed.length} 篇失败：${job.failed[failed[0]]}。再点一次书签可以重试。` : ''), updated);
  }

  // ---------- update check ----------
  const countOf = text => parseInt((text || '').split('/')[0].replace(/\D/g, '')) || 0;
  async function checkShelf() {
    buttons([]);
    say('正在读取书架…');
    const list = (await readShelf()).filter(b => !b.done);
    if (!list.length) return finish(0, '\n书架上没有连载中的作品。');
    const found = [], counts = {};
    for (let i = 0; i < list.length; i++) {
      say(`检查连载 ${i + 1} / ${list.length}　发现 ${found.length} 篇有更新`);
      progress(i, list.length);
      try {
        const { doc } = await getDoc(location.origin + '/works/' + list[i].w);
        const n = countOf(doc.querySelector('dl.stats dd.chapters')?.textContent);
        if (n > list[i].c) { found.push(list[i].w); counts[list[i].w] = n; }
      } catch { /* skip this one */ }
      await sleep(WAIT);
    }
    if (!found.length) return finish(0, '\n所有连载都是最新的。');
    await collect(found, counts);
  }

  // ---------- what kind of page is this? ----------
  const here = workId(location.pathname);
  const blurbs = [...document.querySelectorAll('li.blurb')]
    .map(li => ({ li, id: workId(li.querySelector('h4.heading a[href*="/works/"]')?.getAttribute('href')) }))
    .filter(b => b.id);

  const pending = loadJob();
  const left = pending ? pending.ids.filter(id => !pending.done.includes(id)) : [];
  if (left.length && Date.now() - pending.at < 3 * 864e5) {
    // An unfinished batch from before (the page was reloaded or closed): offer to continue
    const failedOnly = left.every(id => pending.failed?.[id]);
    say(failedOnly ? `上次有 ${left.length} 篇没送成功，要重试吗？`
      : `上次的批量收书还有 ${left.length} 篇没送完（已送 ${pending.done.length} 篇），要继续吗？`);
    buttons([
      ['放弃', () => { saveJob(null); window.__folio.close(); }],
      [failedOnly ? '重试' : '继续', () => collect(left), true],
    ]);
  } else {
    // Works the background could not get on this site: offer them first
    const miss = await failedHere();
    if (miss?.mine.length) offerRetake(miss); else await start();
  }

  async function start() {
    if (here) {
      // A work: send it straight away
      collect([here], { [here]: countOf(document.querySelector('dl.stats dd.chapters')?.textContent) });
    } else if (blurbs.length) {
      // A list: checkboxes on every work
      const lib = await readShelf();
      const known = new Map(lib.map(b => [b.w, b]));
      const picked = new Set(), counts = {};
      const update = () => {
        say(`已选 ${picked.size} 篇　（书架上有新章节的已帮你勾上）`);
        buttons([
          [picked.size === blurbs.length ? '全不选' : '全选', () => {
            const all = picked.size !== blurbs.length;
            blurbs.forEach(b => { b.box.checked = all; all ? picked.add(b.id) : picked.delete(b.id); });
            update();
          }],
          ['查更新', checkShelf],
          ['补收评论', allComments],
          [`送出 ${picked.size} 篇`, () => picked.size && collect([...picked], counts), true],
        ]);
      };
      for (const b of blurbs) {
        const tag = document.createElement('label');
        tag.style.cssText = 'position:absolute;top:8px;right:8px;z-index:10;display:flex;align-items:center;gap:6px;'
          + 'background:#f6f1e7;color:#2b2622;border-radius:999px;padding:4px 10px;font:13px/1.4 serif;box-shadow:0 2px 8px rgba(0,0,0,.18)';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.style.cssText = 'width:18px;height:18px;accent-color:#a0522d;margin:0';
        const mine = known.get(b.id), now = countOf(b.li.querySelector('dd.chapters')?.textContent);
        if (now) counts[b.id] = now;
        const note = document.createElement('span');
        if (mine) note.textContent = now > mine.c ? `书架上 · 新 +${now - mine.c} 章` : '书架上';
        tag.append(box, note);
        if (getComputedStyle(b.li).position === 'static') b.li.style.position = 'relative';
        b.li.appendChild(tag);
        marks.push(tag);
        b.box = box;
        if (mine && now > mine.c) { box.checked = true; picked.add(b.id); }
        box.onchange = () => { box.checked ? picked.add(b.id) : picked.delete(b.id); update(); };
      }
      update();
    } else if (fileLinks().length) {
      pickFiles(fileLinks());
    } else {
      say('这一页没有可以收的作品或电子书文件。可以检查书架上连载的更新，或者把书架上每本书的评论收一遍（只收评论）。');
      buttons([['补收评论', allComments], ['检查书架更新', checkShelf, true]]);
    }
  }

  // ---------- e-book files offered on the page ----------
  // Links whose address ends in an e-book format (also the "book.epub3.images" style some
  // libraries use). Each file is downloaded with this page's own access and sent as-is.
  function fileLinks() {
    const seen = new Set(), out = [];
    for (const a of document.querySelectorAll('a[href]')) {
      let url;
      try { url = new URL(a.getAttribute('href'), location.href); } catch { continue; }
      const m = url.pathname.toLowerCase().match(/\.(epub|txt|html?|pdf|zip)(?:[.\d\w-]*)$/) || url.pathname.toLowerCase().match(/\.(epub)\d?\.(?:images|noimages)$/);
      if (!m || !/^https?:$/.test(url.protocol) || seen.has(url.href)) continue;
      if (m[1].startsWith('htm') && !/download|下载/i.test(a.textContent + a.getAttribute('download'))) continue;   // ordinary page links are not books
      seen.add(url.href);
      out.push({ url: url.href, ext: m[1].replace('htm', 'html').replace('htmll', 'html'), label: (a.textContent || '').replace(/\s+/g, ' ').trim() || url.pathname.split('/').pop() });
    }
    return out;
  }
  // What the page says about the book, from the common ways sites describe one: schema.org
  // data (JSON-LD or itemprop), Open Graph / book meta tags, then plain page elements
  function pageMeta() {
    const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
    const meta = sel => clean(document.querySelector(sel)?.getAttribute('content'));
    let ld = {};
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const all = [].concat(JSON.parse(s.textContent)).flatMap(x => x['@graph'] || [x]);
        const b = all.find(x => /Book|CreativeWork|Novel/.test([].concat(x['@type']).join(' ')));
        if (b) { ld = b; break; }
      } catch { /* not JSON */ }
    }
    const names = v => [].concat(v || []).map(a => clean(typeof a === 'string' ? a : a?.name)).filter(Boolean);
    const authors = names(ld.author).length ? names(ld.author)
      : [...document.querySelectorAll('[itemprop="author"], [itemprop="creator"], a[rel="author"]')].map(e => clean(e.getAttribute('content') || e.textContent)).filter(Boolean).slice(0, 4);
    const fallbackAuthor = meta('meta[name="author"]') || meta('meta[property="book:author"]') || meta('meta[property="og:book:author"]');
    const image = [].concat(ld.image || [])[0];
    const cover = (typeof image === 'string' ? image : image?.url) || meta('meta[property="og:image"]') || meta('meta[name="twitter:image"]')
      || document.querySelector('[itemprop="image"]')?.getAttribute('src') || document.querySelector('img[class*="cover" i]')?.getAttribute('src') || '';
    return {
      title: clean(ld.name) || meta('meta[property="og:title"]') || clean(document.querySelector('[itemprop="name"]')?.textContent) || clean(document.querySelector('h1')?.textContent) || clean(document.title),
      authors: authors.length ? [...new Set(authors)] : fallbackAuthor ? [fallbackAuthor] : [],
      summary: clean(ld.description) || meta('meta[property="og:description"]') || meta('meta[name="description"]') || clean(document.querySelector('[itemprop="description"]')?.textContent),
      cover: cover ? new URL(cover, location.href).href : '',
      url: location.href.split('#')[0],
    };
  }
  // The cover picture, if this page is allowed to read it (most sites serve their own images)
  async function coverData(url) {
    if (!url) return '';
    try {
      const r = await fetch(url, { credentials: 'include' });
      if (!r.ok || !/^image\//.test(r.headers.get('content-type') || '')) return '';
      const blob = await r.blob();
      if (blob.size > 1.5 * 1048576) return '';
      return await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => res(''); fr.readAsDataURL(blob); });
    } catch { return ''; }
  }

  function pickFiles(list) {
    const info = pageMeta();
    const title = info.title.slice(0, 80);
    // One copy of the book is enough: EPUB first, then TXT, then the rest
    const order = ['epub', 'txt', 'html', 'pdf', 'zip'];
    const first = [...list].sort((a, b) => order.indexOf(a.ext) - order.indexOf(b.ext))[0];
    const picked = new Set([first.url]);
    const draw = () => {
      say(`${title.slice(0, 24)}${info.authors.length ? ' · ' + info.authors.join('、').slice(0, 20) : ''}\n这一页有 ${list.length} 个电子书文件，选要送到 Folio 的：\n` + list.map((f, i) => `${picked.has(f.url) ? '☑' : '☐'} ${i + 1}. ${f.ext.toUpperCase()} · ${f.label.slice(0, 30)}`).join('\n'));
      buttons([
        ...list.slice(0, 6).map((f, i) => [`${picked.has(f.url) ? '✓ ' : ''}${i + 1}`, () => { picked.has(f.url) ? picked.delete(f.url) : picked.add(f.url); draw(); }]),
        [`送出 ${picked.size} 个`, () => picked.size && sendFiles(list.filter(f => picked.has(f.url)), title, info), true],
      ]);
    };
    draw();
  }
  async function sendFiles(files, title, info = {}) {
    buttons([]);
    keepAwake(true);
    const meta = { ...info, cover: await coverData(info.cover) };
    let sent = 0;
    const errors = [], names = [];
    lastArrived = null;
    for (const [i, f] of files.entries()) {
      say(`正在下载 ${i + 1} / ${files.length}：${title}（${f.ext.toUpperCase()}）…`);
      progress(i, files.length);
      try {
        const r = await fetch(f.url, { credentials: 'include' });
        if (!r.ok) throw new Error('下载失败 ' + r.status);
        const bytes = new Uint8Array(await r.arrayBuffer());
        if (bytes.length > 20 * 1048576) throw new Error('文件超过 20 MB，请下载后在 Folio 里导入');
        let bin = '';
        for (let k = 0; k < bytes.length; k += 0x8000) bin += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
        let h = 0x811c9dc5;
        for (const c of f.url) { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193); }
        const name = (title || 'book').replace(/[\\/:*?"<>|]/g, ' ').slice(0, 60) + '.' + f.ext;
        if (await deliver({ id: 'f' + (h >>> 0).toString(36), ext: f.ext, name, meta, b64: btoa(bin) })) { sent++; names.push(name.replace(/\.\w+$/, '')); lastArrived = { id: 'f' + (h >>> 0).toString(36), title: (title || '').slice(0, 80) }; }
      } catch (e) {
        errors.push(e?.name === 'TypeError' ? '这个网站不允许页面下载这个文件（下载地址在别的网站上），请手动下载后导入' : e.message);
      }
    }
    keepAwake(false);
    await notifyBatch(sent, errors.length + held.length, names, lastArrived);
    finish(sent, errors.length ? `\n${errors.length} 个失败：${errors[0]}` : '');
  }
})().catch(e => alert('Folio 收书出错：' + e.message));
