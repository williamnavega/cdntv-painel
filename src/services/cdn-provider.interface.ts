import type { CdnStream } from "./cdn-streams.service.js";
import type { NormalizedStatus } from "./cdn-parser.service.js";

export type CdnProviderChannel = {
  externalId: string;
  uid?: string | null;
  outputUrl?: string | null;
  number: number | null;
  name: string;
  normalizedStatus: NormalizedStatus;
  rawStatus: string;
  bitrateKbps: number | null;
  group?: string | null;
  logoUrl?: string | null;
};

export type CdnProviderCredentials = {
  baseUrl: string;
  username: string;
  password: string;
  originHost?: string;
  organizationName?: string;
  timeoutMs?: number;
};

export interface CdnProviderInterface {
  login(): Promise<void>;
  listChannels(): Promise<CdnProviderChannel[]>;
  getChannel(externalId: string): Promise<CdnProviderChannel | null>;
  createChannel(input: { name: string; number?: number | null; logoUrl?: string | null; streamUrl: string; streamType?: string; group?: string }): Promise<{ externalId: string }>;
  updateChannelStream(externalId: string, input: { streamUrl: string; streamType?: string; group?: string }): Promise<{ group: string; oldStreams: CdnStream[] }>;
  enableChannel(externalId: string): Promise<void>;
  disableChannel(externalId: string): Promise<void>;
  listGroups(externalId: string): Promise<CdnStream[]>;
  testConnection(): Promise<{ ok: boolean; channels: number; error?: string }>;
}
