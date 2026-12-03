(() => {
  "use strict";

  if (window.__SA_DAMBC_AUTOMATOR_RUNNING) return;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function sendRuntimeMsg(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(resp || null);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = window.getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
  }

  function findEditor() {
    const candidates = document.querySelectorAll('rich-textarea .ql-editor, div[contenteditable="true"]');
    for (const el of candidates) {
      if (isVisible(el)) return el;
    }
    return candidates[0] || null;
  }

  async function waitForEditor(timeoutMs = 30000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      if (location.hostname.includes("accounts.google.com")) {
        throw new Error("Chưa đăng nhập tài khoản Gemini Google");
      }
      const ed = findEditor();
      if (ed && isVisible(ed)) return ed;
      await sleep(400);
    }
    throw new Error("Không tìm thấy khung nhập liệu Gemini (quá 30s)");
  }

  async function tryClickTasksTab(waitMs = 4000) {
    const t0 = Date.now();
    while (Date.now() - t0 < waitMs) {
      const candidates = document.querySelectorAll('button, [role="tab"], a, span');
      for (const el of candidates) {
        if (!isVisible(el)) continue;
        const txt = (el.textContent || "").trim();
        if (txt === "Nhiệm vụ" || txt === "Tasks") {
          el.click();
          await sleep(2200);
          return true;
        }
      }
      await sleep(400);
    }
    return false;
  }

  function findEnabledSendButton() {
    const selectors = [
      'button.send-button',
      'button[aria-label*="Gửi"]',
      'button[aria-label*="Send"]'
    ];
    for (const sel of selectors) {
      const btns = document.querySelectorAll(sel);
      for (const btn of btns) {
        if (!isVisible(btn)) continue;
        if (btn.disabled || btn.getAttribute("aria-disabled") === "true") continue;
        return btn;
      }
    }
    return null;
  }

  function getEditorCompactText(ed) {
    if (!ed) return "";
    const raw = (ed.innerText || "").trim() || (ed.textContent || "").trim();
    return raw.replace(/\s+/g, "");
  }

  function selectAllInEditor(ed) {
    if (!ed) return;
    ed.focus();
    try {
      const range = document.createRange();
      range.selectNodeContents(ed);
      const sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch (e) {}
  }

  function clearEditor(ed) {
    if (!ed) return;
    const p = document.createElement("p");
    p.appendChild(document.createElement("br"));
    ed.replaceChildren(p);
  }

  function dispatchEditorInput(ed, inputType, data) {
    try {
      ed.dispatchEvent(new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType,
        data
      }));
    } catch (e) {
      ed.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  function buildEditorVerifier(cleanText) {
    const expectedCompact = cleanText.replace(/\s+/g, "");
    const expectedLen = expectedCompact.length;
    const minExpectedLen = Math.max(1, Math.floor(expectedLen * 0.92));
    const anchorLen = Math.min(30, expectedLen);
    const startAnchor = expectedCompact.slice(0, anchorLen);
    const endAnchor = expectedCompact.slice(-anchorLen);
    const windowSize = Math.max(80, anchorLen * 2);

    return (ed) => {
      const curCompact = getEditorCompactText(ed);
      const curLen = curCompact.length;
      const lenOk = curLen >= minExpectedLen;
      const startOk = !startAnchor || curCompact.slice(0, windowSize).includes(startAnchor);
      const endOk = !endAnchor || curCompact.slice(-windowSize).includes(endAnchor);
      return {
        ok: lenOk && startOk && endOk,
        curLen,
        expectedLen,
        lenOk,
        startOk,
        endOk
      };
    };
  }

  async function insertAndSend(text) {
    const ed = findEditor();
    if (!ed) throw new Error("Không tìm thấy ô nhập liệu Gemini");

    const cleanText = String(text || "").replace(/\r\n/g, "\n").trim();
    if (!cleanText) throw new Error("Nội dung gửi rỗng");

    const verify = buildEditorVerifier(cleanText);

    // Tầng 1: Paste giả lập vào Quill (giữ nguyên nhiều dòng, không dùng clipboard thật)
    clearEditor(ed);
    selectAllInEditor(ed);
    try {
      const dt = new DataTransfer();
      dt.setData("text/plain", cleanText);
      ed.dispatchEvent(new ClipboardEvent("paste", {
        clipboardData: dt,
        bubbles: true,
        cancelable: true
      }));
    } catch (e) {}
    await sleep(600);
    let check = verify(ed);
    console.log(`[SA-DAMBC] Tier 1 (paste): ${check.curLen}/${check.expectedLen} (start=${check.startOk}, end=${check.endOk})`);

    // Tầng 2: Tạo các thẻ <p> chuẩn Quill bằng DOM thuần (an toàn với TrustedHTML CSP)
    if (!check.ok) {
      const frag = document.createDocumentFragment();
      const lines = cleanText.split("\n");
      for (const line of lines) {
        const p = document.createElement("p");
        if (line.length > 0) {
          p.textContent = line;
        } else {
          p.appendChild(document.createElement("br"));
        }
        frag.appendChild(p);
      }
      ed.replaceChildren(frag);
      ed.classList.remove("ql-blank");
      dispatchEditorInput(ed, "insertFromPaste", null);
      ed.dispatchEvent(new Event("change", { bubbles: true }));
      await sleep(600);
      check = verify(ed);
      console.log(`[SA-DAMBC] Tier 2 (Quill <p> DOM): ${check.curLen}/${check.expectedLen} (start=${check.startOk}, end=${check.endOk})`);
    }

    // Tầng 3: execCommand('insertText')
    if (!check.ok) {
      clearEditor(ed);
      selectAllInEditor(ed);
      try {
        document.execCommand("insertText", false, cleanText);
      } catch (e) {}
      await sleep(600);
      check = verify(ed);
      console.log(`[SA-DAMBC] Tier 3 (execCommand): ${check.curLen}/${check.expectedLen} (start=${check.startOk}, end=${check.endOk})`);
    }

    // Chốt kiểm tra 2 lần cách nhau 500ms sau khi Quill ổn định — tuyệt đối không bấm Gửi nếu thiếu
    await sleep(600);
    const check1 = verify(ed);
    await sleep(500);
    const check2 = verify(ed);

    if (!check1.ok || !check2.ok) {
      const c = !check2.ok ? check2 : check1;
      const reasons = [];
      if (!c.lenOk) reasons.push(`độ dài ${c.curLen}/${c.expectedLen}`);
      if (!c.startOk) reasons.push("lệch đoạn đầu");
      if (!c.endOk) reasons.push("lệch đoạn cuối");
      throw new Error(`Ô nhập Gemini chưa đủ nội dung (${reasons.join(", ")}) — đã dừng để tránh gửi thiếu`);
    }

    const t0 = Date.now();
    while (Date.now() - t0 < 5000) {
      const btn = findEnabledSendButton();
      if (btn) {
        btn.click();
        return;
      }
      await sleep(250);
    }
    throw new Error("Không tìm thấy nút Gửi đang hoạt động trên Gemini");
  }

  // === TRÍCH XUẤT BÀI VIẾT GIỮ CHUẨN NGẮT ĐOẠN (\n\n) GIỐNG NÚT COPY TAY TRÊN GEMINI ===
  const BLOCK_TAGS = new Set([
    "P", "H1", "H2", "H3", "H4", "H5", "H6",
    "UL", "OL", "PRE", "BLOCKQUOTE", "HR", "TABLE",
    "DIV", "SECTION", "ARTICLE", "MAIN"
  ]);

  function serializeInline(node) {
    if (!node) return "";
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || "";
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const tag = node.tagName;
    if (tag === "BR") return "\n";
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "BUTTON" || tag === "SVG") return "";
    let out = "";
    for (const child of node.childNodes) {
      out += serializeInline(child);
    }
    return out;
  }

  function hasBlockChild(el) {
    for (const child of el.children) {
      if (BLOCK_TAGS.has(child.tagName)) return true;
    }
    return false;
  }

  function collectBlocks(node, blocks) {
    if (!node) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const t = (node.nodeValue || "").trim();
      if (t) blocks.push(t);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const tag = node.tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "BUTTON" || tag === "SVG") return;

    if (tag === "HR") {
      blocks.push("---");
      return;
    }

    if (tag === "PRE") {
      const code = (node.innerText || node.textContent || "").trim();
      if (code) blocks.push(code);
      return;
    }

    if (tag === "UL" || tag === "OL") {
      const items = [];
      let idx = 0;
      for (const li of node.children) {
        if (li.tagName !== "LI") continue;
        idx++;
        const subBlocks = [];
        if (hasBlockChild(li)) {
          for (const ch of li.childNodes) collectBlocks(ch, subBlocks);
        } else {
          const inlineTxt = serializeInline(li).replace(/[ \t]+\n/g, "\n").trim();
          if (inlineTxt) subBlocks.push(inlineTxt);
        }
        const itemText = subBlocks.join("\n").trim();
        if (!itemText) continue;
        if (tag === "OL") {
          items.push(/^\d+[\.\)]\s/.test(itemText) ? itemText : `${idx}. ${itemText}`);
        } else {
          items.push(/^[-•*]\s/.test(itemText) ? itemText : `- ${itemText}`);
        }
      }
      if (items.length > 0) blocks.push(items.join("\n"));
      return;
    }

    if (tag === "P" || tag === "BLOCKQUOTE" || /^H[1-6]$/.test(tag)) {
      const txt = serializeInline(node).replace(/[ \t]+\n/g, "\n").trim();
      if (txt) blocks.push(txt);
      return;
    }

    if (tag === "TABLE") {
      const rows = [];
      node.querySelectorAll("tr").forEach((tr) => {
        const cells = Array.from(tr.querySelectorAll("th, td"))
          .map((c) => serializeInline(c).trim())
          .filter(Boolean);
        if (cells.length) rows.push(cells.join(" | "));
      });
      if (rows.length) blocks.push(rows.join("\n"));
      return;
    }

    if (hasBlockChild(node)) {
      for (const ch of node.childNodes) {
        collectBlocks(ch, blocks);
      }
    } else {
      const txt = serializeInline(node).replace(/[ \t]+\n/g, "\n").trim();
      if (txt) blocks.push(txt);
    }
  }

  function extractFormattedMessage(el) {
    if (!el) return "";
    try {
      const root = el.querySelector(".markdown") || el;
      const blocks = [];
      for (const ch of root.childNodes) {
        collectBlocks(ch, blocks);
      }
      const joined = blocks
        .map((b) => b.trim())
        .filter(Boolean)
        .join("\n\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      if (joined) return joined;
    } catch (e) {}

    const inner = (el.innerText || "").trim();
    if (inner) return inner;
    return (el.textContent || "").trim();
  }

  function doneCount() {
    let count = 0;
    // Ưu tiên đúng vùng nội dung chính (<main>) để loại trừ thanh lịch sử bên trái
    const root = document.querySelector("main") || document.querySelector("chat-window") || document;
    const nodes = root.querySelectorAll("span, div, p");
    for (const el of nodes) {
      if (el.childElementCount > 0) continue;
      const t = (el.textContent || "").trim();
      if (t === "Hoàn tất" || t === "Done") {
        count++;
      }
    }
    return count;
  }

  function getMessages() {
    const mc = Array.from(document.querySelectorAll("message-content"));
    if (mc.length > 0) return mc;
    return Array.from(document.querySelectorAll(".markdown"));
  }

  function isStopVisible() {
    const stops = document.querySelectorAll(
      'button[aria-label*="Dừng"], button[aria-label*="Stop"], mat-icon[data-mat-icon-name="stop"]'
    );
    for (const s of stops) {
      if (isVisible(s)) return true;
    }
    return false;
  }

  async function waitForTurnComplete(prevDone, prevMsgs, label, timeoutMs = 600000) {
    const t0 = Date.now();
    let prevText = "";
    let stableTicks = 0;

    while (Date.now() - t0 < timeoutMs) {
      if (location.hostname.includes("accounts.google.com")) {
        throw new Error("Phiên đăng nhập Gemini hết hạn");
      }

      const msgs = getMessages();
      const dCount = doneCount();
      const elapsed = Date.now() - t0;

      if (msgs.length > prevMsgs) {
        const lastEl = msgs[msgs.length - 1];
        const curText = extractFormattedMessage(lastEl);

        if (curText.length >= 1 && curText === prevText) {
          stableTicks++;
        } else {
          stableTicks = 0;
          prevText = curText;
        }

        // Chế độ Nhiệm vụ (chính): có nhãn Hoàn tất/Done mới + nội dung ổn định 3s
        if (dCount > prevDone && curText.length >= 1 && stableTicks >= 2) {
          return curText;
        }

        // Chế độ thường / Gem fallback: không còn nút Stop + ổn định 6s sau tối thiểu 6s
        if (elapsed >= 6000 && !isStopVisible() && curText.length >= 1 && stableTicks >= 4) {
          return curText;
        }
      }

      await sleep(1500);
    }

    throw new Error(`Quá thời gian chờ 10 phút (${label})`);
  }

  async function runAutomation() {
    let claimResp = await sendRuntimeMsg({ action: "DAMBC_CLAIM_JOB" });
    for (let attempt = 0; attempt < 5 && claimResp && !claimResp.claimed && claimResp.retry; attempt++) {
      await sleep(350);
      claimResp = await sendRuntimeMsg({ action: "DAMBC_CLAIM_JOB" });
    }
    if (!claimResp || !claimResp.claimed || !claimResp.job) {
      return; // Tab Gemini bình thường do người dùng mở -> đứng im 100%
    }

    window.__SA_DAMBC_AUTOMATOR_RUNNING = true;
    const job = claimResp.job;
    let keepAlivePort = null;
    let keepAliveTimer = null;

    try {
      try {
        keepAlivePort = chrome.runtime.connect({ name: "sa_keepalive_dambc_" + job.serial });
        keepAliveTimer = setInterval(() => {
          try {
            keepAlivePort.postMessage({ ping: true });
          } catch (e) {
            clearInterval(keepAliveTimer);
          }
        }, 20000);
      } catch (e) {}

      await sendRuntimeMsg({
        action: "DAMBC_STATUS",
        jobId: job.jobId,
        serial: job.serial,
        message: "Đang mở Gemini & chọn tab Nhiệm vụ..."
      });

      await waitForEditor(30000);
      await tryClickTasksTab(4000);

      // BƯỚC 1: Gửi Quẻ + Câu hỏi + Hồ sơ nguyên văn
      const prevDone1 = doneCount();
      const prevMsgs1 = getMessages().length;

      await sendRuntimeMsg({
        action: "DAMBC_STATUS",
        jobId: job.jobId,
        serial: job.serial,
        message: "Đang dán & gửi quẻ (Bước 1)..."
      });

      await insertAndSend(job.fullPrompt);
      const luanText = await waitForTurnComplete(prevDone1, prevMsgs1, "Bước 1 - Luận", 600000);

      await sendRuntimeMsg({
        action: "DAMBC_STEP1_DONE",
        jobId: job.jobId,
        serial: job.serial,
        luanText
      });

      // BƯỚC 2: Gửi lệnh viết lại (mặc định @vietlai)
      const step2Cmd = String(job.step2Cmd !== undefined ? job.step2Cmd : "@vietlai").trim();
      let finalContent = luanText;

      if (step2Cmd) {
        const prevDone2 = doneCount();
        const prevMsgs2 = getMessages().length;

        await sendRuntimeMsg({
          action: "DAMBC_STATUS",
          jobId: job.jobId,
          serial: job.serial,
          message: `✍️ Đang gửi ${step2Cmd} (Bước 2)...`
        });

        await sleep(800);
        await insertAndSend(step2Cmd);
        finalContent = await waitForTurnComplete(prevDone2, prevMsgs2, `Bước 2 - ${step2Cmd}`, 600000);
      }

      await sendRuntimeMsg({
        action: "DAMBC_COMPLETED",
        jobId: job.jobId,
        serial: job.serial,
        content: finalContent,
        rawContent: luanText
      });
    } catch (err) {
      await sendRuntimeMsg({
        action: "DAMBC_FAILED",
        jobId: job.jobId,
        serial: job.serial,
        error: (err && err.message) ? err.message : "Lỗi tự động hóa Gemini"
      });
    } finally {
      window.__SA_DAMBC_AUTOMATOR_RUNNING = false;
      if (keepAliveTimer) clearInterval(keepAliveTimer);
      try {
        if (keepAlivePort) keepAlivePort.disconnect();
      } catch (e) {}
    }
  }

  runAutomation();
})();
