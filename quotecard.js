// quotecard.js — 书摘卡片: a highlight as a picture to share (Weibo and the like).
//
// Designs (prefs 'cardStyle'), all modern:
//   极简 minimal   white, a big bold quote, a bar in the book's cover colour
//   竖排 vertical   the quote in vertical columns, right to left, clean sans type
//   绿茵 pitch      a mown football pitch with its white lines; the quote on a dark panel, a scoreboard below
//   漫画 comic      pop-art halftone, the quote in a speech bubble, caption boxes
//   科技 tech       a dark screen with a fine grid and corner brackets, monospaced labels
//   红金 crimson    deep crimson with gold foil stripes and a thin gold frame
//   红蓝 split      a sports poster: blue and red split on a diagonal, the chapter as a big outlined number
//   网络 network    a data network: scattered nodes joined to their nearest neighbours, blue to red, the middle left clear
//   墨夜 ink        deep ink ground, cream text, a thin gold frame
//   书页 page       a page of the book itself, the quote in its highlight colour
//   封面 jacket     the book's own cover colour across the top with its title
// Three sizes: 方形 1:1 (1080 × 1080), 竖版 3:4 (1080 × 1440), 长图 9:16 (1080 × 1920, a phone screen;
// taller — for 竖排 wider — when the text needs it). A small "Folio" if you like (prefs 'cardMark').
// It opens as a page of its own (preview above, choices below; side by side on a wide window).
// Every design shows the date the words were highlighted.
// Drawn on a canvas in the page; nothing leaves the device until you share it.

const QC_STYLES = [
  ['minimal', '极简', '#fafaf7'],
  ['vertical', '竖排', '#f4f2ed'],
  ['pitch', '绿茵', '#2f7d3b'],
  ['comic', '漫画', '#ffd23f'],
  ['tech', '科技', '#0b1220'],
  ['crimson', '红金', '#8e1118'],
  ['split', '红蓝', '#1f3a8a'],
  ['network', '网络', '#0a0f24'],
  ['ink', '墨夜', '#1e1d22'],
  ['page', '书页', '#fbf8f2'],
  ['jacket', '封面', '#f6f1e7'],
];
const QC_SANS = '"PingFang SC", "Folio Sans", "Hiragino Sans GB", "Noto Sans SC", "Noto Sans CJK SC", sans-serif';
const QC_MONO = '"SF Mono", Menlo, Consolas, "Courier New", monospace';
const QC_SERIF = '"Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", "Noto Serif CJK SC", serif';

const QuoteCard = {
  size: 'tall',
  async open(n, m) {
    document.querySelector('.qc-page')?.remove();
    const mark = (await DB.getPref('cardMark')) !== false;
    let style = await DB.getPref('cardStyle') || 'minimal';
    if (!QC_STYLES.some(s => s[0] === style)) style = 'minimal';
    const root = document.createElement('div');
    root.className = 'qc-page';
    root.innerHTML = `
      <header class="qc-top"><button class="qc-back" aria-label="返回">‹</button><b>书摘卡片</b><span></span></header>
      <div class="qc-body">
        <div class="qc-stage"><img alt="书摘卡片预览"></div>
        <div class="qc-panel">
          <div class="qc-label">样式</div>
          <div class="qc-styles">${QC_STYLES.map(([k, l, bg]) => `<button data-style="${k}" class="${style === k ? 'on' : ''}"><img alt="" width="50" height="66" style="background:${bg};width:50px;height:66px"><span>${l}</span></button>`).join('')}</div>
          <div class="qc-label">尺寸</div>
          <div class="qc-sizes">${[['square', '方形', '1:1'], ['tall', '竖版', '3:4'], ['long', '长图', '9:16']].map(([k, l, r]) => `<button data-size="${k}" class="${this.size === k ? 'on' : ''}">${l}<small>${r}</small></button>`).join('')}</div>
          <label class="qc-mark"><input type="checkbox"${mark ? ' checked' : ''}><span>角落里附上小小的「Folio」</span></label>
          <button class="qc-share">分享图片</button>
        </div>
      </div>`;
    document.body.appendChild(root);
    root.animate([{ transform: 'translateY(40px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 300, easing: 'cubic-bezier(.32,.72,0,1)' });
    const close = async () => { await root.animate([{ opacity: 1 }, { transform: 'translateY(30px)', opacity: 0 }], { duration: 200, fill: 'forwards' }).finished; root.remove(); };
    root.querySelector('.qc-back').onclick = close;
    const img = root.querySelector('.qc-stage img'), markIn = root.querySelector('.qc-mark input');
    let canvas = null, turn = 0;
    const draw = async () => {
      const t = ++turn, c = await this.draw(n, m, this.size, '', markIn.checked, style);
      if (t !== turn) return;
      canvas = c; img.src = c.toDataURL('image/png');
      root.querySelector('.qc-stage').classList.toggle('scroll', c.height / c.width > 1.9);
    };
    await draw();
    // small pictures of each design with this quote, one after another so the page stays responsive
    (async () => {
      for (const [k] of QC_STYLES) {
        const c = await this.draw(n, m, 'tall', '', false, k), t = document.createElement('canvas');
        t.width = 108; t.height = 144; t.getContext('2d').drawImage(c, 0, 0, 108, 144);
        const im = root.querySelector(`[data-style="${k}"] img`);
        if (im) im.src = t.toDataURL('image/jpeg', .85);
        await new Promise(r => setTimeout(r, 0));
      }
    })();
    root.querySelector('.qc-styles').onclick = e => {
      const b = e.target.closest('[data-style]');
      if (!b) return;
      style = b.dataset.style; DB.setPref('cardStyle', style);
      root.querySelectorAll('[data-style]').forEach(x => x.classList.toggle('on', x === b));
      draw();
    };
    root.querySelector('.qc-sizes').onclick = e => {
      const b = e.target.closest('[data-size]');
      if (!b) return;
      this.size = b.dataset.size;
      root.querySelectorAll('[data-size]').forEach(x => x.classList.toggle('on', x === b));
      draw();
    };
    markIn.onchange = () => { DB.setPref('cardMark', markIn.checked); draw(); };
    root.querySelector('.qc-share').onclick = async () => {
      const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
      const file = new File([blob], `${bookName(m.title).replace(/[\\/:*?"<>|]/g, '_').slice(0, 30)}-书摘.png`, { type: 'image/png' });
      try {
        if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file] }); return; }
      } catch (e) { if (e?.name === 'AbortError') return; }
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: file.name });
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      toast('图片已保存');
    };
  },

  // ---------- drawing ----------
  async draw(n, m, size, sign, mark, style = 'minimal') {
    try { await document.fonts?.ready; } catch {}
    const info = {
      quote: String(n.text || '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(),
      title: bookName(m.title), author: (m.authors || []).join('、'),
      chapter: Number.isInteger(n.ch) ? `第 ${n.ch + 1} 章` : '', color: n.color || 'yellow',
      cover: typeof bookColor === 'function' ? bookColor(m) : '#6b4a3a', sign, mark, size,
      date: (d => `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`)(new Date(n.createdAt || Date.now())),
    };
    info.by = [info.author, info.date].filter(Boolean).join(' · ');   // every design shows the day you marked it
    const c = document.createElement('canvas'), x = c.getContext('2d');
    (QC_STYLES.some(s => s[0] === style) ? this[style] : this.minimal).call(this, c, x, info);
    return c;
  },
  H0: size => size === 'square' ? 1080 : size === 'tall' ? 1440 : 0,

  // 极简: white, a big bold quote beside a bar in the book's colour
  minimal(c, x, I) {
    const W = 1080, pad = 140, lh = 1.6, head = 250, foot = 300;
    const area = H => H - head - foot;
    const q = this.fit(x, I.quote, W - pad * 2 - 40, this.H0(I.size) ? area(this.H0(I.size)) : 0, 64, 32, lh, QC_SANS, '600');
    const H = this.H0(I.size) || Math.max(1920, q.h + head + foot);
    this.canvas(c, x, W, H, '#fafaf7');
    x.fillStyle = '#9b978f'; x.font = `500 26px ${QC_SANS}`; x.textAlign = 'left'; x.textBaseline = 'middle';
    x.fillText('摘 录', pad, 150);
    x.fillText(I.chapter, pad + 110, 150);
    const top = head + Math.max(0, (area(H) - q.h) / 2);
    x.fillStyle = I.cover; this.rrect(x, pad, top + 8, 10, q.h - 16, 5); x.fill();
    this.lines(x, q, W, pad + 40, top, '#1d1d1f', QC_SANS, false, '600');
    const y = H - 210;
    x.fillStyle = '#1d1d1f'; x.font = `700 38px ${QC_SANS}`; x.textAlign = 'left';
    x.fillText(this.clip(x, I.title, W - pad * 2 - 260), pad, y);
    x.fillStyle = '#8e8a83'; x.font = `28px ${QC_SANS}`;
    if (I.by) x.fillText(this.clip(x, I.by, W - pad * 2 - 260), pad, y + 54);
    if (I.sign) { x.textAlign = 'right'; x.fillStyle = '#1d1d1f'; x.font = `500 30px ${QC_SANS}`; x.fillText(I.sign, W - pad, y + 54); }
    if (I.mark) this.mark(x, W - pad, 150, '#b5b1a9', 'right');
  },

  // 绿茵: a mown pitch with its lines; the quote on a dark panel; a scoreboard with the book
  pitch(c, x, I) {
    const W = 1080, pad = 120, inner = 70, lh = 1.65;
    const area = H => H - 260 - 320;
    const q = this.fit(x, I.quote, W - pad * 2 - inner * 2, this.H0(I.size) ? area(this.H0(I.size)) - 120 : 0, 54, 28, lh, QC_SANS, '600');
    const H = this.H0(I.size) || Math.max(1920, q.h + 260 + 320 + 120);
    c.width = W; c.height = H;
    const band = 120;
    for (let y = 0, k = 0; y < H; y += band, k++) { x.fillStyle = k % 2 ? '#2f7d3b' : '#36894360'.slice(0, 7); x.fillRect(0, y, W, band); }
    this.grain(x, W, H, 0.05);
    x.strokeStyle = 'rgba(255,255,255,.6)'; x.lineWidth = 5;
    x.strokeRect(50, 50, W - 100, H - 100);
    x.beginPath(); x.moveTo(50, H / 2); x.lineTo(W - 50, H / 2); x.stroke();
    x.beginPath(); x.arc(W / 2, H / 2, 150, 0, Math.PI * 2); x.stroke();
    x.fillStyle = 'rgba(255,255,255,.7)'; x.beginPath(); x.arc(W / 2, H / 2, 8, 0, Math.PI * 2); x.fill();
    for (const top of [true, false]) {                                   // penalty and goal boxes
      const y0 = top ? 50 : H - 50, d = top ? 1 : -1;
      x.strokeRect(W / 2 - 260, Math.min(y0, y0 + d * 170), 520, 170);
      x.strokeRect(W / 2 - 120, Math.min(y0, y0 + d * 64), 240, 64);
    }
    // the quote on a dark panel
    const ph = q.h + 120, py = 230 + Math.max(0, (area(H) - ph) / 2);
    x.fillStyle = 'rgba(8,32,16,.72)'; this.rrect(x, pad, py, W - pad * 2, ph, 28); x.fill();
    x.fillStyle = '#ffffff'; this.rrect(x, pad + 40, py + 40, 56, 8, 4); x.fill();
    this.lines(x, q, W, pad + inner, py + 70, '#ffffff', QC_SANS, false, '600');
    // scoreboard
    const sy = H - 230, sw = W - pad * 2;
    x.fillStyle = 'rgba(10,14,12,.88)'; this.rrect(x, pad, sy, sw, 104, 18); x.fill();
    x.fillStyle = '#4cd964'; this.rrect(x, pad, sy, 190, 104, 18); x.fill(); x.fillRect(pad + 170, sy, 20, 104);
    x.fillStyle = '#0b1f10'; x.font = `800 34px ${QC_SANS}`; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(I.chapter ? I.chapter.replace(/\s/g, '') : 'Folio', pad + 95, sy + 52);
    x.fillStyle = '#fff'; x.textAlign = 'left'; x.font = `700 34px ${QC_SANS}`;
    x.fillText(this.clip(x, I.title, sw - 260 - (I.sign ? 180 : 0)), pad + 220, sy + 38);
    x.fillStyle = 'rgba(255,255,255,.65)'; x.font = `24px ${QC_SANS}`;
    if (I.by) x.fillText(this.clip(x, I.by, sw - 260 - (I.sign ? 180 : 0)), pad + 220, sy + 76);
    if (I.sign) { x.textAlign = 'right'; x.fillStyle = '#4cd964'; x.font = `600 28px ${QC_SANS}`; x.fillText(I.sign, pad + sw - 30, sy + 52); }
    if (I.mark) this.mark(x, W / 2, H - 80, 'rgba(255,255,255,.75)', 'center');
  },

  // 漫画: pop-art halftone, the quote in a speech bubble, caption boxes
  comic(c, x, I) {
    const W = 1080, pad = 110, inner = 60, lh = 1.6;
    const area = H => H - 230 - 300;
    const q = this.fit(x, I.quote, W - pad * 2 - inner * 2, this.H0(I.size) ? area(this.H0(I.size)) - 140 : 0, 54, 28, lh, QC_SANS, '700');
    const H = this.H0(I.size) || Math.max(1920, q.h + 230 + 300 + 140);
    this.canvas(c, x, W, H, '#ffd23f');
    // halftone: dots growing towards the lower right
    x.fillStyle = '#ff8a1f';
    for (let yy = 0; yy < H + 30; yy += 30) for (let xx = (yy / 30 % 2) * 15; xx < W + 30; xx += 30) {
      const r = 2 + 9 * ((xx / W) * .5 + (yy / H) * .5); x.globalAlpha = .55; x.beginPath(); x.arc(xx, yy, r, 0, Math.PI * 2); x.fill();
    }
    x.globalAlpha = 1;
    x.strokeStyle = '#111'; x.lineWidth = 10; x.strokeRect(30, 30, W - 60, H - 60);
    // caption box at the top
    x.font = `800 30px ${QC_SANS}`;
    const cap = I.chapter || 'Folio', cw = x.measureText(cap).width + 56;
    x.fillStyle = '#111'; x.fillRect(pad - 10, 110, cw, 64);
    x.fillStyle = '#ffd23f'; x.textAlign = 'left'; x.textBaseline = 'middle'; x.fillText(cap, pad + 18, 143);
    // speech bubble with a tail
    const bh = q.h + 140, by = 220 + Math.max(0, (area(H) - bh) / 2), bx = pad, bw = W - pad * 2;
    x.lineWidth = 9; x.strokeStyle = '#111'; x.fillStyle = '#fff';
    this.rrect(x, bx, by, bw, bh, 60);
    x.fill(); x.stroke();
    x.beginPath(); x.moveTo(bx + 150, by + bh - 6); x.lineTo(bx + 120, by + bh + 90); x.lineTo(bx + 260, by + bh - 6); x.closePath(); x.fill();
    x.beginPath(); x.moveTo(bx + 150, by + bh + 2); x.lineTo(bx + 120, by + bh + 90); x.lineTo(bx + 260, by + bh + 2); x.stroke();
    x.fillStyle = '#fff'; x.fillRect(bx + 158, by + bh - 12, 94, 16);
    this.lines(x, q, W, bx + inner, by + 70, '#111', QC_SANS, false, '700');
    // caption box with the book
    const fy = H - 200, fw = W - pad * 2;
    x.fillStyle = '#fff'; x.fillRect(pad, fy, fw, 110); x.lineWidth = 7; x.strokeRect(pad, fy, fw, 110);
    x.fillStyle = '#111'; x.font = `800 34px ${QC_SANS}`; x.textAlign = 'left';
    x.fillText(this.clip(x, I.title, fw - 80 - (I.sign ? 180 : 0)), pad + 34, fy + 40);
    x.fillStyle = '#555'; x.font = `600 24px ${QC_SANS}`;
    if (I.by) x.fillText(this.clip(x, I.by, fw - 80 - (I.sign ? 180 : 0)), pad + 34, fy + 80);
    if (I.sign) { x.textAlign = 'right'; x.fillStyle = '#e63946'; x.font = `italic 800 32px ${QC_SANS}`; x.fillText(I.sign, pad + fw - 30, fy + 58); }
    if (I.mark) this.mark(x, W - 70, 72, '#111', 'right');
  },

  // 红金: deep crimson, gold foil stripes in a corner, a thin gold frame, warm white text
  crimson(c, x, I) {
    const W = 1080, pad = 140, lh = 1.8, head = 270, foot = 300;
    const area = H => H - head - foot;
    const q = this.fit(x, I.quote, W - pad * 2, this.H0(I.size) ? area(this.H0(I.size)) : 0, 56, 30, lh, QC_SANS, '600');
    const H = this.H0(I.size) || Math.max(1920, q.h + head + foot);
    c.width = W; c.height = H;
    const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#6e0b10'); g.addColorStop(.55, '#9c121a'); g.addColorStop(1, '#5a080c');
    x.fillStyle = g; x.fillRect(0, 0, W, H); this.grain(x, W, H, 0.05);
    const gold = x.createLinearGradient(0, 0, W, 0); gold.addColorStop(0, '#b8892f'); gold.addColorStop(.5, '#f3d27a'); gold.addColorStop(1, '#b8892f');
    // gold foil stripes across the upper right corner
    x.save(); x.beginPath(); x.rect(0, 0, W, H); x.clip();
    x.translate(W, 0); x.rotate(Math.PI / 4);
    for (const [o, w] of [[120, 26], [168, 8], [196, 3]]) { x.fillStyle = gold; x.globalAlpha = .9; x.fillRect(-400, o, 800, w); }
    x.restore(); x.globalAlpha = 1;
    x.strokeStyle = gold; x.lineWidth = 2; x.globalAlpha = .7; x.strokeRect(56, 56, W - 112, H - 112); x.globalAlpha = 1;
    x.fillStyle = gold; x.font = `700 26px ${QC_SANS}`; x.textAlign = 'left'; x.textBaseline = 'middle';
    x.fillText(I.chapter || 'Folio', pad, 160);
    this.rrect(x, pad, 190, 70, 4, 2); x.fill();
    this.lines(x, q, W, pad, head + Math.max(0, (area(H) - q.h) / 2), '#fbefe4', QC_SANS, false, '600');
    const y = H - 220;
    x.fillStyle = gold; x.font = `700 38px ${QC_SANS}`; x.textAlign = 'left';
    x.fillText(this.clip(x, I.title, W - pad * 2 - 220), pad, y);
    x.fillStyle = 'rgba(251,239,228,.7)'; x.font = `28px ${QC_SANS}`;
    if (I.by) x.fillText(this.clip(x, I.by, W - pad * 2 - 220), pad, y + 54);
    if (I.sign) { x.textAlign = 'right'; x.fillStyle = gold; x.font = `600 30px ${QC_SANS}`; x.fillText(I.sign, W - pad, y + 54); }
    if (I.mark) this.mark(x, W / 2, H - 86, 'rgba(243,210,122,.75)', 'center');
  },

  // 红蓝: a sports poster: blue above, red below a diagonal, a white rule between; the chapter as a big outlined number
  split(c, x, I) {
    const W = 1080, pad = 130, lh = 1.7, head = 300, foot = 300;
    const area = H => H - head - foot;
    const q = this.fit(x, I.quote, W - pad * 2 - 60, this.H0(I.size) ? area(this.H0(I.size)) - 100 : 0, 54, 28, lh, QC_SANS, '700');
    const H = this.H0(I.size) || Math.max(1920, q.h + head + foot + 100);
    c.width = W; c.height = H;
    x.fillStyle = '#1d3b8f'; x.fillRect(0, 0, W, H);
    const cut = H * .62;
    x.fillStyle = '#c8102e'; x.beginPath(); x.moveTo(0, cut + 120); x.lineTo(W, cut - 120); x.lineTo(W, H); x.lineTo(0, H); x.closePath(); x.fill();
    x.strokeStyle = '#fff'; x.lineWidth = 14; x.beginPath(); x.moveTo(0, cut + 120); x.lineTo(W, cut - 120); x.stroke();
    // speed lines in the blue
    x.strokeStyle = 'rgba(255,255,255,.08)'; x.lineWidth = 3;
    for (let k = -H; k < W; k += 46) { x.beginPath(); x.moveTo(k, 0); x.lineTo(k + H * .5, H * .5); x.stroke(); }
    this.grain(x, W, H, 0.04);
    // the chapter number, big and outlined
    const num = I.chapter.replace(/\D/g, '') || '★';
    x.font = `900 300px ${QC_SANS}`; x.textAlign = 'right'; x.textBaseline = 'alphabetic';
    x.lineWidth = 5; x.strokeStyle = 'rgba(255,255,255,.35)'; x.strokeText(num, W - 70, 330);
    x.fillStyle = '#fff'; x.font = `800 28px ${QC_SANS}`; x.textAlign = 'left'; x.textBaseline = 'middle';
    x.fillText(I.chapter || 'Folio', pad, 150);
    // the quote on a white card with a hard shadow
    const ch = q.h + 100, cy = head - 40 + Math.max(0, (area(H) - ch) / 2);
    x.fillStyle = 'rgba(0,0,0,.25)'; this.rrect(x, pad + 14, cy + 14, W - pad * 2, ch, 22); x.fill();
    x.fillStyle = '#fff'; this.rrect(x, pad, cy, W - pad * 2, ch, 22); x.fill();
    x.fillStyle = '#c8102e'; this.rrect(x, pad, cy + 30, 10, ch - 60, 5); x.fill();
    this.lines(x, q, W, pad + 50, cy + 50, '#10204d', QC_SANS, false, '700');
    const y = H - 220;
    x.fillStyle = '#fff'; x.font = `800 40px ${QC_SANS}`; x.textAlign = 'left'; x.textBaseline = 'middle';
    x.fillText(this.clip(x, I.title, W - pad * 2 - 220), pad, y);
    x.fillStyle = 'rgba(255,255,255,.8)'; x.font = `600 28px ${QC_SANS}`;
    if (I.by) x.fillText(this.clip(x, I.by, W - pad * 2 - 220), pad, y + 56);
    if (I.sign) { x.textAlign = 'right'; x.fillStyle = '#fff'; x.font = `italic 800 32px ${QC_SANS}`; x.fillText(I.sign, W - pad, y + 56); }
    if (I.mark) this.mark(x, W - pad, H - 80, 'rgba(255,255,255,.8)', 'right');
  },

  // 网络: scattered nodes, each joined to its nearest neighbours by hair-thin lines, coloured from blue
  // (upper left) to red (lower right); none in the middle, where the quote sits
  network(c, x, I) {
    const W = 1080, pad = 150, lh = 1.8, head = 260, foot = 300;
    const area = H => H - head - foot;
    const q = this.fit(x, I.quote, W - pad * 2, this.H0(I.size) ? area(this.H0(I.size)) : 0, 54, 28, lh, QC_SANS, '600');
    const H = this.H0(I.size) || Math.max(1920, q.h + head + foot);
    c.width = W; c.height = H;
    const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#081233'); g.addColorStop(1, '#1c0716');
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    // the clear middle: an ellipse around the quote
    const top = head + Math.max(0, (area(H) - q.h) / 2), cx = W / 2, cy = top + q.h / 2;
    const rx = W / 2 - 40, ry = q.h / 2 + 150;
    const inHole = (px, py) => ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2 < 1;
    let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const pts = [];
    for (let k = 0, n = Math.round(W * H / 5200); k < n * 4 && pts.length < n; k++) {
      const p = [rnd() * W, rnd() * H];
      if (!inHole(p[0], p[1])) pts.push(p);
    }
    const col = (px, py) => {                                   // blue → violet → red along the diagonal
      const t = Math.min(1, Math.max(0, (px / W + py / H) / 2));
      const a = [56, 132, 255], b = [255, 46, 84], m = [150, 80, 220];
      const [p0, p1, u] = t < .5 ? [a, m, t * 2] : [m, b, (t - .5) * 2];
      return p0.map((v, i) => Math.round(v + (p1[i] - v) * u));
    };
    x.lineWidth = 1;
    for (const [i, p] of pts.entries()) {
      const near = pts.map((o, j) => [j, (o[0] - p[0]) ** 2 + (o[1] - p[1]) ** 2]).filter(([j]) => j > i).sort((a, b) => a[1] - b[1]).slice(0, 3);
      for (const [j, d] of near) {
        if (d > 190 ** 2) continue;
        const o = pts[j], [r, gg, bb] = col((p[0] + o[0]) / 2, (p[1] + o[1]) / 2);
        x.strokeStyle = `rgba(${r},${gg},${bb},${.55 - Math.sqrt(d) / 190 * .35})`;
        x.beginPath(); x.moveTo(p[0], p[1]); x.lineTo(o[0], o[1]); x.stroke();
      }
    }
    for (const p of pts) {
      const [r, gg, bb] = col(p[0], p[1]), big = rnd() < .12;
      x.fillStyle = `rgba(${r},${gg},${bb},${big ? .95 : .75})`;
      x.shadowColor = `rgb(${r},${gg},${bb})`; x.shadowBlur = big ? 14 : 0;
      x.beginPath(); x.arc(p[0], p[1], big ? 4.5 : 2.4, 0, Math.PI * 2); x.fill();
    }
    x.shadowBlur = 0;
    x.fillStyle = 'rgba(255,255,255,.75)'; x.font = `600 26px ${QC_SANS}`; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(I.chapter || 'Folio', W / 2, top - 70);
    this.lines(x, q, W, pad, top, '#ffffff', QC_SANS, true, '600');
    const y = H - 200;
    x.textAlign = 'center'; x.fillStyle = '#ffffff'; x.font = `700 36px ${QC_SANS}`;
    x.fillText(this.clip(x, I.title, W - pad * 2), W / 2, y);
    x.fillStyle = 'rgba(255,255,255,.65)'; x.font = `26px ${QC_SANS}`;
    const by = I.by;
    if (by) x.fillText(this.clip(x, by, W - pad * 2), W / 2, y + 52);
    if (I.mark) this.mark(x, W / 2, H - 70, 'rgba(255,255,255,.55)', 'center');
  },

  // 科技: a dark screen, a fine grid, corner brackets, monospaced labels
  tech(c, x, I) {
    const W = 1080, pad = 130, lh = 1.75;
    const area = H => H - 270 - 330;
    const q = this.fit(x, I.quote, W - pad * 2 - 40, this.H0(I.size) ? area(this.H0(I.size)) : 0, 52, 28, lh, QC_SANS, '500');
    const H = this.H0(I.size) || Math.max(1920, q.h + 270 + 330);
    c.width = W; c.height = H;
    const g = x.createRadialGradient(W * .7, H * .25, 50, W / 2, H / 2, H); g.addColorStop(0, '#13233d'); g.addColorStop(1, '#070c16');
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    x.strokeStyle = 'rgba(80,200,255,.07)'; x.lineWidth = 1;
    for (let k = 0; k < W; k += 54) { x.beginPath(); x.moveTo(k, 0); x.lineTo(k, H); x.stroke(); }
    for (let k = 0; k < H; k += 54) { x.beginPath(); x.moveTo(0, k); x.lineTo(W, k); x.stroke(); }
    const cyan = '#4fd1ff';
    x.strokeStyle = cyan; x.lineWidth = 4;
    for (const [cx, cy, dx, dy] of [[60, 60, 1, 1], [W - 60, 60, -1, 1], [60, H - 60, 1, -1], [W - 60, H - 60, -1, -1]]) {
      x.beginPath(); x.moveTo(cx, cy + dy * 60); x.lineTo(cx, cy); x.lineTo(cx + dx * 60, cy); x.stroke();
    }
    x.fillStyle = cyan; x.font = `500 24px ${QC_MONO}`; x.textAlign = 'left'; x.textBaseline = 'middle';
    x.fillText(`FOLIO // ${I.chapter ? 'CH.' + I.chapter.replace(/\D/g, '') : 'NOTE'}`, pad, 150);
    x.textAlign = 'right'; x.fillStyle = 'rgba(79,209,255,.6)'; x.fillText(I.date, W - pad, 150);
    x.fillStyle = 'rgba(79,209,255,.35)'; x.fillRect(pad, 180, W - pad * 2, 1.5);
    const top = 270 + Math.max(0, (area(H) - q.h) / 2);
    x.fillStyle = cyan; x.fillRect(pad, top + 10, 4, q.h - 20);
    x.shadowColor = 'rgba(79,209,255,.35)'; x.shadowBlur = 14;
    this.lines(x, q, W, pad + 40, top, '#eaf6ff', QC_SANS, false, '500');
    x.shadowBlur = 0;
    const y = H - 250;
    x.fillStyle = 'rgba(79,209,255,.35)'; x.fillRect(pad, y - 30, W - pad * 2, 1.5);
    x.textAlign = 'left'; x.fillStyle = 'rgba(79,209,255,.7)'; x.font = `500 20px ${QC_MONO}`;
    x.fillText('SOURCE', pad, y + 10); x.fillText('AUTHOR', pad, y + 66);
    x.fillStyle = '#eaf6ff'; x.font = `600 32px ${QC_SANS}`; x.fillText(this.clip(x, I.title, W - pad * 2 - 140), pad + 120, y + 10);
    x.fillStyle = 'rgba(234,246,255,.7)'; x.font = `26px ${QC_SANS}`; if (I.author) x.fillText(this.clip(x, I.author, W - pad * 2 - 140), pad + 120, y + 66);
    if (I.sign) { x.fillStyle = 'rgba(79,209,255,.7)'; x.font = `500 20px ${QC_MONO}`; x.fillText('SIGNED', pad, y + 122); x.fillStyle = cyan; x.font = `600 28px ${QC_SANS}`; x.fillText(I.sign, pad + 120, y + 122); }
    if (I.mark) this.mark(x, W - pad, y + 122, 'rgba(79,209,255,.7)', 'right');
  },

  // 竖排: vertical columns, right to left, clean sans type; the title down the left edge in the book's colour
  vertical(c, x, I) {
    const top = 150, bottom = 170, left = 250, right = 130;
    const chars = Array.from(I.quote.replace(/\n+/g, '　'));
    const lay = (fs, colH) => { const per = Math.max(1, Math.floor(colH / (fs * 1.1))); return { fs, per, cols: Math.ceil(chars.length / per), step: fs * 1.8 }; };
    let W = 1080, H = this.H0(I.size), L;
    if (H) {
      for (let fs = 54; fs >= 30; fs -= 2) { L = lay(fs, H - top - bottom); if (L.cols * L.step <= W - left - right) break; }
      const maxCols = Math.floor((W - left - right) / L.step);
      if (L.cols > maxCols) { chars.length = maxCols * L.per - 1; chars.push('…'); L = lay(L.fs, H - top - bottom); }
    } else {                                                  // long: as wide as the text needs, the text never smaller
      H = 1920; L = lay(54, H - top - bottom);
      W = Math.max(1080, Math.ceil(left + right + L.cols * L.step));
    }
    this.canvas(c, x, W, H, '#f4f2ed');
    const R = W - right - Math.max(0, (W - left - right - L.cols * L.step) / 2);   // a short quote sits in the middle
    x.fillStyle = I.cover; this.rrect(x, R - 6, top - 70, 40, 8, 4); x.fill();   // a short bar in the book's colour
    x.fillStyle = '#1d1d1f'; x.font = `500 ${L.fs}px ${QC_SANS}`; x.textAlign = 'center'; x.textBaseline = 'middle';
    chars.forEach((ch, i) => this.vchar(x, ch, R - Math.floor(i / L.per) * L.step - L.step / 2, top + (i % L.per) * L.fs * 1.1 + L.fs / 2, L.fs));
    // left: the title down the edge in the book's colour, the author and 落款 beside it, the chapter at the foot
    const lx = 140;
    x.fillStyle = I.cover; x.font = `700 40px ${QC_SANS}`;
    this.vline(x, I.title, lx, top, 40, H - top - 260);
    x.fillStyle = '#8e8a83'; x.font = `26px ${QC_SANS}`;
    this.vline(x, [I.author, I.sign].filter(Boolean).join('　'), lx - 62, top + 10, 26, H - top - 280);
    x.textAlign = 'left'; x.fillStyle = '#8e8a83'; x.font = `500 24px ${QC_SANS}`; x.fillText(I.chapter, lx - 80, H - 120); x.fillText(I.date, lx - 80, H - 86);
    if (I.mark) this.mark(x, W - 70, H - 60, '#b5b1a9', 'right');
  },
  // A vertical line of mixed text: Chinese characters one under another, Latin words turned on their side
  vline(x, text, cx, y, fs, maxH) {
    let at = y;
    for (const run of String(text).match(/[A-Za-z0-9 .'’\-]+|[^A-Za-z0-9 .'’\-]/g) || []) {
      const latin = /[A-Za-z0-9]/.test(run), len = latin ? x.measureText(run.trim()).width + fs * .3 : fs * 1.18;
      if (at - y + len > maxH) break;
      if (latin) { x.save(); x.translate(cx, at + len / 2); x.rotate(Math.PI / 2); x.fillText(run.trim(), 0, 0); x.restore(); }
      else this.vchar(x, run, cx, at + fs / 2, fs);
      at += len;
    }
  },
  // One character in a vertical line: brackets and dashes turned, commas and stops in the upper right
  vchar(x, ch, cx, cy, fs) {
    if (/[（）《》〈〉「」『』【】〔〕()\[\]—…~～\-]/.test(ch)) {
      const map = { '(': '（', ')': '）', '[': '「', ']': '」' };
      x.save(); x.translate(cx, cy); x.rotate(Math.PI / 2); x.fillText(map[ch] || ch, 0, 0); x.restore();
    } else if (/[，。、．,.]/.test(ch)) x.fillText(ch, cx + fs * .55, cy - fs * .5);
    else x.fillText(ch, cx, cy);
  },

  // 墨夜: deep ink, cream text, thin gold frame
  ink(c, x, I) {
    const W = 1080, pad = 140, lh = 1.85, head = 260, foot = 300;
    const area = H => H - head - foot;
    const q = this.fit(x, I.quote, W - pad * 2, this.H0(I.size) ? area(this.H0(I.size)) : 0, 60, 30, lh, QC_SERIF);
    const H = this.H0(I.size) || Math.max(1920, q.h + head + foot);
    c.width = W; c.height = H;
    const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#1b1a1f'); g.addColorStop(1, '#2a2530');
    x.fillStyle = g; x.fillRect(0, 0, W, H); this.grain(x, W, H, 0.06, '#fff');
    x.strokeStyle = 'rgba(195,164,106,.55)'; x.lineWidth = 1.5; x.strokeRect(60, 60, W - 120, H - 120);
    x.fillStyle = 'rgba(195,164,106,.22)'; x.font = `220px Georgia, ${QC_SERIF}`; x.textAlign = 'left'; x.textBaseline = 'alphabetic';
    x.fillText('“', 96, 290);
    this.lines(x, q, W, pad, head + Math.max(0, (area(H) - q.h) / 2), '#ece4d4', QC_SERIF, false);
    const y = H - 220;
    x.fillStyle = 'rgba(195,164,106,.7)'; x.fillRect(pad, y - 40, 56, 2);
    x.textAlign = 'left'; x.textBaseline = 'middle'; x.fillStyle = '#c3a46a'; x.font = `600 36px ${QC_SERIF}`;
    x.fillText(this.clip(x, `《${I.title}》`, W - pad * 2 - 220), pad, y);
    x.fillStyle = '#8f877c'; x.font = `27px ${QC_SERIF}`;
    const by = [I.author, I.chapter, I.date].filter(Boolean).join(' · ');
    if (by) x.fillText(this.clip(x, by, W - pad * 2 - 220), pad, y + 54);
    if (I.sign) { x.textAlign = 'right'; x.fillStyle = '#c3a46a'; x.font = `500 30px ${QC_SANS}`; x.fillText(I.sign, W - pad, y + 54); }
    if (I.mark) this.mark(x, W - 96, 108, 'rgba(195,164,106,.6)', 'right');
  },

  // 书页: a page of the book, the quote marked in its highlight colour
  page(c, x, I) {
    const W = 1080, pad = 130, lh = 2.0, head = 250, foot = 260;
    const band = { yellow: 'rgba(250,206,40,.38)', green: 'rgba(110,190,110,.32)', blue: 'rgba(110,160,230,.30)', pink: 'rgba(235,120,160,.30)' }[I.color] || 'rgba(250,206,40,.38)';
    const area = H => H - head - foot;
    const q = this.fit(x, I.quote, W - pad * 2, this.H0(I.size) ? area(this.H0(I.size)) : 0, 52, 28, lh, QC_SERIF);
    const H = this.H0(I.size) || Math.max(1920, q.h + head + foot);
    this.canvas(c, x, W, H, '#fbf8f2'); this.grain(x, W, H, 0.02);
    // the inner margin's shadow, as on a real page
    const sh = x.createLinearGradient(0, 0, 80, 0); sh.addColorStop(0, 'rgba(0,0,0,.09)'); sh.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = sh; x.fillRect(0, 0, 80, H);
    // running head
    x.fillStyle = '#a2988a'; x.font = `26px ${QC_SERIF}`; x.textBaseline = 'middle';
    x.textAlign = 'left'; x.fillText(this.clip(x, I.title, 560), pad, 140);
    x.textAlign = 'right'; x.fillText([I.chapter, I.date].filter(Boolean).join(' · '), W - pad, 140);
    x.fillStyle = '#e2d9c9'; x.fillRect(pad, 176, W - pad * 2, 1.5);
    // the quote with its highlight behind each line
    const top = head + Math.max(0, (area(H) - q.h) / 2);
    x.font = `${q.fs}px ${QC_SERIF}`; x.textAlign = 'left'; x.textBaseline = 'middle';
    q.lines.forEach((l, i) => {
      const y = top + i * q.fs * lh + q.fs * lh / 2, w = x.measureText(l).width;
      if (l) { x.fillStyle = band; x.fillRect(pad - 6, y - q.fs * .6, w + 12, q.fs * 1.2); }
      x.fillStyle = '#2b2622'; x.fillText(l, pad, y);
    });
    // foot
    x.fillStyle = '#e2d9c9'; x.fillRect(pad, H - 190, W - pad * 2, 1.5);
    x.fillStyle = '#7d7265'; x.font = `28px ${QC_SERIF}`; x.textAlign = 'left';
    x.fillText(this.clip(x, I.author ? `${I.author}《${I.title}》` : `《${I.title}》`, 620), pad, H - 140);
    if (I.sign) { x.textAlign = 'right'; x.font = `500 28px ${QC_SANS}`; x.fillText(`${I.sign} 划线`, W - pad, H - 140); }
    if (I.mark) this.mark(x, W / 2, H - 72, '#b9ae9e', 'center');
  },

  // 封面: the book's cover colour across the top with its title, the quote on paper below
  jacket(c, x, I) {
    const W = 1080, pad = 130, lh = 1.85, head = I.size === 'square' ? 330 : 420, foot = 220;
    const area = H => H - head - 110 - foot;
    const q = this.fit(x, I.quote, W - pad * 2, this.H0(I.size) ? area(this.H0(I.size)) : 0, 58, 28, lh, QC_SERIF);
    const H = this.H0(I.size) || Math.max(1920, head + 110 + q.h + foot);
    this.canvas(c, x, W, H, '#f6f1e7'); this.grain(x, W, H, 0.025);
    x.fillStyle = I.cover; x.fillRect(0, 0, W, head);
    const g = x.createLinearGradient(0, 0, 0, head); g.addColorStop(0, 'rgba(255,255,255,.07)'); g.addColorStop(1, 'rgba(0,0,0,.2)');
    x.fillStyle = g; x.fillRect(0, 0, W, head);
    x.fillStyle = 'rgba(0,0,0,.13)'; x.fillRect(64, 0, 4, head);               // a spine line, like the shelf's jackets
    this.grain(x, W, head, 0.05, '#fff');
    x.fillStyle = '#fff'; x.textAlign = 'left'; x.textBaseline = 'alphabetic';
    let tf = 64; x.font = `600 ${tf}px ${QC_SERIF}`;
    while (tf > 40 && x.measureText(I.title).width > W - pad * 2) { tf -= 4; x.font = `600 ${tf}px ${QC_SERIF}`; }
    x.fillText(this.clip(x, I.title, W - pad * 2), pad, head - 150);
    x.fillStyle = 'rgba(255,255,255,.55)'; x.fillRect(pad, head - 118, 60, 2);
    x.fillStyle = 'rgba(255,255,255,.85)'; x.font = `28px ${QC_SERIF}`;
    x.fillText(this.clip(x, [I.author, I.chapter, I.date].filter(Boolean).join(' · '), W - pad * 2), pad, head - 66);
    this.lines(x, q, W, pad, head + 110 + Math.max(0, (area(H) - q.h) / 2), '#2b2622', QC_SERIF, false);
    x.textAlign = 'right'; x.textBaseline = 'middle'; x.fillStyle = '#8a8178';
    if (I.sign) { x.font = `500 30px ${QC_SANS}`; x.fillText(`— ${I.sign}`, W - pad, H - 130); }
    if (I.mark) this.mark(x, pad, H - 72, '#b0a594', 'left');
  },

  // ---------- helpers ----------
  rrect(x, X, Y, w, h, r) { r = Math.min(r, w / 2, h / 2); x.beginPath(); x.moveTo(X + r, Y); x.arcTo(X + w, Y, X + w, Y + h, r); x.arcTo(X + w, Y + h, X, Y + h, r); x.arcTo(X, Y + h, X, Y, r); x.arcTo(X, Y, X + w, Y, r); x.closePath(); },
  canvas(c, x, W, H, bg) { c.width = W; c.height = H; x.fillStyle = bg; x.fillRect(0, 0, W, H); },
  // a fine paper grain (a fixed pattern, so the preview does not shimmer)
  grain(x, W, H, a, col = '#000') {
    let s = 7;
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    x.fillStyle = col;
    for (let i = 0, n = W * H / 260; i < n; i++) { x.globalAlpha = a * rnd(); x.fillRect(rnd() * W, rnd() * H, 1.6, 1.6); }
    x.globalAlpha = 1;
  },
  // the biggest size (fsMax → fsMin) at which the quote fits in maxH; cut with … if even fsMin does not
  fit(x, text, width, maxH, fsMax, fsMin, lh, font, weight = '') {
    const at = fs => { x.font = `${weight} ${fs}px ${font}`.trim(); const lines = this.wrap(x, text, width); return { fs, lh, lines, h: lines.length * fs * lh }; };
    let q = at(fsMax);
    if (!maxH) return q;
    for (let fs = fsMax - 2; fs >= fsMin && q.h > maxH; fs -= 2) q = at(fs);
    if (q.h > maxH) {
      const keep = Math.max(1, Math.floor(maxH / (q.fs * lh)));
      q.lines = q.lines.slice(0, keep);
      q.lines[keep - 1] = q.lines[keep - 1].replace(/.?$/u, '…');
      q.h = keep * q.fs * lh;
    }
    return q;
  },
  // the quote's lines from `top`; `centre`: the block is centred (left-aligned inside)
  lines(x, q, W, pad, top, color, font, centre, weight = '') {
    x.font = `${weight} ${q.fs}px ${font}`.trim(); x.fillStyle = color; x.textAlign = 'left'; x.textBaseline = 'middle';
    const widest = Math.max(...q.lines.map(l => x.measureText(l).width));
    const left = centre ? Math.max(pad, (W - widest) / 2) : pad;
    q.lines.forEach((l, i) => x.fillText(l, left, top + i * q.fs * q.lh + q.fs * q.lh / 2));
  },
  mark(x, px, py, color, align) {
    x.save(); x.fillStyle = color; x.font = `italic 500 24px "Folio Latin", ${QC_SANS}`; x.textAlign = align; x.textBaseline = 'middle';   // the book text's own font, only italic
    x.fillText('Folio', px, py); x.restore();
  },
  wrap(x, text, width) {
    const out = [];
    for (const para of text.split('\n')) {
      const parts = para.match(/[A-Za-z0-9'’\-]+\s*|\s+|./gu) || [''];
      let line = '';
      for (const p of parts) {
        if (x.measureText(line + p).width <= width || !line) line += p;
        else { out.push(line.trimEnd()); line = p.trimStart(); }
        while (x.measureText(line).width > width && line.length > 1) {        // one very long word
          let k = line.length - 1; while (k > 1 && x.measureText(line.slice(0, k)).width > width) k--;
          out.push(line.slice(0, k)); line = line.slice(k);
        }
      }
      out.push(line.trimEnd());
    }
    // no line starts with closing punctuation: move it back to the line before
    for (let i = 1; i < out.length; i++) while (/^[，。！？；：、”’」』）》,.!?;:)]/.test(out[i]) && out[i]) { out[i - 1] += out[i][0]; out[i] = out[i].slice(1); }
    // no last line of one or two characters: take one more from the line before
    const last = out.length - 1;
    if (last > 0 && Array.from(out[last]).length <= 2 && Array.from(out[last - 1]).length > 4) { const p = Array.from(out[last - 1]); out[last] = p.pop() + out[last]; out[last - 1] = p.join(''); }
    return out.filter((l, i) => l || i < out.length - 1);
  },
  clip(x, s, width) {
    if (x.measureText(s).width <= width) return s;
    while (s.length > 1 && x.measureText(s + '…').width > width) s = s.slice(0, -1);
    return s + '…';
  },
};
