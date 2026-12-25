import type { Metadata } from "next";
import LegalPage from "@/components/LegalPage";
import SupportEmail from "@/components/SupportEmail";
import { BRAND, COMPANY, FAMILY_ENABLED } from "@/lib/offers";

export const metadata: Metadata = { title: "Privacy Policy" };

export default function Privacy() {
  const mail = <SupportEmail />;
  return (
    <LegalPage title="Privacy Policy" updated="December 14, 2026">
      <p>
        {BRAND} (the &ldquo;Service&rdquo;) is operated by {COMPANY} (&ldquo;we&rdquo;, &ldquo;us&rdquo;). We make
        personalized animated movies in which a child is the hero. Because that involves a child&apos;s photo, we
        collect as little as we can, use it only to make the movie, and delete it quickly. This policy explains how.
      </p>

      <h2>The short version</h2>
      <ul>
        <li>We use your child&apos;s photos only to create their character, preview and movie.</li>
        <li>We never sell them, never publish them, and we don&apos;t use them to train AI models.</li>
        <li>
          Original photos and previews are deleted automatically within 31 days. You can delete them yourself at any time
          from the preview page, or ask us.
        </li>
        <li>The Service is meant for parents and other adults. It is not directed to children.</li>
      </ul>

      <h2>Information we collect</h2>
      <h3>Information you give us</h3>
      <ul>
        <li>
          <strong>About the child:</strong> first name, age, your relationship to the child, and one to four
          photos. If you like, how the name is pronounced and the movie&apos;s last line (the dedication). When you
          listen to the name before ordering, the narrator&apos;s short recording of that line is kept with your preview,
          and with your order if you buy, because the movie ends with it. Please don&apos;t send anything else about the
          child.
        </li>
        <li>
          <strong>About you:</strong> your email address, and the details you choose to send us when you contact us.
        </li>
        <li>
          <strong>Payments:</strong> handled by Stripe. We receive the order details and a payment confirmation, never your
          full card number.
        </li>
      </ul>
      <h3>Information collected automatically</h3>
      <p>
        Basic technical data needed to run and secure the Service, such as IP address, browser type and request logs.
        Your browser also keeps your in-progress preview on your own device (local storage) so you can pick up where
        you left off. When we compare two versions of the preview, it also keeps a random number there, so you see the
        same version each time; we count anonymously how each version does, never with your name, email or photos.
        {FAMILY_ENABLED && " When you open My movies from the link we email you, a cookie keeps you signed in on that device for 30 days, or until you sign out."}{" "}
        We don&apos;t use advertising cookies.
      </p>

      <h2>How we use information</h2>
      <ul>
        <li>To create your child&apos;s character, preview, trailer and the movie you order.</li>
        <li>To deliver your movie, send order updates and answer your questions.</li>
        <li>To process payments, refunds and keep required business records.</li>
        <li>To keep the Service safe, prevent abuse and fix problems.</li>
      </ul>
      <p>
        We do not create or keep biometric identifiers or face templates. Photos are processed by image-generation
        models only to draw the artwork for your movie. We don&apos;t use your child&apos;s photos or information for
        advertising, and we don&apos;t sell personal information or share it for cross-context behavioral advertising.
      </p>

      <h2>Who we share it with</h2>
      <p>Only with the service providers that run parts of the Service for us, for that purpose only:</p>
      <ul>
        <li>
          <strong>fal.ai</strong> (USA): runs the AI models that draw, animate and narrate the movie (currently image models
          from Google, video models from Kling and voice and music models from ElevenLabs). It receives the photos, the
          first name and the pictures it makes. Files it stores for us expire after 30 days.
        </li>
        <li>
          <strong>Backblaze</strong> (USA): private storage for photos, previews and finished movies.
        </li>
        <li>
          <strong>Vercel</strong> (USA): hosts the website. <strong>Upstash</strong>: our order database (order details,
          first name, email, order status; no photos).
        </li>
        <li>
          <strong>Stripe</strong>: payments. It receives your email and an order number, never the child&apos;s name or
          photos. <strong>Resend</strong>: order emails.
        </li>
      </ul>
      <p>
        We may also disclose information if required by law, to protect rights and safety, or as part of a merger or
        acquisition (subject to this policy).
      </p>

      <h2>How long we keep it</h2>
      <ul>
        <li>
          Original photos and preview pictures and clips: deleted automatically within 31 days (copies at our AI provider
          expire after 30 days). You can delete them sooner yourself on the preview page (&ldquo;Delete my photos and this
          preview&rdquo;).
        </li>
        <li>
          When you order: the photos, character and scenes used for your movie, and the movie itself, are kept for up to 12
          months so you can watch and re-download it. Ask us and we erase them sooner; we then also turn off your movie
          link. Copies at our AI provider can&apos;t be deleted early by us and expire after 30 days.
        </li>
        <li>
          Order and payment records: kept as long as required for accounting and tax purposes. After an erase they no
          longer contain the child&apos;s name, your email or any photos.
        </li>
      </ul>

      <h2>Children&apos;s privacy</h2>
      <p>
        The Service is for adults. It is not directed to children, and we don&apos;t knowingly collect personal
        information directly from children under 13 (or the equivalent minimum age where you live). A child&apos;s
        photo and first name may only be provided by their parent or legal guardian, or by another adult with the
        parent&apos;s or guardian&apos;s permission. A parent or guardian can ask us at any time to review or delete
        their child&apos;s information by emailing {mail}.
      </p>

      <h2>Your rights and choices</h2>
      <p>
        Depending on where you live (including California and other U.S. states, Canada, the UK and the EU), you may
        have the right to access, correct, delete or receive a copy of your personal information, and to object to or
        limit certain uses. To make a request, email {mail} from the address you used with us. We won&apos;t
        discriminate against you for exercising your rights. You can also contact your local data protection
        authority.
      </p>

      <h2>Security</h2>
      <p>
        Files are sent over encrypted connections and reachable only through long, random links. Your finished movie is
        shared only through a private link that we can turn off at any time; it opens the file through an address that
        expires within minutes. No method of transmission or storage is 100% secure, but we work hard to protect your
        information.
      </p>

      <h2>International transfers</h2>
      <p>
        We and our providers process information in the United States and other countries. Where required, we use
        appropriate safeguards for these transfers.
      </p>

      <h2>Changes</h2>
      <p>
        If we change this policy, we&apos;ll update the date above, and for significant changes we&apos;ll give notice on
        the Service or by email.
      </p>

      <h2>Contact us</h2>
      <p>
        {COMPANY}, operator of {BRAND}. Email: {mail}. To delete a photo, just email us with the address you used.
        Please don&apos;t attach the photo again.
      </p>
    </LegalPage>
  );
}
