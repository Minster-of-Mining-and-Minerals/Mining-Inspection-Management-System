"use client";

import { useState, useEffect } from "react";
import { DataTable } from "@/features/template/component/tableList/DataTable";
import { TableLayout } from "@/features/template/component/tableList/TableLayout";
import { ColumnDef } from "@tanstack/react-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Download, Plus, Eye, Edit, Users, KeyRound } from "lucide-react";

import type { FilterField, ActionButton } from "@/types/tableLayout";
import {
    useExportUsersMutation,
    useGetUsersQuery,
    useGetUserTypesQuery,
    useResetUserPasswordMutation,
} from "@/redux/api/userApi";
import { User } from "@/redux/types/user";
import { formatStatus } from "@/utils/statusFormatter";
import { CreateUserModal } from "@/components/common/modals/CreateUserModal";
import { EditUserModal } from "@/components/common/modals/EditUserModal";
import { TemporaryPasswordDialog } from "@/components/common/modals/TemporaryPasswordDialog";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "react-toastify";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useSectorFilter } from "@/components/common/SectorFilter";

/** "team_leader" → "Team leader" */
const roleLabel = (name: string) => {
    const text = name.replace(/_/g, " ");
    return text.charAt(0).toUpperCase() + text.slice(1);
};

const getColumns = (
    onEdit: (user: User) => void,
    onResetPassword: (user: User) => void
): ColumnDef<User>[] => [
    {
        accessorKey: "full_name",
        header: "Full Name",
        cell: ({ row }) => (
            <span className="font-medium text-primary">
                {row.getValue("full_name")}
            </span>
        ),
    },
    {
        accessorKey: "email",
        header: "Email",
        cell: ({ row }: any) => <div>{row.getValue("email")}</div>,
    },
    {
        accessorKey: "phone_number",
        header: "Phone Number",
        cell: ({ row }: any) => <div>{row.getValue("phone_number")}</div>,
    },
    // {
    //     id: "internalUserType",
    //     header: "User Type",
    //     cell: ({ row }) => {
    //         const type = row.original.internalUserType;
    //         return <span className="text-sm font-medium">{type?.name ?? "—"}</span>;
    //     },
    // },
    {
        id: "team",
        header: "Team",
        cell: ({ row }) => {
            // One team per inspection round; the round is named when there is more than one
            const teams = row.original.current_teams ?? [];
            if (!teams.length) return <span className="text-sm text-slate-400">—</span>;
            return (
                <span className="text-sm font-medium">
                    {teams.map((team) => (
                        <span key={team.team_id} className="block">
                            {team.name}
                            {teams.length > 1 && team.round && <span className="font-normal text-slate-500"> · {team.round.name}</span>}
                            {team.member_role === "leader" && <span className="ml-1 text-xs text-golden-deep">(leader)</span>}
                        </span>
                    ))}
                </span>
            );
        },
    },
    {
        id: "roles",
        header: "Role",
        cell: ({ row }) => (
            <span className="text-sm">{row.original.roles?.map((r) => roleLabel(r.name)).join(", ") || "—"}</span>
        ),
    },
    {
        id: "sector",
        header: "Sector",
        cell: ({ row }) => {
            const sector = row.original.sectorNode;
            return (
                <span className="text-sm font-medium">{sector?.name ?? "—"}</span>
            );
        },
    },
    {
        accessorKey: "is_active",
        header: "Status",
        cell: ({ row }) => {
            const isActive = row.getValue("is_active") as boolean;
            return (
                <Badge className="text-white" status={isActive ? "active" : "inactive"}>
                    {formatStatus(isActive ? "Active" : "Inactive")}
                </Badge>
            );
        },
    },
    {
        id: "actions",
        header: "Actions",
        cell: ({ row }) => (
            <div className="flex items-center gap-1">
                <Link href={`/users/list/${row.original.user_id}`}>
                    <Button variant="ghost" size="icon" title="View" aria-label="View user">
                        <Eye className="h-4 w-4" />
                    </Button>
                </Link>
                <Button variant="ghost" size="icon" title="Edit" aria-label="Edit user" onClick={() => onEdit(row.original)}>
                    <Edit className="h-4 w-4" />
                </Button>
                <Button
                    variant="ghost"
                    size="icon"
                    title="Reset Password"
                    aria-label="Reset password"
                    onClick={() => onResetPassword(row.original)}
                    className="text-amber-600 hover:text-amber-700 hover:bg-amber-50"
                >
                    <KeyRound className="h-4 w-4" />
                </Button>
            </div>
        ),
    },
];

export interface UserTableProps {
    sideActions?: ActionButton[];
}

export default function InternalUserTable({ sideActions }: UserTableProps) {
    const {
        data: userTypes = [],
        isLoading: isLoadingType,
        isError: typeError,
        refetch: refetchType,
    } = useGetUserTypesQuery();
    const userTypeId = userTypes?.find(
        (type: any) => type.name === "internal"
    )?.user_type_id;
    const searchParams = useSearchParams();
    const router = useRouter();
    const pathname = usePathname();
    const searchQuery = searchParams.get("search") || "";
    // Status (all / active / inactive): in the page address, so it survives a refresh or a shared link
    const statusParam = searchParams.get("status");
    const statusFilter = statusParam === "active" || statusParam === "inactive" ? statusParam : "all";
    // Role: a role id, also in the page address
    const roleFilter = searchParams.get("role") || "all";
    const setParam = (key: "status" | "role", next: string) => {
        const params = new URLSearchParams(searchParams.toString());
        if (next === "all") params.delete(key);
        else params.set(key, next);
        params.set("page", "1");
        router.push(`${pathname}?${params.toString()}`);
    };

    // Pagination states
    const [pageIndex, setPageIndex] = useState(0);
    const [pageSize, setPageSize] = useState(10);

    const {
        data: response,
        isLoading,
        isFetching,
        isError,
        refetch,
    } = useGetUsersQuery({
        user_type_id: userTypeId,
        page: pageIndex + 1,
        limit: pageSize,
        search: searchQuery,
        ...(statusFilter !== "all" && { is_active: statusFilter === "active" }),
        ...(roleFilter !== "all" && { role_id: roleFilter }),
    });

    const users = response?.data ?? [];
    const totalPages = response?.meta?.totalPages ?? 0;
    const [exportUsers, { isLoading: exportLoading }] = useExportUsersMutation();

    // Back to the first page when the search, the status or the role changes
    useEffect(() => {
        setPageIndex(0);
    }, [searchQuery, statusFilter, roleFilter]);

    // The sector was changed and nobody there has the chosen role: back to all roles
    const roleCounts = response?.meta?.role_counts;
    const roleGone = roleFilter !== "all" && !isFetching && !!roleCounts && !roleCounts.roles.some((r) => r.role_id === roleFilter);
    useEffect(() => {
        if (!roleGone) return;
        const params = new URLSearchParams(searchParams.toString());
        params.delete("role");
        router.replace(`${pathname}?${params.toString()}`);
    }, [roleGone, searchParams, pathname, router]);

    const [isModalOpen, setModalOpen] = useState(false);
    const [editUserId, setEditUserId] = useState<string | null>(null);
    const [resetUser, setResetUser] = useState<User | null>(null);
    const [tempPassword, setTempPassword] = useState<{ password: string; email?: string } | null>(null);
    const [resetPasswordMutation, { isLoading: isResetting }] = useResetUserPasswordMutation();

    const handleConfirmReset = async () => {
        if (!resetUser) return;
        try {
            const res = await resetPasswordMutation(resetUser.user_id).unwrap();
            toast.success(res.message || "Password reset to 'password' successfully.");
            setTempPassword({
                password: res.temporary_password || "password",
                email: resetUser.email,
            });
            setResetUser(null);
        } catch (err: any) {
            toast.error(err?.data?.message || err?.message || "Failed to reset password");
        }
    };

    const handlePagination = (index: number, size: number) => {
        setPageIndex(index);
        setPageSize(size);
    };

    // Filters, always visible: sector (central admin), role and status, counted on the server
    const sector = useSectorFilter();
    const sectorField = sector.field;
    const counts = response?.meta?.status_counts;

    const roleOptions = [
        { label: "All roles", value: "all", count: roleCounts?.all },
        ...(roleCounts?.roles ?? []).map((r) => ({
            // With all sectors on screen, say whose role it is
            label: r.sector_name && sector.isCentral && !sector.filtering ? `${roleLabel(r.name)} (${r.sector_name})` : roleLabel(r.name),
            value: r.role_id,
            count: r.count,
        })),
    ];
    const roleName = roleFilter !== "all" ? roleOptions.find((o) => o.value === roleFilter)?.label : null;

    const filters: FilterField[] = [
        ...(sectorField ? [{ ...sectorField, labelInside: true }] : []),
        {
            key: "role",
            label: "Role",
            type: "select",
            inline: true,
            labelInside: true,
            value: roleFilter,
            defaultValue: "all",
            onChange: (next) => setParam("role", next),
            options: roleOptions,
        },
        {
            key: "status",
            label: "Status",
            type: "select",
            inline: true,
            labelInside: true,
            value: statusFilter,
            defaultValue: "all",
            onChange: (next) => setParam("status", next),
            options: [
                { label: "All statuses", value: "all", count: counts?.all },
                { label: "Active", value: "active", count: counts?.active },
                { label: "Inactive", value: "inactive", count: counts?.inactive },
            ],
        },
    ];

    // "Showing 4 active users with the role Inspector in GIE"
    const total = response?.meta?.totalItems;
    const sectorName = sector.filtering ? sector.options.find((o) => o.value === sector.value)?.label : null;
    const summary =
        total === undefined ? null : (
            <>
                Showing <b>{total}</b>
                {statusFilter !== "all" && ` ${statusFilter}`} user{total === 1 ? "" : "s"}
                {roleName && (
                    <>
                        {" "}with the role <b>{roleName}</b>
                    </>
                )}
                {sectorName && (
                    <>
                        {" "}in <b>{sectorName}</b>
                    </>
                )}
                {searchQuery && <> matching “{searchQuery}”</>}
            </>
        );

    // Actions
    const actions: ActionButton[] = [
        {
            label: "Export",
            icon: <Download className="h-4 w-4" />,
            variant: "outline",
            loading: exportLoading,
            // permissions: ["USER:EXPORT"],
            onClick: async () => {
                try {
                    const blob = await exportUsers().unwrap();
                    // Create download link
                    const url = window.URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = "users.csv";
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    window.URL.revokeObjectURL(url);
                } catch (err) {
                    console.error("Export failed", err);
                }
            },
        },

        {
            label: "Create User",
            icon: <Plus className="h-4 w-4" />,
            variant: "default",
            onClick: () => setModalOpen(true),
            permissions: ["USERS:CREATE"],
        },
    ];

    // Role and status are filtered on the server (all pages, not just this one)
    const filteredData = users;

    return (
        <>
            <TableLayout
                actions={actions}
                sideActions={sideActions}
                filters={filters}
                filterColumnsPerRow={1}
                summary={summary}
                showClearFilters={false}
                filtersOnOwnRow
            >
                <DataTable
                    columns={getColumns(
                        (user) => setEditUserId(user.user_id),
                        (user) => setResetUser(user)
                    )}
                    data={filteredData}
                    totalPageCount={totalPages}
                    handlePagination={handlePagination}
                    tablePageSize={pageSize}
                    currentIndex={pageIndex}
                />
            </TableLayout>
            <CreateUserModal
                user_type="internal"
                isOpen={isModalOpen}
                onClose={() => setModalOpen(false)}
            />
            <EditUserModal
                userId={editUserId}
                userType="internal"
                onClose={() => setEditUserId(null)}
            />

            {/* Reset Password Confirmation Dialog */}
            <Dialog open={!!resetUser} onOpenChange={(open) => !open && setResetUser(null)}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                            <KeyRound className="h-5 w-5 text-amber-600" />
                            Reset User Password
                        </DialogTitle>
                        <DialogDescription className="space-y-2 pt-2 text-left">
                            <span>
                                Are you sure you want to reset the password for{" "}
                                <strong className="text-primary">{resetUser?.full_name}</strong> ({resetUser?.email})?
                            </span>
                            <span className="block text-xs text-slate-500">
                                The password will be reset to <strong className="font-mono text-primary">password</strong> and the user will be required to change it upon their next login.
                            </span>
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="gap-2 sm:gap-0 pt-4">
                        <Button variant="outline" onClick={() => setResetUser(null)} disabled={isResetting}>
                            Cancel
                        </Button>
                        <Button
                            onClick={handleConfirmReset}
                            disabled={isResetting}
                            className="bg-amber-600 hover:bg-amber-700 text-white"
                        >
                            {isResetting ? "Resetting..." : "Reset Password"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <TemporaryPasswordDialog
                password={tempPassword?.password ?? null}
                email={tempPassword?.email}
                onClose={() => setTempPassword(null)}
            />
        </>
    );
}