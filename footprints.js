// footprints.js — the 足迹 and 摘录 pages (bottom navigation).
//
// 足迹: a reading calendar. Every day a book was open is marked; tapping a day lists the works read
// that day, and tapping one opens it where you were at the end of that day. Days come from the
// reading sessions (one record per opening: start, end, from / to positions); a session that runs
// past midnight counts on every day it touches. Before v1.2 only the minutes per day were kept
// (the daily store): those days are marked too, and their books open where you are now. Below the
// calendar, 那年今日: what you read on this date in earlier years (only when there is something).
// No reading time, streaks or word counts are shown here, on purpose.
//
// 摘录: every highlight, note and review in one list, newest first; all books or one book, and all
// kinds or one kind. Tapping a highlight opens the book on it; a review opens the book's card.

const ymdOf = ts => new Date(ts).toLocaleDateString('sv');            // "2026-11-29", local time
const WEEK = ['一', '二', '三', '四', '五', '六', '日'];

const Foot = {
  month: null,          // first day of the month on screen
  day: null,            // "YYYY-MM-DD" chosen
  data: null,           // { days: Map(day → Map(bookId → { at, to })), metas: Map }

  // Reading days, from sessions and the old per-day minutes
  async load() {
    const metas = new Map((await DB.allMeta()).filter(m => !m.trashedAt).map(m => [m.id, m]));
    const days = new Map();
    const note = (day, bookId, at, to) => {
      if (!metas.has(bookId)) return;
      const d = days.get(day) || days.set(day, new Map()).get(day);
      const prev = d.get(bookId);
      if (!prev || at >= prev.at) d.set(bookId, { at, to: to || prev?.to || null });
    };
    for (const r of await DB.allDaily()) if (r.ms > 0) note(r.date, r.bookId, 0, null);
    for (const s of await DB.allSessions()) {
      if (!s.start || !s.bookId) continue;
      const end = Math.max(s.end || s.start, s.start);
      // every day the session touches; the position reached is where it ended
      for (let d = new Date(s.start); d.setHours(0, 0, 0, 0) <= end; d.setDate(d.getDate() + 1)) note(ymdOf(d), s.bookId, end, s.to);
    }
    this.data = { days, metas };
  },

  async render() {
    const page = document.getElementById('page-foot');
    await this.load();
    const today = ymdOf(Date.now());
    if (!this.month) { const t = new Date(); this.month = new Date(t.getFullYear(), t.getMonth(), 1); }
    if (!this.day) this.day = this.data.days.has(today) ? today : [...this.data.days.keys()].sort().pop() || today;
    if (!this.data.days.size) {
      page.innerHTML = `<h1 class="page-title">足迹</h1>${emptyTab('cal', '还没有阅读足迹', '读过的书会按日期记在这里，点一下回到那天读到的地方。')}`;
      return;
    }
    page.innerHTML = `<h1 class="page-title">足迹</h1>
      <div class="cal">${this.monthHTML()}</div>
      <div class="cal-day"></div>
      <div class="cal-past"></div>`;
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

  bookRow(m, to) {
    const where = to ? `读到第 ${to.ch + 1} 章${to.pct != null ? ` · 全书 ${Math.round(to.pct)}%` : ''}` : (m.authors || []).join('、');
    return `<a href="#" class="fp-book" data-id="${esc(m.id)}"${to ? ` data-to='${esc(JSON.stringify(to))}'` : ''}>
      ${jacket(m, 'fp-cover')}<div class="fp-info"><div class="fp-title">${esc(bookName(m.title))}</div><div class="fp-sub">${esc(where)}</div></div></a>`;
  },
  booksOf(day) {
    return [...(this.data.days.get(day) || new Map()).entries()].sort((a, b) => b[1].at - a[1].at)
      .map(([id, v]) => this.bookRow(this.data.metas.get(id), v.to)).join('');
  },
  drawDay() {
    const box = document.querySelector('#page-foot .cal-day'), [y, m, d] = this.day.split('-').map(Number);
    const list = this.booksOf(this.day);
    box.innerHTML = `<h2 class="fp-h">${m} 月 ${d} 日${this.day === ymdOf(Date.now()) ? ' · 今天' : y !== new Date().getFullYear() ? ` · ${y}` : ''}</h2>${list || '<p class="fp-none">这一天没有读书。</p>'}`;
  },
  // 那年今日: this date in earlier years
  drawPast() {
    const box = document.querySelector('#page-foot .cal-past'), now = new Date(), md = ymdOf(now).slice(4);
    const years = [...this.data.days.keys()].filter(k => k.slice(4) === md && +k.slice(0, 4) < now.getFullYear()).sort().reverse();
    box.innerHTML = years.length ? `<h2 class="fp-h">那年今日</h2>` + years.map(k => `<div class="fp-year">${now.getFullYear() - +k.slice(0, 4)} 年前 · ${k.slice(0, 4)}</div>${this.booksOf(k)}`).join('') : '';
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
  book: '',             // '' = all books
  kind: 'all',          // all | mark | note | review
  async render() {
    const page = document.getElementById('page-clip');
    const metas = new Map((await DB.allMeta()).filter(m => !m.trashedAt).map(m => [m.id, m]));
    const notes = (await DB.allNotes()).filter(n => n.type === 'mark' && metas.has(n.bookId));
    const items = notes.map(n => ({ kind: noteTexts(n).length ? 'note' : 'mark', at: n.updatedAt || n.createdAt || 0, n, m: metas.get(n.bookId) }));
    for (const m of metas.values()) for (const r of reviewsOf(m)) items.push({ kind: 'review', at: r.at, r, m });
    if (!items.length) {
      page.innerHTML = `<h1 class="page-title">摘录</h1>${emptyTab('clip', '还没有摘录', '在书里选中文字可以高亮、写批注；读完写的书评也会在这里。')}`;
      return;
    }
    if (this.book && !metas.has(this.book)) this.book = '';
    const counts = k => items.filter(i => (!this.book || i.m.id === this.book) && (k === 'all' || i.kind === k || (k === 'mark' && i.kind === 'note'))).length;
    const shown = items.filter(i => (!this.book || i.m.id === this.book) && (this.kind === 'all' || i.kind === this.kind || (this.kind === 'mark' && i.kind === 'note')))
      .sort((a, b) => b.at - a.at);
    const kinds = [['all', '全部'], ['mark', '高亮'], ['note', '批注'], ['review', '书评']];
    page.innerHTML = `<h1 class="page-title">摘录</h1>
      <div class="clip-bar">
        <button class="clip-book">${this.book ? esc(bookName(metas.get(this.book).title)) : '全部书'} ▾</button>
        <div class="clip-kinds">${kinds.map(([k, n]) => `<button data-k="${k}" class="${this.kind === k ? 'on' : ''}">${n} <small>${counts(k)}</small></button>`).join('')}</div>
      </div>
      <div class="clip-list">${shown.map(i => this.itemHTML(i)).join('') || '<p class="fp-none">这里还没有。</p>'}</div>`;
    page.querySelector('.clip-kinds').onclick = e => { const b = e.target.closest('[data-k]'); if (b) { this.kind = b.dataset.k; this.render(); } };
    page.querySelector('.clip-book').onclick = () => {
      const have = [...new Set(items.map(i => i.m.id))].map(id => metas.get(id)).sort((a, b) => bookName(a.title).localeCompare(bookName(b.title), 'zh'));
      const s = quickSheet(`<div class="pk-title">按书查看</div><div class="pk-list clip-pick">
        <button class="pk-row${this.book ? '' : ' strong'}" data-b=""><span>全部书</span><small>${items.length}</small></button>
        ${have.map(m => `<button class="pk-row${this.book === m.id ? ' strong' : ''}" data-b="${esc(m.id)}"><span>${esc(bookName(m.title))}</span><small>${items.filter(i => i.m.id === m.id).length}</small></button>`).join('')}</div>`);
      s.card.onclick = e => { const b = e.target.closest('[data-b]'); if (!b) return; this.book = b.dataset.b; s.close(); this.render(); };
    };
    page.querySelector('.clip-list').onclick = async e => {
      const a = e.target.closest('.clip-item');
      if (!a || e.target.closest('.clip-card-btn')) return;
      e.preventDefault();
      if (a.dataset.note) { await openBook(a.dataset.id); Reader.goTo(+a.dataset.ch, +a.dataset.off, a.dataset.note); }
      else Ratings.details(a.dataset.id);
    };
    page.querySelectorAll('.clip-card-btn').forEach(b => b.onclick = e => { e.stopPropagation(); e.preventDefault(); const n = notes.find(x => x.id === b.dataset.note); if (n) QuoteCard.open(n, metas.get(n.bookId)); });
  },
  itemHTML(i) {
    const date = d => new Date(d).toLocaleDateString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric' });
    const head = `<div class="clip-top"><span>${esc(bookName(i.m.title))}</span><small>${date(i.at)}</small></div>`;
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
