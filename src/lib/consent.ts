// The adult's confirmation at the photo step. The version is stored with every order, so we can always show
// which wording a family agreed to. Change the text → change the version.
export const CONSENT_VERSION = "2026-12-13";

export const consentText = (childName: string) =>
  `I'm ${childName}'s parent, grandparent or guardian, or I have their permission to use these photos to create the movie.`;
