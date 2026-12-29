import './types.js';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFile } from 'child_process';

export class TranscriptWatcher {
  constructor(options = {}) {
    this.onStateChange = options.onStateChange || (() => {});
    this.onCodexSessionLinked = options.onCodexSessionLinked || (() => {});
    this.watchers = new Map(); // sessionId -> entry
  }

  // Encode a path the way Claude Code does: replace all non-alphanumeric with -
  _encodePath(p) {
    return p.replace(/[^a-zA-Z0-9]/g, '-');
  }

  _resolveTranscriptPath(cwd, claudeSessionId) {
    const encoded = this._encodePath(cwd);
    return path.join(os.homedir(), '.claude', 'projects', encoded, `${claudeSessionId}.jsonl`);
  }

  _codexDbPath() {
    return path.join(os.homedir(), '.codex', 'state_5.sqlite');
  }

  /**
   * Query ~/.codex/state_5.sqlite for either a known codexSessionId or the newest thread in cwd.
   */
  _lookupCodexThread(cwd, codexSessionId, startedAfterSec) {
    return new Promise((resolve) => {
      const dbPath = this._codexDbPath();
      if (!fs.existsSync(dbPath)) return resolve(null);

      const escapedId = String(codexSessionId || '').replace(/'/g, "''");
      let realCwd = cwd || '';
      try { realCwd = fs.realpathSync(realCwd); } catch { /* ignore */ }
      const escapedCwd = String(cwd || '').replace(/'/g, "''");
      const escapedRealCwd = String(realCwd || '').replace(/'/g, "''");
      const minTime = Math.max(0, Math.floor((startedAfterSec || 0) - 15));

      const isDedicatedWorktree = String(cwd || '').includes('/.cc-gui/worktrees/');
      const timeClause = isDedicatedWorktree ? '' : ` AND updated_at >= ${minTime}`;
      const sql = codexSessionId
        ? `SELECT id || '|' || rollout_path || '|' || COALESCE(title, '') FROM threads WHERE id = '${escapedId}' LIMIT 1;`
        : `SELECT id || '|' || rollout_path || '|' || COALESCE(title, '') FROM threads WHERE (cwd = '${escapedCwd}' OR cwd = '${escapedRealCwd}')${timeClause} ORDER BY updated_at DESC LIMIT 1;`;

      execFile('sqlite3', [dbPath, sql], { timeout: 3000 }, (err, stdout) => {
        if (err || !stdout) return resolve(null);
        const line = stdout.trim().split('\n')[0];
        if (!line) return resolve(null);
        const [id, rolloutPath, ...titleParts] = line.split('|');
        if (!id || !rolloutPath) return resolve(null);
        resolve({ id, rolloutPath, title: titleParts.join('|').trim() });
      });
    });
  }

  /**
   * Watch a Claude Code transcript file.
   */
  watch(sessionId, cwd, claudeSessionId) {
    this.stop(sessionId);

    const transcriptPath = this._resolveTranscriptPath(cwd, claudeSessionId);
    const entry = {
      format: 'claude',
      path: transcriptPath,
      watcher: null,
      offset: 0,
      state: null,
      detail: null,
      model: null,
      claudeVersion: null,
      permissionMode: null,
      pollTimer: null,
      startupTimer: null,
      startupRetries: 0,
      readInFlight: false,
    };

    this.watchers.set(sessionId, entry);
    this._startWatching(sessionId, entry);
  }

  /**
   * Watch a Codex rollout JSONL file (resolving thread ID + rollout path from ~/.codex/state_5.sqlite).
   */
  watchCodex(sessionId, cwd, codexSessionId = null) {
    this.stop(sessionId);

    const entry = {
      format: 'codex',
      cwd,
      codexSessionId,
      startedAfterSec: Math.floor(Date.now() / 1000),
      path: null,
      watcher: null,
      offset: 0,
      state: null,
      detail: null,
      model: null,
      claudeVersion: null,
      permissionMode: null,
      pollTimer: null,
      startupTimer: null,
      startupRetries: 0,
      readInFlight: false,
    };

    this.watchers.set(sessionId, entry);
    this._startWatchingCodex(sessionId, entry);
  }

  _startWatchingCodex(sessionId, entry) {
    const tryResolve = async () => {
      if (!this.watchers.has(sessionId)) return;

      const found = await this._lookupCodexThread(entry.cwd, entry.codexSessionId, entry.startedAfterSec);
      if (!this.watchers.has(sessionId)) return;

      if (!found || !found.rolloutPath) {
        if (++entry.startupRetries > 300) return; // poll up to ~10 minutes for first user prompt
        entry.startupTimer = setTimeout(tryResolve, 2000);
        return;
      }

      entry.path = found.rolloutPath;
      if (!entry.codexSessionId && found.id) {
        entry.codexSessionId = found.id;
        this.onCodexSessionLinked(sessionId, found.id, found.title || null);
      }

      this._startWatching(sessionId, entry);
    };

    tryResolve().catch(() => {});
  }

  _startWatching(sessionId, entry) {
    const tryWatch = async () => {
      if (!this.watchers.has(sessionId)) return;

      try {
        await fs.promises.access(entry.path);
      } catch {
        if (++entry.startupRetries > 60) return;
        entry.startupTimer = setTimeout(tryWatch, 1000);
        return;
      }

      try {
        entry.watcher = fs.watch(entry.path, { persistent: false }, () => {
          this._readNewLines(sessionId, entry).catch(() => {});
        });

        entry.watcher.on('error', () => {
          if (entry.watcher) {
            entry.watcher.close();
            entry.watcher = null;
          }
          if (entry.pollTimer) clearInterval(entry.pollTimer);
          entry.pollTimer = setInterval(() => {
            this._readNewLines(sessionId, entry).catch(() => {});
          }, 1000);
        });
      } catch {
        entry.pollTimer = setInterval(() => {
          this._readNewLines(sessionId, entry).catch(() => {});
        }, 1000);
      }

      if (!entry.pollTimer) {
        entry.pollTimer = setInterval(() => {
          this._readNewLines(sessionId, entry).catch(() => {});
        }, 2000);
      }

      this._readNewLines(sessionId, entry).catch(() => {});
    };

    tryWatch().catch(() => {});
  }

  async _readNewLines(sessionId, entry) {
    if (entry.readInFlight || !entry.path) return;
    entry.readInFlight = true;

    try {
      let stat;
      try {
        stat = await fs.promises.stat(entry.path);
      } catch { return; }
      if (stat.size <= entry.offset) return;

      let fh;
      try {
        fh = await fs.promises.open(entry.path, 'r');
        const buf = Buffer.alloc(stat.size - entry.offset);
        await fh.read(buf, 0, buf.length, entry.offset);
        entry.offset = stat.size;

        const text = buf.toString('utf8');
        const lines = text.split('\n').filter(l => l.trim());
        for (const line of lines) {
          try {
            const event = JSON.parse(line);
            if (entry.format === 'codex') {
              this._processCodexEvent(sessionId, entry, event);
            } else {
              this._processEvent(sessionId, entry, event);
            }
          } catch { /* skip malformed */ }
        }
      } catch {
        // ignore read errors
      } finally {
        if (fh) await fh.close();
      }
    } finally {
      entry.readInFlight = false;
    }
  }

  _processCodexEvent(sessionId, entry, event) {
    let newState = null;
    let detail = {};

    if (event.type === 'session_meta' && event.payload?.session_id && !entry.codexSessionId) {
      entry.codexSessionId = event.payload.session_id;
      this.onCodexSessionLinked(sessionId, entry.codexSessionId, null);
    }

    if (event.type === 'event_msg' && event.payload) {
      const p = event.payload;
      if (p.type === 'thread_settings_applied' && p.thread_settings) {
        entry.model = p.thread_settings.model || entry.model;
        entry.permissionMode = p.thread_settings.approval_policy || entry.permissionMode;
        this.onStateChange(sessionId, null, {
          model: entry.model,
          permissionMode: entry.permissionMode,
        });
        return;
      }

      if (p.type === 'task_started') {
        newState = 'thinking';
      } else if (p.type === 'task_complete') {
        newState = 'waiting';
        detail.waitingReason = 'end_turn';
        if (p.last_agent_message) {
          detail.lastMessage = String(p.last_agent_message).slice(0, 200);
        }
      } else if (p.type === 'item_completed' && p.item) {
        if (p.item.type === 'Reasoning') {
          newState = 'thinking';
        } else if (p.item.type === 'CommandExecution') {
          newState = 'tool_running';
          detail.toolName = 'shell';
          if (p.item.command) detail.toolInput = String(p.item.command).slice(0, 80);
        } else if (p.item.type === 'McpToolCall') {
          newState = 'tool_running';
          detail.toolName = p.item.tool || p.item.server || 'mcp';
        } else if (p.item.type === 'ContextCompaction') {
          newState = 'compacting';
        } else if (p.item.type === 'AgentMessage') {
          newState = 'responding';
        }
      }
    }

    if (event.type === 'response_item' && event.payload?.type === 'function_call') {
      newState = 'tool_running';
      detail.toolName = event.payload.name || 'tool';
    }

    if (newState !== null) {
      const detailChanged = this._detailChanged(entry.detail, detail);
      if (newState !== entry.state || detailChanged) {
        entry.state = newState;
        entry.detail = Object.keys(detail).length > 0 ? detail : null;
        this.onStateChange(sessionId, newState, entry.detail);
      }
    }
  }

  _processEvent(sessionId, entry, event) {
    let newState = null;
    let detail = {};

    if (event.type === 'assistant') {
      if (event.message?.content) {
        const content = event.message.content;
        if (Array.isArray(content)) {
          const toolUseBlock = content.findLast
            ? content.findLast(b => b.type === 'tool_use')
            : [...content].reverse().find(b => b.type === 'tool_use');
          const hasThinking = content.some(b => b.type === 'thinking');
          const hasText = content.some(b => b.type === 'text');

          if (toolUseBlock) {
            newState = 'tool_running';
            detail.toolName = toolUseBlock.name || null;
            detail.toolInput = this._summarizeToolInput(toolUseBlock.name, toolUseBlock.input);
          } else if (hasThinking) {
            newState = 'thinking';
          } else if (hasText) {
            newState = 'responding';
          }
        }
      }

      if (event.error) {
        newState = 'error';
        detail.errorType = event.error;
      }

      if (event.message?.stop_reason === 'end_turn') {
        newState = 'waiting';
      }
    }

    if (event.type === 'result') {
      if (event.subtype === 'success') {
        newState = 'waiting';
        detail.costUsd = event.total_cost_usd ?? null;
        detail.numTurns = event.num_turns ?? null;
      } else if (event.subtype && event.subtype.startsWith('error_')) {
        newState = 'error';
        detail.errorType = event.subtype;
        detail.errors = event.errors || [];
      }
    }

    if (event.type === 'system') {
      if (event.subtype === 'init') {
        entry.model = event.model || null;
        entry.claudeVersion = event.claude_code_version || null;
        entry.permissionMode = event.permissionMode || null;
        detail.model = event.model;
        detail.claudeVersion = event.claude_code_version;
        detail.permissionMode = event.permissionMode;
        this.onStateChange(sessionId, null, detail);
        return;
      }

      if (event.subtype === 'session_state_changed') {
        if (event.state === 'idle') {
          newState = 'waiting';
        } else if (event.state === 'running') {
          if (!entry.state || entry.state === 'waiting' || entry.state === 'idle') {
            newState = 'working';
          }
        } else if (event.state === 'requires_action') {
          newState = 'waiting';
          detail.requiresAction = true;
        }
      }

      if (event.subtype === 'status' && event.status === 'compacting') {
        newState = 'compacting';
      }

      if (event.subtype === 'api_retry') {
        newState = 'api_retry';
        detail.retryAttempt = event.attempt ?? null;
        detail.retryMax = event.max_retries ?? null;
        detail.retryDelayMs = event.retry_delay_ms ?? null;
        detail.errorStatus = event.error_status ?? null;
      }
    }

    if (event.type === 'tool_progress') {
      newState = 'tool_running';
      detail.toolName = event.tool_name || null;
      detail.toolElapsed = event.elapsed_time_seconds ?? null;
    }

    if (newState !== null) {
      const detailChanged = this._detailChanged(entry.detail, detail);
      if (newState !== entry.state || detailChanged) {
        entry.state = newState;
        entry.detail = Object.keys(detail).length > 0 ? detail : null;
        this.onStateChange(sessionId, newState, entry.detail);
      }
    }
  }

  _summarizeToolInput(toolName, input) {
    if (!input) return null;
    switch (toolName) {
      case 'Read': return input.file_path || null;
      case 'Write': return input.file_path || null;
      case 'Edit': return input.file_path || null;
      case 'Bash': return (input.command || '').slice(0, 80) || null;
      case 'Glob': return input.pattern || null;
      case 'Grep': return input.pattern || null;
      case 'Agent': return input.description || null;
      case 'WebSearch': return input.query || null;
      case 'WebFetch': return input.url || null;
      default: return null;
    }
  }

  _detailChanged(prev, next) {
    if (!prev && (!next || Object.keys(next).length === 0)) return false;
    if (!prev || !next) return true;
    return JSON.stringify(prev) !== JSON.stringify(next);
  }

  getState(sessionId) {
    return this.watchers.get(sessionId)?.state || null;
  }

  getDetail(sessionId) {
    return this.watchers.get(sessionId)?.detail || null;
  }

  getSessionMeta(sessionId) {
    const entry = this.watchers.get(sessionId);
    if (!entry) return null;
    return {
      model: entry.model,
      claudeVersion: entry.claudeVersion,
      permissionMode: entry.permissionMode,
    };
  }

  stop(sessionId) {
    const entry = this.watchers.get(sessionId);
    if (!entry) return;
    if (entry.watcher) {
      try { entry.watcher.close(); } catch { /* ignore */ }
    }
    if (entry.pollTimer) {
      clearTimeout(entry.pollTimer);
      clearInterval(entry.pollTimer);
    }
    if (entry.startupTimer) {
      clearTimeout(entry.startupTimer);
    }
    this.watchers.delete(sessionId);
  }

  stopAll() {
    for (const id of [...this.watchers.keys()]) {
      this.stop(id);
    }
  }
}
