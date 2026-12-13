import type { ProfileBets as BetsData } from "./bets";
import type { ProfileCommentSort, ProfileComments as CommentsData } from "./discussion";
import type { ProfilePredictions as PredictionsData } from "./predictions";
import { fetchPage, type ListSource } from "./useInfiniteList";

/** A fan's bets: public, so they are kept across a reload too. */
export const betsList = (handle: string): ListSource<BetsData> => ({
  key: `/api/profiles/${encodeURIComponent(handle)}/bets`, saved: true,
  load: offset => fetchPage<BetsData>(`/api/profiles/${encodeURIComponent(handle)}/bets?offset=${offset}`, {}, "Bets could not be loaded."),
});

/** A fan's comments. The owner's own list is read with their token (it may
 *  be private), so only the public one is kept across a reload. */
export const commentsList = (handle: string, sort: ProfileCommentSort, getToken: (() => Promise<string | null>) | null): ListSource<CommentsData> => ({
  key: `/api/profiles/${encodeURIComponent(handle)}/comments?sort=${sort}${getToken ? "&as=owner" : ""}`,
  saved: !getToken,
  load: async offset => {
    // The owner's token is what lets them read a list they keep private.
    const token = getToken ? await getToken().catch(() => null) : null;
    return fetchPage<CommentsData>(`/api/profiles/${encodeURIComponent(handle)}/comments?sort=${sort}&offset=${offset}`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {} }, "Comments could not be loaded.");
  },
});

/** A fan's predictions: public, so they are kept across a reload too. */
export const predictionsList = (handle: string): ListSource<PredictionsData> => ({
  key: `/api/profiles/${encodeURIComponent(handle)}/predictions`, saved: true,
  load: offset => fetchPage<PredictionsData>(`/api/profiles/${encodeURIComponent(handle)}/predictions?offset=${offset}`, {}, "Predictions could not be loaded."),
});
