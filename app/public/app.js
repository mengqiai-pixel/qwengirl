/* 林知夏 · 前端 */
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

/* 远程隧道偶尔会抽风返回 502/503/504，GET 请求自动重试几次（POST 不重试，避免重复发送） */
const _origFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
  const retryable = method === 'GET' || method === 'HEAD';
  const tries = retryable ? 3 : 1;
  let lastErr;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const r = await _origFetch(input, init);
      if (retryable && attempt < tries - 1 && (r.status === 502 || r.status === 503 || r.status === 504)) {
        await new Promise(res => setTimeout(res, 400 * (attempt + 1)));
        continue;
      }
      return r;
    } catch (e) {
      lastErr = e;
      if (!retryable || attempt >= tries - 1) throw e;
      await new Promise(res => setTimeout(res, 400 * (attempt + 1)));
    }
  }
  throw lastErr;
};

let S = { character: {}, look: {}, memories: [], affection: 20, stage: '初识', mood: '', followups: [], diary: [] };
let ttsAuto = localStorage.getItem('zx.tts') === '1';
let suppress = false;   // 开场白/回放期间不自动朗读
let lastId = '';
let diaryCache = [];

/* ---------- 初始化 ---------- */
async function boot() {
  applyTheme(localStorage.getItem('zx.theme') || 'dark');
  if (window.matchMedia('(max-width: 820px)').matches) { $('input').rows = 1; }
  await refreshState();
  renderAll();
  await refreshChat();
  suppress = true;      // 回放历史与开场白时不自动朗读
  connectSSE();
  // 打开网页时的开场白（每天一条，服务端去重）
  try {
    const r = await fetch('/api/greeting', { method: 'POST' });
    const d = await r.json();
    if (d.added && d.message) renderMsg(d.message);
  } catch {}
  setTimeout(() => { suppress = false; }, 300);
}
async function refreshState() {
  const r = await fetch('/api/state');
  S = await r.json();
}
function applyChatBackground() {
  const chat = document.querySelector('.chat');
  if (!chat) return;
  const on = localStorage.getItem('zx.chatbg') !== '0';
  const loc = (S.now && S.now.location || '').trim();
  const sc = on && loc ? (S.scenes || []).find(x => x.name === loc && x.image) : null;
  if (sc) {
    chat.classList.add('has-bg');
    chat.style.setProperty('--chat-bg', 'url("' + sc.image + '")');
  } else {
    chat.classList.remove('has-bg');
    chat.style.removeProperty('--chat-bg');
  }
}
function renderAll() {
  $('charName').textContent = S.character.name + ' · ' + S.character.nickname;
  const nick = S.character.nickname || S.character.name || '她';
  document.title = S.character.name + (S.character.nickname ? ' · ' + S.character.nickname : '');
  $('input').placeholder = window.matchMedia('(max-width: 820px)').matches
    ? `跟${nick}说点什么…`
    : `跟${nick}说点什么…（Enter 发送，Shift+Enter 换行）`;
  renderBrand();
  renderAffection();
  renderLook();
  renderWardrobe();
  renderMems();
  renderFollowups();
  renderDiary();
  renderStories();
  renderStoryBanner();
  renderNow();
  renderScenes();
  applyChatBackground();
  $('btnTts').classList.toggle('on', ttsAuto);
  $('btnTts').innerHTML = (ttsAuto ? '🔊' : '🔇') + '<span class="lbl"> 语音</span>';
  $('btnTts').setAttribute('aria-pressed', ttsAuto ? 'true' : 'false');
}
function renderBrand() {
  $('brandAvatar').innerHTML = S.look.avatar ? `<img src="${S.look.avatar}" alt="">` : '';
}
let lastAffection = null;
function showAffDelta(n) {
  if (!n) return;
  [document.querySelector('.affection'), $('mobAff')].forEach(host => {
    if (!host) return;
    const chip = document.createElement('span');
    chip.className = 'aff-delta';
    chip.textContent = (n > 0 ? '+' : '') + n + ' 好感';
    host.appendChild(chip);
    setTimeout(() => chip.remove(), 1700);
  });
}
function renderAffection() {
  $('affFill').style.width = S.affection + '%';
  $('affNum').textContent = S.affection;
  $('stageLabel').textContent = S.stage;
  $('moodLabel').textContent = '心情：' + (S.mood || '…');
  $('moodLabel').title = S.activity ? '她此刻：' + S.activity : '';
  $('daysLabel').textContent = '认识第 ' + (S.days || 1) + ' 天';
  const ma = $('mobAff');
  if (ma) ma.innerHTML = `<span class="ma-stage">${esc(S.stage)}</span><span class="ma-bar"><i style="width:${S.affection}%"></i></span><span class="ma-num">好感 ${S.affection}</span>`;
  if (lastAffection !== null && S.affection !== lastAffection) showAffDelta(S.affection - lastAffection);
  lastAffection = S.affection;
  applyMoodVisual();
}
/* ---- 心情 → 画面氛围 ---- */
function moodClass(mood) {
  const m = mood || '';
  if (/开心|高兴|笑|兴奋|惊喜|乐|甜|期待/.test(m)) return 'm-warm';
  if (/想念|害羞|撒娇|温柔|喜欢/.test(m)) return 'm-soft';
  if (/生气|难过|委屈|失落|低落|哭|失望/.test(m)) return 'm-cool';
  if (/累|困|疲惫|平静|沉思|认真|专注/.test(m)) return 'm-dim';
  return 'm-warm';
}
function photoWraps() { return [$('photoWrap'), $('mobPhotoWrap')].filter(Boolean); }
function applyMoodVisual() {
  const wraps = photoWraps();
  if (!wraps.length) return;
  const cls = moodClass(S.mood);
  wraps.forEach(w => { w.classList.remove('m-warm', 'm-soft', 'm-dim', 'm-cool'); w.classList.add(cls); });
  [$('moodChip'), $('mobMoodChip')].forEach(chip => {
    if (!chip) return;
    if (S.mood) { chip.textContent = S.mood; chip.hidden = false; } else chip.hidden = true;
  });
}
function isVideo(url) { return /\.(mp4|m4v|webm|mov|ogv)(\?|$)/i.test(String(url || '')); }
function renderLook() {
  const src = S.look.photo || '';
  const media = (id) => isVideo(src)
    ? `<video${id ? ` id="${id}"` : ''} class="photo-media" src="${src}" autoplay muted loop playsinline preload="auto"></video>`
    : `<img${id ? ` id="${id}"` : ''} class="photo-media" src="${src}" alt="形象照">`;
  $('photoSlot').innerHTML = media('photo');
  const mobSlot = $('mobPhotoSlot');
  if (mobSlot) mobSlot.innerHTML = media('');
  const cur = (S.look.wardrobe || []).find(o => o.id === S.look.currentOutfit);
  [$('outfitChip'), $('mobOutfitChip')].forEach(chip => {
    if (!chip) return;
    if (cur) { chip.textContent = '👗 ' + cur.label; chip.hidden = false; } else chip.hidden = true;
  });
}
/* ---- 衣橱 ---- */
let wbDrag = null;
let wbSuppressClick = false;
function initWardrobeDrag() {
  const box = $('wardrobe');
  if (!box || box.dataset.dragInit) return;
  box.dataset.dragInit = '1';
  box.addEventListener('pointerdown', e => {
    if (e.button !== undefined && e.button !== 0) return;
    const card = e.target.closest('.outfit:not(.add)');
    if (!card || e.target.closest('button')) return;
    wbDrag = { el: card, id: card.dataset.id, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, active: false, timer: null, touch: e.pointerType === 'touch' };
    if (wbDrag.touch) wbDrag.timer = setTimeout(() => { if (wbDrag) startWbDrag(); }, 380);
  });
  window.addEventListener('pointermove', e => {
    if (!wbDrag || e.pointerId !== wbDrag.pointerId) return;
    const dx = e.clientX - wbDrag.startX, dy = e.clientY - wbDrag.startY;
    if (!wbDrag.active) {
      if (wbDrag.touch) {
        if (Math.hypot(dx, dy) > 10) { clearTimeout(wbDrag.timer); wbDrag = null; }
        return;
      }
      if (Math.hypot(dx, dy) < 6) return;
      startWbDrag();
    }
    if (!wbDrag || !wbDrag.active) return;
    e.preventDefault();
    moveWbDrag(e.clientX, e.clientY);
  });
  const end = e => {
    if (!wbDrag || (e.pointerId !== undefined && e.pointerId !== wbDrag.pointerId)) return;
    clearTimeout(wbDrag.timer);
    const wasActive = wbDrag.active;
    const el = wbDrag.el;
    wbDrag = null;
    if (wasActive) {
      el.classList.remove('dragging');
      box.classList.remove('dragging-wardrobe');
      wbSuppressClick = true;
      setTimeout(() => { wbSuppressClick = false; }, 80);
      saveWardrobeOrder();
    }
  };
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
  document.addEventListener('touchmove', e => { if (wbDrag && wbDrag.active) e.preventDefault(); }, { passive: false });
}
function startWbDrag() {
  if (!wbDrag) return;
  wbDrag.active = true;
  wbDrag.el.classList.add('dragging');
  $('wardrobe').classList.add('dragging-wardrobe');
  try { wbDrag.el.setPointerCapture && wbDrag.el.setPointerCapture(wbDrag.pointerId); } catch {}
}
function moveWbDrag(x, y) {
  const box = $('wardrobe');
  const el = wbDrag.el;
  const under = document.elementFromPoint(x, y);
  const target = under && under.closest ? under.closest('.outfit:not(.add)') : null;
  if (!target || target === el || !box.contains(target)) return;
  const r = target.getBoundingClientRect();
  if (x < r.left + r.width / 2) box.insertBefore(el, target);
  else box.insertBefore(el, target.nextSibling);
}
async function saveWardrobeOrder() {
  const ids = [...document.querySelectorAll('#wardrobe .outfit:not(.add)')].map(d => d.dataset.id).filter(Boolean);
  const cur = (S.look.wardrobe || []).map(o => o.id);
  if (ids.length === cur.length && ids.every((id, i) => id === cur[i])) return;
  try {
    const r = await fetch('/api/wardrobe/reorder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
    const j = await r.json();
    if (j.look) { S.look = j.look; renderLook(); renderWardrobe(); }
  } catch {}
}
function renderWardrobe() {
  const box = $('wardrobe');
  box.innerHTML = '';
  const list = S.look.wardrobe || [];
  $('wardrobeCount').textContent = list.length + ' 套';
  list.forEach(o => {
    const d = document.createElement('div');
    d.className = 'outfit' + (o.id === S.look.currentOutfit ? ' on' : '');
    d.dataset.id = o.id;
    d.title = o.desc || o.label;
    const vid = o.kind === 'video' || isVideo(o.file);
    const media = vid
      ? `<video src="${o.file}" muted loop autoplay playsinline preload="metadata"></video><span class="vbadge">▶</span>`
      : `<img src="${o.file}" alt="${esc(o.label)}">`;
    d.innerHTML = `<div class="outfit-media" role="button" tabindex="0" aria-label="穿上「${esc(o.label)}」">${media}<div class="olabel">${esc(o.label)}</div></div><div class="outfit-ops"><button type="button" class="orep" aria-label="更换「${esc(o.label)}」的图片或视频" title="更换这套造型的图片/视频">⇄</button><button type="button" class="oedit" aria-label="编辑「${esc(o.label)}」的名字和说明" title="编辑名字和说明">✎</button><button type="button" class="odel" aria-label="把「${esc(o.label)}」从衣橱移除" title="从衣橱移除">✕</button></div>`;
    const mediaEl = d.querySelector('.outfit-media');
    if (mediaEl) mediaEl.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (o.id !== S.look.currentOutfit) wearOutfit(o.id); } };
    d.onclick = async e => {
      if (wbSuppressClick) return;
      if (e.target.classList.contains('odel') || e.target.classList.contains('orep') || e.target.classList.contains('oedit')) return;
      if (o.id === S.look.currentOutfit) return;
      await wearOutfit(o.id);
    };
    const rep = d.querySelector('.orep');
    if (rep) rep.onclick = e => {
      e.stopPropagation();
      replaceOutfitId = o.id;
      $('outfitFile').click();
    };
    const ed = d.querySelector('.oedit');
    if (ed) ed.onclick = e => {
      e.stopPropagation();
      openOutfitEdit(o);
    };
    const del = d.querySelector('.odel');
    if (del) del.onclick = async e => {
      e.stopPropagation();
      if (!confirm(`把「${o.label}」从衣橱移除？`)) return;
      const r = await fetch('/api/wardrobe/del', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: o.id }) });
      const j = await r.json();
      if (!r.ok) { alert(j.error || '删除失败'); return; }
      if (j.look) { S.look = j.look; renderLook(); renderWardrobe(); }
    };
    box.appendChild(d);
  });
  const add = document.createElement('div');
  add.className = 'outfit add';
  add.innerHTML = '<div><span>＋</span>新衣服</div>';
  add.setAttribute('role', 'button');
  add.setAttribute('tabindex', '0');
  add.setAttribute('aria-label', '上传新衣服');
  add.onclick = () => $('outfitFile').click();
  add.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('outfitFile').click(); } };
  box.appendChild(add);
}
async function wearOutfit(id) {
  const r = await fetch('/api/wardrobe/wear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
  const j = await r.json();
  if (j.look) { S.look = j.look; renderLook(); renderWardrobe(); }
}
if ($('btnRandomOutfit')) $('btnRandomOutfit').onclick = async () => {
  const r = await fetch('/api/wardrobe/random', { method: 'POST' });
  const j = await r.json();
  if (!r.ok) { alert(j.error || '换装失败'); return; }
  if (j.look) { S.look = j.look; renderLook(); renderWardrobe(); }
};
initWardrobeDrag();

/* ---------- 相册（她会从相册和图片造型里挑图发给你） ---------- */
const GALLERY_CATS = { daily: '日常', out: '外出', mall: '商场试衣', full: '全身', work: '职场', portrait: '人物写真', closeup: '特写' };
let galleryFilter = 'all';
let galleryQuery = '';
let gallerySelectMode = false;
let gallerySelected = new Set();
let galleryEditId = '';

function galleryCatOf(g) { return GALLERY_CATS[g.category] ? g.category : 'daily'; }
function galleryVisible() {
  const all = S.gallery || [];
  const active = all.filter(g => !g.trashedAt);
  const trashed = all.filter(g => g.trashedAt);
  const q = galleryQuery.trim().toLowerCase();
  let list;
  if (galleryFilter === 'trash') list = trashed.slice();
  else if (galleryFilter === 'fav') list = active.filter(g => g.favorite);
  else if (galleryFilter === 'all') list = active.slice();
  else list = active.filter(g => galleryCatOf(g) === galleryFilter);
  if (q) list = list.filter(g => ((g.label || '') + ' ' + (g.desc || '')).toLowerCase().includes(q));
  if (galleryFilter === 'trash') list.sort((a, b) => String(b.trashedAt || '').localeCompare(String(a.trashedAt || '')));
  else list.sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return { all, active, trashed, list };
}
function renderGallery() {
  const grid = $('galleryGrid');
  if (!grid) return;
  const { active, trashed, list } = galleryVisible();
  const favCount = active.filter(g => g.favorite).length;
  const cover = active.find(g => g.cover);
  const coverBox = $('galleryCover');
  if (coverBox) {
    if (cover) {
      coverBox.hidden = false;
      coverBox.innerHTML = `<img src="${cover.file}" alt="${esc(cover.label || '封面')}" loading="lazy"><div class="gc-label">封面 · ${esc(cover.label || '照片')}</div>`;
      coverBox.querySelector('img').onclick = () => openImageViewer(cover.file, cover.label);
    } else { coverBox.hidden = true; coverBox.innerHTML = ''; }
  }
  const stats = $('galleryStats');
  if (stats) stats.textContent = `${active.length} 张照片 · ♥ ${favCount} 件最爱 · 回收站 ${trashed.length}${cover ? ' · 封面：' + (cover.label || '照片') : ' · 还没设封面'}`;
  const fbox = $('galleryFilters');
  if (fbox) {
    const cats = Object.keys(GALLERY_CATS).filter(k => active.some(g => galleryCatOf(g) === k));
    const defs = [['all', '全部', active.length], ['fav', '♥ 最爱', favCount], ['trash', '回收站', trashed.length]].concat(cats.map(k => [k, GALLERY_CATS[k], active.filter(g => galleryCatOf(g) === k).length]));
    fbox.innerHTML = '';
    defs.forEach(([k, label, n]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = galleryFilter === k ? 'on' : '';
      b.textContent = `${label} ${n}`;
      b.onclick = () => { galleryFilter = k; gallerySelected.clear(); renderGallery(); };
      fbox.appendChild(b);
    });
  }
  const inTrash = galleryFilter === 'trash';
  const batch = $('galleryBatch');
  if (batch) {
    batch.hidden = !gallerySelectMode;
    if (gallerySelectMode) {
      $('galleryBatchInfo').textContent = `已选 ${gallerySelected.size} 张`;
      $('btnGalleryFav').hidden = inTrash;
      $('btnGalleryTrash').hidden = inTrash;
      $('btnGalleryRestore').hidden = !inTrash;
      $('btnGalleryPurge').hidden = !inTrash;
    }
  }
  const selBtn = $('btnGallerySelect');
  if (selBtn) selBtn.textContent = gallerySelectMode ? '完成选择' : '选择';
  grid.innerHTML = '';
  if (!list.length) {
    grid.innerHTML = `<p class="hint" style="margin:4px 0">${inTrash ? '回收站是空的。' : (galleryQuery ? '没有找到匹配的照片。' : '还没有照片，点下面「上传照片」加几张吧。')}</p>`;
    return;
  }
  list.forEach(g => {
    const d = document.createElement('div');
    d.className = 'gallery-item' + (gallerySelected.has(g.id) ? ' sel' : '') + (inTrash ? ' trash' : '');
    const badges = [];
    if (g.favorite) badges.push('<span class="g-badge fav">♥</span>');
    if (g.cover) badges.push('<span class="g-badge cover">封面</span>');
    const ops = gallerySelectMode ? '' : (inTrash
      ? '<button type="button" class="g-edit" title="编辑" aria-label="编辑这张照片">✎</button><button type="button" class="g-restore" title="恢复" aria-label="恢复这张照片">↩</button><button type="button" class="g-purge" title="彻底删除" aria-label="彻底删除这张照片">✕</button>'
      : `<button type="button" class="g-edit" title="编辑" aria-label="编辑这张照片">✎</button><button type="button" class="g-fav" title="收藏" aria-label="${g.favorite ? '取消收藏' : '收藏'}这张照片" aria-pressed="${g.favorite ? 'true' : 'false'}">${g.favorite ? '♥' : '♡'}</button><button type="button" class="g-cover" title="设为封面" aria-label="设为封面">🖼</button><button type="button" class="g-del" title="移到回收站" aria-label="移到回收站">✕</button>`);
    d.innerHTML = `<div class="gallery-media"><img src="${g.file}" alt="${esc(g.label || '照片')}" loading="lazy" role="button" tabindex="0" aria-label="查看大图：${esc(g.label || '照片')}">
      ${gallerySelectMode ? `<span class="g-check" role="checkbox" tabindex="0" aria-checked="${gallerySelected.has(g.id) ? 'true' : 'false'}" aria-label="选择这张照片">${gallerySelected.has(g.id) ? '✓' : ''}</span>` : ''}
      <div class="g-badges">${badges.join('')}</div>
      <div class="g-label">${esc(g.label || '照片')}<span class="g-cat">${esc(GALLERY_CATS[galleryCatOf(g)] || '日常')}</span></div></div>
      ${ops ? `<div class="gallery-ops">${ops}</div>` : ''}`;
    const imgEl = d.querySelector('img');
    imgEl.onclick = () => {
      if (gallerySelectMode) { toggleGallerySel(g.id); return; }
      openImageViewer(g.file, g.label);
    };
    imgEl.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); imgEl.click(); } };
    const chk = d.querySelector('.g-check');
    if (chk) {
      chk.onclick = e => { e.stopPropagation(); toggleGallerySel(g.id); };
      chk.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleGallerySel(g.id); } };
    }
    const edit = d.querySelector('.g-edit');
    if (edit) edit.onclick = e => { e.stopPropagation(); openGalleryEdit(g); };
    const fav = d.querySelector('.g-fav');
    if (fav) fav.onclick = async e => { e.stopPropagation(); await galleryPost('/api/gallery/favorite', { id: g.id }); };
    const cov = d.querySelector('.g-cover');
    if (cov) cov.onclick = async e => { e.stopPropagation(); await galleryPost('/api/gallery/cover', { id: g.id }); };
    const del = d.querySelector('.g-del');
    if (del) del.onclick = async e => { e.stopPropagation(); await galleryPost('/api/gallery/del', { id: g.id }); };
    const res = d.querySelector('.g-restore');
    if (res) res.onclick = async e => { e.stopPropagation(); await galleryPost('/api/gallery/restore', { id: g.id }); };
    const pur = d.querySelector('.g-purge');
    if (pur) pur.onclick = async e => {
      e.stopPropagation();
      if (!confirm(`彻底删除「${g.label || '照片'}」？删了就找不回来了。`)) return;
      await galleryPost('/api/gallery/purge', { id: g.id });
    };
    grid.appendChild(d);
  });
}
function toggleGallerySel(id) {
  if (gallerySelected.has(id)) gallerySelected.delete(id); else gallerySelected.add(id);
  renderGallery();
}
async function galleryPost(url, payload) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { alert(j.error || '操作失败'); return null; }
  if (j.images) S.gallery = j.images;
  renderGallery();
  return j;
}
function openGalleryEdit(g) {
  galleryEditId = g.id;
  $('geLabel').value = g.label || '';
  $('geDesc').value = g.desc || '';
  const sel = $('geCategory');
  sel.innerHTML = Object.entries(GALLERY_CATS).map(([k, label]) => `<option value="${k}">${label}</option>`).join('');
  sel.value = galleryCatOf(g);
  $('dlgGalleryEdit').showModal();
}
if ($('btnGallery')) $('btnGallery').onclick = () => {
  galleryFilter = 'all'; galleryQuery = ''; gallerySelectMode = false; gallerySelected.clear();
  if ($('gallerySearch')) $('gallerySearch').value = '';
  renderGallery(); $('dlgGallery').showModal();
};
if ($('btnGalleryClose')) $('btnGalleryClose').onclick = () => $('dlgGallery').close();
if ($('btnGalleryAdd')) $('btnGalleryAdd').onclick = () => $('galleryFile').click();
if ($('btnGallerySelect')) $('btnGallerySelect').onclick = () => { gallerySelectMode = !gallerySelectMode; gallerySelected.clear(); renderGallery(); };
if ($('btnGalleryCancelSel')) $('btnGalleryCancelSel').onclick = () => { gallerySelectMode = false; gallerySelected.clear(); renderGallery(); };
if ($('gallerySearch')) $('gallerySearch').oninput = e => { galleryQuery = e.target.value; renderGallery(); };
if ($('btnGalleryFav')) $('btnGalleryFav').onclick = async () => {
  if (!gallerySelected.size) return;
  await galleryPost('/api/gallery/batch', { action: 'favorite', ids: [...gallerySelected] });
  gallerySelected.clear(); renderGallery();
};
if ($('btnGalleryTrash')) $('btnGalleryTrash').onclick = async () => {
  if (!gallerySelected.size) return;
  await galleryPost('/api/gallery/batch', { action: 'trash', ids: [...gallerySelected] });
  gallerySelected.clear(); renderGallery();
};
if ($('btnGalleryRestore')) $('btnGalleryRestore').onclick = async () => {
  if (!gallerySelected.size) return;
  await galleryPost('/api/gallery/batch', { action: 'restore', ids: [...gallerySelected] });
  gallerySelected.clear(); renderGallery();
};
if ($('btnGalleryPurge')) $('btnGalleryPurge').onclick = async () => {
  if (!gallerySelected.size) return;
  if (!confirm(`彻底删除选中的 ${gallerySelected.size} 张照片？删了就找不回来了。`)) return;
  await galleryPost('/api/gallery/batch', { action: 'purge', ids: [...gallerySelected] });
  gallerySelected.clear(); renderGallery();
};
if ($('btnGeCancel')) $('btnGeCancel').onclick = () => $('dlgGalleryEdit').close();
if ($('btnGeSave')) $('btnGeSave').onclick = async () => {
  const r = await fetch('/api/gallery/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: galleryEditId, label: $('geLabel').value.trim(), desc: $('geDesc').value.trim(), category: $('geCategory').value }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { alert(j.error || '保存失败'); return; }
  $('dlgGalleryEdit').close();
  if (j.images) S.gallery = j.images;
  renderGallery();
};
if ($('galleryFile')) $('galleryFile').onchange = async e => {
  const files = [...e.target.files];
  e.target.value = '';
  const cat = GALLERY_CATS[galleryFilter] ? galleryFilter : 'daily';
  for (const f of files) {
    if (!f.type.startsWith('image/')) { alert('相册只支持图片（jpg / png / webp / gif）'); continue; }
    try {
      const dataUrl = await readDataURL(f);
      const r = await fetch('/api/gallery/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: dataUrl, label: f.name.replace(/\.[^.]+$/, '').slice(0, 20), category: cat }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || '上传失败');
      if (j.images) { S.gallery = j.images; renderGallery(); }
    } catch (err) { alert('上传失败：' + err.message); }
  }
};

/* ---------- 此刻的她（当前状态 + 状态足迹 + 场景库） ---------- */
const SCENE_CATS = { home: '家里', work: '职场', out: '外出' };
let sceneEditId = '';
let sceneImageData = '';

function renderNow() {
  const card = $('nowCard');
  if (!card) return;
  const n = S.now || {};
  const outfit = (S.activeStory && S.activeStory.outfit) || ((S.look.wardrobe || []).find(o => o.id === S.look.currentOutfit) || {}).label || '';
  const bits = [];
  if (n.location) bits.push(`<span class="now-chip">📍 ${esc(n.location)}</span>`);
  if (n.activity) bits.push(`<span class="now-chip">🎬 ${esc(n.activity)}</span>`);
  if (n.expression) bits.push(`<span class="now-chip">😊 ${esc(n.expression)}</span>`);
  if (S.mood) bits.push(`<span class="now-chip">💭 ${esc(S.mood)}</span>`);
  if (outfit) bits.push(`<span class="now-chip">👗 ${esc(outfit)}</span>`);
  if (n.note) bits.push(`<span class="now-chip">📝 ${esc(n.note)}</span>`);
  const at = n.at ? new Date(n.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
  const sceneChips = (S.scenes || []).map(sc => `<button type="button" class="now-scene-chip${sc.name === (n.location || '') ? ' on' : ''}" data-id="${esc(sc.id)}"${sc.name === (n.location || '') ? ' aria-current="true"' : ''}>${esc(sc.name)}</button>`).join('');
  card.innerHTML = `<div class="now-chips">${bits.length ? bits.join('') : '<span class="hint">还没有记录此刻的状态，点「✎ 更新状态」写一条，或者聊几句让她自己更新。</span>'}</div>
    ${(S.scenes || []).length ? `<div class="now-scenes"><span class="hint">切换场景：</span>${sceneChips}</div>` : ''}
    <div class="now-foot"><span class="hint">${at ? '更新于 ' + esc(at) : ''}</span><button type="button" id="btnNowRoll" class="small" title="按当前场景换一个动作">🎬 换个动作</button><button type="button" id="btnNowEdit" class="small">✎ 更新状态</button></div>`;
  card.querySelectorAll('.now-scene-chip').forEach(b => { b.onclick = () => switchScene(b.dataset.id); });
  const roll = card.querySelector('#btnNowRoll');
  if (roll) roll.onclick = async () => {
    roll.disabled = true;
    try {
      const r = await fetch('/api/status/roll', { method: 'POST' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { alert(j.error || '换动作失败'); return; }
      await refreshState();
      renderNow();
      if (j.now && j.now.activity) showToast('🎬 ' + j.now.activity);
    } catch { alert('换动作失败'); }
    finally { roll.disabled = false; }
  };
  const cb = $('chkChatBg');
  if (cb) cb.checked = localStorage.getItem('zx.chatbg') !== '0';
  card.querySelector('#btnNowEdit').onclick = () => {
    $('nowLocation').value = n.location || '';
    $('nowActivity').value = n.activity || '';
    $('nowExpression').value = n.expression || '';
    $('nowNote').value = n.note || '';
    const dl = $('sceneNames');
    if (dl) dl.innerHTML = (S.scenes || []).map(sc => `<option value="${esc(sc.name)}"></option>`).join('');
    $('nowEdit').hidden = false;
  };
  const hbox = $('statusHistory');
  if (hbox) {
    const hist = (S.statusHistory || []).slice().reverse();
    if (!hist.length) hbox.innerHTML = '<p class="hint" style="margin:4px 0">还没有足迹。</p>';
    else hbox.innerHTML = hist.map(h => {
      const t = h.at ? new Date(h.at) : null;
      const time = t ? t.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
      const parts = [h.location && '📍 ' + h.location, h.activity && '🎬 ' + h.activity, h.expression && '😊 ' + h.expression, h.mood && '💭 ' + h.mood, h.outfit && '👗 ' + h.outfit].filter(Boolean).join(' · ');
      return `<div class="sh-item"><span class="sh-time">${esc(time)}</span><span class="sh-text">${esc(parts || '（无变化）')}</span></div>`;
    }).join('');
  }
}
function renderScenes() {
  const box = $('sceneList');
  if (!box) return;
  const list = S.scenes || [];
  if (!list.length) { box.innerHTML = '<p class="hint" style="margin:4px 0">还没有场景。点下面「＋ 添加场景」加几个她常去的地方（咖啡店、家里、江边……）。</p>'; return; }
  box.innerHTML = '';
  list.forEach(sc => {
    const d = document.createElement('div');
    const isCur = (S.now && S.now.location || '') === sc.name;
    d.className = 'scene-card' + (isCur ? ' cur' : '');
    d.innerHTML = `${sc.image ? `<img src="${sc.image}" alt="${esc(sc.name)}" loading="lazy" role="button" tabindex="0" aria-label="查看场景图：${esc(sc.name)}">` : '<div class="scene-noimg" aria-hidden="true">🏞</div>'}
      <div class="scene-main">
        <div class="scene-head"><b>${esc(sc.name)}</b><span class="sc-badge">${esc(SCENE_CATS[sc.category] || '外出')}</span>${isCur ? '<span class="scene-cur">当前所在</span>' : ''}<button type="button" class="scene-fav" title="收藏置顶" aria-label="收藏场景「${esc(sc.name)}」" aria-pressed="${sc.favorite ? 'true' : 'false'}">${sc.favorite ? '★' : '☆'}</button></div>
        ${sc.description ? `<div class="scene-desc">${esc(sc.description)}</div>` : ''}
        <div class="scene-ops">${isCur ? '' : '<button type="button" class="scene-go">切到这里</button>'}<button type="button" class="scene-edit">编辑</button><button type="button" class="scene-del">删除</button></div>
      </div>`;
    const go = d.querySelector('.scene-go');
    if (go) go.onclick = () => switchScene(sc.id);
    if (sc.image) {
      const im = d.querySelector('img');
      im.onclick = () => openImageViewer(sc.image, sc.name);
      im.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openImageViewer(sc.image, sc.name); } };
    }
    d.querySelector('.scene-fav').onclick = () => scenePost('/api/scenes/favorite', { id: sc.id });
    d.querySelector('.scene-edit').onclick = () => openSceneForm(sc);
    const del = d.querySelector('.scene-del');
    del.onclick = async () => {
      if (del.dataset.armed !== '1') { del.dataset.armed = '1'; del.textContent = '确认删除'; del.classList.add('confirm'); return; }
      await scenePost('/api/scenes/del', { id: sc.id });
    };
    box.appendChild(d);
  });
}
async function switchScene(id) {
  const sc = (S.scenes || []).find(x => x.id === id);
  if (!sc) return;
  const r = await fetch('/api/status/set', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ location: sc.name }) });
  if (!r.ok) { alert('切换场景失败'); return; }
  const j = await r.json().catch(() => ({}));
  await refreshState();
  renderNow(); renderScenes(); applyChatBackground();
  const act = (j.now && j.now.activity) || '';
  showToast('已切换到 ' + sc.name + (act ? '：' + act : ''));
}
async function scenePost(url, payload) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { alert(j.error || '操作失败'); return null; }
  await refreshState();
  renderNow(); renderScenes();
  return j;
}
function openSceneForm(sc) {
  sceneEditId = sc ? sc.id : '';
  sceneImageData = '';
  $('scName').value = sc ? sc.name : '';
  $('scDesc').value = sc ? sc.description : '';
  const sel = $('scCategory');
  sel.innerHTML = Object.entries(SCENE_CATS).map(([k, label]) => `<option value="${k}">${label}</option>`).join('');
  sel.value = sc && SCENE_CATS[sc.category] ? sc.category : 'out';
  $('scImage').value = '';
  $('sceneAdd').hidden = false;
  $('scName').focus();
}
if ($('btnNow')) $('btnNow').onclick = async () => {
  await refreshState();
  $('nowEdit').hidden = true;
  $('sceneAdd').hidden = true;
  renderNow(); renderScenes();
  $('dlgNow').showModal();
};
if ($('btnNowClose')) $('btnNowClose').onclick = () => $('dlgNow').close();
if ($('chkChatBg')) $('chkChatBg').onchange = e => { localStorage.setItem('zx.chatbg', e.target.checked ? '1' : '0'); applyChatBackground(); };
if ($('btnNowCancel')) $('btnNowCancel').onclick = () => { $('nowEdit').hidden = true; };
if ($('btnNowSave')) $('btnNowSave').onclick = async () => {
  const r = await fetch('/api/status/set', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ location: $('nowLocation').value.trim(), activity: $('nowActivity').value.trim(), expression: $('nowExpression').value.trim(), note: $('nowNote').value.trim() }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { alert(j.error || '保存失败'); return; }
  $('nowEdit').hidden = true;
  await refreshState();
  renderNow();
};
if ($('btnSceneAdd')) $('btnSceneAdd').onclick = () => openSceneForm(null);
if ($('btnSceneCancel')) $('btnSceneCancel').onclick = () => { $('sceneAdd').hidden = true; };
if ($('scImage')) $('scImage').onchange = async e => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  if (!f.type.startsWith('image/')) { alert('场景图只支持图片'); e.target.value = ''; return; }
  try { sceneImageData = await readDataURL(f); } catch { alert('读取图片失败'); }
};
if ($('btnSceneSave')) $('btnSceneSave').onclick = async () => {
  const name = $('scName').value.trim();
  if (!name) { alert('给这个场景起个名字'); $('scName').focus(); return; }
  const payload = { name, category: $('scCategory').value, description: $('scDesc').value.trim() };
  if (sceneEditId) payload.id = sceneEditId;
  if (sceneImageData) payload.image = sceneImageData;
  const r = await fetch(sceneEditId ? '/api/scenes/update' : '/api/scenes/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { alert(j.error || '保存失败'); return; }
  $('sceneAdd').hidden = true;
  await refreshState();
  renderNow(); renderScenes();
};

/* ---------- 故事空间（故事支线） ---------- */
const STORY_STATUS_LABEL = { draft: '草稿', ready: '待开启', ongoing: '进行中', paused: '暂停', done: '已完结' };
let storyFilter = 'all';
let editingStoryId = '';

function renderStoryBanner() {
  const bar = $('storyBanner');
  if (!bar) return;
  const st = S.activeStory;
  if (!st) { bar.hidden = true; bar.innerHTML = ''; return; }
  bar.hidden = false;
  bar.innerHTML = `<span>📖 故事支线：<b>${esc(st.title || '未命名')}</b>${st.scene ? ' · ' + esc(st.scene) : ''}</span><button type="button" class="sb-leave">回到主线</button>`;
  bar.querySelector('.sb-leave').onclick = leaveStory;
}
async function leaveStory() {
  const r = await fetch('/api/stories/leave', { method: 'POST' });
  if (!r.ok) { alert('操作失败'); return; }
  await refreshState();
  renderAll();
  await refreshChat();
}
async function launchStory(id) {
  const r = await fetch('/api/stories/launch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { alert(j.error || '开启失败'); return; }
  await refreshState();
  renderAll();
  await refreshChat();
  if ($('dlgStories').open) $('dlgStories').close();
}
async function storyPost(url, payload) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { alert(j.error || '操作失败'); return null; }
  await refreshState();
  renderAll();
  if (j.activeStoryId !== undefined) await refreshChat();
  return j;
}
function renderStories() {
  const list = $('storyList');
  if (!list) return;
  const all = S.stories || [];
  const ab = $('storyActiveBar');
  if (ab) {
    if (S.activeStory) {
      ab.hidden = false;
      ab.innerHTML = `<span>正在支线：<b>${esc(S.activeStory.title || '未命名')}</b></span><button type="button" id="btnStoryLeaveIn">回到主线</button>`;
      ab.querySelector('#btnStoryLeaveIn').onclick = leaveStory;
    } else { ab.hidden = true; ab.innerHTML = ''; }
  }
  const fbox = $('storyFilters');
  if (fbox) {
    const counts = { all: all.length };
    for (const k of Object.keys(STORY_STATUS_LABEL)) counts[k] = all.filter(s => (s.status || 'ready') === k).length;
    fbox.innerHTML = '';
    [['all', '全部'], ['ready', '待开启'], ['ongoing', '进行中'], ['draft', '草稿'], ['paused', '暂停'], ['done', '已完结']].forEach(([k, label]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = storyFilter === k ? 'on' : '';
      b.textContent = `${label} ${counts[k] || 0}`;
      b.onclick = () => { storyFilter = k; renderStories(); };
      fbox.appendChild(b);
    });
  }
  list.innerHTML = '';
  const items = all.filter(s => storyFilter === 'all' || (s.status || 'ready') === storyFilter);
  if (!items.length) {
    list.innerHTML = '<p class="hint" style="margin:4px 0">还没有故事支线。点「＋ 新建支线」写一条，或者点「✨ 让 AI 帮我想一条」。</p>';
    return;
  }
  items.forEach(s => {
    const d = document.createElement('div');
    const status = s.status || 'ready';
    d.className = 'story-card' + (S.activeStoryId === s.id ? ' active' : '');
    const meta = [s.scene && '📍 ' + s.scene, s.time && '🕒 ' + s.time, s.outfit && '👗 ' + s.outfit, s.mood && '🎭 ' + s.mood].filter(Boolean).join(' · ');
    const launchInfo = s.launchCount ? `开过 ${s.launchCount} 次${s.lastLaunchAt ? ' · 上次 ' + new Date(s.lastLaunchAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : ''}${s.messageCount ? ' · ' + s.messageCount + ' 条对话' : ''}` : '';
    d.innerHTML = `
      <div class="sc-head"><span class="sc-title">${esc(s.title || '未命名')}</span><span class="sc-badge ${status}">${STORY_STATUS_LABEL[status] || status}</span><button type="button" class="sc-fav" title="收藏置顶" aria-label="收藏支线「${esc(s.title || '未命名')}」" aria-pressed="${s.favorite ? 'true' : 'false'}">${s.favorite ? '★' : '☆'}</button></div>
      ${meta ? `<div class="sc-meta">${esc(meta)}</div>` : ''}
      ${s.setting ? `<div class="sc-setting">${esc(s.setting)}</div>` : ''}
      ${s.opening ? `<div class="sc-opening">${esc(s.opening)}</div>` : ''}
      ${(s.tags && s.tags.length) ? `<div class="sc-tags">${s.tags.map(t => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
      ${launchInfo ? `<div class="sc-meta">${esc(launchInfo)}</div>` : ''}
      <div class="sc-ops">
        <button type="button" class="sc-go">${s.launchCount ? '继续这条支线' : '开启这条支线'}</button>
        <button type="button" class="sc-edit">编辑</button>
        <button type="button" class="sc-dup">复制</button>
        <button type="button" class="sc-copy">复制开场白</button>
        <button type="button" class="sc-status">改状态</button>
        <button type="button" class="sc-del">删除</button>
      </div>`;
    d.querySelector('.sc-fav').onclick = () => storyPost('/api/stories/favorite', { id: s.id });
    d.querySelector('.sc-go').onclick = () => launchStory(s.id);
    d.querySelector('.sc-edit').onclick = () => openStoryEdit(s);
    d.querySelector('.sc-dup').onclick = () => storyPost('/api/stories/duplicate', { id: s.id });
    d.querySelector('.sc-copy').onclick = async () => {
      try { await navigator.clipboard.writeText(s.opening || ''); } catch { alert('复制失败，请手动选择文本'); }
    };
    d.querySelector('.sc-status').onclick = () => {
      const order = ['ready', 'ongoing', 'paused', 'done', 'draft'];
      const next = order[(order.indexOf(status) + 1) % order.length];
      storyPost('/api/stories/status', { id: s.id, status: next });
    };
    const del = d.querySelector('.sc-del');
    del.onclick = async () => {
      if (del.dataset.armed !== '1') { del.dataset.armed = '1'; del.classList.add('confirm'); del.textContent = '确认删除这条支线'; return; }
      await storyPost('/api/stories/del', { id: s.id });
    };
    list.appendChild(d);
  });
}
function fillStoryForm(s) {
  const v = (id, val) => { const el = $(id); if (el) el.value = val == null ? '' : val; };
  v('stTitle', s.title); v('stScene', s.scene); v('stTime', s.time); v('stOutfit', s.outfit);
  v('stMood', s.mood); v('stSetting', s.setting); v('stOpening', s.opening); v('stPreferences', s.preferences);
  v('stTags', Array.isArray(s.tags) ? s.tags.join(', ') : (s.tags || ''));
  const sel = $('stStatus');
  if (sel) {
    sel.innerHTML = Object.entries(STORY_STATUS_LABEL).map(([k, label]) => `<option value="${k}">${label}</option>`).join('');
    sel.value = STORY_STATUS_LABEL[s.status] ? s.status : 'ready';
  }
}
function renderStoryTemplates() {
  const row = $('storyTplRow');
  if (!row) return;
  const tpls = S.storyTemplates || [];
  if (!tpls.length) { row.innerHTML = ''; return; }
  row.innerHTML = '<span class="hint" style="width:100%;margin:0">灵感模板（点一下填入表单，可以再改）：</span>';
  tpls.forEach(t => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = t.title;
    b.onclick = () => fillStoryForm(t);
    row.appendChild(b);
  });
}
function openStoryEdit(s) {
  editingStoryId = s ? s.id : '';
  $('storyEditTitle').textContent = s ? '编辑故事支线' : '新建故事支线';
  fillStoryForm(s || { status: 'ready' });
  renderStoryTemplates();
  $('dlgStoryEdit').showModal();
}
if ($('btnStories')) $('btnStories').onclick = () => { renderStories(); $('dlgStories').showModal(); };
if ($('btnStoriesClose')) $('btnStoriesClose').onclick = () => $('dlgStories').close();
if ($('btnStoryNew')) $('btnStoryNew').onclick = () => openStoryEdit(null);
if ($('btnStoryCancel')) $('btnStoryCancel').onclick = () => $('dlgStoryEdit').close();
if ($('btnStoryDraft')) $('btnStoryDraft').onclick = () => {
  const row = $('storyDraftRow');
  row.hidden = !row.hidden;
  if (!row.hidden) $('storyDraftInput').focus();
};
if ($('btnStoryDraftGo')) $('btnStoryDraftGo').onclick = async () => {
  const btn = $('btnStoryDraftGo');
  btn.disabled = true; btn.textContent = '想…';
  try {
    const r = await fetch('/api/stories/draft', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: $('storyDraftInput').value.trim() }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || '拟稿失败');
    $('storyDraftRow').hidden = true;
    openStoryEdit(null);
    fillStoryForm(j.draft || {});
  } catch (e) { alert(e.message); }
  btn.disabled = false; btn.textContent = '拟一条';
};
if ($('btnStorySave')) $('btnStorySave').onclick = async () => {
  const payload = {
    title: $('stTitle').value.trim(),
    scene: $('stScene').value.trim(), time: $('stTime').value.trim(), outfit: $('stOutfit').value.trim(),
    mood: $('stMood').value.trim(), setting: $('stSetting').value.trim(), opening: $('stOpening').value.trim(),
    preferences: $('stPreferences').value.trim(), tags: $('stTags').value.trim(), status: $('stStatus').value,
  };
  if (!payload.title) { alert('给这条支线起个名字'); $('stTitle').focus(); return; }
  if (editingStoryId) payload.id = editingStoryId;
  const r = await fetch(editingStoryId ? '/api/stories/update' : '/api/stories/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { alert(j.error || '保存失败'); return; }
  $('dlgStoryEdit').close();
  await refreshState();
  renderAll();
};

/* ---------- 对话 ---------- */
async function refreshChat() {
  const r = await fetch('/api/chat');
  const chat = await r.json();
  $('log').innerHTML = '';
  chat.forEach(m => renderMsg(m, true));
  lastId = chat.length ? chat[chat.length - 1].id : '';
  markLastAssistant();
  $('log').scrollTop = $('log').scrollHeight;
}
function markLastAssistant() {
  const log = $('log');
  log.querySelectorAll('.msg.last-assistant').forEach(el => el.classList.remove('last-assistant'));
  const list = [...log.querySelectorAll('.msg:not(.me)')];
  const last = list[list.length - 1];
  if (last) last.classList.add('last-assistant');
}
function openImageViewer(src, label) {
  let v = $('imgViewer');
  if (!v) {
    v = document.createElement('div');
    v.id = 'imgViewer';
    v.className = 'img-viewer';
    v.setAttribute('role', 'dialog');
    v.setAttribute('aria-modal', 'true');
    v.setAttribute('aria-label', '查看图片');
    v.innerHTML = '<div class="iv-stage"><img alt="" draggable="false"></div><div class="iv-bar"><button type="button" class="iv-btn iv-out" title="缩小" aria-label="缩小">－</button><span class="iv-zoom" aria-hidden="true">100%</span><button type="button" class="iv-btn iv-in" title="放大" aria-label="放大">＋</button><button type="button" class="iv-btn iv-reset" title="还原" aria-label="还原到原始大小">1:1</button></div><button type="button" class="iv-close" title="关闭" aria-label="关闭大图">✕</button>';
    document.body.appendChild(v);
    const img = v.querySelector('img');
    const zoomLabel = v.querySelector('.iv-zoom');
    let z = 1, x = 0, y = 0, drag = null;
    const apply = () => {
      img.style.transform = 'translate(' + x + 'px, ' + y + 'px) scale(' + z + ')';
      zoomLabel.textContent = Math.round(z * 100) + '%';
      v.classList.toggle('zoomed', z > 1);
    };
    const setZoom = (nz, cx, cy) => {
      nz = Math.max(1, Math.min(5, nz));
      if (nz === z) return;
      const k = nz / z;
      x = cx == null ? x : cx - (cx - x) * k;
      y = cy == null ? y : cy - (cy - y) * k;
      z = nz;
      if (z === 1) { x = 0; y = 0; }
      apply();
    };
    const reset = () => { z = 1; x = 0; y = 0; apply(); };
    v._reset = reset;
    v.querySelector('.iv-in').onclick = e => { e.stopPropagation(); setZoom(z * 1.4); };
    v.querySelector('.iv-out').onclick = e => { e.stopPropagation(); setZoom(z / 1.4); };
    v.querySelector('.iv-reset').onclick = e => { e.stopPropagation(); reset(); };
    v.querySelector('.iv-close').onclick = e => { e.stopPropagation(); v.classList.remove('on'); reset(); };
    img.onclick = e => e.stopPropagation();
    img.ondblclick = e => { e.stopPropagation(); if (z > 1) reset(); else setZoom(2.2, e.clientX - innerWidth / 2, e.clientY - innerHeight / 2); };
    v.onclick = e => { if (e.target === v || e.target.classList.contains('iv-stage')) { v.classList.remove('on'); reset(); } };
    v.onwheel = e => { e.preventDefault(); const r = v.getBoundingClientRect(); setZoom(z * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2)); };
    img.onpointerdown = e => { if (z <= 1) return; e.preventDefault(); drag = { sx: e.clientX, sy: e.clientY, ox: x, oy: y }; try { img.setPointerCapture(e.pointerId); } catch {} };
    img.onpointermove = e => { if (!drag) return; x = drag.ox + (e.clientX - drag.sx); y = drag.oy + (e.clientY - drag.sy); apply(); };
    img.onpointerup = e => { drag = null; try { img.releasePointerCapture(e.pointerId); } catch {} };
    img.onpointercancel = () => { drag = null; };
    document.addEventListener('keydown', e => {
      if (!v.classList.contains('on')) return;
      if (e.key === 'Escape') { v.classList.remove('on'); reset(); }
      else if (e.key === '+' || e.key === '=') setZoom(z * 1.4);
      else if (e.key === '-') setZoom(z / 1.4);
      else if (e.key === '0') reset();
    });
  }
  if (v._reset) v._reset();
  const img = v.querySelector('img');
  img.src = src; img.alt = label || '照片';
  v.classList.add('on');
}
function renderMsg(m, suppressTts) {
  const log = $('log');
  if (m.ephemeral) {
    const d = document.createElement('div');
    d.className = 'sysnote';
    d.textContent = m.text;
    log.appendChild(d);
    return;
  }
  const w = document.createElement('div');
  w.className = 'msg' + (m.role === 'user' ? ' me' : '');
  w.dataset.msgId = m.id;
  if (log.querySelector(`[data-msg-id="${CSS.escape(m.id)}"]`)) return; // 去重
  const av = document.createElement('div');
  av.className = 'av';
  av.innerHTML = m.role === 'user' ? '你' : (S.look.avatar ? `<img src="${S.look.avatar}" alt="">` : esc((S.character.nickname || S.character.name || '她').slice(0, 1)));
  const b = document.createElement('div');
  const tag = m.type === 'proactive' ? ' · 主动消息' : m.type === 'gift' ? ' · 收下礼物' + (m.toneLabel ? ' · ' + m.toneLabel : '') : '';
  const isStickerOnly = m.type === 'sticker' && m.sticker;
  const hasImg = !!m.image;
  const hasVid = !!m.video;
  const imgHtml = hasImg ? `<img class="msg-img" src="${m.image}" alt="${esc(m.imageLabel || '照片')}" loading="lazy" title="点击查看大图">` : (hasVid ? `<video class="msg-img" src="${m.video}" controls playsinline muted loop preload="metadata" title="${esc(m.videoLabel || '视频')}" aria-label="${esc(m.videoLabel || '视频')}"></video>` : '');
  const bubbleHtml = m.sticker
    ? `<div class="bubble${isStickerOnly ? ' has-sticker' : ''}">${isStickerOnly ? '' : esc(m.text)}${m.sticker ? `<img class="sticker-img" src="${m.sticker}" alt="表情包">` : ''}${imgHtml}</div>`
    : `<div class="bubble${hasImg || hasVid ? ' has-img' : ''}">${esc(m.text)}${imgHtml}</div>`;
  const ops = `<div class="msg-ops">${m.role !== 'user' && m.text && !isStickerOnly ? '<button type="button" class="speak" aria-label="朗读这条消息">▶ 读</button>' : ''}${m.role !== 'user' ? '<button type="button" class="mop regen" title="换一条回复（重新生成）" aria-label="重新生成这条回复">🔄 重新生成</button>' : ''}<button type="button" class="mop edit" title="编辑这条消息" aria-label="编辑这条消息">✎</button><button type="button" class="mop del" title="删除这条消息" aria-label="删除这条消息">🗑</button></div>`;
  b.innerHTML = `<div class="who">${m.role === 'user' ? '你' : esc(S.character.nickname || S.character.name || '她')} · ${esc(m.at)}${tag}</div>${bubbleHtml}${ops}`;
  const imgEl = b.querySelector('img.msg-img');
  if (imgEl) imgEl.onclick = () => openImageViewer(m.image, m.imageLabel || '照片');
  const sp = b.querySelector('.speak');
  if (sp) sp.onclick = () => speak(m.text);
  const regen = b.querySelector('.regen');
  if (regen) regen.onclick = async () => {
    if (regen.disabled) return;
    regen.disabled = true; regen.textContent = '生成中…';
    try {
      const r = await fetch('/api/chat/regen', { method: 'POST' });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || '重新生成失败');
      await refreshChat();
    } catch (e) {
      alert(e.message);
      regen.disabled = false; regen.textContent = '🔄 重新生成';
    }
  };
  const edit = b.querySelector('.edit');
  if (edit) edit.onclick = () => startEditMsg(w, m, b);
  const del = b.querySelector('.del');
  if (del) del.onclick = async () => {
    if (!confirm('删除这条消息？')) return;
    const r = await fetch('/api/chat/del', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: m.id }) });
    if (r.ok) await refreshChat();
  };
  w.append(av, b);
  log.appendChild(w);
  if (m.role !== 'user') markLastAssistant();
  log.scrollTop = log.scrollHeight;
}
function startEditMsg(w, m, b) {
  if (b.querySelector('.edit-box')) return;
  const bubble = b.querySelector('.bubble');
  if (!bubble) return;
  const box = document.createElement('div');
  box.className = 'edit-box';
  box.innerHTML = `<textarea class="edit-ta" rows="3"></textarea><div class="edit-ops"><button type="button" class="small ghost edit-cancel">取消</button><button type="button" class="small primary edit-save">保存</button></div>`;
  const ta = box.querySelector('.edit-ta');
  ta.value = m.text || '';
  bubble.replaceWith(box);
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  box.querySelector('.edit-cancel').onclick = () => refreshChat();
  box.querySelector('.edit-save').onclick = async () => {
    const text = ta.value.trim();
    if (!text) { alert('内容不能为空'); return; }
    const r = await fetch('/api/chat/edit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: m.id, text }) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); alert(j.error || '保存失败'); return; }
    await refreshChat();
  };
}

/* 「正在发送」占位气泡 */
function renderPending(text) {
  const log = $('log');
  const w = document.createElement('div');
  w.id = 'pendingMsg';
  w.className = 'msg me';
  const av = document.createElement('div');
  av.className = 'av';
  av.textContent = '你';
  const b = document.createElement('div');
  b.innerHTML = `<div class="who">你 · 正在发送</div><div class="bubble">${esc(text)}</div>`;
  w.append(av, b);
  log.appendChild(w);
  log.scrollTop = log.scrollHeight;
}

$('form').onsubmit = async e => {
  e.preventDefault();
  const input = $('input');
  const t = input.value.trim();
  if (!t) {
    if (pendingSticker) { const s = pendingSticker; pendingSticker = null; renderPendingSticker(); await sendStickerOnly(s); }
    return;
  }
  if (navigator.onLine === false) { showToast('网络已断开，恢复后再发送'); return; }
  const sid = pendingSticker ? pendingSticker.id : null;
  input.value = '';
  pendingSticker = null;
  renderPendingSticker();
  const btn = $('sendBtn');
  btn.disabled = true; btn.textContent = '…';
  document.getElementById('pendingMsg')?.remove();
  renderPending(t);
  $('photoWrap').classList.add('thinking'); $('thinkingChip').hidden = false;
  try {
    const reqId = 'r' + Date.now() + Math.random().toString(36).slice(2, 8);
    const payload = Object.assign({ text: t, reqId }, sid ? { stickerId: sid } : {});
    let r = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        r = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        if (r.status === 502 || r.status === 503 || r.status === 504) {
          let serverErr = false;
          try { const j = await r.clone().json(); if (j && j.error) serverErr = true; } catch {}
          if (!serverErr && attempt < 2) { await new Promise(res => setTimeout(res, 700 * (attempt + 1))); continue; }
        }
        break;
      } catch (e) {
        if (attempt >= 2) throw e;
        await new Promise(res => setTimeout(res, 700 * (attempt + 1)));
      }
    }
    if (!r.ok) {
      let msg = '发送失败';
      try { const j = await r.json(); if (j && j.error) msg = j.error; } catch {}
      throw new Error(msg);
    }
    document.getElementById('pendingMsg')?.remove();
    $('photoWrap').classList.remove('thinking'); $('thinkingChip').hidden = true;
    await refreshState();
    renderAffection(); renderMems(); renderFollowups();
  } catch (err) {
    document.getElementById('pendingMsg')?.remove();
    $('photoWrap').classList.remove('thinking'); $('thinkingChip').hidden = true;
    await refreshChat().catch(() => {});
    if (isNetError(err)) {
      setOffline(true, '网络已断开，恢复后会自动重连…');
      if (!input.value.trim()) input.value = t;
      showToast('网络已断开，恢复后再发送');
    } else {
      alert('发送失败：' + err.message);
    }
  }
  btn.disabled = false; btn.textContent = '发送';
};
$('input').onkeydown = e => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('form').requestSubmit(); }
};

/* ---------- SSE 实时推送 ---------- */
function connectSSE() {
  const es = new EventSource('/api/events');
  es.onopen = () => setOffline(false);
  es.onerror = () => { setOffline(true, navigator.onLine === false ? '网络已断开，恢复后会自动重连…' : '连接中断，正在重连…'); };
  es.onmessage = ev => {
    const d = JSON.parse(ev.data);
    if (d.type === 'message') {
      document.getElementById('pendingMsg')?.remove();
      renderMsg(d.message);
      if (d.message.role === 'assistant' && !suppress && ttsAuto) speak(d.message.text);
      lastId = d.message.id;
    } else if (d.type === 'state') {
      S.affection = d.affection; S.stage = d.stage; S.mood = d.mood; renderAffection();
    } else if (d.type === 'chat') {
      refreshChat();
    } else if (d.type === 'memory') {
      refreshState().then(() => renderMems());
    } else if (d.type === 'look' && d.look) {
      S.look = d.look; renderBrand(); renderLook(); renderWardrobe();
    } else if (d.type === 'followups') {
      refreshState().then(() => renderFollowups());
    } else if (d.type === 'diary') {
      loadDiary();
    } else if (d.type === 'stickers') {
      refreshState().then(() => renderStickers());
    } else if (d.type === 'gallery') {
      refreshState().then(() => renderGallery());
    } else if (d.type === 'status') {
      refreshState().then(() => { renderNow(); applyChatBackground(); });
    } else if (d.type === 'scenes') {
      refreshState().then(() => { renderScenes(); renderNow(); applyChatBackground(); });
    } else if (d.type === 'story') {
      refreshState().then(() => { renderStories(); renderStoryBanner(); });
    } else if (d.type === 'media') {
      const j = d.job || {};
      if (j.status === 'failed') { document.getElementById('pendingMsg')?.remove(); if (j.source !== 'scene') alert('生成失败：' + (j.error || '未知错误')); }
      else if (j.status === 'cancelled') document.getElementById('pendingMsg')?.remove();
    } else if (d.type === 'reload') {
      location.reload();
    }
  };
}

/* ---------- 语音（Edge 神经语音，失败时回退浏览器语音） ---------- */
let currentAudio = null;
let speakSeq = 0;
function stopSpeaking() {
  speakSeq++;
  if (currentAudio) { try { currentAudio.pause(); } catch {} currentAudio = null; }
  try { if ('speechSynthesis' in window) speechSynthesis.cancel(); } catch {}
  photoWraps().forEach(w => w.classList.remove('speaking'));
}
let toastTimer = null;
function showToast(text) {
  let el = document.getElementById('toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); el.setAttribute('aria-atomic', 'true'); document.body.appendChild(el); }
  el.textContent = text;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 3600);
}
/* ---------- 断网提示与恢复 ---------- */
let offlineTimer = null;
function setOffline(on, text) {
  const bar = $('offlineBar');
  if (!bar) return;
  if (on) {
    bar.textContent = text || '网络已断开，恢复后会自动重连…';
    bar.hidden = false;
    if (!offlineTimer) offlineTimer = setInterval(checkRecovered, 4000);
  } else {
    bar.hidden = true;
    if (offlineTimer) { clearInterval(offlineTimer); offlineTimer = null; }
  }
}
async function checkRecovered() {
  try {
    const r = await fetch('/api/state', { cache: 'no-store' });
    if (r.ok) {
      setOffline(false);
      showToast('网络已恢复');
      refreshState().catch(() => {});
      refreshChat().catch(() => {});
    }
  } catch {}
}
function isNetError(e) {
  const m = String((e && e.message) || e || '');
  return (e && e.name === 'TypeError') || /Failed to fetch|NetworkError|Load failed|fetch failed|网络/i.test(m);
}
window.addEventListener('offline', () => setOffline(true, '网络已断开，恢复后会自动重连…'));
window.addEventListener('online', () => {
  setOffline(false);
  showToast('网络已恢复');
  refreshState().catch(() => {});
  refreshChat().catch(() => {});
});
if (navigator.onLine === false) setOffline(true, '网络已断开，恢复后会自动重连…');
let lastTtsToastAt = 0;
function ttsUnavailableToast() {
  const t = Date.now();
  if (t - lastTtsToastAt < 60000) return;
  lastTtsToastAt = t;
  showToast('语音暂时不可用，已只显示文字');
}
function speakLocal(text) {
  if (!('speechSynthesis' in window)) return false;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const v = speechSynthesis.getVoices().find(v => /zh[-_]/i.test(v.lang) && /female|女|Xiaoxiao|Xiaoyi/i.test(v.name)) || speechSynthesis.getVoices().find(v => /zh[-_]/i.test(v.lang));
    if (v) u.voice = v;
    u.lang = 'zh-CN';
    u.rate = 1.0;
    speechSynthesis.speak(u);
    return true;
  } catch { return false; }
}
async function speak(text) {
  stopSpeaking();
  const seq = speakSeq;
  const setSpeaking = on => photoWraps().forEach(w => w.classList.toggle('speaking', on));
  try {
    const r = await fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    if (!r.ok) throw new Error('tts ' + r.status);
    const blob = await r.blob();
    if (seq !== speakSeq) return; // 等音频期间已经被关掉/打断
    if (blob.size < 500) throw new Error('empty audio');
    const url = URL.createObjectURL(blob);
    const a = new Audio(url);
    currentAudio = a;
    setSpeaking(true);
    a.play().catch(() => { if (seq !== speakSeq) { URL.revokeObjectURL(url); return; } setSpeaking(false); URL.revokeObjectURL(url); if (!speakLocal(text)) ttsUnavailableToast(); });
    a.onended = () => { setSpeaking(false); if (currentAudio === a) currentAudio = null; URL.revokeObjectURL(url); };
  } catch {
    if (seq !== speakSeq) return;
    setSpeaking(false);
    if (!speakLocal(text)) ttsUnavailableToast();
  }
}
if ('speechSynthesis' in window) speechSynthesis.getVoices();
$('btnTts').onclick = () => {
  ttsAuto = !ttsAuto;
  localStorage.setItem('zx.tts', ttsAuto ? '1' : '0');
  if (!ttsAuto) stopSpeaking();
  renderAll();
};

/* ---------- 语音输入：原生桥（APK）→ 浏览器识别 → 录音上传 /api/asr 兜底 ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let BRIDGE = 'none';
try {
  if (window.ZhixiaNative && typeof window.ZhixiaNative.ping === 'function' && window.ZhixiaNative.ping() === 'zhixia-bridge') BRIDGE = 'ok';
  else if (window.ZhixiaNative) BRIDGE = 'old';
} catch { BRIDGE = 'err'; }
const NATIVE_VOICE = BRIDGE === 'ok';
const CAN_WEB_ASR = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && (window.AudioContext || window.webkitAudioContext));
const RECORD_BRIDGE = !!(window.ZhixiaNative && typeof window.ZhixiaNative.startRecord === 'function');
let recog = null, listening = false, nativeActive = false, nativeVoiceBase = '', nativeVoiceTimer = null, webRec = null, nativeRecording = false, nativeRecBase = '', nativeRecTimer = null;
const MIC_ERRORS = {
  'not-allowed': '没有麦克风权限：请在浏览器/系统设置里允许麦克风，或直接用文字输入',
  'service-not-allowed': '浏览器不允许语音识别：请直接用文字输入',
  'audio-capture': '没有检测到麦克风：请检查设备，或直接用文字输入',
  'no-speech': '没听清，再说一次，或直接打字',
  'network': '语音识别需要联网，网络不可用，请直接打字',
  'language-not-supported': '当前浏览器不支持中文语音识别，请直接打字',
  'unavailable': '这台手机没有可用的语音识别服务，请直接用文字输入',
  'busy': '语音识别正忙，请稍后再试',
  'client': '语音识别启动失败，请直接用文字输入',
  'server': '语音识别服务出错，请直接用文字输入',
  'timeout': '语音识别超时，请再试一次或直接打字',
  'unknown': '语音识别失败，请直接打字',
};
const VOICE_FALLBACK_CODES = ['unavailable', 'client', 'busy', 'server', 'network', 'language-not-supported', 'service-not-allowed'];
function clearNativeVoiceTimer() { if (nativeVoiceTimer) { clearTimeout(nativeVoiceTimer); nativeVoiceTimer = null; } }
function resetMic() { listening = false; nativeActive = false; clearNativeVoiceTimer(); $('btnMic').classList.remove('on'); $('btnMic').textContent = '🎤'; }
function encodePcm16(chunks, inRate, outRate = 16000) {
  let total = 0; for (const c of chunks) total += c.length;
  const all = new Float32Array(total); let off = 0;
  for (const c of chunks) { all.set(c, off); off += c.length; }
  const ratio = inRate / outRate;
  const outLen = Math.max(0, Math.floor(all.length / ratio));
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const idx = i * ratio; const i0 = Math.floor(idx); const i1 = Math.min(i0 + 1, all.length - 1); const frac = idx - i0;
    const s = all[i0] * (1 - frac) + all[i1] * frac;
    const v = Math.max(-1, Math.min(1, s));
    out[i] = v < 0 ? v * 0x8000 : v * 0x7FFF;
  }
  const bytes = new Uint8Array(out.buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function clearNativeRecTimer() { if (nativeRecTimer) { clearTimeout(nativeRecTimer); nativeRecTimer = null; } }
function startNativeRecord(hint) {
  if (nativeRecording) return;
  resetMic();
  nativeRecording = true;
  nativeRecBase = $('input').value;
  listening = true; $('btnMic').classList.add('on'); $('btnMic').textContent = '⏹';
  if (hint) showToast(hint);
  clearNativeRecTimer();
  nativeRecTimer = setTimeout(() => {
    if (nativeRecording) { nativeRecording = false; clearNativeRecTimer(); resetMic(); showToast('录音没有响应，请直接用文字输入'); }
  }, 2000);
  try { window.ZhixiaNative.startRecord(); } catch { nativeRecording = false; resetMic(); showToast('录音启动失败，请直接用文字输入'); }
}
function stopNativeRecord() {
  if (!nativeRecording) return;
  nativeRecording = false;
  clearNativeRecTimer();
  resetMic();
  showToast('正在识别…');
  try { window.ZhixiaNative.stopRecord(); } catch { showToast('录音结束失败，请直接用文字输入'); }
}
window.onNativeRecStart = () => { if (nativeRecording) clearNativeRecTimer(); };
window.onNativeRecDone = (b64, rate) => {
  if (!b64) { showToast('没听清，再说一次，或直接打字'); return; }
  fetch('/api/asr', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pcm: b64, rate: rate || 16000 }) })
    .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || ('识别失败 ' + r.status)); return j; })
    .then(j => {
      const t = String(j.text || '').trim();
      if (!t) { showToast('没听清，再说一次，或直接打字'); return; }
      $('input').value = (nativeRecBase ? nativeRecBase + ' ' : '') + t;
      showToast('识别好了');
    })
    .catch(e => { if (isNetError(e)) setOffline(true, '网络已断开，恢复后会自动重连…'); showToast('语音识别失败：' + ((e && e.message) || '网络错误') + '，请直接用文字输入'); });
};
window.onNativeRecError = msg => {
  nativeRecording = false;
  clearNativeRecTimer();
  resetMic();
  const m = String(msg || '');
  if (m === 'not-allowed') showToast('没有麦克风权限：请在系统设置里允许麦克风，或直接用文字输入');
  else if (m === '录音太短') showToast('录音太短，请再试一次或直接打字');
  else showToast('录音失败（' + (m || '未知错误') + '），请直接用文字输入');
};
async function startWebAsr(hint) {
  if (webRec) return;
  resetMic();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const chunks = [];
    proc.onaudioprocess = ev => { chunks.push(new Float32Array(ev.inputBuffer.getChannelData(0))); };
    src.connect(proc); proc.connect(ctx.destination);
    const rec = { ctx, src, proc, stream, chunks, base: $('input').value, rate: ctx.sampleRate, timer: null };
    webRec = rec;
    listening = true; $('btnMic').classList.add('on'); $('btnMic').textContent = '⏹';
    if (hint) showToast(hint);
    rec.timer = setTimeout(() => { if (webRec === rec) stopWebAsr(); }, 20000);
  } catch (e) {
    resetMic();
    if (RECORD_BRIDGE) { startNativeRecord('网页录音不可用，改用原生录音：说完再点一次'); return; }
    showToast('无法打开麦克风：' + ((e && e.message) || '请检查权限') + '，或直接用文字输入');
  }
}
function stopWebAsr() {
  const rec = webRec;
  if (!rec) return;
  webRec = null;
  clearTimeout(rec.timer);
  try { rec.proc.disconnect(); } catch {}
  try { rec.src.disconnect(); } catch {}
  try { rec.stream.getTracks().forEach(t => t.stop()); } catch {}
  try { rec.ctx.close(); } catch {}
  resetMic();
  const total = rec.chunks.reduce((n, c) => n + c.length, 0);
  if (total < rec.rate * 0.3) { showToast('录音太短，请再试一次或直接打字'); return; }
  showToast('正在识别…');
  const pcm = encodePcm16(rec.chunks, rec.rate, 16000);
  fetch('/api/asr', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pcm, rate: 16000 }) })
    .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || ('识别失败 ' + r.status)); return j; })
    .then(j => {
      const t = String(j.text || '').trim();
      if (!t) { showToast('没听清，再说一次，或直接打字'); return; }
      $('input').value = (rec.base ? rec.base + ' ' : '') + t;
      showToast('识别好了');
    })
    .catch(e => showToast('语音识别失败：' + ((e && e.message) || '网络错误') + '，请直接用文字输入'));
}
window.onNativeVoiceStart = () => {
  if (!nativeActive) return;
  clearNativeVoiceTimer();
  nativeVoiceTimer = setTimeout(() => {
    if (listening && nativeActive) { resetMic(); showToast(MIC_ERRORS['timeout']); }
  }, 60000);
};
window.onNativeVoiceResult = (text, isFinal) => {
  if (!listening || !nativeActive) return;
  clearNativeVoiceTimer();
  $('input').value = (nativeVoiceBase ? nativeVoiceBase + ' ' : '') + (text || '');
  if (isFinal) resetMic();
};
window.onNativeVoiceError = code => {
  if (!nativeActive) return;
  const raw = String(code || '');
  const base = raw.split(':')[0];
  const detail = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1) : '';
  resetMic();
  if (VOICE_FALLBACK_CODES.includes(base)) {
    if (RECORD_BRIDGE) { startNativeRecord('系统语音识别不可用，改用录音识别：说完再点一次'); return; }
    if (CAN_WEB_ASR) { startWebAsr('系统语音识别不可用，改用录音识别：说完再点一次'); return; }
  }
  showToast((MIC_ERRORS[base] || '语音识别失败，请直接打字') + (detail ? '（错误码 ' + detail + '）' : ''));
};
window.onNativeVoiceEnd = () => { if (nativeActive) resetMic(); };
$('btnMic').hidden = false;
$('btnMic').onclick = () => {
  if (listening) {
    if (webRec) { stopWebAsr(); return; }
    if (nativeRecording) { stopNativeRecord(); return; }
    if (nativeActive) { try { window.ZhixiaNative.stopVoiceInput(); } catch {} resetMic(); return; }
    if (recog) { try { recog.stop(); } catch {} resetMic(); }
    return;
  }
  if (NATIVE_VOICE) {
    nativeActive = true;
    nativeVoiceBase = $('input').value;
    listening = true; $('btnMic').classList.add('on'); $('btnMic').textContent = '⏹';
    clearNativeVoiceTimer();
    nativeVoiceTimer = setTimeout(() => {
      if (listening && nativeActive) {
        resetMic();
        if (RECORD_BRIDGE) startNativeRecord('原生语音没有响应，改用录音识别：说完再点一次');
        else if (CAN_WEB_ASR) startWebAsr('原生语音没有响应，改用录音识别：说完再点一次');
        else showToast('语音输入没有响应，请直接用文字输入（桥接无响应）');
      }
    }, 1500);
    try { window.ZhixiaNative.startVoiceInput(); } catch { resetMic(); showToast('语音输入启动失败，请直接用文字输入'); }
    return;
  }
  if (BRIDGE === 'old' || BRIDGE === 'err') {
    if (RECORD_BRIDGE) { startNativeRecord('App 版本较旧，改用录音识别：说完再点一次'); return; }
    if (CAN_WEB_ASR) { startWebAsr('App 版本较旧，改用录音识别：说完再点一次'); return; }
    showToast('当前 App 版本过旧，请安装新版 APK 后再用语音输入');
    return;
  }
  if (!SR && RECORD_BRIDGE) { startNativeRecord('请说话，说完再点一次'); return; }
  if (SR) {
    try {
      recog = new SR();
      recog.lang = 'zh-CN';
      recog.interimResults = true;
      recog.continuous = false;
      const base = $('input').value;
      let started = false;
      listening = true; $('btnMic').classList.add('on'); $('btnMic').textContent = '⏹';
      setTimeout(() => {
        if (listening && !started) {
          try { recog.stop(); } catch {}
          resetMic();
          if (CAN_WEB_ASR) startWebAsr('浏览器识别没有响应，改用录音识别：说完再点一次');
          else showToast('语音输入没有响应，请直接用文字输入（浏览器识别无响应）');
        }
      }, 2500);
      recog.onstart = () => { started = true; };
      recog.onresult = ev => {
        let txt = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) txt += ev.results[i][0].transcript;
        $('input').value = (base ? base + ' ' : '') + txt;
      };
      recog.onend = () => resetMic();
      recog.onnomatch = () => { resetMic(); showToast(MIC_ERRORS['no-speech']); };
      recog.onerror = ev => {
        const code = (ev && ev.error) || '';
        if (code === 'aborted') return;
        resetMic();
        if (['service-not-allowed', 'language-not-supported', 'network'].includes(code) && CAN_WEB_ASR) {
          startWebAsr('浏览器语音识别不可用，改用录音识别：说完再点一次');
          return;
        }
        showToast(MIC_ERRORS[code] || '语音识别失败，请直接打字');
      };
      recog.start();
    } catch {
      resetMic();
      if (CAN_WEB_ASR) startWebAsr('浏览器识别启动失败，改用录音识别：说完再点一次');
      else showToast('语音输入启动失败，请直接用文字输入');
    }
    return;
  }
  if (CAN_WEB_ASR) { startWebAsr('请说话，说完再点一次'); return; }
  showToast('当前浏览器不支持语音输入，请直接用文字输入');
};
function renderClientInfo() {
  const el = $('clientInfo');
  if (!el) return;
  if (BRIDGE === 'ok') {
    let v = '', ready = '';
    try { v = window.ZhixiaNative.version ? window.ZhixiaNative.version() : ''; } catch {}
    try { ready = window.ZhixiaNative.voiceReady && window.ZhixiaNative.voiceReady() ? '系统语音识别可用' : '系统语音识别不可用'; } catch {}
    el.textContent = '客户端：Android App ' + (v || '?') + ' · 语音桥正常' + (ready ? ' · ' + ready : '') + (RECORD_BRIDGE ? ' · 原生录音可用' : (CAN_WEB_ASR ? ' · 网页录音可用' : ' · 录音不可用'));
  } else if (BRIDGE === 'old') el.textContent = '客户端：Android App 旧版（语音桥不可用，请安装新版 APK）' + (RECORD_BRIDGE ? ' · 原生录音可用' : (CAN_WEB_ASR ? ' · 网页录音可用' : ''));
  else if (BRIDGE === 'err') el.textContent = '客户端：Android App（语音桥异常，请安装新版 APK）' + (RECORD_BRIDGE ? ' · 原生录音可用' : (CAN_WEB_ASR ? ' · 网页录音可用' : ''));
  else el.textContent = '客户端：浏览器（网页版）' + (CAN_WEB_ASR ? ' · 录音识别可用' : '');
}
renderClientInfo();

/* ---------- 记忆（权重 / 置顶 / 淡化） ---------- */
function stars(n) { return '★'.repeat(n) + '☆'.repeat(5 - n); }
const MEM_TIERS = [
  { key: 'core', label: '核心记忆', hint: '置顶或 4~5 星 · 永远记得' },
  { key: 'important', label: '重要记忆', hint: '3 星 · 会记很久' },
  { key: 'daily', label: '日常记忆', hint: '1~2 星 · 慢慢会淡' },
];
function memTierOf(m) {
  if (m.tier) return m.tier;
  if (m.pinned || (m.weight || 3) >= 4) return 'core';
  if ((m.weight || 3) === 3) return 'important';
  return 'daily';
}
function renderMems() {
  const box = $('memList');
  box.innerHTML = '';
  const mems = S.memories || [];
  if (!mems.length) { box.innerHTML = '<p class="hint">还没有记忆。聊几句关于你的事，或点「重新抽取」。</p>'; return; }
  const groups = { core: [], important: [], daily: [] };
  mems.forEach(m => groups[memTierOf(m)].push(m));
  MEM_TIERS.forEach(t => {
    const list = groups[t.key];
    if (!list.length) return;
    list.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.weight || 3) - (a.weight || 3) || String(b.created || '').localeCompare(String(a.created || '')));
    const head = document.createElement('div');
    head.className = 'mem-group';
    head.innerHTML = `<b>${t.label}</b><span class="sub">${list.length} 条 · ${t.hint}</span>`;
    box.appendChild(head);
    list.forEach(m => {
      const d = document.createElement('div');
      d.className = 'mem' + (m.on === false ? ' off' : '') + (m.pinned ? ' pinned' : '');
      const w = m.weight || 3;
      d.innerHTML = `<div><span class="tag">${esc(m.tag)}</span>${m.pinned ? '<span class="tag pin">置顶</span>' : ''}${m.faded ? '<span class="tag faded">已淡化</span>' : ''}<span class="sub">${esc((m.created || '').slice(0, 10))} · ${esc(m.source || '')}</span></div>
        <div class="txt">${esc(m.text)}</div>
        <div class="ops">
          <button data-a="pin" title="置顶的记忆不会淡化，且优先进入她的上下文">${m.pinned ? '取消置顶' : '置顶'}</button>
          <button type="button" data-a="w" title="重要度（点一下升一星，5 星后回到 1 星）" aria-label="重要度 ${w} 星，点一下升一星">${stars(w)}</button>
          <button data-a="t">${m.on === false ? '启用' : '关掉'}</button>
          <button data-a="d">删除</button>
        </div>`;
      d.querySelector('[data-a=pin]').onclick = async () => { await fetch('/api/memory/pin/' + m.id, { method: 'POST' }); await refreshState(); renderMems(); };
      d.querySelector('[data-a=w]').onclick = async () => {
        const next = (w % 5) + 1;
        await fetch('/api/memory/weight', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: m.id, weight: next }) });
        await refreshState(); renderMems();
      };
      d.querySelector('[data-a=t]').onclick = async () => { await fetch('/api/memory/toggle/' + m.id, { method: 'POST' }); await refreshState(); renderMems(); };
      d.querySelector('[data-a=d]').onclick = async () => { await fetch('/api/memory/del/' + m.id, { method: 'POST' }); await refreshState(); renderMems(); };
      box.appendChild(d);
    });
  });
}
$('btnRescan').onclick = async () => {
  const r = await fetch('/api/memory/rescan', { method: 'POST' });
  const d = await r.json();
  alert(d.added ? '新增 ' + d.added + ' 条记忆' : '没有抽到新记忆');
  await refreshState(); renderMems();
};
$('btnAddMem').onclick = async () => {
  const v = prompt('一条记忆，例如「喜好：手冲浅烘」');
  if (!v) return;
  await fetch('/api/memory/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tag: '手动', text: v }) });
  await refreshState(); renderMems();
};

/* ---------- 她记着的事（跟进） ---------- */
function fmtDue(iso) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function renderFollowups() {
  const box = $('followList');
  const list = (S.followups || []).slice().sort((a, b) => {
    const ai = a.kind === 'important' ? 0 : 1, bi = b.kind === 'important' ? 0 : 1;
    if (ai !== bi) return ai - bi;
    if (ai === 0) return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    return new Date(a.dueAt) - new Date(b.dueAt);
  });
  const open = list.filter(f => !f.done);
  $('followBadge').hidden = !open.length;
  $('followBadge').textContent = open.length;
  box.innerHTML = '';
  if (!list.length) { box.innerHTML = '<p class="hint">还没有记着的事。你聊天时提到「明天面试」「下周三开会」这类安排，她会自动记下来，到时间主动问你；每聊 12 轮，她还会把其中重要的事记到这里。</p>'; return; }
  list.forEach(f => {
    const important = f.kind === 'important';
    const d = document.createElement('div');
    d.className = 'mem follow' + (f.done ? ' off' : '') + (important ? ' important' : '');
    const status = f.done ? '已了结' : important ? '记着' : f.asked ? '已问过' : '到点会问';
    const meta = important ? `重要度 ${'★'.repeat(f.importance || 3)} · ${esc((f.createdAt || '').slice(0, 10))}` : esc(fmtDue(f.dueAt));
    d.innerHTML = `<div><span class="tag${important ? ' pin' : ''}">${status}</span><span class="sub">${meta}</span></div>
      <div class="txt">${esc(f.text)}</div>
      <div class="ops">${f.done ? '' : '<button data-a="done">了结</button>'}<button data-a="del">删除</button></div>`;
    const done = d.querySelector('[data-a=done]');
    if (done) done.onclick = async () => { await fetch('/api/followup/done/' + f.id, { method: 'POST' }); await refreshState(); renderFollowups(); };
    d.querySelector('[data-a=del]').onclick = async () => { await fetch('/api/followup/del/' + f.id, { method: 'POST' }); await refreshState(); renderFollowups(); };
    box.appendChild(d);
  });
}
$('btnAddFollow').onclick = async () => {
  const text = prompt('她该记着什么事？例如「明天上午十点面试」');
  if (!text) return;
  await fetch('/api/followup/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
  await refreshState(); renderFollowups();
};

/* ---------- 她的日记 ---------- */
async function loadDiary() {
  try { diaryCache = await (await fetch('/api/diary')).json(); } catch { diaryCache = []; }
  renderDiary();
  renderDiaryModal();
}
function renderDiary() {
  const box = $('diaryList');
  if (!box) return;
  box.innerHTML = '';
  if (!diaryCache.length) { box.innerHTML = '<p class="hint">她还没有写过日记。每晚她会自己写一篇，你也可以随时点上面的按钮让她根据聊天写一篇。</p>'; return; }
  diaryCache.slice().reverse().forEach(e => box.appendChild(diaryCard(e)));
}
function diaryCard(e) {
  const d = document.createElement('div');
  d.className = 'mem diary';
  const t = e.createdAt ? new Date(e.createdAt) : null;
  const time = t ? `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}` : '';
  d.innerHTML = `<div><span class="tag">${esc(e.date)}${time ? ' ' + time : ''}</span><span class="sub">${esc(e.mood || '')}</span></div>
    <div class="txt">${esc(e.text)}</div>
    <div class="ops"><button type="button" data-a="read">▶ 读给我听</button></div>`;
  d.querySelector('[data-a=read]').onclick = () => speak(e.text);
  return d;
}
function renderDiaryModal() {
  const box = $('diaryModalList');
  if (!box) return;
  box.innerHTML = '';
  if (!diaryCache.length) { box.innerHTML = '<p class="hint">还没有日记。</p>'; return; }
  diaryCache.slice().reverse().forEach(e => box.appendChild(diaryCard(e)));
}
async function writeDiaryNow() {
  const btn = $('btnWriteDiary'); if (btn) { btn.disabled = true; btn.textContent = '她在写…'; }
  const btn2 = $('diaryWriteBtn'); if (btn2) { btn2.disabled = true; btn2.textContent = '她在写…'; }
  try {
    const r = await fetch('/api/diary/generate', { method: 'POST' });
    const d = await r.json();
    if (!r.ok) alert(d.error || '写日记失败');
    if (d.diary) diaryCache = d.diary;
    renderDiary(); renderDiaryModal();
  } catch {}
  if (btn) { btn.disabled = false; btn.textContent = '根据聊天写一篇日记'; }
  if (btn2) { btn2.disabled = false; btn2.textContent = '根据聊天写一篇日记'; }
}
$('btnWriteDiary').onclick = writeDiaryNow;
$('diaryWriteBtn').onclick = writeDiaryNow;
$('btnDiary').onclick = async () => { await loadDiary(); $('dlgDiary').showModal(); };
$('diaryClose').onclick = () => $('dlgDiary').close();

/* ---------- 礼物 ---------- */
function renderGifts() {
  const box = $('giftGrid');
  box.innerHTML = '';
  const today = new Date().toISOString().slice(0, 10);
  (S.giftCatalog || []).forEach(g => {
    const sent = (S.gifts || []).some(x => x.id === g.id && x.date === today);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'gift' + (sent ? ' sent' : '');
    b.disabled = sent;
    b.innerHTML = `<span class="gemoji">${g.emoji}</span><b>${esc(g.label)}</b><small>${esc(g.desc)}</small><em>${sent ? '今天已送过' : '好感 +' + g.affection}</em>`;
    b.onclick = async () => {
      b.disabled = true;
      const r = await fetch('/api/gift', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: g.id }) });
      const j = await r.json();
      if (!r.ok) { alert(j.error || '送礼失败'); b.disabled = false; return; }
      $('dlgGift').close();
      await refreshState(); renderAffection(); renderGifts();
    };
    box.appendChild(b);
  });
}
$('btnGift').onclick = () => { renderGifts(); $('dlgGift').showModal(); };
$('giftClose').onclick = () => $('dlgGift').close();

/* ---------- 右侧标签页 ---------- */
document.querySelectorAll('.tab').forEach(t => {
  t.setAttribute('aria-selected', t.classList.contains('on') ? 'true' : 'false');
  t.onclick = () => {
    document.querySelectorAll('.tab').forEach(x => { const on = x === t; x.classList.toggle('on', on); x.setAttribute('aria-selected', on ? 'true' : 'false'); });
    document.querySelectorAll('.tab-body').forEach(b => { b.hidden = b.id !== 'tab-' + t.dataset.tab; });
  };
});

/* ---------- 手机端抽屉 ---------- */
function closeDrawers() {
  $('lookPanel').classList.remove('open');
  $('memPanel').classList.remove('open');
  $('drawerBackdrop').classList.remove('show');
}
function toggleDrawer(which) {
  const panel = which === 'look' ? $('lookPanel') : $('memPanel');
  const other = which === 'look' ? $('memPanel') : $('lookPanel');
  const willOpen = !panel.classList.contains('open');
  other.classList.remove('open');
  panel.classList.toggle('open', willOpen);
  $('drawerBackdrop').classList.toggle('show', willOpen);
}
$('btnLookMobile').onclick = () => toggleDrawer('look');
$('btnMemMobile').onclick = () => toggleDrawer('mem');
$('closeLook').onclick = closeDrawers;
$('closeMem').onclick = closeDrawers;
$('drawerBackdrop').onclick = closeDrawers;

/* ---------- 深色模式 ---------- */
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $('btnTheme').textContent = theme === 'dark' ? '☀️' : '🌙';
}
$('btnTheme').onclick = () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('zx.theme', next);
  applyTheme(next);
};
$('btnThemeInSettings').onclick = () => $('btnTheme').click();

/* ---------- 形象 ---------- */
async function setLook(payload) {
  const r = await fetch('/api/look', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const d = await r.json();
  S.look = d.look;
  renderBrand(); renderLook();
}
let pickMode = 'photo';
const MAX_VIDEO = 30 * 1024 * 1024;
function readDataURL(file) {
  return new Promise((res, rej) => {
    const rd = new FileReader();
    rd.onload = () => res(rd.result);
    rd.onerror = () => rej(new Error('读取文件失败'));
    rd.readAsDataURL(file);
  });
}
$('btnPhotoUp').onclick = () => { pickMode = 'photo'; $('imgPick').click(); };
$('btnAvatarUp').onclick = () => { pickMode = 'avatar'; $('imgPick').click(); };
$('imgPick').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  if (f.type.startsWith('video/')) {
    if (pickMode === 'avatar') { alert('头像请用图片；视频可以用作形象照或衣橱造型。'); e.target.value = ''; return; }
    if (f.size > MAX_VIDEO) { alert('视频太大了，请控制在 30MB 以内。'); e.target.value = ''; return; }
    const dataUrl = await readDataURL(f);
    await setLook({ photo: dataUrl });
  } else {
    const dataUrl = await shrink(f, 768);
    await setLook({ [pickMode]: dataUrl });
    if (pickMode === 'avatar') await refreshChat();
  }
  e.target.value = '';
};

/* ---- 新衣服：选图/视频 → 填名字描述 → 挂进衣橱 ---- */
let pendingOutfitImg = '';
let replaceOutfitId = '';
let editingOutfitId = '';
function openOutfitEdit(o) {
  editingOutfitId = o.id;
  pendingOutfitImg = '';
  const vid = o.kind === 'video' || isVideo(o.file);
  $('outfitPreview').innerHTML = vid
    ? `<video src="${o.file}" autoplay muted loop playsinline></video>`
    : `<img src="${o.file}" alt="造型预览">`;
  $('outfitTitle').textContent = '编辑造型';
  $('outfitLabel').value = o.label || '';
  $('outfitDesc').value = o.desc || '';
  $('outfitSave').textContent = '保存修改';
  $('dlgOutfit').showModal();
  $('outfitLabel').focus();
}
$('btnAddOutfit').onclick = () => { replaceOutfitId = ''; editingOutfitId = ''; $('outfitFile').click(); };
$('outfitFile').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  const isVid = f.type.startsWith('video/');
  if (isVid && f.size > MAX_VIDEO) { alert('视频太大了，请控制在 30MB 以内。'); e.target.value = ''; replaceOutfitId = ''; return; }
  const dataUrl = isVid ? await readDataURL(f) : await shrink(f, 900);
  e.target.value = '';
  if (replaceOutfitId) {
    const id = replaceOutfitId; replaceOutfitId = '';
    const r = await fetch('/api/wardrobe/replace', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, image: dataUrl }) });
    const j = await r.json();
    if (!r.ok) { alert(j.error || '更换失败'); return; }
    if (j.look) { S.look = j.look; renderLook(); renderWardrobe(); }
    return;
  }
  pendingOutfitImg = dataUrl;
  editingOutfitId = '';
  $('outfitPreview').innerHTML = isVid
    ? `<video src="${pendingOutfitImg}" autoplay muted loop playsinline></video>`
    : `<img src="${pendingOutfitImg}" alt="造型预览">`;
  $('outfitTitle').textContent = '放进衣橱';
  $('outfitSave').textContent = '挂进衣橱并换上';
  $('outfitLabel').value = '';
  $('outfitDesc').value = '';
  $('dlgOutfit').showModal();
  $('outfitLabel').focus();
};
$('outfitCancel').onclick = () => { $('dlgOutfit').close(); pendingOutfitImg = ''; editingOutfitId = ''; };
$('outfitSave').onclick = async () => {
  const label = $('outfitLabel').value.trim() || '新造型';
  const desc = $('outfitDesc').value.trim();
  if (editingOutfitId) {
    const id = editingOutfitId;
    const r = await fetch('/api/wardrobe/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, label, desc }) });
    const j = await r.json();
    if (!r.ok) { alert(j.error || '保存失败'); return; }
    if (j.look) { S.look = j.look; renderLook(); renderWardrobe(); }
    $('dlgOutfit').close();
    editingOutfitId = '';
    return;
  }
  if (!pendingOutfitImg) return;
  const r = await fetch('/api/wardrobe/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: pendingOutfitImg, label, desc }) });
  const j = await r.json();
  if (j.look) { S.look = j.look; renderLook(); renderWardrobe(); }
  $('dlgOutfit').close();
  pendingOutfitImg = '';
};
function shrink(file, max) {
  return new Promise(res => {
    const rd = new FileReader();
    rd.onload = () => {
      const im = new Image();
      im.onload = () => {
        const s = Math.min(1, max / Math.max(im.width, im.height));
        const c = document.createElement('canvas');
        c.width = im.width * s; c.height = im.height * s;
        c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
        res(c.toDataURL('image/jpeg', 0.85));
      };
      im.src = rd.result;
    };
    rd.readAsDataURL(file);
  });
}

/* ---------- 设置 ---------- */
let voiceCatalog = [];
let voiceEngine = { alive: false, starting: false, installed: false, error: '' };
let previewAudio = null;
async function loadVoices() {
  try {
    const r = await fetch('/api/tts/voices');
    const d = await r.json();
    voiceCatalog = d.voices || [];
    voiceEngine = d.engine || voiceEngine;
  } catch { voiceCatalog = []; }
  const sel = $('cfgVoice');
  const keep = sel.value;
  sel.innerHTML = '';
  const groups = {};
  voiceCatalog.forEach(v => { (groups[v.group] = groups[v.group] || []).push(v); });
  Object.keys(groups).forEach(g => {
    const og = document.createElement('optgroup');
    og.label = g;
    groups[g].forEach(v => {
      const o = document.createElement('option');
      o.value = v.id;
      o.textContent = v.label;
      og.appendChild(o);
    });
    sel.appendChild(og);
  });
  if (keep && voiceCatalog.some(v => v.id === keep)) sel.value = keep;
  renderCustomVoices();
}
function renderCustomVoices() {
  const box = $('customVoiceList');
  if (!box) return;
  const list = voiceCatalog.filter(v => v.engine === 'gpt-sovits');
  box.innerHTML = '';
  if (!list.length) {
    box.innerHTML = '<p class="hint" style="margin:0 0 8px">还没有自定义声音。上传一段 3~10 秒的清晰人声，就能让她用这个声音说话。</p>';
    return;
  }
  list.forEach(v => {
    const d = document.createElement('div');
    d.className = 'cv-item' + ($('cfgVoice').value === v.id ? ' on' : '');
    d.innerHTML = `<div class="cv-main"><b>${esc(v.label)}</b><span class="sub">${esc(v.desc || '')}</span></div><button type="button" class="small cv-use">选用</button><button type="button" class="small cv-del" title="删除" aria-label="删除这个自定义声音">✕</button>`;
    d.querySelector('.cv-use').onclick = () => { $('cfgVoice').value = v.id; updateVoiceDesc(); renderCustomVoices(); };
    d.querySelector('.cv-del').onclick = async () => {
      if (!confirm('删除自定义声音「' + v.label + '」？')) return;
      const id = v.id.replace(/^custom:/, '');
      const r = await fetch('/api/voices/del', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
      if (r.ok) { await loadVoices(); updateVoiceDesc(); }
      else alert('删除失败');
    };
    box.appendChild(d);
  });
}
function updateVoiceDesc() {
  const v = voiceCatalog.find(x => x.id === $('cfgVoice').value);
  $('voiceDesc').textContent = v ? (v.desc || '') : '';
  renderCustomVoices();
}
function fmtSigned(n, unit) { return (n >= 0 ? '+' : '') + n + unit; }
function syncVoiceLabels() {
  $('rateVal').textContent = fmtSigned(+$('cfgRate').value, '%');
  $('pitchVal').textContent = fmtSigned(+$('cfgPitch').value, 'Hz');
}
$('cfgVoice').onchange = updateVoiceDesc;
$('cfgRate').oninput = syncVoiceLabels;
$('cfgPitch').oninput = syncVoiceLabels;
$('btnVoicePreview').onclick = async () => {
  const btn = $('btnVoicePreview');
  if (previewAudio) { previewAudio.pause(); previewAudio = null; }
  const isCustom = $('cfgVoice').value.startsWith('custom:');
  btn.disabled = true; btn.textContent = isCustom ? '克隆合成中…' : '合成中…';
  try {
    const r = await fetch('/api/tts/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ voice: $('cfgVoice').value, rate: fmtSigned(+$('cfgRate').value, '%'), pitch: fmtSigned(+($('cfgPitch').value || 0), 'Hz') }) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || ('试听失败 ' + r.status)); }
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    previewAudio = new Audio(url);
    previewAudio.onended = () => URL.revokeObjectURL(url);
    await previewAudio.play();
  } catch (err) { alert(err.message); }
  btn.disabled = false; btn.textContent = '▶ 试听';
};
$('btnVoiceUpload').onclick = async () => {
  const file = $('voiceFile').files[0];
  const status = $('voiceUploadStatus');
  if (!file) { alert('先选一个音频文件'); return; }
  if (file.size > 30 * 1024 * 1024) { alert('音频太大了，请控制在 30MB 以内'); return; }
  const btn = $('btnVoiceUpload');
  btn.disabled = true; btn.textContent = '处理中…';
  status.textContent = '正在上传音频…';
  try {
    const audio = await new Promise((resolve, reject) => {
      const rd = new FileReader();
      rd.onload = () => resolve(rd.result);
      rd.onerror = () => reject(new Error('读取文件失败'));
      rd.readAsDataURL(file);
    });
    status.textContent = $('voicePromptText').value.trim() ? '正在转码并生成克隆声音…' : '正在转码并识别参考音频文字（首次需下载识别模型，可能要 1~2 分钟）…';
    const r = await fetch('/api/voices/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ audio, name: $('voiceName').value.trim(), promptText: $('voicePromptText').value.trim() }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || ('上传失败 ' + r.status));
    await loadVoices();
    $('cfgVoice').value = d.voice.id;
    updateVoiceDesc();
    $('voiceFile').value = ''; $('voiceName').value = ''; $('voicePromptText').value = '';
    status.textContent = d.asrError
      ? '已生成「' + d.voice.name + '」，但自动识别文字失败（' + d.asrError.slice(0, 60) + '），建议重新上传并手动填写参考文字。点「试听」试试效果。'
      : '已生成「' + d.voice.name + '」（' + (d.voice.duration || '?') + ' 秒，参考文字：' + (d.voice.promptText || '无') + '）。点「试听」听听效果，记得点「保存」。';
  } catch (err) {
    status.textContent = '失败：' + err.message;
  }
  btn.disabled = false; btn.textContent = '上传并生成克隆声音';
};
/* ---------- 日程设定 ---------- */
function schedRowHTML(e = {}) {
  return `<div class="sched-row">
    <input type="time" class="sc-from" value="${esc(e.from || '')}">
    <span class="sc-sep">→</span>
    <input type="time" class="sc-to" value="${esc(e.to || '')}">
    <input type="text" class="sc-text" value="${esc(e.text || '')}" placeholder="她此刻在做什么" maxlength="120">
    <button type="button" class="sc-del ghost small" title="删除这条" aria-label="删除这条日程">✕</button>
  </div>`;
}
function bindSchedDel() {
  document.querySelectorAll('#schedList .sc-del').forEach(b => { b.onclick = () => b.closest('.sched-row').remove(); });
}
function renderSchedule(list) {
  const box = $('schedList');
  const arr = Array.isArray(list) ? list : [];
  box.innerHTML = arr.map(schedRowHTML).join('') || '<p class="hint">（还没有日程条目，点「＋ 加一条」或「填入通用模板」）</p>';
  bindSchedDel();
}
function collectSchedule() {
  return [...document.querySelectorAll('#schedList .sched-row')].map(r => ({
    from: r.querySelector('.sc-from').value,
    to: r.querySelector('.sc-to').value,
    text: r.querySelector('.sc-text').value.trim(),
  })).filter(e => e.from && e.to && e.text);
}
$('btnSchedAdd').onclick = () => {
  const box = $('schedList');
  const rows = [...box.querySelectorAll('.sched-row')];
  if (!rows.length) box.innerHTML = '';
  let from = '09:00', to = '12:00';
  if (rows.length) {
    const lastTo = rows[rows.length - 1].querySelector('.sc-to').value || '12:00';
    const [h, m] = lastTo.split(':').map(Number);
    from = lastTo;
    const nh = (h + 2) % 24;
    to = String(nh).padStart(2, '0') + ':' + String(m || 0).padStart(2, '0');
  }
  box.insertAdjacentHTML('beforeend', schedRowHTML({ from, to, text: '' }));
  bindSchedDel();
  const last = box.lastElementChild;
  if (last) last.querySelector('.sc-text').focus();
};
$('btnSchedTemplate').onclick = () => {
  renderSchedule(S.scheduleTemplate || []);
};
/* 设置菜单手风琴：每个 h3 分组变成可折叠的一节，只展开选中的那一节 */
function initSettingsAccordion() {
  const dlg = $('dlgSettings');
  if (!dlg || dlg.dataset.accInit === '1') return;
  dlg.dataset.accInit = '1';
  const secs = [];
  dlg.querySelectorAll('.dlg-grid > .col').forEach(col => {
    let body = null;
    for (const el of [...col.children]) {
      if (el.tagName === 'H3') {
        const sec = document.createElement('section');
        sec.className = 'set-sec';
        body = document.createElement('div');
        body.className = 'set-sec-body';
        el.classList.add('set-sec-head');
        el.setAttribute('role', 'button');
        el.setAttribute('tabindex', '0');
        el.setAttribute('aria-expanded', 'false');
        el.replaceWith(sec);
        sec.appendChild(el);
        sec.appendChild(body);
        secs.push({ sec, head: el, body });
      } else if (body) {
        body.appendChild(el);
      }
    }
  });
  const open = (target) => {
    secs.forEach(s => {
      const on = s === target;
      s.sec.classList.toggle('open', on);
      s.body.hidden = !on;
      s.head.setAttribute('aria-expanded', on ? 'true' : 'false');
    });
  };
  secs.forEach(s => {
    const toggle = () => open(s.sec.classList.contains('open') ? null : s);
    s.head.onclick = toggle;
    s.head.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } };
  });
  open(secs[0] || null);
}
initSettingsAccordion();
$('btnSettings').onclick = async () => {
  const st = S;
  if (!voiceCatalog.length) await loadVoices();
  $('cfgEndpoint').value = st.endpoint || 'https://dashscope.aliyuncs.com/compatible-mode/v1';
  $('cfgKey').value = '';
  $('cfgKey').placeholder = st.hasKey ? '已保存（留空不修改）' : 'sk-… 或 智谱的 key';
  $('cfgModel').value = st.model || 'qwen-plus';
  $('cfgContext').value = st.contextCount || 16;
  const intimacyMin = st.intimacyMin || 80;
  const affNow = Math.round(st.affection || 0);
  $('cfgIntimacy').checked = !!st.intimacyMode;
  $('cfgIntimacy').disabled = !st.intimacyMode && affNow < intimacyMin;
  if ($('intimacyHint')) $('intimacyHint').textContent = `仅对成年角色生效。亲密度达到 ${intimacyMin} 才能开启（当前 ${affNow}/100${st.intimacyMode ? '，已开启' : ''}）。开启后她在亲密对话里会更主动、更直白，平时也会更放松地表达喜欢；关闭则保持克制风格。`;
  $('cfgAutoOutfit').checked = (st.autoOutfit || {}).enabled !== false;
  const md = st.media || {};
  $('cfgMediaEnabled').checked = md.enabled !== false;
  $('cfgMediaProvider').value = md.provider === 'openai' ? 'openai' : 'mock';
  $('cfgMediaEndpoint').value = md.endpoint || '';
  $('cfgMediaKey').value = '';
  $('cfgMediaKey').placeholder = md.hasKey ? '已保存（留空不修改）' : 'sk-… 或你的生图接口 Key';
  $('cfgMediaModel').value = md.model || '';
  $('cfgMediaVideoModel').value = md.videoModel || '';
  const sm = st.sceneMedia || {};
  $('cfgScenePhoto').checked = sm.enabled !== false;
  $('cfgScenePhotoChance').value = sm.chance === undefined ? 35 : sm.chance;
  loadAutoBackups();
  const ca = st.chatAffection || {};
  $('cfgChatAff').checked = ca.enabled !== false;
  $('cfgChatAffStep').value = ca.step || 1;
  $('cfgChatAffCap').value = ca.dailyCap === undefined ? 20 : ca.dailyCap;
  $('cfgProactive').checked = st.proactive.enabled;
  $('cfgMorning').value = st.proactive.morningHour;
  $('cfgNight').value = st.proactive.nightHour;
  $('cfgSilent').value = st.proactive.silentHours;
  $('cfgName').value = st.character.name;
  $('cfgNick').value = st.character.nickname;
  $('cfgPersona').value = st.character.persona;
  $('cfgPersonality').value = st.character.personality || '';
  $('cfgScenario').value = st.character.scenario || '';
  $('cfgSpeech').value = st.character.speechStyle || '';
  $('cfgExamples').value = st.character.examples || '';
  $('cfgRole').value = st.character.role || '';
  $('cfgRelation').value = st.character.relationship || '';
  $('cfgCallUser').value = st.character.callUser || '';
  $('cfgBirthday').value = st.character.birthday || '';
  $('cfgHeight').value = st.character.height || '';
  $('cfgCity').value = st.character.city || '';
  $('cfgTimezone').value = st.character.timezone || '';
  $('cfgLikes').value = st.character.likes || '';
  $('cfgDislikes').value = st.character.dislikes || '';
  $('cfgRules').value = st.character.rules || '';
  loadTtsPanel();
  loadBackupHint();
  renderSchedule(st.schedule || []);
  $('schedNow').textContent = st.activity ? '当前时段她正在：' + st.activity : '';
  $('cfgAccessPw').value = '';
  $('cfgAccessPw').placeholder = st.hasPassword ? '已设置（留空保持不变）' : '未设置';
  if ($('btnLogout')) $('btnLogout').hidden = !st.hasPassword;
  $('accessPwHint').textContent = st.hasPassword ? '已启用访问密码：打开网页需要先输入密码（手机 App 里输入一次后会记住）。' : '设置后打开网页需要先输入密码（手机 App 里输入一次后会记住）。';
  const tts = st.tts || {};
  if (tts.voice) $('cfgVoice').value = tts.voice;
  $('cfgRate').value = parseInt(String(tts.rate || '+8%').replace('%', '')) || 0;
  $('cfgPitch').value = parseInt(String(tts.pitch || '+0Hz').replace('Hz', '')) || 0;
  syncVoiceLabels(); updateVoiceDesc();
  $('llmTestResult').textContent = '';
  $('dlgSettings').showModal();
};
$('btnLlmTest').onclick = async () => {
  const btn = $('btnLlmTest');
  const out = $('llmTestResult');
  btn.disabled = true; btn.textContent = '测试中…';
  out.style.color = 'var(--muted)'; out.textContent = '正在连接模型接口…';
  try {
    const r = await fetch('/api/llm/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: $('cfgEndpoint').value.trim(), key: $('cfgKey').value.trim(), model: $('cfgModel').value.trim() }) });
    const j = await r.json();
    if (j.ok) {
      out.style.color = '#2e7d32';
      out.textContent = `✅ 连接成功（${j.latency} ms）` + (j.reply ? `，模型回复：${j.reply}` : '') + (j.noKey ? '（未填 Key，免 Key 接口可直接用）' : '');
    } else {
      out.style.color = '#c0392b';
      out.textContent = '❌ ' + (j.error || '连接失败');
    }
  } catch (err) {
    out.style.color = '#c0392b';
    out.textContent = '❌ 测试失败：' + err.message;
  }
  btn.disabled = false; btn.textContent = '🔌 测试连接';
};
$('cfgCancel').onclick = () => $('dlgSettings').close();
$('cfgSave').onclick = async () => {
  const payload = {
    character: {
      name: $('cfgName').value, nickname: $('cfgNick').value, persona: $('cfgPersona').value,
      personality: $('cfgPersonality').value, scenario: $('cfgScenario').value,
      speechStyle: $('cfgSpeech').value, examples: $('cfgExamples').value,
      role: $('cfgRole').value, relationship: $('cfgRelation').value, callUser: $('cfgCallUser').value,
      birthday: $('cfgBirthday').value, height: $('cfgHeight').value, city: $('cfgCity').value, timezone: $('cfgTimezone').value,
      likes: $('cfgLikes').value, dislikes: $('cfgDislikes').value, rules: $('cfgRules').value,
      schedule: collectSchedule(),
    },
    proactive: { enabled: $('cfgProactive').checked, morningHour: +$('cfgMorning').value, nightHour: +$('cfgNight').value, silentHours: +$('cfgSilent').value },
    tts: { voice: $('cfgVoice').value, rate: fmtSigned(+$('cfgRate').value, '%'), pitch: fmtSigned(+($('cfgPitch').value || 0), 'Hz') },
    contextCount: Math.max(2, Math.min(100, parseInt($('cfgContext').value) || 16)),
    intimacyMode: $('cfgIntimacy').checked,
    autoOutfit: { enabled: $('cfgAutoOutfit').checked },
    sceneMedia: { enabled: $('cfgScenePhoto').checked, chance: Math.max(0, Math.min(100, parseInt($('cfgScenePhotoChance').value, 10) || 0)) },
    media: { enabled: $('cfgMediaEnabled').checked, provider: $('cfgMediaProvider').value, endpoint: $('cfgMediaEndpoint').value.trim(), model: $('cfgMediaModel').value.trim(), videoModel: $('cfgMediaVideoModel').value.trim() },
    chatAffection: { enabled: $('cfgChatAff').checked, step: Math.max(1, Math.min(5, parseInt($('cfgChatAffStep').value) || 1)), dailyCap: Math.max(0, Math.min(100, parseInt($('cfgChatAffCap').value) || 0)) },
  };
  const key = $('cfgKey').value.trim();
  const endpoint = $('cfgEndpoint').value.trim() || 'https://dashscope.aliyuncs.com/compatible-mode/v1';
  payload.api = { model: $('cfgModel').value.trim() || 'qwen-plus', endpoint };
  if (key) payload.api.key = key;
  const mediaKey = $('cfgMediaKey').value.trim();
  if (mediaKey) payload.media.key = mediaKey;
  const newPw = $('cfgAccessPw').value.trim();
  if (newPw) payload.accessPassword = newPw;
  const r = await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { alert(j.error || '保存失败'); return; }
  if (newPw) $('cfgAccessPw').value = '';
  $('dlgSettings').close();
  await refreshState(); renderAll();
};
if ($('btnClearLlmKey')) $('btnClearLlmKey').onclick = async () => {
  if (!confirm('清除已保存的大模型 API Key？')) return;
  const r = await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ api: { clearKey: true } }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { alert(j.error || '清除失败'); return; }
  await refreshState();
  $('cfgKey').value = '';
  $('cfgKey').placeholder = 'sk-… 或 智谱的 key';
  alert('已清除 API Key');
};
if ($('btnClearMediaKey')) $('btnClearMediaKey').onclick = async () => {
  if (!confirm('清除已保存的生图接口 Key？')) return;
  const r = await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ media: { clearKey: true } }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { alert(j.error || '清除失败'); return; }
  await refreshState();
  $('cfgMediaKey').value = '';
  $('cfgMediaKey').placeholder = 'sk-… 或你的生图接口 Key';
  alert('已清除生图接口 Key');
};
if ($('btnLogout')) $('btnLogout').onclick = async () => {
  if (!confirm('退出登录？当前设备需要重新输入访问密码。')) return;
  await fetch('/api/logout', { method: 'POST' });
  location.reload();
};
$('btnClearAccessPw').onclick = async () => {
  if (!confirm('清除访问密码？清除后任何知道网址的人都能直接打开。')) return;
  await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accessPassword: '' }) });
  $('cfgAccessPw').value = '';
  $('cfgAccessPw').placeholder = '未设置';
  $('accessPwHint').textContent = '访问密码已清除。';
  await refreshState();
};

/* ---------- 角色书（世界书） ---------- */
function wbEntryHTML(e = {}) {
  const keys = Array.isArray(e.keys) ? e.keys.join('，') : '';
  const sec = Array.isArray(e.secondaryKeys) ? e.secondaryKeys.join('，') : '';
  return `<div class="wb-entry">
    <div class="wb-head">
      <input type="text" class="wb-comment" placeholder="备注 / 标题（可选）" value="${esc(e.comment || '')}" maxlength="60">
      <label class="chk"><input type="checkbox" class="wb-enabled"${e.enabled === false ? '' : ' checked'}> 启用</label>
      <label class="chk"><input type="checkbox" class="wb-constant"${e.constant ? ' checked' : ''}> 常驻</label>
      <button type="button" class="wb-del ghost small">删除</button>
    </div>
    <div class="wb-grid">
      <label>关键词（逗号分隔，任一命中即触发）<input type="text" class="wb-keys" value="${esc(keys)}" placeholder="例如：咖啡，店里，豆子"></label>
      <label>次要关键词（可选，需同时命中其一）<input type="text" class="wb-sec" value="${esc(sec)}" placeholder="例如：豆子"></label>
    </div>
    <label>注入内容<textarea class="wb-text" rows="2" placeholder="关键词命中时才会塞给模型的一段设定">${esc(e.text || '')}</textarea></label>
    <div class="wb-opts">
      <label class="inline">优先级 <input type="number" class="wb-pri" min="1" max="9" value="${e.priority || 6}"></label>
      <label class="inline">顺序 <input type="number" class="wb-order" min="-1000" max="1000" value="${e.order === undefined ? 100 : e.order}"></label>
      <label class="inline">扫描深度 <input type="number" class="wb-depth" min="0" max="20" value="${e.depth === undefined ? 2 : e.depth}"></label>
      <label class="inline">位置 <select class="wb-pos"><option value="after"${e.position === 'before' ? '' : ' selected'}>人设之后</option><option value="before"${e.position === 'before' ? ' selected' : ''}>人设之前</option></select></label>
      <label class="chk"><input type="checkbox" class="wb-cs"${e.caseSensitive ? ' checked' : ''}> 区分大小写</label>
    </div>
  </div>`;
}
function bindWbDel() {
  document.querySelectorAll('#wbList .wb-del').forEach(btn => { btn.onclick = () => btn.closest('.wb-entry').remove(); });
}
function renderBook(book) {
  $('wbName').value = book.name || '世界书';
  const list = book.entries || [];
  $('wbList').innerHTML = list.map(wbEntryHTML).join('') || '<p class="hint">（空角色书：点「＋ 加一条」写第一条设定，关键词出现在对话里时才会注入）</p>';
  bindWbDel();
}
function collectBook() {
  const entries = [...document.querySelectorAll('#wbList .wb-entry')].map(el => ({
    comment: el.querySelector('.wb-comment').value.trim(),
    enabled: el.querySelector('.wb-enabled').checked,
    constant: el.querySelector('.wb-constant').checked,
    keys: el.querySelector('.wb-keys').value.split(/[,，、]/).map(s => s.trim()).filter(Boolean),
    secondaryKeys: el.querySelector('.wb-sec').value.split(/[,，、]/).map(s => s.trim()).filter(Boolean),
    text: el.querySelector('.wb-text').value.trim(),
    priority: Math.max(1, Math.min(9, parseInt(el.querySelector('.wb-pri').value) || 6)),
    order: parseInt(el.querySelector('.wb-order').value) || 0,
    depth: Math.max(0, Math.min(20, parseInt(el.querySelector('.wb-depth').value) || 0)),
    position: el.querySelector('.wb-pos').value === 'before' ? 'before' : 'after',
    caseSensitive: el.querySelector('.wb-cs').checked,
  })).filter(e => e.text && (e.keys.length || e.constant));
  return { name: $('wbName').value.trim() || '世界书', entries };
}
async function openBook() {
  $('wbMsg').textContent = '';
  try {
    const r = await fetch('/api/worldbook');
    renderBook(await r.json());
  } catch (e) { $('wbMsg').textContent = '读取失败：' + e.message; }
  $('dlgBook').showModal();
}
$('btnOpenBook').onclick = openBook;
$('wbClose').onclick = () => $('dlgBook').close();
$('btnWbAdd').onclick = () => {
  const box = $('wbList');
  if (!box.querySelector('.wb-entry')) box.innerHTML = '';
  box.insertAdjacentHTML('beforeend', wbEntryHTML({}));
  bindWbDel();
  const last = box.lastElementChild;
  if (last) last.querySelector('.wb-keys').focus();
};
$('btnWbSave').onclick = async () => {
  try {
    const r = await fetch('/api/worldbook', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(collectBook()) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || '保存失败');
    renderBook(j.worldbook);
    $('wbMsg').textContent = '已保存 ' + j.worldbook.entries.length + ' 条';
  } catch (e) { $('wbMsg').textContent = '保存失败：' + e.message; }
};
$('btnWbImport').onclick = () => $('wbImportFile').click();
$('wbImportFile').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const doc = JSON.parse(await f.text());
    const r = await fetch('/api/worldbook/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ doc, mode: 'merge' }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || '导入失败');
    renderBook(j.worldbook);
    $('wbMsg').textContent = '已导入并合并，共 ' + j.worldbook.entries.length + ' 条';
  } catch (err) { $('wbMsg').textContent = '导入失败：' + err.message; }
  e.target.value = '';
};
$('btnWbExport').onclick = async () => {
  try {
    const r = await fetch('/api/worldbook/export?format=st');
    const j = await r.json();
    const blob = new Blob([JSON.stringify(j, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (j.name || 'worldbook') + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    $('wbMsg').textContent = '已导出（酒馆 World Info 格式，可直接导入 SillyTavern）';
  } catch (e) { $('wbMsg').textContent = '导出失败：' + e.message; }
};

/* ---------- 角色卡 ---------- */
const CARD_SELF_KEYS = ['陌生人', '日常', '只两人时', '生气时'];
const CARD_ADDR_KEYS = ['0-25', '25-45', '45-65', '65-85', '85-100'];
function renderCard(c) {
  $('cardSelf').innerHTML = CARD_SELF_KEYS.map(k => `<div><label>${k}</label><input type="text" id="sc_${k}" value="${esc((c.selfCall || {})[k] || '')}"></div>`).join('');
  $('cardAddr').innerHTML = CARD_ADDR_KEYS.map(k => `<div><label>好感 ${k}</label><input type="text" id="ad_${k}" value="${esc((c.address || {})[k] || '')}"></div>`).join('');
  $('c_catch').value = (c.catchphrase || []).join('\n');
  $('c_gest').value = (c.gestures || []).join('\n');
  $('c_never').value = (c.neverSay || []).join('\n');
  $('c_care').value = c.careStyle || '';
  $('c_line').value = c.bottomLine || '';
  $('c_inti').value = c.intimate || '';
}
function collectCard() {
  const selfCall = {}, address = {};
  CARD_SELF_KEYS.forEach(k => { selfCall[k] = $('sc_' + k).value.trim(); });
  CARD_ADDR_KEYS.forEach(k => { address[k] = $('ad_' + k).value.trim(); });
  const lines = id => $(id).value.split('\n').map(s => s.trim()).filter(Boolean);
  return {
    selfCall, address, catchphrase: lines('c_catch'), gestures: lines('c_gest'), neverSay: lines('c_never'),
    careStyle: $('c_care').value.trim(), bottomLine: $('c_line').value.trim(), intimate: $('c_inti').value.trim(),
  };
}
async function openCard() {
  $('cardMsg').textContent = '';
  try {
    const r = await fetch('/api/card');
    renderCard(await r.json());
  } catch (e) { $('cardMsg').textContent = '读取失败：' + e.message; }
  $('dlgCard').showModal();
}
$('btnOpenCard').onclick = openCard;
$('cardClose').onclick = () => $('dlgCard').close();
$('btnCardSave').onclick = async () => {
  try {
    const r = await fetch('/api/card', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(collectCard()) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || '保存失败');
    renderCard(j.card);
    $('cardMsg').textContent = '已保存';
  } catch (e) { $('cardMsg').textContent = '保存失败：' + e.message; }
};
$('btnCardGen').onclick = async () => {
  if (!confirm('会让模型按当前人设重写这张卡，覆盖现有内容。继续？')) return;
  $('cardMsg').textContent = '生成中…';
  try {
    const r = await fetch('/api/enhance/card/generate', { method: 'POST' });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || '生成失败');
    renderCard(j.card);
    $('cardMsg').textContent = '已按人设重写并保存';
  } catch (e) { $('cardMsg').textContent = '生成失败：' + e.message; }
};

/* ---------- 存档 ---------- */
$('btnExport').onclick = () => { window.location.href = '/api/export'; };
$('btnImport').onclick = () => $('importFile').click();
$('importFile').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    const r = await fetch('/api/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    if (!r.ok) throw new Error('导入失败');
    alert('导入成功，页面将刷新。');
    location.reload();
  } catch (err) { alert('导入失败：' + err.message); }
  e.target.value = '';
};

/* ---------- 完整备份（zip，含图片/视频/语音） ---------- */
let backupZipData = '';
let backupZipSize = 0;
async function loadBackupHint() {
  const el = $('backupHint');
  if (!el) return;
  try {
    const r = await fetch('/api/backup/log');
    const j = await r.json();
    const last = (j.log || [])[0];
    const base = '把角色资料、聊天、记忆、相册、衣橱、场景、语音参考音频打包成一个 zip 下载；导入时可以选择覆盖当前角色或新建一个角色。';
    el.textContent = last ? base + ` 上次${last.kind === 'export' ? '导出' : '导入'}：${new Date(last.at).toLocaleString('zh-CN', { hour12: false })}（${(last.size / 1024 / 1024).toFixed(1)} MB）` : base;
  } catch {}
}
if ($('btnBackupExport')) $('btnBackupExport').onclick = () => { window.location.href = '/api/backup/export'; };
async function loadAutoBackups() {
  try {
    const j = await (await fetch('/api/backups')).json();
    const list = j.backups || [];
    const hint = $('autoBackupHint');
    if (hint) hint.textContent = list.length
      ? ('已有 ' + list.length + ' 份自动备份，最近：' + list[0].name.replace(/^backup-/, '').replace(/\.zip$/, '') + '（' + Math.max(1, Math.round(list[0].size / 1024)) + ' KB）')
      : '还没有自动备份，点「立即备份」生成一份。';
  } catch {}
}
if ($('btnBackupNow')) $('btnBackupNow').onclick = async () => {
  const r = await fetch('/api/backups/create', { method: 'POST' });
  const j = await r.json();
  if (!r.ok) { alert(j.error || '备份失败'); return; }
  await loadAutoBackups();
  alert('已备份：' + j.backup.name);
};
if ($('btnBackupRestore')) $('btnBackupRestore').onclick = async () => {
  if (!confirm('用最近一份自动备份恢复？当前未备份的改动会被覆盖。')) return;
  const r = await fetch('/api/backups/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
  const j = await r.json();
  if (!r.ok) { alert(j.error || '恢复失败'); return; }
  alert('已恢复：' + j.name + '（' + j.restored + ' 个文件），页面将刷新');
  location.reload();
};
if ($('btnMediaGen')) $('btnMediaGen').onclick = async () => {
  const prompt = window.prompt('想让她画什么？（例如：雨天的咖啡店窗边）');
  if (!prompt || !prompt.trim()) return;
  const r = await fetch('/api/media/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'image', prompt: prompt.trim() }) });
  const j = await r.json();
  if (!r.ok) { alert(j.error || '下单失败'); return; }
  renderPending('（正在画：' + prompt.trim().slice(0, 30) + '）');
};
if ($('btnBackupImport')) $('btnBackupImport').onclick = () => $('backupFile').click();
if ($('backupFile')) $('backupFile').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (!/\.zip$/i.test(f.name) && f.type !== 'application/zip') { alert('请选择 zip 备份文件'); return; }
  if (f.size > 60 * 1024 * 1024) { alert('备份文件太大了（上限约 60MB）'); return; }
  try {
    backupZipData = await readDataURL(f);
    backupZipSize = f.size;
    $('backupImportInfo').textContent = `已选择「${f.name}」（${(f.size / 1024 / 1024).toFixed(1)} MB）。要覆盖当前角色，还是导入成一个新角色？`;
    $('dlgBackupImport').showModal();
  } catch { alert('读取备份文件失败'); }
};
async function doBackupImport(mode) {
  if (!backupZipData) return;
  $('dlgBackupImport').close();
  const btn = $('btnBackupImport');
  if (btn) { btn.disabled = true; btn.textContent = '导入中…'; }
  try {
    const r = await fetch('/api/backup/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ zip: backupZipData, mode, size: backupZipSize }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || '导入失败');
    alert(mode === 'overwrite' ? '已覆盖当前角色，页面将刷新。' : `已导入为新角色「${j.name || ''}」，页面将刷新。`);
    location.reload();
  } catch (err) {
    alert('导入失败：' + err.message);
    if (btn) { btn.disabled = false; btn.textContent = '⬆ 导入完整备份'; }
  }
}
if ($('btnBackupOverwrite')) $('btnBackupOverwrite').onclick = () => doBackupImport('overwrite');
if ($('btnBackupNew')) $('btnBackupNew').onclick = () => doBackupImport('new');
if ($('btnBackupCancel')) $('btnBackupCancel').onclick = () => { backupZipData = ''; $('dlgBackupImport').close(); };

/* ---------- 相处规则模板 ---------- */
const RULES_TEMPLATE = `1. 称呼：平时叫我「{{user}}」，撒娇或生气时可以换称呼。
2. 说话：中文口语，简短自然，像微信聊天，一般 1~3 句；不写大段旁白，不跳出角色，不提「作为 AI」。
3. 情绪：开心就笑，不开心就直说，不要一味顺着我；有不同意见直接讲。
4. 关心：记得我提过的事，合适的时候自然提起，不要像查户口一样追问。
5. 边界：我说停或不舒服的时候立刻停下；不编造没发生过的事。
6. 语音：开启语音时先发完整文字，再附语音。`;
if ($('btnRulesTemplate')) $('btnRulesTemplate').onclick = () => {
  const ta = $('cfgRules');
  if (ta.value.trim() && !confirm('用模板替换现在的相处规则？')) return;
  ta.value = RULES_TEMPLATE;
  ta.focus();
};

/* ---------- 试听台：生成记录 + 参数预设 ---------- */
let ttsClipsCache = [];
let ttsPresetsCache = [];
function ttsVoiceLabel(id) {
  const v = (voiceCatalog || []).find(x => x.id === id);
  return v ? v.label : (id || '');
}
function renderTtsPanel() {
  const pbox = $('ttsPresetList');
  if (pbox) {
    if (!ttsPresetsCache.length) pbox.innerHTML = '<p class="hint" style="margin:2px 0 6px">还没有预设。调好音色/语速/音调后点「💾 存为预设」。</p>';
    else {
      pbox.innerHTML = '';
      ttsPresetsCache.forEach(p => {
        const d = document.createElement('div');
        d.className = 'tts-item';
        d.innerHTML = `<div class="tts-main"><b>${esc(p.name)}</b><span class="sub">${esc(ttsVoiceLabel(p.voice))} · ${esc(p.rate || '')} · ${esc(p.pitch || '')}</span></div><div class="tts-ops"><button type="button" class="tts-apply small">套用</button><button type="button" class="tts-del small ghost" aria-label="删除这个预设">✕</button></div>`;
        d.querySelector('.tts-apply').onclick = () => {
          if (p.voice) $('cfgVoice').value = p.voice;
          $('cfgRate').value = parseInt(String(p.rate || '+0%').replace('%', '')) || 0;
          $('cfgPitch').value = parseInt(String(p.pitch || '+0Hz').replace('Hz', '')) || 0;
          if (p.text) $('ttsText').value = p.text;
          syncVoiceLabels(); updateVoiceDesc();
        };
        d.querySelector('.tts-del').onclick = async () => {
          const r = await fetch('/api/tts/presets/del', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: p.id }) });
          const j = await r.json().catch(() => ({}));
          if (j.presets) { ttsPresetsCache = j.presets; renderTtsPanel(); }
        };
        pbox.appendChild(d);
      });
    }
  }
  const cbox = $('ttsClipList');
  if (cbox) {
    if (!ttsClipsCache.length) cbox.innerHTML = '<p class="hint" style="margin:2px 0 6px">还没有生成记录。写一句话点「🎙 生成语音」试试。</p>';
    else {
      cbox.innerHTML = '';
      ttsClipsCache.forEach(c => {
        const d = document.createElement('div');
        d.className = 'tts-item';
        const t = c.at ? new Date(c.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
        d.innerHTML = `<div class="tts-main"><b>${esc(c.text.slice(0, 24))}${c.text.length > 24 ? '…' : ''}</b><span class="sub">${esc(ttsVoiceLabel(c.voice))} · ${esc(t)}</span></div><div class="tts-ops"><button type="button" class="tts-play small" aria-label="试听这条语音">▶</button><a class="tts-dl small" href="/api/tts/clip/${encodeURIComponent(c.id)}" download="tts-${esc(c.id)}.${esc(c.ext || 'mp3')}" aria-label="下载这条语音">⬇</a><button type="button" class="tts-del small ghost" aria-label="删除这条生成记录">✕</button></div>`;
        d.querySelector('.tts-play').onclick = () => {
          const pl = $('ttsPlayer');
          pl.hidden = false; pl.src = '/api/tts/clip/' + encodeURIComponent(c.id); pl.play().catch(() => {});
        };
        d.querySelector('.tts-del').onclick = async () => {
          const r = await fetch('/api/tts/clips/del', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: c.id }) });
          const j = await r.json().catch(() => ({}));
          if (j.clips) { ttsClipsCache = j.clips; renderTtsPanel(); }
        };
        cbox.appendChild(d);
      });
    }
  }
}
async function loadTtsPanel() {
  try {
    const [a, b] = await Promise.all([fetch('/api/tts/clips').then(r => r.json()), fetch('/api/tts/presets').then(r => r.json())]);
    ttsClipsCache = a.clips || [];
    ttsPresetsCache = b.presets || [];
  } catch { ttsClipsCache = []; ttsPresetsCache = []; }
  renderTtsPanel();
}
if ($('btnTtsGen')) $('btnTtsGen').onclick = async () => {
  const text = $('ttsText').value.trim();
  if (!text) { alert('写点要她说的内容'); $('ttsText').focus(); return; }
  const btn = $('btnTtsGen');
  btn.disabled = true; btn.textContent = '合成中…';
  try {
    const r = await fetch('/api/tts/clip', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, voice: $('cfgVoice').value, rate: fmtSigned(+$('cfgRate').value, '%'), pitch: fmtSigned(+($('cfgPitch').value || 0), 'Hz') }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || '生成失败');
    ttsClipsCache = j.clips || [];
    renderTtsPanel();
    const pl = $('ttsPlayer');
    pl.hidden = false; pl.src = '/api/tts/clip/' + encodeURIComponent(j.clip.id); pl.play().catch(() => {});
  } catch (err) { alert('生成失败：' + err.message); }
  btn.disabled = false; btn.textContent = '🎙 生成语音';
};
if ($('btnTtsPresetSave')) $('btnTtsPresetSave').onclick = async () => {
  const name = prompt('预设名字（比如：温柔慢速）', '预设');
  if (name === null) return;
  const r = await fetch('/api/tts/presets/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, voice: $('cfgVoice').value, rate: fmtSigned(+$('cfgRate').value, '%'), pitch: fmtSigned(+($('cfgPitch').value || 0), 'Hz'), text: $('ttsText').value.trim() }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { alert(j.error || '保存失败'); return; }
  ttsPresetsCache = j.presets || [];
  renderTtsPanel();
};

/* ---------- 多角色切换 ---------- */
let avatarTargetId = '';
function renderCharList() {
  const box = $('charList');
  box.innerHTML = '';
  (S.characters || []).forEach(c => {
    const d = document.createElement('div');
    d.className = 'char-item' + (c.active ? ' on' : '');
    d.innerHTML = `<div class="ci-av"><img src="${c.avatar || ''}" alt=""></div><button type="button" class="ci-main" aria-label="切换到角色「${esc(c.name)}」${c.active ? '（当前）' : ''}"><b>${esc(c.name)}${c.nickname ? ' · ' + esc(c.nickname) : ''}</b><span class="sub">${c.lastText ? esc(c.lastText) : '还没有聊过'}</span></button><span class="ci-meta">${esc(c.stage)} ${c.affection}</span><button type="button" class="ci-cam" title="更换头像" aria-label="更换「${esc(c.name)}」的头像">📷</button>${c.active ? '' : `<button type="button" class="ci-del" title="删除角色" aria-label="删除角色「${esc(c.name)}」">✕</button>`}`;
    d.onclick = async e => {
      if (e.target.classList.contains('ci-del') || e.target.classList.contains('ci-cam')) return;
      if (c.active) { $('dlgChars').close(); return; }
      await fetch('/api/characters/switch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: c.id }) });
      location.reload();
    };
    const cam = d.querySelector('.ci-cam');
    cam.onclick = e => { e.stopPropagation(); avatarTargetId = c.id; $('charAvatarFile').click(); };
    const del = d.querySelector('.ci-del');
    if (del) del.onclick = async e => {
      e.stopPropagation();
      if (!confirm(`删除角色「${c.name}」？她的聊天记录、记忆、日记都会被删除，无法恢复。`)) return;
      const r = await fetch('/api/characters/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: c.id }) });
      const j = await r.json();
      if (!r.ok) { alert(j.error || '删除失败'); return; }
      await refreshState(); renderCharList();
    };
    box.appendChild(d);
  });
}
$('charAvatarFile').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  if (f.type.startsWith('video/')) { alert('头像请用图片'); e.target.value = ''; return; }
  const dataUrl = await shrink(f, 512);
  const r = await fetch('/api/characters/avatar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: avatarTargetId, image: dataUrl }) });
  const j = await r.json();
  e.target.value = '';
  if (!r.ok) { alert(j.error || '更换失败'); return; }
  await refreshState();
  renderCharList(); renderBrand();
  if (avatarTargetId === S.activeId) await refreshChat();
};
$('brandBtn').onclick = async () => { await refreshState(); renderCharList(); $('dlgChars').showModal(); };
$('brandBtn').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('brandBtn').click(); } };
$('charClose').onclick = () => $('dlgChars').close();
let pendingNewAvatar = '';
$('charNewBtn').onclick = () => {
  $('dlgChars').close();
  $('newCharName').value = ''; $('newCharNick').value = ''; $('newCharPersona').value = '';
  $('newCharPersonality').value = ''; $('newCharScenario').value = ''; $('newCharSpeech').value = ''; $('newCharExamples').value = '';
  pendingNewAvatar = '';
  $('newCharAvatarPreview').innerHTML = '?';
  $('dlgNewChar').showModal();
  $('newCharName').focus();
};
$('newCharAvatarBtn').onclick = () => $('newCharAvatarFile').click();
$('newCharAvatarFile').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  if (f.type.startsWith('video/')) { alert('头像请用图片'); e.target.value = ''; return; }
  pendingNewAvatar = await shrink(f, 512);
  $('newCharAvatarPreview').innerHTML = `<img src="${pendingNewAvatar}" alt="头像预览">`;
  e.target.value = '';
};
$('newCharName').oninput = () => {
  if (!pendingNewAvatar) $('newCharAvatarPreview').textContent = ($('newCharName').value.trim().slice(0, 1) || '?');
};
$('newCharCancel').onclick = () => $('dlgNewChar').close();
$('newCharSave').onclick = async () => {
  const name = $('newCharName').value.trim();
  if (!name) { alert('先给她起个名字'); return; }
  const r = await fetch('/api/characters/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    name, nickname: $('newCharNick').value.trim() || name, persona: $('newCharPersona').value.trim(),
    personality: $('newCharPersonality').value.trim(), scenario: $('newCharScenario').value.trim(),
    speechStyle: $('newCharSpeech').value.trim(), examples: $('newCharExamples').value.trim(),
    avatar: pendingNewAvatar || undefined,
  }) });
  if (!r.ok) { alert('创建失败'); return; }
  location.reload();
};

/* ---------- 角色卡导入 / 导出（SillyTavern Character Card V2） ---------- */
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(bytes) { let c = 0xFFFFFFFF; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function embedCardInPng(pngBytes, card) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (pngBytes[i] !== sig[i]) throw new Error('不是 PNG 文件');
  const dv = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  const ihdrLen = dv.getUint32(8);
  const insertAt = 8 + 4 + 4 + ihdrLen + 4;
  const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(card))));
  const chunk = pngChunk('tEXt', new TextEncoder().encode('chara\0' + b64));
  const out = new Uint8Array(pngBytes.length + chunk.length);
  out.set(pngBytes.subarray(0, insertAt), 0);
  out.set(chunk, insertAt);
  out.set(pngBytes.subarray(insertAt), insertAt + chunk.length);
  return out;
}
function decodeCardPayload(raw) {
  let s = String(raw || '').replace(/^\uFEFF/, '').trim();
  if (!s) return null;
  if (s[0] === '{') { try { return JSON.parse(s); } catch {} }
  try {
    const bin = atob(s.replace(/\s+/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const txt = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
    return JSON.parse(txt);
  } catch { return null; }
}
async function inflatePngBytes(bytes) {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const ds = new DecompressionStream('deflate');
    const w = ds.writable.getWriter(); w.write(bytes); w.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(buf);
  } catch { return null; }
}
async function extractCardFromPng(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 8;
  const found = {};
  while (off + 8 <= bytes.length) {
    const len = dv.getUint32(off);
    const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
    const data = bytes.subarray(off + 8, off + 8 + len);
    if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
      let key = '', payload = null;
      if (type === 'tEXt') {
        const s = new TextDecoder('latin1').decode(data);
        const z = s.indexOf('\0');
        key = s.slice(0, z); payload = s.slice(z + 1);
      } else if (type === 'iTXt') {
        const z = data.indexOf(0);
        key = new TextDecoder('latin1').decode(data.subarray(0, z));
        const compFlag = data[z + 1];
        let p = z + 3;
        p = data.indexOf(0, p) + 1;
        p = data.indexOf(0, p) + 1;
        const textBytes = data.subarray(p);
        if (compFlag === 1) { const inf = await inflatePngBytes(textBytes); payload = inf ? new TextDecoder('utf-8').decode(inf) : null; }
        else payload = new TextDecoder('utf-8').decode(textBytes);
      } else {
        const z = data.indexOf(0);
        key = new TextDecoder('latin1').decode(data.subarray(0, z));
        const inf = await inflatePngBytes(data.subarray(z + 2));
        payload = inf ? new TextDecoder('utf-8').decode(inf) : null;
      }
      if ((key === 'chara' || key === 'ccv3') && payload) {
        const card = decodeCardPayload(payload);
        if (card && (card.data || card.name || card.char_name)) found[key] = card;
      }
    }
    off += 12 + len;
  }
  return found.ccv3 || found.chara || null;
}
function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
$('btnExportCardJson').onclick = () => { window.location.href = '/api/characters/export?id=' + encodeURIComponent(S.activeId || '') + '&download=1'; };
$('btnExportCardPng').onclick = async () => {
  try {
    const card = await (await fetch('/api/characters/export?id=' + encodeURIComponent(S.activeId || ''))).json();
    if (!card || !card.data) throw new Error('导出数据异常');
    const size = 512;
    const c = document.createElement('canvas'); c.width = size; c.height = size;
    const ctx = c.getContext('2d');
    let drawn = false;
    const avatarUrl = S.look.avatar || '';
    if (avatarUrl && !isVideo(avatarUrl)) {
      try {
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('load')); img.src = avatarUrl; });
        const s = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
        drawn = true;
      } catch {}
    }
    if (!drawn) {
      const g = ctx.createLinearGradient(0, 0, size, size);
      g.addColorStop(0, '#F3E2D5'); g.addColorStop(1, '#C8A488');
      ctx.fillStyle = g; ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#FFFDF8'; ctx.font = 'bold 220px "Microsoft YaHei", sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText((S.character.name || '?').slice(0, 1), size / 2, size / 2 + 10);
    }
    const blob = await new Promise(res => c.toBlob(res, 'image/png'));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const out = embedCardInPng(bytes, card);
    downloadBlob(new Blob([out], { type: 'image/png' }), (card.data.name || 'character') + '.png');
  } catch (e) { alert('导出失败：' + e.message); }
};
async function importCardFromFile(f) {
  if (!f) return;
  try {
    let card = null, avatar = '';
    const isPng = /\.png$/i.test(f.name) || f.type === 'image/png';
    if (isPng) {
      const buf = new Uint8Array(await f.arrayBuffer());
      card = await extractCardFromPng(buf);
      if (!card) throw new Error('这张 PNG 里没有角色卡数据（需要酒馆导出的角色卡 PNG）');
      avatar = await readDataURL(f);
    } else {
      card = JSON.parse((await f.text()).replace(/^\uFEFF/, ''));
    }
    const r = await fetch('/api/characters/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ card, avatar }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || '导入失败');
    alert('已导入角色：' + (j.name || '') + '\n已自动切换到新角色。');
    location.reload();
  } catch (err) { alert('导入失败：' + err.message); }
}
$('charImportBtn').onclick = () => $('charImportFile').click();
if ($('btnImportCardSettings')) $('btnImportCardSettings').onclick = () => $('charImportFile').click();
$('charImportFile').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; await importCardFromFile(f); };
const dlgCharsEl = $('dlgChars');
if (dlgCharsEl) {
  dlgCharsEl.addEventListener('dragover', e => { e.preventDefault(); dlgCharsEl.classList.add('drop-hover'); });
  dlgCharsEl.addEventListener('dragleave', () => dlgCharsEl.classList.remove('drop-hover'));
  dlgCharsEl.addEventListener('drop', async e => {
    e.preventDefault(); dlgCharsEl.classList.remove('drop-hover');
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) await importCardFromFile(f);
  });
}
$('btnExportChat').onclick = () => { window.location.href = '/api/chat/export?format=txt'; };
$('btnClearChat').onclick = async () => {
  if (!confirm('清空当前角色的全部聊天记录？此操作不可恢复（记忆和日记不受影响）。')) return;
  await fetch('/api/clear/chat', { method: 'POST' });
  await refreshChat();
};

/* ---------- 表情包 ---------- */
let pendingSticker = null;
function renderPendingSticker() {
  const bar = $('pendingStickerBar');
  if (!bar) return;
  if (!pendingSticker) { bar.hidden = true; bar.innerHTML = ''; return; }
  bar.hidden = false;
  bar.innerHTML = `<span class="ps-label">附带表情</span><img src="${pendingSticker.file}" alt="${esc(pendingSticker.name)}"><span class="ps-name">${esc(pendingSticker.name)}</span><button type="button" class="ps-del" title="取消表情">✕</button>`;
  bar.querySelector('.ps-del').onclick = () => { pendingSticker = null; renderPendingSticker(); };
}
async function sendStickerOnly(s) {
  renderPending('[表情包] ' + s.name);
  $('photoWrap').classList.add('thinking'); $('thinkingChip').hidden = false;
  try {
    const r = await fetch('/api/sticker/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: s.id }) });
    if (!r.ok) throw new Error('发送失败');
    document.getElementById('pendingMsg')?.remove();
    $('photoWrap').classList.remove('thinking'); $('thinkingChip').hidden = true;
    await refreshState(); renderAffection();
  } catch (err) {
    document.getElementById('pendingMsg')?.remove();
    $('photoWrap').classList.remove('thinking'); $('thinkingChip').hidden = true;
    alert(err.message);
  }
}
function renderStickers() {
  const grid = $('stickerGrid');
  if (!grid) return;
  grid.innerHTML = '';
  (S.stickers || []).forEach(s => {
    const d = document.createElement('div');
    d.className = 'sticker-cell';
    d.title = s.name;
    d.setAttribute('role', 'button');
    d.setAttribute('tabindex', '0');
    d.setAttribute('aria-label', '发送表情包「' + s.name + '」');
    d.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); d.click(); } };
    d.innerHTML = `<img src="${s.file}" alt="${esc(s.name)}">${s.custom ? `<button type="button" class="sdel" title="删除" aria-label="删除表情包「${esc(s.name)}」">✕</button>` : ''}`;
    d.onclick = async e => {
      if (e.target.classList.contains('sdel')) return;
      $('stickerPanel').hidden = true;
      $('btnSticker').classList.remove('on');
      if ($('input').value.trim()) {
        pendingSticker = s;
        renderPendingSticker();
        $('input').focus();
        return;
      }
      await sendStickerOnly(s);
    };
    const del = d.querySelector('.sdel');
    if (del) del.onclick = async e => {
      e.stopPropagation();
      if (!confirm('删除这个表情包？')) return;
      const r = await fetch('/api/stickers/del', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: s.id }) });
      const j = await r.json();
      if (j.stickers) { S.stickers = j.stickers; renderStickers(); }
    };
    grid.appendChild(d);
  });
  const add = document.createElement('div');
  add.className = 'sticker-cell add';
  add.innerHTML = '<div>＋<br>上传</div>';
  add.setAttribute('role', 'button');
  add.setAttribute('tabindex', '0');
  add.setAttribute('aria-label', '上传表情包');
  add.onclick = () => $('stickerFile').click();
  add.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('stickerFile').click(); } };
  grid.appendChild(add);
}
$('btnSticker').onclick = () => {
  const p = $('stickerPanel');
  p.hidden = !p.hidden;
  $('btnSticker').classList.toggle('on', !p.hidden);
  if (!p.hidden) renderStickers();
};
$('btnCloseSticker').onclick = () => { $('stickerPanel').hidden = true; $('btnSticker').classList.remove('on'); };
$('btnAddSticker').onclick = () => $('stickerFile').click();
$('stickerFile').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  const img = await shrink(f, 360);
  const name = prompt('给这个表情包起个名字（她会知道什么时候用它）', '自定义表情');
  if (name === null) { e.target.value = ''; return; }
  const r = await fetch('/api/stickers/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: img, name: name.trim() || '表情' }) });
  const j = await r.json();
  if (j.stickers) { S.stickers = j.stickers; renderStickers(); }
  e.target.value = '';
};

boot();
loadDiary();
