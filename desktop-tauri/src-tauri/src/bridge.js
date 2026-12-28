(function () {
  if (window !== window.top) return;
  if (window.__novellmBridgeInstalled) return;
  window.__novellmBridgeInstalled = true;

  var progressListenerPromise = null;

  function getInvoke() {
    if (window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === "function") {
      return window.__TAURI__.core.invoke;
    }
    return null;
  }

  function getListen() {
    if (window.__TAURI__ && window.__TAURI__.event && typeof window.__TAURI__.event.listen === "function") {
      return window.__TAURI__.event.listen;
    }
    return null;
  }

  function formatErr(err) {
    if (err == null) return "Unknown error";
    if (typeof err === "string") return err;
    if (typeof err.message === "string") return err.message;
    return String(err);
  }

  function callHttpCb(id, status, bodyText) {
    if (typeof window.__httpCb === "function") {
      window.__httpCb(id, status, bodyText);
    }
  }

  function callOcCb(id, ok, message) {
    if (typeof window.__ocCb === "function") {
      window.__ocCb(id, Boolean(ok), message == null ? "" : String(message));
    }
  }

  function callSavedCb(ok) {
    if (typeof window.__novellmSaved === "function") {
      window.__novellmSaved(Boolean(ok));
    }
  }

  function ensureProgressListener() {
    if (progressListenerPromise) return progressListenerPromise;
    var listen = getListen();
    if (!listen) {
      return Promise.resolve();
    }
    progressListenerPromise = listen("oc-progress", function (event) {
      var payload = event && event.payload;
      if (!payload) return;
      if (typeof window.__ocProgress === "function") {
        window.__ocProgress(payload.percent, payload.message);
      }
    }).catch(function () {
      progressListenerPromise = null;
    });
    return progressListenerPromise;
  }

  ensureProgressListener();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      ensureProgressListener();
    });
  }

  function isExternalHttpUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return null;
    var trimmed = rawUrl.trim();
    if (!trimmed || trimmed.charAt(0) === "#") return null;
    try {
      var parsed = new URL(trimmed, window.location.href);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return null;
      }
      if (parsed.hostname === "tauri.localhost" || parsed.hostname === "asset.localhost") {
        return null;
      }
      return parsed.href;
    } catch (_e) {
      return null;
    }
  }

  function openExternal(url) {
    var invoke = getInvoke();
    if (!invoke) return;
    invoke("open_external", { url: url }).catch(function () {});
  }

  // Intercept clicks on external http/https links (including target="_blank").
  document.addEventListener(
    "click",
    function (event) {
      if (event.defaultPrevented) return;
      if (event.button !== 0 && event.button !== 1) return;
      var target = event.target;
      if (!target || typeof target.closest !== "function") return;
      var anchor = target.closest("a[href]");
      if (!anchor) return;
      var extUrl = isExternalHttpUrl(anchor.getAttribute("href"));
      if (!extUrl) return;
      event.preventDefault();
      event.stopPropagation();
      openExternal(extUrl);
    },
    true
  );

  // Intercept window.open for external http/https URLs.
  var originalOpen = window.open;
  window.open = function (url) {
    if (url != null && String(url).trim() !== "") {
      var extUrl = isExternalHttpUrl(String(url));
      if (extUrl) {
        openExternal(extUrl);
        return null;
      }
    }
    if (typeof originalOpen === "function") {
      return originalOpen.apply(window, arguments);
    }
    return null;
  };

  window.NovellmNative = {
    http: function (id, method, url, headersJson, body) {
      var invoke = getInvoke();
      if (!invoke) {
        callHttpCb(id, 0, "Tauri IPC is unavailable");
        return;
      }
      invoke("http_request", {
        method: method == null ? "GET" : String(method),
        url: url == null ? "" : String(url),
        headersJson: headersJson == null ? "" : String(headersJson),
        body: body == null ? null : String(body)
      })
        .then(function (res) {
          if (res && typeof res.status === "number") {
            callHttpCb(id, res.status, res.body == null ? "" : String(res.body));
          } else {
            callHttpCb(id, 0, "Invalid response from native HTTP proxy");
          }
        })
        .catch(function (err) {
          callHttpCb(id, 0, formatErr(err));
        });
    },

    ocStatus: function (id) {
      var invoke = getInvoke();
      if (!invoke) {
        callOcCb(id, false, "Tauri IPC is unavailable");
        return;
      }
      invoke("oc_status")
        .then(function (msg) {
          callOcCb(id, true, msg);
        })
        .catch(function (err) {
          callOcCb(id, false, formatErr(err));
        });
    },

    ocSetup: function (id) {
      var invoke = getInvoke();
      if (!invoke) {
        callOcCb(id, false, "Tauri IPC is unavailable");
        return;
      }
      ensureProgressListener()
        .then(function () {
          return invoke("oc_setup");
        })
        .then(function (msg) {
          callOcCb(id, true, msg);
        })
        .catch(function (err) {
          callOcCb(id, false, formatErr(err));
        });
    },

    ocStart: function (id) {
      var invoke = getInvoke();
      if (!invoke) {
        callOcCb(id, false, "Tauri IPC is unavailable");
        return;
      }
      invoke("oc_start")
        .then(function (msg) {
          callOcCb(id, true, msg);
        })
        .catch(function (err) {
          callOcCb(id, false, formatErr(err));
        });
    },

    ocStop: function () {
      var invoke = getInvoke();
      if (!invoke) return;
      invoke("oc_stop").catch(function () {});
    },

    shareText: function (_title, text) {
      var invoke = getInvoke();
      if (!invoke) return;
      invoke("share_text", {
        text: text == null ? "" : String(text)
      }).catch(function () {});
    },

    saveFile: function (fileName, text) {
      var invoke = getInvoke();
      if (!invoke) {
        callSavedCb(false);
        return;
      }
      var safeName = fileName == null || String(fileName).trim() === "" ? "untitled.txt" : String(fileName);
      invoke("save_file", {
        fileName: safeName,
        text: text == null ? "" : String(text)
      })
        .then(function (ok) {
          callSavedCb(Boolean(ok));
        })
        .catch(function () {
          callSavedCb(false);
        });
    }
  };
})();
