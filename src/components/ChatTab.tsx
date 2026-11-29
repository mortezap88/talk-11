import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from 'react';
import {
  ArrowDown,
  FileText,
  Image as ImageIcon,
  Loader2,
  Mic,
  Paperclip,
  Square,
  X,
} from 'lucide-react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import type {
  ChatAttachment,
  ChatMessage,
  StoredQuestion,
} from '../types/talk';
import {
  ACCEPTED_CHAT_FILE_INPUT,
  classifyFileForIngestion,
} from '../utils/docExtractor';
import {
  splitAssistantMessageByQa,
  type ParsedQaSuggestion,
} from '../utils/qaParser';
import { computeComposerLayout } from '../utils/formatters';
import { SilenceAudioChunker } from '../utils/voiceChunker';
import { isRedoShortcut, isUndoShortcut } from '../utils/undoHistory';
import { RichInlineText, RichMessage } from './RichMessage';
import { ChatWaitingHero } from './ChatWaitingStage';
import { AudioWaveCanvas } from './AudioWaveCanvas';
import { detectDominantDirection } from '../utils/pathwayLayout';
import {
  detectIsTouchViewport,
  getStopRecordingPrompt,
} from '../utils/voiceWave';

interface ChatTabProps {
  chatId: string;
  chatTitle: string;
  messages: ChatMessage[];
  savedQuestions: StoredQuestion[];
  streamingText: string | null;
  isStreaming: boolean;
  isSearchingWeb: boolean;
  fileProcessingStatus?: string | null;
  errorBanner: string | null;
  onDismissError: () => void;
  input: string;
  onChangeInput: (value: string) => void;
  attachments: ChatAttachment[];
  onRemoveAttachment: (id: string) => void;
  onClearAttachments: () => void;
  onProcessFiles: (files: FileList | File[]) => Promise<void>;
  webSearchArmed: boolean;
  onClearWebSearch: () => void;
  onSendMessage: (
    text: string,
    attachments: ChatAttachment[],
    useWebSearch: boolean
  ) => Promise<void>;
  onCancelStream: () => void;
  onToggleSuggestedQa: (suggestion: ParsedQaSuggestion, checked: boolean) => void;
  onTranscribeAudio: (blob: Blob, previousTranscript?: string) => Promise<string>;
}

export function ChatTab({
  chatId,
  chatTitle,
  messages,
  savedQuestions,
  streamingText,
  isStreaming,
  isSearchingWeb,
  fileProcessingStatus,
  errorBanner,
  onDismissError,
  input,
  onChangeInput,
  attachments,
  onRemoveAttachment,
  onClearAttachments,
  onProcessFiles,
  webSearchArmed,
  onClearWebSearch,
  onSendMessage,
  onCancelStream,
  onToggleSuggestedQa,
  onTranscribeAudio,
}: ChatTabProps) {
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; name: string } | null>(null);
  const [previewTextDoc, setPreviewTextDoc] = useState<{ name: string; content: string } | null>(null);
  const [brokenImageIds, setBrokenImageIds] = useState<Record<string, boolean>>({});
  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [isComposerFocused, setIsComposerFocused] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [botExitDir, setBotExitDir] = useState<1 | -1>(() =>
    Math.random() < 0.5 ? 1 : -1
  );
  const [isTouchDevice, setIsTouchDevice] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    return detectIsTouchViewport(coarse, window.innerWidth);
  });

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const voiceCaptureRef = useRef<{
    sessionId: number;
    stop: (abort?: boolean) => Promise<void>;
  } | null>(null);
  const voiceSessionCounterRef = useRef(0);
  const pendingTranscriptionsRef = useRef(0);
  const latestInputRef = useRef(input);
  latestInputRef.current = input;
  const onChangeInputRef = useRef(onChangeInput);
  onChangeInputRef.current = onChangeInput;
  const isStreamingRef = useRef(isStreaming);
  isStreamingRef.current = isStreaming;
  const hasMessagesRef = useRef(messages.length > 0 || streamingText !== null);
  hasMessagesRef.current = messages.length > 0 || streamingText !== null;
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const webSearchArmedRef = useRef(webSearchArmed);
  webSearchArmedRef.current = webSearchArmed;
  const onSendMessageRef = useRef(onSendMessage);
  onSendMessageRef.current = onSendMessage;
  const onClearAttachmentsRef = useRef(onClearAttachments);
  onClearAttachmentsRef.current = onClearAttachments;
  const onClearWebSearchRef = useRef(onClearWebSearch);
  onClearWebSearchRef.current = onClearWebSearch;

  // On switching chats: leave empty chats unfocused so the bot greets first until user activates the box
  useEffect(() => {
    if (hasMessagesRef.current) {
      textareaRef.current?.focus({ preventScroll: true });
    } else {
      textareaRef.current?.blur();
      setIsComposerFocused(false);
    }
    setShowJumpBottom(false);
    return () => {
      voiceSessionCounterRef.current++;
      pendingTranscriptionsRef.current = 0;
      micAnalyserRef.current = null;
      setIsRecording(false);
      setIsTranscribing(false);
      if (voiceCaptureRef.current) {
        void voiceCaptureRef.current.stop(true);
        voiceCaptureRef.current = null;
      }
    };
  }, [chatId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia?.('(pointer: coarse)');
    const syncInteractionMode = () => {
      setIsTouchDevice(detectIsTouchViewport(mq?.matches ?? false, window.innerWidth));
    };
    syncInteractionMode();
    mq?.addEventListener?.('change', syncInteractionMode);
    window.addEventListener('resize', syncInteractionMode);
    return () => {
      mq?.removeEventListener?.('change', syncInteractionMode);
      window.removeEventListener('resize', syncInteractionMode);
    };
  }, []);

  // Auto-grow composer vertically on input changes and keep scrollbar hidden until max height
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const borderHeight = el.offsetHeight - el.clientHeight;
    el.style.height = '32px';
    const { heightPx, overflowY } = computeComposerLayout(el.scrollHeight, borderHeight, 32, 180);
    el.style.height = `${heightPx}px`;
    el.style.overflowY = overflowY;
  }, [input, chatId, isRecording]);

  // Close lightbox or text preview on Escape
  useEffect(() => {
    if (!lightboxImage && !previewTextDoc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxImage(null);
        setPreviewTextDoc(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxImage, previewTextDoc]);

  const scrollToBottom = (behavior: ScrollBehavior = 'smooth') => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom < 180) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, streamingText]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowJumpBottom(distance > 140);
  };

  const handlePaste = async (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const dt = e.clipboardData;
    if (!dt) return;
    const pastedFiles: File[] = [];
    const seen = new Set<string>();
    const addIfSupported = (file: File | null, forceImage = false) => {
      if (!file) return;
      const isSupported = forceImage || classifyFileForIngestion(file) !== 'unsupported';
      if (!isSupported) return;
      const key = `${file.name}:${file.size}:${file.type}`;
      if (seen.has(key)) return;
      seen.add(key);
      pastedFiles.push(file);
    };
    for (const item of Array.from(dt.items || [])) {
      if (item.kind === 'file') {
        addIfSupported(item.getAsFile(), item.type.startsWith('image/'));
      }
    }
    for (const file of Array.from(dt.files || [])) {
      addIfSupported(file, false);
    }
    if (pastedFiles.length > 0) {
      e.preventDefault();
      await onProcessFiles(pastedFiles);
    }
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingOver(false);
    if (e.dataTransfer?.files?.length) {
      await onProcessFiles(e.dataTransfer.files);
    }
  };

  const handleToggleMic = async () => {
    setMicError(null);
    if (isRecording) {
      setIsRecording(false);
      const capture = voiceCaptureRef.current;
      voiceCaptureRef.current = null;
      if (capture) {
        await capture.stop(false);
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

    if (!navigator.mediaDevices?.getUserMedia || !AudioCtx) {
      setMicError('Microphone recording is not supported in this browser.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      const audioCtx = new AudioCtx();
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }

      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.78;
      source.connect(analyser);

      const processor = audioCtx.createScriptProcessor(2048, 1, 1);
      const silentGain = audioCtx.createGain();
      silentGain.gain.value = 0;

      const sessionId = ++voiceSessionCounterRef.current;
      pendingTranscriptionsRef.current = 0;
      const chunkQueue: Blob[] = [];
      let isProcessingQueue = false;
      let anyTranscriptEmitted = false;
      let recordingEnded = false;
      let recordingAborted = false;

      const focusComposerAtEnd = () => {
        const tryFocus = (attemptsLeft: number) => {
          requestAnimationFrame(() => {
            const el = textareaRef.current;
            if (!el) {
              if (attemptsLeft > 0) tryFocus(attemptsLeft - 1);
              return;
            }
            el.focus({ preventScroll: true });
            const len = el.value.length;
            el.setSelectionRange(len, len);
          });
        };
        tryFocus(2);
      };

      const finishVoiceSession = () => {
        setIsTranscribing(false);
        if (!anyTranscriptEmitted) {
          setMicError((prev) => prev || 'No speech was detected in the recording.');
          focusComposerAtEnd();
          return;
        }
        const finalText = latestInputRef.current.trim();
        if (finalText && !isStreamingRef.current) {
          const atts = [...attachmentsRef.current];
          const useSearch = webSearchArmedRef.current;
          latestInputRef.current = '';
          onChangeInputRef.current('');
          onClearAttachmentsRef.current();
          onClearWebSearchRef.current();
          void onSendMessageRef.current(finalText, atts, useSearch);
        } else {
          focusComposerAtEnd();
        }
      };

      const processQueue = async () => {
        if (isProcessingQueue) return;
        isProcessingQueue = true;
        try {
          while (
            chunkQueue.length > 0 &&
            !recordingAborted &&
            sessionId === voiceSessionCounterRef.current
          ) {
            const wavBlob = chunkQueue.shift()!;
            const priorContext = latestInputRef.current.trim();
            try {
              const transcript = await onTranscribeAudio(
                wavBlob,
                priorContext || undefined
              );
              if (recordingAborted || sessionId !== voiceSessionCounterRef.current) return;
              const text = (transcript || '').trim();
              if (text) {
                anyTranscriptEmitted = true;
                const cur = latestInputRef.current;
                const nextVal = cur.trim() ? `${cur.trimEnd()} ${text}` : text;
                latestInputRef.current = nextVal;
                onChangeInputRef.current(nextVal);
              }
            } catch (err) {
              if (recordingAborted || sessionId !== voiceSessionCounterRef.current) return;
              setMicError((err as Error).message || 'Transcription failed');
            } finally {
              if (sessionId === voiceSessionCounterRef.current) {
                pendingTranscriptionsRef.current = Math.max(
                  0,
                  pendingTranscriptionsRef.current - 1
                );
              }
            }
          }
        } finally {
          isProcessingQueue = false;
          if (
            !recordingAborted &&
            sessionId === voiceSessionCounterRef.current &&
            recordingEnded &&
            chunkQueue.length === 0 &&
            pendingTranscriptionsRef.current === 0
          ) {
            finishVoiceSession();
          }
        }
      };

      const dispatchChunk = (wavBlob: Blob) => {
        if (recordingAborted || sessionId !== voiceSessionCounterRef.current) return;
        pendingTranscriptionsRef.current++;
        chunkQueue.push(wavBlob);
        void processQueue();
      };

      const chunker = new SilenceAudioChunker({
        sampleRate: audioCtx.sampleRate,
        silenceCutMs: 300,
        minPatchMs: 5000,
        maxPatchMs: 10000,
        onChunk: dispatchChunk,
      });

      processor.onaudioprocess = (ev) => {
        if (recordingEnded || sessionId !== voiceSessionCounterRef.current) return;
        chunker.push(ev.inputBuffer.getChannelData(0));
      };

      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(audioCtx.destination);

      const stop = async (abort = false) => {
        if (recordingEnded) return;
        recordingEnded = true;
        if (abort) {
          recordingAborted = true;
          chunkQueue.length = 0;
        }
        micAnalyserRef.current = null;
        processor.onaudioprocess = null;
        try {
          source.disconnect();
          analyser.disconnect();
          processor.disconnect();
          silentGain.disconnect();
        } catch {
          // ignore disconnect errors
        }
        stream.getTracks().forEach((t) => t.stop());

        if (!abort && sessionId === voiceSessionCounterRef.current) {
          chunker.flush();
          if (pendingTranscriptionsRef.current > 0 || isProcessingQueue) {
            setIsTranscribing(true);
          } else {
            finishVoiceSession();
          }
        }

        if (audioCtx.state !== 'closed') {
          await audioCtx.close().catch(() => {});
        }
      };

      micAnalyserRef.current = analyser;
      voiceCaptureRef.current = { sessionId, stop };
      setIsTranscribing(false);
      setIsComposerFocused(false);
      setIsRecording(true);
    } catch (err) {
      setMicError((err as Error).message || 'Could not access microphone');
    }
  };

  const submitMessage = async () => {
    if (isStreaming) return;
    const text = input.trim();
    if (!text && attachments.length === 0) return;
    const useSearch = webSearchArmed;
    const atts = [...attachments];
    onChangeInput('');
    onClearAttachments();
    onClearWebSearch();
    await onSendMessage(text, atts, useSearch);
  };

  const savedQuestionNormalized = useMemo(
    () => new Set(savedQuestions.map((q) => q.question.trim().toLowerCase())),
    [savedQuestions]
  );

  const isFirstMessageMode = messages.length === 0 && streamingText === null;

  useEffect(() => {
    if (isFirstMessageMode) {
      setBotExitDir(Math.random() < 0.5 ? 1 : -1);
    }
  }, [isFirstMessageMode, chatId]);

  const waitingExitCustom = {
    dir: botExitDir,
    dist: Math.max(320, (scrollRef.current?.clientWidth || 720) * 0.62),
  };

  return (
    <MotionConfig reducedMotion="user">
      <div
        className="relative flex-1 min-h-0 flex flex-col bg-slate-50 dark:bg-slate-950 overflow-hidden"
        onDragOver={(e) => {
          e.preventDefault();
          setIsDraggingOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setIsDraggingOver(false);
          }
        }}
        onDrop={handleDrop}
      >
        {/* Top dismissible error banner */}
        {errorBanner ? (
          <div
            role="alert"
            className="relative z-20 shrink-0 pt-14 px-4 pb-2.5 bg-red-50 dark:bg-red-950/70 border-b border-red-200 dark:border-red-900 flex items-center justify-between gap-3 text-sm text-red-800 dark:text-red-200"
          >
            <span className="truncate">{errorBanner}</span>
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Dismiss error"
              className="h-7 w-7 inline-flex items-center justify-center rounded hover:bg-red-100 dark:hover:bg-red-900/60 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        ) : null}

        {/* Top Area: Centered Cute Bot Buddy on empty chat -> Scrollable Message Feed once started */}
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className={
            isFirstMessageMode
              ? 'relative z-10 chat-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-4 sm:px-8 pt-14 pb-3 flex flex-col items-center justify-end'
              : 'relative z-10 chat-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-4 sm:px-6 lg:px-8 pt-16 pb-24'
          }
        >
          <AnimatePresence mode="popLayout" custom={waitingExitCustom}>
            {isFirstMessageMode ? (
              <motion.div
                key="waiting-bot-stage"
                custom={waitingExitCustom}
                variants={{
                  initial: { opacity: 0, scale: 0.96 },
                  animate: {
                    opacity: 1,
                    scale: 1,
                    transition: { duration: 0.32, ease: [0.22, 1, 0.36, 1] as const },
                  },
                  exit: (custom: { dir: 1 | -1; dist: number }) => ({
                    x: custom.dir * custom.dist,
                    rotate: custom.dir * 8,
                    opacity: [1, 1, 0],
                    transition: {
                      x: { duration: 0.84, ease: [0.22, 1, 0.36, 1] as const },
                      rotate: { duration: 0.84, ease: [0.22, 1, 0.36, 1] as const },
                      opacity: { duration: 0.84, times: [0, 0.68, 1], ease: 'linear' as const },
                    },
                  }),
                }}
                initial="initial"
                animate="animate"
                exit="exit"
                className="w-full flex justify-center pointer-events-auto"
              >
                <ChatWaitingHero
                  chatId={chatId}
                  inputValue={input}
                  isComposerFocused={isComposerFocused}
                  isRecording={isRecording}
                  textareaRef={textareaRef}
                  onFocusComposer={() => {
                    textareaRef.current?.focus();
                  }}
                  onStopRecording={() => {
                    void handleToggleMic();
                  }}
                />
              </motion.div>
            ) : (
              <motion.div
                key="active-chat-feed"
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.48, delay: 0.12, ease: [0.22, 1, 0.36, 1] }}
                className="max-w-[78rem] mx-auto"
              >

          {messages.map((msg, idx) => {
            const prevMsg = idx > 0 ? messages[idx - 1] : null;
            const isSameSender =
              Boolean(prevMsg) &&
              !prevMsg?.memoryStage &&
              !msg.memoryStage &&
              prevMsg?.role === msg.role;
            const topGapClass = idx === 0 ? '' : isSameSender ? 'mt-1.5' : 'mt-3.5';

            if (msg.memoryStage) {
              return (
                <div
                  key={msg.id}
                  className={`${topGapClass} max-w-[68rem] mx-auto p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/60 text-xs text-slate-600 dark:text-slate-300 space-y-1`}
                >
                  <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 font-medium">
                    <span>Legacy Embedded Memory · Stage {msg.memoryStage}</span>
                  </div>
                  <p className="leading-relaxed text-slate-700 dark:text-slate-300">{msg.content}</p>
                </div>
              );
            }

            const isUser = msg.role === 'user';
            const assistantSegments = !isUser ? splitAssistantMessageByQa(msg.content) : null;
            const hasInlineQa = Boolean(assistantSegments?.some((s) => s.type === 'qa'));

            return (
              <div key={msg.id} className={`${topGapClass} flex flex-col ${isUser ? 'items-end' : 'items-start'}`}>
                <div
                  className={
                    isUser
                      ? 'max-w-[85%] px-1 py-0.5 text-slate-900 dark:text-slate-100'
                      : 'max-w-[68rem] w-full rounded-xl px-4 py-2.5 border bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-slate-200 dark:border-slate-800'
                  }
                >
                  {hasInlineQa && assistantSegments ? (
                    <div className="space-y-3">
                      {assistantSegments.map((seg, sIdx) => {
                        if (seg.type === 'markdown') {
                          return (
                            <RichMessage
                              key={`${msg.id}_md_${sIdx}`}
                              content={seg.content}
                              variant="assistant"
                            />
                          );
                        }
                        const item = seg.suggestion;
                        const isChecked = savedQuestionNormalized.has(
                          item.question.trim().toLowerCase()
                        );
                        const qaSample = `${item.question} ${item.answer}`;
                        const qaDir = detectDominantDirection(qaSample, 'ltr');
                        const isPersianQa = /[\u0600-\u06FF]/.test(qaSample);
                        return (
                          <div
                            key={`${msg.id}_qa_${sIdx}`}
                            dir={qaDir}
                            className={`rounded-xl border p-3.5 transition-colors space-y-2 ${
                              isChecked
                                ? 'bg-sky-50/75 dark:bg-sky-950/40 border-sky-300 dark:border-sky-700'
                                : 'bg-slate-50/80 dark:bg-slate-950/55 border-slate-200 dark:border-slate-800'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0 flex-1 flex items-start gap-2.5 text-[15px] leading-relaxed">
                                {item.marker ? (
                                  <span className="shrink-0 min-w-[1.45rem] h-[1.45rem] px-1 mt-0.5 rounded-md bg-sky-50 dark:bg-sky-950/60 border border-sky-200/85 dark:border-sky-800/75 text-xs font-semibold tabular-nums text-sky-700 dark:text-sky-300 inline-flex items-center justify-center">
                                    {item.marker}
                                  </span>
                                ) : null}
                                <div
                                  dir="auto"
                                  className="bidi-plaintext flex-1 min-w-0 font-medium text-slate-900 dark:text-slate-100"
                                >
                                  <RichInlineText
                                    text={item.question}
                                    variant="assistant"
                                    parentDir={qaDir}
                                  />
                                </div>
                              </div>
                              <label
                                title="Check to add to your Questions list & EXAM flashcards"
                                className={`shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium cursor-pointer select-none transition-colors ${
                                  isChecked
                                    ? 'bg-sky-100/85 dark:bg-sky-900/55 border-sky-300 dark:border-sky-700 text-sky-800 dark:text-sky-200'
                                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-sky-300 dark:hover:border-sky-700'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  aria-label={`Save question to list: ${item.question}`}
                                  onChange={(e) => onToggleSuggestedQa(item, e.target.checked)}
                                  className="h-3.5 w-3.5 rounded border-slate-300 text-sky-600 focus:ring-sky-500 cursor-pointer"
                                />
                                <span>{isChecked ? 'Saved' : 'Save to list'}</span>
                              </label>
                            </div>

                            <div className="text-xs sm:text-[13.5px] text-slate-700 dark:text-slate-300 leading-relaxed ps-0.5">
                              <span className="font-semibold text-slate-700 dark:text-slate-300">
                                {isPersianQa ? 'پاسخ:' : 'Answer:'}{' '}
                              </span>
                              <div className="mt-1">
                                <RichMessage content={item.answer} variant="assistant" />
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <RichMessage
                      content={msg.content}
                      variant={isUser ? 'user' : 'assistant'}
                    />
                  )}

                  {/* Image & document attachments */}
                  {msg.attachments && msg.attachments.length > 0 ? (
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      {msg.attachments
                        .filter((a) => a.kind === 'image' && a.dataUrl)
                        .map((img) =>
                          brokenImageIds[img.id] ? (
                            <div
                              key={img.id}
                              className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-700 dark:text-slate-200"
                            >
                              <ImageIcon className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                              <span className="max-w-[14rem] truncate">{img.name}</span>
                            </div>
                          ) : (
                            <button
                              key={img.id}
                              type="button"
                              onClick={() =>
                                setLightboxImage({ src: img.dataUrl!, name: img.name })
                              }
                              aria-label={`Zoom image ${img.name}`}
                              className="group relative rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 focus-visible:outline-2 focus-visible:outline-sky-500"
                            >
                              <img
                                src={img.dataUrl}
                                alt={img.name}
                                referrerPolicy="no-referrer"
                                onError={() =>
                                  setBrokenImageIds((prev) => ({ ...prev, [img.id]: true }))
                                }
                                className="h-32 w-48 object-cover transition-transform duration-150 group-hover:scale-105"
                              />
                            </button>
                          )
                        )}
                      {msg.attachments
                        .filter((a) => a.kind === 'text' && a.textContent)
                        .map((docAtt) => (
                          <button
                            key={docAtt.id}
                            type="button"
                            onClick={() =>
                              setPreviewTextDoc({
                                name: docAtt.name,
                                content: docAtt.textContent || '',
                              })
                            }
                            aria-label={`Preview attached file ${docAtt.name}`}
                            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-sky-300 dark:hover:border-sky-700 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors focus-visible:outline-2 focus-visible:outline-sky-500"
                          >
                            <FileText className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                            <span className="max-w-[15rem] truncate">{docAtt.name}</span>
                          </button>
                        ))}
                    </div>
                  ) : null}

                </div>
              </div>
            );
          })}

          {/* Live streaming assistant reply */}
          {streamingText !== null ? (
            <div
              className={`${
                messages.length === 0
                  ? ''
                  : !messages[messages.length - 1]?.memoryStage &&
                    messages[messages.length - 1]?.role === 'assistant'
                  ? 'mt-1.5'
                  : 'mt-3.5'
              } flex flex-col items-start`}
            >
              <div className="max-w-[68rem] w-full rounded-xl px-4 py-2.5 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
                {streamingText ? (
                  <RichMessage
                    content={streamingText}
                    variant="assistant"
                  />
                ) : (
                  <div className="inline-flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
                    <Loader2 className="w-4 h-4 animate-spin text-sky-600" />
                    <span>Thinking…</span>
                  </div>
                )}
              </div>
            </div>
          ) : null}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Jump-to-bottom button */}
        {!isFirstMessageMode && showJumpBottom ? (
          <button
            type="button"
            onClick={() => scrollToBottom('smooth')}
            aria-label="Jump to bottom"
            className="absolute bottom-20 right-6 z-20 h-9 px-3 rounded-full border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-md text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <ArrowDown className="w-3.5 h-3.5" />
            <span>Jump to bottom</span>
          </button>
        ) : null}

        {/* Drag-over indicator */}
        {isDraggingOver ? (
          <div className="absolute inset-4 z-30 rounded-xl border-2 border-dashed border-sky-500 bg-sky-50/90 dark:bg-sky-950/85 flex items-center justify-center pointer-events-none">
            <p className="font-display text-base font-semibold text-sky-800 dark:text-sky-200">
              Drop images, PDFs, Word (.docx), or text files to attach
            </p>
          </div>
        ) : null}

        {/* Hidden file input for attaching files from the composer */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={ACCEPTED_CHAT_FILE_INPUT}
          aria-label="Choose files to attach"
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) {
              void onProcessFiles(e.target.files);
            }
            e.target.value = '';
          }}
        />

        {/* Persistent Prompt Bar: centered on first message, floats directly over the scroll feed once active */}
        <motion.footer
          layout="position"
          transition={{ layout: { duration: 0.78, ease: [0.22, 1, 0.36, 1] } }}
          className={
            isFirstMessageMode
              ? 'pointer-events-none relative z-20 shrink-0 w-full max-w-[44rem] mx-auto px-4 sm:px-8 pt-0 pb-2 flex flex-col gap-2 select-none transition-[max-width,padding] duration-[780ms] ease-[cubic-bezier(0.22,1,0.36,1)]'
              : 'pointer-events-none absolute bottom-0 inset-x-0 z-20 w-full max-w-[120rem] mx-auto px-4 pb-[14px] flex flex-col gap-2 select-none transition-[max-width,padding] duration-[780ms] ease-[cubic-bezier(0.22,1,0.36,1)]'
          }
        >
          {isSearchingWeb ||
          Boolean(fileProcessingStatus) ||
          webSearchArmed ||
          micError ||
          attachments.length > 0 ? (
            <div className="pointer-events-auto rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-white/85 dark:bg-slate-900/85 backdrop-blur-md shadow-[0_6px_22px_-6px_rgba(15,23,42,0.12)] px-3 py-2 space-y-2">
              {fileProcessingStatus ? (
                <div className="flex items-center gap-2 text-xs text-sky-700 dark:text-sky-300 font-medium">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>{fileProcessingStatus}</span>
                </div>
              ) : null}

              {isSearchingWeb ? (
                <div className="flex items-center gap-2 text-xs text-sky-700 dark:text-sky-300 font-medium">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Searching the web with Tavily before sending…</span>
                </div>
              ) : webSearchArmed ? (
                <div className="text-xs text-sky-700 dark:text-sky-300 font-medium">
                  Web search enabled — next message will include live Tavily results.
                </div>
              ) : null}

              {micError ? (
                <div className="text-xs text-red-600 dark:text-red-400">{micError}</div>
              ) : null}

              {attachments.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {attachments.map((att) =>
                    att.kind === 'image' && att.dataUrl ? (
                      <div
                        key={att.id}
                        className="relative group rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden bg-slate-50 dark:bg-slate-800"
                      >
                        {brokenImageIds[att.id] ? (
                          <div className="h-14 px-2.5 flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-200 pr-7">
                            <ImageIcon className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                            <span className="max-w-[9rem] truncate">{att.name}</span>
                          </div>
                        ) : (
                          <img
                            src={att.dataUrl}
                            alt={att.name}
                            title={att.name}
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setBrokenImageIds((prev) => ({ ...prev, [att.id]: true }))
                            }
                            className="h-14 w-20 object-cover"
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => onRemoveAttachment(att.id)}
                          aria-label={`Remove ${att.name}`}
                          className="absolute top-1 right-1 h-5 w-5 rounded-full bg-slate-900/75 text-white inline-flex items-center justify-center hover:bg-slate-900"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ) : (
                      <div
                        key={att.id}
                        className="relative group inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 pl-2.5 pr-7 py-2 text-xs text-slate-700 dark:text-slate-200"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewTextDoc({
                              name: att.name,
                              content: att.textContent || '',
                            })
                          }
                          aria-label={`Preview ${att.name}`}
                          className="inline-flex items-center gap-1.5 text-left hover:text-sky-700 dark:hover:text-sky-300"
                        >
                          <FileText className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                          <span className="max-w-[12rem] truncate font-medium">{att.name}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveAttachment(att.id)}
                          aria-label={`Remove ${att.name}`}
                          className="absolute top-1/2 -translate-y-1/2 right-1.5 h-5 w-5 rounded-full bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200 inline-flex items-center justify-center hover:bg-slate-300 dark:hover:bg-slate-600"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    )
                  )}
                </div>
              ) : null}
            </div>
          ) : null}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitMessage();
            }}
            className={`pointer-events-auto w-full min-w-0 min-h-10 rounded-xl border backdrop-blur-md flex items-end gap-1.5 overflow-hidden transition-[border-color,box-shadow,background-color] duration-200 ${
              isRecording
                ? 'h-[42px] p-0 border-sky-300/90 dark:border-sky-500/70 bg-sky-50/85 dark:bg-sky-950/70 shadow-[0_8px_24px_-8px_rgba(37,99,235,0.22)]'
                : `py-[3px] pl-[14px] pr-[5px] bg-white/80 dark:bg-slate-900/80 focus-within:border-slate-300 dark:focus-within:border-slate-600 focus-within:shadow-[0_10px_28px_-10px_rgba(15,23,42,0.14)] ${
                    isFirstMessageMode
                      ? 'border-slate-200/90 dark:border-slate-700/80 shadow-[0_8px_24px_-10px_rgba(15,23,42,0.1)]'
                      : 'border-slate-200/80 dark:border-slate-700/80 shadow-[0_6px_22px_-6px_rgba(15,23,42,0.12)]'
                  }`
            }`}
          >
            {isRecording ? (
              <button
                type="button"
                onClick={handleToggleMic}
                aria-pressed={true}
                aria-label="Stop recording"
                title={getStopRecordingPrompt(isTouchDevice)}
                className="relative w-full h-full flex items-center justify-center cursor-pointer focus-visible:outline-2 focus-visible:outline-sky-600"
              >
                <AudioWaveCanvas analyserRef={micAnalyserRef} />
                {!isFirstMessageMode ? (
                  <span className="pointer-events-none absolute right-2.5 px-2 py-0.5 rounded-md bg-white/80 dark:bg-slate-900/80 border border-sky-200/80 dark:border-sky-700/70 text-[11px] font-medium text-sky-700 dark:text-sky-300 backdrop-blur-xs shadow-2xs">
                    {getStopRecordingPrompt(isTouchDevice)}
                  </span>
                ) : null}
              </button>
            ) : (
              <>
                <label htmlFor="chat-composer-input" className="sr-only">
                  Ask your study tutor
                </label>
                <textarea
                  id="chat-composer-input"
                  ref={textareaRef}
                  dir="auto"
                  rows={1}
                  value={input}
                  onFocus={() => setIsComposerFocused(true)}
                  onBlur={() => setIsComposerFocused(false)}
                  onChange={(e) => {
                    onChangeInput(e.target.value);
                  }}
                  onPaste={handlePaste}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void submitMessage();
                      return;
                    }
                    const undoPressed = isUndoShortcut(e);
                    const redoPressed = !undoPressed && isRedoShortcut(e);
                    if (
                      (undoPressed || redoPressed) &&
                      e.key.toLowerCase() !== 'z' &&
                      e.key.toLowerCase() !== 'y' &&
                      typeof document.execCommand === 'function'
                    ) {
                      e.preventDefault();
                      document.execCommand(undoPressed ? 'undo' : 'redo');
                    }
                  }}
                  placeholder="Ask a question..."
                  className="bidi-plaintext flex-1 min-w-0 self-center min-h-8 resize-none overflow-hidden border-0 bg-transparent py-[5px] text-[13.5px] leading-[22px] text-[#0f172a] dark:text-slate-100 placeholder:text-[#94a3b8] dark:placeholder:text-slate-500 focus:outline-none"
                />
                {isStreaming ? (
                  <button
                    type="button"
                    onClick={onCancelStream}
                    aria-label="Stop generating"
                    title="Stop generating"
                    className="h-[30px] mb-[1px] px-2.5 rounded-lg bg-slate-800 dark:bg-slate-700 hover:bg-slate-900 text-white text-xs font-medium inline-flex items-center gap-1.5 shrink-0 transition-colors"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    <span>Stop</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={Boolean(fileProcessingStatus)}
                  aria-label="Attach files"
                  title="Attach images, PDF, Word (.docx), or text files"
                  className="w-[30px] h-[30px] mb-[1px] rounded-lg border border-transparent bg-transparent text-[#64748b] dark:text-slate-400 hover:bg-[#f1f5f9] dark:hover:bg-slate-800 hover:text-[#0f172a] dark:hover:text-slate-100 disabled:opacity-50 inline-flex items-center justify-center shrink-0 transition-all duration-150 focus-visible:outline-2 focus-visible:outline-sky-600"
                >
                  <Paperclip className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleToggleMic}
                  disabled={isTranscribing}
                  aria-pressed={false}
                  aria-label={isTranscribing ? 'Finishing transcription' : 'Voice input'}
                  title="Voice input"
                  className="w-[30px] h-[30px] mb-[1px] rounded-lg border border-transparent bg-transparent text-[#64748b] dark:text-slate-400 hover:bg-[#f1f5f9] dark:hover:bg-slate-800 hover:text-[#0f172a] dark:hover:text-slate-100 inline-flex items-center justify-center shrink-0 transition-all duration-150 focus-visible:outline-2 focus-visible:outline-sky-600"
                >
                  {isTranscribing ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Mic className="w-4 h-4" />
                  )}
                </button>
              </>
            )}
          </form>
        </motion.footer>

        {/* Bottom balance spacer keeps Hero + Composer centered when empty, collapses on first message */}
        <div
          aria-hidden="true"
          className={
            isFirstMessageMode
              ? 'flex-[0.85] min-h-4 pointer-events-none'
              : 'h-0 overflow-hidden pointer-events-none'
          }
        />

        {/* Image Zoom Lightbox */}
        {lightboxImage ? (
          <div
            className="fixed inset-0 z-50 bg-slate-950/80 flex items-center justify-center p-6"
            onClick={() => setLightboxImage(null)}
          >
            <div
              className="relative max-w-6xl max-h-[90vh] flex flex-col items-center gap-3"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                aria-label="Close image zoom"
                className="self-end h-9 px-3 rounded-lg bg-slate-900/90 text-white text-xs font-medium inline-flex items-center gap-1.5 hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
                <span>Close</span>
              </button>
              <img
                src={lightboxImage.src}
                alt={lightboxImage.name}
                referrerPolicy="no-referrer"
                className="max-w-full max-h-[80vh] rounded-xl bg-white object-contain shadow-2xl"
              />
              <div className="text-xs text-slate-300">{lightboxImage.name}</div>
            </div>
          </div>
        ) : null}
        {/* Text Document Preview Modal */}
        {previewTextDoc ? (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Preview ${previewTextDoc.name}`}
            className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-6"
            onClick={() => setPreviewTextDoc(null)}
          >
            <div
              className="relative w-full max-w-2xl max-h-[82vh] rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {previewTextDoc.name}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewTextDoc(null)}
                  aria-label="Close file preview"
                  className="h-7 w-7 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <pre className="doc-scroll flex-1 min-h-0 overflow-y-auto p-4 text-xs leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words font-mono">
                {previewTextDoc.content}
              </pre>
            </div>
          </div>
        ) : null}
      </div>
    </MotionConfig>
  );
}
