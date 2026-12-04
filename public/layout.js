// Image layout shared by the game and the Image Studio.
//   sprites[id] = { x, y, scale }  -> where the battle sprite stands on its disk
//                                     (x, y in % of the figure's width; scale 1 = fit)
//   cards[id]   = { x, y, zoom }   -> the crop of the servant's card art everywhere else
//                                     (x, y = focus point in % of the image; zoom 1 = fill)
//   nicknames[id] = 'Saber'        -> short name shown under the servant on the field
// The saved layout comes from data/image-layout.json (sent with /api/data). Changes made
// in the Studio are kept in this browser until that file is replaced in the repo.
(() => {
  const KEY = 'fgoImageLayout';
  const SPRITE_DEFAULT = { x: 0, y: 0, scale: 1 };
  const CARD_DEFAULT = { x: 50, y: 25, zoom: 1 };
  let saved = { sprites: {}, cards: {}, nicknames: {} };

  const local = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null') || { sprites: {}, cards: {} }; } catch { return { sprites: {}, cards: {} }; } };
  const L = {
    SPRITE_DEFAULT, CARD_DEFAULT,
    setSaved(layout) { saved = { sprites: {}, cards: {}, nicknames: {}, ...(layout || {}) }; },
    saved: () => saved,
    local,
    setLocal(layout) { try { localStorage.setItem(KEY, JSON.stringify(layout)); } catch {} },
    clearLocal() { try { localStorage.removeItem(KEY); } catch {} },
    // what's in effect in this browser: the saved file, with any Studio changes on top
    merged() { const l = local(); return { sprites: { ...saved.sprites, ...l.sprites }, cards: { ...saved.cards, ...l.cards }, nicknames: { ...saved.nicknames, ...(l.nicknames || {}) } }; },
    // the name under a servant on the field: its nickname if it has one
    nick(id, fallback) { const n = (L.merged().nicknames[id] || '').trim(); return n || fallback; },
    sprite(id) { return { ...SPRITE_DEFAULT, ...(L.merged().sprites[id] || {}) }; },
    card(id) { return { ...CARD_DEFAULT, ...(L.merged().cards[id] || {}) }; },
    // CSS custom properties for a figure's sprite
    spriteVars(id) { const s = L.sprite(id); return `--sx:${s.x}%;--sy:${s.y}%;--ss:${s.scale}`; },
    // inline style for a card-art <img> inside a .crop box
    cardStyle(id) { const c = L.card(id); return `object-position:${c.x}% ${c.y}%;transform-origin:${c.x}% ${c.y}%;transform:scale(${c.zoom})`; },
  };
  window.ImageLayout = L;
})();
