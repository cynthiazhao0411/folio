// translate.js — A work in another language comes onto the shelf in Chinese
//
// When a book is imported (the bookmark's inbox, an update, a file), a work whose language is not
// Chinese is machine-translated first, chapter by chapter, with Google's free translation (no key, no
// account; called from this page, so nothing runs on GitHub). Only the Chinese is shown; the original
// is kept with the book's text (contents.orig) for proofreading later.
//
// Lines in a third language stay as they are: in an English work, a Spanish line of dialogue is left in
// Spanish (it is often the point of the line), and so is anything in another script (a Japanese or a
// Chinese line in an English work). The work's own language comes from the site's Language field.
//
// Interruptions: each translated chapter is kept on this device (device store, tr:<bookId>) until the
// book is saved, so leaving Folio, a lost connection or a rate limit only pauses the work; the book
// stays in the inbox and the next collection goes on from the chapter it reached. An update of a
// translated book only translates the chapters that changed (compared with the original kept last time).

const Translate = {
  // The site's Language names (as written there) -> Google's codes
  LANGS: {
    english: 'en', 'español': 'es', deutsch: 'de', 'français': 'fr', italiano: 'it', 'português brasileiro': 'pt',
    'português europeu': 'pt', 'português': 'pt', 'русский': 'ru', '日本語': 'ja', '한국어': 'ko', polski: 'pl',
    nederlands: 'nl', 'tiếng việt': 'vi', 'bahasa indonesia': 'id', 'bahasa malaysia': 'ms', 'ภาษาไทย': 'th',
    'türkçe': 'tr', svenska: 'sv', 'català': 'ca', suomi: 'fi', dansk: 'da', norsk: 'no', 'čeština': 'cs',
    magyar: 'hu', 'română': 'ro', 'українська': 'uk', 'العربية': 'ar', 'עברית': 'he', 'ελληνικά': 'el',
    filipino: 'tl', 'galego': 'gl', euskara: 'eu', 'hrvatski': 'hr', 'slovenčina': 'sk', 'български': 'bg',
  },
  ZH: /中文|普通话|國語|国语|粵語|粤语|广东话|廣東話|chinese|^zh/i,

  // The work's language as a Google code, or null when it needs no translation
  source(book) {
    const tag = (book.tags?.Language || book.tags?.language || [])[0];
    if (tag) {
      const t = String(tag).trim();
      if (this.ZH.test(t)) return null;
      return this.LANGS[t.toLowerCase()] || this.guess(book) || 'auto';
    }
    return this.guess(book);
  },
  // No Language field (a file): by its text. Chinese text (or almost no letters) needs nothing.
  guess(book) {
    const s = book.chapters.slice(0, 3).map(c => c.html.replace(/<[^>]+>/g, ' ')).join(' ').slice(0, 20000);
    const n = this.scripts(s);
    if (n.han + n.kana + n.hangul > n.total * 0.3 || n.total < 50) return n.han > n.total * 0.3 && !n.kana ? null : n.kana ? 'ja' : n.hangul ? 'ko' : null;
    const top = this.dominant(n);
    if (top === 'latin') return this.latinGuess(s) || 'auto';
    return { cyrillic: 'auto', greek: 'el', arabic: 'ar', hebrew: 'he', thai: 'th' }[top] || 'auto';
  },

  // ── Which script and which language a piece of text is in ──
  scripts(s) {
    const c = re => (s.match(re) || []).length;
    const n = {
      latin: c(/[A-Za-z\u00C0-\u024F]/g), han: c(/[\u3400-\u9FFF]/g), kana: c(/[\u3040-\u30FF]/g),
      hangul: c(/[\uAC00-\uD7AF\u1100-\u11FF]/g), cyrillic: c(/[\u0400-\u04FF]/g), greek: c(/[\u0370-\u03FF]/g),
      arabic: c(/[\u0600-\u06FF]/g), hebrew: c(/[\u0590-\u05FF]/g), thai: c(/[\u0E00-\u0E7F]/g),
    };
    n.total = Object.values(n).reduce((a, b) => a + b, 0);
    return n;
  },
  dominant(n) {
    let best = 'latin', v = -1;
    for (const k of ['latin', 'han', 'kana', 'hangul', 'cyrillic', 'greek', 'arabic', 'hebrew', 'thai']) if (n[k] > v) { v = n[k]; best = k; }
    return best;
  },
  SCRIPT: { ja: 'kana', ko: 'hangul', ru: 'cyrillic', uk: 'cyrillic', bg: 'cyrillic', el: 'greek', ar: 'arabic', he: 'hebrew', th: 'thai' },
  // Short, common words that mostly belong to one language
  WORDS: {
    en: 'the and you is are was were i my me he she his her it what that this with have not your for of to be just know don\'t can\'t i\'m it\'s we they them there here would could will no yes oh',
    es: 'el la los las que de del y es está estás eres soy por qué porque pero muy mi tu te yo él ella nosotros usted hola gracias sí bueno todo nada cómo dónde quiero amor dios mío cariño mierda vamos gracias rápido hermano hermana mamá papá señor señora cállate claro mira oye su casa ay perdón lo siento te amo idiota',
    fr: 'le la les des est je tu il elle nous vous ils et que qui pas ne mais oui non très mon ma mes ton ta tes c\'est suis es avec pour dans sur bien merci bonjour mon dieu chéri chérie merci beaucoup ami amie bon appétit désolé putain mais',
    de: 'der die das und ist ich du er sie wir ihr nicht ein eine mein dein was wie warum ja nein bitte danke gut sehr auch noch mit für auf bin bist liebe schatz scheiße nein danke gott natürlich genau alles verdammt mich dich liebling',
    it: 'il lo la gli le di che è e sono sei non un una mio mia tuo tua cosa come perché sì no grazie ciao bene molto anche con per amore dio ciao bella bello amo ti grazie prego tesoro mamma cazzo bellissimo',
    pt: 'o a os as que de do da é não um uma eu tu você ele ela nós meu minha seu sua obrigado obrigada sim muito também com para por isso está estou amor deus obrigado obrigada querido querida',
    nl: 'de het een en is ik jij je hij zij wij niet wat hoe waarom ja nee dank goed heel ook met voor op mijn jouw',
  },
  MARKS: { es: /[ñ¿¡]/, de: /[ßäöü]/i, fr: /[çœêèëàùûîïô]/i, pt: /[ãõç]/i, it: /[àèìòù]/i },
  latinScores(s) {
    if (!this._sets) this._sets = Object.fromEntries(Object.entries(this.WORDS).map(([k, v]) => [k, new Set(v.split(' '))]));
    const words = s.toLowerCase().match(/[a-z\u00C0-\u024F']+/g) || [];
    const sc = {};
    for (const k in this._sets) {
      sc[k] = words.reduce((n, w) => n + (this._sets[k].has(w) ? 1 : 0), 0);
      if (this.MARKS[k]?.test(s)) sc[k] += 1;
    }
    return { sc, words: words.length };
  },
  latinGuess(s) {
    const { sc } = this.latinScores(s);
    const top = Object.entries(sc).sort((a, b) => b[1] - a[1])[0];
    return top && top[1] >= 3 ? top[0] : null;
  },
  // Is this piece in a different language than the work (src)? Kept as it is if so.
  foreign(text, src) {
    const n = this.scripts(text);
    if (n.total < 2) return false;
    const want = this.SCRIPT[src] || 'latin', top = this.dominant(n);
    if (src === 'ja' && (top === 'han' || top === 'kana')) return false;
    if (top !== want) return n[top] >= n.total * 0.6 && (top !== 'latin' || n.latin >= 3);
    if (want !== 'latin' || !this.WORDS[src]) return false;
    const { sc, words } = this.latinScores(text);
    let best = null;
    for (const k in sc) if (k !== src && (!best || sc[k] > sc[best])) best = k;
    if (!best) return false;
    const mine = sc[src], theirs = sc[best];
    if (words <= 4) {
      if (mine > 0 || !theirs) return false;
      // a short line: every word from that language, two of its words, or one plus its letters (ñ, ß…)
      const hits = (text.toLowerCase().match(/[a-z\u00C0-\u024F']+/g) || []).filter(w => this._sets[best].has(w)).length;
      return hits === words || hits >= 2 || words <= 2 && !!this.MARKS[best]?.test(text);
    }
    return theirs >= 2 && theirs >= mine * 2 + 1;
  },

  // ── Turning a paragraph into text to send, with the parts that stay as tokens ──
  INLINE: new Set(['em', 'i', 'b', 'strong', 'u', 's', 'strike', 'del', 'ins', 'span', 'small', 'big', 'sub', 'sup', 'a', 'font', 'abbr', 'cite', 'q', 'mark']),
  BLOCK: new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'td', 'th', 'dd', 'dt', 'pre', 'center', 'figcaption', 'caption', 'address', 'section', 'article', 'header', 'footer', 'aside', 'ul', 'ol', 'table', 'tbody', 'thead', 'tr', 'dl', 'details', 'summary', 'hr']),
  esc: s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),

  // Each element holding text but no block inside: one unit of translation
  leaves(root) {
    const out = [];
    const walk = el => {
      let block = false;
      for (const c of el.children) if (this.BLOCK.has(c.localName)) { block = true; break; }
      if (!block) { if (el !== root || el.textContent.trim()) { if (el.textContent.trim()) out.push(el); } return; }
      // text lying loose next to blocks: wrapped so it is translated too
      for (const node of [...el.childNodes]) {
        if (node.nodeType === 3 && node.textContent.trim() || node.nodeType === 1 && !this.BLOCK.has(node.localName) && node.textContent.trim()) {
          const span = el.ownerDocument.createElement('span');
          node.replaceWith(span); span.appendChild(node);
          out.push(span);
        }
      }
      for (const c of el.children) if (this.BLOCK.has(c.localName)) walk(c);
    };
    walk(root);
    return out;
  },
  // A paragraph as a string: plain tags kept (Google keeps them in place), attributes set aside,
  // parts in another language and anything else (images…) as ⟦n⟧
  encode(el, src, keep) {
    const attrs = [];
    const tok = html => { keep.push(html); return `⟦${keep.length - 1}⟧`; };
    const text = t => {
      // sentences and quoted lines, each looked at on its own
      const re = /“[^”]*”|"[^"\n]*"|«[^»]*»|„[^“”]*[“”]|‘[^’]{4,}’|[^.!?…“"«„‘]+[.!?…]*/g;
      let out = '', at = 0, m;
      while ((m = re.exec(t))) {
        if (m.index > at) out += this.esc(t.slice(at, m.index));
        const seg = m[0], inner = seg.replace(/^[“"«„‘]|[”"»“’]$/g, '');
        if (/\p{L}/u.test(inner) && this.foreign(inner, src)) {
          // the quotes stay outside, so they still read as a line of dialogue
          const q1 = seg.length > inner.length && /^[“"«„‘]/.test(seg) ? seg[0] : '';
          const q2 = /[”"»“’]$/.test(seg) && seg.length > inner.length ? seg[seg.length - 1] : '';
          const lead = inner.match(/^\s*/)[0], trail = inner.match(/\s*$/)[0];
          out += this.esc(q1 + lead) + tok(this.esc(inner.trim())) + this.esc(trail + q2);
        } else out += this.esc(seg);
        at = m.index + seg.length;
      }
      return out + this.esc(t.slice(at));
    };
    const walk = node => {
      let s = '';
      for (const c of node.childNodes) {
        if (c.nodeType === 3) s += text(c.textContent);
        else if (c.nodeType !== 1) continue;
        else if (c.localName === 'br') s += '<br>';
        else if (this.INLINE.has(c.localName)) {
          if (/\p{L}/u.test(c.textContent) && c.textContent.trim().length > 1 && this.foreign(c.textContent, src)) s += tok(c.outerHTML);
          else {
            const a = [...c.attributes].map(x => ` ${x.name}="${x.value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`).join('');
            attrs.push([c.localName, a]);
            s += `<${c.localName}>${walk(c)}</${c.localName}>`;
          }
        } else s += tok(c.outerHTML);
      }
      return s;
    };
    return { s: walk(el).replace(/\s*\n\s*/g, ' ').trim(), attrs };
  },
  // Back from Chinese: tokens and attributes put back. null when Google lost a token.
  decode(s, keep, attrs, need) {
    const seen = new Set();
    let out = s.replace(/⟦\s*(\d+)\s*⟧/g, (_, n) => { seen.add(+n); return keep[+n] ?? ''; });
    for (const n of need) if (!seen.has(n)) return null;
    // attributes back on the tags they came from, in order, per tag name
    const left = {};
    for (const [name, a] of attrs) (left[name] ||= []).push(a);
    out = out.replace(/<([a-z]+)>/g, (m, name) => left[name]?.length ? `<${name}${left[name].shift()}>` : m);
    return out;
  },

  // ── Google ──
  gap: 1200,          // ms between requests: unhurried, so a long book does not look like a flood
  _last: 0,
  async call(q, sl, onWait) {
    const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&tl=zh-CN&sl=' + encodeURIComponent(sl) + '&q=' + encodeURIComponent(q);
    const waits = [15, 30, 60, 120, 180, 300, 300];   // seconds, when Google says to slow down
    for (let k = 0; ; k++) {
      const wait = this._last + this.gap - Date.now();
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      this._last = Date.now();
      let why = '';
      try {
        const r = await fetch(url, { credentials: 'omit' });
        if (r.ok) {
          const d = await r.json();
          return (d?.[0] || []).map(x => typeof x?.[0] === 'string' ? x[0] : '').join('');
        }
        why = 'HTTP ' + r.status;
      } catch (e) { why = e.message || 'network'; }
      if (k >= waits.length || !navigator.onLine && k >= 2) throw new Error(navigator.onLine ? '谷歌翻译暂时用不了（' + why + '）' : '没有网络');
      onWait?.(waits[k]);
      await new Promise(r => setTimeout(r, waits[k] * 1000));
    }
  },
  // Many paragraphs in one request (one per line), split back by line; on a mismatch one by one
  async many(items, sl, onWait) {
    const out = new Array(items.length);
    const MAX = 2800;
    for (let i = 0; i < items.length;) {
      let j = i, len = 0;
      while (j < items.length && (j === i || len + items[j].length < MAX)) { len += items[j].length + 1; j++; }
      const part = items.slice(i, j);
      if (part.length === 1 && part[0].length > MAX) out[i] = await this.long(part[0], sl, onWait);
      else {
        const got = (await this.call(part.join('\n'), sl, onWait)).split('\n');
        if (got.length === part.length) got.forEach((g, k) => { out[i + k] = g.trim(); });
        else for (let k = 0; k < part.length; k++) out[i + k] = (await this.call(part[k], sl, onWait)).trim();
      }
      i = j;
    }
    return out;
  },
  // One very long paragraph: cut at sentence ends
  async long(s, sl, onWait) {
    const parts = s.match(/[^.!?。！？]+[.!?。！？]*\s*/g) || [s], chunks = [];
    let cur = '';
    for (const p of parts) { if (cur && cur.length + p.length > 2800) { chunks.push(cur); cur = ''; } cur += p; }
    if (cur) chunks.push(cur);
    let out = '';
    for (const c of chunks) out += await this.call(c, sl, onWait);
    return out;
  },

  // A piece of HTML (chapter text, notes, a summary) as units to translate; null when it has no text
  prep(html, sl) {
    if (!html || !html.replace(/<[^>]+>/g, '').trim()) return null;
    const doc = new DOMParser().parseFromString(`<div id="tr-root">${html}</div>`, 'text/html');
    const root = doc.getElementById('tr-root');
    const units = this.leaves(root).map(el => {
      const keep = [], { s, attrs } = this.encode(el, sl, keep);
      return { el, s, keep, attrs, need: keep.map((_, n) => n) };
    }).filter(u => /\p{L}/u.test(u.s.replace(/⟦\d+⟧|<[^>]+>/g, '')));
    return { root, units };
  },
  // The Chinese back into the units' paragraphs
  async apply(units, res, sl, onWait) {
    for (const [k, u] of units.entries()) {
      let back = this.decode(res[k] || '', u.keep, u.attrs, u.need);
      if (back == null) {
        // Google dropped a kept part: the pieces between them one by one, the kept parts in between
        const pieces = u.s.split(/(⟦\d+⟧)/);
        const idx = pieces.map((p, n) => (/^⟦\d+⟧$/.test(p) || !/\p{L}/u.test(p.replace(/<[^>]+>/g, '')) ? -1 : n)).filter(n => n >= 0);
        const got = await this.many(idx.map(n => pieces[n].trim()), sl, onWait);
        idx.forEach((n, m) => { const lead = pieces[n].match(/^\s*/)[0], trail = pieces[n].match(/\s*$/)[0]; pieces[n] = lead + got[m] + trail; });
        back = this.decode(pieces.join(''), u.keep, u.attrs, []) ?? u.el.innerHTML;
      }
      u.el.innerHTML = back;
    }
  },
  // Several pieces of HTML and plain lines in one go (a chapter's title, notes, text and end notes go
  // out together, so a short chapter is one request). parts: [{ html } | { line }] -> strings
  async parts(parts, sl, onWait) {
    const preps = parts.map(p => (p.line != null ? null : this.prep(p.html, sl)));
    const units = [], lines = [];
    parts.forEach((p, i) => {
      if (p.line != null) { if (p.line && /\p{L}/u.test(p.line)) lines.push(i); }
      else if (preps[i]) units.push(...preps[i].units);
    });
    const res = await this.many([...lines.map(i => parts[i].line.replace(/\s+/g, ' ').trim()), ...units.map(u => u.s)], sl, onWait);
    await this.apply(units, res.slice(lines.length), sl, onWait);
    return parts.map((p, i) => {
      if (p.line != null) { const k = lines.indexOf(i); return k < 0 ? p.line : res[k] || p.line; }
      return preps[i] ? preps[i].root.innerHTML : p.html;
    });
  },
  // ── A whole book ──
  running: new Map(),
  // book: the imported book (English); prev: the book's text as saved last time ({ chapters, orig }).
  // Returns { title, summary, chapters, orig } with the Chinese in place and the original kept.
  book(book, sl, prev) {
    if (this.running.has(book.id)) return this.running.get(book.id);
    const p = this._book(book, sl, prev).finally(() => this.running.delete(book.id));
    this.running.set(book.id, p);
    return p;
  },
  async _book(book, sl, prev) {
    const key = 'tr:' + book.id, name = cleanTitle(book.title || '').title || book.title || '';
    const saved = (await DB.getDevice(key).catch(() => null)) || {};
    const cache = saved.sl === sl ? saved : { sl, ch: {} };
    const same = (a, b) => a && b && a.title === b.title && a.html === b.html && (a.notes || '') === (b.notes || '') && (a.endNotes || '') === (b.endNotes || '');
    const sig = c => hash(c.title + '\u0001' + c.html + '\u0001' + (c.notes || '') + '\u0001' + (c.endNotes || ''));
    const todo = book.chapters.filter((c, i) => !(prev?.orig?.chapters?.[i] && prev.chapters?.[i] && same(c, prev.orig.chapters[i])) && cache.ch[i]?.h !== sig(c)).length;
    let done = 0, note = null;
    const show = msg => { if (!todo) return; note ||= progressToast(); note.set(msg); };
    const status = () => `正在翻译《${name}》${book.chapters.length > 1 ? ` · ${Math.min(done + 1, todo)}/${todo} 章` : '…'}`;
    const onWait = s => show(`谷歌翻译要慢一点，${s} 秒后接着翻《${name}》`);
    try {
      const chapters = [];
      for (const [i, c] of book.chapters.entries()) {
        const old = prev?.orig?.chapters?.[i];
        if (old && prev.chapters?.[i] && same(c, old)) { chapters.push(prev.chapters[i]); continue; }   // unchanged since last time
        const h = sig(c);
        if (cache.ch[i]?.h === h) { chapters.push(cache.ch[i].c); continue; }                         // done before an interruption
        show(status());
        const autoTitle = /^第\d+章$/.test(c.title || '');
        const [title, notes, html, endNotes] = await this.parts([{ line: autoTitle ? '' : c.title || '' }, { html: c.notes || '' }, { html: c.html }, { html: c.endNotes || '' }], sl, onWait);
        const t = { title: autoTitle ? c.title : title, notes, html, endNotes };
        show(status());
        chapters.push({ ...c, ...t });
        cache.ch[i] = { h, c: { ...c, ...t } };
        done++;
        await DB.setDevice(key, cache).catch(() => {});
      }
      // Title and summary: from last time when they have not changed
      const po = prev?.orig;
      let title = po && po.title === book.title && prev.title ? prev.title : cache.title?.[0] === book.title ? cache.title[1] : null;
      let summary = po && po.summary === (book.summary || '') && prev.summary != null ? prev.summary : cache.summary?.[0] === (book.summary || '') ? cache.summary[1] : null;
      if (title == null || summary == null) {
        const [t, sm] = await this.parts([{ line: title == null ? book.title || '' : '' }, { html: summary == null ? book.summary || '' : '' }], sl, onWait);
        if (title == null) title = t || book.title;
        if (summary == null) summary = sm;
      }
      cache.title = [book.title, title];
      cache.summary = [book.summary || '', summary];
      await DB.setDevice(key, cache).catch(() => {});
      return { title, summary, chapters, orig: { title: book.title, summary: book.summary || '', chapters: book.chapters }, translated: done };
    } finally { note?.done(); }
  },
  // The book is saved: what was kept for an interruption is not needed any more
  forget(id) { return DB.delDevice('tr:' + id).catch(() => {}); },
};
