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
  book: null, list: [],
  // Called when a book opens
  async load(bookId) {
    this.book = bookId;
    try { this.list = (await DB.getComments(bookId))?.list || []; } catch { this.list = []; }
  },
  of(ch, last) { return this.list.filter(c => c.ch === ch || (last && (c.ch == null || c.ch > ch))); },
  // The line at the end of a chapter (reader.js puts it after the author's end notes)
  endHTML(ch, last) {
    const n = this.of(ch, last).length;
    if (!n) return '';
    return `<button class="ch-cmts" data-ch="${ch}"><span>${last && this.list.some(c => c.ch == null) ? '评论' : '本章评论'}</span><b>${n} 条</b><i>›</i></button>`;
  },
  open(ch, last) {
    const list = this.of(ch, last);
    if (!list.length) return;
    // threads: top comments in the site's order, each reply under the one it answers
    const kids = new Map();
    for (const c of list) if (c.parent && list.some(p => p.id === c.parent)) (kids.get(c.parent) || kids.set(c.parent, []).get(c.parent)).push(c);
    const tops = list.filter(c => !c.parent || !list.some(p => p.id === c.parent));
    const row = (c, depth) => `
      <div class="cm-row${c.author ? ' by-author' : ''}" style="--d:${Math.min(depth, 4)}">
        <div class="cm-head"><b>${esc(c.by || '匿名')}</b>${c.author ? '<em>作者</em>' : ''}<small>${esc(c.date || '')}</small></div>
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
    return s;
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
