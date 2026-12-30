package shared

import (
	"net/http"
	"slices"
	"strings"
)

type sharedHumanRule uint8

const (
	noSharedHuman sharedHumanRule = iota
	sharedHumanExact
	sharedHumanAnyExact
	sharedHumanTrimmed
	sharedHumanAnyTrimmed
	sharedHumanTrimmedID
	sharedHumanWorkItem
	sharedHumanAttempts
)

// ManagementRoute declares a control-plane endpoint and its ingress policies.
type ManagementRoute struct {
	servePattern, method, pattern string
	dashboardLimit                int64
	sharedHuman                   sharedHumanRule
}

// ManagementMux accepts routes with declared ingress and body policies.
type ManagementMux struct{ inner http.ServeMux }

func (m *ManagementMux) ServeHTTP(w http.ResponseWriter, r *http.Request) { m.inner.ServeHTTP(w, r) }

// Register uses the same pattern as the API body limit and dashboard access rules.
func (route ManagementRoute) Register(mux *ManagementMux, handler http.HandlerFunc) {
	mux.inner.HandleFunc(route.servePattern, handler)
}

type dashboardRouteKey struct {
	method, resource string
	depth            int
}

func dashboardKey(method, path string) dashboardRouteKey {
	resource, _, _ := strings.Cut(path, "/")
	return dashboardRouteKey{method, resource, strings.Count(path, "/")}
}

var (
	managementPatterns []string
	humanRoutes        []ManagementRoute
	dashboardRoutes    = map[dashboardRouteKey][]ManagementRoute{}
	apiBodyLimits      = map[string]int64{}
)

func declareRoute(pattern string, dashboardLimit, apiLimit int64, human sharedHumanRule) ManagementRoute {
	method, path, ok := strings.Cut(pattern, " ")
	if !ok {
		method, path = "", pattern
	}
	route := ManagementRoute{pattern, method, path, dashboardLimit, human}
	managementPatterns = append(managementPatterns, pattern)
	if human != noSharedHuman {
		humanRoutes = append(humanRoutes, route)
	}
	if dashboardLimit != 0 {
		key := dashboardKey(method, strings.TrimPrefix(path, "/v1/"))
		dashboardRoutes[key] = append(dashboardRoutes[key], route)
	}
	apiBodyLimits[pattern] = apiLimit
	return route
}

// A zero dashboard limit keeps the endpoint off the dashboard proxy.
// A zero API limit means that the handler does not decode a managed request body.
var (
	GetProjectDesignRoom                     = declareRoute("GET /v1/projects/{id}/design-room", 1024, 0, sharedHumanTrimmedID)
	GetProjectDesignRoomThreads              = declareRoute("GET /v1/projects/{id}/design-room/threads", 1024, 0, sharedHumanTrimmedID)
	GetProjectDesignRoomTickets              = declareRoute("GET /v1/projects/{id}/design-room/tickets", 1024, 0, sharedHumanTrimmedID)
	GetProjectDesignRoomLive                 = declareRoute("GET /v1/projects/{id}/design-room/live", 1024, 0, sharedHumanTrimmedID)
	PostProjectDesignRoomRenameThread        = declareRoute("POST /v1/projects/{id}/design-room/rename-thread", 2048, 2048, sharedHumanTrimmedID)
	PostProjectDesignRoomThreadState         = declareRoute("POST /v1/projects/{id}/design-room/thread-state", 2048, 2048, sharedHumanTrimmedID)
	PostProjectDesignRoomThreads             = declareRoute("POST /v1/projects/{id}/design-room/threads", 2048, 2048, sharedHumanTrimmedID)
	PostProjectDesignRoomNotes               = declareRoute("POST /v1/projects/{id}/design-room/notes", 8192, 8192, sharedHumanTrimmedID)
	PostProjectDesignRoomDiscussion          = declareRoute("POST /v1/projects/{id}/design-room/discussion", 32768, 32768, sharedHumanTrimmedID)
	GetProjectDesignRoomDiscussion           = declareRoute("GET /v1/projects/{id}/design-room/discussion", 1024, 0, sharedHumanTrimmedID)
	PostProjectDesignRoom                    = declareRoute("POST /v1/projects/{id}/design-room", 1<<20, 1<<20, sharedHumanTrimmedID)
	PostProjectDesignRoomDeleteDiagram       = declareRoute("POST /v1/projects/{id}/design-room/delete-diagram", 1024, 1024, sharedHumanTrimmedID)
	PostProjectDesignRoomReport              = declareRoute("POST /v1/projects/{id}/design-room/report", 160<<10, 160<<10, sharedHumanTrimmedID)
	PostProjectDesignRoomDraftDocument       = declareRoute("POST /v1/projects/{id}/design-room/draft-document", 16384, 16384, noSharedHuman)
	PostProjectDesignRoomSaveProposal        = declareRoute("POST /v1/projects/{id}/design-room/save-proposal", 64<<10, 64<<10, sharedHumanTrimmedID)
	PostProjectDesignRoomTicketComment       = declareRoute("POST /v1/projects/{id}/design-room/ticket-comment", 32<<10, 32<<10, sharedHumanTrimmedID)
	PostProjectDesignRoomCreateTicket        = declareRoute("POST /v1/projects/{id}/design-room/create-ticket", 1024, 1024, sharedHumanTrimmedID)
	PostProjectDesignRoomAsk                 = declareRoute("POST /v1/projects/{id}/design-room/ask", 16384, 16384, noSharedHuman)
	PostProjectDesignRoomApprove             = declareRoute("POST /v1/projects/{id}/design-room/approve", 8192, 8192, noSharedHuman)
	PostReviewSecurity                       = declareRoute("POST /v1/projects/{id}/checkouts/{checkout}/security", 2048, 2048, noSharedHuman)
	PostReviewPriorities                     = declareRoute("POST /v1/projects/{id}/review-priorities", 64<<10, 64<<10, noSharedHuman)
	PostProjectCheckoutRepository            = declareRoute("POST /v1/projects/{id}/checkouts/{checkout}/repository", RepositoryQueryWireLimit, RepositoryQueryWireLimit, noSharedHuman)
	GetProjectCheckoutFiles                  = declareRoute("GET /v1/projects/{id}/checkouts/{checkout}/files", 1024, 0, noSharedHuman)
	PostProjectCheckoutFiles                 = declareRoute("POST /v1/projects/{id}/checkouts/{checkout}/files", 2048, 2048, noSharedHuman)
	GetProjectRepositories                   = declareRoute("GET /v1/projects/{id}/repositories", 1024, 0, sharedHumanTrimmedID)
	PostProjectRepositories                  = declareRoute("POST /v1/projects/{id}/repositories", 4096, 4096, noSharedHuman)
	GetProjectRepositorieTree                = declareRoute("GET /v1/projects/{id}/repositories/{repository}/tree", 1024, 0, sharedHumanTrimmedID)
	GetProjectRepositorieFile                = declareRoute("GET /v1/projects/{id}/repositories/{repository}/file", 1024, 0, sharedHumanTrimmedID)
	GetProjectFiles                          = declareRoute("GET /v1/projects/{id}/files", 1024, 0, sharedHumanTrimmedID)
	PostProjectFiles                         = declareRoute("POST /v1/projects/{id}/files", 2<<20, 2<<20, sharedHumanTrimmedID)
	PostProjectFilesDelete                   = declareRoute("POST /v1/projects/{id}/files/delete", 4096, 4096, sharedHumanTrimmedID)
	GetProjectFileVersionContent             = declareRoute("GET /v1/projects/{id}/file-versions/{version}/content", 1024, 0, sharedHumanTrimmedID)
	GetProjectAnalysisSources                = declareRoute("GET /v1/projects/{id}/analysis/sources", AnalysisRequestLimit, 0, noSharedHuman)
	PostProjectAnalysisSources               = declareRoute("POST /v1/projects/{id}/analysis/sources", AnalysisRequestLimit, AnalysisRequestLimit, noSharedHuman)
	PostProjectAnalysisSourcesDelete         = declareRoute("POST /v1/projects/{id}/analysis/sources/delete", AnalysisRequestLimit, AnalysisRequestLimit, noSharedHuman)
	PostProjectAnalysisS3Read                = declareRoute("POST /v1/projects/{id}/analysis/s3-read", 8192, 8192, noSharedHuman)
	PostProjectAnalysisImport                = declareRoute("POST /v1/projects/{id}/analysis/import", AnalysisRequestLimit, AnalysisRequestLimit, noSharedHuman)
	GetProjectAnalysisDatasets               = declareRoute("GET /v1/projects/{id}/analysis/datasets", AnalysisRequestLimit, 0, noSharedHuman)
	PostProjectAnalysisDatasetsUpload        = declareRoute("POST /v1/projects/{id}/analysis/datasets/upload", AnalysisUploadLimit, AnalysisUploadLimit, noSharedHuman)
	GetProjectAnalysisDatasetSchema          = declareRoute("GET /v1/projects/{id}/analysis/datasets/{dataset}/schema", AnalysisRequestLimit, 0, noSharedHuman)
	PostProjectAnalysisDatasetPreview        = declareRoute("POST /v1/projects/{id}/analysis/datasets/{dataset}/preview", AnalysisRequestLimit, AnalysisRequestLimit, noSharedHuman)
	PostProjectAnalysisDatasetDelete         = declareRoute("POST /v1/projects/{id}/analysis/datasets/{dataset}/delete", AnalysisRequestLimit, AnalysisRequestLimit, noSharedHuman)
	GetWorkspaceAnalysisDatasets             = declareRoute("GET /v1/workspaces/{id}/analysis/datasets", AnalysisRequestLimit, 0, noSharedHuman)
	PostWorkspaceAnalysisDatasetsUpload      = declareRoute("POST /v1/workspaces/{id}/analysis/datasets/upload", AnalysisUploadLimit, AnalysisUploadLimit, noSharedHuman)
	GetWorkspaceAnalysisDatasetSchema        = declareRoute("GET /v1/workspaces/{id}/analysis/datasets/{dataset}/schema", AnalysisRequestLimit, 0, noSharedHuman)
	PostWorkspaceAnalysisDatasetPreview      = declareRoute("POST /v1/workspaces/{id}/analysis/datasets/{dataset}/preview", AnalysisRequestLimit, AnalysisRequestLimit, noSharedHuman)
	GetWorkspaceAnalysisArtifact             = declareRoute("GET /v1/workspaces/{id}/analysis/artifacts/{artifact}", AnalysisRequestLimit, 0, noSharedHuman)
	GetWorkspaceAnalysisArtifacts            = declareRoute("GET /v1/workspaces/{id}/analysis/artifacts", AnalysisRequestLimit, 0, noSharedHuman)
	PostWorkspaceAnalysisArtifactData        = declareRoute("POST /v1/workspaces/{id}/analysis/artifacts/{artifact}/data", AnalysisRequestLimit, AnalysisRequestLimit, noSharedHuman)
	PostWorkspaceAnalysisArtifactDelete      = declareRoute("POST /v1/workspaces/{id}/analysis/artifacts/{artifact}/delete", AnalysisRequestLimit, AnalysisRequestLimit, noSharedHuman)
	GetProjectAnalysisSavedVisualizations    = declareRoute("GET /v1/projects/{id}/analysis/saved-visualizations", 1024, 0, noSharedHuman)
	PostProjectAnalysisSavedVisualizations   = declareRoute("POST /v1/projects/{id}/analysis/saved-visualizations", 16384, 16384, noSharedHuman)
	GetProjectAnalysisVisualizationDetails   = declareRoute("GET /v1/projects/{id}/analysis/visualization-details", 1024, 0, noSharedHuman)
	PostProjectAnalysisVisualizationDetails  = declareRoute("POST /v1/projects/{id}/analysis/visualization-details", 16384, 16384, noSharedHuman)
	GetSubscriptions                         = declareRoute("GET /v1/subscriptions", 70<<10, 0, sharedHumanExact)
	PostSubscriptions                        = declareRoute("POST /v1/subscriptions", 70<<10, 70<<10, sharedHumanExact)
	PostSubscription                         = declareRoute("POST /v1/subscriptions/{subscription}", 70<<10, 70<<10, sharedHumanTrimmedID)
	PostSubscriptionDelete                   = declareRoute("POST /v1/subscriptions/{subscription}/delete", 70<<10, 0, sharedHumanTrimmedID)
	PostMatrixSettings                       = declareRoute("POST /v1/today/matrix/settings", 16<<10, 16<<10, sharedHumanExact)
	PostTodayMatrix                          = declareRoute("POST /v1/today/matrix", 1024, 1024, sharedHumanExact)
	GetTodayWork                             = declareRoute("GET /v1/today/work", 1024, 0, sharedHumanExact)
	GetToday                                 = declareRoute("GET /v1/today", 1024, 0, sharedHumanExact)
	PostTodayOrder                           = declareRoute("POST /v1/today/order", 1024, 1024, sharedHumanExact)
	GetBoard                                 = declareRoute("GET /v1/board", 100000, 0, sharedHumanExact)
	PostBoard                                = declareRoute("POST /v1/board", 100000, 100000, sharedHumanExact)
	PostBoardByID                            = declareRoute("POST /v1/board/{id}", 100000, 100000, sharedHumanTrimmed)
	PostBoardByIDSync                        = declareRoute("POST /v1/board/{id}/sync", 4096, 100000, noSharedHuman)
	PostBoardByIDStart                       = declareRoute("POST /v1/board/{id}/start", 4096, 2048, noSharedHuman)
	GetForgeHosts                            = declareRoute("GET /v1/forge-hosts", 4096, 0, noSharedHuman)
	PostForgeHosts                           = declareRoute("POST /v1/forge-hosts", 4096, 16384, noSharedHuman)
	GetForgeConnections                      = declareRoute("GET /v1/forge-connections", 4096, 0, noSharedHuman)
	PostForgeConnections                     = declareRoute("POST /v1/forge-connections", 4096, 4096, noSharedHuman)
	GetForgeConnectionIssues                 = declareRoute("GET /v1/forge-connections/{id}/issues", 4096, 0, noSharedHuman)
	PostForgeConnectionIssues                = declareRoute("POST /v1/forge-connections/{id}/issues", 4096, 70000, noSharedHuman)
	PostForgeConnectionIssue                 = declareRoute("POST /v1/forge-connections/{id}/issues/{number}", 4096, 70000, noSharedHuman)
	PostForgeConnectionIssueImport           = declareRoute("POST /v1/forge-connections/{id}/issues/{number}/import", 4096, 70000, noSharedHuman)
	PostForgeConnectionDelete                = declareRoute("POST /v1/forge-connections/{id}/delete", 4096, 70000, noSharedHuman)
	GetWorkItems                             = declareRoute("GET /v1/work-items", 400000, 0, sharedHumanExact)
	PostWorkItems                            = declareRoute("POST /v1/work-items", 400000, 400000, noSharedHuman)
	GetWorkItem                              = declareRoute("GET /v1/work-items/{id}", 4096, 0, sharedHumanWorkItem)
	GetWorkItemAttempts                      = declareRoute("GET /v1/work-items/{id}/attempts", 4096, 0, sharedHumanAttempts)
	GetWorkItemAttemptHistory                = declareRoute("GET /v1/work-items/{id}/attempts/{attempt}/history", 4096, 0, noSharedHuman)
	GetWorkItemAttemptHistoryEvents          = declareRoute("GET /v1/work-items/{id}/attempts/{attempt}/history/events", 4096, 0, noSharedHuman)
	GetWorkItemAttemptResult                 = declareRoute("GET /v1/work-items/{id}/attempts/{attempt}/result", 4096, 0, noSharedHuman)
	GetWorkItemAttemptChanges                = declareRoute("GET /v1/work-items/{id}/attempts/{attempt}/changes", 4096, 0, noSharedHuman)
	GetWorkItemFiles                         = declareRoute("GET /v1/work-items/{id}/files", 4096, 0, noSharedHuman)
	PostWorkItemFiles                        = declareRoute("POST /v1/work-items/{id}/files", 4096, 2048, noSharedHuman)
	PostWorkItemReports                      = declareRoute("POST /v1/work-items/{id}/reports", 4<<20, 4<<20, noSharedHuman)
	GetWorkItemInstruction                   = declareRoute("GET /v1/work-items/{id}/instruction", 4096, 0, noSharedHuman)
	GetWorkItemArtifactContent               = declareRoute("GET /v1/work-items/{id}/artifacts/{artifact}/content", 4096, 0, noSharedHuman)
	PostWorkItemResponsibility               = declareRoute("POST /v1/work-items/{id}/responsibility", 4096, 4096, noSharedHuman)
	PostWorkItemRun                          = declareRoute("POST /v1/work-items/{id}/run", 4096, 2048, noSharedHuman)
	PostWorkItemProfile                      = declareRoute("POST /v1/work-items/{id}/profile", 4096, 1024, noSharedHuman)
	PostWorkItemArchive                      = declareRoute("POST /v1/work-items/{id}/archive", 4096, 1024, noSharedHuman)
	PostWorkItemCancel                       = declareRoute("POST /v1/work-items/{id}/cancel", 4096, 1024, noSharedHuman)
	GetBuildSpaces                           = declareRoute("GET /v1/projects/{id}/build-spaces", 1024, 0, noSharedHuman)
	PostBuildSpaces                          = declareRoute("POST /v1/projects/{id}/build-spaces", 2048, 2048, noSharedHuman)
	GetConversationPreferences               = declareRoute("GET /v1/projects/{id}/conversation-preferences", 4096, 0, noSharedHuman)
	PostConversationPreferences              = declareRoute("POST /v1/projects/{id}/conversation-preferences", 1024, 1024, noSharedHuman)
	GetFeatures                              = declareRoute("GET /v1/projects/{id}/features", 4096, 0, noSharedHuman)
	PostFeatures                             = declareRoute("POST /v1/projects/{id}/features", 65536, 65536, noSharedHuman)
	GetFeatureBuild                          = declareRoute("GET /v1/projects/{id}/features/{feature}/build", 4096, 0, noSharedHuman)
	PostFeatureBuild                         = declareRoute("POST /v1/projects/{id}/features/{feature}/build", 65536, 65536, noSharedHuman)
	GetFeatureReviews                        = declareRoute("GET /v1/projects/{id}/features/{feature}/reviews", 4096, 0, noSharedHuman)
	PostReviewPolicy                         = declareRoute("POST /v1/projects/{id}/review-policy", 2048, 2048, noSharedHuman)
	GetFeatureSource                         = declareRoute("GET /v1/projects/{id}/features/{feature}/source/{candidate}", 4096, 0, noSharedHuman)
	GetReviewDiscussion                      = declareRoute("GET /v1/projects/{id}/checkouts/{checkout}/discussion", 4096, 0, noSharedHuman)
	PostReviewDiscussion                     = declareRoute("POST /v1/projects/{id}/checkouts/{checkout}/discussion", 16384, 16384, noSharedHuman)
	PostWorkItemReview                       = declareRoute("POST /v1/work-items/{id}/review", 8192, 1024, noSharedHuman)
	PostWorkItemContinue                     = declareRoute("POST /v1/work-items/{id}/continue", 6<<20, 6<<20, noSharedHuman)
	PostWorkItemImage                        = declareRoute("POST /v1/work-items/{id}/image", 4096, 2048, noSharedHuman)
	PostWorkItemData                         = declareRoute("POST /v1/work-items/{id}/data", 4096, 2048, noSharedHuman)
	GetConnectionProfiles                    = declareRoute("GET /v1/connection-profiles", 32768, 0, noSharedHuman)
	PostConnectionProfiles                   = declareRoute("POST /v1/connection-profiles", 32768, 32768, noSharedHuman)
	PostConnectionProfile                    = declareRoute("POST /v1/connection-profiles/{id}", 32768, 32768, noSharedHuman)
	PostConnectionProfileDelete              = declareRoute("POST /v1/connection-profiles/{id}/delete", 32768, 4096, noSharedHuman)
	GetProjects                              = declareRoute("GET /v1/projects", 4096, 0, sharedHumanAnyExact)
	PostProjectImport                        = declareRoute("POST /v1/projects/import", 1<<20, 1<<20, sharedHumanExact)
	PostProjects                             = declareRoute("POST /v1/projects", 32768, 32768, noSharedHuman)
	GetProjectAuditHistory                   = declareRoute("GET /v1/projects/{id}/audit-history", 4096, 0, noSharedHuman)
	GetProjectCapabilities                   = declareRoute("GET /v1/projects/{id}/capabilities", 4096, 0, sharedHumanAnyTrimmed)
	GetProjectMembers                        = declareRoute("GET /v1/projects/{id}/members", 4096, 0, sharedHumanAnyTrimmed)
	PostProjectMembers                       = declareRoute("POST /v1/projects/{id}/members", 4096, 2048, noSharedHuman)
	PostProjectAcceptInvitation              = declareRoute("POST /v1/projects/{id}/accept-invitation", 4096, 1024, sharedHumanAnyTrimmed)
	PostProjectDelete                        = declareRoute("POST /v1/projects/{id}/delete", 4096, 1024, sharedHumanAnyTrimmed)
	PostProjectNamespace                     = declareRoute("POST /v1/projects/{id}/namespace", 4096, 0, noSharedHuman)
	PostProjectRename                        = declareRoute("POST /v1/projects/{id}/rename", 4096, 1024, sharedHumanAnyTrimmed)
	PostProjectCoordination                  = declareRoute("POST /v1/projects/{id}/coordination", 4096, 1024, noSharedHuman)
	PostProjectAgentAccess                   = declareRoute("POST /v1/projects/{id}/agent-access", 0, 1024, noSharedHuman)
	GetProjectInvitations                    = declareRoute("GET /v1/project-invitations", 4096, 0, sharedHumanAnyExact)
	GetSchedules                             = declareRoute("GET /v1/schedules", 4096, 0, noSharedHuman)
	PostSchedules                            = declareRoute("POST /v1/schedules", 4096, 4096, noSharedHuman)
	PostScheduleEnable                       = declareRoute("POST /v1/schedules/{id}/enable", 4096, 1024, noSharedHuman)
	PostScheduleDisable                      = declareRoute("POST /v1/schedules/{id}/disable", 4096, 1024, noSharedHuman)
	PostScheduleRunNow                       = declareRoute("POST /v1/schedules/{id}/run-now", 4096, 1024, noSharedHuman)
	PostScheduleUpdate                       = declareRoute("POST /v1/schedules/{id}/update", 4096, 4096, noSharedHuman)
	PostScheduleDelete                       = declareRoute("POST /v1/schedules/{id}/delete", 4096, 1024, noSharedHuman)
	GetRuns                                  = declareRoute("GET /v1/runs", 4096, 0, noSharedHuman)
	GetWorkspaces                            = declareRoute("GET /v1/workspaces", 4096, 0, noSharedHuman)
	PostWorkspaces                           = declareRoute("POST /v1/workspaces", 8192, 8192, noSharedHuman)
	GetWorkspaceStartReadiness               = declareRoute("GET /v1/workspaces/{id}/start-readiness", 4096, 0, noSharedHuman)
	GetWorkspacePorts                        = declareRoute("GET /v1/workspaces/{id}/ports", 4096, 0, noSharedHuman)
	GetWorkspaceModels                       = declareRoute("GET /v1/workspaces/{id}/models", 4096, 0, noSharedHuman)
	GetWorkspaceSetup                        = declareRoute("GET /v1/workspaces/{id}/setup", 4096, 0, noSharedHuman)
	PostWorkspaceSetup                       = declareRoute("POST /v1/workspaces/{id}/setup", 4096, 4096, noSharedHuman)
	GetWorkspaceApplications                 = declareRoute("GET /v1/workspaces/{id}/applications", 4096, 0, noSharedHuman)
	GetWorkspaceArtifacts                    = declareRoute("GET /v1/workspaces/{id}/artifacts", 4096, 0, noSharedHuman)
	GetWorkspaceArtifactContent              = declareRoute("GET /v1/workspaces/{id}/artifacts/{artifact}/content", 4096, 0, noSharedHuman)
	GetWorkspaceService                      = declareRoute("GET /v1/workspaces/{id}/services/{service}", 4096, 0, noSharedHuman)
	GetWorkspaceLogs                         = declareRoute("GET /v1/workspaces/{id}/logs", 4096, 0, noSharedHuman)
	GetWorkspaceHistory                      = declareRoute("GET /v1/workspaces/{id}/history", 4096, 0, noSharedHuman)
	GetWorkspaceHistoryExport                = declareRoute("GET /v1/workspaces/{id}/history/export", 4096, 0, noSharedHuman)
	GetWorkspaceTask                         = declareRoute("GET /v1/workspaces/{id}/tasks/{task}", 70<<10, 0, noSharedHuman)
	GetWorkspaceTaskResult                   = declareRoute("GET /v1/workspaces/{id}/tasks/{task}/result", 70<<10, 0, noSharedHuman)
	PostWorkspaceSubscriptionLoad            = declareRoute("POST /v1/workspaces/{id}/subscription/load", 4096, 4096, noSharedHuman)
	PostWorkspaceSubscriptionUnload          = declareRoute("POST /v1/workspaces/{id}/subscription/unload", 4096, 4096, noSharedHuman)
	PostWorkspaceTerminals                   = declareRoute("POST /v1/workspaces/{id}/terminals", 70<<10, 32<<10, noSharedHuman)
	PostWorkspaceTerminalExchange            = declareRoute("POST /v1/workspaces/{id}/terminals/{terminal}/exchange", 70<<10, 0, noSharedHuman)
	PostWorkspaceTerminalClose               = declareRoute("POST /v1/workspaces/{id}/terminals/{terminal}/close", 70<<10, 0, noSharedHuman)
	PostWorkspaceApplications                = declareRoute("POST /v1/workspaces/{id}/applications", 4096, 8192, noSharedHuman)
	PostWorkspaceRetainedPreviews            = declareRoute("POST /v1/workspaces/{id}/retained-previews", 4096, 2<<20, noSharedHuman)
	PostWorkspaceServiceRevoke               = declareRoute("POST /v1/workspaces/{id}/services/{service}/revoke", 4096, 0, noSharedHuman)
	PostWorkspaceServiceRelease              = declareRoute("POST /v1/workspaces/{id}/services/{service}/release", 4096, 0, noSharedHuman)
	PostWorkspaceHistoryFeedback             = declareRoute("POST /v1/workspaces/{id}/history/feedback", 4096, 2048, noSharedHuman)
	PostWorkspaceHistoryPurpose              = declareRoute("POST /v1/workspaces/{id}/history/purpose", 4096, 2048, noSharedHuman)
	PostWorkspaceDelete                      = declareRoute("POST /v1/workspaces/{id}/delete", 4096, 1024, noSharedHuman)
	PostWorkspaceUpdate                      = declareRoute("POST /v1/workspaces/{id}/update", 4096, 1024, noSharedHuman)
	PostWorkspaceUpdatePreference            = declareRoute("POST /v1/workspaces/{id}/update-preference", 4096, 1024, noSharedHuman)
	PostWorkspaceStart                       = declareRoute("POST /v1/workspaces/{id}/start", 4096, 1024, noSharedHuman)
	PostWorkspaceStop                        = declareRoute("POST /v1/workspaces/{id}/stop", 4096, 1024, noSharedHuman)
	PostWorkspaceForceStop                   = declareRoute("POST /v1/workspaces/{id}/force-stop", 0, 1024, noSharedHuman)
	PostWorkspaceDesktopPair                 = declareRoute("POST /v1/workspaces/{id}/desktop-pair", 4096, 0, noSharedHuman)
	PostWorkspaceEnableT3                    = declareRoute("POST /v1/workspaces/{id}/enable-t3", 4096, 1024, noSharedHuman)
	PostWorkspaceSettings                    = declareRoute("POST /v1/workspaces/{id}/settings", 32768, 32768, noSharedHuman)
	PostWorkspaceTasks                       = declareRoute("POST /v1/workspaces/{id}/tasks", 70<<10, 70<<10, noSharedHuman)
	PostWorkspaceTaskCancel                  = declareRoute("POST /v1/workspaces/{id}/tasks/{task}/cancel", 70<<10, 1024, noSharedHuman)
	PostWorkspaceTerminalByAction            = declareRoute("POST /v1/workspaces/{id}/terminals/{terminal}/{action}", 0, 32<<10, noSharedHuman)
	PostWorkspaceServiceFetch                = declareRoute("POST /v1/workspaces/{id}/services/{service}/fetch", 0, 2<<20, noSharedHuman)
	GetAllWorkspaceLogs                      = declareRoute("GET /v1/workspace-logs", 4096, 0, noSharedHuman)
	PostProjectExchanges                     = declareRoute("POST /v1/project-exchanges", 4096, 4096, noSharedHuman)
	PostProjectExchangeApprove               = declareRoute("POST /v1/project-exchanges/{id}/approve", 4096, 1024, noSharedHuman)
	PostProjectExchangeRevoke                = declareRoute("POST /v1/project-exchanges/{id}/revoke", 4096, 1024, noSharedHuman)
	PostProjectExchangeExports               = declareRoute("POST /v1/project-exchanges/{id}/exports", 100000, 70000, noSharedHuman)
	GetExchangeInbox                         = declareRoute("GET /v1/exchange-inbox", 4096, 0, noSharedHuman)
	GetExchangeExport                        = declareRoute("GET /v1/exchange-exports/{id}", 4096, 0, noSharedHuman)
	PostExchangeExportSubmit                 = declareRoute("POST /v1/exchange-exports/{id}/submit", 4096, 1024, noSharedHuman)
	PostNotePublications                     = declareRoute("POST /v1/note-publications", 100000, 70000, noSharedHuman)
	PostFileHandoffs                         = declareRoute("POST /v1/file-handoffs", 4096, 4096, noSharedHuman)
	WorkspaceApplicationProxyByServiceByPath = declareRoute("/v1/workspaces/{id}/application-proxy/{service}/{path...}", 0, 0, noSharedHuman)
	WorkspaceDesktopByPath                   = declareRoute("/v1/workspaces/{id}/desktop/{path...}", 0, 0, noSharedHuman)
	WorkspaceConsoleByPath                   = declareRoute("/v1/workspaces/{id}/console/{path...}", 0, 0, noSharedHuman)
	GetWorkspace                             = declareRoute("GET /v1/workspaces/{id}", 0, 0, noSharedHuman)
	GetProjectWorkerLimit                    = declareRoute("GET /v1/projects/{id}/worker-limit", 1024, 0, noSharedHuman)
	PostProjectWorkerLimit                   = declareRoute("POST /v1/projects/{id}/worker-limit", 1024, 1024, noSharedHuman)
	GetGlobalWorkerLimit                     = declareRoute("GET /v1/worker-limit", 1024, 0, noSharedHuman)
	PostGlobalWorkerLimit                    = declareRoute("POST /v1/worker-limit", 1024, 1024, noSharedHuman)
	PostCheckWorkerLimits                    = declareRoute("POST /v1/worker-limit/check", 32768, 32768, noSharedHuman)
	GetUsage                                 = declareRoute("GET /v1/usage", 0, 0, noSharedHuman)
)

// ManagementPatterns returns the declared method and path patterns, including
// the concrete terminal actions served by the wildcard route.
func ManagementPatterns() []string {
	return slices.Clone(managementPatterns)
}

// APIBodyLimit uses the pattern selected by ServeMux. Looking at the decoded
// URL instead would apply different limits to some escaped paths.
func APIBodyLimit(pattern string) int64 {
	return apiBodyLimits[pattern]
}

// DashboardBodyLimit returns zero for requests outside the management surface.
func DashboardBodyLimit(method, path string) int64 {
	if !strings.HasPrefix(path, "/") || strings.Contains(path, "//") || strings.HasSuffix(path, "/") {
		return 0
	}
	path = path[1:]
	for _, route := range dashboardRoutes[dashboardKey(method, path)] {
		if matchRouteSegments(path, route.pattern[len("/v1/"):], true) {
			return route.dashboardLimit
		}
	}
	return 0
}

// LocalDashboardRouteAllowed limits the local launcher's bearer to the
// dashboard surface and its worker transports.
func LocalDashboardRouteAllowed(method, path string) bool {
	if !strings.HasPrefix(path, "/v1/") {
		return false
	}
	if DashboardBodyLimit(method, strings.TrimPrefix(path, "/v1")) != 0 {
		return true
	}
	parts := strings.Split(strings.TrimPrefix(path, "/v1/"), "/")
	if len(parts) < 2 || parts[0] != "workspaces" || !ValidID(parts[1]) {
		return false
	}
	if len(parts) == 2 {
		return method == http.MethodGet
	}
	switch parts[2] {
	case "console", "desktop":
		return len(parts) >= 4
	case "services":
		return method == http.MethodPost && len(parts) == 5 && ValidID(parts[3]) && parts[4] == "fetch"
	case "application-proxy":
		return len(parts) >= 5 && ValidID(parts[3])
	}
	return false
}

// SharedHumanRouteAllowed preserves the authorization gate's matching rules.
// ServeMux still resolves methods and paths, then handlers enforce membership.
func SharedHumanRouteAllowed(method, path string) bool {
	_, relativePath, _ := strings.Cut(strings.Trim(path, "/"), "/")
	for _, route := range humanRoutes {
		if route.method != method && route.sharedHuman != sharedHumanAnyExact && route.sharedHuman != sharedHumanAnyTrimmed {
			continue
		}
		switch route.sharedHuman {
		case sharedHumanExact, sharedHumanAnyExact:
			if path == route.pattern {
				return true
			}
		case sharedHumanTrimmed, sharedHumanAnyTrimmed, sharedHumanTrimmedID:
			// The outer API mux provides the namespace. The original gate
			// compared the remaining segments after trimming outer slashes.
			if matchRouteSegments(relativePath, route.pattern[len("/v1/"):], route.sharedHuman == sharedHumanTrimmedID) {
				return true
			}
		case sharedHumanWorkItem:
			prefix, _, _ := strings.Cut(route.pattern, "{")
			if strings.HasPrefix(path, prefix) && matchRouteSegments(relativePath, route.pattern[len("/v1/"):], false) {
				return true
			}
		case sharedHumanAttempts:
			// The gate historically matched the final suffix at any depth.
			prefix, tail, _ := strings.Cut(route.pattern, "{")
			_, suffix, _ := strings.Cut(tail, "}")
			if strings.HasPrefix(path, prefix) && strings.HasSuffix(path, suffix) {
				return true
			}
		}
	}
	return false
}

// Match the rest of the route before validating an ID. Many routes have
// the same ID prefix but a different literal action at the end.
func matchRouteSegments(path, pattern string, validIDs bool) bool {
	part, rest, more := strings.Cut(path, "/")
	segment, tail, morePattern := strings.Cut(pattern, "/")
	if more != morePattern {
		return false
	}
	wildcard := strings.HasPrefix(segment, "{")
	if !wildcard && segment != part {
		return false
	}
	if more && !matchRouteSegments(rest, tail, validIDs) {
		return false
	}
	return !wildcard || !validIDs || ValidID(part)
}
