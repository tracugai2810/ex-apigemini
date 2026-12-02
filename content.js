/**
 * Sapo Auto Order v2.0.0 (API ORDER)
 * --------------------------------------------------
 * - v2.0: Chuyển tạo đơn từ click DOM sang gọi API trực tiếp.
 *         page_id & facebook_page_id bắt ĐỘNG từ API Sapo.
 * - v1.2: Thêm datetime picker cho text scan & manual input.
 * - Tối ưu hóa hiệu năng & độ ổn định tuyệt đối.
 * --------------------------------------------------
 */

// === INJECT TOKEN & PAGE INTERCEPTOR (trước IIFE) ===
try {
  const _s = document.createElement('script');
  _s.src = chrome.runtime.getURL('inject.js');
  (document.head || document.documentElement).appendChild(_s);
} catch(_e) { console.error('[SA] inject.js load error:', _e); }

(() => {
  "use strict";

  // Kiểm tra môi trường Sapo
  const HOST = location.hostname;
  if (HOST.includes("mysapo.net") && window === window.top) return;
  if (!HOST.includes("sapoapps.vn") && !HOST.includes("mysapo.net")) return;

  const SapoAuto_v1 = {
    // 1. CẤU HÌNH HỆ THỐNG
    CONFIG: {
      SKU: { 20000: "KDTV-CB", 50000: "KDTV-CT", 500000: "KDTV-CS" },
      AMOUNTS: [20000, 50000, 500000],
      LABELS: { 20000: "20", 50000: "50", 500000: "500" },
      CLS: { 20000: "btn-20k", 50000: "btn-50k", 500000: "btn-500k" },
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
        LOCATION_ID: 885876,
        DEFAULT_TENANT: "janet.mysapo.net",
        PRODUCTS: {
          20000:  { variantId: 185634645, productId: 69147741, title: "Sản phẩm - 20K" },
          50000:  { variantId: 185634646, productId: 69147741, title: "Sản phẩm - Chi Tiết" },
          500000: { variantId: 185634647, productId: 69147741, title: "Sản phẩm - 500K" }
        }
      }
    },

    // 2. BIẾN TRẠNG THÁI (STATE)
    STATE: {
      busy: false,
      toastTimer: null,
      scanTimer: null,
      activeBadges: new Map(),   // Lưu cặp Image -> Badge để đồng bộ vị trí
      activeTextGroups: new Map(), // FIX BUG FOLLOW TAB: Lưu cặp div -> sa-group để cleanup
      textKeys: new Set(), // Track theo nội dung text — tránh re-create khi Sapo re-render
      myToken: "",         // Token xác thực Sapo (bắt từ inject.js)
      pageMap: new Map(),  // Map<conversationId, {pageId, fbPageId}> — lưu per-conversation, tránh ghi đè loạn
      activePorts: new Map(), // Map<serial, {port, timer}> — giữ nhịp tim Port với Background
      contextMetaCache: new Map() // Map<convId, {hasContext, updatedAt, fetchedAt}> — cache giờ Sheet 60s
    },

    // 2b. LƯU / ĐỌC SERI TỪ STORAGE (Persistent, per-image — không chia sẻ giữa các ảnh khác nhau)
    STORAGE_KEY: "sa_serial_img_",
    storage: {
      // Tạo key riêng cho từng ảnh dựa vào src
      _key(imgSrc) {
        // Lấy 80 ký tự cuối của src làm key (đủ unique, tránh quá dài)
        const tail = (imgSrc || "").slice(-80).replace(/[^a-zA-Z0-9]/g, "_");
        return SapoAuto_v1.STORAGE_KEY + tail;
      },
      save(imgSrc, serial) {
        try {
          const key = this._key(imgSrc);
          if (typeof chrome !== "undefined" && chrome?.storage?.local) {
            chrome.storage.local.set({
              [key]: { serial: String(serial || ""), savedAt: Date.now() }
            });
          }
        } catch(e) {}
      },
      load(imgSrc, cb) {
        try {
          const key = this._key(imgSrc);
          if (typeof chrome !== "undefined" && chrome?.storage?.local) {
            chrome.storage.local.get([key], (res) => {
              const raw = res?.[key];
              if (!raw) { cb(""); return; }
              if (typeof raw === 'string') {
                cb(raw);
                return;
              }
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
        } catch(e) { cb(""); }
      },
      clear(imgSrc) {
        try {
          const key = this._key(imgSrc);
          if (typeof chrome !== "undefined" && chrome?.storage?.local) {
            chrome.storage.local.remove(key);
          }
        } catch(e) {}
      }
    },

    // 2c. MODULE XỬ LÝ AI (OCR & TEXT GENERATION via Gemini API)
    aiService: {
      apiKeys: [],
      model: "gemini-3.5-flash-lite",
      FALLBACK_MODELS: [
        "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.6-flash", "gemini-3.5-flash", 
        "gemini-3-flash", "gemini-2.5-flash-lite", "gemini-2.5-flash", "gemini-2.0-flash", 
        "gemini-2.0-flash-lite", "gemini-1.5-flash"
      ],

      // === CONVERSATION HISTORY: Lưu tóm tắt quẻ đã luận để AI nhớ ngữ cảnh ===
      // Đồng bộ qua Google Sheets (Apps Script) — hoạt động trên mọi máy, mọi trình duyệt
      conversationHistory: {
        STORAGE_PREFIX: 'sa_conv_hist_',
        MAX_SUMMARIES: 3, // Giữ tối đa 3 quẻ gần nhất
        _cache: new Map(), // In-memory cache để đọc nhanh trong phiên làm việc
        _sheetUrl: null,   // URL Google Apps Script (đọc từ settings)
        _urlLoaded: false,

        _key(convId) {
          return this.STORAGE_PREFIX + (convId || 'default');
        },

        // Đọc URL Apps Script từ settings (chạy 1 lần)
        async _ensureUrl() {
          if (this._urlLoaded) return;
          this._urlLoaded = true;
          try {
            const data = await new Promise((resolve) => {
              if (typeof chrome !== 'undefined' && chrome?.storage?.sync) {
                chrome.storage.sync.get({ syncSheetUrl: '' }, resolve);
              } else { resolve({}); }
            });
            this._sheetUrl = (data.syncSheetUrl || '').trim();
            if (this._sheetUrl) console.log('[SA] Sheet URL đã load:', this._sheetUrl.substring(0, 50) + '...');
          } catch(e) { this._sheetUrl = ''; }
        },

        // Gọi Google Sheet qua Apps Script (GET request) — Có tự động thử lại khi timeout
        async _fetchSheet(params) {
          await this._ensureUrl();
          if (!this._sheetUrl) return null;
          const url = this._sheetUrl + '?' + new URLSearchParams(params).toString();
          const maxRetries = (params && params.action === 'save') ? 1 : 2; // Lưu gửi 1 lần tránh ghi trùng, Đọc thử 2 lần
          for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
              const controller = new AbortController();
              const timeoutId = setTimeout(() => controller.abort(), 20000); // 20s timeout để Apps Script kịp xử lý
              const res = await fetch(url, { redirect: 'follow', signal: controller.signal });
              clearTimeout(timeoutId);
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              return await res.json();
            } catch(e) {
              console.log(`[SA] Lỗi kết nối Google Sheet (lần ${attempt}/${maxRetries}):`, e.message);
              if (attempt < maxRetries) {
                await new Promise(r => setTimeout(r, 1000));
              }
            }
          }
          return null;
        },

        async get(convId) {
          try {
            // ĐỌC THẲNG TỪ GOOGLE SHEET CHỈ THEO convId 100% (Tuyệt đối không dùng tên khách)
            const result = await this._fetchSheet({
              action: 'get',
              convId: convId
            });

            if (result && result.success && Array.isArray(result.data)) {
              return result.data;
            }
            return [];
          } catch(e) { return []; }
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
          } catch(e) {}
          return "";
        },

        async save(convId, summaries, customerName) {
          try {
            const finalName = customerName || this._getCustomerName();
            // GHI THẲNG LÊN GOOGLE SHEET 100%
            await this._fetchSheet({
              action: 'save',
              convId: convId,
              customerName: finalName,
              data: JSON.stringify(summaries)
            });
          } catch(e) { console.log('[SA] Lỗi lưu ngữ cảnh:', e); }
        },

        async add(convId, summary, customerName) {
          try {
            const finalName = customerName || this._getCustomerName();
            // GỬI TÓM TẮT MỚI THẲNG LÊN GOOGLE SHEET
            await this._fetchSheet({
              action: 'save',
              convId: convId,
              customerName: finalName,
              data: summary
            });
          } catch(e) { console.log('[SA] Lỗi thêm ngữ cảnh:', e); }
        },

        async clear(convId) {
          try {
            this._cache.delete(this._key(convId));

            // Xóa trên Google Sheet
            await this._fetchSheet({ action: 'delete', convId: convId });
          } catch(e) {}
        },

        async buildContext(convId) {
          const summaries = await this.get(convId);
          if (summaries.length === 0) return '';
          let ctx = '\n\n---\n[NGỮ CẢNH CÁC QUẺ ĐÃ LUẬN TRƯỚC ĐÓ CHO KHÁCH NÀY — Hãy tham khảo để luận nhất quán, không mâu thuẫn với các quẻ trước]:\n';
          summaries.forEach((s, i) => {
            const entry = typeof s === 'string' ? s : s.text;
            const time = (s && s.time) ? ` (${s.time})` : '';
            ctx += `\nQuẻ trước #${i + 1}${time}: ${entry}\n`;
          });
          return ctx;
        }
      },

      async init() {
        try {
          const data = await new Promise(r => {
            if (typeof chrome !== "undefined" && chrome?.storage?.sync) {
              chrome.storage.sync.get({ geminiApiKey: "", geminiModel: "gemini-3.7-flash", aiTemperature: "", aiTopP: "" }, r);
            } else { r({ geminiApiKey: "", geminiModel: "gemini-3.7-flash", aiTemperature: "", aiTopP: "" }); }
          });
          this.apiKey = (data.geminiApiKey || "").trim();
          this.model = data.geminiModel || "gemini-3.7-flash";
          this.temperature = (data.aiTemperature !== "" && data.aiTemperature !== undefined && data.aiTemperature !== null && !isNaN(parseFloat(data.aiTemperature))) ? parseFloat(data.aiTemperature) : null;
          this.topP = (data.aiTopP !== "" && data.aiTopP !== undefined && data.aiTopP !== null && !isNaN(parseFloat(data.aiTopP))) ? parseFloat(data.aiTopP) : null;
        } catch(e) { this.apiKey = ""; }
      },

      isReady() { return !!this.apiKey; },

      async _callModel(modelName, apiKey, payload, timeoutMs = 25000) {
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
            const errMsg = errData?.error?.message || `Error ${res.status}`;
            throw new Error(errMsg);
          }
          return await res.json();
        } finally {
          clearTimeout(timeoutId);
        }
      },

      async executeWithFallback(payload, actionName, timeoutMs = 45000) {
        if (!this.isReady()) throw new Error("Chưa cấu hình API Key");
        const modelName = this.model || "gemini-3.7-flash";
        SapoAuto_v1.utils.log(`${actionName} model: ${modelName}`);
        let actText = actionName === "OCR" ? "Quét Seri" : "Gọi AI";
        SapoAuto_v1.utils.toast(`⌛ Đang ${actText} (${modelName})...`, "info", 0);
        return await this._callModel(modelName, this.apiKey, payload, timeoutMs);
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
              { inlineData: { mimeType: mimeType, data: base64 } },
              { text: "Nhìn ảnh này, nếu có tờ tiền Việt Nam, hãy đọc số seri trên tờ tiền. Chỉ trả về ĐÚNG phần SỐ (digits) của seri, bỏ qua chữ cái prefix. Nếu không tìm thấy tờ tiền hoặc seri, trả về duy nhất chữ NONE. Không giải thích gì thêm." }
            ]
          }]
        };

        const json = await this.executeWithFallback(payload, "OCR", 15000);
        const text = (json.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();
        if (!text || text.toUpperCase() === "NONE") return null;
        const digits = text.replace(/\D/g, "");
        return digits.length >= 5 ? digits : null;
      },

      async generateText(promptText) {
        await this.init();
        if (!this.isReady()) return null;
        const payload = {
          contents: [{
            parts: [ { text: promptText } ]
          }]
        };
        const genConfig = {};
        if (this.temperature !== null && typeof this.temperature === 'number' && !isNaN(this.temperature)) genConfig.temperature = this.temperature;
        if (this.topP !== null && typeof this.topP === 'number' && !isNaN(this.topP)) genConfig.topP = this.topP;
        if (Object.keys(genConfig).length > 0) payload.generationConfig = genConfig;
        const json = await this.executeWithFallback(payload, "TextGen", 60000); // Tăng lên 60s để AI đủ thời gian nhai file kiến thức lớn
        return (json.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();
      },

      // === LUẬN QUẺ CÓ NGỮ CẢNH: Gửi kèm tóm tắt các quẻ trước để AI nhất quán ===
      async generateTextWithHistory(promptText, conversationId, customerName) {
        await this.init();
        if (!this.isReady()) return null;

        // Lấy ngữ cảnh các quẻ đã luận trước đó cho khách này (async — đồng bộ qua Google Sheet)
        const historyContext = await this.conversationHistory.buildContext(conversationId);

        // Yêu cầu AI tóm tắt cuối bài để lưu cho lần sau (nhấn mạnh KHÔNG rút ngắn bài luận)
        const summaryInstruction = '\n\n---\n[YÊU CẦU BẮT BUỘC]: Hãy viết bài luận ĐẦY ĐỦ CHI TIẾT như bình thường, KHÔNG được rút ngắn hay lược bỏ nội dung. Sau khi viết XONG toàn bộ bài luận, hãy viết THÊM 1 đoạn tóm tắt ở cuối cùng theo đúng format sau:\n[TÓM_TẮT]: (Ghi lại: câu hỏi khách hỏi gì, tên quẻ chủ và quẻ biến, kết luận chính của quẻ, lời khuyên cốt lõi, các hào động quan trọng — viết 3-5 câu ngắn gọn nhưng đủ ý để tham khảo cho lần sau)';

        const fullPrompt = promptText + historyContext + summaryInstruction;

        const payload = {
          contents: [{
            parts: [{ text: fullPrompt }]
          }]
        };
        const genConfig = {};
        if (this.temperature !== null && typeof this.temperature === 'number' && !isNaN(this.temperature)) genConfig.temperature = this.temperature;
        if (this.topP !== null && typeof this.topP === 'number' && !isNaN(this.topP)) genConfig.topP = this.topP;
        if (Object.keys(genConfig).length > 0) payload.generationConfig = genConfig;
        const json = await this.executeWithFallback(payload, "TextGen", 60000);
        let result = (json.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();

        // Tách phần tóm tắt ra khỏi kết quả để lưu ngầm
        let summary = "";
        const summaryMatch = result.match(/(?:^|\n)\s*(?:[#*`_~-]*\s*)?\[?\s*TÓM[_ ]TẮT(?:\s+QUẺ)?\s*\]?\s*[*`_~-]*\s*:?\s*([\s\S]+)$/i);
        if (summaryMatch && summaryMatch[1] && summaryMatch[1].trim().length > 10) {
          summary = summaryMatch[1].trim();
          result = result.replace(/(?:\n+[-—~*_]*)*\s*(?:\n+\s*(?:[#*`_~-]*\s*)?\[?\s*TÓM[_ ]TẮT(?:\s+QUẺ)?\s*\]?\s*[*`_~-]*\s*:?[\s\S]*)$/i, '').trim();
        } else {
          summary = result.slice(0, 300).replace(/\n+/g, ' ').trim();
        }
        if (summary) {
          await this.conversationHistory.add(conversationId, summary, customerName);
          console.log('[SA] Đã lưu tóm tắt quẻ cho conversation:', conversationId);
        }

        return result;
      }
    },

    // 3. HÀM TIỆN ÍCH (HELPERS)
    utils: {
      wait: ms => new Promise(r => setTimeout(r, ms)),
      log: (...a) => console.log("[SA v1.0]", ...a),
      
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
        clearTimeout(self.STATE.toastTimer);
        if (duration > 0) {
          self.STATE.toastTimer = setTimeout(() => t.style.display = "none", duration);
        }
      },

      setVal(el, v) {
        el.focus();
        const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value");
        if (d?.set) d.set.call(el, v); else el.value = v;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      },

      dataURLtoBlob(dataurl) {
        const arr = dataurl.split(','), mime = arr[0].match(/:(.*?);/)[1];
        const bstr = atob(arr[1]);
        let n = bstr.length, u8arr = new Uint8Array(n);
        while(n--) u8arr[n] = bstr.charCodeAt(n);
        return new Blob([u8arr], {type:mime});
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
        if (!str) {
          return { truncated: true, reason: 'Hồ sơ rỗng' };
        }
        const hasSection3 = /(?:^|\n)\s*(?:[#*_>\-\s]*)(?:(?:3|III)\s*[\.\):]\s*(?:[#*_]*\s*)?(?:GHI\s*CHÚ|LƯU\s*Ý|TRẠNG\s*THÁI|TỔNG\s*KẾT|CHỐT|MÂU\s*THUẪN)|GHI\s*CHÚ\s*QUAN\s*TRỌNG|KHÔNG\s*MÂU\s*THUẪN)/i.test(str);
        if (!hasSection3) {
          return { truncated: true, reason: 'Thiếu Mục 3 (có thể bị cắt đoạn)' };
        }
        return { truncated: false, reason: '' };
      },

      async getContextMeta(convId, force = false) {
        const self = SapoAuto_v1;
        if (!convId || convId === 'default') return { hasContext: false, updatedAt: '' };
        const cached = self.STATE.contextMetaCache.get(convId);
        if (!force && cached && (Date.now() - cached.fetchedAt < 60000)) {
          return cached;
        }
        try {
          if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
            const res = await new Promise(resolve => {
              chrome.runtime.sendMessage({ action: 'getContextMeta', convId }, (resp) => {
                if (chrome.runtime.lastError) resolve({ success: false, hasContext: false, updatedAt: '' });
                else resolve(resp || { success: false, hasContext: false, updatedAt: '' });
              });
            });
            const meta = { hasContext: !!res.hasContext, updatedAt: res.updatedAt || '', fetchedAt: Date.now() };
            if (res.success !== false) self.STATE.contextMetaCache.set(convId, meta);
            return meta;
          }
        } catch(e) {}
        return cached || { hasContext: false, updatedAt: '' };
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
              } catch(e) {}
              self.STATE.activePorts.delete(serial);
            }

            const port = chrome.runtime.connect({ name: 'sa_keepalive_' + serial });
            const timer = setInterval(() => {
              try { port.postMessage({ ping: true }); } catch(e) { clearInterval(timer); }
            }, 20000);

            port.onDisconnect.addListener(() => {
              clearInterval(timer);
              if (self.STATE?.activePorts) self.STATE.activePorts.delete(serial);
            });

            self.STATE.activePorts.set(serial, { port, timer });
          }
        } catch(e) {
          console.warn('[SA] Lỗi mở port keep-alive:', e);
        }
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
        } catch(e) {}
      }
    },

    // 4. (ĐÃ CHUYỂN SANG API — KHÔNG CẦN DOM SELECTORS)
    dom: {},

    // 5. LOGIC TẠO ĐƠN BẰNG API (CORE ORDER LOGIC — v2.0)
    core: {
      async runOrder(amount) {
        const self = SapoAuto_v1;
        if (self.STATE.busy) return;

        const productInfo = self.CONFIG.API.PRODUCTS[amount];
        if (!productInfo) return;

        // === PRE-CHECKS ===
        const currentToken = self.STATE.myToken || sessionStorage.getItem('sapo_token');
        if (!currentToken) {
          self.utils.toast("❌ Chưa bắt được Token! Hãy F5 lại trang.", "error");
          return;
        }

        const urlParams = new URLSearchParams(window.location.search);
        const conversationId = urlParams.get('conversationId') || urlParams.get('conversation_id');
        const tenant = urlParams.get('tenant') || self.CONFIG.API.DEFAULT_TENANT;

        if (!conversationId) {
          self.utils.toast("❌ Chọn 1 đoạn chat trước khi chốt đơn!", "error");
          return;
        }

        // Lấy page info từ Map (nhờ postMessage) hoặc Fallback từ sessionStorage
        const pageInfo = self.STATE.pageMap.get(conversationId);
        const currentPageId = (pageInfo && pageInfo.pageId) || sessionStorage.getItem('sapo_page_' + conversationId);
        const currentFbPageId = (pageInfo && pageInfo.fbPageId) || sessionStorage.getItem('sapo_fb_page_' + conversationId) || "";
        const currentCustomerId = (pageInfo && pageInfo.customerId) || sessionStorage.getItem('sapo_customer_' + conversationId) || "";

        if (!currentPageId) {
          self.utils.toast("❌ Chưa bắt được Page ID! Click vào 1 hội thoại rồi thử lại.", "error");
          return;
        }

        self.STATE.busy = true;
        self.utils.toast("⏳ Đang tạo đơn " + self.CONFIG.LABELS[amount] + "k...", "info");

        const sourceUrl = `https://sapo-socials.sapoapps.vn/social/all?conversationId=${conversationId}&tenant=${tenant}`;
        const headers = {
          "Content-Type": "application/json",
          "X-Bizweb-App-Fpage-Token": currentToken,
          "X-Sapo-Tenant": tenant
        };

        // --- TRÍCH XUẤT TÊN KHÁCH HÀNG ---
        let customerName = "Khách Hàng Facebook";
        const nameEl = document.querySelector('[data-for="_tip_conversation-user-name"]');
        if (nameEl && nameEl.innerText && nameEl.innerText.trim() !== "") {
            customerName = nameEl.innerText.trim();
        }

        try {
          const extractErr = (d, status) => {
            const errObj = d?.errors || d?.error?.message || d?.error || d?.message;
            return (typeof errObj === 'object' && errObj !== null) ? JSON.stringify(errObj) : (errObj || status);
          };

          // === LẤY account_id & THÔNG TIN TRANG NẾU CHƯA CÓ SẴN ===
          let accountId = currentCustomerId || "";
          let fbPageId = currentFbPageId || "";
          let pageName = "";
          let channelUserId = "";
          let sourceName = String(currentPageId) === "6961e838244df9d04bb4deb0" ? "instagram" : "facebook";
          let assigneeId = 801642;

          if (!accountId) {
            const infoRes = await fetch(
              `https://sapo-socials.sapoapps.vn/api/conversations/${encodeURIComponent(conversationId)}/messages?language=vi`,
              { method: "GET", headers }
            );
            const infoData = await infoRes.json().catch(() => ({}));
            const conv = infoData?.conversation || {};
            const user = infoData?.user || {};
            const page = infoData?.page || {};
            accountId = String(conv.account_id || user.account_id || user.id || infoData?.account_id || "").trim();
            if (!fbPageId) fbPageId = String(conv.facebook_page_id || page.facebook_page_id || "").trim();
            pageName = String(page.name || conv.page_name || "").trim();
            channelUserId = String(user.fb_user_id || user.channel_user_id || conv.channel_user_id || "").trim();
            const rawCh = String(conv.channel_type || conv.source || page.channel_type || "").toLowerCase();
            if (rawCh.includes("insta")) sourceName = "instagram";
            if (conv.assignee_id) assigneeId = conv.assignee_id;
          }

          if (!accountId) {
            throw new Error("Không lấy được account_id của khách! Hãy bấm tải lại trang hoặc chọn lại đoạn chat.");
          }

          // === BƯỚC 1: TẠO ĐƠN NHÁP (unfinished) ===
          self.utils.toast("⏳ (1/3) Tạo đơn nháp...", "info");
          const res1 = await fetch(
            "https://sapo-socials.sapoapps.vn/api/orders/unfinished?language=vi",
            {
              method: "POST",
              headers,
              body: JSON.stringify({
                account_id: accountId,
                page_id: currentPageId,
                conversation_id: conversationId
              })
            }
          );

          const data1 = await res1.json().catch(() => ({}));
          if (!res1.ok) {
            throw new Error("Lỗi bước 1: " + extractErr(data1, res1.status));
          }

          const unfinishedId = data1?.customer_unfinished_order?.id || data1?.id;
          if (!unfinishedId) throw new Error("Không lấy được mã đơn nháp (unfinished id)!");

          await self.utils.wait(200);

          // === BƯỚC 2: TÍNH TOÁN SẢN PHẨM & GIÁ (calculations) ===
          self.utils.toast("⏳ (2/3) Thêm sản phẩm & tính giá...", "info");
          const tagParts = ["ChatOmniAI"];
          if (channelUserId) tagParts.push("channel_user_id_" + channelUserId);
          if (pageName) tagParts.push("page_" + pageName);
          if (fbPageId) tagParts.push("page_id_" + fbPageId);

          const nowSec = Math.floor(Date.now() / 1000);
          const draftOrder = {
            note: "",
            currency: "VND",
            status: "open",
            tags: tagParts.join(","),
            grams: 1,
            location_id: self.CONFIG.API.LOCATION_ID,
            assignee_id: assigneeId,
            source_name: sourceName,
            source_identifier: conversationId,
            created_on: nowSec,
            modified_on: nowSec,
            use_customer_default_address: false,
            tax_exempt: false,
            taxes_included: false,
            total_discounts: 0,
            total_shipping_price: 0,
            total_line_items_price: amount,
            line_items_subtotal_price: amount,
            total_tax: 0,
            subtotal_price: amount,
            total_price: amount,
            applied_discounts: [],
            shipping_lines: [],
            line_items: [{
              variant_id: productInfo.variantId,
              product_id: productInfo.productId || 69147741,
              quantity: 1,
              price_override: amount,
              note: "",
              taxable: true,
              requires_shipping: true,
              grams: 1,
              custom: false
            }],
            note_attributes: [],
            tax_lines: [],
            automatic_discounts_override: true,
            discount_codes: [],
            discount_applications: [],
            discount_violations: [],
            billing_address_matches_shipping_address: true,
            invoices: [],
            custom_order_code: null,
            processed_on: null
          };
          if (fbPageId) {
            draftOrder.channel_definition = {
              id: 0,
              branch_name: pageName || "Facebook",
              branch_external_id: fbPageId,
              client_id: "7f74a7472d924136ab5141620a8cfb4a"
            };
          }

          const res2 = await fetch(
            `https://sapo-socials.sapoapps.vn/api/orders/unfinished/${encodeURIComponent(unfinishedId)}/calculations?language=vi`,
            {
              method: "POST",
              headers,
              body: JSON.stringify({
                page_id: currentPageId,
                conversation_id: conversationId,
                calculate_draft_order: draftOrder
              })
            }
          );

          const data2 = await res2.json().catch(() => ({}));
          if (!res2.ok) {
            throw new Error("Lỗi bước 2: " + extractErr(data2, res2.status));
          }

          await self.utils.wait(200);

          // === BƯỚC 3: CHỐT ĐƠN + THANH TOÁN + GIAO HÀNG (orders) ===
          self.utils.toast("⏳ (3/3) Chốt đơn + Thanh toán + Giao hàng...", "info");
          const res3 = await fetch(
            `https://sapo-socials.sapoapps.vn/api/orders/unfinished/${encodeURIComponent(unfinishedId)}/orders?language=vi`,
            {
              method: "POST",
              headers,
              body: JSON.stringify({
                page_id: currentPageId,
                conversation_id: conversationId,
                terminal_options: {
                  confirm: true,
                  payment: {
                    payment_method_id: 6708489,
                    amount: amount,
                    gateway: "Tiền mặt",
                    reference: "",
                    payment_pending: false
                  },
                  fulfillment: {
                    delivery_method: "pick_up",
                    delivery_status: "delivered"
                  },
                  inventory_behavior: "decrement_obeying_policy_in_specify_location",
                  allow_out_of_stock: false
                }
              })
            }
          );

          const data3 = await res3.json().catch(() => ({}));
          if (!res3.ok) {
            throw new Error("Lỗi bước 3: " + extractErr(data3, res3.status));
          }

          const orderId = data3?.order?.id || data3?.order_id;
          if (orderId) {
            self.utils.toast("✅ Đã chốt đơn " + self.CONFIG.LABELS[amount] + "k + Thanh toán + Giao hàng!", "success");
          } else {
            self.utils.toast("✅ Đã chốt đơn " + self.CONFIG.LABELS[amount] + "k + Thanh toán!", "success");
          }
        } catch (e) {
          self.utils.toast("❌ " + e.message, "error");
          console.error("[SA] Order API error:", e);
        } finally {
          self.STATE.busy = false;
        }
      }
    },

    // 6. HỆ THỐNG HIỂN THỊ (UI SYSTEM)
    ui: {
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
                // Bấm OK copy xong là XÓA NGAY LẬP TỨC KHỎI KHO EXTENSION
                chrome.storage.local.remove([imgKey]);
              } catch (err) { 
                SapoAuto_v1.utils.toast("❌ Lỗi copy: " + err.message, "error");
              }
            };
          });
        }
      },

      applySavedState(btn, serial, originalText, originalOnClick, btnType = 'luan') {
        const specificKey = `sa_res_${btnType}_${serial}`;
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
              btn.classList.remove("sa-ctx-locked");
              btn.style.opacity = "1";
              if (saved.type === 'business') {
                 btn.style.background = "linear-gradient(135deg, #0084ff, #00c6ff)";
                 btn.style.boxShadow = "0 0 15px rgba(0, 132, 255, 0.6)";
              } else if (saved.type === 'claude') {
                 btn.style.background = "linear-gradient(135deg, #22c55e, #16a34a)";
                 btn.style.boxShadow = "0 0 15px rgba(34, 197, 94, 0.6)";
              } else {
                 btn.style.background = "linear-gradient(135deg, #f59e0b, #d97706)";
                 btn.style.boxShadow = "0 0 15px rgba(245, 158, 11, 0.6)";
              }
              btn.style.color = "white";
              btn.onclick = async (e) => {
                 e.stopPropagation(); e.preventDefault();
                 try {
                   await navigator.clipboard.writeText(saved.content);
                   if (saved.type === 'business') {
                     SapoAuto_v1.utils.toast(`📋 Đã copy bài viết lại (${saved.model || 'Gemini'}) & mở Facebook Business...`, "success");
                     // Thử click nút FB Messenger trực tiếp trong frame nếu có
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
                           } catch(e) {}
                         }
                         if (!reactClicked) {
                           fbBtn.click();
                         }
                         clickedDirectly = true;
                       }
                     } catch(fbe) {}
                     if (!clickedDirectly && typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
                       chrome.runtime.sendMessage({ 
                         action: 'openBusinessChat',
                         conversationId: SapoAuto_v1.utils.getActiveConversationId()
                       });
                     }
                   } else {
                     const popupAction = (saved.type === 'claude') ? 'openClaudeDirectPopup' : 'openGeminiPopup';
                     const toastMsg = (saved.type === 'claude')
                       ? `📋 Đã copy bài luận (${saved.model || ''}) và mở Claude...`
                       : `📋 Đã copy quẻ thô và mở Gemini...`;
                     SapoAuto_v1.utils.toast(toastMsg, "success");
                     if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
                       chrome.runtime.sendMessage({ 
                         action: popupAction,
                         conversationId: SapoAuto_v1.utils.getActiveConversationId()
                       });
                     }
                   }
                   const sameSel = (btnType === 'chu')
                     ? `.btn-c-only[data-serial="${serial}"], .btn-txt-only[data-serial="${serial}"]`
                     : `.btn-c[data-serial="${serial}"], .btn-txt[data-serial="${serial}"]`;
                   const restoreLabel = originalText || (btnType === 'chu' ? "Khác" : "Gemini");
                   const sameBtns = document.querySelectorAll(sameSel);
                   const targets = sameBtns.length > 0 ? Array.from(sameBtns) : [btn];
                   targets.forEach(b => {
                     b.textContent = restoreLabel;
                     b.style.background = "";
                     b.style.color = "";
                     b.style.boxShadow = "";
                     b.disabled = false;
                     if (b._origOnClick) {
                       b.onclick = b._origOnClick;
                     } else if (typeof originalOnClick === 'function') {
                       b.onclick = originalOnClick;
                     }
                   });
                   // Bấm Copy xong là XÓA NGAY LẬP TỨC KHỎI KHO EXTENSION
                   chrome.storage.local.remove([specificKey]);
                   // Đồng bộ lại trạng thái nếu nút còn lại đang chạy ngầm + trạng thái mở khóa ngữ cảnh
                   targets.forEach(b => {
                     SapoAuto_v1.ui.applyRunningState(b, serial, btnType);
                   });
                   SapoAuto_v1.ui.syncContextUi(serial, SapoAuto_v1.utils.getActiveConversationId());
                 } catch (err) {
                   SapoAuto_v1.utils.toast("❌ Lỗi copy: " + err.message, "error");
                 }
              };
            } catch(e) {}
          });
        }
      },

      applyRunningState(btn, serial, btnType = 'luan') {
        try {
          if (typeof chrome !== "undefined" && chrome?.storage?.local) {
            chrome.storage.local.get(["sa_running_" + serial], (res) => {
              const run = res?.[("sa_running_" + serial)];
              if (run && run.startTime && (Date.now() - run.startTime < 370000)) {
                if (SapoAuto_v1.STATE?.activePorts && !SapoAuto_v1.STATE.activePorts.has(serial)) {
                  SapoAuto_v1.utils.startKeepAlivePort(serial);
                }
                if (run.triggerSource === btnType) {
                  btn.textContent = "⌛...";
                  btn.disabled = true;
                  btn.style.opacity = "1";
                } else {
                  // Khóa tương hỗ nút còn lại trên cùng quẻ (kể cả khi đang là nút Copy)
                  btn.disabled = true;
                  btn.style.opacity = "0.5";
                  btn.title = "Quẻ đang được luận ở nút còn lại, tạm khóa...";
                }
              } else {
                if (run) chrome.storage.local.remove("sa_running_" + serial);
                if (btn.textContent !== "⌛...") {
                  btn.disabled = false;
                  btn.style.opacity = "1";
                  if (!btn.classList.contains("sa-ctx-locked")) {
                    btn.removeAttribute("title");
                  }
                }
              }
            });
          }
        } catch(e) {}
      },

      createContextButton(serial, convId, btnClass, stopAllFn) {
        const self = SapoAuto_v1;
        const btn = document.createElement("button");
        btn.className = `${btnClass} btn-ctx`;
        btn.dataset.serial = serial;
        btn.dataset.convId = convId;
        btn.textContent = "📋 Hồ sơ";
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
        btn.className = `${btnClass} btn-reset-hist`;
        btn.dataset.serial = serial;
        btn.dataset.convId = convId;
        btn.textContent = "🔄";
        btn.title = "Xóa ngữ cảnh cũ (hoặc bỏ qua lấy HS) & mở khóa Gemini/Khác";
        btn.style.cssText = "min-width:22px;max-width:22px;padding:2px;font-size:11px;opacity:0.6;";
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
          const aiBtns = document.querySelectorAll(
            `.btn-c[data-serial="${serial}"], .btn-txt[data-serial="${serial}"], .btn-c-only[data-serial="${serial}"], .btn-txt-only[data-serial="${serial}"]`
          );

          resetBtns.forEach(b => {
            b.disabled = true;
            b.textContent = "⏳";
            b.style.opacity = "1";
          });
          ctxBtns.forEach(b => {
            b.disabled = true;
            b.style.opacity = "0.5";
          });
          aiBtns.forEach(b => {
            if (b.textContent !== "Copy") {
              b.classList.add("sa-ctx-locked");
              if (b.textContent !== "⌛...") {
                b.title = "🔒 Đang xóa ngữ cảnh trên Sheet, vui lòng đợi...";
              }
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
            self.utils.toast("🔄 Đã xóa ngữ cảnh trên Sheet & mở khóa Gemini/Khác để luận mới!", "success");
          } finally {
            resetBtns.forEach(b => {
              b.disabled = false;
              b.textContent = "🔄";
              b.style.opacity = "0.6";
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
        const aiBtns = Array.from(document.querySelectorAll(
          `.btn-c[data-serial="${serial}"], .btn-txt[data-serial="${serial}"], .btn-c-only[data-serial="${serial}"], .btn-txt-only[data-serial="${serial}"]`
        ));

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
            if (isRunning) {
              if (b.textContent !== "⏳") {
                b.disabled = true;
                b.style.opacity = "0.3";
              }
            } else if (b.textContent !== "⏳") {
              b.disabled = false;
              b.style.opacity = "0.6";
            }
          });

          // 1. Cập nhật khóa/mở khóa cho 2 nút Gemini & Khác (nếu đang là nút Copy kết quả cũ thì không khóa)
          aiBtns.forEach(b => {
            if (!isUnlocked && b.textContent !== "Copy") {
              b.classList.add("sa-ctx-locked");
              b.title = "🔒 Bấm nút 📋 lấy Hồ sơ ngữ cảnh trước khi luận!";
            } else {
              b.classList.remove("sa-ctx-locked");
              if (b.title && b.title.startsWith("🔒")) {
                b.removeAttribute("title");
              }
            }
          });

          // 2. Cập nhật giao diện & onclick cho nút 📋
          ctxBtns.forEach(ctxBtn => {
            ctxBtn.classList.remove("sa-ctx-ready", "sa-ctx-warn", "sa-ctx-new", "sa-ctx-running");
            ctxBtn.style.background = "";
            ctxBtn.style.color = "";
            ctxBtn.style.boxShadow = "";

            if (isRunning) {
              ctxBtn.textContent = "⏳ HS...";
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
              ctxBtn.textContent = (isFallback ? "⚠️ Copy HS cũ" : (isTruncated ? "⚠️ Copy HS" : "📋 Copy HS")) + metaStr;
              ctxBtn.classList.add((isFallback || isTruncated) ? "sa-ctx-warn" : "sa-ctx-ready");
              ctxBtn.title = isFallback
                ? `Tạo mới lỗi (${ctxData.error || 'API'}) -> Bấm copy bản cũ trên Sheet (${wordCount} từ${ctxData.time ? ` • ${ctxData.time}` : ''})`
                : (isTruncated
                  ? `⚠️ Hồ sơ có thể bị cắt đoạn (${truncReason}) — ${wordCount} từ${ctxData.time ? ` • ${ctxData.time}` : ''}. Bấm để Copy kiểm tra hoặc bấm 🔄/📋 lấy lại.`
                  : `${wordCount} từ — Cập nhật: ${ctxData.time || shortT || 'mới nhất'} — Bấm để Copy Hồ sơ ngữ cảnh (dán vào Gemini web). Gemini/Khác đã mở khóa!`);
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
              ctxBtn.textContent = "✅ Khách mới";
              ctxBtn.classList.add("sa-ctx-new");
              ctxBtn.title = "Đoạn chat chưa có tin nhắn chữ. Bấm lại để quét lại nếu cần.";
              ctxBtn.onclick = (e) => {
                e.stopPropagation(); e.preventDefault();
                self.textScan.runContextBuild(serial, activeConvId);
              };
              return;
            }

            if (hasValidCtx && ctxData.type === 'error_no_old') {
              ctxBtn.textContent = "⚠️ Lỗi HS";
              ctxBtn.classList.add("sa-ctx-warn");
              ctxBtn.title = `Lỗi lấy HS (${ctxData.error || 'mạng'}). Bấm để thử lại.`;
              ctxBtn.onclick = (e) => {
                e.stopPropagation(); e.preventDefault();
                self.textScan.runContextBuild(serial, activeConvId);
              };
              return;
            }

            // Trạng thái tĩnh mặc định: không tự gọi Google Sheet khi mở đoạn chat
            ctxBtn.textContent = "📋 Hồ sơ";
            ctxBtn.title = "Bấm để quét tin nhắn & tổng hợp Hồ sơ ngữ cảnh";
            ctxBtn.onclick = (e) => {
              e.stopPropagation(); e.preventDefault();
              self.textScan.runContextBuild(serial, activeConvId);
            };
          });
        });
      },

      isTarget(img) {
        const self = SapoAuto_v1;
        if (!img || img.tagName !== "IMG" || img.getAttribute("data-sapo-v1")) return false;
        if (!img.complete || img.naturalWidth === 0) return false;

        const rect = img.getBoundingClientRect();
        const style = getComputedStyle(img);

        // Ngưỡng 75x75 theo yêu cầu
        if (rect.width < 75 || rect.height < 75 || style.display === "none" || style.visibility === "hidden" || style.borderRadius === "50%") return false;

        const src = (img.src || "").toLowerCase();
        const isSkip = self.CONFIG.SKIP_W.find(s => src.includes(s) || (img.className || "").toLowerCase().includes(s));
        if (isSkip) return false;

        // Chỉ ưu tiên phía Khách hàng
        let el = img;
        let side = null;
        for (let i = 0; i < 10 && el && el !== document.body; i++) {
          const c = (el.className || "").toLowerCase();
          if (c.includes("right") || c.includes("sent") || c.includes("msg-out") || c.includes("outgoing") || c.includes("me")) {
            side = "shop"; break;
          }
          if (c.includes("left") || c.includes("received") || c.includes("msg-in") || c.includes("incoming") || c.includes("customer")) {
            side = "customer"; break;
          }
          el = el.parentElement;
        }
        return side === "customer";
      },

      // Đồng bộ vị trí Badge dựa trên ảnh thực tế (Body Injection)
      sync(img, badge) {
        if (!img || !badge) return;
        if (badge._pinned) return; // Đã kéo thủ công → không auto-sync
        const rect = img.getBoundingClientRect();
        // Nếu ảnh bị ẩn đi thì ẩn Badge
        if (rect.width === 0 || rect.top < 0 || rect.top > window.innerHeight) {
          badge.style.opacity = "0";
          badge.style.pointerEvents = "none";
          return;
        }
        badge.style.opacity = "1";
        badge.style.pointerEvents = "auto";
        badge.style.position = "absolute";
        badge.style.top = (window.scrollY + rect.top) + "px";
        const width = badge.offsetWidth || 298;
        const rawLeft = window.scrollX + rect.left + rect.width + 8;
        const maxLeft = Math.max(8, window.scrollX + window.innerWidth - width - 12);
        badge.style.left = Math.min(rawLeft, maxLeft) + "px";
      },

      inject(img) {
        const self = SapoAuto_v1;
        
        // Tránh tiêm đống lần (Dùng MAP kiểm soát)
        if (self.STATE.activeBadges.has(img)) return;

        img.setAttribute("data-sapo-v1", "active");

        const badge = document.createElement("div");
        badge.className = "sapo-order-badge-vertical";
        badge.title = "Kéo để di chuyển";
        
        // stopAll cho các nút con
        const stopAll = (e) => { e.stopPropagation(); if(e.stopImmediatePropagation) e.stopImmediatePropagation(); };

        self.CONFIG.AMOUNTS.forEach(a => {
          const btn = document.createElement("button");
          btn.className = "ocr-btn " + self.CONFIG.CLS[a];
          btn.textContent = self.CONFIG.LABELS[a];
          btn.title = "Chốt " + self.CONFIG.LABELS[a] + "k";
          btn.onclick = (e) => {
            stopAll(e);
            self.core.runOrder(a);
          };
          btn.onmousedown = stopAll;
          btn.onmouseup = stopAll;
          badge.appendChild(btn);
        });

        // NEW: Manual Serial Entry UI + OCR Scan Button
        const inputWrapper = document.createElement("div");
        inputWrapper.className = "sa-serial-input-wrapper";
        
        const inputRow = document.createElement("div");
        inputRow.style.cssText = "display:flex;gap:3px;align-items:center;";

        const input = document.createElement("input");
        input.className = "sa-serial-input";
        input.placeholder = "Seri...";
        input.title = "Nhập seri và Enter";
        input.onclick = stopAll;
        input.onmousedown = stopAll;
        input.onmouseup = stopAll;

        // NÚT QUÉT SERI (OCR) — chỉ hiện khi có API key
        const scanBtn = document.createElement("button");
        scanBtn.className = "sa-scan-btn";
        scanBtn.textContent = "🔍";
        scanBtn.title = "Quét seri tự động (Gemini AI)";
        scanBtn.style.display = self.aiService.isReady() ? "inline-flex" : "none";
        scanBtn.onclick = async (e) => {
          stopAll(e);
          if (scanBtn.classList.contains("scanning")) return;
          scanBtn.classList.add("scanning");
          scanBtn.textContent = "";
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
            console.error("[SA] OCR Error:", err);
          } finally {
            scanBtn.classList.remove("scanning");
            scanBtn.textContent = "🔍";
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

          // Lưu seri vào storage theo đúng ảnh này (chỉ lưu mới, không reset giờ hết hạn khi restore)
          if (!isRestore) {
            self.storage.save(img.src, val);
          }

          // Hàng 1: Seri (trái) + Hủy (phải)
          const headerRow = document.createElement("div");
          headerRow.className = "sa-card-header";

          const label = document.createElement("span");
          label.className = "sa-serial-val" + (isAuto ? " auto-detected" : "");
          label.textContent = val;
          label.onclick = (e) => {
            stopAll(e);
            navigator.clipboard.writeText(val);
            self.utils.toast("📋 Đã copy seri: " + val, "success");
          };
          headerRow.appendChild(label);

          const btnX = document.createElement("button");
          btnX.className = "sa-mini-btn btn-x";
          btnX.textContent = "✕ Hủy";
          btnX.onclick = (e) => { stopAll(e); self.storage.clear(img.src); showInput(); };
          btnX.onmousedown = stopAll; btnX.onmouseup = stopAll;
          headerRow.appendChild(btnX);
          actionGroup.appendChild(headerRow);

          // Hàng 2: Datetime picker trong action group
          const pad = n => String(n).padStart(2, "0");
          const now = new Date();
          const localNow = `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
          const dtWrap = document.createElement("span");
          dtWrap.className = "sa-dt-wrap";
          const dtIcon = document.createElement("span");
          dtIcon.className = "sa-dt-icon";
          dtIcon.textContent = "🕐";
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

          // Hàng 3: Ô nhập câu hỏi
          const questionInput = document.createElement("input");
          questionInput.type = "text";
          questionInput.className = "sa-question-input";
          questionInput.placeholder = "Nhập câu hỏi...";
          const qKey = "sa_question_serial_" + val;
          if (typeof chrome !== "undefined" && chrome?.storage?.local) {
            chrome.storage.local.get([qKey], (res) => {
              const qRaw = res?.[qKey];
              const qText = (typeof qRaw === 'string') ? qRaw : (qRaw?.text || '');
              if (qText && !questionInput.value) {
                questionInput.value = qText;
              }
            });
          }
          questionInput.oninput = (e) => {
            const textVal = e.target.value;
            if (typeof chrome !== "undefined" && chrome?.storage?.local) {
              chrome.storage.local.set({ [qKey]: { text: textVal, savedAt: Date.now() } });
            }
          };
          questionInput.onclick = stopAll;
          questionInput.onmousedown = stopAll;
          questionInput.onmouseup = stopAll;
          questionInput.onkeydown = stopAll;
          actionGroup.appendChild(questionInput);

          const activeConvId = self.utils.getActiveConversationId();

          // Hàng 4a: Nút công cụ (Ảnh + Hồ sơ + 🔄)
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

          // Hàng 4b: 2 nút Luận chính (50/50)
          const aiRow = document.createElement("div");
          aiRow.className = "sa-card-ai";

          const btnC = document.createElement("button");
          btnC.className = "sa-mini-btn btn-c";
          btnC.dataset.serial = val;
          btnC.textContent = "Gemini";
          btnC.onclick = (e) => { stopAll(e); self.textScan.runPopup(val, btnC, getPickerDate(), questionInput.value.trim(), questionInput, 'luan', getPickerTz()); };
          btnC.onmousedown = stopAll; btnC.onmouseup = stopAll;
          self.ui.applySavedState(btnC, val, "Gemini", btnC.onclick, 'luan');
          self.ui.applyRunningState(btnC, val, 'luan');
          aiRow.appendChild(btnC);

          const btnTxtOnly = document.createElement("button");
          btnTxtOnly.className = "sa-mini-btn btn-c-only";
          btnTxtOnly.dataset.serial = val;
          btnTxtOnly.textContent = "Khác";
          btnTxtOnly.onclick = (e) => { stopAll(e); self.textScan.runPopup(val, btnTxtOnly, getPickerDate(), questionInput.value.trim(), questionInput, 'chu', getPickerTz()); };
          btnTxtOnly.onmousedown = stopAll; btnTxtOnly.onmouseup = stopAll;
          self.ui.applySavedState(btnTxtOnly, val, "Khác", btnTxtOnly.onclick, 'chu');
          self.ui.applyRunningState(btnTxtOnly, val, 'chu');
          aiRow.appendChild(btnTxtOnly);
          actionGroup.appendChild(aiRow);

          self.ui.syncContextUi(val, activeConvId);
          requestAnimationFrame(() => self.ui.sync(img, badge));
        };

        input.onkeydown = (e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            const val = input.value.trim().replace(/\D/g, "");
            if (val.length > 0) {
              showActions(val, false);
            } else {
              self.utils.toast("Vui lòng nhập số seri", "info");
            }
          }
        };

        inputRow.appendChild(input);
        inputRow.appendChild(scanBtn);
        inputWrapper.appendChild(inputRow);
        inputWrapper.appendChild(actionGroup);
        badge.appendChild(inputWrapper);

        // TIÊM VÀO BODY - CƠ CHẾ CÁCH LY THẦN THÁNH
        document.body.appendChild(badge);
        self.STATE.activeBadges.set(img, badge);
        self.ui.sync(img, badge);

        // AUTO-RESTORE: Chỉ restore seri của đúng ảnh này (theo img.src riêng)
        self.storage.load(img.src, (saved) => {
          if (saved && saved.length > 0) {
            showActions(saved, false, true);
          }
        });
      },

      injectLegacyGroup(container, serial) {
        const self = SapoAuto_v1;
        const numOnly = serial.replace(/\D/g, "");
        
        // Thẻ 3 tầng gọn gàng (chống tràn màn hình)
        const card = document.createElement("div");
        card.className = "sa-text-card";

        // Tầng 1: Seri & Thời gian
        const topRow = document.createElement("div");
        topRow.className = "sa-text-top";

        // Datetime picker — giá trị mặc định = hiện tại
        const pad = n => String(n).padStart(2, "0");
        const now = new Date();
        const localNow = `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
        const getPickerDate = () => dtInput.value ? new Date(dtInput.value) : null;

        const label = document.createElement("span");
        label.className = "sa-text-label";
        label.textContent = "📋 " + numOnly;
        label.onclick = (e) => {
          navigator.clipboard.writeText(numOnly);
          self.utils.toast("📋 Đã copy seri", "success");
        };
        topRow.appendChild(label);

        // Datetime wrapper
        const dtWrap = document.createElement("span");
        dtWrap.className = "sa-dt-wrap";
        const dtIcon = document.createElement("span");
        dtIcon.className = "sa-dt-icon";
        dtIcon.textContent = "🕐";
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

        // Tầng 2: Ô nhập câu hỏi
        const questionInput = document.createElement("input");
        questionInput.type = "text";
        questionInput.className = "sa-question-input";
        questionInput.placeholder = "Nhập câu hỏi...";
        const qKey = "sa_question_serial_" + numOnly;
        if (typeof chrome !== "undefined" && chrome?.storage?.local) {
          chrome.storage.local.get([qKey], (res) => {
            const qRaw = res?.[qKey];
            const qText = (typeof qRaw === 'string') ? qRaw : (qRaw?.text || '');
            if (qText && !questionInput.value) {
              questionInput.value = qText;
            }
          });
        }
        questionInput.oninput = (e) => {
          const textVal = e.target.value;
          if (typeof chrome !== "undefined" && chrome?.storage?.local) {
            chrome.storage.local.set({ [qKey]: { text: textVal, savedAt: Date.now() } });
          }
        };
        questionInput.onclick = (e) => e.stopPropagation();
        questionInput.onmousedown = (e) => e.stopPropagation();
        questionInput.onkeydown = (e) => e.stopPropagation();
        card.appendChild(questionInput);

        // Tầng 3: Hàng nút bấm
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

        const btnTxt = document.createElement("button");
        btnTxt.className = "sa-text-btn btn-txt";
        btnTxt.dataset.serial = numOnly;
        btnTxt.textContent = "Gemini";
        btnTxt.onclick = () => self.textScan.runPopup(numOnly, btnTxt, getPickerDate(), questionInput.value.trim(), questionInput, 'luan', getPickerTz());
        self.ui.applySavedState(btnTxt, numOnly, "Gemini", btnTxt.onclick, 'luan');
        self.ui.applyRunningState(btnTxt, numOnly, 'luan');
        badge.appendChild(btnTxt);

        const btnResetHist = self.ui.createResetHistButton(numOnly, activeConvId, "sa-text-btn");
        badge.appendChild(btnResetHist);

        const btnTxtOnly = document.createElement("button");
        btnTxtOnly.className = "sa-text-btn btn-txt-only";
        btnTxtOnly.dataset.serial = numOnly;
        btnTxtOnly.textContent = "Khác";
        btnTxtOnly.onclick = () => self.textScan.runPopup(numOnly, btnTxtOnly, getPickerDate(), questionInput.value.trim(), questionInput, 'chu', getPickerTz());
        btnTxtOnly.onmousedown = (e) => e.stopPropagation();
        btnTxtOnly.onmouseup = (e) => e.stopPropagation();
        self.ui.applySavedState(btnTxtOnly, numOnly, "Khác", btnTxtOnly.onclick, 'chu');
        self.ui.applyRunningState(btnTxtOnly, numOnly, 'chu');
        badge.appendChild(btnTxtOnly);

        card.appendChild(badge);
        container.appendChild(card);
        self.ui.syncContextUi(numOnly, activeConvId);
      }
    },

    // 7. TEXT SCANNING MODULE (MỚI)
    textScan: {
      isBubble(el) {
        if (!el) return false;
        for (let i = 0, cur = el; i < 15 && cur && cur !== document.body; i++, cur = cur.parentElement) {
          const cls = " " + (cur.className || "").toLowerCase() + " ";
          // Class chính xác từ Sapo DOM: dialogue-line-content me
          if (cls.includes(" me ")) return true;
          // Các pattern khác phòng trường hợp Sapo update UI
          if (/\s(sent|outgoing|msg-out|message-out|from-me|is-me|bubble-out|staff|agent|owner)\s/.test(cls)) return true;
          const st = (cur.getAttribute("style") || "").toLowerCase();
          if (st.includes("float: right") || st.includes("float:right")) return true;
          const dir = (cur.getAttribute("data-direction") || cur.getAttribute("data-side") || "").toLowerCase();
          if (dir === "out" || dir === "right") return true;
        }
        return false;
      },

      scan() {
        const self = SapoAuto_v1;
        document.querySelectorAll(".content-text:not([data-sa-v19]), .msg-content:not([data-sa-v19]), .message-text:not([data-sa-v19]), .dialogue-text-content:not([data-sa-v19])").forEach(div => {
          // CHỐNG LẶP cho các trường hợp element con/cha bị lồng nhau (kiểm tra dataset O(1) trước)
          if (div.dataset.saV19 || div.closest("[data-sa-v19]") || div.querySelector(".sa-group")) return;

          if (!/\d{6}/.test(div.textContent || "")) return;

          const txt = (div.innerText || "").trim();
          const matches = txt.match(/[a-zA-Z0-9]{0,5}\s?\d{6,12}/gi);
          if (!matches) return;

          // Lọc mã duy nhất và sạch sẽ
          const unique = [...new Set(matches)].map(m => m.replace(/\D/g, "")).filter(m => m.length >= 6);
          if (!unique.length) return;

          // Kiểm tra xem có phải tin nhắn của mình (bên phải) không
          if (self.textScan.isBubble(div)) { 
            div.dataset.saV19 = "1"; // Đánh dấu là đã xử lý 
            return; 
          }

          // CHỐNG RE-CREATE khi Sapo re-render: dùng nội dung text làm key
          const textKey = unique.join("|");
          if (self.STATE.textKeys.has(textKey)) {
            div.dataset.saV19 = "1"; // Đánh dấu div mới, badge cũ vẫn dùng
            return;
          }
          self.STATE.textKeys.add(textKey);

          // Tạo UI theo chuẩn snippet cũ
          const w = document.createElement("div"); 
          w.className = "sa-group";
          w.style.cssText = "position:absolute;z-index:9999;display:flex;flex-direction:column;gap:4px;";
          document.body.appendChild(w);

          // Lưu tham chiếu div cha để sync vị trí và cleanup
          w._sourceDiv = div;

          unique.forEach(s => {
            // Chèn các nút tính năng vào group
            self.ui.injectLegacyGroup(w, s);
          });

          div.dataset.saV19 = "1";

          // FIX BUG FOLLOW TAB: Đăng ký vào map để cleanup khi div cha biến mất
          w._textKey = textKey;
          SapoAuto_v1.STATE.activeTextGroups.set(div, w);
        });
      },

      _cachedKinhDichMd: null,

      buildUrl(serial, date, mode, tz = "+07:00") {
        const base = SapoAuto_v1.CONFIG.luchaoUrl || "https://dshc-luc-hao.vercel.app/";
        const u = new URL(base);
        u.searchParams.set("sa_serial", serial);
        u.searchParams.set("sa_mode", mode || "text");
        if (tz) {
          u.searchParams.set("tz", tz);
        }
        if (date) {
          const p = n => String(n).padStart(2, "0");
          u.searchParams.set("sa_date",   `${date.getFullYear()}-${p(date.getMonth()+1)}-${p(date.getDate())}`);
          u.searchParams.set("sa_hour",   String(date.getHours()));
          u.searchParams.set("sa_minute", String(date.getMinutes()));
        }
        return u.toString();
      },

      async runImage(serial, btn, date, tz = "+07:00") {
        const self = SapoAuto_v1;
        self.utils.toast("⌛ Đang mở cửa sổ lập quẻ...", "info");
        if (btn) {
          btn.textContent = "⌛...";
          btn.disabled = true;
        }

        const url = self.textScan.buildUrl(serial, date, "image", tz);
        
        // v1.1: Tạo Popup Tàng hình (Silent Mode)
        const overlay = document.createElement("div");
        overlay.className = "sa-popup-overlay sa-silent"; // Thêm class sa-silent (Định vị 1x1px ngoài vùng nhìn)
        const box = document.createElement("div");
        box.className = "sa-popup-box";
        const close = document.createElement("button");
        close.textContent = "×"; close.className = "sa-popup-close";
        close.onclick = () => {
          overlay.remove();
          let curBtn = document.querySelector(`.btn-a[data-serial="${serial}"], .btn-img[data-serial="${serial}"]`) || btn;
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
        let lastStatus = "Đang khởi tạo...";

        const handleMsg = async (e) => {
          if (e.data?.type === "SA_STATUS") {
             lastStatus = e.data.payload;
             self.utils.toast("⌛ " + lastStatus, "info");
             return;
          }
          if (e.data?.type === "SA_RESULT_READY") {
            finished = true;
            window.removeEventListener("message", handleMsg);

            // Xóa overlay ngay — không cần giữ iframe tàng hình nữa
            overlay.remove();
            
            let currentBtn = document.querySelector(`.btn-a[data-serial="${serial}"], .btn-img[data-serial="${serial}"]`);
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

            // Gán onclick trực tiếp — override stopAll cũ, đảm bảo bấm được ngay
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
                // Bấm OK copy xong là XÓA NGAY LẬP TỨC KHỎI KHO EXTENSION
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
            let currentBtn = document.querySelector(`.btn-a[data-serial="${serial}"], .btn-img[data-serial="${serial}"]`);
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
            chrome.storage.local.set({
              [runKey]: { startTime: Date.now(), convId, serial }
            }, resolve);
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
            serial,
            convId,
            customerName: capturedCustomerName,
            sapoToken,
            tenant
          });
        }
      },

      async runPopup(serial, btn, date, question = "", inputEl = null, triggerSource = 'luan', tz = "+07:00") {
        const self = SapoAuto_v1;
        const originalText = (triggerSource === 'chu') ? "Khác" : "Gemini";
        const convId = self.utils.getActiveConversationId();

        // 0. Kiểm tra đã chạy nút 📋 Ngữ cảnh cho seri này trên máy này chưa
        if (typeof chrome !== "undefined" && chrome?.storage?.local) {
          const unlockKey = `sa_unlock_${convId}_${serial}`;
          const lockCheck = await new Promise(resolve => {
            chrome.storage.local.get([unlockKey], res => resolve(res?.[unlockKey]));
          });
          if (!lockCheck || !lockCheck.unlockedAt || (Date.now() - lockCheck.unlockedAt > 86400000)) {
            self.utils.toast("🔒 Hãy bấm nút 📋 lấy Hồ sơ ngữ cảnh trước khi luận!", "warning", 3500);
            document.querySelectorAll(`.btn-ctx[data-serial="${serial}"]`).forEach(el => {
              el.classList.add('sa-ctx-pulse');
              setTimeout(() => el.classList.remove('sa-ctx-pulse'), 1500);
            });
            return;
          }
        }

        // 1. Kiểm tra chống xung đột (Mutex Lock): Nếu quẻ này đang chạy, không cho kích hoạt tiếp
        if (typeof chrome !== "undefined" && chrome?.storage?.local) {
          const checkRun = await new Promise(resolve => {
            chrome.storage.local.get(["sa_running_" + serial], res => resolve(res?.["sa_running_" + serial]));
          });
          if (checkRun && checkRun.startTime && (Date.now() - checkRun.startTime < 370000)) {
            self.utils.toast(`⏳ [${serial}] Quẻ này đang được luận, vui lòng đợi xong!`, "warning");
            return;
          }
        }

        // Bắt tên khách hàng NGAY GIÂY PHÚT BẤM NÚT LUẬN (tránh bị lệch khi người dùng đổi tab chat)
        const capturedCustomerName = self.aiService.conversationHistory._getCustomerName();
        const sameSelector = (triggerSource === 'chu')
          ? `.btn-c-only[data-serial="${serial}"], .btn-txt-only[data-serial="${serial}"]`
          : `.btn-c[data-serial="${serial}"], .btn-txt[data-serial="${serial}"]`;
        const sameBtns = document.querySelectorAll(sameSelector);
        if (sameBtns.length > 0) {
          sameBtns.forEach(b => {
            b.textContent = "⌛...";
            b.disabled = true;
            b.style.opacity = "1";
          });
        } else if (btn) {
          btn.textContent = "⌛...";
          btn.disabled = true;
          btn.style.opacity = "1";
        }

        // 2. Khóa tương hỗ nút còn lại trên cùng quẻ để chống người dùng bấm đè 2 nút cùng lúc (kể cả khi đang là nút Copy)
        const otherSelector = (triggerSource === 'chu')
          ? `.btn-c[data-serial="${serial}"], .btn-txt[data-serial="${serial}"]`
          : `.btn-c-only[data-serial="${serial}"], .btn-txt-only[data-serial="${serial}"]`;
        const otherBtns = document.querySelectorAll(otherSelector);
        otherBtns.forEach(b => {
          b.disabled = true;
          b.style.opacity = "0.5";
          b.title = "Đang luận quẻ, tạm khóa nút này để chống xung đột...";
        });

        // Đánh dấu đang chạy ngầm trong kho Extension (kèm timestamp và triggerSource)
        const runInfo = { startTime: Date.now(), customerName: capturedCustomerName, triggerSource, tz };
        if (typeof chrome !== "undefined" && chrome?.storage?.local) {
          chrome.storage.local.set({ ['sa_running_' + serial]: runInfo });
        }

        const dateObj = date ? { year: date.getFullYear(), month: date.getMonth()+1, day: date.getDate(), hour: date.getHours(), min: date.getMinutes() } : null;
        const currentModel = (triggerSource === 'chu') ? "Model Phụ" : (self.aiService.model || "Gemini");

        self.utils.toast(`⌛ [${capturedCustomerName || serial}] Đang gọi AI (${currentModel})...`, "info");

        // Mở đường truyền Port giữ nhịp tim trực tiếp với Background (chống Chrome ngủ đông)
        self.utils.startKeepAlivePort(serial);

        // Gửi lệnh xử lý sang Background Service Worker (Không bao giờ bị tắt khi đổi tab hay F5)
        if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
          chrome.runtime.sendMessage({
            action: 'startAiQue',
            serial,
            date: dateObj,
            tz: tz || "+07:00",
            question,
            customerName: capturedCustomerName,
            conversationId: convId,
            triggerSource
          });
        }
      },

      async runPopupTextOnly(serial, btn, date, tz = "+07:00") {
        const self = SapoAuto_v1;
        const originalText = "Khác";
        if (btn) {
          btn.textContent = "⌛...";
          btn.disabled = true;
        }
        self.utils.toast("⌛ Đang tải dữ liệu quẻ...", "info");
        
        try {
          const base = self.CONFIG.luchaoUrl || "https://dshc-luc-hao.vercel.app/";
          const baseUrl = base.endsWith('/') ? base : base + '/';
          let apiUrl = `${baseUrl}api/lap-que?serial=${serial}`;
          if (tz) {
            apiUrl += `&tz=${encodeURIComponent(tz)}`;
          }
          if (date) {
            const p = n => String(n).padStart(2, "0");
            const saDate = `${date.getFullYear()}-${p(date.getMonth()+1)}-${p(date.getDate())}`;
            const saHour = date.getHours();
            const saMin = date.getMinutes();
            apiUrl += `&sa_date=${saDate}&sa_hour=${saHour}&sa_minute=${saMin}`;
          }

          const controller2 = new AbortController();
          const timeoutId2 = setTimeout(() => controller2.abort(), 15000);
          let response;
          try {
            response = await fetch(apiUrl, { signal: controller2.signal });
          } finally {
            clearTimeout(timeoutId2);
          }

          if (!response.ok) {
            throw new Error(`API error: ${response.status}`);
          }

          const result = await response.json();
          if (!result.success) {
            throw new Error(result.error || "Không thể lập quẻ.");
          }

          let copyText = result.copyText;
          
          await navigator.clipboard.writeText(copyText);
          self.utils.toast("📋 Đã copy và đang mở Gemini...", "success");

          if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
            chrome.runtime.sendMessage({
              action: 'openGeminiPopup',
              conversationId: self.utils.getActiveConversationId()
            });
          }
        } catch (err) {
          self.utils.toast("❌ Lỗi lập quẻ: " + err.message, "error");
          console.error("[SapoAuto] API Error:", err);
        } finally {
          if (btn) {
            btn.textContent = originalText;
            btn.disabled = false;
          }
        }
      }
    },

    init() {
      const self = SapoAuto_v1;

      // === TỰ ĐỘNG DỌN DẸP SẠCH TOÀN BỘ RÁC CŨ TRONG localStorage ĐỂ TRẢ LẠI 5MB TRỐNG ===
      try {
        Object.keys(localStorage).forEach(k => {
          if (k.startsWith("sa_")) {
            localStorage.removeItem(k);
          }
        });
      } catch(e) {}

      // === TIMER TỰ ĐỘNG KHÔI PHỤC NÚT BỊ TREO ⌛ (Kiểm tra mỗi 30 giây, chỉ đọc các key đang hoạt động) ===
      setInterval(() => {
        try {
          if (typeof chrome !== "undefined" && chrome?.storage?.local) {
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
                  if (!run || !run.startTime || Date.now() - run.startTime > 370000) {
                    chrome.storage.local.remove(k);
                    const serial = k.replace("sa_running_", "");
                    self.utils.stopKeepAlivePort(serial);
                    const luanBtns = document.querySelectorAll(`.btn-c[data-serial="${serial}"], .btn-txt[data-serial="${serial}"]`);
                    luanBtns.forEach(b => {
                      if (b.textContent === "Copy") {
                        b.disabled = false;
                        b.style.opacity = "1";
                        b.removeAttribute("title");
                      } else {
                        b.textContent = "Gemini";
                        b.disabled = false;
                        b.style.opacity = "1";
                        b.style.background = "";
                        b.style.color = "";
                        b.removeAttribute("title");
                      }
                    });
                    const chuBtns = document.querySelectorAll(`.btn-c-only[data-serial="${serial}"], .btn-txt-only[data-serial="${serial}"]`);
                    chuBtns.forEach(b => {
                      if (b.textContent === "Copy") {
                        b.disabled = false;
                        b.style.opacity = "1";
                        b.removeAttribute("title");
                      } else {
                        b.textContent = "Khác";
                        b.disabled = false;
                        b.style.opacity = "1";
                        b.style.background = "";
                        b.style.color = "";
                        b.removeAttribute("title");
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
          }
        } catch(e) {}
      }, 30000);

      // === LẮNG NGHE KẾT QUẢ AI TỪ BACKGROUND SERVICE WORKER ===
      if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
        chrome.runtime.onMessage.addListener((msg) => {
          if (msg.action === 'CTX_STATUS') {
            const { customerName, message } = msg;
            self.utils.toast(`📋 [${customerName || 'Hồ sơ'}] ${message}`, "info");
          } else if (msg.action === 'CTX_DONE') {
            const { serial, convId, status, time, error, customerName, rawCount, filteredCount, sheetSaved, wordCount, truncated, truncReason } = msg;
            self.utils.stopKeepAlivePort('ctx_' + serial);
            if (status === 'ok') {
              self.STATE.contextMetaCache.set(convId, { hasContext: true, updatedAt: time || '', fetchedAt: Date.now() });
              if (truncated) {
                self.utils.toast(
                  `⚠️ [${customerName || serial}] Hồ sơ có thể bị cắt đoạn (${wordCount || 0} từ${truncReason ? ` — ${truncReason}` : ''})${sheetSaved === false ? ' ⚠️ Lỗi lưu Sheet' : ''}! Kiểm tra hoặc bấm lấy lại.`,
                  "warning",
                  6000
                );
              } else {
                self.utils.toast(
                  `✅ [${customerName || serial}] Xong Hồ sơ (${wordCount ? `${wordCount} từ • ` : ''}${filteredCount || 0}/${rawCount || 0} tin)${sheetSaved === false ? ' ⚠️ Lỗi lưu Sheet' : ''}! Đã mở khóa Gemini/Khác.`,
                  "success",
                  5000
                );
              }
            } else if (status === 'new_customer') {
              self.utils.toast(`✅ [${customerName || serial}] Khách mới! Đã mở khóa Gemini/Khác.`, "success", 4000);
            } else if (status === 'fallback') {
              self.utils.toast(`⚠️ [${customerName || serial}] Tạo HS lỗi (${error || 'API'}), đã lấy HS cũ từ Sheet & mở khóa Gemini/Khác.`, "warning", 5000);
            } else {
              self.utils.toast(`⚠️ [${customerName || serial}] Lỗi lấy HS (${error || 'mạng'}), chưa có HS cũ — đã mở khóa Gemini/Khác.`, "warning", 5000);
            }
            self.ui.syncContextUi(serial, convId);
          } else if (msg.action === 'AI_QUE_STATUS') {
            const { customerName, message } = msg;
            self.utils.toast(`⌛ [${customerName || 'Luận Quẻ'}] ${message}`, "info");
          } else if (msg.action === 'AI_QUE_COMPLETED') {
            const { serial, conversationId, type, content, customerName, model, triggerSource = 'luan' } = msg;
            self.utils.stopKeepAlivePort(serial);
            if (typeof chrome !== "undefined" && chrome?.storage?.local) {
              chrome.storage.local.remove("sa_running_" + serial);
            }

            if (triggerSource === 'chu') {
              // Cập nhật nút Khác thành Copy (Xanh nếu thành công, Vàng nếu fallback)
              const chuBtns = document.querySelectorAll(`.btn-c-only[data-serial="${serial}"], .btn-txt-only[data-serial="${serial}"]`);
              chuBtns.forEach(b => {
                self.ui.applySavedState(b, serial, "Khác", b.onclick, 'chu');
              });
              // Mở khóa lại nút Gemini (dù là nút Gemini gốc hay nút Copy đều mở khóa)
              const luanBtns = document.querySelectorAll(`.btn-c[data-serial="${serial}"], .btn-txt[data-serial="${serial}"]`);
              luanBtns.forEach(b => {
                b.disabled = false;
                b.style.opacity = "1";
                b.removeAttribute("title");
              });
            } else {
              // Cập nhật nút Gemini thành Copy (Xanh nếu thành công, Vàng nếu fallback)
              const luanBtns = document.querySelectorAll(`.btn-c[data-serial="${serial}"], .btn-txt[data-serial="${serial}"]`);
              luanBtns.forEach(b => {
                self.ui.applySavedState(b, serial, "Gemini", b.onclick, 'luan');
              });
              // Mở khóa lại nút Khác (dù là nút Khác gốc hay nút Copy đều mở khóa)
              const chuBtns = document.querySelectorAll(`.btn-c-only[data-serial="${serial}"], .btn-txt-only[data-serial="${serial}"]`);
              chuBtns.forEach(b => {
                b.disabled = false;
                b.style.opacity = "1";
                b.removeAttribute("title");
              });
            }

            const modelTag = model ? ` (${model})` : '';
            if (type === 'business') {
              self.utils.toast(`✅ [${customerName || serial}] ĐÃ VIẾT LẠI XONG${modelTag}! Bấm nút xanh dương để mở Facebook chat.`, "success", 5000);
            } else if (type === 'claude') {
              self.utils.toast(`✅ [${customerName || serial}] ĐÃ LUẬN XONG${modelTag}! Bấm nút xanh lá để mở Claude.`, "info", 5000);
            } else {
              self.utils.toast(`⚠️ [${customerName || serial}] AI quá tải/lỗi! Đã lấy quẻ thô, bấm nút cam để mở Gemini web.`, "warning", 5000);
            }
            self.ui.syncContextUi(serial, conversationId || self.utils.getActiveConversationId());
          } else if (msg.action === 'AI_QUE_FAILED') {
            const { serial, conversationId, error, customerName, triggerSource = 'luan' } = msg;
            self.utils.stopKeepAlivePort(serial);
            if (typeof chrome !== "undefined" && chrome?.storage?.local) {
              chrome.storage.local.remove("sa_running_" + serial);
            }

            const luanBtns = document.querySelectorAll(`.btn-c[data-serial="${serial}"], .btn-txt[data-serial="${serial}"]`);
            luanBtns.forEach(b => {
              if (b.textContent === "Copy") {
                b.disabled = false;
                b.style.opacity = "1";
                b.removeAttribute("title");
              } else {
                b.textContent = "Gemini";
                b.disabled = false;
                b.style.opacity = "1";
                b.style.background = "";
                b.style.color = "";
                b.removeAttribute("title");
              }
            });

            const chuBtns = document.querySelectorAll(`.btn-c-only[data-serial="${serial}"], .btn-txt-only[data-serial="${serial}"]`);
            chuBtns.forEach(b => {
              if (b.textContent === "Copy") {
                b.disabled = false;
                b.style.opacity = "1";
                b.removeAttribute("title");
              } else {
                b.textContent = "Khác";
                b.disabled = false;
                b.style.opacity = "1";
                b.style.background = "";
                b.style.color = "";
                b.removeAttribute("title");
              }
            });

            self.utils.toast(`❌ [${customerName || serial}] Lỗi luận quẻ: ${error}`, "error", 5000);
            self.ui.syncContextUi(serial, conversationId || self.utils.getActiveConversationId());
          }
        });
      }

      // === LẮNG NGHE TOKEN & PAGE INFO TỪ inject.js ===
      window.addEventListener("message", (event) => {
        if (event.source !== window) return;
        if (event.data?.type === "SAPO_TOKEN") {
          self.STATE.myToken = event.data.token;
          self.utils.log("Token captured ✓");
          // Tự động đồng bộ Token lên Google Apps Script (gasBankingUrl)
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
            } catch(e) {}
          }
        }
        if (event.data?.type === "SAPO_PAGE_INFO" && event.data.page_id) {
          // Lưu per-conversation: dùng conversation_id từ inject.js hoặc từ URL hiện tại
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
            self.utils.log("PageMap updated:", convId, "→", event.data.page_id);
          }
        }
        if (event.data?.type === "SAPO_PAGES" && Array.isArray(event.data.page_ids) && event.data.page_ids.length > 0) {
          try {
            if (typeof chrome !== "undefined" && chrome?.storage?.sync) {
              chrome.storage.sync.get({ gasBankingUrl: '' }, (res) => {
                if (res.gasBankingUrl && res.gasBankingUrl.startsWith('https://')) {
                  fetch(res.gasBankingUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                    body: JSON.stringify({ action: 'sync_pages', page_ids: event.data.page_ids }),
                    mode: 'no-cors'
                  }).catch(() => {});
                }
              });
            }
          } catch(e) {}
        }
      });
      
      // Load custom luchaoUrl from storage if present
      if (typeof chrome !== "undefined" && chrome?.storage?.sync) {
        chrome.storage.sync.get({ luchaoUrl: 'https://dshc-luc-hao.vercel.app/' }, (res) => {
          self.CONFIG.luchaoUrl = res.luchaoUrl || 'https://dshc-luc-hao.vercel.app/';
        });
        // Init AI module (load API keys)
        self.aiService.init();
      }
      
      // Đồng bộ tức thì khi cuộn hoặc thay đổi kích thước (throttle bằng rAF — max 60fps)
      // FIX LAG SCROLL: Batching DOM Read & Write để chống Layout Thrashing
      const instantSync = () => {
        const reads = [];
        const winScrollX = window.scrollX;
        const winScrollY = window.scrollY;
        const winInnerW = window.innerWidth;
        const winInnerH = window.innerHeight;
        
        // --- PASS 1: CHỈ ĐỌC DOM (Không thay đổi gì cả) ---
        self.STATE.activeBadges.forEach((badge, img) => {
          if (badge._pinned) return;
          const rect = img.getBoundingClientRect();
          reads.push({ 
            el: badge, 
            rect, 
            width: badge.offsetWidth || 298,
            isImg: true,
            visible: rect.width !== 0 && rect.top >= 0 && rect.top <= winInnerH
          });
        });

        self.STATE.activeTextGroups.forEach((w, div) => {
          const rect = div.getBoundingClientRect();
          reads.push({ 
            el: w, 
            rect, 
            width: w.offsetWidth || 355,
            isImg: false,
            visible: rect.width !== 0 && rect.top >= -300 && rect.top <= winInnerH + 300
          });
        });

        // --- PASS 2: CHỈ GHI DOM (Cập nhật CSS hàng loạt + chống tràn lề phải) ---
        reads.forEach(({ el, rect, width, isImg, visible }) => {
          if (!visible) {
            el.style.opacity = "0"; 
            el.style.pointerEvents = "none";
          } else {
            el.style.opacity = "1"; 
            el.style.pointerEvents = "auto";
            el.style.position = "absolute";
            el.style.top = (winScrollY + rect.top) + "px";
            const rawLeft = isImg
              ? (winScrollX + rect.left + rect.width + 8)
              : (winScrollX + rect.right + 8);
            const maxLeft = Math.max(8, winScrollX + winInnerW - width - 12);
            el.style.left = Math.min(rawLeft, maxLeft) + "px";
          }
        });
      };

      const scanAll = () => {
        // 1. Quét Ảnh mới (chỉ quét các ảnh chưa xử lý)
        document.querySelectorAll("img:not([data-sapo-v1])").forEach(img => {
          if (self.ui.isTarget(img)) self.ui.inject(img);
        });
        // 2. Quét Text mới
        self.textScan.scan();
        
        // 3. Dọn dẹp badge của ảnh đã rời DOM
        self.STATE.activeBadges.forEach((badge, img) => {
          if (!document.body.contains(img)) { 
            badge.remove();
            self.STATE.activeBadges.delete(img);
          }
        });

        // 4. Dọn dẹp sa-group của div đã rời DOM
        self.STATE.activeTextGroups.forEach((w, div) => {
          if (!document.body.contains(div)) {
            if (w._textKey) self.STATE.textKeys.delete(w._textKey);
            w.remove();
            self.STATE.activeTextGroups.delete(div);
          }
        });

        // 5. Đồng bộ tọa độ theo 2 pha (Đọc hết rồi mới Ghi) để tránh Layout Thrashing
        instantSync();
      };

      console.log("[SA] Final Version 1.2.0 Ready (throttled).");
      
      // Chạy quét và đồng bộ liên tục (Đã bỏ setInterval để tránh lag, chỉ dùng MutationObserver)
      // setInterval(scanAll, 1500);

      let syncScheduled = false;
      const throttledSync = () => {
        if (syncScheduled) return;
        syncScheduled = true;
        requestAnimationFrame(() => {
          instantSync();
          syncScheduled = false;
        });
      };
      window.addEventListener("scroll", throttledSync, { capture: true, passive: true });
      window.addEventListener("resize", throttledSync, { capture: true, passive: true });

      const EXT_MUTATION_SEL = ".sa-group, .sapo-order-badge-vertical, #sa-toast, .sa-popup-overlay";
      const isExtNode = (node) => {
        if (!node) return false;
        if (node.nodeType === 1) {
          return !!(node.matches && (node.matches(EXT_MUTATION_SEL) || node.closest(EXT_MUTATION_SEL)));
        }
        if (node.nodeType === 3) {
          return !!(node.parentElement && node.parentElement.closest(EXT_MUTATION_SEL));
        }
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
            for (let j = 0; j < added.length; j++) {
              if (!isExtNode(added[j])) { allExt = false; break; }
            }
            if (!allExt) return false;
            for (let j = 0; j < removed.length; j++) {
              if (!isExtNode(removed[j])) { allExt = false; break; }
            }
            if (allExt) continue;
          }
          return false;
        }
        return true;
      };

      // Theo dõi DOM để quét khi có tin nhắn mới (debounce thực sự 300ms — chờ DOM yên tĩnh mới quét)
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
      // document_start: body có thể chưa tồn tại → chờ DOM ready
      const startBodyObserver = () => {
        if (document.body) {
          new MutationObserver(onDomMutated).observe(document.body, { childList: true, subtree: true });
        } else {
          document.addEventListener('DOMContentLoaded', () => {
            new MutationObserver(onDomMutated).observe(document.body, { childList: true, subtree: true });
          });
        }
        
        // Bắt sự kiện ảnh tải xong (vì MutationObserver bắt lúc DOM có img nhưng img chưa load xong nên img.naturalWidth = 0)
        document.addEventListener('load', (e) => {
          if (e.target && e.target.tagName === 'IMG') {
            debouncedScan();
          }
        }, true); // Dùng capture phase vì sự kiện load không bubble
      };
      startBodyObserver();
    }
  };

  SapoAuto_v1.init();
})();
