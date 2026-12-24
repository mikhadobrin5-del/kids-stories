// Story templates. Each story has 5–6 preview scenes; {name} is replaced with the child's name.
// The same scenes are the backbone of the full movie (each scene expands into several shots).
// A template is made once and reused for every child: the script, the narration text and the
// music track are shared; only the pictures, the animated shots and the narrated name are per child.

export type Scene = {
  key: string;
  /** What happens in the frame. The hero is always "the child". */
  prompt: string;
  /** Caption shown under the frame and read by the narrator. */
  caption: string;
  /** The same line in Russian, for family cuts narrated in Russian (written for a boy for now). */
  ru?: string;
};

export type Lang = "en" | "ru";

export type Story = {
  slug: string;
  title: string;
  tagline: string;
  /** Where the child goes, for a story's own landing page: "Watch your child step into …". */
  world: string;
  cover: string; // emoji, shown until the story has a poster image
  /** The story's poster: the hero in this world, framed vertically. Painted once from a reference child. */
  poster: string;
  /** The painted poster (3:4), pinned once it exists. */
  image?: string;
  /** Tailwind gradient classes for the story's cover art. */
  theme: string;
  /** Small decorative emoji scattered on the cover. */
  sparkles: string[];
  /** The hero's costume in every scene, so clothes from the photos never leak into the movie. */
  outfit: string;
  scenes: Scene[];
  /**
   * The cliffhanger a short preview stops on (the frames test, task 11): asked right after the story's first two
   * scenes and answered only by the full movie. {name} is the child's name.
   */
  question: string;
  titleRu?: string;
  /** The story's soundtrack: composed once from `prompt`, then pinned as `url` and reused for every child. */
  music?: { prompt: string; url?: string };
};

export const STORIES: Story[] = [
  {
    slug: "new-year-countdown",
    title: "The Great New Year Countdown",
    titleRu: "Тайна новогодних часов",
    tagline: "A clockwork owl, a stopped town clock, and the most magical countdown of the year.",
    world: "a magical New Year's Eve in a snowy town",
    cover: "🎆",
    // Painted 2026-12-23 on Preview from the reference child (fal keeps it 30 days: copy into B2 once configured).
    image: "https://v3b.fal.media/files/b/0ab785a1/kw6ZONPX4_aPjSPQ6Mdef_zeF40LQ2.jpg",
    poster:
      "outdoors on a snowy New Year's Eve night: the child stands in a festive town square in front of a tall old clock tower whose hands point almost to twelve, a small golden clockwork owl perched on their mittened hand, garlands of warm lights, gentle snowfall and the first fireworks high in the dark blue sky; the child's face is evenly lit by warm lantern light, calm and toward the camera",
    theme: "from-indigo-700 via-violet-600 to-amber-500",
    sparkles: ["🎆", "⭐", "🕛", "✨"],
    outfit:
      "a cosy midnight-blue winter coat with little gold star buttons, a cream knitted scarf, matching mittens and a knitted hat with a golden pompom",
    music: {
      prompt:
        "Sparkling, magical New Year's Eve orchestral underscore for a children's movie. Starts with soft ticking-clock percussion and a music box, celesta and glockenspiel, " +
        "light strings and pizzicato that build anticipation like a countdown, a bright joyful swell of brass and strings for the midnight fireworks, then a warm, tender ending. " +
        "Instrumental only, no vocals, an original melody (no well-known songs), soft enough to sit under a narrator.",
      // Composed 2026-12-23 (ElevenLabs Music, 90 s, stored on fal without expiry).
      url: "https://v3b.fal.media/files/b/0ab7857d/ztYJEkAzB0RdGSj0srY30_music_generated.mp3",
    },
    question: "Can {name} start the great clock before midnight?",
    scenes: [
      {
        key: "window",
        prompt:
          "on New Year's Eve at night the child kneels on a cushioned window seat in a warm living room decorated with paper streamers and garlands of lights, turning from the window to look toward the camera with quiet wonder; outside in the snowy dark a tiny golden clockwork owl taps on the glass",
        caption: "On New Year's Eve, {name} was allowed to stay up late. Just before midnight, a tiny golden owl tapped on the window.",
        ru: "В новогоднюю ночь {name} не ложился спать допоздна. Перед самой полночью в окно постучала крошечная золотая сова.",
      },
      {
        key: "tower",
        prompt:
          "medium shot in a snowy town square at night: the child stands in the foreground facing the camera with a gentle, serious look, the small golden clockwork owl perched on their mittened hand, a tall old clock tower behind them with its clock face dark and stopped at five minutes to twelve",
        caption: "\"The great town clock has stopped!\" hooted the owl. \"Without it, the New Year can't come. Will you help, {name}?\"",
        ru: "«Большие городские часы остановились! — ухнула сова. — Без них Новый год не наступит. Поможешь, {name}?»",
      },
      {
        key: "gears",
        prompt:
          "inside a huge clock tower full of giant slowly turning golden gears and warm lamplight: the child stands on a wooden walkway in a medium shot, calm face toward the camera, holding in both mittens a small shining golden gear shaped like a star, the owl perched on a beam nearby",
        caption: "Inside the clock, among the giant golden gears, {name} found the one that was missing: a little gear shaped like a star.",
        ru: "Внутри часов, среди огромных золотых шестерёнок, {name} нашёл ту, которой не хватало, — маленькую шестерёнку в форме звезды.",
      },
      {
        key: "tick",
        prompt:
          "medium shot inside the clock tower: the child gently fits the star-shaped golden gear into the great clockwork, face calm and toward the camera, warm golden sparkles drifting up as the gears begin to turn again and the owl watches from the child's shoulder",
        caption: "{name} fitted the star into place, and with a big TICK... TOCK... the clock hands began to move again.",
        ru: "{name} вставил звёздочку на место, и с громким ТИК... ТАК... стрелки часов снова пошли.",
      },
      {
        key: "countdown",
        prompt:
          "a festive snowy town square at night full of friendly families in winter clothes looking up at the glowing clock tower whose hands are almost at twelve; the child stands in front in a medium shot, calm face toward the camera, evenly lit by warm lantern light, holding a small paper lantern",
        caption: "Everyone in the square counted together: ten, nine, eight... three, two, one!",
        ru: "Вся площадь считала хором: десять, девять, восемь... три, два, один!",
      },
      {
        key: "fireworks",
        prompt:
          "New Year's midnight: the child stands on a snowy hill above the little town in a medium shot, calm happy face toward the camera, evenly lit by warm light, the golden owl on their shoulder, big colourful fireworks blooming high in the night sky behind them",
        caption: "Fireworks filled the sky, and the owl whispered: \"Happy New Year, {name}! Make a wish. It's going to be a wonderful year.\"",
        ru: "Небо расцвело салютом, и сова прошептала: «С Новым годом, {name}! Загадай желание — этот год будет чудесным».",
      },
    ],
  },
  {
    slug: "birthday-balloon",
    title: "The Birthday Balloon Adventure",
    titleRu: "Волшебный шарик на день рождения",
    tagline: "A balloon at the window, a bakery in the clouds, and a candle only a birthday wish can light.",
    world: "a birthday adventure in a bakery above the clouds",
    cover: "🎈",
    // Painted 2026-12-24 on Preview from the reference child (fal keeps it 30 days: copy into B2 once configured).
    image: "https://v3b.fal.media/files/b/0ab7aeee/zu1PsYATReZy6EZoPIdCT_15dbb41428054b77b88d1dfe38174bc0.jpg",
    poster:
      "outdoors high above fluffy white clouds on a bright sunny morning: the child floats gently holding the string of a big sky-blue balloon with a golden ribbon, a whimsical bakery made of clouds with a giant sparkling birthday cake in the background, colourful balloons and confetti in the air; the child's face is evenly lit by soft morning sun, calm and toward the camera",
    theme: "from-sky-500 via-pink-400 to-amber-300",
    sparkles: ["🎈", "🎂", "🎉", "✨"],
    outfit: "a sunny yellow T-shirt with a small balloon print, blue denim dungarees, red sneakers and a small golden paper party crown",
    music: {
      prompt:
        "Joyful, bouncy birthday celebration underscore for a children's movie. Ukulele, pizzicato strings, glockenspiel and light hand claps for a happy morning, " +
        "a floating, dreamy section with celesta and harp for flying up with a balloon, a bright festive swell of brass and strings when a magic candle lights, then a warm, happy ending. " +
        "Instrumental only, no vocals, an original melody (no well-known songs, not the birthday song), soft enough to sit under a narrator.",
      // Composed 2026-12-24 (ElevenLabs Music, 90 s, stored on fal without expiry).
      url: "https://v3b.fal.media/files/b/0ab7aeed/CNHscO_RUUCR4OrYKJ2nH_music_generated.mp3",
    },
    question: "Where will the birthday balloon take {name}?",
    scenes: [
      {
        key: "window",
        prompt:
          "a bright, cosy bedroom on a sunny birthday morning with a few paper decorations: the child stands by the open window in a medium shot, turning toward the camera with a delighted, gentle look, a big sky-blue balloon with a golden ribbon and a small card tied to it floating just outside",
        caption: "On the morning of {name}'s birthday, a sky-blue balloon was waiting at the window. Its little card said: \"Hold on tight!\"",
        ru: "В утро дня рождения у окна {name} ждал голубой воздушный шарик. На маленькой открытке было написано: «Держись крепче!»",
      },
      {
        key: "lift",
        prompt:
          "medium shot in the bright morning sky: the child floats gently above the rooftops and green gardens of a small town, holding the string of the big sky-blue balloon with both hands, calm happy face toward the camera, evenly lit by soft sunlight, a few birds flying alongside",
        caption: "{name} held on tight, and the balloon lifted them gently over the rooftops, up and up into the morning sky.",
        ru: "{name} крепко взялся за ниточку, и шарик плавно поднял его над крышами — всё выше и выше в утреннее небо.",
      },
      {
        key: "bakery",
        prompt:
          "on top of fluffy white clouds stands a whimsical bakery built of clouds with a striped awning; the child stands in front of it in a medium shot, curious calm face toward the camera, next to a big friendly polar bear baker in a white apron and tall baker's hat who looks worried",
        caption: "Above the clouds stood a bakery made of clouds. The bear baker looked worried: \"Oh dear, the party starts soon!\"",
        ru: "Над облаками стояла пекарня из облаков. Медведь-пекарь выглядел встревоженным: «Ох, праздник вот-вот начнётся!»",
      },
      {
        key: "candle",
        prompt:
          "inside the airy cloud bakery: an enormous birthday cake with pastel frosting and one tall golden candle without a flame; the child stands beside the cake in a medium shot, calm thoughtful face toward the camera, hands together, the polar bear baker watching hopefully",
        caption: "\"The magic birthday candle won't light,\" said the bear. \"Only a real birthday wish can light it. And today is your birthday, {name}!\"",
        ru: "«Волшебная свеча никак не зажигается, — сказал медведь. — Зажечь её может только настоящее желание именинника. А сегодня ведь твой день рождения, {name}!»",
      },
      {
        key: "wish",
        prompt:
          "medium shot in the cloud bakery: the child stands in front of the giant birthday cake with eyes gently closed making a wish, calm peaceful face toward the camera, and the tall candle bursts into a warm golden flame with soft sparkles swirling around, evenly lit by its warm glow",
        caption: "{name} closed their eyes and made a wish. Whoosh! The candle burst into a golden flame, and the whole cake began to sparkle.",
        ru: "{name} закрыл глаза и загадал желание. Ух! Свеча вспыхнула золотым огоньком, и весь торт засверкал.",
      },
      {
        key: "party",
        prompt:
          "a joyful birthday party on the clouds with colourful balloons, confetti and friendly animal guests (a rabbit, a fox, a little penguin) in party hats; the child stands in front in a medium shot, calm happy face toward the camera, evenly lit by warm sunlight, wearing the golden paper crown, the giant glowing cake behind them",
        caption: "\"Happy birthday, {name}!\" cheered everyone. It was the best party in the sky, and the balloon brought {name} home in time for cake with family.",
        ru: "«С днём рождения, {name}!» — закричали все. Это был лучший праздник на небе, а шарик вернул {name} домой — как раз к праздничному торту с семьёй.",
      },
    ],
  },
  {
    slug: "christmas-helper",
    title: "Santa's Secret Helper",
    titleRu: "Секретный помощник Санты",
    tagline: "A sleigh ride, a broken toy machine, and the most magical Christmas Eve.",
    world: "a magical Christmas Eve with Santa",
    cover: "🎅",
    image: "https://v3b.fal.media/files/b/0ab63ab1/31jVvUUf11uVppmZgxAqm_ZRB7RjpF.jpg",
    poster:
      "outdoors on a snowy Christmas Eve night: the child stands in front of Santa's red sleigh with reindeer in a glowing snowy village, holding a little golden key, warm Christmas lights, gentle snowfall and a big moon",
    theme: "from-red-600 via-rose-600 to-emerald-600",
    sparkles: ["❄️", "🎄", "⭐", "🎁"],
    outfit:
      "cosy red-and-white striped Christmas pyjamas and fluffy slippers indoors; outdoors and in the sleigh a warm red winter coat with white trim, a knitted green scarf, mittens and a red bobble hat",
    music: {
      prompt:
        "Warm, magical Christmas orchestral underscore for a children's bedtime movie. Gentle celesta, glockenspiel and sleigh bells, soft strings and light pizzicato. " +
        "Starts quiet and wondrous, grows into a joyful soaring flight theme in the middle, then becomes cosy and tender for the ending. " +
        "Instrumental only, no vocals, an original melody (no well-known carols), soft enough to sit under a narrator.",
      // Composed 2026-12-10 (ElevenLabs Music v2.5, 90 s). Copy into our bucket once B2 is configured.
      url: "https://v3b.fal.media/files/b/0ab5d116/mhhKV9zCU2Cji0W0NQ_B2_music_generated.mp3",
    },
    question: "Can {name} help Santa save Christmas?",
    scenes: [
      {
        key: "window",
        prompt:
          "on Christmas Eve at night the child kneels on a cushioned window seat in a warm living room with a decorated Christmas tree and turns from the window to look toward the camera with quiet wonder; falling snow and a golden sparkle glow in the dark sky outside",
        caption: "On Christmas Eve, when the whole town was fast asleep, {name} saw a golden light sparkle in the snowy sky.",
        ru: "В канун Рождества, когда весь город уже спал, {name} увидел, как в снежном небе сверкнул золотой огонёк.",
      },
      {
        key: "sleigh",
        prompt:
          "medium shot in a snowy front yard at night: the child stands in the foreground facing the camera with a gentle smile, Santa Claus (a kind old man with a white beard in a red suit) kneels beside them and offers his hand, a wooden sleigh with reindeer behind them",
        caption: "It was Santa's sleigh! \"I need a brave helper tonight,\" Santa whispered. \"Will you come with me, {name}?\"",
        ru: "Это были сани Санты! «Мне нужен смелый помощник», — прошептал Санта. «Полетишь со мной, {name}?»",
      },
      {
        key: "flight",
        prompt:
          "the child sits next to Santa Claus in a flying sleigh high above a snowy moonlit village, holding the sleigh's edge and looking toward the camera with a calm, delighted smile, reindeer pulling the sleigh across a huge full moon",
        caption: "Up, up they flew, over sleeping rooftops and frosty pine trees, all the way to the North Pole.",
        ru: "Всё выше и выше летели они: над спящими крышами и заснеженными ёлками, до самого Северного полюса.",
      },
      {
        key: "workshop",
        prompt:
          "the child in a cosy wooden toy workshop full of friendly elves, ribbons and toys, turning a big golden key on a colourful toy-making machine that sparkles back to life while the elves cheer",
        caption: "But in the workshop, the big toy machine had stopped! {name} turned the golden key, and it began to hum again.",
        ru: "Но в мастерской сломалась большая машина игрушек! {name} повернул золотой ключ, и она снова весело загудела.",
      },
      {
        key: "presents",
        prompt:
          "the child tiptoes through a dark cosy living room lit by Christmas tree lights, gently placing a wrapped present with a big red bow under the tree, one finger on their lips",
        caption: "All night long they delivered presents, and {name} placed the very last gift under the very last tree.",
        ru: "Всю ночь они развозили подарки, и последний подарок под последнюю ёлку положил {name}.",
      },
      {
        key: "morning",
        prompt:
          "Christmas morning: the child sits under their own decorated Christmas tree in warm golden sunlight, holding a small golden bell and a handwritten note, with a happy smile",
        caption: "In the morning, under the tree, {name} found a little golden bell and a note: \"Thank you, my secret helper. Love, Santa.\"",
        ru: "А утром под ёлкой {name} нашёл золотой колокольчик и записку: «Спасибо, мой секретный помощник! Твой Санта».",
      },
    ],
  },
  {
    slug: "space-explorer",
    title: "The Space Explorer",
    titleRu: "Космический путешественник",
    tagline: "A rocket, a lost little star, and a trip across the galaxy.",
    world: "a rocket trip across the galaxy",
    cover: "🚀",
    image: "https://v3b.fal.media/files/b/0ab63abb/c4GXfSQvqphAokHyVo6f1_mMHLoPAT.jpg",
    poster:
      "the child stands on a small glowing moon in front of their shiny little rocket (plain spacesuit patches with stars and planets, no real space-agency logos), the bubble helmet tucked under one arm, a friendly glowing little star floating next to them, colourful planets and the galaxy behind",
    theme: "from-indigo-600 via-violet-600 to-fuchsia-500",
    sparkles: ["⭐", "🪐", "✨", "🌙"],
    outfit:
      "a small white-and-orange child's spacesuit with colourful mission patches; outside the rocket in open space they also wear a clear round bubble helmet that keeps the whole face visible",
    music: {
      prompt:
        "Wondrous orchestral underscore for a children's space-adventure movie: soft twinkling synths and glockenspiel, warm strings and gentle horns. " +
        "Starts with an excited, curious countdown feeling, soars for the rocket flight in the middle, becomes tender for a little lost star, and ends warm and hopeful. " +
        "Instrumental only, no vocals, an original melody, soft enough to sit under a narrator.",
      // Composed 2026-12-24 (ElevenLabs Music, 90 s, stored on fal without expiry).
      url: "https://v3b.fal.media/files/b/0ab7b758/M5KUz8qLzgJMFn3yQm5Zm_music_generated.mp3",
    },
    question: "Can {name} find the little lost star?",
    scenes: [
      {
        key: "launch",
        prompt:
          "the child stands on a launch pad at sunset, waving, a friendly round rocket behind them",
        caption: "{name} has been chosen for a very special mission: to find a little star that fell out of the sky.",
        ru: "{name} получил очень важное задание: найти маленькую звёздочку, которая упала с неба.",
      },
      {
        key: "cockpit",
        prompt:
          "the child sits in a cosy rocket cockpit, hands on colourful controls, planets and stars visible through the round window",
        caption: "With a press of the big green button, {name} blasts off past the Moon and into the stars.",
        ru: "{name} нажал большую зелёную кнопку, и ракета пронеслась мимо Луны прямо к звёздам.",
      },
      {
        key: "planet",
        prompt:
          "the child walks on a candy-coloured planet with floating rocks and glowing plants, holding a lantern, curious expression",
        caption: "On a planet made of soft purple rocks, {name} follows a tiny trail of sparkles.",
        ru: "На планете из мягких фиолетовых камней {name} пошёл по крошечной дорожке из искорок.",
      },
      {
        key: "star",
        prompt:
          "the child kneels and gently holds a small glowing star with a cute face, both smiling, soft golden light on the child's face",
        caption: "There it is! The little star was scared and alone, but {name} knows exactly what to do.",
        ru: "Вот она! Звёздочке было страшно и одиноко, но {name} точно знал, что делать.",
      },
      {
        key: "home",
        prompt:
          "the child floats in space beside the rocket and releases the little star back into a sky full of stars, Earth glowing below",
        caption: "{name} sends the star home, and now one star in the night sky will always shine a little brighter.",
        ru: "{name} отправил звёздочку домой, и теперь одна звезда на ночном небе всегда будет светить чуть ярче.",
      },
    ],
  },
  {
    slug: "ocean-quest",
    title: "The Ocean Quest",
    titleRu: "Морское приключение",
    tagline: "A dive to the bottom of the sea to save a coral city.",
    world: "a coral city under the sea",
    cover: "🐠",
    image: "https://v3b.fal.media/files/b/0ab63ab1/IEs_LaJrlPznjJA27k3CM_xo96OyKZ.jpg",
    poster:
      "deep underwater in a sunlit coral city: the child swims among colourful coral towers, friendly tropical fish and a curious sea turtle, light rays from the surface, shimmering bubbles",
    theme: "from-sky-500 via-cyan-500 to-teal-400",
    sparkles: ["🫧", "🐚", "🐙", "✨"],
    outfit:
      "a turquoise child's swimsuit with a little yellow life vest on the beach; underwater a turquoise wetsuit and a clear round bubble helmet that keeps the whole face visible",
    music: {
      prompt:
        "Gentle, magical underwater orchestral underscore for a children's movie: flowing harp arpeggios, soft marimba and celesta, warm strings and airy pads. " +
        "Starts calm and curious, turns a little mysterious in the middle, then becomes bright, bubbly and joyful for an underwater celebration at the end. " +
        "Instrumental only, no vocals, an original melody, soft enough to sit under a narrator.",
      // Composed 2026-12-13 (ElevenLabs Music v2.5, 90 s).
      url: "https://v3b.fal.media/files/b/0ab63b0a/zxt57EpOzWVN6Tbv_UjtG_music_generated.mp3",
    },
    question: "Can {name} save the coral city?",
    scenes: [
      {
        key: "beach",
        prompt:
          "the child stands on a sunny beach holding a glowing seashell, a friendly sea turtle peeking out of the waves",
        caption: "One morning, {name} finds a glowing shell, and a sea turtle asks for help.",
        ru: "Однажды утром {name} нашёл на берегу светящуюся ракушку, а морская черепаха попросила о помощи.",
      },
      {
        key: "dive",
        prompt:
          "the child swims underwater beside the sea turtle, sunbeams through clear blue water, bubbles",
        caption: "Holding on to the turtle's shell, {name} dives deep into the blue ocean.",
        ru: "Держась за панцирь черепахи, {name} нырнул глубоко-глубоко в синий океан.",
      },
      {
        key: "reef",
        prompt:
          "the child swims through a colourful coral city where the colours are fading to grey, worried little fish around them",
        caption: "The coral city is losing its colours. Only the magic shell can bring them back.",
        ru: "Коралловый город теряет свои краски. Вернуть их может только волшебная ракушка.",
      },
      {
        key: "shell",
        prompt:
          "the child holds the glowing shell in front of them with both hands and looks toward the camera with quiet wonder, waves of rainbow light spreading over the coral behind them while the child's face stays in soft natural light, fish cheering",
        caption: "{name} raises the shell, and colour rushes back into every corner of the reef.",
        ru: "{name} поднял ракушку высоко-высоко, и краски вернулись в каждый уголок рифа.",
      },
      {
        key: "party",
        prompt:
          "the child floats calmly in the middle of a joyful underwater celebration with fish, an octopus and the sea turtle, facing the camera with a gentle closed-mouth smile, bright colours",
        caption: "The whole ocean throws a party for its new hero, {name}.",
        ru: "Весь океан устроил большой праздник, и главным героем на нём был {name}!",
      },
    ],
  },
  {
    slug: "dino-valley",
    title: "The Dino Valley Picnic",
    titleRu: "Пикник в долине динозавров",
    tagline: "A magic map, a hidden valley, and a dinosaur who needs a friend.",
    world: "Dino Valley",
    cover: "🦕",
    image: "https://v3b.fal.media/files/b/0ab63ab1/oMcNFk_C1huiCF5TXJSQH_T3QBEgqM.jpg",
    poster:
      "a sunny hidden valley with giant ferns and a waterfall: the child sits on a checked picnic blanket next to a friendly baby dinosaur, sharing a sandwich, a tall gentle long-neck dinosaur in the background",
    theme: "from-lime-500 via-emerald-500 to-amber-400",
    sparkles: ["🌿", "🦖", "🌋", "✨"],
    outfit: "a khaki explorer shirt and shorts, a small explorer hat and a little green backpack",
    music: {
      prompt:
        "Playful, sunny orchestral underscore for a children's dinosaur adventure: pizzicato strings, woodwinds, marimba and light hand percussion. " +
        "Curious at the start, big and wondrous when a hidden valley appears, cosy and gentle during a rain shower, warm and heartfelt for the goodbye. " +
        "Instrumental only, no vocals, an original melody, soft enough to sit under a narrator.",
      // Composed 2026-12-24 (ElevenLabs Music, 90 s, stored on fal without expiry).
      url: "https://v3b.fal.media/files/b/0ab7b758/DVHTGrkfyUvZmxZGIgd0N_music_generated.mp3",
    },
    question: "Who is waiting for {name} in the secret valley?",
    scenes: [
      {
        key: "map",
        prompt:
          "the child unrolls an old glowing map in a sunny garden, a doorway of light opening behind them",
        caption: "{name} finds a magic map that leads to a secret valley from long, long ago.",
        ru: "{name} нашёл волшебную карту, которая ведёт в тайную долину из далёкого-далёкого прошлого.",
      },
      {
        key: "valley",
        prompt:
          "the child steps into a lush valley with giant ferns, a volcano far away and long-necked dinosaurs grazing peacefully",
        caption: "Through the doorway, {name} steps into a valley full of gentle giants.",
        ru: "Шагнув в волшебную дверь, {name} оказался в долине, полной добрых великанов.",
      },
      {
        key: "friend",
        prompt:
          "the child shares an apple with a shy small green triceratops with big eyes, both sitting on a mossy rock",
        caption: "A shy little triceratops has never had a friend before. {name} shares an apple.",
        ru: "У маленького стеснительного трицератопса никогда не было друга. {name} поделился с ним яблоком.",
      },
      {
        key: "rain",
        prompt:
          "the child and the little triceratops shelter under a giant leaf during a warm rain, smiling at each other",
        caption: "When the rain comes, {name} and Tops hide under a giant leaf and tell stories.",
        ru: "Когда пошёл дождь, {name} и Топс спрятались под огромным листом и рассказывали друг другу истории.",
      },
      {
        key: "goodbye",
        prompt:
          "the child hugs the little triceratops goodbye at golden sunset, the glowing doorway waiting behind them",
        caption: "Before going home, {name} promises to come back. Best friends always do.",
        ru: "Перед тем как вернуться домой, {name} пообещал прийти снова. Ведь лучшие друзья всегда возвращаются.",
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
