import type { PartId } from "../scene/world";

/** What each part is, said once, plainly. */
export const PARTS: Record<string, { name: string; about: string }> = {
  kernel: { name: "Kernel", about: "The only way out. Agents can't touch anything themselves. They ask the kernel, and it does it for them." },
  journal: { name: "Journal", about: "Every finished step is saved to disk here before the agent sees the result. This is the part that survives a crash." },
  model: { name: "AI model", about: "Runs somewhere else, outside Waybill. Every question sent to it costs time and money." },
  files: { name: "Files", about: "What the agents write. The finished answer lands here too." },
  gate: { name: "Permission ring", about: "Every request passes through here first. An agent can only use what it was given." },
  scheduler: { name: "Scheduler", about: "Decides which agents run right now. One slice lights up for each, up to four at once." },
  events: { name: "Event", about: "How agents signal each other. One announces something, and whoever was waiting for it wakes up." },
  memory: { name: "Shared memory", about: "Small facts one agent leaves for another. It is on disk, so a crash doesn't empty it." },
  prompt: { name: "Your prompt", about: "Comes in here and starts the first agent, the Planner." },
  couriers: { name: "Couriers", about: "One small process per model call. It lives outside the kernel, so a crash can't lose an answer that is already on its way." },
};

export const AGENT_ABOUT = "An agent: its own process on the server, with one job to do and no direct access to anything.";

/** Always labelled. The others show up when you get close or open everything up. */
export const MAIN_PARTS = new Set<PartId>(["kernel", "journal", "model", "files"]);

export const TOUR: { part: PartId | "team"; title: string; text: string }[] = [
  { part: "team", title: "Every sphere is an agent", text: "Your prompt starts one agent, the Planner. The Planner builds a team, and each new agent pops up at the end of a wire. They sit left to right in the order the work flows." },
  { part: "kernel", title: "The cube is the kernel", text: "An agent that wants anything has to send a light down its wire to the kernel. It checks permission, does the work, and hands back the result. Orange light is an agent asking." },
  { part: "model", title: "The crystal is the AI model", text: "It runs somewhere else, so questions have to travel there and back. Each one is carried by a courier: a tiny process of its own that isn't part of the kernel." },
  { part: "journal", title: "Nothing counts until it's written down", text: "Each bar is one finished step, saved to disk before the agent sees the result. Tall bars are AI answers. Green light is something saved, or read back." },
  { part: "team", title: "So go ahead and pull the plug", text: "Stop shatters it all, because it really does kill every process, with no warning and no chance to tidy up. Resume rebuilds each agent from the journal and carries on from the same step." },
];

export const PROVIDERS = [
  { id: "groq", name: "Groq", model: "openai/gpt-oss-120b", hint: "gsk_…" },
  { id: "gemini", name: "Google Gemini", model: "gemini-3.8-flash", hint: "AIza…" },
  { id: "anthropic", name: "Anthropic Claude", model: "claude-haiku-5-5", hint: "sk-ant-…" },
  { id: "openai", name: "OpenAI", model: "gpt-6-luna", hint: "sk-…" },
  { id: "openrouter", name: "OpenRouter", model: "openai/gpt-oss-120b", hint: "sk-or-…" },
];

export const EXAMPLES = [
  "Should a small startup pick Postgres or SQLite?",
  "Plan a weekend in Jaipur on a small budget",
  "Make a launch checklist for a new coffee cart",
];
