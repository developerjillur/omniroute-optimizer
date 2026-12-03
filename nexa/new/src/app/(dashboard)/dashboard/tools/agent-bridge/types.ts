export interface MappingRow {
  source: string;
  target: string;
}

export interface AgentStateEntry {
  agent_id: string;
  dns_enabled: boolean;
  cert_trusted: boolean;
  setup_completed: boolean;
  last_started_at: string | null;
  last_error: string | null;
}

/** Manual cert-install guide returned when auto-trust isn't possible (containers). */
export interface CertManualGuide {
  platform: string;
  certPath: string;
  downloadUrl: string;
  steps: string[];
}

export interface AgentBridgeServerState {
  running: boolean;
  port: number;
  certTrusted: boolean;
  upstreamCa: string | null;
  lastStartedAt: string | null;
  activeConns: number;
  interceptedCount: number;
  /** Target hostnames are spoofed in /etc/hosts (from getMitmStatus). */
  dnsConfigured: boolean;
  /** A crash/SIGKILL left system state behind — surfaces the repair banner. */
  orphanedStateDetected: boolean;
  /** Session-cached sudo password from a prior MITM privileged action. */
  hasCachedPassword?: boolean;
  /** Server OS requires a sudo password and none is cached (#7836). */
  needsSudoPassword?: boolean;
  /** Whether the OmniRoute server is running on Windows. */
  isWin?: boolean;
}

export type AgentMappingsMap = Record<string, MappingRow[]>;

export interface AgentBridgePageData {
  serverState: AgentBridgeServerState;
  agentStates: AgentStateEntry[];
  bypassPatterns: string[];
  mappings: AgentMappingsMap;
}
