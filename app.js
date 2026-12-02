(function () {
  'use strict';

  const CONFIG = window.SCHEDULE_CONFIG;
  const STORAGE_KEY = 'tud_d2024_schedule_v1';
  const HOUR_HEIGHT = 62; // Khớp với --hour-height trong styles.css
  const TOTAL_MINUTES = CONFIG.END_MIN - CONFIG.START_MIN;
  const GRID_HEIGHT = (TOTAL_MINUTES / 60) * HOUR_HEIGHT;

  // -----------------------------
  // State
  // -----------------------------
  const state = {
    events: [],
    notes: [],
    filters: {
      'study-table': true,
      'study-img': true,
      'work': true,
      'personal': true,
    },
    search: '',
    view: 'grid',
    theme: 'light',
    snapMinutes: 15,
    locked: false,
    selectedDay: getTodayDayId(),
    mobileLayoutMode: 'today', // 'today' (1 ngày chỉ xem) | 'week' (cả tuần kéo thả)
    undoStack: [],
    conflictCursor: 0,
  };

  function isMobileViewport() {
    return window.innerWidth <= 768;
  }

  function isDrawerViewport() {
    return window.innerWidth <= 960;
  }

  // -----------------------------
  // Helpers: Time & Formatting
  // -----------------------------
  function toMinutes(hhmm) {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
  }

  function toHHMM(minutes) {
    const clamped = Math.max(0, Math.min(23 * 60 + 55, Math.round(minutes)));
    const h = Math.floor(clamped / 60);
    const m = clamped % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }

  function minToY(minutes) {
    return ((minutes - CONFIG.START_MIN) / 60) * HOUR_HEIGHT;
  }

  function yToMin(y) {
    return CONFIG.START_MIN + (y / HOUR_HEIGHT) * 60;
  }

  function snapMin(minutes, step) {
    return Math.round(minutes / step) * step;
  }

  function formatHours(totalMinutes) {
    const hrs = totalMinutes / 60;
    return Number.isInteger(hrs) ? `${hrs}h` : `${hrs.toFixed(1)}h`;
  }

  function getDayObj(dayId) {
    return CONFIG.DAYS.find((d) => d.id === Number(dayId)) || CONFIG.DAYS[0];
  }

  function getTodayDayId() {
    const jsDay = new Date().getDay(); // 0=CN, 1=T2 .. 6=T7
    return jsDay === 0 ? 8 : jsDay + 1;
  }

  function generateId(prefix = 'ev') {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  }

  function cloneEvents(list) {
    return list.map((e) => ({ ...e }));
  }

  // -----------------------------
  // Persistence & Undo
  // -----------------------------
  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.events)) state.events = parsed.events;
        else state.events = cloneEvents(window.INITIAL_EVENTS);

        if (Array.isArray(parsed.notes)) state.notes = parsed.notes;
        else state.notes = CONFIG.DEFAULT_NOTES.map((n) => ({ ...n }));

        if (parsed.filters) state.filters = { ...state.filters, ...parsed.filters };
        if (parsed.theme === 'dark' || parsed.theme === 'light') state.theme = parsed.theme;
        if (parsed.snapMinutes === 5 || parsed.snapMinutes === 15) state.snapMinutes = parsed.snapMinutes;
        if (typeof parsed.locked === 'boolean') state.locked = parsed.locked;
        if (parsed.view === 'grid' || parsed.view === 'list') state.view = parsed.view;
        return;
      }
    } catch (err) {
      console.warn('Không đọc được localStorage:', err);
    }
    state.events = cloneEvents(window.INITIAL_EVENTS);
    state.notes = CONFIG.DEFAULT_NOTES.map((n) => ({ ...n }));
    // Trên điện thoại cảm ứng, mặc định khóa kéo thả ở lần mở đầu để tránh kéo nhầm
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
      state.locked = true;
    }
  }

  function saveState() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          events: state.events,
          notes: state.notes,
          filters: state.filters,
          theme: state.theme,
          snapMinutes: state.snapMinutes,
          locked: state.locked,
          view: state.view,
        })
      );
    } catch (err) {
      console.warn('Không lưu được localStorage:', err);
    }
  }

  function pushUndo() {
    state.undoStack.push(cloneEvents(state.events));
    if (state.undoStack.length > 30) state.undoStack.shift();
    updateUndoBtn();
  }

  function undo() {
    if (state.undoStack.length === 0) return;
    state.events = state.undoStack.pop();
    saveState();
    renderAll();
    updateUndoBtn();
    showToast('Đã hoàn tác thao tác trước');
  }

  function updateUndoBtn() {
    const disabled = state.undoStack.length === 0;
    document.getElementById('undoBtn').disabled = disabled;
    const mobUndo = document.getElementById('mobileUndoMenuBtn');
    if (mobUndo) mobUndo.disabled = disabled;
  }

  // -----------------------------
  // Filtering & Overlap Engine
  // -----------------------------
  function getVisibleEvents() {
    const q = state.search.trim().toLowerCase();
    return state.events.filter((ev) => {
      if (!state.filters[ev.category]) return false;
      if (!q) return true;
      const haystack = `${ev.title} ${ev.person || ''} ${ev.location || ''} ${ev.notes || ''}`.toLowerCase();
      return haystack.includes(q);
    });
  }

  // Tính toán cột song song cho các lịch trùng giờ trong cùng 1 ngày
  function layoutDayEvents(dayEvents) {
    const items = dayEvents
      .map((ev) => ({
        ev,
        start: toMinutes(ev.startTime),
        end: toMinutes(ev.endTime),
        col: 0,
        totalCols: 1,
        hasConflict: false,
      }))
      .sort((a, b) => a.start - b.start || b.end - a.end);

    const clusters = [];
    let currentCluster = [];
    let clusterEnd = -1;

    for (const item of items) {
      if (currentCluster.length === 0 || item.start < clusterEnd) {
        currentCluster.push(item);
        clusterEnd = Math.max(clusterEnd, item.end);
      } else {
        clusters.push(currentCluster);
        currentCluster = [item];
        clusterEnd = item.end;
      }
    }
    if (currentCluster.length > 0) clusters.push(currentCluster);

    for (const cluster of clusters) {
      const colEnds = [];
      for (const item of cluster) {
        let placed = false;
        for (let c = 0; c < colEnds.length; c++) {
          if (colEnds[c] <= item.start) {
            item.col = c;
            colEnds[c] = item.end;
            placed = true;
            break;
          }
        }
        if (!placed) {
          item.col = colEnds.length;
          colEnds.push(item.end);
        }
      }
      const total = colEnds.length;
      for (const item of cluster) {
        item.totalCols = total;
        item.hasConflict = total > 1;
      }
    }

    return items;
  }

  function findConflictPairs(events) {
    const pairs = [];
    for (const day of CONFIG.DAYS) {
      const dayEvs = events
        .filter((e) => Number(e.day) === day.id)
        .map((e) => ({ e, s: toMinutes(e.startTime), en: toMinutes(e.endTime) }))
        .sort((a, b) => a.s - b.s);

      for (let i = 0; i < dayEvs.length; i++) {
        for (let j = i + 1; j < dayEvs.length; j++) {
          if (dayEvs[j].s < dayEvs[i].en) {
            pairs.push([dayEvs[i].e, dayEvs[j].e]);
          } else {
            break;
          }
        }
      }
    }
    return pairs;
  }

  // -----------------------------
  // Rendering: Axis, Grid, Cards
  // -----------------------------
  function renderCalendarSkeleton() {
    const header = document.getElementById('calendarHeader');
    const timeAxis = document.getElementById('timeAxis');
    const dayColumns = document.getElementById('dayColumns');
    const todayId = getTodayDayId();

    // Header
    header.innerHTML = '<div class="time-col-header">Giờ / Tiết</div>';
    for (const day of CONFIG.DAYS) {
      const el = document.createElement('div');
      el.className = 'day-header' + (day.id === todayId ? ' is-today' : '');
      el.dataset.dayHeader = day.id;
      el.innerHTML = `
        <span class="day-name">${day.short}</span>
        <span class="day-summary" id="daySummary-${day.id}">0 buổi</span>
      `;
      header.appendChild(el);
    }

    // Time Axis
    timeAxis.style.height = `${GRID_HEIGHT}px`;
    timeAxis.innerHTML = '';

    // Ca bands (Ca 1..5)
    const caBands = [
      { label: 'Ca 1', start: '06:45', end: '09:25' },
      { label: 'Ca 2', start: '09:30', end: '12:10' },
      { label: 'Ca 3', start: '12:45', end: '15:25' },
      { label: 'Ca 4', start: '15:30', end: '18:10' },
      { label: 'Ca 5', start: '18:15', end: '20:55' },
    ];
    for (const band of caBands) {
      const top = minToY(toMinutes(band.start));
      const height = minToY(toMinutes(band.end)) - top;
      const div = document.createElement('div');
      div.className = 'ca-band';
      div.style.top = `${top}px`;
      div.style.height = `${height}px`;
      div.textContent = band.label;
      timeAxis.appendChild(div);
    }

    // Hour ticks (07:00 .. 23:00)
    for (let h = 7; h <= 23; h++) {
      const top = minToY(h * 60);
      const tick = document.createElement('div');
      tick.className = 'time-tick';
      tick.style.top = `${top}px`;
      tick.textContent = `${String(h).padStart(2, '0')}:00`;
      timeAxis.appendChild(tick);
    }

    // Day Columns
    dayColumns.innerHTML = '';
    for (const day of CONFIG.DAYS) {
      const col = document.createElement('div');
      col.className = 'day-col' + (day.id === todayId ? ' is-today' : '');
      col.dataset.day = day.id;
      col.style.height = `${GRID_HEIGHT}px`;

      for (let h = 7; h <= 23; h++) {
        const line = document.createElement('div');
        line.className = 'hour-line';
        line.style.top = `${minToY(h * 60)}px`;
        col.appendChild(line);

        if (h < 23) {
          const half = document.createElement('div');
          half.className = 'half-hour-line';
          half.style.top = `${minToY(h * 60 + 30)}px`;
          col.appendChild(half);
        }
      }
      dayColumns.appendChild(col);
    }
  }

  function renderGridEvents() {
    const visible = getVisibleEvents();
    const dayCols = document.querySelectorAll('.day-col');

    dayCols.forEach((col) => {
      const dayId = Number(col.dataset.day);
      // Clear existing cards (keep hour lines)
      col.querySelectorAll('.event-card').forEach((n) => n.remove());

      const dayEvents = visible.filter((e) => Number(e.day) === dayId);
      const laidOut = layoutDayEvents(dayEvents);

      // Update day header summary
      const totalDayMins = dayEvents.reduce((acc, e) => acc + (toMinutes(e.endTime) - toMinutes(e.startTime)), 0);
      const sumEl = document.getElementById(`daySummary-${dayId}`);
      if (sumEl) {
        if (isMobileViewport() && state.mobileLayoutMode === 'week') {
          sumEl.textContent = dayEvents.length ? `${dayEvents.length}` : '-';
        } else {
          sumEl.textContent = dayEvents.length ? `${dayEvents.length} buổi • ${formatHours(totalDayMins)}` : 'Trống';
        }
      }

      for (const item of laidOut) {
        const { ev, start, end, col: colIdx, totalCols, hasConflict } = item;
        const cat = CONFIG.CATEGORIES[ev.category] || CONFIG.CATEGORIES['personal'];

        const top = minToY(start);
        const height = Math.max(24, minToY(end) - top);
        const widthPct = 100 / totalCols;
        const leftPct = colIdx * widthPct;

        const card = document.createElement('div');
        card.className =
          'event-card' +
          (hasConflict ? ' has-conflict' : '') +
          (ev.locked ? ' is-ev-locked' : '');
        card.dataset.id = ev.id;
        card.style.top = `${top}px`;
        card.style.height = `${height}px`;
        card.style.left = `calc(${leftPct}% + 3px)`;
        card.style.width = `calc(${widthPct}% - 6px)`;
        card.style.setProperty('--ev-bg', cat.bg);
        card.style.setProperty('--ev-dark-bg', cat.darkBg);
        card.style.setProperty('--ev-border', cat.border);
        card.style.setProperty('--ev-color', cat.color);

        const subText = [ev.location, ev.person].filter(Boolean).join(' • ');
        const lockIconHtml = ev.locked
          ? '<span class="lock-badge" title="Lịch đã khóa cố định"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></span>'
          : '';

        card.innerHTML = `
          <div class="event-top-row">
            <span class="event-time">${ev.startTime}–${ev.endTime}</span>
            <div class="event-badges">
              ${lockIconHtml}
              ${hasConflict ? '<span class="conflict-pill" title="Trùng giờ với lịch khác">Trùng</span>' : ''}
              <span class="event-drag-grip" title="Kéo để di chuyển">⋮⋮</span>
              <button class="event-quick-del" type="button" title="Xóa lịch" aria-label="Xóa">×</button>
            </div>
          </div>
          <div class="event-title"></div>
          ${height >= 54 && subText ? `<div class="event-sub"></div>` : ''}
          <div class="event-resize-handle" title="Kéo để đổi thời lượng"></div>
        `;

        card.querySelector('.event-title').textContent = ev.title;
        const subEl = card.querySelector('.event-sub');
        if (subEl) subEl.textContent = subText;

        col.appendChild(card);
      }
    });
  }

  function renderListView() {
    const container = document.getElementById('listView');
    const visible = getVisibleEvents();
    container.innerHTML = '';

    for (const day of CONFIG.DAYS) {
      const dayEvents = visible
        .filter((e) => Number(e.day) === day.id)
        .sort((a, b) => toMinutes(a.startTime) - toMinutes(b.startTime));

      const card = document.createElement('div');
      card.className = 'agenda-day-card';

      const totalMins = dayEvents.reduce((acc, e) => acc + (toMinutes(e.endTime) - toMinutes(e.startTime)), 0);
      card.innerHTML = `
        <div class="agenda-day-header">
          <span>${day.full}</span>
          <span class="day-summary">${dayEvents.length} buổi • ${formatHours(totalMins)}</span>
        </div>
        <div class="agenda-day-list"></div>
      `;

      const listEl = card.querySelector('.agenda-day-list');
      if (dayEvents.length === 0) {
        listEl.innerHTML = '<div class="agenda-empty">Không có lịch</div>';
      } else {
        for (const ev of dayEvents) {
          const cat = CONFIG.CATEGORIES[ev.category] || CONFIG.CATEGORIES['personal'];
          const row = document.createElement('div');
          row.className = 'agenda-item';
          row.style.setProperty('--ev-bg', cat.bg);
          row.style.setProperty('--ev-dark-bg', cat.darkBg);
          row.style.setProperty('--ev-border', cat.border);
          row.innerHTML = `
            <div style="min-width:0;flex:1">
              <div style="font-size:11.5px;font-weight:700;color:${cat.color}">${ev.startTime} – ${ev.endTime} • ${cat.shortLabel}</div>
              <div style="font-weight:700;margin:2px 0"></div>
              <div style="font-size:12px;color:var(--text-secondary)"></div>
            </div>
          `;
          row.children[0].children[1].textContent = ev.title;
          row.children[0].children[2].textContent = [ev.person, ev.location, ev.notes].filter(Boolean).join(' • ');
          row.addEventListener('click', () => openModalForEdit(ev.id));
          listEl.appendChild(row);
        }
      }
      container.appendChild(card);
    }
  }

  function renderSidebar() {
    // Stats
    const visible = getVisibleEvents();
    let studyMins = 0;
    let studyCount = 0;
    let workMins = 0;
    let workCount = 0;

    for (const ev of visible) {
      const dur = Math.max(0, toMinutes(ev.endTime) - toMinutes(ev.startTime));
      const cat = CONFIG.CATEGORIES[ev.category];
      if (cat?.group === 'study') {
        studyMins += dur;
        studyCount++;
      } else if (cat?.group === 'work') {
        workMins += dur;
        workCount++;
      }
    }

    document.getElementById('statStudyHours').textContent = formatHours(studyMins);
    document.getElementById('statStudyCount').textContent = studyCount;
    document.getElementById('statWorkHours').textContent = formatHours(workMins);
    document.getElementById('statWorkCount').textContent = workCount;

    // Conflicts
    const conflicts = findConflictPairs(visible);
    const conflictBanner = document.getElementById('conflictBanner');
    const mobDot = document.getElementById('mobConflictDot');
    if (conflicts.length > 0) {
      conflictBanner.classList.remove('hidden');
      document.getElementById('conflictText').textContent = `${conflicts.length} cặp đang trùng giờ — Bấm để xem`;
      if (mobDot) mobDot.classList.remove('hidden');
    } else {
      conflictBanner.classList.add('hidden');
      if (mobDot) mobDot.classList.add('hidden');
    }

    // Filters
    const filterList = document.getElementById('filterList');
    filterList.innerHTML = '';
    for (const cat of Object.values(CONFIG.CATEGORIES)) {
      const count = state.events.filter((e) => e.category === cat.id).length;
      const label = document.createElement('label');
      label.className = 'filter-item';
      label.innerHTML = `
        <span class="filter-left">
          <input type="checkbox" ${state.filters[cat.id] ? 'checked' : ''} data-filter-cat="${cat.id}" />
          <span class="filter-dot" style="background:${cat.border}"></span>
          <span>${cat.label}</span>
        </span>
        <span class="filter-count">${count}</span>
      `;
      label.querySelector('input').addEventListener('change', (e) => {
        state.filters[cat.id] = e.target.checked;
        saveState();
        renderAll();
      });
      filterList.appendChild(label);
    }

    // Templates
    const tplList = document.getElementById('templateList');
    tplList.innerHTML = '';
    CONFIG.QUICK_TEMPLATES.forEach((tpl, idx) => {
      const cat = CONFIG.CATEGORIES[tpl.category];
      const div = document.createElement('div');
      div.className = 'template-chip';
      div.dataset.templateIndex = idx;
      div.style.setProperty('--tpl-color', cat.border);
      div.innerHTML = `
        <span>${tpl.title}</span>
        <span class="template-meta">${tpl.duration}p</span>
      `;
      tplList.appendChild(div);
    });

    // Notes
    const notesList = document.getElementById('notesList');
    notesList.innerHTML = '';
    state.notes.forEach((note) => {
      const li = document.createElement('li');
      li.className = 'note-row' + (note.done ? ' done' : '');
      li.innerHTML = `
        <label class="note-label">
          <input type="checkbox" ${note.done ? 'checked' : ''} />
          <span></span>
        </label>
        <button class="note-del" type="button" title="Xóa ghi chú">×</button>
      `;
      li.querySelector('span').textContent = note.text;
      li.querySelector('input').addEventListener('change', (e) => {
        note.done = e.target.checked;
        saveState();
        renderSidebar();
      });
      li.querySelector('.note-del').addEventListener('click', () => {
        state.notes = state.notes.filter((n) => n.id !== note.id);
        saveState();
        renderSidebar();
      });
      notesList.appendChild(li);
    });
  }

  function renderMobileModeUI() {
    const modeBar = document.getElementById('mobileModeBar');
    const dayBar = document.getElementById('mobileDayBar');
    if (!modeBar || !dayBar) return;

    const isMobGrid = isMobileViewport() && state.view === 'grid';
    modeBar.classList.toggle('hidden', !isMobGrid);

    const isSingleDay = isMobGrid && state.mobileLayoutMode === 'today';
    const isMobWeek = isMobGrid && state.mobileLayoutMode === 'week';
    document.body.classList.toggle('mobile-single-day', isSingleDay);

    document.getElementById('mobModeTodayBtn').classList.toggle('active', state.mobileLayoutMode === 'today');
    document.getElementById('mobModeWeekBtn').classList.toggle('active', state.mobileLayoutMode === 'week');

    // Thanh chọn thứ T2..CN chỉ hiện ở chế độ 1 ngày
    dayBar.classList.toggle('hidden', !isSingleDay);

    const visible = getVisibleEvents();
    const todayId = getTodayDayId();

    if (isSingleDay) {
      dayBar.innerHTML = '';
      for (const day of CONFIG.DAYS) {
        const count = visible.filter((e) => Number(e.day) === day.id).length;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.day = day.id;
        btn.className =
          'day-pill' +
          (day.id === todayId ? ' is-today' : '') +
          (day.id === state.selectedDay ? ' active' : '');
        const shortLabel = day.id === 8 ? 'CN' : `T${day.id}`;
        btn.innerHTML = `<span>${shortLabel}</span><span class="day-pill-count">${count}</span>`;
        btn.addEventListener('click', () => {
          state.selectedDay = day.id;
          renderViewMode();
        });
        dayBar.appendChild(btn);
      }
    }

    // Cập nhật tiêu đề cột Thứ (gọn T2..CN khi ở chế độ Cả tuần trên điện thoại)
    document.querySelectorAll('.day-header').forEach((el) => {
      const dayId = Number(el.dataset.dayHeader);
      const dayObj = getDayObj(dayId);
      const nameEl = el.querySelector('.day-name');
      if (nameEl) {
        nameEl.textContent = isMobWeek ? (dayId === 8 ? 'CN' : `T${dayId}`) : dayObj.short;
      }
      el.classList.toggle('mobile-active', dayId === state.selectedDay);
    });
    document.querySelectorAll('.day-col').forEach((el) => {
      el.classList.toggle('mobile-active', Number(el.dataset.day) === state.selectedDay);
    });
  }

  function renderViewMode() {
    const gridView = document.getElementById('gridView');
    const listView = document.getElementById('listView');
    document.getElementById('viewGridBtn').classList.toggle('active', state.view === 'grid');
    document.getElementById('viewListBtn').classList.toggle('active', state.view === 'list');
    const mobGrid = document.getElementById('mobNavGrid');
    const mobList = document.getElementById('mobNavList');
    if (mobGrid) mobGrid.classList.toggle('active', state.view === 'grid');
    if (mobList) mobList.classList.toggle('active', state.view === 'list');

    if (state.view === 'grid') {
      listView.classList.add('hidden');
      gridView.classList.remove('hidden');
      renderMobileModeUI();
      renderGridEvents();
    } else {
      gridView.classList.add('hidden');
      listView.classList.remove('hidden');
      document.body.classList.remove('mobile-single-day');
      renderMobileModeUI();
      renderListView();
    }
    applyLockState();
  }

  function renderAll() {
    applyLockState();
    renderSidebar();
    renderViewMode();
    updateUndoBtn();
  }

  // -----------------------------
  // Modal: Add / Edit / Duplicate / Delete
  // -----------------------------
  const modalBackdrop = document.getElementById('eventModal');
  const eventForm = document.getElementById('eventForm');
  let selectedModalCategory = 'work';

  function initModalOptions() {
    const daySel = document.getElementById('eventDay');
    daySel.innerHTML = CONFIG.DAYS.map((d) => `<option value="${d.id}">${d.full}</option>`).join('');

    const caSel = document.getElementById('caPresetSelect');
    caSel.innerHTML = '<option value="">-- Tùy chỉnh giờ --</option>';
    const groupCa = document.createElement('optgroup');
    groupCa.label = 'Theo Ca học';
    for (const preset of CONFIG.CA_PRESETS) {
      const opt = document.createElement('option');
      opt.value = `${preset.start}|${preset.end}`;
      opt.textContent = `${preset.label} (${preset.start} - ${preset.end})`;
      groupCa.appendChild(opt);
    }
    caSel.appendChild(groupCa);

    const groupTiet = document.createElement('optgroup');
    groupTiet.label = 'Theo Tiết lẻ';
    for (const t of CONFIG.TIET_SLOTS) {
      const opt = document.createElement('option');
      opt.value = `${t.start}|${t.end}`;
      opt.textContent = `Tiết ${t.tiet} (${t.start} - ${t.end})`;
      groupTiet.appendChild(opt);
    }
    caSel.appendChild(groupTiet);

    const catBox = document.getElementById('categorySelector');
    catBox.innerHTML = '';
    for (const cat of Object.values(CONFIG.CATEGORIES)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cat-option';
      btn.dataset.cat = cat.id;
      btn.style.setProperty('--cat-color', cat.border);
      btn.style.setProperty('--cat-bg', cat.bg);
      btn.style.setProperty('--cat-dark-bg', cat.darkBg);
      btn.innerHTML = `<span class="filter-dot" style="background:${cat.border}"></span><span>${cat.label}</span>`;
      btn.addEventListener('click', () => setModalCategory(cat.id));
      catBox.appendChild(btn);
    }
  }

  function setModalCategory(catId) {
    selectedModalCategory = catId;
    document.querySelectorAll('#categorySelector .cat-option').forEach((el) => {
      el.classList.toggle('selected', el.dataset.cat === catId);
    });
  }

  function checkModalConflicts() {
    const id = document.getElementById('eventId').value;
    const day = Number(document.getElementById('eventDay').value);
    const startVal = document.getElementById('eventStart').value;
    const endVal = document.getElementById('eventEnd').value;
    const warnEl = document.getElementById('modalConflictWarn');

    if (!startVal || !endVal) {
      warnEl.classList.add('hidden');
      return;
    }

    const s = toMinutes(startVal);
    const e = toMinutes(endVal);
    if (e <= s) {
      warnEl.textContent = 'Giờ kết thúc phải sau giờ bắt đầu.';
      warnEl.classList.remove('hidden');
      return;
    }

    const overlaps = state.events.filter((ev) => {
      if (ev.id === id || Number(ev.day) !== day) return false;
      return toMinutes(ev.startTime) < e && toMinutes(ev.endTime) > s;
    });

    if (overlaps.length > 0) {
      const names = overlaps.map((o) => `"${o.title}" (${o.startTime}–${o.endTime})`).join(', ');
      warnEl.textContent = `Cảnh báo: Đang trùng giờ với ${names}`;
      warnEl.classList.remove('hidden');
    } else {
      warnEl.classList.add('hidden');
    }
  }

  function openModalForCreate(defaults = {}) {
    document.getElementById('modalTitle').textContent = 'Thêm lịch mới';
    document.getElementById('eventId').value = '';
    document.getElementById('eventTitle').value = defaults.title || '';
    document.getElementById('eventDay').value = defaults.day || 2;
    document.getElementById('eventStart').value = defaults.startTime || '19:00';
    document.getElementById('eventEnd').value = defaults.endTime || '20:30';
    document.getElementById('eventPerson').value = defaults.person || '';
    document.getElementById('eventLocation').value = defaults.location || '';
    document.getElementById('eventNotes').value = defaults.notes || '';
    document.getElementById('eventLocked').checked = Boolean(defaults.locked);
    document.getElementById('caPresetSelect').value = '';
    setModalCategory(defaults.category || 'work');

    document.getElementById('deleteEventBtn').classList.add('hidden');
    document.getElementById('duplicateEventBtn').classList.add('hidden');

    checkModalConflicts();
    modalBackdrop.classList.remove('hidden');
    document.getElementById('eventTitle').focus();
  }

  function openModalForEdit(id) {
    const ev = state.events.find((x) => x.id === id);
    if (!ev) return;

    document.getElementById('modalTitle').textContent = 'Chỉnh sửa lịch';
    document.getElementById('eventId').value = ev.id;
    document.getElementById('eventTitle').value = ev.title;
    document.getElementById('eventDay').value = ev.day;
    document.getElementById('eventStart').value = ev.startTime;
    document.getElementById('eventEnd').value = ev.endTime;
    document.getElementById('eventPerson').value = ev.person || '';
    document.getElementById('eventLocation').value = ev.location || '';
    document.getElementById('eventNotes').value = ev.notes || '';
    document.getElementById('eventLocked').checked = Boolean(ev.locked);
    document.getElementById('caPresetSelect').value = '';
    setModalCategory(ev.category);

    document.getElementById('deleteEventBtn').classList.remove('hidden');
    document.getElementById('duplicateEventBtn').classList.remove('hidden');

    checkModalConflicts();
    modalBackdrop.classList.remove('hidden');
  }

  function closeModal() {
    modalBackdrop.classList.add('hidden');
  }

  function deleteEventById(id) {
    const ev = state.events.find((x) => x.id === id);
    if (!ev) return;
    if (ev.locked && !confirm(`"${ev.title}" đang được khóa cố định. Bạn chắc chắn muốn xóa?`)) {
      return;
    }
    pushUndo();
    state.events = state.events.filter((x) => x.id !== id);
    saveState();
    renderAll();
    showToast(`Đã xóa "${ev.title}"`, true);
  }

  // -----------------------------
  // Drag & Drop Engine (Pointer Events)
  // -----------------------------
  const dragTooltip = document.getElementById('dragTooltip');
  const dragGhost = document.getElementById('dragGhost');
  let activeDrag = null;
  let previewEl = null;
  let longPressTimer = null;
  let suppressCardClick = false;
  let autoScrollRaf = null;

  function clearLongPress() {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  }

  function stopAutoScroll() {
    if (autoScrollRaf) {
      cancelAnimationFrame(autoScrollRaf);
      autoScrollRaf = null;
    }
  }

  function updateEdgeAutoScroll(clientX, clientY) {
    stopAutoScroll();
    const scroller = document.getElementById('calendarScroll');
    if (!scroller || scroller.offsetParent === null) return;
    const rect = scroller.getBoundingClientRect();
    const edge = 48;
    let dx = 0;
    let dy = 0;
    if (clientX < rect.left + edge && clientX >= rect.left - 20) dx = -8;
    else if (clientX > rect.right - edge && clientX <= rect.right + 20) dx = 8;
    if (clientY < rect.top + edge && clientY >= rect.top - 20) dy = -8;
    else if (clientY > rect.bottom - edge && clientY <= rect.bottom + 20) dy = 8;

    if (dx !== 0 || dy !== 0) {
      const step = () => {
        if (!activeDrag) return;
        scroller.scrollLeft += dx;
        scroller.scrollTop += dy;
        autoScrollRaf = requestAnimationFrame(step);
      };
      autoScrollRaf = requestAnimationFrame(step);
    }
  }

  function showDragGhost(ev, clientX, clientY) {
    const cat = CONFIG.CATEGORIES[ev.category] || CONFIG.CATEGORIES['personal'];
    dragGhost.style.setProperty('--ev-border', cat.border);
    dragGhost.style.setProperty('--ev-color', cat.color);
    dragGhost.innerHTML = `<div class="drag-ghost-time">${ev.startTime} – ${ev.endTime}</div><div class="drag-ghost-title"></div>`;
    dragGhost.querySelector('.drag-ghost-title').textContent = ev.title;
    dragGhost.style.left = `${clientX}px`;
    dragGhost.style.top = `${clientY}px`;
    dragGhost.classList.remove('hidden');
  }

  function hideDragGhost() {
    dragGhost.classList.add('hidden');
  }

  function clearDayPillHover() {
    document.querySelectorAll('#mobileDayBar .day-pill.drop-hover').forEach((el) => {
      el.classList.remove('drop-hover');
    });
  }

  function findDayPillAtPoint(clientX, clientY) {
    const bar = document.getElementById('mobileDayBar');
    if (!bar || bar.classList.contains('hidden')) return null;
    const pills = bar.querySelectorAll('.day-pill[data-day]');
    for (const pill of pills) {
      const rect = pill.getBoundingClientRect();
      if (
        clientX >= rect.left - 4 &&
        clientX <= rect.right + 4 &&
        clientY >= rect.top - 14 &&
        clientY <= rect.bottom + 14
      ) {
        return { pill, dayId: Number(pill.dataset.day) };
      }
    }
    return null;
  }

  function removePreview() {
    if (previewEl && previewEl.parentNode) {
      previewEl.parentNode.removeChild(previewEl);
    }
    previewEl = null;
  }

  function showPreview(dayId, startMin, endMin, label) {
    const col = document.querySelector(`.day-col[data-day="${dayId}"]`);
    if (!col) return;
    if (!previewEl) {
      previewEl = document.createElement('div');
      previewEl.className = 'slot-preview';
    }
    if (previewEl.parentNode !== col) {
      col.appendChild(previewEl);
    }
    const top = minToY(startMin);
    const height = Math.max(18, minToY(endMin) - top);
    previewEl.style.top = `${top}px`;
    previewEl.style.height = `${height}px`;
    previewEl.textContent = label || `${toHHMM(startMin)}–${toHHMM(endMin)}`;
  }

  function findDayColAtPoint(clientX, clientY) {
    const cols = document.querySelectorAll('.day-col');
    for (const col of cols) {
      const rect = col.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top - 40 && clientY <= rect.bottom + 40) {
        return { col, rect, dayId: Number(col.dataset.day) };
      }
    }
    return null;
  }

  function updateTooltip(clientX, clientY, text) {
    dragTooltip.textContent = text;
    dragTooltip.style.left = `${clientX + 14}px`;
    dragTooltip.style.top = `${clientY + 14}px`;
    dragTooltip.classList.remove('hidden');
  }

  function hideTooltip() {
    dragTooltip.classList.add('hidden');
  }

  function setupPointerInteractions() {
    const dayColumnsEl = document.getElementById('dayColumns');
    const templateListEl = document.getElementById('templateList');

    // 1. Pointerdown on Calendar (Event Move, Event Resize, Empty Slot Create)
    dayColumnsEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;

      const dragDisabledOnMobileToday = isMobileViewport() && state.mobileLayoutMode === 'today';

      // Quick delete button
      const delBtn = e.target.closest('.event-quick-del');
      if (delBtn) {
        e.stopPropagation();
        if (state.locked || dragDisabledOnMobileToday) return;
        const card = delBtn.closest('.event-card');
        if (card) deleteEventById(card.dataset.id);
        return;
      }

      // Resize handle
      const resizeHandle = e.target.closest('.event-resize-handle');
      if (resizeHandle) {
        e.stopPropagation();
        const card = resizeHandle.closest('.event-card');
        const ev = state.events.find((x) => x.id === card.dataset.id);
        if (!ev || state.locked || ev.locked || dragDisabledOnMobileToday) return;

        activeDrag = {
          mode: 'resize',
          ev,
          card,
          startY: e.clientY,
          origEnd: toMinutes(ev.endTime),
          origStart: toMinutes(ev.startTime),
          newEnd: toMinutes(ev.endTime),
          moved: false,
        };
        card.classList.add('dragging');
        return;
      }

      // Move event card (trên chế độ 1 ngày: chỉ chạm để xem/sửa; trên chế độ Cả tuần & desktop: kéo thả trực tiếp)
      const card = e.target.closest('.event-card');
      if (card) {
        const ev = state.events.find((x) => x.id === card.dataset.id);
        if (!ev) return;
        if (state.locked || ev.locked || dragDisabledOnMobileToday) {
          activeDrag = {
            mode: 'tap',
            ev,
            startX: e.clientX,
            startY: e.clientY,
            moved: false,
          };
          return;
        }
        const rect = card.getBoundingClientRect();
        if (e.pointerType === 'touch') {
          e.preventDefault();
        }

        activeDrag = {
          mode: 'move',
          ev,
          card,
          startX: e.clientX,
          startY: e.clientY,
          offsetY: e.clientY - rect.top,
          duration: toMinutes(ev.endTime) - toMinutes(ev.startTime),
          targetDay: Number(ev.day),
          targetStart: toMinutes(ev.startTime),
          dropPillDay: null,
          moved: false,
        };
        return;
      }

      // Empty grid slot -> drag to create or click to create
      const dayCol = e.target.closest('.day-col');
      if (dayCol) {
        if (state.locked || dragDisabledOnMobileToday || e.pointerType === 'touch') return;
        const rect = dayCol.getBoundingClientRect();
        const step = e.shiftKey ? 5 : state.snapMinutes;
        const rawStart = yToMin(e.clientY - rect.top);
        const snappedStart = Math.max(CONFIG.START_MIN, Math.min(CONFIG.END_MIN - 30, snapMin(rawStart, step)));

        activeDrag = {
          mode: 'create',
          dayId: Number(dayCol.dataset.day),
          colRect: rect,
          anchorMin: snappedStart,
          startMin: snappedStart,
          endMin: Math.min(CONFIG.END_MIN, snappedStart + 60),
          startY: e.clientY,
          moved: false,
        };
      }
    });

    // 2. Pointerdown on Sidebar Template Chip
    templateListEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const chip = e.target.closest('.template-chip');
      if (!chip) return;
      const tpl = CONFIG.QUICK_TEMPLATES[Number(chip.dataset.templateIndex)];
      if (!tpl) return;

      if (state.locked) {
        openModalForCreate({
          title: tpl.title,
          category: tpl.category,
          location: tpl.location,
          startTime: '19:00',
          endTime: toHHMM(19 * 60 + tpl.duration),
        });
        return;
      }

      activeDrag = {
        mode: 'template',
        tpl,
        startX: e.clientX,
        startY: e.clientY,
        targetDay: null,
        targetStart: null,
        moved: false,
      };
    });

    // 3. Global Pointermove
    window.addEventListener('pointermove', (e) => {
      if (!activeDrag) return;
      const step = e.shiftKey ? 5 : state.snapMinutes;

      if (activeDrag.mode === 'pending-hold') {
        if (Math.hypot(e.clientX - activeDrag.startX, e.clientY - activeDrag.startY) > 8) {
          clearLongPress();
          activeDrag = null;
        }
        return;
      }

      if (activeDrag.mode === 'tap') {
        if (Math.hypot(e.clientX - activeDrag.startX, e.clientY - activeDrag.startY) > 6) {
          clearLongPress();
          activeDrag.moved = true;
        }
        return;
      }

      if (activeDrag.mode === 'card-pill-drag') {
        showDragGhost(activeDrag.ev, e.clientX, e.clientY);
        clearDayPillHover();
        const pillHit = findDayPillAtPoint(e.clientX, e.clientY);
        if (pillHit) {
          pillHit.pill.classList.add('drop-hover');
          activeDrag.dropPillDay = pillHit.dayId;
          updateTooltip(
            e.clientX,
            e.clientY,
            `Thả để chuyển sang ${getDayObj(pillHit.dayId).short} (${activeDrag.ev.startTime}–${activeDrag.ev.endTime})`
          );
        } else {
          activeDrag.dropPillDay = null;
          updateTooltip(e.clientX, e.clientY, 'Kéo lên thanh T2–CN phía trên để chuyển ngày');
        }
        return;
      }

      if (activeDrag.mode === 'move') {
        if (!activeDrag.moved && Math.hypot(e.clientX - activeDrag.startX, e.clientY - activeDrag.startY) > 4) {
          activeDrag.moved = true;
          activeDrag.card.classList.add('dragging');
        }
        if (!activeDrag.moved) return;

        if (isMobileViewport()) {
          showDragGhost(activeDrag.ev, e.clientX, e.clientY);
        }

        clearDayPillHover();
        const pillHit = findDayPillAtPoint(e.clientX, e.clientY);
        if (pillHit) {
          pillHit.pill.classList.add('drop-hover');
          activeDrag.dropPillDay = pillHit.dayId;
          removePreview();
          stopAutoScroll();
          updateTooltip(
            e.clientX,
            e.clientY,
            `Thả để chuyển sang ${getDayObj(pillHit.dayId).short} (${activeDrag.ev.startTime}–${activeDrag.ev.endTime})`
          );
          return;
        }
        activeDrag.dropPillDay = null;
        updateEdgeAutoScroll(e.clientX, e.clientY);

        const hit = findDayColAtPoint(e.clientX, e.clientY);
        if (hit) {
          const rawStart = yToMin(e.clientY - hit.rect.top - activeDrag.offsetY);
          const maxStart = CONFIG.END_MIN - activeDrag.duration;
          const snapped = Math.max(CONFIG.START_MIN, Math.min(maxStart, snapMin(rawStart, step)));
          activeDrag.targetDay = hit.dayId;
          activeDrag.targetStart = snapped;

          const endMin = snapped + activeDrag.duration;
          showPreview(hit.dayId, snapped, endMin);
          updateTooltip(e.clientX, e.clientY, `${getDayObj(hit.dayId).short} • ${toHHMM(snapped)} – ${toHHMM(endMin)}`);
        }
      } else if (activeDrag.mode === 'resize') {
        activeDrag.moved = true;
        const deltaMin = ((e.clientY - activeDrag.startY) / HOUR_HEIGHT) * 60;
        const rawEnd = activeDrag.origEnd + deltaMin;
        const snappedEnd = Math.max(activeDrag.origStart + 20, Math.min(CONFIG.END_MIN, snapMin(rawEnd, step)));
        activeDrag.newEnd = snappedEnd;

        showPreview(Number(activeDrag.ev.day), activeDrag.origStart, snappedEnd);
        updateTooltip(e.clientX, e.clientY, `Thời lượng: ${toHHMM(activeDrag.origStart)} – ${toHHMM(snappedEnd)}`);
      } else if (activeDrag.mode === 'create') {
        if (Math.abs(e.clientY - activeDrag.startY) > 6) {
          activeDrag.moved = true;
        }
        if (!activeDrag.moved) return;

        const rawCur = yToMin(e.clientY - activeDrag.colRect.top);
        const snappedCur = Math.max(CONFIG.START_MIN, Math.min(CONFIG.END_MIN, snapMin(rawCur, step)));
        activeDrag.startMin = Math.min(activeDrag.anchorMin, snappedCur);
        activeDrag.endMin = Math.max(activeDrag.startMin + 30, Math.max(activeDrag.anchorMin, snappedCur));

        showPreview(activeDrag.dayId, activeDrag.startMin, activeDrag.endMin, `+ Tạo ${toHHMM(activeDrag.startMin)}–${toHHMM(activeDrag.endMin)}`);
        updateTooltip(e.clientX, e.clientY, `${getDayObj(activeDrag.dayId).short} • ${toHHMM(activeDrag.startMin)} – ${toHHMM(activeDrag.endMin)}`);
      } else if (activeDrag.mode === 'template') {
        if (Math.hypot(e.clientX - activeDrag.startX, e.clientY - activeDrag.startY) > 4) {
          activeDrag.moved = true;
        }
        if (!activeDrag.moved) return;

        const hit = findDayColAtPoint(e.clientX, e.clientY);
        if (hit) {
          const rawStart = yToMin(e.clientY - hit.rect.top);
          const maxStart = CONFIG.END_MIN - activeDrag.tpl.duration;
          const snapped = Math.max(CONFIG.START_MIN, Math.min(maxStart, snapMin(rawStart, step)));
          activeDrag.targetDay = hit.dayId;
          activeDrag.targetStart = snapped;

          const endMin = snapped + activeDrag.tpl.duration;
          showPreview(hit.dayId, snapped, endMin, `+ ${activeDrag.tpl.title}`);
          updateTooltip(e.clientX, e.clientY, `Thả vào ${getDayObj(hit.dayId).short} • ${toHHMM(snapped)}–${toHHMM(endMin)}`);
        } else {
          removePreview();
          activeDrag.targetDay = null;
          updateTooltip(e.clientX, e.clientY, `Kéo vào lịch: ${activeDrag.tpl.title}`);
        }
      }
    });

    // 4. Global Pointerup
    window.addEventListener('pointerup', () => {
      clearLongPress();
      stopAutoScroll();
      clearDayPillHover();
      hideDragGhost();
      if (!activeDrag) return;
      const drag = activeDrag;
      activeDrag = null;
      removePreview();
      hideTooltip();

      if (drag.mode === 'pending-hold') return;

      if (drag.mode === 'tap') {
        if (!drag.moved) openModalForEdit(drag.ev.id);
        return;
      }

      if (drag.mode === 'card-pill-drag') {
        drag.card.classList.remove('dragging');
        if (drag.dropPillDay && Number(drag.ev.day) !== drag.dropPillDay) {
          pushUndo();
          drag.ev.day = drag.dropPillDay;
          state.selectedDay = drag.dropPillDay;
          saveState();
          renderAll();
          showToast(`Đã kéo "${drag.ev.title}" sang ${getDayObj(drag.dropPillDay).short} (${drag.ev.startTime}–${drag.ev.endTime})`, true);
        }
        return;
      }

      if (drag.mode === 'move') {
        drag.card.classList.remove('dragging');
        if (drag.dropPillDay) {
          if (Number(drag.ev.day) !== drag.dropPillDay) {
            pushUndo();
            drag.ev.day = drag.dropPillDay;
            if (isMobileViewport() && state.mobileLayoutMode !== 'week') {
              state.selectedDay = drag.dropPillDay;
            }
            saveState();
            renderAll();
            showToast(`Đã kéo "${drag.ev.title}" sang ${getDayObj(drag.dropPillDay).short} (${drag.ev.startTime}–${drag.ev.endTime})`, true);
          }
          return;
        }
        if (!drag.moved) {
          openModalForEdit(drag.ev.id);
          return;
        }
        const newStartStr = toHHMM(drag.targetStart);
        const newEndStr = toHHMM(drag.targetStart + drag.duration);
        if (Number(drag.ev.day) !== drag.targetDay || drag.ev.startTime !== newStartStr) {
          pushUndo();
          drag.ev.day = drag.targetDay;
          drag.ev.startTime = newStartStr;
          drag.ev.endTime = newEndStr;
          saveState();
          renderAll();
          showToast(`Đã chuyển "${drag.ev.title}" sang ${getDayObj(drag.targetDay).short} (${newStartStr}–${newEndStr})`, true);
        }
      } else if (drag.mode === 'resize') {
        drag.card.classList.remove('dragging');
        const newEndStr = toHHMM(drag.newEnd);
        if (drag.ev.endTime !== newEndStr) {
          pushUndo();
          drag.ev.endTime = newEndStr;
          saveState();
          renderAll();
          showToast(`Đã cập nhật giờ "${drag.ev.title}" (${drag.ev.startTime}–${newEndStr})`, true);
        }
      } else if (drag.mode === 'create') {
        const startStr = toHHMM(drag.startMin);
        const endStr = toHHMM(drag.moved ? drag.endMin : Math.min(CONFIG.END_MIN, drag.startMin + 90));
        openModalForCreate({
          day: drag.dayId,
          startTime: startStr,
          endTime: endStr,
          category: 'work',
        });
      } else if (drag.mode === 'template') {
        if (drag.moved && drag.targetDay && drag.targetStart !== null) {
          pushUndo();
          const newEv = {
            id: generateId('ev'),
            title: drag.tpl.title,
            category: drag.tpl.category,
            day: drag.targetDay,
            startTime: toHHMM(drag.targetStart),
            endTime: toHHMM(drag.targetStart + drag.tpl.duration),
            person: drag.tpl.person,
            location: drag.tpl.location,
            notes: '',
          };
          state.events.push(newEv);
          saveState();
          renderAll();
          openModalForEdit(newEv.id);
          showToast(`Đã thêm "${newEv.title}" vào ${getDayObj(newEv.day).short}`, true);
        } else if (!drag.moved) {
          openModalForCreate({
            title: drag.tpl.title,
            category: drag.tpl.category,
            location: drag.tpl.location,
            startTime: '19:00',
            endTime: toHHMM(19 * 60 + drag.tpl.duration),
          });
        }
      }
    });

    // 5. Global Pointercancel (tránh kẹt khi vuốt cuộn trang trên điện thoại)
    window.addEventListener('pointercancel', () => {
      clearLongPress();
      stopAutoScroll();
      clearDayPillHover();
      hideDragGhost();
      if (!activeDrag) return;
      if (activeDrag.card) activeDrag.card.classList.remove('dragging');
      activeDrag = null;
      removePreview();
      hideTooltip();
    });
  }

  // -----------------------------
  // Toast Notifications
  // -----------------------------
  function showToast(message, withUndo = false) {
    const container = document.getElementById('toastContainer');
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.innerHTML = `<span></span>`;
    toast.querySelector('span').textContent = message;

    if (withUndo && state.undoStack.length > 0) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Hoàn tác';
      btn.addEventListener('click', () => {
        undo();
        toast.remove();
      });
      toast.appendChild(btn);
    }

    container.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 4200);
  }

  // -----------------------------
  // Theme & Toolbar Actions
  // -----------------------------
  function applyTheme() {
    document.documentElement.setAttribute('data-theme', state.theme);
    document.getElementById('themeLabel').textContent =
      state.theme === 'dark' ? 'Chế độ sáng (Light mode)' : 'Chế độ tối (Dark mode)';
  }

  function applySnapLabel() {
    document.getElementById('snapLabel').textContent = `Kéo thả: Bước ${state.snapMinutes} phút`;
  }

  function areAllStudyLocked() {
    const studyEvents = state.events.filter((ev) => CONFIG.CATEGORIES[ev.category]?.group === 'study');
    return studyEvents.length > 0 && studyEvents.every((ev) => Boolean(ev.locked));
  }

  function applyLockState() {
    document.body.classList.toggle('is-locked', state.locked);
    const lockBtn = document.getElementById('lockToggleBtn');
    lockBtn.classList.toggle('is-locked', state.locked);
    document.getElementById('lockIconOpen').classList.toggle('hidden', state.locked);
    document.getElementById('lockIconClosed').classList.toggle('hidden', !state.locked);
    document.getElementById('lockBtnLabel').textContent = state.locked ? 'Đã khóa' : 'Mở khóa';
    document.getElementById('lockStudyLabel').textContent = areAllStudyLocked()
      ? 'Mở khóa toàn bộ Lịch học'
      : 'Khóa cố định toàn bộ Lịch học';
    const hint = document.getElementById('mobileLockHint');
    if (hint) {
      hint.classList.toggle(
        'hidden',
        !(state.locked && isMobileViewport() && state.view === 'grid' && state.mobileLayoutMode === 'week')
      );
    }
  }

  function closeMobileSidebar() {
    document.getElementById('sidebar').classList.remove('mobile-open');
    document.getElementById('sidebarBackdrop').classList.add('hidden');
  }

  function openMobileSidebar() {
    document.getElementById('sidebar').classList.add('mobile-open');
    document.getElementById('sidebarBackdrop').classList.remove('hidden');
  }

  function bindUIEvents() {
    // Sidebar toggle (desktop thu gọn / mobile mở ngăn kéo)
    document.getElementById('toggleSidebarBtn').addEventListener('click', () => {
      if (isDrawerViewport()) {
        const isOpen = document.getElementById('sidebar').classList.contains('mobile-open');
        if (isOpen) closeMobileSidebar();
        else openMobileSidebar();
      } else {
        document.getElementById('sidebar').classList.toggle('collapsed');
      }
    });
    document.getElementById('closeSidebarBtn').addEventListener('click', closeMobileSidebar);
    document.getElementById('sidebarBackdrop').addEventListener('click', closeMobileSidebar);

    // Mobile Search toggle
    document.getElementById('mobileSearchBtn').addEventListener('click', () => {
      const wrap = document.getElementById('topbarSearchWrap');
      wrap.classList.toggle('mobile-search-open');
      if (wrap.classList.contains('mobile-search-open')) {
        document.getElementById('searchInput').focus();
      }
    });

    // Search
    document.getElementById('searchInput').addEventListener('input', (e) => {
      state.search = e.target.value;
      renderAll();
    });

    // View switcher (desktop & mobile bottom bar)
    const switchView = (v) => {
      state.view = v;
      saveState();
      renderViewMode();
    };
    document.getElementById('viewGridBtn').addEventListener('click', () => switchView('grid'));
    document.getElementById('viewListBtn').addEventListener('click', () => switchView('list'));
    document.getElementById('mobNavGrid').addEventListener('click', () => switchView('grid'));
    document.getElementById('mobNavList').addEventListener('click', () => switchView('list'));
    document.getElementById('mobNavAdd').addEventListener('click', () =>
      openModalForCreate({ day: state.selectedDay })
    );
    document.getElementById('mobNavFilter').addEventListener('click', openMobileSidebar);
    document.getElementById('mobileUndoMenuBtn').addEventListener('click', undo);

    document.getElementById('mobModeTodayBtn').addEventListener('click', () => {
      state.mobileLayoutMode = 'today';
      renderViewMode();
    });
    document.getElementById('mobModeWeekBtn').addEventListener('click', () => {
      state.mobileLayoutMode = 'week';
      renderViewMode();
    });

    let lastMobile = isMobileViewport();
    window.addEventListener('resize', () => {
      if (!isDrawerViewport()) closeMobileSidebar();
      const nowMobile = isMobileViewport();
      if (nowMobile !== lastMobile) {
        lastMobile = nowMobile;
        renderViewMode();
      } else if (state.view === 'grid') {
        renderMobileModeUI();
      }
    });

    // Add button, Lock toggle & Undo
    document.getElementById('addEventBtn').addEventListener('click', () =>
      openModalForCreate({ day: isMobileViewport() ? state.selectedDay : 2 })
    );
    document.getElementById('undoBtn').addEventListener('click', undo);
    document.getElementById('lockToggleBtn').addEventListener('click', () => {
      state.locked = !state.locked;
      saveState();
      applyLockState();
      showToast(
        state.locked
          ? 'Đã khóa kéo thả — lướt xem thoải mái không sợ kéo nhầm'
          : 'Đã mở khóa — kéo nút ⋮⋮ Kéo hoặc giữ thẻ để di chuyển'
      );
    });
    document.getElementById('mobileQuickUnlockBtn').addEventListener('click', () => {
      state.locked = false;
      saveState();
      applyLockState();
      showToast('Đã mở khóa — kéo nút ⋮⋮ Kéo hoặc giữ thẻ để di chuyển');
    });

    // Quick filter presets
    document.querySelectorAll('.pill-btn[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = btn.dataset.preset;
        if (p === 'all') {
          Object.keys(state.filters).forEach((k) => (state.filters[k] = true));
        } else if (p === 'study') {
          state.filters['study-table'] = true;
          state.filters['study-img'] = true;
          state.filters['work'] = false;
          state.filters['personal'] = false;
        } else if (p === 'work') {
          state.filters['study-table'] = false;
          state.filters['study-img'] = false;
          state.filters['work'] = true;
          state.filters['personal'] = false;
        }
        saveState();
        renderAll();
      });
    });

    document.getElementById('showAllFiltersBtn').addEventListener('click', () => {
      Object.keys(state.filters).forEach((k) => (state.filters[k] = true));
      saveState();
      renderAll();
    });

    // Conflict banner jump
    document.getElementById('conflictBanner').addEventListener('click', () => {
      closeMobileSidebar();
      if (state.view !== 'grid') {
        state.view = 'grid';
      }
      const pairs = findConflictPairs(getVisibleEvents());
      if (pairs.length === 0) return;
      const flat = pairs.flat();
      const targetEv = flat[state.conflictCursor % flat.length];
      state.conflictCursor++;

      if (isMobileViewport() && state.mobileLayoutMode !== 'week') {
        state.selectedDay = Number(targetEv.day);
      }
      renderViewMode();

      const selector = `.event-card[data-id="${targetEv.id}"]`;
      const targetEl = document.querySelector(selector);
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
        targetEl.classList.remove('conflict-focus');
        void targetEl.offsetWidth;
        targetEl.classList.add('conflict-focus');
      }
    });

    // Notes form
    document.getElementById('noteForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = document.getElementById('noteInput');
      const text = input.value.trim();
      if (!text) return;
      state.notes.unshift({ id: generateId('note'), text, done: false });
      input.value = '';
      saveState();
      renderSidebar();
    });

    // Dropdown menu
    const moreBtn = document.getElementById('moreMenuBtn');
    const moreMenu = document.getElementById('moreMenu');
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      moreMenu.classList.toggle('hidden');
    });
    document.addEventListener('click', () => moreMenu.classList.add('hidden'));

    document.getElementById('toggleThemeBtn').addEventListener('click', () => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      applyTheme();
      saveState();
    });

    document.getElementById('toggleSnapBtn').addEventListener('click', () => {
      state.snapMinutes = state.snapMinutes === 15 ? 5 : 15;
      applySnapLabel();
      saveState();
      showToast(`Bước kéo thả: ${state.snapMinutes} phút`);
    });

    document.getElementById('lockStudyBtn').addEventListener('click', () => {
      const nextLock = !areAllStudyLocked();
      pushUndo();
      state.events.forEach((ev) => {
        if (CONFIG.CATEGORIES[ev.category]?.group === 'study') {
          ev.locked = nextLock;
        }
      });
      saveState();
      renderAll();
      showToast(
        nextLock
          ? 'Đã khóa cố định toàn bộ Lịch học (chỉ kéo thả được lịch đi làm)'
          : 'Đã mở khóa toàn bộ Lịch học',
        true
      );
    });

    document.getElementById('exportExcelBtn').addEventListener('click', exportToExcel);

    document.getElementById('exportJsonBtn').addEventListener('click', () => {
      const payload = JSON.stringify({ events: state.events, notes: state.notes }, null, 2);
      const blob = new Blob([payload], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `lich-tud-d2024-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Đã tải xuống file sao lưu .json');
    });

    document.getElementById('openImportModalBtn').addEventListener('click', openImportModal);

    document.getElementById('printBtn').addEventListener('click', () => window.print());

    document.getElementById('resetDataBtn').addEventListener('click', () => {
      if (!confirm('Khôi phục toàn bộ lịch về dữ liệu gốc ban đầu? (Bạn vẫn có thể Hoàn tác ngay sau đó)')) return;
      pushUndo();
      state.events = cloneEvents(window.INITIAL_EVENTS);
      state.notes = CONFIG.DEFAULT_NOTES.map((n) => ({ ...n }));
      Object.keys(state.filters).forEach((k) => (state.filters[k] = true));
      saveState();
      renderAll();
      showToast('Đã khôi phục dữ liệu gốc', true);
    });

    // Modal bindings
    document.getElementById('closeModalBtn').addEventListener('click', closeModal);
    document.getElementById('cancelModalBtn').addEventListener('click', closeModal);
    modalBackdrop.addEventListener('click', (e) => {
      if (e.target === modalBackdrop) closeModal();
    });

    document.getElementById('caPresetSelect').addEventListener('change', (e) => {
      if (!e.target.value) return;
      const [s, end] = e.target.value.split('|');
      document.getElementById('eventStart').value = s;
      document.getElementById('eventEnd').value = end;
      checkModalConflicts();
    });

    ['eventDay', 'eventStart', 'eventEnd'].forEach((id) => {
      document.getElementById(id).addEventListener('change', checkModalConflicts);
    });

    eventForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const id = document.getElementById('eventId').value;
      const title = document.getElementById('eventTitle').value.trim();
      const day = Number(document.getElementById('eventDay').value);
      const startTime = document.getElementById('eventStart').value;
      const endTime = document.getElementById('eventEnd').value;
      const person = document.getElementById('eventPerson').value.trim();
      const location = document.getElementById('eventLocation').value.trim();
      const notes = document.getElementById('eventNotes').value.trim();
      const locked = document.getElementById('eventLocked').checked;

      if (!title) return;
      if (toMinutes(endTime) <= toMinutes(startTime)) {
        alert('Giờ kết thúc phải lớn hơn giờ bắt đầu.');
        return;
      }

      pushUndo();
      if (id) {
        const target = state.events.find((x) => x.id === id);
        if (target) {
          Object.assign(target, {
            title,
            category: selectedModalCategory,
            day,
            startTime,
            endTime,
            person,
            location,
            notes,
            locked,
          });
        }
        showToast(`Đã cập nhật "${title}"`, true);
      } else {
        state.events.push({
          id: generateId('ev'),
          title,
          category: selectedModalCategory,
          day,
          startTime,
          endTime,
          person,
          location,
          notes,
          locked,
        });
        showToast(`Đã thêm "${title}"`, true);
      }

      saveState();
      closeModal();
      renderAll();
    });

    document.getElementById('deleteEventBtn').addEventListener('click', () => {
      const id = document.getElementById('eventId').value;
      closeModal();
      deleteEventById(id);
    });

    document.getElementById('duplicateEventBtn').addEventListener('click', () => {
      const id = document.getElementById('eventId').value;
      const ev = state.events.find((x) => x.id === id);
      if (!ev) return;
      const nextDay = ev.day >= 8 ? 2 : Number(ev.day) + 1;
      pushUndo();
      const copy = { ...ev, id: generateId('ev'), day: nextDay };
      state.events.push(copy);
      saveState();
      closeModal();
      renderAll();
      showToast(`Đã nhân bản "${ev.title}" sang ${getDayObj(nextDay).short}`, true);
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        const activeTag = document.activeElement?.tagName;
        if (activeTag !== 'INPUT' && activeTag !== 'TEXTAREA') {
          e.preventDefault();
          undo();
        }
      } else if (e.key === 'Escape') {
        if (!modalBackdrop.classList.contains('hidden')) closeModal();
        if (!document.getElementById('quickMoveModal').classList.contains('hidden')) closeQuickMoveModal();
        if (!document.getElementById('importModal').classList.contains('hidden')) closeImportModal();
      }
    });
  }

  // -----------------------------
  // Excel / CSV / Paste / JSON Import & Export
  // -----------------------------
  let xlsxLoadPromise = null;
  function ensureXLSX() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    if (xlsxLoadPromise) return xlsxLoadPromise;
    xlsxLoadPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
      script.onload = () => {
        if (window.XLSX) resolve(window.XLSX);
        else reject(new Error('Không khởi tạo được thư viện đọc Excel.'));
      };
      script.onerror = () => {
        xlsxLoadPromise = null;
        reject(new Error('Cần kết nối mạng để đọc/xuất file .xlsx (bạn vẫn có thể dùng .csv, .json hoặc Dán bảng trực tiếp).'));
      };
      document.head.appendChild(script);
    });
    return xlsxLoadPromise;
  }

  async function exportToExcel() {
    try {
      const XLSX = await ensureXLSX();
      const sorted = [...state.events].sort(
        (a, b) => Number(a.day) - Number(b.day) || toMinutes(a.startTime) - toMinutes(b.startTime)
      );

      const listRows = [
        ['Thứ', 'Bắt đầu', 'Kết thúc', 'Tên lịch', 'Phân loại', 'Giảng viên / Học sinh', 'Phòng / Địa điểm', 'Ghi chú', 'Khóa'],
      ];
      for (const ev of sorted) {
        const cat = CONFIG.CATEGORIES[ev.category] || CONFIG.CATEGORIES['personal'];
        listRows.push([
          getDayObj(ev.day).short,
          ev.startTime,
          ev.endTime,
          ev.title,
          cat.label,
          ev.person || '',
          ev.location || '',
          ev.notes || '',
          ev.locked ? 'Có' : '',
        ]);
      }

      const matrixRows = [['Tiết', 'THỜI GIAN', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7', 'CN']];
      for (const slot of CONFIG.TIET_SLOTS) {
        const sMin = toMinutes(slot.start);
        const eMin = toMinutes(slot.end);
        const row = [slot.tiet, `${slot.start}-${slot.end}`];
        for (const day of CONFIG.DAYS) {
          const hits = sorted.filter(
            (ev) => Number(ev.day) === day.id && toMinutes(ev.startTime) >= sMin && toMinutes(ev.startTime) < eMin + 10
          );
          const cellText = hits
            .map((ev) => {
              const extras = [ev.person, ev.location].filter(Boolean).join(' • ');
              return `${ev.title} (${ev.startTime}-${ev.endTime})${extras ? '\n' + extras : ''}`;
            })
            .join('\n---\n');
          row.push(cellText);
        }
        matrixRows.push(row);
      }

      const wb = XLSX.utils.book_new();
      const ws1 = XLSX.utils.aoa_to_sheet(listRows);
      ws1['!cols'] = [{ wch: 10 }, { wch: 9 }, { wch: 9 }, { wch: 36 }, { wch: 18 }, { wch: 28 }, { wch: 24 }, { wch: 30 }, { wch: 8 }];
      const ws2 = XLSX.utils.aoa_to_sheet(matrixRows);
      ws2['!cols'] = [{ wch: 6 }, { wch: 13 }, { wch: 28 }, { wch: 28 }, { wch: 28 }, { wch: 28 }, { wch: 28 }, { wch: 28 }, { wch: 28 }];

      XLSX.utils.book_append_sheet(wb, ws1, 'Lich chi tiet');
      XLSX.utils.book_append_sheet(wb, ws2, 'Thoi khoa bieu');
      XLSX.writeFile(wb, `lich-tud-d2024-${new Date().toISOString().slice(0, 10)}.xlsx`);
      showToast('Đã xuất file Excel (.xlsx) thành công');
    } catch (err) {
      alert(err.message);
    }
  }

  function stripDiacritics(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .toLowerCase()
      .trim();
  }

  function parseDayNumber(val) {
    const s = stripDiacritics(val);
    if (!s) return null;
    if (s === 'cn' || s.includes('chu nhat') || s === '8') return 8;
    const m = s.match(/(?:thu\s*|t\s*)?([2-7])$/);
    if (m) return Number(m[1]);
    if (s.includes('hai')) return 2;
    if (s.includes('ba')) return 3;
    if (s.includes('tu')) return 4;
    if (s.includes('nam')) return 5;
    if (s.includes('sau')) return 6;
    if (s.includes('bay')) return 7;
    return null;
  }

  function parseCategoryKey(val, fallback) {
    const s = stripDiacritics(val);
    if (!s) return fallback;
    if (s.includes('gia su') || s.includes('di lam') || s === 'work') return 'work';
    if (s.includes('ki 1') || s.includes('ky 1') || s === 'study-table' || s.includes('2026_1')) return 'study-table';
    if (s.includes('ki 2') || s.includes('ky 2') || s === 'study-img') return 'study-img';
    if (s.includes('ca nhan') || s.includes('ghi chu') || s === 'personal') return 'personal';
    return fallback;
  }

  function parseTimeToken(tok) {
    if (!tok) return null;
    const cleaned = String(tok).trim().toLowerCase().replace(/h$/i, '').replace('h', ':');
    const m = cleaned.match(/^(\d{1,2})(?::(\d{1,2}))?$/);
    if (!m) return null;
    const h = Number(m[1]);
    const min = m[2] ? Number(m[2]) : 0;
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  }

  function parseTimeRangeFromText(text) {
    if (!text) return null;
    // 1. Giờ cụ thể: 7h30-9h, 13h30-16h30h, 08:00 - 11:00
    const clockRe = /(\d{1,2}\s*[h:]\s*\d{0,2}\s*h?)\s*[-–~]\s*(\d{1,2}\s*[h:]\s*\d{0,2}\s*h?)/i;
    const cm = text.match(clockRe);
    if (cm) {
      const s = parseTimeToken(cm[1].replace(/\s+/g, ''));
      const e = parseTimeToken(cm[2].replace(/\s+/g, ''));
      if (s && e && toMinutes(e) > toMinutes(s)) {
        return { start: s, end: e, matchedText: cm[0] };
      }
    }

    // 2. Dãy tiết trong ngoặc: (4,5,6) hoặc (7,8,9,10,11)
    const tietListM = text.match(/\(\s*(\d{1,2}(?:\s*,\s*\d{1,2})+)\s*\)/);
    if (tietListM) {
      const nums = tietListM[1].split(',').map((n) => Number(n.trim())).filter((n) => n >= 1 && n <= 18);
      if (nums.length > 0) {
        const first = CONFIG.TIET_SLOTS.find((t) => t.tiet === nums[0]);
        const last = CONFIG.TIET_SLOTS.find((t) => t.tiet === nums[nums.length - 1]);
        if (first && last) return { start: first.start, end: last.end, matchedText: tietListM[0] };
      }
    }

    // 3. Tiết A-B hoặc Ca 1..5
    const tietRangeM = text.match(/ti[eế]t\s*(\d{1,2})\s*[-–]\s*(\d{1,2})/i);
    if (tietRangeM) {
      const first = CONFIG.TIET_SLOTS.find((t) => t.tiet === Number(tietRangeM[1]));
      const last = CONFIG.TIET_SLOTS.find((t) => t.tiet === Number(tietRangeM[2]));
      if (first && last) return { start: first.start, end: last.end, matchedText: tietRangeM[0] };
    }

    const caM = text.match(/ca\s*([1-5])/i);
    if (caM) {
      const preset = CONFIG.CA_PRESETS.find((c) => c.id === `ca${caM[1]}`);
      if (preset) return { start: preset.start, end: preset.end, matchedText: caM[0] };
    }

    return null;
  }

  function parseCellToEvent(rawCell, dayId, rowTimeRange, defaultStudyCat) {
    const text = String(rawCell || '').replace(/\r/g, '').trim();
    if (!text) return null;

    const explicitRange = parseTimeRangeFromText(text);
    const range = explicitRange || rowTimeRange;
    if (!range) return null;

    const isTutoring = stripDiacritics(text).includes('gia su');
    const category = isTutoring ? 'work' : defaultStudyCat;

    let title = text;
    let person = '';
    let location = '';
    const noteParts = [];

    const schoolM = text.match(/^\d+\.\s*\([^)]+\)\s*-\s*([^\n]+)$/m);
    if (schoolM) {
      const body = schoolM[1];
      const lopSplit = body.split(/\(Lớp:/i);
      title = lopSplit[0].trim();
      const gvM = text.match(/GV:\s*([^(\n]+(?:\([^)]*\))?)/i);
      if (gvM) person = `GV: ${gvM[1].trim()}`;
      const roomM = text.match(/\((CS\d[^)]+)\)/i);
      if (roomM) location = roomM[1].trim();
      const lopM = text.match(/\(Lớp:\s*([^)]+)\)/i);
      if (lopM) noteParts.push(`Lớp: ${lopM[1].trim()}`);
    } else if (isTutoring) {
      let cleanTitle = text;
      if (explicitRange) {
        cleanTitle = cleanTitle.replace(explicitRange.matchedText, '').replace(/\(\s*\)/g, '').trim();
      }
      const durM = cleanTitle.match(/(\d+(?:[.,]\d+)?\s*(?:tiếng|giờ|h|p))/i);
      if (durM) {
        noteParts.push(durM[1].trim());
        cleanTitle = cleanTitle.replace(durM[0], '').trim();
      }
      title = cleanTitle.replace(/\s+/g, ' ').trim();
      const hsName = title.replace(/^gia\s*sư\s*/i, '').trim();
      if (hsName) person = `Học sinh: ${hsName}`;
    } else {
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
      const titleLines = [];
      for (const line of lines) {
        if (/^gv\s*:/i.test(line)) {
          person = line;
        } else if (/^ph[oò]ng\s*:/i.test(line)) {
          location = line.replace(/^ph[oò]ng\s*:\s*/i, '').trim();
        } else {
          titleLines.push(line);
        }
      }
      title = titleLines.join(' ').trim() || lines[0];
    }

    return {
      id: generateId('imp'),
      title: title || 'Lịch mới',
      category,
      day: dayId,
      startTime: range.start,
      endTime: range.end,
      person,
      location,
      notes: noteParts.join(' • '),
      locked: false,
      _selected: true,
    };
  }

  function parseTableRows(rows, defaultStudyCat) {
    if (!Array.isArray(rows) || rows.length === 0) return [];
    const results = [];

    // 1. Format A: Bảng danh sách chuẩn (1 dòng = 1 lịch)
    for (let r = 0; r < Math.min(rows.length, 5); r++) {
      const row = rows[r].map((c) => stripDiacritics(c));
      const idxTitle = row.findIndex((c) => c === 'ten' || c.includes('ten lich') || c.includes('mon hoc') || c === 'title');
      const idxDay = row.findIndex((c) => c === 'thu' || c === 'day');
      const idxStart = row.findIndex((c) => c === 'bat dau' || c === 'start' || c === 'starttime');
      const idxEnd = row.findIndex((c) => c === 'ket thuc' || c === 'end' || c === 'endtime');
      if (idxTitle !== -1 && idxDay !== -1 && idxStart !== -1 && idxEnd !== -1) {
        const idxCat = row.findIndex((c) => c.includes('phan loai') || c.includes('loai') || c === 'category');
        const idxPerson = row.findIndex((c) => c.includes('giang vien') || c.includes('hoc sinh') || c === 'gv' || c === 'person');
        const idxLoc = row.findIndex((c) => c.includes('phong') || c.includes('dia diem') || c === 'location');
        const idxNotes = row.findIndex((c) => c.includes('ghi chu') || c === 'notes');
        const idxLock = row.findIndex((c) => c.includes('khoa') || c === 'locked');

        for (let i = r + 1; i < rows.length; i++) {
          const cur = rows[i];
          const title = String(cur[idxTitle] || '').trim();
          const day = parseDayNumber(cur[idxDay]);
          const startTime = parseTimeToken(cur[idxStart]);
          const endTime = parseTimeToken(cur[idxEnd]);
          if (!title || !day || !startTime || !endTime || toMinutes(endTime) <= toMinutes(startTime)) continue;
          const catFallback = stripDiacritics(title).includes('gia su') ? 'work' : defaultStudyCat;
          results.push({
            id: generateId('imp'),
            title,
            category: idxCat !== -1 ? parseCategoryKey(cur[idxCat], catFallback) : catFallback,
            day,
            startTime,
            endTime,
            person: idxPerson !== -1 ? String(cur[idxPerson] || '').trim() : '',
            location: idxLoc !== -1 ? String(cur[idxLoc] || '').trim() : '',
            notes: idxNotes !== -1 ? String(cur[idxNotes] || '').trim() : '',
            locked: idxLock !== -1 ? ['co', 'yes', 'true', '1'].includes(stripDiacritics(cur[idxLock])) : false,
            _selected: true,
          });
        }
        return results;
      }
    }

    // 2. Format B & C: Bảng ma trận (Cột Thứ 2..CN x Hàng Tiết/Ca)
    let headerIdx = -1;
    let dayColMap = {};
    for (let r = 0; r < Math.min(rows.length, 10); r++) {
      const map = {};
      let hits = 0;
      rows[r].forEach((cell, cIdx) => {
        const d = parseDayNumber(cell);
        if (d && !Object.values(map).includes(d)) {
          map[cIdx] = d;
          hits++;
        }
      });
      if (hits >= 3) {
        headerIdx = r;
        dayColMap = map;
        break;
      }
    }

    if (headerIdx === -1) return [];

    const firstDayCol = Math.min(...Object.keys(dayColMap).map(Number));

    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      if (!row || row.every((c) => !String(c || '').trim())) continue;

      const leftText = row.slice(0, Math.max(1, firstDayCol)).map((c) => String(c || '').trim()).join(' ');
      let rowRange = parseTimeRangeFromText(leftText);
      if (!rowRange) {
        const tietNum = Number(String(row[0] || '').trim());
        const slot = CONFIG.TIET_SLOTS.find((t) => t.tiet === tietNum);
        if (slot) rowRange = { start: slot.start, end: slot.end };
      }

      for (const [cIdxStr, dayId] of Object.entries(dayColMap)) {
        const cellVal = row[Number(cIdxStr)];
        if (!String(cellVal || '').trim()) continue;
        const parsedEv = parseCellToEvent(cellVal, dayId, rowRange, defaultStudyCat);
        if (parsedEv) results.push(parsedEv);
      }
    }

    return results;
  }

  function parseDelimitedText(text, delim) {
    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;
    const s = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inQuotes) {
        if (ch === '"' && s[i + 1] === '"') {
          cell += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          cell += ch;
        }
      } else if (ch === '"' && cell.length === 0) {
        inQuotes = true;
      } else if (ch === delim) {
        row.push(cell.trim());
        cell = '';
      } else if (ch === '\n') {
        row.push(cell.trim());
        if (row.some((c) => c !== '')) rows.push(row);
        row = [];
        cell = '';
      } else {
        cell += ch;
      }
    }
    row.push(cell.trim());
    if (row.some((c) => c !== '')) rows.push(row);
    return rows;
  }

  function parsePastedText(text) {
    const rawLines = String(text || '').replace(/\r/g, '').split('\n').filter((l) => l.trim());
    if (rawLines.length === 0) return [];

    if (rawLines.some((l) => l.trim().startsWith('|'))) {
      const rows = [];
      for (const line of rawLines) {
        const t = line.trim();
        if (!t.startsWith('|')) continue;
        const cells = t.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
        if (cells.every((c) => /^[-:]+$/.test(c))) continue;
        rows.push(cells);
      }
      return rows;
    }

    if (rawLines.some((l) => l.includes('\t'))) {
      return parseDelimitedText(text, '\t');
    }

    const delim = rawLines[0].includes(';') && !rawLines[0].includes(',') ? ';' : ',';
    return parseDelimitedText(text, delim);
  }

  // -----------------------------
  // Import Modal Controller
  // -----------------------------
  const importModalEl = document.getElementById('importModal');
  let pendingImportEvents = [];
  let pendingImportNotes = null;
  let lastImportRows = null;

  function renderImportPreview() {
    const box = document.getElementById('importPreviewBox');
    const list = document.getElementById('importPreviewList');
    const countEl = document.getElementById('importPreviewCount');
    const confirmBtn = document.getElementById('confirmImportBtn');

    if (pendingImportEvents.length === 0) {
      box.classList.add('hidden');
      confirmBtn.disabled = true;
      confirmBtn.textContent = 'Nhập lịch đã chọn';
      return;
    }

    box.classList.remove('hidden');
    const selectedCount = pendingImportEvents.filter((e) => e._selected).length;
    countEl.textContent = `Tìm thấy ${pendingImportEvents.length} lịch (đang chọn ${selectedCount})`;
    confirmBtn.disabled = selectedCount === 0;
    confirmBtn.textContent = `Nhập ${selectedCount} lịch`;

    list.innerHTML = '';
    for (const ev of pendingImportEvents) {
      const cat = CONFIG.CATEGORIES[ev.category] || CONFIG.CATEGORIES['personal'];
      const row = document.createElement('label');
      row.className = 'import-preview-item';
      row.style.setProperty('--ev-border', cat.border);
      row.innerHTML = `
        <input type="checkbox" ${ev._selected ? 'checked' : ''} />
        <div style="min-width:0;flex:1">
          <div class="import-preview-item-title"></div>
          <div class="import-preview-item-sub"></div>
        </div>
      `;
      row.querySelector('.import-preview-item-title').textContent = ev.title;
      const meta = [
        `${getDayObj(ev.day).short} (${ev.startTime}–${ev.endTime})`,
        cat.shortLabel,
        ev.location,
        ev.person,
      ]
        .filter(Boolean)
        .join(' • ');
      row.querySelector('.import-preview-item-sub').textContent = meta;
      row.querySelector('input').addEventListener('change', (e) => {
        ev._selected = e.target.checked;
        renderImportPreview();
      });
      list.appendChild(row);
    }
  }

  function refreshImportFromRows(rows) {
    lastImportRows = rows;
    pendingImportNotes = null;
    const defaultCat = document.getElementById('importDefaultCat').value;
    pendingImportEvents = parseTableRows(rows, defaultCat);
    renderImportPreview();
  }

  function openImportModal() {
    pendingImportEvents = [];
    pendingImportNotes = null;
    lastImportRows = null;
    document.getElementById('importFileName').textContent = 'Chưa chọn file';
    document.getElementById('importPasteInput').value = '';
    renderImportPreview();
    importModalEl.classList.remove('hidden');
  }

  function closeImportModal() {
    importModalEl.classList.add('hidden');
  }

  function bindImportModalEvents() {
    const fileInput = document.getElementById('importFileInput');
    document.getElementById('closeImportModalBtn').addEventListener('click', closeImportModal);
    document.getElementById('cancelImportBtn').addEventListener('click', closeImportModal);
    importModalEl.addEventListener('click', (e) => {
      if (e.target === importModalEl) closeImportModal();
    });

    document.getElementById('importPickFileBtn').addEventListener('click', () => fileInput.click());

    fileInput.addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      document.getElementById('importFileName').textContent = file.name;
      const ext = file.name.split('.').pop().toLowerCase();

      try {
        if (ext === 'json') {
          const text = await file.text();
          const parsed = JSON.parse(text);
          if (!Array.isArray(parsed.events)) throw new Error('File JSON không đúng định dạng lịch.');
          lastImportRows = null;
          pendingImportNotes = Array.isArray(parsed.notes) ? parsed.notes : null;
          pendingImportEvents = parsed.events.map((ev) => ({ ...ev, _selected: true }));
          renderImportPreview();
        } else if (ext === 'csv' || ext === 'txt') {
          const text = await file.text();
          document.getElementById('importPasteInput').value = text;
          refreshImportFromRows(parsePastedText(text));
        } else {
          const XLSX = await ensureXLSX();
          const buf = await file.arrayBuffer();
          const wb = XLSX.read(buf, { type: 'array' });
          let bestEvents = [];
          let bestRows = [];
          const defaultCat = document.getElementById('importDefaultCat').value;
          for (const sheetName of wb.SheetNames) {
            const ws = wb.Sheets[sheetName];
            const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });
            const parsed = parseTableRows(rows, defaultCat);
            if (parsed.length > bestEvents.length) {
              bestEvents = parsed;
              bestRows = rows;
            }
          }
          lastImportRows = bestRows;
          pendingImportNotes = null;
          pendingImportEvents = bestEvents;
          renderImportPreview();
          if (bestEvents.length === 0) {
            alert('Không tìm thấy lịch hợp lệ trong file Excel. Hãy kiểm tra lại cột Thứ / Thời gian.');
          }
        }
      } catch (err) {
        alert('Lỗi đọc file: ' + err.message);
      }
      fileInput.value = '';
    });

    document.getElementById('importPasteInput').addEventListener('input', (e) => {
      const text = e.target.value.trim();
      if (!text) {
        pendingImportEvents = [];
        lastImportRows = null;
        renderImportPreview();
        return;
      }
      if (text.startsWith('{') || text.startsWith('[')) {
        try {
          const parsed = JSON.parse(text);
          const list = Array.isArray(parsed) ? parsed : parsed.events;
          if (Array.isArray(list)) {
            lastImportRows = null;
            pendingImportEvents = list.map((ev) => ({ ...ev, _selected: true }));
            renderImportPreview();
            return;
          }
        } catch (_) {}
      }
      refreshImportFromRows(parsePastedText(text));
    });

    document.getElementById('importDefaultCat').addEventListener('change', () => {
      if (lastImportRows) refreshImportFromRows(lastImportRows);
    });

    document.getElementById('importToggleAllBtn').addEventListener('click', () => {
      const allOn = pendingImportEvents.every((e) => e._selected);
      pendingImportEvents.forEach((e) => (e._selected = !allOn));
      renderImportPreview();
    });

    document.getElementById('confirmImportBtn').addEventListener('click', () => {
      const chosen = pendingImportEvents
        .filter((e) => e._selected)
        .map(({ _selected, ...rest }) => ({ ...rest, id: rest.id || generateId('imp') }));
      if (chosen.length === 0) return;

      const mode = document.getElementById('importModeSelect').value;
      const defaultCat = document.getElementById('importDefaultCat').value;

      pushUndo();
      if (mode === 'replace-all') {
        state.events = chosen;
        if (pendingImportNotes) state.notes = pendingImportNotes;
      } else if (mode === 'replace-cat') {
        state.events = state.events.filter((e) => e.category !== defaultCat).concat(chosen);
      } else {
        state.events = state.events.concat(chosen);
      }

      saveState();
      closeImportModal();
      renderAll();
      showToast(`Đã nhập ${chosen.length} lịch thành công!`, true);
    });
  }

  // -----------------------------
  // Quick Move Modal (Đổi ngày / giờ 1 chạm)
  // -----------------------------
  const qmModal = document.getElementById('quickMoveModal');
  let qmTargetId = null;
  let qmSelectedDay = 2;

  function checkQuickMoveConflicts() {
    const sStr = document.getElementById('qmStart').value;
    const eStr = document.getElementById('qmEnd').value;
    const warnEl = document.getElementById('qmConflictWarn');
    if (!sStr || !eStr) {
      warnEl.classList.add('hidden');
      return;
    }
    const s = toMinutes(sStr);
    const e = toMinutes(eStr);
    if (e <= s) {
      warnEl.textContent = 'Giờ kết thúc phải sau giờ bắt đầu.';
      warnEl.classList.remove('hidden');
      return;
    }
    const overlaps = state.events.filter((ev) => {
      if (ev.id === qmTargetId || Number(ev.day) !== qmSelectedDay) return false;
      return toMinutes(ev.startTime) < e && toMinutes(ev.endTime) > s;
    });
    if (overlaps.length > 0) {
      const names = overlaps.map((o) => `"${o.title}" (${o.startTime}–${o.endTime})`).join(', ');
      warnEl.textContent = `Cảnh báo: Sẽ trùng giờ với ${names}`;
      warnEl.classList.remove('hidden');
    } else {
      warnEl.classList.add('hidden');
    }
  }

  function renderQuickMoveDayPills() {
    const box = document.getElementById('qmDayPills');
    box.innerHTML = '';
    for (const day of CONFIG.DAYS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'qm-day-pill' + (day.id === qmSelectedDay ? ' selected' : '');
      btn.textContent = day.id === 8 ? 'CN' : `T${day.id}`;
      btn.addEventListener('click', () => {
        qmSelectedDay = day.id;
        renderQuickMoveDayPills();
        checkQuickMoveConflicts();
      });
      box.appendChild(btn);
    }
  }

  function openQuickMoveModal(id) {
    const ev = state.events.find((x) => x.id === id);
    if (!ev) return;
    qmTargetId = ev.id;
    qmSelectedDay = Number(ev.day);
    document.getElementById('quickMoveSub').textContent = `${ev.title} • Hiện tại: ${getDayObj(ev.day).short} (${ev.startTime}–${ev.endTime})`;
    document.getElementById('qmStart').value = ev.startTime;
    document.getElementById('qmEnd').value = ev.endTime;
    renderQuickMoveDayPills();
    checkQuickMoveConflicts();
    qmModal.classList.remove('hidden');
  }

  function closeQuickMoveModal() {
    qmModal.classList.add('hidden');
    qmTargetId = null;
  }

  function bindQuickMoveEvents() {
    document.getElementById('closeQuickMoveBtn').addEventListener('click', closeQuickMoveModal);
    document.getElementById('qmCancelBtn').addEventListener('click', closeQuickMoveModal);
    qmModal.addEventListener('click', (e) => {
      if (e.target === qmModal) closeQuickMoveModal();
    });

    document.querySelectorAll('#quickMoveModal .qm-chip[data-nudge]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = Number(btn.dataset.nudge);
        const s = toMinutes(document.getElementById('qmStart').value);
        const e = toMinutes(document.getElementById('qmEnd').value);
        const dur = Math.max(20, e - s);
        const newS = Math.max(CONFIG.START_MIN, Math.min(CONFIG.END_MIN - dur, s + delta));
        document.getElementById('qmStart').value = toHHMM(newS);
        document.getElementById('qmEnd').value = toHHMM(newS + dur);
        checkQuickMoveConflicts();
      });
    });

    document.querySelectorAll('#quickMoveModal .qm-chip[data-start]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = toMinutes(document.getElementById('qmStart').value);
        const e = toMinutes(document.getElementById('qmEnd').value);
        const dur = Math.max(20, e - s);
        const newS = toMinutes(btn.dataset.start);
        document.getElementById('qmStart').value = toHHMM(newS);
        document.getElementById('qmEnd').value = toHHMM(Math.min(CONFIG.END_MIN, newS + dur));
        checkQuickMoveConflicts();
      });
    });

    ['qmStart', 'qmEnd'].forEach((id) => {
      document.getElementById(id).addEventListener('change', checkQuickMoveConflicts);
    });

    document.getElementById('qmSaveBtn').addEventListener('click', () => {
      const ev = state.events.find((x) => x.id === qmTargetId);
      if (!ev) return;
      const startTime = document.getElementById('qmStart').value;
      const endTime = document.getElementById('qmEnd').value;
      if (toMinutes(endTime) <= toMinutes(startTime)) {
        alert('Giờ kết thúc phải lớn hơn giờ bắt đầu.');
        return;
      }
      pushUndo();
      ev.day = qmSelectedDay;
      ev.startTime = startTime;
      ev.endTime = endTime;
      if (isMobileViewport() && state.mobileLayoutMode !== 'week') {
        state.selectedDay = qmSelectedDay;
      }
      saveState();
      closeQuickMoveModal();
      renderAll();
      showToast(`Đã chuyển "${ev.title}" sang ${getDayObj(qmSelectedDay).short} (${startTime}–${endTime})`, true);
    });
  }

  // -----------------------------
  // Bootstrap
  // -----------------------------
  loadState();
  applyTheme();
  applySnapLabel();
  initModalOptions();
  renderCalendarSkeleton();
  bindUIEvents();
  bindQuickMoveEvents();
  bindImportModalEvents();
  setupPointerInteractions();
  renderAll();
})();
