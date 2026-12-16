(function () {
  "use strict";

  const STORAGE_KEY = "neijing_blackout_v1";
  const SYNC_CFG_KEY = "neijing_webdav_cfg_v1";
  const DEFAULT_SYNC_CFG = {
    url: "https://dav.jianguoyun.com/dav/NeijingClassroom/progress.json",
    user: "",
    pass: ""
  };
  const REVIEW_STEPS_DAYS = [1, 3, 7, 15, 30];
  const DAY_MS = 86400000;
  const ITEMS = Array.isArray(window.NEIJING_T1) ? window.NEIJING_T1 : [];

  let state = loadState();
  let syncCfg = loadSyncCfg();
  let syncTimer = null;
  let isSyncing = false;
  let webdavPending = {};
  let webdavSeq = 0;
  let mode = "normal"; // "normal" | "review" | "stuckPool"
  let filterBook = "all";
  let onlyUnfinished = false;
  let searchQuery = "";
  let currentId = resolveInitialId();
  let focusRowIdx = 0;
  let revealedMap = {}; // { rowKey: boolean }
  let revealTimers = {}; // { rowKey: timerId }
  let showSummary = false;
  let showNote = false;
  let flashTimer = null;
  let isFlashing = false;
  let reviewQueueIds = [];

  const $ = (id) => document.getElementById(id);
  const bookTabsEl = $("bookTabs");
  const blockListEl = $("blockList");
  const overallProgressText = $("overallProgressText");
  const overallPercentText = $("overallPercentText");
  const overallProgressBar = $("overallProgressBar");
  const mobileProgressBadge = $("mobileProgressBadge");
  const reviewQueueBtn = $("reviewQueueBtn");
  const reviewDueSpan = $("reviewDueSpan");
  const stuckPoolBtn = $("stuckPoolBtn");
  const stuckCountSpan = $("stuckCountSpan");
  const headerTitle = $("headerTitle");
  const headerSub = $("headerSub");
  const summaryPanel = $("summaryPanel");
  const summaryBtn = $("summaryBtn");
  const notePanel = $("notePanel");
  const noteBtn = $("noteBtn");
  const noteTextarea = $("noteTextarea");
  const sentenceListEl = $("sentenceList");
  const statusLeft = $("statusLeft");
  const statusFeedback = $("statusFeedback");
  const sidebarEl = $("sidebar");
  const sidebarBackdrop = $("sidebarBackdrop");

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        let mm = parsed.maskMode || "half";
        if (mm === "keyword") mm = "half";
        return {
          passedSentences: parsed.passedSentences || {},
          touchedIds: Array.isArray(parsed.touchedIds) ? parsed.touchedIds : [],
          review: parsed.review || {},
          notes: parsed.notes || {},
          itemUpdatedAt: parsed.itemUpdatedAt || {},
          lastId: parsed.lastId || null,
          maskMode: mm,
          fontSize: typeof parsed.fontSize === "number" ? parsed.fontSize : 19,
          onlyStuck: !!parsed.onlyStuck
        };
      }
    } catch (e) {}
    return {
      passedSentences: {},
      touchedIds: [],
      review: {},
      notes: {},
      itemUpdatedAt: {},
      lastId: null,
      maskMode: "half",
      fontSize: 19,
      onlyStuck: false
    };
  }

  function loadSyncCfg() {
    try {
      const raw = localStorage.getItem(SYNC_CFG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          url: parsed.url || DEFAULT_SYNC_CFG.url,
          user: parsed.user || DEFAULT_SYNC_CFG.user,
          pass: typeof parsed.pass === "string" ? parsed.pass : DEFAULT_SYNC_CFG.pass
        };
      }
    } catch (e) {}
    return Object.assign({}, DEFAULT_SYNC_CFG);
  }

  function saveSyncCfg() {
    try {
      localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(syncCfg));
    } catch (e) {}
  }

  function scheduleSync() {
    if (!syncCfg.url || !syncCfg.user || !syncCfg.pass) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = null;
      syncWithCloud(true);
    }, 4000);
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  function resolveInitialId() {
    if (state.lastId && ITEMS.some((x) => x.id === state.lastId)) {
      return state.lastId;
    }
    return ITEMS.length ? ITEMS[0].id : null;
  }

  function getItem(id) {
    return ITEMS.find((x) => x.id === id) || ITEMS[0] || null;
  }

  function splitSentences(text) {
    if (!text) return [];
    const primary = text
      .split(/(?<=[。？！；])/g)
      .map((s) => s.trim())
      .filter(Boolean);

    const out = [];
    primary.forEach((sent) => {
      if (sent.length <= 28) {
        out.push(sent);
      } else {
        const parts = sent
          .split(/(?<=[，：])/g)
          .map((s) => s.trim())
          .filter(Boolean);
        let buf = "";
        parts.forEach((p) => {
          if (buf && (buf + p).length > 26) {
            out.push(buf);
            buf = p;
          } else {
            buf += p;
          }
        });
        if (buf) out.push(buf);
      }
    });
    return out;
  }

  function getPassedSet(itemId) {
    const arr = state.passedSentences[itemId];
    return new Set(Array.isArray(arr) ? arr : []);
  }

  function markTouched(itemId) {
    if (!state.touchedIds.includes(itemId)) {
      state.touchedIds.push(itemId);
    }
  }

  function isItemAllPassed(item) {
    const sents = splitSentences(item.text);
    const passed = getPassedSet(item.id);
    return sents.length > 0 && sents.every((_, i) => passed.has(i));
  }

  function getDueItems() {
    const now = Date.now();
    return ITEMS.filter((it) => {
      const r = state.review[it.id];
      return r && r.dueAt <= now;
    });
  }

  function getStuckRows() {
    const rows = [];
    state.touchedIds.forEach((id) => {
      const item = getItem(id);
      if (!item || item.id !== id) return;
      const sents = splitSentences(item.text);
      const passed = getPassedSet(item.id);
      sents.forEach((text, idx) => {
        if (!passed.has(idx)) {
          rows.push({
            key: `${item.id}:${idx}`,
            item,
            sentIdx: idx,
            text
          });
        }
      });
    });
    return rows;
  }

  function updateReviewOnToggle(item) {
    const now = Date.now();
    const allDone = isItemAllPassed(item);
    const cur = state.review[item.id];
    if (allDone) {
      const nextStep = cur ? Math.min(cur.step + 1, REVIEW_STEPS_DAYS.length - 1) : 0;
      const days = REVIEW_STEPS_DAYS[nextStep];
      state.review[item.id] = { step: nextStep, dueAt: now + days * DAY_MS };
      setFeedback(`本条已全顺 ✓ 已安排 ${days} 天后回炉`, "success");
    } else if (cur) {
      state.review[item.id] = { step: 0, dueAt: now + DAY_MS };
    }
  }

  function clearAllRevealTimers() {
    Object.keys(revealTimers).forEach((k) => {
      clearTimeout(revealTimers[k]);
    });
    revealTimers = {};
  }

  function hideRevealedKey(key) {
    if (revealTimers[key]) {
      clearTimeout(revealTimers[key]);
      delete revealTimers[key];
    }
    revealedMap[key] = false;
  }

  function toggleRevealTemporarily(key, durationMs) {
    if (revealedMap[key]) {
      hideRevealedKey(key);
      return false;
    }
    if (revealTimers[key]) clearTimeout(revealTimers[key]);
    revealedMap[key] = true;
    revealTimers[key] = setTimeout(() => {
      delete revealTimers[key];
      revealedMap[key] = false;
      renderMain();
    }, durationMs);
    return true;
  }

  function setFeedback(msg, kind) {
    statusFeedback.textContent = msg || "";
    statusFeedback.className = "status-feedback" + (kind ? " " + kind : "");
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function speakText(text) {
    if (!text) return;
    if (window.AndroidTTS && typeof window.AndroidTTS.speak === "function") {
      try {
        window.AndroidTTS.speak(text);
        return;
      } catch (e) {}
    }
    if (!("speechSynthesis" in window)) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "zh-CN";
      u.rate = 0.95;
      window.speechSynthesis.speak(u);
    } catch (e) {}
  }

  function applyFontSize() {
    document.documentElement.style.setProperty("--text-size", `${state.fontSize}px`);
  }

  function buildBookTabs() {
    const books = ["all"];
    ITEMS.forEach((it) => {
      if (it.book && !books.includes(it.book)) books.push(it.book);
    });
    bookTabsEl.innerHTML = books
      .map((b) => {
        const label = b === "all" ? "全部" : b;
        return `<button class="book-tab${filterBook === b ? " active" : ""}" data-book="${escapeHtml(b)}">${escapeHtml(label)}</button>`;
      })
      .join("");

    bookTabsEl.querySelectorAll(".book-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        filterBook = btn.dataset.book;
        buildBookTabs();
        renderSidebar();
      });
    });
  }

  function renderSidebar() {
    const total = ITEMS.length;
    let passedBlocks = 0;
    ITEMS.forEach((it) => {
      if (isItemAllPassed(it)) passedBlocks++;
    });
    const pct = total ? Math.round((passedBlocks / total) * 100) : 0;
    overallProgressText.textContent = `已顺 ${passedBlocks} / ${total} 条`;
    overallPercentText.textContent = `${pct}%`;
    overallProgressBar.style.width = `${pct}%`;
    mobileProgressBadge.textContent = `${passedBlocks}/${total}`;

    const dueList = getDueItems();
    const stuckRows = getStuckRows();
    reviewDueSpan.textContent = dueList.length;
    stuckCountSpan.textContent = stuckRows.length;

    reviewQueueBtn.className =
      "btn btn-queue" + (mode === "review" ? " active" : dueList.length ? " has-items" : "");
    stuckPoolBtn.className =
      "btn btn-stuck" + (mode === "stuckPool" ? " active" : stuckRows.length ? " has-items" : "");

    const q = searchQuery.trim().toLowerCase();
    const filtered = ITEMS.filter((it) => {
      if (filterBook !== "all" && it.book !== filterBook) return false;
      if (onlyUnfinished && isItemAllPassed(it)) return false;
      if (q) {
        const note = state.notes[it.id] || "";
        const hay = `${it.book} ${it.chapter} ${it.title} ${it.summary} ${it.text} ${note}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    blockListEl.innerHTML = "";
    if (!filtered.length) {
      blockListEl.innerHTML = `<div class="muted" style="padding:16px;text-align:center;font-size:13px;">没有匹配的条文</div>`;
      return;
    }

    const now = Date.now();
    filtered.forEach((it) => {
      const sents = splitSentences(it.text);
      const passed = getPassedSet(it.id);
      const doneCnt = sents.filter((_, i) => passed.has(i)).length;
      const allDone = sents.length > 0 && doneCnt === sents.length;
      const rev = state.review[it.id];
      const isDue = rev && rev.dueAt <= now;
      const active = mode !== "stuckPool" && it.id === currentId;

      let badgeHtml = "";
      if (isDue) {
        badgeHtml = `<span class="block-due-badge">待回炉</span>`;
      } else if (allDone) {
        badgeHtml = `<span class="block-done-badge">✓ 已顺</span>`;
      }

      const ratio = sents.length ? Math.round((doneCnt / sents.length) * 100) : 0;
      const card = document.createElement("div");
      card.className = "block-card" + (active ? " active" : "");
      card.innerHTML = `
        <div class="block-top">
          <span>《${escapeHtml(it.book)}·${escapeHtml(it.chapter)}》</span>
          ${badgeHtml}
        </div>
        <div class="block-title">${escapeHtml(it.title)}</div>
        <div class="block-meta">
          <span>${doneCnt}/${sents.length} 句${state.notes[it.id] ? " · 📝" : ""}</span>
          <div class="mini-bar"><div class="mini-fill" style="width:${ratio}%"></div></div>
        </div>
      `;
      card.addEventListener("click", () => {
        closeMobileSidebar();
        openItem(it.id, "normal");
      });
      blockListEl.appendChild(card);
    });
  }

  function stripSpeakerPrefix(text) {
    const m = text.match(/^(黄帝问于岐伯曰：|黄帝问曰：|黄帝曰：|帝曰：|岐伯对曰：|岐伯曰：)/);
    if (m) {
      return { prefix: m[1], body: text.slice(m[1].length) };
    }
    return { prefix: "", body: text };
  }

  function renderMaskHtml(text, keywords, rowKey, revealed) {
    const showAll = isFlashing || revealed;
    if (state.maskMode === "full") {
      return `<span class="mask-block${showAll ? " revealed" : ""}">${escapeHtml(text)}</span>`;
    }

    const { prefix, body } = stripSpeakerPrefix(text);
    const prefixHtml = prefix ? `<span class="muted">${escapeHtml(prefix)}</span>` : "";

    if (state.maskMode === "head") {
      const headLen = Math.min(2, body.length);
      const head = body.slice(0, headLen);
      const tail = body.slice(headLen);
      return `${prefixHtml}<span class="mask-head">${escapeHtml(head)}</span><span class="mask-block${showAll ? " revealed" : ""}">${escapeHtml(tail)}</span>`;
    }

    // half mode: 遮半句（隔半句大片遮黑，单句无逗号则前35%明文、后65%遮黑）
    const parts = body
      .split(/(?<=[，、：；])/g)
      .map((s) => s.trim())
      .filter(Boolean);

    if (parts.length >= 2) {
      return (
        prefixHtml +
        parts
          .map((p, idx) => {
            if (idx % 2 === 0) {
              return escapeHtml(p);
            }
            const subKey = `${rowKey}#${idx}`;
            const subRev = showAll || !!revealedMap[subKey];
            return `<span class="mask-block${subRev ? " revealed" : ""}" data-subkey="${escapeHtml(subKey)}">${escapeHtml(p)}</span>`;
          })
          .join("")
      );
    }

    const cut = Math.max(2, Math.floor(body.length * 0.35));
    return `${prefixHtml}${escapeHtml(body.slice(0, cut))}<span class="mask-block${showAll ? " revealed" : ""}">${escapeHtml(body.slice(cut))}</span>`;
  }

  function getActiveRows() {
    if (mode === "stuckPool") {
      return getStuckRows();
    }
    const item = getItem(currentId);
    if (!item) return [];
    return splitSentences(item.text).map((text, idx) => ({
      key: `${item.id}:${idx}`,
      item,
      sentIdx: idx,
      text
    }));
  }

  function renderMain() {
    document.querySelectorAll(".mask-tab").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === state.maskMode);
    });
    $("onlyStuckChk").checked = state.onlyStuck;

    const rows = getActiveRows();
    if (focusRowIdx >= rows.length) focusRowIdx = Math.max(0, rows.length - 1);

    if (mode === "stuckPool") {
      headerTitle.textContent = "卡壳句集中练";
      headerSub.textContent = "只展示你背过但还没标「顺了」的句子，点「顺了」即消掉";
      summaryBtn.classList.add("hidden");
      noteBtn.classList.add("hidden");
      summaryPanel.classList.add("hidden");
      notePanel.classList.add("hidden");
      statusLeft.textContent = `剩余卡壳 ${rows.length} 句`;
    } else {
      const item = getItem(currentId);
      if (!item) return;
      summaryBtn.classList.remove("hidden");
      noteBtn.classList.remove("hidden");

      const prefix = mode === "review" ? "【今日回炉】" : "";
      headerTitle.textContent = `${prefix}《${item.book}·${item.chapter}》 · ${item.title}`;
      const rev = state.review[item.id];
      const revTxt = rev
        ? rev.dueAt <= Date.now()
          ? " · 到期回炉"
          : ` · 下次复习 ${Math.max(1, Math.ceil((rev.dueAt - Date.now()) / DAY_MS))} 天后`
        : "";
      headerSub.textContent = `${rows.length} 句${revTxt}`;

      summaryPanel.textContent = item.summary || "暂无提要";
      summaryPanel.classList.toggle("hidden", !showSummary);
      summaryBtn.className = showSummary ? "btn btn-hint btn-sm" : "btn btn-soft btn-sm";

      noteTextarea.value = state.notes[item.id] || "";
      notePanel.classList.toggle("hidden", !showNote);
      noteBtn.className = showNote || state.notes[item.id] ? "btn btn-primary-soft btn-sm" : "btn btn-soft btn-sm";

      const passedCnt = rows.filter((r) => getPassedSet(r.item.id).has(r.sentIdx)).length;
      statusLeft.textContent = `本条进度 ${passedCnt} / ${rows.length} 句`;
    }

    sentenceListEl.innerHTML = "";
    if (!rows.length) {
      sentenceListEl.innerHTML = `<div class="muted" style="text-align:center;padding:40px 12px;font-size:15px;">太棒了，当前没有卡壳句！点击左侧条文继续默背吧。</div>`;
      return;
    }

    rows.forEach((row, rIdx) => {
      const passedSet = getPassedSet(row.item.id);
      const isPassed = passedSet.has(row.sentIdx);
      const collapsed = mode !== "stuckPool" && state.onlyStuck && isPassed;
      const isFocused = rIdx === focusRowIdx;
      const isRevealed = !!revealedMap[row.key];

      const card = document.createElement("div");
      card.className =
        "sentence-card" +
        (isFocused ? " focused" : "") +
        (isPassed ? " passed" : "") +
        (collapsed ? " collapsed-passed" : "");
      card.dataset.ridx = String(rIdx);

      if (collapsed) {
        card.innerHTML = `
          <div class="sentence-body">✓ ${escapeHtml(row.text)}</div>
          <button class="pass-btn is-passed" type="button">✓ 顺了</button>
        `;
      } else {
        const sourceTag =
          mode === "stuckPool"
            ? `<span class="sentence-source-tag">《${escapeHtml(row.item.book)}·${escapeHtml(row.item.chapter)}》${escapeHtml(row.item.title)}</span>`
            : "";
        const bodyHtml = renderMaskHtml(row.text, row.item.keywords, row.key, isRevealed);
        card.innerHTML = `
          <div class="sentence-body">${sourceTag}${bodyHtml}</div>
          <button class="pass-btn${isPassed ? " is-passed" : ""}" type="button">${isPassed ? "✓ 顺了" : "顺了"}</button>
        `;
      }

      card.addEventListener("click", (e) => {
        if (e.target.closest(".pass-btn")) return;
        focusRowIdx = rIdx;
        markTouched(row.item.id);

        const sub = e.target.closest("[data-subkey]");
        if (sub && state.maskMode === "half") {
          toggleRevealTemporarily(sub.dataset.subkey, 2500);
        } else {
          toggleRevealTemporarily(row.key, 2500);
        }
        saveState();
        renderMain();
      });

      card.querySelector(".pass-btn").addEventListener("click", (e) => {
        e.stopPropagation();
        toggleSentencePassed(row, rIdx);
      });

      sentenceListEl.appendChild(card);
    });
  }

  function toggleSentencePassed(row, rIdx) {
    const itemId = row.item.id;
    markTouched(itemId);
    const set = getPassedSet(itemId);
    if (set.has(row.sentIdx)) {
      set.delete(row.sentIdx);
      setFeedback("已移回卡壳句，继续磨一下。", "hint");
    } else {
      set.add(row.sentIdx);
      setFeedback("标为顺了 ✓", "success");
    }
    state.passedSentences[itemId] = Array.from(set);
    state.itemUpdatedAt[itemId] = Date.now();
    updateReviewOnToggle(row.item);
    saveState();
    scheduleSync();

    // Auto advance focus to next unpassed sentence
    const rows = getActiveRows();
    const nextIdx = rows.findIndex((r, idx) => idx > rIdx && !getPassedSet(r.item.id).has(r.sentIdx));
    if (nextIdx >= 0) focusRowIdx = nextIdx;

    renderSidebar();
    renderMain();
  }

  function openItem(id, newMode) {
    mode = newMode || "normal";
    currentId = id;
    state.lastId = id;
    focusRowIdx = 0;
    clearAllRevealTimers();
    revealedMap = {};
    saveState();
    setFeedback("");
    renderSidebar();
    renderMain();
  }

  function startReviewMode() {
    const due = getDueItems();
    if (!due.length) {
      setFeedback("今天没有到期的回炉条文，继续背新条文吧！", "success");
      return;
    }
    reviewQueueIds = due.slice(0, 8).map((x) => x.id);
    openItem(reviewQueueIds[0], "review");
    setFeedback(`今日回炉：共 ${reviewQueueIds.length} 条（封顶8条）`, "hint");
  }

  function startStuckPoolMode() {
    const rows = getStuckRows();
    if (!rows.length) {
      setFeedback("目前没有卡壳句，全部都很顺！", "success");
      return;
    }
    mode = "stuckPool";
    focusRowIdx = 0;
    revealedMap = {};
    setFeedback(`卡壳句集中练：共 ${rows.length} 句`, "hint");
    renderSidebar();
    renderMain();
  }

  function navigateItem(delta) {
    if (mode === "stuckPool") {
      mode = "normal";
    }
    if (mode === "review" && reviewQueueIds.length) {
      const idx = reviewQueueIds.indexOf(currentId);
      const nextIdx = (idx + delta + reviewQueueIds.length) % reviewQueueIds.length;
      openItem(reviewQueueIds[nextIdx], "review");
      return;
    }
    const idx = ITEMS.findIndex((x) => x.id === currentId);
    if (idx < 0 || !ITEMS.length) return;
    const nextIdx = (idx + delta + ITEMS.length) % ITEMS.length;
    openItem(ITEMS[nextIdx].id, "normal");
  }

  function triggerFlash() {
    if (flashTimer) clearTimeout(flashTimer);
    isFlashing = true;
    renderMain();
    setFeedback("闪现原文 2 秒...", "hint");
    flashTimer = setTimeout(() => {
      isFlashing = false;
      flashTimer = null;
      renderMain();
      setFeedback("");
    }, 2000);
  }

  function coverAll() {
    clearAllRevealTimers();
    revealedMap = {};
    isFlashing = false;
    if (flashTimer) {
      clearTimeout(flashTimer);
      flashTimer = null;
    }
    renderMain();
    setFeedback("已全部盖黑，开始默背！", "hint");
  }

  function closeMobileSidebar() {
    sidebarEl.classList.remove("open");
    sidebarBackdrop.classList.remove("open");
  }

  // ======================== EVENTS ========================
  $("onlyUnfinishedChk").addEventListener("change", (e) => {
    onlyUnfinished = e.target.checked;
    renderSidebar();
  });

  $("searchInput").addEventListener("input", (e) => {
    searchQuery = e.target.value;
    renderSidebar();
  });

  reviewQueueBtn.addEventListener("click", () => {
    closeMobileSidebar();
    startReviewMode();
  });

  stuckPoolBtn.addEventListener("click", () => {
    closeMobileSidebar();
    startStuckPoolMode();
  });

  document.querySelectorAll(".mask-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.maskMode = btn.dataset.mode;
      clearAllRevealTimers();
      revealedMap = {};
      saveState();
      renderMain();
    });
  });

  $("flashBtn").addEventListener("click", triggerFlash);
  summaryBtn.addEventListener("click", () => {
    showSummary = !showSummary;
    renderMain();
  });
  noteBtn.addEventListener("click", () => {
    showNote = !showNote;
    renderMain();
    if (showNote) noteTextarea.focus();
  });

  noteTextarea.addEventListener("input", () => {
    if (mode === "stuckPool") return;
    const item = getItem(currentId);
    if (!item) return;
    state.notes[item.id] = noteTextarea.value;
    state.itemUpdatedAt[item.id] = Date.now();
    saveState();
    scheduleSync();
    renderSidebar();
  });

  $("onlyStuckChk").addEventListener("change", (e) => {
    state.onlyStuck = e.target.checked;
    saveState();
    renderMain();
  });

  $("fontDownBtn").addEventListener("click", () => {
    state.fontSize = Math.max(15, state.fontSize - 2);
    applyFontSize();
    saveState();
  });

  $("fontUpBtn").addEventListener("click", () => {
    state.fontSize = Math.min(28, state.fontSize + 2);
    applyFontSize();
    saveState();
  });

  $("speakBtn").addEventListener("click", () => {
    const rows = getActiveRows();
    if (mode === "stuckPool" && rows[focusRowIdx]) {
      speakText(rows[focusRowIdx].text);
    } else {
      const item = getItem(currentId);
      if (item) speakText(item.text);
    }
  });

  $("prevBtn").addEventListener("click", () => navigateItem(-1));
  $("nextBtn").addEventListener("click", () => navigateItem(1));
  $("coverAllBtn").addEventListener("click", coverAll);
  $("randomBtn").addEventListener("click", () => {
    if (!ITEMS.length) return;
    const pool = onlyUnfinished ? ITEMS.filter((x) => !isItemAllPassed(x)) : ITEMS;
    const list = pool.length ? pool : ITEMS;
    const pick = list[Math.floor(Math.random() * list.length)];
    openItem(pick.id, "normal");
  });

  $("toggleSidebarBtn").addEventListener("click", () => {
    sidebarEl.classList.add("open");
    sidebarBackdrop.classList.add("open");
  });
  sidebarBackdrop.addEventListener("click", closeMobileSidebar);

  $("exportBtn").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "neijing_blackout_backup.json";
    a.click();
    URL.revokeObjectURL(url);
    setFeedback("已导出进度与笔记备份。", "success");
  });

  $("importBtn").addEventListener("click", () => $("importFileInput").click());
  $("importFileInput").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        if (parsed && parsed.passedSentences) {
          state = Object.assign(loadState(), parsed);
          saveState();
          applyFontSize();
          renderSidebar();
          renderMain();
          setFeedback("备份导入成功！", "success");
        }
      } catch (err) {
        setFeedback("导入失败：JSON 格式不正确。", "hint");
      }
    };
    reader.readAsText(file, "utf-8");
    e.target.value = "";
  });

  // Keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    const tag = (document.activeElement && document.activeElement.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA") return;

    const rows = getActiveRows();
    const key = (e.key || "").toUpperCase();

    if (e.code === "Space") {
      e.preventDefault();
      if (!rows.length) return;
      const curRow = rows[focusRowIdx];
      markTouched(curRow.item.id);
      if (!revealedMap[curRow.key]) {
        toggleRevealTemporarily(curRow.key, 2500);
      } else if (focusRowIdx + 1 < rows.length) {
        focusRowIdx++;
        toggleRevealTemporarily(rows[focusRowIdx].key, 2500);
      }
      saveState();
      renderMain();
      return;
    }

    if (key === "Z") {
      e.preventDefault();
      if (!rows.length) return;
      const curRow = rows[focusRowIdx];
      if (revealedMap[curRow.key]) {
        hideRevealedKey(curRow.key);
      } else if (focusRowIdx > 0) {
        focusRowIdx--;
        hideRevealedKey(rows[focusRowIdx].key);
      }
      renderMain();
      return;
    }

    if (key === "A") {
      e.preventDefault();
      if (rows[focusRowIdx]) toggleSentencePassed(rows[focusRowIdx], focusRowIdx);
      return;
    }

    if (key === "B") {
      e.preventDefault();
      triggerFlash();
      return;
    }

    if (key === "C") {
      e.preventDefault();
      coverAll();
      return;
    }

    if (e.key === "1" || e.key === "2" || e.key === "3") {
      e.preventDefault();
      state.maskMode = e.key === "1" ? "half" : e.key === "2" ? "head" : "full";
      clearAllRevealTimers();
      revealedMap = {};
      saveState();
      renderMain();
      return;
    }

    if (e.key === "Enter" || e.key === "ArrowRight") {
      e.preventDefault();
      navigateItem(1);
      return;
    }

    if (e.key === "ArrowLeft") {
      e.preventDefault();
      navigateItem(-1);
    }
  });

  // ======================== WEBDAV SYNC ========================
  if (window.chrome && window.chrome.webview) {
    window.chrome.webview.addEventListener("message", (event) => {
      try {
        const msg = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        if (msg && msg.type === "webdav_resp" && webdavPending[msg.reqId]) {
          const resolver = webdavPending[msg.reqId];
          delete webdavPending[msg.reqId];
          resolver.resolve(msg);
        }
      } catch (e) {}
    });
  }

  window.__onAndroidSyncResp = function (rawJson) {
    try {
      const msg = typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;
      if (msg && msg.reqId && webdavPending[msg.reqId]) {
        const resolver = webdavPending[msg.reqId];
        delete webdavPending[msg.reqId];
        resolver.resolve(msg);
      }
    } catch (e) {}
  };

  function webdavRequest(method, url, user, pass, body) {
    return new Promise((resolve, reject) => {
      const reqId = "wd_" + (++webdavSeq) + "_" + Date.now();
      const timer = setTimeout(() => {
        if (webdavPending[reqId]) {
          delete webdavPending[reqId];
          reject(new Error("同步超时"));
        }
      }, 16000);

      webdavPending[reqId] = {
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res);
        }
      };

      if (window.chrome && window.chrome.webview) {
        window.chrome.webview.postMessage(
          JSON.stringify({ type: "webdav", reqId, method, url, user, pass, body: body || null })
        );
      } else if (window.AndroidSync && typeof window.AndroidSync.request === "function") {
        window.AndroidSync.request(reqId, method, url, user, pass, body || "");
      } else {
        clearTimeout(timer);
        delete webdavPending[reqId];
        reject(new Error("当前纯浏览器环境受跨域限制，请用桌面端或手机 APK 同步"));
      }
    });
  }

  function mergeStates(local, remote) {
    if (!remote || typeof remote !== "object") return { merged: local, changedLocal: false };
    let changedLocal = false;

    const merged = {
      passedSentences: Object.assign({}, local.passedSentences),
      touchedIds: Array.from(new Set([].concat(local.touchedIds || [], remote.touchedIds || []))),
      review: Object.assign({}, local.review),
      notes: Object.assign({}, local.notes),
      itemUpdatedAt: Object.assign({}, local.itemUpdatedAt),
      lastId: local.lastId || remote.lastId || null,
      maskMode: local.maskMode || "half",
      fontSize: local.fontSize || 19,
      onlyStuck: !!local.onlyStuck
    };

    if (merged.touchedIds.length !== (local.touchedIds || []).length) {
      changedLocal = true;
    }

    const rTimes = remote.itemUpdatedAt || {};
    const lTimes = local.itemUpdatedAt || {};
    const allIds = new Set(
      [].concat(
        Object.keys(local.passedSentences || {}),
        Object.keys(remote.passedSentences || {}),
        Object.keys(local.notes || {}),
        Object.keys(remote.notes || {}),
        Object.keys(lTimes),
        Object.keys(rTimes)
      )
    );

    allIds.forEach((id) => {
      const lt = lTimes[id] || 0;
      const rt = rTimes[id] || 0;
      const hasRemote =
        (remote.passedSentences && Object.prototype.hasOwnProperty.call(remote.passedSentences, id)) ||
        (remote.notes && Object.prototype.hasOwnProperty.call(remote.notes, id)) ||
        rt > 0;

      if (hasRemote && rt > lt) {
        if (remote.passedSentences && Object.prototype.hasOwnProperty.call(remote.passedSentences, id)) {
          merged.passedSentences[id] = remote.passedSentences[id];
        }
        if (remote.review && Object.prototype.hasOwnProperty.call(remote.review, id)) {
          merged.review[id] = remote.review[id];
        }
        if (remote.notes && Object.prototype.hasOwnProperty.call(remote.notes, id)) {
          merged.notes[id] = remote.notes[id];
        }
        merged.itemUpdatedAt[id] = rt;
        changedLocal = true;
      }
    });

    return { merged, changedLocal };
  }

  async function syncWithCloud(silent) {
    if (isSyncing) return;
    if (!syncCfg.url || !syncCfg.user || !syncCfg.pass) {
      if (!silent) openSyncModal();
      return;
    }

    isSyncing = true;
    if (!silent) setFeedback("正在与坚果云同步...", "hint");
    try {
      const getRes = await webdavRequest("GET", syncCfg.url, syncCfg.user, syncCfg.pass, null);
      if (getRes.error) throw new Error(getRes.error);

      let remoteState = null;
      if (getRes.status === 200 && getRes.text) {
        try {
          remoteState = JSON.parse(getRes.text);
        } catch (e) {}
      } else if (getRes.status !== 404) {
        throw new Error(`云端读取失败 (HTTP ${getRes.status})`);
      }

      const { merged, changedLocal } = mergeStates(state, remoteState);
      if (changedLocal) {
        state = merged;
        saveState();
        renderSidebar();
        renderMain();
      }

      const payload = JSON.stringify(merged);
      let putRes = await webdavRequest("PUT", syncCfg.url, syncCfg.user, syncCfg.pass, payload);
      if (putRes.status === 409 || putRes.status === 404) {
        const dirUrl = syncCfg.url.replace(/\/[^\/]+$/, "/");
        await webdavRequest("MKCOL", dirUrl, syncCfg.user, syncCfg.pass, null);
        putRes = await webdavRequest("PUT", syncCfg.url, syncCfg.user, syncCfg.pass, payload);
      }
      if (putRes.error || putRes.status < 200 || putRes.status >= 300) {
        throw new Error(putRes.error || `云端保存失败 (HTTP ${putRes.status})`);
      }

      const t = new Date();
      const hm = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
      setFeedback(`☁ 已同步 (${hm})`, "success");
    } catch (err) {
      if (!silent) {
        setFeedback(`同步失败: ${err.message}`, "hint");
      }
    } finally {
      isSyncing = false;
    }
  }

  function openSyncModal() {
    $("syncUrlInput").value = syncCfg.url;
    $("syncUserInput").value = syncCfg.user;
    $("syncPassInput").value = syncCfg.pass;
    $("syncModal").classList.remove("hidden");
  }

  $("syncNowBtn").addEventListener("click", () => syncWithCloud(false));
  $("syncCfgBtn").addEventListener("click", openSyncModal);
  $("syncCancelBtn").addEventListener("click", () => $("syncModal").classList.add("hidden"));
  $("syncSaveBtn").addEventListener("click", () => {
    syncCfg = {
      url: $("syncUrlInput").value.trim(),
      user: $("syncUserInput").value.trim(),
      pass: $("syncPassInput").value.trim()
    };
    saveSyncCfg();
    $("syncModal").classList.add("hidden");
    syncWithCloud(false);
  });

  applyFontSize();
  buildBookTabs();
  renderSidebar();
  renderMain();
  setTimeout(() => syncWithCloud(true), 1200);
})();
