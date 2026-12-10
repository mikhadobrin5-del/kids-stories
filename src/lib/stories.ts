// Story templates. Each story has 5 preview scenes; {name} is replaced with the child's name.
// The same scenes are the backbone of the full movie (each scene expands into several shots).

export type Scene = {
  key: string;
  /** What happens in the frame. The hero is always "the child". */
  prompt: string;
  /** Caption shown under the frame and read by the narrator. */
  caption: string;
};

export type Story = {
  slug: string;
  title: string;
  tagline: string;
  ages: string;
  cover: string; // emoji placeholder until real cover art exists
  /** Tailwind gradient classes for the story's cover art. */
  theme: string;
  /** Small decorative emoji scattered on the cover. */
  sparkles: string[];
  /** The hero's costume in every scene, so clothes from the photos never leak into the movie. */
  outfit: string;
  scenes: Scene[];
};

export const STORIES: Story[] = [
  {
    slug: "space-explorer",
    title: "The Space Explorer",
    tagline: "A rocket, a lost little star, and a trip across the galaxy.",
    ages: "3–10",
    cover: "🚀",
    theme: "from-indigo-600 via-violet-600 to-fuchsia-500",
    sparkles: ["⭐", "🪐", "✨", "🌙"],
    outfit:
      "a small white-and-orange child's spacesuit with colourful mission patches; outside the rocket in open space they also wear a clear round bubble helmet that keeps the whole face visible",
    scenes: [
      {
        key: "launch",
        prompt:
          "the child stands on a launch pad at sunset, waving, a friendly round rocket behind them",
        caption: "{name} has been chosen for a very special mission: to find a little star that fell out of the sky.",
      },
      {
        key: "cockpit",
        prompt:
          "the child sits in a cosy rocket cockpit, hands on colourful controls, planets and stars visible through the round window",
        caption: "With a press of the big green button, {name} blasts off past the Moon and into the stars.",
      },
      {
        key: "planet",
        prompt:
          "the child walks on a candy-coloured planet with floating rocks and glowing plants, holding a lantern, curious expression",
        caption: "On a planet made of soft purple rocks, {name} follows a tiny trail of sparkles.",
      },
      {
        key: "star",
        prompt:
          "the child kneels and gently holds a small glowing star with a cute face, both smiling, soft golden light on the child's face",
        caption: "There it is! The little star was scared and alone, but {name} knows exactly what to do.",
      },
      {
        key: "home",
        prompt:
          "the child floats in space beside the rocket and releases the little star back into a sky full of stars, Earth glowing below",
        caption: "{name} sends the star home, and now one star in the night sky will always shine a little brighter.",
      },
    ],
  },
  {
    slug: "ocean-quest",
    title: "The Ocean Quest",
    tagline: "A dive to the bottom of the sea to save a coral city.",
    ages: "3–10",
    cover: "🐠",
    theme: "from-sky-500 via-cyan-500 to-teal-400",
    sparkles: ["🫧", "🐚", "🐙", "✨"],
    outfit:
      "a turquoise child's swimsuit with a little yellow life vest on the beach; underwater a turquoise wetsuit and a clear round bubble helmet that keeps the whole face visible",
    scenes: [
      {
        key: "beach",
        prompt:
          "the child stands on a sunny beach holding a glowing seashell, a friendly sea turtle peeking out of the waves",
        caption: "One morning, {name} finds a glowing shell, and a sea turtle asks for help.",
      },
      {
        key: "dive",
        prompt:
          "the child swims underwater beside the sea turtle, sunbeams through clear blue water, bubbles",
        caption: "Holding on to the turtle's shell, {name} dives deep into the blue ocean.",
      },
      {
        key: "reef",
        prompt:
          "the child swims through a colourful coral city where the colours are fading to grey, worried little fish around them",
        caption: "The coral city is losing its colours. Only the magic shell can bring them back.",
      },
      {
        key: "shell",
        prompt:
          "the child holds the glowing shell up high, waves of rainbow light spreading over the coral, fish cheering",
        caption: "{name} raises the shell, and colour rushes back into every corner of the reef.",
      },
      {
        key: "party",
        prompt:
          "the child laughs in the middle of a joyful underwater celebration with fish, an octopus and the sea turtle, bright colours",
        caption: "The whole ocean throws a party for its new hero, {name}.",
      },
    ],
  },
  {
    slug: "dino-valley",
    title: "The Dino Valley Picnic",
    tagline: "A magic map, a hidden valley, and a dinosaur who needs a friend.",
    ages: "2–8",
    cover: "🦕",
    theme: "from-lime-500 via-emerald-500 to-amber-400",
    sparkles: ["🌿", "🦖", "🌋", "✨"],
    outfit: "a khaki explorer shirt and shorts, a small explorer hat and a little green backpack",
    scenes: [
      {
        key: "map",
        prompt:
          "the child unrolls an old glowing map in a sunny garden, a doorway of light opening behind them",
        caption: "{name} finds a magic map that leads to a secret valley from long, long ago.",
      },
      {
        key: "valley",
        prompt:
          "the child steps into a lush valley with giant ferns, a volcano far away and long-necked dinosaurs grazing peacefully",
        caption: "Through the doorway, {name} steps into a valley full of gentle giants.",
      },
      {
        key: "friend",
        prompt:
          "the child shares an apple with a shy small green triceratops with big eyes, both sitting on a mossy rock",
        caption: "A shy little triceratops has never had a friend before. {name} shares an apple.",
      },
      {
        key: "rain",
        prompt:
          "the child and the little triceratops shelter under a giant leaf during a warm rain, smiling at each other",
        caption: "When the rain comes, {name} and Tops hide under a giant leaf and tell stories.",
      },
      {
        key: "goodbye",
        prompt:
          "the child hugs the little triceratops goodbye at golden sunset, the glowing doorway waiting behind them",
        caption: "Before going home, {name} promises to come back. Best friends always do.",
      },
    ],
  },
];

export function getStory(slug: string): Story | undefined {
  return STORIES.find((s) => s.slug === slug);
}

export function personalize(text: string, name: string): string {
  return text.replaceAll("{name}", name);
}
