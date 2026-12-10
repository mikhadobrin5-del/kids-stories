// Narrator voices offered in the studio (ElevenLabs premade voices on fal). The first one is the default.
// Shared by the browser (the picker) and the server (which only accepts these).
export const VOICES = ["George", "Matilda", "Bill", "Lily", "Brian", "Charlotte"] as const;
export type Voice = (typeof VOICES)[number];
