import { baseApi } from "../baseApi";
import type { MyLicense, MyStats, MyTeam } from "../types/myWork";
import type { MyRound } from "../types/round";

/** Without a round: the one they mostly need (the current round) */
type OfRound = { round_id?: string } | void;

/** The signed-in user's own team, its companies and progress. */
export const myWorkApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    /** The rounds they have a team in; the first is the default */
    getMyRounds: builder.query<MyRound[], void>({
      query: () => "/teams/mine/rounds",
      transformResponse: (response: { data?: MyRound[] }): MyRound[] => response.data ?? [],
      providesTags: ["Team", "Round", "Inspection"],
    }),
    getMyTeam: builder.query<MyTeam | null, OfRound>({
      query: (params) => ({ url: "/teams/mine", params: params || undefined }),
      transformResponse: (response: any): MyTeam | null => response.data ?? null,
      providesTags: ["Team"],
    }),
    getMyLicenses: builder.query<MyLicense[], OfRound>({
      query: (params) => ({ url: "/teams/mine/licenses", params: params || undefined }),
      transformResponse: (response: any): MyLicense[] => response.data ?? [],
      providesTags: ["Team", "Inspection"],
    }),
    getMyStats: builder.query<MyStats | null, OfRound>({
      query: (params) => ({ url: "/inspections/my/stats", params: params || undefined }),
      transformResponse: (response: any): MyStats | null => response.data ?? null,
      providesTags: ["Inspection"],
    }),
  }),
});

export const { useGetMyRoundsQuery, useGetMyTeamQuery, useGetMyLicensesQuery, useGetMyStatsQuery } = myWorkApi;
