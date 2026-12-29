package api

import (
	"encoding/json"
	"net/http"
	"strings"

	"agent-workbench/internal/datasources"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"agent-workbench/internal/subscriptions"
)

func connectionScope(project, owner string, c store.DataConnection) string {
	return strings.Join([]string{"data-connection", project, owner, c.ID, c.Kind}, "\x00")
}

func personalDescription(c store.DataConnection) datasources.Description {
	return datasources.Description{ID: c.ID, Name: c.Name, Kind: c.Kind, Personal: true}
}

func (s *Server) dataConnections(w http.ResponseWriter, r *http.Request) {
	project := r.PathValue("id")
	owner := principalFrom(r).subscriptionOwner()
	if r.Method == "GET" {
		if id := r.URL.Query().Get("edit"); id != "" {
			if owner == "" {
				shared.Error(w, 403, "FORBIDDEN")
				return
			}
			row, c, ok := s.openDataConnection(w, r, project, owner, id)
			if !ok {
				return
			}
			if row.Kind != "s3" {
				shared.Error(w, 404, "DATA_SOURCE_NOT_FOUND")
				return
			}
			// Return only editable S3 settings. Never serialize the stored connection.
			shared.JSON(w, 200, map[string]any{"bucket": c.Bucket, "region": c.Region, "url": c.URL, "path_style": c.PathStyle, "anonymous": c.Anonymous})
			return
		}
		var links map[string]string
		items := s.cfg.DataSources.List(project)
		if owner != "" {
			rows, err := s.Store.DataConnections(r.Context(), project, owner)
			if err != nil {
				storageFailure.write(w, err)
				return
			}
			links, err = s.Store.DatasetConnections(r.Context(), project, owner)
			if err != nil {
				storageFailure.write(w, err)
				return
			}
			for _, row := range rows {
				items = append(items, personalDescription(row))
			}
		}
		result := map[string]any{"items": items}
		if len(links) > 0 {
			result["links"] = links
		}
		shared.JSON(w, 200, result)
		return
	}
	if owner == "" {
		shared.Error(w, 403, "FORBIDDEN")
		return
	}
	var input struct {
		ID              string                 `json:"id"`
		Name            string                 `json:"name"`
		Kind            string                 `json:"kind"`
		KeepCredentials bool                   `json:"keep_credentials"`
		Connection      datasources.Connection `json:"connection"`
	}
	if !decodeRouteBody(w, r, &input) {
		return
	}
	create := input.ID == ""
	if !create && !shared.ValidID(input.ID) {
		shared.Error(w, 400, "INVALID_REQUEST")
		return
	}
	if strings.HasSuffix(r.URL.Path, "/delete") {
		ok, err := s.Store.DeleteDataConnection(r.Context(), project, owner, input.ID)
		if err != nil {
			storageFailure.write(w, err)
			return
		}
		if !ok {
			shared.Error(w, 404, "DATA_SOURCE_NOT_FOUND")
			return
		}
		shared.JSON(w, 200, map[string]bool{"deleted": true})
		return
	}
	if input.KeepCredentials {
		c := &input.Connection
		if create || input.Kind != "s3" || c.Anonymous || c.AccessKey != "" || c.SecretKey != "" || c.SessionToken != "" {
			shared.Error(w, 400, "INVALID_DATA_CONNECTION")
			return
		}
		old, prev, ok := s.openDataConnection(w, r, project, owner, input.ID)
		if !ok {
			return
		}
		// A changed destination must never receive requests signed with saved credentials.
		if old.Kind != "s3" || prev.Anonymous || c.URL != prev.URL || c.Bucket != prev.Bucket || c.Region != prev.Region || c.PathStyle != prev.PathStyle {
			shared.Error(w, 400, "INVALID_DATA_CONNECTION")
			return
		}
		c.AccessKey, c.SecretKey, c.SessionToken = prev.AccessKey, prev.SecretKey, prev.SessionToken
	}
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" || len(input.Name) > 100 || strings.ContainsAny(input.Name, "\r\n\x00") || strings.Contains(input.Name, "://") || !input.Connection.Valid(input.Kind) {
		shared.Error(w, 400, "INVALID_DATA_CONNECTION")
		return
	}
	row := store.DataConnection{ID: input.ID, Name: input.Name, Kind: input.Kind}
	if create {
		row.ID = shared.NewID("conn_")
	}
	payload, err := json.Marshal(input.Connection)
	if err != nil {
		shared.Error(w, 400, "INVALID_DATA_CONNECTION")
		return
	}
	key, prefix := s.credentialWriteKey()
	sealed, err := subscriptions.Seal(key, connectionScope(project, owner, row), subscriptions.Credential{AccessToken: string(payload)})
	if err != nil {
		shared.Error(w, 503, "CONNECTION_SECRET_UNAVAILABLE")
		return
	}
	row.Credential = prefix + sealed
	ok, err := s.Store.SaveDataConnection(r.Context(), project, owner, row, create)
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	if !ok {
		shared.Error(w, 404, "DATA_SOURCE_NOT_FOUND")
		return
	}
	shared.JSON(w, createStatus(create), personalDescription(row))
}

func (s *Server) personalImport(w http.ResponseWriter, r *http.Request, id string, target datasources.Target) datasources.Import {
	project := r.PathValue("id")
	owner := principalFrom(r).subscriptionOwner()
	if owner == "" {
		shared.Error(w, 403, "FORBIDDEN")
		return nil
	}
	row, connection, ok := s.openDataConnection(w, r, project, owner, id)
	if !ok {
		return nil
	}
	run, err := s.cfg.DataSources.Personal(personalDescription(row), connection, target)
	if err != nil {
		shared.Error(w, 400, "INVALID_DATA_TARGET")
		return nil
	}
	return run
}

func (s *Server) openDataConnection(w http.ResponseWriter, r *http.Request, project, owner, id string) (store.DataConnection, datasources.Connection, bool) {
	row, err := s.Store.DataConnection(r.Context(), project, owner, id)
	if err != nil {
		storageFailure.write(w, err)
		return row, datasources.Connection{}, false
	}
	if row.ID == "" {
		shared.Error(w, 404, "DATA_SOURCE_NOT_FOUND")
		return row, datasources.Connection{}, false
	}
	key, payload := s.credentialReadKey(row.Credential)
	credential, err := subscriptions.Open(key, connectionScope(project, owner, row), payload)
	var connection datasources.Connection
	if err != nil || json.Unmarshal([]byte(credential.AccessToken), &connection) != nil {
		shared.Error(w, 503, "CONNECTION_SECRET_UNAVAILABLE")
		return row, datasources.Connection{}, false
	}
	return row, connection, true
}
