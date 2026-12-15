'use strict';

/*
 * Runs in every page frame as a CEF V8 extension. It observes DOM-level user
 * interaction and forwards plain, bounded data to the browser process. The
 * local browser chrome page is deliberately excluded.
 */
(() => {
  if (window.__simAuditInstalled) return;
  if (!['http:', 'https:', 'file:', 'about:'].includes(location.protocol)) return;
  if (location.protocol === 'file:' && /\/web\/shell\//.test(location.pathname)) return;
  window.__simAuditInstalled = true;

  const MAX_TEXT = 240;
  const MAX_VALUE = 3000;
  const MASK = '••••••••';
  const SENSITIVE_HINT = /(pass(word|wd|code)?|pwd|secret|token|otp|one.?time|cvv|cvc|card.?number|credit.?card|安全码|验证码|密码|卡号)/i;
  const SENSITIVE_AUTOCOMPLETE = /(^|\s)(current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp|cc-name)(\s|$)/i;
  const SPECIAL_KEYS = new Set([
    'Enter', 'Tab', 'Escape', 'Backspace', 'Delete',
    'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
    'Home', 'End', 'PageUp', 'PageDown',
    'F5', 'F11', 'F12',
  ]);

  function clip(value, max) {
    if (value === undefined || value === null) return '';
    const text = String(value);
    return text.length > max ? text.slice(0, max) : text;
  }

  function normalizeText(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function escapeIdent(value) {
    try {
      if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
    } catch {
      // Fall through to the conservative replacement below.
    }
    return String(value).replace(/[^a-zA-Z0-9_-]/g, (char) => `\\${char}`);
  }

  function isElement(value) {
    return Boolean(value && value.nodeType === 1 && typeof value.tagName === 'string');
  }

  function isSensitiveField(el) {
    if (!isElement(el)) return false;
    const tag = el.tagName.toLowerCase();
    if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') return false;
    if (tag === 'input') {
      const type = String(el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'password' || type === 'hidden') return true;
      const autocomplete = String(el.getAttribute('autocomplete') || '');
      if (SENSITIVE_AUTOCOMPLETE.test(autocomplete)) return true;
    }
    const hint = [
      el.id,
      el.getAttribute('name'),
      el.getAttribute('placeholder'),
      el.getAttribute('aria-label'),
      el.getAttribute('autocomplete'),
    ].filter(Boolean).join(' ');
    return SENSITIVE_HINT.test(hint);
  }

  function listClasses(el) {
    try {
      return Array.from(el.classList || []).filter(Boolean);
    } catch {
      return [];
    }
  }

  function visibleText(el) {
    if (!isElement(el)) return '';
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return '';
    let text = '';
    try {
      text = el.innerText !== undefined ? el.innerText : el.textContent;
    } catch {
      text = el.textContent;
    }
    return clip(normalizeText(text), MAX_TEXT);
  }

  function fileList(el) {
    try {
      return Array.from(el.files || []).slice(0, 20).map((file) => ({
        name: clip(file.name, 240),
        size: Number(file.size) || 0,
        type: clip(file.type, 120),
      }));
    } catch {
      return [];
    }
  }

  function selectedValues(el) {
    try {
      return Array.from(el.selectedOptions || []).slice(0, 20).map((option) => ({
        value: clip(option.value, 500),
        text: clip(normalizeText(option.textContent), 240),
      }));
    } catch {
      return [];
    }
  }

  function describeControl(el) {
    if (!isElement(el)) return null;
    const tag = el.tagName.toLowerCase();
    if (!['input', 'textarea', 'select', 'button', 'option'].includes(tag)) return null;

    const type = tag === 'input'
      ? String(el.getAttribute('type') || 'text').toLowerCase()
      : tag;
    const sensitive = isSensitiveField(el);
    const info = {
      tag,
      type,
      name: clip(el.getAttribute('name') || '', 160),
      id: clip(el.id || '', 160),
    };
    if (el.disabled) info.disabled = true;
    if (el.readOnly) info.readOnly = true;
    if (el.required) info.required = true;

    if (sensitive) {
      info.valueMasked = true;
    } else if (tag === 'input' && type === 'file') {
      info.files = fileList(el);
    } else if (tag === 'select') {
      const selected = selectedValues(el);
      if (el.multiple) info.selected = selected;
      else info.value = selected.length ? selected[0].value : clip(el.value, MAX_VALUE);
    } else if (tag === 'input' && (type === 'checkbox' || type === 'radio')) {
      info.checked = Boolean(el.checked);
      info.value = clip(el.value, 500);
    } else if ('value' in el) {
      info.value = clip(el.value, MAX_VALUE);
    } else if (tag === 'option') {
      info.value = clip(el.value, MAX_VALUE);
    }
    return info;
  }

  function describeElement(el, depth = 0) {
    if (!isElement(el)) return null;
    const tag = el.tagName.toLowerCase();
    const info = { tag };
    const id = el.getAttribute('id') || '';
    if (id) info.id = clip(id, 160);
    const classes = listClasses(el);
    if (classes.length) info.classes = classes.slice(0, 12).map((name) => clip(name, 120));

    const text = visibleText(el);
    if (text) info.text = text;
    const ariaLabel = el.getAttribute('aria-label');
    if (ariaLabel) info.ariaLabel = clip(normalizeText(ariaLabel), MAX_TEXT);
    const title = el.getAttribute('title');
    if (title) info.title = clip(normalizeText(title), MAX_TEXT);
    const role = el.getAttribute('role');
    if (role) info.role = clip(role, 80);
    const placeholder = el.getAttribute('placeholder');
    if (placeholder) info.placeholder = clip(placeholder, MAX_TEXT);
    const name = el.getAttribute('name');
    if (name) info.name = clip(name, 160);
    const testId = el.getAttribute('data-testid') || el.getAttribute('data-test');
    if (testId) info.testId = clip(testId, 160);

    if (tag === 'a' && el.href) info.href = clip(el.href, 3000);
    if (tag === 'img') {
      const src = el.currentSrc || el.src;
      if (src) info.src = clip(src, 3000);
    }
    if (el.getAttribute('type')) info.type = clip(el.getAttribute('type'), 80);
    if (el.disabled) info.disabled = true;

    if (['input', 'textarea', 'select'].includes(tag)) {
      if (isSensitiveField(el)) {
        info.valueMasked = true;
      } else if (tag === 'input' && String(el.getAttribute('type') || '').toLowerCase() === 'file') {
        info.files = fileList(el);
      } else if (tag === 'select') {
        const selected = selectedValues(el);
        if (el.multiple) info.selected = selected;
        else info.value = selected.length ? selected[0].value : clip(el.value, MAX_TEXT);
      } else if (tag === 'input' && ['checkbox', 'radio'].includes(String(el.getAttribute('type') || '').toLowerCase())) {
        info.checked = Boolean(el.checked);
      } else if ('value' in el) {
        info.value = clip(el.value, MAX_TEXT);
      }
    }

    if (tag === 'input' || tag === 'textarea') {
      const value = describeControl(el);
      if (value) {
        if (value.valueMasked) info.valueMasked = true;
        else if (tag === 'input' && info.value === undefined && value.value !== undefined) info.value = clip(value.value, MAX_TEXT);
      }
    }

    if (depth > 0) return info;
    const action = el.closest && el.closest('a[href],button,input,select,textarea,summary,label,[role="button"],[role="link"],[contenteditable="true"],[onclick]');
    let actionInfo = null;
    if (action && action !== el) {
      actionInfo = describeElement(action, depth + 1);
      // Keep the nearest interactive ancestor descriptive but compact.
      if (actionInfo && actionInfo.value !== undefined && !actionInfo.valueMasked) {
        actionInfo.value = clip(actionInfo.value, 120);
      }
      if (actionInfo && actionInfo.text) actionInfo.text = clip(actionInfo.text, 160);
    }
    return { info, actionInfo };
  }

  function elementTarget(event) {
    let target = event.target;
    if (!isElement(target) && typeof event.composedPath === 'function') {
      try {
        target = event.composedPath().find((node) => (node && node.nodeType === 1) === true) || target;
      } catch {
        // Keep the original target.
      }
    }
    return isElement(target) ? target : null;
  }

  function buildSelector(el) {
    if (!isElement(el)) return '';
    const id = el.getAttribute && el.getAttribute('id');
    if (id) {
      const selector = `#${escapeIdent(id)}`;
      try {
        if (document.querySelectorAll(selector).length === 1) return selector;
      } catch {
        // Fall through to a structural selector.
      }
    }

    const parts = [];
    let node = el;
    let steps = 0;
    while (isElement(node) && steps < 9) {
      const tag = node.tagName.toLowerCase();
      if (node !== el) {
        const nodeId = node.getAttribute('id');
        if (nodeId) {
          const selector = `#${escapeIdent(nodeId)}`;
          try {
            if (document.querySelectorAll(selector).length === 1) {
              parts.unshift(selector);
              break;
            }
          } catch {
            // Continue walking up.
          }
        }
      }
      let part = tag;
      const parent = node.parentElement;
      if (parent && parent.children) {
        const sameTag = Array.from(parent.children).filter((child) => child.tagName === node.tagName);
        if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      if (node === document.body || node === document.documentElement) break;
      node = node.parentElement;
      steps += 1;
    }
    return parts.join(' > ');
  }

  function shadowHostSelector(el) {
    try {
      const root = el.getRootNode && el.getRootNode();
      if (root && root.host) return buildSelector(root.host);
    } catch {
      // Ignore shadow DOM lookup failures.
    }
    return '';
  }

  function pointerInfo(event) {
    return {
      button: typeof event.button === 'number' ? event.button : null,
      buttons: typeof event.buttons === 'number' ? event.buttons : null,
      detail: typeof event.detail === 'number' ? event.detail : null,
      clientX: typeof event.clientX === 'number' ? Math.round(event.clientX * 10) / 10 : null,
      clientY: typeof event.clientY === 'number' ? Math.round(event.clientY * 10) / 10 : null,
      pageX: typeof event.pageX === 'number' ? Math.round(event.pageX * 10) / 10 : null,
      pageY: typeof event.pageY === 'number' ? Math.round(event.pageY * 10) / 10 : null,
      screenX: typeof event.screenX === 'number' ? Math.round(event.screenX * 10) / 10 : null,
      screenY: typeof event.screenY === 'number' ? Math.round(event.screenY * 10) / 10 : null,
      offsetX: typeof event.offsetX === 'number' ? Math.round(event.offsetX * 10) / 10 : null,
      offsetY: typeof event.offsetY === 'number' ? Math.round(event.offsetY * 10) / 10 : null,
    };
  }

  function modifierInfo(event) {
    return {
      ctrl: Boolean(event.ctrlKey),
      alt: Boolean(event.altKey),
      shift: Boolean(event.shiftKey),
      meta: Boolean(event.metaKey),
    };
  }

  function frameContext() {
    return {
      url: location.href,
      title: document.title || '',
    };
  }

  function send(kind, data) {
    try {
      if (typeof window.cefQuery !== 'function') return;
      window.cefQuery({
        request: 'capture:' + JSON.stringify({
          kind,
          ts: new Date().toISOString(),
          url: location.href,
          title: document.title || '',
          data,
        }),
        onSuccess: () => {},
        onFailure: () => {},
        persistent: false,
      });
    } catch {
      // The frame may be tearing down. There is nothing useful to do here.
    }
  }

  function describeTargetPayload(el) {
    if (!isElement(el)) return { target: null, nearestAction: null, selector: '', shadowHost: '' };
    const described = describeElement(el);
    const info = described && described.info ? described.info : described;
    return {
      target: info,
      nearestAction: described && described.actionInfo ? described.actionInfo : null,
      selector: buildSelector(el),
      shadowHost: shadowHostSelector(el),
    };
  }

  function onClick(event) {
    const el = elementTarget(event);
    if (!el) return;
    send(event.type, {
      ...pointerInfo(event),
      pointerType: event.pointerType || '',
      isTrusted: Boolean(event.isTrusted),
      modifiers: modifierInfo(event),
      ...describeTargetPayload(el),
    });
  }

  function focusTargetData(event) {
    const el = elementTarget(event);
    if (!el) return null;
    return describeTargetPayload(el);
  }

  function onFocusIn(event) {
    const payload = focusTargetData(event);
    if (!payload) return;
    send('focusin', payload);
  }

  function readValue(el) {
    if (!isElement(el)) return {};
    const tag = el.tagName.toLowerCase();
    if (isSensitiveField(el)) {
      return { valueMasked: true };
    }
    if (tag === 'input') {
      const type = String(el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'file') return { files: fileList(el) };
      if (type === 'checkbox' || type === 'radio') {
        return { checked: Boolean(el.checked), value: clip(el.value, 500) };
      }
      return { value: clip(el.value, MAX_VALUE), valueLength: el.value ? el.value.length : 0 };
    }
    if (tag === 'textarea') {
      return { value: clip(el.value, MAX_VALUE), valueLength: el.value ? el.value.length : 0 };
    }
    if (tag === 'select') {
      const selected = selectedValues(el);
      return el.multiple
        ? { selected }
        : { value: selected.length ? selected[0].value : clip(el.value, MAX_VALUE) };
    }
    if (el.isContentEditable) {
      const text = normalizeText(el.innerText || el.textContent || '');
      return { value: clip(text, MAX_VALUE), valueLength: text.length };
    }
    return {};
  }

  function onValueEvent(event) {
    const el = elementTarget(event);
    if (!el) return;
    const data = {
      isTrusted: Boolean(event.isTrusted),
      ...describeTargetPayload(el),
      ...readValue(el),
    };
    if (typeof event.inputType === 'string') data.inputType = clip(event.inputType, 80);
    send(event.type, data);
  }

  function describeField(field) {
    if (!isElement(field)) return null;
    const tag = field.tagName.toLowerCase();
    if (!['input', 'textarea', 'select'].includes(tag)) return null;
    const base = describeControl(field);
    if (!base) return null;
    base.disabled = Boolean(field.disabled);
    if (field.id) base.id = clip(field.id, 160);
    if (field.getAttribute('autocomplete')) base.autocomplete = clip(field.getAttribute('autocomplete'), 120);
    return base;
  }

  function onSubmit(event) {
    const form = event.target;
    if (!isElement(form)) return;
    let fields = [];
    try {
      fields = Array.from(form.elements || []).slice(0, 80).map(describeField).filter(Boolean);
    } catch {
      fields = [];
    }
    const described = describeElement(form);
    const info = described && described.info ? described.info : described;
    send('submit', {
      isTrusted: Boolean(event.isTrusted),
      target: info,
      selector: buildSelector(form),
      action: clip(form.action || '', 3000),
      method: clip(String(form.method || 'get').toUpperCase(), 20),
      fields,
      submitter: event.submitter ? describeElement(event.submitter, 1) : null,
    });
  }

  function onKeyDown(event) {
    if (event.repeat) return;
    const el = elementTarget(event);
    const sensitive = el ? isSensitiveField(el) : false;
    const hasShortcut = Boolean(event.ctrlKey || event.metaKey || event.altKey);
    const key = String(event.key || '');
    const isSpecial = SPECIAL_KEYS.has(key);
    if (!isSpecial && !hasShortcut) return;
    if (sensitive && key.length === 1) return;
    send('keydown', {
      key: clip(key, 40),
      code: clip(event.code || '', 40),
      modifiers: modifierInfo(event),
      isTrusted: Boolean(event.isTrusted),
      ...(el ? describeTargetPayload(el) : { target: null, nearestAction: null, selector: '', shadowHost: '' }),
    });
  }

  function selectionText(event, el) {
    if (!isElement(el)) return '';
    try {
      const tag = el.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea') {
        if (isSensitiveField(el)) return '';
        const start = typeof el.selectionStart === 'number' ? el.selectionStart : 0;
        const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : 0;
        return clip(String(el.value || '').slice(start, end), 1000);
      }
      return clip(String(window.getSelection ? window.getSelection().toString() : ''), 1000);
    } catch {
      return '';
    }
  }

  function onClipboard(event) {
    const el = elementTarget(event);
    if (!el) return;
    const data = {
      isTrusted: Boolean(event.isTrusted),
      ...describeTargetPayload(el),
    };
    if (event.type === 'copy' || event.type === 'cut') {
      const selected = selectionText(event, el);
      if (selected) data.selectedText = selected;
    }
    send(event.type, data);
  }

  let scrollTimer = null;
  let pendingScroll = null;
  function onScroll(event) {
    const target = event.target;
    const isDocument = target === document || target === document.documentElement || target === window;
    if (!isDocument) return;
    pendingScroll = {
      scrollX: typeof window.scrollX === 'number' ? Math.round(window.scrollX) : 0,
      scrollY: typeof window.scrollY === 'number' ? Math.round(window.scrollY) : 0,
      scrollWidth: document.documentElement ? document.documentElement.scrollWidth : 0,
      scrollHeight: document.documentElement ? document.documentElement.scrollHeight : 0,
      viewportWidth: window.innerWidth || 0,
      viewportHeight: window.innerHeight || 0,
    };
    if (scrollTimer !== null) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      scrollTimer = null;
      if (pendingScroll) send('scroll', pendingScroll);
      pendingScroll = null;
    }, 250);
  }

  function attach() {
    window.addEventListener('click', onClick, { capture: true, passive: true });
    window.addEventListener('dblclick', onClick, { capture: true, passive: true });
    window.addEventListener('auxclick', onClick, { capture: true, passive: true });
    window.addEventListener('contextmenu', onClick, { capture: true, passive: true });
    window.addEventListener('focusin', onFocusIn, { capture: true, passive: true });
    window.addEventListener('input', onValueEvent, { capture: true, passive: true });
    window.addEventListener('change', onValueEvent, { capture: true, passive: true });
    window.addEventListener('submit', onSubmit, { capture: true, passive: true });
    window.addEventListener('keydown', onKeyDown, { capture: true, passive: true });
    window.addEventListener('copy', onClipboard, { capture: true, passive: true });
    window.addEventListener('cut', onClipboard, { capture: true, passive: true });
    window.addEventListener('paste', onClipboard, { capture: true, passive: true });
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
  }

  attach();

  // The capture extension exposes no custom object to the page; it only
  // registers passive listeners and uses the CEF message router for delivery.
  void frameContext;
})();
