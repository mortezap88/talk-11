import type {
  ChatAttachment,
  ChatMemory,
  ChatMessage,
  MemoryPack,
  NoteData,
  StoredQuestion,
  TextbookData,
} from '../types/talk';
import { serializeConvertedBlocksForPrompt } from './imageCrop';
import { buildTextbookImageCatalog } from './textbookImages';

export const ACTIVE_WINDOW_MAX_MESSAGES = 10;
export const ACTIVE_WINDOW_MAX_TOKENS = 12000;
export const COMPACTION_TRIGGER_TOKENS = 2000;
export const PACK_SLOTS = 20;
export const INACTIVITY_CONSOLIDATION_MS = 5 * 60 * 60 * 1000;
export const MEMORY_PROMPT_BUDGET_TOKENS = 25000;
export const GEMINI_CONTEXT_WINDOW_TOKENS = 1_048_576;
export const IMAGE_TOKEN_ESTIMATE = 258;
export const TEXTBOOK_MAX_CHARS = 6000;
export const CONVERTED_TEXTBOOK_MAX_CHARS = 24000;
export const TEXTBOOK_MAX_IMAGES = Infinity;
export const MIN_RECENT_TURNS = 10;

export function estimateTokens(text: string): number {
  if (!text) return 0;
  let asciiCount = 0;
  let nonAsciiCount = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 128) asciiCount++;
    else nonAsciiCount++;
  }
  return Math.max(1, Math.ceil(asciiCount / 4 + nonAsciiCount / 2));
}

export function estimateMessageTokens(message: ChatMessage): number {
  let tokens = estimateTokens(message.content);
  if (message.attachments) {
    for (const att of message.attachments) {
      if (att.kind === 'image') {
        tokens += IMAGE_TOKEN_ESTIMATE;
      } else if (att.textContent) {
        tokens += estimateTokens(att.textContent);
      }
    }
  }
  return tokens;
}

export function createEmptyMemory(now = Date.now()): ChatMemory {
  return {
    version: 2,
    compactedCount: 0,
    compactedTokens: 0,
    epoch: 0,
    learnerState: [],
    packs: [],
    updatedAt: now,
  };
}

const HIGHLIGHT_MARKUP_RE =
  /(?<![A-Za-z0-9])`?(==|@@|!!|\+\+|\^\^|%%)(?!\s)([^\n]*?\S)\1`?/g;

export function stripHighlightMarkup(text: string): string {
  if (!text) return '';
  let result = text;
  for (let i = 0; i < 2; i++) {
    const next = result.replace(HIGHLIGHT_MARKUP_RE, (_match, _delim, inner: string) => inner);
    if (next === result) break;
    result = next;
  }
  return result.replace(/\[!(?:KEY|NOTE|TIP|TRAP|WARNING|CAUTION|IMPORTANT|EXAMPLE|PROCESS|VOCAB|COMPARE)\]\s*/gi, '');
}

export function normalizeSingleParagraphMemory(text: string): string {
  const cleaned = stripHighlightMarkup(typeof text === 'string' ? text : '');
  if (!cleaned) return '';
  return cleaned
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*•]+|\d+[.)])\s+/, '').trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function sanitizeMemoryPackOutput(raw: {
  summary: string;
  bullets?: string[];
}): { summary: string; bullets: string[] } {
  let summary = normalizeSingleParagraphMemory(raw.summary);
  if (!summary && Array.isArray(raw.bullets) && raw.bullets.length > 0) {
    summary = normalizeSingleParagraphMemory(raw.bullets.join(' '));
  }
  return { summary, bullets: [] };
}

export function sanitizeConsolidatedMemory(raw: string): string {
  const cleaned = stripHighlightMarkup(typeof raw === 'string' ? raw : '');
  if (!cleaned) return '';
  return cleaned.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function getLastConversationActivityAt(
  messages: ChatMessage[],
  memory?: ChatMemory | null
): number {
  let latest = 0;
  for (const m of messages || []) {
    if (!m.memoryStage && typeof m.createdAt === 'number' && m.createdAt > latest) {
      latest = m.createdAt;
    }
  }
  if (latest === 0) {
    for (const m of messages || []) {
      if (typeof m.createdAt === 'number' && m.createdAt > latest) {
        latest = m.createdAt;
      }
    }
  }
  if (latest === 0 && memory?.packs) {
    for (const p of memory.packs) {
      if (typeof p.createdAt === 'number' && p.createdAt > latest) {
        latest = p.createdAt;
      }
    }
  }
  return latest;
}

export function needsSleepConsolidation(
  messages: ChatMessage[],
  memory: ChatMemory,
  now = Date.now(),
  thresholdMs = INACTIVITY_CONSOLIDATION_MS
): boolean {
  if (!memory.packs || memory.packs.length === 0) return false;
  const lastActivity = getLastConversationActivityAt(messages, memory);
  if (lastActivity <= 0) return false;
  return now - lastActivity >= thresholdMs;
}

export interface ActiveWindowAnalysis {
  activeWindow: ChatMessage[];
  activeTokens: number;
  uncompactedOutsideWindow: ChatMessage[];
  uncompactedOutsideTokens: number;
  uncompactedTotalCount: number;
}

export function analyzeActiveWindow(
  messages: ChatMessage[],
  compactedCount: number,
  maxMessages = ACTIVE_WINDOW_MAX_MESSAGES
): ActiveWindowAnalysis {
  const safeCompacted = Math.max(0, Math.min(compactedCount, messages.length));
  const uncompactedTail = messages.slice(safeCompacted);

  // Keep the most recent 10 messages verbatim as the immediate conversation window.
  // Everything older than those 10 messages counts toward the 2,000-token pack threshold.
  const activeWindow = uncompactedTail.slice(-maxMessages);
  const activeTokens = activeWindow.reduce((sum, m) => sum + estimateMessageTokens(m), 0);

  const outsideCount = Math.max(0, uncompactedTail.length - activeWindow.length);
  const uncompactedOutsideWindow = uncompactedTail.slice(0, outsideCount);
  const uncompactedOutsideTokens = uncompactedOutsideWindow.reduce(
    (sum, m) => sum + estimateMessageTokens(m),
    0
  );

  return {
    activeWindow,
    activeTokens,
    uncompactedOutsideWindow,
    uncompactedOutsideTokens,
    uncompactedTotalCount: uncompactedTail.length,
  };
}

export function needsCompaction(
  messages: ChatMessage[],
  memory: ChatMemory
): boolean {
  const analysis = analyzeActiveWindow(messages, memory.compactedCount);
  if (analysis.uncompactedOutsideWindow.length === 0) return false;
  return analysis.uncompactedOutsideTokens >= COMPACTION_TRIGGER_TOKENS;
}

/**
 * Selects whole messages oldest-first until reaching at least `targetMinTokens` (2,000)
 * without ever splitting a message mid-way.
 */
export function selectCompactionChunk(
  outsideMessages: ChatMessage[],
  targetMinTokens = COMPACTION_TRIGGER_TOKENS
): { messages: ChatMessage[]; tokens: number } {
  const selected: ChatMessage[] = [];
  let tokens = 0;
  for (const msg of outsideMessages) {
    selected.push(msg);
    tokens += estimateMessageTokens(msg);
    if (tokens >= targetMinTokens) {
      break;
    }
  }
  return { messages: selected, tokens };
}

/**
 * Single-stage rolling 20-slot pack ordering: newest first (P1 = newest .. P20 = oldest).
 */
export function getRollingPacks(packs: MemoryPack[]): MemoryPack[] {
  return [...packs]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, PACK_SLOTS);
}

/**
 * Inserts a newly compacted pack at P1 (newest), shifting existing packs P1 -> P2 -> ... -> P20.
 */
export function insertRollingPack(
  existingPacks: MemoryPack[],
  newPack: MemoryPack,
  maxSlots = PACK_SLOTS
): MemoryPack[] {
  const orderedExisting = [...existingPacks].sort((a, b) => b.createdAt - a.createdAt);
  const newestTimestamp =
    orderedExisting.length > 0
      ? Math.max(newPack.createdAt, orderedExisting[0].createdAt + 1)
      : newPack.createdAt;
  return [{ ...newPack, createdAt: newestTimestamp }, ...orderedExisting].slice(0, maxSlots);
}

export interface AssembledPromptContext {
  systemPrompt: string;
  selectedMessages: ChatMessage[];
  textbookImagesForLatestUser: ChatAttachment[];
  includedPackIds: string[];
}

export function assembleContextPrompt(params: {
  memory: ChatMemory;
  note?: NoteData | null;
  textbook?: TextbookData | null;
  questions?: StoredQuestion[] | null;
  messages: ChatMessage[];
  extraSystemNotices?: string[];
}): AssembledPromptContext {
  const { memory, note, textbook, questions, messages, extraSystemNotices = [] } = params;
  const sections: string[] = [
    `You are aling, a rigorous, encouraging study tutor. Help the student understand deeply, catch misconceptions, and build exam-ready mastery.

## Study Formatting Rules
Keep your prose clean, structured, and easy to read (works in both English and Persian/RTL):
- NEVER wrap words or sentences in automatic inline highlight tags (\`==...==\`, \`@@...@@\`, \`++...++\`, \`!!...!!\`). Keep emphasis restrained using only natural \`**bold**\`, \`*italic*\`, \`__underline__\`, and \`~~strikethrough~~\`.
- Optional interactive study tokens (write without backticks ONLY when structurally helpful):
  - \`^^step 1 -> step 2 -> step 3^^\` → Flowing pathway chain ONLY for explicit multi-step causal sequences (supports \`->\`, \`→\`, \`=>\`, \`↔\`, \`⇌\`).
  - \`%%answer%%\` → Click-to-reveal active recall blank when running self-test review drills.
- Formulas & Math (LaTeX): Wrap chemical formulas, equations, and math expressions in $...$ (inline) or $$...$$ (display block), e.g. $-\\text{CH}=\\text{CH}_2$. Do NOT put ** or \\- inside $...$.
- Structured hierarchical headings & blocks: Use # (Chapter/Unit), ## (Lesson/Section), ### (Topic/Subsection) headings, bullet or numbered lists, Markdown comparison tables (| A | B |), and fenced code blocks (only for actual code). Do NOT output "Study Tip" / \`> [!TIP]\` boxes or unsolicited study-habit advice, and never wrap greetings, acknowledgments, or conversational prompts inside callout cards. Only use framed callout cards sparingly when explaining dense subject material:
  - > [!KEY] ... (Key Point)
  - > [!TRAP] ... (Exam Trap / Common Mistake)
  - > [!EXAMPLE] ... (Worked Example)
  - > [!VOCAB] ... (Terminology / Word Breakdown)
  - > [!PROCESS] ... (Step-by-step sequence — put numbered/bulleted steps inside)
  - > [!COMPARE] ... (Side-by-side comparison cards — use \`Side A || Side B\` lines or bullet pairs)
- Proposed Question Bank / Flashcard Q&A Cards: Whenever you propose review/practice/exam questions OR the student asks to create a question or add one to their question bank/list, format EACH proposed question as top-level Markdown OUTSIDE any \`>\` blockquote or \`> [!KEY]\` card:
  1. <question>
  Answer: <concise model answer> (use \`پاسخ: <پاسخ کوتاه و دقیق>\` in Persian)
  This automatically renders a clickable **Save to list** checkbox on the card so the student can check it to add it to their Questions list & EXAM flashcards. NEVER wrap proposed Q&A pairs inside \`> [!KEY]\` or \`>\`, and NEVER claim you already saved a question yourself—invite the student to check the box on the card to add it to their list.`,
  ];

  // 1. Big-Picture Consolidated Memory (synthesized after 5h+ inactivity across prior packs)
  const consolidated = sanitizeConsolidatedMemory(memory.condensedArchive || '');
  if (consolidated) {
    sections.push(`## Big-Picture Consolidated Memory\n${consolidated}`);
  }

  // 2. Rolling 20-Slot Episodic Memory Packs: select newest-first under budget, present chronologically
  let packBudgetLeft = MEMORY_PROMPT_BUDGET_TOKENS;
  const newestFirst = getRollingPacks(memory.packs);
  const chosenPacks: Array<{ pack: MemoryPack; slotNumber: number }> = [];
  newestFirst.forEach((pack, idx) => {
    const tok = pack.tokenCount || estimateTokens(pack.summary);
    if (chosenPacks.length > 0 && packBudgetLeft - tok < 0) return;
    chosenPacks.push({ pack, slotNumber: idx + 1 });
    packBudgetLeft -= tok;
  });

  const chronologicalPacks = [...chosenPacks].sort(
    (a, b) => a.pack.createdAt - b.pack.createdAt
  );
  if (chronologicalPacks.length > 0) {
    const packLines = chronologicalPacks.map(
      ({ pack, slotNumber }) => `[Memory Pack P${slotNumber}]\n${pack.summary}`
    );
    sections.push(`## Episodic Memory (Chronological)\n${packLines.join('\n\n')}`);
  }

  // 3. Per-chat Notes
  if (note && (note.title.trim() || note.body.trim() || note.tags.length > 0)) {
    const noteHeaderLines: string[] = [];
    if (note.title.trim()) noteHeaderLines.push(`Title: ${note.title.trim()}`);
    if (note.tags.length > 0) noteHeaderLines.push(`Tags: ${note.tags.join(', ')}`);
    const noteBodyText = [noteHeaderLines.join('\n'), note.body].filter(Boolean).join('\n');
    sections.push(`## Notes for this conversation\n${noteBodyText}`);
  }

  // 4. Global Textbook (Box 1 plain text + Box 2 verbatim converted book + coded figure images)
  const textbookCatalog = buildTextbookImageCatalog(textbook, TEXTBOOK_MAX_IMAGES);
  const textbookImages: ChatAttachment[] = textbookCatalog.map((entry) => entry.image);
  const convertedBookText =
    textbook?.convertedBlocks && textbook.convertedBlocks.length > 0
      ? serializeConvertedBlocksForPrompt(
          textbook.convertedBlocks,
          textbook.convertedFigures
        )
      : '';
  const hasTextbookContent = Boolean(
    textbook &&
      (textbook.title.trim() ||
        textbook.body.trim() ||
        convertedBookText.trim() ||
        textbookImages.length > 0)
  );
  if (textbook && hasTextbookContent) {
    const parts: string[] = [];
    if (textbook.title.trim()) {
      parts.push(`Title: ${textbook.title.trim()}`);
    }
    if (textbook.body.trim()) {
      const clippedBody = textbook.body.slice(0, TEXTBOOK_MAX_CHARS);
      const wasClipped = textbook.body.length > TEXTBOOK_MAX_CHARS;
      parts.push(
        `${clippedBody}${wasClipped ? '\n[...truncated at 6,000 characters]' : ''}`
      );
    }
    if (convertedBookText.trim()) {
      const clippedConverted = convertedBookText.slice(0, CONVERTED_TEXTBOOK_MAX_CHARS);
      const wasConvertedClipped = convertedBookText.length > CONVERTED_TEXTBOOK_MAX_CHARS;
      parts.push(
        `${clippedConverted}${
          wasConvertedClipped ? '\n[...truncated at 24,000 characters]' : ''
        }`
      );
    }
    if (parts.length === 0 && textbookImages.length > 0) {
      parts.push('(See attached textbook images below.)');
    }

    if (textbookCatalog.length > 0) {
      parts.push(
        'Note: The textbook figures/images above are already visible in the student’s Textbook tab and attached below for your visual reference. Answer using clear text only—never embed images or output `[[IMG-...]]` image tags in your replies.'
      );
    }

    sections.push(`## Global Textbook (AUTHORITATIVE REFERENCE)\n${parts.join('\n\n')}`);
  }

  // 5. Saved Study Questions for this chat
  if (questions && questions.length > 0) {
    const qLines = questions.map((q, idx) => {
      const ans = q.answer?.trim() ? `\n   Answer: ${q.answer.trim()}` : '';
      return `${idx + 1}. ${q.question.trim()}${ans}`;
    });
    sections.push(`## Saved Study Questions for this conversation\n${qLines.join('\n')}`);
  }

  // 6. Extra system notices (e.g., Tavily search results)
  for (const notice of extraSystemNotices) {
    if (notice.trim()) {
      sections.push(notice.trim());
    }
  }

  // 7. Immediate conversation messages: always keep the last 10 messages verbatim, plus any uncompacted messages within budget
  const safeCompacted = Math.max(0, Math.min(memory.compactedCount, messages.length));
  const tail = messages.slice(safeCompacted);
  const selectedMessages: ChatMessage[] = [];
  let tokenBudget = ACTIVE_WINDOW_MAX_TOKENS;

  for (let i = tail.length - 1; i >= 0; i--) {
    const m = tail[i];
    const tok = estimateMessageTokens(m);
    const insideImmediateWindow = selectedMessages.length < MIN_RECENT_TURNS;
    if (!insideImmediateWindow && tokenBudget - tok < 0) {
      break;
    }
    selectedMessages.unshift(m);
    tokenBudget -= tok;
  }

  return {
    systemPrompt: sections.join('\n\n'),
    selectedMessages,
    textbookImagesForLatestUser: textbookImages,
    includedPackIds: chronologicalPacks.map((item) => item.pack.id),
  };
}

export interface NextRequestTokenBreakdown {
  systemAndLearnerTokens: number;
  memoryPacksTokens: number;
  packCount: number;
  notesTokens: number;
  textbookTextTokens: number;
  textbookImagesTokens: number;
  textbookImageCount: number;
  questionsTokens: number;
  questionCount: number;
  historyMessagesTokens: number;
  historyMessageCount: number;
  historyImageCount: number;
  draftTextTokens: number;
  draftAttachmentsTokens: number;
  draftImageCount: number;
  estimatedBaseTokens: number;
  estimatedDraftTokens: number;
  estimatedTotalTokens: number;
  assembledBase: AssembledPromptContext;
  draftMessage: ChatMessage | null;
}

/**
 * Computes a complete token breakdown covering everything sent on the next request:
 * base instructions, all active episodic memory packs, per-chat notes,
 * global textbook text + all textbook images, saved study questions, active chat history + images,
 * and the current unsent composer draft + pending attachments.
 */
export function computeNextRequestTokenBreakdown(params: {
  memory: ChatMemory;
  note?: NoteData | null;
  textbook?: TextbookData | null;
  questions?: StoredQuestion[] | null;
  messages: ChatMessage[];
  draftText?: string;
  draftAttachments?: ChatAttachment[];
}): NextRequestTokenBreakdown {
  const {
    memory,
    note,
    textbook,
    questions = [],
    messages,
    draftText = '',
    draftAttachments = [],
  } = params;

  const assembledBase = assembleContextPrompt({
    memory,
    note,
    textbook,
    questions,
    messages,
  });

  // Breakdown of sections inside systemPrompt
  const sectionParts = assembledBase.systemPrompt.split('\n\n## ');
  let systemAndLearnerTokens = 0;
  let memoryPacksTokens = 0;
  let notesTokens = 0;
  let textbookTextTokens = 0;
  let questionsTokens = 0;

  sectionParts.forEach((rawPart, idx) => {
    const part = idx === 0 ? rawPart : `## ${rawPart}`;
    const tok = estimateTokens(part);
    if (
      part.startsWith('## Big-Picture Consolidated Memory') ||
      part.startsWith('## Episodic Memory')
    ) {
      memoryPacksTokens += tok;
    } else if (part.startsWith('## Notes for this conversation')) {
      notesTokens += tok;
    } else if (part.startsWith('## Global Textbook')) {
      textbookTextTokens += tok;
    } else if (part.startsWith('## Saved Study Questions')) {
      questionsTokens += tok;
    } else {
      systemAndLearnerTokens += tok;
    }
  });

  const textbookImageCount = assembledBase.textbookImagesForLatestUser.length;
  const textbookImagesTokens = textbookImageCount * IMAGE_TOKEN_ESTIMATE;

  let historyMessagesTokens = 0;
  let historyImageCount = 0;
  for (const m of assembledBase.selectedMessages) {
    historyMessagesTokens += estimateMessageTokens(m);
    if (m.attachments) {
      historyImageCount += m.attachments.filter((a) => a.kind === 'image' && a.dataUrl).length;
    }
  }

  const hasDraft = Boolean(draftText.length > 0 || draftAttachments.length > 0);
  const draftMessage: ChatMessage | null = hasDraft
    ? {
        id: '__draft__',
        role: 'user',
        content: draftText,
        createdAt: 0,
        attachments: draftAttachments.length > 0 ? draftAttachments : undefined,
      }
    : null;

  const draftTextTokens = estimateTokens(draftText);
  let draftAttachmentsTokens = 0;
  let draftImageCount = 0;
  for (const att of draftAttachments) {
    if (att.kind === 'image') {
      draftImageCount++;
      draftAttachmentsTokens += IMAGE_TOKEN_ESTIMATE;
    } else if (att.textContent) {
      draftAttachmentsTokens += estimateTokens(att.textContent);
    }
  }

  const estimatedBaseTokens =
    systemAndLearnerTokens +
    memoryPacksTokens +
    notesTokens +
    textbookTextTokens +
    textbookImagesTokens +
    questionsTokens +
    historyMessagesTokens;

  const estimatedDraftTokens = draftTextTokens + draftAttachmentsTokens;

  return {
    systemAndLearnerTokens,
    memoryPacksTokens,
    packCount: assembledBase.includedPackIds.length,
    notesTokens,
    textbookTextTokens,
    textbookImagesTokens,
    textbookImageCount,
    questionsTokens,
    questionCount: questions?.length ?? 0,
    historyMessagesTokens,
    historyMessageCount: assembledBase.selectedMessages.length,
    historyImageCount,
    draftTextTokens,
    draftAttachmentsTokens,
    draftImageCount,
    estimatedBaseTokens,
    estimatedDraftTokens,
    estimatedTotalTokens: estimatedBaseTokens + estimatedDraftTokens,
    assembledBase,
    draftMessage,
  };
}
