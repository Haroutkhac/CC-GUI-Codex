import { describe, it, expect, vi } from 'vitest';
import { StateDetector } from '../state-detector.js';
import { TranscriptWatcher } from '../transcript-watcher.js';
import { extractCodexStates, getDefaultSessionCommand } from '../utils.js';
import { buildSpawnSpec } from '../socket-handlers.js';

describe('Codex defaults and spawn spec', () => {
  it('defaults session command to codex when DEFAULT_SESSION_COMMAND is unset', () => {
    expect(getDefaultSessionCommand({})).toBe('codex');
  });

  it('adds --no-alt-screen for fresh codex sessions', () => {
    const spec = buildSpawnSpec({ id: 's1', command: 'codex' }, '/tmp');
    expect(spec.command).toBe('codex');
    expect(spec.commandArgs).toEqual(['--no-alt-screen']);
    expect(spec.isCodexCmd).toBe(true);
  });

  it('resumes existing codexSessionId when present', () => {
    const spec = buildSpawnSpec({ id: 's1', command: 'codex', codexSessionId: '01a2-uuid' }, '/tmp');
    expect(spec.commandArgs).toEqual(['resume', '01a2-uuid', '--no-alt-screen']);
  });

  it('forks from forkFromCodexSessionId once and clears fork pointer', () => {
    const spec = buildSpawnSpec({ id: 's2', command: 'codex', forkFromCodexSessionId: '01a2-source' }, '/tmp');
    expect(spec.commandArgs).toEqual(['fork', '01a2-source', '--no-alt-screen']);
    expect(spec.sessionUpdates.forkFromCodexSessionId).toBeNull();
  });
});

describe('Codex OSC 7501 state detection', () => {
  it('parses OSC 7501 sequences terminated by ST or BEL', () => {
    const raw = '\x1b]7501;state=working:app=codex\x1b\\hello\x1b]7501;state=blocked:app=codex:kind=permission:id=startup/trust\x07';
    const states = extractCodexStates(raw);
    expect(states).toHaveLength(2);
    expect(states[0]).toEqual({ state: 'working', app: 'codex' });
    expect(states[1]).toEqual({ state: 'blocked', app: 'codex', kind: 'permission', id: 'startup/trust' });
  });

  it('transitions StateDetector through idle -> working -> done -> waiting', () => {
    const onChange = vi.fn();
    const detector = new StateDetector({ onStatusChange: onChange });

    // Initial startup idle does not false-alarm waiting
    detector.ingest('c1', '\x1b]7501;state=idle:app=codex\x1b\\');
    expect(detector.getStatus('c1')).toBe('active');

    // Turn begins
    detector.ingest('c1', '\x1b]7501;state=working:app=codex\x1b\\');
    expect(detector.getStatus('c1')).toBe('working');

    // Turn finishes
    detector.ingest('c1', '\x1b]7501;state=done:app=codex\x1b\\');
    expect(detector.getStatus('c1')).toBe('waiting');

    // Permission block surfaces permission_prompt
    detector.ingest('c1', '\x1b]7501;state=blocked:app=codex:kind=permission:id=startup/trust\x1b\\');
    expect(detector.getStatus('c1')).toBe('waiting');
    const lastCall = onChange.mock.calls[onChange.mock.calls.length - 1];
    expect(lastCall[3]).toEqual({ waitingReason: 'permission_prompt', blockedId: 'startup/trust' });
  });
});

describe('TranscriptWatcher._processCodexEvent', () => {
  it('maps Codex rollout task_started, CommandExecution, and task_complete events', () => {
    const onStateChange = vi.fn();
    const onCodexSessionLinked = vi.fn();
    const watcher = new TranscriptWatcher({ onStateChange, onCodexSessionLinked });
    const entry = { format: 'codex', state: null, detail: null, codexSessionId: null };

    watcher._processCodexEvent('s1', entry, {
      type: 'session_meta',
      payload: { session_id: 'thread-123' },
    });
    expect(onCodexSessionLinked).toHaveBeenCalledWith('s1', 'thread-123', null);

    watcher._processCodexEvent('s1', entry, {
      type: 'event_msg',
      payload: { type: 'task_started' },
    });
    expect(entry.state).toBe('thinking');

    watcher._processCodexEvent('s1', entry, {
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: { type: 'CommandExecution', command: 'npm test' },
      },
    });
    expect(entry.state).toBe('tool_running');
    expect(entry.detail).toEqual({ toolName: 'shell', toolInput: 'npm test' });

    watcher._processCodexEvent('s1', entry, {
      type: 'event_msg',
      payload: { type: 'task_complete', last_agent_message: 'All green!' },
    });
    expect(entry.state).toBe('waiting');
    expect(entry.detail.waitingReason).toBe('end_turn');
  });
});
