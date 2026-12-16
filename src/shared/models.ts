// The models and effort levels a chat can ask for, in both apps (the native one reads them
// from docs/layout.json).

export const MODELS: { id: string; label: string }[] = [
  { id: "", label: "Default model" },
  { id: "claude-opus-5-5", label: "Opus 5.5" },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
  { id: "claude-haiku-5-5", label: "Haiku 5.5" },
  { id: "claude-fable-5-2", label: "Fable 5.2" },
];
export const EFFORTS = ["", "low", "medium", "high", "xhigh", "max"];
