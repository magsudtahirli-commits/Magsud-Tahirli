import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AiChatMessage,
  AiLaunchRequest,
  EvaluationResult,
} from '../types/market';
import { formatPrice } from '../engine/indicators';
import { resolveHoldingDuration } from '../engine/precisionFilter';
import { computeProjectedMove } from '../engine/orderExecution';
import { normalizeSymbol } from '../engine/universe';
import { safeReadJsonResponse } from '../engine/streamUtils';
import { asOfPayload, getAsOfMs } from '../engine/timeTravel';
import { chunkTextForSpeech, stripMarkdownForSpeech } from '../engine/voiceUtils';
import { useTimeTravel } from './TimeTravelPanel';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  Copy,
  MessageSquarePlus,
  Mic,
  MicOff,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';

interface AiExplainerViewProps {
  initialSymbol?: string;
  initialHoldDays?: number;
  availableEvaluations: EvaluationResult[];
  launchRequest?: AiLaunchRequest | null;
  onOpenAnalyzer?: (symbol: string, holdDays: number) => void;
  onEvaluationLoaded?: (ev: EvaluationResult, holdDays: number) => void;
  onUpdateTabMeta?: (title: string, symbol?: string, holdDays?: number) => void;
}

function buildCompactClientContext(ev: EvaluationResult, holdDays: number): Record<string, unknown> {
  const latestInd = ev.indicators?.[ev.indicators.length - 1];
  return {
    symbol: ev.symbol,
    name: ev.name,
    sector: ev.sector,
    industry: ev.industry,
    dataSource: ev.dataSource,
    holdDays,
    timeframe: ev.timeframe,
    tradeStyle: ev.tradeStyle,
    asOfLabel: ev.asOfLabel ?? null,
    price: ev.price,
    signal: ev.signal,
    score: ev.score,
    confidence: ev.confidence,
    grade: ev.grade,
    setupType: ev.setupType,
    regime: ev.regime,
    detailedRegime: ev.detailedRegime,
    adx: ev.adx,
    htfBias: ev.htfBias,
    rsi: Number.isFinite(ev.rsi) ? Number(ev.rsi.toFixed(2)) : ev.rsi,
    relVol: ev.relVol,
    vwap: ev.vwap,
    entryZone: ev.entryZone,
    takeProfit: ev.takeProfit,
    takeProfit2: ev.takeProfit2,
    tpPct: ev.tpPct,
    stopLoss: ev.stopLoss,
    slPct: ev.slPct,
    riskReward: ev.riskReward,
    probabilities: ev.probabilities
      ? {
          buyProbability: ev.probabilities.buyProbability,
          sellProbability: ev.probabilities.sellProbability,
          noTradeProbability: ev.probabilities.noTradeProbability,
          predictedDirection: ev.probabilities.predictedDirection,
          expectedMovePct: ev.probabilities.expectedMovePct,
          projectedPricePct: ev.probabilities.projectedPricePct,
          potentialMaxMovePct: ev.probabilities.potentialMaxMovePct,
          supportingEvidence: ev.probabilities.supportingEvidence?.slice(0, 5),
          conflictingEvidence: ev.probabilities.conflictingEvidence?.slice(0, 5),
        }
      : null,
    marketStructure: ev.marketStructure
      ? {
          swingTrend: ev.marketStructure.swingTrend,
          bos: ev.marketStructure.bos,
          choch: ev.marketStructure.choch,
          nearestSupport: ev.marketStructure.nearestSupport,
          nearestResistance: ev.marketStructure.nearestResistance,
          activeChartPattern: ev.marketStructure.activeChartPattern,
        }
      : null,
    backtest: ev.backtest
      ? {
          tradesCount: ev.backtest.tradesCount,
          winRate: ev.backtest.winRate,
          profitFactor: ev.backtest.profitFactor,
          expectancyPct: ev.backtest.expectancyPct,
        }
      : null,
    latestIndicators: latestInd
      ? {
          macd: latestInd.macd,
          macdSig: latestInd.macdSig,
          supertrendBull: latestInd.supertrendBull,
        }
      : null,
    newsSignal: ev.newsSignal
      ? {
          mode: ev.newsSignal.mode,
          hasNews: ev.newsSignal.hasNews,
          directNewsCount: ev.newsSignal.directNewsCount,
          catalystStrength: ev.newsSignal.catalystStrength,
          newsImpactLevel: ev.newsSignal.newsImpactLevel,
          reactionLabel: ev.newsSignal.reactionLabel,
          priceReactionPct: ev.newsSignal.priceReactionPct,
          newsBias: ev.newsSignal.newsBias,
          alignment: ev.newsSignal.alignment,
          technicalSignal: ev.newsSignal.technicalSignal,
          technicalScore: ev.newsSignal.technicalScore,
          combinedSignal: ev.newsSignal.combinedSignal,
          combinedScore: ev.newsSignal.combinedScore,
          newsScoreDelta: ev.newsSignal.newsScoreDelta,
          summary: ev.newsSignal.summary,
          topHeadlines: ev.newsSignal.catalysts.slice(0, 5).map((c) => ({
            title: c.title,
            publisher: c.publisher,
            catalystType: c.catalystType,
            sentiment: c.sentiment,
            publishedAtEt: c.publishedAtEt,
            link: c.link,
          })),
        }
      : null,
    reasons: ev.reasons?.slice(0, 8),
    warnings: ev.warnings?.slice(0, 5),
  };
}

function isSafeHttpLink(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokens = text.split(/(\[[^\]]+\]\(https?:\/\/[^\s)]+\)|\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((token, idx) => {
    if (token.startsWith('[') && token.endsWith(')')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
      if (linkMatch) {
        const safeUrl = isSafeHttpLink(linkMatch[2]);
        if (safeUrl) {
          return (
            <a
              key={idx}
              href={safeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-cyan-300 hover:text-cyan-200 underline underline-offset-2 decoration-cyan-500/50 break-words"
            >
              {linkMatch[1]}
            </a>
          );
        }
      }
    }
    if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>
      );
    }
    if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      return (
        <code
          key={idx}
          className="px-1 py-0.5 mx-0.5 rounded bg-[#131722] border border-[#2A2E39] text-cyan-300 font-mono text-[11px]"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{token}</React.Fragment>;
  });
}

const MarkdownContent: React.FC<{ content: string }> = ({ content }) => {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (
      trimmed.startsWith('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:|-]+\|/.test(lines[i + 1])
    ) {
      const parseRow = (rowLine: string) =>
        rowLine
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseRow(lines[i]));
        i++;
      }
      blocks.push(
        <div key={`tbl-${i}`} className="overflow-x-auto rounded border border-[#2A2E39] my-2">
          <table className="w-full text-left text-[11px] font-mono divide-y divide-[#2A2E39]">
            <thead className="bg-[#181C27] text-slate-300">
              <tr>
                {headers.map((h, hIdx) => (
                  <th key={hIdx} className="px-2.5 py-1.5 font-semibold whitespace-nowrap">
                    {renderInlineMarkdown(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#2A2E39] bg-[#181C27]">
              {rows.map((r, rIdx) => (
                <tr key={rIdx}>
                  {headers.map((_, cIdx) => (
                    <td key={cIdx} className="px-2.5 py-1.5 text-slate-300 tabular-nums">
                      {renderInlineMarkdown(r[cIdx] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      blocks.push(
        <div
          key={`h-${i}`}
          className={`font-semibold tracking-tight ${
            level <= 2 ? 'text-[13.5px] text-cyan-300 mt-3 mb-1' : 'text-[12.5px] mt-2 mb-0.5 text-slate-100'
          }`}
        >
          {renderInlineMarkdown(text)}
        </div>
      );
      i++;
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${i}`} className="border-[#2A2E39] my-2.5" />);
      i++;
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, '').trim());
        i++;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="list-disc pl-5 space-y-1 text-slate-200 my-1.5">
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInlineMarkdown(item)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, '').trim());
        i++;
      }
      blocks.push(
        <ol key={`ol-${i}`} className="list-decimal pl-5 space-y-1 text-slate-200 my-1.5">
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInlineMarkdown(item)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    const paraLines: string[] = [trimmed];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{1,4}\s+|[-*]\s+|\d+\.\s+|\||---+$)/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    blocks.push(
      <p key={`p-${i}`} className="leading-relaxed text-slate-200 my-1.5">
        {renderInlineMarkdown(paraLines.join(' '))}
      </p>
    );
  }

  return <div className="text-[13px] space-y-1">{blocks}</div>;
};

export const AiExplainerView: React.FC<AiExplainerViewProps> = ({
  initialSymbol,
  initialHoldDays,
  availableEvaluations,
  launchRequest,
  onOpenAnalyzer,
  onEvaluationLoaded,
  onUpdateTabMeta,
}) => {
  const [attachedEvaluation, setAttachedEvaluation] = useState<EvaluationResult | null>(() => {
    if (!initialSymbol) return null;
    const clean = initialSymbol.trim().toUpperCase();
    return availableEvaluations.find((e) => e.symbol === clean) || null;
  });
  const [attachedHoldDays, setAttachedHoldDays] = useState<number>(initialHoldDays ?? 14);
  const [loadingContext, setLoadingContext] = useState(false);

  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [streamingContent, setStreamingContent] = useState<string>('');
  const [thinkingPhase, setThinkingPhase] = useState<boolean>(false);
  const [thinkingStage, setThinkingStage] = useState<string>('Thinking...');
  const [promptInput, setPromptInput] = useState('');
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [autoSpeak, setAutoSpeak] = useState<boolean>(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [listening, setListening] = useState<boolean>(false);
  const [transcribing, setTranscribing] = useState<boolean>(false);
  const [micLevel, setMicLevel] = useState<number>(0);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [aiStatus, setAiStatus] = useState<{
    configured: boolean;
    model: string;
    liveFeed: boolean;
    wholeMarket?: boolean;
    universeCount?: number;
  } | null>(null);

  const timeTravel = useTimeTravel();
  const activeAsOfMs = getAsOfMs(timeTravel);
  const activeAsOfTz = timeTravel.timezone;

  const chatAbortRef = useRef<AbortController | null>(null);
  const contextAbortRef = useRef<AbortController | null>(null);
  const lastLaunchNonceRef = useRef<number>(0);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const recognitionRef = useRef<any>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const levelRafRef = useRef<number | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const speechTokenRef = useRef<number>(0);
  const autoSpeakRef = useRef<boolean>(false);
  const sendMessageRef = useRef<((q: string) => Promise<void>) | null>(null);
  const voiceTranscriptRef = useRef<string>('');
  const voiceInterimRef = useRef<string>('');
  const voiceBaseInputRef = useRef<string>('');
  const heardAudioRef = useRef<boolean>(false);
  const lastSoundAtRef = useRef<number>(0);
  const maxListenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shouldTranscribeOnStopRef = useRef<boolean>(true);
  const lastInputWasVoiceRef = useRef<boolean>(false);
  const preferredVoiceRef = useRef<SpeechSynthesisVoice | null>(null);

  useEffect(() => {
    autoSpeakRef.current = autoSpeak;
  }, [autoSpeak]);

  const stopSpeaking = useCallback(() => {
    speechTokenRef.current += 1;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore speech synthesis cancellation errors
      }
    }
    setSpeakingId(null);
  }, []);

  const cleanupAudioHardware = useCallback(() => {
    if (maxListenTimerRef.current) {
      clearTimeout(maxListenTimerRef.current);
      maxListenTimerRef.current = null;
    }
    if (levelRafRef.current !== null) {
      cancelAnimationFrame(levelRafRef.current);
      levelRafRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      mediaStreamRef.current = null;
    }
    setMicLevel(0);
  }, []);

  const stopListening = useCallback(
    (discardAudio = false) => {
      shouldTranscribeOnStopRef.current = !discardAudio;
      const rec = recognitionRef.current;
      recognitionRef.current = null;
      if (rec) {
        try {
          rec.onresult = null;
          rec.onerror = null;
          rec.onend = null;
          rec.stop();
        } catch {
          // ignore stop errors
        }
      }
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          mediaRecorderRef.current = null;
          cleanupAudioHardware();
          setListening(false);
        }
      } else {
        mediaRecorderRef.current = null;
        cleanupAudioHardware();
        setListening(false);
      }
    },
    [cleanupAudioHardware]
  );

  const pickPreferredVoice = useCallback((): SpeechSynthesisVoice | null => {
    if (preferredVoiceRef.current) return preferredVoiceRef.current;
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
    const voices = window.speechSynthesis.getVoices();
    if (!voices || voices.length === 0) return null;
    const preferredNames = [
      'Google US English',
      'Samantha',
      'Microsoft Aria',
      'Microsoft Jenny',
      'Microsoft Guy',
      'Aaron',
      'Alex',
    ];
    for (const target of preferredNames) {
      const match = voices.find((v) => v.name.toLowerCase().includes(target.toLowerCase()));
      if (match) {
        preferredVoiceRef.current = match;
        return match;
      }
    }
    const fallback =
      voices.find((v) => v.lang.toLowerCase() === 'en-us') ||
      voices.find((v) => v.lang.toLowerCase().startsWith('en')) ||
      voices[0] ||
      null;
    preferredVoiceRef.current = fallback;
    return fallback;
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const refresh = () => {
      preferredVoiceRef.current = null;
      pickPreferredVoice();
    };
    refresh();
    window.speechSynthesis.addEventListener?.('voiceschanged', refresh);
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', refresh);
    };
  }, [pickPreferredVoice]);

  const speakText = useCallback(
    (msgId: string, rawContent: string) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        setVoiceNotice('Voice playback is not supported in this browser.');
        return;
      }
      const cleaned = stripMarkdownForSpeech(rawContent);
      if (!cleaned) return;

      stopSpeaking();
      setVoiceNotice(null);

      const chunks = chunkTextForSpeech(cleaned, 220);
      if (chunks.length === 0) return;

      const token = speechTokenRef.current;
      const voice = pickPreferredVoice();
      setSpeakingId(msgId);

      const speakChunk = (idx: number) => {
        if (token !== speechTokenRef.current) return;
        if (idx >= chunks.length) {
          setSpeakingId(null);
          return;
        }
        try {
          const utt = new SpeechSynthesisUtterance(chunks[idx]);
          utt.lang = voice?.lang || 'en-US';
          if (voice) utt.voice = voice;
          utt.rate = 1.02;
          utt.pitch = 1.0;
          utt.onend = () => speakChunk(idx + 1);
          utt.onerror = () => {
            if (token === speechTokenRef.current) setSpeakingId(null);
          };
          window.speechSynthesis.speak(utt);
        } catch {
          if (token === speechTokenRef.current) setSpeakingId(null);
        }
      };

      try {
        window.speechSynthesis.cancel();
        window.speechSynthesis.resume?.();
      } catch {
        // ignore
      }
      speakChunk(0);
    },
    [pickPreferredVoice, stopSpeaking]
  );

  const finishWithTranscript = useCallback(
    (rawSpoken: string) => {
      const cleaned = rawSpoken.trim();
      if (!cleaned) {
        setVoiceNotice('No speech heard. Speak closer to your mic and try again.');
        return;
      }
      const merged = `${voiceBaseInputRef.current}${cleaned}`.trim();
      setPromptInput(merged);
      setVoiceNotice(null);
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
        textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 140)}px`;
      }
      if (autoSpeakRef.current && merged && !sending) {
        lastInputWasVoiceRef.current = true;
        void sendMessageRef.current?.(merged);
      } else if (merged) {
        // Remember this input originated from voice so the reply is spoken aloud automatically
        lastInputWasVoiceRef.current = true;
      }
    },
    [sending]
  );

  const transcribeAudioBlob = useCallback(
    async (blob: Blob, mimeType: string, fallbackText = '') => {
      if (!blob || blob.size < 400) {
        if (fallbackText) {
          finishWithTranscript(fallbackText);
        } else {
          setVoiceNotice('No speech heard. Tap the mic, speak clearly, then tap Done.');
        }
        return;
      }
      setTranscribing(true);
      setVoiceNotice(null);
      try {
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => {
            const res = typeof reader.result === 'string' ? reader.result : '';
            const commaIdx = res.indexOf(',');
            resolve(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
          };
          reader.onerror = () => reject(new Error('Failed to read recorded audio.'));
          reader.readAsDataURL(blob);
        });
        const resp = await fetch('/api/ai/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64: base64,
            mimeType,
            hint: attachedEvaluation?.symbol || '',
          }),
        });
        const data = await resp.json().catch(() => null);
        if (!resp.ok) {
          if (fallbackText) {
            finishWithTranscript(fallbackText);
          } else {
            setVoiceNotice(data?.error || 'Could not transcribe voice audio.');
          }
          return;
        }
        const text = typeof data?.text === 'string' ? data.text.trim() : '';
        finishWithTranscript(text || fallbackText);
      } catch {
        if (fallbackText) {
          finishWithTranscript(fallbackText);
        } else {
          setVoiceNotice('Voice transcription failed. Check your connection and try again.');
        }
      } finally {
        setTranscribing(false);
      }
    },
    [attachedEvaluation?.symbol, finishWithTranscript]
  );

  const toggleVoiceInput = useCallback(async () => {
    if (listening) {
      stopListening(false);
      return;
    }
    if (transcribing || sending) return;
    if (typeof window === 'undefined') return;

    stopSpeaking();
    setVoiceNotice(null);
    voiceBaseInputRef.current = promptInput.trim() ? `${promptInput.trim()} ` : '';
    voiceTranscriptRef.current = '';
    voiceInterimRef.current = '';
    audioChunksRef.current = [];
    heardAudioRef.current = false;
    shouldTranscribeOnStopRef.current = true;

    let stream: MediaStream | null = null;
    try {
      if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      }
    } catch (err: any) {
      const name = String(err?.name || '');
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setVoiceNotice(
          'Microphone permission is blocked. Click the lock/mic icon in your browser address bar to allow microphone access.'
        );
        return;
      }
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setVoiceNotice('No microphone detected on this device.');
        return;
      }
      // Fall back to SpeechRecognition only if getUserMedia threw another error
    }

    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

    if (!stream && !SpeechRec) {
      setVoiceNotice('Microphone listening is not supported in this browser.');
      return;
    }

    setListening(true);

    // 1. Live Web Audio level monitor + smart silence detection
    if (stream) {
      mediaStreamRef.current = stream;
      try {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx) {
          const audioCtx = new AudioCtx();
          audioCtxRef.current = audioCtx;
          const source = audioCtx.createMediaStreamSource(stream);
          const analyser = audioCtx.createAnalyser();
          analyser.fftSize = 256;
          analyser.smoothingTimeConstant = 0.65;
          source.connect(analyser);
          const dataArray = new Uint8Array(analyser.frequencyBinCount);
          const startedAt = Date.now();
          lastSoundAtRef.current = startedAt;

          const tick = () => {
            if (!mediaStreamRef.current) return;
            analyser.getByteFrequencyData(dataArray);
            let sum = 0;
            for (let i = 0; i < dataArray.length; i++) sum += dataArray[i];
            const avg = sum / Math.max(dataArray.length, 1);
            const norm = Math.min(1, avg / 55);
            setMicLevel(norm);

            const now = Date.now();
            if (avg > 14) {
              heardAudioRef.current = true;
              lastSoundAtRef.current = now;
            }
            // Auto-stop after 2.1s of silence once the user has spoken (hands-free mode)
            if (
              autoSpeakRef.current &&
              heardAudioRef.current &&
              now - startedAt > 1200 &&
              now - lastSoundAtRef.current > 2100
            ) {
              stopListening(false);
              return;
            }
            levelRafRef.current = requestAnimationFrame(tick);
          };
          levelRafRef.current = requestAnimationFrame(tick);
        }
      } catch {
        // Non-fatal: continue recording without level meter
      }

      // 2. Reliable MediaRecorder capture for server-side Gemini transcription fallback
      if (typeof MediaRecorder !== 'undefined') {
        try {
          const candidateMimes = [
            'audio/webm;codecs=opus',
            'audio/webm',
            'audio/mp4',
            'audio/ogg;codecs=opus',
            'audio/ogg',
          ];
          const chosenMime = candidateMimes.find(
            (m) => typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(m)
          );
          const recorder = chosenMime
            ? new MediaRecorder(stream, { mimeType: chosenMime, audioBitsPerSecond: 128000 })
            : new MediaRecorder(stream, { audioBitsPerSecond: 128000 });
          const finalMime = recorder.mimeType || chosenMime || 'audio/webm';

          recorder.ondataavailable = (evt) => {
            if (evt.data && evt.data.size > 0) {
              audioChunksRef.current.push(evt.data);
            }
          };

          recorder.onstop = () => {
            const chunks = audioChunksRef.current.slice();
            audioChunksRef.current = [];
            const shouldProcess = shouldTranscribeOnStopRef.current;
            mediaRecorderRef.current = null;
            cleanupAudioHardware();
            setListening(false);

            if (!shouldProcess) return;

            const srText = `${voiceTranscriptRef.current} ${voiceInterimRef.current}`.trim();
            voiceTranscriptRef.current = '';
            voiceInterimRef.current = '';

            // Always prefer high-accuracy Gemini transcription for ticker/finance accuracy,
            // falling back to live SpeechRecognition captions only if audio capture is empty/unavailable.
            const blob = new Blob(chunks, { type: finalMime });
            if (blob.size >= 400) {
              void transcribeAudioBlob(blob, finalMime, srText);
            } else if (srText) {
              finishWithTranscript(srText);
            } else {
              setVoiceNotice('No speech heard. Tap the mic, speak clearly, then tap Done.');
            }
          };

          mediaRecorderRef.current = recorder;
          recorder.start(250);
          // Safety cap: stop automatically after 45 seconds
          maxListenTimerRef.current = setTimeout(() => {
            stopListening(false);
          }, 45_000);
        } catch {
          // If MediaRecorder fails, still let SpeechRecognition handle live transcription
        }
      }
    }

    // 3. Parallel Web SpeechRecognition for instant live captions when supported
    if (SpeechRec) {
      try {
        const rec = new SpeechRec();
        rec.lang = 'en-US';
        rec.continuous = true;
        rec.interimResults = true;
        rec.maxAlternatives = 1;

        rec.onresult = (event: any) => {
          let finalSeg = '';
          let interimSeg = '';
          for (let i = 0; i < event.results.length; i++) {
            const res = event.results[i];
            const text = String(res?.[0]?.transcript || '');
            if (res.isFinal) finalSeg += text + ' ';
            else interimSeg += text;
          }
          voiceTranscriptRef.current = finalSeg.trim();
          voiceInterimRef.current = interimSeg.trim();
          const combined = `${voiceBaseInputRef.current}${finalSeg}${interimSeg}`.trimStart();
          setPromptInput(combined);
          if (textareaRef.current) {
            textareaRef.current.style.height = 'auto';
            textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 140)}px`;
          }
        };

        rec.onerror = () => {
          // Do not abort MediaRecorder when SpeechRecognition fails inside iframes/browsers
          recognitionRef.current = null;
        };

        rec.onend = () => {
          recognitionRef.current = null;
          // If there is no MediaRecorder running, finalize from SpeechRecognition text
          if (!mediaRecorderRef.current) {
            const srText = `${voiceTranscriptRef.current} ${voiceInterimRef.current}`.trim();
            voiceTranscriptRef.current = '';
            voiceInterimRef.current = '';
            cleanupAudioHardware();
            setListening(false);
            if (shouldTranscribeOnStopRef.current && srText) {
              finishWithTranscript(srText);
            }
          }
        };

        recognitionRef.current = rec;
        rec.start();
      } catch {
        recognitionRef.current = null;
      }
    }
  }, [
    cleanupAudioHardware,
    finishWithTranscript,
    listening,
    promptInput,
    sending,
    stopListening,
    stopSpeaking,
    transcribeAudioBlob,
    transcribing,
  ]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/ai/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data && typeof data.configured === 'boolean') {
          setAiStatus({
            configured: data.configured,
            model: String(data.model || 'gemma-4-31b-it'),
            liveFeed: Boolean(data.liveFeed),
            wholeMarket: Boolean(data.wholeMarket),
            universeCount: typeof data.universeCount === 'number' ? data.universeCount : undefined,
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    return () => {
      chatAbortRef.current?.abort();
      contextAbortRef.current?.abort();
      stopSpeaking();
      stopListening(true);
    };
  }, [stopListening, stopSpeaking]);

  useEffect(() => {
    if (messages.length > 0 || sending || streamingContent) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages.length, sending, streamingContent]);

  const loadTickerContext = useCallback(
    async (rawSym: string, daysVal: number): Promise<EvaluationResult | null> => {
      const clean = normalizeSymbol(rawSym, 'stocks');
      const horizon = resolveHoldingDuration(daysVal);
      const ttPayload = asOfPayload(timeTravel);

      contextAbortRef.current?.abort();
      const controller = new AbortController();
      contextAbortRef.current = controller;

      setLoadingContext(true);
      try {
        const params = new URLSearchParams({
          symbol: clean,
          market: 'stocks',
          days: String(horizon.holdDays),
        });
        if (ttPayload.asOf != null) {
          params.set('asOf', String(ttPayload.asOf));
          params.set('asOfTimezone', ttPayload.asOfTimezone);
        }
        const res = await fetch(`/api/analyze?${params.toString()}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted || !res.ok) return null;

        const json = await safeReadJsonResponse<{ evaluation?: EvaluationResult }>(res);
        if (!json?.evaluation) return null;
        setAttachedEvaluation(json.evaluation);
        setAttachedHoldDays(horizon.holdDays);
        onEvaluationLoaded?.(json.evaluation, horizon.holdDays);
        onUpdateTabMeta?.(`AI · ${json.evaluation.symbol}`, json.evaluation.symbol, horizon.holdDays);
        return json.evaluation;
      } catch {
        return null;
      } finally {
        if (contextAbortRef.current === controller) {
          setLoadingContext(false);
        }
      }
    },
    [onEvaluationLoaded, onUpdateTabMeta, timeTravel]
  );

  const sendMessage = useCallback(
    async (
      questionText: string,
      overrideEval?: EvaluationResult | null,
      overrideHoldDays?: number,
      resetHistory = false
    ) => {
      const trimmed = questionText.trim();
      if (!trimmed || (sending && !resetHistory)) return;

      const targetEval = overrideEval !== undefined ? overrideEval : attachedEvaluation;
      const targetHoldDays = overrideHoldDays ?? attachedHoldDays;

      const userMsg: AiChatMessage = {
        id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        role: 'user',
        content: trimmed,
        timestamp: Date.now(),
      };

      const baseHistory = resetHistory ? [] : messages;
      const nextThread = [...baseHistory, userMsg].slice(-18);

      setMessages(nextThread);
      setPromptInput('');
      setChatError(null);
      setStreamingContent('');
      setThinkingPhase(true);
      setThinkingStage('Thinking...');
      setSending(true);

      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }

      chatAbortRef.current?.abort();
      const controller = new AbortController();
      chatAbortRef.current = controller;

      let accumulated = '';
      let activeModel = aiStatus?.model || 'gemma-4-31b-it';

      const payloadBody = JSON.stringify({
        symbol: targetEval?.symbol,
        holdDays: targetEval ? targetHoldDays : undefined,
        asOf: activeAsOfMs,
        asOfTimezone: activeAsOfTz,
        signalContext: targetEval
          ? buildCompactClientContext(targetEval, targetHoldDays)
          : undefined,
        messages: nextThread.map((m) => ({
          role: m.role,
          content: m.content,
        })),
      });

      try {
        const res = await fetch('/api/ai/explain/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: payloadBody,
        });

        let streamErrorMsg: string | null = null;
        const contentType = res.headers.get('content-type') || '';

        if (res.ok && res.body && !contentType.includes('text/html')) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let streamDone = false;

          const handleEvent = (event: any) => {
            if (!event || typeof event !== 'object') return;
            if (event.type === 'meta' && event.model) {
              activeModel = String(event.model);
            } else if (event.type === 'thinking') {
              if (!accumulated) {
                setThinkingPhase(true);
                if (typeof event.stage === 'string' && event.stage.trim()) {
                  setThinkingStage(event.stage.trim());
                }
              }
            } else if (event.type === 'delta' && typeof event.content === 'string') {
              accumulated += event.content;
              setThinkingPhase(false);
              setStreamingContent(accumulated);
            } else if (event.type === 'done') {
              if (event.model) activeModel = String(event.model);
              if (typeof event.content === 'string' && event.content.trim()) {
                accumulated = event.content.trim();
              }
              streamDone = true;
            } else if (event.type === 'error') {
              streamErrorMsg = String(event.error || 'AI request failed.');
            } else if (typeof event.reply === 'string' && event.reply.trim()) {
              // Handle plain JSON response if proxy converted stream
              accumulated = event.reply.trim();
              if (event.model) activeModel = String(event.model);
              streamDone = true;
            }
          };

          while (!streamDone) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
              const cleaned = line.trim();
              if (!cleaned) continue;
              try {
                handleEvent(JSON.parse(cleaned));
              } catch {
                // ignore malformed partial chunk
              }
              if (streamErrorMsg) break;
            }
            if (streamErrorMsg) break;
          }

          if (!streamErrorMsg && buffer.trim()) {
            try {
              handleEvent(JSON.parse(buffer.trim()));
            } catch {
              // ignore incomplete tail
            }
          }

          if (streamErrorMsg) {
            throw new Error(streamErrorMsg);
          }
        } else if (!res.ok) {
          const errJson = await safeReadJsonResponse<{ error?: string }>(res).catch(() => null);
          if (errJson?.error && res.status !== 404) {
            throw new Error(errJson.error);
          }
        }

        // Automatic fallback to non-streaming /api/ai/explain if stream yielded no text (e.g. proxy buffering or old route)
        if (!accumulated.trim() && !controller.signal.aborted) {
          const fallbackRes = await fetch('/api/ai/explain', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: payloadBody,
          });
          const fallbackData = await safeReadJsonResponse<{
            reply?: string;
            model?: string;
            error?: string;
          }>(fallbackRes).catch(() => null);

          if (!fallbackRes.ok) {
            throw new Error(
              fallbackData?.error || `AI request failed (HTTP ${fallbackRes.status}).`
            );
          }
          if (fallbackData?.reply?.trim()) {
            accumulated = fallbackData.reply.trim();
            if (fallbackData.model) {
              activeModel = String(fallbackData.model);
            }
          }
        }

        if (!accumulated.trim()) {
          throw new Error('AI could not generate a reply for that message. Please try again.');
        }

        const assistantMsg: AiChatMessage = {
          id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          role: 'assistant',
          content: accumulated.trim(),
          model: activeModel,
          timestamp: Date.now(),
        };
        setMessages((prev) => [...prev, assistantMsg]);
        setStreamingContent('');
        const shouldSpeak = autoSpeakRef.current || lastInputWasVoiceRef.current;
        lastInputWasVoiceRef.current = false;
        if (shouldSpeak) {
          speakText(assistantMsg.id, assistantMsg.content);
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || controller.signal.aborted) {
          if (accumulated.trim()) {
            setMessages((prev) => [
              ...prev,
              {
                id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                role: 'assistant',
                content: accumulated.trim(),
                model: activeModel,
                timestamp: Date.now(),
              },
            ]);
          }
          setStreamingContent('');
          return;
        }
        setStreamingContent('');
        setChatError(err?.message || 'Failed to get AI response.');
      } finally {
        if (chatAbortRef.current === controller) {
          setSending(false);
          setThinkingPhase(false);
        }
      }
    },
    [
      activeAsOfMs,
      activeAsOfTz,
      aiStatus?.model,
      attachedEvaluation,
      attachedHoldDays,
      messages,
      sending,
      speakText,
    ]
  );

  useEffect(() => {
    sendMessageRef.current = async (q: string) => {
      await sendMessage(q);
    };
  }, [sendMessage]);

  // Handle deep-link launches from Analyzer or Screener ("Ask AI")
  useEffect(() => {
    if (!launchRequest || launchRequest.nonce === lastLaunchNonceRef.current) return;
    lastLaunchNonceRef.current = launchRequest.nonce;

    const cleanSym = normalizeSymbol(launchRequest.symbol, 'stocks');
    const horizon = resolveHoldingDuration(launchRequest.holdDays);
    setAttachedHoldDays(horizon.holdDays);
    setChatError(null);
    onUpdateTabMeta?.(`AI · ${cleanSym}`, cleanSym, horizon.holdDays);

    if (launchRequest.evaluation) {
      setAttachedEvaluation(launchRequest.evaluation);
      const prompt =
        launchRequest.initialPrompt ||
        `Break down ${cleanSym}'s ${launchRequest.evaluation.signal} signal (${launchRequest.evaluation.confidence}% conf, Grade ${launchRequest.evaluation.grade}) — key drivers, targets, and risks.`;
      void sendMessage(prompt, launchRequest.evaluation, horizon.holdDays, true);
    } else {
      void (async () => {
        const ev = await loadTickerContext(cleanSym, horizon.holdDays);
        const prompt =
          launchRequest.initialPrompt ||
          (ev
            ? `Break down ${cleanSym}'s ${ev.signal} signal (${ev.confidence}% conf, Grade ${ev.grade}) — key drivers, targets, and risks.`
            : `Explain the current setup, technical levels, and key risks for $${cleanSym}.`);
        await sendMessage(prompt, ev, horizon.holdDays, true);
      })();
    }
  }, [launchRequest, loadTickerContext, onUpdateTabMeta, sendMessage]);

  const projectedMove = useMemo(() => {
    if (!attachedEvaluation) return null;
    return computeProjectedMove({
      signal: attachedEvaluation.signal,
      price: attachedEvaluation.price,
      tpPct: attachedEvaluation.tpPct,
      tp2Pct: attachedEvaluation.tp2Pct,
      expectedMovePct: attachedEvaluation.probabilities?.expectedMovePct,
      projectedPricePct: attachedEvaluation.probabilities?.projectedPricePct,
      potentialMaxMovePct: attachedEvaluation.probabilities?.potentialMaxMovePct,
    });
  }, [attachedEvaluation]);

  const starterPrompts = useMemo(() => {
    if (!attachedEvaluation) {
      return [
        'What are the top gainers, losers, and most active stocks in the US market right now?',
        'Find top Strong Buy semiconductor stocks under $150 right now',
        'How many Finance, Energy, and ETF securities are in the market and which are largest?',
        'Compare NVDA vs AMD vs AVGO vs TSM setups, targets, and news catalysts',
        'Give me the signal, fundamentals, and live news on Duolingo',
      ];
    }
    const sym = attachedEvaluation.symbol;
    const projText =
      projectedMove && projectedMove.projectedPrice != null
        ? `${formatPrice(projectedMove.projectedPrice)} (${projectedMove.headline})`
        : projectedMove?.headline || 'the target';
    return [
      `React to the latest news & catalysts on ${sym} and how they shift the signal`,
      `Why is ${sym} rated ${attachedEvaluation.signal}?`,
      `Break down ${sym}'s target ${projText} and stop-loss`,
      `Compare the bullish vs bearish evidence for ${sym}`,
      `What if ${sym} drops breaking news or cuts guidance—what levels matter?`,
    ];
  }, [attachedEvaluation, projectedMove]);

  const handleStop = () => {
    chatAbortRef.current?.abort();
    stopSpeaking();
    stopListening();
  };

  const handleNewChat = () => {
    chatAbortRef.current?.abort();
    stopSpeaking();
    stopListening();
    setMessages([]);
    setStreamingContent('');
    setThinkingPhase(false);
    setChatError(null);
    setVoiceNotice(null);
    setSending(false);
  };

  const handleDetachStock = () => {
    setAttachedEvaluation(null);
    onUpdateTabMeta?.('AI Chat', undefined, undefined);
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="w-full max-w-4xl mx-auto min-w-0 flex flex-col h-[calc(100vh-132px)] min-h-[540px] bg-[#1E222D] border border-[#2A2E39] rounded-xl overflow-hidden">
      {/* Sleek TradingView-style Chat Header */}
      <div className="px-4 py-2.5 border-b border-[#2A2E39] bg-[#181C27] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-6 h-6 rounded-md bg-[#2962FF] flex items-center justify-center shrink-0">
            <Sparkles className="w-3.5 h-3.5 text-white" />
          </div>
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-[13px] font-semibold text-[#F0F3FA] tracking-tight whitespace-nowrap">
              Maqsud AI
            </h2>
            {aiStatus && !aiStatus.configured ? (
              <span className="text-[11px] text-[#F59E0B] whitespace-nowrap">
                · API key missing
              </span>
            ) : aiStatus?.configured && aiStatus.liveFeed ? (
              <span className="text-[11px] text-[#868993] hidden sm:inline whitespace-nowrap">
                ·{' '}
                {aiStatus.universeCount && aiStatus.universeCount > 1000
                  ? `${Math.floor(aiStatus.universeCount / 1000)}k+ US stocks & live news`
                  : 'Whole market & live news'}
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {attachedEvaluation && onOpenAnalyzer && (
            <button
              type="button"
              onClick={() => onOpenAnalyzer(attachedEvaluation.symbol, attachedHoldDays)}
              className="px-2.5 py-1.5 bg-[#1E222D] hover:bg-[#2A2E39] border border-[#363A45] rounded-md text-[11px] font-medium text-[#D1D4DC] inline-flex items-center gap-1 transition-colors whitespace-nowrap cursor-pointer"
              title={`Open ${attachedEvaluation.symbol} chart`}
            >
              <span>{attachedEvaluation.symbol} Chart</span>
              <ArrowUpRight className="w-3 h-3 text-[#2962FF]" />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const next = !autoSpeak;
              setAutoSpeak(next);
              setVoiceNotice(null);
              if (!next) stopSpeaking();
            }}
            className={`px-2.5 py-1.5 border rounded-md text-[11px] font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
              autoSpeak
                ? 'bg-[#2962FF]/20 border-[#2962FF]/60 text-[#F0F3FA]'
                : 'bg-[#1E222D] hover:bg-[#2A2E39] border-[#363A45] text-[#B2B5BE]'
            }`}
            title={
              autoSpeak
                ? 'Hands-free voice mode ON (auto-send + spoken replies).'
                : 'Turn on hands-free voice replies'
            }
          >
            {autoSpeak ? (
              <Volume2 className="w-3.5 h-3.5 text-[#2962FF]" />
            ) : (
              <VolumeX className="w-3.5 h-3.5 text-[#868993]" />
            )}
            <span>{autoSpeak ? 'Voice On' : 'Voice'}</span>
          </button>
          <button
            type="button"
            onClick={handleNewChat}
            className="px-2.5 py-1.5 bg-[#1E222D] hover:bg-[#2A2E39] border border-[#363A45] rounded-md text-[11px] font-medium text-[#D1D4DC] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
            title="Start a new chat"
          >
            <MessageSquarePlus className="w-3.5 h-3.5 text-[#089981]" />
            <span>New Chat</span>
          </button>
        </div>
      </div>

      {/* Optional attached stock context pill (only shown when explicitly launched or attached) */}
      {(attachedEvaluation || loadingContext) && (
        <div className="px-3.5 py-1.5 bg-[#181C27] border-b border-[#2A2E39] flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-mono shrink-0">
          {loadingContext && !attachedEvaluation ? (
            <span className="text-cyan-300 inline-flex items-center gap-1.5">
              <RefreshCw className="w-3 h-3 animate-spin" />
              Loading live stock telemetry...
            </span>
          ) : attachedEvaluation ? (
            <>
              <div className="flex flex-wrap items-center gap-2 text-slate-300">
                <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-semibold">
                  {attachedEvaluation.symbol}
                </span>
                <span>{formatPrice(attachedEvaluation.price)}</span>
                <span className="text-slate-500">·</span>
                <span className="text-slate-200">{attachedEvaluation.signal}</span>
                <span className="text-slate-500">·</span>
                <span>
                  {attachedEvaluation.confidence}% ({attachedEvaluation.grade})
                </span>
                {projectedMove && (
                  <>
                    <span className="text-slate-500">·</span>
                    <span
                      className={
                        projectedMove.direction === 'UP'
                          ? 'text-emerald-400'
                          : projectedMove.direction === 'DOWN'
                          ? 'text-rose-400'
                          : 'text-amber-300'
                      }
                    >
                      Proj {projectedMove.headline}
                    </span>
                  </>
                )}
                {attachedEvaluation.newsSignal?.hasNews && (
                  <>
                    <span className="text-slate-500">·</span>
                    <span
                      className={
                        attachedEvaluation.newsSignal.alignment === 'NEWS_CATALYST_OVERRIDE'
                          ? 'text-amber-300'
                          : 'text-cyan-300'
                      }
                    >
                      {attachedEvaluation.newsSignal.reactionLabel ||
                        `News: ${attachedEvaluation.newsSignal.newsBias}`}
                    </span>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={handleDetachStock}
                className="text-slate-400 hover:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                title="Clear attached stock context"
              >
                <X className="w-3 h-3" />
                <span>Detach</span>
              </button>
            </>
          ) : null}
        </div>
      )}

      {/* Scrollable Chat Conversation Area */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3.5 sm:px-5 py-4 flex flex-col gap-4">
        {messages.length === 0 && !sending ? (
          <div className="my-auto py-6 flex flex-col items-center text-center gap-4">
            <div className="w-10 h-10 rounded-full bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center">
              <Sparkles className="w-5 h-5 text-cyan-400" />
            </div>
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-slate-100">
                {attachedEvaluation
                  ? `Ask anything about ${attachedEvaluation.symbol}`
                  : 'What can I help you with?'}
              </h3>
              <p className="text-xs text-slate-400 max-w-md">
                {attachedEvaluation
                  ? `${attachedEvaluation.symbol} live signal data is attached—or detach it above to ask about anything else.`
                  : `Live access to ${
                      aiStatus?.universeCount && aiStatus.universeCount > 1000
                        ? `${aiStatus.universeCount.toLocaleString()}+`
                        : '15,000+'
                    } US stocks, screener scans, comparisons, breaking news, or any general question.`}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 w-full max-w-xl mt-1">
              {starterPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => void sendMessage(prompt)}
                  className="px-3 py-2.5 bg-[#121723] hover:bg-[#181f2f] border border-[#222a3c] hover:border-cyan-500/40 rounded-lg text-[11.5px] text-slate-300 hover:text-white text-left transition-colors cursor-pointer"
                >
                  {prompt}
                </button>
              ))}
            </div>

            {!attachedEvaluation && availableEvaluations.length > 0 && (
              <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1 text-[10px] font-mono">
                <span className="text-slate-500">Quick attach analyzed stock:</span>
                {availableEvaluations.slice(0, 5).map((ev) => (
                  <button
                    key={ev.symbol}
                    type="button"
                    onClick={() => {
                      setAttachedEvaluation(ev);
                      onUpdateTabMeta?.(`AI · ${ev.symbol}`, ev.symbol, attachedHoldDays);
                    }}
                    className="px-2 py-0.5 rounded bg-[#121723] hover:bg-[#1b2234] border border-[#222a3c] text-slate-300 hover:text-cyan-300 transition-colors cursor-pointer"
                  >
                    {ev.symbol} · {ev.signal.split(' ')[0]}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col gap-1 ${
                  msg.role === 'user' ? 'items-end' : 'items-start'
                }`}
              >
                {msg.role === 'user' ? (
                  <div className="max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2.5 bg-[#1c2638] border border-[#2b3954] text-[13px] text-slate-100 leading-relaxed whitespace-pre-wrap">
                    {msg.content}
                  </div>
                ) : (
                  <div className="w-full rounded-xl px-3.5 py-3 bg-[#1E222D] border border-[#2A2E39]">
                    <div className="flex items-center justify-between gap-2 mb-1.5 text-[10px] font-mono text-slate-400">
                      <span className="text-cyan-300 font-semibold inline-flex items-center gap-1">
                        <Sparkles className="w-3 h-3" />
                        Maqsud AI
                      </span>
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => {
                            if (speakingId === msg.id) stopSpeaking();
                            else speakText(msg.id, msg.content);
                          }}
                          className={`inline-flex items-center gap-1 cursor-pointer ${
                            speakingId === msg.id
                              ? 'text-cyan-300'
                              : 'text-slate-400 hover:text-cyan-300'
                          }`}
                          title={speakingId === msg.id ? 'Stop speaking' : 'Read reply aloud'}
                        >
                          {speakingId === msg.id ? (
                            <>
                              <Square className="w-2.5 h-2.5 fill-current" />
                              <span>Stop</span>
                            </>
                          ) : (
                            <>
                              <Volume2 className="w-3 h-3" />
                              <span>Speak</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCopy(msg.id, msg.content)}
                          className="text-slate-400 hover:text-cyan-300 inline-flex items-center gap-1 cursor-pointer"
                          title="Copy message"
                        >
                          {copiedId === msg.id ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-400" />
                              <span className="text-emerald-400">Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                    <MarkdownContent content={msg.content} />
                  </div>
                )}
              </div>
            ))}

            {sending && (
              <div className="w-full rounded-xl px-3.5 py-3 bg-[#1E222D] border border-[#2A2E39]">
                <div className="flex items-center gap-2 mb-1.5 text-[10px] font-mono text-cyan-300 font-semibold">
                  <Sparkles className="w-3 h-3" />
                  <span>Maqsud AI</span>
                </div>
                {streamingContent ? (
                  <MarkdownContent content={streamingContent} />
                ) : (
                  <div className="flex items-center gap-2 text-xs font-mono text-slate-400 py-1">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin text-cyan-400 shrink-0" />
                    <span>{thinkingPhase ? thinkingStage : 'Generating reply...'}</span>
                  </div>
                )}
              </div>
            )}
          </>
        )}
        <div ref={messagesEndRef} />
      </div>

      {chatError && (
        <div className="mx-3.5 mb-2 p-2.5 bg-rose-500/10 border border-rose-500/30 rounded-lg text-rose-300 text-xs flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span className="break-words">{chatError}</span>
          </div>
          <button
            type="button"
            onClick={() => setChatError(null)}
            className="text-[10px] font-mono text-rose-200 hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {voiceNotice && (
        <div className="mx-3.5 mb-2 p-2 bg-amber-500/10 border border-amber-500/30 rounded-lg text-amber-200 text-xs flex items-center justify-between gap-2 shrink-0">
          <span className="break-words">{voiceNotice}</span>
          <button
            type="button"
            onClick={() => setVoiceNotice(null)}
            className="text-[10px] font-mono text-amber-200 hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Live Listening Audio-Level Strip */}
      {(listening || transcribing) && (
        <div className="mx-3.5 mb-2 px-3 py-2 bg-[#131722] border border-[#2962FF]/45 rounded-lg flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            {transcribing ? (
              <RefreshCw className="w-3.5 h-3.5 text-[#2962FF] animate-spin shrink-0" />
            ) : (
              <div className="flex items-end gap-0.5 h-4 shrink-0" aria-hidden="true">
                {[0.55, 0.9, 1.0, 0.75, 0.5].map((scale, i) => (
                  <span
                    key={i}
                    className="w-1 rounded-full bg-[#2962FF] transition-all duration-75"
                    style={{
                      height: `${Math.max(4, Math.min(16, Math.round(4 + micLevel * 14 * scale)))}px`,
                    }}
                  />
                ))}
              </div>
            )}
            <span className="text-xs font-medium text-[#F0F3FA] truncate">
              {transcribing
                ? 'Transcribing what you said...'
                : 'Listening... speak now, then tap Done'}
            </span>
          </div>
          {listening && (
            <button
              type="button"
              onClick={() => stopListening(false)}
              className="px-2.5 py-1 rounded-md bg-[#2962FF] hover:bg-[#1E53E5] text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              Done
            </button>
          )}
        </div>
      )}

      {/* Bottom TradingView-style Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (listening) {
            stopListening(false);
            return;
          }
          void sendMessage(promptInput);
        }}
        className="p-3 border-t border-[#2A2E39] bg-[#181C27] flex items-end gap-2 shrink-0"
      >
        <button
          type="button"
          onClick={() => void toggleVoiceInput()}
          disabled={sending || transcribing}
          className={`px-3 py-2.5 border rounded-lg inline-flex items-center justify-center transition-colors shrink-0 cursor-pointer disabled:opacity-40 ${
            listening
              ? 'bg-[#F23645]/20 border-[#F23645]/60 text-[#F23645]'
              : 'bg-[#1E222D] hover:bg-[#2A2E39] border-[#363A45] text-[#B2B5BE] hover:text-[#F0F3FA]'
          }`}
          title={listening ? 'Stop listening & transcribe' : 'Talk to Maqsud AI'}
          aria-label={listening ? 'Stop listening' : 'Talk to Maqsud AI'}
        >
          {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
        </button>
        <textarea
          ref={textareaRef}
          rows={1}
          aria-label="Message Maqsud AI"
          value={promptInput}
          onChange={(e) => {
            setPromptInput(e.target.value);
            e.target.style.height = 'auto';
            e.target.style.height = `${Math.min(textareaRef.current?.scrollHeight || e.target.scrollHeight, 140)}px`;
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              if (listening) {
                stopListening(false);
                return;
              }
              void sendMessage(promptInput);
            }
          }}
          placeholder={
            transcribing
              ? 'Transcribing audio...'
              : listening
              ? 'Listening... speak clearly into your mic'
              : attachedEvaluation
              ? `Ask anything about ${attachedEvaluation.symbol} or the whole market...`
              : 'Message Maqsud AI or tap the mic to talk...'
          }
          className="flex-1 min-w-0 px-3.5 py-2.5 bg-[#131722] border border-[#2A2E39] rounded-lg text-[13px] text-[#F0F3FA] placeholder-[#5D606B] focus:outline-none focus:border-[#2962FF] resize-none max-h-[140px]"
        />
        {sending ? (
          <button
            type="button"
            onClick={handleStop}
            className="px-3.5 py-2.5 bg-[#2A2E39] hover:bg-[#363A45] border border-[#363A45] text-[#F0F3FA] text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Stop generating"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
            <span>Stop</span>
          </button>
        ) : (
          <button
            type="submit"
            disabled={!promptInput.trim() && !listening}
            className="px-4 py-2.5 bg-[#2962FF] hover:bg-[#1E53E5] text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Send</span>
          </button>
        )}
      </form>
    </div>
  );
};
