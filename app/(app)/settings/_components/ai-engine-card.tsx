"use client";

import { useEffect, useState } from "react";
import { getOllama, type OllamaProgress, type OllamaStatus } from "@/lib/desktop";
import { Button } from "@/components/ui/button";

// The local AI engine (Ollama + Gemma) that powers the chat and the budget
// planner. Desktop app only: the card hides itself in a plain browser.
export function AiEngineCard() {
  const ollama = getOllama();
  const [status, setStatus] = useState<OllamaStatus | null>(null);
  const [progress, setProgress] = useState<OllamaProgress | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!ollama) return;
    let alive = true;
    void ollama.status().then((s) => alive && setStatus(s));
    const offStatus = ollama.onStatusChange((s) => alive && setStatus(s));
    const offProgress = ollama.onProgress((p) => alive && setProgress(p));
    return () => {
      alive = false;
      offStatus();
      offProgress();
    };
  }, [ollama]);

  if (!ollama) return null;

  const run = async (fn: () => Promise<OllamaStatus>) => {
    setBusy(true);
    setProgress(null);
    try {
      setStatus(await fn());
    } finally {
      setBusy(false);
    }
  };

  const headline = !status
    ? "Checking…"
    : status.ready
      ? "Ready"
      : !status.binaryInstalled
        ? "Not installed"
        : !status.serverRunning
          ? "Not running"
          : "Model missing";

  return (
    <div className="border-border bg-card space-y-4 rounded-xl border p-6">
      <h2 className="text-muted-foreground text-sm font-semibold tracking-wide uppercase">
        AI Assistant
      </h2>
      <p className="text-muted-foreground text-sm">
        The chat and the budget planner run on a model on this computer
        {status ? ` (${status.model})` : ""}. Nothing you type leaves your Mac.
      </p>
      <div className="flex items-center justify-between gap-4">
        <div className="text-sm">
          <span className="font-medium">{headline}</span>
          {status?.version ? (
            <span className="text-muted-foreground"> · Ollama {status.version}</span>
          ) : null}
        </div>
        <div className="flex gap-2">
          {status && !status.ready && status.binaryInstalled && !status.serverRunning && (
            <Button size="sm" disabled={busy} onClick={() => run(() => ollama.start())}>
              Start
            </Button>
          )}
          {status && !status.ready && status.serverRunning && !status.modelAvailable && (
            <Button size="sm" disabled={busy} onClick={() => run(() => ollama.pull())}>
              Download {status.model}
            </Button>
          )}
          {status && !status.binaryInstalled && (
            <Button size="sm" disabled={busy} onClick={() => run(() => ollama.setup())}>
              Set up
            </Button>
          )}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => ollama.status())}>
            Check again
          </Button>
        </div>
      </div>
      {busy && progress?.message ? (
        <p className="text-muted-foreground text-xs">
          {progress.message}
          {typeof progress.pct === "number" ? ` ${Math.round(progress.pct)}%` : ""}
        </p>
      ) : null}
      {progress?.phase === "error" ? (
        <p className="text-destructive text-xs">{progress.message}</p>
      ) : null}
    </div>
  );
}
