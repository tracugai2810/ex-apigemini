// options.js — Kho Model AI dùng chung & Đồng bộ 2 chiều PC <-> Mobile

const BUILTIN_MODELS = [
  { value: 'gemini-3.7-flash', label: 'Gemini 3.7 Flash — Mới nhất' },
  { value: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite — 500 lượt/ngày' },
  { value: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite — 500 lượt/ngày' },
  { value: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash — 20 lượt/ngày' },
  { value: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash — 20 lượt/ngày' },
  { value: 'gemini-3-flash', label: 'Gemini 3 Flash — 20 lượt/ngày' },
  { value: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite — 20 lượt/ngày' },
  { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash — 20 lượt/ngày' }
];

const DEFAULT_VILAO_URL = 'https://api.vilao.ai/v1';

const LEGACY_GEM_URL = 'https://gemini.google.com/gem/4368ce08961a';

const PC_DEFAULTS = {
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
  luchaoUrl:       'https://dshc-luc-hao.vercel.app/',
  syncSheetUrl:    '',
  gasBankingUrl:   ''
};

const AI_DEFAULTS = {
  geminiApiKey: '',
  customGeminiModels: [],
  hiddenBuiltinModels: [],
  vilaoBaseUrl: DEFAULT_VILAO_URL,
  vilaoApiKey: '',
  externalModels: [],
  geminiModel: 'gemini-3.7-flash',
  slotProfileModel: 'gem:gemini-3.5-flash-lite',
  profileType: 'gemini',
  profileBaseUrl: '',
  profileApiKey: '',
  profileModel: 'gemini-3.5-flash-lite',
  aiPoolMigrated: false,
  aiSettingsUpdatedAt: 0
};

const LEGACY_UNUSED_SYNC_KEYS = [
  'slotOtherModel', 'slotRewriteModel', 'otherType',
  'customAiBaseUrl', 'customAiApiKey', 'customAiModel',
  'customAiProfiles', 'customAiSelectedProfileId',
  'glmApiKey', 'glmModel', 'queProvider', 'geminiCustomModel',
  'rewriteType', 'rewriteBaseUrl', 'rewriteApiKey', 'rewriteModel',
  'rewriteGeminiModel', 'rewriteGeminiApiKey',
  'customRewriteGeminiModels', 'hiddenRewriteBuiltinModels',
  'profileGeminiModel', 'profileGeminiApiKey',
  'customProfileGeminiModels', 'hiddenProfileBuiltinModels',
  'aiTemperature', 'aiTopP', 'rewriteTemperature', 'rewriteTopP'
];

const STORAGE_DEFAULTS = Object.assign({}, PC_DEFAULTS, AI_DEFAULTS);

const SHARED_AI_KEYS = [
  'geminiApiKey', 'customGeminiModels', 'hiddenBuiltinModels',
  'vilaoBaseUrl', 'vilaoApiKey', 'externalModels',
  'geminiModel', 'slotProfileModel',
  'profileType', 'profileBaseUrl', 'profileApiKey', 'profileModel',
  'aiPoolMigrated', 'aiSettingsUpdatedAt'
];

let aiState = {
  geminiApiKey: '',
  customGeminiModels: [],
  hiddenBuiltinModels: [],
  vilaoBaseUrl: DEFAULT_VILAO_URL,
  vilaoApiKey: '',
  externalModels: [],
  geminiModel: 'gemini-3.7-flash',
  slotProfileModel: 'gem:gemini-3.5-flash-lite',
  aiSettingsUpdatedAt: 0
};

const els = {};
[
  'geminiApiKey', 'vilaoBaseUrl', 'vilaoApiKey',
  'geminiModel', 'slotProfileModel',
  'syncSheetUrl', 'gasBankingUrl', 'luchaoUrl',
  'geminiUrl', 'dambcStep2Cmd', 'geminiWidth', 'geminiHeight',
  'claudeUrl', 'claudeWidth', 'claudeHeight',
  'businessWidth', 'businessHeight'
].forEach(id => { els[id] = document.getElementById(id); });

const statusEl = document.getElementById('status');
let _statusTimer = null;
function showStatus(msg) {
  if (!statusEl) return;
  statusEl.textContent = msg;
  statusEl.style.opacity = '1';
  if (_statusTimer) clearTimeout(_statusTimer);
  _statusTimer = setTimeout(() => { statusEl.style.opacity = '0'; }, 2800);
}

function setSyncStatus(mode, text) {
  const dot = document.getElementById('syncDot');
  const label = document.getElementById('syncStatusText');
  if (dot) {
    dot.className = 'sync-dot' + (mode ? ' ' + mode : '');
  }
  if (label) {
    label.textContent = text;
  }
}

function cleanBaseUrl(url) {
  return String(url || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/+$/, '');
}

function isVilaoUrl(url) {
  const c = cleanBaseUrl(url).toLowerCase();
  return c.includes('vilao.ai') || c.includes('villao');
}

function maskApiKey(key) {
  const k = String(key || '').trim();
  if (!k) return '';
  if (k.length > 12) return k.slice(0, 7) + '...' + k.slice(-4);
  if (k.length > 6) return k.slice(0, 3) + '...' + k.slice(-2);
  return '***';
}

function getHostLabel(url) {
  try {
    return new URL(url).hostname.replace(/^api\./, '');
  } catch (e) {
    return 'Provider ngoài';
  }
}

function hasAnyKey(obj) {
  if (!obj) return false;
  if (String(obj.geminiApiKey || '').trim()) return true;
  if (String(obj.vilaoApiKey || '').trim()) return true;
  if (Array.isArray(obj.externalModels) && obj.externalModels.some(m => m && String(m.apiKey || '').trim())) {
    return true;
  }
  return false;
}

// ==================================================
// === Chuẩn hóa & Đóng gói cấu hình Kho AI dùng chung ===
// ==================================================

function getVisibleGeminiModelsFrom(state) {
  const hidden = Array.isArray(state.hiddenBuiltinModels) ? state.hiddenBuiltinModels : [];
  const custom = Array.isArray(state.customGeminiModels) ? state.customGeminiModels : [];
  const visibleBuiltin = BUILTIN_MODELS.filter(m => !hidden.includes(m.value));
  return [...visibleBuiltin, ...custom];
}

function ensureGeminiInList(state, modelCode) {
  const code = String(modelCode || '').trim();
  if (!code) return;
  const isBuiltin = BUILTIN_MODELS.some(m => m.value === code);
  if (isBuiltin) {
    state.hiddenBuiltinModels = state.hiddenBuiltinModels.filter(v => v !== code);
  } else if (!state.customGeminiModels.some(m => m.value === code)) {
    state.customGeminiModels.push({ value: code, label: code });
  }
}

function migrateLegacyAiSettings(raw) {
  const state = {
    geminiApiKey: String(raw.geminiApiKey || '').trim(),
    customGeminiModels: [],
    hiddenBuiltinModels: Array.isArray(raw.hiddenBuiltinModels) ? [...raw.hiddenBuiltinModels] : [],
    vilaoBaseUrl: cleanBaseUrl(raw.vilaoBaseUrl) || DEFAULT_VILAO_URL,
    vilaoApiKey: String(raw.vilaoApiKey || '').trim(),
    externalModels: [],
    geminiModel: 'gemini-3.7-flash',
    slotProfileModel: '',
    aiSettingsUpdatedAt: Number(raw.aiSettingsUpdatedAt || 0)
  };

  // 1. Gom danh sách custom Gemini models
  const addGemCustom = (item) => {
    if (!item) return;
    if (typeof item === 'string') {
      ensureGeminiInList(state, item);
      return;
    }
    if (item.type === 'openai_compatible' || item.baseUrl) return;
    const val = String(item.value || '').trim();
    if (!val) return;
    if (BUILTIN_MODELS.some(b => b.value === val)) return;
    if (!state.customGeminiModels.some(c => c.value === val)) {
      const cleanLabel = String(item.label || val).replace(/^✏️\s*/, '').trim() || val;
      state.customGeminiModels.push({ value: val, label: cleanLabel });
    }
  };
  (Array.isArray(raw.customGeminiModels) ? raw.customGeminiModels : []).forEach(addGemCustom);

  // 2. Nạp danh sách externalModels (Vilao / OpenAI-compatible)
  const pushExtModel = ({ id, model, label, baseUrl, apiKey, isFromExtList = false }) => {
    const cleanMod = String(model || '').trim();
    const cleanUrl = cleanBaseUrl(baseUrl);
    const cleanKey = String(apiKey || '').trim();
    if (!cleanMod) return null;

    const isVilao = !cleanUrl || isVilaoUrl(cleanUrl);
    if (isVilaoUrl(cleanUrl)) {
      if (cleanUrl) state.vilaoBaseUrl = cleanUrl;
      if (!isFromExtList && cleanKey && !state.vilaoApiKey) state.vilaoApiKey = cleanKey;
    }

    const dedupeKey = (isVilao ? 'vilao' : cleanUrl) + '::' + cleanMod;
    const existing = state.externalModels.find(x => x._dedupeKey === dedupeKey);
    if (existing) {
      if (cleanKey && !existing.apiKey && (!isVilao || isFromExtList || cleanKey !== state.vilaoApiKey)) {
        existing.apiKey = cleanKey;
      }
      return existing.id;
    }

    const newId = id || ('ext_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
    const entry = {
      id: newId,
      model: cleanMod,
      label: String(label || cleanMod).trim() || cleanMod,
      _dedupeKey: dedupeKey
    };
    if (!isVilao) {
      entry.baseUrl = cleanUrl;
      if (cleanKey) entry.apiKey = cleanKey;
    } else if (cleanKey && (isFromExtList || (state.vilaoApiKey && cleanKey !== state.vilaoApiKey))) {
      entry.apiKey = cleanKey;
    }
    state.externalModels.push(entry);
    return newId;
  };

  (Array.isArray(raw.externalModels) ? raw.externalModels : []).forEach(m => {
    if (!m || !m.model) return;
    pushExtModel({
      id: m.id,
      model: m.model,
      label: m.label || m.model,
      baseUrl: m.baseUrl || state.vilaoBaseUrl,
      apiKey: String(m.apiKey || '').trim(),
      isFromExtList: true
    });
  });

  if (raw.profileType === 'openai_compatible' && raw.profileModel) {
    pushExtModel({
      model: raw.profileModel,
      label: raw.profileModel,
      baseUrl: raw.profileBaseUrl,
      apiKey: raw.profileApiKey
    });
  }

  state.externalModels.forEach(m => { delete m._dedupeKey; });

  // 3. Ánh xạ 2 slot đang dùng: OCR ảnh (geminiModel) & Hồ sơ khách (slotProfileModel)
  const gModel = String(raw.geminiModel || 'gemini-3.7-flash').trim();
  ensureGeminiInList(state, gModel);
  state.geminiModel = gModel || 'gemini-3.7-flash';

  const findExtIdByModelAndBase = (mod, base) => {
    const cleanM = String(mod || '').trim();
    const cleanB = cleanBaseUrl(base);
    const hit = state.externalModels.find(x =>
      x.model === cleanM && (!cleanB || cleanBaseUrl(x.baseUrl || state.vilaoBaseUrl) === cleanB)
    );
    return hit ? hit.id : '';
  };

  if (raw.slotProfileModel && isValidSlotValue(state, raw.slotProfileModel)) {
    state.slotProfileModel = raw.slotProfileModel;
  } else if (raw.profileType === 'openai_compatible' && raw.profileModel) {
    const id = findExtIdByModelAndBase(raw.profileModel, raw.profileBaseUrl);
    state.slotProfileModel = id || 'gem:gemini-3.5-flash-lite';
  } else {
    const gemProf = String(raw.profileModel || 'gemini-3.5-flash-lite').trim() || 'gemini-3.5-flash-lite';
    ensureGeminiInList(state, gemProf);
    state.slotProfileModel = 'gem:' + gemProf;
  }

  return state;
}

function isValidSlotValue(state, slotVal) {
  const val = String(slotVal || '').trim();
  if (!val) return false;
  if (val.startsWith('gem:')) {
    const code = val.slice(4);
    return getVisibleGeminiModelsFrom(state).some(m => m.value === code);
  }
  return state.externalModels.some(m => m.id === val);
}

function resolveSlotToFlat(state, slotVal) {
  const val = String(slotVal || '').trim();
  if (val.startsWith('gem:')) {
    const gemCode = val.slice(4) || 'gemini-3.5-flash-lite';
    return {
      type: 'gemini',
      baseUrl: '',
      apiKey: state.geminiApiKey,
      model: gemCode
    };
  }
  const ext = state.externalModels.find(m => m.id === val);
  if (ext) {
    return {
      type: 'openai_compatible',
      baseUrl: cleanBaseUrl(ext.baseUrl || state.vilaoBaseUrl || DEFAULT_VILAO_URL),
      apiKey: String(ext.apiKey || state.vilaoApiKey || '').trim(),
      model: String(ext.model || '').trim()
    };
  }
  return {
    type: 'gemini',
    baseUrl: '',
    apiKey: state.geminiApiKey,
    model: state.geminiModel || 'gemini-3.5-flash-lite'
  };
}

function compileFlatAiSettings(state) {
  const prof = resolveSlotToFlat(state, state.slotProfileModel);

  return {
    geminiApiKey: state.geminiApiKey,
    customGeminiModels: state.customGeminiModels,
    hiddenBuiltinModels: state.hiddenBuiltinModels,
    vilaoBaseUrl: cleanBaseUrl(state.vilaoBaseUrl) || DEFAULT_VILAO_URL,
    vilaoApiKey: state.vilaoApiKey,
    externalModels: state.externalModels,
    geminiModel: state.geminiModel,
    slotProfileModel: state.slotProfileModel,
    profileType: prof.type,
    profileBaseUrl: prof.baseUrl,
    profileApiKey: prof.type === 'openai_compatible' ? prof.apiKey : '',
    profileModel: prof.model,
    aiPoolMigrated: true,
    aiSettingsUpdatedAt: Number(state.aiSettingsUpdatedAt || 0)
  };
}

function extractSharedAiPayload(compiled) {
  const out = {};
  SHARED_AI_KEYS.forEach(k => {
    if (compiled[k] !== undefined) out[k] = compiled[k];
  });
  return out;
}

// ==================================
// === Render UI Kho & 4 Dropdown ===
// ==================================

function setVaultExpanded(expanded) {
  const btn = document.getElementById('vaultToggleBtn');
  const body = document.getElementById('vaultBody');
  const txt = document.getElementById('vaultToggleText');
  if (!btn || !body) return;
  btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  body.hidden = !expanded;
  if (txt) txt.textContent = expanded ? 'Thu gọn' : 'Quản lý';
}

function updateVaultBadges() {
  const gBadge = document.getElementById('badgeGeminiStatus');
  const vBadge = document.getElementById('badgeVilaoStatus');
  if (gBadge) {
    const hasGem = !!String(aiState.geminiApiKey || '').trim();
    gBadge.textContent = hasGem ? 'Gemini: Đã có Key' : 'Gemini: Chưa có Key';
    gBadge.className = 'badge ' + (hasGem ? 'ok' : 'warn');
  }
  if (vBadge) {
    const extCount = aiState.externalModels.length;
    const hasVilaoKey = !!String(aiState.vilaoApiKey || '').trim() || aiState.externalModels.some(m => m && String(m.apiKey || '').trim());
    vBadge.textContent = `Vilao: ${extCount} model` + (hasVilaoKey ? '' : ' (chưa Key)');
    vBadge.className = 'badge ' + (extCount > 0 && hasVilaoKey ? 'ok' : '');
  }
}

function createEyeSvg() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon-xs');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', 'M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z');
  const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  c.setAttribute('cx', '12');
  c.setAttribute('cy', '12');
  c.setAttribute('r', '3');
  svg.appendChild(p);
  svg.appendChild(c);
  return svg;
}

function createDeleteSvg() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '12');
  svg.setAttribute('height', '12');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', 'M18 6 6 18M6 6l12 12');
  svg.appendChild(p);
  return svg;
}

function renderGeminiChips() {
  const container = document.getElementById('geminiChipsList');
  const restoreBtn = document.getElementById('btnRestoreBuiltinGemini');
  if (!container) return;
  container.innerHTML = '';

  const visibleModels = getVisibleGeminiModelsFrom(aiState);
  visibleModels.forEach(m => {
    const isCustom = !BUILTIN_MODELS.some(b => b.value === m.value);
    const chip = document.createElement('span');
    chip.className = 'model-chip' + (isCustom ? ' custom' : '');

    const text = document.createElement('span');
    text.className = 'chip-text';
    text.textContent = m.value;
    text.title = m.label;

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'chip-del-btn';
    del.title = isCustom ? `Xóa model ${m.value}` : `Ẩn model ${m.value}`;
    del.setAttribute('aria-label', del.title);
    del.appendChild(createDeleteSvg());
    del.addEventListener('click', () => removeGeminiModel(m.value));

    chip.appendChild(text);
    chip.appendChild(del);
    container.appendChild(chip);
  });

  if (restoreBtn) {
    restoreBtn.hidden = aiState.hiddenBuiltinModels.length === 0;
  }
}

function renderExternalModelsList() {
  const container = document.getElementById('extModelsList');
  if (!container) return;
  container.innerHTML = '';

  if (aiState.externalModels.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'ext-empty';
    empty.textContent = 'Chưa có model Vilao nào. Nhập mã model ở trên và bấm + Thêm.';
    container.appendChild(empty);
    return;
  }

  aiState.externalModels.forEach(m => {
    const hasCustomKey = !!String(m.apiKey || '').trim();
    const item = document.createElement('div');
    item.className = 'ext-model-item';

    const row = document.createElement('div');
    row.className = 'ext-model-row';

    const meta = document.createElement('div');
    meta.className = 'ext-model-meta';

    const name = document.createElement('span');
    name.className = 'ext-model-name';
    name.textContent = m.model;

    const sub = document.createElement('span');
    sub.className = 'ext-model-sub' + (hasCustomKey ? ' has-key' : '');
    sub.textContent = hasCustomKey
      ? `Key riêng: ${maskApiKey(m.apiKey)}`
      : `${m.baseUrl ? getHostLabel(m.baseUrl) : 'Vilao.AI'} • Dùng Key chung`;

    meta.appendChild(name);
    meta.appendChild(sub);

    const actions = document.createElement('div');
    actions.className = 'ext-model-actions';

    const keyBtn = document.createElement('button');
    keyBtn.type = 'button';
    keyBtn.className = 'ext-key-btn' + (hasCustomKey ? ' has-key' : '');
    keyBtn.textContent = hasCustomKey ? 'Đổi Key' : 'Gắn Key';
    keyBtn.title = hasCustomKey ? 'Đổi hoặc xóa API Key riêng của model này' : 'Gắn API Key riêng cho model này';

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'chip-del-btn';
    del.title = `Xóa model ${m.model}`;
    del.setAttribute('aria-label', del.title);
    del.appendChild(createDeleteSvg());
    del.addEventListener('click', () => removeExternalModel(m.id));

    actions.appendChild(keyBtn);
    actions.appendChild(del);

    row.appendChild(meta);
    row.appendChild(actions);

    const editor = document.createElement('div');
    editor.className = 'ext-key-editor';
    editor.hidden = true;

    const eyeWrap = document.createElement('div');
    eyeWrap.className = 'input-with-eye';

    const keyInp = document.createElement('input');
    keyInp.type = 'password';
    keyInp.placeholder = 'Dán API Key riêng (để trống = dùng Key chung)';
    keyInp.value = m.apiKey || '';

    const eyeBtn = document.createElement('button');
    eyeBtn.type = 'button';
    eyeBtn.className = 'eye-btn';
    eyeBtn.title = 'Hiện/ẩn Key';
    eyeBtn.setAttribute('aria-label', 'Hiện hoặc ẩn API Key riêng');
    eyeBtn.appendChild(createEyeSvg());
    eyeBtn.addEventListener('click', () => {
      const show = keyInp.type === 'password';
      keyInp.type = show ? 'text' : 'password';
      eyeBtn.classList.toggle('active', show);
    });

    eyeWrap.appendChild(keyInp);
    eyeWrap.appendChild(eyeBtn);

    const btnBar = document.createElement('div');
    btnBar.className = 'ext-key-editor-btns';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn-mini-save';
    saveBtn.textContent = 'Lưu Key';
    saveBtn.addEventListener('click', () => {
      const nextKey = keyInp.value.trim();
      syncVaultInputsToState();
      if (nextKey) {
        m.apiKey = nextKey;
      } else {
        delete m.apiKey;
      }
      renderAllAiUi();
      persistVaultQuickChange(nextKey ? `Đã gắn Key riêng cho ${m.model}` : `Đã chuyển ${m.model} về dùng Key chung`);
    });

    btnBar.appendChild(saveBtn);

    if (hasCustomKey) {
      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'btn-mini-clear';
      clearBtn.textContent = 'Về Key chung';
      clearBtn.addEventListener('click', () => {
        syncVaultInputsToState();
        delete m.apiKey;
        renderAllAiUi();
        persistVaultQuickChange(`Đã chuyển ${m.model} về dùng Key chung`);
      });
      btnBar.appendChild(clearBtn);
    }

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn-mini-cancel';
    cancelBtn.textContent = 'Hủy';
    cancelBtn.addEventListener('click', () => {
      keyInp.value = m.apiKey || '';
      editor.hidden = true;
    });
    btnBar.appendChild(cancelBtn);

    keyInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); saveBtn.click(); }
      if (e.key === 'Escape') { e.preventDefault(); cancelBtn.click(); }
    });

    keyBtn.addEventListener('click', () => {
      const willOpen = editor.hidden;
      container.querySelectorAll('.ext-key-editor').forEach(el => { el.hidden = true; });
      editor.hidden = !willOpen;
      if (willOpen) {
        keyInp.value = m.apiKey || '';
        keyInp.focus();
      }
    });

    editor.appendChild(eyeWrap);
    editor.appendChild(btnBar);

    item.appendChild(row);
    item.appendChild(editor);
    container.appendChild(item);
  });
}

function populateGeminiOnlySelect(selectEl, selectedVal) {
  if (!selectEl) return;
  selectEl.innerHTML = '';
  const visible = getVisibleGeminiModelsFrom(aiState);
  visible.forEach(m => {
    const opt = document.createElement('option');
    opt.value = m.value;
    opt.textContent = m.label || m.value;
    selectEl.appendChild(opt);
  });
  if (visible.some(m => m.value === selectedVal)) {
    selectEl.value = selectedVal;
  } else if (visible.length > 0) {
    selectEl.value = visible[0].value;
    aiState.geminiModel = visible[0].value;
  }
}

function populateUnifiedSelect(selectEl, selectedVal, fallbackVal) {
  if (!selectEl) return;
  selectEl.innerHTML = '';

  const extModels = aiState.externalModels;
  if (extModels.length > 0) {
    const grpExt = document.createElement('optgroup');
    grpExt.label = 'Vilao.AI & Model Ngoài';
    extModels.forEach(m => {
      const opt = document.createElement('option');
      opt.value = m.id;
      const hostTag = m.baseUrl ? ` (${getHostLabel(m.baseUrl)})` : ' (Vilao)';
      const keyTag = m.apiKey ? ' • Key riêng' : '';
      opt.textContent = m.model + hostTag + keyTag;
      grpExt.appendChild(opt);
    });
    selectEl.appendChild(grpExt);
  }

  const gemModels = getVisibleGeminiModelsFrom(aiState);
  if (gemModels.length > 0) {
    const grpGem = document.createElement('optgroup');
    grpGem.label = 'Google Gemini';
    gemModels.forEach(m => {
      const opt = document.createElement('option');
      opt.value = 'gem:' + m.value;
      opt.textContent = m.label || m.value;
      grpGem.appendChild(opt);
    });
    selectEl.appendChild(grpGem);
  }

  const allValues = Array.from(selectEl.options).map(o => o.value);
  if (allValues.includes(selectedVal)) {
    selectEl.value = selectedVal;
  } else if (allValues.includes(fallbackVal)) {
    selectEl.value = fallbackVal;
  } else if (allValues.length > 0) {
    selectEl.value = allValues[0];
  }
  return selectEl.value;
}

function renderAllAiUi() {
  if (els.geminiApiKey) els.geminiApiKey.value = aiState.geminiApiKey || '';
  if (els.vilaoBaseUrl) els.vilaoBaseUrl.value = aiState.vilaoBaseUrl || DEFAULT_VILAO_URL;
  if (els.vilaoApiKey) els.vilaoApiKey.value = aiState.vilaoApiKey || '';

  updateVaultBadges();
  renderGeminiChips();
  renderExternalModelsList();

  populateGeminiOnlySelect(els.geminiModel, aiState.geminiModel);
  aiState.geminiModel = els.geminiModel ? els.geminiModel.value : aiState.geminiModel;

  if (els.slotProfileModel) aiState.slotProfileModel = populateUnifiedSelect(els.slotProfileModel, aiState.slotProfileModel, 'gem:gemini-3.5-flash-lite');
}

function syncVaultInputsToState() {
  if (els.geminiApiKey) aiState.geminiApiKey = els.geminiApiKey.value.trim();
  if (els.vilaoBaseUrl) aiState.vilaoBaseUrl = cleanBaseUrl(els.vilaoBaseUrl.value) || DEFAULT_VILAO_URL;
  if (els.vilaoApiKey) aiState.vilaoApiKey = els.vilaoApiKey.value.trim();
  if (els.geminiModel) aiState.geminiModel = els.geminiModel.value;
  if (els.slotProfileModel) aiState.slotProfileModel = els.slotProfileModel.value;
}

function persistVaultQuickChange(toastMsg) {
  syncVaultInputsToState();
  aiState.aiSettingsUpdatedAt = Date.now();
  const compiled = compileFlatAiSettings(aiState);
  chrome.storage.sync.set(compiled, () => {
    showStatus(toastMsg);
    const syncUrl = els.syncSheetUrl ? els.syncSheetUrl.value.trim() : '';
    if (syncUrl) {
      pushAiSettingsToMobile(syncUrl, compiled);
    }
  });
}

function addGeminiModel() {
  const input = document.getElementById('addGeminiModelInput');
  if (!input) return;
  const code = input.value.trim();
  if (!code) {
    showStatus('Vui lòng nhập mã model Gemini!');
    input.focus();
    return;
  }
  syncVaultInputsToState();

  const isBuiltin = BUILTIN_MODELS.some(m => m.value === code);
  const isCustom = aiState.customGeminiModels.some(m => m.value === code);

  if (isBuiltin) {
    aiState.hiddenBuiltinModels = aiState.hiddenBuiltinModels.filter(v => v !== code);
  } else if (!isCustom) {
    aiState.customGeminiModels.push({ value: code, label: code });
  } else {
    showStatus('Model Gemini này đã có trong kho!');
    input.value = '';
    return;
  }

  input.value = '';
  renderAllAiUi();
  persistVaultQuickChange(`Đã thêm model Gemini: ${code}`);
}

function removeGeminiModel(code) {
  syncVaultInputsToState();
  const visible = getVisibleGeminiModelsFrom(aiState);
  if (visible.length <= 1) {
    showStatus('Cần giữ lại ít nhất 1 model Gemini cho OCR!');
    return;
  }

  if (BUILTIN_MODELS.some(m => m.value === code)) {
    if (!aiState.hiddenBuiltinModels.includes(code)) aiState.hiddenBuiltinModels.push(code);
  } else {
    aiState.customGeminiModels = aiState.customGeminiModels.filter(m => m.value !== code);
  }

  const remaining = getVisibleGeminiModelsFrom(aiState);
  const fallbackGem = remaining[0].value;
  if (aiState.geminiModel === code) aiState.geminiModel = fallbackGem;
  if (aiState.slotProfileModel === 'gem:' + code) aiState.slotProfileModel = 'gem:' + fallbackGem;

  renderAllAiUi();
  persistVaultQuickChange(`Đã xóa ${code} khỏi kho Gemini`);
}

function restoreBuiltinGemini() {
  syncVaultInputsToState();
  aiState.hiddenBuiltinModels = [];
  renderAllAiUi();
  persistVaultQuickChange('Đã khôi phục toàn bộ model Gemini mặc định');
}

function addVilaoModel() {
  const input = document.getElementById('addVilaoModelInput');
  const keyInput = document.getElementById('addVilaoModelKeyInput');
  if (!input) return;
  const code = input.value.trim();
  const customKey = keyInput ? keyInput.value.trim() : '';
  if (!code) {
    showStatus('Vui lòng nhập mã model Vilao!');
    input.focus();
    return;
  }
  syncVaultInputsToState();

  const exists = aiState.externalModels.some(m => !m.baseUrl && m.model === code);
  if (exists) {
    showStatus('Model này đã có — hãy bấm nút Đổi Key trên dòng model đó!');
    input.value = '';
    return;
  }

  const newEntry = {
    id: 'ext_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    model: code,
    label: code
  };
  if (customKey) {
    newEntry.apiKey = customKey;
  }
  aiState.externalModels.push(newEntry);
  input.value = '';
  if (keyInput) keyInput.value = '';
  renderAllAiUi();
  persistVaultQuickChange(`Đã thêm model Vilao: ${code}${customKey ? ' (kèm Key riêng)' : ''}`);
}

function removeExternalModel(extId) {
  syncVaultInputsToState();
  const target = aiState.externalModels.find(m => m.id === extId);
  aiState.externalModels = aiState.externalModels.filter(m => m.id !== extId);

  if (aiState.slotProfileModel === extId) aiState.slotProfileModel = 'gem:gemini-3.5-flash-lite';

  renderAllAiUi();
  persistVaultQuickChange(`Đã xóa model ${target ? target.model : ''}`);
}

// ========================================
// === Đồng bộ 2 chiều PC <-> Mobile ===
// ========================================

async function fetchRemoteAiSettings(syncUrl) {
  const controller = new AbortController();
  const tid = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${syncUrl}?action=get_ai_settings`, { redirect: 'follow', signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (!json || !json.success || !json.aiSettings) return null;
    return json.aiSettings;
  } finally {
    clearTimeout(tid);
  }
}

async function pushAiSettingsToMobile(syncUrl, compiledSettings) {
  if (!syncUrl) return false;
  const payload = extractSharedAiPayload(compiledSettings);
  const controller = new AbortController();
  const tid = setTimeout(() => controller.abort(), 8000);
  try {
    setSyncStatus('pending', 'Đang đồng bộ lên Mobile...');
    const res = await fetch(syncUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'sync_ai_settings', aiSettings: payload }),
      redirect: 'follow',
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (json && json.success) {
      setSyncStatus('synced', 'Đã đồng bộ PC ↔ Mobile');
      return true;
    }
    throw new Error((json && json.error) || 'Lỗi phản hồi Mobile');
  } catch (e) {
    setSyncStatus('error', 'Chưa đẩy sang Mobile (lỗi mạng)');
    return false;
  } finally {
    clearTimeout(tid);
  }
}

async function syncBidirectionalWithMobile(isManual = false) {
  const syncUrl = els.syncSheetUrl ? els.syncSheetUrl.value.trim() : '';
  const btnSync = document.getElementById('btnSyncNow');
  if (!syncUrl) {
    setSyncStatus('', 'Chưa điền URL Apps Script ở Tab 2');
    if (isManual) showStatus('Vui lòng điền URL Đồng bộ ở Tab 2 trước!');
    return;
  }

  if (btnSync) {
    btnSync.disabled = true;
    btnSync.classList.add('spinning');
  }
  setSyncStatus('pending', 'Đang kiểm tra đồng bộ Mobile...');

  try {
    const remote = await fetchRemoteAiSettings(syncUrl);
    if (!remote) {
      setSyncStatus('error', 'Không đọc được cài đặt từ Mobile');
      return;
    }

    const localTs = Number(aiState.aiSettingsUpdatedAt || 0);
    const remoteTs = Number(remote.aiSettingsUpdatedAt || 0);
    const localHas = hasAnyKey(aiState);
    const remoteHas = hasAnyKey(remote);

    if ((remoteTs > localTs && (!localHas || remoteHas)) || (!localHas && remoteHas)) {
      // Mobile mới hơn -> kéo về PC (không đụng cài đặt Popup/Sheet của PC)
      aiState = migrateLegacyAiSettings(Object.assign({}, aiState, remote));
      aiState.aiSettingsUpdatedAt = remoteTs;
      const compiled = compileFlatAiSettings(aiState);
      chrome.storage.sync.set(compiled, () => {
        renderAllAiUi();
        setSyncStatus('synced', 'Đã nhận bản mới nhất từ Mobile');
        if (isManual) showStatus('Đã đồng bộ bản mới nhất từ Mobile về PC!');
      });
    } else if (localHas && (localTs > remoteTs || (remoteTs === 0 && !remoteHas))) {
      // PC mới hơn hoặc Mobile chưa có dữ liệu -> đẩy sang Mobile
      const compiled = compileFlatAiSettings(aiState);
      const ok = await pushAiSettingsToMobile(syncUrl, compiled);
      if (ok && isManual) showStatus('Đã đẩy cài đặt từ PC sang Mobile!');
    } else {
      setSyncStatus('synced', 'Đã đồng bộ PC ↔ Mobile');
      if (isManual) showStatus('PC và Mobile đang đồng bộ giống nhau 100%!');
    }
  } catch (e) {
    setSyncStatus('error', 'Không kết nối được Mobile (dùng bản PC)');
    if (isManual) showStatus('Không kết nối được Apps Script để đồng bộ!');
  } finally {
    if (btnSync) {
      btnSync.disabled = false;
      btnSync.classList.remove('spinning');
    }
  }
}

// =================================
// === Load / Save / Reset Logic ===
// =================================

function loadSettings() {
  chrome.storage.sync.get(STORAGE_DEFAULTS, (data) => {
    // Tự động chuyển link Gem cũ sang gemini.google.com/app 1 lần duy nhất
    if (!data.dambcUrlMigrated) {
      const migPatch = { dambcUrlMigrated: true };
      if (!data.geminiUrl || data.geminiUrl.trim() === LEGACY_GEM_URL) {
        data.geminiUrl = PC_DEFAULTS.geminiUrl;
        migPatch.geminiUrl = PC_DEFAULTS.geminiUrl;
      }
      chrome.storage.sync.set(migPatch);
    }

    // Nạp các trường Tab 2 & Tab 3
    Object.keys(PC_DEFAULTS).forEach(id => {
      if (els[id]) els[id].value = data[id] !== undefined ? data[id] : PC_DEFAULTS[id];
    });

    // Chuẩn hóa & nạp Kho Model + 2 slot (OCR ảnh & Hồ sơ)
    const needsMigrationSave = !data.slotProfileModel || !Array.isArray(data.externalModels);
    aiState = migrateLegacyAiSettings(data);

    renderAllAiUi();

    // Thu gọn Kho Model nếu đã cấu hình key sẵn, mở ra nếu chưa có key nào
    setVaultExpanded(!hasAnyKey(aiState));

    if (needsMigrationSave) {
      const compiled = compileFlatAiSettings(aiState);
      chrome.storage.sync.set(compiled);
    }

    // Đồng bộ ngầm với Mobile
    syncBidirectionalWithMobile(false);
  });
}

async function saveSettings() {
  const gUrl = els.geminiUrl.value.trim();
  const cUrl = els.claudeUrl.value.trim();
  const lUrl = els.luchaoUrl.value.trim();
  if (!gUrl.startsWith('https://')) { showStatus('Gemini URL phải bắt đầu bằng https://'); return; }
  if (!cUrl.startsWith('https://')) { showStatus('Claude URL phải bắt đầu bằng https://'); return; }
  if (!lUrl.startsWith('https://')) { showStatus('URL Lập Quẻ phải bắt đầu bằng https://'); return; }

  const gW = parseInt(els.geminiWidth.value, 10) || PC_DEFAULTS.geminiWidth;
  const gH = parseInt(els.geminiHeight.value, 10) || PC_DEFAULTS.geminiHeight;
  const cW = parseInt(els.claudeWidth.value, 10) || PC_DEFAULTS.claudeWidth;
  const cH = parseInt(els.claudeHeight.value, 10) || PC_DEFAULTS.claudeHeight;
  const bW = parseInt(els.businessWidth.value, 10) || PC_DEFAULTS.businessWidth;
  const bH = parseInt(els.businessHeight.value, 10) || PC_DEFAULTS.businessHeight;

  if (gW < 360 || gH < 300 || cW < 400 || cH < 300 || bW < 400 || bH < 300) {
    showStatus('Kích thước cửa sổ tối thiểu: Gemini 360×300, khác 400×300');
    return;
  }

  syncVaultInputsToState();

  if (aiState.vilaoBaseUrl && !aiState.vilaoBaseUrl.startsWith('https://') && !aiState.vilaoBaseUrl.startsWith('http://')) {
    showStatus('Base URL Vilao phải bắt đầu bằng https://');
    setVaultExpanded(true);
    if (els.vilaoBaseUrl) els.vilaoBaseUrl.focus();
    return;
  }

  aiState.aiSettingsUpdatedAt = Date.now();
  const compiledAi = compileFlatAiSettings(aiState);

  const fullPayload = Object.assign({}, compiledAi, {
    geminiUrl: gUrl,
    dambcStep2Cmd: els.dambcStep2Cmd ? els.dambcStep2Cmd.value.trim() : PC_DEFAULTS.dambcStep2Cmd,
    dambcUrlMigrated: true,
    geminiWidth: gW, geminiHeight: gH,
    claudeUrl: cUrl, claudeWidth: cW, claudeHeight: cH,
    businessWidth: bW, businessHeight: bH,
    luchaoUrl: lUrl,
    syncSheetUrl: els.syncSheetUrl ? els.syncSheetUrl.value.trim() : '',
    gasBankingUrl: els.gasBankingUrl ? els.gasBankingUrl.value.trim() : ''
  });

  chrome.storage.sync.set(fullPayload, async () => {
    updateVaultBadges();
    const syncUrl = fullPayload.syncSheetUrl;
    if (syncUrl) {
      const ok = await pushAiSettingsToMobile(syncUrl, compiledAi);
      showStatus(ok ? 'Đã lưu & đồng bộ sang Mobile thành công!' : 'Đã lưu trên PC (Mobile chưa kết nối được)');
    } else {
      showStatus('Đã lưu cài đặt thành công!');
    }
  });
}

function resetSettings() {
  if (!confirm('Khôi phục cài đặt mặc định? (Thao tác này sẽ xóa Key đang lưu trên trình duyệt này)')) return;
  const resetPayload = Object.assign({}, PC_DEFAULTS, {
    geminiApiKey: '',
    customGeminiModels: [],
    hiddenBuiltinModels: [],
    vilaoBaseUrl: DEFAULT_VILAO_URL,
    vilaoApiKey: '',
    externalModels: [],
    geminiModel: 'gemini-3.7-flash',
    slotProfileModel: 'gem:gemini-3.5-flash-lite',
    profileType: 'gemini',
    profileBaseUrl: '',
    profileApiKey: '',
    profileModel: 'gemini-3.5-flash-lite',
    aiPoolMigrated: true,
    aiSettingsUpdatedAt: 0
  });
  chrome.storage.sync.remove(LEGACY_UNUSED_SYNC_KEYS, () => {
    chrome.storage.sync.set(resetPayload, () => {
      loadSettings();
      showStatus('Đã khôi phục mặc định');
    });
  });
}

// =======================
// === Event Listeners ===
// =======================

// Toggle Kho Model
const vaultToggleBtn = document.getElementById('vaultToggleBtn');
if (vaultToggleBtn) {
  vaultToggleBtn.addEventListener('click', () => {
    const isExpanded = vaultToggleBtn.getAttribute('aria-expanded') === 'true';
    setVaultExpanded(!isExpanded);
  });
}

// Eye buttons (Hiện / Ẩn Key)
document.querySelectorAll('.eye-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const targetId = btn.dataset.eyeTarget;
    const input = document.getElementById(targetId);
    if (!input) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.classList.toggle('active', show);
  });
});

// Cập nhật badge ngay khi gõ API Key
if (els.geminiApiKey) els.geminiApiKey.addEventListener('input', () => { aiState.geminiApiKey = els.geminiApiKey.value.trim(); updateVaultBadges(); });
if (els.vilaoApiKey) els.vilaoApiKey.addEventListener('input', () => { aiState.vilaoApiKey = els.vilaoApiKey.value.trim(); updateVaultBadges(); });

// Thêm / khôi phục model Gemini
const btnAddGem = document.getElementById('btnAddGeminiModel');
if (btnAddGem) btnAddGem.addEventListener('click', addGeminiModel);
const addGemInput = document.getElementById('addGeminiModelInput');
if (addGemInput) {
  addGemInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addGeminiModel(); }
  });
}
const btnRestoreGem = document.getElementById('btnRestoreBuiltinGemini');
if (btnRestoreGem) btnRestoreGem.addEventListener('click', restoreBuiltinGemini);

// Thêm model Vilao
const btnAddVilao = document.getElementById('btnAddVilaoModel');
if (btnAddVilao) btnAddVilao.addEventListener('click', addVilaoModel);
const addVilaoInput = document.getElementById('addVilaoModelInput');
if (addVilaoInput) {
  addVilaoInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addVilaoModel(); }
  });
}
const addVilaoKeyInput = document.getElementById('addVilaoModelKeyInput');
if (addVilaoKeyInput) {
  addVilaoKeyInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addVilaoModel(); }
  });
}

// Nút Đồng bộ ngay
const btnSyncNow = document.getElementById('btnSyncNow');
if (btnSyncNow) btnSyncNow.addEventListener('click', () => syncBidirectionalWithMobile(true));

// Tab Navigation
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const targetId = btn.dataset.tab;
    document.querySelectorAll('.tab-btn').forEach(b => {
      const isTarget = b === btn;
      b.classList.toggle('active', isTarget);
      b.setAttribute('aria-selected', isTarget ? 'true' : 'false');
    });
    document.querySelectorAll('.tab-panel').forEach(panel => {
      panel.classList.toggle('active', panel.id === targetId);
    });
  });
});

// Init
document.getElementById('btnSave').addEventListener('click', saveSettings);
document.getElementById('btnReset').addEventListener('click', resetSettings);
loadSettings();
