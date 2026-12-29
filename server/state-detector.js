import './types.js';
import { PtyLogger } from './pty-logger.js';
import { TranscriptWatcher } from './transcript-watcher.js';
import {
  stripAnsi,
  extractOSC,
  extractCodexStates,
  STATUS_BUFFER_LIMIT,
  TITLE_BUSY_PREFIXES,
  TITLE_IDLE_PREFIX,
} from './utils.js';

// Spinner chars used by Claude Code (excluding · because Codex status bars contain · separators)
const SPINNER_PATTERN = /[✢✳✶✻✽●]/;
const SPINNER_COOLDOWN_MS = 2000;

// Map granular states to backward-compatible status values
const STATE_TO_STATUS = {
  thinking: 'working',
  tool_running: 'working',
  responding: 'working',
  compacting: 'working',
  api_retry: 'working',
  working: 'working',
  error: 'waiting',       // errors need attention — map to waiting
  waiting: 'waiting',
  idle: 'active',
  active: 'active',
  completed: 'completed',
  exited: 'exited',
};

export class StateDetector {
  constructor(options = {}) {
    /** @type {(sessionId: string, newStatus: string, granularState: string, detail?: any) => void} */
    this.onStatusChange = options.onStatusChange || (() => {});
    /** @type {(sessionId: string, codexSessionId: string, title?: string|null) => void} */
    this.onCodexSessionLinked = options.onCodexSessionLinked || (() => {});
    this.ptyLogger = new PtyLogger();
    this.transcriptWatcher = new TranscriptWatcher({
      onStateChange: (sessionId, state, detail) => this._onTranscriptState(sessionId, state, detail),
      onCodexSessionLinked: (sessionId, codexId, title) => this.onCodexSessionLinked(sessionId, codexId, title),
    });
    this.sessions = new Map();
    this.statusBuffers = {};
  }

  /**
   * @param {string} sessionId
   * @returns {DetectionState}
   */
  _getSession(sessionId) {
    if (!this.sessions.has(sessionId)) {
      this.sessions.set(sessionId, {
        ptyState: null,
        ptyDetail: null,
        transcriptState: null,
        transcriptDetail: null,
        sessionMeta: null,
        resolvedStatus: 'active',
        granularState: 'idle',
        lastSpinnerTime: 0,
        cooldownTimer: null,
        _lastEmittedDetail: null,
        hasWorked: false,
      });
    }
    return this.sessions.get(sessionId);
  }

  watchTranscript(sessionId, cwd, claudeSessionId) {
    this.transcriptWatcher.watch(sessionId, cwd, claudeSessionId);
  }

  watchCodexTranscript(sessionId, cwd, codexSessionId = null) {
    this.transcriptWatcher.watchCodex(sessionId, cwd, codexSessionId);
  }

  /**
   * Main entry point: called on each raw PTY data chunk.
   * @param {string} sessionId
   * @param {string} rawData
   */
  ingest(sessionId, rawData) {
    this.ptyLogger.log(sessionId, rawData);

    const hasClearScreen = /\x1b\[2J|\x1bc|\x1b\[3J/.test(rawData);

    if (!this.statusBuffers[sessionId]) this.statusBuffers[sessionId] = '';
    if (hasClearScreen) {
      this.statusBuffers[sessionId] = rawData;
      const state = this._getSession(sessionId);
      state._cleanCache = null;
      state.lastClearTime = Date.now();
      state.transcriptState = null;
      state.transcriptDetail = null;
      this._setPtyState(sessionId, 'active');
      return;
    }
    this.statusBuffers[sessionId] += rawData;
    if (this.statusBuffers[sessionId].length > STATUS_BUFFER_LIMIT) {
      this.statusBuffers[sessionId] = this.statusBuffers[sessionId].slice(-STATUS_BUFFER_LIMIT);
    }
    const state = this._getSession(sessionId);
    state._cleanCache = null;

    this._detectFromPty(sessionId, rawData);
  }

  _detectFromPty(sessionId, rawData) {
    const state = this._getSession(sessionId);
    const buf = this.statusBuffers[sessionId];

    // 0. Authoritative Codex OSC 7501 state sequences
    const codexStates = extractCodexStates(rawData);
    if (codexStates.length > 0) {
      const last = codexStates[codexStates.length - 1];
      if (last.state === 'working') {
        state.hasWorked = true;
        state.lastClearTime = 0;
        clearTimeout(state.cooldownTimer);
        this._setPtyState(sessionId, 'working');
        return;
      }
      if (last.state === 'blocked') {
        const reason = last.kind === 'permission' ? 'permission_prompt' : 'requires_action';
        this._setPtyState(sessionId, 'waiting', { waitingReason: reason, blockedId: last.id || null });
        return;
      }
      if (last.state === 'done') {
        this._setPtyState(sessionId, 'waiting', { waitingReason: 'completed' });
        return;
      }
      if (last.state === 'idle') {
        if (state.hasWorked) {
          this._setPtyState(sessionId, 'waiting', { waitingReason: 'input_prompt' });
        } else {
          this._setPtyState(sessionId, 'active');
        }
        return;
      }
      if (last.state === 'clear') {
        this._setPtyState(sessionId, 'active');
        return;
      }
    }

    // 1. Spinner detection (Claude Code)
    const visibleData = rawData.replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, '');
    if (SPINNER_PATTERN.test(visibleData)) {
      state.hasWorked = true;
      state.lastSpinnerTime = Date.now();
      state.lastClearTime = 0;
      this._setPtyState(sessionId, 'working');

      clearTimeout(state.cooldownTimer);
      state.cooldownTimer = setTimeout(() => {
        if (state.ptyState === 'working' && Date.now() - state.lastSpinnerTime >= SPINNER_COOLDOWN_MS) {
          this._setPtyState(sessionId, 'active');
        }
      }, SPINNER_COOLDOWN_MS);
      return;
    }

    // 1b. Codex TUI working banner ("esc to interrupt")
    const chunkClean = stripAnsi(visibleData);
    if (/esc\s+to\s+interrupt/i.test(chunkClean)) {
      state.hasWorked = true;
      state.lastSpinnerTime = Date.now();
      state.lastClearTime = 0;
      this._setPtyState(sessionId, 'working');
      clearTimeout(state.cooldownTimer);
      state.cooldownTimer = setTimeout(() => {
        if (state.ptyState === 'working' && Date.now() - state.lastSpinnerTime >= 4000) {
          this._setPtyState(sessionId, 'active');
        }
      }, 4000);
      return;
    }

    // 2. OSC 0 title extraction
    const oscTitles = extractOSC(buf);
    if (oscTitles.length > 0) {
      const lastTitle = oscTitles[oscTitles.length - 1];

      if (TITLE_BUSY_PREFIXES.some(p => lastTitle.startsWith(p))) {
        state.hasWorked = true;
        this._setPtyState(sessionId, 'working');
        return;
      }
      if (lastTitle.startsWith(TITLE_IDLE_PREFIX)) {
        if (!state.transcriptState || state.transcriptState === 'waiting' || state.transcriptState === 'idle') {
          this._setPtyState(sessionId, 'active');
        }
        return;
      }
      if (/thinking|working/i.test(lastTitle) && !lastTitle.includes('|')) {
        state.hasWorked = true;
        this._setPtyState(sessionId, 'working');
        return;
      }
    }

    // 3. Prompt detection on cleaned buffer
    const clean = stripAnsi(buf);
    state._cleanCache = clean;
    const tail = clean.slice(-400);

    const suppressPrompt = state.lastClearTime && Date.now() - state.lastClearTime < 30000;

    // 3a. Y/n confirmation prompts → CRITICAL priority
    if (/\(Y\/n\)\s*$/i.test(tail) || /\(y\/N\)\s*$/i.test(tail)) {
      if (suppressPrompt) {
        if (state.ptyState !== 'active') this._setPtyState(sessionId, 'active');
        return;
      }
      this._setPtyState(sessionId, 'waiting', { waitingReason: 'yn_prompt' });
      return;
    }

    // 3b. Permission/approval prompts → CRITICAL priority (Claude + Codex)
    if (/Do you want to proceed|Allow .* to |Approve.*Deny|Would you like to|Trust this folder\?|Approve command\?/i.test(tail.slice(-320))) {
      if (suppressPrompt) {
        if (state.ptyState !== 'active') this._setPtyState(sessionId, 'active');
        return;
      }
      this._setPtyState(sessionId, 'waiting', { waitingReason: 'permission_prompt' });
      return;
    }

    // 3c. Bare input prompts (>, ❯, ›, ?) → HIGH priority
    if (/(?:^|\n)\s*>\s*$/.test(tail) || /[❯›]\s*$/.test(tail) || /(?:^|\n)\s*\?\s*$/.test(tail)) {
      if (suppressPrompt) {
        if (state.ptyState !== 'active') this._setPtyState(sessionId, 'active');
        return;
      }
      this._setPtyState(sessionId, 'waiting', { waitingReason: 'input_prompt' });
      return;
    }

    // 3d. Completion detection — PTY fallback
    const lastLines = tail.split('\n').filter(l => l.trim()).slice(-2).join('\n');
    const WORK_PATTERN = /(Thinking|Working|Running|Reading|Writing|Editing|Searching|Analyzing|Creating|Updating|Compiling|Building|Installing)/i;
    if (!WORK_PATTERN.test(lastLines) && /(?:✓|✔|Done[.!]|Successfully|Completed|finished)/i.test(lastLines)) {
      if (!suppressPrompt) {
        this._setPtyState(sessionId, 'waiting', { waitingReason: 'completed' });
        return;
      }
    }

    if (state.lastSpinnerTime && Date.now() - state.lastSpinnerTime < SPINNER_COOLDOWN_MS) {
      return;
    }

    // Keep explicit Codex OSC 7501 waiting/working state from being clobbered by status bar redraws
    if (state.ptyState === 'waiting' && state.ptyDetail?.waitingReason === 'completed') {
      return;
    }
    if (state.ptyState === 'waiting' && state.ptyDetail?.blockedId) {
      return;
    }

    if (state.ptyState === 'working' || state.ptyState === 'waiting') {
      if (!/esc\s+to\s+interrupt/i.test(tail)) {
        this._setPtyState(sessionId, 'active');
      }
    }
  }

  _setPtyState(sessionId, ptyState, ptyDetail = null) {
    const state = this._getSession(sessionId);

    if (state.ptyState === ptyState &&
        (state.ptyDetail?.waitingReason || null) === (ptyDetail?.waitingReason || null)) {
      return;
    }

    if (state.ptyState === 'waiting' && ptyState !== 'waiting' && state.transcriptState === 'waiting') {
      state.transcriptState = null;
      state.transcriptDetail = null;
    }

    state.ptyState = ptyState;
    state.ptyDetail = ptyDetail;
    this._resolveAndEmit(sessionId);
  }

  _onTranscriptState(sessionId, transcriptState, detail) {
    const state = this._getSession(sessionId);

    if (transcriptState === null) {
      if (detail) {
        if (detail.model || detail.claudeVersion || detail.permissionMode) {
          state.sessionMeta = {
            ...(state.sessionMeta || {}),
            model: detail.model || state.sessionMeta?.model,
            claudeVersion: detail.claudeVersion || state.sessionMeta?.claudeVersion,
            permissionMode: detail.permissionMode || state.sessionMeta?.permissionMode,
          };
        }
      }
      return;
    }

    if (transcriptState === 'thinking' || transcriptState === 'tool_running' || transcriptState === 'responding') {
      state.hasWorked = true;
      state.lastClearTime = 0;
    }

    if (transcriptState === 'waiting' && detail && !detail.waitingReason) {
      if (detail.requiresAction) {
        detail.waitingReason = 'requires_action';
      } else {
        detail.waitingReason = 'end_turn';
      }
    }

    state.transcriptState = transcriptState;
    state.transcriptDetail = detail || null;
    this._resolveAndEmit(sessionId);
  }

  _resolveAndEmit(sessionId) {
    const state = this._getSession(sessionId);

    let granularState;
    if (state.transcriptState) {
      granularState = state.transcriptState;
    } else {
      granularState = state.ptyState || 'idle';
    }

    if (state.ptyState === 'waiting') {
      granularState = 'waiting';
    }

    if (state.ptyState === 'working' && granularState === 'waiting') {
      granularState = 'working';
    }

    const newStatus = STATE_TO_STATUS[granularState] || 'active';

    let detail = state.transcriptDetail ? { ...state.transcriptDetail } : {};
    if (granularState === 'waiting' && state.ptyDetail) {
      detail = { ...detail, ...state.ptyDetail };
    }
    const mergedDetail = Object.keys(detail).length > 0 ? detail : null;

    const detailChanged = JSON.stringify(mergedDetail) !== JSON.stringify(state._lastEmittedDetail);
    const granularChanged = granularState !== state.granularState;

    if (newStatus !== state.resolvedStatus || granularChanged || detailChanged) {
      state.resolvedStatus = newStatus;
      state.granularState = granularState;
      state._lastEmittedDetail = mergedDetail;
      this.onStatusChange(sessionId, newStatus, granularState, mergedDetail);
    }
  }

  getStatus(sessionId) {
    const state = this.sessions.get(sessionId);
    return state?.resolvedStatus || 'active';
  }

  getGranularState(sessionId) {
    const state = this.sessions.get(sessionId);
    return state?.granularState || state?.ptyState || 'idle';
  }

  getDetail(sessionId) {
    const state = this.sessions.get(sessionId);
    return state?.transcriptDetail || null;
  }

  getSessionMeta(sessionId) {
    const state = this.sessions.get(sessionId);
    return state?.sessionMeta || null;
  }

  getCleanBuffer(sessionId) {
    const state = this.sessions.get(sessionId);
    if (state?._cleanCache) return state._cleanCache;
    const buf = this.statusBuffers[sessionId];
    if (!buf) return '';
    const clean = stripAnsi(buf);
    if (state) state._cleanCache = clean;
    return clean;
  }

  getCleanTail(sessionId) {
    return this.getCleanBuffer(sessionId).slice(-400);
  }

  remove(sessionId) {
    const state = this.sessions.get(sessionId);
    if (state?.cooldownTimer) clearTimeout(state.cooldownTimer);
    this.sessions.delete(sessionId);
    delete this.statusBuffers[sessionId];
    this.ptyLogger.close(sessionId);
    this.transcriptWatcher.stop(sessionId);
  }

  shutdown() {
    for (const [, state] of this.sessions) {
      if (state.cooldownTimer) clearTimeout(state.cooldownTimer);
    }
    this.sessions.clear();
    this.statusBuffers = {};
    this.ptyLogger.closeAll();
    this.transcriptWatcher.stopAll();
  }
}
