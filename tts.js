// tts.js — 听书: the phone's own voice reads the book aloud from the page you are on.
//
// The round headphone button at the bottom right of the reader (it shows with the toolbars)
// starts reading at the top of the current page; tapping it again stops. The text is cut into
// sentences, and a sentence that runs over a page break is cut there too, so every piece belongs
// to exactly one page: when a piece starts on the next page the page turns (with the chosen
// page-turn style), at the end of a chapter reading goes on with the next one. The sentence being
// read is lit up (CSS Custom Highlight). Turning or jumping by hand while it reads makes it carry
// on from the page you went to. While reading the screen stays on and reading time is counted
// (Clock.listening). Nothing is stored; nothing touches the book's data.

const Listen = {
  on: false,
  token: 0,                 // bumped on every (re)start, so callbacks of an older run do nothing
  ch: -1, layout: -1,       // the chapter and layout the pieces were made for
  pieces: [], i: 0, _map: [],         // { a, b, text, page } — offsets in the chapter's text, one page each
  expect: null,             // { ch, page } the reader is about to be moved to by us

  supported() { return 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window; },

  init() {
    this.btn = document.getElementById('btn-listen');
    if (!this.btn) return;
    if (!this.supported()) { this.btn.remove(); return; }
    this.btn.onclick = e => { e.stopPropagation(); this.on ? this.stop() : this.start(); };
    speechSynthesis.getVoices();                                   // voices load lazily in some browsers
    speechSynthesis.onvoiceschanged = () => { this._voice = undefined; };
    // the button sits just above the bottom toolbar, whatever its height (the A panel makes it taller)
    const bar = document.getElementById('bottombar'), reader = document.getElementById('reader');
    const fit = () => reader.style.setProperty('--bb-h', bar.offsetHeight + 'px');
    if (window.ResizeObserver) new ResizeObserver(fit).observe(bar); else addEventListener('resize', fit);
    fit();
    // every page change goes through Reader.commit: one we did not make means the reader moved
    // (a turn, a jump, a new text size) and reading carries on from there
    const commit = Reader.commit;
    Reader.commit = function (s) { commit.call(this, s); Listen.moved(s); };
    const open = Reader.open;
    Reader.open = function (...a) { Listen.stop(); return open.apply(this, a); };
    addEventListener('pagehide', () => this.stop());
  },

  // ---------- start / stop ----------
  start() {
    if (!Reader.book) return;
    speechSynthesis.cancel();
    this.on = true;
    this.btn.classList.add('playing');
    this.btn.setAttribute('aria-label', '停止听书');
    Clock.listening = true;
    Awake.check?.();
    this.media(true);
    this.from(Reader.ch, Reader.page);
  },

  stop() {
    if (!this.on) return;
    this.on = false;
    this.token++;
    clearTimeout(this._moveT); clearTimeout(this._waitT);
    this.expect = null;
    try { speechSynthesis.cancel(); } catch {}
    this.btn?.classList.remove('playing');
    this.btn?.setAttribute('aria-label', '听书');
    Clock.listening = false;
    Clock.lastActivity = Date.now();                               // the idle clock starts from now, not from the last touch
    this.light(null);
    this.media(false);
  },

  // Read chapter `ch` from the top of `page` (pieces are made once the reader is still)
  from(ch, page) {
    const t = ++this.token;
    speechSynthesis.cancel();
    const go = () => {
      if (t !== this.token || !this.on) return;
      if (Reader.busy) { this._waitT = setTimeout(go, 120); return; }   // a page is still turning
      this.build(ch);
      let i = this.pieces.findIndex(p => p.page >= page);
      if (i < 0) return this.nextChapter(t);                        // nothing left on this chapter's pages
      this.i = i;
      // iOS drops a speak() that comes right after cancel(): give it a moment
      this._waitT = setTimeout(() => this.say(t), 60);
    };
    go();
  },

  // ---------- the chapter's text, cut into pieces ----------
  // The text of the chapter's title and body as shown on the top sheet (simplified when the
  // reader shows simplified), with a line break between blocks. segs maps offsets to text nodes.
  text(v) {
    const parts = [], segs = [];
    let n = 0;
    const BLOCK = /^(P|DIV|H[1-6]|LI|BLOCKQUOTE|BR|HR|TR|SECTION|ARTICLE|PRE|DD|DT)$/;
    const walk = el => {
      for (let c = el.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) {
          if (c.data) { segs.push({ node: c, at: n }); parts.push(c.data); n += c.data.length; }
        } else if (c.nodeType === 1) {
          if (c.matches('script, style, rt, .hl-note, .note-dot')) continue;
          const block = BLOCK.test(c.tagName);
          if (block) { parts.push('\n'); n++; }
          walk(c);
          if (block) { parts.push('\n'); n++; }
        }
      }
    };
    v.flow.querySelectorAll('.ch-title, .ch-body').forEach(el => { parts.push('\n'); n++; walk(el); parts.push('\n'); n++; });
    return { s: parts.join(''), segs };
  },

  // A Range for offsets [a, b) on sheet v (null where the text is not there)
  range(v, a, b) {
    // the text nodes of a sheet are replaced when it is laid out again: map them afresh then
    const fresh = v === this._v && this._map.length && v.flow.contains(this._map[0].node);
    const map = fresh ? this._map : (v.ch === this.ch ? this.text(v).segs : null);
    if (!map || !map.length) return null;
    const find = off => {
      let lo = 0, hi = map.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (map[m].at <= off) lo = m; else hi = m - 1; }
      const s = map[lo];
      return [s.node, Math.max(0, Math.min(off - s.at, s.node.data.length))];
    };
    try {
      const r = document.createRange();
      r.setStart(...find(a)); r.setEnd(...find(b - 1)); r.setEnd(r.endContainer, r.endOffset + 1);
      return r;
    } catch { return null; }
  },

  // The page (screen) the character at offset `off` is on, or -1 for a line break between blocks
  pageAt(off) {
    if (this._s[off] === '\n') return -1;
    const r = this.range(this._v, off, off + 1);
    const box = r && [...r.getClientRects()].find(b => b.width || b.height);
    if (!box) return -1;
    return Math.max(0, Math.floor((box.left - this._x0 + 1) / Reader.W()));
  },

  build(ch) {
    const v = Reader.views[Reader.top];
    Reader.ensure(v, ch);
    const { s, segs } = this.text(v);
    this._v = v; this._map = segs; this._s = s;
    this._x0 = v.flow.getBoundingClientRect().left;                 // where page 0 starts, wherever the flow is moved to
    this.ch = ch; this.layout = Reader.layoutId;
    this.lang = (s.match(/[\u3400-\u9fff]/g) || []).length > s.length * 0.2 ? 'zh' : 'en';
    // sentences: up to and including their end marks (and closing quotes); long ones at commas
    const out = [];
    const re = /[^。！？!?…；;\n]*(?:[。！？!?；;\n]|…+)+[”’」』"')）]*|[^。！？!?…；;\n]+$/g;
    let m;
    while ((m = re.exec(s))) {
      if (!m[0]) { re.lastIndex++; continue; }
      let a = m.index, b = m.index + m[0].length;
      while (b - a > 90) {                                          // a long run without a full stop
        const cut = s.slice(a, a + 90).search(/[，,、：:][^，,、：:]*$/);
        const at = cut > 20 ? a + cut + 1 : a + 90;
        out.push([a, at]); a = at;
      }
      out.push([a, b]);
    }
    // trim, drop what cannot be said, and cut at page breaks
    const pieces = [];
    for (let [a, b] of out) {
      while (a < b && /\s/.test(s[a])) a++;
      while (b > a && /\s/.test(s[b - 1])) b--;
      if (a >= b || !/[\p{L}\p{N}]/u.test(s.slice(a, b))) continue;
      let pa = this.firstPage(a, b);
      while (a < b) {
        const pb = this.lastPage(a, b);
        if (pb <= pa) { pieces.push({ a, b, page: pa }); break; }
        // the first offset in [a, b) that is on a later page than `a`
        let lo = a + 1, hi = b - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1, p = this.firstPage(mid, b);
          if (p > pa) hi = mid; else lo = mid + 1;
        }
        let cut = lo;
        while (cut > a && /\s/.test(s[cut - 1])) cut--;
        if (cut > a && /[\p{L}\p{N}]/u.test(s.slice(a, cut))) pieces.push({ a, b: cut, page: pa });
        a = lo;
        while (a < b && /\s/.test(s[a])) a++;
        pa = this.firstPage(a, b);
      }
    }
    pieces.forEach(p => { p.text = s.slice(p.a, p.b).replace(/\s+/g, ' '); });
    this.pieces = pieces.filter(p => /[\p{L}\p{N}]/u.test(p.text));
  },
  firstPage(a, b) { for (let o = a; o < b; o++) { const p = this.pageAt(o); if (p >= 0) return p; } return -1; },
  lastPage(a, b) { for (let o = b - 1; o >= a; o--) { const p = this.pageAt(o); if (p >= 0) return p; } return -1; },

  // ---------- speaking ----------
  say(t) {
    if (t !== this.token || !this.on) return;
    if (Reader.busy) { this._waitT = setTimeout(() => this.say(t), 120); return; }
    // the text was laid out again (text size, window size): make the pieces again from this page
    if (this.layout !== Reader.layoutId) return this.from(Reader.ch, Reader.page);
    const p = this.pieces[this.i];
    if (!p) return this.nextChapter(t);
    this.goTo(p.page);
    this.light(p);
    const u = new SpeechSynthesisUtterance(p.text);
    const voice = this.voice();
    if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = this.lang === 'zh' ? 'zh-CN' : 'en-US';
    u.rate = 1;
    u.onend = () => { if (t !== this.token || !this.on) return; this.i++; this.say(t); };
    u.onerror = e => {
      if (t !== this.token || !this.on || e.error === 'interrupted' || e.error === 'canceled') return;
      if (e.error === 'not-allowed') { this.stop(); return toast('听书没能开始，请再点一次耳机'); }
      this.i++; this._waitT = setTimeout(() => this.say(t), 250);       // skip what could not be said
    };
    this._u = u;                                                       // keep a reference: some browsers drop the events of a collected utterance
    speechSynthesis.speak(u);
  },

  // Bring the reader to `page` of the chapter being read: the next page with a page turn, any
  // other at once
  goTo(page) {
    if (Reader.ch === this.ch && Reader.page === page) return;
    this.expect = { ch: this.ch, page };
    if (Reader.ch === this.ch && page === Reader.page + 1 && Reader.canStep(1)) Reader.next();
    else Reader.commit(Reader.show(Reader.views[Reader.top], this.ch, page));
  },

  nextChapter(t) {
    if (t !== this.token || !this.on) return;
    const next = this.ch + 1;
    if (next >= Reader.book.chapters.length) { this.stop(); return toast('全书读完了'); }
    this.expect = { ch: next, page: 0 };
    Reader.goChapter(next);
    this.from(next, 0);
  },

  // Reader.commit was called: if we did not ask for that page, carry on from where the reader is
  moved(s) {
    if (!this.on) return;
    const e = this.expect;
    if (e && e.ch === s.ch && e.page === s.page) { this.expect = null; return; }
    if (s.ch === this.ch && this.pieces[this.i]?.page === s.page && this.layout === Reader.layoutId) return;   // already there
    // stop the sentence now (it must not pull the page back), start again once the turning is done
    this.token++;
    clearTimeout(this._moveT); clearTimeout(this._waitT);
    try { speechSynthesis.cancel(); } catch {}
    this.light(null);
    this._moveT = setTimeout(() => { if (this.on) this.from(Reader.ch, Reader.page); }, 350);   // a few quick turns: start once
  },

  // The best voice for the book's language: an enhanced / premium one where the phone has it
  voice() {
    if (this._voice !== undefined && this._voiceLang === this.lang) return this._voice;
    const all = speechSynthesis.getVoices();
    const want = this.lang === 'zh' ? /^(zh|cmn)/i : /^en/i;
    const mine = all.filter(v => want.test(v.lang));
    const local = this.lang === 'zh' ? mine.filter(v => /CN|Hans/i.test(v.lang)) : mine;
    const pool = local.length ? local : mine;
    const good = v => /enhanced|premium|高品质|增强|natural|neural/i.test(v.name);
    this._voice = pool.find(good) || pool.find(v => v.default) || pool.find(v => v.localService) || pool[0] || null;
    this._voiceLang = this.lang;
    return this._voice;
  },

  // The sentence being read, lit up on every sheet that shows this chapter
  light(p) {
    if (!window.Highlight || !CSS.highlights) return;
    if (!p) return CSS.highlights.delete('folio-listen');
    const rs = Reader.views.filter(v => v.ch === this.ch && v.layout === Reader.layoutId)
      .map(v => this.range(v, p.a, p.b)).filter(Boolean);
    if (rs.length) CSS.highlights.set('folio-listen', new Highlight(...rs));
    else CSS.highlights.delete('folio-listen');
  },

  // Lock screen / headset controls where the system offers them
  media(on) {
    if (!('mediaSession' in navigator)) return;
    try {
      if (on) {
        navigator.mediaSession.metadata = new MediaMetadata({ title: Reader.book ? bookName(Reader.book.title) : '听书', artist: 'Folio' });
        navigator.mediaSession.setActionHandler('pause', () => this.stop());
        navigator.mediaSession.setActionHandler('stop', () => this.stop());
        navigator.mediaSession.setActionHandler('play', () => { if (!this.on) this.start(); });
      } else {
        ['pause', 'stop', 'play'].forEach(a => navigator.mediaSession.setActionHandler(a, null));
        navigator.mediaSession.metadata = null;
      }
    } catch {}
  },
};
