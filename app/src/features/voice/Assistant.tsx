import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, preview, type Recipe, type Settings } from '../../bridge';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { SafeText } from '../../components/SafeText';
import { Field, Select } from '../../components/Controls';
import { SUPERTONIC_MODEL } from '../../../electron/features/voice/speechModel';
import { pickChatModel } from './chatModel';
import { timingPhrases, voiceCopy } from './copy';
import { openMic, type MicCapture } from './mic';
import { Orb, type OrbMode } from './Orb';
import { playWavBase64 } from './playback';
import { takeCompleteSentences } from './sentences';
import type { RouterTimings } from './sse';
import { streamChat } from './streamChat';
import type { Page, RunFn } from '../../types';

interface Health { running: boolean; error?: string; servicesPort?: number }
interface RouterState { running: boolean; loaded?: string[] }
interface SpeechResult {
  ok: boolean;
  error?: string;
  audioBase64?: string;
  audioSeconds?: number | null;
  processingSeconds?: number | null;
}
interface SttResult {
  ok: boolean;
  error?: string;
  text?: string;
  durationSeconds?: number | null;
  processingSeconds?: number | null;
}

interface Turn {
  id: string;
  you: string;
  reply: string;
  sttAudio: number | null;
  sttTook: number | null;
  ttsAudio: number | null;
  ttsTook: number | null;
  timings: RouterTimings | null;
  error: string;
  done: boolean;
}

function audioCtor(): typeof AudioContext | undefined {
  return window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
}

function typingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function addMeasured(current: number | null, next: number | null | undefined): number | null {
  if (typeof next !== 'number' || !Number.isFinite(next)) return current;
  return (current ?? 0) + next;
}

function micMessage(error: unknown): string {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return voiceCopy.micBlocked;
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

export function Assistant({ run, settings, downloaded, go }: {
  run: RunFn;
  settings: Settings;
  downloaded: Recipe[];
  go: (page: Page) => void;
}) {
  const [health, setHealth] = useState<Health | null>(null);
  const [router, setRouter] = useState<RouterState | null>(null);
  const [voices, setVoices] = useState<string[]>([]);
  const [voice, setVoice] = useState('');
  const [voiceNote, setVoiceNote] = useState('');
  const [mode, setMode] = useState<OrbMode>('idle');
  const [phase, setPhase] = useState('');
  const [banner, setBanner] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const levelRef = useRef(0);
  const binsRef = useRef<number[]>([]);
  const holdingRef = useRef(false);
  const genRef = useRef(0);
  const micRef = useRef<MicCapture | null>(null);
  const audioRef = useRef<AudioContext | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const queueRef = useRef<string[]>([]);
  const pumpRef = useRef<Promise<void>>(Promise.resolve());
  const spokenRef = useRef(0);
  const turnsRef = useRef<Turn[]>([]);
  const voiceRef = useRef('');
  const blockedRef = useRef(true);
  const startRef = useRef<() => void>(() => undefined);
  const stopRef = useRef<() => void>(() => undefined);
  turnsRef.current = turns;
  voiceRef.current = voice;

  const refresh = useCallback(() => {
    if (preview) return;
    invoke<Health>('services:health').then(setHealth).catch((e) => setHealth({ running: false, error: String(e) }));
    invoke<RouterState>('router:status').then(setRouter).catch(() => setRouter({ running: false, loaded: [] }));
  }, []);

  useEffect(() => {
    refresh();
    if (preview) return;
    const timer = setInterval(refresh, 8000);
    return () => clearInterval(timer);
  }, [refresh]);

  const servicesUp = health?.running === true;
  const routerUp = router?.running === true;
  const modelId = pickChatModel(downloaded.map((recipe) => recipe.id), router?.loaded ?? []);
  const blocked = preview || !servicesUp || !routerUp || !modelId;
  blockedRef.current = blocked;

  useEffect(() => {
    if (preview || !servicesUp) { setVoices([]); return; }
    let cancel = false;
    invoke<{ ok: boolean; voices?: string[]; error?: string }>('services:voices').then((result) => {
      if (cancel) return;
      if (!result.ok) { setVoiceNote(result.error || voiceCopy.servicesSilent); setVoices([]); return; }
      const listed = result.voices ?? [];
      setVoices(listed);
      setVoice((current) => current && listed.includes(current) ? current : (listed[0] ?? ''));
      setVoiceNote(listed.length ? '' : voiceCopy.noVoices);
    }).catch((e) => { if (!cancel) setVoiceNote(voiceCopy.voicesFailed(String(e))); });
    return () => { cancel = true; };
  }, [servicesUp]);

  const patchTurn = (id: string, patch: Partial<Turn>) => {
    setTurns((current) => current.map((turn) => turn.id === id ? { ...turn, ...patch } : turn));
  };

  const ensureCtx = () => {
    const Ctor = audioCtor();
    if (!Ctor) throw new Error(voiceCopy.audioMissing);
    if (!audioRef.current || audioRef.current.state === 'closed') audioRef.current = new Ctor();
    void audioRef.current.resume();
    return audioRef.current;
  };

  const speakSentence = async (sentence: string, id: string, gen: number, signal: AbortSignal) => {
    if (gen !== genRef.current || signal.aborted) return;
    setMode('speaking');
    setPhase(voiceCopy.speaking);
    const result = await invoke<SpeechResult>('services:speech', sentence, voiceRef.current || undefined, SUPERTONIC_MODEL);
    if (gen !== genRef.current || signal.aborted) return;
    if (!result.ok || !result.audioBase64) {
      queueRef.current = [];
      patchTurn(id, { error: result.error || voiceCopy.servicesSilent });
      return;
    }
    setTurns((current) => current.map((turn) => turn.id === id ? {
      ...turn,
      ttsAudio: addMeasured(turn.ttsAudio, result.audioSeconds),
      ttsTook: addMeasured(turn.ttsTook, result.processingSeconds),
    } : turn));
    const ctx = audioRef.current;
    if (!ctx) return;
    await playWavBase64(ctx, result.audioBase64, levelRef, binsRef, signal);
  };

  const pump = (id: string, gen: number, signal: AbortSignal) => {
    pumpRef.current = pumpRef.current.then(async () => {
      while (queueRef.current.length && gen === genRef.current && !signal.aborted) {
        const sentence = queueRef.current.shift();
        if (!sentence) break;
        try { await speakSentence(sentence, id, gen, signal); }
        catch (e) {
          queueRef.current = [];
          patchTurn(id, { error: voiceCopy.speechFailed(e instanceof Error ? e.message : String(e)) });
          return;
        }
      }
    });
    return pumpRef.current;
  };

  const feedSpeech = (id: string, full: string, flush: boolean, gen: number, signal: AbortSignal) => {
    const slice = full.slice(spokenRef.current);
    const split = takeCompleteSentences(slice, flush);
    spokenRef.current += slice.length - split.rest.length;
    if (!split.ready.length) return;
    queueRef.current.push(...split.ready);
    void pump(id, gen, signal);
  };

  const release = async (gen: number) => {
    const session = micRef.current;
    if (!session) return;
    micRef.current = null;
    setMode('thinking');
    setPhase(voiceCopy.transcribing);
    const audio = session.stop();
    if (gen !== genRef.current) return;
    const signal = abortRef.current?.signal;
    if (!signal) return;
    let heard: SttResult;
    try { heard = await invoke<SttResult>('services:transcribe', audio.base64, 'recording.wav'); }
    catch (e) { setBanner(micMessage(e)); setMode('idle'); setPhase(''); return; }
    if (gen !== genRef.current || signal.aborted) return;
    if (!heard.ok) { setBanner(heard.error || voiceCopy.servicesSilent); setMode('idle'); setPhase(''); return; }
    const text = (heard.text ?? '').trim();
    const id = crypto.randomUUID();
    const turn: Turn = {
      id,
      you: text,
      reply: '',
      sttAudio: typeof heard.durationSeconds === 'number' ? heard.durationSeconds : null,
      sttTook: typeof heard.processingSeconds === 'number' ? heard.processingSeconds : null,
      ttsAudio: null,
      ttsTook: null,
      timings: null,
      error: '',
      done: !text,
    };
    setTurns((current) => [...current, turn]);
    if (!text) { setMode('idle'); setPhase(''); return; }
    const model = pickChatModel(downloaded.map((recipe) => recipe.id), router?.loaded ?? []);
    if (!model) { patchTurn(id, { error: voiceCopy.noModel, done: true }); setMode('idle'); setPhase(''); return; }
    setPhase(voiceCopy.thinking);
    spokenRef.current = 0;
    const prior = turnsRef.current.filter((item) => item.id !== id && item.you && item.reply).flatMap((item) => [
      { role: 'user', content: item.you },
      { role: 'assistant', content: item.reply },
    ]);
    try {
      const result = await streamChat({
        port: settings.routerPort || 9930,
        model,
        messages: [...prior, { role: 'user', content: text }],
        signal,
        onText: (full) => {
          if (gen !== genRef.current) return;
          patchTurn(id, { reply: full });
          feedSpeech(id, full, false, gen, signal);
        },
      });
      if (gen !== genRef.current) return;
      patchTurn(id, { reply: result.text, timings: result.timings, done: true });
      feedSpeech(id, result.text, true, gen, signal);
      await pumpRef.current;
    } catch (e) {
      if (signal.aborted || gen !== genRef.current) return;
      patchTurn(id, { error: voiceCopy.chatFailed(e instanceof Error ? e.message : String(e)), done: true });
    } finally {
      if (gen === genRef.current && !holdingRef.current) { setMode('idle'); setPhase(''); levelRef.current = 0; }
    }
  };

  const listen = async (gen: number) => {
    try {
      const ctx = ensureCtx();
      const session = await openMic(ctx, levelRef, binsRef);
      if (gen !== genRef.current) { session.stop(); return; }
      micRef.current = session;
      if (!holdingRef.current) await release(gen);
    } catch (e) {
      holdingRef.current = false;
      setMode('idle');
      setPhase('');
      setBanner(micMessage(e));
    }
  };

  const startHold = () => {
    if (holdingRef.current || blockedRef.current) return;
    genRef.current += 1;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    queueRef.current = [];
    spokenRef.current = 0;
    const leftover = micRef.current;
    micRef.current = null;
    leftover?.stop();
    holdingRef.current = true;
    setBanner('');
    setMode('listening');
    setPhase(voiceCopy.listening);
    try { ensureCtx(); } catch (e) { holdingRef.current = false; setMode('idle'); setPhase(''); setBanner(micMessage(e)); return; }
    void listen(genRef.current);
  };

  const stopHold = () => {
    if (!holdingRef.current) return;
    holdingRef.current = false;
    const gen = genRef.current;
    if (micRef.current) void release(gen);
  };

  startRef.current = startHold;
  stopRef.current = stopHold;

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.repeat || blockedRef.current || typingTarget(event.target)) return;
      event.preventDefault();
      startRef.current();
    };
    const up = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || !holdingRef.current) return;
      event.preventDefault();
      stopRef.current();
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  useEffect(() => () => {
    genRef.current += 1;
    abortRef.current?.abort();
    micRef.current?.stop();
    void audioRef.current?.close().catch(() => undefined);
  }, []);

  const phaseLabel = phase || (mode === 'listening' ? voiceCopy.listening : '');

  return (
    <div className="voice-assistant">
      <div className="voice-stage">
        <Orb mode={mode} levelRef={levelRef} binsRef={binsRef} />
        <p className="voice-live" role="status" aria-live="polite">{phaseLabel}</p>
        {preview ? <p>{voiceCopy.assistantPreview}</p> : (
          <>
            {!servicesUp && health !== null && <p className="warn">{voiceCopy.servicesDown}{health.error ? ` ${health.error}` : ''}</p>}
            {servicesUp && !routerUp && router !== null && <p className="warn">{voiceCopy.routerDown}</p>}
            {servicesUp && routerUp && !modelId && <p className="warn">{voiceCopy.noModel}</p>}
            {modelId && <p className="muted">{voiceCopy.modelLine(modelId)} {voiceCopy.slowFirst}</p>}
          </>
        )}
        <div className="row">
          {preview ? null : health && !servicesUp && (
            <Button variant="primary" onClick={() => run('services-start', async () => { await invoke('script:run', 'Start-AI-Services.ps1', []); refresh(); }, { log: true })}>{voiceCopy.startServices}</Button>
          )}
          {!preview && servicesUp && router && !routerUp && (
            <Button variant="primary" onClick={() => run('router-start', async () => { await invoke('script:run', 'Start-Local-Models.ps1', []); refresh(); }, { log: true })}>{voiceCopy.startRouter}</Button>
          )}
          {!preview && servicesUp && routerUp && !modelId && (
            <Button variant="primary" onClick={() => go('models')}>{voiceCopy.noModelAction}</Button>
          )}
        </div>
        <Button
          variant="primary"
          className="voice-ptt"
          disabled={blocked}
          aria-pressed={mode === 'listening'}
          onPointerDown={(event) => {
            if (event.button !== 0 || blocked) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            startHold();
          }}
          onPointerUp={stopHold}
          onPointerCancel={stopHold}
          onKeyDown={(event) => { if (event.key === ' ') event.preventDefault(); }}
        >{mode === 'listening' ? voiceCopy.listening : voiceCopy.hold}</Button>
        <p className="fine muted">{voiceCopy.spaceHint} {voiceCopy.micHint}</p>
        {!preview && servicesUp && (
          <Field label={voiceCopy.voiceLabel}>
            <Select value={voice} disabled={!voices.length} onChange={(event) => setVoice(event.target.value)} aria-label={voiceCopy.voiceLabel}>
              {voices.length === 0 && <option value="">{voiceCopy.noVoices}</option>}
              {voices.map((item) => <option key={item} value={item}>{item}</option>)}
            </Select>
          </Field>
        )}
        {voiceNote && <p className="warn">{voiceNote}</p>}
        {banner && <p className="warn">{banner}</p>}
      </div>
      {turns.length > 0 && (
        <div className="voice-thread">
          {turns.map((turn) => {
            const heard = [turn.sttAudio !== null ? voiceCopy.heardFor(turn.sttAudio) : '', turn.sttTook !== null ? voiceCopy.wroteIn(turn.sttTook) : ''].filter(Boolean);
            const spoke = [turn.ttsAudio !== null ? voiceCopy.spokeFor(turn.ttsAudio) : '', turn.ttsTook !== null ? voiceCopy.spokeIn(turn.ttsTook) : ''].filter(Boolean);
            const speeds = timingPhrases(turn.timings);
            const bits = [...spoke, ...speeds];
            if (!speeds.length && turn.done && turn.reply) bits.push(voiceCopy.noSpeed);
            return (
              <Card key={turn.id} wide>
                <div className="voice-turn">
                  <div className="voice-bubble you"><b>{voiceCopy.you}</b><p>{turn.you ? <SafeText text={turn.you} /> : voiceCopy.noSpeech}</p>{heard.length > 0 && <p className="fine muted voice-meta">{heard.join(' · ')}</p>}</div>
                  {(turn.reply || turn.error) && (
                    <div className="voice-bubble"><b>{voiceCopy.reply}</b>{turn.reply && <p><SafeText text={turn.reply} /></p>}{turn.error && <p className="warn"><SafeText text={turn.error} /></p>}
                      {bits.length > 0 && <p className="fine muted voice-meta">{bits.join(' · ')}</p>}
                    </div>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
