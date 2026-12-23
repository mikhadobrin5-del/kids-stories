import "server-only";
import { z } from "zod";

// Task 15: what a gift purchase's card says. Short, plain text: it is printed on the card and read on the gift page.
const LINK = /(https?:|www\.|\.(com|net|org|io|ru)\b)/i;
const text = (max: number) =>
  z
    .string()
    .transform((v) => v.normalize("NFC").replace(/\s+/g, " ").trim())
    .refine((v) => v.length <= max, `at most ${max} characters`)
    .refine((v) => !LINK.test(v), "no links");

export const GiftInput = z.object({
  /** The browser's id for this gift purchase: a repeat click reuses its order and checkout page. */
  giftId: z.string().regex(/^[0-9a-f-]{16,64}$/i),
  email: z.email().max(200),
  from: text(40).refine((v) => v.length > 0, "required"),
  to: text(40).refine((v) => v.length > 0, "required"),
  message: text(200),
});
export type GiftCard = { from: string; to: string; message: string };
