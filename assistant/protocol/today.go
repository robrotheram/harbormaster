// Package protocol contains the private, versioned Today wire contract.
// Only the control plane maps these identifiers back to project data.
package protocol

import "errors"

const TodayPath = "/v1/today/order"
const MaxBody = 2 << 20

var ErrConflict = errors.New("today order changed")

type Move struct {
	Revision int64   `json:"revision"`
	ID       string  `json:"id"`
	Before   *string `json:"before"`
}

type Request struct {
	Owner    string   `json:"owner"`
	Eligible []string `json:"eligible"`
	Move     *Move    `json:"move,omitempty"`
}

type Order struct {
	Revision int64    `json:"revision"`
	IDs      []string `json:"ids"`
}
