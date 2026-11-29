import { BRAND } from "@/lib/offers";

export const metadata = { title: `Photos & privacy · ${BRAND}` };

export default function Privacy() {
  const support = process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? "hello@example.com";
  return (
    <article className="mx-auto max-w-2xl space-y-4 px-4 py-12 leading-relaxed">
      <h1 className="text-3xl font-extrabold">Your child&apos;s photos &amp; privacy</h1>
      <p>
        A photo helps us bring your child&apos;s adventure to life. Only a parent, grandparent or legal guardian, or
        someone with their permission, may upload a child&apos;s photo.
      </p>
      <h2 className="text-xl font-extrabold">What we do with the photo</h2>
      <ul className="list-disc space-y-1 pl-6">
        <li>We use it only to create your child&apos;s character, preview and movie.</li>
        <li>It is processed by our AI image and video providers under contract, solely to make your movie.</li>
        <li>We never sell or share it, never publish it, and never use it to train AI models.</li>
        <li>The original photo is deleted automatically within 30 days.</li>
      </ul>
      <h2 className="text-xl font-extrabold">Want it deleted sooner?</h2>
      <p>
        Email <a className="underline" href={`mailto:${support}`}>{support}</a> with the email address you used. Please
        don&apos;t attach the photo again.
      </p>
      <p className="text-sm text-muted">
        This page is an MVP summary and will be replaced by a full privacy policy reviewed by counsel before launch.
      </p>
    </article>
  );
}
