// footprints.js — the 足迹 and 摘录 pages (bottom navigation).
//
// 足迹: a reading calendar. Every day a book was open is marked; tapping a day lists the works read
// that day — which chapters (第 3–5 章), about how many characters (约 1.2 万字) and 读完 when it was
// finished that day — and tapping one opens it where you were at the end of that day. The day's
// heading sums it up (3 本 · 约 4 万字). Days come from the reading sessions (one record per opening:
// start, end, from / to positions); a session that runs past midnight counts on every day it
// touches, its characters shared out by the time on each day. Before v1.2 only the minutes per day
// were kept (the daily store): those days are marked too, without details, and their books open
// where you are now. Below, 那年今日: this date in earlier years (only when there is something).
// No reading time, streaks or page counts (pages change with the font size).
//
// 摘录: every highlight, note and review, newest first. Found the way books are found on the shelf:
// a search box (book, author, the quoted words, notes, reviews; 简繁 and full / half width alike),
// the shelf's own filter panel (folders, tags, CP, characters, length, rating…), and the kind
// (高亮 / 批注 / 书评). Tapping a book's name shows only that book. Tapping a highlight opens the book
// on it, a review the book's ratings. On a wide window the search and filters sit in a column on
// the left and the excerpts in columns on the right.

const ymdOf = ts => new Date(ts).toLocaleDateString('sv');            // "2026-11-29", local time
const WEEK = ['一', '二', '三', '四', '五', '六', '日'];
const fmtChars = n => n >= 10000 ? `约 ${(n / 10000).toFixed(n >= 100000 ? 0 : 1)} 万字` : n >= 100 ? `约 ${Math.round(n / 100) * 100} 字` : '';

const Foot = {
  month: null,          // first day of the month on screen
  day: null,            // "YYYY-MM-DD" chosen
  data: null,           // { days: Map(day → Map(bookId → entry)), metas: Map }

  // Reading days, from sessions and the old per-day minutes.
  // entry: { at (last time that day), to (place reached), chFrom, chTo, chars, done, old }
  async load() {
    const metas = new Map((await DB.allMeta()).filter(m => !m.trashedAt).map(m => [m.id, m]));
    const days = new Map();
    const entry = (day, bookId) => {
      const d = days.get(day) || days.set(day, new Map()).get(day);
      return d.get(bookId) || d.set(bookId, { at: 0, to: null, chFrom: Infinity, chTo: -1, chars: 0, done: false, old: false }).get(bookId);
    };
    for (const r of await DB.allDaily()) if (r.ms > 0 && metas.has(r.bookId)) entry(r.date, r.bookId).old = true;
    for (const s of await DB.allSessions()) {
      const m = metas.get(s.bookId);
      if (!s.start || !m) continue;
      const end = Math.max(s.end || s.start, s.start), span = Math.max(1, end - s.start);
      // characters read: how far the place moved, over the whole book (never less than nothing)
      const moved = Math.max(0, ((s.to?.pct ?? 0) - (s.from?.pct ?? 0)) / 100) * (m.words || 0);
      for (let d = new Date(s.start); d.setHours(0, 0, 0, 0) <= end; d.setDate(d.getDate() + 1)) {
        const next = new Date(d); next.setDate(next.getDate() + 1);
        const share = (Math.min(end, next) - Math.max(s.start, d)) / span;      // the part of the session on this day
        const e = entry(ymdOf(d), s.bookId);
        e.chars += moved * (span === 1 ? 1 : share);
        if (s.from) e.chFrom = Math.min(e.chFrom, s.from.ch);
        if (s.to) { e.chTo = Math.max(e.chTo, s.to.ch); e.chFrom = Math.min(e.chFrom, s.to.ch); }
        if (end >= e.at) { e.at = end; e.to = s.to || e.to; }
      }
    }
    // finished that day: a read-through ending on it
    for (const m of metas.values()) for (const t of [...(m.finished || []), ...(m.readThroughs || []).map(r => r.end)].filter(Boolean)) {
      const d = days.get(ymdOf(t))?.get(m.id);
      if (d) d.done = true;
    }
    this.data = { days, metas };
  },

  async render() {
    const page = document.getElementById('page-foot');
    await this.load();
    const today = ymdOf(Date.now());
    if (!this.month) { const t = new Date(); this.month = new Date(t.getFullYear(), t.getMonth(), 1); }
    if (!this.day || !this.data.days.has(this.day)) this.day = this.data.days.has(today) ? today : [...this.data.days.keys()].sort().pop() || today;
    if (!this.data.days.size) {
      page.innerHTML = `<h1 class="page-title">足迹</h1>${emptyTab('cal', '还没有阅读足迹', '读过的书会按日期记在这里，点一下回到那天读到的地方。')}`;
      return;
    }
    page.innerHTML = `<h1 class="page-title">足迹</h1>
      <div class="fp-wrap"><div class="fp-side"><div class="cal">${this.monthHTML()}</div></div>
      <div class="fp-main"><div class="cal-day"></div><div class="cal-past"></div></div></div>`;
    this.drawDay();
    this.drawPast();
    page.querySelector('.cal').onclick = e => {
      const nav = e.target.closest('[data-m]');
      if (nav) { this.month = new Date(this.month.getFullYear(), this.month.getMonth() + +nav.dataset.m, 1); page.querySelector('.cal').innerHTML = this.monthHTML(); return; }
      const c = e.target.closest('[data-day]');
      if (!c || !this.data.days.has(c.dataset.day)) return;
      this.day = c.dataset.day;
      page.querySelectorAll('.cal-cell.on').forEach(x => x.classList.remove('on'));
      c.classList.add('on');
      this.drawDay();
    };
    page.onclick = e => {
      const a = e.target.closest('.fp-book');
      if (!a) return;
      e.preventDefault();
      const to = a.dataset.to ? JSON.parse(a.dataset.to) : null;
      openBook(a.dataset.id, a.querySelector('.cover'), false, to);
    };
  },

  monthHTML() {
    const y = this.month.getFullYear(), m = this.month.getMonth(), today = ymdOf(Date.now());
    const first = (new Date(y, m, 1).getDay() + 6) % 7, n = new Date(y, m + 1, 0).getDate();
    const cells = Array.from({ length: first }, () => '<span class="cal-cell blank"></span>');
    for (let d = 1; d <= n; d++) {
      const key = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`, read = this.data.days.get(key);
      cells.push(`<button class="cal-cell${read ? ' read' : ''}${key === today ? ' today' : ''}${key === this.day ? ' on' : ''}" data-day="${key}"${read ? '' : ' disabled'}>
        <span>${d}</span>${read ? `<i style="--n:${Math.min(read.size, 3)}"></i>` : ''}</button>`);
    }
    const now = new Date(), atEnd = y > now.getFullYear() || (y === now.getFullYear() && m >= now.getMonth());
    return `<div class="cal-head"><button data-m="-1" aria-label="上个月">‹</button><b>${y} 年 ${m + 1} 月</b><button data-m="1" aria-label="下个月"${atEnd ? ' disabled' : ''}>›</button></div>
      <div class="cal-grid">${WEEK.map(w => `<span class="cal-wd">${w}</span>`).join('')}${cells.join('')}</div>`;
  },

  // "读了第 3–5 章 · 约 1.2 万字" (and 读完)
  bookRow(m, e) {
    const parts = [];
    if (e.chTo >= 0) parts.push(e.chFrom < e.chTo ? `读了第 ${e.chFrom + 1}–${e.chTo + 1} 章` : `读了第 ${e.chTo + 1} 章`);
    if (fmtChars(e.chars)) parts.push(fmtChars(e.chars));
    const sub = parts.join(' · ') || (e.old ? '这天读过（早期记录没有细节）' : (m.authors || []).join('、'));
    return `<a href="#" class="fp-book" data-id="${esc(m.id)}"${e.to ? ` data-to='${esc(JSON.stringify(e.to))}'` : ''}>
      ${jacket(m, 'ft-cover')}<div class="ft-info"><div class="fp-title">${esc(bookName(m.title))}${e.done ? '<em class="fp-done">读完</em>' : ''}</div><div class="fp-sub">${esc(sub)}</div></div></a>`;
  },
  booksOf(day) {
    return [...(this.data.days.get(day) || new Map()).entries()].sort((a, b) => b[1].at - a[1].at)
      .map(([id, e]) => this.bookRow(this.data.metas.get(id), e)).join('');
  },
  // "3 本 · 约 4 万字"
  summary(day) {
    const d = this.data.days.get(day);
    if (!d) return '';
    const chars = [...d.values()].reduce((n, e) => n + e.chars, 0);
    return [`${d.size} 本`, fmtChars(chars)].filter(Boolean).join(' · ');
  },
  drawDay() {
    const box = document.querySelector('#page-foot .cal-day'), [y, m, d] = this.day.split('-').map(Number);
    const list = this.booksOf(this.day);
    box.innerHTML = `<h2 class="fp-h">${m} 月 ${d} 日${this.day === ymdOf(Date.now()) ? ' · 今天' : y !== new Date().getFullYear() ? ` · ${y}` : ''}<small>${this.summary(this.day)}</small></h2>${list || '<p class="fp-none">这一天没有读书。</p>'}`;
  },
  // 那年今日: this date in earlier years
  drawPast() {
    const box = document.querySelector('#page-foot .cal-past'), now = new Date(), md = ymdOf(now).slice(4);
    const years = [...this.data.days.keys()].filter(k => k.slice(4) === md && +k.slice(0, 4) < now.getFullYear()).sort().reverse();
    box.innerHTML = years.length ? `<h2 class="fp-h">那年今日</h2>` + years.map(k => `<div class="fp-year">${now.getFullYear() - +k.slice(0, 4)} 年前 · ${k.slice(0, 4)}<small>${this.summary(k)}</small></div>${this.booksOf(k)}`).join('') : '';
  },
};

function emptyTab(icon, title, sub) {
  const svg = icon === 'cal'
    ? '<rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/><circle cx="12" cy="15" r="1.4" fill="currentColor" stroke="none"/>'
    : '<path d="M15.2 4.3a1.8 1.8 0 0 1 2.5 0l2 2a1.8 1.8 0 0 1 0 2.5L10.4 18.1 6 19l.9-4.4z"/><path d="m13.6 6 4.4 4.4"/><path d="M4 21.2h16" opacity=".55"/>';
  return `<div class="empty tab-empty"><div class="tab-empty-icon"><svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${svg}</svg></div>
    <p class="empty-title">${title}</p><p class="empty-sub">${sub}</p></div>`;
}

// ================= 摘录 =================
const Clip = {
  q: '',                // search words
  flt: null,            // the shelf's filter (folders, tags, CP…), applied to the books
  book: '',             // only this book (tapped its name)
  kind: 'all',          // all | mark | note | review | comment (kept comments, v1.5.2)
  items: [], metas: null,

  async render() {
    const page = document.getElementById('page-clip');
    const metas = this.metas = new Map((await DB.allMeta()).filter(m => !m.trashedAt).map(m => [m.id, m]));
    const notes = (await DB.allNotes()).filter(n => n.type === 'mark' && metas.has(n.bookId));
    const items = this.items = notes.map(n => ({ kind: noteTexts(n).length ? 'note' : 'mark', at: n.updatedAt || n.createdAt || 0, n, m: metas.get(n.bookId) }));
    for (const m of metas.values()) for (const r of reviewsOf(m)) items.push({ kind: 'review', at: r.at, r, m });
    for (const f of await DB.allCmFavs()) if (metas.has(f.bookId)) items.push({ kind: 'comment', at: f.at, f, m: metas.get(f.bookId) });
    for (const i of items) i.text = normText([bookName(i.m.title), ...(i.m.authors || []), i.n?.text, ...(i.n ? noteTexts(i.n).map(c => c.text) : []), i.r?.text, i.f?.text, i.f?.by].filter(Boolean).join('\n'));
    if (!items.length) {
      page.innerHTML = `<h1 class="page-title">摘录</h1>${emptyTab('clip', '还没有摘录', '在书里选中文字可以高亮、写批注；读完写的书评、收藏的评论也会在这里。')}`;
      return;
    }
    if (this.book && !metas.has(this.book)) this.book = '';
    page.innerHTML = `<h1 class="page-title">摘录</h1>
      <div class="clip-wrap"><div class="clip-side">
        <div class="clip-find"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
          <input type="search" placeholder="搜书名、原文、批注、书评、评论" value="${esc(this.q)}" enterkeyhint="search"><button class="clip-filter" aria-label="筛选"></button></div>
        <div class="clip-kinds"></div><div class="clip-on"></div>
      </div><div class="clip-list"></div></div>`;
    const input = page.querySelector('.clip-find input');
    let t;
    input.oninput = () => { clearTimeout(t); t = setTimeout(() => { this.q = input.value; this.draw(); }, 160); };
    page.querySelector('.clip-filter').onclick = () => this.openFilter();
    page.querySelector('.clip-kinds').onclick = e => { const b = e.target.closest('[data-k]'); if (b) { this.kind = b.dataset.k; this.draw(); } };
    page.querySelector('.clip-on').onclick = e => {
      const x = e.target.closest('[data-off]');
      if (!x) return;
      if (x.dataset.off === 'book') this.book = ''; else if (x.dataset.off === 'flt') this.flt = null;
      this.draw();
    };
    page.querySelector('.clip-list').onclick = async e => {
      const name = e.target.closest('.clip-name');
      if (name) { e.preventDefault(); e.stopPropagation(); this.book = name.dataset.id; this.draw(); scrollTo({ top: 0, behavior: 'smooth' }); return; }
      const card = e.target.closest('.clip-card-btn');
      if (card) {
        e.preventDefault(); e.stopPropagation();
        const f = card.dataset.fav && this.items.find(i => i.f?.id === card.dataset.fav)?.f;
        if (f) { QuoteCard.open({ text: f.text, ch: f.ch, createdAt: f.at, color: 'yellow' }, metas.get(f.bookId)); return; }
        const n = notes.find(x => x.id === card.dataset.note); if (n) QuoteCard.open(n, metas.get(n.bookId)); return;
      }
      const unkeep = e.target.closest('.clip-unkeep');
      if (unkeep) { e.preventDefault(); e.stopPropagation(); await DB.delCmFav(unkeep.dataset.fav); toast('已取消收藏'); this.render(); return; }
      const a = e.target.closest('.clip-item');
      if (!a) return;
      e.preventDefault();
      if (a.dataset.note) { await openBook(a.dataset.id); Reader.goTo(+a.dataset.ch, +a.dataset.off, a.dataset.note); }
      else if (a.dataset.fav) {                                    // a kept comment: the end of its chapter
        await openBook(a.dataset.id);
        const R = Reader, last = (R.book?.chapters?.length || 1) - 1;
        R.commit(R.show(R.views[R.top], Math.min(+a.dataset.ch || 0, last), 'last'));
      }
      else Ratings.details(a.dataset.id);
    };
    this.draw();
  },
  // The excerpts that pass the book filters (filter panel, one book, search), before the kind
  passing(f = this.flt) {
    const under = f?.folder ? Library.under(f.folder) : null, k = normText(this.q.trim());
    return this.items.filter(i => (!f || passFilter(i.m, f, under)) && (!this.book || i.m.id === this.book) && (!k || i.text.includes(k)));
  },
  draw() {
    const page = document.getElementById('page-clip');
    if (!page.querySelector('.clip-list')) return;
    const base = this.passing(), isKind = (i, k) => k === 'all' || i.kind === k || (k === 'mark' && i.kind === 'note');
    const kinds = [['all', '全部'], ['mark', '高亮'], ['note', '批注'], ['review', '书评'], ['comment', '评论']];
    page.querySelector('.clip-kinds').innerHTML = kinds.map(([k, n]) => `<button data-k="${k}" class="${this.kind === k ? 'on' : ''}">${n} <small>${base.filter(i => isKind(i, k)).length}</small></button>`).join('');
    const nf = filterCount(this.flt);
    const fb = page.querySelector('.clip-filter');
    fb.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 6h16M7 12h10M10 18h4"/></svg>${nf ? `<b>${nf}</b>` : ''}`;
    fb.classList.toggle('on', !!nf);
    page.querySelector('.clip-on').innerHTML = [
      this.book && `<button data-off="book">只看《${esc(bookName(this.metas.get(this.book).title))}》 ×</button>`,
      nf && `<button data-off="flt">筛选 ${nf} 项 ×</button>`,
    ].filter(Boolean).join('');
    const shown = base.filter(i => isKind(i, this.kind)).sort((a, b) => b.at - a.at);
    page.querySelector('.clip-list').innerHTML = shown.slice(0, 400).map(i => this.itemHTML(i)).join('')
      || `<p class="fp-none">${this.q || nf || this.book ? '没有找到。' : '这里还没有。'}</p>`;
  },
  openFilter() {
    const books = [...new Map(this.items.map(i => [i.m.id, i.m])).values()];
    Library.openFilter({ initial: this.flt, books, count: f => this.passing(f).length, label: n => `显示 ${n} 条`, apply: f => { this.flt = f; this.draw(); } });
  },
  itemHTML(i) {
    const date = d => new Date(d).toLocaleDateString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric' });
    // each kind wears its own small label, so a highlight, a note, a review and a kept comment never look alike
    const label = { mark: '高亮', note: '批注', review: '书评', comment: '评论' }[i.kind];
    const head = `<div class="clip-top"><i class="clip-kind k-${i.kind}">${label}</i><span class="clip-name" data-id="${esc(i.m.id)}">${esc(bookName(i.m.title))}</span><small>${date(i.at)}</small></div>`;
    if (i.kind === 'comment') {
      const f = i.f;
      return `<a href="#" class="clip-item comment" data-id="${esc(f.bookId)}" data-ch="${f.ch ?? 0}" data-fav="${esc(f.id)}">${head}
      <div class="clip-cmt"><div class="clip-cmt-by"><b>${esc(f.by || '匿名')}</b>${f.author ? '<em>作者</em>' : ''}<small>${esc(f.date || '')}</small></div>${esc(f.text).replace(/\n/g, '<br>')}</div>
      <div class="clip-foot"><small>第 ${(f.ch ?? 0) + 1} 章 · 评论</small><span><button class="clip-unkeep" data-fav="${esc(f.id)}">取消收藏</button><button class="clip-card-btn" data-fav="${esc(f.id)}">书摘卡片</button></span></div></a>`;
    }
    if (i.kind === 'review') return `<a href="#" class="clip-item review" data-id="${esc(i.m.id)}">${head}
      <div class="clip-stars">${starsHTML(i.r.v)}</div><div class="clip-review">${esc(i.r.text)}</div></a>`;
    const n = i.n, texts = noteTexts(n);
    return `<a href="#" class="clip-item" data-id="${esc(n.bookId)}" data-ch="${n.ch}" data-off="${n.start}" data-note="${esc(n.id)}">${head}
      <div class="clip-quote hl-${esc(n.color || 'yellow')}">${esc(n.text || '')}</div>
      ${texts.map(c => `<div class="clip-note">${esc(c.text)}<small>${date(c.at)}</small></div>`).join('')}
      <div class="clip-foot"><small>第 ${n.ch + 1} 章</small><button class="clip-card-btn" data-note="${esc(n.id)}">书摘卡片</button></div></a>`;
  },
};

const noteTexts = n => commentsOf(n);                                   // annotations.js
// Reviews of a book (with the rating they were written with): [{ v, at, text }]
function reviewsOf(m) {
  return (m.ratings || []).filter(r => r.text).map(r => ({ v: r.v, at: r.at, text: r.text }));
}
