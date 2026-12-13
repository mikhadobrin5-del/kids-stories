import type Stripe from "stripe";
import { Resend } from "resend";
import { BRAND } from "@/lib/offers";
import { getStory } from "@/lib/stories";
import { toUrl } from "@/lib/storage";
import { stripe } from "@/lib/stripe";

// Stripe calls this after payment. We notify the studio inbox (fulfillment) and the customer.
export async function POST(request: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return new Response("webhook secret not configured", { status: 500 });

  const payload = await request.text();
  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(payload, request.headers.get("stripe-signature") ?? "", secret);
  } catch {
    return new Response("bad signature", { status: 400 });
  }

  if (event.type === "checkout.session.completed") {
    const s = event.data.object as Stripe.Checkout.Session;
    await notify(s).catch((e) => console.error("notify failed", s.id, e));
  }
  return Response.json({ received: true });
}

async function notify(s: Stripe.Checkout.Session) {
  const m = s.metadata ?? {};
  const story = getStory(m.story ?? "");
  const email = s.customer_details?.email ?? s.customer_email ?? "";
  const lines = [
    `Order: ${s.id}`,
    `Paid: ${(s.amount_total ?? 0) / 100} ${s.currency?.toUpperCase()}`,
    `Offer: ${m.offer}`,
    `Look: ${m.look ?? "real"}`,
    `Story: ${story?.title ?? m.story}`,
    `Child: ${m.child_name}${m.age ? `, ${m.age} y.o.` : ""} (${m.relationship}${m.occasion ? `, occasion: ${m.occasion}` : ""})`,
    `Customer: ${email}`,
  ];
  // Signed links valid 7 days (the S3 maximum), so the studio can open the assets from the email.
  const week = 7 * 24 * 3600;
  const link = async (label: string, ref?: string) => (ref ? `${label}: ${await toUrl(ref, week).catch(() => ref)}` : "");
  lines.push(
    ...(await Promise.all([
      link("Photo", m.photo),
      link("Photo 2", m.photo_2),
      link("Photo 3", m.photo_3),
      link("Avatar", m.avatar),
      ...[1, 2, 3, 4, 5].map((i) => link(`Scene ${i}`, m[`scene_${i}`])),
    ])).filter(Boolean),
  );
  console.log("NEW ORDER\n" + lines.join("\n"));

  if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) return;
  const resend = new Resend(process.env.RESEND_API_KEY);

  if (process.env.ORDERS_EMAIL) {
    await resend.emails.send({
      from: process.env.EMAIL_FROM,
      to: process.env.ORDERS_EMAIL,
      subject: `New order: ${m.child_name} · ${story?.title ?? m.story}`,
      text: lines.join("\n"),
    });
  }
  if (email) {
    await resend.emails.send({
      from: process.env.EMAIL_FROM,
      to: email,
      subject: `${m.child_name}'s movie is in production 🎬`,
      text:
        `Thank you for your order!\n\n` +
        `Our studio is now making "${story?.title ?? "your adventure"}" starring ${m.child_name}. ` +
        `You'll get an email with a private viewing link and a download within 48 hours.\n\n` +
        (m.offer === "pack3" ? `You bought a 3-movie pack: just reply to this email with the two other stories you'd like.\n\n` : "") +
        `Questions or want a change? Simply reply to this email.\n\n— ${BRAND}`,
    });
  }
}
