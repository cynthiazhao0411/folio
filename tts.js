// tts.js — 听书: the phone's own voice reads the book aloud from the page you are on.
//
// The round headphone button at the bottom right of the reader (it shows with the toolbars) starts
// reading at the top of the current page and opens the 听书 panel: the voice and the chapter, 上一章 ·
// 上一段 · 暂停 / 继续 · 下一段 · 下一章, 语速 and 音调 (each with 重置), 定时 (15 / 30 / 60 / 90 minutes,
// your own number of minutes, 读完本章, 读完本书) and 退出听书. While listening, a tap in the middle
// of the page opens the panel again (instead of the toolbars).
//
// The text is cut into sentences, and a sentence that runs over a page break is cut there too, so
// every piece belongs to exactly one page: when a piece starts on the next page the page turns
// (with the chosen page-turn style), and at the end of a chapter reading goes on with the next one.
// The words already said in the sentence being read are underlined as the voice goes (word
// boundaries; where the voice gives none the whole sentence is underlined). Turning or jumping by
// hand makes it carry on from the page you went to. While reading the screen stays on and reading
// time is counted (Clock.listening). 语速 and 音调 are kept on this device; nothing else is stored.

const Listen = {
  on: false,                // a listening session is open (playing or paused)
  paused: false,
  token: 0,                 // bumped on every (re)start, so callbacks of an older run do nothing
  ch: -1, layout: -1,       // the chapter and layout the pieces were made for
  pieces: [], i: 0, _map: [],   // { a, b, text, page, para } — offsets in the chapter's text, one page each
  expect: null,             // { ch, page } the reader is about to be moved to by us
  dirty: false,             // the reader moved while paused: carry on from where it is now
  timer: null,              // { kind: 'min', end } | { kind: 'chapter' } | { kind: 'book' }
  prefs: { rate: 1, pitch: 1 },

  supported() { return 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window; },

  init() {
    this.btn = document.getElementById('btn-listen');
    if (!this.btn) return;
    if (!this.supported()) { this.btn.remove(); return; }
    try { Object.assign(this.prefs, JSON.parse(localStorage.getItem('folio-listen') || '{}')); } catch {}
    this.btn.onclick = e => { e.stopPropagation(); this.on ? this.panel() : this.start(); };
    speechSynthesis.getVoices();                                   // voices load lazily in some browsers
    speechSynthesis.onvoiceschanged = () => { this._voice = undefined; this.paint(); };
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
  },

  // ---------- start / pause / stop ----------
  start() {
    if (!Reader.book) return;
    speechSynthesis.cancel();
    this.on = true; this.paused = false; this.dirty = false;
    this.btn.classList.add('playing');
    this.btn.setAttribute('aria-label', '听书');
    Clock.listening = true;
    Awake.check?.();
    this.keep(true);
    this.media(true);
    this.from(Reader.ch, Reader.page);
    this.panel();
  },

  pause() {
    if (!this.on || this.paused) return;
    this.paused = true;
    this.token++;
    clearTimeout(this._moveT); clearTimeout(this._waitT); clearTimeout(this._fullT);
    try { speechSynthesis.cancel(); } catch {}
    this.btn.classList.remove('playing');
    Clock.listening = false;
    Clock.lastActivity = Date.now();
    this.keep(false);
    this.paint();
  },

  resume() {
    if (!this.on || !this.paused) return;
    this.paused = false;
    this.btn.classList.add('playing');
    Clock.listening = true;
    Awake.check?.();
    this.keep(true);
    if (this.dirty || this.ch !== Reader.ch || this.layout !== Reader.layoutId || !this.pieces[this.i]) {
      this.dirty = false;
      this.from(Reader.ch, Reader.page);
    } else {
      const t = ++this.token;
      speechSynthesis.cancel();
      this._waitT = setTimeout(() => this.say(t), 60);             // iOS drops a speak() right after cancel()
    }
    this.paint();
  },

  stop() {
    if (!this.on) return;
    this.on = false; this.paused = false;
    this.token++;
    clearTimeout(this._moveT); clearTimeout(this._waitT); clearTimeout(this._fullT);
    this.setTimer(null);
    this.expect = null;
    try { speechSynthesis.cancel(); } catch {}
    this.btn?.classList.remove('playing');
    this.btn?.setAttribute('aria-label', '听书');
    Clock.listening = false;
    Clock.lastActivity = Date.now();                               // the idle clock starts from now, not from the last touch
    this.light(null);
    this.keep(false);
    this.media(false);
    if (this.sheet && document.body.contains(this.sheet.root)) this.sheet.close();
    this.sheet = null;
  },

  // Read chapter `ch` from the top of `page` (pieces are made once the reader is still)
  from(ch, page) {
    const t = ++this.token;
    if (!document.hidden) speechSynthesis.cancel();                // in the background only a chapter's end comes here: nothing to cancel
    const go = () => {
      if (t !== this.token || !this.on) return;
      if (Reader.busy && document.hidden) Reader.resetCurl();         // a turn cut off by the lock screen
      if (Reader.busy) { this._waitT = setTimeout(go, 120); return; }   // a page is still turning
      this.build(ch);
      const i = this.pieces.findIndex(p => p.page >= page);
      if (i < 0) return this.chapterDone(t);                       // nothing left on this chapter's pages
      this.i = i;
      this.paint();
      // iOS drops a speak() right after cancel(); in the background timers can be held back, and
      // nothing was cancelled there (a chapter ends by itself), so it speaks at once
      if (document.hidden) this.say(t);
      else this._waitT = setTimeout(() => this.say(t), 60);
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
          if (c.matches('script, style, rt')) continue;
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
    if (!map || !map.length || b <= a) return null;
    const find = off => {
      let lo = 0, hi = map.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (map[m].at <= off) lo = m; else hi = m - 1; }
      const s = map[lo];
      return [s.node, Math.max(0, Math.min(off - s.at, s.node.data.length))];
    };
    try {
      const r = document.createRange();
      r.setStart(...find(a)); r.setEnd(...find(b - 1)); r.setEnd(r.endContainer, Math.min(r.endOffset + 1, r.endContainer.data.length));
      return r;
    } catch { return null; }
  },

  // The boxes of the text in [a, b) on sheet v, text node by text node: a range across paragraphs
  // would also give the paragraphs' own boxes, which are as wide as the page
  boxes(v, a, b) {
    const fresh = v === this._v && this._map.length && v.flow.contains(this._map[0].node);
    const map = fresh ? this._map : (v.ch === this.ch ? this.text(v).segs : null);
    if (!map) return [];
    const out = [], r = document.createRange();
    for (const sg of map) {
      const len = sg.node.data.length, s0 = Math.max(a, sg.at), s1 = Math.min(b, sg.at + len);
      if (sg.at >= b) break;
      if (s1 <= s0) continue;
      try { r.setStart(sg.node, s0 - sg.at); r.setEnd(sg.node, s1 - sg.at); out.push(...r.getClientRects()); } catch {}
    }
    return out;
  },

  // The page (screen) the character at offset `off` is on, or -1 for a line break between blocks
  pageAt(off) {
    if (this._s[off] === '\n') return -1;
    const r = this.range(this._v, off, off + 1);
    // WebKit gives the first character of a wrapped line an extra empty box at the end of the line
    // before (on the page before, for the first line of a page): only a box with a width is the
    // character itself. Its middle decides the page.
    const boxes = r ? [...r.getClientRects()] : [];
    const box = boxes.filter(b => b.width > 0.5).pop() || boxes.filter(b => b.height).pop();
    if (!box) return -1;
    return Math.max(0, Math.floor((box.left + box.width / 2 - this._x0) / Reader.W()));
  },

  build(ch) {
    const v = Reader.views[Reader.top];
    Reader.ensure(v, ch);
    const { s, segs } = this.text(v);
    this._v = v; this._map = segs; this._s = s;
    this._x0 = v.flow.getBoundingClientRect().left;                 // where page 0 starts, wherever the flow is moved to
    this.ch = ch; this.layout = Reader.layoutId;
    this.lang = (s.match(/[\u3400-\u9fff]/g) || []).length > s.length * 0.2 ? 'zh' : 'en';
    // paragraphs: a new one after every run of line breaks
    const para = new Uint32Array(s.length + 1);
    for (let k = 0, n = 0, br = false; k < s.length; k++) {
      if (s[k] === '\n') br = true; else if (br) { n++; br = false; }
      para[k] = n;
    }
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
    const sayable = x => /[\p{L}\p{N}]/u.test(x);
    const pieces = [];
    for (let [a, b] of out) {
      while (a < b && /\s/.test(s[a])) a++;
      while (b > a && /\s/.test(s[b - 1])) b--;
      if (a >= b || !sayable(s.slice(a, b))) continue;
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
        if (cut > a && sayable(s.slice(a, cut))) pieces.push({ a, b: cut, page: pa });
        a = lo;
        while (a < b && /\s/.test(s[a])) a++;
        pa = this.firstPage(a, b);
      }
    }
    // the spoken text keeps every offset (white space becomes plain spaces), so word boundaries map back
    pieces.forEach(p => { p.text = s.slice(p.a, p.b).replace(/\s/g, ' '); p.para = para[p.a]; });
    this.pieces = pieces.filter(p => sayable(p.text));
  },
  firstPage(a, b) { for (let o = a; o < b; o++) { const p = this.pageAt(o); if (p >= 0) return p; } return -1; },
  lastPage(a, b) { for (let o = b - 1; o >= a; o--) { const p = this.pageAt(o); if (p >= 0) return p; } return -1; },

  // ---------- speaking ----------
  say(t) {
    if (t !== this.token || !this.on || this.paused) return;
    if (Reader.busy && document.hidden) Reader.resetCurl();           // a turn cut off by the lock screen
    if (Reader.busy) { this._waitT = setTimeout(() => this.say(t), 120); return; }
    // the text was laid out again (text size, window size): make the pieces again from this page
    if (this.layout !== Reader.layoutId) return this.from(Reader.ch, Reader.page);
    const p = this.pieces[this.i];
    if (!p) return this.chapterDone(t);
    this.goTo(p.page);
    // 横线跟踪: everything read on this page stays underlined; a new page starts a new line
    const m = this.mark;
    if (!m || m.ch !== this.ch || m.page !== p.page || m.layout !== Reader.layoutId || p.a < m.from)
      this.mark = { ch: this.ch, page: p.page, layout: Reader.layoutId, from: p.a };
    clearTimeout(this._glideT);
    this.upto = p.a;
    this.draw();
    const u = new SpeechSynthesisUtterance(p.text);
    const voice = this.voice();
    if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = this.lang === 'zh' ? 'zh-CN' : 'en-US';
    u.rate = this.prefs.rate;
    u.pitch = this.prefs.pitch;
    let saw = false;
    // a voice that tells no word boundaries: the line moves on at the voice's usual pace
    u.onstart = () => { if (t === this.token && this.words === false) this.glide(t, p.a, p.b); };
    u.onboundary = e => {
      if (t !== this.token || e.name === 'sentence') return;
      saw = this.words = true;
      const at = p.a + e.charIndex;
      this.glide(t, at, Math.min(p.b, at + (e.charLength || this.wordLen(p.text, e.charIndex))));
    };
    u.onend = () => {
      if (t !== this.token || !this.on || this.paused) return;
      if (!saw && this.words == null) this.words = false;
      clearTimeout(this._glideT);
      this.upto = p.b; this.draw();
      this.i++; this.say(t);
    };
    u.onerror = e => {
      if (t !== this.token || !this.on || e.error === 'interrupted' || e.error === 'canceled') return;
      if (e.error === 'not-allowed') { this.pause(); return toast('听书没能开始，请点一下播放'); }
      this.i++; this._waitT = setTimeout(() => this.say(t), 250);       // skip what could not be said
    };
    this._u = u;                                                       // keep a reference: some browsers drop the events of a collected utterance
    speechSynthesis.speak(u);
  },
  // The line reaches `from` at once and then goes on a character at a time up to `to` (the end of the
  // word being said), at about the voice's pace: the voice tells where each word starts, and a Chinese
  // "word" can be several characters long, so it does not jump a whole word ahead.
  glide(t, from, to) {
    clearTimeout(this._glideT);
    if (from > this.upto) { this.upto = from; this.draw(); }
    const ms = (this.lang === 'zh' ? 230 : 75) / (this.prefs.rate || 1);
    const step = () => {
      if (t !== this.token || this.upto >= to) return;
      this.upto++;
      while (this.upto < to && /[\s，。、：；！？“”‘’「」『』（）,.;:!?"'()\-—…]/.test(this._s[this.upto - 1] || '')) this.upto++;   // marks cost no time
      this.draw();
      this._glideT = setTimeout(step, ms);
    };
    this._glideT = setTimeout(step, 0);
  },
  draw() {
    if (document.hidden || !this.mark) return;                       // nobody sees it: no work while the screen is off
    this.light(this.mark.from, this.upto);
  },
  // the length of the word at `i` when the voice does not say (Chinese: one character)
  wordLen(text, i) {
    const m = /^[A-Za-z0-9'’-]+/.exec(text.slice(i));
    return m ? m[0].length : 1;
  },

  // Bring the reader to `page` of the chapter being read: the next page with a page turn, any
  // other at once
  goTo(page) {
    if (Reader.ch === this.ch && Reader.page === page) return;
    this.expect = { ch: this.ch, page };
    // the screen is off or another app is in front: the browser runs no animation frames there, so a
    // page turn would never finish (and reading would wait for it for ever): change the page at once
    if (document.hidden) { if (Reader.busy) Reader.resetCurl(); Reader.commit(Reader.show(Reader.views[Reader.top], this.ch, page)); return; }
    if (Reader.ch === this.ch && page === Reader.page + 1 && Reader.canStep(1)) Reader.next();
    else Reader.commit(Reader.show(Reader.views[Reader.top], this.ch, page));
  },

  // The chapter has been read to its end: stop here (定时 读完本章), or go on with the next one
  chapterDone(t) {
    if (t !== this.token || !this.on) return;
    if (this.timer?.kind === 'chapter') { this.stop(); return toast('本章读完了，已退出听书'); }
    const next = this.ch + 1;
    if (next >= Reader.book.chapters.length) { this.stop(); return toast('全书读完了'); }
    this.toChapter(next);
  },

  // ---------- the panel's controls ----------
  toChapter(ch) {
    if (!this.on || ch < 0 || ch >= Reader.book.chapters.length) return;
    const first = ch === 0 && Reader.titlePageHTML ? 2 : 0;
    this.expect = { ch, page: first };
    Reader.goChapter(ch);
    if (this.paused) { this.dirty = true; this.light(null); this.paint(); return; }
    this.from(ch, first);
  },

  // 上一段 / 下一段: the start of the paragraph before / after the one being read
  toPara(d) {
    if (!this.on) return;
    if (this.dirty || this.ch !== Reader.ch || this.layout !== Reader.layoutId || !this.pieces.length) {
      this.build(Reader.ch);
      this.dirty = false;
      this.i = Math.max(0, this.pieces.findIndex(p => p.page >= Reader.page));
    }
    const cur = this.pieces[Math.min(this.i, this.pieces.length - 1)]?.para ?? 0;
    let j;
    if (d > 0) j = this.pieces.findIndex(p => p.para > cur);
    else {
      const before = this.pieces.filter(p => p.para < cur);
      const prev = before.length ? before[before.length - 1].para : -1;
      j = prev < 0 ? -1 : this.pieces.findIndex(p => p.para === prev);
    }
    if (j < 0) return d > 0 ? this.toChapter(this.ch + 1) : (this.ch > 0 ? this.toChapter(this.ch - 1) : this.seek(0));
    this.seek(j);
  },
  seek(i) {
    this.i = i;
    const p = this.pieces[i];
    if (!p) return;
    if (this.paused) { this.goTo(p.page); this.mark = null; this.light(null); return; }
    const t = ++this.token;
    speechSynthesis.cancel();
    this._waitT = setTimeout(() => this.say(t), 60);
  },

  // Reader.commit was called: if we did not ask for that page, carry on from where the reader is
  moved(s) {
    if (!this.on) return;
    const e = this.expect;
    if (e && e.ch === s.ch && e.page === s.page) { this.expect = null; this.paint(); return; }
    if (s.ch === this.ch && this.pieces[this.i]?.page === s.page && this.layout === Reader.layoutId) return;   // already there
    if (this.paused) { this.dirty = true; this.light(null); this.paint(); return; }
    // stop the sentence now (it must not pull the page back), start again once the turning is done
    this.token++;
    clearTimeout(this._moveT); clearTimeout(this._waitT); clearTimeout(this._fullT);
    try { speechSynthesis.cancel(); } catch {}
    this.light(null);
    this._moveT = setTimeout(() => { if (this.on && !this.paused) this.from(Reader.ch, Reader.page); }, 350);   // a few quick turns: start once
  },

  // The voice. For Chinese it is always 黎溆 (高音质) where the browser lists it — the voice chosen for
  // 普通话 in Settings → 辅助功能 → 朗读内容 → 声音 → 中文. Where it is not listed (Safari does not
  // always list voices downloaded in Settings), no voice is named at all, so the phone reads with its
  // own default voice for Chinese rather than one picked here. Other languages: an enhanced / premium
  // voice where there is one.
  FAVOURITE: /黎溆|li-?xu/i,
  voice() {
    const lang = this.lang || 'zh';
    if (this._voice !== undefined && this._voiceLang === lang) return this._voice;
    const all = speechSynthesis.getVoices();
    this._voiceLang = lang;
    if (lang === 'zh') {
      this._voice = all.find(v => this.FAVOURITE.test(v.name) || this.FAVOURITE.test(v.voiceURI || '')) || null;
      return this._voice;
    }
    const pool = all.filter(v => /^en/i.test(v.lang));
    const good = v => /enhanced|premium|高品质|高音质|增强|natural|neural/i.test(v.name + ' ' + (v.voiceURI || ''));
    this._voice = pool.find(good) || pool.find(v => v.default) || pool.find(v => v.localService) || pool[0] || null;
    return this._voice;
  },

  // 横线跟踪: the words of the sentence said so far, underlined on every sheet that shows this chapter.
  // The line is drawn by Folio (thin bars under each line of the words, in a layer of the sheet that
  // turns with it): Safari does not draw underlines through CSS Custom Highlights.
  light(a, b) {
    for (const v of Reader.views) {
      let layer = v.inner.querySelector('.ls-lines');
      const want = a != null && b > a && v.ch === this.ch && v.layout === Reader.layoutId;
      if (!want) { if (layer) layer.textContent = ''; continue; }
      if (!layer) { layer = document.createElement('div'); layer.className = 'ls-lines'; v.inner.appendChild(layer); }
      const boxes = this.boxes(v, a, b);
      if (!boxes.length) { layer.textContent = ''; continue; }
      const o = v.inner.getBoundingClientRect(), W = o.width;
      const fs = parseFloat(getComputedStyle(v.flow).fontSize) || 18;
      // one bar per line: boxes of the same line are joined (WebKit gives the first character of a
      // wrapped line an extra empty box: boxes without a width are left out). Safari's boxes are as
      // tall as the line (line spacing included), so the bar is set from the middle of the box, just
      // under the characters, not at the bottom of the box.
      const lines = [];
      for (const bx of boxes) {
        if (bx.width < 0.5) continue;
        const x = bx.left - o.left, y = bx.top - o.top + bx.height / 2 + fs * 0.6;
        if (x + bx.width < 0 || x > W) continue;                   // on another page of the chapter
        const l = lines.find(l => Math.abs(l.y - y) < fs * 0.5);
        if (l) { l.x = Math.min(l.x, x); l.x2 = Math.max(l.x2, x + bx.width); }
        else lines.push({ x, x2: x + bx.width, y });
      }
      layer.innerHTML = lines.map(l => `<i style="transform:translate(${l.x.toFixed(1)}px,${l.y.toFixed(1)}px);width:${(l.x2 - l.x).toFixed(1)}px"></i>`).join('');
    }
  },

  // ---------- 定时 ----------
  setTimer(t) {
    clearInterval(this._tick);
    this.timer = t;
    if (t?.kind === 'min') {
      this._tick = setInterval(() => {
        if (Date.now() >= t.end) {
          this.timer = null; clearInterval(this._tick);
          if (this.on) { this.stop(); toast('定时到了，已退出听书'); }
        }
        this.paintTimer();
      }, 1000);
    }
    this.paintTimer();
  },
  timerText() {
    const t = this.timer;
    if (!t) return '定时';
    if (t.kind === 'chapter') return '读完本章';
    if (t.kind === 'book') return '读完本书';
    const s = Math.max(0, Math.ceil((t.end - Date.now()) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  },

  // ---------- the panel ----------
  ICON: {
    first: '<svg viewBox="0 0 24 24"><path d="M6 5h2.2v14H6zM19 5.6v12.8a.8.8 0 0 1-1.2.7L9 12.7a.8.8 0 0 1 0-1.4l8.8-6.4a.8.8 0 0 1 1.2.7z"/></svg>',
    back: '<svg viewBox="0 0 24 24"><path d="M12 6.4v11.2a.7.7 0 0 1-1.1.6L3.6 12.6a.7.7 0 0 1 0-1.2l7.3-5.6a.7.7 0 0 1 1.1.6zM21 6.4v11.2a.7.7 0 0 1-1.1.6l-7.3-5.6a.7.7 0 0 1 0-1.2l7.3-5.6a.7.7 0 0 1 1.1.6z"/></svg>',
    fwd: '<svg viewBox="0 0 24 24"><path d="M3 6.4v11.2a.7.7 0 0 0 1.1.6l7.3-5.6a.7.7 0 0 0 0-1.2L4.1 5.8a.7.7 0 0 0-1.1.6zM12 6.4v11.2a.7.7 0 0 0 1.1.6l7.3-5.6a.7.7 0 0 0 0-1.2l-7.3-5.6a.7.7 0 0 0-1.1.6z"/></svg>',
    last: '<svg viewBox="0 0 24 24"><path d="M18 5h-2.2v14H18zM5 5.6v12.8a.8.8 0 0 0 1.2.7l8.8-6.4a.8.8 0 0 0 0-1.4L6.2 4.9a.8.8 0 0 0-1.2.7z"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><rect x="6.5" y="5" width="3.6" height="14" rx="1"/><rect x="13.9" y="5" width="3.6" height="14" rx="1"/></svg>',
    play: '<svg viewBox="0 0 24 24"><path d="M8 5.4v13.2a.9.9 0 0 0 1.4.8l10.2-6.6a.9.9 0 0 0 0-1.6L9.4 4.6a.9.9 0 0 0-1.4.8z"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12.5" r="8"/><path d="M12 8.5v4.2l2.6 1.6M9.5 2.8h5"/></svg>',
    tune: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17" r="2"/></svg>',
  },

  panel() {
    if (!this.on) return;
    Reader.closeMenu();
    if (this.sheet && document.body.contains(this.sheet.root)) return this.paint();
    const I = this.ICON;
    const ctl = (k, icon, label) => `<button class="ls-btn" data-k="${k}">${icon}<span>${label}</span></button>`;
    const slider = (k, label, min, max) => `
      <div class="ls-row"><span class="ls-k">${label}</span>
        <input type="range" class="ls-range" data-k="${k}" min="${min}" max="${max}" step="0.1">
        <output class="ls-v" data-k="${k}"></output><button class="ls-reset" data-k="${k}">重置</button></div>`;
    const s = quickSheet(`
      <div class="ls-head"><b class="ls-voice"></b><small class="ls-ch"></small></div>
      <div class="ls-ctrl">
        ${ctl('prevCh', I.first, '上一章')}${ctl('prevPara', I.back, '上一段')}
        <button class="ls-btn ls-main" data-k="play"><i></i><span></span></button>
        ${ctl('nextPara', I.fwd, '下一段')}${ctl('nextCh', I.last, '下一章')}
      </div>
      ${slider('rate', '语速', 0.5, 3)}
      ${slider('pitch', '音调', 0.5, 2)}
      <div class="ls-hint">系统语音音调范围 0.5～2.0</div>
      <div class="ls-tools"><button class="ls-timer">${I.clock}<span></span></button></div>
      <button class="ls-exit">退出听书</button>`, 'ls-sheet');
    s.root.classList.add('ls-modal');
    this.sheet = s;
    const card = s.card;
    card.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      const k = b.dataset.k;
      if (b.classList.contains('ls-reset')) { this.setPref(k, 1); return; }
      if (b.classList.contains('ls-timer')) return this.timerMenu(b);
      if (b.classList.contains('ls-exit')) return this.stop();
      if (k === 'play') return this.paused ? this.resume() : this.pause();
      if (k === 'prevCh') return this.toChapter((this.paused && this.dirty ? Reader.ch : this.ch) - 1);
      if (k === 'nextCh') return this.toChapter((this.paused && this.dirty ? Reader.ch : this.ch) + 1);
      if (k === 'prevPara') return this.toPara(-1);
      if (k === 'nextPara') return this.toPara(1);
    });
    card.querySelectorAll('.ls-range').forEach(r => {
      r.addEventListener('input', () => this.setPref(r.dataset.k, +r.value, false));
      r.addEventListener('touchstart', e => e.stopPropagation(), { passive: true });   // sliding is not pulling the sheet down
    });
    this.paint();
  },

  setPref(k, v, moveSlider = true) {
    this.prefs[k] = Math.round(v * 10) / 10;
    try { localStorage.setItem('folio-listen', JSON.stringify(this.prefs)); } catch {}
    this.paint(moveSlider);                                         // the new value is heard from the next sentence
  },

  // Bring the panel up to date (it may be closed)
  paint(sliders = true) {
    const c = this.sheet?.card;
    if (!c || !document.body.contains(c)) return;
    const v = this.voice();
    c.querySelector('.ls-voice').textContent = '系统语音 · ' + (v ? v.name : '系统默认');
    const ch = this.paused && this.dirty ? Reader.ch : (this.ch >= 0 ? this.ch : Reader.ch);
    const title = Reader.book?.chapters[ch]?.title || '';
    c.querySelector('.ls-ch').textContent = Reader.t2s ? toSimplified(title) : title;
    const main = c.querySelector('.ls-main');
    main.querySelector('i').innerHTML = this.paused ? this.ICON.play : this.ICON.pause;
    main.querySelector('span').textContent = this.paused ? '播放' : '暂停';
    main.setAttribute('aria-label', this.paused ? '播放' : '暂停');
    c.querySelector('[data-k="prevCh"]').disabled = ch <= 0;
    c.querySelector('[data-k="nextCh"]').disabled = ch >= (Reader.book?.chapters.length || 1) - 1;
    for (const k of ['rate', 'pitch']) {
      const r = c.querySelector(`.ls-range[data-k="${k}"]`);
      if (sliders) r.value = this.prefs[k];
      r.style.setProperty('--p', ((this.prefs[k] - r.min) / (r.max - r.min) * 100) + '%');
      c.querySelector(`.ls-v[data-k="${k}"]`).textContent = this.prefs[k].toFixed(1) + (k === 'rate' ? 'x' : '');
    }
    this.paintTimer();
  },
  paintTimer() {
    const b = this.sheet?.card.querySelector('.ls-timer');
    if (!b) return;
    b.querySelector('span').textContent = this.timerText();
    b.classList.toggle('on', !!this.timer);
  },

  // 定时: a list that opens from the button
  timerMenu(btn) {
    const card = this.sheet.card;
    card.querySelector('.ls-pop')?.remove();
    const I = this.ICON;
    const items = [
      ['custom', I.tune, '自定义'],
      ['90', I.clock, '90分钟后'], ['60', I.clock, '60分钟后'], ['30', I.clock, '30分钟后'], ['15', I.clock, '15分钟后'],
      ['chapter', I.clock, '读完本章'], ['book', I.clock, '读完本书'],
      ...(this.timer ? [['off', '', '关闭定时']] : []),
    ];
    const cur = this.timer?.kind === 'min' ? '' : this.timer?.kind;
    const pop = document.createElement('div');
    pop.className = 'ls-pop';
    pop.innerHTML = `<div class="ls-pop-shade"></div><div class="ls-pop-card"><div class="ls-pop-k">定时关闭</div>${
      items.map(([k, icon, label]) => `<button data-t="${k}" class="${k === cur ? 'on' : ''}${k === 'off' ? ' off' : ''}">${icon}<span>${label}</span></button>`).join('')}</div>`;
    card.appendChild(pop);
    const box = pop.querySelector('.ls-pop-card');
    const r = btn.getBoundingClientRect(), cr = card.getBoundingClientRect();
    box.style.left = Math.max(12, r.left - cr.left) + 'px';
    box.style.bottom = (cr.bottom - r.bottom) + 'px';
    box.animate([{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' });
    const close = () => pop.remove();
    pop.querySelector('.ls-pop-shade').onclick = close;
    pop.addEventListener('click', e => {
      const b = e.target.closest('button[data-t]');
      if (!b) return;
      const k = b.dataset.t;
      close();
      if (k === 'custom') return this.askMinutes();
      if (k === 'off') return this.setTimer(null);
      if (k === 'chapter' || k === 'book') return this.setTimer({ kind: k });
      this.setTimer({ kind: 'min', end: Date.now() + (+k) * 60000 });
    });
  },

  // 自定义: how many minutes, typed on the number pad
  askMinutes() {
    const d = document.createElement('div');
    d.className = 'ls-ask';
    d.innerHTML = `<div class="ls-ask-card">
      <b>自定义时间</b><small>请输入分钟，单位分钟</small>
      <input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" placeholder="请输入分钟">
      <div class="ls-ask-row"><button class="no">取消</button><button class="ok">确定</button></div></div>`;
    document.body.appendChild(d);
    const input = d.querySelector('input');
    const close = () => d.remove();
    const ok = () => {
      const m = parseInt(input.value.replace(/\D/g, ''), 10);
      if (!m || m <= 0) { input.focus(); return; }
      close();
      this.setTimer({ kind: 'min', end: Date.now() + Math.min(m, 9999) * 60000 });
    };
    d.querySelector('.no').onclick = close;
    d.querySelector('.ok').onclick = ok;
    input.addEventListener('keydown', e => { if (e.key === 'Enter') ok(); });
    d.addEventListener('click', e => { if (e.target === d) close(); });
    setTimeout(() => input.focus(), 50);
  },

  // 后台: with the screen off or another app in front, iOS suspends a page that plays no sound, and the
  // voice stops with it. A second of silence played over and over while listening makes the page one
  // that plays sound, so it keeps running and the voice goes on (what the 听书测试 page's 方式 B showed
  // on the iPhone). It starts from a tap (start / 播放), as iOS requires.
  keep(on) {
    try {
      if (on) {
        if (!this._silence) {
          const rate = 8000, n = rate, buf = new ArrayBuffer(44 + n), v = new DataView(buf);
          const w = (o, x) => [...x].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
          w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt ');
          v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
          v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
          w(36, 'data'); v.setUint32(40, n, true);
          for (let i = 0; i < n; i++) v.setUint8(44 + i, 128);       // 8-bit silence
          this._silence = new Audio(URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })));
          this._silence.loop = true;
          this._silence.setAttribute('playsinline', '');
        }
        this._silence.play().catch(() => {});
      } else this._silence?.pause();
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = on ? 'playing' : (this.on ? 'paused' : 'none');
    } catch {}
  },

  // Lock screen / headset controls where the system offers them
  media(on) {
    if (!('mediaSession' in navigator)) return;
    try {
      if (on) {
        navigator.mediaSession.metadata = new MediaMetadata({ title: Reader.book ? bookName(Reader.book.title) : '听书', artist: 'Folio' });
        navigator.mediaSession.setActionHandler('pause', () => this.pause());
        navigator.mediaSession.setActionHandler('play', () => this.resume());
        navigator.mediaSession.setActionHandler('stop', () => this.stop());
      } else {
        ['pause', 'stop', 'play'].forEach(a => navigator.mediaSession.setActionHandler(a, null));
        navigator.mediaSession.metadata = null;
      }
    } catch {}
  },
};
