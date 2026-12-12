"use client";

import { Component, useMemo, type ReactNode } from "react";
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

/** Draws one saved A2UI panel. Figures are as of when the reply was made. */
export function ChatSurface({ record }: { record: ChatSurfaceRecord }) {
  const surface = useMemo(() => {
    try {
      const processor = new MessageProcessor([chatCatalog], undefined, { version: A2UI_VERSION });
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
        <p className="text-muted-foreground mt-1 text-xs">As of {asOf(record.createdAt)}</p>
      </div>
    </Guard>
  );
}
