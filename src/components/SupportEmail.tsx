import { SUPPORT_EMAIL } from "@/lib/offers";

/** The support address as a mailto link, or honest words while no real address is set (launch task 02). */
export default function SupportEmail({ fallback = "the support address we'll publish here before ordering opens" }: { fallback?: string }) {
  return SUPPORT_EMAIL ? <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> : <span>{fallback}</span>;
}
