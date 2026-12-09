/* ============================================================
 * Z19 UI Runtime  v2.0.0  -  SillyTavern 第三方扩展（ES Module）
 *
 * 仓库根目录：manifest.json / index.js / style.css / regex-scripts.json
 * 安装：酒馆 → 扩展 → Install Extension → 填 GitHub 仓库地址
 *
 * 修复了旧版 z19-click-extension 的两个问题：
 *   1) 旧 index.js 顶层没有调用 install()，且 manifest 没配 activate 钩子，
 *      模块被加载但事件从未绑定 → 按钮点了没反应。
 *      本版在模块加载时立即自执行绑定（IIFE），并额外导出 init() 供钩子调用，双保险。
 *   2) 加入聊天区作用域守卫，只接管 #chat / .mes_text / .z19s 内的元素，
 *      不会误触酒馆自身 UI 上同名的 data-tab / data-filter / data-search 等控件。
 *
 * 兼容旧版导出的名字：install / uninstall / onEnable / onDisable / init
 * 可选：控制台执行  await Z19UI.installRegex()   把 22 条正则写入「正则」扩展
 *       await Z19UI.uninstallRegex()  移除（按 scriptName 去重，不动其它脚本）
 *
 * 注意：本文件含 export，不能整份粘进 F12 控制台；
 *   控制台粘贴请用 Z19_全设施_运行时.js（纯 IIFE 版，无 export）。
 * ============================================================ */

/* ============================================================
 * Z19 全设施 UI 运行时  v1.0
 * 配合「Z19_全设施_一键导入.json」使用（24 个设施）
 *
 * 为什么需要它：SillyTavern 的消息渲染链是
 *   正则 -> Markdown -> DOMPurify.sanitize
 * DOMPurify 会剥掉 <script> 与内联 onclick，且清洗后没有执行阶段，
 * 所以交互必须由一份页面级全局脚本用「事件委托」接管。
 *
 * 注入一次即可（三选一）：
 *   1) 酒馆助手 / 任意 Custom JS 扩展，粘贴本文件全部内容
 *   2) 用户设置 -> 自定义 JS / Custom CSS&JS
 *   3) F12 控制台临时粘贴（刷新后失效，仅用于测试）
 *
 * 特性：
 *   - 幂等（重复注入不会重复绑定）
 *   - capture 阶段委托，流式输出 / 后插入的消息同样生效
 *   - 所有查询限定在触发元素所在的 .z19s 容器内，兼容多条界面同屏
 *   - 兼容 ST 给 class 加 custom- 前缀、给 id 加前缀的情况
 *   - 找不到酒馆输入框时，自动写入界面内置的 driver 兜底文本框
 * ============================================================ */
(function () {
  'use strict';
  if (window.__Z19_ALL_UI__) return;
  window.__Z19_ALL_UI__ = true;

  var bound = false;

  /* ---------- 作用域工具 ---------- */
  function scopeOf(el) {
    if (!el || !el.closest) return document.body;
    return el.closest('[class*="z19s"]') || el.closest('[class*="z19c"]') || document.body;
  }
  // 只接管聊天消息里的界面，避免误触酒馆自身 UI 上同名的 data-* 控件
  // （data-tab / data-filter / data-search / data-close 等在酒馆界面里很常见）
  function inChat(el) {
    if (!el || !el.closest) return false;
    return !!(el.closest('.mes_text') || el.closest('#chat') ||
              el.closest('[class*="z19s"]') || el.closest('[class*="z19c"]'));
  }
  // ST 可能给 id 加 custom- 前缀，精确查不到时做包含匹配兜底
  function byId(root, id) {
    if (!root) return null;
    var el = null;
    try { el = root.querySelector('#' + id); } catch (e) {}
    if (el) return el;
    var all = root.querySelectorAll('[id]');
    for (var i = 0; i < all.length; i++) {
      if (all[i].id && all[i].id.indexOf(id) >= 0) return all[i];
    }
    return null;
  }
  // ST 会给 class 加 custom- 前缀，故用包含匹配
  function byClass(root, cls) {
    if (!root) return [];
    var out = [], all = root.querySelectorAll('[class]');
    for (var i = 0; i < all.length; i++) {
      if ((' ' + all[i].className + ' ').indexOf(cls) >= 0) out.push(all[i]);
    }
    return out;
  }
  function toggle(el, cls, on) {
    if (!el || !el.classList) return;
    if (on === undefined) el.classList.toggle(cls);
    else if (on) el.classList.add(cls); else el.classList.remove(cls);
  }

  /* ---------- 写入酒馆输入框 ---------- */
  function docs() {
    var wins = [window], seen = [window];
    try { if (window.parent && seen.indexOf(window.parent) < 0) { wins.push(window.parent); seen.push(window.parent); } } catch (e) {}
    try { if (window.top && seen.indexOf(window.top) < 0) wins.push(window.top); } catch (e) {}
    var out = [];
    for (var i = 0; i < wins.length; i++) {
      try { if (wins[i] && wins[i].document) out.push(wins[i].document); } catch (e) {}
    }
    return out;
  }
  function findBox() {
    var ds = docs();
    for (var i = 0; i < ds.length; i++) {
      var d = ds[i], ta;
      try {
        ta = d.getElementById('send_textarea') || d.querySelector('#send_form textarea') ||
             d.querySelector('textarea#send_textarea') || d.querySelector('#send_textarea');
      } catch (e) { continue; }
      if (ta) return { el: ta, ce: false };
      try {
        var ce = d.querySelector('#send_form [contenteditable="true"]');
        if (ce) return { el: ce, ce: true };
      } catch (e) {}
    }
    return null;
  }
  function writeBox(f, text) {
    try { f.el.focus(); } catch (e) {}
    if (f.ce) {
      f.el.textContent = text;
      f.el.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    var proto = f.el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(f.el, text); else f.el.value = text;
    f.el.dispatchEvent(new Event('input', { bubbles: true }));
    f.el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function driverOf(root) {
    var ta = byId(root, 'driver-text') || byId(root, 'xhs-driver-text') ||
             byId(root, 'ph-driver-text') || byId(root, 'player-driver-text');
    if (!ta) {
      var all = root.querySelectorAll('textarea[readonly]');
      if (all.length) ta = all[0];
    }
    return { ta: ta, box: ta ? ta.parentElement : null };
  }
  function send(text, root) {
    if (!text) return 'empty';
    var f = findBox();
    if (f) { writeBox(f, text); return 'box'; }
    var dr = driverOf(root);
    if (dr.ta) {
      dr.ta.value = text;
      if (dr.box) dr.box.style.display = 'block';
      try { dr.ta.focus(); dr.ta.select(); } catch (e) {}
      return 'driver';
    }
    try { navigator.clipboard.writeText(text); } catch (e) {}
    return 'clipboard';
  }

  /* ---------- 通用小组件 ---------- */
  function toast(msg) {
    var d = document.createElement('div');
    d.setAttribute('data-z19-toast', '1');
    d.textContent = msg;
    d.style.cssText = 'position:fixed;left:50%;top:14%;transform:translateX(-50%);z-index:2147483647;' +
      'max-width:82vw;padding:12px 18px;border-radius:10px;background:#1d9bf0;color:#fff;' +
      'font:600 14px/1.5 system-ui,-apple-system,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.4);text-align:center';
    (document.body || document.documentElement).appendChild(d);
    setTimeout(function () { try { d.remove(); } catch (e) {} }, 2200);
  }
  function appendDM(root, text, bump) {
    var list = byId(root, 'dm-list') || byId(root, 'dm-pool');
    if (list) {
      var row = document.createElement('div');
      row.textContent = text;
      row.style.cssText = 'padding:4px 2px;font-size:12px;color:#00ced1';
      list.appendChild(row);
      try { list.scrollTop = list.scrollHeight; } catch (e) {}
    }
    if (bump) {
      var cnt = byId(root, 'dm-counter');
      if (cnt) {
        var m = /(\d+)/.exec(cnt.textContent || '');
        if (m) cnt.textContent = (cnt.textContent || '').replace(m[1], String(parseInt(m[1], 10) + 1));
      }
    }
  }
  // 模板 CSS 里定义了 #view-profile，但部分卡漏写了对应 DOM 节点：
  // 这里按需补建一个档案面板，让「直播 / 档案」Tab 真正有东西可切。
  function ensureProfileView(root) {
    var vp = byId(root, 'view-profile');
    if (vp) return vp;
    vp = document.createElement('div');
    vp.id = 'view-profile';
    var info = root.querySelector('[class*="streamer-info"]');
    var box = document.createElement('div');
    box.textContent = info ? String(info.textContent || '').trim() : '主播档案';
    box.style.cssText = 'padding:16px;color:#e8edf5;font:600 14px/1.7 system-ui,sans-serif';
    vp.appendChild(box);
    var back = document.createElement('button');
    back.setAttribute('data-z19-onclick', 'showLiveView()');
    back.textContent = '◀ 返回直播';
    back.style.cssText = 'margin:0 16px 16px;padding:6px 14px;border:0;border-radius:6px;' +
      'background:#ff9000;color:#000;font-weight:700;cursor:pointer';
    vp.appendChild(back);
    var live = byId(root, 'view-live');
    if (live && live.parentElement) live.parentElement.insertBefore(vp, live.nextSibling);
    else root.appendChild(vp);
    return vp;
  }

  /* ---------- 搜索 ---------- */
  function inputFor(kind, root) {
    if (kind === 'ph') return byId(root, 'ph-search-input');
    if (kind === 'xhs') return byId(root, 'xhs-search-input');
    if (kind === 'zp') return byId(root, 'q');
    return byId(root, 'q') || root.querySelector('input[type="text"]:not([readonly])');
  }
  function searchCmd(kind, v) {
    if (kind === 'ph') return '在Pornhub搜索' + (v || '热门内容');
    if (kind === 'xhs') return '（在小黄书搜索' + (v || '热门') + '）';
    if (kind === 'zp') return '（在拼肉肉搜索' + (v || '热门') + '）';
    return '（搜索' + (v || '热门') + '）';
  }
  function doSearch(kind, root) {
    var inp = inputFor(kind, root);
    var v = inp ? String(inp.value || '').trim() : '';
    send(searchCmd(kind, v), root);
    if (inp && !inp.readOnly) inp.value = '';
  }

  /* ---------- 纯 UI 切换（不写指令） ---------- */
  function switchPart(el, root) {
    var idx = parseInt(el.getAttribute('data-part'), 10) || 0;
    var chips = root.querySelectorAll('[data-part]');
    for (var i = 0; i < chips.length; i++) toggle(chips[i], 'active', chips[i] === el);
    var titles = ['分镜 P1', '分镜 P2', '分镜 P3', '分镜 P4', '分镜 P5'];
    var t = byId(root, 'p-cam-title'); if (t) t.textContent = '🎥 ' + (titles[idx] || titles[0]);
    var d = byId(root, 'p-cam-desc'); if (d) d.textContent = '当前为第 ' + (idx + 1) + ' 段分镜画面';
    var p = byId(root, 'p-prog'); if (p) p.style.width = ([33, 66, 100][idx] || 33) + '%';
  }
  function switchTab(el, root) {
    var tabs = root.querySelectorAll('[data-tab]');
    for (var i = 0; i < tabs.length; i++) toggle(tabs[i], 'on', tabs[i] === el);
    var val = el.getAttribute('data-tab');
    var secs = root.querySelectorAll('[data-sec]');
    for (var j = 0; j < secs.length; j++) {
      secs[j].style.display = (val === 'all' || secs[j].getAttribute('data-sec') === val) ? '' : 'none';
    }
  }
  function switchFilter(el, root) {
    var fs = root.querySelectorAll('[data-filter]');
    for (var i = 0; i < fs.length; i++) toggle(fs[i], 'on', fs[i] === el);
  }
  function switchPhoto(el, root) {
    var ts = root.querySelectorAll('[data-photo]');
    for (var i = 0; i < ts.length; i++) toggle(ts[i], 'on', ts[i] === el);
    var idx = el.getAttribute('data-photo');
    var panels = root.querySelectorAll('[data-photo-panel], [id*="photo-"]');
    for (var j = 0; j < panels.length; j++) {
      panels[j].style.display = String(panels[j].getAttribute('data-photo-panel') || '').indexOf(idx) >= 0 ? '' : 'none';
    }
  }
  function toggleFav(el, root) {
    var on = el.classList ? !el.classList.contains('on') : true;
    toggle(el, 'on', on);
    var txt = byId(root, 'favtxt'); if (txt) txt.textContent = on ? '已收藏' : '收藏';
  }
  function openSheet(el, root) {
    var key = el.getAttribute('data-open-sheet');
    var sheet = byId(root, 'sheet-' + key);
    if (!sheet) {
      var masks = byClass(root, 'mask');
      for (var i = 0; i < masks.length; i++) if ((masks[i].id || '').indexOf(key) >= 0) { sheet = masks[i]; break; }
    }
    if (sheet) sheet.style.display = 'flex';
  }
  function closeSheet(el, root) {
    var box = el.closest ? (el.closest('[class*="mask"]') || el.parentElement) : null;
    if (box) box.style.display = 'none';
    else {
      var masks = byClass(root, 'mask');
      for (var i = 0; i < masks.length; i++) masks[i].style.display = 'none';
    }
  }
  function goHome(root) {
    var home = byId(root, 'ph-home-view'), detail = byId(root, 'ph-detail-view');
    if (home) home.style.display = '';
    if (detail) detail.style.display = 'none';
  }
  function maybeDetail(cmd, root) {
    var home = byId(root, 'ph-home-view'), detail = byId(root, 'ph-detail-view');
    if (!home || !detail) return;
    if (/生成|查看|详情/.test(cmd)) { home.style.display = 'none'; detail.style.display = ''; }
  }

  /* ---------- 原 onclick 函数派发（不 eval） ---------- */
  function parseCall(s) {
    var m = /^\s*([\w$]+)\s*\(([\s\S]*)\)\s*$/.exec(s || '');
    if (!m) return null;
    var args = [], raw = m[2], re = /'[^']*'|"[^"]*"|[^,]+/g, x;
    while ((x = re.exec(raw)) !== null) {
      var v = x[0].trim();
      if (v.length >= 2 && ((v[0] === "'" && v[v.length - 1] === "'") || (v[0] === '"' && v[v.length - 1] === '"'))) {
        v = v.slice(1, -1);
      }
      args.push(v);
    }
    return { fn: m[1], args: args };
  }
  function dispatchCall(raw, el, root) {
    var c = parseCall(raw);
    if (!c) return;
    var a = c.args, i, arr;
    switch (c.fn) {
      case 'scrollToDM': {
        var name = a[0] || '', tag = a[1] || '';
        var title = byId(root, 'dm-title');
        if (title) title.textContent = '私信已解锁 · 来自【' + name + '】(#' + tag + ')';
        var pop = byId(root, 'dm-popup');
        if (pop) {
          pop.style.boxShadow = '0 0 22px rgba(255,140,0,.85)';
          try { pop.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) {}
          setTimeout(function () { pop.style.boxShadow = 'none'; }, 1200);
        }
        send('（订阅解锁私信：' + name + '）', root);
        break;
      }
      case 'switchFilm': {
        var n = parseInt(a[0], 10) || 0;
        arr = root.querySelectorAll('[id*="reel-"]');
        for (i = 0; i < arr.length; i++) toggle(arr[i], 'playing', (arr[i].id || '').indexOf('reel-' + n) >= 0);
        var vp = byId(root, 'scr-viewport');
        if (vp && arr[n]) vp.textContent = arr[n].textContent;
        break;
      }
      case 'alert':
        toast(a[0] || '');
        break;
      case 'showLiveView':
      case 'showProfileView': {
        var isLive = c.fn === 'showLiveView';
        var vl = byId(root, 'view-live'), vp2 = ensureProfileView(root);
        if (vl) vl.style.display = isLive ? 'block' : 'none';
        if (vp2) vp2.style.display = isLive ? 'none' : 'block';
        var tl = byId(root, 'tab-live'), tp = byId(root, 'tab-profile');
        if (tl) toggle(tl, 'active', isLive);
        if (tp) toggle(tp, 'active', !isLive);
        break;
      }
      case 'sendGift':
        appendDM(root, '🎁 赠送礼物：' + (a[0] || ''), true);
        send('（赠送礼物：' + (a[0] || '') + '）', root);
        break;
      case 'postDanmaku': {
        var inp = byId(root, 'dm-input');
        var txt = inp ? String(inp.value || '').trim() : '';
        if (txt) {
          appendDM(root, '[我] ' + txt, true);
          if (inp) inp.value = '';
          send('（发送弹幕：' + txt + '）', root);
        }
        break;
      }
      case 'switchCam': {
        var t1 = byId(root, 'cctv-cam-title'), d1 = byId(root, 'cctv-cam-desc');
        if (t1) t1.textContent = a[0] || '';
        if (d1) d1.textContent = a[2] || '';
        arr = byClass(root, 'cam-node');
        for (i = 0; i < arr.length; i++) toggle(arr[i], 'active', arr[i] === el);
        break;
      }
      case 'selectStrain':
        arr = byClass(root, 'strain-card');
        for (i = 0; i < arr.length; i++) toggle(arr[i], 'selected', arr[i] === el);
        send('（选择毒株：' + (a[0] || '') + '）', root);
        break;
      case 'toggleMod':
        toggle(el, 'on');
        break;
      default:
        break;
    }
  }

  /* ---------- 点击委托 ---------- */
  function onClick(ev) {
    var t = ev.target;
    if (!t || !t.closest || !inChat(t)) return;
    var root = scopeOf(t), el;

    // 1) 原 onclick 函数（已转成 data-z19-onclick）
    el = t.closest('[data-z19-onclick]');
    if (el) {
      ev.preventDefault();
      dispatchCall(el.getAttribute('data-z19-onclick'), el, root);
      return;
    }

    // 2) 纯 UI 态（可叠加，不写指令）
    if ((el = t.closest('[data-part]'))) switchPart(el, root);
    if ((el = t.closest('[data-follow]'))) {
      var on = el.classList && !el.classList.contains('done');
      toggle(el, 'done', on);
      el.textContent = on ? '已关注' : '+ 关注';
    }
    if ((el = t.closest('[data-toggle]'))) toggle(el, 'on');
    if ((el = t.closest('[data-tab]'))) switchTab(el, root);
    if ((el = t.closest('[data-filter]'))) switchFilter(el, root);
    if ((el = t.closest('[data-photo]'))) switchPhoto(el, root);
    if ((el = t.closest('[data-fav]'))) toggleFav(el, root);
    if ((el = t.closest('[data-open-sheet]'))) openSheet(el, root);
    if ((el = t.closest('[data-close]'))) closeSheet(el, root);
    if ((el = t.closest('[data-home]'))) goHome(root);

    // 3) 搜索 / 弹幕 / 指令（写输入框）
    if ((el = t.closest('[data-ph-search]'))) { ev.preventDefault(); doSearch('ph', root); return; }
    if ((el = t.closest('[data-xhs-search]'))) { ev.preventDefault(); doSearch('xhs', root); return; }
    if ((el = t.closest('[data-zp-search]'))) { ev.preventDefault(); doSearch('zp', root); return; }
    if ((el = t.closest('[data-search]'))) { ev.preventDefault(); doSearch('generic', root); return; }
    if ((el = t.closest('[data-send-dm]'))) {
      ev.preventDefault();
      var di = byId(root, 'player-dm-in');
      var dm = di ? String(di.value || '').trim() : '';
      if (dm) {
        appendDM(root, '[我] ' + dm, false);
        if (di) di.value = '';
        send('（发送弹幕：' + dm + '）', root);
      }
      return;
    }
    if ((el = t.closest('[data-cmd]'))) {
      ev.preventDefault();
      var cmd = el.getAttribute('data-cmd');
      if (cmd) { send(cmd, root); maybeDetail(cmd, root); }
      return;
    }
  }

  /* ---------- 回车搜索 ---------- */
  function onKey(ev) {
    if (ev.key !== 'Enter') return;
    var t = ev.target;
    if (!t || !inChat(t)) return;
    if (t.tagName !== 'INPUT' || t.type === 'radio' || t.type === 'checkbox') return;
    var root = scopeOf(t);
    var id = t.id || '';
    var kind = id.indexOf('ph-search') >= 0 ? 'ph' : (id.indexOf('xhs') >= 0 ? 'xhs' : (root.querySelector('[data-zp-search]') ? 'zp' : 'generic'));
    var attr = kind === 'ph' ? 'data-ph-search' : (kind === 'xhs' ? 'data-xhs-search' : (kind === 'zp' ? 'data-zp-search' : 'data-search'));
    if (!root.querySelector('[' + attr + ']')) return;
    ev.preventDefault();
    doSearch(kind, root);
  }

  // 绑定 / 解绑（供扩展的 enable / disable 钩子调用，幂等）
  function bind() {
    if (bound) return;
    bound = true;
    window.__Z19_ALL_UI__ = true;
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);
  }
  function unbind() {
    if (!bound) return;
    bound = false;
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
    window.__Z19_ALL_UI__ = false;
  }
  bind();
  window.__Z19_UI_CORE__ = { bind: bind, unbind: unbind };
})();


/* ============================================================
 * SillyTavern 扩展入口（ES Module）
 * 上面的 IIFE 在模块加载时已完成绑定；这里提供生命周期钩子与调试接口。
 * ============================================================ */
export const VERSION = '2.0.0';

function core() { return window.__Z19_UI_CORE__ || null; }

export function status() {
    return { version: VERSION, bound: !!window.__Z19_ALL_UI__, extension: true };
}
export function install() {
    const c = core();
    if (c) c.bind();
    return status();
}
export function uninstall() {
    const c = core();
    if (c) c.unbind();
    return status();
}
export function onEnable() { return install(); }
export function onDisable() { return uninstall(); }
export function init() {
    const s = install();
    try { console.info('[Z19-UI] runtime v' + VERSION + ' ready, bound=' + s.bound); } catch (e) {}
    return s;
}

/* ---------- 可选：把 22 条正则灌进「正则」扩展 ---------- */
const REGEX_URL = new URL('./regex-scripts.json', import.meta.url);

async function loadRegexScripts() {
    const res = await fetch(REGEX_URL);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error('regex-scripts.json 不是数组');
    return data.filter(function (s) {
        return s && typeof s.scriptName === 'string' && s.scriptName.indexOf('Z19-UI · ') === 0;
    });
}

// 第三方扩展位于 /scripts/extensions/third-party/<name>/，上溯三级到 /scripts/
async function getStSettings() {
    try {
        const m = await import('../../../st-context.js');
        const ctx = typeof m.getContext === 'function' ? m.getContext() : null;
        if (ctx && ctx.extensionSettings) {
            return { settings: ctx.extensionSettings, save: ctx.saveSettingsDebounced };
        }
    } catch (e) { /* 旧版 ST 无 st-context.js，继续兜底 */ }
    try {
        const m = await import('../../../script.js');
        if (m && m.extension_settings) {
            return { settings: m.extension_settings, save: m.saveSettingsDebounced };
        }
    } catch (e) { /* 继续兜底 */ }
    if (window.extension_settings) {
        return { settings: window.extension_settings, save: window.saveSettingsDebounced };
    }
    return null;
}

export async function installRegex() {
    const ctx = await getStSettings();
    if (!ctx || !ctx.settings) {
        return { ok: false, reason: '无法访问扩展设置；请在「正则」扩展里手动 Import regex-scripts.json' };
    }
    let list;
    try { list = await loadRegexScripts(); }
    catch (e) { return { ok: false, reason: '读取 regex-scripts.json 失败：' + e.message }; }

    const names = new Set(list.map(function (s) { return s.scriptName; }));
    const current = Array.isArray(ctx.settings.regex) ? ctx.settings.regex : (ctx.settings.regex = []);
    // 只替换同名的 Z19-UI 脚本，用户其它正则原样保留
    ctx.settings.regex = current.filter(function (s) { return !(s && names.has(s.scriptName)); });
    ctx.settings.regex.push(...list);
    try { if (typeof ctx.save === 'function') await ctx.save(); } catch (e) {}
    return { ok: true, count: list.length, note: '已写入；刷新页面或重开「正则」面板即可看到' };
}

export async function uninstallRegex() {
    const ctx = await getStSettings();
    if (!ctx || !ctx.settings) return { ok: false, reason: '无法访问扩展设置' };
    let list;
    try { list = await loadRegexScripts(); }
    catch (e) { return { ok: false, reason: e.message }; }
    const names = new Set(list.map(function (s) { return s.scriptName; }));
    if (Array.isArray(ctx.settings.regex)) {
        ctx.settings.regex = ctx.settings.regex.filter(function (s) { return !(s && names.has(s.scriptName)); });
    }
    try { if (typeof ctx.save === 'function') await ctx.save(); } catch (e) {}
    return { ok: true, note: '已移除 Z19-UI 正则；刷新页面生效' };
}

// 暴露给控制台 / 其它扩展
window.Z19UI = {
    VERSION: VERSION,
    init: init, install: install, uninstall: uninstall,
    onEnable: onEnable, onDisable: onDisable, status: status,
    installRegex: installRegex, uninstallRegex: uninstallRegex
};
