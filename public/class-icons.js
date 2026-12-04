// Class icons: the images in /images/class-icons, named by the class in lowercase
// (saber.png, archer.png, … alter-ego.png). They're shown in full color.
// all three Beast classes (Beast-D, Beast-S, Beast-U) share beast.png
window.CLASS_ICON_URL = cls => `/images/class-icons/${/^beast/i.test(cls) ? 'beast' : String(cls).toLowerCase().replace(/\s+/g, '-')}.png`;
window.classIcon = (cls, size = 14) =>
  `<img class="cicon" src="${window.CLASS_ICON_URL(cls)}" width="${size}" height="${size}" alt="" aria-hidden="true" onerror="this.remove()">`;
