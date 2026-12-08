import type {
  ContentCategoryFilterMode,
  ContentEnvironmentFilter,
  ContentFacetsResponse,
  ContentProjectDetail,
  ContentProviderId,
  ContentSearchHit,
  ContentSortOption,
  ContentType,
  ContentVersionItem,
} from '../../../shared/types.ts';

export class ContentProviderError extends Error {
  public readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'ContentProviderError';
    this.status = status;
  }
}

export interface ContentSearchParams {
  query?: string;
  type?: ContentType;
  loader?: string;
  loaders?: string[];
  gameVersion?: string;
  gameVersions?: string[];
  category?: string;
  categories?: string[];
  categoryMode?: ContentCategoryFilterMode;
  excludeCategories?: string[];
  environment?: ContentEnvironmentFilter;
  openSourceOnly?: boolean;
  license?: string;
  author?: string;
  minDownloads?: number;
  updatedWithinDays?: number;
  sort?: ContentSortOption;
  hideClientOnly?: boolean;
  page?: number;
  limit?: number;
}

export interface ContentSearchResult {
  hits: ContentSearchHit[];
  totalHits: number;
  page: number;
  limit: number;
}

export interface ContentVersionQuery {
  loader?: string;
  gameVersion?: string;
  featuredOnly?: boolean;
}

export interface ContentProvider {
  readonly id: ContentProviderId;
  readonly name: string;

  isConfigured(): boolean;

  getFacets?(type: ContentType): Promise<ContentFacetsResponse>;

  search(params: ContentSearchParams): Promise<ContentSearchResult>;

  getProject(projectId: string): Promise<ContentProjectDetail>;

  getVersions(
    projectId: string,
    query?: ContentVersionQuery,
  ): Promise<ContentVersionItem[]>;

  checkLatestVersion(
    projectId: string,
    query?: ContentVersionQuery,
  ): Promise<ContentVersionItem | null>;

  downloadFile(
    url: string,
    expectedHashes?: { sha1?: string; sha512?: string; md5?: string },
  ): Promise<Buffer>;
}
