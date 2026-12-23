/** One HUD stage: a sidebar entry and a lazily loaded element `hud-stage-<id>`. */
export interface StageDef {
  id: string;
  label: string;
  /** Bootstrap icon name (served locally from /shoelace/assets/icons/). */
  icon: string;
  /** Sidebar order (pipeline order; Settings last). */
  order: number;
  /** One-line purpose, shown by the placeholder until the stage is ported. */
  summary: string;
  /** Loads the module that defines `hud-stage-<id>` (one chunk per stage). */
  load: () => Promise<unknown>;
}

export const stageTag = (id: string) => `hud-stage-${id}`;
