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
  FIELDS: { cp: 'CP', ch: '角色', tag: '标签', author: '作者' },
  valuesOf(m, field) { return field === 'author' ? (m.authors || []) : bookValues(m, field); },
  norm: v => String(v || '').trim().toLowerCase(),
  async rules() { const r = await DB.getPref('autoRules'); return Array.isArray(r) ? r.filter(x => x && x.id && x.value) : []; },
  // Use the rules this book matches and has not had yet (called by importBooks before the book is saved)
  async apply(m) {
    const rules = await this.rules();
    if (!rules.length) return m;
    const done = new Set(m.autoApplied || []);
    if (!Library._tree.length) await Library.loadTree();
    for (const r of rules) {
      if (done.has(r.id) || !this.valuesOf(m, r.field).some(v => this.norm(v) === this.norm(r.value))) continue;
      if (r.folder && !m.folderId && Library.folder(r.folder)) { m.folderId = r.folder; m.folder = Library.folder(r.folder).name; }
      if (r.tags?.length) m.userTags = [...new Set([...(m.userTags || []), ...r.tags])];
      done.add(r.id);
    }
    if (done.size) m.autoApplied = [...done];
    return m;
  },
  describe(r) {
    const f = r.folder && Library.folder(r.folder) ? `放进「${Library.path(r.folder).map(x => x.name).join(' › ')}」` : '';
    const t = r.tags?.length ? `加标签 ${r.tags.map(x => `「${x}」`).join('')}` : '';
    return `${this.FIELDS[r.field] || r.field}是「${r.value}」 → ${[f, t].filter(Boolean).join('，') || '（还没有设定）'}`;
  },
  async open() {
    await Library.loadTree();
    const rules = await this.rules();
    const s = quickSheet(`
      <div class="pk-title">自动归档<small>新书入架（包括自动追更）时，按规则放进文件夹、加标签</small></div>
      <div class="ar-list">${rules.map(r => `<div class="ar-rule"><span>${esc(this.describe(r))}</span><button data-del="${esc(r.id)}">删除</button></div>`).join('') || '<p class="fp-none">还没有规则。</p>'}</div>
      <div class="pk-list">
        <button class="pk-row strong" data-a="add"><span>新建规则</span></button>
        ${rules.length ? '<button class="pk-row" data-a="all"><span>套用到书架上已有的书</span></button>' : ''}
      </div>
      <p class="af-note">每条规则对一本书只用一次：之后你手动移动这本书或去掉标签，不会被改回来。书已经在别的文件夹里时，只加标签，不移动。</p>`, 'ar-sheet');
    s.card.onclick = async e => {
      const del = e.target.closest('[data-del]');
      if (del) { await DB.setPref('autoRules', rules.filter(r => r.id !== del.dataset.del)); s.close(); this.open(); return; }
      if (e.target.closest('[data-a=add]')) { s.close(); this.edit(); return; }
      if (e.target.closest('[data-a=all]')) {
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
  // A new rule: which value, then the folder and / or tags
  async edit() {
    const metas = (await DB.allMeta()).filter(m => !m.trashedAt);
    const opts = field => [...new Set(metas.flatMap(m => this.valuesOf(m, field)))].sort((a, b) => a.localeCompare(b, 'zh'));
    const folders = Library.treeRows ? Library.treeRows() : [];
    const s = quickSheet(`
      <div class="pk-title">新建规则</div>
      <div class="ar-form">
        <label>当书的 <select class="ar-field">${Object.entries(this.FIELDS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select> 是</label>
        <input class="ar-value" list="ar-values" placeholder="例如 一个 CP 名">
        <datalist id="ar-values"></datalist>
        <label>放进文件夹 <select class="ar-folder"><option value="">（不移动）</option>${folders.map(({ f, depth }) => `<option value="${esc(f.id)}">${esc('　'.repeat(depth) + f.name)}</option>`).join('')}</select></label>
        <label>加标签 <input class="ar-tags" placeholder="用逗号或空格分开，可以不填"></label>
      </div>
      <div class="pk-list"><button class="pk-row strong" data-a="save"><span>保存规则</span></button></div>`, 'ar-sheet');
    const field = s.card.querySelector('.ar-field'), list = s.card.querySelector('#ar-values');
    const fill = () => { list.innerHTML = opts(field.value).slice(0, 300).map(v => `<option value="${esc(v)}">`).join(''); };
    field.onchange = fill; fill();
    s.card.querySelector('[data-a=save]').onclick = async () => {
      const value = s.card.querySelector('.ar-value').value.trim(), folder = s.card.querySelector('.ar-folder').value;
      const tags = s.card.querySelector('.ar-tags').value.split(/[，,、\s]+/).map(x => x.trim()).filter(Boolean);
      if (!value) { toast('先写上要匹配的名字'); return; }
      if (!folder && !tags.length) { toast('选一个文件夹或写一个标签'); return; }
      const rules = await this.rules();
      rules.push({ id: 'r' + Date.now().toString(36), field: field.value, value, folder, tags });
      await DB.setPref('autoRules', rules);
      s.close(); toast('规则已保存，新书入架时会自动整理'); this.open();
    };
  },
};
