// The common emoji: hand-picked for a wiki page's icon and the editor's `:` menu, grouped
// as pickers usually are, each with the words people search them by (English; the emoji
// itself is the same everywhere). Unicode's full set, fetched on demand, is unicodeEmoji.ts.

export type EmojiGroup = { id: "work" | "people" | "symbols" | "nature" | "objects" | "travel"; emoji: [string, string][] };

export const EMOJI: EmojiGroup[] = [
  {
    id: "work",
    emoji: [
      ["📘", "book handbook guide manual blue"],
      ["📗", "book green guide"],
      ["📕", "book red"],
      ["📙", "book orange"],
      ["📚", "books library docs"],
      ["📖", "open book read"],
      ["📝", "memo note write draft"],
      ["📋", "clipboard checklist"],
      ["✅", "check done complete yes"],
      ["☑️", "checkbox task"],
      ["📌", "pin pinned important"],
      ["📎", "paperclip attachment"],
      ["🗂️", "dividers folders index"],
      ["📁", "folder"],
      ["📂", "open folder"],
      ["🗃️", "card box archive"],
      ["📊", "chart bar report stats"],
      ["📈", "chart up growth trend"],
      ["📉", "chart down decline"],
      ["🗓️", "calendar schedule"],
      ["📅", "calendar date"],
      ["⏰", "alarm clock time"],
      ["🕐", "clock hours time"],
      ["⏳", "hourglass wait sla"],
      ["📣", "megaphone announce news"],
      ["📢", "loudspeaker announcement"],
      ["💬", "speech chat message tone"],
      ["🗨️", "speech bubble talk"],
      ["✉️", "envelope email mail"],
      ["📧", "email mail"],
      ["📥", "inbox tray incoming"],
      ["📤", "outbox outgoing"],
      ["📞", "phone call"],
      ["☎️", "telephone"],
      ["💼", "briefcase work business"],
      ["🏢", "office building company"],
      ["🧾", "receipt invoice billing"],
      ["💳", "credit card payment"],
      ["💸", "money refund payment"],
      ["💰", "money bag revenue"],
      ["🏷️", "label tag price"],
      ["🔖", "bookmark"],
    ],
  },
  {
    id: "symbols",
    emoji: [
      ["🚨", "siren alert escalation urgent incident"],
      ["⚠️", "warning caution"],
      ["❗", "exclamation important"],
      ["❓", "question help faq"],
      ["💡", "idea tip bulb"],
      ["⭐", "star favorite"],
      ["🌟", "star glow"],
      ["✨", "sparkles new magic"],
      ["🔥", "fire hot urgent"],
      ["⚡", "lightning fast power"],
      ["🎯", "target goal focus"],
      ["🚀", "rocket launch release"],
      ["🔒", "lock security private"],
      ["🔑", "key access password"],
      ["🛡️", "shield security protect"],
      ["🔔", "bell notification"],
      ["♻️", "recycle"],
      ["❤️", "heart love"],
      ["💚", "green heart"],
      ["💙", "blue heart"],
      ["💜", "purple heart"],
      ["🟢", "green circle status"],
      ["🟡", "yellow circle"],
      ["🔴", "red circle"],
      ["🔵", "blue circle"],
      ["➡️", "arrow right next"],
      ["🔁", "repeat loop"],
      ["🆕", "new"],
      ["🆘", "sos help"],
      ["#️⃣", "hash number"],
      ["1️⃣", "one first"],
      ["2️⃣", "two second"],
      ["3️⃣", "three third"],
    ],
  },
  {
    id: "people",
    emoji: [
      ["👋", "wave hello welcome onboarding"],
      ["🙌", "hands celebrate"],
      ["👍", "thumbs up ok"],
      ["👏", "clap"],
      ["🤝", "handshake deal partner"],
      ["🙏", "thanks please"],
      ["💪", "strong"],
      ["🧠", "brain think knowledge"],
      ["👀", "eyes look review"],
      ["🙂", "smile happy"],
      ["😊", "smile blush"],
      ["😎", "cool"],
      ["🤔", "thinking question"],
      ["🥳", "party celebrate"],
      ["😅", "sweat oops"],
      ["🧑‍💻", "developer engineer laptop"],
      ["🧑‍🏫", "teacher training"],
      ["🧑‍💼", "office worker manager"],
      ["👥", "people team group"],
      ["🧑‍🤝‍🧑", "people holding hands team"],
      ["🎧", "headphones support agent"],
    ],
  },
  {
    id: "objects",
    emoji: [
      ["🧰", "toolbox tools"],
      ["🛠️", "tools fix setup"],
      ["🔧", "wrench fix settings"],
      ["⚙️", "gear settings config"],
      ["🔍", "magnifier search find"],
      ["🧪", "test lab experiment"],
      ["🧩", "puzzle integration"],
      ["🖥️", "desktop computer"],
      ["💻", "laptop computer"],
      ["📱", "phone mobile app"],
      ["⌨️", "keyboard shortcuts"],
      ["🖨️", "printer"],
      ["🔌", "plug integration"],
      ["🔋", "battery"],
      ["📦", "package box shipping order"],
      ["🎁", "gift present"],
      ["🏆", "trophy win award"],
      ["🎓", "graduation learning course"],
      ["🗺️", "map plan roadmap"],
      ["🧭", "compass direction"],
      ["🪄", "magic wand"],
      ["🎨", "palette design brand"],
      ["🖊️", "pen write"],
      ["✏️", "pencil edit"],
      ["📐", "ruler design spec"],
      ["🧹", "broom cleanup"],
    ],
  },
  {
    id: "nature",
    emoji: [
      ["🌱", "seedling start grow"],
      ["🌿", "herb leaf"],
      ["🌳", "tree"],
      ["🌸", "blossom flower"],
      ["🌻", "sunflower"],
      ["☀️", "sun day"],
      ["🌙", "moon night"],
      ["⛅", "cloud weather"],
      ["🌈", "rainbow"],
      ["❄️", "snow cold"],
      ["🌊", "wave sea"],
      ["🐛", "bug issue"],
      ["🐞", "ladybug bug"],
      ["🦉", "owl wise"],
      ["🐝", "bee busy"],
      ["🍀", "clover luck"],
    ],
  },
  {
    id: "travel",
    emoji: [
      ["🌍", "globe world europe africa"],
      ["🌎", "globe americas"],
      ["🌏", "globe asia"],
      ["🏠", "home house"],
      ["🏖️", "beach holiday vacation"],
      ["✈️", "plane travel"],
      ["🚚", "truck delivery shipping"],
      ["🚗", "car"],
      ["🚦", "traffic light status"],
      ["🏁", "finish flag done"],
      ["🚩", "flag red warning"],
      ["☕", "coffee break"],
      ["🍕", "pizza"],
      ["🎉", "party celebration launch"],
    ],
  },
];

export type Searchable = { emoji: (readonly [emoji: string, words: string, name?: string])[] }[];

/**
 * The emoji whose words start with every word of q: first the one q names, then those
 * whose name has every word, then those with every word, then the rest. Several sets can
 * share an emoji (the common ones and Unicode's): it is listed once.
 */
export function searchEmoji(q: string, groups: Searchable = EMOJI): string[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const tiers: string[][] = [[], [], [], []];
  const seen = new Set<string>();
  for (const g of groups)
    for (const [e, names, name = ""] of g.emoji) {
      const key = e.replace(/\uFE0F/g, "");
      if (seen.has(key)) continue;
      const own = names.split(" ");
      if (!words.every((w) => own.some((n) => n.startsWith(w)))) continue;
      seen.add(key);
      const named = name.toLowerCase();
      const tier = named === words.join(" ") ? 0 : words.every((w) => named.split(/[\s:]+/).includes(w)) ? 1 : words.every((w) => own.includes(w)) ? 2 : 3;
      tiers[tier].push(e);
    }
  return tiers.flat();
}
