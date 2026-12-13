import type { Metadata } from "next";
import Link from "next/link";
import LegalPage from "@/components/LegalPage";
import SupportEmail from "@/components/SupportEmail";
import { BRAND, COMPANY, MOVIE, OFFERS, PACK_ENABLED, formatUsd } from "@/lib/offers";

export const metadata: Metadata = { title: "Terms of Service" };

export default function Terms() {
  const mail = <SupportEmail />;
  return (
    <LegalPage title="Terms of Service" updated="November 29, 2026">
      <p>
        These Terms are an agreement between you and {COMPANY} (&ldquo;we&rdquo;, &ldquo;us&rdquo;), the operator of {BRAND}{" "}
        (the &ldquo;Service&rdquo;). By using the Service or placing an order, you agree to these Terms and to our{" "}
        <Link href="/privacy">Privacy Policy</Link>.
      </p>

      <h2>1. Who can use the Service</h2>
      <p>
        You must be at least 18 years old (or the age of majority where you live). You may upload a child&apos;s photo
        only if you are the child&apos;s parent or legal guardian, or you have the parent&apos;s or guardian&apos;s
        permission.
      </p>

      <h2>2. What we provide</h2>
      <ul>
        <li>
          <strong>Free preview:</strong> a character, story scenes and a short trailer generated from your photos. Optional
          extras, like an animated clip, may be limited.
        </li>
        <li>
          <strong>Movie:</strong> a personalized animated movie based on the story you choose: {MOVIE.length.toLowerCase()},{" "}
          {MOVIE.scenes.toLowerCase()}, {MOVIE.voice.toLowerCase()}, with music, delivered by email as an{" "}
          {MOVIE.format.replace("+", "and a")}. We aim to deliver within {MOVIE.deliveryHours} hours of payment; if
          we&apos;ll be later, we&apos;ll tell you before the deadline and you can keep the order or get a full refund.
        </li>
        {PACK_ENABLED && (
          <li>
            <strong>3-movie pack:</strong> three movies for one price. Reply to your order confirmation with the other
            stories you&apos;d like within 12 months of purchase.
          </li>
        )}
      </ul>

      <h2>3. Prices and payment</h2>
      <p>
        Current prices are shown on the site (for example, {formatUsd(OFFERS.single.priceCents)} for one movie
        {PACK_ENABLED && <> and {formatUsd(OFFERS.pack3.priceCents)} for three</>}), in U.S. dollars, as a one-time payment
        with no subscription. Taxes may apply. Payments are processed by Stripe. We may change prices for future orders at
        any time.
      </p>

      <h2 id="refunds" className="scroll-mt-20">4. &ldquo;Love it or your money back&rdquo;</h2>
      <p>
        If you&apos;re not happy with your movie, email {mail} within 14 days of delivery. We&apos;ll offer to fix it,
        and if you&apos;d still prefer, we&apos;ll refund you in full to your original payment method. If we can&apos;t
        deliver your movie, you&apos;ll get a full refund. This doesn&apos;t limit any rights you have under consumer
        law.
      </p>

      <h2>5. Your photos and content</h2>
      <p>
        You keep all rights in the photos and information you provide (&ldquo;Your Content&rdquo;). You give us a
        limited, non-exclusive license to use Your Content only to create, deliver and support your preview and movie,
        for as long as needed to do so and as described in our Privacy Policy. We don&apos;t use Your Content to train
        AI models and don&apos;t publish it.
      </p>
      <p>You promise that you have the right to share Your Content and that it does not:</p>
      <ul>
        <li>show anyone other than the child you have permission for (no celebrities or other people&apos;s children);</li>
        <li>contain nudity, violence or anything harmful, hateful or illegal; or</li>
        <li>infringe anyone&apos;s rights, including privacy and publicity rights.</li>
      </ul>
      <p>We may refuse or delete content and orders that break these rules, and refund any payment.</p>

      <h2>6. Your movie</h2>
      <p>
        We grant you a personal, non-commercial license to keep, watch, download and share your movie, preview and
        trailer with family and friends, including on social media. Stories, characters, music, artwork and the Service
        itself remain ours or our licensors&apos;. Please don&apos;t resell the movie or use it commercially without our
        written permission.
      </p>

      <h2>7. About AI-generated artwork</h2>
      <p>
        Characters, scenes and animation are created with the help of artificial intelligence. We work hard to capture
        your child&apos;s likeness, but results can vary, and small details may differ from real life. That&apos;s why
        you see a free preview before you pay, and why our money-back promise exists.
      </p>

      <h2>8. Acceptable use</h2>
      <p>
        Don&apos;t misuse the Service: no automated or bulk generation, attempts to bypass limits or security, reverse
        engineering, or using it to create content about people without their (or their guardian&apos;s) consent.
      </p>

      <h2>9. Disclaimers</h2>
      <p>
        Except as stated in these Terms, the Service is provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo;,
        without warranties of any kind, to the extent permitted by law. We don&apos;t guarantee that the Service will
        always be available or error-free.
      </p>

      <h2>10. Limitation of liability</h2>
      <p>
        To the extent permitted by law, {COMPANY} will not be liable for indirect, incidental, special or consequential
        damages, and our total liability for any claim relating to the Service is limited to the amount you paid us for
        the order concerned. Nothing in these Terms limits liability that cannot be limited by law.
      </p>

      <h2>11. Changes and termination</h2>
      <p>
        We may update these Terms; the date above shows the latest version, and changes apply to orders placed after
        they&apos;re posted. We may suspend access for anyone who breaks these Terms. You can stop using the Service at
        any time.
      </p>

      <h2>12. Governing law</h2>
      <p>
        These Terms are governed by the laws of the jurisdiction where {COMPANY} is organized, without regard to
        conflict-of-law rules, except where the consumer protection laws of your place of residence give you other
        rights. Before filing a claim, please contact us at {mail} so we can try to resolve it informally.
      </p>

      <h2>13. Contact</h2>
      <p>
        {COMPANY}, operator of {BRAND}. Email: {mail}.
      </p>
    </LegalPage>
  );
}
