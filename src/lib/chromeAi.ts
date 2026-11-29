import type { Block } from "./ai";

export type ChromeAiAvailability = "available" | "downloadable" | "downloading" | "unavailable";
export type ChromeAiRole = "system" | "user" | "assistant";

export interface ChromeAiPromptMessage {
  role: ChromeAiRole;
  content: string;
}

export interface ChromeAiMessageInput {
  role: string;
  content: unknown;
  name?: string;
  tool_calls?: unknown[];
  tool_call_id?: string;
}

export interface ChromeAiSession {
  promptStreaming: (
    input: string,
    options?: { signal?: AbortSignal }
  ) => AsyncIterable<string> | ReadableStream<string>;
  prompt?: (input: string, options?: { signal?: AbortSignal }) => Promise<string>;
  destroy?: () => void;
  inputUsage?: number;
  inputQuota?: number;
  measureInputUsage?: (input: string, options?: { signal?: AbortSignal }) => Promise<number>;
}

export interface ChromeAiGlobal {
  availability?: (options?: Record<string, unknown>) => Promise<string>;
  create: (options?: {
    initialPrompts?: ChromeAiPromptMessage[];
    signal?: AbortSignal;
    monitor?: (m: EventTarget) => void;
  }) => Promise<ChromeAiSession>;
}

export type ChromeAiErrorCode =
  | "timeout"
  | "stall"
  | "empty_stream"
  | "unsupported_param"
  | "server"
  | "network";

export class ChromeAiError extends Error {
  readonly code: ChromeAiErrorCode;
  readonly emitted: boolean;

  constructor(code: ChromeAiErrorCode, message: string, emitted = false) {
    super(message);
    this.name = "ChromeAiError";
    this.code = code;
    this.emitted = emitted;
  }
}

export interface StreamChromeAiOptions {
  messages: ChromeAiMessageInput[];
  signal: AbortSignal;
  ttftTimeoutMs?: number;
  idleTimeoutMs?: number;
  baseBlocks?: Block[];
  onUpdate?: (blocks: Block[], partialText: string) => void;
}

export interface StreamChromeAiResult {
  blocks: Block[];
  turnBlocks: Block[];
  text: string;
  roundText: string;
  tokens: { in: number; out: number };
  contextTokens?: number;
  usageMeasured: boolean;
  ttftMs: number;
  latencyMs: number;
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export function getLanguageModelGlobal(): ChromeAiGlobal | undefined {
  try {
    const g = globalThis as { LanguageModel?: ChromeAiGlobal };
    return g.LanguageModel;
  } catch {
    return undefined;
  }
}

/** Query Chrome LanguageModel availability without throwing on missing or legacy implementations. */
export async function getChromeAiAvailability(): Promise<ChromeAiAvailability> {
  const lm = getLanguageModelGlobal();
  if (!lm || typeof lm.create !== "function") return "unavailable";
  if (typeof lm.availability !== "function") return "available";
  try {
    const raw = String(await lm.availability()).toLowerCase();
    if (raw === "available" || raw === "readily") return "available";
    if (raw === "downloadable" || raw === "after-download") return "downloadable";
    if (raw === "downloading") return "downloading";
    return "unavailable";
  } catch {
    return "unavailable";
  }
}

function flattenContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content == null ? "" : String(content);
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      parts.push(part);
    } else if (part && typeof part === "object") {
      const obj = part as { type?: unknown; text?: unknown; content?: unknown };
      if (obj.type === "image_url") {
        parts.push("[Attached image]");
      } else if (typeof obj.text === "string") {
        parts.push(obj.text);
      } else if (typeof obj.content === "string") {
        parts.push(obj.content);
      }
    }
  }
  return parts.join("\n").trim();
}

/**
 * Convert OpenAI-compatible conversation messages into Chrome LanguageModel `initialPrompts`
 * and trailing prompt `input`.
 */
export function buildChromeAiPrompts(messages: ChromeAiMessageInput[]): {
  initialPrompts: ChromeAiPromptMessage[];
  input: string;
} {
  const systemParts: string[] = [];
  const turns: ChromeAiPromptMessage[] = [];

  for (const m of messages) {
    const text = flattenContent(m.content).trim();
    if (m.role === "system") {
      if (text) systemParts.push(text);
      continue;
    }

    let role: "user" | "assistant" = m.role === "assistant" ? "assistant" : "user";
    let content = text;

    if (m.role === "tool") {
      role = "user";
      content = `[Tool ${m.name || "output"}]: ${text || "(empty)"}`;
    } else if (m.role === "assistant" && !content && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      const names = m.tool_calls
        .map((tc) => (tc as { function?: { name?: string } })?.function?.name)
        .filter(Boolean)
        .join(", ");
      content = names ? `[Called tool(s): ${names}]` : "[Called tools]";
    }

    if (!content) continue;
    const prev = turns[turns.length - 1];
    if (prev && prev.role === role) {
      prev.content = `${prev.content}\n\n${content}`;
    } else {
      turns.push({ role, content });
    }
  }

  let input = "Continue.";
  if (turns.length && turns[turns.length - 1].role === "user") {
    input = turns.pop()!.content;
  }

  const initialPrompts: ChromeAiPromptMessage[] = [];
  if (systemParts.length) {
    initialPrompts.push({ role: "system", content: systemParts.join("\n\n") });
  }
  initialPrompts.push(...turns);

  return { initialPrompts, input };
}

function createInlineThinkParser(
  onThink: (chunk: string) => void,
  onText: (chunk: string) => void
) {
  let inThink = false;
  let buf = "";

  const partialSuffixLen = (str: string, tag: string): number => {
    const lower = str.toLowerCase();
    const maxCheck = Math.min(lower.length, tag.length - 1);
    for (let len = maxCheck; len >= 1; len--) {
      if (lower.endsWith(tag.slice(0, len))) return len;
    }
    return 0;
  };

  const push = (chunk: string) => {
    if (!chunk) return;
    buf += chunk;
    while (buf.length) {
      if (!inThink) {
        const idx = buf.toLowerCase().indexOf("<think>");
        if (idx >= 0) {
          if (idx > 0) onText(buf.slice(0, idx));
          buf = buf.slice(idx + 7);
          inThink = true;
          continue;
        }
        const keep = partialSuffixLen(buf, "<think>");
        const safe = buf.slice(0, buf.length - keep);
        if (safe) onText(safe);
        buf = buf.slice(buf.length - keep);
        break;
      } else {
        const idx = buf.toLowerCase().indexOf("</think>");
        if (idx >= 0) {
          if (idx > 0) onThink(buf.slice(0, idx));
          buf = buf.slice(idx + 8);
          inThink = false;
          continue;
        }
        const keep = partialSuffixLen(buf, "</think>");
        const safe = buf.slice(0, buf.length - keep);
        if (safe) onThink(safe);
        buf = buf.slice(buf.length - keep);
        break;
      }
    }
  };

  const flush = () => {
    if (!buf) return;
    if (inThink) onThink(buf);
    else onText(buf);
    buf = "";
  };

  return { push, flush };
}

async function* iteratePromptStream(
  stream: AsyncIterable<string> | ReadableStream<string>,
  signal: AbortSignal
): AsyncGenerator<string, void, unknown> {
  const anyStream = stream as AsyncIterable<string> & { getReader?: () => ReadableStreamDefaultReader<string> };
  if (typeof anyStream.getReader === "function") {
    const reader = anyStream.getReader();
    const onAbort = () => {
      void reader.cancel().catch(() => {});
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value !== undefined && value !== null) {
          yield typeof value === "string" ? value : String(value);
        }
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
      try {
        reader.releaseLock();
      } catch {
        /* already released */
      }
    }
    return;
  }
  if (typeof anyStream[Symbol.asyncIterator] === "function") {
    const it = anyStream[Symbol.asyncIterator]();
    try {
      while (true) {
        if (signal.aborted) break;
        const { value, done } = await it.next();
        if (done) break;
        if (value !== undefined && value !== null) {
          yield typeof value === "string" ? value : String(value);
        }
      }
    } finally {
      if (signal.aborted && typeof it.return === "function") {
        await it.return().catch(() => {});
      }
    }
    return;
  }
  throw new ChromeAiError("unsupported_param", "Chrome LanguageModel stream is neither async iterable nor readable.");
}

/**
 * Execute a streaming completion against Chrome Built-in AI (`LanguageModel`),
 * wrapping output into Obsidian `Block` items (`think` / `text`) with TTFT and stall watchdogs.
 */
export async function streamChromeAi(opts: StreamChromeAiOptions): Promise<StreamChromeAiResult> {
  const {
    messages,
    signal,
    ttftTimeoutMs = 25_000,
    idleTimeoutMs = 35_000,
    baseBlocks = [],
    onUpdate,
  } = opts;

  if (signal.aborted) throw new Error("Stopped.");

  const lm = getLanguageModelGlobal();
  if (!lm || typeof lm.create !== "function") {
    throw new ChromeAiError("network", "Chrome Built-in AI (LanguageModel) is unavailable in this browser.");
  }

  const availability = await getChromeAiAvailability();
  if (availability === "unavailable") {
    throw new ChromeAiError("network", "Chrome Built-in AI (Gemini Nano) is unavailable on this device or browser.");
  }
  if (availability === "downloading") {
    throw new ChromeAiError("network", "Chrome Built-in AI model is still downloading. Try again once ready.");
  }

  const { initialPrompts, input } = buildChromeAiPrompts(messages);
  const started = nowMs();

  const localAc = new AbortController();
  let abortReason: "user" | "ttft" | "stall" | null = null;
  const onUserAbort = () => {
    abortReason = "user";
    localAc.abort();
  };
  if (signal.aborted) throw new Error("Stopped.");
  signal.addEventListener("abort", onUserAbort, { once: true });

  let ttftTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
    abortReason = "ttft";
    localAc.abort();
  }, Math.max(5_000, ttftTimeoutMs));

  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  const resetStall = () => {
    if (stallTimer !== undefined) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      abortReason = "stall";
      localAc.abort();
    }, Math.max(5_000, idleTimeoutMs));
  };

  let session: ChromeAiSession | null = null;
  const turnBlocks: Block[] = [];
  let thinkBlock: Extract<Block, { type: "think" }> | null = null;
  let thinkStart = 0;
  let textBlock: Extract<Block, { type: "text" }> | null = null;
  let roundText = "";
  let emittedTokens = 0;
  let firstTokenAt: number | null = null;

  const combinedBlocks = () => [...baseBlocks, ...turnBlocks];
  const fullText = () =>
    combinedBlocks()
      .filter((b): b is Extract<Block, { type: "text" }> => b.type === "text")
      .map((b) => b.text)
      .join("\n\n");

  const emitUpdate = () => {
    onUpdate?.(combinedBlocks(), fullText());
  };

  const parser = createInlineThinkParser(
    (thinkDelta) => {
      if (!thinkDelta) return;
      if (firstTokenAt === null) firstTokenAt = nowMs();
      emittedTokens += thinkDelta.length;
      if (!thinkBlock) {
        thinkBlock = { type: "think", text: "" };
        thinkStart = Date.now();
        turnBlocks.push(thinkBlock);
      }
      thinkBlock.text += thinkDelta;
      emitUpdate();
    },
    (textDelta) => {
      if (!textDelta) return;
      const cleaned = roundText.length === 0 ? textDelta.replace(/^\s+/, "") : textDelta;
      if (!cleaned) return;
      if (firstTokenAt === null) firstTokenAt = nowMs();
      emittedTokens += cleaned.length;
      if (thinkBlock && !thinkBlock.done) {
        thinkBlock.done = true;
        thinkBlock.seconds = Math.max(1, Math.round((Date.now() - thinkStart) / 1000));
      }
      if (!textBlock) {
        textBlock = { type: "text", text: "" };
        turnBlocks.push(textBlock);
      }
      textBlock.text += cleaned;
      roundText += cleaned;
      emitUpdate();
    }
  );

  try {
    try {
      session = await lm.create({
        ...(initialPrompts.length ? { initialPrompts } : {}),
        signal: localAc.signal,
      });
    } catch (e) {
      if (signal.aborted || abortReason === "user") throw new Error("Stopped.");
      if (abortReason === "ttft") {
        throw new ChromeAiError("timeout", "Chrome Built-in AI timed out initializing session.", false);
      }
      const msg = e instanceof Error ? e.message : String(e);
      if (/NotAllowedError|gesture|activation/i.test(msg)) {
        throw new ChromeAiError(
          "network",
          "Chrome Built-in AI requires downloading Gemini Nano from a direct user action (click Test in Settings → Model provider).",
          false
        );
      }
      throw new ChromeAiError("server", `Chrome Built-in AI failed to start: ${msg}`, false);
    }

    if (typeof session.promptStreaming === "function") {
      const stream = session.promptStreaming(input, { signal: localAc.signal });
      for await (const chunk of iteratePromptStream(stream, localAc.signal)) {
        if (signal.aborted || abortReason === "user") throw new Error("Stopped.");
        if (abortReason === "ttft") throw new ChromeAiError("timeout", "Chrome Built-in AI timed out waiting for first token.", emittedTokens > 0);
        if (abortReason === "stall") throw new ChromeAiError("stall", "Chrome Built-in AI stopped streaming.", emittedTokens > 0);

        if (ttftTimer !== undefined) {
          clearTimeout(ttftTimer);
          ttftTimer = undefined;
        }
        resetStall();
        parser.push(chunk);
      }
      if (signal.aborted || abortReason === "user") throw new Error("Stopped.");
      if (abortReason === "ttft") throw new ChromeAiError("timeout", "Chrome Built-in AI timed out waiting for first token.", emittedTokens > 0);
      if (abortReason === "stall") throw new ChromeAiError("stall", "Chrome Built-in AI stopped streaming.", emittedTokens > 0);
    } else if (typeof session.prompt === "function") {
      const reply = await session.prompt(input, { signal: localAc.signal });
      if (ttftTimer !== undefined) {
        clearTimeout(ttftTimer);
        ttftTimer = undefined;
      }
      parser.push(String(reply || ""));
    } else {
      throw new ChromeAiError("unsupported_param", "Chrome LanguageModel session lacks promptStreaming().", false);
    }

    parser.flush();

    const activeThink = thinkBlock as Extract<Block, { type: "think" }> | null;
    if (activeThink && !activeThink.done) {
      activeThink.done = true;
      activeThink.seconds = Math.max(1, Math.round((Date.now() - thinkStart) / 1000));
      emitUpdate();
    }

    if (!roundText.trim() && !(activeThink && activeThink.text.trim())) {
      throw new ChromeAiError("empty_stream", "Chrome Built-in AI returned an empty response.", emittedTokens > 0);
    }

    const totalMs = Math.max(1, Math.round(nowMs() - started));
    const ttftMs = firstTokenAt !== null ? Math.max(1, Math.round(firstTokenAt - started)) : totalMs;

    let measuredIn = 0;
    if (typeof session.inputUsage === "number" && Number.isFinite(session.inputUsage) && session.inputUsage > 0) {
      measuredIn = Math.round(session.inputUsage);
    } else if (typeof session.measureInputUsage === "function") {
      try {
        const m = await session.measureInputUsage(input);
        if (Number.isFinite(m) && m > 0) measuredIn = Math.round(m);
      } catch {
        /* ignore measurement errors */
      }
    }

    return {
      blocks: combinedBlocks(),
      turnBlocks,
      text: fullText(),
      roundText,
      tokens: { in: measuredIn, out: 0 },
      ...(measuredIn > 0 ? { contextTokens: measuredIn } : {}),
      usageMeasured: false,
      ttftMs,
      latencyMs: totalMs,
    };
  } catch (e) {
    if (signal.aborted || abortReason === "user") throw new Error("Stopped.");
    if (e instanceof ChromeAiError) throw e;
    if (abortReason === "ttft") {
      throw new ChromeAiError("timeout", "Chrome Built-in AI timed out waiting for first token.", emittedTokens > 0);
    }
    if (abortReason === "stall") {
      throw new ChromeAiError("stall", "Chrome Built-in AI stalled while streaming.", emittedTokens > 0);
    }
    const msg = e instanceof Error ? e.message : String(e);
    throw new ChromeAiError("server", msg || "Chrome Built-in AI failed.", emittedTokens > 0);
  } finally {
    if (ttftTimer !== undefined) clearTimeout(ttftTimer);
    if (stallTimer !== undefined) clearTimeout(stallTimer);
    signal.removeEventListener("abort", onUserAbort);
    try {
      session?.destroy?.();
    } catch {
      /* ignore session cleanup errors */
    }
  }
}
