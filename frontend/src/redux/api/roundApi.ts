import { baseApi } from "../baseApi";
import type { InspectionRound, RoundCopy } from "../types/round";

type Result = { message: string; data: InspectionRound };
const result = (response: any): Result => ({ message: response.message, data: response.data });

/** Inspection rounds of a sector: each has its own teams and schedules. */
export const roundApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    /** Newest first, with their teams, schedules and progress (so any change there reloads them) */
    getRounds: builder.query<InspectionRound[], void>({
      query: () => "/inspection-rounds",
      transformResponse: (response: any): InspectionRound[] => response.data ?? [],
      providesTags: ["Round", "Schedule", "Team", "Inspection"],
    }),
    createRound: builder.mutation<Result, { name?: string; copy: RoundCopy; copy_from?: string }>({
      query: (body) => ({ url: "/inspection-rounds", method: "POST", body }),
      transformResponse: result,
      invalidatesTags: ["Round", "Dashboard", "Team", "Company"],
    }),
    /** name, or whether inspectors still see their finished inspections (previous rounds) */
    updateRound: builder.mutation<Result, { id: string; data: { name?: string; show_finished?: boolean } }>({
      query: ({ id, data }) => ({ url: `/inspection-rounds/${id}`, method: "PUT", body: data }),
      transformResponse: result,
      invalidatesTags: ["Round", "Dashboard", "Team", "Schedule", "Inspection", "Company"],
    }),
    closeRound: builder.mutation<Result, string>({
      query: (id) => ({ url: `/inspection-rounds/${id}/close`, method: "POST" }),
      transformResponse: result,
      invalidatesTags: ["Round", "Dashboard", "Team", "Schedule", "Inspection", "Company"],
    }),
    reopenRound: builder.mutation<Result, string>({
      query: (id) => ({ url: `/inspection-rounds/${id}/reopen`, method: "POST" }),
      transformResponse: result,
      invalidatesTags: ["Round", "Dashboard", "Team", "Schedule", "Inspection", "Company"],
    }),
    copyRoundTeams: builder.mutation<Result, { id: string; copy_from: string; licenses: boolean }>({
      query: ({ id, ...body }) => ({ url: `/inspection-rounds/${id}/copy-teams`, method: "POST", body }),
      transformResponse: result,
      invalidatesTags: ["Round", "Dashboard", "Team", "Company"],
    }),
    deleteRound: builder.mutation<{ message: string }, string>({
      query: (id) => ({ url: `/inspection-rounds/${id}`, method: "DELETE" }),
      invalidatesTags: ["Round", "Dashboard", "Team", "Schedule", "Company"],
    }),
  }),
});

export const {
  useGetRoundsQuery,
  useCreateRoundMutation,
  useUpdateRoundMutation,
  useCloseRoundMutation,
  useReopenRoundMutation,
  useCopyRoundTeamsMutation,
  useDeleteRoundMutation,
} = roundApi;
