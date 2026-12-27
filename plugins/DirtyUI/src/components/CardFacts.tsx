import { useDisplay } from "../display";
import { PluginApi, React } from "../runtime";
import type { CardKind } from "../layout";
import type { DisplayName } from "../settings";

/** A scene or performer as Stash hands it to its card; which fields it has depends on the page. */
export type CardItem = Record<string, any>;
/** Texts Stash does not show itself, each with the setting that shows it and what a date shows. */
type Facts = Array<
  [DisplayName, (item: CardItem, context: { locale: string; value: unknown }) => string | false | null | undefined]
>;

export const fileOf = (scene: CardItem): CardItem => scene.files?.[0] || {};
const year = (date: unknown) => String(date || "").slice(0, 4);

/** Stash prints whole dates only; the year takes their place. */
export const SCENE_YEAR: Facts = [["sceneDate", (scene, { value }) => value === "year" && year(scene.date)]];

export const SCENE_FACTS: Facts = [
  ["sceneStudioName", scene => scene.studio?.name],
  ["sceneCode", scene => scene.code],
  ["sceneDirector", scene => scene.director],
  ["scenePlays", scene => scene.play_count > 0 && scene.play_count + (scene.play_count === 1 ? " play" : " plays")],
  ["sceneCodec", scene => fileOf(scene).video_codec?.toUpperCase()],
  ["sceneFrameRate", scene => fileOf(scene).frame_rate > 0 && Number(fileOf(scene).frame_rate.toFixed(2)) + " fps"],
  ["sceneBitRate", scene => fileOf(scene).bit_rate > 0 && (fileOf(scene).bit_rate / 1e6).toFixed(1) + " Mbps"],
];

/** The country in Stash's language, as its own performer page names it. */
function countryName(code: string, locale: string) {
  try {
    return new Intl.DisplayNames(locale, { type: "region" }).of(code);
  } catch {
    return code;
  }
}

export const PERFORMER_FACTS: Facts = [
  ["performerCountry", (performer, { locale }) => performer.country && countryName(performer.country, locale)],
  [
    "performerBirthdate",
    (performer, { value }) => value !== "none" && (value === "year" ? year(performer.birthdate) : performer.birthdate),
  ],
  ["performerHeight", performer => performer.height_cm > 0 && performer.height_cm + " cm"],
  ["performerWeight", performer => performer.weight > 0 && performer.weight + " kg"],
  ["performerMeasurements", performer => performer.measurements],
  ["performerHair", performer => performer.hair_color && performer.hair_color + " hair"],
  ["performerEyes", performer => performer.eye_color && performer.eye_color + " eyes"],
  ["performerEthnicity", performer => performer.ethnicity],
  [
    "performerCareer",
    performer =>
      (performer.career_start || performer.career_end) &&
      year(performer.career_start) + "–" + year(performer.career_end),
  ],
  ["performerAliases", performer => performer.alias_list?.join(", ")],
];

/** One of these texts by its setting. */
export function factText(name: DisplayName, item: CardItem, context: { locale: string; value: unknown }) {
  return [...SCENE_FACTS, ...PERFORMER_FACTS].find(([setting]) => setting === name)?.[1](item, context);
}

/** The chosen extra texts on one wrapped line; a card without any gets nothing added. */
export function CardFacts({ item, facts, kind }: { item?: CardItem; facts: Facts; kind: CardKind }) {
  const display = useDisplay();
  const { locale } = PluginApi.libraries.Intl.useIntl();
  // In an arrangement of the user's own each text has its own place.
  const texts =
    item && display[`${kind}Text`] !== "own"
      ? facts.map(([name, text]) => display[name] && text(item, { locale, value: display[name] })).filter(Boolean)
      : [];
  return texts.length ? <div className="dui-card-facts">{texts.join(" · ")}</div> : null;
}
