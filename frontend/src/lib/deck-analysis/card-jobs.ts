/**
 * What a card does, for the Power tab only (STYLE_GUIDE decks § Power tab).
 *
 * Every rule reads oracle text and states one job in words a player can check
 * against the card; the tile's sheet says the same definition. A card can do
 * several jobs. This is display only: the generator, the bracket estimate and
 * Coach keep their own role counts, which this never feeds.
 */
import type { ScryfallCard } from '@/deck-builder/types';

interface Face {
  text: string;
  type: string;
}

interface Read {
  faces: Face[];
  /** Every face's rules text, one line per ability. */
  all: string;
  /** The front face's type line, lowercased. */
  type: string;
  keywords: string[];
}

const reads = new WeakMap<ScryfallCard, Read>();

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Oracle text lowercased, reminder text gone, the card's own name as "~". */
function read(card: ScryfallCard): Read {
  let r = reads.get(card);
  if (r) return r;
  const faces = card.card_faces?.length ? card.card_faces : [card];
  const names = card.name
    .split(' // ')
    .flatMap((n) => [n, n.split(',')[0]])
    .filter((n) => n.length > 2)
    .sort((a, b) => b.length - a.length);
  const own = new RegExp(`\\b(?:${names.map((n) => escape(n.toLowerCase())).join('|')})\\b`, 'g');
  const clean = (text: string) =>
    text
      .toLowerCase()
      .replace(/’/g, "'")
      .replace(/\([^)]*\)/g, '')
      // "Exile Cannon —" names the ability; it is not rules text.
      .replace(/(^|\n|• )[^\n—•:{]{1,40} — /g, '$1')
      .replace(own, '~');
  const out = faces.map((f) => ({
    text: clean(f.oracle_text ?? ''),
    type: (f.type_line ?? card.type_line ?? '').split(' // ')[0].toLowerCase(),
  }));
  r = {
    faces: out,
    all: out.map((f) => f.text).join('\n'),
    type: (card.type_line ?? out[0]?.type ?? '').split(' // ')[0].toLowerCase(),
    keywords: (card.keywords ?? []).map((k) => k.toLowerCase()),
  };
  reads.set(card, r);
  return r;
}

const sentences = (text: string) => text.split(/(?<=\.)\s+|\n/).filter(Boolean);
const isLand = (r: Read) => r.type.includes('land');

// ── Card draw ───────────────────────────────────────────────────────────────

const DRAW =
  /\bdraws? (?:a|an|one|two|three|four|five|six|seven|x|that many|\d+)\b[^.]*?\bcards?\b|\bdraws? (?:cards? equal|that card|half|twice)/g;
/** Who draws, when it is not you, read from the words before "draws". */
const OTHERS_DRAW =
  /\b(?:opponents?|its controller|that creature's controller|that permanent's controller|that spell's controller|defending player|the chosen player|owner)(?: [a-z']+){0,3}? ?(?:may )?$/;

function drawsForYou(sentence: string): boolean {
  for (const m of sentence.matchAll(DRAW)) {
    const before = sentence.slice(0, m.index);
    // "You and target opponent each draw" and "have you draw" are yours too.
    const mine = /\byou (?:may )?$|\byou and\b[^.]*$/.test(before);
    if (!mine && OTHERS_DRAW.test(before)) continue;
    if (/\bthat player (?:may )?$/.test(before) && !/\beach player\b/.test(sentence)) continue;
    // "Whenever you draw a card" is the trigger, not a draw.
    if (/\b(?:whenever|when|if|would)\b[^,:]*$/.test(before)) continue;
    return true;
  }
  return false;
}

export function drawsCards(card: ScryfallCard): boolean {
  const r = read(card);
  if (sentences(r.all).some(drawsForYou)) return true;
  // A Clue draws; connive draws; explore puts a revealed land into your hand.
  const does = r.all.replace(/\bwhenever [^,]*\b(?:connives|explores|investigates)\b/g, '');
  if (/\b(?:investigates?|connives?|explores?|clue token)\b/.test(does)) return true;
  if (/\byou become the monarch\b/.test(r.all)) return true;
  // Taking a card from what you just milled is taking it from your library.
  if (/\bfrom among (?:the )?(?:cards )?milled[^.]*\binto your hand\b/.test(r.all)) return true;
  if (namesWhatItWants(r.all)) return false;
  return (
    /\b(?:look at|reveals?)\b[^.]*\b(?:top|from the top)\b[^.]*\byour library\b/.test(r.all) &&
    /\b(?:put|puts)\b[^.]*\b(?:into|in) (?:your hand|their owner's hand)\b/.test(r.all)
  );
}

// ── Tutors ──────────────────────────────────────────────────────────────────

/** Digging for one chosen card (Demonic Consultation, Tainted Pact). */
function namesWhatItWants(text: string): boolean {
  return /\b(?:with the chosen name|same name as another card exiled)\b/.test(text);
}

const SEARCH =
  /\bsearch(?:es)? (?:your library|your library and\/or graveyard|your library and graveyard|your library and\/or outside the game|your graveyard,? (?:hand,? )?and(?:\/or)? library|your library, (?:hand|graveyard)[^.]*?) for ([^.]*)/g;
const BASIC_OR_TYPED_LAND = /\bbasic\b|\b(?:forest|island|swamp|mountain|plains|wastes)s?\b/;

export function searchesLibrary(card: ScryfallCard): boolean {
  const r = read(card);
  if (r.keywords.includes('transmute') || namesWhatItWants(r.all)) return true;
  for (const m of r.all.matchAll(SEARCH)) {
    const clause = m[1];
    const object = clause.split(/,? (?:then|put|reveal|exile)\b|, /)[0];
    if (!/\bcards?\b/.test(object) || BASIC_OR_TYPED_LAND.test(object)) continue;
    // Entomb and Buried Alive fill the graveyard: nothing is fetched.
    const rest = r.all.slice(m.index);
    if (
      /\b(?:into|in) your graveyard\b/.test(rest) &&
      !/\b(?:hand|battlefield|on top)\b/.test(rest)
    )
      continue;
    return true;
  }
  return false;
}

// ── Ramp ────────────────────────────────────────────────────────────────────

const MANA = String.raw`(?:\{[wubrgcsxp/0-9]+\}|one mana|two mana|three mana|x mana|an amount of|that much|an additional|mana of)`;
const MANA_ABILITY = new RegExp(String.raw`:[^\n"]*?\badd ${MANA}`);
const MANA_TRIGGER = new RegExp(
  String.raw`\b(?:whenever|when|at the beginning)\b[^\n]*?\badds? (?:an additional )?${MANA}`
);
const MANA_SPELL = new RegExp(String.raw`(?:^|\n|\. |, )(?:you )?add ${MANA}`);
const MAKES_TREASURE =
  /\bcreates?\b[^.]*?\b(?:treasure|gold|powerstone|vibranium)\b[^.]*?\btokens?\b/g;

export function makesMana(card: ScryfallCard): boolean {
  const r = read(card);
  if (isLand(r)) return false;
  if (/\benchanted permanent is a [a-z ]*land\b/.test(r.all)) return false;
  const text = r.all;
  if (MANA_ABILITY.test(text) || MANA_TRIGGER.test(text)) return true;
  if (/\bsacrifice a land\b/.test(text) && /\bsearch your library for a land card\b/.test(text))
    return false;
  if (/\b(?:instant|sorcery)\b/.test(r.type) && MANA_SPELL.test(text)) return true;
  for (const s of sentences(text)) {
    if (/\bwould create\b/.test(s)) continue;
    for (const m of s.matchAll(MAKES_TREASURE)) {
      if (!/\b(?:opponent|controller|that player|they)\b[^,]*$/.test(s.slice(0, m.index)))
        return true;
    }
  }
  return (
    /\buntap target (?:forest|land)\b/.test(text) ||
    /\btarget player searches their library for a basic land card\b/.test(text) ||
    // Lands put straight onto the battlefield, from anywhere but a search.
    /\bput[^.]*\bland cards?\b[^.]*\bonto the battlefield\b/.test(text) ||
    /\bif it's a land card, (?:you (?:may )?)?(?:put it|put that card) onto the battlefield\b/.test(
      text
    ) ||
    /\bland card or a creature card\b[^]*?\bput that card onto the battlefield\b/.test(text) ||
    /\byou may play (?:an|one|two|three|up to \w+) additional lands?\b/.test(text) ||
    /\bput(?:s)? (?:a|one|up to \w+|any number of) (?:basic )?lands? cards? (?:from your hand|from your hand or graveyard)? ?(?:onto|on) the battlefield\b/.test(
      text
    ) ||
    (/\b(?:you may )?search your library for [^.]*?\b(?:land|forest|island|swamp|mountain|plains)\b[^.]*?\bcards?\b/.test(
      text
    ) &&
      /\bonto the battlefield\b/.test(text))
  );
}

// ── Removal, board wipes and answers ────────────────────────────────────────

export type Target =
  'creature' | 'artifact' | 'enchantment' | 'planeswalker' | 'graveyard' | 'stack';

const PERMANENTS: Target[] = ['creature', 'artifact', 'enchantment', 'planeswalker'];

/** The permanent types an object phrase names. */
function typesIn(phrase: string): Target[] {
  if (/\bnoncreature,? (?:nonland )?permanents?\b/.test(phrase))
    return ['artifact', 'enchantment', 'planeswalker'];
  if (/\bpermanents?\b/.test(phrase))
    return PERMANENTS.filter((t) => !new RegExp(`\\bnon-?${t}\\b`).test(phrase));
  return PERMANENTS.filter((t) => new RegExp(`(?<!non)(?<!non-)\\b${t}s?\\b`).test(phrase));
}

/** Words that make an object yours, not a creature on the battlefield, or both. */
const NOT_THEIRS =
  /(?<!don't )(?<!do not )\byou (?:both )?(?:own and )?control\b|\bcards?\b|\bspells?\b|\babilit/;

export interface Answers {
  single: Set<Target>;
  mass: Set<Target>;
  /** Usable on an opponent's turn: an instant, or flash. */
  instant: boolean;
}

const answered = new WeakMap<ScryfallCard, Answers>();

export function answersOf(card: ScryfallCard): Answers {
  let out = answered.get(card);
  if (out) return out;
  const r = read(card);
  const single = new Set<Target>();
  const mass = new Set<Target>();
  const add = (set: Set<Target>, types: Target[]) => types.forEach((t) => set.add(t));
  const overload = r.keywords.includes('overload');

  for (const s of sentences(r.all)) {
    // Destroy and exile.
    for (const m of s.matchAll(
      /\b(destroys?|exiles?) (?:(?:up to )?(?:one|two|three|four|five|six|x) )?(?:up to \w+ )?(?:another )?(?:other )?(target|all|each|any number of target) ([^.;:]*)/g
    )) {
      const [, verb, how, rest] = m;
      // "Destroy each chosen permanent": the choosing sentence names the types.
      const chosen = /^(?:permanent )?chosen\b/.test(rest)
        ? (/\bchoose[^.]*/.exec(r.all)?.[0] ?? '')
        : null;
      const object = (chosen ?? rest).split(
        /\b(?:except|that's|then|unless|if|with|that (?!are)|whose|until|and (?:you|its|draw|create|put|gain|that|return|target (?:player|opponent)))\b/
      )[0];
      if (chosen === null && NOT_THEIRS.test(object)) continue;
      // A blink comes back: "exile it, then return it".
      if (
        verb.startsWith('exile') &&
        /\bthen return\b|\breturn (?:it|that card|them|those cards|that creature)\b[^.]*\bat the beginning\b|\breturn (?:that card|it) to the battlefield under its owner's control\./.test(
          r.all
        ) &&
        !/\bleaves the battlefield\b/.test(r.all)
      )
        continue;
      const many = how === 'all' || how === 'each';
      // "All permanents except for artifacts and lands" spares artifacts.
      const spared = typesIn(/\bexcept (?:for )?([^.]*)/.exec(rest)?.[1] ?? '');
      const types = typesIn(object).filter((t) => !/\bexcept\b/.test(rest) || !spared.includes(t));
      add(many ? mass : single, types);
      if (overload) add(mass, types);
    }
    // Damage, to a creature or a planeswalker that is chosen or every one.
    for (const m of s.matchAll(
      /\bdeals? (?:[^.]*?\bdamage\b)[^.]*?\b(?:to|among) (?:you and )?(any target|any number of targets?|one or two targets?|each of up to \w+ targets?|(?:up to \w+ )?(?:another )?(?:target|each)(?: other)? [^.;]*)/g
    )) {
      const object = m[1].split(/\b(?:equal to|for each)\b/)[0];
      if (/\bany (?:target|number)|one or two targets|of up to \w+ targets?/.test(object)) {
        add(single, ['creature', 'planeswalker']);
        continue;
      }
      if (/(?<!don't )\byou control\b/.test(object) && !/\b(?:don't|do not) control\b/.test(object))
        continue;
      const types = typesIn(object).filter((t) => t === 'creature' || t === 'planeswalker');
      add(/\beach\b/.test(object) ? mass : single, types);
    }
    // Fights.
    if (/\bfights? (?:up to one |another )?target creature|\bfight each other\b/.test(s))
      add(single, ['creature']);
    // Edicts.
    for (const m of s.matchAll(
      /\b(?:target (?:player|opponent)|that player|defending player|each (?:player|opponent|other player))\b[^.]*?\bsacrifices? ([^.;]*)/g
    )) {
      const types = typesIn(m[1]);
      const many =
        /\ball\b|\bhalf\b|\brest\b|\bsacrifices? the creatures\b/.test(s) ||
        /^(?:four|five|six)\b/.test(m[1]);
      add(many ? mass : single, types);
    }
    if (/\bdestroy the rest\b/.test(s)) add(mass, ['creature']);
    if (/\breturn those creatures to their owners' hands\b/.test(s)) add(mass, ['creature']);
    // Endless Detour: anything but a land, and a spell or a card in a graveyard.
    if (/\bowner of target spell, nonland permanent, or card in a graveyard\b/.test(s)) {
      add(single, [...PERMANENTS, 'stack', 'graveyard']);
    }
    if (/\bput target card from a graveyard on the bottom\b/.test(s)) single.add('graveyard');
    if (/\bcast [^.]*?\bfrom (?:that player's|an opponent's|each opponent's) graveyard\b/.test(s))
      single.add('graveyard');
    if (/\bdeals? [^.]*?damage[^.]*? to (?:up to one )?creature or planeswalker\b/.test(s))
      add(single, ['creature', 'planeswalker']);
    if (/\bchoose any target\b/.test(r.all) && /\bdamage to each of them\b/.test(s))
      add(single, ['creature', 'planeswalker']);
    if (/\bsacrifices the rest\b|\beach creature deals damage to itself\b/.test(s))
      add(mass, ['creature']);
    if (/\bsacrifices the rest\b/.test(s) && /\bcreature or planeswalker\b/.test(r.all))
      add(mass, ['planeswalker']);
    if (/\bany number of target creatures\b/.test(r.all) && /\bdestroy\b/.test(s))
      add(mass, ['creature']);
    if (/\bfor each graveyard\b[^.]*\bexile\b/.test(s)) single.add('graveyard');
    if (/\bexile target spell\b/.test(s)) single.add('stack');
    if (
      /\bput all creatures on the bottom\b|\bfor each attacking creature, its owner puts it\b|\bfights a different one of those creatures\b/.test(
        s
      )
    )
      add(mass, ['creature']);
    // Shrinking to death: toughness has to drop.
    if (/\btarget creature\b[^.]*?\bgets? [-+](?:\d+|x)\/-(?:[1-9]\d*|x)\b/.test(s))
      add(single, ['creature']);
    if (
      /\b(?:all|each|other) (?:other )?(?:[a-z-]+ )?creatures?\b[^.:]*?(?<!target creature )\bgets? -(?:\d+|x)\/-(?:[1-9]\d*|x)\b|\bcreatures (?:target|that) (?:player|opponent) controls gets? -\d+\/-[1-9]/.test(
        s
      )
    )
      add(mass, ['creature']);
    // Bounce.
    for (const m of s.matchAll(
      /\breturns? (?:(?:up to )?(?:one|two|three|four|five|six|x) )?(?:up to \w+ )?(?:another )?(?:other )?(target|all|each) ([^.;]*?) to (?:its|their) owners?'?s? hands?/g
    )) {
      const object = m[2].replace(/^spell or /, '');
      if (object !== m[2]) single.add('stack');
      if (NOT_THEIRS.test(object)) continue;
      const many = m[1] !== 'target' || overload;
      add(many ? mass : single, typesIn(object));
    }
    // Taking it for good.
    const steal = /\bgains? control of (?:up to \w+ )?target ([^.;]*)/.exec(s);
    if (steal && !/\buntil (?:the )?end of (?:your next )?turn\b/.test(s))
      add(single, typesIn(steal[1]));
    if (/\bgains? control of all artifacts\b/.test(s)) add(mass, ['artifact']);
    // Into the library.
    const tuck =
      /\bowner of target ([^.;]*?) shuffles\b|\bput target ([^.;]*?) (?:on (?:the )?(?:top|bottom)|second from the top) of (?:its owner's|their owner's) library|\bshuffle target ([^.;]*?) into (?:its|their) owner's library|\bput target ([^.;]*?) into (?:its|their) owner's library/.exec(
        s
      );
    if (tuck) {
      const object = tuck[1] ?? tuck[2] ?? tuck[3] ?? tuck[4] ?? '';
      if (!NOT_THEIRS.test(object)) add(single, typesIn(object));
    }
    // Counterspells.
    if (/\bcounter (?:up to \w+ )?(?:target|all|each)\b[^.]*?\b(?:spell|abilit)/.test(s))
      single.add('stack');
    if (graveyardAnswer(s)) single.add('graveyard');
  }
  // "Tap target creature... exile that creature."
  if (/\btap target creature\./.test(r.all) && /\bexile that creature\b/.test(r.all))
    single.add('creature');
  // Six at a time is a wipe as much as "all" is (Hex, Aether Gale).
  if (/\b(?:four|five|six) target\b/.test(r.all))
    single.forEach((t) => t !== 'stack' && mass.add(t));
  // Auras that leave the creature useless, or take it.
  if (r.type.includes('aura')) {
    const enchants = /^enchant ([^\n]*)/m.exec(r.all)?.[1] ?? '';
    if (
      !/\byou control\b|\bgraveyard\b/.test(enchants) &&
      /\bcan't attack or block\b|\bcan't attack, block\b|\bloses all (?:other )?abilities\b|\bbase power and toughness [01]\/1\b|\byou control enchanted\b|\bdoesn't untap\b/.test(
        r.all
      )
    )
      add(single, typesIn(enchants));
  }
  out = {
    single,
    mass,
    instant: r.faces[0]?.type.includes('instant') || r.keywords.includes('flash'),
  };
  answered.set(card, out);
  return out;
}

/** Takes cards out of a graveyard that isn't (only) yours, or shuts it off. */
function graveyardAnswer(s: string): boolean {
  if (
    /\bexiles?\b[^.]*?\bfrom (?:(?:a|all|each|any|target (?:player|opponent)'s|an opponent's|that player's|their|defending player's|opponents'|each (?:player|opponent)'s|a single) )?graveyards?\b/.test(
      s
    )
  )
    return true;
  if (
    /\bexiles? (?:target|each) (?:player|opponent)'s graveyard\b|\bexiles? all graveyards\b/.test(s)
  )
    return true;
  if (
    /\bif (?:a|an|one or more) (?!spell)[^.]*?\bwould be put into (?:a|an opponent's) graveyard\b[^.]*\bexile\b/.test(
      s
    )
  )
    return true;
  if (/\bfrom a single graveyard on the bottom\b/.test(s)) return true;
  if (
    /\b(?:target|each) (?:player|opponent)\b[^.]*?\bgraveyard\b[^.]*?\b(?:on the bottom of|into) (?:their|his or her|its owner's) library\b/.test(
      s
    )
  )
    return true;
  return /\bcards in graveyards\b[^.]*?\bcan't\b|\bplayers can't cast spells from graveyards\b/.test(
    s
  );
}

export const removesOne = (card: ScryfallCard): boolean => {
  const { single } = answersOf(card);
  return PERMANENTS.some((t) => single.has(t));
};

export const wipesBoard = (card: ScryfallCard): boolean => answersOf(card).mass.size > 0;

/**
 * Whether anything might deal with a target the strict read found no card for.
 * Deliberately wide: "nothing deals with artifacts" is only said when not one
 * card in the deck so much as mentions doing it.
 */
export function mightAnswer(card: ScryfallCard, target: Target): boolean {
  const text = read(card).all;
  if (target === 'graveyard')
    return /\bgraveyards?\b/.test(text) && /\bexile|\blibrary\b|\bcan't\b/.test(text);
  if (target === 'stack')
    return /\bcounter\b|\bcan't (?:be )?cast\b|\bexile target spell\b/.test(text);
  const verb =
    /\b(?:destroys?|exiles?|damage|sacrifices?|fights?|returns?|control of|shuffles?|library|can't attack|can't block|loses? all)\b|\bgets? -/;
  const noun = new RegExp(
    `\\b(?:${target}s?|permanents?${target === 'creature' || target === 'planeswalker' ? '|any target|targets' : ''})\\b`
  );
  return sentences(text).some((s) => verb.test(s) && noun.test(s));
}

// ── Gets cards back ─────────────────────────────────────────────────────────

export function getsCardsBack(card: ScryfallCard): boolean {
  const r = read(card);
  if (/^enchant creature card in a graveyard/m.test(r.all)) return true;
  for (const s of sentences(r.all)) {
    // A cost reducer for graveyard spells brings nothing back itself.
    if (/\bcosts? \{[^}]+\} less\b/.test(s)) continue;
    for (const m of s.matchAll(
      /\b(?:return|put)s? ([^.]*?)\bfrom (?:your|a|any|their|that player's|target player's|target opponent's|an opponent's) (?:hand and\/or )?graveyards? (?:to|onto|into|on top of) (?:your hand|their hand|the battlefield|its owner's hand|their owner's hand|your library)/g
    )) {
      // Only a card that returns itself is left out: "less than ~'s power" isn't.
      if (!/^(?:~(?!')|this\b)|\bthis card\b|\bnamed ~/.test(m[1])) return true;
    }
    if (
      /\bput target [^.]*?card (?:from|in) (?:a|your) graveyard (?:onto the battlefield|on top of)/.test(
        s
      )
    )
      return true;
    if (
      /\breturn to your hand (?!~|this\b)[^.]*?\bcard\b[^.]*?\b(?:in|from) your graveyard\b/.test(
        s
      ) ||
      /\bcard (?:at random )?in your graveyard\b[^.]*?\bput it onto the battlefield\b/.test(s) ||
      /\bput into your graveyard\b[^.]*?\bput it onto the battlefield\b/.test(s) ||
      /\bfrom among cards in graveyards\b/.test(s)
    )
      return true;
    if (
      /\b(?:may|can) (?:cast|play)\b[^.,]*?\bfrom (?:your|a|their) (?:hand or )?graveyards?\b/.test(
        s
      )
    ) {
      // Casting itself back from the graveyard brings no other card.
      if (
        !/\b(?:cast|play) (?:~|this (?:card|creature|spell))\b|\b(?:~|this card) is in your graveyard\b/.test(
          s
        )
      )
        return true;
    }
    if (
      /\b(?:gains?|has|have) (?:flashback|unearth|escape|encore|embalm|retrace|jump-start)\b/.test(
        s
      )
    )
      return true;
  }
  // Something else dies and comes back (Rienne, Together Forever), or an Aura
  // comes out of the graveyard with a token, or an opponent's card is taken.
  if (
    /\b(?:another|a|that|target|enchanted|equipped)\b[^.]*?\bcreature\b[^.]*?\bdies\b[^.]*?\breturn (?:it|that card)\b/.test(
      r.all
    ) ||
    /\bsacrifice a creature\b[^]*?\breturn that card to the battlefield\b/.test(r.all) ||
    /\bcards? from your hand (?:and\/or|or) graveyard onto the battlefield\b/.test(r.all) ||
    /\bexile [^.]*?\bcard from your graveyard\b[^]*?\byou may (?:play|cast) (?:that card|it)\b/.test(
      r.all
    ) ||
    /\bcard chosen at random from (?:that player's|target opponent's) graveyard\b|\bcard at random from target opponent's graveyard\b/.test(
      r.all
    ) ||
    /\bput into your graveyard\b[^]*?\bput that card onto the battlefield\b/.test(r.all)
  )
    return true;
  // Deadbridge Chant, Ghouls' Night Out: chosen in one sentence, returned in the next.
  if (
    /\bcard at random in your graveyard\b[^]*?\b(?:onto the battlefield|into your hand)\b/.test(
      r.all
    ) ||
    /\bcard in that player's graveyard\b[^]*?\bput those cards onto the battlefield\b/.test(r.all)
  )
    return true;
  // "Choose two creature cards in your graveyard... return those cards."
  return (
    /\bcards? (?:in|from) (?:your|a) graveyard\b/.test(r.all) &&
    /\breturns? (?:those|the chosen|them|that card|each of them)\b[^.]*?\b(?:to the battlefield|to your hand)\b/.test(
      r.all
    )
  );
}

// ── Protection ──────────────────────────────────────────────────────────────

const SHIELD = /\b(?:hexproof|indestructible|shroud|protection from|ward)\b/;
/** What can be protected, when it is something other than the card itself. */
const YOURS =
  /\b(?:(?:[a-z']+s|creature|permanent|artifact|commander|token)(?: tokens)? you control|enchanted (?:creature|permanent)|equipped creature|(?:another )?target (?:\w+ )?(?:creature|permanent)(?: you control)?|(?:another )?target [a-z']+(?= gains)|that creature(?= gains)|you have|you and|your commander)\b/;

export function protectsYours(card: ScryfallCard): boolean {
  const r = read(card);
  if (/\b(?:totem|umbra) armor\b/.test(r.all)) return true;
  return sentences(r.all).some((s) => {
    const at = s.search(YOURS);
    if (at < 0) return false;
    const rest = s.slice(at);
    if (/\bopponents?\b[^.]*\bcontrols?\b/.test(rest) || /\blos(?:es?|ing)\b/.test(rest))
      return false;
    if (/\bphases? out\b/.test(rest)) return true;
    return /\b(?:gains?|has|have|gets?)\b/.test(rest) && SHIELD.test(rest);
  });
}

// ── Extra turns and land denial, read wide ──────────────────────────────────

export const takesExtraTurn = (card: ScryfallCard): boolean =>
  /\btakes? (?:an|one|two|three|x) extra turns?\b/.test(read(card).all);

/** Anything that might take lands from the table: "no mass land denial" is not
 *  said over one of these. */
export const mightDenyLands = (card: ScryfallCard): boolean =>
  /\b(?:destroys?|exiles?|returns?|sacrifices?)\b[^.]*?\b(?:all|each|every|half)\b[^.]*?\blands?\b|\blands?\b[^.]*?\b(?:don't|can't|doesn't) untap\b|\bnonbasic lands are\b|\b(?:each|all) lands?\b[^.]*?\b(?:is|are|becomes?)\b(?![^.]*\bin addition to\b)/.test(
    read(card).all
  );

/** The four roles the deck page's chips show, by the same rules as the Power
 *  tab's counts: one number per role on the page. */
export const ROLE_RULE = {
  ramp: makesMana,
  removal: removesOne,
  boardwipe: wipesBoard,
  cardDraw: drawsCards,
} satisfies Record<string, (card: ScryfallCard) => boolean>;
