"use client";

import { Component, useEffect, useMemo, useRef, type ReactNode } from "react";
import { MessageProcessor } from "@a2ui/web_core";
import { A2uiSurface } from "@a2ui/react";
import { A2UI_VERSION, type ChatSurfaceRecord } from "@/lib/a2ui/catalog";
import { chatCatalog } from "./catalog";

/** A panel that fails to draw must not take the conversation down with it. */
class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

const asOf = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export interface SurfaceAction {
  name: string;
  context: Record<string, unknown>;
}

/** Draws one A2UI panel. Figures are as of `record.createdAt`. */
export function ChatSurface({
  record,
  onAction,
  dated = true,
}: {
  record: ChatSurfaceRecord;
  /** A user gesture inside the panel. The caller decides which names it honours. */
  onAction?: (action: SurfaceAction) => void;
  /** Say when the figures were read. */
  dated?: boolean;
}) {
  const handler = useRef(onAction);
  useEffect(() => {
    handler.current = onAction;
  }, [onAction]);
  const surface = useMemo(() => {
    try {
      const processor = new MessageProcessor(
        [chatCatalog],
        (action) => handler.current?.({ name: action.name, context: action.context }),
        { version: A2UI_VERSION }
      );
      processor.processMessages(record.messages as never);
      return processor.model.getSurface(record.surfaceId);
    } catch {
      return undefined;
    }
  }, [record]);
  if (!surface) return null;
  return (
    <Guard>
      <div className="w-full" data-testid="chat-surface" data-component={record.component}>
        <A2uiSurface surface={surface} />
        {dated && <p className="text-muted-foreground mt-1 text-xs">As of {asOf(record.createdAt)}</p>}
      </div>
    </Guard>
  );
}
