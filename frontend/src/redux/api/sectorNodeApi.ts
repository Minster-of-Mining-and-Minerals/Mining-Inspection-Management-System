import { getSession } from "next-auth/react";
import { resolveApiBaseUrl } from "@/utils/apiUrl";
import { baseApi } from "../baseApi";
import { PaginationParams } from "../types/common";
import {
  CreateSectorNodePayload,
  SectorBrand,
  SectorNode,
  ToggleSectorNodeStatusPayload,
  UpdateSectorNodePayload,
} from "../types/sectorNode";
import { User } from "../types/user";

export const sectorNodeApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    /** ---------------------------
     * GET ALL SECTOR NODES
     * --------------------------- */
    getSectorNodes: builder.query<
      { data: SectorNode[]; meta: any },
      PaginationParams & { is_active?: boolean; search?: string; hierarchy?: boolean } | void
    >({
      query: (params) =>
        params ? { url: "/sector-nodes", params } : { url: "/sector-nodes" },
      transformResponse: (response: any) => ({
        data: response.data ?? [],
        meta: response.meta,
      }),
      providesTags: ["SectorNode"],
    }),

    /** ---------------------------
     * GET ALL SECTOR NODES WITH FLAT CHILDRENS
     * --------------------------- */
    getSectorNodesWithFlatChildren: builder.query<
      SectorNode[],
      { is_active?: boolean; search?: string; hierarchy?: boolean } | void
    >({
      query: (params) =>
        params
          ? { url: "/sector-nodes/flat", params }
          : { url: "/sector-nodes/flat" },
      transformResponse: (response: any): SectorNode[] => response.data ?? [],
      providesTags: ["SectorNode"],
    }),

    /** ---------------------------
     * GET SECTOR NODE BY ID
     * --------------------------- */
    getSectorNodeById: builder.query<SectorNode, string>({
      query: (id) => `/sector-nodes/${id}`,
      transformResponse: (response: any): SectorNode => response.data,
      providesTags: (_r, _e, id) => [{ type: "SectorNode", id }],
    }),

    /** ---------------------------
     * CREATE SECTOR NODE
     * --------------------------- */
    createSectorNode: builder.mutation<SectorNode, CreateSectorNodePayload>({
      query: (body) => ({
        url: "/sector-nodes",
        method: "POST",
        body,
      }),
      transformResponse: (response: any): SectorNode => response.data,
      invalidatesTags: ["SectorNode"],
    }),

    /** ---------------------------
     * UPDATE SECTOR NODE
     * --------------------------- */
    updateSectorNode: builder.mutation<
      SectorNode,
      { id: string; data: UpdateSectorNodePayload }
    >({
      query: ({ id, data }) => ({
        url: `/sector-nodes/${id}`,
        method: "PUT",
        body: data,
      }),
      transformResponse: (response: any): SectorNode => response.data,
      invalidatesTags: (_r, _e, { id }) => [
        { type: "SectorNode", id },
        "SectorNode",
      ],
    }),

    /** ---------------------------
     * DELETE SECTOR NODE (SOFT DELETE)
     * --------------------------- */
    deleteSectorNode: builder.mutation<{ message: string }, string>({
      query: (id) => ({
        url: `/sector-nodes/${id}`,
        method: "DELETE",
      }),
      transformResponse: (response: any) => response,
      invalidatesTags: ["SectorNode"],
    }),

    /** ---------------------------
     * TOGGLE SECTOR NODE ACTIVE STATUS
     * --------------------------- */
    toggleSectorNodeStatus: builder.mutation<
      SectorNode,
      { id: string; data: ToggleSectorNodeStatusPayload }
    >({
      query: ({ id, data }) => ({
        url: `/sector-nodes/${id}/toggle-status`,
        method: "PATCH",
        body: data,
      }),
      transformResponse: (response: any): SectorNode => response.data,
      invalidatesTags: (_r, _e, { id }) => [
        { type: "SectorNode", id },
        "SectorNode",
      ],
    }),

    /** ---------------------------
     * GET SECTOR NODE USERS
     * --------------------------- */
    getSectorNodeUsers: builder.query<User[], string>({
      query: (id) => `/sector-nodes/users/${id}`,
      transformResponse: (response: any): User[] => response.data,
      providesTags: (_r, _e, id) => [{ type: "SectorNode", id }, "SectorNode"],
    }),

    /** ---------------------------
     * GET SECTOR NODE CHILDREN USERS
     * --------------------------- */
    getSectorNodeChildrenUsers: builder.query<User[], string>({
      query: (id) => `/sector-nodes/children-users/${id}`,
      transformResponse: (response: any): User[] => response.data,
      providesTags: (_r, _e, id) => [{ type: "SectorNode", id }, "SectorNode"],
    }),

    /** ---------------------------
     * MY SECTOR (menu header: names + logo)
     * --------------------------- */
    getMyBrand: builder.query<SectorBrand | null, void>({
      query: () => "/sector-nodes/my-brand",
      transformResponse: (response: { data?: SectorBrand | null }) => response.data ?? null,
      providesTags: [{ type: "SectorNode", id: "brand" }],
    }),

    /** ---------------------------
     * SECTOR LOGO: upload (the image is the request body) / remove
     * --------------------------- */
    uploadSectorLogo: builder.mutation<SectorBrand, { id: string; file: File }>({
      // Plain fetch: the shared base query always sends JSON
      queryFn: async ({ id, file }) => {
        const session = await getSession();
        try {
          const res = await fetch(`${resolveApiBaseUrl()}/sector-nodes/${id}/logo`, {
            method: "PUT",
            headers: {
              "Content-Type": file.type || "application/octet-stream",
              ...(session?.accessToken && { Authorization: `Bearer ${session.accessToken}` }),
            },
            body: file,
          });
          const body = await res.json().catch(() => null);
          if (!res.ok) {
            const message = body?.message || (res.status === 413 ? "The logo can be at most 1 MB." : "Could not save the logo.");
            return { error: { status: res.status, data: { message } } };
          }
          return { data: body.data as SectorBrand };
        } catch {
          return { error: { status: "FETCH_ERROR", data: { message: "Upload failed. Check your internet connection." } } };
        }
      },
      invalidatesTags: ["SectorNode"],
    }),

    removeSectorLogo: builder.mutation<SectorBrand, string>({
      query: (id) => ({ url: `/sector-nodes/${id}/logo`, method: "DELETE" }),
      transformResponse: (response: { data: SectorBrand }) => response.data,
      invalidatesTags: ["SectorNode"],
    }),
  }),
});

export const {
  useGetMyBrandQuery,
  useUploadSectorLogoMutation,
  useRemoveSectorLogoMutation,
  useGetSectorNodesQuery,
  useGetSectorNodesWithFlatChildrenQuery,
  useGetSectorNodeByIdQuery,
  useCreateSectorNodeMutation,
  useUpdateSectorNodeMutation,
  useDeleteSectorNodeMutation,
  useToggleSectorNodeStatusMutation,
  useGetSectorNodeChildrenUsersQuery,
  useGetSectorNodeUsersQuery,
} = sectorNodeApi;
