(function (global) {
  'use strict';

  var currentScript = document.currentScript;
  var inferredOrigin = '';
  try {
    if (currentScript && currentScript.src) {
      inferredOrigin = new URL(currentScript.src).origin;
    }
  } catch (_err) {
    inferredOrigin = '';
  }

  var activeOverlay = null;
  var activeListener = null;

  function cleanup() {
    if (activeListener) {
      global.removeEventListener('message', activeListener);
      activeListener = null;
    }
    if (activeOverlay && activeOverlay.parentNode) {
      activeOverlay.parentNode.removeChild(activeOverlay);
    }
    activeOverlay = null;
  }

  function checkout(options) {
    var opts = options || {};
    var gatewayOrigin = (opts.gatewayOrigin || inferredOrigin || global.location.origin).replace(/\/+$/, '');
    var sessionId = opts.sessionId ? String(opts.sessionId).trim() : '';
    var publicKey = opts.publicKey ? String(opts.publicKey).trim() : '';

    if (!sessionId && !publicKey) {
      var errMsg = 'AnbarrPay.checkout requires either sessionId or publicKey.';
      if (typeof opts.onError === 'function') opts.onError(new Error(errMsg));
      return;
    }

    cleanup();

    var url = new URL(gatewayOrigin + '/');
    url.searchParams.set('mode', 'gateway');
    url.searchParams.set('parentOrigin', global.location.origin);
    if (sessionId) url.searchParams.set('session', sessionId);
    if (publicKey) url.searchParams.set('pk', publicKey);
    if (opts.amount !== undefined && opts.amount !== null) {
      url.searchParams.set('amount', String(opts.amount));
    }
    if (opts.title) url.searchParams.set('title', String(opts.title));
    if (opts.reference) url.searchParams.set('reference', String(opts.reference));
    if (opts.customerEmail) url.searchParams.set('customerEmail', String(opts.customerEmail));
    if (opts.returnUrl) url.searchParams.set('returnUrl', String(opts.returnUrl));
    if (opts.cancelUrl) url.searchParams.set('cancelUrl', String(opts.cancelUrl));

    var overlay = document.createElement('div');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Anbarr Pay Checkout');
    overlay.style.cssText =
      'position:fixed;inset:0;z-index:2147483646;background:rgba(10,13,24,0.68);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:16px;';

    var shell = document.createElement('div');
    shell.style.cssText =
      'width:100%;max-width:460px;height:min(680px,92vh);background:#0E1538;border-radius:24px;overflow:hidden;box-shadow:0 24px 64px rgba(0,0,0,0.45);border:1px solid rgba(255,255,255,0.14);display:flex;flex-direction:column;';

    var iframe = document.createElement('iframe');
    iframe.src = url.toString();
    iframe.title = 'Anbarr Pay Checkout';
    iframe.allow = 'publickey-credentials-get *; publickey-credentials-create *';
    iframe.style.cssText = 'width:100%;height:100%;border:0;display:block;background:#ffffff;';

    shell.appendChild(iframe);
    overlay.appendChild(shell);
    document.body.appendChild(overlay);
    activeOverlay = overlay;

    activeListener = function (event) {
      if (event.origin !== gatewayOrigin) return;
      var payload = event.data;
      if (!payload || typeof payload !== 'object' || typeof payload.type !== 'string') return;

      if (payload.type === 'anbarr:payment.success') {
        cleanup();
        if (typeof opts.onSuccess === 'function') opts.onSuccess(payload.data);
      } else if (payload.type === 'anbarr:payment.close') {
        cleanup();
        if (typeof opts.onClose === 'function') opts.onClose();
      } else if (payload.type === 'anbarr:payment.error') {
        if (typeof opts.onError === 'function') {
          opts.onError(new Error((payload.data && payload.data.message) || 'Payment failed.'));
        }
      }
    };

    global.addEventListener('message', activeListener);

    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) {
        cleanup();
        if (typeof opts.onClose === 'function') opts.onClose();
      }
    });

    return {
      close: function () {
        cleanup();
        if (typeof opts.onClose === 'function') opts.onClose();
      },
    };
  }

  global.AnbarrPay = {
    version: '1.0.0',
    checkout: checkout,
  };
})(window);
