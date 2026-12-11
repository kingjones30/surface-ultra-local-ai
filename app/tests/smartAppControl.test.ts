import { describe, expect, it } from 'vitest';
import {
  SAC_BLOCK_CODE, SAC_SETTINGS_URI, checkSmartAppControl, engineBlockedBySac, isSacBlockCode, parseSacState, sacBlockedText,
  type EngineRun,
} from '../electron/smartAppControl';

const reg = (value: number) => `\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy\r\n    VerifiedAndReputablePolicyState    REG_DWORD    0x${value.toString(16)}\r\n`;
const ran = (over: Partial<EngineRun> = {}): EngineRun => ({ code: 0, stdout: '', stderr: 'version: 12974 (b12974)', timedOut: false, ...over });

describe('Smart App Control', () => {
  it('reads the registry setting', () => {
    expect(parseSacState(reg(0))).toBe('off');
    expect(parseSacState(reg(1))).toBe('on');
    expect(parseSacState(reg(2))).toBe('evaluation');
    expect(parseSacState('ERROR: The system was unable to find the specified registry key or value.')).toBe('unknown');
  });

  it('knows the block exit code whether Node reports it signed or unsigned', () => {
    expect(isSacBlockCode(SAC_BLOCK_CODE)).toBe(true);
    expect(isSacBlockCode(SAC_BLOCK_CODE | 0)).toBe(true);
    expect(isSacBlockCode(0xC0000135)).toBe(false);
    expect(isSacBlockCode(null)).toBe(false);
  });

  it('finds the block in the build tool output (koffi.node refused while loading)', () => {
    expect(sacBlockedText('Error: An Application Control policy has blocked this file.\r\n\\?\\C:\\...\\koffi.node')).toBe(true);
    expect(sacBlockedText('llama-server.exe did not start (exit code 0xC0E90002)')).toBe(true);
    expect(sacBlockedText('Load failed: out of memory')).toBe(false);
  });

  it('blames Smart App Control only when it is On or the exit code says so', () => {
    expect(engineBlockedBySac('off', ran({ code: SAC_BLOCK_CODE }))).toBe(true);
    expect(engineBlockedBySac('on', ran())).toBe(false);
    expect(engineBlockedBySac('on', ran({ code: 1, stderr: '' }))).toBe(true);
    expect(engineBlockedBySac('on', null)).toBe(true);
    expect(engineBlockedBySac('on', ran({ code: null, stderr: '', timedOut: true }))).toBe(false);
    expect(engineBlockedBySac('evaluation', ran({ code: 1, stderr: '' }))).toBe(false);
    expect(engineBlockedBySac('off', ran({ code: 1, stderr: '' }))).toBe(false);
  });

  it('does not start the engine when the setting is Off', async () => {
    const calls: string[] = [];
    const result = await checkSmartAppControl(async (command) => {
      calls.push(command);
      return { code: 0, stdout: reg(0), stderr: '', timedOut: false };
    }, 'C:\\engine\\llama-server.exe');
    expect(result).toEqual({ state: 'off', blocked: false });
    expect(calls).toHaveLength(1);
    expect(calls[0].toLowerCase()).toMatch(/system32\\reg\.exe$/);
  });

  it('runs the engine once when the setting is On and reports the block', async () => {
    const result = await checkSmartAppControl(async (command) => (
      /reg\.exe$/i.test(command) ? { code: 0, stdout: reg(1), stderr: '', timedOut: false } : { code: SAC_BLOCK_CODE | 0, stdout: '', stderr: '', timedOut: false }
    ), 'C:\\engine\\llama-server.exe');
    expect(result).toEqual({ state: 'on', blocked: true });
  });

  it('opens the Smart App Control page of Windows Security', () => {
    expect(SAC_SETTINGS_URI).toBe('windowsdefender://smartapp');
  });
});
