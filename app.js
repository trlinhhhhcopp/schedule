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
    mobileLayoutMode: 'cards', // 'cards' | 'timeline' | 'week'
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
        sumEl.textContent = dayEvents.length ? `${dayEvents.length} buổi • ${formatHours(totalDayMins)}` : 'Trống';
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

  function renderMobileDayCards() {
    const container = document.getElementById('mobileDayView');
    if (!container) return;

    const dayObj = getDayObj(state.selectedDay);
    const visible = getVisibleEvents()
      .filter((e) => Number(e.day) === state.selectedDay)
      .sort((a, b) => toMinutes(a.startTime) - toMinutes(b.startTime));

    const totalMins = visible.reduce((acc, e) => acc + (toMinutes(e.endTime) - toMinutes(e.startTime)), 0);

    // Tìm các lịch bị trùng với từng sự kiện trong ngày
    const overlapMap = new Map();
    for (let i = 0; i < visible.length; i++) {
      for (let j = i + 1; j < visible.length; j++) {
        if (toMinutes(visible[j].startTime) < toMinutes(visible[i].endTime)) {
          if (!overlapMap.has(visible[i].id)) overlapMap.set(visible[i].id, []);
          if (!overlapMap.has(visible[j].id)) overlapMap.set(visible[j].id, []);
          overlapMap.get(visible[i].id).push(visible[j]);
          overlapMap.get(visible[j].id).push(visible[i]);
        }
      }
    }

    container.innerHTML = '';

    const summary = document.createElement('div');
    summary.className = 'mday-summary-bar';
    summary.innerHTML = `
      <div>
        <div class="mday-summary-title">${dayObj.full}${dayObj.id === getTodayDayId() ? ' (Hôm nay)' : ''}</div>
        <div class="mday-summary-sub">${visible.length ? `${visible.length} lịch • Tổng ${formatHours(totalMins)}` : 'Hôm nay chưa có lịch'}</div>
      </div>
      <button type="button" class="btn btn-ghost" id="mdaySwitchTimelineBtn" style="height:34px;padding:0 10px;font-size:12px;">Xem khung giờ</button>
    `;
    summary.querySelector('#mdaySwitchTimelineBtn').addEventListener('click', () => {
      state.mobileLayoutMode = 'timeline';
      renderViewMode();
    });
    container.appendChild(summary);

    if (visible.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'mday-empty';
      empty.innerHTML = `
        <div style="font-weight:700;margin-bottom:6px;">Không có lịch nào trong ${dayObj.full}</div>
        <div style="font-size:12.5px;margin-bottom:12px;">Bấm nút Thêm bên dưới để tạo buổi học hoặc ca gia sư mới.</div>
      `;
      container.appendChild(empty);
      return;
    }

    const sessions = [
      { key: 'morning', label: 'Buổi sáng (trước 12:00)', items: visible.filter((e) => toMinutes(e.startTime) < 12 * 60) },
      { key: 'afternoon', label: 'Buổi chiều (12:00 – 18:00)', items: visible.filter((e) => toMinutes(e.startTime) >= 12 * 60 && toMinutes(e.startTime) < 18 * 60) },
      { key: 'evening', label: 'Buổi tối (từ 18:00)', items: visible.filter((e) => toMinutes(e.startTime) >= 18 * 60) },
    ];

    for (const sec of sessions) {
      if (sec.items.length === 0) continue;
      const sectionEl = document.createElement('section');
      sectionEl.className = 'mday-section';
      sectionEl.innerHTML = `<div class="mday-section-title"><span>${sec.label}</span><span>${sec.items.length} buổi</span></div>`;

      for (const ev of sec.items) {
        const cat = CONFIG.CATEGORIES[ev.category] || CONFIG.CATEGORIES['personal'];
        const dur = toMinutes(ev.endTime) - toMinutes(ev.startTime);
        const conflicts = overlapMap.get(ev.id) || [];

        const card = document.createElement('div');
        card.className = 'mday-card' + (conflicts.length ? ' has-conflict' : '');
        card.dataset.id = ev.id;
        card.style.setProperty('--ev-bg', cat.bg);
        card.style.setProperty('--ev-dark-bg', cat.darkBg);
        card.style.setProperty('--ev-border', cat.border);
        card.style.setProperty('--ev-color', cat.color);

        const lockHtml = ev.locked
          ? '<span class="lock-badge" title="Đã khóa"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></span>'
          : '';

        card.innerHTML = `
          <div class="mday-card-top">
            <div>
              <span class="mday-time">${ev.startTime} – ${ev.endTime}</span>
              <span class="mday-dur">(${formatHours(dur)})</span>
            </div>
            <div class="mday-badges">
              ${lockHtml}
              <span class="mday-cat-pill">${cat.shortLabel}</span>
            </div>
          </div>
          <div class="mday-title"></div>
          <div class="mday-meta"></div>
          ${conflicts.length ? `<div class="mday-conflict-box"></div>` : ''}
          <div class="mday-actions ${ev.locked ? '' : 'mday-actions-unlocked-only'}">
            ${
              ev.locked
                ? '<button type="button" class="mday-btn mday-btn-edit">Xem / Mở khóa</button>'
                : `<span class="mday-drag-grip" title="Giữ kéo thả lên T2–CN để chuyển ngày">⋮⋮ Kéo</span>
                   <button type="button" class="mday-btn mday-btn-move">Đổi giờ</button>
                   <button type="button" class="mday-btn mday-btn-edit">Sửa</button>
                   <button type="button" class="mday-btn mday-btn-del">Xóa</button>`
            }
          </div>
        `;

        card.querySelector('.mday-title').textContent = ev.title;

        const metaEl = card.querySelector('.mday-meta');
        const lines = [];
        if (ev.location) lines.push(`Phòng / Nơi: ${ev.location}`);
        if (ev.person) lines.push(ev.person);
        if (ev.notes) lines.push(ev.notes);
        for (const l of lines) {
          const d = document.createElement('div');
          d.textContent = l;
          metaEl.appendChild(d);
        }

        if (conflicts.length) {
          const names = conflicts.map((c) => `${c.title} (${c.startTime}–${c.endTime})`).join(', ');
          card.querySelector('.mday-conflict-box').textContent = `Trùng giờ với: ${names}`;
        }

        // Bấm vào thẻ mở chi tiết khi đang khóa hoặc trên nội dung
        card.addEventListener('click', (e) => {
          if (e.target.closest('button') || e.target.closest('.mday-drag-grip')) return;
          if (suppressCardClick) {
            suppressCardClick = false;
            return;
          }
          openModalForEdit(ev.id);
        });

        const moveBtn = card.querySelector('.mday-btn-move');
        if (moveBtn) moveBtn.addEventListener('click', () => openQuickMoveModal(ev.id));

        const editBtn = card.querySelector('.mday-btn-edit');
        if (editBtn) editBtn.addEventListener('click', () => openModalForEdit(ev.id));

        const delBtn = card.querySelector('.mday-btn-del');
        if (delBtn) delBtn.addEventListener('click', () => deleteEventById(ev.id));

        sectionEl.appendChild(card);
      }

      container.appendChild(sectionEl);
    }
  }

  function renderMobileDayBar() {
    const bar = document.getElementById('mobileDayBar');
    if (!bar) return;

    const showBar = isMobileViewport() && state.view === 'grid';
    bar.classList.toggle('hidden', !showBar);

    const singleTimeline = isMobileViewport() && state.view === 'grid' && state.mobileLayoutMode === 'timeline';
    document.body.classList.toggle('mobile-single-day', singleTimeline);

    const visible = getVisibleEvents();
    const todayId = getTodayDayId();

    bar.innerHTML = '';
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
        if (state.mobileLayoutMode === 'week') state.mobileLayoutMode = 'cards';
        renderViewMode();
      });
      bar.appendChild(btn);
    }

    const modeLabels = { cards: 'Dạng thẻ', timeline: 'Khung giờ', week: '7 ngày' };
    const nextModes = { cards: 'timeline', timeline: 'week', week: 'cards' };
    const modeBtn = document.createElement('button');
    modeBtn.type = 'button';
    modeBtn.className = 'day-pill day-pill-mode' + (state.mobileLayoutMode !== 'cards' ? ' active' : '');
    modeBtn.textContent = modeLabels[state.mobileLayoutMode];
    modeBtn.title = 'Đổi kiểu hiển thị: Dạng thẻ / Khung giờ / 7 ngày';
    modeBtn.addEventListener('click', () => {
      state.mobileLayoutMode = nextModes[state.mobileLayoutMode];
      renderViewMode();
    });
    bar.appendChild(modeBtn);

    // Đánh dấu cột/tiêu đề ngày đang chọn trên mobile
    document.querySelectorAll('.day-header').forEach((el) => {
      el.classList.toggle('mobile-active', Number(el.dataset.dayHeader) === state.selectedDay);
    });
    document.querySelectorAll('.day-col').forEach((el) => {
      el.classList.toggle('mobile-active', Number(el.dataset.day) === state.selectedDay);
    });
  }

  function renderViewMode() {
    const mobileDayView = document.getElementById('mobileDayView');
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
      if (isMobileViewport() && state.mobileLayoutMode === 'cards') {
        gridView.classList.add('hidden');
        mobileDayView.classList.remove('hidden');
        renderMobileDayCards();
      } else {
        mobileDayView.classList.add('hidden');
        gridView.classList.remove('hidden');
        renderGridEvents();
      }
      renderMobileDayBar();
    } else {
      mobileDayView.classList.add('hidden');
      gridView.classList.add('hidden');
      listView.classList.remove('hidden');
      document.body.classList.remove('mobile-single-day');
      renderMobileDayBar();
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
    const mobileDayViewEl = document.getElementById('mobileDayView');
    const templateListEl = document.getElementById('templateList');

    // 0. Pointerdown on Mobile Day Cards (kéo trực tiếp bằng tay nắm "⋮⋮ Kéo" hoặc nhấn giữ 260ms)
    mobileDayViewEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || state.locked) return;
      if (e.target.closest('button')) return;

      const card = e.target.closest('.mday-card');
      if (!card) return;
      const ev = state.events.find((x) => x.id === card.dataset.id);
      if (!ev || ev.locked) return;

      const hitGrip = Boolean(e.target.closest('.mday-drag-grip'));
      if (hitGrip) {
        e.preventDefault();
        activeDrag = {
          mode: 'card-pill-drag',
          ev,
          card,
          startX: e.clientX,
          startY: e.clientY,
          dropPillDay: null,
          moved: true,
        };
        card.classList.add('dragging');
        showDragGhost(ev, e.clientX, e.clientY);
        updateTooltip(e.clientX, e.clientY, 'Kéo lên T2–CN ở trên để chuyển ngày');
        return;
      }

      // Nhấn giữ trên thân thẻ 260ms để bắt đầu kéo (nếu vuốt dọc nhanh sẽ cuộn trang bình thường)
      clearLongPress();
      const startX = e.clientX;
      const startY = e.clientY;
      activeDrag = {
        mode: 'pending-hold',
        ev,
        card,
        startX,
        startY,
      };
      longPressTimer = setTimeout(() => {
        if (!activeDrag || activeDrag.mode !== 'pending-hold') return;
        suppressCardClick = true;
        if (navigator.vibrate) navigator.vibrate(18);
        activeDrag = {
          mode: 'card-pill-drag',
          ev,
          card,
          startX,
          startY,
          dropPillDay: null,
          moved: true,
        };
        card.classList.add('dragging');
        showDragGhost(ev, startX, startY);
        updateTooltip(startX, startY, 'Kéo lên T2–CN ở trên để chuyển ngày');
      }, 260);
    });

    // 1. Pointerdown on Calendar (Event Move, Event Resize, Empty Slot Create)
    dayColumnsEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;

      // Quick delete button
      const delBtn = e.target.closest('.event-quick-del');
      if (delBtn) {
        e.stopPropagation();
        if (state.locked) return;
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
        if (!ev || state.locked || ev.locked) return;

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

      // Move event card (trên cảm ứng: kéo bằng tay nắm ⋮⋮ hoặc nhấn giữ 260ms; trên chuột: kéo mọi chỗ)
      const card = e.target.closest('.event-card');
      if (card) {
        const ev = state.events.find((x) => x.id === card.dataset.id);
        if (!ev) return;
        const isTouch = e.pointerType === 'touch';
        const hitGrip = Boolean(e.target.closest('.event-drag-grip'));
        if (state.locked || ev.locked) {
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
        if (isTouch && !hitGrip) {
          clearLongPress();
          const startX = e.clientX;
          const startY = e.clientY;
          activeDrag = {
            mode: 'tap',
            ev,
            card,
            rect,
            startX,
            startY,
            moved: false,
          };
          longPressTimer = setTimeout(() => {
            if (!activeDrag || activeDrag.mode !== 'tap' || activeDrag.moved) return;
            if (navigator.vibrate) navigator.vibrate(18);
            activeDrag = {
              mode: 'move',
              ev,
              card,
              startX,
              startY,
              offsetY: startY - rect.top,
              duration: toMinutes(ev.endTime) - toMinutes(ev.startTime),
              targetDay: Number(ev.day),
              targetStart: toMinutes(ev.startTime),
              dropPillDay: null,
              moved: true,
            };
            card.classList.add('dragging');
            showDragGhost(ev, startX, startY);
            updateTooltip(startX, startY, 'Kéo đổi giờ hoặc thả lên T2–CN');
          }, 260);
          return;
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

      // Empty grid slot -> drag to create or click to create (tắt khi đang khóa để lướt điện thoại mượt)
      const dayCol = e.target.closest('.day-col');
      if (dayCol) {
        if (state.locked) return;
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
      hint.classList.toggle('hidden', !(state.locked && isMobileViewport() && state.view === 'grid'));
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

    let lastMobile = isMobileViewport();
    window.addEventListener('resize', () => {
      if (!isDrawerViewport()) closeMobileSidebar();
      const nowMobile = isMobileViewport();
      if (nowMobile !== lastMobile) {
        lastMobile = nowMobile;
        renderViewMode();
      } else if (state.view === 'grid') {
        renderMobileDayBar();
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

      const selector =
        isMobileViewport() && state.mobileLayoutMode === 'cards'
          ? '.mday-card.has-conflict'
          : `.event-card[data-id="${targetEv.id}"]`;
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

    const importInput = document.getElementById('importFileInput');
    document.getElementById('importJsonBtn').addEventListener('click', () => importInput.click());
    importInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(reader.result);
          if (!Array.isArray(parsed.events)) throw new Error('File không hợp lệ');
          pushUndo();
          state.events = parsed.events;
          if (Array.isArray(parsed.notes)) state.notes = parsed.notes;
          saveState();
          renderAll();
          showToast('Đã nhập lịch từ file sao lưu!', true);
        } catch (err) {
          alert('Không đọc được file JSON: ' + err.message);
        }
      };
      reader.readAsText(file);
      importInput.value = '';
    });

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
      }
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
  setupPointerInteractions();
  renderAll();
})();
