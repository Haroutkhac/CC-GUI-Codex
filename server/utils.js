// Shared utilities

import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';

const DEFAULT_PROTECTED_AGENT_COMMANDS = ['codex', 'openai'];

export function parseBoolean(value, defaultValue = false) {
  if (value == null || value === '') return defaultValue;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
}

export function parseCsv(value) {
  if (!value) return [];
  return String(value)
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
}

export function normalizeCommandName(command = '') {
  const trimmed = String(command || '').trim();
  if (!trimmed) return '';
  const base = trimmed.split(/\s+/)[0] || '';
  const withoutPath = base.split(/[\\/]/).pop() || '';
  return withoutPath.toLowerCase();
}

export function getProtectedAgentCommands(env = process.env) {
  const configured = parseCsv(env.PROTECTED_AGENT_COMMANDS).map(cmd => cmd.toLowerCase());
  return configured.length > 0 ? configured : DEFAULT_PROTECTED_AGENT_COMMANDS;
}

export function getDefaultSessionCommand(env = process.env) {
  return String(env.DEFAULT_SESSION_COMMAND || 'codex').trim() || 'codex';
}

export function classifyCommand(command, env = process.env) {
  const baseCommand = normalizeCommandName(command);
  const protectedCommands = getProtectedAgentCommands(env);
  const sessionType = protectedCommands.includes(baseCommand) ? 'protected_agent' : 'generic_terminal';
  const knownSafeCommands = new Set([
    'claude',
    'codex',
    'openai',
    'bash',
    'sh',
    'zsh',
    'fish',
    'npm',
    'pnpm',
    'yarn',
    'node',
    'python',
    'python3',
    'git',
    'gh',
  ]);

  return {
    baseCommand,
    sessionType,
    unsafeCommand: baseCommand ? !knownSafeCommands.has(baseCommand) : false,
  };
}

export function buildSafeModeConfig(env = process.env) {
  const safeMode = parseBoolean(env.OPENAI_SAFE_MODE, true);
  const host = env.HOST || (safeMode ? '127.0.0.1' : '0.0.0.0');
  const allowUnsafeRemote = parseBoolean(env.ALLOW_UNSAFE_REMOTE, false);
  const allowedOrigins = parseCsv(env.ALLOWED_ORIGINS);
  const protectedAgentCommands = getProtectedAgentCommands(env);
  const defaultSessionCommand = getDefaultSessionCommand(env);
  const inferredLocalOrigins = [
    'http://127.0.0.1:5173',
    'http://localhost:5173',
    'http://127.0.0.1:3456',
    'http://localhost:3456',
  ];

  const effectiveOrigins = allowedOrigins.length > 0
    ? allowedOrigins
    : (safeMode ? inferredLocalOrigins : []);

  if (safeMode) {
    if (host !== '127.0.0.1' && !allowUnsafeRemote) {
      throw new Error(`OPENAI_SAFE_MODE forbids HOST=${host}. Use HOST=127.0.0.1 or set ALLOW_UNSAFE_REMOTE=true.`);
    }
    if (effectiveOrigins.includes('*')) {
      throw new Error('OPENAI_SAFE_MODE forbids ALLOWED_ORIGINS=*; provide explicit origins instead.');
    }
  }

  return {
    safeMode,
    host,
    allowUnsafeRemote,
    allowedOrigins: effectiveOrigins,
    protectedAgentCommands,
    defaultSessionCommand,
  };
}

// Strip ANSI escape sequences from terminal output
export function stripAnsi(str) {
  return str
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, '') // OSC sequences (BEL or ST terminated)
    .replace(/\x1b\[[0-9;?><$]*[a-zA-Z]/g, '')           // CSI + private/query mode sequences
    .replace(/\x1b[()][A-Z0-9]/g, '')                     // Character set selection
    .replace(/\x1b[=M]/g, '')                             // Application keypad / reverse index
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')    // Control chars (keep \n \r \t)
    .trim();
}

// Extract OSC 0 (window title) sequences before ANSI stripping
export function extractOSC(str) {
  const matches = [];
  const re = /\x1b\]0;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
  let match;
  while ((match = re.exec(str)) !== null) {
    matches.push(match[1]);
  }
  return matches;
}

// Extract Codex OSC 7501 state sequences: \x1b]7501;state=<state>[:key=val...](\x07|\x1b\)
export function extractCodexStates(str) {
  const states = [];
  const re = /\x1b\]7501;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
  let match;
  while ((match = re.exec(str)) !== null) {
    const raw = match[1];
    const fields = {};
    for (const part of raw.split(':')) {
      const eq = part.indexOf('=');
      if (eq > 0) {
        fields[part.slice(0, eq)] = part.slice(eq + 1);
      }
    }
    if (fields.state) states.push(fields);
  }
  return states;
}

/**
 * Run a one-shot non-interactive LLM prompt via local Codex CLI (fallback to Claude CLI).
 * Used for session summaries and PR title/body generation.
 */
/**
 * Build a clean environment for child Codex/Claude processes so parent agent
 * session variables (CODEX_THREAD_ID, CODEX_SESSION_ID, CODEX_CI, CLAUDECODE)
 * never leak into spawned interactive PTYs or background prompts.
 */
export function cleanAgentEnv(baseEnv = process.env) {
  const home = baseEnv.HOME || os.homedir();
  const extraPaths = [
    `${home}/.local/bin`,
    `${home}/.bun/bin`,
    `${home}/.npm-global/bin`,
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  const env = {
    ...baseEnv,
    TERM: 'xterm-256color',
    PATH: [...extraPaths, baseEnv.PATH].filter(Boolean).join(':'),
  };
  for (const k of ['CODEX_CI', 'CODEX_SESSION_ID', 'CODEX_THREAD_ID', 'CODEX_TOOL_CALL_ID', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT']) {
    delete env[k];
  }
  return env;
}

export function runAgentTextPrompt(prompt, { timeoutMs = 45000 } = {}) {
  return new Promise((resolve, reject) => {
    const outFile = path.join(
      os.tmpdir(),
      `cc-gui-llm-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.txt`,
    );
    const env = cleanAgentEnv(process.env);

    const cleanup = () => {
      fs.promises.unlink(outFile).catch(() => {});
    };

    const child = execFile(
      'codex',
      [
        'exec',
        '--ephemeral',
        '--skip-git-repo-check',
        '--no-subagents',
        '--no-read-memories',
        '--effort', 'low',
        '-C', os.tmpdir(),
        '-o', outFile,
        prompt,
      ],
      { timeout: timeoutMs, maxBuffer: 1024 * 1024, env },
      async (err, stdout) => {
        if (!err) {
          try {
            const text = await fs.promises.readFile(outFile, 'utf8');
            cleanup();
            return resolve(text.trim());
          } catch {
            cleanup();
            return resolve((stdout || '').trim());
          }
        }
        cleanup();
        // Fallback to claude -p if codex exec fails
        execFile(
          'claude',
          ['-p', prompt, '--output-format', 'text'],
          { timeout: timeoutMs, maxBuffer: 1024 * 512, env },
          (claudeErr, claudeOut) => {
            if (claudeErr) reject(err);
            else resolve((claudeOut || '').trim());
          },
        );
      },
    );
    child.stdin?.end();
  });
}

// Claude Code terminal title prefixes (from screens/REPL.tsx)
export const TITLE_BUSY_PREFIXES = ['⠂', '⠐'];
export const TITLE_IDLE_PREFIX = '✳';

// Capitalize the first letter of a string
export function capitalize(str) {
  return str ? str.charAt(0).toUpperCase() + str.slice(1) : '';
}

// Buffer size constants
export const SCROLLBACK_LIMIT = 100000;    // 100KB per terminal session
export const STATUS_BUFFER_LIMIT = 4000;   // For status detection in server
