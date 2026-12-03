// Class icons: the images in /images/class-icons (Saber.png, Archer.png, Lancer.png,
// Rider.png, Caster.png, Assassin.png, Berserker.png). They're shown as they are, so
// use the full-color FGO-style class emblems on a transparent background.
window.CLASS_ICON_URL = cls => `/images/class-icons/${cls}.png`;
window.classIcon = (cls, size = 14) =>
  `<img class="cicon" src="${window.CLASS_ICON_URL(cls)}" width="${size}" height="${size}" alt="" aria-hidden="true" onerror="this.remove()">`;
