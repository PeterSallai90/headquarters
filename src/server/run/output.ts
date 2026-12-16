// #48, ADR 0012 rule 10: the last lines of a command's output, held in memory only. Pure, no timers.
// Output is untrusted text: escape sequences and control characters are removed, long lines are cut.
import { StringDecoder } from "node:string_decoder";

export interface OutputLine {
  seq: number;
  stream: "out" | "err";
  text: string;
  cut: boolean;
}

export interface OutputBuffer {
  push(stream: "out" | "err", chunk: Buffer): void;
  end(stream: "out" | "err"): void;
  lines(): OutputLine[];
  dropped(): number;
}

export interface OutputOptions {
  maxLines?: number;
  maxLineChars?: number;
  /** Called with the cleaned text of every finished line. */
  onLine?: (text: string) => void;
}

/* biome-ignore-start lint/suspicious/noControlCharactersInRegex: control characters are exactly what is removed */
const OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\|$)/g;
const CSI = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const OTHER_ESC = /\u001b[@-Z\\-_]/g;
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/g;
/* biome-ignore-end lint/suspicious/noControlCharactersInRegex: see above */

/** The line without escape sequences and control characters (a tab stays). */
export function cleanLine(raw: string): string {
  return raw.replace(OSC, "").replace(CSI, "").replace(OTHER_ESC, "").replace(CONTROL, "");
}

interface StreamState {
  decoder: StringDecoder;
  partial: string;
  overflow: boolean;
}

export function createOutputBuffer(options: OutputOptions = {}): OutputBuffer {
  const maxLines = options.maxLines ?? 200;
  const maxChars = options.maxLineChars ?? 2000;
  // Escape sequences are removed when the line is finished, so the raw text may be longer than the shown text.
  const maxRaw = maxChars * 2;
  const ring: OutputLine[] = [];
  let dropped = 0;
  let seq = 0;
  const states = {
    out: { decoder: new StringDecoder("utf8"), partial: "", overflow: false } as StreamState,
    err: { decoder: new StringDecoder("utf8"), partial: "", overflow: false } as StreamState,
  };

  function finish(stream: "out" | "err", st: StreamState): void {
    let raw = st.partial;
    if (raw.endsWith("\r")) raw = raw.slice(0, -1);
    let text = cleanLine(raw);
    let cut = st.overflow;
    if (text.length > maxChars) {
      text = text.slice(0, maxChars);
      cut = true;
    }
    st.partial = "";
    st.overflow = false;
    seq += 1;
    ring.push({ seq, stream, text, cut });
    if (ring.length > maxLines) {
      ring.shift();
      dropped += 1;
    }
    options.onLine?.(text);
  }

  function append(st: StreamState, piece: string): void {
    if (st.overflow || piece === "") return;
    const room = maxRaw - st.partial.length;
    if (piece.length > room) {
      st.partial += piece.slice(0, room);
      st.overflow = true;
    } else {
      st.partial += piece;
    }
  }

  function feed(stream: "out" | "err", text: string): void {
    const st = states[stream];
    let pos = 0;
    while (pos < text.length) {
      const nl = text.indexOf("\n", pos);
      if (nl === -1) {
        append(st, text.slice(pos));
        return;
      }
      append(st, text.slice(pos, nl));
      finish(stream, st);
      pos = nl + 1;
    }
  }

  return {
    push(stream, chunk) {
      if (chunk.length > 0) feed(stream, states[stream].decoder.write(chunk));
    },
    end(stream) {
      const st = states[stream];
      feed(stream, st.decoder.end());
      if (st.partial !== "" || st.overflow) finish(stream, st);
    },
    lines: () => ring.map((l) => ({ ...l })),
    dropped: () => dropped,
  };
}
