/*
 * DeepSeek Float - page adapter (injected into the DeepSeek web page).
 *
 * This script only runs inside the DeepSeek web page:
 *  - reads the composer / mode buttons / reply DOM
 *  - streams incremental reply text back to Rust via WebView2 web messages
 *  - never talks to DeepSeek's internal network APIs directly
 *
 * Rust -> page entry points live on window.__DSF__:
 *   submit(payload), filesInjected(requestId, path), filesFailed(requestId, message),
 *   stop(), newChat(), setMode(mode, value), probe(token), ping()
 *
 * Page -> Rust messages are strings prefixed with "__DSF__" followed by JSON.
 */
(function () {
  "use strict";
  if (window.__DSF__) return;

  var VERSION = "1.2.0";
  var pageId = (window.crypto && typeof window.crypto.randomUUID === "function")
    ? window.crypto.randomUUID()
    : "page-" + Date.now() + "-" + Math.random().toString(36).slice(2);
  var seq = 0;
  var current = null; // { requestId, stopRequested }
  var pendingUpload = null; // payload waiting for CDP file injection
  var observer = null;
  var pollTimer = null;
  var stopTimer = null;
  var shuttingDown = false;
  // 启动默认模式：不开启深度思考、开启联网搜索。
  // 在真正同步到网页端之前，先让健康上报展示目标默认值，避免界面闪一下旧状态。
  var defaultModesPending = true;
  var defaultModesRunning = false;

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function post(obj) {
    try {
      if (window.chrome && window.chrome.webview) {
        window.chrome.webview.postMessage("__DSF__" + JSON.stringify(obj));
      }
    } catch (e) { /* bridge unavailable */ }
  }

  function log() {
    // Structural diagnostics only. Never log message text.
    var parts = Array.prototype.slice.call(arguments);
    try { console.debug.apply(console, ["[DSF]"].concat(parts)); } catch (e) {}
  }

  // ---------------------------------------------------------------- DOM utils
  function textOf(el) {
    if (!el) return "";
    return String(el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
  }

  function ariaOf(el) {
    if (!el || !el.getAttribute) return "";
    return [
      el.getAttribute("aria-label"),
      el.getAttribute("title"),
      el.getAttribute("data-testid"),
      el.getAttribute("name"),
    ].filter(Boolean).join(" ");
  }

  function classOf(el) {
    if (!el) return "";
    var c = el.className;
    if (typeof c === "string") return c;
    if (c && typeof c.baseVal === "string") return c.baseVal;
    return "";
  }

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    var s = getComputedStyle(el);
    if (!s) return false;
    return s.visibility !== "hidden" && s.display !== "none" && s.opacity !== "0";
  }

  function isDisabled(el) {
    if (!el) return true;
    if (el.disabled === true) return true;
    if (el.getAttribute && el.getAttribute("aria-disabled") === "true") return true;
    if (/(^|[\s_-])disabled([\s_-]|$)/i.test(classOf(el))) return true;
    return false;
  }

  function rgb(c) {
    var m = /rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(c || "");
    if (!m) return null;
    return [parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10)];
  }

  function isBlueish(c) {
    var v = rgb(c);
    if (!v) return false;
    var r = v[0], g = v[1], b = v[2];
    return b > 150 && b - r > 35 && b - g > 18;
  }

  // ---------------------------------------------------------------- composer
  function findComposer() {
    var areas = Array.prototype.slice.call(document.querySelectorAll("textarea"));
    var visible = areas.filter(isVisible);
    if (visible.length) {
      var named = visible.find(function (t) {
        var hint = (t.getAttribute("placeholder") || "") + " " + ariaOf(t);
        return /deepseek|给.*发送消息|发送消息|message/i.test(hint);
      });
      return named || visible[0];
    }
    // Fallback: contenteditable composer (newer web builds may use one).
    var editables = Array.prototype.slice.call(
      document.querySelectorAll('[contenteditable="true"], [role="textbox"]')
    ).filter(isVisible);
    if (editables.length) {
      var namedEd = editables.find(function (t) {
        return /deepseek|发送消息|message/i.test(ariaOf(t) + " " + (t.getAttribute("data-placeholder") || ""));
      });
      return namedEd || editables[0];
    }
    return null;
  }

  function isContentEditable(el) {
    return !!el && el.isContentEditable === true;
  }

  function composerRoot() {
    var ta = findComposer();
    if (!ta) return null;
    var root = ta.parentElement;
    for (var i = 0; i < 8 && root; i++) {
      if (root.querySelector && root.querySelector('input[type="file"]')) return root;
      if (root.innerText && /深度思考|智能搜索|联网搜索/.test(root.innerText)) return root;
      root = root.parentElement;
    }
    return ta.parentElement;
  }

  // ---------------------------------------------------------------- modes
  function findModeButton(kind) {
    var want = kind === "deepThink" ? /深度思考/ : /智能搜索|联网搜索/;
    var nodes = Array.prototype.slice.call(
      document.querySelectorAll('button, [role="button"], [role="switch"], [role="checkbox"], [tabindex]')
    );
    var cands = nodes.filter(function (el) {
      if (!isVisible(el)) return false;
      var t = textOf(el) || ariaOf(el);
      if (!want.test(t)) return false;
      // The pill is short; ignore whole containers / answer text.
      return t.length <= 24;
    });
    // Prefer the innermost (shortest) element.
    cands.sort(function (a, b) { return textOf(a).length - textOf(b).length; });
    return cands[0] || null;
  }

  function isModeActive(el) {
    if (!el) return null;
    var pressed = el.getAttribute("aria-pressed");
    if (pressed === null) pressed = el.getAttribute("aria-checked");
    if (pressed === "true") return true;
    if (pressed === "false") return false;

    var ds = el.getAttribute("data-state");
    if (ds && /^(on|checked|active|open)$/i.test(ds)) return true;
    if (ds && /^(off|unchecked|inactive|closed)$/i.test(ds)) return false;

    var cls = classOf(el);
    if (/(^|[\s_-])(active|selected|checked|is-on)([\s_-]|$)/i.test(cls)) return true;

    // Visual fallback: the enabled pill uses DeepSeek blue (#4d6bfe) for its
    // text / background / border; the disabled pill is neutral grey/black.
    var node = el;
    for (var i = 0; i < 3 && node; i++) {
      var cs = getComputedStyle(node);
      if (cs) {
        if (isBlueish(cs.color) || isBlueish(cs.backgroundColor) || isBlueish(cs.borderColor)) return true;
      }
      node = node.firstElementChild;
    }
    return false;
  }

  function readModes() {
    var d = findModeButton("deepThink");
    var s = findModeButton("smartSearch");
    var svgBlue = false;
    // If the button's icon is blue even though the label is neutral, treat as active.
    function iconBlue(el) {
      if (!el) return false;
      var svg = el.querySelector("svg");
      if (!svg) return false;
      var shapes = svg.querySelectorAll("path, circle, rect, line, polyline");
      for (var i = 0; i < shapes.length; i++) {
        var cs = getComputedStyle(shapes[i]);
        if (cs && (isBlueish(cs.fill) || isBlueish(cs.stroke))) return true;
      }
      var cs2 = getComputedStyle(svg);
      return isBlueish(cs2 && cs2.color);
    }
    return {
      deepThink: d ? (isModeActive(d) || iconBlue(d)) : null,
      smartSearch: s ? (isModeActive(s) || iconBlue(s)) : null,
      deepThinkFound: !!d,
      smartSearchFound: !!s,
    };
  }

  async function ensureMode(kind, want) {
    if (typeof want !== "boolean") return true;
    var el = findModeButton(kind);
    if (!el) {
      // Can't find the button: acceptable only when we wanted it off.
      return want === false;
    }
    var modes = readModes();
    var cur = kind === "deepThink" ? modes.deepThink : modes.smartSearch;
    if (cur === want) return true;
    el.click();
    await sleep(350);
    var el2 = findModeButton(kind);
    var modes2 = readModes();
    var cur2 = el2 ? (kind === "deepThink" ? modes2.deepThink : modes2.smartSearch) : null;
    return cur2 === want;
  }

  async function setMode(mode, value) {
    post({ kind: "mode_pending", mode: mode, value: value });
    var ok = await ensureMode(mode, value);
    var modes = readModes();
    post({
      kind: "mode_state",
      deepThink: modes.deepThink,
      smartSearch: modes.smartSearch,
      deepThinkFound: modes.deepThinkFound,
      smartSearchFound: modes.smartSearchFound,
      target: mode,
      ok: ok,
    });
    if (!ok) {
      post({ kind: "toast", level: "error", message: "网页没有接受这次模式切换，请打开 DeepSeek 页面手动确认" });
    }
  }

  // Apply the startup defaults once per page load, as soon as the composer and
  // mode buttons are available. A running generation is never interrupted.
  async function applyDefaultModes() {
    if (!defaultModesPending || defaultModesRunning) return;
    if (current || isGenerating()) return;
    var d = findModeButton("deepThink");
    var s = findModeButton("smartSearch");
    if (!d && !s) return;
    defaultModesRunning = true;
    var ok = true;
    try {
      var okDeep = await ensureMode("deepThink", false);
      var okSearch = await ensureMode("smartSearch", true);
      ok = okDeep && okSearch;
    } catch (e) {
      ok = false;
    } finally {
      defaultModesRunning = false;
      defaultModesPending = false;
      var modes = readModes();
      post({
        kind: "mode_state",
        deepThink: modes.deepThink,
        smartSearch: modes.smartSearch,
        deepThinkFound: modes.deepThinkFound,
        smartSearchFound: modes.smartSearchFound,
        target: "defaults",
        ok: ok,
      });
      try { post(healthPayload()); } catch (e) {}
    }
  }

  // ---------------------------------------------------------------- status
  function isGenerating() {
    var els = document.querySelectorAll("button, [role='button'], [aria-label], [title]");
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!isVisible(el)) continue;
      var t = (ariaOf(el) + " " + textOf(el)).replace(/\s+/g, " ").trim();
      if (t.length > 30) continue;
      if (/停止生成|停止回答|停止思考|^停止$|stop generating|stop responding/i.test(t)) return true;
    }
    return false;
  }

  function detectLoggedIn() {
    if (/\/sign_in|\/login/i.test(location.href)) return false;
    if (document.querySelector('input[type="password"]')) return false;
    return !!findComposer();
  }

  function healthPayload() {
    var modes = readModes();
    return {
      kind: "health",
      loggedIn: detectLoggedIn(),
      composer: !!findComposer(),
      generating: isGenerating(),
      deepThink: defaultModesPending ? false : modes.deepThink,
      smartSearch: defaultModesPending ? true : modes.smartSearch,
      deepThinkFound: modes.deepThinkFound,
      smartSearchFound: modes.smartSearchFound,
      version: VERSION,
      pageId: pageId,
    };
  }

  function fail(requestId, code, message) {
    post({ kind: "error", requestId: requestId, code: code, message: message });
    if (pendingUpload && pendingUpload.requestId === requestId) pendingUpload = null;
    if (current && current.requestId === requestId) current = null;
    stopWatching();
  }

  function finishStopped(requestId) {
    if (!current || current.requestId !== requestId) return false;
    current = null;
    if (pendingUpload && pendingUpload.requestId === requestId) pendingUpload = null;
    stopWatching();
    post({ kind: "done", href: location.pathname, requestId: requestId, text: "", html: "", stopped: true });
    return true;
  }

  // ---------------------------------------------------------------- answers
  function answerNodes() {
    // Only the final answer markdown counts. The reasoning ("深度思考") body also
    // renders a .ds-markdown node, so it must be excluded here or it would be
    // streamed into the answer bubble during the thinking phase.
    var nodes = Array.prototype.slice
      .call(document.querySelectorAll(".ds-markdown.ds-assistant-message-main-content"))
      .filter(isVisible);
    if (!nodes.length) {
      nodes = Array.prototype.slice.call(document.querySelectorAll(".ds-markdown")).filter(function (el) {
        return isVisible(el) && !(el.closest && el.closest('[class*="think"]'));
      });
    }
    return nodes;
  }

  function currentThinkingText(excludeList) {
    var nodes = Array.prototype.slice.call(document.querySelectorAll('[class*="think"]'));
    if (excludeList && excludeList.length) {
      nodes = nodes.filter(function (el) { return excludeList.indexOf(el) === -1; });
    }
    // Prefer the dedicated reasoning body node; ignore generic wrapper nodes.
    var preferred = nodes.filter(function (el) {
      return /think[-_]?content|reasoning/i.test(classOf(el));
    });
    var pool = preferred.length ? preferred : nodes;
    for (var i = pool.length - 1; i >= 0; i--) {
      var el = pool[i];
      if (!isVisible(el)) continue;
      var tag = (el.tagName || "").toUpperCase();
      if (tag === "BUTTON" || tag === "SVG" || tag === "PATH") continue;
      var t = String(el.innerText || "").trim();
      if (t.length <= 12) continue;
      if (/^深度思考/.test(t) && t.length < 30) continue;
      if (/思考过程|已深度思考|思考中/.test(t) && t.length > 20 && t.length < 40000) return t;
      if (/think/i.test(classOf(el)) && t.length < 40000) return t;
    }
    return "";
  }

  function stopWatching() {
    if (observer) { try { observer.disconnect(); } catch (e) {} observer = null; }
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (stopTimer) { clearTimeout(stopTimer); stopTimer = null; }
  }

  function startWatching(requestId, baseCount, baseLast, baseThink) {
    stopWatching();
    var thinkBase = baseThink || [];
    var started = Date.now();
    var lastText = "";
    var lastSent = "";
    var lastChange = Date.now();
    var sawAny = false;
    var thinkingSent = "";
    var sawGenerating = false;
    var finished = false;
    var lastHtml = "";

    function tick() {
      if (finished) return;
      if (!current || current.requestId !== requestId) { finished = true; stopWatching(); return; }
      var now = Date.now();
      var gen = isGenerating();
      if (gen) sawGenerating = true;

      var nodes = answerNodes();
      var el = null;
      if (nodes.length > baseCount) {
        el = nodes[nodes.length - 1];
      } else if (nodes.length > 0) {
        var last = nodes[nodes.length - 1];
        var lt = String(last.innerText || "");
        if (lt !== baseLast) el = last; // regenerated in place
      }
      var text = el ? String(el.innerText || "") : "";

      if (text && text !== baseLast) {
        if (!sawAny) {
          sawAny = true;
          post({ kind: "phase", requestId: requestId, phase: "answering" });
        }
        if (text !== lastText) {
          lastText = text;
          lastChange = now;
          lastHtml = el ? el.innerHTML : "";
          if (text.indexOf(lastSent) === 0) {
            var delta = text.slice(lastSent.length);
            if (delta) post({ kind: "delta", requestId: requestId, seq: ++seq, text: delta });
          } else {
            post({ kind: "replace", requestId: requestId, seq: ++seq, text: text });
          }
          lastSent = text;
        }
      }

      if (!sawAny) {
        var th = currentThinkingText(thinkBase);
        if (th && th !== thinkingSent) {
          if (th.indexOf(thinkingSent) === 0) {
            var dth = th.slice(thinkingSent.length);
            if (dth) post({ kind: "thinking", requestId: requestId, seq: ++seq, text: dth });
          } else {
            post({ kind: "thinking_replace", requestId: requestId, seq: ++seq, text: th });
          }
          thinkingSent = th;
          lastChange = now;
          if (current && !current.sawThinkingPhase) {
            current.sawThinkingPhase = true;
            post({ kind: "phase", requestId: requestId, phase: "thinking" });
          }
        }
      }

      var stableFor = now - lastChange;
      if (sawAny && !finished) {
        var settled = !gen && stableFor >= 1100;
        // If the stop button was never recognised, fall back to text stability.
        var fallbackSettled = !sawGenerating && stableFor >= 3500;
        if (settled || fallbackSettled) {
          finished = true;
          stopWatching();
          post({
            kind: "done", href:location.pathname,
            requestId: requestId,
            text: lastText,
            html: lastHtml || (el ? el.innerHTML : ""),
            stopped: !!(current && current.stopRequested),
          });
          current = null;
          return;
        }
      }

      // Stop pressed before any visible answer appeared (e.g. during thinking).
      if (current && current.stopRequested && !sawAny && now - current.stopAt > 2500) {
        finished = true;
        stopWatching();
        post({ kind: "done", href:location.pathname, requestId: requestId, text: "", html: "", stopped: true });
        current = null;
        return;
      }

      if (now - started > 10 * 60 * 1000) {
        finished = true;
        stopWatching();
        post({ kind: "error", requestId: requestId, code: "timeout", message: "等待 DeepSeek 回复超时" });
        current = null;
      }
    }

    observer = new MutationObserver(tick);
    try { observer.observe(document.body, { childList: true, subtree: true, characterData: true }); } catch (e) {}
    pollTimer = setInterval(tick, 200);
    tick();
  }

  function clickStop() {
    var els = document.querySelectorAll("button, [role='button'], [aria-label], [title]");
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!isVisible(el)) continue;
      var t = (ariaOf(el) + " " + textOf(el)).replace(/\s+/g, " ").trim();
      if (t.length <= 30 && /停止生成|停止回答|停止思考|^停止$|stop generating|stop responding/i.test(t)) {
        el.click();
        return true;
      }
    }
    return false;
  }

  // ---------------------------------------------------------------- upload
  function fileNameOf(p) {
    var parts = String(p || "").split(/[\\/]/);
    return parts[parts.length - 1] || "";
  }

  function prepareUpload() {
    var inputs = Array.prototype.slice.call(document.querySelectorAll('input[type="file"]'));
    if (!inputs.length) return false;
    inputs.forEach(function (i) { i.removeAttribute("data-dsf-file-input"); });
    var docLike = inputs.filter(function (i) {
      if (i.disabled) return false;
      var a = (i.getAttribute("accept") || "").toLowerCase();
      if (!a) return true;
      return /pdf|doc|docx|pptx?|txt|md|xls|csv|image/.test(a);
    });
    var pick = docLike[0] || inputs[0];
    if (!pick) return false;
    pick.setAttribute("data-dsf-file-input", "1");
    return true;
  }

  async function waitAttachmentReady(requestId, path) {
    var name = fileNameOf(path);
    var probeName = name.length > 12 ? name.slice(0, 12) : name;
    var deadline = Date.now() + 90000;
    var sawName = false;
    // DeepSeek renders the attachment chip outside the composer root, so look at
    // the visible page text instead of only the composer container.
    function uploadPageText() {
      return document.body ? String(document.body.innerText || "") : "";
    }
    while (Date.now() < deadline) {
      if (!current || current.requestId !== requestId) return { ok: false, detail: "请求已取消" };
      if (current.stopRequested) return { ok: false, detail: "已停止" };
      var txt = uploadPageText();
      if (probeName && txt.indexOf(probeName) !== -1) sawName = true;
      if (/上传失败|文件上传失败|upload failed/i.test(txt)) {
        return { ok: false, detail: "网页提示上传失败" };
      }
      var busy = /上传中|正在上传|uploading|解析中|识别中/i.test(txt);
      if (sawName && !busy) {
        await sleep(450);
        var txt2 = uploadPageText();
        if (!/上传中|正在上传|uploading|解析中|识别中|上传失败|文件上传失败/i.test(txt2)) {
          return { ok: true, detail: "attachment visible" };
        }
      }
      await sleep(250);
    }
    return { ok: false, detail: sawName ? "上传未在限定时间内完成" : "输入区未出现附件名称" };
  }

  // ---------------------------------------------------------------- send
  function setNativeValue(el, value) {
    if (isContentEditable(el)) {
      el.focus();
      el.innerText = value;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
      return;
    }
    var proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function currentComposerValue() {
    var el = findComposer();
    if (!el) return "";
    if (isContentEditable(el)) return String(el.innerText || "");
    return String(el.value || "");
  }

  function findSendButton() {
    var root = composerRoot();
    if (!root) return null;
    var cands = Array.prototype.slice.call(root.querySelectorAll('button, [role="button"], [tabindex]')).filter(isVisible);
    for (var i = 0; i < cands.length; i++) {
      var el = cands[i];
      var t = (ariaOf(el) + " " + textOf(el)).trim();
      if (/发送|send|submit/i.test(t) && !/停止|stop/i.test(t)) return el;
    }
    // Icon-only button: the last visible svg clickable that is not a mode pill.
    var iconCands = cands.filter(function (el) {
      if (!el.querySelector("svg")) return false;
      var t = textOf(el) + " " + ariaOf(el);
      if (/深度思考|智能搜索|联网搜索|附件|上传|更多|attach/i.test(t)) return false;
      return true;
    });
    return iconCands[iconCands.length - 1] || null;
  }

  function dispatchEnter(el) {
    var opts = { bubbles: true, cancelable: true, key: "Enter", code: "Enter", keyCode: 13, which: 13 };
    try { el.dispatchEvent(new KeyboardEvent("keydown", opts)); } catch (e) {}
    try { el.dispatchEvent(new KeyboardEvent("keypress", opts)); } catch (e) {}
    try { el.dispatchEvent(new KeyboardEvent("keyup", opts)); } catch (e) {}
  }

  async function composeAndSend(payload) {
    var requestId = payload.requestId;
    if (!current || current.requestId !== requestId) return;
    if (current.stopRequested) { finishStopped(requestId); return; }
    var text = String(payload.text || "");

    post({ kind: "phase", requestId: requestId, phase: "syncing_modes" });
    var modeKinds = [
      { key: "deepThink", want: payload.deepThink },
      { key: "smartSearch", want: payload.smartSearch },
    ];
    for (var i = 0; i < modeKinds.length; i++) {
      var item = modeKinds[i];
      var ok = await ensureMode(item.key, item.want);
      if (!current || current.requestId !== requestId) return;
      if (current.stopRequested) { finishStopped(requestId); return; }
      if (!ok) {
        var label = item.key === "deepThink" ? "深度思考" : "联网搜索";
        fail(requestId, "mode_sync_failed", "无法把网页的“" + label + "”切换到期望状态，已停止发送");
        return;
      }
    }

    var ta = findComposer();
    if (!ta) { fail(requestId, "composer_missing", "没有找到 DeepSeek 输入框"); return; }
    if (current.stopRequested) { finishStopped(requestId); return; }

    post({ kind: "phase", requestId: requestId, phase: "sending" });
    try { ta.focus(); } catch (e) {}
    setNativeValue(ta, text);
    await sleep(140);
    if (!current || current.requestId !== requestId) return;
    if (current.stopRequested) { finishStopped(requestId); return; }

    var nodesBefore = answerNodes();
    var baseCount = nodesBefore.length;
    var baseLast = baseCount ? String(nodesBefore[baseCount - 1].innerText || "") : "";
    var thinkBefore = Array.prototype.slice.call(document.querySelectorAll('[class*="think"]'));

    current.baseCount = baseCount;
    current.baseLast = baseLast;
    current.sawThinkingPhase = false;
    startWatching(requestId, baseCount, baseLast, thinkBefore);

    var btn = findSendButton();
    if (btn && !isDisabled(btn)) {
      try { btn.click(); } catch (e) {}
    }
    await sleep(180);
    if (!current || current.requestId !== requestId) return;
    if (current.stopRequested) return;

    // If the composer still holds our text, the click did not send: try Enter.
    var valueNow = currentComposerValue().trim();
    if (valueNow && text.trim() && valueNow.indexOf(text.trim().slice(0, Math.min(30, text.trim().length))) !== -1) {
      var ta2 = findComposer();
      if (ta2 && !current.stopRequested) {
        dispatchEnter(ta2);
        await sleep(260);
      }
    }
    if (!current || current.requestId !== requestId) return;
    if (current.stopRequested) return;
    var valueAfter = currentComposerValue().trim();
    var cleared = !valueAfter || valueAfter.indexOf(text.trim().slice(0, Math.min(30, text.trim().length))) === -1;
    if (!cleared && !isGenerating() && !current.stopRequested) {
      // Last resort: click the send button once more (still the same message).
      var btn2 = findSendButton();
      if (btn2 && !isDisabled(btn2)) {
        try { btn2.click(); } catch (e) {}
        await sleep(260);
      }
    }
    if (!current || current.requestId !== requestId) return;
    if (current.stopRequested) return;
    valueAfter = currentComposerValue().trim();
    cleared = !valueAfter || valueAfter.indexOf(text.trim().slice(0, Math.min(30, text.trim().length))) === -1;
    if (!cleared && !isGenerating()) {
      fail(requestId, "send_unconfirmed", "未能确认消息已发送，请打开 DeepSeek 页面查看，避免重复发送");
      return;
    }
    if (!current || current.requestId !== requestId || current.stopRequested) return;
    post({ kind: "sent", href:location.pathname, requestId: requestId });
  }

  // ---------------------------------------------------------------- flow
  function submit(payload) {
    if (!payload || !payload.requestId) return;
    if (current) {
      post({ kind: "error", requestId: payload.requestId, code: "busy", message: "上一轮回复还在进行中" });
      return;
    }
    current = { requestId: payload.requestId, stopRequested: false, stopAt: 0, sawThinkingPhase: false };
    post({ kind: "accepted", requestId: payload.requestId });
    post({ kind: "phase", requestId: payload.requestId, phase: payload.hasAttachment ? "preparing_upload" : "preparing" });

    if (payload.hasAttachment) {
      if (!prepareUpload()) {
        fail(payload.requestId, "file_input_missing", "没有找到网页的文件上传控件");
        return;
      }
      pendingUpload = payload;
      post({ kind: "need_files", requestId: payload.requestId });
      return;
    }
    composeAndSend(payload).catch(function (e) {
      fail(payload.requestId, "adapter_exception", "网页适配异常：" + String((e && e.message) || e));
    });
  }

  async function filesInjected(requestId, path) {
    if (!pendingUpload || pendingUpload.requestId !== requestId) return;
    var payload = pendingUpload;
    pendingUpload = null;
    var name = fileNameOf(path);
    post({ kind: "attachment", requestId: requestId, state: "uploading", detail: name });
    var ready = await waitAttachmentReady(requestId, path);
    if (!current || current.requestId !== requestId) return;
    if (current.stopRequested) { finishStopped(requestId); return; }
    if (!ready.ok) {
      fail(requestId, "attachment_failed", "附件未能在网页中确认上传：" + ready.detail);
      return;
    }
    post({ kind: "attachment", requestId: requestId, state: "ready", detail: name });
    try {
      await composeAndSend(payload);
    } catch (e) {
      if (current && current.requestId === requestId && current.stopRequested) { finishStopped(requestId); return; }
      fail(requestId, "adapter_exception", "网页适配异常：" + String((e && e.message) || e));
    }
  }

  function filesFailed(requestId, message) {
    if (pendingUpload && pendingUpload.requestId === requestId) pendingUpload = null;
    fail(requestId, "upload_failed", message || "文件注入失败");
  }

  function stop() {
    if (!current) {
      post({ kind: "toast", level: "info", message: "当前没有正在进行的请求" });
      return false;
    }
    var requestId = current.requestId;
    current.stopRequested = true;
    current.stopAt = Date.now();
    var clicked = clickStop();
    post({ kind: "stop_requested", requestId: requestId, clicked: clicked });
    if (!clicked) {
      // We could not find the stop button; the watcher will settle on stability.
      log("stop button not found");
    }
    // Upload and pre-send phases have no watcher yet. Guarantee a terminal event
    // even when the CDP/adapter callback never reaches composeAndSend.
    if (stopTimer) clearTimeout(stopTimer);
    stopTimer = setTimeout(function () {
      stopTimer = null;
      if (current && current.requestId === requestId && current.stopRequested && !pollTimer) finishStopped(requestId);
    }, 150);
    return clicked;
  }

  // Keep the existing WebView alive. Only confirm after the previous thread is gone.
  var openingChat = false;
  async function newChat() {
    if (openingChat) return;
    openingChat = true;
    try {
      if (current || isGenerating()) throw Error("请先等待当前回复结束或停止生成");
      function blank() {
        return !location.pathname.includes("/chat/s/") && !!findComposer() && !answerNodes().length;
      }
      if (!blank()) {
        var els = document.querySelectorAll("button, [role='button'], a");
        var target = Array.from(els).find(function (el) {
          if (!isVisible(el) || el.closest('a[href*="/chat/s/"]')) return false;
          return /^(开启新对话|新对话|新建对话|new chat)(?:\s|$)/i.test(textOf(el)) ||
            /开启新对话|新建对话|new chat/i.test(ariaOf(el));
        });
        // DeepSeek also renders the sidebar action as nested divs without a role.
        if (!target) target = Array.from(document.querySelectorAll('div,span')).reverse().find(function (el) {
          return !el.closest('a[href*="/chat/s/"],.ds-message,.ds-markdown') &&
            /^(开启新对话|新建对话|New chat)$/i.test(el.textContent.trim()) && isVisible(el);
        });
        if (!target) throw Error("没有找到网页的新对话按钮");
        target.click();
        for (var i=0; i<100 && !blank(); i++) await sleep(25);
        if (!blank()) throw Error("网页未切换到新对话，请重试");
      }
      post({kind:"new_chat_result",ok:true});
    } catch (e) {
      post({kind:"new_chat_result",ok:false,message:e.message});
    } finally { openingChat=false; }
  }

  // ---------------------------------------------------------------- conversations
  function conversationLinks() {
    return Array.prototype.slice.call(document.querySelectorAll('a[href^="/a/chat/s/"]')).filter(isVisible);
  }

  function listConversations(token) {
    var items = [];
    var seen = {};
    conversationLinks().forEach(function (a) {
      var href = a.getAttribute("href") || "";
      var m = href.match(/\/a\/chat\/s\/([^/?#]+)/);
      if (!m) return;
      if (seen[href]) return;
      seen[href] = true;
      var title = textOf(a).replace(/\s+/g, " ").trim();
      if (!title) title = a.getAttribute("title") || "未命名对话";
      items.push({
        id: m[1],
        title: title.slice(0, 120),
        href: href,
        active: location.pathname === href,
      });
    });
    post({ kind: "conversations", token: token || "", items: items });
    return items.length;
  }

  async function openConversation(href) {
    href = String(href || "");
    if (!/^\/a\/chat\/s\/[^/?#]+$/.test(href)) {
      post({ kind: "conversation_opened", ok: false, message: "对话地址无效" });
      return;
    }
    if (isGenerating()) {
      post({ kind: "conversation_opened", ok: false, message: "正在生成回复，请先停止再切换对话" });
      return;
    }
    if (location.pathname !== href) {
      var target = null;
      conversationLinks().forEach(function (a) {
        if (!target && a.getAttribute("href") === href) target = a;
      });
      if (!target) {
        post({ kind: "conversation_opened", ok: false, message: "列表里没有找到这个对话，请刷新列表后重试" });
        return;
      }
      target.click();
      var started = Date.now();
      var arrived = false;
      while (Date.now() - started < 6000) {
        await sleep(150);
        if (location.pathname === href) {
          arrived = true;
          break;
        }
      }
      if (!arrived) {
        post({ kind: "conversation_opened", ok: false, message: "切换对话超时，请重试" });
        return;
      }
    }
    // Wait for the message list to render the selected thread.
    var waited = 0;
    while (waited < 2400) {
      await sleep(120);
      waited += 120;
      if (extractHistory().length > 0) break;
    }
    await sleep(260);
    var messages = extractHistory();
    post({ kind: "conversation_opened", ok: true, href: href, messages: messages });
  }

  function extractHistory() {
    var out = [];
    var wrap = document.querySelector(".ds-virtual-list-visible-items");
    if (!wrap) return out;
    var rows = Array.prototype.slice.call(wrap.children);
    rows.forEach(function (row) {
      if (!row || !row.querySelectorAll) return;
      var ans = row.querySelector(".ds-markdown.ds-assistant-message-main-content");
      if (!ans && /ds-message/.test(classOf(row))) {
        ans = row.querySelector(".ds-markdown");
      }
      if (ans) {
        var text = String(ans.innerText || "").trim();
        var html = String(ans.innerHTML || "");
        if (html.length > 160000) html = html.slice(0, 160000);
        if (text) out.push({ role: "assistant", text: text, html: html });
        return;
      }
      var txt = String(row.innerText || "").trim();
      if (txt) out.push({ role: "user", text: txt });
    });
    if (out.length > 80) out = out.slice(out.length - 80);
    return out;
  }

  function messageDump() {
    var out = { assistantCount: answerNodes().length, assistant: [], classes: [], tree: [] };
    try {
      var marks = answerNodes();
      out.assistant = marks.slice(-3).map(function (el) {
        var chain = [];
        var p = el;
        for (var k = 0; k < 8 && p; k++) {
          chain.push({ tag: p.tagName, cls: classOf(p).slice(0, 120) });
          p = p.parentElement;
        }
        return { text: (el.innerText || "").slice(0, 80), chain: chain };
      });
      if (marks.length) {
        var node = marks[marks.length - 1];
        for (var lvl = 0; lvl < 7 && node; lvl++) {
          var parent = node.parentElement;
          if (!parent) break;
          var kids = Array.prototype.slice.call(parent.children).map(function (c) {
            return { tag: c.tagName.toLowerCase(), cls: classOf(c).slice(0, 90), text: (c.innerText || "").replace(/\s+/g, " ").slice(0, 50) };
          }).slice(0, 12);
          out.tree.push({ level: lvl, parentTag: parent.tagName.toLowerCase(), parentCls: classOf(parent).slice(0, 120), kids: kids });
          node = parent;
        }
      }
      var all = document.querySelectorAll("[class]");
      var hints = {};
      for (var i = 0; i < all.length; i++) {
        var c = classOf(all[i]);
        if (/message|user|question|answer|turn|markdown/i.test(c)) {
          c.split(/\s+/).forEach(function (part) { if (part && /message|user|question|answer|turn|markdown/i.test(part)) hints[part.slice(0, 60)] = true; });
        }
      }
      out.classes = Object.keys(hints).slice(0, 120);
    } catch (e) {}
    return out;
  }

  // ---------------------------------------------------------------- probe
  function describeNode(el) {
    return {
      tag: el.tagName ? el.tagName.toLowerCase() : "",
      role: el.getAttribute && el.getAttribute("role"),
      cls: classOf(el).slice(0, 120),
      aria: ariaOf(el).slice(0, 80),
      placeholder: el.getAttribute && el.getAttribute("placeholder"),
      type: el.getAttribute && el.getAttribute("type"),
      accept: el.getAttribute && el.getAttribute("accept"),
      pressed: el.getAttribute && (el.getAttribute("aria-pressed") || el.getAttribute("aria-checked")),
      text: (el.children && el.children.length === 0) ? textOf(el).slice(0, 40) : "",
    };
  }

  function sidebarSnapshot() {
    var out = { links: [], left: [], aside: null, classHints: [] };
    try {
      var aside = document.querySelector("aside");
      if (aside) out.aside = { cls: classOf(aside).slice(0, 160), html: (aside.outerHTML || "").slice(0, 6000) };
      var links = Array.prototype.slice.call(document.querySelectorAll("a[href]"));
      out.links = links.slice(0, 40).map(function (a) {
        var r = a.getBoundingClientRect();
        return { text: textOf(a).slice(0, 80), href: a.getAttribute("href"), cls: classOf(a).slice(0, 100), rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] };
      });
      var nodes = Array.prototype.slice.call(document.querySelectorAll("a, button, li, [role='button'], [role='link'], [class*='history'], [class*='conversation'], [class*='chat'], [class*='sider'], [class*='sidebar']"));
      out.left = nodes.map(function (el) {
        var r = el.getBoundingClientRect();
        var t = textOf(el);
        return { tag: el.tagName.toLowerCase(), cls: classOf(el).slice(0, 120), text: t.slice(0, 100), aria: ariaOf(el).slice(0, 80), href: el.getAttribute && el.getAttribute("href"), rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] };
      }).filter(function (x) {
        return x.rect[2] > 30 && x.rect[3] > 10 && x.rect[3] < 120 && x.rect[0] < 420 && x.rect[0] + x.rect[2] > -20 && (x.text || x.aria || x.href);
      }).slice(0, 120);
      var all = Array.prototype.slice.call(document.querySelectorAll("[class]"));
      var hints = {};
      all.forEach(function (el) {
        var c = classOf(el);
        if (/history|conversation|chat|sider|sidebar|nav|list/i.test(c)) {
          c.split(/\s+/).forEach(function (part) {
            if (part && /history|conversation|chat|sider|sidebar|nav|list/i.test(part)) hints[part.slice(0, 60)] = true;
          });
        }
      });
      out.classHints = Object.keys(hints).slice(0, 120);
    } catch (e) {}
    return out;
  }

  function probe(token) {
    var root = composerRoot();
    var tree = [];
    if (root) {
      var all = root.querySelectorAll("*");
      for (var i = 0; i < all.length && i < 160; i++) tree.push(describeNode(all[i]));
    }
    var buttons = Array.prototype.slice.call(
      document.querySelectorAll("button, [role='button'], [role='switch'], [role='checkbox']")
    ).filter(isVisible).slice(0, 120).map(function (el) {
      var cs = getComputedStyle(el);
      return {
        text: textOf(el).slice(0, 40),
        aria: ariaOf(el).slice(0, 60),
        cls: classOf(el).slice(0, 100),
        pressed: el.getAttribute("aria-pressed") || el.getAttribute("aria-checked"),
        color: cs && cs.color,
        bg: cs && cs.backgroundColor,
        hasSvg: !!el.querySelector("svg"),
      };
    });
    var inputs = Array.prototype.slice.call(document.querySelectorAll('input[type="file"]')).map(function (i) {
      var chain = [];
      var p = i.parentElement;
      for (var k = 0; k < 6 && p; k++) { chain.push(classOf(p).slice(0, 70)); p = p.parentElement; }
      return {
        accept: String(i.getAttribute("accept") || "").slice(0, 80),
        disabled: !!i.disabled,
        cls: classOf(i).slice(0, 80),
        files: i.files ? i.files.length : 0,
        parents: chain,
      };
    });
    var fileUi = [];
    var allEls = document.querySelectorAll("div, span, p, button, li");
    for (var fi = 0; fi < allEls.length && fileUi.length < 24; fi++) {
      var fel = allEls[fi];
      if (fel.children && fel.children.length > 0) continue;
      if (!isVisible(fel)) continue;
      var ftxt = textOf(fel);
      if (ftxt.length === 0 || ftxt.length > 90) continue;
      if (/\.(txt|pdf|docx?|pptx?|xlsx?|csv|md|png|jpe?g)\b/i.test(ftxt)) {
        fileUi.push({
          cls: classOf(fel).slice(0, 100),
          parentCls: fel.parentElement ? classOf(fel.parentElement).slice(0, 100) : "",
          text: ftxt,
        });
      }
    }
    var thinkClasses = [];
    var tnodes = document.querySelectorAll('[class*="think"], [class*="markdown"]');
    for (var j = 0; j < tnodes.length && j < 40; j++) {
      var c = classOf(tnodes[j]).slice(0, 100);
      if (c && thinkClasses.indexOf(c) === -1) thinkClasses.push(c);
    }
    var data = {
      url: location.href,
      title: document.title,
      viewport: [window.innerWidth, window.innerHeight],
      loggedIn: detectLoggedIn(),
      generating: isGenerating(),
      composerFound: !!findComposer(),
      composerValueLength: currentComposerValue().length,
      modes: readModes(),
      textareaCount: document.querySelectorAll("textarea").length,
      answers: answerNodes().length,
      fileInputs: inputs,
      fileUi: fileUi,
      buttons: buttons,
      composerTree: tree,
      markdownThinkClasses: thinkClasses,
      modeButtons: {
        deepThink: findModeButton("deepThink") ? describeNode(findModeButton("deepThink")) : null,
        smartSearch: findModeButton("smartSearch") ? describeNode(findModeButton("smartSearch")) : null,
      },
      sendButton: findSendButton() ? describeNode(findSendButton()) : null,
      sidebar: sidebarSnapshot(),
      messageDump: messageDump(),
    };
    post({ kind: "probe", token: token, data: data });
  }

  // ---------------------------------------------------------------- heartbeat
  setInterval(function () {
    if (shuttingDown) return;
    try { post(healthPayload()); } catch (e) {}
    applyDefaultModes();
  }, 1500);

  window.__DSF__ = {
    version: VERSION,
    submit: submit,
    filesInjected: filesInjected,
    filesFailed: filesFailed,
    stop: stop,
    newChat: newChat,
    listConversations: listConversations,
    openConversation: openConversation,
    setMode: setMode,
    probe: probe,
    ping: function () { post(healthPayload()); },
  };
  window.__DSF_READY__ = true;
  post({ kind: "hello", version: VERSION });
  try { post(healthPayload()); } catch (e) {}
  applyDefaultModes();
  setTimeout(applyDefaultModes, 600);
})();
