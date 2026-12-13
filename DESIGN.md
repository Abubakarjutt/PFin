---
name: Trivio PF
description: A private personal-finance ledger on warm paper, with forest-green trust, serif headings and exact mono numbers.
colors:
  paper-cream: "#F4F3EF"
  ink: "#0F1117"
  ledger-green: "#1A6644"
  green-mist: "#EBF5F0"
  card-white: "#FFFFFF"
  slate-note: "#646978"
  rule-warm: "#E4E1D8"
  alert-red: "#C05151"
  watch-amber: "#C9A86A"
  sage: "#93C4AE"
  obsidian: "#0D121C"
  obsidian-raised: "#161D2D"
  obsidian-text: "#BCC3D2"
  nav-blue: "#5382EA"
  amber-text: "#7A5C14"
  red-text: "#A63F3F"
  chart-forest: "#2E8B57"
  chart-gold: "#D4A854"
  chart-slate: "#5B7F95"
  chart-plum: "#8C6BA8"
  chart-rest: "#B8B5AC"
  auth-hero-deep: "#081B12"
  auth-hero: "#0A2116"
  auth-hero-mid: "#0C2A1B"
  auth-hero-lift: "#0F2E1C"
  auth-hero-edge: "#0E2D1D"
  auth-ring-sage: "#86EFAC"
  auth-ring-rose: "#FCA5A5"
  auth-border: "#E2E8F0"
  email-ink: "#374151"
  email-muted: "#6B7180"
  email-faint: "#9CA3AF"
  email-rule: "#D1D5DB"
  email-warn: "#D97706"
  chart-grid: "#C4C4C4"
  danger-strong: "#C04545"
  green-deep: "#2E7D52"
  amber-deep: "#8A6A1F"
  tint-blue: "hsl(221 78% 38% / 0.15)"
  tint-violet: "hsl(262 78% 58% / 0.08)"
  tint-green: "hsl(142 70% 45% / 0.06)"
typography:
  display:
    fontFamily: "Fraunces, ui-serif, Georgia, serif"
    fontSize: "1.75rem"
    fontWeight: 500
    lineHeight: 1.1
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "Fraunces, ui-serif, Georgia, serif"
    fontSize: "1.125rem"
    fontWeight: 500
    lineHeight: 1.3
    letterSpacing: "-0.025em"
  body:
    fontFamily: "DM Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: "DM Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    letterSpacing: "0.1em"
  stat:
    fontFamily: "Fraunces, ui-serif, Georgia, serif"
    fontSize: "2rem"
    fontWeight: 500
    lineHeight: 1.1
    letterSpacing: "-0.03em"
  hero:
    fontFamily: "Fraunces, ui-serif, Georgia, serif"
    fontSize: "clamp(2.5rem, 4vw, 3.75rem)"
    fontWeight: 500
    lineHeight: 1.05
    letterSpacing: "-0.03em"
  sidebar-brand:
    fontFamily: "Fraunces, ui-serif, Georgia, serif"
    fontSize: "1rem"
    fontWeight: 500
  numeral-404:
    fontFamily: "Fraunces, ui-serif, Georgia, serif"
    fontSize: "120px"
    fontWeight: 500
  email-subtitle:
    fontFamily: "system-ui, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
  email-title:
    fontFamily: "system-ui, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 600
  email-body:
    fontFamily: "system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
  numeric:
    fontFamily: "DM Mono, ui-monospace, monospace"
    fontSize: "0.8125rem"
    fontWeight: 400
    letterSpacing: "-0.01em"
    fontFeature: "'tnum'"
rounded:
  sm: "6px"
  md: "8px"
  lg: "10px"
  xl: "14px"
  2xl: "18px"
  nav: "9px"
  pill: "100px"
  hairline: "2px"
  marker: "3px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.ledger-green}"
    textColor: "{colors.card-white}"
    rounded: "{rounded.xl}"
    height: "36px"
    padding: "8px 16px"
  button-outline:
    backgroundColor: "{colors.card-white}"
    textColor: "{colors.ink}"
    rounded: "{rounded.xl}"
    height: "36px"
    padding: "8px 16px"
  button-secondary:
    backgroundColor: "{colors.green-mist}"
    textColor: "{colors.ink}"
    rounded: "{rounded.xl}"
    height: "36px"
    padding: "8px 16px"
  card:
    backgroundColor: "{colors.card-white}"
    textColor: "{colors.ink}"
    rounded: "{rounded.2xl}"
    padding: "24px"
  input:
    backgroundColor: "{colors.card-white}"
    textColor: "{colors.ink}"
    rounded: "{rounded.xl}"
    height: "36px"
    padding: "8px 12px"
  sidebar:
    backgroundColor: "{colors.obsidian}"
    textColor: "{colors.obsidian-text}"
    width: "232px"
---

# Design System: Trivio PF

## Overview

**Creative North Star: "The Private Ledger"**

A well-kept personal ledger that happens to live on your own machine. Warm cream paper under white cards, serif headings like a bound book, and every figure set in tabular mono so columns of money line up and can be trusted. A single forest green carries trust and "on track"; amber and a muted red speak only when something needs watching. The dark obsidian sidebar frames the paper like a desk edge, so the working surface stays calm.

Density is moderate and unhurried: this is an Operate surface people open on payday to understand a month, not a dashboard to stare at. Brand lives in details (the serif, the numbers, the faint paper grain), not in decoration. The product promises privacy, so the interface avoids anything that reads as flashy, sales-driven or alarmist.

**Key Characteristics:**
- Warm paper canvas, white cards, hairline shadows instead of borders.
- Serif for headings and big figures, sans for UI text, mono with tabular figures for every amount.
- One green accent; amber and red reserved for status.
- Soft, tactile components: generous radii, a small press-down on buttons.
- Motion is a short rise-in on arrival; it never loops or distracts.

## Colors

A cream-and-green palette: restrained, warm and financial without being corporate blue.

### Primary
- **Ledger Green** (#1A6644): the single brand and action colour. Primary buttons, links, focus rings, "on track" status, progress fills, positive figures. Appears on a small share of any screen.

### Secondary
- **Green Mist** (#EBF5F0): secondary buttons, muted and accent surfaces, selected rows.
- **Sage** (#93C4AE): chart fills and light tints of the primary family.

### Tertiary (status)
- **Watch Amber** (#C9A86A): "watch" status, the paper-warm highlight on text selection, secondary chart series.
- **Alert Red** (#C05151): over-budget, destructive confirmation, expense deltas. Destructive buttons use the system red (#EF4444).

### Neutral
- **Paper Cream** (#F4F3EF): app background.
- **Card White** (#FFFFFF): cards, inputs, popovers.
- **Ink** (#0F1117): body text and headings.
- **Slate Note** (#646978): secondary text, captions, placeholders (at reduced opacity).
- **Rule Warm** (#E4E1D8): borders and dividers; warm, never grey-blue.
- **Obsidian** (#0D121C), **Obsidian Raised** (#161D2D), **Obsidian Text** (#BCC3D2): the sidebar. **Nav Blue** (#5382EA) marks sidebar focus and active accents.

The app is light only: there is no dark palette or theme toggle.

Amber and red as **text** use darker twins so they pass 4.5:1: Watch Amber text #7A5C14, Alert Red text #A63F3F (via `textTone` in `app/(app)/budgets/_components/types.ts`). The lighter values stay for fills, bars and chips.

### Chart palette
Category charts cycle through Ledger Green, Watch Amber, Sage, Alert Red, then **Chart Forest** (#2E8B57), **Chart Gold** (#D4A854), **Chart Slate** (#5B7F95) and **Chart Plum** (#8C6BA8). Small remaining categories fold into **Chart Rest** (#B8B5AC). Chart tick labels are 12px Slate Note.

### Surface exceptions
These values are intentional and live outside the app palette.
- **Auth hero** (sign in, register, forgot and reset password, all through `AuthShell`): a deep forest panel of Auth Hero Deep (#081B12), Auth Hero (#0A2116), Auth Hero Mid (#0C2A1B), Auth Hero Lift (#0F2E1C) and Auth Hero Edge (#0E2D1D), with faint Sage (#86EFAC) and Rose (#FCA5A5) ring glows at 7% and a slate border (#E2E8F0) on the form side. It is the only dark-green surface; in-app pages never use it.
- **Email templates** (`lib/resend.ts`): email clients cannot read CSS variables, so mail uses fixed greys: Email Ink (#374151), Email Muted (#6B7180), Email Faint (#9CA3AF), Email Rule (#D1D5DB) and Email Warn (#D97706).
- **Sidebar and chart tints**: translucent blue, violet and green washes (`globals.css`, 15%, 8% and 6%) behind the shell; chart gridlines use #C4C4C4; deep text twins #2E7D52 (green), #8A6A1F (amber) and #C04545 (strong danger) are for small text on tinted fills.

### Named Rules
**The One Green Rule.** Ledger Green is the only accent. Amber and red mean status, never decoration.
**The Warm Edge Rule.** Borders and dividers use the warm rule colour (#E4E1D8). No cool grey lines on cream.

## Typography

**Display Font:** Fraunces (with Georgia, serif)
**Body Font:** DM Sans (with system-ui, sans-serif)
**Label/Mono Font:** DM Mono (with ui-monospace)

**Character:** A bookish serif for headings and big numbers over a friendly geometric sans, with a mono for money. Fonts ship inside the app, so nothing is fetched from the network.

### Hierarchy
- **Display** (Fraunces 500, 1.75rem, 1.1): page titles and KPI figures, tight tracking (-0.03em).
- **Headline** (Fraunces 500, ~1.125rem, 1.3): card and section titles.
- **Body** (DM Sans 400, 0.875rem, 1.6): UI text and descriptions; keep prose near 65ch.
- **Label** (DM Sans 600, 0.75rem, +0.1em, uppercase): KPI captions, table heads, sidebar section labels.
- **Stat** (Fraunces 500, 2rem): the large figure on the goals page.
- **Hero** (Fraunces 500, clamp 2.5rem to 3.75rem): the login and register headline only.
- **Email** (system sans, 1.5rem title and 0.9375rem body): mail templates only, since email cannot load the app fonts.
- **404 numeral** (120px): a one-off display size on the not-found page.
- **Numeric** (DM Mono, tabular figures, -0.01em): every amount, percentage and count, via the `.num` utility.

### Named Rules
**The Tabular Money Rule.** Any amount is mono with tabular figures so digits align down a column.

## Layout

Fixed 232px obsidian sidebar (a mobile header replaces it below the `md` breakpoint) on the left; the cream canvas scrolls beside it. Pages use a page header (title, one-line description, optional action) over a content column of cards, capped around 64-80rem with 32px side padding and 24px between blocks. KPI rows use a 1/2/4-column grid; analytical cards use 2-3 column grids that collapse to one on narrow windows. Spacing runs on a 4px base (8, 16, 24, 32). The desktop shell reserves a transparent drag strip at the top of the window on macOS. Page padding is 16px on narrow windows and 32px from `md` up. The chat panel is 400x600 but never larger than the viewport minus 32px. On touch screens (`pointer: coarse`) buttons and inputs grow to 44px.

## Elevation & Depth

Hybrid: surfaces are flat at rest with a hairline ring plus a very soft ambient shadow, so cards float just off the cream. Depth is tonal first (cream under white under obsidian), shadow second.

### Shadow Vocabulary
- **Card** (`0 0 0 1px rgba(15,17,23,0.04), 0 1px 2px rgba(15,17,23,0.04), 0 8px 24px -8px rgba(15,17,23,0.08)`): the standard card on pages.
- **Card (utility)** (`0 1px 2px rgb(0 0 0 / .04), 0 2px 8px -2px rgb(0 0 0 / .06), 0 0 0 1px rgb(0 0 0 / .03)`): the `shadow-card` class on UI-kit cards; `shadow-card-md` and `shadow-card-lg` step it up for popovers and dialogs.
- **Control** (`0 1px 2px rgb(0 0 0 / .05)`): outline buttons and inputs.

### Named Rules
**The Quiet Lift Rule.** Shadows are ambient and low. Nothing glows, and elevation never signals status.

## Shapes

Soft and rounded: controls (buttons, inputs) 14px, cards 18px, icon chips 12px, small buttons 10px, pills fully round (100px). The sidebar nav items use 9px with a 3px active marker, and a 2px hairline rounds thin progress tracks. Corners are consistent within a family so nested elements step down one size. The three-pixel colour bar across the top of a KPI card is the one signature shape detail.

## Components

### Buttons
- **Shape:** 14px radius, 36px tall (32px small, 44px large), semibold 14px text.
- **Primary:** Ledger Green fill, white text, a hairline lift; hover darkens to 90%.
- **Outline:** white fill, warm hairline border, soft control shadow; hover tints to muted.
- **Secondary / Ghost / Link:** Green Mist fill; ghost shows a muted wash on hover only; link is green underlined on hover.
- **Press / Focus:** active scales to 0.98 and drops its shadow; focus is a 2px green ring with offset.

### Cards / Containers
- **Corner Style:** 18px.
- **Background:** white on the cream canvas.
- **Shadow Strategy:** the Card shadow above; no borders.
- **Internal Padding:** 20-24px.

### KPI card
White card with a 3px top bar in the metric's colour, a 36px tinted icon chip, a large serif mono figure, an uppercase label and an optional muted sub-line.

### Inputs / Fields
- **Style:** white, 14px radius, warm hairline border, soft control shadow, 36px tall.
- **Focus:** the border shifts to the primary and a 30% primary ring appears; no offset.
- **Disabled:** 50% opacity on a muted wash.

### Navigation
Obsidian sidebar, 232px, with a soft radial glow in one corner. Links are 16px stroke-1.75 icons plus labels in Obsidian Text; hover and active lift to Obsidian Raised with brighter text. Section labels are small uppercase. Settings and sign-out sit in a ruled footer. On narrow widths a mobile header replaces it.

### Pay rule
The signature element. The Overview's lead card is a deep-forest panel (Auth Hero, #0A2116, solid) with cream text: the safe daily amount, then the pay month as a ruler with one notch per day, longer at each week, today in Watch Amber, and a Sage spending track of the same width beneath (red only past the plan). It appears on the Overview and, at chat-panel size, in the chat's budget panel; every other card stays white. In a saved chat panel it shows the day the figures were read, not today.

### Status bars
A 8px pill track in warm tint with a fill in green, amber or red by state, and a thin dark tick marking where even-paced spending would be today.

### Stat strip
Page totals sit side by side on one ruled sheet (`stat-strip.tsx`): Transactions, Goals, Recurring and Tax Report. Cells stack on narrow windows.

### Ledger lists
Each tab's list shows the one thing that matters there. Transactions are grouped under a serif day heading with the day's net (only when every row is loaded). Recurring items open with a calendar stub. Goals say what to set aside each month. A watch past its limit fills its track and marks where the limit was. Ordinary money out is ink with a minus sign; only money in is green. Secondary and destructive actions live in a "…" menu, and deleting asks first.

### Settings sheet
Titled sections (Account, Money, Assistant, Your data) with the serif title beside its cards on wide windows, above them on narrow ones.

### Chat panel
A side panel for the AI assistant, 400px wide with a button to widen it to 640px. Proposed changes appear as Approve / Reject cards before anything is applied; expense and budget cards let the figures be corrected first.

### Chat panels (A2UI)
Interactive views under a reply, drawn from the app's own catalog (`lib/a2ui/catalog.ts`): budget overview, spending breakdown, plan builder, category fixes, bills due, and the correction form. White cards on the cream thread with 12px text, the same status colours and `.num` amounts as the pages. The app builds them from the user's figures; the model only chooses which to show. Nothing is written without a button press, each panel links to its full page, and it carries the time its figures were read.

## Do's and Don'ts

### Do:
- **Do** set every amount in DM Mono with tabular figures (`.num`).
- **Do** keep Ledger Green as the only accent and use amber (#C9A86A) and red (#C05151) only for status.
- **Do** use white cards with the hairline-plus-ambient shadow on the cream canvas.
- **Do** use 14px radius on controls and 18px on cards, and step radii down for nested items.
- **Do** keep all text at 12px or larger and secondary text at 4.5:1 contrast; use the amber-text and red-text twins for coloured text.
- **Do** give every icon-only button an `aria-label`.
- **Do** honour `prefers-reduced-motion`; arrival rise-ins are the only entrance motion.
- **Do** say plainly when data stays local and when the AI is only proposing.

### Don't:
- **Don't** introduce a second brand colour, gradients on cards, or glowing shadows.
- **Don't** use cool-grey borders on the cream canvas; use the warm rule colour.
- **Don't** colour a figure red or amber unless it carries status.
- **Don't** apply changes from the AI without an approval step in the UI.
- **Don't** fade text with opacity (`text-muted-foreground/60`) to make it secondary; use the slate token as is.
- **Don't** add a dark theme or `dark:` variants; the app is light only.
- **Don't** fetch fonts or assets from the network; they ship with the app.
