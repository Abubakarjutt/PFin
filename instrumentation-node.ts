// Runs once per Next.js server process boot (Node.js runtime only — this
// hook also fires for the edge runtime, which has no Prisma access).
export async function registerNode() {
  const { db } = await import("@/lib/db");
  if (process.platform === "darwin") {
    try {
      const messagesDb = await import("@/server/services/sms/messages-db");
      const { processSms } = await import("@/server/services/sms/sms-import.service");
      const { startSmsPoller } = await import("@/server/services/sms/sms-poller.service");
      console.info("[sms] chat.db access:", await messagesDb.checkChatDbAccess());
      const { createImportCategorizer } = await import("@/server/services/categorize/category-rules.service");
      startSmsPoller({
        db,
        readMessages: messagesDb.readMessages,
        processSms,
        createCategorizer: (orgId) => createImportCategorizer(db, orgId),
        now: () => new Date(),
      });
    } catch (err) {
      console.error("[sms] poller failed to start:", err);
    }
  }
}
