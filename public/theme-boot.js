// Apply the saved appearance before the stylesheet paints to avoid a style flash.
(function () {
  try {
    var raw = localStorage.getItem('eleganza.preferences');
    var prefs = raw ? JSON.parse(raw) : {};
    var root = document.documentElement;
    var themes = { umbrella: 'dark', cosmos: 'dark', paper: 'light', terminal: 'dark', gilded: 'dark', aurora: 'dark', obsidian: 'dark', nord: 'dark', dawn: 'light' };
    var defaults = { umbrella: 'crimson', cosmos: 'mint', paper: 'amber', terminal: 'lime', gilded: 'champagne', aurora: 'azure', obsidian: 'mint', nord: 'azure', dawn: 'azure' };
    var accents = ['crimson', 'mint', 'azure', 'violet', 'amber', 'rose', 'champagne', 'lime'];
    var radii = ['sharp', 'soft', 'pill'];
    var fonts = ['sans', 'mono', 'serif'];
    var style = themes[prefs.style] ? prefs.style : (prefs.theme === 'light' ? 'paper' : 'umbrella');
    root.dataset.style = style;
    root.dataset.theme = themes[style];
    root.dataset.accent = accents.indexOf(prefs.accent) >= 0 ? prefs.accent : defaults[style];
    root.dataset.density = prefs.density === 'compact' ? 'compact' : 'comfortable';
    root.dataset.radius = radii.indexOf(prefs.radius) >= 0 ? prefs.radius : (style === 'umbrella' ? 'sharp' : 'soft');
    root.dataset.font = fonts.indexOf(prefs.font) >= 0 ? prefs.font : 'sans';
    root.dataset.effects = prefs.effects === false ? 'off' : 'on';
    root.dataset.motion = prefs.motion === false ? 'off' : 'on';
    root.dataset.blur = prefs.blur === false ? 'off' : 'on';
    root.style.colorScheme = themes[style];
  } catch (error) {
    // localStorage can be unavailable in hardened browsers; defaults still paint.
  }
})();
