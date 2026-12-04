// FGO-Brawl client. It only shows what the server sends and sends actions
// back; every rule is checked on the server.
(() => {
const socket = io();
const $app = document.getElementById('app');
const $fx = document.getElementById('fx');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let D = null; // game data from /api/data
let lobby = null, game = null;
let ui = { step: 1, stageFilter: 'all', ceFilter: 'all', stageSort: 'team', stageSearch: '', ceSearch: '', servants: [], stages: {}, ces: [], search: '', sort: 'name', pickServant: null, pickSlot: null, mode: null };
const seenLines = new Set(); // battle bonus lines already shown, so only new ones animate
let meter = null; // running summon animation
let lastManifest = null; // { who, hit, perfect, servantId, battle }
const seenFaceUp = new Set();
const seenOccupant = new Map();

const SV = id => D.servants.find(f => f.id === id);
const S = id => D.stages.find(s => s.id === id);
const C = id => D.ces.find(i => i.id === id);
const BOND = servantId => D.ces.find(i => i.bond && i.servant === servantId);
const FRAME_NAME = { Gold: 'Lostbelt', Silver: 'Singularity', Bronze: 'Pseudo-Singularity' };
const TIMING = { battle: 'Battle CE', instant: '⚡ Instant CE', beforeSummon: 'Before summoning', auto: 'Plays itself' };
const stars = n => (n ? '★'.repeat(n) : '0★');
// CE frame by rarity, like the cards in FGO
const ceFrame = ce => (ce.rarity >= 4 ? 'gold' : ce.rarity === 3 ? 'silver' : 'bronze');
// One CE card: Bond CEs get a pink edge and their servant's name, Instant CEs a ⚡.
function ceCard(ce, { tag = 'div', sel = false, dim = false, attrs = '', extra = '', helps = '' } = {}) {
  return `<${tag} class="icard ${ceFrame(ce)} t-${ce.timing} ${ce.bond ? 'sig' : ''} ${sel ? 'sel' : ''} ${dim ? 'dim' : ''} ${helps ? 'helps' : ''}" ${attrs} data-hasimg>${imgTag('ces', ce.id, 'iimg')}
    <span class="rar">${stars(ce.rarity)}</span><span class="cost">Cost ${ce.cost}</span>
    ${ce.bond ? `<span class="sig-tag">Bond · ${esc(SV(ce.servant).name)}</span>` : `<span class="ttag">${TIMING[ce.timing]}</span>`}<b>${esc(ce.name)}</b><span>${esc(ce.text)}</span>${helps ? `<em class="helps-tag">${helps}</em>` : ''}${extra}</${tag}>`;
}
const chip = cls => `<span class="chip" style="background:${cvar(cls)};color:${cink(cls)}">${classIcon(cls, 13)}${cls}</span>`;
const send = a => socket.emit('action', a);
const isMe = p => game && p === game.you;
const who = p => (isMe(p) ? 'You' : esc(game.players[p].name));
const sideCls = p => (isMe(p) ? 'you' : 'them');
// classes shown on Singularity cards and filters: only those with at least one servant
const CLASS_ORDER = () => D.settings.classOrder.filter(c => D.servants.some(s => s.class === c));
// CSS color variable for a class ("Moon Cancer" -> var(--Moon-Cancer))
// NP card chips (EMIYA has two: Arts/Buster)
const npChips = np => np.split('/').map(c => `<span class="np np-${c}">${c}</span>`).join(' ');
const cvar = cls => `var(--${String(cls).replace(/\s+/g, '-')})`;
// text color that reads on a class color (dark ink on Ruler, Pretender and other light colors)
const cink = cls => `var(--${String(cls).replace(/\s+/g, '-')}-ink)`;

// Log lines: CE and Singularity names get a hover/tap tooltip with their effect.
let tipTerms = null;
function logHtml(line) {
  if (!tipTerms) {
    tipTerms = [
      ...D.ces.map(i => ({ name: i.name, tip: `${i.bond ? `Bond CE (${SV(i.servant).name})` : TIMING[i.timing]}: ${i.text}`, cls: i.timing === 'instant' ? 'tip-instant' : i.bond ? 'tip-bond' : 'tip-ce' })),
      ...D.stages.map(st => ({ name: st.name, tip: `${FRAME_NAME[st.frame]}: ${CLASS_ORDER().map(c => `${c} ${st.bonus[c] > 0 ? '+' : ''}${st.bonus[c]}`).join(', ')}${st.text ? `. ${st.text}` : ''}`, cls: 'tip-stage' })),
    ].sort((a, b) => b.name.length - a.name.length)
      .map(t => ({ ...t, re: new RegExp(esc(t.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g') }));
  }
  let html = esc(line);
  const slots = [];
  for (const t of tipTerms) {
    html = html.replace(t.re, m => { slots.push(`<span class="tip ${t.cls}" tabindex="0" data-tip="${esc(t.tip)}">${m}</span>`); return `\u0000${slots.length - 1}\u0000`; });
  }
  return html.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[i]);
}

// one floating tooltip for log terms (hover on desktop, tap or focus on touch screens)
function showTip(el) {
  const t = document.getElementById('tooltip');
  t.textContent = el.dataset.tip; t.hidden = false;
  const r = el.getBoundingClientRect(), w = Math.min(280, window.innerWidth - 16);
  t.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + 'px';
  const h = t.offsetHeight;
  t.style.top = (r.top - h - 8 > 8 ? r.top - h - 8 : r.bottom + 8) + 'px';
}
const hideTip = () => { const t = document.getElementById('tooltip'); if (t) t.hidden = true; };
document.addEventListener('mouseover', e => { const el = e.target.closest && e.target.closest('.tip'); if (el) showTip(el); });
document.addEventListener('mouseout', e => { if (e.target.closest && e.target.closest('.tip')) hideTip(); });
document.addEventListener('focusin', e => { if (e.target.classList && e.target.classList.contains('tip')) showTip(e.target); });
document.addEventListener('focusout', hideTip);
document.addEventListener('scroll', hideTip, true);

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3500);
}

// ---------- Singularity background during a battle ----------
let bgStage = null;
function updateBackground() {
  const el = document.getElementById('stagebg');
  if (!el || !D) return;
  if (game && game.battle) bgStage = game.battle.stageId;
  else if (!fxBusy) bgStage = null; // keep it while the result animation plays
  if (!bgStage) { el.classList.remove('on'); document.body.classList.remove('in-battle'); return; }
  const st = S(bgStage);
  if (el.dataset.stage !== bgStage) {
    el.dataset.stage = bgStage;
    const art = `url("data:image/svg+xml,${encodeURIComponent(cardArt(st))}")`;
    el.style.backgroundImage = `url("/images/singularities/${imgFile(imageName('singularities', st.id))}"), ${art}`;
  }
  el.classList.add('on');
  document.body.classList.add('in-battle');
}

// ---------- animation queue ----------
const fxQueue = [];
let fxBusy = false;
// original simple shapes for the Götterdämmerung animation: falling embers and a crossed-swords mark
const EMBER_SVG = `<svg viewBox="0 0 32 48" aria-hidden="true"><path fill="currentColor" d="M16 2c3 9 12 14 12 26a12 12 0 0 1-24 0C4 20 10 16 12 8c2 5 5 7 4-6z"/></svg>`;
const SKULL_SVG = `<svg viewBox="0 0 100 100" aria-hidden="true"><g stroke="#f4ece0" stroke-width="10" stroke-linecap="round"><line x1="14" y1="62" x2="86" y2="94"/><line x1="86" y1="62" x2="14" y2="94"/></g>
  <g fill="#f4ece0"><circle cx="10" cy="60" r="7"/><circle cx="18" cy="56" r="7"/><circle cx="90" cy="60" r="7"/><circle cx="82" cy="56" r="7"/><circle cx="10" cy="96" r="7"/><circle cx="18" cy="99" r="6"/><circle cx="90" cy="96" r="7"/><circle cx="82" cy="99" r="6"/>
  <path d="M50 6C30 6 18 20 18 38c0 10 5 17 12 21v10h40V59c7-4 12-11 12-21C82 20 70 6 50 6z"/></g>
  <g fill="#0a1024"><ellipse cx="37" cy="40" rx="9" ry="10"/><ellipse cx="63" cy="40" rx="9" ry="10"/><path d="M50 50l-6 10h12z"/><rect x="38" y="63" width="4" height="7"/><rect x="48" y="63" width="4" height="7"/><rect x="58" y="63" width="4" height="7"/></g></svg>`;
// The Holy Grail image (images/class-icons/holy-grail.png)
const GRAIL_SVG = (cls = '') => `<img class="grail ${cls}" src="/images/class-icons/holy-grail.png" alt="" aria-hidden="true">`;
function fx(html, ms) { fxQueue.push({ html, ms }); if (!fxBusy) nextFx(); }
function nextFx() {
  const item = fxQueue.shift();
  if (!item) { fxBusy = false; $fx.hidden = true; $fx.innerHTML = ''; updateBackground(); return; }
  fxBusy = true;
  $fx.hidden = false;
  $fx.innerHTML = item.html;
  clearTimeout(nextFx.t);
  nextFx.t = setTimeout(nextFx, item.ms);
}
function clearFx() { fxQueue.length = 0; clearTimeout(nextFx.t); fxBusy = false; $fx.hidden = true; $fx.innerHTML = ''; }

// Original abstract card art, generated from the Singularity name (no official artwork).
function hash(str) { let h = 2166136261; for (const c of str) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function cardArt(st) {
  const h = hash(st.id), hue = h % 360, hue2 = (hue + 40 + (h >> 8) % 80) % 360, kind = (h >> 4) % 4;
  const shapes = [];
  for (let i = 0; i < 7; i++) {
    const r = ((h >>> (i * 3)) % 40) + 14, x = ((h >>> (i * 2)) % 100), y = ((h >>> (i * 5)) % 100);
    if (kind === 0) shapes.push(`<circle cx="${x}" cy="${y}" r="${r}" fill="hsla(${(hue2 + i * 18) % 360},80%,60%,.22)"/>`);
    else if (kind === 1) shapes.push(`<rect x="${x - r / 2}" y="${y - r / 2}" width="${r}" height="${r}" transform="rotate(${i * 23} ${x} ${y})" fill="hsla(${(hue2 + i * 18) % 360},80%,62%,.22)"/>`);
    else if (kind === 2) shapes.push(`<path d="M${x} ${y - r}L${x + r} ${y + r}L${x - r} ${y + r}Z" fill="hsla(${(hue2 + i * 18) % 360},80%,60%,.22)"/>`);
    else shapes.push(`<circle cx="50" cy="60" r="${10 + i * 9}" fill="none" stroke="hsla(${(hue2 + i * 12) % 360},85%,65%,.35)" stroke-width="2"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs><linearGradient id="g${h}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},55%,28%)"/><stop offset="1" stop-color="hsl(${hue2},60%,14%)"/></linearGradient></defs>
    <rect width="100" height="100" fill="url(#g${h})"/>${shapes.join('')}<path d="M0 78 Q50 ${64 + (h % 12)} 100 78 L100 100 L0 100Z" fill="rgba(0,0,0,.35)"/></svg>`;
}
// A Singularity drawn as a trading card. opts: size ('sm'|'lg'|'mini'), down, flip, deal ('top'|'bottom'), tag, sel, target, attrs, standing (html)
function stageCard(st, opts = {}) {
  const cls = ['scard', opts.size || '', opts.down ? 'down' : '', opts.flip ? 'flip' : '', opts.deal ? `deal-${opts.deal}` : '', opts.sel ? 'sel' : '', opts.target ? 'target' : '', opts.attrs ? 'clickable' : ''].join(' ');
  const front = st ? `<div class="face front ${st.frame}">
      <div class="title"><span class="nm">${esc(st.name)}</span><span class="fr">${FRAME_NAME[st.frame]}</span></div>
      <div class="art">${cardArt(st)}<img src="/images/singularities/${imgFile(imageName('singularities', st.id))}" alt="" loading="lazy" onerror="this.remove()"></div>
      <div class="stats ${opts.hl && opts.hl.length ? 'has-hl' : ''}">${CLASS_ORDER().filter(c => st.bonus[c]).map(c => { const v = st.bonus[c]; return `<span class="${opts.hl && opts.hl.includes(c) ? 'hl' : ''}"><span class="cb ic" title="${c}" aria-label="${c}" style="background:${cvar(c)}">${classIcon(c, 12)}</span><b class="${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${v > 0 ? '+' : ''}${v}</b></span>`; }).join('')}</div>
      ${st.text ? `<div class="rule">${esc(st.text)}</div>` : ''}
    </div>` : '<div class="face front Silver"></div>';
  const tagName = opts.tag ? `<span class="tag">${opts.tag}</span>` : '';
  const el = opts.attrs ? 'button' : 'div';
  return `<${el} class="${cls}" ${opts.attrs || ''} ${opts.label ? `aria-label="${esc(opts.label)}"` : ''}>${tagName}${opts.badge || ''}<div class="inner">${front}<div class="face back"><div class="seal">${GRAIL_SVG('seal-grail')}</div></div></div>${opts.standing || ''}</${el}>`;
}
// Images live in /images/servant-cards, /images/servant-sprites, /images/ces and /images/singularities,
// named by id (e.g. emiya.png). A missing image simply falls back to the text design.
const imageName = (folder, id) => folder === 'servant-cards' ? (SV(id) || {}).card || id : folder === 'servant-sprites' ? (SV(id) || {}).sprite || id : folder === 'singularities' ? (S(id) || {}).image || id : folder === 'ces' ? (C(id) || {}).image || id : id;
// An image file name: data may give its own extension (e.g. bb.webp); otherwise .png. Spaces are encoded.
const imgFile = name => encodeURIComponent(/\.\w+$/.test(name) ? name : `${name}.png`);
// Servant card art sits in a .crop box so the Image Studio's focus point and zoom apply everywhere.
const imgTag = (folder, id, cls = '') => folder === 'servant-cards'
  ? `<span class="crop ${cls}"><img src="/images/${folder}/${imgFile(imageName(folder, id))}" style="${ImageLayout.cardStyle(id)}" alt="" loading="lazy" onerror="this.closest('[data-hasimg]')?.classList.add('noimg');this.remove()"></span>`
  : `<img class="${cls}" src="/images/${folder}/${imgFile(imageName(folder, id))}" alt="" loading="lazy" onerror="this.closest('[data-hasimg]')?.classList.add('noimg');this.remove()">`;
function token(id, opts = {}) {
  const f = SV(id);
  const el = opts.attrs ? 'button' : 'div';
  return `<${el} class="token ${opts.side || ''} ${opts.sel ? 'sel' : ''} ${opts.out ? 'out' : ''}" data-hasimg style="--c:${cvar(f.class)}" ${opts.attrs || ''}>${imgTag('servant-cards', id, 'portrait')}<span class="nm ${f.name.length > 22 ? 'xlong' : f.name.length > 14 ? 'long' : ''}">${esc(f.name)}</span>${chip(f.class)}<span class="pw">${f.power}</span>${opts.label ? `<span class="tlabel">${opts.label}</span>` : ''}</${el}>`;
}
// A servant standing on a Singularity (the only place battle sprites are used): their sprite on a round base, like a figure on a stand.
function figure(id, side, faceRight = false) {
  const f = SV(id);
  return `<div class="figure ${side} ${faceRight ? 'face-right' : ''}" data-hasimg style="--cls:${cvar(f.class)};--clsInk:${cink(f.class)};${ImageLayout.spriteVars(id)}">${imgTag('servant-sprites', id, 'fig-img')}<div class="fig-fallback">${esc(f.name)}</div>
    <div class="base"><img class="base-emblem" src="${CLASS_ICON_URL(f.class)}" alt="" aria-hidden="true" onerror="this.remove()"></div><span class="fig-class"><b class="fn" title="${esc(f.name)}">${esc(ImageLayout.nick(id, f.name))}</b><span class="fs">${f.power} · ${f.class}</span></span></div>`;
}

// Class affinity chart: the four triangles (each arrow: +50 for the tail, -50 for the head),
// Alter Ego's one-way matchups and Berserker's Mad Enhancement.
function affinitySvg() {
  const r = 34;
  const tri = (names, cx, cy) => {
    const pts = names.map((cl, i) => { const a = -Math.PI / 2 + (i * Math.PI * 2) / 3; return { cl, x: cx + 82 * Math.cos(a), y: cy + 82 * Math.sin(a) }; });
    const arrows = pts.map((p, i) => {
      const q = pts[(i + 1) % 3];
      const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len;
      return `<line x1="${p.x + ux * (r + 5)}" y1="${p.y + uy * (r + 5)}" x2="${q.x - ux * (r + 9)}" y2="${q.y - uy * (r + 9)}" stroke="#aebbd9" stroke-width="3" marker-end="url(#wa)"/>`;
    }).join('');
    const nodes = pts.map(p => `<g><circle cx="${p.x}" cy="${p.y}" r="${r}" fill="${cvar(p.cl)}"/>
      <image href="${CLASS_ICON_URL(p.cl)}" x="${p.x - 23}" y="${p.y - 26}" width="46" height="46"/>
      <text x="${p.x}" y="${p.y + r + 15}" text-anchor="middle" font-size="12.5" font-weight="800" fill="#fff">${p.cl}</text></g>`).join('');
    return arrows + nodes;
  };
  const tris = D.settings.triangles;
  const labels = ['Knights', 'Cavalry', 'Extra', 'Extra II'];
  const pos = [[130, 120], [390, 120], [130, 400], [390, 400]];
  return `<svg viewBox="0 0 520 540" width="100%" role="img" aria-label="${esc(tris.map(t => t.map((c, i) => `${c} beats ${t[(i + 1) % 3]}`).join(', ')).join('; '))}">
    <defs><marker id="wa" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#aebbd9"/></marker></defs>
    ${tris.map((t, i) => `<text x="${pos[i][0]}" y="${pos[i][1] - 105}" text-anchor="middle" font-size="14" font-weight="800" fill="#e8c766">${labels[i] || ''}</text>${tri(t, pos[i][0], pos[i][1] + 14)}`).join('')}</svg>`;
}
function showWheel() {
  const m = document.getElementById('modal');
  const S = D.settings, ow = Object.entries(S.oneWay || {});
  m.innerHTML = `<div class="modal-card" role="dialog" aria-label="Class affinity" style="max-width:720px"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Class affinity</h2><button class="ghost" id="closeWheel">Close</button></div>
    ${affinitySvg()}<p class="small" style="text-align:left">Each arrow points to the class it beats. In a battle the stronger class gets <b>+${S.triangleBonus}</b> and the weaker class gets <b>−${S.triangleBonus}</b>. Classes in different triangles are even.</p>
    ${ow.map(([cl, m2]) => `<p class="small" style="text-align:left">${chip(cl)} also gets ${Object.entries(m2).map(([c, v]) => `<b>${v > 0 ? '+' : '−'}${Math.abs(v)}</b> against ${esc(c)}`).join(', ')}. The other side gets nothing from these.</p>`).join('')}
    <p class="small" style="text-align:left">${chip('Berserker')} <b>Mad Enhancement:</b> a Berserker gets <b>+${S.berserkerBonus}</b> against everyone, and its opponent also gets <b>+${S.berserkerBonus}</b> for hitting the Berserker's weakness. CEs like Holy Shroud of Magdalene take away your weakness, so a Berserker keeps its +${S.berserkerBonus} and the opponent loses theirs.</p></div>`;
  m.hidden = false;
  document.getElementById('closeWheel').onclick = () => (m.hidden = true);
  m.onclick = e => { if (e.target === m) m.hidden = true; };
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') { const m = document.getElementById('modal'); if (m) m.hidden = true; } });

function notice(html) {
  const n = document.getElementById('notice');
  if (!n) return;
  n.innerHTML = html; n.hidden = false;
  clearTimeout(notice.t); notice.t = setTimeout(() => (n.hidden = true), 3000);
}

function playEvent(e) {
  if (!game) return;
  if (e.type === 'summonStarted') {
    const L = e.summon, tgt = game.field.find(x => x.uid === L.uid);
    const where = tgt && tgt.stageId ? S(tgt.stageId).name : 'a face-down Singularity';
    const occ = tgt && tgt.occupant ? (isMe(tgt.occupant.player) ? `your ${esc(SV(tgt.occupant.servantId).name)}` : `${esc(SV(tgt.occupant.servantId).name)}`) : null;
    if (L.doubleStand) return notice(`<b>Double Stand!</b> ${isMe(L.player) ? "You're" : `${esc(game.players[L.player].name)} is`} summoning <b>${esc(SV(L.servantId).name)}</b> onto ${isMe(L.player) ? 'your' : 'their'} own servant's Singularity.`);
    notice(isMe(L.player)
      ? `You're summoning <b>${esc(SV(L.servantId).name)}</b> to <b>${esc(where)}</b>${occ ? `, where ${occ} is standing` : ''}.`
      : `<b>Incoming!</b> ${esc(game.players[L.player].name)} is summoning <b>${esc(SV(L.servantId).name)}</b> to <b>${esc(where)}</b>${occ ? `, where ${occ} is standing` : ''}.`);
  }
  if (e.type === 'manifest') {
    const f = SV(e.servantId);
    lastManifest = { who: e.player, hit: e.hit, perfect: e.perfect, servantId: e.servantId, battle: e.battle };
    const [word, color] = !e.hit ? ['FAILED TO MANIFEST', 'var(--bad)'] : e.forced ? ['FORCED MANIFESTATION', 'var(--ok)'] : e.perfect ? ['PERFECT SUMMON!', 'var(--accent)'] : ['MANIFESTED!', 'var(--ok)'];
    const sub = !e.hit ? `${esc(f.name)} rests until ${isMe(e.player) ? 'your' : 'their'} hand is empty${e.note ? ` (${esc(e.note)})` : ''}.`
      : e.forced ? `${esc(e.forced)} ${esc(f.name)} ${e.battle ? 'appears on an occupied Singularity. Battle!' : 'claims an empty Singularity.'}`
      : e.battle ? `${esc(f.name)} appears on an occupied Singularity. Battle!` : `${esc(f.name)} claims an empty Singularity.`;
    fx(`<div class="fxcard pop"><div class="small muted">${who(e.player)}</div><div data-hasimg>${imgTag('servant-cards', f.id, 'fx-card')}</div><div class="fxbig" style="color:${color};font-size:clamp(28px,6vw,52px)">${word}</div><p>${sub}${e.perfect && e.battle ? ' +30 in this battle.' : ''}${e.forced && e.battle ? ' −30 in this battle.' : ''}</p></div>`, 1200);
    render();
  }
  if (e.type === 'doubleStand') {
    const f = SV(e.servantId);
    const sub = e.outcome === 'moved' ? `${esc(f.name)} moves over to the empty Singularity.`
      : e.outcome === 'battle' ? `${esc(f.name)} moves onto the opponent's Singularity. Battle!`
      : `Nowhere to move: ${who(e.player)} ${isMe(e.player) ? 'take' : 'takes'} the Holy Grail of ${esc(S(e.stageId).name)}, and both servants go back to the hand.`;
    fx(`<div class="fxcard pop"><div class="small muted">${who(e.player)}</div><div class="fxbig" style="color:var(--accent)">DOUBLE STAND!</div><p>${sub}</p></div>`, 1800);
  }
  if (e.type === 'reaction' && !isMe(e.player)) notice(`${esc(game.players[e.player].name)} is deciding whether to evade…`);
  if (e.type === 'battleStarted') {
    const st = S(e.stageId);
    seenFaceUp.add(e.uid);
    if (st.effect === 'doubleKO') {
      // Götterdämmerung: the card flips and embers rain across the screen
      const embers = Array.from({ length: 30 }, () => {
        const left = 2 + Math.random() * 94, size = 14 + Math.random() * 26, delay = Math.random() * 1.6, dur = 1.4 + Math.random() * 1.2;
        return `<span class="ember" style="left:${left}%;width:${size}px;animation-delay:${delay.toFixed(2)}s;animation-duration:${dur.toFixed(2)}s">${EMBER_SVG}</span>`;
      }).join('');
      fx(`<div class="bat-scene"><div style="display:grid;justify-items:center;gap:12px"><div class="fxcard pop" style="padding:10px 18px;width:auto"><b>The Singularity is revealed!</b></div>${stageCard(st, { size: 'lg', flip: true })}
        <div class="fxcard pop dko-warn"><b>Ragnarök:</b> both servants will be defeated.</div></div><div class="embers">${embers}</div></div>`, 3400);
      return;
    }
    fx(`<div style="display:grid;justify-items:center;gap:12px"><div class="fxcard pop" style="padding:10px 18px;width:auto"><b>The Singularity is revealed!</b></div>${stageCard(st, { size: 'lg', flip: true })}</div>`, 2000);
  }
  if (e.type === 'cePlayed') {
    const ce = C(e.ceId);
    const bits = [];
    if (e.cancelledIds && e.cancelledIds.length) bits.push(`Cancels ${e.cancelledIds.map(id => esc(C(id).name)).join(' and ')}!`);
    if (e.blocked !== null && e.blocked !== undefined) bits.push(`${who(e.blocked)} can't play any more CEs this battle.`);
    if (e.evade) bits.push('The servant evades. No battle!');
    if (e.stolen) bits.push(`Lancelot takes ${esc(C(e.stolen).name)}!`);
    if (e.auto) bits.push(`${esc(SV(ce.servant).name)} rises again!`);
    const extra = bits.map(t => `<p><b>${t}</b></p>`).join('');
    fx(`<div class="fxcard ${isMe(e.player) ? 'fromleft' : 'fromright'} t-${ce.timing} ${ceFrame(ce)} ${ce.bond ? 'sig' : ''}"><div class="small muted">${who(e.player)} ${isMe(e.player) ? 'play' : 'plays'} ${ce.bond ? `${esc(SV(ce.servant).name)}'s Bond CE` : ce.timing === 'instant' ? 'an Instant CE' : 'a Craft Essence'}</div>
      <div data-hasimg>${imgTag('ces', ce.id, 'fximg')}</div><div class="rar">${stars(ce.rarity)}</div><div class="fxbig" style="font-size:clamp(26px,5vw,42px)">${esc(ce.name)}</div><p>${esc(ce.text)}</p>${extra}</div>`, 1400);
  }
  if (e.type === 'battleResult' && e.doubleKO) {
    const st = S(e.stageId);
    const order = [game.you, 1 - game.you];
    const out = order.filter(p => !e.saved || !e.saved[p]);
    const card = p => {
      const f = SV(e.servants[p]);
      const dead = !e.saved || !e.saved[p];
      return `<div class="dko-fighter ${sideCls(p)} ${dead ? 'dead' : 'saved'}"><div class="small"><b>${who(p)}</b></div>
        <div class="dko-pic" data-hasimg style="--c:${cvar(f.class)}">${imgTag('servant-cards', f.id, 'dko-img')}${dead ? `<div class="skull">${SKULL_SVG}</div>` : ''}</div>
        <div class="fname">${esc(f.name)}</div>${chip(f.class)}<div class="small">${dead ? 'Defeated' : `Saved${e.savedBy && e.savedBy[p] ? ` by ${esc(e.savedBy[p])}` : ''}`}</div></div>`;
    };
    fx(`<div class="fxcard pop dko-card"><div class="small muted">${esc(st.name)}</div>
      <div class="fxbig" style="color:var(--bad)">RAGNARÖK!</div>
      <div class="dko-row">${order.map(card).join('<span class="vs-mark">VS</span>')}</div>
      <p>${out.length === 2 ? 'Both servants fall. Nobody gets the Holy Grail.' : out.length === 1 ? `${esc(SV(e.servants[out[0]]).name)} falls. Nobody gets the Holy Grail.` : 'Both servants were saved. Nobody gets the Holy Grail.'}</p></div>`, 3600);
    return;
  }
  if (e.type === 'battleResult') {
    const st = S(e.stageId);
    const card = p => {
      const f = SV(e.servants[p]);
      const win = p === e.winner;
      const lines = e.score[p].lines.map(([l, v], i) => `<div class="rline" style="animation-delay:${0.15 + i * 0.25}s"><span>${esc(l)}</span><b class="${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${v > 0 ? '+' : ''}${v}</b></div>`).join('');
      const delay = 0.2 + e.score[p].lines.length * 0.25;
      return `<div class="fighter ${sideCls(p)} ${win ? 'winner' : 'loser'}" style="--ko-delay:${delay + 0.3}s"><div class="sb-head" data-hasimg>${imgTag('servant-cards', f.id, 'sb-card')}<div><div class="small"><b>${who(p)}</b></div><div class="fname">${esc(f.name)}</div>${chip(f.class)}</div></div>
        <div class="rlines">${lines}</div><div class="total" style="animation-delay:${delay}s">${e.score[p].total}</div>${win ? `<div class="wtag" style="animation-delay:${delay + 0.3}s">${GRAIL_SVG('wtag-grail')}<b>Holy Grail</b></div>` : `<div class="stamp" style="animation-delay:${delay + 0.4}s">${e.defeated ? 'DEFEATED' : 'RETREAT'}</div>`}</div>`;
    };
    const order = [game.you, 1 - game.you];
    fx(`<div class="fxcard pop"><div class="small muted">${esc(st.name)}${st.effect === 'lowerWins' ? ' · lower total wins' : ''}</div>
      <div class="fxbig" style="font-size:clamp(26px,5vw,40px);color:${isMe(e.winner) ? 'var(--ok)' : 'var(--bad)'}">${isMe(e.winner) ? 'You win the battle!' : `${esc(game.players[e.winner].name)} wins the battle`}</div>
      <div class="result">${order.map(card).join('')}</div>
      <p class="small">${esc(SV(e.servants[e.loser]).name)} ${e.defeated ? 'is defeated and out of the game.' : e.loserFate === 'resting' ? "isn't defeated; it rests." : "isn't defeated and goes back to its Master's hand."}${e.stolen ? ` ${who(e.winner)} took ${esc(C(e.stolen).name)}!` : ''}</p>
      ${(e.notes || []).map(n => `<p class="small"><b>${esc(n)}</b></p>`).join('')}</div>`, 2600 + 250 * Math.max(...Object.values(e.score).map(x => x.lines.length)));
  }
  if (e.type === 'gameOver') {
    // after the last battle's animation, show the winner and their MVP
    const wait = () => { if (fxBusy) return setTimeout(wait, 300); showWinner(); };
    setTimeout(wait, 300);
  }
}

// ---------- connection ----------
const saved = (() => { try { return JSON.parse(localStorage.getItem('fgoSeat') || 'null'); } catch { return null; } })();
socket.on('connect', () => { if (saved && !lobby) socket.emit('joinRoom', saved); });
socket.on('seat', ({ code, token }) => { try { localStorage.setItem('fgoSeat', JSON.stringify({ code, token })); } catch {} });
socket.on('problem', msg => { trySummon.sent = null; if (meter) meter.sent = false; toast(msg); });
socket.on('event', e => {
  if (e.type === 'peek') return toast(`The face-down Singularity is ${S(e.stageId).name}.`);
  playEvent(e);
});
socket.on('state', st => {
  const prev = game;
  lobby = st.lobby; game = st.game;
  if (game && game.summon && (!prev || !prev.summon || prev.summon.startedAt !== game.summon.startedAt)) {
    if (game.summon.player === game.you) clearFx(); // never hide your own meter
    startMeter(game.summon);
  }
  if (!game || !game.summon) stopMeter();
  if (game && (game.phase !== 'turn' || (prev && prev.turn !== game.turn))) { ui.pickServant = ui.pickSlot = ui.mode = null; }
  if (game && prev && game.phase === 'turn' && game.current === game.you && (prev.current !== game.you || prev.phase !== 'turn' || prev.turn !== game.turn)) {
    fx(`<div class="fxcard pop"><div class="fxbig" style="color:var(--accent)">Your turn</div></div>`, 800);
  }
  if (game && prev && prev.phase === 'over' && game.phase === 'loadout') { lastManifest = null; seenFaceUp.clear(); seenOccupant.clear(); seenSlots.clear(); }
  render();
});

fetch('/api/data').then(r => r.json()).then(d => { D = d; ImageLayout.setSaved(d.layout); render(); });

// ---------- screens ----------
function render() {
  if (!D) return ($app.innerHTML = '<p>Loading…</p>');
  document.getElementById('roomInfo').innerHTML = lobby ? (lobby.cpuLevel ? `vs ${esc(lobby.seats[1].name)} · <a href="#" id="leave" style="color:inherit">Leave</a>` : `Room ${esc(lobby.code)}`) : '';
  const leave = document.getElementById('leave');
  if (leave) leave.onclick = e => { e.preventDefault(); try { localStorage.removeItem('fgoSeat'); } catch {} location.reload(); };
  const wl = document.getElementById('wheelLink'); if (wl) wl.onclick = e => { e.preventDefault(); showWheel(); };
  if (!lobby) return renderHome();
  if (!game) return renderWaiting();
  const me = game.players[game.you];
  updateBackground();
  if (game.phase === 'loadout' && !me.lockedIn) return renderLoadout();
  renderGame();
}

function renderHome() {
  // a fanned hand of Singularity cards and a strip of servant sprites for the hero
  const showcase = ['fuyuki', 'camelot', 'avalon-le-fae'].map(id => S(id)).filter(Boolean);
  const strip = [...D.servants].sort(() => Math.random() - 0.5).slice(0, 14);
  $app.innerHTML = `<section class="hero">
      <div class="hero-strip" aria-hidden="true">${strip.map(f => imgTag('servant-cards', f.id, 'hero-fig')).join('')}</div>
      <div class="hero-inner">
        <div class="hero-copy">
          <h1>FGO <span>Brawl</span></h1>
          <p class="hero-sub">Summon your servants onto face-down Singularities. When two meet on the same one, it's revealed and they battle for its Holy Grail. Collect 3 Holy Grails, or defeat the enemy's whole team, to win.</p>
          <div class="hero-points"><span>${D.servants.length} servants</span><span>${D.stages.length} Singularities</span><span>${D.ces.length} Craft Essences</span><span>FGO class affinity</span></div>
        </div>
        <div class="hero-cards" aria-hidden="true">${showcase.map((st, i) => `<div class="fan fan-${i}">${stageCard(st, { size: 'sm' })}</div>`).join('')}</div>
      </div>
    </section>
    <section class="modes">
      <div class="mode-name"><label for="name">Master name</label><input id="name" placeholder="Enter a name" maxlength="20">
        <label class="small row" style="gap:8px;margin-top:8px"><input type="checkbox" id="luck" style="min-height:0;width:18px;height:18px"> Luck mode (roll instead of the summoning meter)</label></div>
      <div class="mode mode-cpu"><h2>Play vs CPU</h2><p class="muted">Practice against the computer.</p>
        <div class="seg" role="radiogroup" aria-label="CPU difficulty">${['easy', 'normal', 'hard'].map(l => `<label><input type="radio" name="level" value="${l}" ${l === 'normal' ? 'checked' : ''}><span>${l[0].toUpperCase() + l.slice(1)}</span></label>`).join('')}</div>
        <button id="cpu" class="big">Play vs CPU</button></div>
      <div class="mode mode-friend"><h2>Play a friend</h2><p class="muted">Create a room and send the 4-letter code.</p>
        <button id="create" class="big">Create room</button>
        <div class="row" style="margin-top:10px"><input id="code" placeholder="Code" maxlength="4" style="width:110px;text-transform:uppercase"><button class="ghost" id="join">Join room</button></div></div>
      <div class="mode mode-learn"><h2>New here?</h2><p class="muted">Learn the loadout, the summoning meter, battles and class affinity in a few minutes.</p>
        <a class="btn big" href="/how-to-play.html" target="_blank" rel="noopener">How to play</a>
        <button class="ghost" id="wheelHome" style="margin-top:10px">Class affinity</button></div>
    </section>`;
  const val = id => document.getElementById(id).value;
  const luck = () => document.getElementById('luck').checked;
  const level = () => (document.querySelector('input[name=level]:checked') || {}).value || 'normal';
  try { const n = localStorage.getItem('fgoName'); if (n) document.getElementById('name').value = n; } catch {}
  const name = () => { const n = val('name'); try { localStorage.setItem('fgoName', n); } catch {} return n; };
  document.getElementById('cpu').onclick = () => socket.emit('createRoom', { name: name(), luckMode: luck(), vsCpu: true, cpuLevel: level() });
  document.getElementById('create').onclick = () => socket.emit('createRoom', { name: name(), luckMode: luck() });
  document.getElementById('join').onclick = () => socket.emit('joinRoom', { code: val('code'), name: name() });
  document.getElementById('wheelHome').onclick = showWheel;
}

function renderWaiting() {
  $app.innerHTML = `<div class="panel" style="max-width:520px"><h2>Room ${esc(lobby.code)}</h2>
    <p>Send this code to your opponent. The Holy Grail War starts when they join.</p>
    <p class="muted small">${lobby.luckMode ? 'Luck mode is on.' : 'Summons use the timing meter.'}</p></div>`;
}

// What a CE does for your team, for the highlight on the CE page.
function helpsText(ce, team) {
  if (ce.effect === 'cardBoost') { const h = team.filter(f => f.np.split('/').includes(ce.card)); return h.length ? `+150 for ${h.map(f => esc(f.name)).join(', ')}` : ''; }
  if (ce.effect === 'ownClass') { const h = team.filter(f => f.class === ce.class); return h.length ? `+150 for ${h.map(f => esc(f.name)).join(', ')}` : ''; }
  if (ce.effect === 'lowRarity') { const h = team.filter(f => f.rarity <= 3); return h.length ? `+100 for ${h.map(f => esc(f.name)).join(', ')}` : ''; }
  return '';
}

// Team building runs over three pages: servants, then Singularities, then Craft Essences.
// You can go back at any time; later pages open once the earlier ones are filled in.
function renderLoadout() {
  ui.step = ui.step || 1;
  const budget = game.settings.powerBudget;
  const team = ui.servants.map(SV);
  const power = team.reduce((s, f) => s + f.power, 0);
  const teamClasses = [...new Set(team.map(f => f.class))];
  const servantsOk = ui.servants.length === 3 && power <= budget;
  const stagesOk = Object.keys(ui.stages).length === 3;
  const ceBudget = game.settings.ceBudget, maxCEs = game.settings.maxCEs;
  // a Bond CE leaves with its servant
  ui.ces = ui.ces.filter(id => !C(id).bond || ui.servants.includes(C(id).servant));
  const ceCost = ui.ces.reduce((sum, id) => sum + C(id).cost, 0);
  const bondCount = ui.ces.filter(id => C(id).bond).length;
  const cesOk = ui.ces.length <= maxCEs && ceCost <= ceBudget && bondCount <= game.settings.maxBondCEs;
  const step = Math.min(ui.step, servantsOk ? (stagesOk ? 3 : 2) : 1);
  ui.step = step;

  const steps = [['Servants', servantsOk], ['Singularities', stagesOk], ['Craft Essences', cesOk && ui.ces.length > 0]];
  const header = `<div class="panel steps-panel">
    <div class="wizard">${steps.map(([label, done], i) => {
      const n = i + 1, reachable = n === 1 || (n === 2 && servantsOk) || (n === 3 && servantsOk && stagesOk);
      return `<button class="wstep ${n === step ? 'on' : ''} ${done ? 'done' : ''}" data-step="${n}" ${reachable ? '' : 'disabled'}><span class="wnum">${done && n !== step ? '✓' : n}</span>${label}</button>`;
    }).join('<span class="wline"></span>')}</div>
    <div class="row team-row">
      <div class="team-mini">${team.map(f => `<span class="tm">${imgTag('servant-cards', f.id, 'tm-img')}<span><b>${esc(f.name)}</b><br>${chip(f.class)}${f.power}</span></span>`).join('') || '<span class="muted small">No servants picked yet</span>'}</div>
      <div class="row" style="margin-left:auto"><strong class="${power > budget ? 'neg' : ''}">${power} / ${budget} Power</strong>${step === 3 ? `<strong class="${ceCost > ceBudget ? 'neg' : ''}">Cost ${ceCost} / ${ceBudget}</strong>` : ''}<button class="ghost" id="random">Random team</button><button class="ghost" id="wheelBtn">Class affinity</button></div>
    </div>
    <div class="budget ${power > budget ? 'over' : ''}"><i style="width:${Math.min(100, (power / budget) * 100)}%"></i></div>
  </div>`;

  const classChips = (key, extra = []) => `<div class="chips" role="group" aria-label="Filter by class">${[['all', 'All'], ...extra, ...CLASS_ORDER().map(c => [c, c])].map(([v, l]) =>
    `<button class="fchip ${ui[key] === v ? 'on' : ''}" data-filter="${key}" data-val="${v}" ${CLASS_ORDER().includes(v) ? `style="--fc:${cvar(v)}"` : ''}>${CLASS_ORDER().includes(v) ? classIcon(v, 14) + ' ' : ''}${l}</button>`).join('')}</div>`;

  let body = '';
  if (step === 1) {
    const q = ui.search.toLowerCase();
    const sorters = { name: (a, b) => a.name.localeCompare(b.name), id: (a, b) => Number(a.num) - Number(b.num), power: (a, b) => b.power - a.power || a.name.localeCompare(b.name), class: (a, b) => CLASS_ORDER().indexOf(a.class) - CLASS_ORDER().indexOf(b.class) };
    const list = D.servants.filter(f => !q || f.name.toLowerCase().includes(q) || f.class.toLowerCase().includes(q) || f.np.toLowerCase().includes(q)).sort(sorters[ui.sort]);
    body = `<div class="panel"><div class="row" style="justify-content:space-between"><h2 style="margin:0">1. Summon 3 servants</h2><div class="row">
        <label class="small">Sort by <select id="sort"><option value="name" ${ui.sort === 'name' ? 'selected' : ''}>Name</option><option value="id" ${ui.sort === 'id' ? 'selected' : ''}>Servant number</option><option value="class" ${ui.sort === 'class' ? 'selected' : ''}>Class</option><option value="power" ${ui.sort === 'power' ? 'selected' : ''}>Power</option></select></label>
        <input id="search" placeholder="Search name, class or NP card" value="${esc(ui.search)}"></div></div>
      <p class="muted small">Up to ${budget} Power in total. Power comes from each servant's FGO rarity and max ATK + HP.</p>
      <div class="grid">${list.map(f => {
        const sel = ui.servants.includes(f.id);
        const tooMuch = !sel && (ui.servants.length >= 3 || power + f.power > budget);
        const bd = BOND(f.id);
        return `<button class="card fcard ${sel ? 'sel' : ''} ${tooMuch ? 'dim' : ''}" data-f="${f.id}" data-hasimg ${bd ? `title="Bond CE: ${esc(bd.name)} (cost ${bd.cost}). ${esc(bd.text)}"` : ''}>${imgTag('servant-cards', f.id, 'thumb')}<span class="finfo"><b class="fl-name">${esc(f.name)}</b><span class="fl">${chip(f.class)}</span><span class="fl rar">${stars(f.rarity)}</span><span class="fl small pw-line"><b>${f.power}</b> Power</span><span class="fl" title="${esc(f.npName)}">${npChips(f.np)}</span>${bd ? `<span class="fl sig-line small">Bond: ${esc(bd.name)}</span>` : ''}</span></button>`;
      }).join('')}</div></div>`;
  } else if (step === 2) {
    // how much a Singularity gives the picked servants, and filters by class
    const teamGain = st => team.reduce((s, f) => s + st.bonus[f.class], 0);
    const q = (ui.stageSearch || '').toLowerCase();
    const filt = ui.stageFilter || 'all';
    const pass = st => (!q || st.name.toLowerCase().includes(q) || (st.text || '').toLowerCase().includes(q))
      && (filt === 'all' || (filt === 'team' ? teamClasses.some(c => st.bonus[c] > 0) : st.bonus[filt] > 0));
    const order = ui.stageSort === 'name' ? (a, b) => a.name.localeCompare(b.name)
      : filt !== 'all' && filt !== 'team' ? (a, b) => b.bonus[filt] - a.bonus[filt] || teamGain(b) - teamGain(a)
      : (a, b) => teamGain(b) - teamGain(a) || a.name.localeCompare(b.name);
    body = `<div class="panel"><div class="row" style="justify-content:space-between"><h2 style="margin:0">2. Pick 1 Lostbelt, 1 Singularity and 1 Pseudo-Singularity</h2>
        <div class="row"><label class="small">Sort by <select id="stageSort"><option value="team" ${ui.stageSort !== 'name' ? 'selected' : ''}>Best for my team</option><option value="name" ${ui.stageSort === 'name' ? 'selected' : ''}>Name</option></select></label>
        <input id="stageSearch" placeholder="Search Singularities or effects" value="${esc(ui.stageSearch || '')}"></div></div>
      <p class="muted small">Highlighted rows are your servants' classes. The badge on each card is the total bonus your three servants would get there.</p>
      <div class="row small" style="gap:6px;margin-bottom:6px"><span class="muted">Show Singularities that boost:</span></div>
      ${classChips('stageFilter', [['team', 'My team']])}
      ${['Gold', 'Silver', 'Bronze'].map(fr => {
        const list = D.stages.filter(s => s.frame === fr && pass(s)).sort(order);
        const blurb = { Gold: 'Lostbelts change how the battle works.', Silver: 'Singularities give each class a bonus.', Bronze: 'Pseudo-Singularities add a condition.' }[fr];
        return `<h3>${FRAME_NAME[fr]}s <span class="small muted">· ${blurb}</span> ${ui.stages[fr] ? `<span class="small" style="color:var(--ok)">· ${esc(S(ui.stages[fr]).name)} picked</span>` : ''}</h3>
          <div class="hand-row">${list.map(st => { const g = teamGain(st);
            return stageCard(st, { size: 'sm', hl: teamClasses, sel: ui.stages[fr] === st.id, attrs: `data-s="${st.id}" data-fr="${fr}" title="${esc(st.lore || '')}"`, label: st.name,
              badge: `<span class="gain ${g > 0 ? 'pos' : g < 0 ? 'neg' : ''}">Team ${g > 0 ? '+' : ''}${g}</span>` }); }).join('') || '<span class="muted small">Nothing here matches the filter.</span>'}</div>`;
      }).join('')}</div>`;
  } else {
    const filt = ui.ceFilter || 'all';
    const q = (ui.ceSearch || '').toLowerCase();
    const pass = ce => !ce.bond && (!q || ce.name.toLowerCase().includes(q) || ce.text.toLowerCase().includes(q))
      && (filt === 'all' || (filt === 'team' ? !!helpsText(ce, team) : ce.timing === filt));
    const bonds = ui.servants.map(BOND).filter(Boolean);
    const pickedBond = ui.ces.find(id => C(id).bond);
    const costWithout = id => ui.ces.filter(x => x !== id).reduce((sum, x) => sum + C(x).cost, 0);
    const blocked = ce => !ui.ces.includes(ce.id) && (ui.ces.length >= maxCEs || costWithout(ce.id) + ce.cost > ceBudget);
    const card = ce => { const h = helpsText(ce, team), b = blocked(ce);
      return ceCard(ce, { tag: 'button', sel: ui.ces.includes(ce.id), dim: b, helps: h, attrs: `data-i="${ce.id}" ${b ? `title="${ui.ces.length >= maxCEs ? `You already have ${maxCEs} CEs` : `Over the cost limit of ${ceBudget}`}"` : ''}` }); };
    const filters = [['all', 'All'], ['team', 'Helps my team'], ['battle', 'Battle CEs'], ['instant', '⚡ Instant CEs'], ['beforeSummon', 'Before summoning']];
    body = `<div class="panel"><div class="row" style="justify-content:space-between"><h2 style="margin:0">3. Equip up to ${maxCEs} Craft Essences</h2>
        <input id="ceSearch" placeholder="Search CEs or effects" value="${esc(ui.ceSearch || '')}"></div>
      <div class="ipoints"><b class="${ceCost > ceBudget ? 'neg' : ''}">Cost ${ceCost} / ${ceBudget}</b>
        <span class="pips-cost">${Array.from({ length: maxCEs }, (_, i) => `<i class="${i < ui.ces.length ? 'on' : ''}"></i>`).join('')}</span>
        <span class="small muted">${ui.ces.length} / ${maxCEs} CEs. Costs follow FGO: 1★ 1, 2★ 3, 3★ 5, 4★ 9, 5★ 12.</span></div>
      <p class="muted small"><b>Battle CEs:</b> 1 per battle. <b>⚡ Instant CEs:</b> play them whenever their condition is met, even in the same battle as a Battle CE. <b>Before summoning:</b> used on your turn before you summon. CEs that boost your team are highlighted; ones that won't fit are dimmed.</p>
      <div class="sig-section"><h3>Bond CEs <span class="small muted">· pick at most ${game.settings.maxBondCEs}. It only works for its own servant.</span></h3>
        <div class="hand-row">${bonds.map(card).join('')}</div>
        ${pickedBond ? `<p class="small" style="color:var(--ok)">Building around ${esc(SV(C(pickedBond).servant).name)}: ${esc(C(pickedBond).name)}.</p>` : ''}</div>
      <div class="chips" role="group" aria-label="Filter CEs">${filters.map(([v, l]) => `<button class="fchip ${filt === v ? 'on' : ''}" data-filter="ceFilter" data-val="${v}">${l}</button>`).join('')}</div>
      ${['battle', 'instant', 'beforeSummon'].map(t => {
        const list = D.ces.filter(ce => ce.timing === t && pass(ce)).sort((a, b) => b.rarity - a.rarity || a.name.localeCompare(b.name));
        if (!list.length) return '';
        return `<h3>${{ battle: 'Battle CEs', instant: '⚡ Instant CEs', beforeSummon: 'Before summoning' }[t]}</h3><div class="hand-row">${list.map(card).join('')}</div>`;
      }).join('') || '<p class="muted small">No CEs match the filter.</p>'}</div>`;
  }

  const footer = `<div class="wizard-nav">
    ${step > 1 ? `<button class="ghost" id="prevStep">← Back</button>` : '<span></span>'}
    <span class="small muted">${step === 1 ? (servantsOk ? 'Team ready' : `${3 - ui.servants.length > 0 ? `Pick ${3 - ui.servants.length} more` : 'Over budget'}`) : step === 2 ? `${Object.keys(ui.stages).length} / 3 Singularities` : `${ui.ces.length} / ${maxCEs} CEs · cost ${ceCost} / ${ceBudget}${ceCost > ceBudget ? ' (over the limit)' : ''}`}</span>
    ${step === 1 ? `<button id="nextStep" ${servantsOk ? '' : 'disabled'}>Next: Singularities →</button>`
      : step === 2 ? `<button id="nextStep" ${stagesOk ? '' : 'disabled'}>Next: Craft Essences →</button>`
      : `<button id="lock" ${cesOk ? '' : 'disabled'}>Lock in team</button>`}
  </div>`;

  $app.innerHTML = header + body + footer;

  const keepFocus = (id, key) => { const el = document.getElementById(id); if (!el) return;
    el.oninput = () => { ui[key] = el.value; render(); const n = document.getElementById(id); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }; };
  keepFocus('search', 'search'); keepFocus('stageSearch', 'stageSearch'); keepFocus('ceSearch', 'ceSearch');
  const sortEl = document.getElementById('sort'); if (sortEl) sortEl.onchange = e => { ui.sort = e.target.value; render(); };
  const ss = document.getElementById('stageSort'); if (ss) ss.onchange = e => { ui.stageSort = e.target.value; render(); };
  $app.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => { ui[b.dataset.filter] = b.dataset.val; render(); });
  $app.querySelectorAll('[data-step]').forEach(b => b.onclick = () => { ui.step = Number(b.dataset.step); render(); window.scrollTo(0, 0); });
  $app.querySelectorAll('[data-f]').forEach(b => b.onclick = () => {
    const id = b.dataset.f;
    if (ui.servants.includes(id)) ui.servants = ui.servants.filter(x => x !== id);
    else if (ui.servants.length < 3) ui.servants.push(id);
    render();
  });
  $app.querySelectorAll('[data-s]').forEach(b => b.onclick = () => { ui.stages[b.dataset.fr] = b.dataset.s; render(); });
  $app.querySelectorAll('[data-i]').forEach(b => b.onclick = () => {
    const id = b.dataset.i, ce = C(id);
    if (ui.ces.includes(id)) { ui.ces = ui.ces.filter(x => x !== id); return render(); }
    // only one Bond CE: picking one swaps out any other
    if (ce.bond) ui.ces = ui.ces.filter(x => !C(x).bond);
    if (ui.ces.length >= maxCEs) return toast(`You can equip at most ${maxCEs} CEs. Tap one you picked to remove it.`);
    if (ui.ces.reduce((s, x) => s + C(x).cost, 0) + ce.cost > ceBudget) return toast(`${ce.name} would go over the cost limit of ${ceBudget}.`);
    ui.ces.push(id); render();
  });
  const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
  on('nextStep', () => { ui.step = step + 1; render(); window.scrollTo(0, 0); });
  on('prevStep', () => { ui.step = step - 1; render(); window.scrollTo(0, 0); });
  on('lock', () => send({ type: 'loadout', servants: ui.servants, stages: Object.values(ui.stages), ces: ui.ces }));
  on('wheelBtn', showWheel);
  on('random', () => socket.emit('randomTeam', null, l => {
    ui.servants = l.servants;
    ui.stages = Object.fromEntries(l.stages.map(id => [S(id).frame, id]));
    ui.ces = l.ces;
    ui.step = 3; // jump to the last page to review before locking in
    render(); window.scrollTo(0, 0);
  }));
}

function statusText() {
  const g = game, you = g.you, them = g.players[1 - you];
  const myTurn = g.current === you;
  if (g.phase === 'loadout') return 'Waiting for your opponent to lock in…';
  if (g.phase === 'setup') return g.players[you].setupPlaced ? 'Waiting for your opponent to place a Singularity…' : 'Place 1 Singularity face down to build the field.';
  if (g.phase === 'refill') return g.refillBy === you ? 'Place a new Singularity on the field.' : `${esc(them.name)} is placing a new Singularity…`;
  if (g.phase === 'turn' && myTurn && g.recalling && !ui.pickServant) return 'Your hand is empty: recall one of your standing servants and summon it.';
  if (g.phase === 'turn' && myTurn && ui.pickServant && ui.pickSlot && (g.field.find(x => x.uid === ui.pickSlot) || {}).occupant?.player === you) return 'Double Stand: the smallest zone. Press Space to summon.';
  if (g.phase === 'turn') return myTurn ? (ui.pickServant && ui.pickSlot ? 'Press Space (or Summon) to start the meter.' : !ui.pickServant ? 'Your turn: pick a servant from your hand.' : 'Now pick a Singularity on the field.') : `${esc(them.name)}'s turn…`;
  if (g.phase === 'summon') return g.summon.player === you ? 'Press Space, click or tap to stop in the gold zone!' : `${esc(them.name)} is summoning…`;
  if (g.phase === 'reaction') return g.reaction.player === you ? `${esc(SV(g.reaction.servantId).name)} is about to attack your servant. Evade?` : 'Your opponent is deciding whether to evade…';
  if (g.phase === 'battle') return g.battle.toAct === you ? (g.battle.playable.length ? 'Battle! Play a CE or pass.' : 'Battle! Check the totals, then press Next.') : 'Battle! Waiting for your opponent…';
  if (g.phase === 'over') return g.winner === 'draw' ? 'Draw!' : g.winner === you ? 'You win the Holy Grail War!' : `${esc(them.name)} wins the Holy Grail War.`;
  return '';
}

// After picking a servant or playing a CE, bring the field back into view.
function scrollToField() {
  if (!ui.scrollToField) return;
  ui.scrollToField = false;
  const mat = document.querySelector('.mat');
  if (!mat) return;
  const top = mat.getBoundingClientRect().top + window.scrollY - 70;
  if (Math.abs(window.scrollY - top) > 40) window.scrollTo({ top: Math.max(0, top), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

// The log follows new entries, unless you've scrolled up to read older ones.
let logFollow = true;
document.addEventListener('scroll', e => {
  if (e.target && e.target.id === 'logwrap') { const w = e.target; logFollow = w.scrollHeight - w.scrollTop - w.clientHeight < 30; }
}, true);
function followLog() {
  const w = document.getElementById('logwrap');
  if (w && logFollow) w.scrollTop = w.scrollHeight;
}

function renderGame() {
  const g = game, you = g.you, opp = 1 - you, me = g.players[you], them = g.players[opp];
  const myTurn = g.current === you;
  // servant dots: one per servant, filled while it's still in the game, empty once defeated
  const pips = (pl, side) => { const total = 3, alive = total - pl.servants.defeated.length;
    return `<span class="pips" title="${alive} of ${total} servants left" style="display:inline-flex;gap:5px;vertical-align:middle">${Array.from({ length: total }, (_, i) => `<span class="pip ${i < alive ? 'on' : ''}" style="${i < alive ? `background:var(--${side});border-color:var(--${side})` : ''}"></span>`).join('')}</span>`; };
  const yoursToAct = (g.phase === 'turn' && myTurn) || (g.phase === 'summon' && g.summon.player === you) || (g.phase === 'battle' && g.battle.toAct === you) || (g.phase === 'reaction' && g.reaction.player === you) || (g.phase === 'refill' && g.refillBy === you);
  const ll = lastManifest;
  const grailPile = pl => `<div class="pile"><div class="label">Holy Grails<br><b>${pl.stages.won.length}</b> / ${g.settings.grailsNeeded}</div><div class="grails">${Array.from({ length: g.settings.grailsNeeded }, (_, i) => {
    const id = pl.stages.won[i];
    return id ? `<span class="tip grail-slot won" tabindex="0" data-tip="Holy Grail of ${esc(S(id).name)}">${GRAIL_SVG()}</span>` : `<span class="grail-slot">${GRAIL_SVG('empty')}</span>`;
  }).join('')}</div></div>`;
  const placing = (g.phase === 'setup' && !me.setupPlaced) || (g.phase === 'refill' && g.refillBy === you);

  $app.innerHTML = `<div class="table"><div>
    <div class="side-strip them">
      <div class="strip-row"><div class="who"><b style="color:var(--them)">${esc(them.name)}</b> ${pips(them, 'them')}</div>
        <div class="strip-row">${Array.from({ length: them.servants.handCount }, () => '<div class="token hidden" title="Servant in hand"></div>').join('')}
          ${them.servants.resting.map(id => token(id, { side: 'them', out: true, label: 'RESTING' })).join('')}
          ${them.servants.defeated.map(id => token(id, { side: 'them', out: true, label: 'DEFEATED' })).join('')}</div>
        <span class="small muted">${them.ces.handCount} CE${them.ces.handCount === 1 ? '' : 's'} · ${them.stages.handCount} Singularit${them.stages.handCount === 1 ? 'y' : 'ies'} in hand${them.ces.used.length ? ` · used: ${them.ces.used.map(id => esc(C(id).name)).join(', ')}` : ''}${them.camlann ? ' · Battle of Camlann ready' : ''}</span></div>
      ${grailPile(them)}
    </div>

    <div class="mat">
      <span class="mat-label lbl-top">${esc(them.name).toUpperCase()}'S SIDE</span><span class="mat-label lbl-bottom">YOUR SIDE</span>
      <div class="cardrow">${g.field.map(fieldCard).join('') || '<div class="empty-mat">No Singularities on the field yet.</div>'}</div>
    </div>

    <div class="action">
      ${g.phase === 'over' ? '' : `<div class="status ${yoursToAct ? 'yours' : ''}" style="margin-top:0">${statusText()}</div>`}
      ${ll && g.phase !== 'over' ? `<div class="lastlaunch">Last summon: ${who(ll.who)} · ${esc(SV(ll.servantId).name)} <span class="res ${!ll.hit ? 'miss' : ll.perfect ? 'perfect' : 'hit'}">${!ll.hit ? 'FAILED' : ll.perfect ? 'PERFECT' : 'MANIFESTED'}</span></div>` : ''}
      ${g.phase === 'summon' ? meterHtml() : ''}
      ${g.phase === 'battle' ? battleHtml() : ''}
      ${g.phase === 'reaction' && g.reaction.player === you ? `<div class="row" style="justify-content:center;margin-top:10px">${evadeCEs().map(id => `<button data-evade="${id}" title="${esc(C(id).text)}">⚡ Play ${esc(C(id).name)}</button>`).join('')}<button class="ghost" id="noevade">Stand and fight</button></div>` : ''}
      ${g.phase === 'turn' && myTurn ? turnControls() : ''}
      ${placing ? placeHtml() : ''}
      ${g.phase === 'over' ? `<div class="over-bar"><div class="stats-title ${g.winner === you ? 'win' : g.winner === 'draw' ? '' : 'lose'}" style="font-size:28px">${g.winner === 'draw' ? 'Draw' : g.winner === you ? 'Victory!' : 'Defeat'}</div>
        <div class="row" style="justify-content:center"><button id="openStats">View stats</button><button class="ghost" id="rematch">Rematch</button><button class="ghost" id="newGame">New game</button></div></div>` : ''}
    </div>

    <div class="side-strip you">
      <div>
        <div class="who" style="margin-bottom:8px"><b style="color:var(--you)">${esc(me.name)} (you)</b> ${pips(me, 'you')}</div>
        <div class="hand-row">${me.servants.hand.map(id => token(id, { side: 'you', sel: ui.pickServant === id, attrs: g.phase === 'turn' && myTurn ? `data-pick="${id}"` : '' })).join('')
          || (g.recalling && g.phase === 'turn' && myTurn
            ? g.field.filter(f => f.occupant && f.occupant.player === you).map(f => token(f.occupant.servantId, { side: 'you', sel: ui.pickServant === f.occupant.servantId, attrs: `data-pick="${f.occupant.servantId}"`, label: 'RECALL' })).join('')
            : '<span class="small muted">No servants in hand right now.</span>')}
          ${me.servants.resting.map(id => token(id, { side: 'you', out: true, label: 'RESTING' })).join('')}
          ${me.servants.defeated.map(id => token(id, { side: 'you', out: true, label: 'DEFEATED' })).join('')}</div>
        ${me.failStreak >= g.settings.maxFailStreak ? '<p class="small" style="margin:6px 0 0"><span class="res hit">GUARANTEED</span> You failed ' + g.settings.maxFailStreak + ' summons in a row, so your next summon manifests automatically.</p>'
          : me.failStreak > 0 ? `<p class="small muted" style="margin:6px 0 0">Failed summons in a row: ${me.failStreak} of ${g.settings.maxFailStreak}. Resting servants come back when your hand is empty.</p>` : ''}
        ${me.camlann ? '<p class="small" style="margin:6px 0 0;color:var(--accent)">Battle of Camlann: your next servant to battle gets +150.</p>' : ''}
        <h3>Craft Essences</h3>
        <div class="hand-row">${me.ces.hand.map(id => ceCard(C(id))).join('') || '<span class="small muted">No CEs left</span>'}</div>
        ${!placing && me.stages.hand.length ? `<h3>Singularities in hand</h3><div class="minis" style="gap:0">${me.stages.hand.map(id => `<span title="${esc(S(id).name)}">${stageCard(S(id), { size: 'mini' })}</span>`).join('')}</div>` : ''}
      </div>
      ${grailPile(me)}
    </div>
  </div><div>
    ${g.lastBattle ? lastBattleHtml(g.lastBattle) : ''}
    <div class="panel"><h2>Log</h2><p class="small muted" style="margin:-6px 0 6px">Hover or tap a CE or Singularity for its effect.</p><div class="logwrap" id="logwrap"><div class="log">${g.log.map(l => `<div>${logHtml(l)}</div>`).join('')}</div></div></div>
  </div></div>`;
  bindGame();
  followLog();
  scrollToField();
}

function statsHtml() {
  const g = game, you = g.you, st = g.stats;
  if (!st) return `<p style="text-align:center">${esc(g.endReason)}</p><div class="row" style="justify-content:center"><button id="rematch">Rematch</button></div>`;
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '–');
  const rows = [
    ['Holy Grails', s => s.grails],
    ['Battles won', s => `${s.battlesWon} / ${s.battles}`],
    ['Servants defeated', s => s.kos],
    ['Servants lost', s => s.defeated],
    ['Summons', s => s.summons],
    ['Manifest rate', s => pct(s.manifested, s.summons)],
    ['Perfect summons', s => s.perfect],
    ['Failed to manifest', s => s.failed],
    ['Forced manifestations', s => s.forced],
    ['CEs used', s => s.cesUsed],
    ['Best battle total', s => s.bestTotal],
    ['Total bonus Power earned', s => s.bonusTotal],
  ];
  const mvp = p => {
    const fs = Object.entries(st[p].servants);
    if (!fs.length) return null;
    fs.sort((a, b) => (b[1].wins * 3 + b[1].kos * 2 + b[1].manifested) - (a[1].wins * 3 + a[1].kos * 2 + a[1].manifested));
    return fs[0];
  };
  const mvpCard = p => { const m = mvp(p); if (!m) return ''; const [id, x] = m;
    const f = SV(id);
    return `<div class="mvp ${sideCls(p)}" data-hasimg><div class="mvp-pic" style="--c:${cvar(f.class)}">${imgTag('servant-cards', id, 'mvp-img')}</div><div class="mvp-text"><div class="small muted">${p === you ? 'Your' : 'Their'} MVP</div><b class="mvp-name">${esc(f.name)}</b><div>${chip(f.class)} <b>${f.power}</b> Power</div><div class="small">${x.wins} battle win${x.wins === 1 ? '' : 's'} · ${x.kos} defeated · manifested ${x.manifested}/${x.summons}</div></div></div>`; };
  const title = g.winner === 'draw' ? 'Draw' : g.winner === you ? 'Victory!' : 'Defeat';
  return `<div class="stats-screen">
    <div class="stats-title ${g.winner === you ? 'win' : g.winner === 'draw' ? '' : 'lose'}">${title}</div>
    <p class="muted" style="text-align:center;margin:0 0 12px">${esc(g.endReason)}</p>
    <div class="mvps">${mvpCard(you)}${mvpCard(1 - you)}</div>
    <div class="scroll"><table class="stats-table"><tr><th></th><th style="color:var(--you)">${esc(g.players[you].name)}</th><th style="color:var(--them)">${esc(g.players[1 - you].name)}</th></tr>
      ${rows.map(([label, fn]) => `<tr><td>${label}</td><td>${fn(st[you])}</td><td>${fn(st[1 - you])}</td></tr>`).join('')}</table></div>
    <h3>Servants</h3>
    <div class="scroll"><table class="stats-table"><tr><th>Servant</th><th>Summons</th><th>Manifested</th><th>Battles</th><th>Wins</th><th>Defeated</th></tr>
      ${[you, 1 - you].flatMap(p => st[p].roster.map(id => { const x = st[p].servants[id] || { summons: 0, manifested: 0, battles: 0, wins: 0, kos: 0 };
        return `<tr><td><span style="color:var(--${sideCls(p) === 'you' ? 'you' : 'them'})">●</span> ${esc(SV(id).name)}${g.players[p].servants.defeated.includes(id) ? ' <span class="small muted">(fallen)</span>' : ''}</td><td>${x.summons}</td><td>${x.manifested}</td><td>${x.battles}</td><td>${x.wins}</td><td>${x.kos}</td></tr>`; })).join('')}</table></div>
  </div>`;
}

// The stats window opens over the board and can be closed and reopened.
function showStats() {
  const m = document.getElementById('modal');
  m.innerHTML = `<div class="modal-card stats-card" role="dialog" aria-label="Game stats"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Game stats</h2><button class="ghost" id="closeStats">Close</button></div>
    ${statsHtml()}<div class="row" style="justify-content:center;margin-top:14px"><button id="statsRematch">Rematch</button><button class="ghost" id="statsNew">New game</button></div></div>`;
  m.hidden = false;
  const close = () => (m.hidden = true);
  document.getElementById('closeStats').onclick = close;
  m.onclick = e => { if (e.target === m) close(); };
  document.getElementById('statsRematch').onclick = () => { close(); socket.emit('rematch'); };
  document.getElementById('statsNew').onclick = () => { try { localStorage.removeItem('fgoSeat'); } catch {} location.reload(); };
}

// End of game: a pop-up with the winner and their MVP, then the stats window.
function showWinner() {
  const g = game, st = g.stats;
  if (!st) return;
  const mvpOf = p => { const fs = Object.entries(st[p].servants); if (!fs.length) return null;
    fs.sort((a, b) => (b[1].wins * 3 + b[1].kos * 2 + b[1].manifested) - (a[1].wins * 3 + a[1].kos * 2 + a[1].manifested)); return fs[0]; };
  const w = g.winner === 'draw' ? null : g.winner;
  const m = w === null ? null : mvpOf(w);
  const f = m ? SV(m[0]) : null;
  const m2 = document.getElementById('modal');
  m2.innerHTML = `<div class="modal-card winner-card ${w === null ? '' : w === g.you ? 'win' : 'lose'}" role="dialog" aria-label="Winner">
    <div class="stats-title ${w === null ? '' : w === g.you ? 'win' : 'lose'}">${w === null ? 'Draw!' : w === g.you ? 'Victory!' : 'Defeat'}</div>
    <p style="margin:4px 0 0;font-size:18px">${w === null ? esc(g.endReason) : `<b>${esc(g.players[w].name)}</b> wins the Holy Grail War`}</p>
    ${w !== null ? `<p class="small muted" style="margin:2px 0 0">${esc(g.endReason)}</p>` : ''}
    ${f ? `<div class="winner-mvp" data-hasimg><div class="mvp-label">MVP</div><div class="winner-card-art ${sideCls(w)}" data-hasimg style="--c:${cvar(f.class)}">${imgTag('servant-cards', f.id, 'card-art')}<div class="fig-fallback">${esc(f.name)}</div></div>
      <div class="mvp-name" style="font-size:26px">${esc(f.name)}</div><div>${chip(f.class)} <b>${f.power}</b> Power</div>
      <div class="small muted">${m[1].wins} battle win${m[1].wins === 1 ? '' : 's'} · ${m[1].kos} defeated · manifested ${m[1].manifested}/${m[1].summons}</div></div>` : ''}
    <div class="row" style="justify-content:center;margin-top:14px"><button id="winStats">View stats</button><button class="ghost" id="winClose">Close</button></div></div>`;
  m2.hidden = false;
  document.getElementById('winStats').onclick = showStats;
  document.getElementById('winClose').onclick = () => (m2.hidden = true);
  m2.onclick = e => { if (e.target === m2) m2.hidden = true; };
}

const seenSlots = new Set();
function fieldCard(f) {
  const g = game, you = g.you;
  const st = f.stageId ? S(f.stageId) : null;
  const ownHere = f.occupant && f.occupant.player === you;
  // your own Singularity can be a target too (a Double Stand), just not for the servant already standing there
  const clickable = g.phase === 'turn' && g.current === you && (ui.mode === 'peek' ? !f.faceUp : !(ownHere && ui.pickServant === f.occupant.servantId));
  const isTarget = (g.summon && g.summon.uid === f.uid) || (g.battle && g.battle.uid === f.uid) || (g.reaction && g.reaction.uid === f.uid);
  // animations play once: deal when a card first appears, flip when it first turns face up
  const deal = !seenSlots.has(f.uid) ? (isMe(f.placedBy) ? 'bottom' : 'top') : null; seenSlots.add(f.uid);
  const flip = f.faceUp && !seenFaceUp.has(f.uid); if (f.faceUp) seenFaceUp.add(f.uid);
  const occKey = f.occupant ? `${f.occupant.player}:${f.occupant.servantId}` : '';
  const arrive = f.occupant && seenOccupant.get(f.uid) !== occKey; seenOccupant.set(f.uid, occKey);
  const inBattle = g.battle && g.battle.uid === f.uid;
  // during a battle both servants stand on the card: yours on the left
  const standing = inBattle
    ? `<div class="standing duo">${[you, 1 - you].map((p, i) => `${i ? '<span class="vs-mark">VS</span>' : ''}<div class="${p === g.battle.attacker ? 'arrive' : ''}">${figure(g.battle.servants[p], sideCls(p), i === 0)}</div>`).join('')}</div>`
    : f.occupant ? `<div class="standing ${arrive ? 'arrive' : ''}">${figure(f.occupant.servantId, sideCls(f.occupant.player))}</div>
      <span class="owner-flag ${sideCls(f.occupant.player)}">${isMe(f.occupant.player) ? 'YOURS' : 'THEIRS'}</span>` : '';
  const tag = inBattle ? 'BATTLE'
    : g.reaction && g.reaction.uid === f.uid ? `UNDER ATTACK · ${esc(SV(g.reaction.servantId).name)}`
    : g.summon && g.summon.uid === f.uid ? (g.summon.doubleStand ? `DOUBLE STAND · ${esc(SV(g.summon.servantId).name)}` : isMe(g.summon.player) ? `YOUR TARGET · ${esc(SV(g.summon.servantId).name)}` : `INCOMING · ${esc(SV(g.summon.servantId).name)}`)
    : ui.pickSlot === f.uid ? (ownHere ? 'DOUBLE STAND' : 'SELECTED')
    : st && !f.faceUp ? (isMe(f.placedBy) ? (f.occupant ? 'FACE DOWN' : 'FACE DOWN · YOURS') : 'SEEN') : '';
  return stageCard(st, {
    size: inBattle ? 'lg' : '', down: !st, flip, deal, tag, sel: ui.pickSlot === f.uid, target: isTarget, standing,
    attrs: clickable ? `data-slot="${f.uid}"` : '', label: st ? st.name : 'Face-down Singularity',
  });
}

function turnControls() {
  const me = game.players[game.you];
  const med = me.ces.hand.find(id => C(id).effect === 'peek') && game.field.some(f => !f.faceUp && !f.stageId);
  const pre = me.ces.hand.find(id => C(id).effect === 'preempt');
  const hint = ui.mode === 'peek' ? 'Click a face-down Singularity to look at it.' : 'Pick a servant and a Singularity, then press <kbd>Space</kbd> or Summon.';
  return `<div class="row" style="margin-top:14px">
    <button id="go" ${ui.pickServant && ui.pickSlot && !ui.mode ? '' : 'disabled'}>Summon${ui.pickServant ? ` ${esc(SV(ui.pickServant).name)}` : ''}</button>
    ${med ? `<button class="ghost" id="peek" title="${esc(C('meditation').text)}">${ui.mode === 'peek' ? 'Cancel' : 'Use Meditation'}</button>` : ''}
    ${pre ? `<button class="ghost" id="preempt" title="${esc(C(pre).text)}">Use Preemption</button>` : ''}
    ${me.preempt ? '<span class="res perfect">PREEMPTION: wider zone</span>' : ''}
    <span class="small muted">${hint}</span></div>`;
}

function placeHtml() {
  const me = game.players[game.you];
  return `<h3 style="text-align:center">Choose a Singularity to place face down</h3><div class="hand-row" style="justify-content:center">${me.stages.hand.map(id =>
    stageCard(S(id), { size: 'sm', attrs: `data-place="${id}"`, label: `Place ${S(id).name}` })).join('')}</div>`;
}

function scoreList(lines, total, key) {
  return `<table class="live">${lines.map(([l, v]) => {
    const k = `${key}|${l}|${v}`;
    const fresh = !seenLines.has(k); seenLines.add(k);
    return `<tr class="${fresh ? 'newline' : ''}"><td>${esc(l)}</td><td class="${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${v > 0 ? '+' : ''}${v}</td></tr>`;
  }).join('')}<tr class="total"><td>Total</td><td>${total}</td></tr></table>`;
}

function battleHtml() {
  const b = game.battle, you = game.you, st = S(b.stageId);
  const key = `${b.uid}:${b.servants[0]}:${b.servants[1]}`;
  const side = p => { const f = SV(b.servants[p]); const lead = b.leader === p; return `<div class="fighter ${sideCls(p)} ${lead ? 'leading' : ''}"><div class="small"><b>${who(p)}</b> · ${p === b.attacker ? 'summoned in' : 'defending'}${lead ? ' · <b>winning</b>' : ''}</div>
    <div class="sb-head" data-hasimg>${imgTag('servant-cards', f.id, 'sb-card')}<div><div class="fname">${esc(f.name)}</div>${chip(f.class)} ${npChips(f.np)}</div></div>
    ${b.blocked && b.blocked[p] ? `<div class="small neg">Can't play CEs (${esc(b.blocked[p])})</div>` : ''}
    ${scoreList(b.score[p].lines, b.score[p].total, `${key}:${p}`)}</div>`; };
  const mine = b.toAct === you;
  return `<div style="margin-top:12px"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Battle on ${esc(st.name)}</h2><button class="ghost" id="wheelBtn2">Class affinity</button></div>
    <p class="small muted">${st.text ? `${esc(st.text)} · ` : ''}${b.forced ? 'Forced manifestation: −30 for the servant summoned in · ' : ''}${b.maxCEs ? `up to ${b.maxCEs} Battle CE${b.maxCEs === 1 ? '' : 's'} each, plus any ⚡ Instant CEs whose condition is met` : 'no CEs here'} · ties go to the defender</p>
    <div class="versus">${side(you)}<div class="vs">VS</div>${side(1 - you)}</div>
    ${mine && !b.playable.length ? `<div class="row" style="justify-content:center;margin-top:10px"><span class="small muted">You have no CEs you can play here.</span><button id="pass">Next →</button></div>` : ''}
    ${mine && b.playable.length ? `<h3>Your move</h3><div class="row">${b.playable.map(id => {
      const ce = C(id);
      return `<button class="${ce.bond ? 'sigbtn' : ce.timing === 'instant' ? 'instbtn' : ''}" data-ce="${id}" title="${esc(ce.text)}">${ce.timing === 'instant' ? '⚡ ' : ce.bond ? '♥ ' : ''}Play ${esc(ce.name)}</button>`; }).join('')}<button class="ghost" id="pass">Pass</button></div>` : ''}</div>`;
}

function lastBattleHtml(lb) {
  const you = game.you;
  const tbl = p => `<table>${lb.score[p].lines.map(([l, v]) => `<tr><td>${esc(l)}</td><td>${v > 0 ? '+' : ''}${v}</td></tr>`).join('')}<tr class="total"><td>Total</td><td>${lb.score[p].total}</td></tr></table>`;
  return `<div class="panel"><h2>Last battle: ${esc(S(lb.stageId).name)}</h2>
    <p><b style="color:${lb.winner === you ? 'var(--ok)' : lb.winner === null || lb.winner === undefined ? 'var(--accent)' : 'var(--bad)'}">${lb.doubleKO ? 'Ragnarök: nobody won' : lb.winner === you ? 'You won the Holy Grail' : 'They won the Holy Grail'}</b></p>
    <h3 style="color:var(--you)">You</h3>${tbl(you)}<h3 style="color:var(--them)">Them</h3>${tbl(1 - you)}</div>`;
}

function meterHtml() {
  const L = game.summon;
  const mine = L.player === game.you;
  const tgt = game.field.find(x => x.uid === L.uid);
  const tgtName = tgt && tgt.stageId ? S(tgt.stageId).name : 'a face-down Singularity';
  const tgtWho = tgt && tgt.occupant ? ` (${isMe(tgt.occupant.player) ? 'your' : `${esc(game.players[tgt.occupant.player].name)}'s`} ${esc(SV(tgt.occupant.servantId).name)})` : ' (empty)';
  return `<div style="margin-top:12px"><h2>${mine ? `Summon ${esc(SV(L.servantId).name)}!` : `${esc(game.players[L.player].name)} is summoning ${esc(SV(L.servantId).name)}`}</h2>
    <p class="target-line">Target: <b>${esc(tgtName)}</b>${tgtWho}</p><div class="meter" id="meter" tabindex="0" aria-label="Summoning meter">
    <div class="zone" style="left:${(L.zoneCenter - L.zoneWidth / 2) * 100}%;width:${L.zoneWidth * 100}%"></div>
    <div class="perf" style="left:${(L.zoneCenter - L.perfectWidth / 2) * 100}%;width:${L.perfectWidth * 100}%"></div>
    <div class="marker" id="marker"></div><div class="timer" id="mtimer"></div></div>
    <p class="small muted">${L.doubleStand ? 'Double Stand: the smallest zone of all.' : L.occupied ? 'Occupied Singularity: smaller zone.' : 'Empty Singularity.'}${L.preempt ? ' Preemption: 10% wider.' : ''}${mine ? ' Press <kbd>Space</kbd>, click or tap to stop.' : ''}</p></div>`;
}

// ---------- the summoning meter ----------
function markerAt(L, sec) { const s = L.start + (L.dir * sec) / L.sweepSeconds; const u = ((s % 2) + 2) % 2; return u <= 1 ? u : 2 - u; }
function startMeter(L) {
  stopMeter();
  meter = { L, t0: performance.now(), raf: 0, sent: false };
  const step = now => {
    if (!meter) return;
    const sec = (now - meter.t0) / 1000;
    const m = document.getElementById('marker'), t = document.getElementById('mtimer');
    if (m) m.style.left = markerAt(meter.L, sec) * 100 + '%';
    if (t) t.style.width = Math.min(100, (sec / meter.L.timeLimitSeconds) * 100) + '%';
    meter.raf = requestAnimationFrame(step);
  };
  meter.raf = requestAnimationFrame(step);
}
function stopMeter() { if (meter) cancelAnimationFrame(meter.raf); meter = null; }
function pressMeter() {
  if (!meter || meter.sent || !game || game.phase !== 'summon' || game.summon.player !== game.you) return;
  meter.sent = true;
  send({ type: 'stopSummon', elapsedMs: performance.now() - meter.t0 });
}
function trySummon() {
  if (!game || game.phase !== 'turn' || game.current !== game.you || !ui.pickServant || !ui.pickSlot || ui.mode) return;
  if (trySummon.sent === `${game.turn}|${game.log.length}`) return; // one request per state
  trySummon.sent = `${game.turn}|${game.log.length}`;
  send({ type: 'startSummon', servantId: ui.pickServant, uid: ui.pickSlot });
}
function evadeCEs() {
  const me = game.players[game.you];
  return (me.ces.hand || []).filter(id => C(id).effect === 'evade');
}

// Space starts the summon (once a servant and Singularity are picked) and stops the meter.
// Handled on the window in the capture phase so a focused button never eats it.
window.addEventListener('keydown', e => {
  if (e.code !== 'Space' || !game) return;
  const tag = document.activeElement && document.activeElement.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat) return;
  if (game.phase === 'summon') pressMeter();
  else if (game.phase === 'turn') trySummon();
}, true);
window.addEventListener('keyup', e => {
  if (e.code === 'Space' && game) { const t = document.activeElement && document.activeElement.tagName; if (t !== 'INPUT' && t !== 'SELECT' && t !== 'TEXTAREA') e.preventDefault(); }
}, true);

// ---------- wiring ----------
function bindGame() {
  const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
  const m = document.getElementById('meter'); if (m) m.onpointerdown = e => { e.preventDefault(); pressMeter(); };
  on('rematch', () => socket.emit('rematch'));
  on('openStats', showStats);
  on('newGame', () => { try { localStorage.removeItem('fgoSeat'); } catch {} location.reload(); });
  on('wheelBtn2', showWheel);
  $app.querySelectorAll('[data-evade]').forEach(b => b.onclick = () => send({ type: 'evade', ceId: b.dataset.evade }));
  on('noevade', () => send({ type: 'passReaction' }));
  on('pass', () => { ui.scrollToField = true; send({ type: 'battlePass' }); });
  on('go', trySummon);
  on('peek', () => { ui.mode = ui.mode === 'peek' ? null : 'peek'; render(); });
  on('preempt', () => send({ type: 'beforeSummon', ceId: game.players[game.you].ces.hand.find(id => C(id).effect === 'preempt') }));
  $app.querySelectorAll('[data-ce]').forEach(b => b.onclick = () => {
    ui.scrollToField = true; // watch the CE land on the battle card
    send({ type: 'battleCE', ceId: b.dataset.ce });
  });
  $app.querySelectorAll('[data-place]').forEach(b => b.onclick = () => send({ type: 'placeStage', stageId: b.dataset.place }));
  $app.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => {
    ui.pickServant = ui.pickServant === b.dataset.pick ? null : b.dataset.pick;
    if (ui.pickServant) ui.scrollToField = true; // next: pick a Singularity on the field
    render();
  });
  $app.querySelectorAll('[data-slot]').forEach(b => b.onclick = () => {
    const uid = Number(b.dataset.slot);
    const me = game.players[game.you];
    if (ui.mode === 'peek') { send({ type: 'beforeSummon', ceId: me.ces.hand.find(id => C(id).effect === 'peek'), uid }); ui.mode = null; return; }
    ui.pickSlot = ui.pickSlot === uid ? null : uid; render();
  });
}
})();
