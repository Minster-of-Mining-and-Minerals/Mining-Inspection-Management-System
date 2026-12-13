export interface PaginationMeta {
  totalItems: number;
  totalPages: number;
  currentPage: number;
  itemsPerPage: number;
  /** Lists with a Status filter: how many match the other filters */
  status_counts?: { all: number; active: number; inactive: number };
  /** Users list: every role held in the list, and how many match the other filters */
  role_counts?: { all: number; roles: { role_id: string; name: string; sector_name: string | null; count: number }[] };
}

export interface PaginatedResponse<T> {
  data: T[];
  meta: PaginationMeta;
  success: boolean;
  message: string;
}

export interface PaginationParams {
  page?: number;
  limit?: number;
  search?: string;
  [key: string]: any;
}
