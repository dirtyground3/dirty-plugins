import { StatsState } from "./Primitives";
import { orderedCards } from "../domain/analytics";
import { useDeletedCard } from "../domain/data";
import { docsCaptureEnabled } from "../domain/filters";
import { formatCount } from "../domain/totals";
import { React, api, hub } from "../runtime";
import type * as R from "react";
import type { PerformerCardsProps, SceneCardsProps } from "../props";
import type { EntityResponse, StatsPerformer, StatsScene } from "../types";

const PAGE_SIZE = 24;

/** Pages through the given rows, without the ones deleted since the statistic loaded. */
function useCardPages(rows: Array<{ id: string | number }>) {
  const [page, setPage] = React.useState(1);
  const [deletedIds, setDeletedIds] = React.useState<string[]>([]);
  const allIds = rows.map(row => Number(row.id));
  const ids = allIds.filter(id => !deletedIds.includes(String(id)));
  React.useEffect(() => {
    setPage(1);
  }, [JSON.stringify(allIds)]);
  const pages = Math.max(1, Math.ceil(ids.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const docsCapture = docsCaptureEnabled(window.location.search);
  return {
    count: ids.length,
    pageIds: ids.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE),
    pages,
    current,
    setPage,
    setDeletedIds,
    docsCapture,
    paging: { page: current, per_page: PAGE_SIZE },
    skip: docsCapture || !ids.length,
  };
}

interface CardListProps {
  entity: "performer" | "scene";
  cards: ReturnType<typeof useCardPages>;
  query: { loading?: boolean; error?: { message: string } | null };
  title: string;
  empty: string;
  clear?: false | (() => void);
  clearLabel: string;
  children: R.ReactNode;
}
function CardList(props: CardListProps) {
  const { cards, entity, query } = props;
  const deletedId = useDeletedCard(query.error, cards.pageIds, cards.setDeletedIds);
  const name = entity[0].toUpperCase() + entity.slice(1);
  return (
    <section className={"dirty-stats-" + entity + "s"} aria-label={"Matching " + entity + "s"}>
      <div className="dirty-stats-toolbar">
        <h2 className="h5">{props.title + " (" + formatCount(cards.count) + ")"}</h2>
        {props.clear ? (
          <button className="btn btn-secondary dirty-ui-button" onClick={props.clear}>
            {props.clearLabel}
          </button>
        ) : null}
      </div>
      {cards.docsCapture ? (
        <StatsState title={name + " cards hidden"} detail="Cards are hidden while capturing documentation." />
      ) : !cards.count ? (
        <StatsState detail={props.empty} title={"No " + entity + "s"} />
      ) : query.loading || deletedId ? (
        <StatsState detail={"Loading " + entity + " cards…"} title="Loading" />
      ) : query.error ? (
        <StatsState detail={query.error.message} role="alert" title={"Could not load " + entity + " cards"} />
      ) : (
        <div className="row">{props.children}</div>
      )}
      {!cards.docsCapture && cards.pages > 1 ? (
        <hub.react.Pagination
          page={cards.current}
          totalPages={cards.pages}
          onPageChange={cards.setPage}
          ariaLabel={name + " pages"}
        />
      ) : null}
    </section>
  );
}

/** Stash's performer card, marked when the performer has died. */
export function PerformerCard(props: { performer: StatsPerformer; deceased: boolean; className?: string }) {
  return (
    <div
      className={
        (props.className ? props.className + " " : "") +
        "dirty-stats-performer-column" +
        (props.deceased ? " is-deceased" : "")
      }
    >
      {props.deceased ? <span className="dirty-stats-memorial-label">In memoriam</span> : null}
      <api.components.PerformerCard performer={props.performer} />
    </div>
  );
}

export function deceasedIds(performers: PerformerCardsProps["performers"]) {
  return new Set(
    performers
      .filter(performer => performer && (performer.deceased || performer.death_date))
      .map(performer => String(performer.id)),
  );
}

export function PerformerCards(props: PerformerCardsProps): R.ReactElement | null {
  const cards = useCardPages(props.performers);
  const deceased = deceasedIds(props.performers);
  const query = api.GQL.useFindPerformersQuery<EntityResponse<StatsPerformer>>({
    variables: {
      performer_ids: cards.pageIds,
      filter: {
        ...(props.filter ? props.filter.makeFindFilter() : { sort: "name", direction: "ASC" }),
        ...cards.paging,
      },
      performer_filter: props.filter ? props.filter.makeFilter() : {},
    },
    skip: cards.skip,
  });
  return (
    <CardList
      entity="performer"
      cards={cards}
      query={query}
      title={props.title || (props.country ? "Performers from " + props.country : "Performers")}
      empty="No performers match this selection and the current filters."
      clear={(Boolean(props.country) || props.selection) && (props.clearCountry || props.clearSelection)}
      clearLabel={props.clearLabel || "Show all countries"}
    >
      {orderedCards(query.data?.findPerformers?.performers || [], cards.pageIds).map(performer => (
        <PerformerCard
          key={performer.id}
          performer={performer}
          deceased={deceased.has(String(performer.id))}
          className="col-6 col-md-4 col-lg-3 mb-3"
        />
      ))}
    </CardList>
  );
}

export function SceneCards(props: SceneCardsProps): R.ReactElement | null {
  const cards = useCardPages(props.scenes);
  const query = api.GQL.useFindScenesQuery<EntityResponse<StatsScene>>({
    variables: {
      scene_ids: cards.pageIds,
      filter: { ...props.filter.makeFindFilter(), ...cards.paging },
      scene_filter: props.filter.makeFilter(),
    },
    skip: cards.skip,
  });
  return (
    <CardList
      entity="scene"
      cards={cards}
      query={query}
      title={props.title || "Scenes"}
      empty="No scenes match these filters."
      clear={props.selection && props.clearSelection}
      clearLabel={props.clearLabel || "Show all scenes"}
    >
      {orderedCards(query.data?.findScenes?.scenes || [], cards.pageIds).map(scene => (
        <div key={scene.id} className="col-12 col-sm-6 col-lg-4 col-xl-3 mb-3">
          <api.components.SceneCard scene={scene} />
        </div>
      ))}
    </CardList>
  );
}
