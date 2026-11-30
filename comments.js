// comments.js — the site's comments at the end of each chapter (v1.5).
//
// They come with the work (the bookmark or the background reads the work's comments pages and sends
// inbox/cm-<work>.json; sync.js keeps them in the 'comments' store, one record per book, replaced
// whole when the site's change). At the end of a chapter that has some, a quiet line says how many
// (本章评论 12 条 ›); it is folded by default, and a tap opens them: each with its writer, date and
// text, the author's own marked 作者, replies set in under the comment they answer. Read only: no
// replying or liking. Comments the site did not tie to a chapter are shown at the end of the last
// chapter as 全书评论. Nothing here touches the text, progress, highlights, notes or bookmarks.

const Comments = {
  book: null, list: [], fresh: new Set(), kept: new Set(),
  // Called when a book opens
  async load(bookId) {
    this.book = bookId;
    try {
      const rec = await DB.getComments(bookId);
      this.list = rec?.list || []; this.fresh = new Set(rec?.fresh || []);
      this.kept = new Set((await DB.allCmFavs()).filter(f => f.bookId === bookId).map(f => f.cid));
    } catch { this.list = []; this.fresh = new Set(); this.kept = new Set(); }
  },
  of(ch, last) { return this.list.filter(c => c.ch === ch || (last && (c.ch == null || c.ch > ch))); },
  // The line at the end of a chapter (reader.js puts it after the author's end notes)
  endHTML(ch, last) {
    const list = this.of(ch, last), n = list.length, m = list.filter(c => this.fresh.has(c.id)).length;
    if (!n) return '';
    return `<button class="ch-cmts" data-ch="${ch}"><span>${last && this.list.some(c => c.ch == null) ? '评论' : '本章评论'}</span><b>${n} 条</b>${m ? `<em>新 ${m}</em>` : ''}<i>›</i></button>`;
  },
  open(ch, last) {
    const list = this.of(ch, last);
    if (!list.length) return;
    // threads: top comments in the site's order, each reply under the one it answers
    const kids = new Map();
    for (const c of list) if (c.parent && list.some(p => p.id === c.parent)) (kids.get(c.parent) || kids.set(c.parent, []).get(c.parent)).push(c);
    const tops = list.filter(c => !c.parent || !list.some(p => p.id === c.parent));
    const row = (c, depth) => `
      <div class="cm-row${c.author ? ' by-author' : ''}${this.fresh.has(c.id) ? ' is-new' : ''}" style="--d:${Math.min(depth, 4)}" data-cid="${esc(c.id)}">
        <div class="cm-head"><b>${esc(c.by || '匿名')}</b>${c.author ? '<em>作者</em>' : ''}${this.fresh.has(c.id) ? '<i class="cm-new">新</i>' : ''}<small>${esc(c.date || '')}</small>
          <button class="cm-fav${this.kept.has(c.id) ? ' on' : ''}" aria-label="收藏">${this.kept.has(c.id) ? '★' : '☆'}</button></div>
        <div class="cm-text">${esc(c.text || '').replace(/\n/g, '<br>')}</div>
      </div>${(kids.get(c.id) || []).map(k => row(k, depth + 1)).join('')}`;
    const title = Reader.book?.chapters?.[ch]?.title || `第 ${ch + 1} 章`;
    const head = last && list.some(c => c.ch == null || c.ch !== ch) ? '评论' : '本章评论';
    // the list is a .sheet-scroll, so a swipe inside it scrolls it and only pulls the sheet down
    // when it is already at its top (scrolling back up from the end no longer closes the sheet)
    const s = quickSheet(`
      <div class="cm-bar"><button class="cm-back" aria-label="返回">‹ 返回</button><b>${head}</b><span></span></div>
      <div class="pk-title">${head}<small>${esc(title)} · ${list.length} 条</small></div>
      <div class="cm-list sheet-scroll">${tops.map(c => row(c, 0)).join('')}</div>`, 'cm-sheet');
    this.grow(s);
    s.card.querySelector('.cm-list').addEventListener('click', e => { const b = e.target.closest('.cm-fav'); if (b) this.keep(b, list.find(c => c.id === b.closest('.cm-row').dataset.cid), ch); });
    this.seen(list, ch);
    return s;
  },
  // ☆ / ★: keep a comment (a copy of it, so a later change or deletion on the site leaves it as it is)
  async keep(btn, c, ch) {
    if (!c) return;
    const id = this.book + '/' + c.id;
    if (this.kept.has(c.id)) { await DB.delCmFav(id); this.kept.delete(c.id); toast('已取消收藏'); }
    else {
      await DB.putCmFav({ id, bookId: this.book, cid: c.id, ch: c.ch ?? ch, by: c.by || '', author: !!c.author, date: c.date || '', text: c.text || '', at: Date.now() });
      this.kept.add(c.id); toast('已收藏，在「摘录 · 评论」里');
    }
    btn.classList.toggle('on', this.kept.has(c.id)); btn.textContent = this.kept.has(c.id) ? '★' : '☆';
  },
  // The panel was opened: its new comments are no longer new (the line at the chapter's end follows)
  async seen(list, ch) {
    const ids = list.filter(c => this.fresh.has(c.id)).map(c => c.id);
    if (!ids.length) return;
    ids.forEach(id => this.fresh.delete(id));
    try {
      const rec = await DB.getComments(this.book);
      if (rec) { rec.fresh = (rec.fresh || []).filter(id => !ids.includes(id)); await DB.putComments(rec); }
    } catch {}
    document.querySelectorAll(`.ch-cmts[data-ch="${ch}"] em`).forEach(e => e.remove());
  },
  // Pull the grip (or the title) up, or tap the grip: the comments fill the screen, with ‹ 返回 at the
  // top left. 返回 closes them; the reader underneath never moved, so it is still at the chapter's end.
  grow(s) {
    const card = s.card, modal = s.root;
    const full = () => {
      if (modal.classList.contains('cm-full')) return;
      const h = card.getBoundingClientRect().height;
      card.style.transform = '';
      modal.classList.add('cm-full');
      card.animate([{ height: h + 'px' }, { height: card.getBoundingClientRect().height + 'px' }], { duration: 320, easing: EASE_SHEET });
    };
    card.querySelector('.cm-back').onclick = () => s.close();
    const grip = card.querySelector('.sheet-grip'), title = card.querySelector('.pk-title');
    for (const el of [grip, title]) {
      let y0 = null, moved = false;
      const reset = () => { y0 = null; card.style.transform = ''; };
      el.addEventListener('pointerdown', e => { y0 = e.clientY; moved = false; try { el.setPointerCapture(e.pointerId); } catch {} });
      el.addEventListener('pointermove', e => {
        if (y0 === null || modal.classList.contains('cm-full')) return;
        const up = y0 - e.clientY;
        if (up <= 0) return;                                   // down: the sheet's own drag (close)
        moved = moved || up > 6;
        card.style.transform = `translateY(${-Math.min(up, 60) / 3}px)`;   // gives a little as it is pulled
        if (up > 50) { reset(); full(); }
      });
      el.addEventListener('pointerup', () => { if (y0 !== null && !moved && el === grip) full(); reset(); });
      el.addEventListener('pointercancel', reset);
    }
  },
};
