import './types.js';
import pty from 'node-pty';
import os from 'os';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { SCROLLBACK_LIMIT } from './utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const shell = os.platform() === 'win32' ? 'powershell.exe' : process.env.SHELL || '/bin/zsh';
const SCROLLBACK_SAVE_INTERVAL = 5000; // debounce disk writes to every 5s

function ensureNodePtySpawnHelperExecutable() {
  if (os.platform() === 'win32') return;
  const prebuildsDir = path.join(__dirname, '..', 'node_modules', 'node-pty', 'prebuilds');
  try {
    if (!fs.existsSync(prebuildsDir)) return;
    for (const entry of fs.readdirSync(prebuildsDir)) {
      const helperPath = path.join(prebuildsDir, entry, 'spawn-helper');
      if (fs.existsSync(helperPath)) {
        const mode = fs.statSync(helperPath).mode;
        if ((mode & 0o111) === 0) {
          fs.chmodSync(helperPath, mode | 0o755);
        }
      }
    }
  } catch {
    // Non-fatal best effort
  }
}

export class TerminalManager {
  constructor({ dataDir } = {}) {
    ensureNodePtySpawnHelperExecutable();
    this.terminals = new Map(); // sessionId -> { pty, scrollback, saveTimer }
    this.deadScrollback = new Map(); // sessionId -> scrollback (preserved after exit)
    this.scrollbackDir = dataDir ? path.join(dataDir, 'scrollback') : null;
    if (this.scrollbackDir) {
      fs.promises.mkdir(this.scrollbackDir, { recursive: true }).catch(() => {});
    }
  }

  _scrollbackPath(sessionId) {
    return this.scrollbackDir ? path.join(this.scrollbackDir, `${sessionId}.buf`) : null;
  }

  async _saveScrollbackToDisk(sessionId, scrollback) {
    const filePath = this._scrollbackPath(sessionId);
    if (!filePath) return;
    try {
      await fs.promises.writeFile(filePath, scrollback);
    } catch {
      // Non-fatal — disk persistence is best-effort
    }
  }

  async _loadScrollbackFromDisk(sessionId) {
    const filePath = this._scrollbackPath(sessionId);
    if (!filePath) return null;
    try {
      return await fs.promises.readFile(filePath, 'utf-8');
    } catch {
      return null;
    }
  }

  async _deleteScrollbackFromDisk(sessionId) {
    const filePath = this._scrollbackPath(sessionId);
    if (!filePath) return;
    try {
      await fs.promises.unlink(filePath);
    } catch {
      // Non-fatal
    }
  }

  /**
   * @param {string} sessionId
   * @param {string} command
   * @param {string[]} args
   * @param {{cwd?: string, onData?: (data: string) => void, onExit?: (exitCode: number) => void}} options
   */
  create(sessionId, command, args = [], options = {}) {
    const { cwd, onData, onExit } = options;

    const home = process.env.HOME || os.homedir();
    const extraPaths = [
      `${home}/.local/bin`,
      `${home}/.bun/bin`,
      `${home}/.npm-global/bin`,
      '/opt/homebrew/bin',
      '/usr/local/bin',
    ];
    const env = {
      ...process.env,
      TERM: 'xterm-256color',
      PATH: [...extraPaths, process.env.PATH].filter(Boolean).join(':'),
    };

    const ptyProcess = pty.spawn(command || shell, args, {
      name: 'xterm-256color',
      cols: 120,
      rows: 30,
      cwd: cwd || home,
      env,
    });

    const entry = {
      pty: ptyProcess,
      scrollback: '',
      saveTimer: null,
    };

    ptyProcess.onData((data) => {
      entry.scrollback += data;
      if (entry.scrollback.length > SCROLLBACK_LIMIT) {
        entry.scrollback = entry.scrollback.slice(-SCROLLBACK_LIMIT);
      }
      if (onData) onData(data);

      // Debounced save to disk
      if (!entry.saveTimer) {
        entry.saveTimer = setTimeout(() => {
          this._saveScrollbackToDisk(sessionId, entry.scrollback).catch(() => {});
          entry.saveTimer = null;
        }, SCROLLBACK_SAVE_INTERVAL);
      }
    });

    ptyProcess.onExit(({ exitCode }) => {
      if (entry.saveTimer) clearTimeout(entry.saveTimer);
      this._saveScrollbackToDisk(sessionId, entry.scrollback).catch(() => {});

      this.deadScrollback.set(sessionId, entry.scrollback);
      if (this.deadScrollback.size > 50) {
        const oldest = this.deadScrollback.keys().next().value;
        this.deadScrollback.delete(oldest);
      }
      this.terminals.delete(sessionId);
      if (onExit) onExit(exitCode);
    });

    this.terminals.set(sessionId, entry);
    return entry;
  }

  get(sessionId) {
    return this.terminals.get(sessionId);
  }

  write(sessionId, data) {
    const entry = this.terminals.get(sessionId);
    if (entry) {
      entry.pty.write(data);
    }
  }

  resize(sessionId, cols, rows) {
    const entry = this.terminals.get(sessionId);
    if (entry) {
      try {
        entry.pty.resize(cols, rows);
      } catch {
        // Ignore resize errors
      }
    }
  }

  async getScrollback(sessionId) {
    const entry = this.terminals.get(sessionId);
    if (entry) return entry.scrollback;
    const dead = this.deadScrollback.get(sessionId);
    if (dead) return dead;
    return (await this._loadScrollbackFromDisk(sessionId)) || null;
  }

  kill(sessionId) {
    const entry = this.terminals.get(sessionId);
    if (entry) {
      if (entry.saveTimer) clearTimeout(entry.saveTimer);
      try {
        entry.pty.kill();
      } catch {
        // Already dead
      }
      this.terminals.delete(sessionId);
    }
    this.deadScrollback.delete(sessionId);
    this._deleteScrollbackFromDisk(sessionId).catch(() => {});
  }

  killAll() {
    for (const [id] of this.terminals) {
      this.kill(id);
    }
  }
}
