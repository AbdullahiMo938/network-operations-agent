// Shared data types. Imported by the Worker, the tests and the dashboard (type-only).

export type FailureReason = 'timeout' | 'network_error' | 'http_error';

export type CheckResult = {
	url: string;
	online: boolean;
	statusCode: number | null;
	responseTime: number;
	checkedAt: string;
	failureReason?: FailureReason;
};

export type Incident = {
	/** Older records (before Milestone 9) have no id; normaliseIncident() adds one. */
	id?: string;
	url: string;
	startedAt: string;
	resolvedAt: string | null;
	status: 'active' | 'resolved';
	statusCode?: number | null;
	failureReason?: FailureReason;
};

export type NotificationRecord = {
	url: string;
	type: 'outage' | 'recovery';
	sentAt: string;
	success: boolean;
	error?: string;
};

export type InvestigationMessage = {
	role: 'user' | 'assistant';
	content: string;
	at: string;
};

/** One turn of the dashboard chat (POST /ask), stored in the Durable Object. */
export type ChatTurn = {
	role: 'user' | 'assistant';
	content: string;
	at: string;
};

export type Investigation = {
	id: string;
	createdAt: string;
	/** null means "all monitored websites". */
	target: string | null;
	question: string;
	findings: InvestigationFindings;
	summary: string;
	aiGenerated: boolean;
	messages: InvestigationMessage[];
};

export type Confidence = 'high' | 'medium' | 'low';

export type PotentialCause = {
	url: string;
	cause: string;
	confidence: Confidence;
	evidence: string;
	recommendations: string[];
};

export type ResponseTimeAnomaly = {
	url: string;
	baselineMs: number;
	recentAverageMs: number;
	changePercent: number;
	trend: 'stable' | 'degrading' | 'improving';
	spikes: { checkedAt: string; responseTime: number }[];
};

export type RepeatedFailure = {
	url: string;
	incidentsInWindow: number;
	windowHours: number;
	consecutiveFailures: number;
	recentFailureRate: number;
	flapping: boolean;
};

export type IncidentHistoryAnalysis = {
	totalIncidents: number;
	activeIncidents: number;
	resolvedIncidents: number;
	meanTimeToRecoveryMs: number | null;
	longestIncident: { url: string; durationMs: number; startedAt: string } | null;
	incidentsPerWebsite: { url: string; count: number; totalDowntimeMs: number }[];
	failureReasons: Record<string, number>;
};

export type InvestigationFindings = {
	analysedAt: string;
	scope: string[];
	checksAnalysed: number;
	responseTimeAnomalies: ResponseTimeAnomaly[];
	repeatedFailures: RepeatedFailure[];
	incidentHistory: IncidentHistoryAnalysis;
	potentialCauses: PotentialCause[];
	incidentSummaries: string[];
	widespreadOutage: boolean;
};

export type AgentState = {
	status: string;
	incidentsHandled: number;
	activeIncidents: string[];
	incidentHistory: Incident[];
	recentChecks: CheckResult[];
	notifications: NotificationRecord[];
	investigations?: Investigation[];
	/** Chat memory, oldest first. Private: never part of the public dashboard payload. */
	chat?: ChatTurn[];
	/** Only used by the "public-chat" instance. */
	visitors?: VisitorState;
};

/** Public chat: today's usage (by hashed IP) and each browser's private history. */
export type VisitorState = {
	day: string;
	total: number;
	usage: Record<string, number[]>;
	sessions: Record<string, { updatedAt: number; turns: ChatTurn[] }>;
};

export type CheckTransition = { transition: 'opened' | 'resolved' | 'none'; incident: Incident | null };

// ---- Dashboard API response ----

export type OverallStatus = 'operational' | 'degraded' | 'outage' | 'no_data';

export type SiteSummary = {
	url: string;
	currentlyOnline: boolean | null;
	lastCheckedAt: string | null;
	lastStatusCode: number | null;
	uptime24h: number | null;
	uptimeAll: number | null;
	averageResponseTime: number | null;
	p95ResponseTime: number | null;
	checks24h: number;
	activeIncident: boolean;
	series: { t: string; rt: number; ok: boolean }[];
};

export type DashboardData = {
	generatedAt: string;
	overall: {
		status: OverallStatus;
		monitoredCount: number;
		onlineCount: number;
		activeIncidentCount: number;
		incidentsHandled: number;
		lastCheckAt: string | null;
		uptime24h: number | null;
		averageResponseTime24h: number | null;
	};
	sites: SiteSummary[];
	activeIncidents: (Incident & { durationMs: number })[];
	incidentHistory: (Incident & { durationMs: number })[];
	downtime: {
		totalMs: number;
		averageMs: number;
		activeMs: number;
		meanTimeToRecoveryMs: number | null;
		perWebsite: { url: string; totalDowntimeMs: number; incidents: number }[];
	};
	recentChecks: CheckResult[];
	notifications: NotificationRecord[];
	investigations: Pick<Investigation, 'id' | 'createdAt' | 'target' | 'question' | 'summary' | 'aiGenerated'>[];
};
