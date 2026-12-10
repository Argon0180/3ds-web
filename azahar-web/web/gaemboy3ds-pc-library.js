// PC tab of the home screen: the PC's games (gaemboy3ds-lan.js) with tags, search, sort, saved
// filters, and the user's own tags (state, お気に入り, free tags) kept by the PC (library-meta.json).
//  - automatic tags (game.auto) come from the PC: engine / run / lang / screen / size / place / source
//  - several chosen tags: games having all of them
//  - the current choice stays on this device; saved filters are kept by the PC with the tags they use
//  - cards are made once per look of a game and reused; only LAN_PAGE are added at a time

export const STATES = ['未プレイ', 'プレイ中', 'クリア'];
export const GROUPS = [
  ['state', '状態'], ['user', '自分のタグ'], ['run', '動作'], ['engine', 'エンジン'], ['lang', '言語'],
  ['screen', '画面'], ['size', '容量'], ['place', '場所'], ['source', '入手'],
];
export const SORTS = [['played', '最近遊んだ順'], ['added', '追加した順'], ['title', '題名順']];
export const VIEW_KEY = 'gb3ds-pc-view-v1';
const ORDER = {
  run: ['遊べる', '要確認', '非対応', '未テスト'], size: ['軽い', '普通', '重い', '不明'], screen: ['標準', 'ワイド', '縦長'],
  source: ['購入', '無料', '不明'], engine: ['MZ', 'MV'],
};

// ---------------------------------------------------------------- pure (tested)
// Title search: full / half width, upper / lower case, katakana / hiragana and spaces or marks do not matter.
export function normalizeTitle(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[\s・･\-_~〜～!！?？「」『』()（）[\]【】.,、。:：'"’”“♪☆★/]/g, '');
}

export function keyMatches(game, key) {
  if (key === 'fav') return !!game.fav;
  const i = key.indexOf(':');
  const group = key.slice(0, i);
  const value = key.slice(i + 1);
  if (group === 'state') return game.state === value;
  if (group === 'user') return (game.tags || []).includes(value);
  return (game.auto || {})[group] === value;
}

export function filterGames(games, { keys = [], q = '' } = {}) {
  const words = String(q).split(/[\s　]+/).map(normalizeTitle).filter(Boolean);
  return games.filter((g) => keys.every((k) => keyMatches(g, k)) && (!words.length || words.every((w) => normalizeTitle(g.title).includes(w))));
}

export function sortGames(games, sort = 'played') {
  const byTitle = (a, b) => a.title.localeCompare(b.title, 'ja');
  const list = [...games];
  if (sort === 'title') return list.sort(byTitle);
  const field = sort === 'added' ? 'added' : 'played';
  return list.sort((a, b) => (b[field] || 0) - (a[field] || 0) || byTitle(a, b));
}

// [{group, label, items: [{key, label, count, user?}]}] for the tag buttons (counts over all games).
export function facets(games, tags = []) {
  const out = [];
  for (const [group, label] of GROUPS) {
    let items;
    if (group === 'state') {
      items = STATES.map((s) => ({ key: `state:${s}`, label: s, count: games.filter((g) => g.state === s).length }));
      items.push({ key: 'fav', label: '★お気に入り', count: games.filter((g) => g.fav).length });
    } else if (group === 'user') {
      items = tags.map((t) => ({ key: `user:${t.id}`, label: t.name, user: true, count: games.filter((g) => (g.tags || []).includes(t.id)).length }));
    } else {
      const counts = new Map();
      for (const g of games) { const v = (g.auto || {})[group]; if (v) counts.set(v, (counts.get(v) || 0) + 1); }
      const order = ORDER[group] || [];
      items = [...counts].sort((a, b) => {
        const ia = order.indexOf(a[0]); const ib = order.indexOf(b[0]);
        if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
        return a[0].localeCompare(b[0], 'ja', { numeric: true });
      }).map(([v, count]) => ({ key: `${group}:${v}`, label: v, count }));
    }
    if (items.length) out.push({ group, label, items });
  }
  return out;
}

export function keyLabel(key, tags = []) {
  if (key === 'fav') return '★お気に入り';
  const i = key.indexOf(':');
  const value = key.slice(i + 1);
  if (key.startsWith('user:')) return tags.find((t) => t.id === value)?.name || '（消したタグ）';
  return value;
}

export function loadView(storage = globalThis.localStorage) {
  try {
    const v = JSON.parse(storage.getItem(VIEW_KEY) || '{}');
    return { keys: Array.isArray(v.keys) ? v.keys.filter((k) => typeof k === 'string').slice(0, 40) : [],
      q: typeof v.q === 'string' ? v.q.slice(0, 80) : '', sort: SORTS.some(([s]) => s === v.sort) ? v.sort : 'played', open: v.open === true };
  } catch { return { keys: [], q: '', sort: 'played', open: false }; }
}
export function saveView(view, storage = globalThis.localStorage) {
  try { storage.setItem(VIEW_KEY, JSON.stringify(view)); } catch { /* storage full or off */ }
}

// ---------------------------------------------------------------- the PC tab (DOM)
export function createPcLibrary({ lan, list, onChange, themeOf, thumb, storage = globalThis.localStorage }) {
  const view = loadView(storage);
  const selected = new Set();
  let selecting = false;
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const btn = (label, onClick, className = 'alt') => {
    const b = el('button', className, label);
    b.type = 'button';
    b.onclick = onClick;
    return b;
  };
  const games = () => (lan.state.status === 'ok' ? lan.state.games : []);
  const tagName = (id) => lan.state.tags.find((t) => t.id === id)?.name;
  const changed = () => { saveView(view, storage); onChange(); };

  // toolbar: search and sort, saved filters, tag buttons by group (scroll sideways), result line
  const tools = el('div', 'pc-tools');
  tools.id = 'pc-tools';
  tools.hidden = true;
  const top = el('div', 'pc-top');
  const search = el('input', 'pc-search');
  search.type = 'search';
  search.placeholder = '題名で検索';
  search.setAttribute('aria-label', '題名で検索');
  search.value = view.q;
  let typing = 0;
  search.oninput = () => { clearTimeout(typing); typing = setTimeout(() => { view.q = search.value; changed(); }, 150); };
  const sort = el('select', 'pc-sort');
  sort.setAttribute('aria-label', '並べ替え');
  for (const [value, label] of SORTS) { const o = el('option', '', label); o.value = value; sort.append(o); }
  sort.value = view.sort;
  sort.onchange = () => { view.sort = sort.value; changed(); };
  const toggle = btn('', () => { view.open = !view.open; changed(); }, 'alt pc-toggle');
  top.append(search, sort, toggle);
  const saved = el('div', 'pc-saved');
  const panel = el('div', 'pc-panel');
  const chosen = el('div', 'pc-chosen');
  const result = el('div', 'pc-result');
  tools.append(top, saved, chosen, panel, result);
  list.before(tools);

  // bar for several games at once
  const bulk = el('div', 'pc-bulk');
  bulk.id = 'pc-bulk';
  bulk.hidden = true;
  const bulkText = el('span', 'pc-bulk-text');
  bulk.append(bulkText, btn('タグ・状態…', () => { if (selected.size) openSheet([...selected]); }, ''),
    btn('すべて選ぶ', () => { for (const g of visible()) selected.add(g.id); onChange(); }), btn('やめる', () => setSelecting(false)));
  document.body.append(bulk);

  function setSelecting(on) {
    selecting = on;
    if (!on) selected.clear();
    onChange();
  }

  function chip(label, { on = false, count = null, user = false, onClick, title } = {}) {
    const b = el('button', `tag-chip${user ? ' user' : ' auto'}${on ? ' on' : ''}`);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(on));
    b.append(el('span', '', label));
    if (count !== null) b.append(el('span', 'n', String(count)));
    if (title) b.title = title;
    b.onclick = onClick;
    return b;
  }
  const toggleKey = (key) => {
    view.keys = view.keys.includes(key) ? view.keys.filter((k) => k !== key) : [...view.keys, key];
    changed();
  };

  function visible() {
    return sortGames(filterGames(games(), view), view.sort);
  }

  let painted = '';
  function paint(show) {
    tools.hidden = !show;
    bulk.hidden = !show || !selecting;
    if (!show) return;
    // a tag deleted (here or on another device) is no longer a condition
    const kept = view.keys.filter((k) => !k.startsWith('user:') || lan.state.tags.some((t) => `user:${t.id}` === k));
    if (kept.length !== view.keys.length) { view.keys = kept; saveView(view, storage); }
    const all = games();
    const shown = visible();
    const stamp = JSON.stringify([all.length, lan.state.tags, lan.state.filters, view.keys, view.open, all.map((g) => [g.state, g.fav, g.tags.length, g.auto.run])]);
    toggle.textContent = `絞り込み${view.keys.length ? `（${view.keys.length}）` : ''} ${view.open ? '▴' : '▾'}`;
    toggle.setAttribute('aria-expanded', String(view.open));
    if (stamp !== painted) {
      painted = stamp;
      saved.replaceChildren();
      for (const f of lan.state.filters) {
        const on = JSON.stringify([...f.keys].sort()) === JSON.stringify([...view.keys].sort()) && f.q === view.q && f.sort === view.sort;
        const c = chip(f.name, { on, user: true, onClick: () => { view.keys = [...f.keys]; view.q = f.q; view.sort = f.sort; search.value = f.q; sort.value = f.sort; changed(); } });
        c.classList.add('saved');
        saved.append(c);
      }
      saved.append(btn('＋ この条件を保存', saveFilter, 'alt small'));
      if (lan.state.filters.length) saved.append(btn('保存した条件を消す…', removeFilter, 'alt small'));
      chosen.replaceChildren();
      for (const key of view.keys) {
        chosen.append(chip(`${keyLabel(key, lan.state.tags)} ×`, { on: true, user: key.startsWith('user:'), onClick: () => toggleKey(key), title: 'この条件を外す' }));
      }
      chosen.hidden = !view.keys.length || view.open;
      panel.replaceChildren();
      panel.hidden = !view.open;
      if (view.open) {
        for (const f of facets(all, lan.state.tags)) {
          const row = el('div', 'tag-row');
          row.append(el('span', 'tag-row-label', f.label));
          const scroll = el('div', 'tag-scroll');
          for (const item of f.items) {
            scroll.append(chip(item.label, { on: view.keys.includes(item.key), count: item.count, user: !!item.user || f.group === 'state', onClick: () => toggleKey(item.key) }));
          }
          row.append(scroll);
          panel.append(row);
        }
      }
    }
    result.replaceChildren(el('span', 'pc-count', `${shown.length}本${shown.length !== all.length ? ` / ${all.length}本` : ''}`));
    if (view.keys.length || view.q) result.append(btn('条件をクリア', () => { view.keys = []; view.q = ''; search.value = ''; changed(); }, 'alt small'));
    result.append(btn(selecting ? '選ぶのをやめる' : '選ぶ', () => setSelecting(!selecting), 'alt small'));
    bulkText.textContent = `${selected.size}本を選択中`;
  }

  async function act(op, note) {
    const r = await lan.meta(op);
    if (r.status !== 'ok' && note) {
      note.textContent = r.status === 'login' ? '合言葉の有効期限が切れました。「設定」から接続し直してください。'
        : r.status === 'bad' ? '保存できませんでした（名前が長すぎる・同じ名前がある など）。' : 'PCにつながらないため保存できませんでした。';
    }
    return r;
  }
  async function saveFilter() {
    const name = prompt('この絞り込みの名前（30文字まで）', '');
    if (!name || !name.trim()) return;
    const r = await act({ op: 'saveFilter', name, keys: view.keys, q: view.q, sort: view.sort });
    if (r.status !== 'ok') alert('保存できませんでした。');
  }
  async function removeFilter() {
    const names = lan.state.filters.map((f, i) => `${i + 1}. ${f.name}`).join('\n');
    const n = Number(prompt(`消す条件の番号\n${names}`, ''));
    const f = lan.state.filters[n - 1];
    if (f) await act({ op: 'deleteFilter', id: f.id });
  }

  // a card per look of a game (made once, reused by every render)
  const cards = new Map();
  function card(game) {
    const key = JSON.stringify([game.id, game.title, game.auto, game.state, game.fav, game.tags.map(tagName)]);
    let li = cards.get(key);
    if (!li) {
      li = el('li', 'game-card pc-card');
      li.title = game.title;
      li.dataset.id = game.id;
      const more = btn('…', (e) => { e.stopPropagation(); openSheet([game.id]); }, 'card-more');
      more.setAttribute('aria-label', `${game.title} のタグと状態`);
      li.append(thumb(game), more, el('div', 'game-name', themeOf(game.title).short));
      const chips = el('div', 'card-chips');
      chips.append(el('span', 'chip lan', `PC · ${game.engine}`));
      if (game.auto.run && game.auto.run !== '遊べる') chips.append(el('span', `chip run ${game.auto.run === '非対応' ? 'bad' : ''}`, game.auto.run));
      if (game.state !== '未プレイ') chips.append(el('span', 'chip mine', game.state));
      if (game.fav) chips.append(el('span', 'chip mine', '★'));
      for (const t of game.tags) { const n = tagName(t); if (n) chips.append(el('span', 'chip mine', n)); }
      li.append(chips);
      const actions = el('div', 'card-actions');
      actions.append(btn('遊ぶ（PCから）', () => { location.href = `./rpgmz.html?pc=${encodeURIComponent(game.id)}`; }, ''));
      li.append(actions);
      li.addEventListener('click', (e) => {
        if (!selecting) return;
        e.preventDefault();
        e.stopPropagation();
        if (selected.has(game.id)) selected.delete(game.id); else selected.add(game.id);
        onChange();
      }, true);
      if (cards.size > 3000) cards.clear();
      cards.set(key, li);
    }
    li.classList.toggle('selecting', selecting);
    li.classList.toggle('selected', selected.has(game.id));
    return li;
  }

  // sheet: state, お気に入り and own tags of one game or of the chosen ones; managing the tags
  const sheet = el('dialog', 'sheet pc-sheet');
  sheet.id = 'pc-sheet';
  sheet.setAttribute('aria-label', 'タグと状態');
  document.body.append(sheet);
  let sheetIds = [];
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
  function openSheet(ids) {
    sheetIds = ids;
    paintSheet();
    if (!sheet.open) sheet.showModal();
  }
  function paintSheet() {
    if (!sheetIds.length) return;
    const all = games();
    const chosenGames = sheetIds.map((id) => all.find((g) => g.id === id)).filter(Boolean);
    const note = el('p', 'sheet-note');
    note.setAttribute('role', 'status');
    const head = el('div', 'sheet-head');
    head.append(el('h2', '', chosenGames.length === 1 ? chosenGames[0].title : `${chosenGames.length}本`), btn('閉じる', () => sheet.close()));
    const states = el('div', 'pc-states');
    for (const s of STATES) {
      const on = chosenGames.every((g) => g.state === s);
      const b = btn(s, () => act({ op: 'state', ids: sheetIds, state: s }, note), `alt${on ? ' on' : ''}`);
      b.setAttribute('aria-pressed', String(on));
      states.append(b);
    }
    const favOn = chosenGames.every((g) => g.fav);
    const fav = btn(favOn ? '★お気に入り' : '☆お気に入り', () => act({ op: 'fav', ids: sheetIds, on: !favOn }, note), `alt${favOn ? ' on' : ''}`);
    fav.setAttribute('aria-pressed', String(favOn));
    states.append(fav);
    const own = el('div', 'tag-wrap');
    for (const t of lan.state.tags) {
      const have = chosenGames.filter((g) => g.tags.includes(t.id)).length;
      const on = have === chosenGames.length;
      const c = chip(t.name, { on, user: true, onClick: () => act({ op: 'tag', ids: sheetIds, tag: t.id, on: !on }, note) });
      if (have && !on) { c.classList.add('some'); c.title = `${have}本に付いています`; }
      own.append(c);
    }
    if (!lan.state.tags.length) own.append(el('span', 'sheet-note', 'まだ自分のタグはありません。下で作れます。'));
    const add = el('form', 'pc-add');
    const input = el('input');
    input.placeholder = '新しいタグ（ジャンルなど）';
    input.maxLength = 30;
    add.append(input, btn('作って付ける', null, ''));
    add.lastChild.type = 'submit';
    add.onsubmit = async (e) => {
      e.preventDefault();
      if (!input.value.trim()) return;
      const r = await act({ op: 'createTag', name: input.value }, note);
      if (r.status === 'ok' && r.result?.id) await act({ op: 'tag', ids: sheetIds, tag: r.result.id, on: true }, note);
    };
    const manage = el('div', 'menu-group pc-manage');
    for (const t of lan.state.tags) {
      const row = el('div', 'pc-manage-row');
      row.append(el('span', 'chip mine', t.name),
        btn('名前を変更', async () => { const name = prompt('新しい名前（30文字まで）', t.name); if (name && name.trim() && name !== t.name) await act({ op: 'renameTag', tag: t.id, name }, note); }, 'alt small'),
        btn('削除', async () => { if (confirm(`タグ「${t.name}」を削除しますか？ 付けてある作品からも外れます。`)) await act({ op: 'deleteTag', tag: t.id }, note); }, 'alt small danger'));
      manage.append(row);
    }
    const parts = [el('div', 'sheet-grabber'), head, el('h3', 'group-label', '状態'), states, el('h3', 'group-label', '自分のタグ'), own, add];
    if (lan.state.tags.length) parts.push(el('h3', 'group-label', 'タグの管理'), manage);
    parts.push(note, el('p', 'sheet-note', '自分のタグと状態はPCに保存され、どの端末からも同じに見えます。自動のタグ（エンジン・動作など）は変えられません。'));
    sheet.replaceChildren(...parts);
  }

  return {
    visible, card, paint,
    refreshSheet() { if (sheet.open) paintSheet(); },
    get view() { return view; },
    get selecting() { return selecting; },
    selected,
  };
}
