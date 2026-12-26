(function () {
  'use strict';

  const LEVELS = [
    { id: 'beginner', name: '初级', rows: 9, cols: 9, mines: 10 },
    { id: 'intermediate', name: '进阶', rows: 12, cols: 12, mines: 24 },
    { id: 'expert', name: '高级', rows: 16, cols: 16, mines: 40 },
    { id: 'master', name: '专家', rows: 16, cols: 30, mines: 99 },
  ];

  const STORAGE_LEVEL = 'ngmines.level.v1';
  const STORAGE_BEST = 'ngmines.best.v1.';
  const REDUCED_MOTION =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const FLAG_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-flag"></use></svg>';
  const MINE_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-mine"></use></svg>';
  const CROSS_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-cross"></use></svg>';

  const els = {};
  const dom = [
    'statusChip', 'statusText', 'boardTitle', 'boardSub', 'mineCount', 'timer',
    'bestTime', 'restartBtn', 'levels', 'levelGlider', 'boardViewport', 'board',
    'boardHint', 'generating', 'fxCanvas', 'resultPanel', 'resultKicker',
    'resultTitle', 'resultDesc', 'resultTime', 'resultBest', 'resultRecord',
    'resultLevel', 'playAgainBtn', 'inspectBtn', 'helpBtn', 'helpModal',
  ];
  dom.forEach((id) => {
    els[id] = document.getElementById(id);
  });
  els.boardMeta = document.querySelector('.board-meta');

  const state = {
    level: LEVELS[0],
    board: null,
    numbers: null,
    adjacency: null,
    revealed: null,
    flagged: null,
    revealedSafe: 0,
    flags: 0,
    status: 'idle',
    cells: [],
    elapsed: 0,
    startTs: 0,
    timerRunning: false,
    timerRaf: 0,
    lastTimerText: '',
    generationToken: 0,
    generationOverlayTimer: 0,
    overlayShownAt: 0,
    pendingResultTimer: 0,
    introTimer: 0,
    newRecord: false,
    suppressClick: false,
    best: null,
    resultKind: 'won',
  };

  /* ---------------- storage ---------------- */

  function readStorage(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (err) {
      return null;
    }
  }

  function writeStorage(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch (err) {
      /* ignore */
    }
  }

  function readBest(levelId) {
    const raw = readStorage(STORAGE_BEST + levelId);
    const value = raw == null ? null : Number(raw);
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  /* ---------------- formatting ---------------- */

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatTime(ms) {
    if (ms == null || !Number.isFinite(ms)) return '--:--.-';
    const tenths = Math.max(0, Math.floor(ms / 100));
    const minutes = Math.floor(tenths / 600);
    const seconds = Math.floor(tenths / 10) % 60;
    return pad2(minutes) + ':' + pad2(seconds) + '.' + (tenths % 10);
  }

  function formatCount(value) {
    const abs = String(Math.abs(value)).padStart(3, '0');
    return (value < 0 ? '-' : '') + abs;
  }

  /* ---------------- board ---------------- */

  function rebuildGrid() {
    const { rows, cols } = state.level;
    const n = rows * cols;
    state.cells = new Array(n);
    state.revealed = new Uint8Array(n);
    state.flagged = new Uint8Array(n);

    const frag = document.createDocumentFragment();
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const cell = document.createElement('div');
        cell.className = 'cell';
        cell.dataset.i = String(idx);
        cell.setAttribute('role', 'gridcell');
        cell.setAttribute('aria-label', '第 ' + (r + 1) + ' 行第 ' + (c + 1) + ' 列');
        const dr = r - (rows - 1) / 2;
        const dc = c - (cols - 1) / 2;
        const enterDelay = Math.min(320, Math.round(Math.hypot(dr, dc) * 11));
        cell.style.setProperty('--enter', enterDelay + 'ms');
        const face = document.createElement('span');
        face.className = 'cell-face';
        cell.appendChild(face);
        frag.appendChild(cell);
        state.cells[idx] = cell;
      }
    }

    els.board.innerHTML = '';
    els.board.classList.add('intro');
    els.board.classList.remove('is-won', 'is-shaking');
    els.board.style.setProperty('--cols', String(cols));
    els.board.appendChild(frag);

    clearTimeout(state.introTimer);
    state.introTimer = window.setTimeout(() => {
      els.board.classList.remove('intro');
    }, 1000);

    fitBoard();
    window.requestAnimationFrame(fitBoard);
    window.requestAnimationFrame(resizeFx);
  }

  function fitBoard() {
    if (!state.level || !els.boardViewport) return;
    const { rows, cols } = state.level;
    const viewport = els.boardViewport;
    const computed = window.getComputedStyle(viewport);
    const paddingX =
      (parseFloat(computed.paddingLeft) || 0) + (parseFloat(computed.paddingRight) || 0);
    const availableW = Math.max(160, viewport.clientWidth - paddingX - 4);
    const top = viewport.getBoundingClientRect().top;
    const availableH = Math.max(220, window.innerHeight - top - 60);
    const gap = cols >= 24 ? 3 : cols >= 14 ? 4 : 5;
    const boardPad = 28;
    const byWidth = (availableW - boardPad - gap * (cols - 1)) / cols;
    const byHeight = (availableH - boardPad - gap * (rows - 1)) / rows;
    let cell = Math.floor(Math.min(byWidth, byHeight, 52));
    cell = Math.max(15, cell);

    els.board.style.setProperty('--cell', cell + 'px');
    els.board.style.setProperty('--gap', gap + 'px');
    els.board.style.setProperty('--cell-radius', Math.max(3, Math.round(cell * 0.18)) + 'px');

    const boardPixelWidth = cols * cell + (cols - 1) * gap + boardPad;
    const sideBreath = window.innerWidth >= 680 ? 128 : 48;
    const stageMax = Math.round(boardPixelWidth + paddingX + sideBreath) + 'px';
    els.boardViewport.style.maxWidth = stageMax;
    if (els.boardMeta) els.boardMeta.style.maxWidth = stageMax;
  }

  /* ---------------- HUD / status ---------------- */

  function updateHud() {
    els.mineCount.textContent = formatCount(state.level.mines - state.flags);
  }

  function updateTimerText() {
    const text = formatTime(state.elapsed);
    if (text !== state.lastTimerText) {
      state.lastTimerText = text;
      els.timer.textContent = text;
    }
  }

  const STATUS_LABEL = {
    idle: '等待开始',
    generating: '生成中',
    playing: '进行中',
    won: '已通关',
    lost: '已结束',
  };

  const STATUS_SUB = {
    idle: '点击任意格子开始',
    generating: '构造无猜雷区…',
    playing: '纯逻辑可解 · 放心推理',
  };

  function updateStatus(status) {
    state.status = status;
    els.statusChip.className =
      'status-chip' + (status === 'idle' ? '' : ' is-' + status);
    els.statusText.textContent = STATUS_LABEL[status] || '等待开始';
    if (status === 'won') {
      els.boardSub.textContent = '完美通关 · ' + formatTime(state.elapsed);
    } else if (status === 'lost') {
      els.boardSub.textContent = '雷区引爆 · ' + formatTime(state.elapsed);
    } else {
      els.boardSub.textContent = STATUS_SUB[status] || '';
    }
    els.boardHint.classList.toggle('is-hidden', status !== 'idle');
  }

  function updateBestDisplay() {
    state.best = readBest(state.level.id);
    els.bestTime.textContent = state.best == null ? '--:--.-' : formatTime(state.best);
  }

  function showGenerating() {
    els.generating.classList.add('is-on');
    els.generating.setAttribute('aria-hidden', 'false');
  }

  function hideGenerating() {
    els.generating.classList.remove('is-on');
    els.generating.setAttribute('aria-hidden', 'true');
  }

  /* ---------------- timer ---------------- */

  function timerLoop(now) {
    if (!state.timerRunning) return;
    state.elapsed = now - state.startTs;
    updateTimerText();
    state.timerRaf = window.requestAnimationFrame(timerLoop);
  }

  function startTimer() {
    window.cancelAnimationFrame(state.timerRaf);
    state.elapsed = 0;
    state.startTs = performance.now();
    state.timerRunning = true;
    state.lastTimerText = '';
    updateTimerText();
    state.timerRaf = window.requestAnimationFrame(timerLoop);
  }

  function stopTimer() {
    if (state.timerRunning) {
      state.elapsed = performance.now() - state.startTs;
    }
    state.timerRunning = false;
    window.cancelAnimationFrame(state.timerRaf);
    updateTimerText();
  }

  /* ---------------- round lifecycle ---------------- */

  function setLevel(levelId) {
    const level = LEVELS.find((item) => item.id === levelId);
    if (!level) return;
    state.level = level;
    writeStorage(STORAGE_LEVEL, level.id);

    const buttons = els.levels.querySelectorAll('.level-btn');
    buttons.forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.level === level.id);
    });
    const index = LEVELS.indexOf(level);
    els.levelGlider.style.setProperty('--i', String(index));
    els.boardTitle.textContent = level.name + ' · ' + level.rows + ' × ' + level.cols;

    restartRound();
  }

  function restartRound() {
    state.generationToken++;
    clearTimeout(state.generationOverlayTimer);
    clearTimeout(state.pendingResultTimer);
    clearTimeout(state.introTimer);
    window.cancelAnimationFrame(state.timerRaf);
    state.timerRunning = false;
    state.elapsed = 0;
    state.lastTimerText = '';
    state.board = null;
    state.numbers = null;
    state.adjacency = null;
    state.revealedSafe = 0;
    state.flags = 0;
    state.newRecord = false;
    state.suppressClick = false;
    state.elapsed = 0;

    els.timer.textContent = '00:00.0';
    hideGenerating();
    hideResult();
    removeImpactFlash();
    clearParticles();
    rebuildGrid();
    updateHud();
    updateStatus('idle');
    updateBestDisplay();
  }

  function beginRound(firstIndex) {
    if (state.status !== 'idle') return;
    updateStatus('generating');

    const token = ++state.generationToken;
    state.overlayShownAt = 0;
    clearTimeout(state.generationOverlayTimer);
    state.generationOverlayTimer = window.setTimeout(() => {
      if (token === state.generationToken && state.status === 'generating') {
        state.overlayShownAt = performance.now();
        showGenerating();
      }
    }, 150);

    const startedAt = performance.now();
    const { rows, cols, mines } = state.level;
    const maxMs = 8000;

    const step = () => {
      if (token !== state.generationToken) return;
      const deadline = performance.now() + 26;
      let board = null;

      while (performance.now() < deadline) {
        board = NoGuess.generateOnce(rows, cols, mines, firstIndex);
        if (board) break;
        if (performance.now() - startedAt > maxMs) break;
      }

      if (board) {
        finishGeneration(board, firstIndex, token);
        return;
      }

      if (performance.now() - startedAt > maxMs) {
        clearTimeout(state.generationOverlayTimer);
        hideGenerating();
        updateStatus('idle');
        els.boardSub.textContent = '生成超时，请再点一次';
        return;
      }

      window.requestAnimationFrame(step);
    };

    // 让生成遮罩先完成一帧绘制，再开始批量计算
    window.requestAnimationFrame(() => window.requestAnimationFrame(step));
  }

  function finishGeneration(board, firstIndex, token) {
    if (token !== state.generationToken) return;
    clearTimeout(state.generationOverlayTimer);

    const overlayShown = els.generating.classList.contains('is-on');
    const remaining = overlayShown
      ? Math.max(0, 260 - (performance.now() - state.overlayShownAt))
      : 0;

    if (remaining > 0) {
      window.setTimeout(() => {
        if (token !== state.generationToken) return;
        commitGeneration(board, firstIndex, token);
      }, remaining);
    } else {
      commitGeneration(board, firstIndex, token);
    }
  }

  function commitGeneration(board, firstIndex, token) {
    if (token !== state.generationToken) return;
    state.board = board;
    state.numbers = board.numbers;
    state.adjacency = NoGuess.getAdjacency(state.level.rows, state.level.cols);
    state.revealed = new Uint8Array(state.level.rows * state.level.cols);
    state.flagged = new Uint8Array(state.level.rows * state.level.cols);
    state.revealedSafe = 0;
    state.flags = 0;

    hideGenerating();
    updateStatus('playing');
    startTimer();

    resizeFx();
    const center = cellCenter(firstIndex);
    if (center) {
      spawnBurst(center.x, center.y, {
        count: REDUCED_MOTION ? 0 : 14,
        colors: ['#67e8f9', '#a5b4fc', '#e0f2fe'],
        speed: 2.2,
        spread: Math.PI * 2,
        gravity: 0.02,
        life: 650,
        size: 2.4,
      });
    }
    revealSources([firstIndex]);
  }

  /* ---------------- reveal logic ---------------- */

  function paintRevealed(index, delay) {
    const cell = state.cells[index];
    if (!cell) return;
    const number = state.numbers[index];
    cell.style.setProperty('--d', Math.max(0, delay) + 'ms');
    cell.classList.add('revealed');
    const face = cell.querySelector('.cell-face');
    if (number > 0) {
      face.textContent = String(number);
      cell.classList.add('n' + number);
    } else {
      face.textContent = '';
    }
  }

  function revealSources(sources) {
    if (state.status !== 'playing' || !state.board) return;
    const rows = state.level.rows;
    const cols = state.level.cols;
    const n = rows * cols;
    const adjacency = state.adjacency.lists;
    const mine = state.board.mine;
    const numbers = state.numbers;
    const revealed = state.revealed;
    const flagged = state.flagged;

    const queueIdx = [];
    const queueDist = [];
    const queued = new Uint8Array(n);

    for (let s = 0; s < sources.length; s++) {
      const index = sources[s];
      if (index < 0 || index >= n) continue;
      if (revealed[index] || flagged[index] || queued[index]) continue;
      queued[index] = 1;
      queueIdx.push(index);
      queueDist.push(0);
    }

    const fresh = [];
    let hitMine = -1;
    let head = 0;

    while (head < queueIdx.length) {
      const index = queueIdx[head];
      const dist = queueDist[head];
      head++;

      if (revealed[index] || flagged[index]) continue;
      if (mine[index]) {
        hitMine = index;
        break;
      }

      revealed[index] = 1;
      state.revealedSafe++;
      fresh.push({ index, dist });

      if (numbers[index] === 0) {
        const nb = adjacency[index];
        for (let k = 0; k < nb.length; k++) {
          const next = nb[k];
          if (!revealed[next] && !flagged[next] && !queued[next]) {
            queued[next] = 1;
            queueIdx.push(next);
            queueDist.push(dist + 1);
          }
        }
      }
    }

    for (let i = 0; i < fresh.length; i++) {
      const item = fresh[i];
      paintRevealed(item.index, Math.min(item.dist * 24, 320) + (i % 3) * 6);
    }

    if (hitMine >= 0) {
      lose(hitMine);
      return;
    }

    if (state.revealedSafe >= n - state.level.mines) {
      win();
    }
  }

  function chord(index) {
    if (state.status !== 'playing' || !state.board) return;
    if (!state.revealed[index]) return;
    const number = state.numbers[index];
    if (!number) return;

    const nb = state.adjacency.lists[index];
    let flags = 0;
    const targets = [];
    for (let k = 0; k < nb.length; k++) {
      const next = nb[k];
      if (state.flagged[next]) flags++;
      else if (!state.revealed[next]) targets.push(next);
    }

    if (flags !== number) {
      shakeCell(state.cells[index]);
      return;
    }
    if (targets.length) revealSources(targets);
  }

  function toggleFlag(index) {
    if (state.status !== 'playing' || !state.board) return;
    if (state.revealed[index]) return;
    const next = !state.flagged[index];
    state.flagged[index] = next ? 1 : 0;
    state.flags += next ? 1 : -1;

    const cell = state.cells[index];
    const face = cell.querySelector('.cell-face');
    cell.style.setProperty('--d', '0ms');
    if (next) {
      cell.classList.add('flagged');
      face.innerHTML = FLAG_SVG;
    } else {
      cell.classList.remove('flagged');
      face.innerHTML = '';
    }
    updateHud();
  }

  function shakeCell(cell) {
    if (!cell) return;
    cell.classList.remove('denied');
    void cell.offsetWidth;
    cell.classList.add('denied');
    window.setTimeout(() => cell.classList.remove('denied'), 360);
  }

  /* ---------------- end states ---------------- */

  function win() {
    if (state.status !== 'playing') return;
    state.elapsed = performance.now() - state.startTs;
    state.timerRunning = false;
    window.cancelAnimationFrame(state.timerRaf);
    updateTimerText();
    updateStatus('won');

    const mine = state.board.mine;
    let flagDelay = 0;
    for (let i = 0; i < mine.length; i++) {
      if (!mine[i] || state.flagged[i]) continue;
      state.flagged[i] = 1;
      state.flags++;
      const cell = state.cells[i];
      const face = cell.querySelector('.cell-face');
      cell.style.setProperty('--d', Math.min(flagDelay, 460) + 'ms');
      cell.classList.add('flagged');
      face.innerHTML = FLAG_SVG;
      flagDelay += 12;
    }
    updateHud();

    const previous = state.best;
    const isRecord = previous == null || state.elapsed < previous;
    state.newRecord = isRecord;
    if (isRecord) {
      writeStorage(STORAGE_BEST + state.level.id, String(Math.round(state.elapsed)));
    }
    updateBestDisplay();

    els.board.classList.add('is-won');
    window.setTimeout(() => els.board.classList.remove('is-won'), 1600);

    if (!REDUCED_MOTION) {
      window.setTimeout(spawnConfetti, 120);
    }

    clearTimeout(state.pendingResultTimer);
    state.pendingResultTimer = window.setTimeout(() => showResult('won'), 950);
  }

  function lose(hitIndex) {
    if (state.status !== 'playing') return;
    state.elapsed = performance.now() - state.startTs;
    state.timerRunning = false;
    window.cancelAnimationFrame(state.timerRaf);
    updateTimerText();
    updateStatus('lost');

    const mine = state.board.mine;
    const revealed = state.revealed;
    const cols = state.level.cols;
    const hitRow = Math.floor(hitIndex / cols);
    const hitCol = hitIndex % cols;

    // 踩中的雷
    revealed[hitIndex] = 1;
    const hitCell = state.cells[hitIndex];
    hitCell.style.setProperty('--d', '0ms');
    hitCell.classList.add('revealed', 'is-mine', 'hit');
    hitCell.querySelector('.cell-face').innerHTML = MINE_SVG;

    // 其余未标记的雷，按与爆点的距离依次显现
    const mines = [];
    for (let i = 0; i < mine.length; i++) {
      if (!mine[i] || revealed[i] || state.flagged[i]) continue;
      const dist =
        Math.abs(Math.floor(i / cols) - hitRow) + Math.abs((i % cols) - hitCol);
      mines.push({ index: i, dist });
    }
    mines.sort((a, b) => a.dist - b.dist);
    for (let k = 0; k < mines.length; k++) {
      const index = mines[k].index;
      const cell = state.cells[index];
      cell.style.setProperty('--d', Math.min(140 + mines[k].dist * 22, 520) + 'ms');
      cell.classList.add('revealed', 'is-mine');
      cell.querySelector('.cell-face').innerHTML = MINE_SVG;
    }

    // 错误的旗子
    let wrongDelay = 160;
    for (let i = 0; i < state.flagged.length; i++) {
      if (!state.flagged[i] || mine[i]) continue;
      const cell = state.cells[i];
      cell.style.setProperty('--d', Math.min(wrongDelay, 500) + 'ms');
      cell.classList.add('wrong-flag');
      cell.querySelector('.cell-face').innerHTML = CROSS_SVG;
      wrongDelay += 28;
    }

    els.board.classList.add('is-shaking');
    window.setTimeout(() => els.board.classList.remove('is-shaking'), 600);

    const center = cellCenter(hitIndex);
    if (center) {
      flashAt(center.x, center.y);
      spawnBurst(center.x, center.y, {
        count: REDUCED_MOTION ? 0 : 64,
        colors: ['#fb7185', '#fda4af', '#fbbf24', '#fecdd3', '#f472b6'],
        speed: 5.2,
        spread: Math.PI * 2,
        gravity: 0.16,
        life: 1000,
        size: 3.2,
      });
    }

    clearTimeout(state.pendingResultTimer);
    state.pendingResultTimer = window.setTimeout(() => showResult('lost'), 1050);
  }

  function showResult(kind) {
    state.resultKind = kind;
    const isLose = kind === 'lost';
    els.resultPanel.classList.toggle('is-lose', isLose);
    els.resultKicker.textContent = isLose ? 'RESULT · BOOM' : 'RESULT · CLEARED';
    els.resultTitle.textContent = isLose ? '雷区引爆' : '完美通关';
    els.resultDesc.textContent = isLose
      ? '这次由直觉带路，下次交给逻辑。'
      : '每一步，都由逻辑抵达。';
    els.resultTime.textContent = formatTime(state.elapsed);
    els.resultBest.textContent =
      state.best == null ? '--:--.-' : formatTime(state.best);
    els.resultLevel.textContent = state.level.name;
    els.resultRecord.classList.toggle('is-hidden', !(kind === 'won' && state.newRecord));
    els.resultPanel.classList.add('is-on');
    els.resultPanel.setAttribute('aria-hidden', 'false');
  }

  function hideResult() {
    els.resultPanel.classList.remove('is-on');
    els.resultPanel.setAttribute('aria-hidden', 'true');
  }

  /* ---------------- effects ---------------- */

  const fx = {
    canvas: null,
    ctx: null,
    items: [],
    raf: 0,
    last: 0,
    width: 0,
    height: 0,
    dpr: Math.min(window.devicePixelRatio || 1, 2),
  };
  fx.canvas = els.fxCanvas;
  fx.ctx = fx.canvas.getContext('2d');

  function resizeFx() {
    if (!fx.canvas || !els.boardViewport) return;
    const width = Math.max(1, Math.round(els.boardViewport.clientWidth));
    const height = Math.max(1, Math.round(els.boardViewport.clientHeight));
    fx.width = width;
    fx.height = height;
    fx.dpr = Math.min(window.devicePixelRatio || 1, 2);
    fx.canvas.width = Math.round(width * fx.dpr);
    fx.canvas.height = Math.round(height * fx.dpr);
    fx.ctx.setTransform(fx.dpr, 0, 0, fx.dpr, 0, 0);
  }

  function cellCenter(index) {
    const cell = state.cells[index];
    if (!cell) return null;
    const canvasRect = fx.canvas.getBoundingClientRect();
    const rect = cell.getBoundingClientRect();
    if (canvasRect.width === 0 || canvasRect.height === 0) return null;
    return {
      x: rect.left + rect.width / 2 - canvasRect.left,
      y: rect.top + rect.height / 2 - canvasRect.top,
    };
  }

  function spawnBurst(x, y, opts) {
    if (!fx.ctx || REDUCED_MOTION) return;
    const count = opts.count || 0;
    if (!count) return;
    const colors = opts.colors || ['#67e8f9'];
    const spread = opts.spread || Math.PI * 2;
    const baseAngle = opts.angle == null ? 0 : opts.angle;
    for (let i = 0; i < count; i++) {
      const angle = baseAngle + (Math.random() - 0.5) * spread;
      const speed = (opts.speed || 3) * (0.35 + Math.random() * 0.9);
      const life = (opts.life || 900) * (0.6 + Math.random() * 0.7);
      fx.items.push({
        type: 'dot',
        x: x + (Math.random() - 0.5) * 4,
        y: y + (Math.random() - 0.5) * 4,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        gravity: opts.gravity == null ? 0.1 : opts.gravity,
        drag: 0.985,
        life,
        maxLife: life,
        size: (opts.size || 3) * (0.5 + Math.random()),
        color: colors[(Math.random() * colors.length) | 0],
        rot: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 0.3,
      });
    }
    startFx();
  }

  function spawnConfetti() {
    if (!fx.ctx || REDUCED_MOTION || state.status !== 'won') return;
    const colors = ['#67e8f9', '#a78bfa', '#34d399', '#fbbf24', '#f472b6', '#93c5fd'];
    for (let i = 0; i < 110; i++) {
      const life = 2100 + Math.random() * 1200;
      fx.items.push({
        type: 'rect',
        x: Math.random() * fx.width,
        y: -20 - Math.random() * 80,
        vx: (Math.random() - 0.5) * 2.4,
        vy: 1.4 + Math.random() * 2.4,
        gravity: 0.03,
        drag: 0.995,
        life,
        maxLife: life,
        size: 3 + Math.random() * 5,
        color: colors[(Math.random() * colors.length) | 0],
        rot: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 0.25,
        sway: Math.random() * Math.PI * 2,
      });
    }
    startFx();
  }

  function startFx() {
    if (fx.raf) return;
    fx.last = performance.now();
    fx.raf = window.requestAnimationFrame(tickFx);
  }

  function tickFx(now) {
    fx.raf = 0;
    const dt = Math.min(34, Math.max(1, now - fx.last));
    fx.last = now;
    const step = dt / 16.67;
    const ctx = fx.ctx;

    ctx.clearRect(0, 0, fx.width, fx.height);
    const alive = [];

    for (let i = 0; i < fx.items.length; i++) {
      const p = fx.items[i];
      p.life -= dt;
      if (p.life <= 0) continue;

      p.vy += p.gravity * step;
      p.vx *= Math.pow(p.drag, step);
      p.x += p.vx * step;
      p.y += p.vy * step;
      p.rot += p.vr * step;

      const alpha = Math.min(1, p.life / (p.maxLife * 0.45));
      ctx.globalAlpha = alpha;

      if (p.type === 'rect') {
        p.sway += 0.06 * step;
        ctx.save();
        ctx.translate(p.x + Math.sin(p.sway) * 8, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.66);
        ctx.restore();
      } else {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }

      if (p.y < fx.height + 40) alive.push(p);
    }

    ctx.globalAlpha = 1;
    fx.items = alive;

    if (alive.length) {
      fx.raf = window.requestAnimationFrame(tickFx);
    } else {
      ctx.clearRect(0, 0, fx.width, fx.height);
    }
  }

  function clearParticles() {
    if (fx.raf) {
      window.cancelAnimationFrame(fx.raf);
      fx.raf = 0;
    }
    fx.items = [];
    if (fx.ctx) fx.ctx.clearRect(0, 0, fx.width, fx.height);
  }

  function flashAt(x, y) {
    removeImpactFlash();
    const rect = els.boardViewport.getBoundingClientRect();
    const flash = document.createElement('div');
    flash.className = 'impact-flash';
    flash.style.setProperty('--fx', (x / Math.max(1, rect.width)) * 100 + '%');
    flash.style.setProperty('--fy', (y / Math.max(1, rect.height)) * 100 + '%');
    els.boardViewport.appendChild(flash);
    window.setTimeout(() => flash.remove(), 800);
  }

  function removeImpactFlash() {
    const existing = els.boardViewport.querySelector('.impact-flash');
    if (existing) existing.remove();
  }

  /* ---------------- input ---------------- */

  let pressTimer = 0;
  let pressIndex = -1;
  let pressX = 0;
  let pressY = 0;
  let longPressed = false;

  function clearPress() {
    if (pressTimer) {
      clearTimeout(pressTimer);
      pressTimer = 0;
    }
    if (pressIndex >= 0 && state.cells[pressIndex]) {
      state.cells[pressIndex].classList.remove('pressing');
    }
    pressIndex = -1;
  }

  function bindEvents() {
    els.levels.addEventListener('click', (event) => {
      const btn = event.target.closest('.level-btn');
      if (!btn) return;
      if (btn.dataset.level === state.level.id) return;
      setLevel(btn.dataset.level);
    });

    els.restartBtn.addEventListener('click', restartRound);
    els.playAgainBtn.addEventListener('click', restartRound);
    els.inspectBtn.addEventListener('click', hideResult);

    els.board.addEventListener('click', (event) => {
      const cell = event.target.closest('.cell');
      if (!cell || !els.board.contains(cell)) return;
      if (state.suppressClick) {
        state.suppressClick = false;
        return;
      }
      const index = Number(cell.dataset.i);

      if (state.status === 'idle') {
        beginRound(index);
        return;
      }
      if (state.status !== 'playing') return;

      if (state.revealed[index]) {
        chord(index);
      } else if (!state.flagged[index]) {
        revealSources([index]);
      }
    });

    els.board.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      const cell = event.target.closest('.cell');
      if (!cell) return;
      const index = Number(cell.dataset.i);
      toggleFlag(index);
    });

    els.board.addEventListener('auxclick', (event) => {
      if (event.button !== 1) return;
      event.preventDefault();
      const cell = event.target.closest('.cell');
      if (!cell) return;
      const index = Number(cell.dataset.i);
      if (state.revealed[index]) chord(index);
    });

    els.board.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse') return;
      if (state.status !== 'playing') return;
      const cell = event.target.closest('.cell');
      if (!cell) return;
      const index = Number(cell.dataset.i);
      if (state.revealed[index]) return;

      pressIndex = index;
      pressX = event.clientX;
      pressY = event.clientY;
      longPressed = false;
      cell.classList.add('pressing');

      clearTimeout(pressTimer);
      pressTimer = window.setTimeout(() => {
        pressTimer = 0;
        longPressed = true;
        cell.classList.remove('pressing');
        toggleFlag(index);
        state.suppressClick = true;
        window.setTimeout(() => {
          state.suppressClick = false;
        }, 420);
        if (navigator.vibrate) {
          try {
            navigator.vibrate(12);
          } catch (err) {
            /* ignore */
          }
        }
        pressIndex = -1;
      }, 360);
    });

    els.board.addEventListener('pointermove', (event) => {
      if (!pressTimer) return;
      if (Math.hypot(event.clientX - pressX, event.clientY - pressY) > 12) {
        clearPress();
      }
    });

    const endPress = () => {
      clearPress();
    };
    els.board.addEventListener('pointerup', endPress);
    els.board.addEventListener('pointercancel', endPress);
    els.board.addEventListener('pointerleave', endPress);

    window.addEventListener('resize', () => {
      window.requestAnimationFrame(() => {
        fitBoard();
        resizeFx();
      });
    });

    window.addEventListener('orientationchange', () => {
      window.setTimeout(() => {
        fitBoard();
        resizeFx();
      }, 180);
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        if (els.helpModal.classList.contains('is-on')) {
          closeHelp();
        } else if (els.resultPanel.classList.contains('is-on')) {
          hideResult();
        }
        return;
      }
      if (els.helpModal.classList.contains('is-on')) return;
      if (event.target instanceof HTMLElement) {
        const tag = event.target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      }
      if (event.key === 'r' || event.key === 'R') {
        event.preventDefault();
        restartRound();
      } else if (event.key >= '1' && event.key <= '4') {
        setLevel(LEVELS[Number(event.key) - 1].id);
      }
    });

    els.helpBtn.addEventListener('click', openHelp);
    els.helpModal.querySelectorAll('[data-close]').forEach((el) => {
      el.addEventListener('click', closeHelp);
    });
  }

  function openHelp() {
    els.helpModal.classList.add('is-on');
    els.helpModal.setAttribute('aria-hidden', 'false');
  }

  function closeHelp() {
    els.helpModal.classList.remove('is-on');
    els.helpModal.setAttribute('aria-hidden', 'true');
  }

  /* ---------------- init ---------------- */

  function init() {
    const savedLevel = readStorage(STORAGE_LEVEL);
    const level = LEVELS.find((item) => item.id === savedLevel) || LEVELS[0];
    bindEvents();
    setLevel(level.id);
    window.requestAnimationFrame(resizeFx);
  }

  init();
})();
