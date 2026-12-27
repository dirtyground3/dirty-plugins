import { defaults } from "@generated/dirtyUI.settings";
import { asObject } from "../../DirtyPlugins/src/shared/values";
import { displayFrom, type Display, type DisplayName } from "./settings";

export interface Look {
  id: "clean" | "pictures" | "detailed" | "stash";
  name: string;
  /** What differs from the defaults. */
  values: Partial<Display>;
}

/** The cards ready to pick. Each is a whole look, so what an earlier one left does not show through. */
export const LOOKS: Look[] = [
  { id: "clean", name: "Clean", values: {} },
  {
    id: "pictures",
    name: "Only pictures",
    values: {
      sceneTitle: false,
      sceneRating: false,
      sceneStudio: false,
      scenePerformers: false,
      sceneDate: "none",
      sceneHoverLayout:
        "top-left sceneSelect\ntop-right sceneDate\nbottom-left sceneTitle\nbottom-right sceneRating\ncounts",
      performerName: false,
      performerRating: false,
      performerHoverLayout:
        "top-left performerSelect\ntop-right performerFavorite\nbottom-left performerName\nbottom-right performerRating\ncounts",
    },
  },
  {
    id: "detailed",
    name: "Detailed",
    values: {
      cardGap: 10,
      cardRowGap: 10,
      cardTitleColor: "text",
      sceneView: "rows",
      sceneLayout:
        "top-left sceneSelect sceneStudio\ntop-right sceneRating:120\nbottom-right sceneResolution sceneDuration\nbelow sceneTitle scenePerformers sceneDate sceneCounts",
      sceneHoverLayout: "",
      scenePerformerStyle: "names",
      sceneTitleLines: 2,
      sceneDate: "full",
      sceneResolution: true,
      sceneDuration: true,
      sceneProgress: true,
      sceneTags: true,
      sceneGroups: true,
      sceneMarkers: true,
      sceneOCount: true,
      sceneGalleries: true,
      sceneOrganized: true,
      performerView: "rows",
      performerShape: "tall",
      performerLayout:
        "top-left performerSelect performerFlag\ntop-right performerFavorite\nbottom-right performerRating:150\nbelow performerName performerAge performerCounts",
      performerHoverLayout: "",
      performerFavorite: true,
      performerFlag: true,
      performerAge: true,
      performerScenes: true,
      performerGroups: true,
      performerImages: true,
      performerGalleries: true,
      performerTags: true,
      performerOCount: true,
    },
  },
  {
    id: "stash",
    name: "Like Stash",
    values: {
      cardGap: 10,
      cardRowGap: 10,
      cardCorners: "theme",
      cardHover: "none",
      cardRating: "ribbon",
      cardRatingScale: "stash",
      cardRatingColor: "stash",
      cardSelected: "box",
      cardOthers: "stash",
      cardTitleFont: "clean",
      cardTitleColor: "text",
      cardTitleShadow: "soft",
      cardFavoriteIcon: "faHeart",
      cardFavoriteColor: "red",
      cardOutline: true,
      sceneView: "rows",
      sceneText: "below",
      sceneLayout: "",
      sceneHoverLayout: "",
      sceneShade: 80,
      scenePerformers: false,
      scenePerformerStyle: "names",
      sceneTitleLines: 2,
      sceneDescriptionLines: 3,
      sceneResolution: true,
      sceneDuration: true,
      sceneProgress: true,
      sceneDate: "full",
      sceneDescription: true,
      sceneTags: true,
      scenePerformerCount: true,
      sceneGroups: true,
      sceneMarkers: true,
      sceneOCount: true,
      sceneGalleries: true,
      sceneOrganized: true,
      performerView: "rows",
      performerText: "below",
      performerLayout: "",
      performerHoverLayout: "",
      performerShade: 80,
      performerShape: "tall",
      performerFavorite: true,
      performerFlag: true,
      performerDisambiguation: true,
      performerGender: true,
      performerAge: true,
      performerScenes: true,
      performerGroups: true,
      performerImages: true,
      performerGalleries: true,
      performerTags: true,
      performerOCount: true,
    },
  },
];

/** What a look sets: the cards, but not how many are in a row or which rating they show. */
const isOfLook = (name: string) =>
  /^(card|scene|performer)[A-Z]/.test(name) && !/(Columns|RatingField|OwnLook)$/.test(name);
export const LOOK_NAMES = (Object.keys(defaults) as DisplayName[]).filter(isOfLook);

const pick = (values: Display, wanted: (name: DisplayName) => boolean) =>
  Object.fromEntries(LOOK_NAMES.filter(wanted).map(name => [name, values[name]]));
const withLook = (display: Display, values: Partial<Display>): Display => ({
  ...display,
  ...pick(displayFrom(null), () => true),
  ...values,
});

/** The ready look that the cards have, or nothing once anything about them was changed. */
export function lookOf(display: Display) {
  return LOOKS.find(({ values }) => {
    const whole = withLook(display, values);
    return LOOK_NAMES.every(name => whole[name] === display[name]);
  });
}

/** Whether the user has a look of their own: the one that is shown, or the last one before a ready look was picked. */
export const hasOwnLook = (display: Display) => Boolean(display.cardOwnLook) || !lookOf(display);

/** A ready look for the cards. The user's own one is kept, to come back to. */
export function pickLook(display: Display, look: Look): Display {
  const usual = displayFrom(null);
  const own = lookOf(display)
    ? display.cardOwnLook
    : JSON.stringify(pick(display, name => display[name] !== usual[name]));
  return { ...withLook(display, look.values), cardOwnLook: own };
}

/** The look the user made, as it was. */
export function ownLook(display: Display): Display {
  if (!lookOf(display) || !display.cardOwnLook) return display;
  let own: Record<string, unknown> = {};
  try {
    own = asObject(JSON.parse(display.cardOwnLook));
  } catch {
    return display;
  }
  const known = Object.fromEntries(Object.entries(own).filter(([name]) => isOfLook(name)));
  // A value that a setting cannot have counts as its default.
  const values = displayFrom({ ...withLook(display, {}), ...known });
  return { ...display, ...pick(values, () => true) };
}
