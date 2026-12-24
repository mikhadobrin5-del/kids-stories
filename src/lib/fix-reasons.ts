// Task 12: why the team redoes part of a movie (desk "Redo"). Shared by the desk page and the server.
export const FIX_REASONS = ["name", "face", "story", "sound", "other"] as const;
export type FixReason = (typeof FIX_REASONS)[number];
