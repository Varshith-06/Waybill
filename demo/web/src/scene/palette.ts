import { Color } from "three";

/** Light means something here, and means the same thing in the page around it. */
export const LIGHT = {
  ask: new Color("#ff9a3d"), // an agent asking for something
  model: new Color("#4f82ff"), // a call out to the AI model
  saved: new Color("#2fe39a"), // written down, or read back from the journal
  signal: new Color("#ffe3b8"), // one agent signalling another
  stop: new Color("#ff4b3a"), // refused, or crashed
};

export const SKY = { low: new Color("#17262d"), high: new Color("#05090c") };
export const FLOOR = -2.6;
