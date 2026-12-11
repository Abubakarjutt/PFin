import { createTRPCRouter } from "@/server/trpc";
import { authRouter } from "@/server/routers/auth";
import { orgRouter } from "@/server/routers/org";
import { subscriptionRouter } from "@/server/routers/subscription";
import { gdprRouter } from "@/server/routers/gdpr";
// EasyFinance module
import { statementTransactionsRouter } from "./routers/statementTransactions";
import { pfCyclesRouter } from "@/server/routers/pfCycles";
import { taxReportRouter } from "@/server/routers/taxReport";
import { budgetsRouter } from "@/server/routers/budgets";
import { voiceRouter } from "@/server/routers/voice";
import { chatRouter } from "@/server/routers/chat";
import { budgetPlansRouter } from "@/server/routers/budgetPlans";
import { goalsRouter } from "@/server/routers/goals";
import { recurringItemsRouter } from "@/server/routers/recurringItems";
import { watchlistsRouter } from "@/server/routers/watchlists";
import { smsImportRouter } from "@/server/routers/smsImport";
import { categoryRulesRouter } from "@/server/routers/categoryRules";

export const appRouter = createTRPCRouter({
  auth: authRouter,
  org: orgRouter,
  subscription: subscriptionRouter,
  gdpr: gdprRouter,
  // EasyFinance module
  statementTransactions: statementTransactionsRouter,
  pfCycles: pfCyclesRouter,
  taxReport: taxReportRouter,
  budgets: budgetsRouter,
  budgetPlans: budgetPlansRouter,
  chat: chatRouter,
  voice: voiceRouter,
  goals: goalsRouter,
  recurringItems: recurringItemsRouter,
  watchlists: watchlistsRouter,
  smsImport: smsImportRouter,
  categoryRules: categoryRulesRouter,
  });

export type AppRouter = typeof appRouter;
