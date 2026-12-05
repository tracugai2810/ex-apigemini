// background.js v2.0 — DAMBC Gemini Popup Automation + Hồ sơ Ngữ cảnh (Gemini & API ngoài) + Claude Fallback + Business Popup

const LEGACY_GEM_URL = 'https://gemini.google.com/gem/4368ce08961a';

const DEFAULTS = {
  geminiUrl:       'https://gemini.google.com/app',
  dambcStep2Cmd:   '@vietlai',
  dambcUrlMigrated: false,
  geminiWidth:     520,
  geminiHeight:    700,
  claudeUrl:       'https://claude.ai/project/019e2adc-2890-7738-9366-85a2977bf2f4',
  claudeWidth:     950,
  claudeHeight:    700,
  businessWidth:   1150,
  businessHeight:  600,
  luchaoUrl:       'https://dshc-luc-hao.vercel.app/'
};

const LOCAL_TTL_MS = 24 * 60 * 60 * 1000;      // 24 giờ
const DAMBC_RUNNING_TTL_MS = 21 * 60 * 1000;   // 21 phút (2 bước x tối đa 10 phút)
const MAX_CONCURRENT_DAMBC = 3;                // Tối đa 3 popup Gemini chạy song song
const DAMBC_DONE_KEY = 'sa_dambc_done_list';   // Danh sách khách đã luận xong (treo ở góc phải)
const DAMBC_DONE_MAX = 20;

const LEGACY_UNUSED_SYNC_KEYS = [
  'slotOtherModel', 'slotRewriteModel',
  'otherType', 'customAiBaseUrl', 'customAiApiKey', 'customAiModel',
  'customAiProfiles', 'customAiSelectedProfileId', 'glmApiKey', 'glmModel',
  'queProvider', 'geminiCustomModel',
  'rewriteType', 'rewriteBaseUrl', 'rewriteApiKey', 'rewriteModel',
  'rewriteGeminiModel', 'rewriteGeminiApiKey', 'customRewriteGeminiModels', 'hiddenRewriteBuiltinModels',
  'profileGeminiModel', 'profileGeminiApiKey', 'customProfileGeminiModels', 'hiddenProfileBuiltinModels',
  'aiTemperature', 'aiTopP', 'rewriteTemperature', 'rewriteTopP'
];

// === HELPER POPUP CHO BUSINESS ===
async function getPopupWindows() {
  const data = await chrome.storage.session.get('popupWindows');
  return data.popupWindows || {};
}
async function savePopupWindow(threadId, windowId, sapoUrl) {
  const windows = await getPopupWindows();
  windows[threadId] = { windowId, sapoUrl };
  await chrome.storage.session.set({ popupWindows: windows });
}
async function removePopupWindowByWindowId(windowId) {
  const windows = await getPopupWindows();
  let changed = false;
  let removedData = null;
  for (const [threadId, data] of Object.entries(windows)) {
    if (data.windowId === windowId) {
      removedData = data;
      delete windows[threadId];
      changed = true;
    }
  }
  if (changed) {
    await chrome.storage.session.set({ popupWindows: windows });
  }
  return removedData;
}
function getThreadKey(urlStr) {
  try {
    const url = new URL(urlStr);
    return url.searchParams.get('thread_id') || url.searchParams.get('selected_item_id') || urlStr;
  } catch (e) {
    return urlStr;
  }
}

const _recentPopupCreations = new Map();

function createNewPopup(fbUrl, sapoTab, threadKey, sapoUrl, offsetIndex) {
  chrome.storage.sync.get(DEFAULTS, (settings) => {
    function createWindow(left, top, width, height) {
      const options = {
        url: fbUrl,
        type: 'popup',
        width: Math.round(width || settings.businessWidth),
        height: Math.round(height || settings.businessHeight)
      };
      if (left !== undefined && top !== undefined) {
        options.left = Math.round(left);
        options.top = Math.round(top);
      }
      chrome.windows.create(options, async function(win) {
        if (chrome.runtime.lastError || !win) return;
        await savePopupWindow(threadKey, win.id, sapoUrl);
        console.log(`[SapoFBExt v2] Business Popup created for ${threadKey}`);
      });
    }

    if (sapoTab && sapoTab.windowId) {
      chrome.windows.get(sapoTab.windowId, function(sapoWin) {
        if (!chrome.runtime.lastError && sapoWin) {
          const sapoW = sapoWin.width;
          const popupW = settings.businessWidth;
          const popupH = settings.businessHeight;
          const offset = (offsetIndex % 5) * 30;
          const left = sapoWin.left + (sapoW - popupW) / 2 + offset;
          const top = sapoWin.top + 80 + offset;
          createWindow(left, top, popupW, popupH);
        } else {
          createWindow();
        }
      });
    } else {
      createWindow();
    }
  });
}

async function openPopupWindow(fbUrl, sapoTab) {
  const threadKey = getThreadKey(fbUrl);
  const now = Date.now();
  if (_recentPopupCreations.has(threadKey) && (now - _recentPopupCreations.get(threadKey) < 2500)) {
    return;
  }
  _recentPopupCreations.set(threadKey, now);
  setTimeout(() => _recentPopupCreations.delete(threadKey), 10000);

  const popupWindows = await getPopupWindows();
  const existingData = popupWindows[threadKey];
  const sapoUrl = sapoTab ? sapoTab.url : null;

  if (existingData && existingData.windowId) {
    chrome.windows.get(existingData.windowId, async function(win) {
      if (chrome.runtime.lastError || !win) {
        await removePopupWindowByWindowId(existingData.windowId);
        createNewPopup(fbUrl, sapoTab, threadKey, sapoUrl, Object.keys(popupWindows).length);
      } else {
        chrome.windows.update(existingData.windowId, { focused: true, drawAttention: true, state: 'normal' });
        if (sapoUrl) {
          await savePopupWindow(threadKey, existingData.windowId, sapoUrl);
        }
      }
    });
  } else {
    createNewPopup(fbUrl, sapoTab, threadKey, sapoUrl, Object.keys(popupWindows).length);
  }
}

chrome.tabs.onCreated.addListener(async function(newTab) {
  const popupWindows = await getPopupWindows();
  const allPopupIds = Object.values(popupWindows).map(d => d.windowId);
  if (allPopupIds.includes(newTab.windowId)) return;

  async function handleUrl(tabId, url) {
    if (!url || !url.includes('business.facebook.com')) return;
    const currentPopups = await getPopupWindows();
    if (Object.values(currentPopups).map(d => d.windowId).includes(newTab.windowId)) return;

    chrome.tabs.query({ url: '*://*.mysapo.net/*' }, function(sapoTabs) {
      if (sapoTabs && sapoTabs.length > 0) {
        const sapoTab = sapoTabs[0];
        chrome.tabs.update(sapoTab.id, { active: true });
        chrome.windows.update(sapoTab.windowId, { focused: true });
        chrome.tabs.remove(tabId).catch(() => {});
        openPopupWindow(url, sapoTab);
      } else {
        chrome.tabs.remove(tabId).catch(() => {});
        openPopupWindow(url);
      }
    });
  }

  if (!newTab.url || newTab.url === 'about:blank' || newTab.url === '') {
    const listener = function(tabId, changeInfo) {
      if (tabId !== newTab.id) return;
      const url = changeInfo.url || '';
      if (!url) return;
      chrome.tabs.onUpdated.removeListener(listener);
      handleUrl(tabId, url);
    };
    chrome.tabs.onUpdated.addListener(listener);
  } else {
    handleUrl(newTab.id, newTab.url);
  }
});

// === MUTEX & CLEANUP SESSION / LOCAL STORAGE ===
let _jobsMutex = Promise.resolve();
function withJobsLock(fn) {
  const next = _jobsMutex.then(fn, fn);
  _jobsMutex = next.catch(() => {});
  return next;
}

async function migrateLegacyGeminiUrlIfNeeded() {
  try {
    const data = await chrome.storage.sync.get({ geminiUrl: '', dambcUrlMigrated: false, legacyKeysCleaned: false });
    const patch = {};
    if (!data.dambcUrlMigrated) {
      patch.dambcUrlMigrated = true;
      if (!data.geminiUrl || data.geminiUrl.trim() === LEGACY_GEM_URL) {
        patch.geminiUrl = DEFAULTS.geminiUrl;
      }
    }
    if (!data.legacyKeysCleaned) {
      patch.legacyKeysCleaned = true;
      chrome.storage.sync.remove(LEGACY_UNUSED_SYNC_KEYS).catch(() => {});
    }
    if (Object.keys(patch).length > 0) {
      await chrome.storage.sync.set(patch);
    }
  } catch (e) {}
}

async function cleanupStaleSessions() {
  let hasQueued = false;
  await withJobsLock(async () => {
    try {
      const data = await chrome.storage.session.get(['claudeSessions', 'dambcJobs', 'dambcQueue']);
      const claude = data.claudeSessions || {};
      const dambcJobs = data.dambcJobs || {};
      let dambcQueue = Array.isArray(data.dambcQueue) ? data.dambcQueue : [];
      let changed = false;
      const now = Date.now();

      for (const key in claude) {
        try {
          await chrome.windows.get(claude[key].windowId);
        } catch {
          delete claude[key];
          changed = true;
        }
      }

      for (const [jobId, job] of Object.entries(dambcJobs)) {
        if (job && job.pendingLaunch) {
          if (now - (job.createdAt || 0) > 45000) {
            if (job.serial) chrome.storage.local.remove('sa_running_' + job.serial).catch(() => {});
            delete dambcJobs[jobId];
            changed = true;
          }
          continue;
        }
        try {
          if (!job || !job.windowId) throw new Error('missing');
          await chrome.windows.get(job.windowId);
        } catch {
          if (job && job.serial) {
            chrome.storage.local.remove('sa_running_' + job.serial).catch(() => {});
          }
          delete dambcJobs[jobId];
          changed = true;
        }
      }

      const freshQueue = [];
      for (const item of dambcQueue) {
        if (!item || !item.serial || (now - (item.queuedAt || 0) > DAMBC_RUNNING_TTL_MS)) {
          if (item && item.serial) chrome.storage.local.remove('sa_running_' + item.serial).catch(() => {});
          changed = true;
        } else {
          freshQueue.push(item);
        }
      }
      dambcQueue = freshQueue;
      hasQueued = dambcQueue.length > 0;

      if (changed) {
        await chrome.storage.session.set({ claudeSessions: claude, dambcJobs, dambcQueue });
      }
    } catch (e) {
      console.error('[SA-BG] Cleanup error:', e);
    }
  });
  if (hasQueued && typeof bgDambcService !== 'undefined') {
    bgDambcService.processNextInQueue().catch(() => {});
  }
}

let _lastLocalCleanupAt = 0;
async function cleanupExpiredLocalStorage(force = false) {
  const now = Date.now();
  if (!force && (now - _lastLocalCleanupAt < 15 * 60 * 1000)) return;
  _lastLocalCleanupAt = now;
  try {
    const allData = await chrome.storage.local.get(null);
    if (!allData) return;
    const keysToRemove = [];
    const keysToStamp = {};

    for (const [k, v] of Object.entries(allData)) {
      if (k.startsWith('sa_running_')) {
        if (!v || !v.startTime || (now - v.startTime > DAMBC_RUNNING_TTL_MS)) {
          keysToRemove.push(k);
        }
        continue;
      }
      if (k.startsWith('sa_ctx_running_')) {
        if (!v || !v.startTime || (now - v.startTime > 180000)) {
          keysToRemove.push(k);
        }
        continue;
      }
      if (k.startsWith('sa_unlock_')) {
        if (!v || !v.unlockedAt || (now - v.unlockedAt > LOCAL_TTL_MS)) {
          keysToRemove.push(k);
        }
        continue;
      }
      if (k.startsWith('sa_ctx_')) {
        if (!v || !v.savedAt || (now - v.savedAt > LOCAL_TTL_MS)) {
          keysToRemove.push(k);
        }
        continue;
      }
      if (k.startsWith('sa_res_')) {
        try {
          const obj = (typeof v === 'string') ? JSON.parse(v) : v;
          if (!obj) {
            keysToRemove.push(k);
          } else if (obj.savedAt) {
            if (now - obj.savedAt > LOCAL_TTL_MS) keysToRemove.push(k);
          } else {
            obj.savedAt = now;
            keysToStamp[k] = JSON.stringify(obj);
          }
        } catch {
          keysToRemove.push(k);
        }
        continue;
      }
      if (k.startsWith('sa_img_')) {
        if (!v) keysToRemove.push(k);
        else if (typeof v === 'string') keysToStamp[k] = { data: v, savedAt: now };
        else if (typeof v === 'object' && (!v.savedAt || (now - v.savedAt > LOCAL_TTL_MS))) {
          keysToRemove.push(k);
        }
        continue;
      }
      if (k.startsWith('sa_question_serial_')) {
        if (typeof v === 'string') {
          if (!v.trim()) keysToRemove.push(k);
          else keysToStamp[k] = { text: v, savedAt: now };
        } else if (v && typeof v === 'object' && (!v.savedAt || (now - v.savedAt > LOCAL_TTL_MS))) {
          keysToRemove.push(k);
        }
        continue;
      }
      if (k.startsWith('sa_serial_img_')) {
        if (!v) keysToRemove.push(k);
        else if (typeof v === 'string') keysToStamp[k] = { serial: v, savedAt: now };
        else if (typeof v === 'object' && (!v.savedAt || (now - v.savedAt > LOCAL_TTL_MS))) {
          keysToRemove.push(k);
        }
      }
    }

    if (keysToRemove.length > 0) {
      await chrome.storage.local.remove(keysToRemove);
    }
    if (Object.keys(keysToStamp).length > 0) {
      await chrome.storage.local.set(keysToStamp);
    }
  } catch (e) {
    console.warn('[SA-BG] Lỗi dọn local storage:', e);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  migrateLegacyGeminiUrlIfNeeded();
  cleanupStaleSessions();
  cleanupExpiredLocalStorage(true);
});
chrome.runtime.onStartup.addListener(() => {
  migrateLegacyGeminiUrlIfNeeded();
  cleanupStaleSessions();
  cleanupExpiredLocalStorage(true);
});

// === KEEP-ALIVE SERVICE WORKER ===
let _bgActiveTasksCount = 0;
let _bgKeepAliveTimer = null;

function bgStartKeepAlive() {
  _bgActiveTasksCount++;
  if (!_bgKeepAliveTimer) {
    try { chrome.runtime.getPlatformInfo(() => {}); } catch (e) {}
    _bgKeepAliveTimer = setInterval(() => {
      try { chrome.runtime.getPlatformInfo(() => {}); } catch (e) {}
    }, 20000);
  }
}

function bgStopKeepAlive() {
  _bgActiveTasksCount = Math.max(0, _bgActiveTasksCount - 1);
  if (_bgActiveTasksCount === 0 && _bgKeepAliveTimer) {
    clearInterval(_bgKeepAliveTimer);
    _bgKeepAliveTimer = null;
  }
}

const _bgKeepAlivePorts = new Map();
if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onConnect) {
  chrome.runtime.onConnect.addListener((port) => {
    if (port && port.name && port.name.startsWith('sa_keepalive_')) {
      _bgKeepAlivePorts.set(port.name, port);
      port.onMessage.addListener(() => {});
      port.onDisconnect.addListener(() => {
        _bgKeepAlivePorts.delete(port.name);
      });
    }
  });
}

function disconnectKeepAlivePort(portName) {
  try {
    if (_bgKeepAlivePorts.has(portName)) {
      const p = _bgKeepAlivePorts.get(portName);
      if (p) p.disconnect();
      _bgKeepAlivePorts.delete(portName);
    }
  } catch (e) {}
}

function broadcastMessage(msg) {
  chrome.tabs.query({ url: ['*://*.mysapo.net/*', '*://*.sapoapps.vn/*'] }, (tabs) => {
    if (tabs && tabs.length > 0) {
      tabs.forEach(tab => {
        chrome.tabs.sendMessage(tab.id, msg).catch(() => {});
      });
    }
  });
}

// === DANH SÁCH KHÁCH ĐÃ LUẬN XONG (DOCK GÓC PHẢI) ===
let _dambcDoneChain = Promise.resolve();
function updateDambcDoneList(mutator) {
  _dambcDoneChain = _dambcDoneChain.then(async () => {
    const data = await chrome.storage.local.get(DAMBC_DONE_KEY);
    const now = Date.now();
    let list = Array.isArray(data[DAMBC_DONE_KEY]) ? data[DAMBC_DONE_KEY] : [];
    list = list.filter(it => it && it.conversationId && it.doneAt && (now - it.doneAt < LOCAL_TTL_MS));
    const next = mutator(list);
    await chrome.storage.local.set({ [DAMBC_DONE_KEY]: (Array.isArray(next) ? next : list).slice(-DAMBC_DONE_MAX) });
  }).catch((e) => console.warn('[SA-BG] Lỗi cập nhật danh sách luận xong:', e));
  return _dambcDoneChain;
}
function recordDambcDone(job, fallback = {}) {
  const conversationId = String((job && job.conversationId) || fallback.conversationId || '').trim();
  if (!conversationId || conversationId === 'default') return Promise.resolve();
  const entry = {
    conversationId,
    serial: (job && job.serial) || fallback.serial || '',
    customerName: (job && job.customerName) || fallback.customerName || '',
    sapoUrl: (job && job.sapoUrl) || '',
    doneAt: Date.now()
  };
  return updateDambcDoneList(list => list.filter(it => it.conversationId !== conversationId).concat([entry]));
}
function removeDambcDone(conversationId) {
  return updateDambcDoneList(list => list.filter(it => it.conversationId !== conversationId));
}
function buildConversationUrl(tabUrl, savedUrl, conversationId) {
  for (const raw of [savedUrl, tabUrl]) {
    if (!raw) continue;
    try {
      const u = new URL(raw);
      if (!u.hostname.includes('mysapo.net') || !u.pathname.includes('/social-channel/')) continue;
      u.searchParams.delete('conversation_id');
      u.searchParams.set('conversationId', conversationId);
      if (!u.searchParams.get('tenant')) u.searchParams.set('tenant', u.hostname);
      return u.toString();
    } catch (e) {}
  }
  let host = 'janet.mysapo.net';
  try { const t = new URL(tabUrl); if (t.hostname.includes('mysapo.net')) host = t.hostname; } catch (e) {}
  return 'https://' + host + '/admin/apps/social-channel/social/all?conversationId=' + encodeURIComponent(conversationId) + '&tenant=' + encodeURIComponent(host);
}
async function jumpSapoTabToConversation(tabId, tabUrl, conversationId, savedUrl) {
  const targetUrl = buildConversationUrl(tabUrl, savedUrl, conversationId);
  try {
    const tab = await chrome.tabs.get(tabId);
    chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    chrome.tabs.update(tabId, { active: true }).catch(() => {});
  } catch (e) { return; }

  // Bước 1+2: GIỐNG HỆT luồng khi tắt popup Business (bấm link -> pushState/popstate -> location.href)
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (url) => {
      try {
        const path = new URL(url).pathname + new URL(url).search;
        const link = document.querySelector(`a[href="${path}"], a[href$="${path}"]`);
        if (link) {
          link.click();
        } else {
          window.history.pushState(null, '', url);
          window.dispatchEvent(new PopStateEvent('popstate'));
          setTimeout(() => { if (window.location.href !== url) window.location.href = url; }, 100);
        }
      } catch (e) {
        window.location.href = url;
      }
    },
    args: [targetUrl]
  }).catch(() => {});

  // Bước 3: Kiểm tra chắc chắn khung chat (iframe) đã sang đúng khách; chưa sang thì tải lại trang đúng URL
  const idLower = conversationId.toLowerCase();
  const isOnTarget = async () => {
    try {
      const results = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => location.href });
      return (results || []).some(r => r && r.frameId !== 0 && typeof r.result === 'string' &&
        (r.result.toLowerCase().includes('conversationid=' + idLower) || r.result.toLowerCase().includes('conversation_id=' + idLower)));
    } catch (e) { return false; }
  };
  setTimeout(async () => {
    if (await isOnTarget()) return;
    setTimeout(async () => {
      if (await isOnTarget()) return;
      chrome.tabs.update(tabId, { url: targetUrl }).catch(() => {});
    }, 2000);
  }, 1500);
}

// === AI VAULT, SHEET & ĐỒNG BỘ 2 CHIỀU PC <-> MOBILE ===
const _runningCtxTasks = new Set();

const bgAiService = {
  _lastRemoteSyncCheckAt: 0,

  _hasAnyAiKey(obj) {
    if (!obj) return false;
    return !!(
      String(obj.geminiApiKey || '').trim() ||
      String(obj.vilaoApiKey || '').trim() ||
      String(obj.profileApiKey || '').trim() ||
      (Array.isArray(obj.externalModels) && obj.externalModels.some(m => m && String(m.apiKey || '').trim()))
    );
  },

  async _pullRemoteAiSettingsIfNewer(data) {
    const syncUrl = String(data.syncSheetUrl || '').trim();
    if (!syncUrl) return data;
    const now = Date.now();
    if (now - this._lastRemoteSyncCheckAt < 45000) return data;
    this._lastRemoteSyncCheckAt = now;

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3500);
      const res = await fetch(`${syncUrl}?action=get_ai_settings`, { redirect: 'follow', signal: controller.signal });
      clearTimeout(timeoutId);
      if (!res.ok) return data;
      const json = await res.json();
      const remote = json && json.success ? json.aiSettings : null;
      if (!remote || typeof remote !== 'object') return data;

      const remoteTs = Number(remote.aiSettingsUpdatedAt || 0);
      const localTs = Number(data.aiSettingsUpdatedAt || 0);
      if (remoteTs <= localTs) return data;
      if (this._hasAnyAiKey(data) && !this._hasAnyAiKey(remote)) return data;

      const sharedKeys = [
        'geminiApiKey', 'customGeminiModels', 'hiddenBuiltinModels',
        'vilaoBaseUrl', 'vilaoApiKey', 'externalModels',
        'geminiModel', 'slotProfileModel',
        'profileType', 'profileBaseUrl', 'profileApiKey', 'profileModel',
        'aiPoolMigrated', 'aiSettingsUpdatedAt'
      ];
      const patch = {};
      sharedKeys.forEach(k => {
        if (remote[k] !== undefined) {
          patch[k] = remote[k];
          data[k] = remote[k];
        }
      });
      chrome.storage.sync.set(patch).catch(() => {});
    } catch (e) {}
    return data;
  },

  _resolveSlotConfig(data, slotKey) {
    const slotVal = String(data[slotKey] || '').trim();
    const gemKey = String(data.geminiApiKey || '').trim();
    const vilaoBase = String(data.vilaoBaseUrl || 'https://api.vilao.ai/v1').trim() || 'https://api.vilao.ai/v1';
    const vilaoKey = String(data.vilaoApiKey || '').trim();
    const extModels = Array.isArray(data.externalModels) ? data.externalModels : [];

    if (slotVal) {
      if (slotVal.startsWith('gem:')) {
        return {
          type: 'gemini',
          model: slotVal.slice(4).trim() || 'gemini-3.5-flash-lite',
          apiKey: gemKey,
          baseUrl: ''
        };
      }
      const extItem = extModels.find(m => m && m.id === slotVal);
      if (extItem) {
        return {
          type: 'openai_compatible',
          model: String(extItem.model || '').trim(),
          baseUrl: String(extItem.baseUrl || vilaoBase).trim(),
          apiKey: String(extItem.apiKey || vilaoKey).trim()
        };
      }
    }

    const flatBase = String(data.profileBaseUrl || '').trim();
    if (data.profileType === 'openai_compatible' && flatBase) {
      return {
        type: 'openai_compatible',
        model: String(data.profileModel || '').trim(),
        baseUrl: flatBase,
        apiKey: String(data.profileApiKey || '').trim()
      };
    }

    return {
      type: 'gemini',
      model: String(data.profileModel || 'gemini-3.5-flash-lite').trim() || 'gemini-3.5-flash-lite',
      apiKey: gemKey,
      baseUrl: ''
    };
  },

  async getSettings({ skipRemoteSync = false } = {}) {
    let data = await chrome.storage.sync.get({
      geminiApiKey: '',
      geminiModel: 'gemini-3.7-flash',
      customGeminiModels: [],
      hiddenBuiltinModels: [],
      vilaoBaseUrl: 'https://api.vilao.ai/v1',
      vilaoApiKey: '',
      externalModels: [],
      slotProfileModel: '',
      profileType: 'gemini',
      profileBaseUrl: '',
      profileApiKey: '',
      profileModel: 'gemini-3.5-flash-lite',
      syncSheetUrl: '',
      gasBankingUrl: '',
      luchaoUrl: DEFAULTS.luchaoUrl,
      geminiUrl: DEFAULTS.geminiUrl,
      dambcStep2Cmd: DEFAULTS.dambcStep2Cmd,
      dambcUrlMigrated: false,
      geminiWidth: DEFAULTS.geminiWidth,
      geminiHeight: DEFAULTS.geminiHeight,
      claudeUrl: DEFAULTS.claudeUrl,
      claudeWidth: DEFAULTS.claudeWidth,
      claudeHeight: DEFAULTS.claudeHeight,
      businessWidth: DEFAULTS.businessWidth,
      businessHeight: DEFAULTS.businessHeight,
      aiSettingsUpdatedAt: 0
    });

    if (!data.dambcUrlMigrated) {
      const migPatch = { dambcUrlMigrated: true };
      if (!data.geminiUrl || data.geminiUrl.trim() === LEGACY_GEM_URL) {
        data.geminiUrl = DEFAULTS.geminiUrl;
        migPatch.geminiUrl = DEFAULTS.geminiUrl;
      }
      data.dambcUrlMigrated = true;
      chrome.storage.sync.set(migPatch).catch(() => {});
    }

    if (!skipRemoteSync) {
      data = await this._pullRemoteAiSettingsIfNewer(data);
    }
    const profCfg = this._resolveSlotConfig(data, 'slotProfileModel');

    return {
      apiKey: (data.geminiApiKey || '').trim(),
      model: data.geminiModel || 'gemini-3.7-flash',
      profileType: profCfg.type,
      profileBaseUrl: profCfg.baseUrl,
      profileApiKey: profCfg.apiKey,
      profileModel: profCfg.model,
      syncSheetUrl: (data.syncSheetUrl || '').trim(),
      luchaoUrl: (data.luchaoUrl || DEFAULTS.luchaoUrl).trim() || DEFAULTS.luchaoUrl,
      geminiUrl: (data.geminiUrl || DEFAULTS.geminiUrl).trim() || DEFAULTS.geminiUrl,
      dambcStep2Cmd: data.dambcStep2Cmd !== undefined ? String(data.dambcStep2Cmd).trim() : DEFAULTS.dambcStep2Cmd,
      geminiWidth: Number(data.geminiWidth) || DEFAULTS.geminiWidth,
      geminiHeight: Number(data.geminiHeight) || DEFAULTS.geminiHeight,
      claudeUrl: (data.claudeUrl || DEFAULTS.claudeUrl).trim() || DEFAULTS.claudeUrl,
      claudeWidth: Number(data.claudeWidth) || DEFAULTS.claudeWidth,
      claudeHeight: Number(data.claudeHeight) || DEFAULTS.claudeHeight,
      businessWidth: Number(data.businessWidth) || DEFAULTS.businessWidth,
      businessHeight: Number(data.businessHeight) || DEFAULTS.businessHeight
    };
  },

  async fetchSheet(syncSheetUrl, params) {
    if (!syncSheetUrl) return null;
    const url = syncSheetUrl + '?' + new URLSearchParams(params).toString();
    const maxAttempts = (params && params.action === 'save') ? 1 : 2;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 20000);
        const res = await fetch(url, { redirect: 'follow', signal: controller.signal });
        clearTimeout(timeoutId);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
      } catch (e) {
        console.warn(`[SA-BG] Lỗi kết nối Google Sheet (lần ${attempt}/${maxAttempts}):`, e.message);
        if (attempt < maxAttempts) await new Promise(r => setTimeout(r, 1000));
      }
    }
    return null;
  },

  async saveSheetPost(syncSheetUrl, { convId, customerName, profileText }) {
    if (!syncSheetUrl || !convId || !profileText) return null;
    const payload = JSON.stringify({
      action: 'save_profile',
      convId,
      customerName: customerName || '',
      data: profileText
    });
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 25000);
        const res = await fetch(syncSheetUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: payload,
          redirect: 'follow',
          signal: controller.signal
        });
        clearTimeout(timeoutId);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
      } catch (e) {
        console.warn(`[SA-BG] Lỗi POST Google Sheet (lần ${attempt}/2):`, e.message);
        if (attempt < 2) await new Promise(r => setTimeout(r, 1000));
      }
    }
    return null;
  },

  extractSheetContext(result) {
    if (!result || !result.success || !Array.isArray(result.data) || result.data.length === 0) {
      return { text: '', updatedAt: result?.updatedAt || '', items: [] };
    }
    const items = result.data.map(s => ({
      text: (typeof s === 'string' ? s : (s?.text || '')).trim(),
      time: (s && typeof s === 'object' && s.time) ? String(s.time) : ''
    })).filter(x => x.text);
    const updatedAt = result.updatedAt || (items[items.length - 1]?.time || '');
    const text = items.length === 1
      ? items[0].text
      : items.map((it, i) => `Quẻ trước #${i + 1}${it.time ? ` (${it.time})` : ''}: ${it.text}`).join('\n');
    return { text, updatedAt, items };
  },

  // Ưu tiên bản Hồ sơ local vừa tạo trong phiên -> nhanh & tránh mất hồ sơ khi Sheet lag; chưa có mới hỏi Sheet
  async getRawProfileLocalFirst(syncSheetUrl, convId, serial = '') {
    if (convId && serial) {
      try {
        const localKey = `sa_ctx_${convId}_${serial}`;
        const localRes = await chrome.storage.local.get([localKey]);
        const item = localRes?.[localKey];
        if (item && (!item.savedAt || Date.now() - item.savedAt <= LOCAL_TTL_MS)) {
          if ((item.type === 'ok' || item.type === 'fallback') && item.content) {
            return String(item.content).trim();
          }
          if (item.type === 'new_customer') {
            return '';
          }
        }
      } catch (e) {}
    }

    try {
      if (syncSheetUrl && convId) {
        const result = await this.fetchSheet(syncSheetUrl, { action: 'get', convId });
        const extracted = this.extractSheetContext(result);
        if (extracted.items.length > 0) {
          return extracted.items.map(x => x.text).join('\n\n').trim();
        }
      }
    } catch (e2) {}

    return '';
  },

  async callModel(modelName, apiKey, payload, timeoutMs = 120000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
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

  async callOpenAICompatible(baseUrl, modelName, apiKey, promptText, timeoutMs = 120000, systemPrompt = '', temperature = null, topP = null, withMeta = false) {
    if (!apiKey) throw new Error('Chưa cấu hình API Key cho provider này');
    if (!modelName) throw new Error('Chưa cấu hình tên Model');

    let cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
    cleanBase = cleanBase.replace(/\/chat\/completions$/i, '').replace(/\/+$/, '');
    if (!cleanBase) throw new Error('Chưa cấu hình Base URL cho provider này');
    const endpoint = `${cleanBase}/chat/completions`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const messages = [];
      if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
      messages.push({ role: 'user', content: promptText });

      const requestBody = { model: modelName, messages };
      if (typeof temperature === 'number' && !isNaN(temperature)) requestBody.temperature = temperature;
      if (typeof topP === 'number' && !isNaN(topP)) requestBody.top_p = topP;
      if (cleanBase.includes('z.ai') || cleanBase.includes('bigmodel')) {
        requestBody.thinking = { type: 'disabled' };
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
          'Accept-Language': 'en-US,en'
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        const errMsg = errData?.error?.message || `Error ${res.status}`;
        throw new Error(`[${modelName}] ${errMsg}`);
      }

      const json = await res.json();
      const text = (json.choices?.[0]?.message?.content || '').trim();
      if (!text) throw new Error(`[${modelName}] API trả về kết quả rỗng`);
      if (withMeta === true) {
        return { text, finishReason: json.choices?.[0]?.finish_reason || '' };
      }
      return text;
    } finally {
      clearTimeout(timeoutId);
    }
  }
};

// === BACKGROUND CONTEXT PROFILE SERVICE (GIỮ NGUYÊN 100% PROMPT & HỖ TRỢ GEMINI + API NGOÀI) ===
const bgContextService = {
  MAX_PAGES: 25,
  SKIP_PATTERNS: [
    "tập trung nghĩ về",
    "rút lấy 1 tờ tiền bất kỳ",
    "rút 1 tờ tiền bất kỳ",
    "hướng dẫn cách gieo khác",
    "không có tiền mặt thì",
    "mình gửi bạn giá các gói",
    "chọn gói xem và chuyển khoản",
    "nội dung ck:",
    "ok bạn, để mình xem",
    "bạn cân nhắc và tham khảo thông tin nhé",
    "khi nào bạn cần xem thêm vấn đề nào khác",
    "đã trả lời một quảng cáo",
    "xem ngay với giá chỉ 20k",
    "cần xem về vấn đề gì",
    "mình gửi bạn bảng giá",
    "bảng giá các gói dịch vụ",
    "bạn ơi, quẻ mình gieo rồi ấy",
    "bạn đợi mình chút"
  ],

  formatMsgTime(ts) {
    try {
      const d = new Date(Number(ts));
      if (isNaN(d.getTime())) return "";
      const p = n => String(n).padStart(2, '0');
      return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
    } catch {
      return "";
    }
  },

  async fetchSapoMessages(convId, token, tenant) {
    if (!convId || convId === 'default') throw new Error('Thiếu mã hội thoại Sapo');
    if (!token) throw new Error('Chưa bắt được Token Sapo');

    const headers = {
      'Content-Type': 'application/json',
      'X-Bizweb-App-Fpage-Token': token,
      'X-Sapo-Tenant': tenant || 'janet.mysapo.net'
    };

    const allMsgs = [];
    const seenIds = new Set();
    let lastTime = null;
    const userMeta = { name: '', gender: '' };
    let pagesFetched = 0;
    let lastAdded = 0;

    for (let page = 1; page <= this.MAX_PAGES; page++) {
      let url = `https://sapo-socials.sapoapps.vn/api/conversations/${encodeURIComponent(convId)}/messages?language=vi`;
      if (lastTime) url += `&last_time=${encodeURIComponent(lastTime)}`;

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);
      let res;
      try {
        res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
      } finally {
        clearTimeout(timeoutId);
      }

      if (!res.ok) throw new Error(`Lỗi tải tin nhắn Sapo (HTTP ${res.status})`);
      const data = await res.json();

      if (page === 1) {
        userMeta.name = data?.user?.name || data?.conversation?.account_name || '';
        userMeta.gender = data?.user?.gender || '';
      }

      const msgs = Array.isArray(data?.messages) ? data.messages : [];
      if (msgs.length === 0) break;

      pagesFetched = page;
      let added = 0;
      let oldestTs = Infinity;

      for (const m of msgs) {
        const ts = Number(m.channel_created_on || 0);
        if (ts > 0 && ts < oldestTs) oldestTs = ts;
        if (m.id && !seenIds.has(m.id)) {
          seenIds.add(m.id);
          allMsgs.push(m);
          added++;
        }
      }

      lastAdded = added;
      if (added === 0 || !Number.isFinite(oldestTs)) break;
      lastTime = oldestTs;
    }

    allMsgs.sort((a, b) => Number(a.channel_created_on || 0) - Number(b.channel_created_on || 0));
    const hitCap = (pagesFetched >= this.MAX_PAGES && lastAdded > 0);
    return { messages: allMsgs, userMeta, hitCap };
  },

  filterMessages(messages) {
    const filteredLines = [];
    for (const m of messages) {
      if (m.type !== 'text') continue;
      if (m.action === 'SEND_AUTOMATION_MESSAGE') continue;

      const txt = String(m.content || '').trim();
      if (!txt || txt.length <= 2) continue;

      const isShop = !!m.is_page_message;
      const lower = txt.toLowerCase();
      if (isShop && this.SKIP_PATTERNS.some(pat => lower.includes(pat))) continue;

      const dt = this.formatMsgTime(m.channel_created_on);
      const senderLabel = isShop ? 'THẦY (SHOP)' : 'KHÁCH';
      filteredLines.push(`${dt ? `[${dt}] ` : ''}${senderLabel}: ${txt}`);
    }
    return { filteredLines };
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

  async summarizeContext({ providerType = 'gemini', baseUrl = '', apiKey, model, customerName, gender, filteredLines }) {
    const useModel = model || 'gemini-3.5-flash-lite';
    if (providerType === 'openai_compatible') {
      if (!baseUrl) throw new Error('Chưa cấu hình Base URL cho Model Hồ sơ');
      if (!apiKey) throw new Error('Chưa cấu hình API Key cho Model Hồ sơ');
      if (!useModel) throw new Error('Chưa cấu hình tên Model Hồ sơ');
    } else {
      if (!apiKey) throw new Error('Chưa cấu hình Gemini API Key');
    }

    const systemPrompt = [
      'Bạn là trợ lý phân tích và lập hồ sơ khách hàng xem Kinh Dịch Lục Hào.',
      'Nhiệm vụ: Đọc dữ liệu hội thoại, tổng hợp thành 1 BẢN HỒ SƠ NGỮ CẢNH ĐẦY ĐỦ, CHÍNH XÁC TUYỆT ĐỐI.',
      '',
      'QUY TẮC BẮT BUỘC:',
      '1. Không bỏ sót bất kỳ thông tin cá nhân (tên, giới tính, tuổi/năm sinh), con số tiền bạc, mốc thời gian, tình tiết câu chuyện, tên quẻ, hào động, dụng thần, kết luận Cát/Hung và Ứng Kỳ nào.',
      '2. Bắt trọn cả những câu luận giải ngắn của Thầy (Shop) và toàn bộ phản hồi/diễn biến thực tế của khách sau khi xem quẻ.',
      '3. Chỉ dùng thông tin có trong dữ liệu, không tự suy diễn thêm; chỗ nào không có thì ghi "Chưa rõ". Nếu diễn biến mới khác trước, ghi nhận rõ quá trình thay đổi và chốt trạng thái mới nhất ở tin nhắn cuối cùng.',
      '4. Trình bày chi tiết, đầy đủ nhất đối với 5-7 lần xem gần nhất; các lần xem quá cũ (nếu có nhiều hơn) thì tóm lược ý chính và kết luận để tổng độ dài toàn bài không vượt quá 2.500 - 3.000 từ. Không viết lời chào mở đầu hay kết thúc.',
      '',
      'CẤU TRÚC BẢN HỒ SƠ:',
      '1. HỒ SƠ & THÔNG TIN CÁ NHÂN KHÁCH HÀNG:',
      '   - Tên khách, giới tính, tuổi/năm sinh, nghề nghiệp/hoàn cảnh và các đối tượng liên quan.',
      '2. LỊCH SỬ CÁC QUẺ ĐÃ XEM & DIỄN BIẾN THỰC TẾ THEO THỜI GIAN:',
      '   - Liệt kê theo từng lần xem (Ngày giờ -> Câu hỏi & Hoàn cảnh khách chia sẻ -> Quẻ & Luận giải/Kết luận/Ứng kỳ của Thầy -> Phản hồi/Diễn biến thực tế của khách sau đó).',
      '3. GHI CHÚ QUAN TRỌNG ĐỂ KHÔNG MÂU THUẪN KHI LUẬN QUẺ TIẾP THEO:',
      '   - Trạng thái sự việc hiện tại tính đến tin nhắn cuối cùng đang dừng ở đâu?',
      '   - Các kết luận và mốc Ứng Kỳ cốt lõi Thầy đã chốt mà lần luận tiếp theo phải giữ đúng mạch, tuyệt đối không mâu thuẫn.'
    ].join('\n');

    const genderLabel = gender === 'female' ? 'Nữ' : (gender === 'male' ? 'Nam' : (gender || 'Chưa rõ'));
    let userPrompt = `Khách hàng: ${customerName || 'Khách Hàng'} | Giới tính: ${genderLabel}\n`;
    userPrompt += `\n[LỊCH SỬ HỘI THOẠI TRÊN SAPO (Đã lọc ${filteredLines.length} tin nhắn cốt lõi)]:\n${filteredLines.join('\n')}`;

    const payload = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ parts: [{ text: userPrompt }] }]
    };

    let text = '';
    let finishReason = '';
    if (providerType === 'openai_compatible') {
      const aiMeta = await bgAiService.callOpenAICompatible(baseUrl, useModel, apiKey, userPrompt, 120000, systemPrompt, null, null, true);
      text = aiMeta.text;
      finishReason = aiMeta.finishReason || '';
    } else {
      const json = await bgAiService.callModel(useModel, apiKey, payload, 120000);
      text = (json?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
      finishReason = json?.candidates?.[0]?.finishReason || '';
    }
    if (!text || text.length < 20) throw new Error('AI trả về hồ sơ rỗng');
    const wordCount = this.countWords(text);
    const truncInfo = this.detectProfileTruncation(text, finishReason);
    return { text, wordCount, truncated: truncInfo.truncated, truncReason: truncInfo.reason, finishReason };
  },

  async runContextBuild({ serial, convId, customerName, sapoToken, tenant }) {
    bgStartKeepAlive();
    cleanupExpiredLocalStorage();
    const ctxKey = `sa_ctx_${convId}_${serial}`;
    const unlockKey = `sa_unlock_${convId}_${serial}`;
    const runKey = `sa_ctx_running_${convId}_${serial}`;

    const sendStatus = (msg) => {
      broadcastMessage({ action: 'CTX_STATUS', serial, convId, customerName, message: msg });
    };

    try {
      sendStatus('Đang tải lịch sử tin nhắn Sapo...');
      const settings = await bgAiService.getSettings();

      let sapoData;
      try {
        sapoData = await this.fetchSapoMessages(convId, sapoToken, tenant);
      } catch (msgErr) {
        const errMsg = msgErr?.message || 'Lỗi tải tin nhắn Sapo';
        await chrome.storage.local.set({
          [ctxKey]: { type: 'error_no_old', content: '', time: '', error: errMsg, convId, serial, savedAt: Date.now() },
          [unlockKey]: { unlockedAt: Date.now(), convId, serial }
        });
        await chrome.storage.local.remove(runKey);
        broadcastMessage({ action: 'CTX_DONE', serial, convId, status: 'error_no_old', content: '', time: '', error: errMsg, customerName });
        return;
      }

      const { messages, userMeta } = sapoData;
      const finalName = customerName || userMeta.name || 'Khách Hàng';
      const { filteredLines } = this.filterMessages(messages);

      if (filteredLines.length === 0) {
        await chrome.storage.local.set({
          [ctxKey]: { type: 'new_customer', content: '', time: '', convId, serial, savedAt: Date.now() },
          [unlockKey]: { unlockedAt: Date.now(), convId, serial }
        });
        await chrome.storage.local.remove(runKey);
        broadcastMessage({
          action: 'CTX_DONE', serial, convId, status: 'new_customer',
          rawCount: messages.length, filteredCount: 0, customerName: finalName
        });
        return;
      }

      const useModel = settings.profileModel || 'gemini-3.5-flash-lite';
      sendStatus(`Đã đọc ${messages.length} tin (lọc ${filteredLines.length} tin). Đang tổng hợp (${useModel})...`);

      try {
        const summaryRes = await this.summarizeContext({
          providerType: settings.profileType,
          baseUrl: settings.profileBaseUrl,
          apiKey: settings.profileApiKey,
          model: useModel,
          customerName: finalName,
          gender: userMeta.gender,
          filteredLines
        });
        const profileText = summaryRes.text;
        const wordCount = summaryRes.wordCount;
        const truncated = !!summaryRes.truncated;
        const truncReason = summaryRes.truncReason || '';

        sendStatus('Đang lưu hồ sơ lên Google Sheet...');
        const postRes = await bgAiService.saveSheetPost(settings.syncSheetUrl, {
          convId,
          customerName: finalName,
          profileText
        });
        const nowTime = (postRes && postRes.time) ? postRes.time : new Date().toLocaleString('vi-VN');
        const sheetSaved = !!(postRes && postRes.success);

        await chrome.storage.local.set({
          [ctxKey]: {
            type: 'ok', content: profileText, wordCount, truncated, truncReason,
            time: nowTime, sheetSaved, convId, serial, savedAt: Date.now()
          },
          [unlockKey]: { unlockedAt: Date.now(), convId, serial }
        });
        await chrome.storage.local.remove(runKey);
        broadcastMessage({
          action: 'CTX_DONE', serial, convId, status: 'ok', content: profileText,
          wordCount, truncated, truncReason, time: nowTime, sheetSaved,
          rawCount: messages.length, filteredCount: filteredLines.length, customerName: finalName
        });
      } catch (aiErr) {
        const errMsg = aiErr?.message || 'Lỗi AI tổng hợp hồ sơ';
        let oldText = '';
        let oldTime = '';
        try {
          if (settings.syncSheetUrl) {
            const oldRes = await bgAiService.fetchSheet(settings.syncSheetUrl, { action: 'get', convId });
            const extracted = bgAiService.extractSheetContext(oldRes);
            oldText = extracted.text;
            oldTime = extracted.updatedAt;
          }
        } catch (e2) {}

        if (oldText) {
          await chrome.storage.local.set({
            [ctxKey]: {
              type: 'fallback', content: oldText, wordCount: this.countWords(oldText),
              time: oldTime, error: errMsg, convId, serial, savedAt: Date.now()
            },
            [unlockKey]: { unlockedAt: Date.now(), convId, serial }
          });
          await chrome.storage.local.remove(runKey);
          broadcastMessage({
            action: 'CTX_DONE', serial, convId, status: 'fallback',
            content: oldText, time: oldTime, error: errMsg, customerName: finalName
          });
        } else {
          await chrome.storage.local.set({
            [ctxKey]: { type: 'error_no_old', content: '', time: '', error: errMsg, convId, serial, savedAt: Date.now() },
            [unlockKey]: { unlockedAt: Date.now(), convId, serial }
          });
          await chrome.storage.local.remove(runKey);
          broadcastMessage({
            action: 'CTX_DONE', serial, convId, status: 'error_no_old',
            content: '', time: '', error: errMsg, customerName: finalName
          });
        }
      }
    } finally {
      bgStopKeepAlive();
      disconnectKeepAlivePort('sa_keepalive_ctx_' + serial);
    }
  }
};

// === DAMBC GEMINI POPUP AUTOMATION SERVICE (Hàng đợi tối đa 3 popup song song) ===
const _activeDambcKeepAlives = new Set();

function acquireDambcKeepAlive(key) {
  if (!key || _activeDambcKeepAlives.has(key)) return;
  _activeDambcKeepAlives.add(key);
  bgStartKeepAlive();
}

function releaseDambcKeepAlive(jobId, serial) {
  if (jobId && _activeDambcKeepAlives.has(jobId)) {
    _activeDambcKeepAlives.delete(jobId);
    bgStopKeepAlive();
  }
  if (serial) {
    const qKey = 'queue_' + serial;
    if (_activeDambcKeepAlives.has(qKey)) {
      _activeDambcKeepAlives.delete(qKey);
      bgStopKeepAlive();
    }
    disconnectKeepAlivePort('sa_keepalive_dambc_' + serial);
    disconnectKeepAlivePort('sa_keepalive_' + serial);
  }
}

const bgDambcService = {
  async getJobs() {
    const data = await chrome.storage.session.get('dambcJobs');
    return data.dambcJobs || {};
  },

  async saveJobs(jobs) {
    await chrome.storage.session.set({ dambcJobs: jobs });
  },

  async getQueue() {
    const data = await chrome.storage.session.get('dambcQueue');
    return Array.isArray(data.dambcQueue) ? data.dambcQueue : [];
  },

  async saveQueue(queue) {
    await chrome.storage.session.set({ dambcQueue: queue });
  },

  // Dọn các popup chết / bị tắt bất ngờ trước khi đếm slot -> chống kẹt hàng đợi
  async pruneStaleJobsInPlace(jobs) {
    let changed = false;
    const now = Date.now();
    for (const [jId, job] of Object.entries(jobs)) {
      if (!job) {
        delete jobs[jId];
        changed = true;
        continue;
      }
      if (job.pendingLaunch) {
        if (now - (job.createdAt || 0) > 45000) {
          if (job.serial) chrome.storage.local.remove('sa_running_' + job.serial).catch(() => {});
          releaseDambcKeepAlive(jId, job.serial);
          delete jobs[jId];
          changed = true;
        }
        continue;
      }
      if (!job.windowId) {
        if (job.serial) chrome.storage.local.remove('sa_running_' + job.serial).catch(() => {});
        releaseDambcKeepAlive(jId, job.serial);
        delete jobs[jId];
        changed = true;
        continue;
      }
      try {
        await chrome.windows.get(job.windowId);
      } catch {
        if (job.serial) chrome.storage.local.remove('sa_running_' + job.serial).catch(() => {});
        releaseDambcKeepAlive(jId, job.serial);
        delete jobs[jId];
        changed = true;
      }
    }
    return changed;
  },

  async enqueueOrStartDambc(task) {
    const { serial, customerName = '', tz = '+07:00' } = task;
    let launchJobId = null;

    const result = await withJobsLock(async () => {
      const jobs = await this.getJobs();
      const queue = await this.getQueue();
      const pruned = await this.pruneStaleJobsInPlace(jobs);

      const isAlreadyActive = Object.values(jobs).some(j => j && j.serial === serial);
      const isAlreadyQueued = queue.some(q => q && q.serial === serial);
      if (isAlreadyActive || isAlreadyQueued) {
        if (pruned) await this.saveJobs(jobs);
        return { started: false, alreadyRunning: true };
      }

      const activeCount = Object.keys(jobs).length;
      if (activeCount >= MAX_CONCURRENT_DAMBC) {
        queue.push({ ...task, queuedAt: Date.now() });
        const pos = queue.length;
        await chrome.storage.local.set({
          ['sa_running_' + serial]: { startTime: Date.now(), customerName, triggerSource: 'dambc', tz, queuedPos: pos }
        });
        await chrome.storage.session.set({ dambcJobs: jobs, dambcQueue: queue });
        acquireDambcKeepAlive('queue_' + serial);
        broadcastMessage({
          action: 'AI_QUE_STATUS',
          serial,
          customerName,
          triggerSource: 'dambc',
          queuePosition: pos,
          message: `Đang xếp hàng (#${pos} — tối đa ${MAX_CONCURRENT_DAMBC} popup song song)...`
        });
        return { started: true, queued: true, position: pos };
      }

      await chrome.storage.local.set({
        ['sa_running_' + serial]: { startTime: Date.now(), customerName, triggerSource: 'dambc', tz, queuedPos: 0 }
      });

      launchJobId = `dambc_${serial}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      jobs[launchJobId] = {
        jobId: launchJobId,
        serial,
        conversationId: task.conversationId || 'default',
        customerName,
        sapoUrl: task.sapoUrl || '',
        windowId: null,
        tabId: null,
        fullPrompt: '',
        step2Cmd: '',
        luanText: '',
        claimed: false,
        closingByExt: false,
        pendingLaunch: true,
        createdAt: Date.now()
      };
      await chrome.storage.session.set({ dambcJobs: jobs, dambcQueue: queue });
      return { started: true, queued: false, jobId: launchJobId };
    });

    if (result.started && !result.queued && launchJobId) {
      this._launchReservedJob(launchJobId, task);
    }
    return result;
  },

  async processNextInQueue() {
    const toLaunch = [];
    const remainingForBroadcast = [];

    await withJobsLock(async () => {
      const jobs = await this.getJobs();
      const queue = await this.getQueue();
      const pruned = await this.pruneStaleJobsInPlace(jobs);
      let queueChanged = false;

      while (Object.keys(jobs).length < MAX_CONCURRENT_DAMBC && queue.length > 0) {
        const nextTask = queue.shift();
        queueChanged = true;
        if (!nextTask || !nextTask.serial) continue;
        if (Object.values(jobs).some(j => j && j.serial === nextTask.serial)) continue;

        const jobId = `dambc_${nextTask.serial}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
        jobs[jobId] = {
          jobId,
          serial: nextTask.serial,
          conversationId: nextTask.conversationId || 'default',
          customerName: nextTask.customerName || '',
          sapoUrl: nextTask.sapoUrl || '',
          windowId: null,
          tabId: null,
          fullPrompt: '',
          step2Cmd: '',
          luanText: '',
          claimed: false,
          closingByExt: false,
          pendingLaunch: true,
          createdAt: Date.now()
        };
        toLaunch.push({ jobId, task: nextTask });
      }

      if (pruned || queueChanged) {
        await chrome.storage.session.set({ dambcJobs: jobs, dambcQueue: queue });
      }
      if (queueChanged && queue.length > 0) {
        queue.forEach((item, idx) => {
          remainingForBroadcast.push({
            serial: item.serial,
            customerName: item.customerName || '',
            position: idx + 1
          });
        });
      }
    });

    for (const r of remainingForBroadcast) {
      chrome.storage.local.get(['sa_running_' + r.serial], (d) => {
        const cur = d?.['sa_running_' + r.serial];
        if (cur) chrome.storage.local.set({ ['sa_running_' + r.serial]: { ...cur, queuedPos: r.position } });
      });
      broadcastMessage({
        action: 'AI_QUE_STATUS',
        serial: r.serial,
        customerName: r.customerName,
        triggerSource: 'dambc',
        queuePosition: r.position,
        message: `Đang xếp hàng (#${r.position} — tối đa ${MAX_CONCURRENT_DAMBC} popup song song)...`
      });
    }

    for (const item of toLaunch) {
      this._launchReservedJob(item.jobId, item.task);
    }
  },

  async _launchReservedJob(jobId, task) {
    const { serial, date, tz = '+07:00', question = '', customerName = '', conversationId = 'default', sapoWindowId = null } = task;
    const sendStatus = (message) => {
      broadcastMessage({ action: 'AI_QUE_STATUS', serial, customerName, triggerSource: 'dambc', queuePosition: 0, message });
    };

    chrome.storage.local.set({
      ['sa_running_' + serial]: { startTime: Date.now(), customerName, triggerSource: 'dambc', tz, queuedPos: 0 }
    }).catch(() => {});

    acquireDambcKeepAlive(jobId);
    const qKey = 'queue_' + serial;
    if (_activeDambcKeepAlives.has(qKey)) {
      _activeDambcKeepAlives.delete(qKey);
      bgStopKeepAlive();
    }

    try {
      // Bỏ bước đồng bộ API Key từ Mobile vì DAMBC mở web Gemini (không cần API Key -> tiết kiệm tới 3.5s)
      const settings = await bgAiService.getSettings({ skipRemoteSync: true });
      const base = settings.luchaoUrl || DEFAULTS.luchaoUrl;
      const baseUrl = base.endsWith('/') ? base : base + '/';

      sendStatus('Đang tải dữ liệu quẻ & hồ sơ...');

      // 1 & 2. Chạy song song API Lập quẻ + lấy Hồ sơ ngữ cảnh (local-first, chưa có mới hỏi Sheet)
      let apiUrl = `${baseUrl}api/lap-que?serial=${encodeURIComponent(serial)}`;
      if (tz) apiUrl += `&tz=${encodeURIComponent(tz)}`;
      if (date) {
        const p = n => String(n).padStart(2, '0');
        apiUrl += `&sa_date=${date.year}-${p(date.month)}-${p(date.day)}&sa_hour=${date.hour}&sa_minute=${date.min}`;
      }

      const fetchLapQue = async () => {
        const cLapQue = new AbortController();
        const tLapQue = setTimeout(() => cLapQue.abort(), 15000);
        let lapQueRes;
        try {
          lapQueRes = await fetch(apiUrl, { signal: cLapQue.signal });
        } finally {
          clearTimeout(tLapQue);
        }
        if (!lapQueRes.ok) throw new Error(`Lỗi kết nối Lập quẻ (${lapQueRes.status})`);
        const data = await lapQueRes.json();
        if (!data.success || !data.copyText) {
          throw new Error(data.error || 'Không thể lập quẻ.');
        }
        return data;
      };

      const [lapQueData, rawProfileText] = await Promise.all([
        fetchLapQue(),
        bgAiService.getRawProfileLocalFirst(settings.syncSheetUrl, conversationId, serial)
      ]);

      // 3. Ghép nguyên văn: copyText + Câu hỏi + Hồ sơ
      let fullPrompt = String(lapQueData.copyText);
      const cleanQ = String(question || '').trim();
      if (cleanQ) fullPrompt += ' ' + cleanQ;
      if (rawProfileText) fullPrompt += `\n---\n${rawProfileText}`;

      // 4. Mở Popup Gemini HIỆN LÊN BÌNH THƯỜNG (focused: true) giống popup cũ, đặt lệch nếu nhiều khách
      const popupW = Math.round(settings.geminiWidth || DEFAULTS.geminiWidth);
      const popupH = Math.round(settings.geminiHeight || DEFAULTS.geminiHeight);
      let left;
      let top;

      const existingJobs = await this.getJobs();
      const activeCount = Math.max(0, Object.keys(existingJobs).length - 1);
      const stagger = (activeCount % 5) * 35;

      if (sapoWindowId) {
        try {
          const sapoWin = await chrome.windows.get(sapoWindowId);
          // Bỏ qua tọa độ ảo (-32000) khi cửa sổ Sapo đang bị thu nhỏ xuống taskbar
          if (
            sapoWin &&
            sapoWin.state !== 'minimized' &&
            sapoWin.left !== undefined && sapoWin.top !== undefined &&
            sapoWin.left > -10000 && sapoWin.top > -10000 &&
            sapoWin.width > 100
          ) {
            left = Math.round(sapoWin.left + Math.max(20, (sapoWin.width - popupW) / 2) + stagger);
            top = Math.round(sapoWin.top + 50 + stagger);
          }
        } catch (e) {}
      }

      const winOptions = {
        url: settings.geminiUrl || DEFAULTS.geminiUrl,
        type: 'popup',
        width: popupW,
        height: popupH,
        focused: false,
        state: 'normal'
      };
      if (left !== undefined && top !== undefined) {
        winOptions.left = left;
        winOptions.top = top;
      }

      sendStatus('Đang mở Popup Gemini DAMBC...');

      const newWin = await chrome.windows.create(winOptions);
      if (!newWin || !newWin.id) {
        throw new Error('Không mở được cửa sổ Popup Gemini');
      }

      const tabId = (newWin.tabs && newWin.tabs[0] && newWin.tabs[0].id) ? newWin.tabs[0].id : null;
      if (tabId) {
        chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {});
      }

      await withJobsLock(async () => {
        const jobs = await this.getJobs();
        jobs[jobId] = {
          jobId,
          serial,
          conversationId,
          customerName,
          windowId: newWin.id,
          tabId,
          fullPrompt,
          step2Cmd: settings.dambcStep2Cmd,
          luanText: '',
          claimed: false,
          closingByExt: false,
          pendingLaunch: false,
          createdAt: Date.now()
        };
        await this.saveJobs(jobs);
      });
    } catch (err) {
      console.error('[SA-BG] Lỗi _launchReservedJob:', err);
      await withJobsLock(async () => {
        const jobs = await this.getJobs();
        if (jobs[jobId]) {
          delete jobs[jobId];
          await this.saveJobs(jobs);
        }
      });
      await chrome.storage.local.remove('sa_running_' + serial).catch(() => {});
      releaseDambcKeepAlive(jobId, serial);
      broadcastMessage({
        action: 'AI_QUE_FAILED',
        serial,
        conversationId,
        error: err?.message || 'Lỗi không xác định',
        customerName,
        triggerSource: 'dambc'
      });
      this.processNextInQueue().catch(() => {});
    }
  },

  async claimJob(sender) {
    const senderTabId = sender?.tab?.id || null;
    const senderWinId = sender?.tab?.windowId || null;
    if (!senderTabId && !senderWinId) return { claimed: false };

    return withJobsLock(async () => {
      const jobs = await this.getJobs();
      let matched = null;
      let hasPending = false;
      for (const job of Object.values(jobs)) {
        if (!job || job.claimed) continue;
        if (job.pendingLaunch || !job.fullPrompt) {
          hasPending = true;
          continue;
        }
        if ((senderTabId && job.tabId === senderTabId) || (senderWinId && job.windowId === senderWinId)) {
          matched = job;
          break;
        }
      }
      if (!matched) return { claimed: false, retry: hasPending };

      matched.claimed = true;
      if (senderTabId) matched.tabId = senderTabId;
      await this.saveJobs(jobs);
      return {
        claimed: true,
        job: {
          jobId: matched.jobId,
          serial: matched.serial,
          fullPrompt: matched.fullPrompt,
          step2Cmd: matched.step2Cmd
        }
      };
    });
  },

  async handleStatus({ jobId, serial, message }) {
    const jobs = await this.getJobs();
    const job = jobs[jobId];
    broadcastMessage({
      action: 'AI_QUE_STATUS',
      serial: job?.serial || serial,
      customerName: job?.customerName || '',
      triggerSource: 'dambc',
      message
    });
  },

  async handleStep1Done({ jobId, luanText }) {
    await withJobsLock(async () => {
      const jobs = await this.getJobs();
      const job = jobs[jobId];
      if (job) {
        job.luanText = String(luanText || '');
        await this.saveJobs(jobs);
      }
    });
  },

  async handleCompleted({ jobId, serial, content, rawContent }, sender = null) {
    let job = null;
    await withJobsLock(async () => {
      const jobs = await this.getJobs();
      job = jobs[jobId] || null;
      if (job) {
        job.closingByExt = true;
        delete jobs[jobId];
        await this.saveJobs(jobs);
      }
    });

    const useSerial = job?.serial || serial;
    const convId = job?.conversationId || 'default';
    const customerName = job?.customerName || '';

    const resKey = `sa_res_dambc_${useSerial}`;
    await chrome.storage.local.set({
      [resKey]: JSON.stringify({
        type: 'business',
        content,
        rawContent: rawContent || content,
        model: 'DAMBC',
        triggerSource: 'dambc',
        savedAt: Date.now()
      })
    });
    await chrome.storage.local.remove('sa_running_' + useSerial);

    const targetWinId = job?.windowId || sender?.tab?.windowId || null;
    const targetTabId = job?.tabId || sender?.tab?.id || null;
    if (targetWinId) {
      chrome.windows.remove(targetWinId).catch(() => {
        if (targetTabId) chrome.tabs.remove(targetTabId).catch(() => {});
      });
    } else if (targetTabId) {
      chrome.tabs.remove(targetTabId).catch(() => {});
    }

    releaseDambcKeepAlive(jobId, useSerial);

    broadcastMessage({
      action: 'AI_QUE_COMPLETED',
      serial: useSerial,
      conversationId: convId,
      type: 'business',
      content,
      customerName,
      model: 'DAMBC',
      triggerSource: 'dambc'
    });
    recordDambcDone(job, { serial: useSerial, customerName });

    // Mở lượt khách tiếp theo trong hàng đợi (nếu có)
    this.processNextInQueue().catch(() => {});
  },

  async handleFailed({ jobId, serial, error }) {
    let job = null;
    await withJobsLock(async () => {
      const jobs = await this.getJobs();
      job = jobs[jobId] || null;
      if (job) {
        delete jobs[jobId];
        await this.saveJobs(jobs);
      }
    });

    const useSerial = job?.serial || serial;
    const convId = job?.conversationId || 'default';
    const customerName = job?.customerName || '';

    await chrome.storage.local.remove('sa_running_' + useSerial);
    releaseDambcKeepAlive(jobId, useSerial);

    // Giữ nguyên cửa sổ Gemini để anh xem lỗi / xử lý tay
    const resKey = `sa_res_dambc_${useSerial}`;
    if (job && job.luanText) {
      // Fallback xanh lá -> Copy bài Bước 1 & mở Claude như v1
      await chrome.storage.local.set({
        [resKey]: JSON.stringify({
          type: 'claude',
          content: job.luanText,
          model: 'DAMBC (Bước 1)',
          triggerSource: 'dambc',
          savedAt: Date.now()
        })
      });
      broadcastMessage({
        action: 'AI_QUE_COMPLETED',
        serial: useSerial,
        conversationId: convId,
        type: 'claude',
        content: job.luanText,
        customerName,
        model: 'DAMBC (Bước 1)',
        error,
        triggerSource: 'dambc'
      });
      recordDambcDone(job);
    } else if (job && job.fullPrompt) {
      // Fallback cam -> Copy nguyên văn Quẻ + Câu hỏi + Hồ sơ & mở Gemini
      await chrome.storage.local.set({
        [resKey]: JSON.stringify({
          type: 'gemini',
          content: job.fullPrompt,
          model: 'DAMBC',
          triggerSource: 'dambc',
          savedAt: Date.now()
        })
      });
      broadcastMessage({
        action: 'AI_QUE_COMPLETED',
        serial: useSerial,
        conversationId: convId,
        type: 'gemini',
        content: job.fullPrompt,
        customerName,
        model: 'DAMBC',
        error,
        triggerSource: 'dambc'
      });
      recordDambcDone(job);
    } else {
      broadcastMessage({
        action: 'AI_QUE_FAILED',
        serial: useSerial,
        conversationId: convId,
        error: error || 'Lỗi tự động hóa Gemini',
        customerName,
        triggerSource: 'dambc'
      });
    }

    // Nhả slot cho khách tiếp theo trong hàng đợi
    this.processNextInQueue().catch(() => {});
  },

  async handleWindowRemoved(windowId) {
    let removedJob = null;
    await withJobsLock(async () => {
      const jobs = await this.getJobs();
      for (const [jId, job] of Object.entries(jobs)) {
        if (job && job.windowId === windowId) {
          removedJob = job;
          delete jobs[jId];
          await this.saveJobs(jobs);
          break;
        }
      }
    });

    if (!removedJob || removedJob.closingByExt) return false;

    const useSerial = removedJob.serial;
    await chrome.storage.local.remove('sa_running_' + useSerial);
    releaseDambcKeepAlive(removedJob.jobId, useSerial);

    if (removedJob.luanText) {
      const resKey = `sa_res_dambc_${useSerial}`;
      await chrome.storage.local.set({
        [resKey]: JSON.stringify({
          type: 'claude',
          content: removedJob.luanText,
          model: 'DAMBC (Bước 1)',
          triggerSource: 'dambc',
          savedAt: Date.now()
        })
      });
      broadcastMessage({
        action: 'AI_QUE_COMPLETED',
        serial: useSerial,
        conversationId: removedJob.conversationId,
        type: 'claude',
        content: removedJob.luanText,
        customerName: removedJob.customerName,
        model: 'DAMBC (Bước 1)',
        error: 'Cửa sổ Gemini đã đóng sau Bước 1',
        triggerSource: 'dambc'
      });
      recordDambcDone(removedJob);
    } else {
      broadcastMessage({
        action: 'AI_QUE_FAILED',
        serial: useSerial,
        conversationId: removedJob.conversationId,
        error: 'Cửa sổ Gemini đã bị đóng trước khi luận xong',
        customerName: removedJob.customerName,
        triggerSource: 'dambc'
      });
    }

    // Nhả slot cho khách tiếp theo trong hàng đợi
    this.processNextInQueue().catch(() => {});
    return true;
  },

  async focusDambcPopup(serial) {
    if (!serial) return { ok: false, status: 'not_found' };
    const jobs = await this.getJobs();
    for (const job of Object.values(jobs)) {
      if (!job || job.serial !== serial) continue;
      if (job.windowId) {
        try {
          await chrome.windows.update(job.windowId, { focused: true, state: 'normal', drawAttention: true });
          if (job.tabId) chrome.tabs.update(job.tabId, { active: true }).catch(() => {});
          return { ok: true, status: 'focused' };
        } catch (e) {
          // Cửa sổ đã đóng -> dọn slot và thử gọi hàng đợi
          this.handleWindowRemoved(job.windowId).catch(() => {});
          return { ok: false, status: 'closed' };
        }
      }
      if (job.pendingLaunch) return { ok: true, status: 'launching' };
    }

    const queue = await this.getQueue();
    const idx = queue.findIndex(q => q && q.serial === serial);
    if (idx !== -1) {
      return { ok: true, status: 'queued', position: idx + 1 };
    }
    return { ok: false, status: 'not_found' };
  }
};

// === MESSAGE HANDLER ===
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'dambcDoneJump') {
    const conversationId = String(msg.conversationId || '').trim();
    const tabId = sender?.tab?.id || null;
    const tabUrl = sender?.tab?.url || '';
    if (!conversationId) { sendResponse({ ok: false }); return true; }
    (async () => {
      const data = await chrome.storage.local.get(DAMBC_DONE_KEY);
      const list = Array.isArray(data[DAMBC_DONE_KEY]) ? data[DAMBC_DONE_KEY] : [];
      const entry = list.find(it => it && it.conversationId === conversationId) || {};
      await removeDambcDone(conversationId);
      if (!msg.alreadyHere && tabId) jumpSapoTabToConversation(tabId, tabUrl, conversationId, entry.sapoUrl || '');
      sendResponse({ ok: true });
    })().catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.action === 'focusDambcPopup') {
    bgDambcService.focusDambcPopup(msg.serial)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, status: 'error' }));
    return true;
  }

  if (msg.action === 'startDambc') {
    const { serial, date, tz = '+07:00', question = '', customerName = '', conversationId = 'default' } = msg;
    cleanupExpiredLocalStorage();

    const sapoWindowId = sender?.tab?.windowId || null;
    const sapoTabId = sender?.tab?.id || null;
    const sapoUrl = sender?.tab?.url || '';
    bgDambcService.enqueueOrStartDambc({ serial, date, tz, question, customerName, conversationId, sapoWindowId, sapoTabId, sapoUrl })
      .then((res) => sendResponse(res))
      .catch((err) => {
        console.error('[SA-BG] Lỗi startDambc:', err);
        chrome.storage.local.remove('sa_running_' + serial).catch(() => {});
        disconnectKeepAlivePort('sa_keepalive_' + serial);
        broadcastMessage({
          action: 'AI_QUE_FAILED',
          serial,
          conversationId,
          error: err?.message || 'Lỗi không xác định',
          customerName,
          triggerSource: 'dambc'
        });
        sendResponse({ started: false, error: err?.message || 'Lỗi không xác định' });
      });
    return true;
  }

  if (msg.action === 'DAMBC_CLAIM_JOB') {
    bgDambcService.claimJob(sender).then(sendResponse).catch(() => sendResponse({ claimed: false }));
    return true;
  }

  if (msg.action === 'DAMBC_STATUS') {
    bgDambcService.handleStatus(msg).then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.action === 'DAMBC_STEP1_DONE') {
    bgDambcService.handleStep1Done(msg).then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.action === 'DAMBC_COMPLETED') {
    bgDambcService.handleCompleted(msg, sender).then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.action === 'DAMBC_FAILED') {
    bgDambcService.handleFailed(msg).then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.action === 'startContextBuild') {
    const { serial, convId, customerName, sapoToken, tenant } = msg;
    const ctxTaskKey = `${convId}_${serial}`;
    if (_runningCtxTasks.has(ctxTaskKey)) {
      sendResponse({ started: false, alreadyRunning: true });
      return true;
    }
    _runningCtxTasks.add(ctxTaskKey);
    const runKey = `sa_ctx_running_${convId}_${serial}`;
    chrome.storage.local.set({
      [runKey]: { startTime: Date.now(), customerName: customerName || '', convId, serial }
    });

    bgContextService.runContextBuild({ serial, convId, customerName, sapoToken, tenant })
      .catch((err) => {
        console.error('[SA-BG] Lỗi chạy task Hồ sơ ngữ cảnh:', err);
        chrome.storage.local.remove(runKey);
        chrome.storage.local.set({
          [`sa_unlock_${convId}_${serial}`]: { unlockedAt: Date.now(), convId, serial }
        });
        broadcastMessage({
          action: 'CTX_DONE', serial, convId, status: 'error_no_old',
          error: err?.message || 'Lỗi không xác định', customerName
        });
      })
      .finally(() => _runningCtxTasks.delete(ctxTaskKey));

    sendResponse({ started: true });
    return true;
  }

  if (msg.action === 'getContextMeta') {
    const convId = msg.convId;
    if (!convId || convId === 'default') {
      sendResponse({ success: true, hasContext: false, updatedAt: '' });
      return true;
    }
    (async () => {
      try {
        const settings = await bgAiService.getSettings();
        if (!settings.syncSheetUrl) {
          sendResponse({ success: true, hasContext: false, updatedAt: '' });
          return;
        }
        const res = await bgAiService.fetchSheet(settings.syncSheetUrl, { action: 'get', convId });
        const extracted = bgAiService.extractSheetContext(res);
        sendResponse({ success: true, hasContext: extracted.items.length > 0, updatedAt: extracted.updatedAt || '' });
      } catch (e) {
        sendResponse({ success: false, hasContext: false, updatedAt: '' });
      }
    })();
    return true;
  }

  if (msg.action === 'closePopup' && sender.tab && sender.tab.windowId) {
    chrome.windows.remove(sender.tab.windowId).catch(() => {});
    return;
  }

  if (msg.action === 'openBusinessChat') {
    const sapoTabId = sender.tab ? sender.tab.id : null;
    if (sapoTabId) {
      chrome.scripting.executeScript({
        target: { tabId: sapoTabId, allFrames: true },
        world: 'MAIN',
        func: () => {
          let attempts = 0;
          const timer = setInterval(() => {
            attempts++;
            const btns = document.querySelectorAll('span.direct-messenger-fb');
            const btn = Array.from(btns).find(b => b.offsetWidth > 0 && b.offsetHeight > 0);
            if (btn) {
              clearInterval(timer);
              try {
                if (window.top && window.top.__saFbClickLock && Date.now() - window.top.__saFbClickLock < 2500) return;
                if (window.top) window.top.__saFbClickLock = Date.now();
              } catch (e) {
                if (window.__saFbClickLock && Date.now() - window.__saFbClickLock < 2500) return;
                window.__saFbClickLock = Date.now();
              }
              btn.scrollIntoView({ block: 'center', behavior: 'instant' });
              const key = Object.keys(btn).find(k => k.startsWith('__reactProps$') || k.startsWith('__reactEventHandlers$'));
              let reactClicked = false;
              if (key && btn[key] && typeof btn[key].onClick === 'function') {
                try {
                  btn[key].onClick({ preventDefault: () => {}, stopPropagation: () => {}, nativeEvent: new MouseEvent('click', { bubbles: true }) });
                  reactClicked = true;
                } catch (e) {}
              }
              if (!reactClicked) btn.click();
            } else if (attempts > 12) {
              clearInterval(timer);
            }
          }, 300);
        }
      }).catch(err => console.error('Lỗi executeScript click FB:', err));
    }
    return;
  }

  // Mở Gemini thủ công (khi nút Copy cam fallback) — KHÔNG gắn dambcJobs, KHÔNG bật Claude khi đóng
  if (msg.action === 'openGeminiManualPopup') {
    const sapoWindowId = sender?.tab?.windowId || null;
    bgAiService.getSettings().then((settings) => {
      const options = {
        url: settings.geminiUrl || DEFAULTS.geminiUrl,
        type: 'popup',
        width: Math.round(settings.geminiWidth || DEFAULTS.geminiWidth),
        height: Math.round(settings.geminiHeight || DEFAULTS.geminiHeight),
        focused: true
      };
      if (sapoWindowId) {
        chrome.windows.get(sapoWindowId, (win) => {
          if (!chrome.runtime.lastError && win && win.left !== undefined && win.top !== undefined) {
            options.left = Math.round(win.left + (win.width / 2) - (options.width / 2));
            options.top = Math.round(win.top + 50);
          }
          chrome.windows.create(options);
        });
      } else {
        chrome.windows.create(options);
      }
    });
    return;
  }

  // Mở Claude trực tiếp (Fallback xanh lá khi Bước 2 lỗi/tắt giữa chừng — đóng Claude tự về Sapo & mở Business)
  if (msg.action === 'openClaudeDirectPopup') {
    const sapoUrl = sender.tab ? sender.tab.url : null;
    const sapoTabId = sender.tab ? sender.tab.id : null;
    const sapoWindowId = sender.tab ? sender.tab.windowId : null;
    const conversationId = msg.conversationId || 'default';
    if (!sapoUrl) return;

    chrome.storage.sync.get(DEFAULTS, (settings) => {
      chrome.storage.session.get('claudeSessions', (data) => {
        const sessions = data.claudeSessions || {};
        const existingSession = sessions[conversationId];
        const options = {
          url: settings.claudeUrl,
          type: 'popup',
          width: Math.round(settings.claudeWidth || DEFAULTS.claudeWidth),
          height: Math.round(settings.claudeHeight || DEFAULTS.claudeHeight),
          focused: true
        };

        const openOrFocusClaude = () => {
          if (existingSession && existingSession.windowId) {
            chrome.windows.get(existingSession.windowId, (win) => {
              if (chrome.runtime.lastError || !win) {
                chrome.windows.create(options, (newWin) => {
                  if (chrome.runtime.lastError || !newWin) return;
                  sessions[conversationId] = { windowId: newWin.id, tabId: sapoTabId, sapoWindowId, url: sapoUrl };
                  chrome.storage.session.set({ claudeSessions: sessions });
                });
              } else {
                chrome.windows.update(existingSession.windowId, { focused: true, drawAttention: true });
              }
            });
          } else {
            chrome.windows.create(options, (newWin) => {
              if (chrome.runtime.lastError || !newWin) return;
              sessions[conversationId] = { windowId: newWin.id, tabId: sapoTabId, sapoWindowId, url: sapoUrl };
              chrome.storage.session.set({ claudeSessions: sessions });
            });
          }
        };

        if (sapoWindowId) {
          chrome.windows.get(sapoWindowId, (win) => {
            if (!chrome.runtime.lastError && win && win.left !== undefined && win.top !== undefined) {
              options.left = Math.round(win.left + (win.width / 2) - (options.width / 2));
              options.top = Math.round(win.top + 50);
            }
            openOrFocusClaude();
          });
        } else {
          openOrFocusClaude();
        }
      });
    });
  }
});

// === WINDOW CLOSE HANDLER ===
chrome.windows.onRemoved.addListener(async function(windowId) {
  // 1. Business Popup đóng -> quay về Sapo & khôi phục URL
  const popupWindows = await getPopupWindows();
  const allPopupIds = Object.values(popupWindows).map(d => d.windowId);
  if (allPopupIds.includes(windowId)) {
    const removedData = await removePopupWindowByWindowId(windowId);
    chrome.tabs.query({ url: '*://*.mysapo.net/*' }, function(tabs) {
      if (tabs && tabs.length > 0) {
        const sapoTab = tabs[0];
        chrome.windows.update(sapoTab.windowId, { focused: true }).catch(() => {});
        chrome.tabs.update(sapoTab.id, { active: true }).catch(() => {});

        if (removedData && removedData.sapoUrl && sapoTab.url !== removedData.sapoUrl) {
          chrome.scripting.executeScript({
            target: { tabId: sapoTab.id },
            func: (targetUrl) => {
              try {
                const path = new URL(targetUrl).pathname + new URL(targetUrl).search;
                const link = document.querySelector(`a[href="${path}"], a[href$="${path}"]`);
                if (link) {
                  link.click();
                } else {
                  window.history.pushState(null, '', targetUrl);
                  window.dispatchEvent(new PopStateEvent('popstate'));
                  setTimeout(() => {
                    if (window.location.href !== targetUrl) window.location.href = targetUrl;
                  }, 100);
                }
              } catch (e) {
                window.location.href = targetUrl;
              }
            },
            args: [removedData.sapoUrl]
          }).catch(() => {});
        }
      }
    });
    return;
  }

  // 2. Claude Popup đóng -> quay về Sapo, khôi phục URL & tự bấm nút Facebook Messenger (như v1)
  const claudeData = await chrome.storage.session.get(['claudeSessions']);
  const claudeSessions = claudeData.claudeSessions || {};
  let claudeContext = null;
  let closedClaudeKey = null;

  for (const key in claudeSessions) {
    if (claudeSessions[key].windowId === windowId) {
      closedClaudeKey = key;
      claudeContext = claudeSessions[key];
      break;
    }
  }

  if (claudeContext) {
    delete claudeSessions[closedClaudeKey];
    await chrome.storage.session.set({ claudeSessions });

    if (claudeContext.tabId) {
      chrome.windows.update(claudeContext.sapoWindowId, { focused: true }).catch(() => {});
      chrome.tabs.update(claudeContext.tabId, { active: true }).catch(() => {});

      chrome.scripting.executeScript({
        target: { tabId: claudeContext.tabId },
        args: [claudeContext.url],
        func: (targetUrl) => {
          if (targetUrl && window.location.href !== targetUrl) {
            try {
              const path = new URL(targetUrl).pathname + new URL(targetUrl).search;
              const link = document.querySelector(`a[href="${path}"], a[href$="${path}"]`);
              if (link) {
                link.click();
              } else {
                window.history.pushState(null, '', targetUrl);
                window.dispatchEvent(new PopStateEvent('popstate'));
              }
              return true;
            } catch (e) {}
          }
          return false;
        }
      }).then((results) => {
        const didNavigate = results && results[0] && results[0].result;
        const waitTime = didNavigate ? 2000 : 300;
        setTimeout(() => {
          chrome.scripting.executeScript({
            target: { tabId: claudeContext.tabId, allFrames: true },
            world: 'MAIN',
            func: () => {
              let attempts = 0;
              const timer = setInterval(() => {
                attempts++;
                const btns = document.querySelectorAll('span.direct-messenger-fb');
                const btn = Array.from(btns).find(b => b.offsetWidth > 0 && b.offsetHeight > 0);
                if (btn) {
                  clearInterval(timer);
                  try {
                    if (window.top && window.top.__saFbClickLock && Date.now() - window.top.__saFbClickLock < 2500) return;
                    if (window.top) window.top.__saFbClickLock = Date.now();
                  } catch (e) {
                    if (window.__saFbClickLock && Date.now() - window.__saFbClickLock < 2500) return;
                    window.__saFbClickLock = Date.now();
                  }
                  btn.scrollIntoView({ block: 'center', behavior: 'instant' });
                  const key = Object.keys(btn).find(k => k.startsWith('__reactProps$') || k.startsWith('__reactEventHandlers$'));
                  let reactClicked = false;
                  if (key && btn[key] && typeof btn[key].onClick === 'function') {
                    try {
                      btn[key].onClick({ preventDefault: () => {}, stopPropagation: () => {}, nativeEvent: new MouseEvent('click', { bubbles: true }) });
                      reactClicked = true;
                    } catch (e) {}
                  }
                  if (!reactClicked) btn.click();
                } else if (attempts > 15) {
                  clearInterval(timer);
                }
              }, 500);
            }
          }).catch(() => {});
        }, waitTime);
      }).catch(() => {});
    }
    return;
  }

  // 3. DAMBC Popup đóng giữa chừng -> giữ Bước 1 (xanh lá) hoặc nhả nút về DAMBC
  await bgDambcService.handleWindowRemoved(windowId);
});
