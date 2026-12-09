// 硅鱼时钟：任务状态与鱼缸交互
// 同步约定：水位、鱼身姿态、气泡、步骤指示和提醒闪烁全部由同一份计时状态
// （S.timerSec / S.timerTotal / S.paused / S.overtime）经 syncTank() 统一驱动，
// 任何环节切换都先落状态再重绘，杜绝上一环节的残影与错位水位。
const Q = (selector) => document.querySelector(selector);
const ALL_SCREENS = ['boot','input','split','duration','allocate','timer','overtime','complete'];
const DOCKABLE_PHASES = new Set(['timer', 'overtime']);
let idleReminderTimer = null;
let petFish = null;
let celebrateFish = null;
let swimFrame = null;
let resizeFrame = null;
let tickerStarted = false;
let flashActive = false;
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

const swimState = {
  x: 28,
  y: 70,
  vx: 24,
  vy: 8,
  nextTurnAt: 0,
  lastTime: 0,
};

const S = {
  phase: '',
  taskName: '',
  splitSource: '',
  steps: [],
  totalMin: 0,
  curStep: 0,
  allocIdx: 0,
  timerSec: 0,
  timerTotal: 0,
  paused: false,
  iv: null,
  overtime: false,
  bootDone: false,
};

function setDockAllowed(allowed) {
  window.siliconFish?.setDockAllowed(Boolean(allowed));
}

function showScr(name) {
  ALL_SCREENS.forEach((screenName) => {
    const screen = Q(`#screen-${screenName}`);
    if (screen) screen.style.display = 'none';
  });
  const target = Q(`#screen-${name}`);
  if (!target) return;
  target.style.display = 'flex';
  S.phase = name;
  setDockAllowed(DOCKABLE_PHASES.has(name));
  document.body.classList.toggle('timer-active', name === 'timer' || name === 'overtime');
  if (Q('#panelBack')) Q('#panelBack').style.display = name === 'boot' ? 'none' : 'block';
}

function fmt(seconds) {
  const absolute = Math.abs(seconds);
  const minutes = Math.floor(absolute / 60);
  const secs = absolute % 60;
  return `${seconds < 0 ? '-' : ''}${String(minutes).padStart(2,'0')}:${String(secs).padStart(2,'0')}`;
}

function sa(){ try { sound.btnA(); } catch (_) {} }
function sb(){ try { sound.btnB(); } catch (_) {} }
function sc(){ try { sound.btnC(); } catch (_) {} }

// ── 鱼缸统一同步层 ──────────────────────────────────────────────
// 当前环节真实剩余比例。所有视觉元素只允许从这一个函数取值。
function currentRatio() {
  if (S.timerTotal <= 0) return 1;
  return Math.max(0, Math.min(1, S.timerSec / S.timerTotal));
}

// 结构变化（换环节、加时、重置）需要水位瞬时归位，跳过 CSS 过渡；
// 普通每秒倒计时仍保留 1 秒线性步进动画。
function snapWaterTo(ratioPct) {
  const fill = Q('#waterFill');
  if (!fill) return;
  fill.classList.add('snap');
  fill.style.height = `${ratioPct}%`;
  // 双 rAF 后再恢复过渡，确保本次高度赋值不被补间。
  requestAnimationFrame(() => requestAnimationFrame(() => fill.classList.remove('snap')));
}

// 依据同一时刻的计时状态，一次性刷新水位、进度条、鱼身心情/冻结、闪烁与步骤指示。
function syncTank() {
  const ratio = currentRatio();
  const fill = Q('#waterFill');
  if (fill) {
    if (S.phase === 'complete') fill.style.height = '100%';
    else fill.style.height = `${ratio * 100}%`;
  }
  const tmFill = Q('#tmFill');
  if (tmFill) tmFill.style.width = `${ratio * 100}%`;

  const time = Q('#tmTime');
  const bar = Q('.tm-bar');
  if (time && bar) {
    time.textContent = fmt(S.timerSec);
    time.classList.remove('w', 'd');
    bar.classList.remove('w', 'd');
    if (S.timerSec <= 0 || ratio <= 0.1) {
      time.classList.add('d');
      bar.classList.add('d');
    } else if (ratio <= 0.33) {
      time.classList.add('w');
      bar.classList.add('w');
    }
  }

  const step = S.steps[S.curStep];
  if (step) {
    const tmNum = Q('#tmNum');
    const tmName = Q('#tmName');
    if (tmNum) tmNum.textContent = String.fromCharCode(0x2460 + Math.min(S.curStep, 19));
    if (tmName) tmName.textContent = step.name;
  }

  const status = Q('#tmStatus');
  if (status) {
    if (S.paused) status.textContent = '已暂停，点击时间继续';
    else if (S.timerSec <= 0) status.textContent = '已超时';
    else if (S.timerSec <= 60) status.textContent = `还剩 ${S.timerSec} 秒`;
    else status.textContent = '水位代表当前环节剩余时间';
  }

  const worried = S.paused || (!S.overtime && ratio <= 0.1);
  Q('#tankScene')?.classList.toggle('is-worried', worried);
  document.body.classList.toggle('is-paused', S.paused);

  applyFishMotion();
  syncFlash();
  updatePetBubble();
}

// 鱼身心情与运动状态：暂停=worried 且整体冻结；超时=angry；完成=celebrate；其余随剩余比例游动。
function fishMoodForState() {
  if (S.phase === 'complete') return 'celebrate';
  if (S.overtime) return 'angry';
  if (S.paused) return 'worried';
  return 'swim';
}

function applyFishMotion() {
  if (!petFish) return;
  const mood = fishMoodForState();
  petFish.setMood(mood);
  const dockCollapsed = document.body.classList.contains('dock-collapsed');
  // 暂停或贴边收起时鱼身与气泡完全静止，恢复时重置时间基准继续游。
  const shouldMove = !S.paused && !dockCollapsed && !reducedMotion();
  if (shouldMove) {
    petFish.start();
    startTankSwim();
  } else {
    petFish.stop();
    stopTankSwim();
  }
}

// 提醒闪烁只由 overtime 状态驱动，主进程侧同样幂等，杜绝重复定时器。
function syncFlash() {
  const want = Boolean(S.overtime);
  if (want === flashActive) return;
  flashActive = want;
  try {
    if (want) window.siliconFish?.startFlash();
    else window.siliconFish?.stopFlash();
  } catch (_) {}
}

// 收起鱼缸等场景需要无视状态机直接关闭闪烁（如超时后返回缸内）。
function forceFlashOff() {
  flashActive = false;
  try { window.siliconFish?.stopFlash(); } catch (_) {}
}

// ── 视图切换 ────────────────────────────────────────────────────
function openTask() {
  document.body.classList.remove('pet-mode', 'timer-mode', 'idle-mode');
  document.body.classList.add('editor-mode');
  window.siliconFish?.setWindowMode('editor');
  Q('#petView').style.display = 'none';
  Q('#taskView').style.display = 'block';
  setDockAllowed(DOCKABLE_PHASES.has(S.phase));
  if (!S.bootDone) {
    bootSeq();
    return;
  }
  if (S.phase === 'timer' || S.phase === 'overtime' || S.phase === 'complete') {
    showScr(S.phase);
    if (S.phase === 'timer' || S.phase === 'overtime') {
      // 重新打开任务舱时按当前真实状态全量重绘，清掉收起期间的旧画面。
      if (S.phase === 'overtime') {
        const otName = Q('#otName');
        if (otName && S.steps[S.curStep]) otName.textContent = S.steps[S.curStep].name;
      }
      syncTank();
    }
  } else {
    goInput();
  }
}

function closeTask() {
  document.body.classList.remove('editor-mode', 'timer-mode', 'idle-mode');
  document.body.classList.add('pet-mode');
  window.siliconFish?.setWindowMode('compact');
  Q('#taskView').style.display = 'none';
  Q('#petView').style.display = 'flex';
  // 鱼缸视图下不保留提醒闪烁；回到缸内由真实状态决定鱼的动作。
  forceFlashOff();
  setDockAllowed(true);
  // 若正在环节翻页时收起任务舱，取消翻页，避免其回调在鱼缸视图里偷换环节。
  petFish?.cancelFlip();
  updatePetBubble();
  applyFishMotion();
}

function updatePetBubble() {
  const bubble = Q('#petBubble');
  if (!bubble) return;
  const step = S.steps[S.curStep];
  if (step && S.timerTotal > 0) {
    bubble.textContent = `${step.name} · ${fmt(S.timerSec)}`;
  } else if (S.taskName) {
    bubble.textContent = S.taskName;
  } else {
    bubble.textContent = '点我开始任务';
  }
}

// ── 缩放与贴边 ──────────────────────────────────────────────────
function updateWindowScale() {
  const scale = Math.min(window.innerWidth / 440, window.innerHeight / 570);
  document.documentElement.style.setProperty('--ui-scale', String(scale));
  scheduleCanvasResize();
}

function scheduleCanvasResize() {
  if (resizeFrame) cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = null;
    // 合并连续 resize 事件：画布后备像素按新尺寸等比重建并重绘，轮次内不产生新对象。
    try { petFish?.resizeToCss(); } catch (_) {}
    try { celebrateFish?.resizeToCss(); } catch (_) {}
  });
}

function applyDockState(state) {
  document.body.classList.toggle('dock-collapsed', Boolean(state?.collapsed));
  document.body.classList.toggle('dock-left', state?.side === 'left');
  document.body.classList.toggle('dock-right', state?.side === 'right');
  if (state?.collapsed) {
    // 收起：冻结鱼与巡游，停止一切活动绘制。
    petFish?.stop();
    stopTankSwim();
  } else {
    // 展开：按真实剩余比例立即重绘，再决定是否恢复运动。
    try { petFish?.resizeToCss(); } catch (_) {}
    if (S.timerTotal > 0) snapWaterTo(currentRatio() * 100);
    applyFishMotion();
    syncTank();
  }
}

function setupWindowResizeHandles() {
  document.querySelectorAll('[data-resize]').forEach((handle) => {
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      handle.setPointerCapture(event.pointerId);
      window.siliconFish?.beginWindowResize(
        handle.dataset.resize,
        event.screenX,
        event.screenY
      );

      const move = (moveEvent) => {
        window.siliconFish?.updateWindowResize(moveEvent.screenX, moveEvent.screenY);
      };
      const stop = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', stop);
        handle.removeEventListener('pointercancel', stop);
        if (handle.hasPointerCapture(event.pointerId)) {
          handle.releasePointerCapture(event.pointerId);
        }
        window.siliconFish?.endWindowResize();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', stop);
      handle.addEventListener('pointercancel', stop);
    });
  });
}

// ── 缸内巡游（唯一一条巡游 rAF，可暂停可恢复） ─────────────────
function startTankSwim() {
  if (swimFrame || reducedMotion()) return;
  swimState.lastTime = performance.now();
  swimState.nextTurnAt = swimState.lastTime + 1800;

  const swim = (now) => {
    const lane = Q('#fishSwimLane');
    const scene = Q('#tankScene');
    if (!lane || !scene) {
      swimFrame = null;
      return;
    }

    const dt = Math.min(40, now - swimState.lastTime) / 1000;
    swimState.lastTime = now;
    const maxX = Math.max(28, scene.clientWidth - lane.clientWidth - 20);
    const maxY = Math.max(34, scene.clientHeight - lane.clientHeight - 24);
    swimState.x += swimState.vx * dt;
    swimState.y += swimState.vy * dt;

    if (swimState.x >= maxX) {
      swimState.x = maxX;
      swimState.vx = -Math.abs(swimState.vx);
    } else if (swimState.x <= 28) {
      swimState.x = 28;
      swimState.vx = Math.abs(swimState.vx);
    }
    if (swimState.y >= maxY) {
      swimState.y = maxY;
      swimState.vy = -Math.abs(swimState.vy);
    } else if (swimState.y <= 34) {
      swimState.y = 34;
      swimState.vy = Math.abs(swimState.vy);
    }

    if (now >= swimState.nextTurnAt) {
      const horizontalSign = Math.random() < 0.28 ? -Math.sign(swimState.vx || 1) : Math.sign(swimState.vx || 1);
      swimState.vx = horizontalSign * (18 + Math.random() * 18);
      swimState.vy = (Math.random() * 2 - 1) * 13;
      swimState.nextTurnAt = now + 1600 + Math.random() * 2600;
    }

    lane.style.left = `${Math.round(swimState.x)}px`;
    lane.style.top = `${Math.round(swimState.y)}px`;
    // 原始像素鱼素材默认鱼头朝左，所以向右游时需要水平翻转。
    if (petFish) petFish.facingRight = swimState.vx < 0;
    swimFrame = requestAnimationFrame(swim);
  };

  swimFrame = requestAnimationFrame(swim);
}

function stopTankSwim() {
  if (swimFrame) {
    cancelAnimationFrame(swimFrame);
    swimFrame = null;
  }
}

// ── 空闲提醒 ────────────────────────────────────────────────────
function showIdleReminder() {
  const currentStep = S.steps[S.curStep];
  if (idleReminderTimer) clearTimeout(idleReminderTimer);
  window.siliconFish?.expandDock();
  document.body.classList.add('idle-mode');
  Q('#idleTask').textContent = S.taskName ? `当前任务：${S.taskName}` : '当前还没有任务';
  Q('#idleStep').textContent = currentStep ? `正在进行：${currentStep.name}` : '回来后，开始一个新的任务吧';
  Q('#idleReminder').style.display = 'flex';
  document.body.classList.add('idle-alert');
  Q('#tankScene').classList.add('is-alert');
  try { petFish?.setMood('angry'); petFish?.start(); sound.idleReminder(); } catch (_) {}
  idleReminderTimer = setTimeout(() => hideIdleReminder(false), 10000);
}

function hideIdleReminder(playClick = true) {
  if (idleReminderTimer) clearTimeout(idleReminderTimer);
  idleReminderTimer = null;
  Q('#idleReminder').style.display = 'none';
  document.body.classList.remove('idle-alert');
  document.body.classList.remove('idle-mode');
  Q('#tankScene').classList.remove('is-alert');
  try {
    sound.stopIdleReminder();
    if (playClick) sound.click();
  } catch (_) {}
  // 回到由真实计时状态决定的姿态，而不是各自猜测。
  applyFishMotion();
}

// ── 开机与表单流程 ──────────────────────────────────────────────
function bootSeq() {
  S.bootDone = true;
  showScr('boot');
  try { sound.bootCrack(); } catch (_) {}
  setTimeout(() => { try { sound.splash(); } catch (_) {} }, 450);
  let finished = false;
  const skip = () => {
    if (finished) return;
    finished = true;
    document.removeEventListener('click', skip);
    document.removeEventListener('keydown', skip);
    goInput();
  };
  document.addEventListener('click', skip);
  document.addEventListener('keydown', skip);
  setTimeout(skip, 2600);
}

function goInput() {
  showScr('input');
  const input = Q('#taskInput');
  input.value = S.taskName || '';
  Q('#charCount').textContent = input.value.length;
  input.oninput = () => { Q('#charCount').textContent = input.value.length; };
  input.onkeydown = (event) => { if (event.key === 'Enter') confirmInput(); };
  Q('#btnInputOk').onclick = confirmInput;
  input.focus();
}

function confirmInput() {
  const input = Q('#taskInput');
  const value = input.value.trim();
  if (!value) {
    input.classList.add('input-error');
    setTimeout(() => input.classList.remove('input-error'), 450);
    return;
  }
  S.taskName = value;
  updatePetBubble();
  sb();
  goSplit();
}

function goSplit() {
  showScr('split');
  if (!S.steps.length || S.splitSource !== S.taskName) {
    const result = splitTask(S.taskName);
    S.steps = result.steps.map((name) => ({ name, plannedMin: 0, actualSec: 0 }));
    S.splitSource = S.taskName;
  }
  renderSplit();
  Q('#btnSplitEdit').onclick = () => { sa(); goInput(); };
  Q('#btnSplitOk').onclick = confirmSplit;
  Q('#btnSplitAdd').onclick = insertStep;
}

function renderSplit() {
  const list = Q('#splitList');
  list.innerHTML = S.steps.map((step, index) => `
    <div class="split-it">
      <span class="sn">${index + 1}</span>
      <input class="se" value="${esc(step.name)}" data-i="${index}" maxlength="20">
      <span class="sd" data-i="${index}" role="button" aria-label="删除环节">×</span>
    </div>
  `).join('');
  list.querySelectorAll('.se').forEach((input) => {
    input.oninput = (event) => { S.steps[Number(event.target.dataset.i)].name = event.target.value; };
    input.onkeydown = (event) => { if (event.key === 'Enter') confirmSplit(); };
  });
  list.querySelectorAll('.sd').forEach((button) => {
    button.onclick = (event) => {
      event.stopPropagation();
      if (S.steps.length <= 1) return;
      S.steps.splice(Number(button.dataset.i), 1);
      renderSplit();
      sa();
    };
  });
}

function esc(value) {
  const element = document.createElement('div');
  element.textContent = value;
  return element.innerHTML;
}

function confirmSplit() {
  document.querySelectorAll('.se').forEach((input) => {
    S.steps[Number(input.dataset.i)].name = input.value.trim() || '未命名环节';
  });
  sb();
  goDuration();
}

function insertStep() {
  S.steps.push({ name: '新环节', plannedMin: 0, actualSec: 0 });
  renderSplit();
  sc();
}

function goDuration() {
  showScr('duration');
  document.querySelectorAll('.dur-btn').forEach((button) => {
    button.classList.toggle('sel', Number(button.dataset.min) === S.totalMin);
    button.onclick = () => {
      document.querySelectorAll('.dur-btn').forEach((item) => item.classList.remove('sel'));
      button.classList.add('sel');
      S.totalMin = Number(button.dataset.min);
      sb();
      setTimeout(startAlloc, 220);
    };
  });
  Q('#btnCustomOk').onclick = () => {
    S.totalMin = Math.min(600, Math.max(1, Number(Q('#customMin').value) || 60));
    sb();
    startAlloc();
  };
}

function startAlloc() {
  showScr('allocate');
  S.allocIdx = 0;
  const minutes = smartAllocate(S.steps.map((step) => step.name), S.totalMin || 60);
  S.steps.forEach((step, index) => { step.plannedMin = minutes[index]; });
  renderAlloc();
  Q('#btnAllocM').onclick = () => {
    const step = S.steps[S.allocIdx];
    if (step.plannedMin > 1) {
      step.plannedMin = Math.max(1, step.plannedMin - 5);
      sa();
      renderAlloc();
    }
  };
  Q('#btnAllocP').onclick = () => {
    S.steps[S.allocIdx].plannedMin += 5;
    sc();
    renderAlloc();
  };
  Q('#btnAllocOk').onclick = () => {
    sb();
    S.allocIdx += 1;
    renderAlloc();
  };
}

function renderAlloc() {
  const step = S.steps[S.allocIdx];
  if (!step) {
    startTimer();
    return;
  }
  Q('#allocName').textContent = `环节 ${S.allocIdx + 1}：${step.name}`;
  Q('#allocMin').textContent = step.plannedMin;
  const used = S.steps.slice(0, S.allocIdx + 1).reduce((total, item) => total + item.plannedMin, 0);
  Q('#allocLeft').textContent = Math.max(0, S.totalMin - used);
}

// ── 计时核心 ────────────────────────────────────────────────────
// 全局只建一条 1 秒间隔，靠状态门控，反复暂停/继续、快速切步骤都不会新增定时器。
function ensureTicker() {
  if (tickerStarted) return;
  tickerStarted = true;
  S.iv = setInterval(() => {
    // 没有进行中的环节（重置后、编辑表单中）时完全空转，不触碰任何绘制对象。
    if (S.phase !== 'timer' || S.paused || S.overtime || S.timerTotal <= 0) return;
    S.timerSec -= 1;
    const step = S.steps[S.curStep];
    if (step) step.actualSec = S.timerTotal - S.timerSec;
    syncTank();
    if (S.timerSec <= 60 && S.timerSec > 0) {
      try { sound.tick(); } catch (_) {}
    }
    if (S.timerSec <= 0) handleOT();
  }, 1000);
}

function startTimer() {
  document.body.classList.remove('editor-mode', 'pet-mode', 'idle-mode');
  document.body.classList.add('timer-mode');
  window.siliconFish?.setWindowMode('compact');
  S.curStep = 0;
  try {
    if (!celebrateFish) celebrateFish = new PixelFish('fishCelebrate');
  } catch (_) {}
  Q('#collapseBtn').onclick = closeTask;
  ensureTicker();
  startStep();
}

// 进入某个环节：先一次性落定全部计时状态，再统一同步所有视觉元素。
function startStep() {
  const step = S.steps[S.curStep];
  if (!step) {
    allDone();
    return;
  }
  petFish?.cancelFlip();
  S.overtime = false;
  S.timerSec = Math.max(1, step.plannedMin) * 60;
  S.timerTotal = S.timerSec;
  S.paused = false;
  showScr('timer');
  Q('#btnTmPause').textContent = '暂停';
  Q('#btnTmPrev').style.visibility = S.curStep > 0 ? 'visible' : 'hidden';
  try { sound.stepStart(); } catch (_) {}
  ensureTicker();
  snapWaterTo(100);
  syncTank();
  renderDots();
  try { petFish?.start(); } catch (_) {}
}

function goToStep(index) {
  if (index === S.curStep || index < 0 || index >= S.steps.length) return;
  petFish?.cancelFlip();
  const step = S.steps[S.curStep];
  if (step) step.actualSec = S.timerTotal - Math.max(0, S.timerSec);
  S.curStep = index;
  startStep();
}

function togglePause() {
  if (S.overtime) return;
  S.paused = !S.paused;
  Q('#btnTmPause').textContent = S.paused ? '继续' : '暂停';
  try { sound.click(); } catch (_) {}
  // 同一入口同时冻结/恢复水位读数、鱼身、气泡与巡游。
  syncTank();
}

function markDone() {
  sc();
  const step = S.steps[S.curStep];
  if (step) step.actualSec = S.timerTotal - Math.max(0, S.timerSec);
  S.overtime = false;
  syncFlash();
  // 翻页期间停止常态绘制，翻页结束（或被取消）后在新环节统一重绘。
  petFish?.stop();
  petFish?.pageFlip(() => {
    S.curStep += 1;
    startStep();
  });
}

function prevStep() {
  if (S.curStep <= 0) return;
  sa();
  goToStep(S.curStep - 1);
}

function renderDots() {
  const container = Q('#stepDots');
  if (!container) return;
  container.innerHTML = S.steps.map((step, index) => {
    let className = 'wait';
    if (index < S.curStep) className = 'done';
    else if (index === S.curStep) className = 'active';
    return `<button class="step-dot ${className}" data-i="${index}" data-label="${index + 1}" title="${esc(step.name)}，${step.plannedMin}分钟"></button>`;
  }).join('');
  container.querySelectorAll('.step-dot').forEach((dot) => {
    dot.onclick = () => goToStep(Number(dot.dataset.i));
  });
}

function handleOT() {
  if (S.overtime) return;
  S.overtime = true;
  S.paused = false;
  showScr('overtime');
  try { sound.alarm(); } catch (_) {}
  const otName = Q('#otName');
  if (otName && S.steps[S.curStep]) otName.textContent = S.steps[S.curStep].name;
  // 闪烁、鱼姿态、水位（比例为 0）由 syncTank 一次性对齐。
  syncTank();
  Q('#btnOtDone').onclick = () => {
    sb();
    markDone();
  };
  document.querySelectorAll('#screen-overtime .pxl-btn[data-add]').forEach((button) => {
    button.onclick = () => addOvertime(Number(button.dataset.add));
  });
  Q('#btnOtCustom').onclick = () => addOvertime(Math.min(120, Math.max(1, Number(Q('#otCustom').value) || 5)));
}

function addOvertime(minutes) {
  // 加时后总预算与剩余秒数同时更新，比例立刻反映新预算；
  // 水位瞬时归位、鱼身恢复游动、闪烁同步关闭，三者不再各走各的。
  S.timerSec = minutes * 60;
  S.timerTotal += minutes * 60;
  S.steps[S.curStep].plannedMin += minutes;
  S.overtime = false;
  S.paused = false;
  Q('#otCustom').value = '';
  sc();
  showScr('timer');
  Q('#btnTmPause').textContent = '暂停';
  const ratio = currentRatio();
  snapWaterTo(ratio * 100);
  syncTank();
}

function allDone() {
  showScr('complete');
  S.overtime = false;
  S.paused = false;
  try { sound.victory(); } catch (_) {}
  syncFlash();
  snapWaterTo(100);
  try {
    // complete 屏从隐藏变为可见后画布才有真实 CSS 尺寸，先等一帧再按比例重建像素。
    requestAnimationFrame(() => { try { celebrateFish?.resizeToCss(); } catch (_) {} });
    celebrateFish?.setMood('celebrate');
    celebrateFish?.start();
    petFish?.setMood('celebrate');
    petFish?.start();
  } catch (_) {}
  const planned = S.steps.reduce((total, step) => total + step.plannedMin, 0);
  const actual = Math.round(S.steps.reduce((total, step) => total + step.actualSec, 0) / 60);
  Q('#cpStats').innerHTML = S.steps.map((step, index) => {
    const actualMinutes = Math.round(step.actualSec / 60);
    const over = actualMinutes > step.plannedMin;
    return `<div class="sr ${over ? 'over' : 'ok'}"><span class="si">${over ? '×' : '✓'}</span><span class="sn">${index + 1}. ${esc(step.name)}</span><span class="st">${step.plannedMin}/${actualMinutes}分</span></div>`;
  }).join('');
  Q('#cpSum').textContent = `总用时 ${actual} / 计划 ${planned} 分`;
  Q('#btnCpOk').onclick = () => {
    try { sound.click(); } catch (_) {}
    resetAll();
    closeTask();
  };
}

function resetAll() {
  petFish?.cancelFlip();
  forceFlashOff();
  Object.assign(S, {
    phase: '',
    taskName: '',
    splitSource: '',
    steps: [],
    totalMin: 0,
    curStep: 0,
    allocIdx: 0,
    timerSec: 0,
    timerTotal: 0,
    paused: false,
    overtime: false,
  });
  try { celebrateFish?.stop(); } catch (_) {}
  snapWaterTo(100);
  Q('#tankScene')?.classList.remove('is-worried', 'is-alert');
  document.body.classList.remove('is-paused', 'idle-alert');
  applyFishMotion();
  updatePetBubble();
}

function goBack() {
  sa();
  if (S.phase === 'input') closeTask();
  else if (S.phase === 'split') goInput();
  else if (S.phase === 'duration') goSplit();
  else if (S.phase === 'allocate') {
    if (S.allocIdx > 0) {
      S.allocIdx -= 1;
      renderAlloc();
    } else {
      goDuration();
    }
  } else if (S.phase === 'timer' || S.phase === 'overtime' || S.phase === 'complete') {
    closeTask();
  }
}

document.addEventListener('keydown', (event) => {
  if (Q('#idleReminder').style.display !== 'none') {
    if (event.key === 'Escape' || event.key === 'Enter') hideIdleReminder();
    return;
  }
  if (event.key === 'Escape') {
    if (Q('#taskView').style.display !== 'none') closeTask();
    else window.siliconFish?.hideWindow();
    return;
  }
  if (Q('#taskView').style.display === 'none') return;
  if (event.key === 'Enter') {
    if (S.phase === 'input') confirmInput();
    else if (S.phase === 'split') confirmSplit();
  }
  if (event.key === ' ' && S.phase === 'timer') {
    event.preventDefault();
    togglePause();
  }
});

function init() {
  document.body.classList.add('pet-mode');
  updateWindowScale();
  setupWindowResizeHandles();
  window.addEventListener('resize', updateWindowScale);
  Q('#petView').style.display = 'flex';
  Q('#taskView').style.display = 'none';
  Q('#petBtn').onclick = openTask;
  Q('#petBubble').onclick = openTask;
  Q('#btnIdleBack').onclick = hideIdleReminder;
  Q('#panelBack').onclick = goBack;
  Q('#dockHandle').onclick = () => window.siliconFish?.expandDock();
  document.body.addEventListener('mouseenter', () => window.siliconFish?.dockHover(true));
  document.body.addEventListener('mouseleave', () => window.siliconFish?.dockHover(false));
  window.siliconFish?.onIdleReminder(showIdleReminder);
  window.siliconFish?.onDockState(applyDockState);
  setDockAllowed(true);
  try {
    petFish = new PixelFish('petFishCanvas');
    petFish.setMood('swim');
    if (!reducedMotion()) petFish.start();
  } catch (_) {}
  if (!reducedMotion()) startTankSwim();
}

document.addEventListener('DOMContentLoaded', init);
