// auto.js — 自动追更 (settings for the repository's update check) and 自动归档 (rules that put new
// books into folders and give them tags).
//
// 自动追更: the check itself runs in the private data repository (push-workflow/fetch.mjs, on the
// workflow's two-hourly schedule): serials on the shelf (inbox/library.json) whose site shows more
// chapters are collected, merged chapter by chapter like any update (progress, highlights, notes and
// ratings untouched), and one notification says how many moved on. Here: on / off, how often
// (3 / 6 / 12 / 24 hours; default on, every 6), 立即检查, and what the last check found. The settings
// are fetch/auto.json in the repository; the result fetch/auto-state.json.
//
// 自动归档: rules kept in prefs 'autoRules' ([{ id, field: 'cp' | 'ch' | 'tag' | 'author', value,
// folder: folder id or '', tags: [...] }], synced and backed up like other prefs). When a book comes
// onto the shelf — new, or updated (自动追更 too) — every rule it matches and has not had yet puts it
// in the rule's folder (only if it is in none) and adds the rule's tags. A rule is used once per book
// (m.autoApplied), so moving the book or removing a tag by hand is never undone.

const AutoFollow = {
  async open() {
    if (!Sync.on || !Sync.repoMode) { toast('自动追更需要先开启设备同步（私有仓库）'); return; }
    let cfg = { on: true, every: 6 }, state = {};
    try { cfg = { ...cfg, ...JSON.parse(await Repo.file('fetch/auto.json') || '{}') }; } catch {}
    try { state = JSON.parse(await Repo.file('fetch/auto-state.json') || '{}'); } catch {}
    let job = null;
    try { job = JSON.parse(await Repo.file('fetch/comments-all.json') || 'null'); } catch {}
    const when = t => t ? new Date(t).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    const last = state.round
      ? `正在检查：已查 ${state.round.done?.length || 0} 篇，网站忙时分几次查完（先收你点书签送来的书）`
      : state.last
      ? `上次检查 ${when(state.last)} · ${state.checked || 0} 篇连载 · ${state.found?.length ? `${state.found.length} 篇有新章节` : '没有更新'}${state.missed?.length ? ` · ${state.missed.length} 篇这次没连上` : ''}`
      : '还没有检查过';
    const s = quickSheet(`
      <div class="pk-title">自动追更<small>书架上连载中的作品有新章节，自动收进来</small></div>
      <div class="af-row"><span>自动追更</span><button class="af-switch${cfg.on ? ' on' : ''}" aria-label="开关"><i></i></button></div>
      <div class="af-label">多久检查一次</div>
      <div class="af-every">${[3, 6, 12, 24].map(h => `<button data-h="${h}" class="${cfg.every === h ? 'on' : ''}">${h} 小时</button>`).join('')}</div>
      <div class="af-last">${esc(last)}${state.found?.length ? `<small>${state.found.slice(0, 5).map(f => esc(bookName(f.t || '')) + ` +${f.n - f.c} 章`).join('、')}</small>` : ''}</div>
      <div class="pk-list"><button class="pk-row strong" data-a="now"><span>立即检查</span></button>
        <button class="pk-row" data-a="cm"><span>补收评论<small>${esc(job && !job.finished ? `进行中：已收 ${job.done?.length || 0} 本，网站忙时慢慢收` : job?.finished ? `上次 ${when(job.finished)} 收完 ${job.done?.length || 0} 本${job.missed?.length ? `，${job.missed.length} 本读不到` : ''}` : '把书架上每本书的评论收一遍（完结的也收），后台慢慢做')}</small></span></button></div>
      <p class="af-note">由私有仓库的后台收书（folio-fetch.yml）检查，它每两小时运行一次，所以实际时间可能晚一点。有新章节会按章合并，阅读进度、批注和评分都不动，收好后发一条通知。</p>`, 'af-sheet');
    const save = async () => {
      const text = JSON.stringify({ on: cfg.on, every: cfg.every });
      try { await Repo.commit('fetch: auto settings', { put: new Map([['fetch/auto.json', { s: await Repo.gitSha(new TextEncoder().encode(text)), text }]]) }); toast('已保存'); }
      catch (e) { toast('没能保存：' + e.message); }
    };
    s.card.onclick = async e => {
      if (e.target.closest('.af-switch')) { cfg.on = !cfg.on; e.target.closest('.af-switch').classList.toggle('on', cfg.on); return save(); }
      const h = e.target.closest('[data-h]');
      if (h) { cfg.every = +h.dataset.h; s.card.querySelectorAll('[data-h]').forEach(x => x.classList.toggle('on', x === h)); return save(); }
      if (e.target.closest('[data-a=now]')) {
        try {
          await Repo.api('/dispatches', { method: 'POST', body: JSON.stringify({ event_type: 'folio-fetch', client_payload: { check: true, at: Date.now() } }) });
          s.close(); toast('已开始检查，有更新会收进来并通知你');
        } catch (e2) { toast('没能开始检查：' + e2.message); }
      }
      if (e.target.closest('[data-a=cm]')) {
        if (job && !job.finished) { toast('补收评论已经在进行了'); return; }
        try {
          const text = JSON.stringify({ asked: Date.now() });
          await Repo.commit('fetch: comments of the shelf', { put: new Map([['fetch/comments-all.json', { s: await Repo.gitSha(new TextEncoder().encode(text)), text }]]) });
          await Repo.api('/dispatches', { method: 'POST', body: JSON.stringify({ event_type: 'folio-fetch', client_payload: { at: Date.now() } }) });
          s.close(); toast('已开始补收评论，后台会慢慢收完；打开 Folio 时自动放进各本书');
        } catch (e2) { toast('没能开始：' + e2.message); }
      }
    };
  },
};

const AutoRules = {
  FIELDS: { any: '', cp: 'CP', ch: '角色', tag: '标签', author: '作者' },
  HINT: { cp: 'CP 名', ch: '角色名', tag: '标签名', author: '作者名' },
  valuesOf(m, field) { return field === 'author' ? (m.authors || []) : bookValues(m, field); },
  norm: v => String(v || '').trim().toLowerCase(),
  // A rule has one or more conditions, all of which a book must meet (like the shelf's 筛选);
  // rules from v1.5–v1.5.5 had a single { field, value }
  conds: r => (Array.isArray(r.conds) && r.conds.length ? r.conds : r.value ? [{ field: r.field, value: r.value }] : []).filter(c => c && c.value),
  async rules() { const r = await DB.getPref('autoRules'); return Array.isArray(r) ? r.filter(x => x && x.id && this.conds(x).length) : []; },
  // A condition: the book's CP, characters, tags or authors contain the words (either way round, case
  // ignored); a character also counts when the book's text names them
  // One condition can name a few alternatives (Peter，彼得，蜘蛛侠): any one of them is enough
  alts: v => String(v || '').split(/[，,、;；]+/).map(x => x.trim().toLowerCase()).filter(Boolean),
  // A keyword you write (any): found in the title, author, CP, characters, any tag or the text.
  // Nothing is guessed or suggested: only the words you wrote count.
  everything(m) {
    const tags = Object.values(m.tags || {}).flat();
    return [m.title, ...(m.authors || []), ...tags, ...(m.userTags || []), m.cp].filter(Boolean).map(x => this.norm(x));
  },
  async meets(m, c, text) {
    const alts = this.alts(c.value);
    const field = c.field || 'any';
    const own = field === 'any' ? this.everything(m) : (field === 'ch' ? [...this.valuesOf(m, 'ch'), ...this.valuesOf(m, 'cp')] : this.valuesOf(m, field)).map(x => this.norm(x));
    if (alts.some(v => own.some(x => x.includes(v)))) return true;
    if (field !== 'ch' && field !== 'any') return false;
    const t = await text();
    return !!t && alts.some(v => t.includes(v));
  },
  // Use the rules this book matches and has not had yet (called by importBooks before the book is
  // saved, with its chapters; for books on the shelf their text is read when a rule needs it)
  async apply(m, chapters) {
    const rules = await this.rules();
    if (!rules.length) return m;
    const done = new Set(m.autoApplied || []);
    if (!Library._tree.length) await Library.loadTree();
    let plain;
    const text = async () => {
      if (plain !== undefined) return plain;
      const ch = chapters || (await DB.getContent(m.id).catch(() => null))?.chapters || [];
      return (plain = this.norm(ch.map(x => (x.html || '').replace(/<[^>]+>/g, ' ')).join('\n')));
    };
    for (const r of rules) {
      if (done.has(r.id)) continue;
      const ok = await this.test(r, c => this.meets(m, c, text));
      if (!ok) continue;
      if (r.folder && !m.folderId && Library.folder(r.folder)) { m.folderId = r.folder; m.folder = Library.folder(r.folder).name; }
      if (r.tags?.length) m.userTags = [...new Set([...(m.userTags || []), ...r.tags])];
      done.add(r.id);
    }
    if (done.size) m.autoApplied = [...done];
    return m;
  },
  // Each condition after the first is joined to the one before by 且 or 或 (its own choice). 或 binds
  // the conditions next to each other, 且 separates them: Peter 或 彼得 且 Tony 或 斯塔克 means
  // (Peter or 彼得) and (Tony or 斯塔克). A rule from v1.5.6 (mode: any) is 或 throughout.
  join: (r, c, i) => i === 0 ? null : c.join || (r.mode === 'any' ? 'or' : 'and'),
  groups(r) {
    const gs = [];
    this.conds(r).forEach((c, i) => { if (this.join(r, c, i) === 'or') gs[gs.length - 1].push(c); else gs.push([c]); });
    return gs;
  },
  // A condition with 无 (`not`, v1.5.15) is met when the book does NOT have the word: 有 a 且 有 b 且 无 c
  async test(r, hit) {
    for (const g of this.groups(r)) {
      let any = false;
      for (const c of g) if (!!(await hit(c)) !== !!c.not) { any = true; break; }
      if (!any) return false;
    }
    return true;
  },
  say(c) { return `${this.FIELDS[c.field || 'any'] || ''}${c.not ? '无' : '有'}「${String(c.value).split(/[，,、;；]+/).map(x => x.trim()).filter(Boolean).join(' / ')}」`; },
  logic(r) {
    const gs = this.groups(r);
    return gs.map(g => g.length > 1 && gs.length > 1 ? `（${g.map(c => this.say(c)).join(' 或 ')}）` : g.map(c => this.say(c)).join(' 或 ')).join(' 且 ');
  },
  describe(r) {
    const f = r.folder && Library.folder(r.folder) ? `放进「${Library.path(r.folder).map(x => x.name).join(' › ')}」` : '';
    const t = r.tags?.length ? `加标签 ${r.tags.map(x => `「${x}」`).join('')}` : '';
    return `${this.logic(r)} → ${[f, t].filter(Boolean).join('，') || '（还没有设定）'}`;
  },
  async open() {
    await Library.loadTree();
    const rules = await this.rules();
    const s = quickSheet(`
      <div class="pk-title">自动归档<small>新书入架（包括自动追更）时，按规则放进文件夹、加标签</small></div>
      <div class="ar-scroll sheet-scroll"><div class="ar-list">${rules.map(r => `<div class="ar-rule"><span>${esc(this.describe(r))}</span><span class="ar-btns"><button data-edit="${esc(r.id)}">修改</button><button data-del="${esc(r.id)}">删除</button></span></div>`).join('') || '<p class="fp-none">还没有规则。</p>'}</div>
        <p class="af-note">一格里可以写几个词（用逗号隔开），有其中一个就算。每个条件前面的「且 / 或」可以单独点换：「且」是这一条也要满足，「或」是和上一条有一个就行；点「有」换成「无」，就是书里不能有这个词。每条规则对一本书只用一次：之后你手动移动这本书或去掉标签，不会被改回来。书已经在别的文件夹里时，只加标签，不移动。</p></div>
      <div class="pk-list ar-save">
        <button class="pk-row strong" data-a="add"><span>新建规则</span></button>
        ${rules.length ? '<button class="pk-row" data-a="all"><span>套用到书架上已有的书</span></button>' : ''}
      </div>`, 'ar-sheet ar-edit');
    this.grow(s);
    s.card.onclick = async e => {
      const del = e.target.closest('[data-del]');
      if (del) {
        if (!del.classList.contains('sure')) { del.classList.add('sure'); del.textContent = '确定删除'; return; }
        await DB.setPref('autoRules', rules.filter(r => r.id !== del.dataset.del)); s.close(); this.open(); return;
      }
      const ed = e.target.closest('[data-edit]');
      if (ed) { s.close(); this.edit(rules.find(r => r.id === ed.dataset.edit)); return; }
      if (e.target.closest('[data-a=add]')) { s.close(); this.edit(); return; }
      if (e.target.closest('[data-a=all]')) {
        const btn = e.target.closest('[data-a=all]');
        btn.disabled = true; btn.querySelector('span').textContent = '正在整理…';
        let n = 0;
        for (const m of await DB.allMeta()) {
          if (m.trashedAt) continue;
          const before = JSON.stringify([m.folderId, m.userTags, m.autoApplied]);
          await this.apply(m);
          if (JSON.stringify([m.folderId, m.userTags, m.autoApplied]) !== before) { await DB.putMeta(m); n++; }
        }
        s.close(); toast(n ? `已整理 ${n} 本书` : '没有需要整理的书'); Library.render();
      }
    };
  },
  // A rule: one or more conditions (all must be met), then the folder and / or tags
  // Two heights (Sheet.detents), like the comments: pull the grip / title up for full screen and down
  // for half; full screen has ‹ 返回 at the top left (the form goes back to the list, unsaved)
  grow(s, back) {
    const grip = s.card.querySelector('.sheet-grip');
    const title = s.card.querySelector('.pk-title')?.firstChild?.textContent?.trim() || '';
    grip.insertAdjacentHTML('afterend', `<div class="cm-bar ar-bar"><button class="cm-back" aria-label="返回">‹ 返回</button><b>${esc(title)}</b><span></span></div>`);
    s.card.querySelector('.ar-bar .cm-back').onclick = async () => { await s.close(); if (back) back(); };
    Sheet.detents(s, { fullClass: 'ar-full' });
  },
  async edit(old) {
    const metas = (await DB.allMeta()).filter(m => !m.trashedAt);
    const folderOpts = sel => `<option value="">（不移动）</option>${(Library.treeRows ? Library.treeRows() : []).map(({ f, depth }) => `<option value="${esc(f.id)}"${f.id === sel ? ' selected' : ''}>${esc('　'.repeat(depth) + f.name)}</option>`).join('')}<option value="+new">＋ 新建文件夹…</option>${sel ? `<option value="+sub">＋ 在「${esc(Library.folder(sel)?.name || '')}」里新建…</option>` : ''}`;
    // The form scrolls inside the sheet (however many conditions), with 保存 always in sight below it
    const s = quickSheet(`
      <div class="pk-title">${old ? '修改规则' : '新建规则'}<small>点「且 / 或」「有 / 无」切换；逗号隔开也算「或」</small></div>
      <div class="ar-form sheet-scroll">
        <div class="ar-conds"></div>
        <button class="ar-more">＋ 再加一个条件</button>
        <div class="ar-logic"></div>
        <label>放进文件夹 <select class="ar-folder">${folderOpts(old?.folder || '')}</select></label>
        <label>加标签 <input class="ar-tags" placeholder="逗号分开，可不填" value="${esc((old?.tags || []).join('，'))}"></label>
      </div>
      <div class="pk-list ar-save"><button class="pk-row strong" data-a="save"><span>保存规则</span></button></div>`, 'ar-sheet ar-edit');
    const box = s.card.querySelector('.ar-conds'), logicEl = s.card.querySelector('.ar-logic');
    this.grow(s, () => this.open());
    const read = () => [...box.querySelectorAll('.ar-cond')].map((r, i) => ({ field: r.querySelector('.ar-value').dataset.field || 'any', value: r.querySelector('.ar-value').value.trim(), ...(i ? { join: r.querySelector('.ar-join').dataset.j } : {}), ...(r.querySelector('.ar-not').dataset.n === '1' ? { not: true } : {}) }));
    // What the rule means, in words, and how many books on the shelf it matches now
    let timer, seq = 0;
    const preview = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const conds = read().filter(c => c.value), my = ++seq;
        if (!conds.length) { logicEl.textContent = ''; return; }
        const r = { conds };
        logicEl.innerHTML = `<b>意思是：</b>${esc(this.logic(r))}<br><small>正在数书架上符合的书…</small>`;
        let n = 0;
        for (const m of metas) {
          let plain;
          const text = async () => plain ??= this.norm(((await DB.getContent(m.id).catch(() => null))?.chapters || []).map(x => (x.html || '').replace(/<[^>]+>/g, ' ')).join('\n'));
          if (await this.test(r, c => this.meets(m, c, text))) n++;
          if (my !== seq) return;
        }
        if (my === seq) logicEl.querySelector('small').textContent = `书架上现在有 ${n} 本符合`;
      }, 350);
    };
    let k = 0;
    const addCond = (c = { field: 'any', value: '' }) => {
      const id = 'ar-v' + k++, row = document.createElement('div'), first = !box.children.length;
      const j = c.join || (old?.mode === 'any' ? 'or' : 'and');
      row.className = 'ar-cond';
      // Only your own words: no list of names to pick from, nothing filled in for you
      row.innerHTML = `${first ? '<span class="ar-when">书里</span>' : `<button class="ar-when ar-join" data-j="${j}">${j === 'or' ? '或' : '且'}</button>`}<button class="ar-not${c.not ? ' on' : ''}" data-n="${c.not ? 1 : 0}" aria-label="有或无">${c.not ? '无' : '有'}</button><input class="ar-value" data-field="${esc(c.field || 'any')}" placeholder="${c.field && c.field !== 'any' ? this.HINT[c.field] : '你要找的词'}" value="${esc(c.value)}" autocomplete="off" autocapitalize="off"><button class="ar-x" aria-label="去掉这个条件">×</button>`;
      box.appendChild(row);
      const inp = row.querySelector('.ar-value');
      inp.oninput = preview;
      row.querySelector('.ar-x').onclick = () => {
        if (box.children.length < 2) { inp.value = ''; preview(); return; }
        row.remove();
        const head = box.querySelector('.ar-cond .ar-when');
        if (head?.classList.contains('ar-join')) head.outerHTML = '<span class="ar-when">书里</span>';
        preview();
      };
      return row;
    };
    // Each 且 / 或 is its own: tap one to switch just that one
    box.addEventListener('click', e => {
      const n = e.target.closest('.ar-not');
      if (n) {                                          // 有 ⇄ 无: this condition's word must (not) be in the book
        n.dataset.n = n.dataset.n === '1' ? '0' : '1';
        n.textContent = n.dataset.n === '1' ? '无' : '有';
        n.classList.toggle('on', n.dataset.n === '1');
        preview();
        return;
      }
      const b = e.target.closest('.ar-join');
      if (!b) return;
      b.dataset.j = b.dataset.j === 'or' ? 'and' : 'or';
      b.textContent = b.dataset.j === 'or' ? '或' : '且';
      preview();
    });
    (old ? this.conds(old).map((c, i) => ({ ...c, join: this.join(old, c, i) || undefined })) : [undefined]).forEach(c => addCond(c));
    s.card.querySelector('.ar-more').onclick = () => { addCond().querySelector('.ar-value').focus(); preview(); };
    preview();
    // A folder can be made right here
    const fsel = s.card.querySelector('.ar-folder');
    let last = fsel.value;
    fsel.onchange = async () => {
      if (fsel.value !== '+new' && fsel.value !== '+sub') { last = fsel.value; fsel.innerHTML = folderOpts(last); return; }
      const id = await Library.createFolder(fsel.value === '+sub' ? last : null);
      if (id) last = id;
      fsel.innerHTML = folderOpts(last);
    };
    s.card.querySelector('[data-a=save]').onclick = async () => {
      const conds = read().filter(c => c.value);
      if (conds[0]) delete conds[0].join;
      const folder = last;
      const tags = s.card.querySelector('.ar-tags').value.split(/[，,、\s]+/).map(x => x.trim()).filter(Boolean);
      if (!conds.length) { toast('先写上要匹配的名字'); return; }
      if (!folder && !tags.length) { toast('选一个文件夹或写一个标签'); return; }
      const rules = await this.rules(), rule = { id: old?.id || 'r' + Date.now().toString(36), conds, folder, tags };
      const i = rules.findIndex(r => r.id === rule.id);
      // A changed rule counts as new: books it now matches get it (books that had it keep what they got)
      if (old) rule.id = 'r' + Date.now().toString(36);
      if (i >= 0) rules[i] = rule; else rules.push(rule);
      await DB.setPref('autoRules', rules);
      s.close(); toast('规则已保存，新书入架时会自动整理'); this.open();
    };
  },
};
