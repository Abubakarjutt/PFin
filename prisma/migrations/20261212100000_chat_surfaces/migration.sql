-- Interactive A2UI panels saved with a chat reply.
ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "surfaces" JSONB;
