export type ServerLifecycleState =
  | 'offline'
  | 'starting'
  | 'online'
  | 'stopping'
  | 'crashed'
  | 'backing-up';

export type JvmPreset = 'standard' | 'aikar' | 'modded';

export interface FormatSpan {
  text: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  obfuscated?: boolean;
}

export interface TelemetryServerMetrics {
  online: boolean;
  state: ServerLifecycleState;
  tps: number | null;
  tpsSupported: boolean;
  playersOnline: number;
  playersMax: number;
  uptime: string;
}

export interface TelemetrySample {
  ts: number;
  cpu: number;
  ramUsedGb: number;
  ramTotalGb: number;
  ramPercent: number;
  diskMount: string | null;
  diskFreeGb: number | null;
  diskTotalGb: number | null;
  servers: Record<string, TelemetryServerMetrics>;
}

export interface ServerSummary {
  name: string;
  state: ServerLifecycleState;
  loader: string | null;
  gameVersion: string | null;
  port: string;
  ipPort: string;
  publicAddress?: string | null;
  playersOnline: number;
  playersMax: number;
  tps: number | null;
  uptime: string;
  autoRestartCount: number;
  autoStart?: boolean;
}

export interface BannedPlayerEntry {
  name: string;
  uuid: string | null;
  reason: string | null;
  created: string | null;
  expires: string | null;
}

export interface PlayerEntry {
  name: string;
  uuid: string | null;
  online: boolean;
  isOp: boolean;
  opLevel: number | null;
  isWhitelisted: boolean;
  lastSeen: string | null;
  expiresOn: string | null;
}

export type InventoryContainer = 'inventory' | 'enderchest';

export interface PlayerVitals {
  health: number | null;
  maxHealth: number;
  foodLevel: number | null;
  xpLevel: number | null;
  dimension: string | null;
  pos: { x: number; y: number; z: number } | null;
}

export interface InventoryEnchantment {
  id: string;
  level: number;
}

export interface InventorySlotItem {
  slot: number;
  container?: InventoryContainer;
  id: string;
  count: number;
  enchanted?: boolean;
  damage?: number;
  enchantments?: InventoryEnchantment[];
  customName?: string;
  lore?: string[];
  unbreakable?: boolean;
  hasCustomData?: boolean;
}

export interface InventorySlotInspection {
  container: InventoryContainer;
  slot: number;
  id: string;
  count: number;
  enchanted: boolean;
  enchantments: InventoryEnchantment[];
  damage?: number;
  customName?: string;
  lore: string[];
  unbreakable: boolean;
  giveComponents: string | null;
  giveLegacyNbt: string | null;
  traitsSummary: string | null;
  giveCommand: string;
}

export interface InventorySnapshotSlot {
  container: InventoryContainer;
  slot: number;
  id: string;
  count: number;
  enchanted?: boolean;
  enchantments?: InventoryEnchantment[];
  damage?: number;
  customName?: string;
  unbreakable?: boolean;
  giveComponents?: string | null;
  giveLegacyNbt?: string | null;
  traitsSummary?: string | null;
}

export interface InventorySnapshot {
  id: string;
  serverName: string;
  playerName: string;
  label: string;
  includeEnderChest: boolean;
  itemCount: number;
  slots: InventorySnapshotSlot[];
  createdAt: string;
}

export interface InventoryHistoryEntry {
  id: string;
  time: string;
  playerName: string;
  itemId: string;
  amount: number;
  status: 'confiscated' | 'restored';
  restoredTime?: string;
  slot?: number;
  container?: InventoryContainer;
  enchanted?: boolean;
  enchantments?: InventoryEnchantment[];
  damage?: number;
  customName?: string;
  giveComponents?: string | null;
  giveLegacyNbt?: string | null;
  traitsSummary?: string | null;
}

export interface AuditLogEntry {
  id: number;
  time: string;
  user: string;
  role: string;
  ip: string;
  action: string;
  serverName: string | null;
  details: Record<string, unknown>;
}

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  message: string;
  time: string;
}

export interface JobProgress {
  id: string;
  kind:
    | 'create'
    | 'backup'
    | 'content_install'
    | 'modpack_install'
    | 'upgrade'
    | 'java_install';
  serverName: string;
  status: 'pending' | 'downloading' | 'installing' | 'configuring' | 'running' | 'done' | 'error';
  step: string;
  progress: number;
  message: string;
  error: string | null;
  result: Record<string, unknown> | null;
  createdAt: number;
  updatedAt: number;
}

export type ContentType =
  | 'mod'
  | 'plugin'
  | 'modpack'
  | 'datapack'
  | 'resourcepack';

export type ContentProviderId = 'modrinth' | 'curseforge';

export type ContentSortOption =
  | 'relevance'
  | 'downloads'
  | 'follows'
  | 'newest'
  | 'updated';

export type ContentEnvironmentFilter =
  | 'all'
  | 'server'
  | 'server_only'
  | 'client_only'
  | 'both_required';

export type ContentCategoryFilterMode = 'and' | 'or';

export interface ContentGameVersionTag {
  version: string;
  type: string;
  major: boolean;
}

export interface ContentFacetsResponse {
  categoriesByHeader: Record<string, string[]>;
  loaders: string[];
  gameVersions: ContentGameVersionTag[];
}

export interface ContentSearchHit {
  id: string;
  slug: string;
  provider: ContentProviderId;
  title: string;
  description: string;
  author: string;
  iconUrl: string | null;
  downloads: number;
  follows: number;
  categories: string[];
  projectType: ContentType;
  clientSide: string;
  serverSide: string;
  dateModified: string;
  loaders?: string[];
  displayCategories?: string[];
  gameVersions?: string[];
  latestVersion?: string | null;
  featuredGallery?: string | null;
  license?: string | null;
  dateCreated?: string | null;
  downloadRestricted?: boolean;
  manualDownloadUrl?: string | null;
}

export interface ContentProjectGalleryItem {
  url: string;
  featured: boolean;
  title: string | null;
  description: string | null;
  ordering: number;
}

export interface ContentProjectDetail {
  id: string;
  slug: string;
  provider: ContentProviderId;
  title: string;
  description: string;
  body: string;
  author: string | null;
  authors?: string[];
  iconUrl: string | null;
  websiteUrl?: string | null;
  downloads: number;
  followers: number;
  categories: string[];
  loaders: string[];
  gameVersions: string[];
  projectType: ContentType;
  clientSide: string;
  serverSide: string;
  sourceUrl: string | null;
  wikiUrl: string | null;
  issuesUrl: string | null;
  discordUrl: string | null;
  license: { id: string; name: string } | null;
  gallery: ContentProjectGalleryItem[];
  published: string;
  updated: string;
  manualDownloadUrl?: string | null;
}

export interface ContentDependencyInfo {
  projectId: string;
  versionId: string | null;
  dependencyType: 'required' | 'optional' | 'incompatible' | 'embedded';
  title: string;
  slug: string | null;
  iconUrl: string | null;
  projectType: ContentType | null;
  clientSide?: string | null;
  serverSide?: string | null;
}

export interface ContentVersionFile {
  url: string;
  filename: string;
  size: number;
  primary: boolean;
  hashes: {
    sha1?: string;
    sha512?: string;
    md5?: string;
  };
}

export interface ContentVersionItem {
  id: string;
  projectId: string;
  name: string;
  versionNumber: string;
  versionType: 'release' | 'beta' | 'alpha' | string;
  loaders: string[];
  gameVersions: string[];
  featured: boolean;
  downloads: number;
  datePublished: string;
  changelog: string;
  files: ContentVersionFile[];
  dependencies: ContentDependencyInfo[];
  downloadRestricted?: boolean;
  manualDownloadUrl?: string | null;
}

export interface InstalledContentRecord {
  id: number;
  serverName: string;
  folder: string;
  fileName: string;
  provider: ContentProviderId;
  projectId: string;
  versionId: string;
  versionNumber: string;
  title: string;
  contentType: ContentType;
  installedAt: string;
}

export interface InstalledContentItem {
  id: number | null;
  serverName: string;
  folder: 'mods' | 'plugins' | 'datapacks' | 'resourcepacks' | string;
  fileName: string;
  enabled: boolean;
  sizeBytes: number;
  mtime: string;
  provider: ContentProviderId | null;
  projectId: string | null;
  versionId: string | null;
  versionNumber: string | null;
  title: string | null;
  contentType: ContentType | null;
  installedAt: string | null;
  detectedModId?: string | null;
  detectedVersion?: string | null;
}

export interface ContentUpdateInfo {
  folder: string;
  fileName: string;
  provider: ContentProviderId;
  projectId: string;
  currentVersionId: string;
  currentVersionNumber: string | null;
  latestVersionId: string;
  latestVersionNumber: string;
  hasUpdate: boolean;
}

export type WsClientMessage =
  | { type: 'subscribe'; serverName: string }
  | { type: 'unsubscribe'; serverName: string }
  | { type: 'ping' };

export type WsServerMessage =
  | { type: 'telemetry:tick'; sample: TelemetrySample }
  | { type: 'servers:status'; servers: ServerSummary[] }
  | { type: 'console:replay'; serverName: string; lines: string[] }
  | { type: 'console:lines'; serverName: string; lines: string[]; time: string }
  | { type: 'job:progress'; job: JobProgress }
  | { type: 'notification:new'; notification: NotificationItem }
  | { type: 'chat:message'; serverName: string; entry: ChatMessageEntry }
  | { type: 'nodes:updated'; action: 'registered' | 'updated'; node: RemoteNodeSummary }
  | { type: 'discovery:peers'; peers: DiscoveredPeer[] }
  | { type: 'pair:request'; request: IncomingPairRequest }
  | {
      type: 'pair:resolved';
      requestId: string;
      status: 'approved' | 'rejected' | 'expired';
    }
  | { type: 'pair:outgoing'; session: OutgoingPairSession }
  | { type: 'subscribed'; serverName: string }
  | { type: 'pong'; ts: number };

export type ScheduledTaskAction = 'backup' | 'restart' | 'command';
export type ScheduledTaskScheduleType = 'interval' | 'daily' | 'cron';
export type ScheduledTaskStatus = 'success' | 'error' | 'skipped';

export interface ScheduledTaskPayload {
  keepBackups?: number;
  countdownSeconds?: number;
  warningMessage?: string;
  command?: string;
}

export interface ScheduledTask {
  id: string;
  serverName: string;
  name: string;
  action: ScheduledTaskAction;
  scheduleType: ScheduledTaskScheduleType;
  intervalMinutes: number | null;
  dailyTime: string | null;
  cronExpr: string | null;
  payload: ScheduledTaskPayload;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: ScheduledTaskStatus | null;
  lastMessage: string | null;
  nextRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type GameruleType = 'boolean' | 'number';

export interface GameruleEntry {
  name: string;
  labelTh: string;
  descriptionTh: string;
  type: GameruleType;
  value: boolean | number | null;
  supported: boolean;
  resolvedName?: string;
  min?: number;
  max?: number;
}

export interface WorldControlState {
  serverName: string;
  activeWorld: string;
  online: boolean;
  worldBorderSize: number | null;
  gamerules: GameruleEntry[];
}

export interface WorldFolderInfo {
  name: string;
  isActive: boolean;
  sizeBytes: number;
  hasNether: boolean;
  hasEnd: boolean;
  mtime: string;
}

export interface DimensionResetResult {
  dimension: 'nether' | 'end';
  backupFile: string;
  deletedPaths: string[];
  message: string;
}

export type PropertyCategory =
  | 'gameplay'
  | 'world_perf'
  | 'players_network'
  | 'resource_other'
  | 'custom';

export type PropertyControlType = 'boolean' | 'number' | 'enum' | 'string';

export interface ServerPropertyFieldMeta {
  key: string;
  labelTh: string;
  descriptionTh: string;
  category: PropertyCategory;
  type: PropertyControlType;
  value: string;
  defaultValue?: string;
  options?: string[];
  min?: number;
  max?: number;
  masked?: boolean;
  locked?: boolean;
  risky?: boolean;
  custom?: boolean;
}

export type CrashPatternCategory =
  | 'oom'
  | 'java_version'
  | 'client_mod'
  | 'missing_dep'
  | 'ticking_entity'
  | 'plugin_error'
  | 'world_lock';

export interface CrashSuspectMatch {
  name: string;
  folder?: 'mods' | 'plugins';
  fileName?: string;
  enabled?: boolean;
}

export interface CrashDiagnosis {
  id: string;
  sourceFile: string;
  sourceKind: 'crash_report' | 'latest_log';
  modifiedAt: string;
  sizeBytes: number;
  category: CrashPatternCategory;
  severity: 'critical' | 'high' | 'medium';
  titleTh: string;
  summaryTh: string;
  suggestionTh: string;
  evidenceLine?: string;
  coordinates?: { x: number; y: number; z: number } | null;
  suspects: CrashSuspectMatch[];
}

export interface CrashReportSummary {
  fileName: string;
  modifiedAt: string;
  sizeBytes: number;
}

export type PerformanceSeverity = 'high' | 'medium' | 'low';

export interface PerformanceRecommendation {
  id: string;
  severity: PerformanceSeverity;
  file: string;
  key: string;
  currentValue: string;
  recommendedValue: string;
  reasonTh: string;
  autoFixable: boolean;
}

export interface PerformanceReport {
  serverName: string;
  healthScore: number;
  cpuCores: number;
  hostTotalRamGb: number;
  allocatedRamGb: number;
  jvmPreset: JvmPreset;
  latestTps: number | null;
  online: boolean;
  recommendations: PerformanceRecommendation[];
}

export type EntityCleanupTarget =
  | 'items'
  | 'xp_orbs'
  | 'arrows'
  | 'unnamed_hostiles';

export interface EntityCountsReport {
  online: boolean;
  items: number | null;
  xp_orbs: number | null;
  arrows: number | null;
  unnamed_hostiles: number | null;
  totalEntities: number | null;
  scannedAt: string;
}

export type DashboardRole = 'owner' | 'admin' | 'moderator' | 'viewer';
export type StaffRole = 'admin' | 'moderator' | 'viewer';

export interface AuthUser {
  username: string;
  role: DashboardRole;
}

export interface DashboardPermissions {
  canControlLifecycle: boolean;
  canForceKill: boolean;
  canSendCommand: boolean;
  canSendChat: boolean;
  canModeratePlayers: boolean;
  canManageServers: boolean;
  canManageFiles: boolean;
  canManageMods: boolean;
  canDeleteBackups: boolean;
  canManageUsers: boolean;
}

export interface DashboardUser {
  id: number;
  username: string;
  role: StaffRole;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

export interface PlayerStatTopItem {
  id: string;
  count: number;
}

export type PlayerStatsSortBy =
  | 'playTime'
  | 'kills'
  | 'deaths'
  | 'blocksMined'
  | 'distance';

export interface PlayerStatsEntry {
  uuid: string;
  name: string;
  online: boolean;
  playTimeTicks: number;
  playTimeMinutes: number;
  deaths: number;
  mobKills: number;
  playerKills: number;
  blocksMined: number;
  itemsCrafted: number;
  distanceKm: number;
  lastSeenMs: number | null;
  topMined: PlayerStatTopItem[];
  topKilled: PlayerStatTopItem[];
}

export interface PlayerStatsResponse {
  serverName: string;
  worldName: string;
  generatedAt: string;
  players: PlayerStatsEntry[];
}

export type ChatMessageKind =
  | 'player'
  | 'server'
  | 'system'
  | 'join'
  | 'leave'
  | 'death'
  | 'advancement';

export interface ChatMessageEntry {
  id: string;
  time: string;
  kind: ChatMessageKind;
  sender?: string;
  message: string;
  raw?: string;
}

export interface ClientModlistItem {
  fileName: string;
  title: string;
  versionNumber: string | null;
  source: 'modrinth' | 'custom';
  projectId: string | null;
  projectUrl: string | null;
  downloadUrl: string | null;
  fileSize: number;
  hashes?: { sha1?: string; sha512?: string };
  clientSide: string;
}

export interface ClientModlistResponse {
  serverName: string;
  loader: string;
  gameVersion: string;
  items: ClientModlistItem[];
  skippedServerOnly: Array<{
    fileName: string;
    title: string;
    clientSide: string;
  }>;
  totalOverridesBytes: number;
  maxOverridesBytes: number;
}

export type UpgradeModCompatibilityStatus =
  | 'compatible'
  | 'incompatible'
  | 'unmanaged';

export interface UpgradeModCompatibilityItem {
  fileName: string;
  folder: string;
  title: string;
  provider: ContentProviderId | null;
  projectId: string | null;
  currentVersionNumber: string | null;
  targetVersionId: string | null;
  targetVersionNumber: string | null;
  status: UpgradeModCompatibilityStatus;
  enabled: boolean;
  reason?: string;
}

export interface UpgradeRollbackInfo {
  available: boolean;
  fromVersion: string | null;
  toVersion: string | null;
  loader: string | null;
  createdAt: string | null;
  disabledMods?: string[];
}

export interface UpgradeCompatibilityPlan {
  serverName: string;
  loader: string;
  currentVersion: string;
  targetVersion: string | null;
  availableVersions: string[];
  isRunning: boolean;
  compatible: UpgradeModCompatibilityItem[];
  incompatible: UpgradeModCompatibilityItem[];
  unmanaged: UpgradeModCompatibilityItem[];
  rollback: UpgradeRollbackInfo;
}

export interface NetworkShareConfig {
  serverName: string;
  publicAddress: string;
  welcomeNote: string;
  publicJoinEnabled: boolean;
  publicJoinToken: string;
  publicJoinAllowModpack: boolean;
  updatedAt: string | null;
}

export interface PublicJoinModItem {
  title: string;
  versionNumber: string | null;
  provider: string;
}

export interface PublicJoinInfo {
  serverName: string;
  state: ServerLifecycleState;
  loader: string;
  gameVersion: string;
  playersOnline: number;
  playersMax: number;
  motd: string;
  motdFormatted?: string;
  connectAddress: string;
  radminAddress: string | null;
  lanAddress: string;
  welcomeNote: string;
  hasIcon: boolean;
  modpackAvailable: boolean;
  clientModCount: number;
  mods: PublicJoinModItem[];
}

export interface JavaRuntimeInfo {
  id: string;
  path: string;
  major: number;
  versionText: string;
  source: 'managed' | 'system' | 'detected';
  label: string;
}

export interface ServerJavaStatus {
  serverName: string;
  gameVersion: string;
  loader: string;
  requiredMinMajor: number;
  recommendedMajor: number;
  maxMajor?: number;
  configuredJavaPath: string;
  resolvedRuntime: JavaRuntimeInfo | null;
  compatible: boolean;
  warning: string | null;
  runtimes: JavaRuntimeInfo[];
  installableMajors: number[];
  ltsMajors?: number[];
  latestMajor?: number;
  latestLtsMajor?: number;
  catalogSource?: 'adoptium' | 'fallback';
}

export interface ServerNetworkStatus {
  serverName: string;
  serverPort: number;
  portListening: boolean;
  radminIp: string | null;
  radminAddress: string | null;
  lanIp: string;
  lanAddress: string;
  localAddress: string;
  publicHostEnv: string;
  loader: string;
  gameVersion: string;
  shareConfig: NetworkShareConfig;
}

export interface RemoteNodeSummary {
  id: string;
  name: string;
  baseUrl: string;
  enabled: boolean;
  hasToken: boolean;
  createdAt: string;
  updatedAt: string;
  online?: boolean;
  serverCount?: number;
  runningCount?: number;
  latencyMs?: number | null;
  error?: string | null;
}

export interface LocalNodeTokenStatus {
  configured: boolean;
  enabled: boolean;
  fromEnv: boolean;
  updatedAt: string | null;
}

export interface DashboardUpdateStatus {
  mode: 'git' | 'release';
  desktopMode?: boolean;
  appVersion: string;
  releaseRepo?: string | null;
  latestVersion?: string | null;
  releaseUrl?: string | null;
  releaseNotes?: string | null;
  assetName?: string | null;
  assetSizeBytes?: number | null;
  isGitRepo: boolean;
  gitAvailable: boolean;
  branch: string | null;
  currentCommit: string | null;
  currentCommitDate: string | null;
  currentCommitMessage: string | null;
  remoteUrl: string | null;
  remoteCommit: string | null;
  remoteCommitDate: string | null;
  remoteCommitMessage: string | null;
  behindCount: number;
  updateAvailable: boolean;
  dirty: boolean;
  dirtyFiles: string[];
  activeServers: string[];
  updating: boolean;
  error?: string | null;
}

export interface DashboardUpdateApplyResult {
  updated: boolean;
  previousCommit: string | null;
  currentCommit: string | null;
  installedDeps: boolean;
  restarting: boolean;
  steps: string[];
  message: string;
}

export interface OwnerInviteFile {
  version: 1;
  ownerName: string;
  ownerUrl: string;
  inviteToken: string;
}

export interface OwnerInviteInfo {
  enabled: boolean;
  ownerName: string;
  ownerUrl: string;
  inviteCode: string;
  inviteFile: OwnerInviteFile;
  updatedAt: string | null;
}

export interface AutoRegisterStatus {
  state: 'idle' | 'pending' | 'registered';
  ownerName: string | null;
  ownerUrl: string | null;
  selfBaseUrl: string | null;
  nodeName: string | null;
  attempts: number;
  lastAttemptAt: string | null;
  registeredAt: string | null;
  lastError: string | null;
}

export interface SetupDetectedInvite {
  ownerUrl: string;
  ownerName: string;
  source: 'file';
}

export interface SetupStatus {
  setupRequired: boolean;
  defaultOwnerUsername?: string;
  defaultNodeName: string;
  defaultServersPath: string;
  detectedHostIp: string;
  port: number;
  detectedInvite: SetupDetectedInvite | null;
}

export interface SetupCompleteResponse {
  user: AuthUser;
  permissions: DashboardPermissions;
  nodeName: string;
  serversPath: string;
  pairingCode: string | null;
  autoRegister: {
    attempted: boolean;
    registered: boolean;
    pending: boolean;
    ownerUrl: string | null;
    ownerName: string | null;
    error: string | null;
  };
}

export interface DiscoveredPeer {
  machineId: string;
  name: string;
  baseUrl: string;
  ip: string;
  port: number;
  via: 'lan' | 'radmin';
  pairingOpen: boolean;
  alreadyPaired: boolean;
  pairedNodeId: string | null;
  lastSeenAt: string;
}

export interface IncomingPairRequest {
  requestId: string;
  requesterMachineId: string;
  requesterName: string;
  requesterIp: string;
  confirmCode: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  createdAt: string;
  expiresAt: string;
}

export interface OutgoingPairSession {
  sessionId: string;
  requestId: string;
  peerMachineId: string | null;
  peerName: string;
  baseUrl: string;
  confirmCode: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'error';
  error: string | null;
  nodeId: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface PairedControllerSummary {
  id: string;
  ownerMachineId: string;
  ownerName: string;
  createdAt: string;
}

export interface SystemSettingsInfo {
  nodeName: string;
  serversPath: string;
  port: number;
  host: string;
  maxUploadMb: number;
  discordWebhookConfigured: boolean;
  discordWebhookPreview: string | null;
  curseforgeApiKeyConfigured: boolean;
  modrinthApiTokenConfigured: boolean;
  compiledBinary: boolean;
  machineId: string;
  radminIp: string | null;
  lanIp: string;
  discoveryEnabled: boolean;
  discoveryPort: number;
}

export type SystemIntegrationProvider = 'curseforge' | 'modrinth' | 'discord';

export interface IntegrationTestResult {
  ok: boolean;
  provider: SystemIntegrationProvider;
  message: string;
  detail?: string | null;
  httpStatus?: number | null;
}

export interface HostFsEntry {
  name: string;
  path: string;
  isDrive?: boolean;
  hasJava?: boolean;
}

export interface HostFsBreadcrumb {
  label: string;
  path: string;
}

export interface HostFsQuickPath {
  label: string;
  path: string;
  kind: 'servers' | 'app' | 'home' | 'desktop' | 'documents' | 'java';
}

export interface HostFsListResponse {
  success: true;
  platform: string;
  currentPath: string;
  parentPath: string | null;
  isRoot: boolean;
  hasJava: boolean;
  breadcrumbs: HostFsBreadcrumb[];
  quickPaths: HostFsQuickPath[];
  entries: HostFsEntry[];
  truncated: boolean;
}
