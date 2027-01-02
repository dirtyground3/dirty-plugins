export type Kind = "scene" | "marker" | "image";
export interface Selection {
  kind: Kind;
  ids: string[];
}
