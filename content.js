/**
 * Sapo Auto Order & DAMBC v2.0.0
 * - Bắt SAPO_TOKEN & page_ids gửi lên bdsd (gasBankingUrl)
 * - OCR seri tờ tiền (Gemini) + Nút Ảnh ẩn
 * - Tổng hợp Hồ sơ ngữ cảnh (Gemini + Vilao/API ngoài -> Sheet)
 * - 1 nút DAMBC duy nhất (Popup Gemini tự động 2 bước + Fallback Claude/Gemini)
 */

try {
  const _s = document.createElement('script');
  _s.src = chrome.runtime.getURL('inject.js');
  (document.head || document.documentElement).appendChild(_s);
} catch (_e) {
  console.error('[SA] inject.js load error:', _e);
}

(() => {
  "use strict";

  const HOST = location.hostname;
  if (HOST.includes("mysapo.net") && window === window.top) return;
  if (!HOST.includes("sapoapps.vn") && !HOST.includes("mysapo.net")) return;

  const DAMBC_RUNNING_TTL_MS = 21 * 60 * 1000;

  const SapoAuto_v1 = {
    CONFIG: {
      SKIP_W: ["avatar", "emoji", "sticker", "icon", "logo", "favicon", "gravatar", "badge", "sprite", "profile", "gif", "svg"],
      luchaoUrl: "https://dshc-luc-hao.vercel.app/",
      TIMEZONES: [
        { label: "VN (+7)", value: "+07:00" },
        { label: "Mỹ Tây (-8)", value: "-08:00" },
        { label: "Mỹ Đông (-5)", value: "-05:00" },
        { label: "Mỹ Trung (-6)", value: "-06:00" },
        { label: "Mỹ Núi (-7)", value: "-07:00" },
        { label: "Nhật/Hàn (+9)", value: "+09:00" },
        { label: "Đài/TQ (+8)", value: "+08:00" },
        { label: "Úc (+10)", value: "+10:00" },
        { label: "Châu Âu (+1)", value: "+01:00" },
        { label: "Anh (UTC 0)", value: "+00:00" }
      ],
      API: {
        DEFAULT_TENANT: "janet.mysapo.net"
      }
    },

    STATE: {
      toastTimer: null,
      activeBadges: new Map(),
      activeTextGroups: new Map(),
      textKeys: new Set(),
      myToken: "",
      pageMap: new Map(),
      activePorts: new Map(),
      contextMetaCache: new Map()
    },

    STORAGE_KEY: "sa_serial_img_",
    storage: {
      _key(imgSrc) {
        const tail = (imgSrc || "").slice(-80).replace(/[^a-zA-Z0-9]/g, "_");
        return SapoAuto_v1.STORAGE_KEY + tail;
      },
      save(imgSrc, serial) {
        try {
          const key = this._key(imgSrc);
          if (typeof chrome !== "undefined" && chrome?.storage?.local) {
            chrome.storage.local.set({ [key]: { serial: String(serial || ""), savedAt: Date.now() } });
          }
        } catch (e) {}
      },
      load(imgSrc, cb) {
        try {
          const key = this._key(imgSrc);
          if (typeof chrome !== "undefined" && chrome?.storage?.local) {
            chrome.storage.local.get([key], (res) => {
              const raw = res?.[key];
              if (!raw) { cb(""); return; }
              if (typeof raw === 'string') { cb(raw); return; }
              if (typeof raw === 'object') {
                if (raw.savedAt && (Date.now() - raw.savedAt > 86400000)) {
                  chrome.storage.local.remove(key);
                  cb("");
                  return;
                }
                cb(raw.serial || "");
                return;
              }
              cb("");
            });
          } else {
            cb("");
          }
        } catch (e) { cb(""); }
      },
      clear(imgSrc) {
        try {
          const key = this._key(imgSrc);
          if (typeof chrome !== "undefined" && chrome?.storage?.local) {
            chrome.storage.local.remove(key);
          }
        } catch (e) {}
      }
    },

    aiService: {
      apiKey: "",
      model: "gemini-3.7-flash",

      conversationHistory: {
        _sheetUrl: null,
        _urlLoaded: false,

        async _ensureUrl() {
          if (this._urlLoaded) return;
          this._urlLoaded = true;
          try {
            const data = await new Promise((resolve) => {
              if (typeof chrome !== "undefined" && chrome?.storage?.sync) {
                chrome.storage.sync.get({ syncSheetUrl: '' }, resolve);
              } else { resolve({}); }
            });
            this._sheetUrl = (data.syncSheetUrl || '').trim();
          } catch (e) {
            this._sheetUrl = '';
          }
        },

        async _fetchSheet(params) {
          await this._ensureUrl();
          if (!this._sheetUrl) return null;
          const url = this._sheetUrl + '?' + new URLSearchParams(params).toString();
          for (let attempt = 1; attempt <= 2; attempt++) {
            try {
              const controller = new AbortController();
              const timeoutId = setTimeout(() => controller.abort(), 20000);
              const res = await fetch(url, { redirect: 'follow', signal: controller.signal });
              clearTimeout(timeoutId);
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              return await res.json();
            } catch (e) {
              if (attempt < 2) await new Promise(r => setTimeout(r, 1000));
            }
          }
          return null;
        },

        _getCustomerName() {
          try {
            const selectors = [
              '#dialogue-conversation-container .user-name-meta-data .user-name',
              '#dialogue-conversation-container [data-for="_tip_conversation-user-name"]',
              '#dialogue-conversation-container .user-name-first',
              '#dialogue-conversation-container .user-name',
              '[data-for="_tip_conversation-user-name"]'
            ];
            for (const sel of selectors) {
              const el = document.querySelector(sel);
              if (el && el.innerText && el.innerText.trim()) {
                return el.innerText.trim();
              }
            }
          } catch (e) {}
          return "";
        },

        async clear(convId) {
          try {
            await this._fetchSheet({ action: 'delete', convId });
          } catch (e) {}
        }
      },

      async init() {
        try {
          const data = await new Promise(r => {
            if (typeof chrome !== "undefined" && chrome?.storage?.sync) {
              chrome.storage.sync.get({ geminiApiKey: "", geminiModel: "gemini-3.7-flash" }, r);
            } else { r({ geminiApiKey: "", geminiModel: "gemini-3.7-flash" }); }
          });
          this.apiKey = (data.geminiApiKey || "").trim();
          this.model = data.geminiModel || "gemini-3.7-flash";
        } catch (e) {
          this.apiKey = "";
        }
      },

      isReady() { return !!this.apiKey; },

      async _callModel(modelName, apiKey, payload, timeoutMs = 20000) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
              signal: controller.signal
            }
          );
          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData?.error?.message || `Error ${res.status}`);
          }
          return await res.json();
        } finally {
          clearTimeout(timeoutId);
        }
      },

      async scanSerial(imgSrc) {
        await this.init();
        if (!this.isReady()) return null;

        const resp = await fetch(imgSrc);
        const blob = await resp.blob();
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result.split(',')[1]);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        const mimeType = blob.type || "image/jpeg";

        const payload = {
          contents: [{
            parts: [
              { inlineData: { mimeType, data: base64 } },
              { text: "Nhìn ảnh này, nếu có tờ tiền Việt Nam, hãy đọc số seri trên tờ tiền. Chỉ trả về ĐÚNG phần SỐ (digits) của seri, bỏ qua chữ cái prefix. Nếu không tìm thấy tờ tiền hoặc seri, trả về duy nhất chữ NONE. Không giải thích gì thêm." }
            ]
          }]
        };

        const modelName = this.model || "gemini-3.7-flash";
        SapoAuto_v1.utils.toast(`⌛ Đang Quét Seri (${modelName})...`, "info", 0);
        const json = await this._callModel(modelName, this.apiKey, payload, 20000);
        const text = (json.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();
        if (!text || text.toUpperCase() === "NONE") return null;
        const digits = text.replace(/\D/g, "");
        return digits.length >= 5 ? digits : null;
      }
    },

    utils: {
      log: (...a) => console.log("[SA v2]", ...a),

      toast(m, c, duration = 3000) {
        const self = SapoAuto_v1;
        let t = document.getElementById("sa-toast");
        if (!t) {
          t = document.createElement("div");
          t.id = "sa-toast";
          document.documentElement.appendChild(t);
        }
        t.textContent = m;
        t.className = "sapo-ao-toast " + (c || "info");
        t.style.display = "block";
        try { document.documentElement.style.setProperty('--sa-toast-h', Math.max(40, t.offsetHeight) + 'px'); } catch (e) {}
        clearTimeout(self.STATE.toastTimer);
        if (duration > 0) {
          self.STATE.toastTimer = setTimeout(() => {
            t.style.display = "none";
            try { document.documentElement.style.removeProperty('--sa-toast-h'); } catch (e) {}
          }, duration);
        }
      },

      dataURLtoBlob(dataurl) {
        const arr = dataurl.split(',');
        const mime = arr[0].match(/:(.*?);/)[1];
        const bstr = atob(arr[1]);
        let n = bstr.length;
        const u8arr = new Uint8Array(n);
        while (n--) u8arr[n] = bstr.charCodeAt(n);
        return new Blob([u8arr], { type: mime });
      },

      getActiveConversationId() {
        const urlParams = new URLSearchParams(window.location.search);
        return urlParams.get('conversationId') || urlParams.get('conversation_id') || "default";
      },

      getSapoToken() {
        return SapoAuto_v1.STATE.myToken || sessionStorage.getItem('sapo_token') || "";
      },

      getTenant() {
        const urlParams = new URLSearchParams(window.location.search);
        return urlParams.get('tenant') || SapoAuto_v1.CONFIG.API.DEFAULT_TENANT;
      },

      formatShortTime(str) {
        if (!str) return "";
        const s = String(str).trim();
        const timeMatch = s.match(/(\d{1,2}:\d{2})(?::\d{2})?/);
        if (timeMatch) return timeMatch[1];
        const dateMatch = s.match(/(\d{1,2}\/\d{1,2})(?:\/\d{2,4})?/);
        if (dateMatch) return dateMatch[1];
        return s.slice(0, 14);
      },

      countWords(text) {
        const clean = String(text || '').trim();
        if (!clean) return 0;
        const tokens = clean.split(/\s+/);
        let count = 0;
        for (const tk of tokens) {
          if (/[0-9A-Za-z\u00C0-\u024F\u1E00-\u1EFF]/.test(tk)) count++;
        }
        return count;
      },

      detectProfileTruncation(text, finishReason = '') {
        const reason = String(finishReason || '').trim().toUpperCase();
        if (reason && reason !== 'STOP' && reason !== 'END_TURN') {
          return { truncated: true, reason: `API dừng bất thường (${reason})` };
        }
        const str = String(text || '').trim();
        if (!str) return { truncated: true, reason: 'Hồ sơ rỗng' };
        const hasSection3 = /(?:^|\n)\s*(?:[#*_>\-\s]*)(?:(?:3|III)\s*[\.\):]\s*(?:[#*_]*\s*)?(?:GHI\s*CHÚ|LƯU\s*Ý|TRẠNG\s*THÁI|TỔNG\s*KẾT|CHỐT|MÂU\s*THUẪN)|GHI\s*CHÚ\s*QUAN\s*TRỌNG|KHÔNG\s*MÂU\s*THUẪN)/i.test(str);
        if (!hasSection3) return { truncated: true, reason: 'Thiếu Mục 3 (có thể bị cắt đoạn)' };
        return { truncated: false, reason: '' };
      },

      startKeepAlivePort(serial) {
        const self = SapoAuto_v1;
        try {
          if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.connect) {
            self.STATE.activePorts = self.STATE.activePorts || new Map();
            if (self.STATE.activePorts.has(serial)) {
              try {
                const old = self.STATE.activePorts.get(serial);
                if (old && old.timer) clearInterval(old.timer);
                if (old && old.port) old.port.disconnect();
              } catch (e) {}
              self.STATE.activePorts.delete(serial);
            }

            const port = chrome.runtime.connect({ name: 'sa_keepalive_' + serial });
            const timer = setInterval(() => {
              try { port.postMessage({ ping: true }); } catch (e) { clearInterval(timer); }
            }, 20000);

            port.onDisconnect.addListener(() => {
              clearInterval(timer);
              if (self.STATE?.activePorts) self.STATE.activePorts.delete(serial);
            });

            self.STATE.activePorts.set(serial, { port, timer });
          }
        } catch (e) {}
      },

      stopKeepAlivePort(serial) {
        const self = SapoAuto_v1;
        try {
          if (self.STATE?.activePorts && self.STATE.activePorts.has(serial)) {
            const item = self.STATE.activePorts.get(serial);
            if (item) {
              if (item.timer) clearInterval(item.timer);
              if (item.port) item.port.disconnect();
            }
            self.STATE.activePorts.delete(serial);
          }
        } catch (e) {}
      },

      bindQuestionDraft(questionInput, qKey) {
        if (!questionInput || !qKey) return;
        const saveQuestionDraft = (textVal) => {
          if (typeof chrome !== "undefined" && chrome?.storage?.local) {
            chrome.storage.local.set({ [qKey]: { text: textVal, savedAt: Date.now() } });
          }
        };
        if (typeof chrome !== "undefined" && chrome?.storage?.local) {
          chrome.storage.local.get([qKey], (res) => {
            const qRaw = res?.[qKey];
            const qText = (typeof qRaw === 'string') ? qRaw : (qRaw?.text || '');
            if (qText && !questionInput.value) {
              questionInput.value = qText;
            }
          });
        }
        let qSaveTimer = null;
        questionInput.oninput = (e) => {
          const textVal = e.target.value;
          if (qSaveTimer) clearTimeout(qSaveTimer);
          qSaveTimer = setTimeout(() => {
            qSaveTimer = null;
            saveQuestionDraft(textVal);
          }, 400);
        };
        questionInput.onblur = (e) => {
          if (qSaveTimer) {
            clearTimeout(qSaveTimer);
            qSaveTimer = null;
            saveQuestionDraft(e.target.value);
          }
        };
      }
    },

    // 5b. DOCK KHÁCH ĐÃ LUẬN XONG (bấm tên -> nhảy về đúng hội thoại & tự ẩn)
    doneDock: {
      KEY: 'sa_dambc_done_list',
      _shownIds: new Set(),
      _isMainFrame() { return window.innerWidth >= 600 && window.innerHeight >= 400; },
      init() {
        if (typeof chrome === 'undefined' || !chrome?.storage?.local) return;
        const load = () => {
          try { chrome.storage.local.get([this.KEY], (res) => this.render(res && res[this.KEY])); } catch (e) {}
        };
        if (document.body) load(); else document.addEventListener('DOMContentLoaded', load, { once: true });
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area === 'local' && changes[this.KEY]) this.render(changes[this.KEY].newValue);
        });
      },
      render(rawList) {
        const now = Date.now();
        const list = (Array.isArray(rawList) ? rawList : [])
          .filter(it => it && it.conversationId && (!it.doneAt || now - it.doneAt < 86400000))
          .sort((a, b) => (a.doneAt || 0) - (b.doneAt || 0));
        let dock = document.getElementById('sa-done-dock');
        if (!list.length || !this._isMainFrame()) {
          if (dock) dock.remove();
          this._shownIds = new Set(list.map(it => it.conversationId));
          return;
        }
        if (!dock) {
          dock = document.createElement('div');
          dock.id = 'sa-done-dock';
          dock.className = 'sa-done-dock';
          dock.setAttribute('role', 'region');
          dock.setAttribute('aria-label', 'Khách đã luận xong');
          document.documentElement.appendChild(dock);
        }
        dock.textContent = '';
        const nextIds = new Set();
        list.forEach((item) => {
          nextIds.add(item.conversationId);
          const name = String(item.customerName || '').trim() || (item.serial ? ('Seri ' + item.serial) : 'Khách');
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'sa-done-chip' + (this._shownIds.has(item.conversationId) ? '' : ' is-new');
          btn.dataset.convId = item.conversationId;
          btn.title = 'Mở hội thoại ' + name;
          btn.setAttribute('aria-label', btn.title);
          const av = document.createElement('span'); av.className = 'sa-done-avatar'; av.innerHTML = SapoAuto_v1.ui.ICONS.check;
          const nm = document.createElement('span'); nm.className = 'sa-done-name'; nm.textContent = name;
          btn.append(av, nm);
          btn.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); this.jump(item, name, btn); });
          dock.appendChild(btn);
        });
        this._shownIds = nextIds;
      },
      jump(item, name, btn) {
        const self = SapoAuto_v1;
        if (btn.disabled) return;
        btn.disabled = true;
        btn.classList.add('is-leaving');
        const alreadyHere = self.utils.getActiveConversationId() === item.conversationId;
        try {
          chrome.runtime.sendMessage({ action: 'dambcDoneJump', conversationId: item.conversationId, alreadyHere }, () => { void chrome.runtime.lastError; });
          if (!alreadyHere) self.utils.toast('↪ Đang mở hội thoại ' + name + '...', 'info', 2500);
        } catch (e) {
          btn.disabled = false;
          btn.classList.remove('is-leaving');
          self.utils.toast('⚠️ Extension vừa được tải lại — hãy F5 trang Sapo rồi bấm lại.', 'warning', 5000);
        }
      }
    },

    ui: {
      _dambcBtnsForSerial(serial) {
        return Array.from(document.querySelectorAll(
          `.btn-dambc[data-serial="${serial}"], .btn-dambc-txt[data-serial="${serial}"]`
        ));
      },

      applySavedStateImage(btn, serial, originalText, originalOnClick) {
        const imgKey = "sa_img_" + serial;
        if (typeof chrome !== "undefined" && chrome?.storage?.local) {
          chrome.storage.local.get([imgKey], (res) => {
            const rawImg = res?.[imgKey];
            if (!rawImg) return;
            if (typeof rawImg === 'object' && rawImg.savedAt && (Date.now() - rawImg.savedAt > 86400000)) {
              chrome.storage.local.remove([imgKey]);
              return;
            }
            const imageData = (typeof rawImg === 'string') ? rawImg : rawImg.data;
            if (!imageData) return;

            btn.textContent = "OK";
            btn.disabled = false;
            btn.style.background = "linear-gradient(135deg, #22c55e, #16a34a)";
            btn.style.color = "white";
            btn.style.fontWeight = "bold";
            btn.style.boxShadow = "0 0 15px rgba(34, 197, 94, 0.6)";
            btn.style.pointerEvents = "auto";

            btn.onclick = async (ev) => {
              ev.preventDefault(); ev.stopPropagation();
              try {
                SapoAuto_v1.utils.toast("⌛ Đang copy vào Clipboard...", "info");
                const blob = SapoAuto_v1.utils.dataURLtoBlob(imageData);
                await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
                SapoAuto_v1.utils.toast("✅ ĐÃ COPY! Bạn có thể Ctrl+V ngay.", "success");
                btn.textContent = originalText;
                btn.style.background = "";
                btn.style.boxShadow = "";
                btn.style.color = "";
                btn.style.fontWeight = "";
                btn.style.pointerEvents = "";
                btn.disabled = false;
                btn.onclick = originalOnClick;
                chrome.storage.local.remove([imgKey]);
              } catch (err) {
                SapoAuto_v1.utils.toast("❌ Lỗi copy: " + err.message, "error");
              }
            };
          });
        }
      },

      applySavedState(btn, serial, originalText = "DAMBC", originalOnClick) {
        const specificKey = `sa_res_dambc_${serial}`;
        if (typeof chrome !== "undefined" && chrome?.storage?.local) {
          chrome.storage.local.get([specificKey], (res) => {
            const savedStr = res?.[specificKey];
            if (!savedStr) return;
            try {
              const saved = typeof savedStr === 'string' ? JSON.parse(savedStr) : savedStr;
              if (!saved || !saved.content) return;
              if (saved.savedAt && (Date.now() - saved.savedAt > 86400000)) {
                chrome.storage.local.remove([specificKey]);
                return;
              }
              if (!btn._origOnClick && typeof originalOnClick === 'function') {
                btn._origOnClick = originalOnClick;
              }
              btn.textContent = "Copy";
              btn.disabled = false;
              btn.classList.remove("sa-ctx-locked", "sa-dambc-running", "sa-dambc-queued");
              delete btn.dataset.dambcState;
              btn.style.opacity = "1";
              btn.style.color = "white";

              if (saved.type === 'business') {
                btn.style.background = "linear-gradient(135deg, #0084ff, #00c6ff)";
                btn.style.boxShadow = "0 0 15px rgba(0, 132, 255, 0.6)";
                btn.title = "Bấm để Copy bài viết lại & mở Facebook Business";
              } else if (saved.type === 'claude') {
                btn.style.background = "linear-gradient(135deg, #22c55e, #16a34a)";
                btn.style.boxShadow = "0 0 15px rgba(34, 197, 94, 0.6)";
                btn.title = "Bấm để Copy bài luận gốc Bước 1 & mở Claude";
              } else {
                btn.style.background = "linear-gradient(135deg, #f59e0b, #d97706)";
                btn.style.boxShadow = "0 0 15px rgba(245, 158, 11, 0.6)";
                btn.title = "Bấm để Copy quẻ + câu hỏi + hồ sơ & mở Gemini";
              }

              btn.onclick = async (e) => {
                e.stopPropagation(); e.preventDefault();
                try {
                  await navigator.clipboard.writeText(saved.content);
                  if (saved.type === 'business') {
                    SapoAuto_v1.utils.toast("📋 Đã copy bài viết lại & mở Facebook Business...", "success");
                    let clickedDirectly = false;
                    try {
                      const fbBtn = document.querySelector('span.direct-messenger-fb');
                      if (fbBtn && fbBtn.offsetWidth > 0) {
                        const key = Object.keys(fbBtn).find(k => k.startsWith('__reactProps$') || k.startsWith('__reactEventHandlers$'));
                        let reactClicked = false;
                        if (key && fbBtn[key] && typeof fbBtn[key].onClick === 'function') {
                          try {
                            fbBtn[key].onClick({ preventDefault: () => {}, stopPropagation: () => {}, nativeEvent: new MouseEvent('click', { bubbles: true }) });
                            reactClicked = true;
                          } catch (e2) {}
                        }
                        if (!reactClicked) fbBtn.click();
                        clickedDirectly = true;
                      }
                    } catch (fbe) {}
                    if (!clickedDirectly && typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
                      chrome.runtime.sendMessage({
                        action: 'openBusinessChat',
                        conversationId: SapoAuto_v1.utils.getActiveConversationId()
                      });
                    }
                  } else if (saved.type === 'claude') {
                    SapoAuto_v1.utils.toast("📋 Đã copy bài luận gốc Bước 1 & mở Claude...", "success");
                    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
                      chrome.runtime.sendMessage({
                        action: 'openClaudeDirectPopup',
                        conversationId: SapoAuto_v1.utils.getActiveConversationId()
                      });
                    }
                  } else {
                    SapoAuto_v1.utils.toast("📋 Đã copy quẻ + hồ sơ và mở Gemini...", "success");
                    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
                      chrome.runtime.sendMessage({ action: 'openGeminiManualPopup' });
                    }
                  }

                  const sameBtns = SapoAuto_v1.ui._dambcBtnsForSerial(serial);
                  const targets = sameBtns.length > 0 ? sameBtns : [btn];
                  targets.forEach(b => {
                    SapoAuto_v1.ui.resetDambcIdleUi(b, originalText || "DAMBC");
                    if (b._origOnClick) b.onclick = b._origOnClick;
                    else if (typeof originalOnClick === 'function') b.onclick = originalOnClick;
                  });
                  chrome.storage.local.remove([specificKey]);
                  SapoAuto_v1.ui.syncContextUi(serial, SapoAuto_v1.utils.getActiveConversationId());
                } catch (err) {
                  SapoAuto_v1.utils.toast("❌ Lỗi copy: " + err.message, "error");
                }
              };
            } catch (e) {}
          });
        }
      },

      setDambcRunningUi(btn, queuePos = 0) {
        if (!btn || btn.textContent === "Copy") return;
        btn.disabled = false;
        btn.classList.remove("sa-ctx-locked");
        btn.classList.add("sa-dambc-running");
        btn.style.background = "";
        btn.style.color = "";
        btn.style.boxShadow = "";
        btn.style.opacity = "1";
        if (queuePos > 0) {
          btn.classList.add("sa-dambc-queued");
          btn.dataset.dambcState = "queued";
          SapoAuto_v1.ui.setIconLabel(btn, "clock", `Chờ #${queuePos}`);
          btn.title = `Đang xếp hàng (#${queuePos} — tối đa 3 popup song song)`;
        } else {
          btn.classList.remove("sa-dambc-queued");
          btn.dataset.dambcState = "running";
          SapoAuto_v1.ui.setIconLabel(btn, "loader", "Đang luận...");
          btn.title = "Bấm để mở lại cửa sổ Popup Gemini đang chạy";
        }
      },

      resetDambcIdleUi(btn, originalText = "DAMBC") {
        if (!btn) return;
        btn.classList.remove("sa-dambc-running", "sa-dambc-queued");
        delete btn.dataset.dambcState;
        btn.textContent = originalText || "DAMBC";
        btn.disabled = false;
        btn.style.background = "";
        btn.style.color = "";
        btn.style.boxShadow = "";
        btn.style.opacity = "1";
        btn.removeAttribute("title");
      },

      applyRunningState(btn, serial) {
        try {
          if (typeof chrome !== "undefined" && chrome?.storage?.local) {
            chrome.storage.local.get(["sa_running_" + serial], (res) => {
              const run = res?.["sa_running_" + serial];
              if (run && run.startTime && (Date.now() - run.startTime < DAMBC_RUNNING_TTL_MS)) {
                if (SapoAuto_v1.STATE?.activePorts && !SapoAuto_v1.STATE.activePorts.has(serial)) {
                  SapoAuto_v1.utils.startKeepAlivePort(serial);
                }
                SapoAuto_v1.ui.setDambcRunningUi(btn, Number(run.queuedPos || 0));
              } else {
                if (run) chrome.storage.local.remove("sa_running_" + serial);
                if (btn.classList.contains("sa-dambc-running")) {
                  SapoAuto_v1.ui.resetDambcIdleUi(btn, "DAMBC");
                } else {
                  btn.disabled = false;
                  btn.style.opacity = "1";
                  if (!btn.classList.contains("sa-ctx-locked")) {
                    btn.removeAttribute("title");
                  }
                }
              }
            });
          }
        } catch (e) {}
      },

      ICONS: {
        scan: '<svg class="sa-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><circle cx="12" cy="12" r="3"/></svg>',
        file: '<svg class="sa-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 13H8"/><path d="M16 17H8"/><path d="M16 13h-2"/></svg>',
        refresh: '<svg class="sa-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>',
        clock: '<svg class="sa-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
        copy: '<svg class="sa-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="13" height="13" x="9" y="9" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
        check: '<svg class="sa-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
        alert: '<svg class="sa-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
        close: '<svg class="sa-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
        loader: '<svg class="sa-ico sa-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>'
      },

      setIconLabel(el, iconKey, label) {
        const svg = SapoAuto_v1.ui.ICONS[iconKey] || "";
        el.innerHTML = svg + (label ? '<span class="sa-btn-txt"></span>' : '');
        if (label) {
          const sp = el.querySelector('.sa-btn-txt');
          if (sp) sp.textContent = label;
        }
      },

      createContextButton(serial, convId, btnClass, stopAllFn) {
        const self = SapoAuto_v1;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `${btnClass} btn-ctx`;
        btn.dataset.serial = serial;
        btn.dataset.convId = convId;
        self.ui.setIconLabel(btn, "file", "Hồ sơ");
        btn.title = "Bấm để quét tin nhắn & tổng hợp Hồ sơ ngữ cảnh";
        if (stopAllFn) {
          btn.onmousedown = stopAllFn;
          btn.onmouseup = stopAllFn;
        } else {
          btn.onmousedown = (e) => e.stopPropagation();
          btn.onmouseup = (e) => e.stopPropagation();
        }
        btn.onclick = (e) => {
          e.stopPropagation(); e.preventDefault();
          self.textScan.runContextBuild(serial, convId);
        };
        return btn;
      },

      createResetHistButton(serial, convId, btnClass, stopAllFn) {
        const self = SapoAuto_v1;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `${btnClass} btn-reset-hist`;
        btn.dataset.serial = serial;
        btn.dataset.convId = convId;
        btn.innerHTML = self.ui.ICONS.refresh;
        btn.setAttribute("aria-label", "Xóa ngữ cảnh cũ và mở khóa DAMBC");
        btn.title = "Xóa ngữ cảnh cũ (hoặc bỏ qua lấy HS) & mở khóa DAMBC";
        if (stopAllFn) {
          btn.onmousedown = stopAllFn;
          btn.onmouseup = stopAllFn;
        } else {
          btn.onmousedown = (e) => e.stopPropagation();
          btn.onmouseup = (e) => e.stopPropagation();
        }
        btn.onclick = async (e) => {
          if (stopAllFn) stopAllFn(e);
          else { e.stopPropagation(); e.preventDefault(); }
          if (btn.disabled) return;

          const cId = convId || self.utils.getActiveConversationId();
          const ctxKey = `sa_ctx_${cId}_${serial}`;
          const unlockKey = `sa_unlock_${cId}_${serial}`;

          const resetBtns = document.querySelectorAll(`.btn-reset-hist[data-serial="${serial}"]`);
          const ctxBtns = document.querySelectorAll(`.btn-ctx[data-serial="${serial}"]`);
          const aiBtns = self.ui._dambcBtnsForSerial(serial);

          resetBtns.forEach(b => {
            b.disabled = true;
            b.dataset.resetting = "1";
            b.classList.add("is-spinning");
          });
          ctxBtns.forEach(b => { b.disabled = true; });
          aiBtns.forEach(b => {
            if (b.textContent !== "Copy" && !b.classList.contains("sa-dambc-running")) {
              b.classList.add("sa-ctx-locked");
              b.title = "🔒 Đang xóa ngữ cảnh trên Sheet, vui lòng đợi...";
            }
          });

          try {
            if (typeof chrome !== "undefined" && chrome?.storage?.local) {
              await new Promise(resolve => chrome.storage.local.remove([ctxKey, unlockKey], resolve));
            }
            await self.aiService.conversationHistory.clear(cId);
            if (typeof chrome !== "undefined" && chrome?.storage?.local) {
              await new Promise(resolve => {
                chrome.storage.local.set({
                  [unlockKey]: { unlockedAt: Date.now(), convId: cId, serial, resetAt: Date.now() }
                }, resolve);
              });
            }
            self.utils.toast("🔄 Đã xóa ngữ cảnh trên Sheet & mở khóa DAMBC để luận mới!", "success");
          } finally {
            resetBtns.forEach(b => {
              b.disabled = false;
              delete b.dataset.resetting;
              b.classList.remove("is-spinning");
            });
            self.ui.syncContextUi(serial, cId);
          }
        };
        return btn;
      },

      syncContextUi(serial, convId) {
        const self = SapoAuto_v1;
        const activeConvId = convId || self.utils.getActiveConversationId();
        if (!serial || !activeConvId) return;

        const runKey = `sa_ctx_running_${activeConvId}_${serial}`;
        const ctxKey = `sa_ctx_${activeConvId}_${serial}`;
        const unlockKey = `sa_unlock_${activeConvId}_${serial}`;

        const ctxBtns = Array.from(document.querySelectorAll(`.btn-ctx[data-serial="${serial}"]`))
          .filter(b => !b.dataset.convId || b.dataset.convId === activeConvId);
        const resetBtns = Array.from(document.querySelectorAll(`.btn-reset-hist[data-serial="${serial}"]`))
          .filter(b => !b.dataset.convId || b.dataset.convId === activeConvId);
        const aiBtns = self.ui._dambcBtnsForSerial(serial);

        if (typeof chrome === "undefined" || !chrome?.storage?.local) return;

        chrome.storage.local.get([runKey, ctxKey, unlockKey], (res) => {
          const now = Date.now();
          const run = res?.[runKey];
          const ctxData = res?.[ctxKey];
          const unlock = res?.[unlockKey];

          const isRunning = !!(run && run.startTime && (now - run.startTime < 180000));
          if (run && !isRunning) chrome.storage.local.remove(runKey);

          const isUnlocked = !!(unlock && unlock.unlockedAt && (now - unlock.unlockedAt <= 86400000));
          if (unlock && !isUnlocked) chrome.storage.local.remove(unlockKey);

          const hasValidCtx = !!(ctxData && (!ctxData.savedAt || now - ctxData.savedAt <= 86400000));
          if (ctxData && !hasValidCtx) chrome.storage.local.remove(ctxKey);

          if (isRunning && self.STATE?.activePorts && !self.STATE.activePorts.has('ctx_' + serial)) {
            self.utils.startKeepAlivePort('ctx_' + serial);
          }

          resetBtns.forEach(b => {
            if (b.dataset.resetting === "1") return;
            b.disabled = isRunning;
          });

          aiBtns.forEach(b => {
            if (b.classList.contains("sa-dambc-running")) {
              b.classList.remove("sa-ctx-locked");
              return;
            }
            if (!isUnlocked && b.textContent !== "Copy") {
              b.classList.add("sa-ctx-locked");
              b.title = "🔒 Bấm nút Hồ sơ ngữ cảnh trước khi luận DAMBC!";
            } else {
              b.classList.remove("sa-ctx-locked");
              if (b.title && b.title.startsWith("🔒")) b.removeAttribute("title");
            }
          });

          ctxBtns.forEach(ctxBtn => {
            ctxBtn.classList.remove("sa-ctx-ready", "sa-ctx-warn", "sa-ctx-new", "sa-ctx-running");
            ctxBtn.style.background = "";
            ctxBtn.style.color = "";
            ctxBtn.style.boxShadow = "";
            ctxBtn.style.opacity = "";

            if (isRunning) {
              self.ui.setIconLabel(ctxBtn, "loader", "Đang lấy HS...");
              ctxBtn.disabled = true;
              ctxBtn.classList.add("sa-ctx-running");
              ctxBtn.title = "Đang tải tin nhắn & tổng hợp hồ sơ ngữ cảnh...";
              return;
            }

            ctxBtn.disabled = false;

            if (hasValidCtx && (ctxData.type === 'ok' || ctxData.type === 'fallback') && ctxData.content) {
              const shortT = self.utils.formatShortTime(ctxData.time);
              const wordCount = (typeof ctxData.wordCount === 'number' && ctxData.wordCount > 0)
                ? ctxData.wordCount
                : self.utils.countWords(ctxData.content);
              const isFallback = ctxData.type === 'fallback';
              const fallbackTrunc = (!isFallback && ctxData.truncated === undefined)
                ? self.utils.detectProfileTruncation(ctxData.content)
                : null;
              const isTruncated = !isFallback && (ctxData.truncated === true || !!(fallbackTrunc && fallbackTrunc.truncated));
              const truncReason = ctxData.truncReason || (fallbackTrunc && fallbackTrunc.reason) || '';
              const metaParts = [];
              if (wordCount > 0) metaParts.push(`${wordCount} từ`);
              if (shortT) metaParts.push(shortT);
              const metaStr = metaParts.length ? ` (${metaParts.join(' • ')})` : '';
              const labelTxt = (isFallback ? "Copy HS cũ" : "Copy HS") + metaStr;
              self.ui.setIconLabel(ctxBtn, (isFallback || isTruncated) ? "alert" : "copy", labelTxt);
              ctxBtn.classList.add((isFallback || isTruncated) ? "sa-ctx-warn" : "sa-ctx-ready");
              ctxBtn.title = isFallback
                ? `Tạo mới lỗi (${ctxData.error || 'API'}) -> Bấm copy bản cũ trên Sheet (${wordCount} từ${ctxData.time ? ` • ${ctxData.time}` : ''})`
                : (isTruncated
                  ? `⚠️ Hồ sơ có thể bị cắt đoạn (${truncReason}) — ${wordCount} từ${ctxData.time ? ` • ${ctxData.time}` : ''}. Bấm để Copy kiểm tra hoặc bấm lấy lại.`
                  : `${wordCount} từ — Cập nhật: ${ctxData.time || shortT || 'mới nhất'} — Bấm để Copy Hồ sơ. DAMBC đã mở khóa!`);
              ctxBtn.onclick = async (e) => {
                e.stopPropagation(); e.preventDefault();
                try {
                  await navigator.clipboard.writeText(ctxData.content);
                  self.utils.toast(isFallback ? "⚠️ Đã copy Hồ sơ cũ từ Sheet!" : "📋 Đã copy Hồ sơ ngữ cảnh!", "success");
                  chrome.storage.local.remove([ctxKey], () => {
                    self.ui.syncContextUi(serial, activeConvId);
                  });
                } catch (err) {
                  self.utils.toast("❌ Lỗi copy hồ sơ: " + err.message, "error");
                }
              };
              return;
            }

            if (hasValidCtx && ctxData.type === 'new_customer') {
              self.ui.setIconLabel(ctxBtn, "check", "Khách mới");
              ctxBtn.classList.add("sa-ctx-new");
              ctxBtn.title = "Đoạn chat chưa có tin nhắn chữ. Bấm lại để quét lại nếu cần.";
              ctxBtn.onclick = (e) => {
                e.stopPropagation(); e.preventDefault();
                self.textScan.runContextBuild(serial, activeConvId);
              };
              return;
            }

            if (hasValidCtx && ctxData.type === 'error_no_old') {
              self.ui.setIconLabel(ctxBtn, "alert", "Lỗi HS");
              ctxBtn.classList.add("sa-ctx-warn");
              ctxBtn.title = `Lỗi lấy HS (${ctxData.error || 'mạng'}). Bấm để thử lại.`;
              ctxBtn.onclick = (e) => {
                e.stopPropagation(); e.preventDefault();
                self.textScan.runContextBuild(serial, activeConvId);
              };
              return;
            }

            self.ui.setIconLabel(ctxBtn, "file", "Hồ sơ");
            ctxBtn.title = "Bấm để quét tin nhắn & tổng hợp Hồ sơ ngữ cảnh";
            ctxBtn.onclick = (e) => {
              e.stopPropagation(); e.preventDefault();
              self.textScan.runContextBuild(serial, activeConvId);
            };
          });
        });
      },

      isTarget(img) {
        if (!img) return false;
        const mark = img.getAttribute("data-sapo-v1");
        if (mark === "active") return false;
        if (mark === "skip" && img.dataset.sapoSkipSrc === (img.src || "")) return false;

        const markSkip = () => {
          img.setAttribute("data-sapo-v1", "skip");
          img.dataset.sapoSkipSrc = img.src || "";
          return false;
        };

        const meta = ((img.alt || "") + " " + (img.className || "") + " " + (img.src || "")).toLowerCase();
        if (SapoAuto_v1.CONFIG.SKIP_W.some(w => meta.includes(w))) return markSkip();
        if (!img.complete || img.naturalWidth === 0) return false;

        let inChatMsg = false;
        let listContainer = null;
        let el = img.parentElement;
        for (let i = 0; i < 14 && el && el !== document.body; i++) {
          const cls = (typeof el.className === "string" ? el.className : "").toLowerCase();
          if (!inChatMsg && (cls.includes("dialogue-message") || cls.includes("msg-content") || cls.includes("message-list") || cls.includes("content-text"))) {
            inChatMsg = true;
          }
          if (!listContainer && (cls.includes("message-list") || cls.includes("dialogue-list") || cls.includes("conversation-content") || cls.includes("chat-content"))) {
            listContainer = el;
          }
          el = el.parentElement;
        }
        if (!inChatMsg) return markSkip();

        // Loại bỏ toàn bộ ảnh do Shop / nhân viên tự gửi (bong bóng bên phải)
        if (SapoAuto_v1.textScan.isBubble(img)) return markSkip();

        const rect = img.getBoundingClientRect();
        const style = window.getComputedStyle(img);
        if (style.display === "none" || style.visibility === "hidden" || rect.width === 0 || rect.height === 0) return false;
        if (rect.width < 75 || rect.height < 75 || style.borderRadius === "50%") return markSkip();

        // Dự phòng theo vị trí thực tế trong khung chat: ảnh căn phải (Shop gửi) có khoảng trống bên trái lớn hơn nhiều bên phải
        const hostEl = listContainer || img.closest('[class*="dialogue"], [class*="chat"], [class*="message"]')?.parentElement;
        if (hostEl) {
          const hostRect = hostEl.getBoundingClientRect();
          if (hostRect.width >= 300) {
            const leftGap = rect.left - hostRect.left;
            const rightGap = hostRect.right - rect.right;
            if (leftGap > 140 && leftGap > rightGap + 60) return markSkip();
          }
        }
        return true;
      },

      sync(img, badge) {
        if (badge._pinned) return;
        const rect = img.getBoundingClientRect();
        if (rect.width === 0 || rect.top < 0 || rect.top > window.innerHeight) {
          badge.style.opacity = "0";
          badge.style.pointerEvents = "none";
          return;
        }
        badge.style.opacity = "1";
        badge.style.pointerEvents = "auto";
        badge.style.position = "absolute";
        badge.style.top = (window.scrollY + rect.top) + "px";
        const badgeW = badge.offsetWidth || 298;
        const rawLeft = window.scrollX + rect.left + rect.width + 8;
        const maxLeft = Math.max(8, window.scrollX + window.innerWidth - badgeW - 12);
        badge.style.left = Math.min(rawLeft, maxLeft) + "px";
      },

      inject(img) {
        const self = SapoAuto_v1;
        if (self.STATE.activeBadges.has(img)) return;
        img.setAttribute("data-sapo-v1", "active");

        const badge = document.createElement("div");
        badge.className = "sapo-order-badge-vertical";
        badge.title = "Kéo để di chuyển";

        const stopAll = (e) => {
          e.stopPropagation();
          if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        };

        const inputWrapper = document.createElement("div");
        inputWrapper.className = "sa-serial-input-wrapper";

        const inputRow = document.createElement("div");
        inputRow.className = "sa-serial-pill";

        const input = document.createElement("input");
        input.className = "sa-serial-input";
        input.placeholder = "Seri...";
        input.title = "Nhập seri và Enter";
        input.setAttribute("aria-label", "Nhập số seri");
        input.onclick = stopAll;
        input.onmousedown = stopAll;
        input.onmouseup = stopAll;

        const scanBtn = document.createElement("button");
        scanBtn.type = "button";
        scanBtn.className = "sa-scan-btn";
        scanBtn.innerHTML = self.ui.ICONS.scan;
        scanBtn.setAttribute("aria-label", "Quét seri tự động bằng AI");
        scanBtn.title = "Quét seri tự động (Gemini AI)";
        scanBtn.style.display = self.aiService.isReady() ? "inline-flex" : "none";
        scanBtn.onclick = async (e) => {
          stopAll(e);
          if (scanBtn.classList.contains("scanning")) return;
          scanBtn.classList.add("scanning");
          self.utils.toast("🔍 Đang quét seri...", "info");
          try {
            const serial = await self.aiService.scanSerial(img.src);
            if (serial && serial.length >= 5) {
              showActions(serial, true);
              self.storage.save(img.src, serial);
              self.utils.toast("✅ Đã quét seri: " + serial, "success");
            } else {
              self.utils.toast("⚠️ Không tìm thấy seri trên ảnh", "info");
            }
          } catch (err) {
            self.utils.toast("❌ Lỗi quét: " + err.message, "error");
          } finally {
            scanBtn.classList.remove("scanning");
          }
        };
        scanBtn.onmousedown = stopAll;
        scanBtn.onmouseup = stopAll;

        const actionGroup = document.createElement("div");
        actionGroup.className = "sa-serial-group";
        actionGroup.style.display = "none";
        actionGroup.onclick = stopAll;
        actionGroup.onmousedown = stopAll;
        actionGroup.onmouseup = stopAll;

        const showInput = () => {
          input.value = "";
          inputRow.style.display = "flex";
          actionGroup.style.display = "none";
          actionGroup.innerHTML = "";
        };

        const showActions = (val, isAuto, isRestore = false) => {
          inputRow.style.display = "none";
          actionGroup.style.display = "flex";
          actionGroup.innerHTML = "";

          if (!isRestore) self.storage.save(img.src, val);

          const headerRow = document.createElement("div");
          headerRow.className = "sa-card-header";

          const label = document.createElement("span");
          label.className = "sa-serial-val" + (isAuto ? " auto-detected" : "");
          self.ui.setIconLabel(label, "copy", val);
          label.title = "Bấm để copy số seri";
          label.onclick = (e) => {
            stopAll(e);
            navigator.clipboard.writeText(val);
            self.utils.toast("📋 Đã copy seri: " + val, "success");
          };
          headerRow.appendChild(label);

          const btnX = document.createElement("button");
          btnX.type = "button";
          btnX.className = "sa-mini-btn btn-x";
          btnX.innerHTML = self.ui.ICONS.close;
          btnX.setAttribute("aria-label", "Đóng thẻ seri");
          btnX.title = "Hủy & nhập lại seri";
          btnX.onclick = (e) => { stopAll(e); self.storage.clear(img.src); showInput(); };
          btnX.onmousedown = stopAll; btnX.onmouseup = stopAll;
          headerRow.appendChild(btnX);
          actionGroup.appendChild(headerRow);

          const pad = n => String(n).padStart(2, "0");
          const now = new Date();
          const localNow = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
          const dtWrap = document.createElement("span");
          dtWrap.className = "sa-dt-wrap";
          const dtIcon = document.createElement("span");
          dtIcon.className = "sa-dt-icon";
          dtIcon.innerHTML = self.ui.ICONS.clock;
          dtWrap.appendChild(dtIcon);

          const dtPicker = document.createElement("input");
          dtPicker.type = "datetime-local";
          dtPicker.className = "sa-dt-input";
          dtPicker.value = localNow;
          dtPicker.title = "Chọn ngày giờ lập quẻ";
          dtPicker.onclick = stopAll;
          dtPicker.onmousedown = stopAll;
          dtPicker.onkeydown = (e) => e.stopPropagation();
          dtWrap.appendChild(dtPicker);

          const tzSelect = document.createElement("select");
          tzSelect.className = "sa-tz-select";
          tzSelect.title = "Múi giờ gieo quẻ (Mặc định VN +7)";
          self.CONFIG.TIMEZONES.forEach(tz => {
            const opt = document.createElement("option");
            opt.value = tz.value;
            opt.textContent = tz.label;
            if (tz.value === "+07:00") opt.selected = true;
            tzSelect.appendChild(opt);
          });
          tzSelect.onclick = stopAll;
          tzSelect.onmousedown = stopAll;
          tzSelect.onmouseup = stopAll;
          tzSelect.onkeydown = (e) => e.stopPropagation();
          dtWrap.appendChild(tzSelect);

          actionGroup.appendChild(dtWrap);

          const getPickerDate = () => dtPicker.value ? new Date(dtPicker.value) : null;
          const getPickerTz = () => tzSelect.value || "+07:00";

          const questionInput = document.createElement("input");
          questionInput.type = "text";
          questionInput.className = "sa-question-input";
          questionInput.placeholder = "Nhập câu hỏi...";
          self.utils.bindQuestionDraft(questionInput, "sa_question_serial_" + val);
          questionInput.onclick = stopAll;
          questionInput.onmousedown = stopAll;
          questionInput.onmouseup = stopAll;
          questionInput.onkeydown = stopAll;
          actionGroup.appendChild(questionInput);

          const activeConvId = self.utils.getActiveConversationId();

          // Hàng 4a: Ảnh + Hồ sơ + 🔄
          const toolsRow = document.createElement("div");
          toolsRow.className = "sa-card-tools";

          const btnA = document.createElement("button");
          btnA.className = "sa-mini-btn btn-a";
          btnA.dataset.serial = val;
          btnA.textContent = "Ảnh";
          btnA.onclick = (e) => { stopAll(e); self.textScan.runImage(val, btnA, getPickerDate(), getPickerTz()); };
          btnA.onmousedown = stopAll; btnA.onmouseup = stopAll;
          self.ui.applySavedStateImage(btnA, val, "Ảnh", btnA.onclick);
          toolsRow.appendChild(btnA);

          const btnCtx = self.ui.createContextButton(val, activeConvId, "sa-mini-btn", stopAll);
          toolsRow.appendChild(btnCtx);

          const btnResetHist = self.ui.createResetHistButton(val, activeConvId, "sa-mini-btn", stopAll);
          toolsRow.appendChild(btnResetHist);
          actionGroup.appendChild(toolsRow);

          // Hàng 4b: 1 nút duy nhất DAMBC
          const aiRow = document.createElement("div");
          aiRow.className = "sa-card-ai";

          const btnDambc = document.createElement("button");
          btnDambc.className = "sa-mini-btn btn-dambc";
          btnDambc.dataset.serial = val;
          btnDambc.textContent = "DAMBC";
          btnDambc.onclick = (e) => {
            stopAll(e);
            self.textScan.runDambc(val, btnDambc, getPickerDate(), questionInput.value.trim(), getPickerTz());
          };
          btnDambc.onmousedown = stopAll; btnDambc.onmouseup = stopAll;
          self.ui.applySavedState(btnDambc, val, "DAMBC", btnDambc.onclick);
          self.ui.applyRunningState(btnDambc, val);
          aiRow.appendChild(btnDambc);

          actionGroup.appendChild(aiRow);

          self.ui.syncContextUi(val, activeConvId);
          requestAnimationFrame(() => self.ui.sync(img, badge));
        };

        input.onkeydown = (e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            const val = input.value.trim().replace(/\D/g, "");
            if (val.length > 0) showActions(val, false);
            else self.utils.toast("Vui lòng nhập số seri", "info");
          }
        };

        inputRow.appendChild(input);
        inputRow.appendChild(scanBtn);
        inputWrapper.appendChild(inputRow);
        inputWrapper.appendChild(actionGroup);
        badge.appendChild(inputWrapper);

        document.body.appendChild(badge);
        self.STATE.activeBadges.set(img, badge);
        self.ui.sync(img, badge);

        self.storage.load(img.src, (saved) => {
          if (saved && saved.length > 0) showActions(saved, false, true);
        });
      },

      injectLegacyGroup(container, serial) {
        const self = SapoAuto_v1;
        const numOnly = serial.replace(/\D/g, "");

        const card = document.createElement("div");
        card.className = "sa-text-card";

        const topRow = document.createElement("div");
        topRow.className = "sa-text-top";

        const pad = n => String(n).padStart(2, "0");
        const now = new Date();
        const localNow = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
        const getPickerDate = () => dtInput.value ? new Date(dtInput.value) : null;

        const label = document.createElement("span");
        label.className = "sa-text-label";
        self.ui.setIconLabel(label, "copy", numOnly);
        label.title = "Bấm để copy số seri";
        label.onclick = () => {
          navigator.clipboard.writeText(numOnly);
          self.utils.toast("📋 Đã copy seri", "success");
        };
        topRow.appendChild(label);

        const dtWrap = document.createElement("span");
        dtWrap.className = "sa-dt-wrap";
        const dtIcon = document.createElement("span");
        dtIcon.className = "sa-dt-icon";
        dtIcon.innerHTML = self.ui.ICONS.clock;
        dtWrap.appendChild(dtIcon);

        const dtInput = document.createElement("input");
        dtInput.type = "datetime-local";
        dtInput.className = "sa-dt-input";
        dtInput.value = localNow;
        dtInput.title = "Chọn ngày giờ lập quẻ";
        dtInput.onclick = (e) => e.stopPropagation();
        dtInput.onmousedown = (e) => e.stopPropagation();
        dtInput.onkeydown = (e) => e.stopPropagation();
        dtWrap.appendChild(dtInput);

        const tzSelect = document.createElement("select");
        tzSelect.className = "sa-tz-select";
        tzSelect.title = "Múi giờ gieo quẻ (Mặc định VN +7)";
        self.CONFIG.TIMEZONES.forEach(tz => {
          const opt = document.createElement("option");
          opt.value = tz.value;
          opt.textContent = tz.label;
          if (tz.value === "+07:00") opt.selected = true;
          tzSelect.appendChild(opt);
        });
        tzSelect.onclick = (e) => e.stopPropagation();
        tzSelect.onmousedown = (e) => e.stopPropagation();
        tzSelect.onmouseup = (e) => e.stopPropagation();
        tzSelect.onkeydown = (e) => e.stopPropagation();
        dtWrap.appendChild(tzSelect);

        topRow.appendChild(dtWrap);
        card.appendChild(topRow);

        const getPickerTz = () => tzSelect.value || "+07:00";

        const questionInput = document.createElement("input");
        questionInput.type = "text";
        questionInput.className = "sa-question-input";
        questionInput.placeholder = "Nhập câu hỏi...";
        self.utils.bindQuestionDraft(questionInput, "sa_question_serial_" + numOnly);
        questionInput.onclick = (e) => e.stopPropagation();
        questionInput.onmousedown = (e) => e.stopPropagation();
        questionInput.onkeydown = (e) => e.stopPropagation();
        card.appendChild(questionInput);

        // Hàng nút bấm: Ảnh + Hồ sơ + 🔄 + DAMBC
        const badge = document.createElement("div");
        badge.className = "sa-text-actions";

        const btnImg = document.createElement("button");
        btnImg.className = "sa-text-btn btn-img";
        btnImg.dataset.serial = numOnly;
        btnImg.textContent = "Ảnh";
        btnImg.onclick = () => self.textScan.runImage(numOnly, btnImg, getPickerDate(), getPickerTz());
        self.ui.applySavedStateImage(btnImg, numOnly, "Ảnh", btnImg.onclick);
        badge.appendChild(btnImg);

        const activeConvId = self.utils.getActiveConversationId();
        const btnCtx = self.ui.createContextButton(numOnly, activeConvId, "sa-text-btn");
        badge.appendChild(btnCtx);

        const btnResetHist = self.ui.createResetHistButton(numOnly, activeConvId, "sa-text-btn");
        badge.appendChild(btnResetHist);

        const btnDambcTxt = document.createElement("button");
        btnDambcTxt.className = "sa-text-btn btn-dambc-txt";
        btnDambcTxt.dataset.serial = numOnly;
        btnDambcTxt.textContent = "DAMBC";
        btnDambcTxt.onclick = () => {
          self.textScan.runDambc(numOnly, btnDambcTxt, getPickerDate(), questionInput.value.trim(), getPickerTz());
        };
        btnDambcTxt.onmousedown = (e) => e.stopPropagation();
        btnDambcTxt.onmouseup = (e) => e.stopPropagation();
        self.ui.applySavedState(btnDambcTxt, numOnly, "DAMBC", btnDambcTxt.onclick);
        self.ui.applyRunningState(btnDambcTxt, numOnly);
        badge.appendChild(btnDambcTxt);

        card.appendChild(badge);
        container.appendChild(card);
        self.ui.syncContextUi(numOnly, activeConvId);
      }
    },

    textScan: {
      isBubble(el) {
        if (!el) return false;
        for (let i = 0, cur = el; i < 15 && cur && cur !== document.body; i++, cur = cur.parentElement) {
          const rawCls = (typeof cur.className === "string" ? cur.className : "").toLowerCase();
          const cls = " " + rawCls + " ";
          if (cls.includes(" me ")) return true;
          if (/\s(sent|outgoing|msg-out|message-out|from-me|is-me|bubble-out|staff|agent|owner|is-owner|send-by-page|from-page|message-right|dialogue-message-right|dialogue-right|msg-right|align-right|justify-end|flex-end|row-reverse)\s/.test(cls)) return true;
          if (rawCls.includes("message-right") || rawCls.includes("dialogue-right") || rawCls.includes("from-page") || rawCls.includes("send-by-page") || rawCls.includes("msg-out") || rawCls.includes("outgoing")) return true;
          const st = (cur.getAttribute("style") || "").toLowerCase();
          if (st.includes("float: right") || st.includes("float:right") || st.includes("flex-direction: row-reverse") || st.includes("flex-direction:row-reverse") || st.includes("justify-content: flex-end") || st.includes("justify-content:flex-end")) return true;
          const dir = (cur.getAttribute("data-direction") || cur.getAttribute("data-side") || "").toLowerCase();
          if (dir === "out" || dir === "right") return true;
          // Kiểm tra flex căn phải trực tiếp trên wrapper dòng tin nhắn Sapo
          if (rawCls.includes("dialogue-message") || rawCls.includes("dialogue-line") || rawCls.includes("message-item")) {
            try {
              const cs = window.getComputedStyle(cur);
              if (cs.flexDirection === "row-reverse" || cs.justifyContent === "flex-end" || cs.alignItems === "flex-end") {
                return true;
              }
            } catch (e) {}
          }
        }
        return false;
      },

      scan() {
        const self = SapoAuto_v1;
        document.querySelectorAll(".content-text:not([data-sa-v19]), .msg-content:not([data-sa-v19]), .message-text:not([data-sa-v19]), .dialogue-text-content:not([data-sa-v19])").forEach(div => {
          if (div.dataset.saV19 || div.closest("[data-sa-v19]") || div.querySelector(".sa-group")) return;
          if (!/\d{6}/.test(div.textContent || "")) return;

          const txt = (div.innerText || "").trim();
          const matches = txt.match(/[a-zA-Z0-9]{0,5}\s?\d{6,12}/gi);
          if (!matches) return;

          const unique = [...new Set(matches)].map(m => m.replace(/\D/g, "")).filter(m => m.length >= 6);
          if (!unique.length) return;

          if (self.textScan.isBubble(div)) {
            div.dataset.saV19 = "1";
            return;
          }

          const textKey = unique.join("|");
          if (self.STATE.textKeys.has(textKey)) {
            div.dataset.saV19 = "1";
            return;
          }
          self.STATE.textKeys.add(textKey);

          const w = document.createElement("div");
          w.className = "sa-group";
          w.style.cssText = "position:absolute;z-index:9999;display:flex;flex-direction:column;gap:4px;";
          document.body.appendChild(w);
          w._sourceDiv = div;

          unique.forEach(s => self.ui.injectLegacyGroup(w, s));

          div.dataset.saV19 = "1";
          w._textKey = textKey;
          SapoAuto_v1.STATE.activeTextGroups.set(div, w);
        });
      },

      buildUrl(serial, date, mode, tz = "+07:00") {
        const base = SapoAuto_v1.CONFIG.luchaoUrl || "https://dshc-luc-hao.vercel.app/";
        const u = new URL(base);
        u.searchParams.set("sa_serial", serial);
        u.searchParams.set("sa_mode", mode || "text");
        if (tz) u.searchParams.set("tz", tz);
        if (date) {
          const p = n => String(n).padStart(2, "0");
          u.searchParams.set("sa_date", `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`);
          u.searchParams.set("sa_hour", String(date.getHours()));
          u.searchParams.set("sa_minute", String(date.getMinutes()));
        }
        return u.toString();
      },

      async runImage(serial, btn, date, tz = "+07:00") {
        const self = SapoAuto_v1;
        self.utils.toast("⌛ Đang mở cửa sổ lập quẻ...", "info");
        if (btn) { btn.textContent = "⌛..."; btn.disabled = true; }

        const url = self.textScan.buildUrl(serial, date, "image", tz);
        const overlay = document.createElement("div");
        overlay.className = "sa-popup-overlay sa-silent";
        const box = document.createElement("div");
        box.className = "sa-popup-box";
        const close = document.createElement("button");
        close.textContent = "×";
        close.className = "sa-popup-close";
        close.onclick = () => {
          overlay.remove();
          const curBtn = document.querySelector(`.btn-a[data-serial="${serial}"], .btn-img[data-serial="${serial}"]`) || btn;
          if (curBtn) { curBtn.textContent = "Ảnh"; curBtn.disabled = false; }
        };

        const iframe = document.createElement("iframe");
        iframe.src = url;
        iframe.className = "sa-popup-iframe";

        box.appendChild(close);
        box.appendChild(iframe);
        overlay.appendChild(box);
        document.body.appendChild(overlay);

        let finished = false;
        const handleMsg = async (e) => {
          if (e.data?.type === "SA_STATUS") {
            self.utils.toast("⌛ " + e.data.payload, "info");
            return;
          }
          if (e.data?.type === "SA_RESULT_READY") {
            finished = true;
            window.removeEventListener("message", handleMsg);
            overlay.remove();

            const currentBtn = document.querySelector(`.btn-a[data-serial="${serial}"], .btn-img[data-serial="${serial}"]`);
            if (currentBtn) btn = currentBtn;

            const imageData = e.data.payload;
            const imgKey = "sa_img_" + serial;
            if (typeof chrome !== "undefined" && chrome?.storage?.local) {
              chrome.storage.local.set({ [imgKey]: { data: imageData, savedAt: Date.now() } });
            }
            const originalOnclick = btn.onclick;
            btn.textContent = "OK";
            btn.disabled = false;
            btn.style.background = "linear-gradient(135deg, #22c55e, #16a34a)";
            btn.style.color = "white";
            btn.style.fontWeight = "bold";
            btn.style.boxShadow = "0 0 15px rgba(34, 197, 94, 0.6)";
            btn.style.pointerEvents = "auto";
            self.utils.toast("✅ XONG! Bấm OK để lấy ảnh.", "success");

            btn.onclick = async (ev) => {
              ev.preventDefault(); ev.stopPropagation();
              try {
                self.utils.toast("⌛ Đang copy vào Clipboard...", "info");
                const blob = self.utils.dataURLtoBlob(imageData);
                await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
                self.utils.toast("✅ ĐÃ COPY! Bạn có thể Ctrl+V ngay.", "success");
                btn.textContent = "Ảnh";
                btn.style.background = "";
                btn.style.boxShadow = "";
                btn.style.color = "";
                btn.style.fontWeight = "";
                btn.style.pointerEvents = "";
                btn.disabled = false;
                btn.onclick = originalOnclick;
                if (typeof chrome !== "undefined" && chrome?.storage?.local) {
                  chrome.storage.local.remove([imgKey]);
                }
              } catch (err) {
                self.utils.toast("❌ Lỗi copy: " + err.message, "error");
              }
            };
          }
        };

        window.addEventListener("message", handleMsg);
        setTimeout(() => {
          if (!finished && document.body.contains(overlay)) {
            self.utils.toast("❌ Quá thời gian tải ảnh.", "error");
            overlay.remove();
            const currentBtn = document.querySelector(`.btn-a[data-serial="${serial}"], .btn-img[data-serial="${serial}"]`);
            if (currentBtn) { currentBtn.textContent = "Ảnh"; currentBtn.disabled = false; }
          }
        }, 40000);
      },

      async runContextBuild(serial, convIdParam = null) {
        const self = SapoAuto_v1;
        const convId = convIdParam || self.utils.getActiveConversationId();
        if (!convId || convId === 'default') {
          self.utils.toast("❌ Chưa xác định được hội thoại khách hàng!", "error");
          return;
        }
        const runKey = `sa_ctx_running_${convId}_${serial}`;
        if (typeof chrome !== "undefined" && chrome?.storage?.local) {
          const checkRun = await new Promise(resolve => {
            chrome.storage.local.get([runKey], res => resolve(res?.[runKey]));
          });
          if (checkRun && checkRun.startTime && (Date.now() - checkRun.startTime < 180000)) {
            self.utils.toast(`⏳ [${serial}] Đang tổng hợp hồ sơ, vui lòng đợi...`, "warning");
            return;
          }
          await new Promise(resolve => {
            chrome.storage.local.set({ [runKey]: { startTime: Date.now(), convId, serial } }, resolve);
          });
        }

        const capturedCustomerName = self.aiService.conversationHistory._getCustomerName();
        const sapoToken = self.utils.getSapoToken();
        const tenant = self.utils.getTenant();

        self.ui.syncContextUi(serial, convId);
        self.utils.toast(`📋 [${capturedCustomerName || serial}] Đang tải tin nhắn & lập hồ sơ...`, "info");
        self.utils.startKeepAlivePort('ctx_' + serial);

        if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
          chrome.runtime.sendMessage({
            action: 'startContextBuild',
            serial, convId, customerName: capturedCustomerName, sapoToken, tenant
          });
        }
      },

      async runDambc(serial, btn, date, question = "", tz = "+07:00") {
        const self = SapoAuto_v1;
        const convId = self.utils.getActiveConversationId();

        if (typeof chrome !== "undefined" && chrome?.storage?.local) {
          const unlockKey = `sa_unlock_${convId}_${serial}`;
          const lockCheck = await new Promise(resolve => {
            chrome.storage.local.get([unlockKey], res => resolve(res?.[unlockKey]));
          });
          if (!lockCheck || !lockCheck.unlockedAt || (Date.now() - lockCheck.unlockedAt > 86400000)) {
            self.utils.toast("🔒 Hãy bấm nút 📋 lấy Hồ sơ ngữ cảnh trước khi luận DAMBC!", "warning", 3500);
            document.querySelectorAll(`.btn-ctx[data-serial="${serial}"]`).forEach(el => {
              el.classList.add('sa-ctx-pulse');
              setTimeout(() => el.classList.remove('sa-ctx-pulse'), 1500);
            });
            return;
          }

          const checkRun = await new Promise(resolve => {
            chrome.storage.local.get(["sa_running_" + serial], res => resolve(res?.["sa_running_" + serial]));
          });
          if (checkRun && checkRun.startTime && (Date.now() - checkRun.startTime < DAMBC_RUNNING_TTL_MS)) {
            if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
              chrome.runtime.sendMessage({ action: 'focusDambcPopup', serial }, (res) => {
                if (res && res.status === 'focused') {
                  self.utils.toast(`🔍 Đã đưa cửa sổ Gemini [${serial}] lên trên!`, "info", 2200);
                } else if (res && res.status === 'queued') {
                  self.ui._dambcBtnsForSerial(serial).forEach(b => self.ui.setDambcRunningUi(b, res.position));
                  self.utils.toast(`⏳ [${serial}] Đang xếp hàng (#${res.position}), sẽ tự mở ngay khi có lượt!`, "info", 3000);
                } else if (res && res.status === 'launching') {
                  self.utils.toast(`⌛ [${serial}] Đang khởi tạo popup Gemini, đợi 1-2 giây...`, "info", 2500);
                } else {
                  self.utils.toast(`⏳ [${serial}] DAMBC đang chạy, vui lòng đợi xong!`, "warning");
                }
              });
            } else {
              self.utils.toast(`⏳ [${serial}] DAMBC đang chạy, vui lòng đợi xong!`, "warning");
            }
            return;
          }
        }

        const capturedCustomerName = self.aiService.conversationHistory._getCustomerName();
        const sameBtns = self.ui._dambcBtnsForSerial(serial);
        const targets = sameBtns.length > 0 ? sameBtns : (btn ? [btn] : []);
        targets.forEach(b => self.ui.setDambcRunningUi(b, 0));

        const runInfo = { startTime: Date.now(), customerName: capturedCustomerName, triggerSource: 'dambc', tz };
        if (typeof chrome !== "undefined" && chrome?.storage?.local) {
          chrome.storage.local.set({ ['sa_running_' + serial]: runInfo });
        }

        const dateObj = date
          ? { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(), hour: date.getHours(), min: date.getMinutes() }
          : null;

        self.utils.toast(`⌛ [${capturedCustomerName || serial}] Đang khởi chạy DAMBC...`, "info");
        self.utils.startKeepAlivePort(serial);

        if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
          chrome.runtime.sendMessage({
            action: 'startDambc',
            serial, date: dateObj, tz: tz || "+07:00", question,
            customerName: capturedCustomerName, conversationId: convId
          });
        }
      }
    },

    init() {
      const self = SapoAuto_v1;

      try {
        Object.keys(localStorage).forEach(k => {
          if (k.startsWith("sa_")) localStorage.removeItem(k);
        });
      } catch (e) {}

      // Timer khôi phục nút bị treo quá hạn (21 phút cho DAMBC, 3 phút cho Hồ sơ)
      setInterval(() => {
        try {
          if (document.hidden) return;
          if (typeof chrome === "undefined" || !chrome?.storage?.local) return;
          const hasActivePort = self.STATE?.activePorts && self.STATE.activePorts.size > 0;
          const hasRunningBtn = !!document.querySelector('.btn-dambc.sa-dambc-running, .btn-dambc-txt.sa-dambc-running, .btn-dambc:disabled, .btn-dambc-txt:disabled, .sa-ctx-running');
          if (!hasActivePort && !hasRunningBtn) return;

          const serialSet = new Set();
          const ctxPairs = new Map();
          const activeConvId = self.utils.getActiveConversationId();

          document.querySelectorAll('[data-serial]').forEach(el => {
            const s = el.dataset.serial;
            if (!s) return;
            serialSet.add(s);
            const cId = el.dataset.convId || activeConvId;
            if (cId && cId !== 'default') {
              ctxPairs.set(`sa_ctx_running_${cId}_${s}`, { convId: cId, serial: s });
            }
          });

          if (self.STATE?.activePorts) {
            for (const portKey of self.STATE.activePorts.keys()) {
              if (portKey.startsWith('ctx_')) {
                const s = portKey.slice(4);
                serialSet.add(s);
                if (activeConvId && activeConvId !== 'default') {
                  ctxPairs.set(`sa_ctx_running_${activeConvId}_${s}`, { convId: activeConvId, serial: s });
                }
              } else {
                serialSet.add(portKey);
              }
            }
          }

          const keysToCheck = [];
          serialSet.forEach(s => keysToCheck.push('sa_running_' + s));
          ctxPairs.forEach((_, k) => keysToCheck.push(k));
          if (keysToCheck.length === 0) return;

          chrome.storage.local.get(keysToCheck, (allData) => {
            if (!allData) return;
            Object.keys(allData).forEach(k => {
              if (k.startsWith("sa_running_")) {
                const run = allData[k];
                if (!run || !run.startTime || Date.now() - run.startTime > DAMBC_RUNNING_TTL_MS) {
                  chrome.storage.local.remove(k);
                  const serial = k.replace("sa_running_", "");
                  self.utils.stopKeepAlivePort(serial);
                  self.ui._dambcBtnsForSerial(serial).forEach(b => {
                    if (b.textContent === "Copy") {
                      b.disabled = false; b.style.opacity = "1"; b.removeAttribute("title");
                    } else {
                      self.ui.resetDambcIdleUi(b, "DAMBC");
                    }
                  });
                  self.ui.syncContextUi(serial, self.utils.getActiveConversationId());
                }
              } else if (k.startsWith("sa_ctx_running_")) {
                const run = allData[k];
                if (!run || !run.startTime || Date.now() - run.startTime > 180000) {
                  chrome.storage.local.remove(k);
                  const meta = ctxPairs.get(k);
                  const s = (run && run.serial) || (meta && meta.serial);
                  const cId = (run && run.convId) || (meta && meta.convId) || self.utils.getActiveConversationId();
                  if (s) {
                    self.utils.stopKeepAlivePort('ctx_' + s);
                    self.ui.syncContextUi(s, cId);
                  }
                }
              }
            });
          });
        } catch (e) {}
      }, 30000);

      if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
        chrome.runtime.onMessage.addListener((msg) => {
          if (msg.action === 'CTX_STATUS') {
            self.utils.toast(`📋 [${msg.customerName || 'Hồ sơ'}] ${msg.message}`, "info");
          } else if (msg.action === 'CTX_DONE') {
            const { serial, convId, status, time, error, customerName, rawCount, filteredCount, sheetSaved, wordCount, truncated, truncReason } = msg;
            self.utils.stopKeepAlivePort('ctx_' + serial);
            if (status === 'ok') {
              self.STATE.contextMetaCache.set(convId, { hasContext: true, updatedAt: time || '', fetchedAt: Date.now() });
              if (truncated) {
                self.utils.toast(
                  `⚠️ [${customerName || serial}] Hồ sơ có thể bị cắt đoạn (${wordCount || 0} từ${truncReason ? ` — ${truncReason}` : ''})${sheetSaved === false ? ' ⚠️ Lỗi lưu Sheet' : ''}! Kiểm tra hoặc bấm lấy lại.`,
                  "warning", 6000
                );
              } else {
                self.utils.toast(
                  `✅ [${customerName || serial}] Xong Hồ sơ (${wordCount ? `${wordCount} từ • ` : ''}${filteredCount || 0}/${rawCount || 0} tin)${sheetSaved === false ? ' ⚠️ Lỗi lưu Sheet' : ''}! Đã mở khóa DAMBC.`,
                  "success", 5000
                );
              }
            } else if (status === 'new_customer') {
              self.utils.toast(`✅ [${customerName || serial}] Khách mới! Đã mở khóa DAMBC.`, "success", 4000);
            } else if (status === 'fallback') {
              self.utils.toast(`⚠️ [${customerName || serial}] Tạo HS lỗi (${error || 'API'}), đã lấy HS cũ từ Sheet & mở khóa DAMBC.`, "warning", 5000);
            } else {
              self.utils.toast(`⚠️ [${customerName || serial}] Lỗi lấy HS (${error || 'mạng'}), chưa có HS cũ — đã mở khóa DAMBC.`, "warning", 5000);
            }
            self.ui.syncContextUi(serial, convId);
          } else if (msg.action === 'AI_QUE_STATUS') {
            if (msg.serial) {
              self.ui._dambcBtnsForSerial(msg.serial).forEach(b => {
                if (b.textContent !== "Copy") {
                  self.ui.setDambcRunningUi(b, Number(msg.queuePosition || 0));
                }
              });
            }
            self.utils.toast(`⌛ [${msg.customerName || 'DAMBC'}] ${msg.message}`, "info");
          } else if (msg.action === 'AI_QUE_COMPLETED') {
            const { serial, conversationId, type, customerName, error } = msg;
            self.utils.stopKeepAlivePort(serial);
            if (typeof chrome !== "undefined" && chrome?.storage?.local) {
              chrome.storage.local.remove("sa_running_" + serial);
            }
            self.ui._dambcBtnsForSerial(serial).forEach(b => {
              self.ui.applySavedState(b, serial, "DAMBC", b.onclick);
            });

            if (type === 'business') {
              self.utils.toast(`✅ [${customerName || serial}] ĐÃ VIẾT LẠI XONG! Bấm Copy xanh dương để mở Facebook chat.`, "success", 5000);
            } else if (type === 'claude') {
              self.utils.toast(`✅ [${customerName || serial}] Đã giữ bài luận Bước 1 (${error || 'Bước 2 lỗi'})! Bấm Copy xanh lá để mở Claude.`, "info", 6000);
            } else {
              self.utils.toast(`⚠️ [${customerName || serial}] Gemini tự động lỗi (${error || 'gián đoạn'})! Bấm Copy cam để mở Gemini dán tay.`, "warning", 6000);
            }
            self.ui.syncContextUi(serial, conversationId || self.utils.getActiveConversationId());
          } else if (msg.action === 'AI_QUE_FAILED') {
            const { serial, conversationId, error, customerName } = msg;
            self.utils.stopKeepAlivePort(serial);
            if (typeof chrome !== "undefined" && chrome?.storage?.local) {
              chrome.storage.local.remove("sa_running_" + serial);
            }
            self.ui._dambcBtnsForSerial(serial).forEach(b => {
              if (b.textContent === "Copy") {
                b.disabled = false; b.style.opacity = "1"; b.removeAttribute("title");
              } else {
                self.ui.resetDambcIdleUi(b, "DAMBC");
              }
            });
            self.utils.toast(`❌ [${customerName || serial}] ${error || 'Lỗi chạy DAMBC'}`, "error", 5000);
            self.ui.syncContextUi(serial, conversationId || self.utils.getActiveConversationId());
          }
        });
      }

      self.doneDock.init();

      // Lắng nghe Token & Page Info từ inject.js -> gửi lên BDSD (gasBankingUrl)
      window.addEventListener("message", (event) => {
        if (event.source !== window) return;
        if (event.data?.type === "SAPO_TOKEN") {
          self.STATE.myToken = event.data.token;
          if (event.data.token && !self.STATE._tokenSynced) {
            self.STATE._tokenSynced = true;
            try {
              if (typeof chrome !== "undefined" && chrome?.storage?.sync) {
                chrome.storage.sync.get({ gasBankingUrl: '' }, (res) => {
                  if (res.gasBankingUrl && res.gasBankingUrl.startsWith('https://')) {
                    fetch(res.gasBankingUrl, {
                      method: 'POST',
                      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                      body: JSON.stringify({ action: 'sync_token', token: event.data.token }),
                      mode: 'no-cors'
                    }).catch(() => {});
                  }
                });
              }
            } catch (e) {}
          }
        }
        if (event.data?.type === "SAPO_PAGE_INFO" && event.data.page_id) {
          const convId = event.data.conversation_id
            || new URLSearchParams(window.location.search).get('conversationId')
            || new URLSearchParams(window.location.search).get('conversation_id');
          if (convId) {
            const existing = self.STATE.pageMap.get(convId) || {};
            self.STATE.pageMap.set(convId, {
              pageId: event.data.page_id,
              fbPageId: event.data.facebook_page_id || existing.fbPageId || "",
              customerId: event.data.customer_id || existing.customerId || ""
            });
          }
        }
        if (event.data?.type === "SAPO_PAGES" && Array.isArray(event.data.page_ids) && event.data.page_ids.length > 0) {
          try {
            if (!self.STATE._syncedPageIds) {
              let restoredIds = [];
              try {
                restoredIds = JSON.parse(sessionStorage.getItem('sa_synced_page_ids') || '[]');
              } catch (eParse) {}
              self.STATE._syncedPageIds = new Set(Array.isArray(restoredIds) ? restoredIds : []);
            }
            let hasNewPage = false;
            event.data.page_ids.forEach((pid) => {
              const cleanPid = String(pid || '').trim();
              if (cleanPid && !self.STATE._syncedPageIds.has(cleanPid)) {
                self.STATE._syncedPageIds.add(cleanPid);
                hasNewPage = true;
              }
            });
            if (!hasNewPage) return;
            const fullPageIds = Array.from(self.STATE._syncedPageIds);
            try { sessionStorage.setItem('sa_synced_page_ids', JSON.stringify(fullPageIds)); } catch (eSess) {}

            if (typeof chrome !== "undefined" && chrome?.storage?.sync) {
              chrome.storage.sync.get({ gasBankingUrl: '' }, (res) => {
                if (res.gasBankingUrl && res.gasBankingUrl.startsWith('https://')) {
                  fetch(res.gasBankingUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                    body: JSON.stringify({ action: 'sync_pages', page_ids: fullPageIds }),
                    mode: 'no-cors'
                  }).catch(() => {});
                }
              });
            }
          } catch (e) {}
        }
      });

      if (typeof chrome !== "undefined" && chrome?.storage?.sync) {
        chrome.storage.sync.get({ luchaoUrl: 'https://dshc-luc-hao.vercel.app/' }, (res) => {
          self.CONFIG.luchaoUrl = res.luchaoUrl || 'https://dshc-luc-hao.vercel.app/';
        });
        self.aiService.init();
      }

      if (typeof chrome !== "undefined" && chrome?.storage?.onChanged) {
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area !== 'sync') return;
          if (changes.luchaoUrl) {
            self.CONFIG.luchaoUrl = changes.luchaoUrl.newValue || 'https://dshc-luc-hao.vercel.app/';
          }
          if (changes.geminiApiKey || changes.geminiModel) {
            self.aiService.init().then(() => {
              const visible = self.aiService.isReady() ? 'inline-flex' : 'none';
              document.querySelectorAll('.sa-scan-btn').forEach(b => { b.style.display = visible; });
            });
          }
        });
      }

      const instantSync = () => {
        const reads = [];
        const winScrollX = window.scrollX;
        const winScrollY = window.scrollY;
        const winInnerW = window.innerWidth;
        const winInnerH = window.innerHeight;

        self.STATE.activeBadges.forEach((badge, img) => {
          if (badge._pinned) return;
          const rect = img.getBoundingClientRect();
          reads.push({
            el: badge, rect, width: badge.offsetWidth || 298, isImg: true,
            visible: rect.width !== 0 && rect.top >= 0 && rect.top <= winInnerH
          });
        });

        self.STATE.activeTextGroups.forEach((w, div) => {
          const rect = div.getBoundingClientRect();
          reads.push({
            el: w, rect, width: w.offsetWidth || 355, isImg: false,
            visible: rect.width !== 0 && rect.top >= -300 && rect.top <= winInnerH + 300
          });
        });

        reads.forEach(({ el, rect, width, isImg, visible }) => {
          if (!visible) {
            el.style.opacity = "0"; el.style.pointerEvents = "none";
          } else {
            el.style.opacity = "1"; el.style.pointerEvents = "auto";
            el.style.position = "absolute";
            el.style.top = (winScrollY + rect.top) + "px";
            const rawLeft = isImg ? (winScrollX + rect.left + rect.width + 8) : (winScrollX + rect.right + 8);
            const maxLeft = Math.max(8, winScrollX + winInnerW - width - 12);
            el.style.left = Math.min(rawLeft, maxLeft) + "px";
          }
        });
      };

      const scanAll = () => {
        document.querySelectorAll("img:not([data-sapo-v1])").forEach(img => {
          if (self.ui.isTarget(img)) self.ui.inject(img);
        });
        self.textScan.scan();

        self.STATE.activeBadges.forEach((badge, img) => {
          if (!document.body.contains(img)) { badge.remove(); self.STATE.activeBadges.delete(img); }
        });

        self.STATE.activeTextGroups.forEach((w, div) => {
          if (!document.body.contains(div)) {
            if (w._textKey) self.STATE.textKeys.delete(w._textKey);
            w.remove(); self.STATE.activeTextGroups.delete(div);
          }
        });

        instantSync();
      };

      console.log("[SA] Version 2.0.0 DAMBC Ready.");

      let syncScheduled = false;
      const throttledSync = () => {
        if (syncScheduled) return;
        syncScheduled = true;
        requestAnimationFrame(() => { instantSync(); syncScheduled = false; });
      };
      window.addEventListener("scroll", throttledSync, { capture: true, passive: true });
      window.addEventListener("resize", throttledSync, { capture: true, passive: true });

      const EXT_MUTATION_SEL = ".sa-group, .sapo-order-badge-vertical, #sa-toast, #sa-done-dock, .sa-popup-overlay";
      const isExtNode = (node) => {
        if (!node) return false;
        if (node.nodeType === 1) return !!(node.matches && (node.matches(EXT_MUTATION_SEL) || node.closest(EXT_MUTATION_SEL)));
        if (node.nodeType === 3) return !!(node.parentElement && node.parentElement.closest(EXT_MUTATION_SEL));
        return false;
      };
      const isOnlyExtensionMutations = (mutations) => {
        if (!mutations || mutations.length === 0) return false;
        for (let i = 0; i < mutations.length; i++) {
          const m = mutations[i];
          if (isExtNode(m.target)) continue;
          if (m.type === "childList" && (m.target === document.body || m.target === document.documentElement)) {
            const added = m.addedNodes;
            const removed = m.removedNodes;
            if (added.length + removed.length === 0) return false;
            let allExt = true;
            for (let j = 0; j < added.length; j++) { if (!isExtNode(added[j])) { allExt = false; break; } }
            if (!allExt) return false;
            for (let j = 0; j < removed.length; j++) { if (!isExtNode(removed[j])) { allExt = false; break; } }
            if (allExt) continue;
          }
          return false;
        }
        return true;
      };

      let scanDebounceTimer = null;
      const debouncedScan = () => {
        if (scanDebounceTimer) clearTimeout(scanDebounceTimer);
        scanDebounceTimer = setTimeout(() => {
          scanDebounceTimer = null;
          requestAnimationFrame(() => scanAll());
        }, 300);
      };
      const onDomMutated = (mutations) => {
        if (isOnlyExtensionMutations(mutations)) return;
        debouncedScan();
      };

      const startBodyObserver = () => {
        if (document.body) {
          new MutationObserver(onDomMutated).observe(document.body, { childList: true, subtree: true });
        } else {
          document.addEventListener('DOMContentLoaded', () => {
            new MutationObserver(onDomMutated).observe(document.body, { childList: true, subtree: true });
          });
        }
        document.addEventListener('load', (e) => {
          if (e.target && e.target.tagName === 'IMG') debouncedScan();
        }, true);
      };
      startBodyObserver();
    }
  };

  SapoAuto_v1.init();
})();
