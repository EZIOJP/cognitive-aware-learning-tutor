/**
 * Conversational Voice Teaching Loop for LearnHarness:
 * - Sentence-level streaming TTS queue (/api/voice/tts Edge/Piper with Web Speech fallback)
 * - Instant barge-in (stop() interrupts audio immediately)
 * - Unified mic dictation (MediaRecorder -> /api/voice/stt faster-whisper, with browser SpeechRecognition fallback)
 */

import { learningApiUrl } from "@/api/learnHarnessClient";

export class LearnSpeechQueue {
  private queue: string[] = [];
  private buffer = "";
  private playing = false;
  private currentAudio: HTMLAudioElement | null = null;
  private aborted = false;

  pushDelta(delta: string): void {
    if (this.aborted) this.aborted = false;
    this.buffer += delta;
    // Flush complete sentences for low-latency streaming playback
    const parts = this.buffer.split(/(?<=[.!?])\s+|\n+/);
    if (parts.length > 1) {
      const remainder = parts.pop() ?? "";
      for (const sentence of parts) {
        const clean = sentence.trim();
        if (clean.length >= 6 && !clean.startsWith("<<<")) {
          this.queue.push(clean);
        }
      }
      this.buffer = remainder;
      void this.pump();
    }
  }

  flush(): void {
    const rem = this.buffer.trim();
    this.buffer = "";
    if (rem.length >= 3 && !rem.startsWith("<<<")) {
      this.queue.push(rem);
      void this.pump();
    }
  }

  stop(): void {
    this.aborted = true;
    this.queue = [];
    this.buffer = "";
    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio.src = "";
      this.currentAudio = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    this.playing = false;
  }

  private async pump(): Promise<void> {
    if (this.playing) return;
    this.playing = true;
    try {
      while (this.queue.length > 0 && !this.aborted) {
        const sentence = this.queue.shift()!;
        await this.speakSentence(sentence);
      }
    } finally {
      this.playing = false;
    }
  }

  private async speakSentence(sentence: string): Promise<void> {
    if (this.aborted) return;
    try {
      const res = await fetch(learningApiUrl("/api/voice/tts"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: sentence }),
      });
      if (res.ok && !this.aborted) {
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        await new Promise<void>((resolve) => {
          const audio = new Audio(url);
          this.currentAudio = audio;
          const cleanup = () => {
            URL.revokeObjectURL(url);
            if (this.currentAudio === audio) this.currentAudio = null;
            resolve();
          };
          audio.onended = cleanup;
          audio.onerror = cleanup;
          audio.play().catch(cleanup);
        });
        return;
      }
    } catch {
      // fall back to browser Web Speech API
    }

    if (this.aborted || typeof window === "undefined" || !("speechSynthesis" in window)) return;
    await new Promise<void>((resolve) => {
      const utter = new SpeechSynthesisUtterance(sentence.replace(/[*#`_~]/g, " "));
      utter.rate = 1.05;
      utter.onend = () => resolve();
      utter.onerror = () => resolve();
      window.speechSynthesis.speak(utter);
    });
  }
}

export interface DictationHandle {
  stop: () => void;
}

/**
 * Starts push-to-talk dictation. Uses browser SpeechRecognition for instant low-latency
 * streaming, or MediaRecorder -> /api/voice/stt (faster-whisper) when preferred/available.
 */
export function startVoiceDictation(opts: {
  onTranscript: (text: string, isFinal: boolean) => void;
  onEnd: () => void;
  onError?: (msg: string) => void;
}): DictationHandle {
  // 1. Try MediaRecorder -> /api/voice/stt (local faster-whisper) if supported
  const win = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognition;
    webkitSpeechRecognition?: new () => SpeechRecognition;
  };
  const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

  if (SpeechRec) {
    const rec = new SpeechRec();
    rec.lang = "en-US";
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (ev: SpeechRecognitionEvent) => {
      let transcript = "";
      let isFinal = false;
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        transcript += ev.results[i][0].transcript;
        if (ev.results[i].isFinal) isFinal = true;
      }
      if (transcript.trim()) opts.onTranscript(transcript.trim(), isFinal);
    };
    rec.onerror = (ev: SpeechRecognitionErrorEvent) => {
      opts.onError?.(ev.error || "Speech recognition error");
      opts.onEnd();
    };
    rec.onend = () => opts.onEnd();
    rec.start();
    return { stop: () => rec.stop() };
  }

  // 2. Fallback: MediaRecorder -> backend /api/voice/stt (faster-whisper)
  let recorder: MediaRecorder | null = null;
  let stream: MediaStream | null = null;
  const chunks: Blob[] = [];

  navigator.mediaDevices
    .getUserMedia({ audio: true })
    .then((s) => {
      stream = s;
      recorder = new MediaRecorder(s);
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      recorder.onstop = async () => {
        stream?.getTracks().forEach((t) => t.stop());
        try {
          const blob = new Blob(chunks, { type: "audio/webm" });
          const fd = new FormData();
          fd.append("audio", blob, "dictation.webm");
          const res = await fetch(learningApiUrl("/api/voice/stt"), {
            method: "POST",
            body: fd,
          });
          if (res.ok) {
            const data = (await res.json()) as { text?: string };
            if (data.text) opts.onTranscript(data.text, true);
          } else {
            opts.onError?.("Local STT unavailable");
          }
        } catch (e) {
          opts.onError?.(e instanceof Error ? e.message : "STT request failed");
        } finally {
          opts.onEnd();
        }
      };
      recorder.start();
    })
    .catch((e) => {
      opts.onError?.(e instanceof Error ? e.message : "Microphone permission denied");
      opts.onEnd();
    });

  return {
    stop: () => {
      if (recorder && recorder.state !== "inactive") recorder.stop();
      else {
        stream?.getTracks().forEach((t) => t.stop());
        opts.onEnd();
      }
    },
  };
}
