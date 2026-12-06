/**
 * Studio tools: rulers, guides, grid / safe-area overlays, element inspector and live edit.
 * Plain browser JavaScript served inline. It must not contain backticks, "${" or a closing script tag.
 * It relies on the globals of the main studio script (viewport, stage, frame, zoom, panX, panY, applyTransform).
 */
export const STUDIO_TOOLS_SCRIPT = String.raw`
(function () {
  var state = { rulers: false, grid: false, safe: false, bleed: false, inspect: false };
  var swatches = [];
  var textStyles = { prefix: 'ts', styles: [] };
  var project = null;
  var guides = [];
  var selected = null; // { index, tag }
  var lastMsg = null; // { cls, text } shown in the panel; survives the live reload that follows a save
  var overlay = document.getElementById('overlay');
  var hoverBox = document.getElementById('hoverBox');
  var selBox = document.getElementById('selBox');
  var rulerH = document.getElementById('rulerH');
  var rulerV = document.getElementById('rulerV');
  var panelBody = document.getElementById('panelBody');
  var safeInput = document.getElementById('safeInput');
  var bleedInput = document.getElementById('bleedInput');
  var GUIDE_KEY = 'hypercanvas-guides:' + location.host;

  try { guides = JSON.parse(localStorage.getItem(GUIDE_KEY) || '[]'); } catch (e) { guides = []; }
  function saveGuides() { try { localStorage.setItem(GUIDE_KEY, JSON.stringify(guides)); } catch (e) {} }

  function loadProject() {
    var extras = Promise.all([
      fetch('/__api/swatches').then(function (r) { return r.json(); }).then(function (j) { swatches = j.swatches || []; }, function () {}),
      fetch('/__api/styles').then(function (r) { return r.json(); }).then(function (j) { textStyles = { prefix: j.prefix || 'ts', styles: j.styles || [] }; }, function () {})
    ]);
    return fetch('/__api/project').then(function (r) { return r.json(); }).then(function (p) { project = p; return extras; }).then(redraw);
  }

  function boards() {
    var doc = frame.contentDocument;
    return doc ? Array.prototype.slice.call(doc.querySelectorAll('.artboard')) : [];
  }
  function boardId(el, i) { return el.getAttribute('data-artboard') || el.id || ('artboard-' + (i + 1)); }

  window.toggle = function (key) {
    state[key] = !state[key];
    var btn = document.getElementById('btn' + key.charAt(0).toUpperCase() + key.slice(1));
    if (btn) btn.classList.toggle('on', state[key]);
    if (key === 'rulers') viewport.classList.toggle('rulers', state.rulers);
    if (key === 'inspect') {
      viewport.classList.toggle('inspecting', state.inspect);
      viewport.classList.toggle('interact', state.inspect);
      if (!state.inspect) { selected = null; hoverBox.style.display = 'none'; selBox.style.display = 'none'; }
    }
    redraw();
  };

  function div(cls, css) {
    var d = document.createElement('div');
    d.className = cls;
    d.style.cssText = css;
    return d;
  }

  function redraw() {
    overlay.innerHTML = '';
    var list = boards();
    var doc = frame.contentDocument;
    list.forEach(function (el, i) {
      var r = el.getBoundingClientRect();
      var base = 'left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px;';
      var info = project && project.artboards.filter(function (a) { return a.id === boardId(el, i); })[0];
      if (state.grid && info && info.gridCss) {
        var g = div('ab-grid', base + 'background:' + info.gridCss + ';background-repeat:no-repeat');
        g.setAttribute('data-overlay', 'grid');
        overlay.appendChild(g);
      }
      if (state.safe) {
        var m = Math.max(1, Number(safeInput.value) || 24);
        var s = div('ab-safe', 'left:' + (r.left + m) + 'px;top:' + (r.top + m) + 'px;width:' + Math.max(0, r.width - 2 * m) + 'px;height:' + Math.max(0, r.height - 2 * m) + 'px;');
        s.setAttribute('data-overlay', 'safe');
        overlay.appendChild(s);
      }
    });
    if (state.bleed) list.forEach(function (el) {
      var r = el.getBoundingClientRect();
      var b = Math.max(1, Math.min(200, Number(bleedInput.value) || 11));
      var bx = div('ab-bleed', 'left:' + (r.left - b) + 'px;top:' + (r.top - b) + 'px;width:' + (r.width + 2 * b) + 'px;height:' + (r.height + 2 * b) + 'px;');
      bx.setAttribute('data-overlay', 'bleed');
      overlay.appendChild(bx);
      var L = 14, GAP = 4, lo = b + GAP;
      // crop marks sit outside the bleed, in line with the trim edges (one horizontal and one vertical per corner)
      [[r.left, r.top, -1, -1], [r.right, r.top, 1, -1], [r.left, r.bottom, -1, 1], [r.right, r.bottom, 1, 1]].forEach(function (c) {
        var x = c[0], y = c[1], sx = c[2], sy = c[3];
        var h = div('ab-crop', 'left:' + (sx < 0 ? x - lo - L : x + lo) + 'px;top:' + y + 'px;width:' + L + 'px;height:1px;');
        var vv = div('ab-crop', 'left:' + x + 'px;top:' + (sy < 0 ? y - lo - L : y + lo) + 'px;width:1px;height:' + L + 'px;');
        h.setAttribute('data-overlay', 'crop'); vv.setAttribute('data-overlay', 'crop');
        overlay.appendChild(h); overlay.appendChild(vv);
      });
    });
    var W = doc ? Math.max(doc.documentElement.scrollWidth, 1) : 1;
    var H = doc ? Math.max(doc.documentElement.scrollHeight, 1) : 1;
    guides.forEach(function (g) {
      var el = g.axis === 'h'
        ? div('guide h', 'left:0;top:' + g.pos + 'px;width:' + W + 'px;')
        : div('guide v', 'top:0;left:' + g.pos + 'px;height:' + H + 'px;');
      el.setAttribute('data-overlay', 'guide');
      overlay.appendChild(el);
    });
    drawRulers();
    drawSelection();
  }

  // ---------- rulers ----------
  function niceStep(zoomLevel) {
    var steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];
    for (var i = 0; i < steps.length; i++) if (steps[i] * zoomLevel >= 60) return steps[i];
    return steps[steps.length - 1];
  }
  function drawRuler(canvas, horizontal) {
    var rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    var dpr = window.devicePixelRatio || 1;
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    var ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, rect.width, rect.height);
    ctx.fillStyle = '#9aa3b2';
    ctx.strokeStyle = '#4b5365';
    ctx.font = '10px system-ui, sans-serif';
    var step = niceStep(zoom);
    var pan = horizontal ? panX : panY;
    var offset = 20; // the ruler starts after the corner
    var len = horizontal ? rect.width : rect.height;
    var start = Math.floor((0 - pan + offset) / zoom / step) * step;
    var end = (len + offset - pan) / zoom;
    for (var v = start; v <= end; v += step) {
      var pos = pan + v * zoom - offset;
      ctx.beginPath();
      if (horizontal) { ctx.moveTo(pos + 0.5, 12); ctx.lineTo(pos + 0.5, 20); } else { ctx.moveTo(12, pos + 0.5); ctx.lineTo(20, pos + 0.5); }
      ctx.stroke();
      if (horizontal) ctx.fillText(String(v), pos + 3, 10);
      else { ctx.save(); ctx.translate(10, pos + 3); ctx.rotate(-Math.PI / 2); ctx.fillText(String(v), 0, 0); ctx.restore(); }
    }
  }
  function drawRulers() {
    if (!state.rulers) return;
    // canvases are replaced elements, so left/right/top/bottom do not stretch them: size them explicitly
    rulerH.style.width = Math.max(0, viewport.clientWidth - 20) + 'px';
    rulerV.style.height = Math.max(0, viewport.clientHeight - 20) + 'px';
    drawRuler(rulerH, true);
    drawRuler(rulerV, false);
  }

  function startGuideDrag(axis, e) {
    e.stopPropagation();
    e.preventDefault();
    if (e.shiftKey) { guides = []; saveGuides(); redraw(); return; }
    var rect = viewport.getBoundingClientRect();
    var g = { axis: axis, pos: 0 };
    guides.push(g);
    function move(ev) {
      g.pos = Math.round(axis === 'h' ? (ev.clientY - rect.top - panY) / zoom : (ev.clientX - rect.left - panX) / zoom);
      redraw();
    }
    function up(ev) {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      var screen = axis === 'h' ? ev.clientY - rect.top : ev.clientX - rect.left;
      if (screen < 20) guides.splice(guides.indexOf(g), 1); // dropped back on the ruler: delete
      saveGuides();
      redraw();
    }
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    move(e);
  }
  rulerH.addEventListener('mousedown', function (e) { startGuideDrag('h', e); });
  rulerV.addEventListener('mousedown', function (e) { startGuideDrag('v', e); });
  safeInput.addEventListener('input', redraw);
  bleedInput.addEventListener('input', redraw);

  // ---------- inspector ----------
  function allElements(doc) { return doc.querySelectorAll('*'); }
  function indexOfEl(el) { return Array.prototype.indexOf.call(allElements(el.ownerDocument), el); }
  function toHex(rgb) {
    var m = String(rgb).match(/rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/);
    if (!m) return '#000000';
    return '#' + [m[1], m[2], m[3]].map(function (n) { return ('0' + Number(n).toString(16)).slice(-2); }).join('');
  }
  function describe(el) {
    var s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    var cls = Array.prototype.slice.call(el.classList).slice(0, 3).join('.');
    if (cls) s += '.' + cls;
    return s;
  }
  function placeBox(box, el) {
    var r = el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = r.left + 'px';
    box.style.top = r.top + 'px';
    box.style.width = r.width + 'px';
    box.style.height = r.height + 'px';
  }
  function currentSelected() {
    var doc = frame.contentDocument;
    if (!doc || !selected) return null;
    var el = allElements(doc)[selected.index];
    return el && el.tagName.toLowerCase() === selected.tag ? el : null;
  }
  function drawSelection() {
    var el = currentSelected();
    if (el) placeBox(selBox, el); else selBox.style.display = 'none';
  }

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function showPanel(el) {
    var cs = frame.contentWindow.getComputedStyle(el);
    var r = el.getBoundingClientRect();
    var ab = el.closest('.artboard');
    var abr = ab ? ab.getBoundingClientRect() : null;
    var editableText = el.children.length === 0 && ['SCRIPT', 'STYLE', 'IMG'].indexOf(el.tagName) < 0;
    var html = '<div class="kv" id="pSel"><b>' + esc(describe(el)) + '</b></div>' +
      '<div class="kv" id="pSize">' + Math.round(r.width) + ' x ' + Math.round(r.height) + ' px' +
      (abr ? ' at ' + Math.round(r.left - abr.left) + ', ' + Math.round(r.top - abr.top) + ' (in artboard)' : '') + '</div>' +
      '<div class="kv">' + esc(cs.fontFamily.split(',')[0]) + ' ' + esc(cs.fontSize) + ' / ' + esc(cs.fontWeight) + '</div>' +
      '<div class="kv src" id="pSrc">locating source...</div>' +
      '<h3 style="margin-top:12px">Edit</h3>';
    if (editableText) html += '<div class="row"><label>Text</label><textarea id="eText">' + esc(el.textContent) + '</textarea></div>';
    var tsPrefix = textStyles.prefix + '-';
    var currentTs = Array.prototype.slice.call(el.classList).filter(function (c) { return c.indexOf(tsPrefix) === 0; })[0] || '';
    if (textStyles.styles.length) {
      html += '<div class="row"><label>Text style</label><select id="eStyle"><option value="">(none)</option>' +
        textStyles.styles.map(function (n) { var full = tsPrefix + n; return '<option value="' + esc(full) + '"' + (full === currentTs ? ' selected' : '') + '>' + esc(n) + '</option>'; }).join('') +
        '</select></div>';
    }
    html += '<div class="row"><label>Color</label><input type="color" id="eColor" value="' + toHex(cs.color) + '"></div>' +
      '<div class="row"><label>Background</label><input type="color" id="eBg" value="' + toHex(cs.backgroundColor) + '"></div>' +
      '<div class="row"><label>Font size</label><input type="text" id="eSize" value="' + esc(cs.fontSize) + '"></div>' +
      (swatches.length
        ? '<div class="hint">Brand swatches: click = text color, shift-click = background</div><div class="swatches">' +
          swatches.map(function (s) { return '<button class="swatch" data-hex="' + esc(s.hex) + '" title="' + esc(s.name + ' ' + s.hex + (s.pantone ? ' · ' + s.pantone : '')) + '" style="background:' + esc(s.hex) + '"></button>'; }).join('') + '</div>'
        : '') +
      '<button id="eApply" style="margin-top:8px;width:100%">Apply to source</button><div id="eMsg"></div>';
    panelBody.innerHTML = html;
    var i = selected.index;
    fetch('/__api/locate?i=' + i + '&tag=' + encodeURIComponent(selected.tag)).then(function (r) { return r.json(); }).then(function (loc) {
      var n = document.getElementById('pSrc');
      if (n) n.textContent = loc.error ? loc.error : loc.file + ':' + loc.line;
    });
    Array.prototype.forEach.call(panelBody.querySelectorAll('.swatch'), function (b) {
      b.addEventListener('click', function (e) { document.getElementById(e.shiftKey ? 'eBg' : 'eColor').value = b.getAttribute('data-hex'); });
    });
    document.getElementById('eApply').addEventListener('click', function () { applyEdit(el, cs, editableText, currentTs); });
    if (lastMsg) { var m0 = document.getElementById('eMsg'); m0.className = lastMsg.cls; m0.textContent = lastMsg.text; }
  }

  function applyEdit(el, cs, editableText, currentTs) {
    var body = { docIndex: selected.index, tag: selected.tag, style: {} };
    var msg = document.getElementById('eMsg');
    if (editableText) {
      var t = document.getElementById('eText').value;
      if (t !== el.textContent) body.text = t;
    }
    var color = document.getElementById('eColor').value;
    if (color !== toHex(cs.color)) body.style['color'] = color;
    var bg = document.getElementById('eBg').value;
    if (bg !== toHex(cs.backgroundColor)) body.style['background-color'] = bg;
    var size = document.getElementById('eSize').value.trim();
    if (size && size !== cs.fontSize) body.style['font-size'] = size;
    if (!Object.keys(body.style).length) delete body.style;
    var styleSel = document.getElementById('eStyle');
    if (styleSel && styleSel.value !== currentTs) {
      body.classes = { add: styleSel.value ? [styleSel.value] : [], remove: currentTs ? [currentTs] : [] };
    }
    if (body.text === undefined && !body.style && !body.classes) { lastMsg = { cls: 'err', text: 'Nothing changed.' }; msg.className = 'err'; msg.textContent = 'Nothing changed.'; return; }
    fetch('/__api/edit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        lastMsg = { cls: res.ok ? 'ok' : 'err', text: res.ok ? 'Saved (' + res.j.changed.join(', ') + ') at ' + res.j.file + ':' + res.j.line : res.j.error };
        var cur = document.getElementById('eMsg');
        if (cur) { cur.className = lastMsg.cls; cur.textContent = lastMsg.text; }
      });
  }

  function attachFrame() {
    var doc = frame.contentDocument;
    if (!doc) return;
    doc.addEventListener('mousemove', function (e) {
      if (!state.inspect) return;
      var el = e.target;
      if (el && el.nodeType === 1) placeBox(hoverBox, el);
    });
    doc.addEventListener('mouseleave', function () { hoverBox.style.display = 'none'; });
    doc.addEventListener('click', function (e) {
      if (!state.inspect) return;
      e.preventDefault();
      e.stopPropagation();
      var el = e.target;
      if (!el || el.nodeType !== 1) return;
      selected = { index: indexOfEl(el), tag: el.tagName.toLowerCase() };
      lastMsg = null;
      drawSelection();
      showPanel(el);
    }, true);
    redraw();
    var el = currentSelected();
    if (el && state.inspect) showPanel(el);
  }

  // Redraw whenever the view moves or the page reloads.
  var baseApply = applyTransform;
  applyTransform = function () { baseApply(); drawRulers(); };
  frame.addEventListener('load', function () { loadProject().then(attachFrame, attachFrame); });
  window.addEventListener('resize', redraw);
  if (frame.contentDocument && frame.contentDocument.readyState === 'complete') { loadProject().then(attachFrame, attachFrame); }
})();
`;
