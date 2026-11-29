import starters from "./starters.json";

/* Data taken from the original app bundle: models, effort levels, plans, greetings, starter prompts. */
export interface Plan { id: string; label: string; price_monthly: number; budget: number; tagline: string; images_per_month: number }
export const PLANS: Plan[] = [
  { id: "free", label: "Free", price_monthly: 0, budget: 5, tagline: "Try ϑbsidian, on us.", images_per_month: 10 },
  { id: "starter", label: "Starter", price_monthly: 4, budget: 20, tagline: "For regular use.", images_per_month: 50 },
  { id: "plus", label: "Plus", price_monthly: 12, budget: 70, tagline: "For daily, heavy work.", images_per_month: 200 },
  { id: "ultra", label: "Ultra", price_monthly: 30, budget: 200, tagline: "Maximum headroom.", images_per_month: 600 },
];
export const FREE_UNVERIFIED = { budget: 0.25, max_chats: 1, max_messages: 3 };

export interface Model {
  id: string;
  label: string;
  tagline: string;
  min_plan: "free" | "plus";
  min_plan_label: string;
  openrouter: string;
  inPrice: number;
  outPrice: number;
  window: number;
  tools?: boolean;
  vision?: boolean;
  reasoning?: boolean;
  maxOutput?: number;
}
/* `openrouter` + prices are this clone's defaults for bring-your-own-key mode; the original keeps its upstream models private. */
export const MODELS: Model[] = [
  { id: "nightlight", label: "Nightlight", tagline: "Included on every plan", min_plan: "free", min_plan_label: "Free", openrouter: "openai/gpt-5-nano", inPrice: 0.05, outPrice: 0.4, window: 400_000, tools: true, vision: true, reasoning: true, maxOutput: 32_768 },
  { id: "graphite", label: "Graphite", tagline: "Pretty good & careful · sees images, 1M context", min_plan: "free", min_plan_label: "Free", openrouter: "google/gemini-2.5-pro", inPrice: 1.25, outPrice: 10, window: 1_000_000, tools: true, vision: true, reasoning: true, maxOutput: 65_536 },
  { id: "honey", label: "Honey", tagline: "Sweet & quick · lightest on your budget", min_plan: "free", min_plan_label: "Free", openrouter: "anthropic/claude-haiku-4.5", inPrice: 1, outPrice: 5, window: 200_000, tools: true, vision: true, reasoning: true, maxOutput: 32_768 },
  { id: "silver", label: "Silver", tagline: "Sharpest · 1M context · sees images", min_plan: "plus", min_plan_label: "Plus", openrouter: "anthropic/claude-sonnet-4.5", inPrice: 3, outPrice: 15, window: 1_000_000, tools: true, vision: true, reasoning: true, maxOutput: 64_000 },
  { id: "flint", label: "Flint", tagline: "Default · quickest replies · sees images, 1M context", min_plan: "free", min_plan_label: "Free", openrouter: "google/gemini-2.5-flash", inPrice: 0.3, outPrice: 2.5, window: 1_000_000, tools: true, vision: true, reasoning: true, maxOutput: 65_536 },
  { id: "coal", label: "Coal", tagline: "Cheapest · heavy everyday use", min_plan: "free", min_plan_label: "Free", openrouter: "openai/gpt-5-mini", inPrice: 0.25, outPrice: 2, window: 400_000, tools: true, vision: true, reasoning: true, maxOutput: 32_768 },
  { id: "opal", label: "Opal", tagline: "Very capable · long agentic work", min_plan: "plus", min_plan_label: "Plus", openrouter: "anthropic/claude-opus-4.5", inPrice: 5, outPrice: 25, window: 200_000, tools: true, vision: true, reasoning: true, maxOutput: 32_768 },
];
export const DEFAULT_MODEL = "flint";

export const EFFORTS = [
  { id: "low", label: "Quick", desc: "Answers fast with little thinking. Best for simple questions.", or: "low", openrouterEffort: "low", ttftMs: 18_000, mult: 0.7, lvl: 0 },
  { id: "medium", label: "Balanced", desc: "Thinks when it helps. A good default for most work.", or: "medium", openrouterEffort: "medium", ttftMs: 22_000, mult: 1, lvl: 0.25 },
  { id: "high", label: "Thorough", desc: "Takes its time on harder problems and multi-step tasks.", or: "high", openrouterEffort: "high", ttftMs: 30_000, mult: 1.5, lvl: 0.5 },
  { id: "xhigh", label: "Deep", desc: "Extended thinking for long, demanding builds and research.", or: "high", openrouterEffort: "xhigh", ttftMs: 40_000, mult: 2.2, lvl: 0.75 },
  { id: "max", label: "Maximum", desc: "No limits on thinking. Slowest and uses the most budget.", or: "high", openrouterEffort: "xhigh", ttftMs: 45_000, mult: 3, lvl: 1 },
];

const GREETINGS = ["How can I help you today?", "What are we building?", "Ready when you are.", "What's on your mind?", "Where should we start?", "What can I do for you?", "Let's make something.", "Ask me anything.", "What would you like to explore?", "Got a question? Fire away.", "What are we creating today?", "What shall we dive into?", "Let's get to work.", "What can I help you figure out?", "Welcome back, [username].", "Hey [username] — what are we building?", "Hi [username], what can I do for you?", "Good to see you, [username].", "What's on your mind, [username]?", "Ready when you are, [username]."];
export function greeting(name = "") { return GREETINGS[Math.floor(Math.random() * GREETINGS.length)].replace(/\[username\]/g, name || "there"); }

const STARTERS = starters as Record<string, string[]>;
export const STARTER_ICONS: Record<string, string> = { documents: "presentation", research: "globe", web_research: "globe", data: "layers", themes: "palette", visual_creation: "image", diagrams_and_charts: "workflow", coding_and_projects: "code", interactive_demos: "appWindow", writing_and_creative: "pencil", analysis_and_reasoning: "lightbulb", fun_and_playful: "sparkles", learning_and_reference: "bookOpen" };
/* Four random categories, one random prompt from each (same as the original). */
export function pickStarters(): { text: string; cat: string }[] {
  const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
  const cats = Object.keys(STARTERS);
  for (let i = cats.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [cats[i], cats[j]] = [cats[j], cats[i]]; }
  return cats.slice(0, 4).map((cat) => ({ text: pick(STARTERS[cat]), cat }));
}
