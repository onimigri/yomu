import { useQuery } from "@tanstack/react-query";
import { ExternalLink as ExternalIcon, Heart, Star, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { ExternalLinks, openExternal } from "../components/ExternalLinks";
import { CardSkeleton, CoverImage, MangaCard } from "../components/MangaCard";
import { Button, Chip, ErrorState, Shelf, Skeleton } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { compact, COUNTRY_LABEL, FORMAT_LABEL, STATUS_LABEL } from "../lib/format";
import { anilistImage, coverUrl } from "../lib/images";
import type { AniMedia, SourceView } from "../lib/types";

export default function AniListDetails() {
  const id = Number(useParams().id);
  const { data: m, isLoading, error, refetch } = useQuery({ queryKey: ["anilist", "media", id], queryFn: () => api.anilistMedia(id), staleTime: 3600_000 });
  const [expanded, setExpanded] = useState(false);

  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  return (
    <div className="pb-12">
      <div className="relative h-56 overflow-hidden">
        {m?.banner ? (
          <img src={anilistImage(m.banner) ?? undefined} alt="" className="size-full object-cover opacity-60" />
        ) : (
          <div className="size-full" style={{ background: m?.color ? `linear-gradient(135deg, ${m.color}55, transparent)` : undefined }} />
        )}
        <div className="absolute inset-0 bg-gradient-to-b from-transparent via-panel/40 to-panel" />
      </div>
      <div className="relative -mt-32 flex gap-7 px-8">
        <div className="w-[200px] shrink-0">
          <div className="aspect-[2/3] overflow-hidden rounded-lg shadow-float ring-1 ring-line">
            {m ? <CoverImage src={anilistImage(m.cover)} alt={m.title} className="size-full" eager /> : <Skeleton className="size-full" />}
          </div>
        </div>
        <div className="min-w-0 flex-1 pt-20">
          {isLoading || !m ? (
            <>
              <Skeleton className="h-9 w-2/3" />
              <Skeleton className="mt-3 h-4 w-1/3" />
            </>
          ) : (
            <>
              <h1 className="selectable text-[30px] leading-tight font-extrabold tracking-[-0.02em]">{m.title}</h1>
              {m.native && m.native !== m.title && <p className="selectable mt-1 text-[15px] text-muted">{m.native}</p>}
              <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px]">
                {m.country && <Chip>{COUNTRY_LABEL[m.country] ?? m.country}</Chip>}
                {m.format && <Chip>{FORMAT_LABEL[m.format] ?? m.format}</Chip>}
                {m.status && <Chip>{STATUS_LABEL[m.status] ?? m.status}</Chip>}
                {m.year && <Chip>{m.year}</Chip>}
                {m.chapters && <Chip>{m.chapters} chapters</Chip>}
              </div>
              <div className="mt-4 flex flex-wrap gap-6 text-[13px] text-muted">
                {m.score != null && (
                  <span className="flex items-center gap-1.5">
                    <Star className="size-4 text-accent" />
                    <b className="text-[17px] text-ink">{m.score}%</b> average rating
                  </span>
                )}
                {m.popularity != null && (
                  <span className="flex items-center gap-1.5">
                    <Users className="size-4" /> {compact(m.popularity)} readers
                  </span>
                )}
                {m.favourites != null && (
                  <span className="flex items-center gap-1.5">
                    <Heart className="size-4" /> {compact(m.favourites)} favourites
                  </span>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {m && (
        <div className="mt-8 grid gap-10 px-8 xl:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0">
            {m.description && (
              <div>
                <p className={`selectable max-w-[72ch] text-[14px] leading-relaxed whitespace-pre-line text-ink/90 ${expanded ? "" : "line-clamp-5"}`}>{m.description}</p>
                {m.description.length > 360 && (
                  <button onClick={() => setExpanded(!expanded)} className="mt-1 text-[13px] font-semibold text-accent hover:underline">
                    {expanded ? "Show less" : "Show more"}
                  </button>
                )}
              </div>
            )}
            <div className="mt-5 flex flex-wrap gap-1.5">
              {[...m.genres, ...m.tags].map((g) => (
                <Chip key={g}>{g}</Chip>
              ))}
            </div>
            <FindOnSources media={m} />
          </div>
          <aside className="space-y-6">
            {(m.authors.length > 0 || m.artists.length > 0) && (
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
                {m.authors.length > 0 && (
                  <>
                    <dt className="text-muted">Story</dt>
                    <dd className="selectable">{m.authors.join(", ")}</dd>
                  </>
                )}
                {m.artists.length > 0 && (
                  <>
                    <dt className="text-muted">Art</dt>
                    <dd className="selectable">{m.artists.join(", ")}</dd>
                  </>
                )}
              </dl>
            )}
            <ExternalLinks links={m.externalLinks} />
            <Button size="sm" variant="ghost" icon={<ExternalIcon className="size-4" />} onClick={() => openExternal(m.siteUrl)}>
              View on AniList
            </Button>
          </aside>
        </div>
      )}

      {m && m.recommendations.length > 0 && (
        <Shelf title="Readers also liked">
          {m.recommendations.map((r) => (
            <div key={r.id} className="w-[140px] shrink-0">
              <MangaCard to={`/anilist/${r.id}`} title={r.title} cover={anilistImage(r.cover)} subtitle={r.score ? `${r.score}%` : undefined} />
            </div>
          ))}
        </Shelf>
      )}
    </div>
  );
}

/** Search the user's sources for this title, trying each known name. */
function FindOnSources({ media }: { media: AniMedia }) {
  const { data: sources = [] } = useQuery({ queryKey: ["sources"], queryFn: api.listSources });
  const searchable = sources.filter((s) => s.enabled && s.kind !== "metadata" && s.supportsSearch);
  const titles = useMemo(
    () => [...new Set([media.english, media.romaji, ...media.synonyms.slice(0, 2)].filter((t): t is string => !!t))],
    [media],
  );
  const [title, setTitle] = useState(titles[0] ?? media.title);
  if (!searchable.length) return null;
  return (
    <section className="mt-10">
      <h2 className="text-[19px] font-bold tracking-[-0.01em]">Find it on your sources</h2>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {titles.map((t) => (
          <Chip key={t} active={t === title} onClick={() => setTitle(t)}>
            {t}
          </Chip>
        ))}
      </div>
      {searchable.map((s) => (
        <SourceMatches key={`${s.id}-${title}`} source={s} title={title} />
      ))}
    </section>
  );
}

function SourceMatches({ source, title }: { source: SourceView; title: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["search", source.id, title],
    queryFn: () => api.browse(source.id, "search", 1, title),
    staleTime: 5 * 60_000,
  });
  return (
    <div className="mt-5">
      <h3 className="mb-2.5 text-[13px] font-semibold text-muted">{source.name}</h3>
      <div className="shelf flex gap-4 overflow-x-auto pb-1">
        {isLoading &&
          Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="w-[120px] shrink-0">
              <CardSkeleton />
            </div>
          ))}
        {error && <p className="text-[13px] text-red-400">{errorMessage(error)}</p>}
        {data?.items.length === 0 && <p className="text-[13px] text-faint">No matches.</p>}
        {data?.items.slice(0, 12).map((m) => (
          <div key={m.id} className="w-[120px] shrink-0">
            <MangaCard to={`/manga/${m.id}`} title={m.title} cover={coverUrl(m.sourceId, m.coverUrl, 300)} inLibrary={m.inLibrary} />
          </div>
        ))}
      </div>
    </div>
  );
}
