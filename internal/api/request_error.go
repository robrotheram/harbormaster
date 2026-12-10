package api

import (
	"net/http"

	"agent-workbench/internal/shared"
)

var storageUnavailable = shared.CodedError{Status: http.StatusServiceUnavailable, Code: "STORAGE_UNAVAILABLE"}

func writeRequestError(w http.ResponseWriter, err error) {
	shared.WriteHTTPError(w, err, storageUnavailable)
}

func createStatus(created bool) int {
	if created {
		return http.StatusCreated
	}
	return http.StatusOK
}
